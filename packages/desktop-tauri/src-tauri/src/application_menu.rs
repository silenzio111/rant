use objc2::{sel, MainThreadMarker};
use objc2_app_kit::NSApplication;
use tauri::{
    menu::{AboutMetadata, Menu, MenuItem, PredefinedMenuItem as Native, Submenu},
    AppHandle, Manager, Webview,
};

pub fn install(app: &AppHandle, english: bool) -> tauri::Result<()> {
    let label = |en, zh| if english { en } else { zh };
    let about = AboutMetadata {
        name: Some("Rant".into()),
        version: Some(app.package_info().version.to_string()),
        ..Default::default()
    };
    let application = Submenu::with_items(
        app,
        "Rant",
        true,
        &[
            &Native::about(app, Some(label("About Rant", "关于 Rant")), Some(about))?,
            &Native::separator(app)?,
            &Native::services(app, Some(label("Services", "服务")))?,
            &Native::separator(app)?,
            &Native::hide(app, Some(label("Hide Rant", "隐藏 Rant")))?,
            &Native::hide_others(app, Some(label("Hide Others", "隐藏其他")))?,
            &Native::show_all(app, Some(label("Show All", "显示全部")))?,
            &Native::separator(app)?,
            &Native::quit(app, Some(label("Quit Rant", "退出 Rant")))?,
        ],
    )?;
    let file = Submenu::with_items(
        app,
        label("File", "文件"),
        true,
        &[&Native::close_window(app, Some(label("Close Window", "关闭窗口")))?],
    )?;
    let edit = Submenu::with_items(
        app,
        label("Edit", "编辑"),
        true,
        &[
            &Native::undo(app, Some(label("Undo", "撤销")))?,
            &Native::redo(app, Some(label("Redo", "重做")))?,
            &Native::separator(app)?,
            &Native::cut(app, Some(label("Cut", "剪切")))?,
            &Native::copy(app, Some(label("Copy", "复制")))?,
            &Native::paste(app, Some(label("Paste", "粘贴")))?,
            &MenuItem::with_id(app, "rant-paste-plain", label("Paste and Match Style", "粘贴并匹配样式"), true, Some("Cmd+Shift+V"))?,
            &MenuItem::with_id(app, "rant-delete", label("Delete", "删除"), true, None::<&str>)?,
            &Native::separator(app)?,
            &Native::select_all(app, Some(label("Select All", "全选")))?,
        ],
    )?;
    let view = Submenu::with_items(
        app,
        label("View", "视图"),
        true,
        &[
            &MenuItem::with_id(app, "rant-reload", label("Reload", "重新加载"), true, Some("Cmd+R"))?,
            &MenuItem::with_id(app, "rant-reload-uncached", label("Force Reload", "强制重新加载"), true, Some("Cmd+Shift+R"))?,
            &MenuItem::with_id(app, "rant-inspect", label("Toggle Developer Tools", "切换开发者工具"), true, Some("Cmd+Alt+I"))?,
            &Native::separator(app)?,
            &MenuItem::with_id(app, "rant-zoom-reset", label("Actual Size", "实际大小"), true, Some("Cmd+0"))?,
            &MenuItem::with_id(app, "rant-zoom-in", label("Zoom In", "放大"), true, Some("Cmd+Equal"))?,
            &MenuItem::with_id(app, "rant-zoom-out", label("Zoom Out", "缩小"), true, Some("Cmd+Minus"))?,
            &Native::separator(app)?,
            &Native::fullscreen(app, Some(label("Toggle Full Screen", "切换全屏")))?,
        ],
    )?;
    let windows = Submenu::with_items(
        app,
        label("Window", "窗口"),
        true,
        &[
            &Native::minimize(app, Some(label("Minimize", "最小化")))?,
            &Native::maximize(app, Some(label("Zoom", "缩放")))?,
            &Native::separator(app)?,
            &MenuItem::with_id(app, "rant-front", label("Bring All to Front", "全部前置"), true, None::<&str>)?,
        ],
    )?;
    app.set_menu(Menu::with_items(app, &[&application, &file, &edit, &view, &windows])?)?;
    windows.set_as_windows_menu_for_nsapp()?;
    Ok(())
}

pub fn action(app: &AppHandle, id: &str) {
    if matches!(id, "rant-paste-plain" | "rant-delete" | "rant-front") {
        if let Some(main) = MainThreadMarker::new() {
            let application = NSApplication::sharedApplication(main);
            match id {
                "rant-front" => application.arrangeInFront(None),
                _ => {
                    let selector = if id == "rant-paste-plain" {
                        sel!(pasteAsPlainText:)
                    } else {
                        sel!(deleteBackward:)
                    };
                    unsafe { application.sendAction_to_from(selector, None, None) };
                }
            }
        }
        return;
    }
    let Some(window) = app.get_focused_window() else {
        return;
    };
    let Some(view) = app.get_webview(window.label()) else {
        return;
    };
    match id {
        "rant-reload" => { let _ = view.reload(); }
        "rant-reload-uncached" => {
            let _ = view.with_webview(|platform| {
                let view = unsafe { &*platform.inner().cast::<objc2_web_kit::WKWebView>() };
                unsafe { view.reloadFromOrigin() };
            });
        }
        "rant-inspect" => {
            if view.is_devtools_open() {
                view.close_devtools();
            } else {
                view.open_devtools();
            }
        }
        "rant-zoom-reset" | "rant-zoom-in" | "rant-zoom-out" => {
            let adjustment = match id {
                "rant-zoom-in" => Some(1.1),
                "rant-zoom-out" => Some(1. / 1.1),
                _ => None,
            };
            let _ = view.with_webview(move |platform| {
                let view = unsafe { &*platform.inner().cast::<objc2_web_kit::WKWebView>() };
                let previous = unsafe { view.pageZoom() };
                let zoom = adjustment.map_or(1., |factor| previous * factor);
                unsafe { view.setPageZoom(zoom.clamp(0.5, 2.)) };
            });
        }
        _ => {}
    }
}

#[tauri::command]
pub fn set_language(app: AppHandle, view: Webview, locale: &str) -> Result<(), String> {
    if view.label() != "main" || !matches!(locale, "zh-CN" | "en") {
        return Ok(());
    }
    install(&app, locale == "en").map_err(|error| error.to_string())
}
