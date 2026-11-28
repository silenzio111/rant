use std::{cell::RefCell, ptr::NonNull};

use block2::RcBlock;
use objc2::{rc::Retained, runtime::AnyObject, sel, MainThreadMarker};
use objc2_app_kit::{
    NSEvent, NSEventMask, NSScreen, NSStatusWindowLevel, NSWindow, NSWindowCollectionBehavior,
};
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSSize};
use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Webview, Window};

pub const LABEL: &str = "request-popup";
const WIDTH: f64 = 500.;

#[derive(Clone, Copy)]
struct Placement {
    frame: NSRect,
    notch: Option<NSSize>,
}

#[derive(Default)]
struct Popup {
    always: bool,
    wanted: bool,
    wanted_revision: u64,
    ready: bool,
    unseen: Vec<String>,
    placement: Option<Placement>,
    hit_area: Option<HitArea>,
    mouse_monitors: Vec<Retained<AnyObject>>,
}

#[derive(Clone, Copy, Deserialize)]
pub struct HitArea {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

thread_local! {
    static POPUP: RefCell<Popup> = RefCell::new(Popup::default());
}

fn contains(rect: NSRect, point: NSPoint) -> bool {
    (rect.origin.x..rect.origin.x + rect.size.width).contains(&point.x)
        && (rect.origin.y..rect.origin.y + rect.size.height).contains(&point.y)
}

fn display(always: bool) -> Option<Placement> {
    let screens = NSScreen::screens(MainThreadMarker::new()?);
    let pointer = NSEvent::mouseLocation();
    let mut fallback = None;
    for index in 0..screens.count() {
        let screen = screens.objectAtIndex(index);
        let frame = screen.frame();
        let notch = if screen.respondsToSelector(sel!(auxiliaryTopLeftArea)) {
            let height = screen.safeAreaInsets().top;
            let left = screen.auxiliaryTopLeftArea();
            let right = screen.auxiliaryTopRightArea();
            let width = right.origin.x - (left.origin.x + left.size.width);
            (height > 0. && width > 0.).then_some(NSSize::new(width, height))
        } else {
            None
        };
        let placement = Placement { frame, notch };
        if (always && notch.is_some()) || (!always && contains(frame, pointer)) {
            return Some(placement);
        }
        fallback = fallback.or(Some(placement));
    }
    fallback
}

fn transmit(app: &AppHandle) {
    let Some(view) = app.get_webview(LABEL) else {
        return;
    };
    let state = POPUP.with_borrow(|popup| {
        if !popup.ready {
            return None;
        }
        Some(json!({
            "wanted": popup.wanted,
            "wantedRevision": popup.wanted_revision,
            "unseen": popup.unseen,
            "geometry": {
                "island": true,
                "notch": popup.placement.and_then(|placement| placement.notch).map(|size|
                    json!({ "width": size.width, "height": size.height }))
            }
        }))
    });
    if let Some(state) = state {
        let _ = view.eval(format!(
            "window.dispatchEvent(new CustomEvent('rant:request-popup-state', {{detail: {state}}}))"
        ));
    }
}

fn with_native(window: &Window, callback: impl FnOnce(&NSWindow)) {
    if MainThreadMarker::new().is_some() {
        if let Ok(handle) = window.ns_window() {
            callback(unsafe { &*handle.cast::<NSWindow>() });
        }
    }
}

fn update_pointer(app: &AppHandle) {
    let Some(window) = app.get_window(LABEL) else {
        return;
    };
    with_native(&window, |native| {
        if !native.isVisible() {
            return;
        }
        let bounds = native.frame();
        let area = POPUP.with_borrow(|popup| popup.hit_area);
        let hit = area.is_some_and(|area| {
            let target = NSRect::new(
                NSPoint::new(
                    bounds.origin.x + area.x,
                    bounds.origin.y + bounds.size.height - area.y - area.height,
                ),
                NSSize::new(area.width, area.height),
            );
            contains(bounds, NSEvent::mouseLocation()) && contains(target, NSEvent::mouseLocation())
        });
        native.setIgnoresMouseEvents(!hit);
    });
}

fn watch_pointer(app: &AppHandle) {
    let global_app = app.clone();
    let local_app = app.clone();
    let global = RcBlock::new(move |_: NonNull<NSEvent>| update_pointer(&global_app));
    let local = RcBlock::new(move |event: NonNull<NSEvent>| {
        update_pointer(&local_app);
        event.as_ptr()
    });
    let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseDragged;
    let outside = NSEvent::addGlobalMonitorForEventsMatchingMask_handler(mask, &global);
    let inside = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local) };
    POPUP.with_borrow_mut(|popup| popup.mouse_monitors.extend(outside.into_iter().chain(inside)));
}

