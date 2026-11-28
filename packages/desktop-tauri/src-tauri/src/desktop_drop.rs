use std::{cell::RefCell, collections::HashMap, path::PathBuf, sync::OnceLock};

use objc2::{
    runtime::{AnyObject, Bool, Imp, ProtocolObject, Sel},
    sel,
};
use objc2_app_kit::{NSDraggingInfo, NSPasteboardTypeFileURL, NSView};
use objc2_foundation::NSURL;
use serde_json::{json, Value};
use tauri::WebviewWindow;

type DropMethod =
    unsafe extern "C-unwind" fn(*const AnyObject, Sel, *const ProtocolObject<dyn NSDraggingInfo>) -> Bool;

static ORIGINAL_DROP: OnceLock<DropMethod> = OnceLock::new();

thread_local! {
    static VIEWS: RefCell<HashMap<usize, WebviewWindow>> = RefCell::new(HashMap::new());
}

extern "C-unwind" fn perform_drop(
    view: *const AnyObject,
    command: Sel,
    drag: *const ProtocolObject<dyn NSDraggingInfo>,
) -> Bool {
    let result = unsafe { ORIGINAL_DROP.get().expect("original WebView drop")(view, command, drag) };
    let (Some(view), Some(drag)) = (unsafe { view.as_ref() }, unsafe { drag.as_ref() }) else {
        return result;
    };
    let key = std::ptr::from_ref(view).addr();
    let window = VIEWS.with_borrow(|views| views.get(&key).cloned());
    let Some(window) = window else {
        return result;
    };
    let Some(native_view) = view.downcast_ref::<NSView>() else {
        return result;
    };
    let pasteboard = drag.draggingPasteboard();
    let Some(files) = pasteboard.pasteboardItems() else {
        return result;
    };
    let bounds = native_view.bounds();
    let point = native_view.convertPoint_fromView(drag.draggingLocation(), None);
    let y = if native_view.isFlipped() {
        point.y - bounds.origin.y
    } else {
        bounds.origin.y + bounds.size.height - point.y
    };
    let paths = (0..files.count().min(64))
        .filter_map(|index| {
            let raw = files.objectAtIndex(index).stringForType(unsafe { NSPasteboardTypeFileURL })?;
            let url = NSURL::URLWithString(&raw)?;
            if !url.isFileURL() {
                return None;
            }
            let path = PathBuf::from(url.path()?.to_string());
            if !path.is_absolute() {
                return None;
            }
            let directory = path.is_dir();
            Some(json!({"path": path, "directory": directory}))
        })
        .collect::<Vec<Value>>();
    if paths.is_empty() {
        return result;
    }
    let payload = json!({ "x": point.x - bounds.origin.x, "y": y, "paths": paths });
    let _ = window.eval(format!(
        "window.dispatchEvent(new CustomEvent('rant:native-file-drop', {{detail: {payload}}}))"
    ));
    Bool::YES
}

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let handle = window.clone();
    let label = window.label().to_owned();
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            VIEWS.with_borrow_mut(|views| views.retain(|_, view| view.label() != label));
        }
    });
    window.with_webview(move |platform| {
        let view = unsafe { &*platform.inner().cast::<AnyObject>() };
        let Some(method) = view.class().instance_methods().iter().find(|method| {
            method.name() == sel!(performDragOperation:)
        }).copied() else {
            return;
        };
        let replacement = unsafe { std::mem::transmute::<DropMethod, Imp>(perform_drop) };
        if ORIGINAL_DROP.get().is_none() {
            let original = unsafe {
                std::mem::transmute::<Imp, DropMethod>(method.implementation())
            };
            if ORIGINAL_DROP.set(original).is_err() {
                return;
            }
            unsafe {
                method.set_implementation(replacement);
            }
        } else if !std::ptr::fn_addr_eq(method.implementation(), replacement) {
            return;
        }
        let key = std::ptr::from_ref(view).addr();
        VIEWS.with_borrow_mut(|views| views.insert(key, handle));
    })
}
