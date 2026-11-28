use std::sync::atomic::{AtomicBool, Ordering};

use objc2_app_kit::{NSView, NSWindow, NSWindowButton, NSWindowStyleMask};
use tauri::{Manager, Window};

#[derive(Default)]
pub struct TitleBar(AtomicBool);

pub fn layout(window: &Window) {
    let compact = window.app_handle().state::<TitleBar>().0.load(Ordering::Relaxed);
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(pointer) = target.ns_window() else {
            return;
        };
        let native = unsafe { &*pointer.cast::<NSWindow>() };
        if native.styleMask().contains(NSWindowStyleMask::FullScreen) {
            return;
        }
        let buttons = [
            NSWindowButton::CloseButton,
            NSWindowButton::MiniaturizeButton,
            NSWindowButton::ZoomButton,
        ];
        let [Some(close), Some(minimize), Some(zoom)] =
            buttons.map(|button| native.standardWindowButton(button))
        else {
            return;
        };
        let Some(container) = (unsafe { close.superview().and_then(|view| view.superview()) }) else {
            return;
        };
        let original = NSView::frame(&close);
        let gap = NSView::frame(&minimize).origin.x - original.origin.x;
        let mut frame = container.frame();
        frame.size.height = original.size.height + if compact { 13.0 } else { 19.0 };
        frame.origin.y = native.frame().size.height - frame.size.height;
        if container.frame() != frame {
            container.setFrame(frame);
        }
        for (index, button) in [close, minimize, zoom].into_iter().enumerate() {
            let mut origin = NSView::frame(&button).origin;
            origin.x = 20.0 + index as f64 * gap;
            button.setFrameOrigin(origin);
        }
    });
}

#[tauri::command]
pub fn title_bar_compact(window: Window, compact: bool) {
    if window.label() == "main" {
        window.app_handle().state::<TitleBar>().0.store(compact, Ordering::Relaxed);
        layout(&window);
    }
}

#[tauri::command]
pub fn title_bar_fullscreen(window: Window) -> bool {
    window.is_fullscreen().unwrap_or(false)
}

#[tauri::command]
pub fn title_bar_drag(window: Window) -> Result<(), String> {
    if window.label() == "main" && !window.is_fullscreen().unwrap_or(true) {
        window.start_dragging().map_err(|error| error.to_string())?;
    }
    Ok(())
}