fn reconcile(app: &AppHandle) -> Result<(), String> {
    let up = POPUP.with_borrow_mut(|popup| {
        let up = popup.wanted || popup.always;
        if !up {
            popup.placement = None;
        }
        if up && popup.placement.is_none() {
            popup.placement = display(popup.always);
        }
        up
    });
    if !up {
        if let Some(window) = app.get_window(LABEL) {
            let _ = window.hide();
        }
    } else if app.get_window(LABEL).is_none() {
        let builder = crate::desktop_window(app, LABEL, "index.html#request-popup".into(), "Rant")
            .inner_size(WIDTH, 200.)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .resizable(false)
            .minimizable(false)
            .maximizable(false)
            .visible(false)
            .focused(false);
        #[cfg(feature = "ui-smoke")]
        let builder = match std::env::var_os("RANT_UI_POPUP_SMOKE_SCRIPT") {
            Some(path) => builder.initialization_script(
                std::fs::read_to_string(path).map_err(|error| error.to_string())?,
            ),
            None => builder,
        };
        let popup = builder.build().map_err(|error| error.to_string())?;
        if let Err(error) = crate::desktop_navigation::install(&popup) {
            let _ = popup.destroy();
            return Err(error.to_string());
        }
        popup.on_window_event(|event| {
            if matches!(event, tauri::WindowEvent::Destroyed) {
                POPUP.with_borrow_mut(|popup| {
                    popup.ready = false;
                    for monitor in popup.mouse_monitors.drain(..) {
                        unsafe { NSEvent::removeMonitor(&monitor) };
                    }
                });
                crate::desktop_navigation::uninstall(LABEL);
            }
        });
        if let Some(window) = app.get_window(LABEL) {
            with_native(&window, |native| {
                native.setLevel(NSStatusWindowLevel);
                native.setHidesOnDeactivate(false);
                native.setCollectionBehavior(
                    NSWindowCollectionBehavior::CanJoinAllSpaces
                        | NSWindowCollectionBehavior::FullScreenAuxiliary
                        | NSWindowCollectionBehavior::IgnoresCycle,
                );
            });
        }
        watch_pointer(app);
    }
    transmit(app);
    Ok(())
}

#[tauri::command]
pub fn request_popup_default_mode() -> &'static str {
    if display(true).is_some_and(|placement| placement.notch.is_some()) {
        "always"
    } else {
        "requests"
    }
}

#[tauri::command]
pub fn request_popup_wanted(app: AppHandle, view: Webview, wanted: bool) -> Result<(), String> {
    if view.label() != "main" {
        return Ok(());
    }
    set_wanted(wanted);
    reconcile(&app)
}

fn set_wanted(wanted: bool) {
    POPUP.with_borrow_mut(|popup| {
        popup.wanted = wanted;
        popup.wanted_revision += 1;
    });
}

pub fn main_focused(app: &AppHandle) {
    if POPUP.with_borrow(|popup| popup.wanted) {
        set_wanted(false);
        let _ = reconcile(app);
    }
}

#[tauri::command]
pub fn request_popup_mode(app: AppHandle, view: Webview, mode: &str) -> Result<(), String> {
    if view.label() != "main" || !matches!(mode, "always" | "requests") {
        return Ok(());
    }
    POPUP.with_borrow_mut(|popup| {
        let always = mode == "always";
        if popup.always != always {
            popup.always = always;
            popup.placement = None;
        }
    });
    reconcile(&app)
}

#[tauri::command]
pub fn request_popup_attention(app: AppHandle, view: Webview, unseen: Vec<String>) {
    if view.label() == "main" && unseen.len() <= 10_000 {
        POPUP.with_borrow_mut(|popup| popup.unseen = unseen);
        transmit(&app);
    }
}

#[tauri::command]
pub fn request_popup_ready(app: AppHandle, view: Webview) {
    if view.label() == LABEL {
        POPUP.with_borrow_mut(|popup| popup.ready = true);
        transmit(&app);
    }
}

#[tauri::command]
pub fn request_popup_layout(
    app: AppHandle,
    window: Window,
    visible: bool,
    height: f64,
    hit_area: Option<HitArea>,
) {
    if window.label() != LABEL || !height.is_finite() {
        return;
    }
    let placement = POPUP.with_borrow_mut(|popup| {
        popup.hit_area = hit_area;
        if visible && (popup.wanted || popup.always) {
            popup.placement
        } else {
            None
        }
    });
    let Some(Placement { frame, .. }) = placement else {
        let _ = window.hide();
        return;
    };
    let width = WIDTH.min(frame.size.width);
    let height = height.ceil().clamp(1., (frame.size.height * 0.8).max(1.));
    let bounds = NSRect::new(
        NSPoint::new(
            frame.origin.x + ((frame.size.width - width) / 2.).round(),
            frame.origin.y + frame.size.height - height,
        ),
        NSSize::new(width, height),
    );
    with_native(&window, |native| {
        native.setFrame_display(bounds, true);
        if !native.isVisible() {
            native.orderFrontRegardless();
        }
    });
    update_pointer(&app);
}

#[tauri::command]
pub fn request_popup_open(app: AppHandle, view: Webview, target: Option<Value>) -> Result<(), String> {
    if view.label() != LABEL {
        return Ok(());
    }
    set_wanted(false);
    reconcile(&app)?;
    crate::notifications::reveal(&app, target);
    Ok(())
}
