#[cfg(target_os = "macos")]
mod application_menu;
mod backend;
#[cfg(target_os = "macos")]
mod browser;
#[cfg(target_os = "macos")]
mod browser_process;
#[cfg(target_os = "macos")]
mod browser_download;
#[cfg(target_os = "macos")]
mod browser_download_files;
#[cfg(target_os = "macos")]
mod browser_keys;
#[cfg(target_os = "macos")]
mod browser_loopback;
#[cfg(target_os = "macos")]
mod browser_plugin_store;
#[cfg(target_os = "macos")]
mod browser_preferences;
#[cfg(target_os = "macos")]
mod desktop_drop;
#[cfg(target_os = "macos")]
mod desktop_navigation;
mod desktop_pages;
#[cfg(target_os = "macos")]
mod desktop_profile;
#[cfg(target_os = "macos")]
mod desktop_update;
mod file_preview;
#[cfg(target_os = "macos")]
mod notifications;
mod os_bridge;
mod panel_windows;
mod remote_backend;
#[cfg(target_os = "macos")]
mod request_popup;
#[cfg(target_os = "macos")]
mod title_bar;
mod wallpaper;

#[cfg(feature = "ui-smoke")]
use std::{env, fs};
use tauri::{
    ipc::Invoke, webview::NewWindowResponse, AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
    Wry,
};
use tauri_plugin_dialog::DialogExt;

use crate::backend::{backend_home, start_backend, BackendHome};
use crate::remote_backend::{BundledBackend, RemoteBackend};

fn desktop_window<'app>(
    app: &'app AppHandle,
    label: &str,
    url: String,
    title: &str,
) -> WebviewWindowBuilder<'app, Wry, AppHandle> {
    let preview_host = app.state::<file_preview::FilePreview>().image_host;
    let preview_script = format!(
        "Object.defineProperty(window, '__RANT_PREVIEW_HOST', {{value: '{preview_host}'}})"
    );
    let allow_navigation =
        |url: &tauri::Url| url.scheme() == "tauri" && url.host_str() == Some("localhost");
    WebviewWindowBuilder::new(app, label, WebviewUrl::App(url.into()))
        .title(title)
        .devtools(true)
        .disable_drag_drop_handler()
        .on_navigation(allow_navigation)
        .on_new_window(|url, _| {
            if matches!(url.scheme(), "https" | "http" | "obsidian") {
                os_bridge::open_url(&url);
            }
            NewWindowResponse::Deny
        })
        .initialization_script(preview_script)
        .initialization_script(include_str!("bridge.js"))
}

