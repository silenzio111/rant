use std::{
    io::{self, BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
};

use serde_json::Value;
use tauri::{AppHandle, Manager, Webview};

pub struct DesktopUpdate {
    state: Mutex<Option<Value>>,
    actions: mpsc::Sender<Value>,
}

pub fn start(app: &AppHandle, backend: &Path, home: &Path) -> io::Result<()> {
    #[cfg(feature = "ui-smoke")]
    let fixture = std::env::var("RANT_UPDATE_SMOKE_API").ok();
    #[cfg(not(feature = "ui-smoke"))]
    let fixture: Option<String> = None;
    let Some(repository) = option_env!("RANT_UPDATE_REPO").or(fixture.as_ref().map(|_| "rant/smoke"))
    else {
        return Ok(());
    };
    let binary = std::env::current_exe()?;
    #[cfg(target_os = "macos")]
    if !binary.ancestors().nth(3).is_some_and(|path| {
        path.extension().is_some_and(|extension| extension == "app")
    }) {
        return Ok(());
    }
    let mut command = Command::new(backend.join("node"));
    command
        .arg(backend.join("desktop-update.mjs"))
        .arg(binary)
        .arg(env!("CARGO_PKG_VERSION"))
        .arg(repository)
        .arg(&app.config().identifier)
        .env("ANTUMI_HOME", home)
        .env_remove("NODE_OPTIONS")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped());
    if let Some(fixture) = fixture {
        command.arg(fixture);
    }
    let mut child = command.spawn()?;
    let mut input = child.stdin.take().ok_or_else(|| io::Error::other("Updater stdin missing"))?;
    let output = child.stdout.take().ok_or_else(|| io::Error::other("Updater stdout missing"))?;
    let (send, receive) = mpsc::channel::<Value>();
    app.manage(DesktopUpdate { state: Mutex::new(None), actions: send });
    thread::spawn(move || {
        for action in receive {
            if writeln!(&mut input, "{action}").is_err() {
                break;
            }
        }
    });
    let handle = app.clone();
    thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(event) = serde_json::from_str::<Value>(&line) else { continue };
            if event["restart"] == true {
                handle.request_restart();
                break;
            }
            if let Some(state) = event.get("state") {
                if let Ok(mut current) = handle.state::<DesktopUpdate>().state.lock() {
                    *current = Some(state.clone());
                }
                if let Some(main) = handle.get_webview("main") {
                    let _ = main.eval(format!(
                        "window.dispatchEvent(new CustomEvent('rant:update', {{detail: {state}}}))"
                    ));
                }
            }
        }
        let _ = child.kill();
        let _ = child.wait();
    });
    Ok(())
}

#[tauri::command]
pub fn update_state(app: AppHandle) -> Option<Value> {
    app.try_state::<DesktopUpdate>()?.state.lock().ok()?.clone()
}

#[tauri::command]
pub fn update_action(app: AppHandle, view: Webview, action: Value) -> Result<(), String> {
    if view.label() != "main" {
        return Err("Updates require the main window".into());
    }
    app.try_state::<DesktopUpdate>()
        .ok_or("Rant update repository is not set")?
        .actions.send(action).map_err(|error| error.to_string())
}
