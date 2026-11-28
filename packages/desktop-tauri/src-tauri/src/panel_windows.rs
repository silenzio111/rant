use std::{
    collections::{BTreeMap, HashMap},
    sync::{mpsc, Mutex},
    time::Duration,
};

use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview, Window, WindowEvent};

const HANDOFF_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Default)]
pub struct PanelWindows(Mutex<Panels>);

#[derive(Default)]
struct Panels {
    open: HashMap<&'static str, Panel>,
    deliveries: BTreeMap<u64, Delivery>,
    next_id: u64,
}

#[derive(Default)]
struct Panel {
    pending: Vec<Value>,
    ready: bool,
    closing: bool,
    handoff: Option<Value>,
}

struct Delivery {
    action: Value,
    receipt: Option<mpsc::Sender<bool>>,
}

fn kind_of(kind: &str) -> Option<&'static str> {
    match kind {
        "browser" => Some("browser"),
        "files" => Some("files"),
        "git" => Some("git"),
        "terminal" => Some("terminal"),
        _ => None,
    }
}

pub fn panel_kind(label: &str) -> Option<&'static str> {
    kind_of(label.strip_prefix("panel-")?)
}

fn window_of(app: &AppHandle, kind: &str) -> Option<Window> {
    app.get_window(&format!("panel-{kind}"))
}

fn title(kind: &str, english: bool) -> &'static str {
    match (kind, english) {
        ("browser", true) => "Browser",
        ("browser", false) => "浏览器",
        ("files", true) => "Files",
        ("files", false) => "文件",
        ("terminal", true) => "Terminal",
        ("terminal", false) => "终端",
        _ => "Git",
    }
}

fn send(app: &AppHandle, label: &str, event: &str, payload: &Value) {
    if let Some(view) = app.get_webview(label) {
        let _ = view.eval(format!(
            "window.dispatchEvent(new CustomEvent('{event}', {{detail: {payload}}}))"
        ));
    }
}

fn reveal(window: &Window) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn announce(app: &AppHandle) {
    let state = app.state::<PanelWindows>();
    let payload = {
        let Ok(panels) = state.0.lock() else {
            return;
        };
        let open = panels.open.keys().copied().collect::<Vec<_>>();
        let deliveries = panels
            .deliveries
            .iter()
            .map(|(id, entry)| json!({ "id": id, "action": entry.action }))
            .collect::<Vec<_>>();
        json!({ "open": open, "deliveries": deliveries })
    };
    send(app, "main", "rant:panel-windows", &payload);
}

fn release(app: &AppHandle, kind: &str) {
    let state = app.state::<PanelWindows>();
    if let Ok(mut panels) = state.0.lock() {
        if let Some(handoff) = panels.open.remove(kind).and_then(|panel| panel.handoff) {
            panels.queue(handoff, None);
        }
    }
    announce(app);
}

impl Panels {
    fn queue(&mut self, action: Value, receipt: Option<mpsc::Sender<bool>>) -> u64 {
        self.next_id += 1;
        self.deliveries
            .insert(self.next_id, Delivery { action, receipt });
        self.next_id
    }
}

#[tauri::command]
pub async fn panel_window_open(
    app: AppHandle,
    kind: String,
    commands: Vec<Value>,
    locale: Option<String>,
) -> Result<bool, String> {
    let kind = kind_of(&kind).ok_or("Invalid panel")?;
    if let Some(window) = window_of(&app, kind) {
        reveal(&window);
        for command in commands {
            panel_window_command(app.clone(), kind.into(), command);
        }
        return Ok(true);
    }
    let state = app.state::<PanelWindows>();
    {
        let mut panels = state.0.lock().map_err(|_| "Panel registry unavailable")?;
        if let Some(panel) = panels.open.get_mut(kind) {
            panel.pending.extend(commands);
            return Ok(true);
        }
        panels.open.insert(
            kind,
            Panel {
                pending: commands,
                ..Panel::default()
            },
        );
    }
    let label = format!("panel-{kind}");
    let url = format!("index.html#panel-{kind}");
    let builder = crate::desktop_window(
        &app,
        &label,
        url,
        title(kind, locale.as_deref() == Some("en")),
    )
    .inner_size(1100., 760.)
    .min_inner_size(720., 480.);
    #[cfg(feature = "ui-smoke")]
    let builder = match std::env::var_os("RANT_UI_PANEL_SMOKE_SCRIPT").map(std::fs::read_to_string) {
        Some(Ok(script)) => builder.initialization_script(script),
        Some(Err(error)) => {
            release(&app, kind);
            return Err(error.to_string());
        }
        None => builder,
    };
    let window = match builder.build() {
        Ok(window) => window,
        Err(error) => {
            release(&app, kind);
            return Err(error.to_string());
        }
    };
    let handle = app.clone();
    let window_label = label;
    window.on_window_event(move |event| match event {
        WindowEvent::CloseRequested { api, .. } => {
            let state = handle.state::<PanelWindows>();
            let ready = state.0.lock().ok().and_then(|mut panels| {
                let panel = panels.open.get_mut(kind)?;
                if panel.closing {
                    return None;
                }
                panel.closing = true;
                Some(panel.ready)
            });
            api.prevent_close();
            if ready == Some(true) {
                send(&handle, &window_label, "rant:panel-request-close", &Value::Null);
            }
        }
        WindowEvent::Destroyed => {
            #[cfg(target_os = "macos")]
            crate::desktop_navigation::uninstall(&window_label);
            release(&handle, kind);
        }
        _ => {}
    });
    #[cfg(target_os = "macos")]
    if let Err(error) = crate::desktop_navigation::install(&window).and_then(|()| crate::desktop_drop::install(&window)) {
        let _ = window.destroy();
        return Err(error.to_string());
    }
    announce(&app);
    Ok(true)
}

