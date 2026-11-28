use block2::Block;
use objc2::{
    define_class, rc::Retained, runtime::ProtocolObject, sel, DefinedClass, MainThreadMarker,
    MainThreadOnly,
};
use objc2_foundation::{NSObject, NSObjectProtocol};
use objc2_web_kit::{
    WKNavigation, WKNavigationAction, WKNavigationActionPolicy, WKNavigationDelegate, WKWebView,
};
use std::{cell::RefCell, collections::HashMap};
use tauri::{AppHandle, Manager, Url, WebviewWindow};

use crate::desktop_pages::{DesktopPages, PLUGIN, VISUALIZATION};
use crate::file_preview::{self, FilePreview};

struct Navigation {
    app: AppHandle,
    label: String,
    original: Option<Retained<ProtocolObject<dyn WKNavigationDelegate>>>,
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Navigation]
    struct DesktopNavigation;

    unsafe impl NSObjectProtocol for DesktopNavigation {}

    unsafe impl WKNavigationDelegate for DesktopNavigation {
        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn navigation_policy(
            &self,
            _: &WKWebView,
            action: &WKNavigationAction,
            handler: &Block<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            let allowed = (|| {
                let target = unsafe { action.targetFrame() }?;
                let url = unsafe { action.request() }.URL()?.absoluteString()?;
                let url = Url::parse(&url.to_string()).ok()?;
                if unsafe { target.isMainFrame() } {
                    return Some(is_app(&url));
                }
                if !matches!(url.scheme(), PLUGIN | VISUALIZATION | file_preview::SCHEME) {
                    return Some(false);
                }
                let source = unsafe { action.sourceFrame() }?;
                Some(unsafe { source.isMainFrame() })
            })() == Some(true);
            handler.call((if allowed {
                WKNavigationActionPolicy::Allow
            } else {
                WKNavigationActionPolicy::Cancel
            },));
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn did_start(&self, _: &WKWebView, _: Option<&WKNavigation>) {
            if self.ivars().label == "main" {
                crate::notifications::reset();
                self.ivars().app.state::<DesktopPages>().clear();
                self.ivars().app.state::<FilePreview>().clear();
            }
        }

        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit(&self, view: &WKWebView, navigation: Option<&WKNavigation>) {
            if let Some(original) = &self.ivars().original {
                if original.respondsToSelector(sel!(webView:didCommitNavigation:)) {
                    unsafe { original.webView_didCommitNavigation(view, navigation) };
                }
            }
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish(&self, view: &WKWebView, navigation: Option<&WKNavigation>) {
            if let Some(original) = &self.ivars().original {
                if original.respondsToSelector(sel!(webView:didFinishNavigation:)) {
                    unsafe { original.webView_didFinishNavigation(view, navigation) };
                }
            }
        }
    }
);

thread_local! {
    static DELEGATES: RefCell<HashMap<String, Retained<DesktopNavigation>>> = RefCell::default();
}

pub fn is_app(url: &Url) -> bool {
    url.scheme() == "tauri" && url.host_str() == Some("localhost")
}

pub fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let app = window.app_handle().clone();
    let label = window.label().to_owned();
    window.with_webview(move |platform| {
        let mtm = MainThreadMarker::new().expect("WebKit main thread");
        let view = unsafe { &*platform.inner().cast::<WKWebView>() };
        let delegate = mtm.alloc::<DesktopNavigation>().set_ivars(Navigation {
            app,
            label: label.clone(),
            original: unsafe { view.navigationDelegate() },
        });
        let delegate: Retained<DesktopNavigation> =
            unsafe { objc2::msg_send![super(delegate), init] };
        unsafe {
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        }
        DELEGATES.with_borrow_mut(|delegates| delegates.insert(label, delegate));
    })
}

pub fn uninstall(label: &str) {
    DELEGATES.with_borrow_mut(|delegates| delegates.remove(label));
}
