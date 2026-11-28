use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Command,
};
use tauri::{AppHandle, Manager, Theme, Url, Window};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::backend::{read_endpoint, BackendHome};
use crate::remote_backend::RemoteBackend;

#[cfg(target_os = "macos")]
struct KnownApp {
    id: &'static str,
    name: &'static str,
    bundles: &'static [&'static str],
    kind: &'static str,
}

#[cfg(target_os = "macos")]
const KNOWN_MACOS_APPS: &[KnownApp] = &[
    KnownApp {
        id: "vscode",
        name: "VS Code",
        bundles: &["Visual Studio Code.app"],
        kind: "editor",
    },
    KnownApp {
        id: "cursor",
        name: "Cursor",
        bundles: &["Cursor.app"],
        kind: "editor",
    },
    KnownApp {
        id: "zed",
        name: "Zed",
        bundles: &["Zed.app"],
        kind: "editor",
    },
    KnownApp {
        id: "sublime",
        name: "Sublime Text",
        bundles: &["Sublime Text.app"],
        kind: "editor",
    },
    KnownApp {
        id: "idea",
        name: "IntelliJ IDEA",
        bundles: &[
            "IntelliJ IDEA.app",
            "IntelliJ IDEA Ultimate.app",
            "IntelliJ IDEA CE.app",
            "IntelliJ IDEA Community Edition.app",
        ],
        kind: "editor",
    },
    KnownApp {
        id: "webstorm",
        name: "WebStorm",
        bundles: &["WebStorm.app"],
        kind: "editor",
    },
    KnownApp {
        id: "pycharm",
        name: "PyCharm",
        bundles: &[
            "PyCharm.app",
            "PyCharm Professional Edition.app",
            "PyCharm CE.app",
            "PyCharm Community Edition.app",
        ],
        kind: "editor",
    },
    KnownApp {
        id: "goland",
        name: "GoLand",
        bundles: &["GoLand.app"],
        kind: "editor",
    },
    KnownApp {
        id: "xcode",
        name: "Xcode",
        bundles: &["Xcode.app"],
        kind: "editor",
    },
    KnownApp {
        id: "terminal",
        name: "终端",
        bundles: &["Terminal.app"],
        kind: "terminal",
    },
    KnownApp {
        id: "iterm",
        name: "iTerm2",
        bundles: &["iTerm.app"],
        kind: "terminal",
    },
    KnownApp {
        id: "warp",
        name: "Warp",
        bundles: &["Warp.app"],
        kind: "terminal",
    },
    KnownApp {
        id: "ghostty",
        name: "Ghostty",
        bundles: &["Ghostty.app"],
        kind: "terminal",
    },
];

#[cfg(target_os = "macos")]
fn application_folders(home: Option<&Path>) -> Vec<PathBuf> {
    let mut folders = [
        "/Applications",
        "/Applications/Utilities",
        "/System/Applications/Utilities",
    ]
    .map(PathBuf::from)
    .to_vec();
    if let Some(home) = home {
        let applications = home.join("Applications");
        folders.extend([applications.clone(), applications.join("JetBrains Toolbox")]);
    }
    folders
}

#[cfg(target_os = "macos")]
fn find_app_bundle(app: &KnownApp, folders: &[PathBuf]) -> Option<PathBuf> {
    app.bundles.iter().find_map(|bundle| {
        folders
            .iter()
            .map(|folder| folder.join(bundle))
            .find(|path| path.is_dir())
    })
}

#[cfg(target_os = "macos")]
fn application_icon(path: &Path) -> Option<String> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSWorkspace};
    use objc2_foundation::{NSDictionary, NSString};

    let workspace = NSWorkspace::sharedWorkspace();
    let icon = workspace.iconForFile(&NSString::from_str(path.to_str()?));
    let bitmap = icon
        .representations()
        .iter()
        .filter_map(|image| image.downcast::<NSBitmapImageRep>().ok())
        .min_by_key(|image| image.pixelsWide().abs_diff(64))
        .or_else(|| {
            let tiff = icon.TIFFRepresentation()?;
            NSBitmapImageRep::imageRepWithData(&tiff)
        })?;
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(format!("data:image/png;base64,{}", STANDARD.encode(png.to_vec())))
}

