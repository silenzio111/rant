use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::UNIX_EPOCH,
};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use tauri::{
    http::{Request, Response},
    Manager, State, UriSchemeContext, UriSchemeResponder, Window, Wry,
};
use tauri_plugin_dialog::{DialogExt, FilePath};

const MAX_BYTES: usize = 20 * 1024 * 1024;

pub struct Wallpaper {
    directory: PathBuf,
    lock: Mutex<()>,
}

impl Wallpaper {
    pub fn new(home: &Path) -> Self {
        Self {
            directory: home.join("wallpaper"),
            lock: Mutex::new(()),
        }
    }

    fn path(&self) -> PathBuf {
        self.directory.join("image")
    }

    fn read(&self) -> Option<(Value, &'static str, Vec<u8>)> {
        let _guard = self.lock.lock().ok()?;
        let path = self.path();
        let info = fs::symlink_metadata(&path).ok()?;
        if !info.is_file() || info.len() > MAX_BYTES as u64 {
            return None;
        }
        let bytes = read_image(&path).ok()?;
        let (ext, mime) = image_type(&bytes)?;
        let timestamp = info.modified().ok()?.duration_since(UNIX_EPOCH).ok()?;
        let asset = json!({
            "ext": ext,
            "version": format!("{}-{}", timestamp.as_nanos(), bytes.len()),
            "size": bytes.len()
        });
        Some((asset, mime, bytes))
    }

    fn write(&self, bytes: &[u8]) -> Result<Value, &'static str> {
        if bytes.is_empty() {
            return Err("invalid-file");
        }
        if bytes.len() > MAX_BYTES {
            return Err("too-large");
        }
        let (ext, _) = image_type(bytes).ok_or("unsupported-format")?;
        let _guard = self.lock.lock().map_err(|_| "read-failed")?;
        fs::create_dir_all(&self.directory).map_err(|_| "read-failed")?;
        let path = self.path();
        let temp = self
            .directory
            .join(format!("image.{}.tmp", std::process::id()));
        let mut file = OpenOptions::new()
            .create_new(true)
            .write(true)
            .open(&temp)
            .map_err(|_| "read-failed")?;
        let mut save = || -> io::Result<_> {
            file.write_all(bytes)?;
            let timestamp = file
                .metadata()?
                .modified()?
                .duration_since(UNIX_EPOCH)
                .map_err(io::Error::other)?;
            fs::rename(&temp, &path)?;
            Ok(timestamp)
        };
        let timestamp = save()
            .inspect_err(|_| {
                let _ = fs::remove_file(&temp);
            })
            .map_err(|_| "read-failed")?;
        Ok(json!({
            "ext": ext,
            "version": format!("{}-{}", timestamp.as_nanos(), bytes.len()),
            "size": bytes.len()
        }))
    }

    fn clear(&self) -> bool {
        let Ok(_guard) = self.lock.lock() else {
            return false;
        };
        match fs::remove_file(self.path()) {
            Ok(()) => true,
            Err(error) => error.kind() == io::ErrorKind::NotFound,
        }
    }
}

fn read_image(path: &Path) -> Result<Vec<u8>, &'static str> {
    let file = File::open(path).map_err(|_| "read-failed")?;
    let info = file.metadata().map_err(|_| "read-failed")?;
    if !info.is_file() || info.len() == 0 {
        return Err("invalid-file");
    }
    if info.len() > MAX_BYTES as u64 {
        return Err("too-large");
    }
    let mut bytes = Vec::with_capacity(info.len() as usize);
    file.take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "read-failed")?;
    if bytes.len() > MAX_BYTES {
        return Err("too-large");
    }
    Ok(bytes)
}

fn image_type(bytes: &[u8]) -> Option<(&'static str, &'static str)> {
    if bytes.len() < 12 {
        return None;
    }
    match bytes {
        [0x89, b'P', b'N', b'G', b'\r', b'\n', 0x1a, b'\n', ..] => Some(("png", "image/png")),
        [0xff, 0xd8, 0xff, ..] => Some(("jpg", "image/jpeg")),
        [b'G', b'I', b'F', b'8', b'7' | b'9', b'a', ..] => Some(("gif", "image/gif")),
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => {
            Some(("webp", "image/webp"))
        }
        [_, _, _, _, b'f', b't', b'y', b'p', ..] => {
            let box_size = u32::from_be_bytes(bytes[..4].try_into().ok()?) as usize;
            let brands = bytes.get(8..box_size.min(bytes.len()).min(64))?;
            if brands.len() < 8 {
                return None;
            }
            std::iter::once(&brands[..4])
                .chain(brands[8..].chunks_exact(4))
                .any(|brand| matches!(brand, b"avif" | b"avis"))
                .then_some(("avif", "image/avif"))
        }
        _ => None,
    }
}

fn result(value: Result<Value, &'static str>) -> Value {
    match value {
        Ok(wallpaper) => json!({"ok": true, "wallpaper": wallpaper}),
        Err(reason) => json!({"ok": false, "reason": reason}),
    }
}

#[tauri::command]
pub async fn wallpaper_get(wallpaper: State<'_, Wallpaper>) -> Result<Option<Value>, ()> {
    Ok(wallpaper.read().map(|(asset, _, _)| asset))
}

#[tauri::command]
pub async fn wallpaper_pick(
    window: Window,
    wallpaper: State<'_, Wallpaper>,
    locale: Option<String>,
) -> Result<Value, ()> {
    let title = if locale.as_deref() == Some("en") {
        "Choose background image"
    } else {
        "选择背景图片"
    };
    let file = window
        .dialog()
        .file()
        .set_parent(&window)
        .set_title(title)
        .add_filter(title, &["png", "jpg", "jpeg", "webp", "gif", "avif"])
        .blocking_pick_file();
    let output = match file {
        Some(FilePath::Path(path)) => read_image(&path).and_then(|bytes| wallpaper.write(&bytes)),
        _ => Err("canceled"),
    };
    Ok(result(output))
}

#[tauri::command]
pub async fn wallpaper_set_bytes(
    data: String,
    wallpaper: State<'_, Wallpaper>,
) -> Result<Value, ()> {
    if data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Ok(result(Err("too-large")));
    }
    let bytes = STANDARD.decode(data).map_err(|_| "invalid-file");
    Ok(result(bytes.and_then(|bytes| wallpaper.write(&bytes))))
}

#[tauri::command]
pub async fn wallpaper_clear(wallpaper: State<'_, Wallpaper>) -> Result<bool, ()> {
    Ok(wallpaper.clear())
}

pub fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let allowed = (context.webview_label() == "main"
        || crate::panel_windows::panel_kind(context.webview_label()).is_some())
        && request.method() == "GET"
        && request.uri().host() == Some("current")
        && request.uri().path() == "/image";
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let content = allowed
            .then(|| app.try_state::<Wallpaper>())
            .flatten()
            .and_then(|wallpaper| wallpaper.read());
        let (status, mime, bytes) = match content {
            Some((_, mime, bytes)) => (200, mime, bytes),
            None => (404, "text/plain", Vec::new()),
        };
        responder.respond(
            Response::builder()
                .status(status)
                .header("content-type", mime)
                .header("cache-control", "no-store")
                .header("content-security-policy", "default-src 'none'")
                .header("x-content-type-options", "nosniff")
                .body(bytes)
                .expect("valid wallpaper response"),
        );
    });
}
