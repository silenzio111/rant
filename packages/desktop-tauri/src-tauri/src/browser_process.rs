use std::{
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, Write},
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{mpsc, mpsc::Sender, Mutex},
    thread,
    time::Duration,
};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Url};

use crate::remote_backend::RemoteBackend;

pub const PAGE_SCRIPT: &str = include_str!("browser_page.js");
pub const DIAGNOSTICS_SCRIPT: &str = include_str!("browser_diagnostics.js");
pub const WORLD: &str = "RantBrowser";
pub const MAX_CHILD_FRAMES: usize = 32;

pub fn valid_document_id(document: &str) -> bool {
    document.len() == 20 && document.bytes().all(|byte| byte.is_ascii_digit())
}

pub fn document_for_ref(request: &Value) -> Option<&str> {
    let reference = request["ref"].as_str()?.strip_prefix('f')?;
    let (document, _) = reference.split_once('e')?;
    Some(document)
}

pub fn merge_snapshots(main: Value, children: impl Iterator<Item = Value>) -> Value {
    let mut output = main.as_str().unwrap_or_default().to_owned();
    for child in children {
        let Some(text) = child.as_str().filter(|text| !text.trim().is_empty()) else {
            continue;
        };
        let remaining = 60_000_usize.saturating_sub(output.len());
        if remaining < 48 {
            break;
        }
        output.push_str("\n\n[iframe]\n");
        let limit = text.floor_char_boundary(remaining - 12);
        output.push_str(&text[..limit]);
    }
    Value::String(output)
}

#[derive(Default)]
pub struct BrowserNetwork {
    pub proxy: Option<Url>,
    host_file: Option<PathBuf>,
    server: Option<String>,
}

impl BrowserNetwork {
    fn from_remote(value: &Value) -> Option<Self> {
        let proxy = Url::parse(value["proxy"].as_str()?).ok()?;
        if proxy.scheme() != "socks5" || proxy.host_str() != Some("127.0.0.1")
            || proxy.port().is_none() || !proxy.username().is_empty() || proxy.password().is_some()
        {
            return None;
        }
        Some(Self {
            proxy: Some(proxy),
            host_file: Some(PathBuf::from(value["file"].as_str()?)),
            server: Some(value["host"]["host"].as_str()?.to_owned()),
        })
    }
}

pub fn with_network(
    app: AppHandle,
    launch: impl FnOnce(AppHandle, BrowserNetwork) + Send + 'static,
) {
    if app.try_state::<RemoteBackend>().is_none() {
        launch(app, BrowserNetwork::default());
        return;
    }
    thread::spawn(move || {
        let remote = app.state::<RemoteBackend>();
        match remote.request(json!({ "method": "browser" })) {
            Ok(value) => {
                let network = if value["host"].is_null() {
                    remote.use_local_files();
                    Some(BrowserNetwork::default())
                } else {
                    BrowserNetwork::from_remote(&value)
                };
                if let Some(network) = network {
                    let handle = app.clone();
                    let _ = app.run_on_main_thread(move || launch(handle, network));
                } else {
                    eprintln!("[rant-browser] SSH 代理不可用");
                }
            }
            Err(error) => eprintln!("[rant-browser] {error}"),
        }
        loop {
            thread::sleep(Duration::from_secs(5 * 60));
            if let Err(error) = remote.request(json!({ "method": "maintain" })) {
                eprintln!("[rant-backend] {error}");
            }
        }
    });
}

pub fn remote_message(app: &AppHandle, request: &Value, sender: &Sender<Value>) -> bool {
    match request["method"].as_str() {
        Some("host-ready") => {
            if app.try_state::<RemoteBackend>().is_some_and(|remote| remote.files_remote()) {
                let handle = app.clone();
                let command = json!({
                    "method": "browser-ready", "port": request["port"], "token": request["token"]
                });
                thread::spawn(move || {
                    if let Err(error) = handle.state::<RemoteBackend>().request(command) {
                        eprintln!("[rant-browser] {error}");
                    }
                });
            }
            true
        }
        Some("download-mirror") => {
            if let Some(id) = request["id"].as_u64() {
                let handle = app.clone();
                let sender = sender.clone();
                let command = json!({ "method": "put", "path": request["path"], "area": "downloads" });
                thread::spawn(move || {
                    let result = handle.try_state::<RemoteBackend>()
                        .filter(|remote| remote.files_remote())
                        .ok_or_else(|| "SSH 后台尚未连接".to_owned())
                        .and_then(|remote| remote.request(command));
                    reply(&sender, id, result);
                });
            }
            true
        }
        _ => false,
    }
}

pub fn allowed_url(url: &Url) -> bool {
    match url.scheme() {
        "about" => url.as_str() == "about:blank",
        "https" | "http" => url.has_host() && url.username().is_empty() && url.password().is_none(),
        _ => false,
    }
}

