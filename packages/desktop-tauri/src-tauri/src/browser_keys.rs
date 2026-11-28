use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType};
use objc2_foundation::{NSPoint, NSProcessInfo, NSString};
use objc2_web_kit::WKWebView;

pub fn press(view: &WKWebView, key: &str) -> bool {
    let (code, character) = match key {
        "Enter" => (36, '\r'),
        "Tab" => (48, '\t'),
        "Space" | " " => (49, ' '),
        "Backspace" => (51, '\u{7f}'),
        "Escape" => (53, '\u{1b}'),
        "Home" => (115, '\u{f729}'),
        "PageUp" => (116, '\u{f72c}'),
        "Delete" => (117, '\u{f728}'),
        "End" => (119, '\u{f72b}'),
        "PageDown" => (121, '\u{f72d}'),
        "ArrowLeft" => (123, '\u{f702}'),
        "ArrowRight" => (124, '\u{f703}'),
        "ArrowDown" => (125, '\u{f701}'),
        "ArrowUp" => (126, '\u{f700}'),
        _ => return false,
    };
    let characters = NSString::from_str(&character.to_string());
    let window_number = view.window().map_or(0, |window| window.windowNumber());
    let event = |kind| {
        NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            kind,
            NSPoint::ZERO,
            NSEventModifierFlags::empty(),
            NSProcessInfo::processInfo().systemUptime(),
            window_number,
            None,
            &characters,
            &characters,
            false,
            code,
        )
    };
    let (Some(down), Some(up)) = (event(NSEventType::KeyDown), event(NSEventType::KeyUp)) else {
        return false;
    };
    view.keyDown(&down);
    view.keyUp(&up);
    true
}