#[cfg(target_os = "macos")]
fn application_target<'path>(app: &KnownApp, path: &'path Path) -> &'path Path {
    if app.kind == "terminal" && path.is_file() {
        return path.parent().unwrap_or(path);
    }
    path
}

#[tauri::command]
pub async fn get_core_endpoint(app: AppHandle) -> Option<Value> {
    if let Some(remote) = app.try_state::<RemoteBackend>() {
        return remote.request(json!({ "method": "endpoint" })).ok();
    }
    read_endpoint(&app.state::<BackendHome>().0)
}

#[tauri::command]
pub fn app_version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

#[tauri::command]
pub async fn pick_folder(
    window: Window,
    default_path: Option<PathBuf>,
    title: Option<String>,
) -> Option<String> {
    let mut dialog = window.dialog().file().set_parent(&window);
    if let Some(path) = default_path.filter(|path| path.is_dir()) {
        dialog = dialog.set_directory(path);
    }
    if let Some(title) = title {
        dialog = dialog.set_title(title);
    }
    match dialog.blocking_pick_folder()? {
        FilePath::Path(path) => path.into_os_string().into_string().ok(),
        FilePath::Url(_) => None,
    }
}

#[tauri::command]
pub async fn pick_plugin(window: Window, kind: String) -> Option<String> {
    let dialog = window.dialog().file().set_parent(&window);
    let picked = if kind == "zip" {
        dialog
            .add_filter("Plugin Archive", &["zip"])
            .blocking_pick_file()?
    } else {
        dialog.blocking_pick_folder()?
    };
    match picked {
        FilePath::Path(path) => path.into_os_string().into_string().ok(),
        FilePath::Url(_) => None,
    }
}

#[tauri::command]
pub fn set_theme(window: Window, theme: &str) -> Result<(), String> {
    let theme = match theme {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    };
    window.set_theme(theme).map_err(|error| error.to_string())
}

fn system_open() -> Command {
    Command::new("/usr/bin/open")
}

pub fn open_url(url: &Url) {
    let _ = system_open().arg(url.as_str()).spawn();
}

fn open_path(path: &Path, reveal: bool) -> Result<(), String> {
    if !path.is_absolute() || !path.exists() {
        return Err("File not found".into());
    }
    let mut command = system_open();
    if reveal {
        command.arg("-R");
    }
    let status = command
        .arg(path)
        .status()
        .map_err(|error| error.to_string())?;
    if status.success() {
        Ok(())
    } else {
        Err(status.to_string())
    }
}

#[tauri::command]
pub async fn open_file(app: AppHandle, path: PathBuf) -> Result<(), String> {
    if let Some(remote) = app.try_state::<RemoteBackend>().filter(|remote| remote.files_remote()) {
        let result = remote.request(json!({ "method": "copy", "path": path }))?;
        let copy = result.as_str().ok_or("无法打开服务器上的文件")?;
        return open_path(Path::new(copy), false);
    }
    open_path(&path, false)
}

#[tauri::command]
pub async fn reveal_file(app: AppHandle, candidates: Vec<PathBuf>) -> Option<String> {
    if app.try_state::<RemoteBackend>().is_some_and(|remote| remote.files_remote()) {
        return None;
    }
    for path in candidates {
        if open_path(&path, true).is_ok() {
            return path.into_os_string().into_string().ok();
        }
    }
    None
}

