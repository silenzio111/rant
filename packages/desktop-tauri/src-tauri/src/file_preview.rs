use std::{
    collections::HashMap,
    fs::{self, File},
    io::Read,
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

use percent_encoding::percent_decode_str;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::json;
use tauri::{
    http::{Request, Response},
    AppHandle, Manager, State, UriSchemeContext, UriSchemeResponder, Url, Wry,
};
use uuid::Uuid;

use crate::remote_backend::RemoteBackend;

pub const SCHEME: &str = "antumi-preview";
const MAX_BYTES: u64 = 32 * 1024 * 1024;
const MAX_GRANTS: usize = 512;
const POLICY: &str = "sandbox allow-scripts; default-src 'none'; style-src antumi-preview: 'unsafe-inline'; img-src antumi-preview: data: blob:; font-src antumi-preview: data:; script-src antumi-preview: 'unsafe-inline'; media-src antumi-preview: data: blob:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

struct Grant {
    directory: PathBuf,
    browser: Option<BrowserPreview>,
}

struct BrowserPreview {
    entry: PathBuf,
    conversation_id: String,
    webview: Option<String>,
}

pub struct FilePreview {
    pub image_host: Uuid,
    grants: Mutex<HashMap<Uuid, Grant>>,
}

impl Default for FilePreview {
    fn default() -> Self {
        Self {
            image_host: Uuid::new_v4(),
            grants: Mutex::default(),
        }
    }
}

impl FilePreview {
    pub fn clear(&self) {
        if let Ok(mut grants) = self.grants.lock() {
            grants.retain(|_, grant| grant.browser.is_some());
        }
    }

    fn browser_token(url: &Url) -> Option<Uuid> {
        if url.scheme() != SCHEME {
            return None;
        }
        Uuid::parse_str(url.host_str()?).ok()
    }

    pub fn browser_url(&self, url: &Url, webview: &str) -> bool {
        let token = Self::browser_token(url);
        self.grants.lock().ok().is_some_and(|grants| {
            token
                .and_then(|token| grants.get(&token))
                .and_then(|grant| grant.browser.as_ref())
                .is_some_and(|preview| preview.webview.as_deref() == Some(webview))
        })
    }

    pub fn assign_browser_url(&self, url: &Url, webview: &str) -> bool {
        let Some(token) = Self::browser_token(url) else {
            return false;
        };
        let Ok(mut grants) = self.grants.lock() else {
            return false;
        };
        let Some(preview) = grants
            .get_mut(&token)
            .and_then(|grant| grant.browser.as_mut())
        else {
            return false;
        };
        if let Some(owner) = &preview.webview {
            return owner == webview;
        }
        preview.webview = Some(webview.to_owned());
        true
    }

    pub fn close_browser(&self, webview: &str) {
        if let Ok(mut grants) = self.grants.lock() {
            grants.retain(|_, grant| {
                grant
                    .browser
                    .as_ref()
                    .and_then(|preview| preview.webview.as_deref())
                    != Some(webview)
            });
        }
    }
}

fn image_type(path: &Path) -> Option<&'static str> {
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "webp" => "image/webp",
            "ico" => "image/x-icon",
            "avif" => "image/avif",
            "bmp" => "image/bmp",
            _ => return None,
        },
    )
}

fn asset_type(path: &Path) -> Option<&'static str> {
    if let Some(mime) = image_type(path) {
        return Some(mime);
    }
    Some(
        match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
            "html" | "htm" => "text/html; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "json" => "application/json",
            "txt" => "text/plain; charset=utf-8",
            "woff" => "font/woff",
            "woff2" => "font/woff2",
            "ttf" => "font/ttf",
            "otf" => "font/otf",
            "mp4" => "video/mp4",
            "webm" => "video/webm",
            "mp3" => "audio/mpeg",
            "wav" => "audio/wav",
            _ => return None,
        },
    )
}

#[tauri::command]
pub async fn preview_create(
    app: AppHandle,
    preview: State<'_, FilePreview>,
    path: PathBuf,
) -> Result<String, &'static str> {
    create(&app, &preview, &path, None)
}

#[tauri::command]
pub async fn browser_preview_create(
    app: AppHandle,
    preview: State<'_, FilePreview>,
    path: PathBuf,
    conversation_id: String,
) -> Result<String, &'static str> {
    create(&app, &preview, &path, Some(conversation_id))
}