fn main() {
    let invoke: fn(Invoke<Wry>) -> bool = tauri::generate_handler![
        os_bridge::get_core_endpoint,
        remote_backend::backend_access,
        remote_backend::backend_location,
        remote_backend::backend_location_set,
        remote_backend::put_dropped,
        os_bridge::app_version,
        #[cfg(target_os = "macos")]
        application_menu::set_language,
        #[cfg(target_os = "macos")]
        title_bar::title_bar_compact,
        #[cfg(target_os = "macos")]
        title_bar::title_bar_fullscreen,
        #[cfg(target_os = "macos")]
        title_bar::title_bar_drag,
        os_bridge::pick_folder,
        os_bridge::pick_plugin,
        os_bridge::set_theme,
        os_bridge::open_file,
        os_bridge::reveal_file,
        os_bridge::open_with_apps,
        os_bridge::open_with,
        #[cfg(target_os = "macos")]
        browser::browser_stage,
        #[cfg(target_os = "macos")]
        browser::browser_occluded,
        #[cfg(target_os = "macos")]
        browser::browser_shortcuts,
        #[cfg(target_os = "macos")]
        browser_preferences::browser_homepage,
        #[cfg(target_os = "macos")]
        browser_preferences::bookmark_sources,
        #[cfg(target_os = "macos")]
        browser_preferences::bookmark_read,
        #[cfg(target_os = "macos")]
        browser_preferences::bookmark_pick_html,
        #[cfg(target_os = "macos")]
        notifications::notify,
        #[cfg(target_os = "macos")]
        notifications::notification_ready,
        os_bridge::set_badge,
        wallpaper::wallpaper_get,
        wallpaper::wallpaper_pick,
        wallpaper::wallpaper_set_bytes,
        wallpaper::wallpaper_clear,
        desktop_pages::visualization_create,
        desktop_pages::visualization_remove,
        desktop_pages::plugin_page_create,
        desktop_pages::plugin_page_remove,
        file_preview::preview_create,
        file_preview::preview_remove,
        file_preview::browser_preview_create,
        panel_windows::panel_window_open,
        panel_windows::panel_window_ready,
        panel_windows::panel_window_focus,
        panel_windows::panel_window_close,
        panel_windows::panel_window_command,
        panel_windows::panel_window_handoff,
        panel_windows::panel_host_ready,
        panel_windows::panel_receipt,
        panel_windows::panel_deliver,
        panel_windows::panel_shortcut,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_default_mode,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_wanted,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_mode,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_attention,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_ready,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_layout,
        #[cfg(target_os = "macos")]
        request_popup::request_popup_open,
        #[cfg(target_os = "macos")]
        desktop_update::update_state,
        #[cfg(target_os = "macos")]
        desktop_update::update_action
    ];
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol("antumi-wallpaper", wallpaper::serve)
        .register_asynchronous_uri_scheme_protocol(
            desktop_pages::VISUALIZATION,
            desktop_pages::serve,
        )
        .register_asynchronous_uri_scheme_protocol(desktop_pages::PLUGIN, desktop_pages::serve)
        .register_asynchronous_uri_scheme_protocol(file_preview::SCHEME, file_preview::serve)
        .invoke_handler(move |request: Invoke<Wry>| {
            let webview = request.message.webview();
            let label = webview.label();
            #[cfg(target_os = "macos")]
            if label == request_popup::LABEL {
                if matches!(
                    request.message.command(),
                    "get_core_endpoint"
                        | "set_theme"
                        | "wallpaper_get"
                        | "request_popup_default_mode"
                        | "request_popup_ready"
                        | "request_popup_layout"
                        | "request_popup_open"
                ) {
                    return invoke(request);
                }
                request.resolver.reject("Unsupported approval window command");
                return true;
            }
            if label != "main" && panel_windows::panel_kind(label).is_none() {
                request
                    .resolver
                    .reject("Rant commands require a desktop interface");
                return true;
            }
            invoke(request)
        })
        .setup(|app| {
            #[cfg(target_os = "macos")]
            notifications::install(app.handle());
            #[cfg(target_os = "macos")]
            application_menu::install(app.handle(), false)?;
            #[cfg(target_os = "macos")]
            app.on_menu_event(|app, event| application_menu::action(app, event.id().as_ref()));
            let backend = app.path().resource_dir()?.join("backend");
            let home = match backend_home().and_then(|home| {
                if remote_backend::selected(&home) {
                    let home = home.canonicalize()?;
                    app.manage(RemoteBackend::start(&backend, &home)?);
                    Ok(home)
                } else {
                    start_backend(&backend, &home)
                }
            }) {
                Ok(home) => home,
                Err(error) => {
                    let handle = app.handle().clone();
                    app.dialog()
                        .message(error.to_string())
                        .title("Rant 无法启动后台")
                        .show(move |_| handle.exit(1));
                    return Ok(());
                }
            };
            app.manage(wallpaper::Wallpaper::new(&home));
            app.manage(desktop_pages::DesktopPages::default());
            app.manage(file_preview::FilePreview::default());
            app.manage(panel_windows::PanelWindows::default());
            if app.try_state::<RemoteBackend>().is_none() {
                backend::schedule_daemon_maintenance(backend.clone(), home.clone());
            }
            app.manage(BundledBackend(backend));
            app.manage(BackendHome(home));
            #[cfg(target_os = "macos")]
            app.manage(title_bar::TitleBar::default());
            let window = desktop_window(app.handle(), "main", "index.html".into(), "Rant")
                .inner_size(1280.0, 800.0)
                .min_inner_size(840.0, 560.0);
            #[cfg(target_os = "macos")]
            let window = {
                let window = window.title_bar_style(tauri::TitleBarStyle::Overlay).hidden_title(true);
                match desktop_profile::initialization_script(&app.state::<BackendHome>().0) {
                    Some(script) => window.initialization_script(script),
                    None => window,
                }
            };
            #[cfg(feature = "ui-smoke")]
            let window = match env::var_os("RANT_UI_SMOKE_SCRIPT") {
                Some(path) => window.initialization_script(fs::read_to_string(path)?),
                None => window,
            };
            let window = window.build()?;
            #[cfg(target_os = "macos")]
            {
                let home = &app.state::<BackendHome>().0;
                let backend = &app.state::<BundledBackend>().0;
                if let Err(error) = desktop_update::start(app.handle(), backend, home) {
                    eprintln!("[rant-update] {error}");
                }
            }
            #[cfg(target_os = "macos")]
            {
                desktop_navigation::install(&window)?;
                desktop_drop::install(&window)?;
                title_bar::layout(&window.as_ref().window());
                let main = window.clone();
                window.on_window_event(move |event| match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        api.prevent_close();
                        let _ = main.hide();
                    }
                    tauri::WindowEvent::Focused(true) => request_popup::main_focused(main.app_handle()),
                    tauri::WindowEvent::Resized(_) => title_bar::layout(&main.as_ref().window()),
                    _ => {}
                });
                let handle = app.handle().clone();
                let home = app.state::<BackendHome>().0.clone();
                let backend = app.path().resource_dir()?.join("backend");
                browser::launch(handle, backend, home);
            }
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("Rant failed to start")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Exit => {
                    browser_download::cancel_all();
                    if let Some(host) = app.try_state::<browser_process::BrowserHost>() {
                        host.stop();
                    }
                }
                tauri::RunEvent::Reopen { .. } => {
                    if let Some(main) = app.get_window("main") {
                        let _ = main.show();
                        let _ = main.set_focus();
                    }
                }
                _ => {}
            }
        });
}