#[tauri::command]
pub fn panel_window_ready(app: AppHandle, view: Webview) {
    let Some(kind) = panel_kind(view.label()) else {
        return;
    };
    let state = app.state::<PanelWindows>();
    let pending = state.0.lock().ok().and_then(|mut panels| {
        let panel = panels.open.get_mut(kind)?;
        panel.ready = true;
        Some((std::mem::take(&mut panel.pending), panel.closing))
    });
    if let Some((commands, closing)) = pending {
        for command in commands {
            send(&app, view.label(), "rant:panel-command", &command);
        }
        if closing {
            send(&app, view.label(), "rant:panel-request-close", &Value::Null);
        }
    }
}

#[tauri::command]
pub fn panel_window_focus(app: AppHandle, kind: String) {
    if let Some(window) = kind_of(&kind).and_then(|kind| window_of(&app, kind)) {
        reveal(&window);
    }
}

#[tauri::command]
pub fn panel_window_close(app: AppHandle, kind: String) {
    if let Some(window) = kind_of(&kind).and_then(|kind| window_of(&app, kind)) {
        let _ = window.close();
    }
}

#[tauri::command]
pub fn panel_window_command(app: AppHandle, kind: String, command: Value) {
    let Some(kind) = kind_of(&kind) else {
        return;
    };
    let state = app.state::<PanelWindows>();
    if let Ok(mut panels) = state.0.lock() {
        let Some(panel) = panels.open.get_mut(kind) else {
            return;
        };
        if !panel.ready {
            panel.pending.push(command);
            return;
        }
    }
    send(&app, &format!("panel-{kind}"), "rant:panel-command", &command);
}

#[tauri::command]
pub fn panel_window_handoff(app: AppHandle, window: Window, handoff: Value, docked: bool) {
    let Some(kind) = panel_kind(window.label()) else {
        return;
    };
    if let Ok(mut panels) = app.state::<PanelWindows>().0.lock() {
        if let Some(panel) = panels.open.get_mut(kind) {
            panel.handoff = Some(
                json!({ "type": "handoff", "kind": kind, "docked": docked, "handoff": handoff }),
            );
        }
    }
    #[cfg(target_os = "macos")]
    crate::browser::release_stage(&app, window.label());
    let _ = window.destroy();
    if docked {
        if let Some(main) = app.get_window("main") {
            reveal(&main);
        }
    }
}

#[tauri::command]
pub fn panel_host_ready(app: AppHandle) {
    announce(&app);
}

#[tauri::command]
pub fn panel_receipt(app: AppHandle, id: u64, accepted: bool) {
    if let Ok(mut panels) = app.state::<PanelWindows>().0.lock() {
        if let Some(receipt) = panels
            .deliveries
            .remove(&id)
            .and_then(|entry| entry.receipt)
        {
            let _ = receipt.send(accepted);
        }
    }
}

#[tauri::command]
pub async fn panel_deliver(
    app: AppHandle,
    window: Window,
    mut action: Value,
    kind: String,
) -> Result<bool, String> {
    if panel_kind(window.label()).is_none() || !matches!(kind.as_str(), "quote" | "browser-context")
    {
        return Ok(false);
    }
    let Some(payload) = action.as_object_mut() else {
        return Ok(false);
    };
    payload.insert("type".into(), json!(kind));
    let (send, receive) = mpsc::channel();
    let id = app
        .state::<PanelWindows>()
        .0
        .lock()
        .map_err(|_| "Panel registry unavailable")?
        .queue(action, Some(send));
    if let Some(main) = app.get_window("main") {
        reveal(&main);
    }
    announce(&app);
    let accepted =
        tauri::async_runtime::spawn_blocking(move || receive.recv_timeout(HANDOFF_TIMEOUT))
            .await
            .map_err(|error| error.to_string())?;
    if accepted.is_err() {
        panel_receipt(app, id, false);
    }
    Ok(accepted.unwrap_or(false))
}

#[tauri::command]
pub fn panel_shortcut(app: AppHandle, window: Window, shortcut: Value) {
    if panel_kind(window.label()).is_some() {
        send(&app, "main", "rant:panel-shortcut", &shortcut);
    }
}
