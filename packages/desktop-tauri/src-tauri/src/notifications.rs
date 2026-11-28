use std::cell::RefCell;

use block2::{Block, RcBlock};
use objc2::{
    define_class,
    rc::Retained,
    runtime::{AnyObject, Bool, ProtocolObject},
    AnyThread, DefinedClass,
};
use objc2_foundation::{NSBundle, NSDictionary, NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationDefaultActionIdentifier, UNNotificationPresentationOptions, UNNotificationRequest,
    UNNotificationResponse, UNUserNotificationCenter, UNUserNotificationCenterDelegate,
};
use serde::Deserialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, Webview};
use uuid::Uuid;

const TARGET: &str = "rantTarget";

#[derive(Default)]
struct Navigation {
    ready: bool,
    pending: Vec<Value>,
}

thread_local! {
    static DELEGATE: RefCell<Option<Retained<NotificationDelegate>>> = const { RefCell::new(None) };
    static NAVIGATION: RefCell<Navigation> = RefCell::new(Navigation::default());
}

define_class!(
    #[unsafe(super(NSObject))]
    #[ivars = AppHandle]
    struct NotificationDelegate;

    unsafe impl NSObjectProtocol for NotificationDelegate {}

    unsafe impl UNUserNotificationCenterDelegate for NotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(
            &self,
            _center: &UNUserNotificationCenter,
            _notification: &UNNotification,
            complete: &Block<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            complete.call((
                UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,
            ));
        }

        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn activated(
            &self,
            _center: &UNUserNotificationCenter,
            response: &UNNotificationResponse,
            complete: &Block<dyn Fn()>,
        ) {
            if *response.actionIdentifier() == *unsafe { UNNotificationDefaultActionIdentifier } {
                let content = response.notification().request().content();
                let target = content
                    .userInfo()
                    .objectForKey(&NSString::from_str(TARGET))
                    .and_then(|raw| raw.downcast::<NSString>().ok())
                    .and_then(|raw| serde_json::from_str::<Value>(&raw.to_string()).ok());
                let app = self.ivars().clone();
                let _ = self.ivars().run_on_main_thread(move || reveal(&app, target));
            }
            complete.call(());
        }
    }
);

pub fn install(app: &AppHandle) {
    if NSBundle::mainBundle().bundleIdentifier().is_none() {
        return;
    }
    let delegate = NotificationDelegate::alloc().set_ivars(app.clone());
    let delegate: Retained<NotificationDelegate> =
        unsafe { objc2::msg_send![super(delegate), init] };
    UNUserNotificationCenter::currentNotificationCenter()
        .setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
    DELEGATE.with_borrow_mut(|current| *current = Some(delegate));
}

pub fn reveal(app: &AppHandle, target: Option<Value>) {
    if let Some(main) = app.get_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    if let Some(target) = target {
        NAVIGATION.with_borrow_mut(|navigation| navigation.pending.push(target));
        deliver(app);
    }
}

fn deliver(app: &AppHandle) {
    let Some(main) = app.get_webview("main") else {
        return;
    };
    let pending = NAVIGATION.with_borrow_mut(|navigation| {
        if navigation.ready {
            std::mem::take(&mut navigation.pending)
        } else {
            Vec::new()
        }
    });
    for target in pending {
        let _ = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('rant:notification-click', {{detail: {target}}}))"
        ));
    }
}

pub fn reset() {
    NAVIGATION.with_borrow_mut(|state| state.ready = false);
}

#[tauri::command]
pub fn notification_ready(app: AppHandle, view: Webview) {
    if view.label() == "main" {
        NAVIGATION.with_borrow_mut(|state| state.ready = true);
        deliver(&app);
    }
}

#[derive(Deserialize)]
pub struct Notice {
    title: String,
    body: String,
    target: Value,
}

#[tauri::command]
pub fn notify(view: Webview, notice: Notice) {
    if view.label() != "main" || !DELEGATE.with_borrow(Option::is_some) {
        return;
    }
    let target = notice.target.to_string();
    if notice.title.chars().count() > 200 || notice.body.chars().count() > 1000 || target.len() > 4096
    {
        return;
    }
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let authorized = RcBlock::new(move |granted: Bool, _error: *mut NSError| {
        if !granted.as_bool() {
            return;
        }
        let content = UNMutableNotificationContent::new();
        content.setTitle(&NSString::from_str(&notice.title));
        content.setBody(&NSString::from_str(&notice.body));
        let key = NSString::from_str(TARGET);
        let value = NSString::from_str(&target);
        let user_info = NSDictionary::<NSString, NSString>::from_slices(&[&*key], &[&*value]);
        unsafe { content.setUserInfo(user_info.cast_unchecked::<AnyObject, AnyObject>()) };
        let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
            &NSString::from_str(&Uuid::new_v4().to_string()),
            &content,
            None,
        );
        UNUserNotificationCenter::currentNotificationCenter()
            .addNotificationRequest_withCompletionHandler(&request, None);
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound,
        &authorized,
    );
}