fn create(
    app: &AppHandle,
    preview: &FilePreview,
    path: &Path,
    conversation_id: Option<String>,
) -> Result<String, &'static str> {
    if !path.is_absolute() {
        return Err("Invalid preview path");
    }
    let real = if let Some(remote) = app.try_state::<RemoteBackend>().filter(|remote| remote.files_remote()) {
        let (real, _) = remote_file(&remote, path, None).ok_or("Preview file not found")?;
        real
    } else {
        let real = path.canonicalize().map_err(|_| "Preview file not found")?;
        let info = fs::metadata(&real).map_err(|_| "Preview file not found")?;
        if !info.is_file() || info.len() > MAX_BYTES {
            return Err("Unsupported preview file");
        }
        real
    };
    if asset_type(&real).is_none() {
        return Err("Unsupported preview file");
    }
    let directory = real.parent().ok_or("Invalid preview directory")?.to_owned();
    let name = real
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid preview file name")?;
    let mut grants = preview.grants.lock().map_err(|_| "Preview unavailable")?;
    let existing = conversation_id.as_ref().and_then(|conversation_id| {
        grants.iter().find_map(|(token, grant)| {
            let browser = grant.browser.as_ref()?;
            (browser.entry == real && &browser.conversation_id == conversation_id).then_some(*token)
        })
    });
    let token = if let Some(token) = existing {
        token
    } else {
        if grants.len() >= MAX_GRANTS {
            return Err("Too many file previews");
        }
        Uuid::new_v4()
    };
    let mut url = Url::parse(&format!("{SCHEME}://{token}/")).map_err(|_| "Invalid preview URL")?;
    url.path_segments_mut()
        .map_err(|_| "Invalid preview URL")?
        .pop_if_empty()
        .push(name);
    grants.entry(token).or_insert_with(|| Grant {
        directory,
        browser: conversation_id.map(|conversation_id| BrowserPreview {
            entry: real,
            conversation_id,
            webview: None,
        }),
    });
    Ok(url.into())
}

#[tauri::command]
pub fn preview_remove(preview: State<'_, FilePreview>, url: Url) {
    if url.scheme() == SCHEME {
        if let (Some(token), Ok(mut grants)) = (
            url.host_str().and_then(|host| Uuid::parse_str(host).ok()),
            preview.grants.lock(),
        ) {
            grants.remove(&token);
        }
    }
}

fn lookup(preview: &FilePreview, token: Uuid, url_path: &str) -> Option<(PathBuf, Option<PathBuf>)> {
    let path = percent_decode_str(url_path).decode_utf8().ok()?;
    let path = Path::new(path.as_ref());
    if token == preview.image_host {
        if !path.is_absolute() {
            return None;
        }
        return Some((path.to_owned(), None));
    }
    let directory = preview.grants.lock().ok()?.get(&token)?.directory.clone();
    let relative = path.strip_prefix("/").ok()?;
    if !relative
        .components()
        .all(|part| matches!(part, Component::Normal(_)))
    {
        return None;
    }
    Some((directory.join(relative), Some(directory)))
}

fn remote_file(remote: &RemoteBackend, path: &Path, directory: Option<&Path>) -> Option<(PathBuf, Vec<u8>)> {
    let found = remote.request(json!({ "method": "read", "path": path, "directory": directory, "bytes": MAX_BYTES })).ok()?;
    let real = PathBuf::from(found["path"].as_str()?);
    if !real.is_absolute() || directory.is_some_and(|directory| !real.starts_with(directory)) {
        return None;
    }
    let bytes = STANDARD.decode(found["data"].as_str()?).ok()?;
    (bytes.len() as u64 <= MAX_BYTES).then_some((real, bytes))
}

fn load(
    app: &AppHandle,
    preview: &FilePreview,
    url: &tauri::http::Uri,
    browser: Option<&str>,
) -> Option<(&'static str, Vec<u8>)> {
    let token = Uuid::parse_str(url.host()?).ok()?;
    if let Some(webview) = browser {
        let grants = preview.grants.lock().ok()?;
        if grants.get(&token)?.browser.as_ref()?.webview.as_deref() != Some(webview) {
            return None;
        }
    }
    let (path, directory) = lookup(preview, token, url.path())?;
    let identify = if directory.is_some() { asset_type } else { image_type };
    if let Some(remote) = app.try_state::<RemoteBackend>().filter(|remote| remote.files_remote()) {
        let (real, bytes) = remote_file(&remote, &path, directory.as_deref())?;
        return Some((identify(&real)?, bytes));
    }
    let path = path.canonicalize().ok()?;
    if directory.is_some_and(|directory| !path.starts_with(directory)) {
        return None;
    }
    let mime = identify(&path)?;
    let info = fs::metadata(&path).ok()?;
    if !info.is_file() || info.len() > MAX_BYTES {
        return None;
    }
    let file = File::open(path).ok()?;
    let mut bytes = Vec::with_capacity(info.len() as usize);
    file.take(MAX_BYTES + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= MAX_BYTES).then_some((mime, bytes))
}

pub fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let browser = context
        .webview_label()
        .starts_with("browser-")
        .then(|| context.webview_label().to_owned());
    let allowed = (context.webview_label() == "main"
        || crate::panel_windows::panel_kind(context.webview_label()).is_some()
        || browser.is_some())
        && request.method() == "GET";
    let app = context.app_handle().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let resource = allowed
            .then(|| app.try_state::<FilePreview>())
            .flatten()
            .and_then(|preview| load(&app, &preview, request.uri(), browser.as_deref()));
        let (status, mime, bytes) = match resource {
            Some((mime, bytes)) => (200, mime, bytes),
            None => (404, "text/plain", Vec::new()),
        };
        responder.respond(
            Response::builder()
                .status(status)
                .header("content-type", mime)
                .header("content-security-policy", POLICY)
                .header("cache-control", "no-store")
                .header("x-content-type-options", "nosniff")
                .header("referrer-policy", "no-referrer")
                .body(bytes)
                .expect("valid file preview response"),
        );
    });
}
