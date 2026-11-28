use std::{
    collections::HashMap,
    fs, io,
    io::{BufRead, BufReader, Write},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        mpsc, Arc, Mutex,
    },
    thread,
    time::Duration,
};

use serde_json::{json, Value};

type Reply = mpsc::Sender<Result<Value, String>>;
type Pending = Arc<Mutex<HashMap<u64, Reply>>>;

pub struct RemoteBackend {
    writer: mpsc::Sender<Value>,
    pending: Pending,
    next: AtomicU64,
    files_local: AtomicBool,
}

pub struct BundledBackend(pub PathBuf);

fn command(backend: &Path) -> Command {
    let mut command = Command::new(backend.join("node"));
    command
        .arg(backend.join("remote-backend.mjs"))
        .env_remove("ELECTRON_RUN_AS_NODE")
        .env_remove("NODE_OPTIONS");
    command
}

fn archive_override() -> Option<PathBuf> {
    #[cfg(feature = "ui-smoke")]
    return std::env::var_os("RANT_TEST_LINUX_BACKEND").map(PathBuf::from);
    #[cfg(not(feature = "ui-smoke"))]
    None
}

pub fn supported(backend: &Path) -> bool {
    if !Path::new("/usr/bin/ssh").is_file() {
        return false;
    }
    let folder = archive_override()
        .or_else(|| backend.parent().map(|parent| parent.join("linux-backend")));
    folder.is_some_and(|folder| {
        ["x64", "arm64"].iter().any(|arch| {
            folder.join(format!("backend-linux-{arch}.json")).is_file()
                && folder.join(format!("backend-linux-{arch}.tar.gz")).is_file()
        })
    })
}

pub fn selected(home: &Path) -> bool {
    fs::read(home.join("backend-location.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<Value>(&raw).ok())
        .is_some_and(|location| location["kind"] == "ssh")
}

pub fn choose(backend: &Path, home: &Path, location: &Value) -> Result<bool, String> {
    if location["kind"] == "ssh" && !supported(backend) {
        return Ok(false);
    }
    let output = command(backend)
        .arg("choose")
        .arg(home)
        .arg(location.to_string())
        .stdin(Stdio::null())
        .output()
        .map_err(|error| error.to_string())?;
    Ok(output.status.success())
}

impl RemoteBackend {
    pub fn start(backend: &Path, home: &Path) -> io::Result<Self> {
        let mut command = command(backend);
        command
            .arg("session")
            .arg(home)
            .env("ANTUMI_HOME", home)
            .arg(archive_override().unwrap_or_default())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped());
        #[cfg(feature = "ui-smoke")]
        if let Some(config) = std::env::var_os("RANT_TEST_SSH_CONFIG") {
            command.arg(config);
        }
        let mut child = command.spawn()?;
        let mut stdin = child.stdin.take().ok_or_else(|| io::Error::other("Missing backend stdin"))?;
        let stdout = child.stdout.take().ok_or_else(|| io::Error::other("Missing backend stdout"))?;
        let (writer, queue) = mpsc::channel::<Value>();
        thread::spawn(move || {
            for value in queue {
                if writeln!(stdin, "{value}").is_err() {
                    break;
                }
            }
        });
        let pending = Pending::default();
        let replies = pending.clone();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let Ok(mut reply) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let Some(id) = reply["id"].as_u64() else {
                    continue;
                };
                if let Some(waiter) = replies.lock().unwrap().remove(&id) {
                    let value = match reply["error"].as_str() {
                        Some(error) => Err(error.to_owned()),
                        None => Ok(reply["value"].take()),
                    };
                    let _ = waiter.send(value);
                }
            }
            replies.lock().unwrap().clear();
            let _ = child.wait();
        });
        Ok(Self { writer, pending, next: AtomicU64::new(1), files_local: AtomicBool::new(false) })
    }

    pub fn use_local_files(&self) {
        self.files_local.store(true, Ordering::Relaxed);
    }

    pub fn files_remote(&self) -> bool {
        !self.files_local.load(Ordering::Relaxed)
    }

    pub fn request(&self, mut request: Value) -> Result<Value, String> {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        request["id"] = json!(id);
        let (send, receive) = mpsc::channel();
        self.pending.lock().unwrap().insert(id, send);
        let reply = if self.writer.send(request).is_ok() {
            receive.recv_timeout(Duration::from_secs(130)).map_err(|error| error.to_string())
        } else {
            Err("SSH backend stopped".into())
        };
        self.pending.lock().unwrap().remove(&id);
        reply?
    }
}

#[tauri::command]
pub async fn backend_location(app: tauri::AppHandle) -> Result<Value, String> {
    use tauri::Manager;
    if let Some(remote) = app.try_state::<RemoteBackend>() {
        return remote.request(json!({ "method": "state" }));
    }
    let backend = app.state::<BundledBackend>();
    Ok(json!({
        "ssh": supported(&backend.0),
        "wsl": false,
        "chosen": { "kind": "local" },
        "running": "local",
        "distros": [],
        "problem": null,
        "newerBackend": null
    }))
}

#[tauri::command]
pub async fn backend_access(app: tauri::AppHandle) -> Result<Value, String> {
    use tauri::Manager;
    match app.try_state::<RemoteBackend>() {
        Some(remote) => remote.request(json!({ "method": "access" })),
        None => Ok(json!({ "where": null, "filesHere": true })),
    }
}

#[tauri::command]
pub async fn backend_location_set(
    app: tauri::AppHandle,
    webview: tauri::Webview,
    location: Value,
) -> Result<bool, String> {
    use tauri::Manager;
    if webview.label() != "main" {
        return Ok(false);
    }
    let backend = app.state::<BundledBackend>();
    let home = app.state::<crate::backend::BackendHome>();
    if !choose(&backend.0, &home.0, &location)? {
        return Ok(false);
    }
    app.request_restart();
    Ok(true)
}

#[tauri::command]
pub async fn put_dropped(app: tauri::AppHandle, path: String) -> Result<Value, String> {
    use tauri::Manager;
    let remote = app.try_state::<RemoteBackend>().ok_or("没有连接远程后台")?;
    let answer = remote.request(json!({ "method": "put", "path": path, "area": "drops" }))?;
    match answer["kind"].as_str() {
        Some("ok") => Ok(json!({ "path": answer["path"] })),
        Some("too-large") => Ok(json!({ "error": "超过 100 MB，不能放到服务器上" })),
        _ => Ok(json!({ "error": answer["detail"].as_str().unwrap_or("没能放到服务器上") })),
    }
}
