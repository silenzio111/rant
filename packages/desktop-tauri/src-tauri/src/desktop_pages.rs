use std::{collections::HashMap, sync::Mutex};

use base64::{engine::general_purpose::STANDARD, Engine};
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use tauri::{
    http::{Request, Response},
    Manager, State, UriSchemeContext, UriSchemeResponder, Url, Wry,
};
use uuid::Uuid;

pub const VISUALIZATION: &str = "antumi-visualization";
pub const PLUGIN: &str = "antumi-plugin";
const VISUALIZATION_LIMIT: usize = 6_000_000;
const VISUALIZATION_TOTAL: usize = 32_000_000;
const PLUGIN_LIMIT: usize = 8 * 1024 * 1024;
const PLUGIN_TOTAL: usize = 32 * 1024 * 1024;

const VISUALIZATION_POLICY: &str = concat!(
    "default-src 'none'; script-src 'unsafe-inline' ",
    "blob: data: https://persistent.oaistatic.com/plugins/visualize/ https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com; ",
    "style-src 'unsafe-inline' blob: data: https://persistent.oaistatic.com/plugins/visualize/ https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com; ",
    "img-src blob: data: https://persistent.oaistatic.com/plugins/visualize/ https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com; ",
    "font-src blob: data: https://persistent.oaistatic.com/plugins/visualize/ https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com; ",
    "media-src blob: data: https://persistent.oaistatic.com/plugins/visualize/ https://cdnjs.cloudflare.com https://cdn.jsdelivr.net https://esm.sh https://fonts.bunny.net https://fonts.googleapis.com https://fonts.gstatic.com https://unpkg.com; ",
    "connect-src blob: data:; worker-src blob:; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'"
);
const PLUGIN_POLICY: &str = "default-src 'none'; script-src antumi-plugin:; style-src antumi-plugin: 'unsafe-inline'; img-src antumi-plugin: https: data: blob:; media-src antumi-plugin: https:; connect-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

struct Bundle {
    files: HashMap<String, Vec<u8>>,
    bytes: usize,
}

#[derive(Default)]
pub struct DesktopPages {
    visualizations: Mutex<HashMap<Uuid, String>>,
    plugins: Mutex<HashMap<Uuid, Bundle>>,
}

impl DesktopPages {
    pub fn clear(&self) {
        if let Ok(mut documents) = self.visualizations.lock() {
            documents.clear();
        }
        if let Ok(mut plugins) = self.plugins.lock() {
            plugins.clear();
        }
    }
}

#[derive(Deserialize)]
pub struct PluginFile {
    path: String,
    base64: String,
}

#[derive(Deserialize)]
pub struct PluginFiles {
    entry: String,
    files: Vec<PluginFile>,
}

fn valid_path(path: &str) -> bool {
    path.encode_utf16().count() <= 240
        && !path.contains(['\\', '\0'])
        && path
            .split('/')
            .all(|segment| !matches!(segment, "" | "." | ".."))
}

fn plugin_type(path: &str) -> Option<&'static str> {
    Some(
        match path.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
            "html" => "text/html; charset=utf-8",
            "js" | "mjs" => "text/javascript; charset=utf-8",
            "css" => "text/css; charset=utf-8",
            "json" => "application/json",
            "svg" => "image/svg+xml",
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "webp" => "image/webp",
            "gif" => "image/gif",
            "txt" => "text/plain; charset=utf-8",
            _ => return None,
        },
    )
}

#[tauri::command]
pub fn visualization_create(
    pages: State<'_, DesktopPages>,
    document: String,
) -> Result<String, &'static str> {
    let mut documents = pages
        .visualizations
        .lock()
        .map_err(|_| "Visualization unavailable")?;
    if document.len() > VISUALIZATION_LIMIT
        || documents.values().map(String::len).sum::<usize>() + document.len() > VISUALIZATION_TOTAL
    {
        return Err("Visualization documents are too large");
    }
    let id = Uuid::new_v4();
    documents.insert(id, document);
    Ok(format!("{VISUALIZATION}://document/{id}"))
}

#[tauri::command]
pub fn visualization_remove(pages: State<'_, DesktopPages>, url: Url) {
    if url.scheme() == VISUALIZATION && url.host_str() == Some("document") {
        if let (Ok(id), Ok(mut documents)) = (
            Uuid::parse_str(url.path().trim_start_matches('/')),
            pages.visualizations.lock(),
        ) {
            documents.remove(&id);
        }
    }
}