#[tauri::command]
pub fn open_with_apps(handle: AppHandle) -> Vec<Value> {
    #[cfg(target_os = "macos")]
    {
        let remote = handle
            .try_state::<RemoteBackend>()
            .is_some_and(|remote| remote.files_remote());
        let home = handle.path().home_dir().ok();
        let folders = application_folders(home.as_deref());
        return KNOWN_MACOS_APPS
            .iter()
            .filter(|app| !remote || matches!(app.id, "vscode" | "cursor" | "zed"))
            .filter_map(|app| {
                let path = find_app_bundle(app, &folders)?;
                Some(json!({
                    "id": app.id,
                    "name": app.name,
                    "kind": app.kind,
                    "icon": application_icon(&path),
                }))
            })
            .collect();
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = handle;
        Vec::new()
    }
}

#[tauri::command]
pub async fn open_with(handle: AppHandle, path: PathBuf, app: String) -> Result<(), String> {
    if let Some(remote) = handle.try_state::<RemoteBackend>().filter(|remote| remote.files_remote()) {
        let result = remote.request(json!({ "method": "editor", "path": path, "app": app }))?;
        let url = result.as_str().ok_or("这个应用打不开服务器上的文件")?;
        let parsed = tauri::Url::parse(url).map_err(|error| error.to_string())?;
        if !matches!(parsed.scheme(), "vscode" | "cursor" | "zed") {
            return Err("远程编辑器地址无效".into());
        }
        return system_open()
            .arg(url)
            .status()
            .map_err(|error| error.to_string())?
            .success()
            .then_some(())
            .ok_or("无法打开远程编辑器".into());
    }
    #[cfg(target_os = "macos")]
    {
        if !path.is_absolute() || !path.exists() {
            return Err("File not found".into());
        }
        let known = KNOWN_MACOS_APPS
            .iter()
            .find(|candidate| candidate.id == app)
            .ok_or_else(|| format!("Unsupported application: {app}"))?;
        let home = handle.path().home_dir().ok();
        let bundle = find_app_bundle(known, &application_folders(home.as_deref()))
            .ok_or_else(|| format!("Application not found: {}", known.name))?;
        let status = Command::new("/usr/bin/open")
            .arg("-a")
            .arg(bundle)
            .arg(application_target(known, &path))
            .status()
            .map_err(|error| error.to_string())?;
        if status.success() {
            Ok(())
        } else {
            Err(status.to_string())
        }
    }
    #[cfg(not(target_os = "macos"))]
    Err(format!("Unsupported application: {app}"))
}

#[tauri::command]
pub fn set_badge(window: Window, count: i64) -> Result<(), String> {
    let badge = if count > 0 { Some(count) } else { None };
    window
        .set_badge_count(badge)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::open_path;
    use std::path::Path;

    #[test]
    fn rejects_relative_and_missing_paths() {
        assert!(open_path(Path::new("relative/path.txt"), false).is_err());
        assert!(open_path(Path::new("/nonexistent/rant-missing-file"), true).is_err());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn opens_a_detected_toolbox_bundle_and_keeps_terminal_targets_in_their_folder() {
        use super::{application_folders, application_target, find_app_bundle, KNOWN_MACOS_APPS};

        let directory = tempfile::tempdir().unwrap();
        let folders = application_folders(Some(directory.path()));
        assert_eq!(folders[1], Path::new("/Applications/Utilities"));
        let toolbox = directory.path().join("Applications/JetBrains Toolbox");
        assert_eq!(folders[4], toolbox);
        let bundle = toolbox.join("PyCharm Community Edition.app");
        std::fs::create_dir_all(&bundle).unwrap();
        let pycharm = KNOWN_MACOS_APPS.iter().find(|app| app.id == "pycharm").unwrap();
        assert_eq!(find_app_bundle(pycharm, &[toolbox]), Some(bundle));

        let file = directory.path().join("file with spaces.txt");
        std::fs::write(&file, "").unwrap();
        let terminal = KNOWN_MACOS_APPS.iter().find(|app| app.id == "terminal").unwrap();
        assert_eq!(application_target(terminal, &file), directory.path());
        assert_eq!(application_target(terminal, directory.path()), directory.path());
        assert_eq!(application_target(pycharm, &file), file);
    }
}