pub fn is_browser_shortcut(action: &str) -> bool {
    matches!(
        action,
        "new-task" | "open-settings" | "search" | "toggle-files" | "toggle-terminal" | "toggle-browser" | "toggle-git"
    )
}

pub fn browser_shortcut_bindings(bindings: Vec<Value>) -> Vec<Value> {
    bindings
        .into_iter()
        .take(32)
        .filter(|binding| {
            binding["action"].as_str().is_some_and(is_browser_shortcut)
                && binding["key"].as_str().is_some_and(|key| !key.is_empty() && key.len() <= 24)
                && ["meta", "ctrl", "alt", "shift"].iter().all(|key| binding[key].is_boolean())
        })
        .map(|binding| json!({
            "action": binding["action"], "key": binding["key"], "meta": binding["meta"],
            "ctrl": binding["ctrl"], "alt": binding["alt"], "shift": binding["shift"]
        }))
        .collect()
}

pub fn reply(sender: &Sender<Value>, id: u64, result: Result<Value, String>) {
    let frame = match result {
        Ok(result) => json!({"id": id, "result": result}),
        Err(error) => json!({"id": id, "error": error}),
    };
    let _ = sender.send(frame);
}

pub fn script_for(request: &Value) -> (String, bool) {
    let diagnostics = request["method"] == "console";
    let action = match request["method"].as_str() {
        Some("capture") => format!(
            "({})(document.documentElement, {})",
            request["captureSource"].as_str().unwrap_or("() => null"),
            request["options"]
        ),
        Some("console") => format!(
            "globalThis[Symbol.for('dev.rant.browser.diagnostics')]?.({})",
            request["requestId"]
        ),
        _ => format!("globalThis.rantBrowserAction({request})"),
    };
    let script = if diagnostics { "" } else { PAGE_SCRIPT };
    let body = format!(
        "try {{\n{script}\nreturn JSON.stringify({{result: await {action}}});\n}} catch (error) {{ return JSON.stringify({{error: String(error)}}); }}"
    );
    (body, diagnostics)
}

pub fn script_result(text: Option<&str>) -> Result<Value, String> {
    let value = text
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .ok_or("WebView 未返回快照")?;
    if let Some(error) = value["error"].as_str() {
        Err(error.to_owned())
    } else {
        Ok(value["result"].clone())
    }
}

pub struct BrowserHost {
    child: Mutex<Option<Child>>,
    sender: Sender<Value>,
}

impl BrowserHost {
    pub fn stop(&self) {
        if let Some(mut child) = self.child.lock().unwrap().take() {
            let _ = self.sender.send(json!({ "method": "stop" }));
            for _ in 0..20 {
                if child.try_wait().ok().flatten().is_some() {
                    return;
                }
                thread::sleep(Duration::from_millis(25));
            }
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for BrowserHost {
    fn drop(&mut self) {
        self.stop();
    }
}

pub fn start(
    app: &AppHandle,
    backend: &Path,
    home: &Path,
    network: &BrowserNetwork,
    dispatch: fn(&AppHandle, Value, Sender<Value>),
    closed: fn(&AppHandle),
) -> io::Result<BrowserHost> {
    fs::create_dir_all(home.join("browser"))?;
    fs::create_dir_all(home.join("logs"))?;
    let log = OpenOptions::new()
        .create(true)
        .append(true)
        .mode(0o600)
        .open(home.join("logs/browser-host.log"))?;
    let mut command = Command::new(backend.join("node"));
    command
        .arg(backend.join("browser-host.mjs"))
        .env("ANTUMI_HOME", home)
        .env_remove("RANT_BROWSER_HOST_FILE")
        .env_remove("RANT_BROWSER_SERVER")
        .env_remove("NODE_OPTIONS")
        .env_remove("ELECTRON_RUN_AS_NODE")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(log);
    if let Some((file, server)) = network.host_file.as_deref().zip(network.server.as_deref()) {
        command.env("RANT_BROWSER_HOST_FILE", file).env("RANT_BROWSER_SERVER", server);
    }
    let mut child = command.spawn()?;
    let mut to_host = child.stdin.take().expect("piped browser host stdin");
    let from_host = child.stdout.take().expect("piped browser host stdout");
    let (sender, queue) = mpsc::channel::<Value>();
    thread::spawn(move || {
        for frame in queue {
            if writeln!(to_host, "{frame}").is_err() {
                break;
            }
        }
    });
    let host_sender = sender.clone();
    let app = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(from_host).lines().map_while(Result::ok) {
            let Ok(request) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            let handle = app.clone();
            let sender = sender.clone();
            if app.run_on_main_thread(move || dispatch(&handle, request, sender)).is_err() {
                break;
            }
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || closed(&handle));
    });
    Ok(BrowserHost {
        child: Mutex::new(Some(child)),
        sender: host_sender,
    })
}