#[tauri::command]
pub fn plugin_page_create(
    pages: State<'_, DesktopPages>,
    files: PluginFiles,
) -> Result<String, &'static str> {
    if files.files.len() > 256 || !valid_path(&files.entry) {
        return Err("Invalid plugin page");
    }
    let mut bundle = Bundle {
        files: HashMap::new(),
        bytes: 0,
    };
    for file in files.files {
        if !valid_path(&file.path) || bundle.files.contains_key(&file.path) {
            return Err("Invalid plugin page file path");
        }
        if file.base64.len() > (PLUGIN_LIMIT - bundle.bytes).div_ceil(3) * 4 {
            return Err("Plugin page is too large");
        }
        let bytes = STANDARD
            .decode(file.base64)
            .map_err(|_| "Invalid plugin page file")?;
        bundle.bytes += bytes.len();
        if bundle.bytes > PLUGIN_LIMIT {
            return Err("Plugin page is too large");
        }
        bundle.files.insert(file.path, bytes);
    }
    if !bundle.files.contains_key(&files.entry) {
        return Err("Plugin page has no entry");
    }
    let mut plugins = pages
        .plugins
        .lock()
        .map_err(|_| "Plugin pages unavailable")?;
    if plugins.values().map(|page| page.bytes).sum::<usize>() + bundle.bytes > PLUGIN_TOTAL {
        return Err("Plugin pages are too large");
    }
    let id = Uuid::new_v4();
    let mut url =
        Url::parse(&format!("{PLUGIN}://{id}/")).map_err(|_| "Invalid plugin page URL")?;
    url.path_segments_mut()
        .map_err(|_| "Invalid plugin page URL")?
        .pop_if_empty()
        .extend(files.entry.split('/'));
    plugins.insert(id, bundle);
    Ok(url.into())
}

#[tauri::command]
pub fn plugin_page_remove(pages: State<'_, DesktopPages>, url: Url) {
    if url.scheme() == PLUGIN {
        if let (Some(id), Ok(mut plugins)) = (
            url.host_str().and_then(|host| Uuid::parse_str(host).ok()),
            pages.plugins.lock(),
        ) {
            plugins.remove(&id);
        }
    }
}

fn resource(pages: &DesktopPages, url: &tauri::http::Uri) -> Option<(&'static str, Vec<u8>)> {
    let host = url.host()?;
    let path = url.path().strip_prefix('/')?;
    match url.scheme_str()? {
        VISUALIZATION if host == "document" => {
            let id = Uuid::parse_str(path).ok()?;
            let documents = pages.visualizations.lock().ok()?;
            Some((
                "text/html; charset=utf-8",
                documents.get(&id)?.as_bytes().to_vec(),
            ))
        }
        PLUGIN => {
            let id = Uuid::parse_str(host).ok()?;
            let path = percent_decode_str(path).decode_utf8().ok()?;
            if !valid_path(&path) {
                return None;
            }
            let plugins = pages.plugins.lock().ok()?;
            Some((
                plugin_type(&path)?,
                plugins.get(&id)?.files.get(path.as_ref())?.clone(),
            ))
        }
        _ => None,
    }
}

pub fn serve(
    context: UriSchemeContext<'_, Wry>,
    request: Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    let uri = request.uri();
    let mut content = None;
    if context.webview_label() == "main" && request.method() == "GET" {
        if let Some(pages) = context.app_handle().try_state::<DesktopPages>() {
            content = resource(&pages, uri);
        }
    }
    let (status, mime, bytes) = match content {
        Some((mime, bytes)) => (200, mime, bytes),
        None => (404, "text/plain", Vec::new()),
    };
    let policy = match uri.scheme_str() {
        Some(VISUALIZATION) => VISUALIZATION_POLICY,
        Some(PLUGIN) => PLUGIN_POLICY,
        _ => "default-src 'none'",
    };
    responder.respond(
        Response::builder()
            .status(status)
            .header("content-type", mime)
            .header(
                "content-security-policy",
                format!("sandbox allow-scripts; {policy}"),
            )
            .header("cache-control", "no-store")
            .header("x-content-type-options", "nosniff")
            .header("referrer-policy", "no-referrer")
            .body(bytes)
            .expect("valid desktop page response"),
    );
}
