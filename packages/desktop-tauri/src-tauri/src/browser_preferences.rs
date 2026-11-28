use std::{ffi::OsString, process::Command};

use serde_json::Value;
use tauri::{AppHandle, Manager, Window};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::remote_backend::BundledBackend;

#[cfg(target_os = "macos")]
fn default_browser() -> Option<OsString> {
    use objc2_app_kit::NSWorkspace;
    use objc2_foundation::{ns_string, NSURL};

    let url = NSURL::URLWithString(ns_string!("https://example.com"))?;
    let application = NSWorkspace::sharedWorkspace().URLForApplicationToOpenURL(&url)?;
    let path = application.path()?.to_string();
    Some(std::path::Path::new(&path).file_stem()?.to_os_string())
}

async fn browser_preferences(
    app: &AppHandle,
    action: &'static str,
    value: Option<OsString>,
) -> Result<Value, String> {
    let backend = app.state::<BundledBackend>().0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = Command::new(backend.join("node"))
            .arg(backend.join("browser-preferences.mjs"))
            .arg(action)
            .args(value)
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .output()
            .map_err(|error| error.to_string())?;
        if !result.status.success() {
            return Err("无法读取浏览器配置".into());
        }
        serde_json::from_slice(&result.stdout).map_err(|error| error.to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn browser_homepage(app: AppHandle) -> Result<Value, String> {
    let Some(application) = default_browser() else {
        return Ok(Value::Null);
    };
    browser_preferences(&app, "homepage", Some(application)).await
}

#[tauri::command]
pub async fn bookmark_sources(app: AppHandle) -> Result<Value, String> {
    browser_preferences(&app, "bookmark-sources", None).await
}

#[tauri::command]
pub async fn bookmark_read(app: AppHandle, id: String) -> Result<Value, String> {
    browser_preferences(&app, "bookmark-read", Some(id.into())).await
}

#[tauri::command]
pub async fn bookmark_pick_html(
    window: Window,
    locale: Option<String>,
) -> Result<Value, String> {
    let english = locale.as_deref() == Some("en");
    let file = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(if english {
            "Choose exported bookmarks"
        } else {
            "选择导出的收藏文件"
        })
        .add_filter(
            if english {
                "Bookmarks page"
            } else {
                "收藏网页文件"
            },
            &["html", "htm"],
        )
        .blocking_pick_file();
    match file {
        Some(FilePath::Path(path)) => {
            browser_preferences(
                window.app_handle(),
                "bookmark-file",
                Some(path.into_os_string()),
            )
            .await
        }
        _ => Ok(Value::Null),
    }
}
