use base64::{engine::general_purpose::STANDARD, Engine};
use block2::{Block, RcBlock};
use objc2::{
    class, define_class, rc::Retained, sel, AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly,
};
use objc2_app_kit::{NSBitmapImageFileType, NSBitmapImageRep, NSEvent, NSEventMask, NSImage, NSView};
use objc2_foundation::{
    NSData, NSDictionary, NSError, NSHTTPURLResponse, NSObject, NSObjectProtocol, NSPoint, NSRect, NSSize,
    NSString,
};
use objc2_web_kit::{
    WKContentRuleList, WKContentWorld, WKDownload, WKFrameInfo, WKNavigation, WKNavigationAction, WKNavigationActionPolicy,
    WKNavigationDelegate, WKNavigationResponse, WKNavigationResponsePolicy, WKPDFConfiguration, WKScriptMessage,
    WKScriptMessageHandler, WKSnapshotConfiguration, WKUserContentController, WKUserScript,
    WKUserScriptInjectionTime, WKWebView,
};
use serde_json::{json, Value};
use std::{
    cell::{Cell, RefCell},
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    ptr::NonNull,
    rc::Rc,
    sync::mpsc::Sender,
};
use tauri::{
    webview::NewWindowResponse, AppHandle, LogicalPosition, LogicalSize, Manager, Rect, Url,
    Webview, WebviewBuilder, WebviewUrl, Window,
};
use crate::browser_process::BrowserNetwork;

use crate::browser_download;
use crate::browser_keys;
use crate::browser_loopback;
use crate::browser_process::{
    self, allowed_url, browser_shortcut_bindings, is_browser_shortcut, script_for, script_result,
    DIAGNOSTICS_SCRIPT, PAGE_SCRIPT, WORLD,
};
pub(crate) use crate::browser_process::reply;
use crate::file_preview::FilePreview;

type Decision = Box<dyn Fn(bool)>;

struct Page {
    tab_id: String,
    plugin: bool,
    proxied: bool,
    app: AppHandle,
    sender: Sender<Value>,
    checks: RefCell<HashMap<String, Decision>>,
    sequence: Cell<u64>,
    frames: RefCell<VecDeque<(String, Retained<WKFrameInfo>)>>,
}

impl Page {
    fn event(&self, event: &str) {
        let _ = self
            .sender
            .send(json!({"event": event, "tabId": self.tab_id}));
    }

    fn check(&self, url: &Url, decision: Decision) {
        let next = self.sequence.get() + 1;
        self.sequence.set(next);
        let check_id = format!("{}-{next}", self.tab_id);
        self.checks.borrow_mut().insert(check_id.clone(), decision);
        if self
            .sender
            .send(json!({"event": "check", "tabId": self.tab_id, "checkId": check_id, "url": url.as_str()}))
            .is_err()
        {
            self.resolve(&check_id, false);
        }
    }

    fn resolve(&self, check_id: &str, allow: bool) {
        let decision = self.checks.borrow_mut().remove(check_id);
        if let Some(decision) = decision {
            decision(allow);
        }
    }

    fn download(&self, download: &WKDownload) {
        browser_download::start(&self.app, &self.tab_id, self.sender.clone(), download);
    }

    fn finish(&self, view: &WKWebView) {
        let url = unsafe { view.URL() }
            .and_then(|url| url.absoluteString())
            .map(|url| {
                let raw = url.to_string();
                if self.proxied {
                    if let Ok(parsed) = Url::parse(&raw) {
                        return browser_loopback::original(parsed).into();
                    }
                }
                raw
            });
        let title = unsafe { view.title() }.map(|title| title.to_string());
        let _ = self
            .sender
            .send(json!({"event": "page", "tabId": self.tab_id, "url": url, "title": title}));
    }

    fn fail(&self, error: &NSError) {
        if error.code() == -999
            || (error.code() == 102 && error.domain().to_string() == "WebKitErrorDomain")
        {
            return;
        }
        let _ = self.sender.send(json!({
            "event": "failed", "tabId": self.tab_id, "error": error.localizedDescription().to_string()
        }));
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Page]
    struct PageDelegate;

    unsafe impl NSObjectProtocol for PageDelegate {}

    unsafe impl WKNavigationDelegate for PageDelegate {
        #[unsafe(method(webView:didCommitNavigation:))]
        fn did_commit(&self, view: &WKWebView, _: Option<&WKNavigation>) {
            self.ivars().frames.borrow_mut().clear();
            BROWSER.with_borrow(|browser| bind_shortcuts(view, &browser.shortcuts));
        }

        #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
        fn navigation_policy(
            &self,
            view: &WKWebView,
            action: &WKNavigationAction,
            handler: &Block<dyn Fn(WKNavigationActionPolicy)>,
        ) {
            let request = unsafe { action.request() };
            let url = request
                .URL()
                .and_then(|url| url.absoluteString())
                .and_then(|url| Url::parse(&url.to_string()).ok());
            let explicit_download = action.respondsToSelector(sel!(shouldPerformDownload))
                && unsafe { action.shouldPerformDownload() };
            let Some(url) = url.filter(|url| {
                if self.ivars().plugin && url.scheme() != "https" && url.as_str() != "about:blank" {
                    return false;
                }
                allowed_url(url)
                    || self
                        .ivars()
                        .app
                        .state::<FilePreview>()
                        .browser_url(url, &label(&self.ivars().tab_id))
                    || (explicit_download
                        && url.scheme() == "blob"
                        && unsafe { view.URL() }
                            .and_then(|value| value.absoluteString())
                            .and_then(|value| Url::parse(&value.to_string()).ok())
                            .is_some_and(|current| current.origin() == url.origin()))
            }) else {
                handler.call((WKNavigationActionPolicy::Cancel,));
                return;
            };
            let Some(frame) = (unsafe { action.targetFrame() }) else {
                if matches!(url.scheme(), "http" | "https")
                    && unsafe { action.sourceFrame() }
                        .is_some_and(|frame| unsafe { frame.isMainFrame() })
                {
                    let page = self.ivars();
                    let _ = page.sender.send(json!({
                        "event": "popup", "tabId": page.tab_id, "url": url.as_str()
                    }));
                }
                handler.call((WKNavigationActionPolicy::Cancel,));
                return;
            };
            let main = unsafe { frame.isMainFrame() };
            let page = self.ivars();
            if page.proxied && browser_loopback::is_unmapped(&url) {
                handler.call((WKNavigationActionPolicy::Cancel,));
                if main {
                    let load = if !explicit_download && request.HTTPMethod().is_some_and(|method| method.to_string() == "GET") {
                        browser_loopback::tunnel(&url)
                            .and_then(|tunneled| tunneled.ok_or("无效的 SSH 浏览器地址"))
                            .and_then(|tunneled| load_url(view, &tunneled).map(|_| ()))
                    } else {
                        Err("SSH 浏览器无法重新发送此回环请求")
                    };
                    if let Err(error) = load {
                        let _ = page.sender.send(json!({"event": "failed", "tabId": page.tab_id, "error": error}));
                    }
                }
                return;
            }
            let allowed = if explicit_download {
                if !main {
                    handler.call((WKNavigationActionPolicy::Cancel,));
                    return;
                }
                WKNavigationActionPolicy::Download
            } else {
                WKNavigationActionPolicy::Allow
            };
            if main && matches!(url.scheme(), "http" | "https") {
                let url = if page.proxied { browser_loopback::original(url) } else { url };
                let handler = handler.copy();
                let sender = self.ivars().sender.clone();
                let tab_id = self.ivars().tab_id.clone();
                self.ivars().check(
                    &url,
                    Box::new(move |permit| {
                        if permit && explicit_download {
                            let _ = sender
                                .send(json!({"event": "download-navigation", "tabId": tab_id}));
                        }
                        handler.call((if permit {
                            allowed
                        } else {
                            WKNavigationActionPolicy::Cancel
                        },));
                    }),
                );
            } else {
                if explicit_download {
                    self.ivars().event("download-navigation");
                }
                handler.call((allowed,));
            }
        }

        #[unsafe(method(webView:decidePolicyForNavigationResponse:decisionHandler:))]
        fn response_policy(
            &self,
            _: &WKWebView,
            response: &WKNavigationResponse,
            handler: &Block<dyn Fn(WKNavigationResponsePolicy)>,
        ) {
            let attachment = unsafe { response.response() }
                .downcast::<NSHTTPURLResponse>()
                .ok()
                .and_then(|response| {
                    response.valueForHTTPHeaderField(&NSString::from_str("Content-Disposition"))
                })
                .is_some_and(|value| {
                    value
                        .to_string()
                        .split(';')
                        .next()
                        .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("attachment"))
                });
            let policy = if attachment || !unsafe { response.canShowMIMEType() } {
                if unsafe { response.isForMainFrame() } {
                    WKNavigationResponsePolicy::Download
                } else {
                    WKNavigationResponsePolicy::Cancel
                }
            } else {
                WKNavigationResponsePolicy::Allow
            };
            if policy == WKNavigationResponsePolicy::Download {
                self.ivars().event("download-navigation");
            }
            handler.call((policy,));
        }

        #[unsafe(method(webView:navigationAction:didBecomeDownload:))]
        fn download_action(&self, _: &WKWebView, _: &WKNavigationAction, download: &WKDownload) {
            self.ivars().download(download);
        }

        #[unsafe(method(webView:navigationResponse:didBecomeDownload:))]
        fn download_response(
            &self,
            _: &WKWebView,
            _: &WKNavigationResponse,
            download: &WKDownload,
        ) {
            self.ivars().download(download);
        }

        #[unsafe(method(webView:didStartProvisionalNavigation:))]
        fn did_start(&self, _view: &WKWebView, _: Option<&WKNavigation>) {
            self.ivars().event("loading");
        }

        #[unsafe(method(webView:didFinishNavigation:))]
        fn did_finish(&self, view: &WKWebView, _: Option<&WKNavigation>) {
            self.ivars().finish(view);
        }

        #[unsafe(method(webView:didFailProvisionalNavigation:withError:))]
        fn did_fail_provisional(
            &self,
            _view: &WKWebView,
            _: Option<&WKNavigation>,
            error: &NSError,
        ) {
            self.ivars().fail(error);
        }

        #[unsafe(method(webView:didFailNavigation:withError:))]
        fn did_fail(&self, _view: &WKWebView, _: Option<&WKNavigation>, error: &NSError) {
            self.ivars().fail(error);
        }

        #[unsafe(method(webViewWebContentProcessDidTerminate:))]
        fn terminated(&self, _view: &WKWebView) {
            let page = self.ivars();
            let _ = page.sender.send(
                json!({"event":"failed", "tabId":page.tab_id, "error":"WebView 页面进程已退出"}),
            );
        }
    }

    unsafe impl WKScriptMessageHandler for PageDelegate {
        #[unsafe(method(userContentController:didReceiveScriptMessage:))]
        fn page_message(&self, _: &WKUserContentController, message: &WKScriptMessage) {
            let Ok(body) = (unsafe { message.body() }).downcast::<NSString>() else {
                return;
            };
            let body = body.to_string();
            let frame = unsafe { message.frameInfo() };
            if !unsafe { frame.isMainFrame() } {
                if let Some(document) = body.strip_prefix("frame:")
                    .filter(|document| browser_process::valid_document_id(document))
                {
                    let mut frames = self.ivars().frames.borrow_mut();
                    if !frames.iter().any(|(known, _)| known == document) {
                        if frames.len() == browser_process::MAX_CHILD_FRAMES {
                            frames.pop_front();
                        }
                        frames.push_back((document.to_owned(), frame));
                    }
                }
                if body == "input" {
                    self.ivars().event("input");
                }
                return;
            }
            match body.as_str() {
                "input" => self.ivars().event("input"),
                "blur" | "focus" => {
                    let page = self.ivars();
                    page_focus(&page.app, &page.tab_id, body == "focus");
                }
                event if event.starts_with("shortcut:") => {
                    let page = self.ivars();
                    let action = &event["shortcut:".len()..];
                    let selected = BROWSER.with_borrow(|browser| {
                        browser.selected.as_ref() == Some(&page.tab_id) && !browser.occluded
                    });
                    if selected && is_browser_shortcut(action) {
                        if let Some(main) = page.app.get_webview("main") {
                            let detail = json!({"kind": action});
                            let _ = main.eval(format!(
                                "window.dispatchEvent(new CustomEvent('rant:browser-shortcut', {{detail: {detail}}}))"
                            ));
                        }
                    }
                }
                _ => {}
            }
        }
    }
);

const DEFAULT_SIZE: (f64, f64) = (1280.0, 800.0);

#[derive(Clone, Copy)]
struct Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

struct NativeTab {
    delegate: Retained<PageDelegate>,
    view: Retained<WKWebView>,
    viewport: Option<(f64, f64)>,
}

#[derive(Default)]
struct DesktopBrowser {
    tabs: HashMap<String, NativeTab>,
    stage_window: Option<String>,
    selected: Option<String>,
    bounds: Option<Bounds>,
    occluded: bool,
    shortcuts: Vec<Value>,
    loopback_rules: Option<Retained<WKContentRuleList>>,
    keyboard_monitor: Option<Retained<objc2::runtime::AnyObject>>,
}

thread_local! {
    static BROWSER: RefCell<DesktopBrowser> = RefCell::new(DesktopBrowser::default());
}

fn label(tab_id: &str) -> String {
    format!("browser-{tab_id}")
}

fn browser_world() -> Retained<WKContentWorld> {
    let mtm = MainThreadMarker::new().expect("WebKit main thread");
    unsafe { WKContentWorld::worldWithName(&NSString::from_str(WORLD), mtm) }
}

fn watch_keyboard() {
    let monitor = RcBlock::new(move |event: NonNull<NSEvent>| {
        let responder = MainThreadMarker::new()
            .and_then(|mtm| unsafe { event.as_ref() }.window(mtm))
            .and_then(|window| window.firstResponder())
            .and_then(|responder| responder.downcast::<NSView>().ok());
        if let Some(responder) = responder {
            BROWSER.with_borrow(|browser| {
                if let Some(tab) = browser.selected.as_ref().and_then(|id| browser.tabs.get(id)) {
                    if !browser.occluded && !tab.view.isHiddenOrHasHiddenAncestor()
                        && responder.isDescendantOf(&tab.view)
                    {
                        tab.delegate.ivars().event("input");
                    }
                }
            });
        }
        event.as_ptr()
    });
    let monitor = unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::KeyDown, &monitor) };
    BROWSER.with_borrow_mut(|browser| browser.keyboard_monitor = monitor);
}

fn native_press(view: &WKWebView, request: &Value) -> bool {
    let Some(key) = request["key"].as_str() else { return false };
    let shortcut_key = if key == "Space" { " " } else { key };
    let conflicts = BROWSER.with_borrow(|browser| browser.shortcuts.iter().any(|binding| {
        binding["key"] == shortcut_key &&
            ["meta", "ctrl", "alt", "shift"].iter().all(|modifier| binding[modifier] == false)
    }));
    !conflicts && browser_keys::press(view, key)
}

fn bind_shortcuts(view: &WKWebView, bindings: &[Value]) {
    let script = NSString::from_str(&format!(
        "globalThis.__rantBrowserShortcuts = {};",
        json!(bindings)
    ));
    unsafe {
        view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &script, None, None, &browser_world(), None
        );
    }
}

#[tauri::command]
pub fn browser_shortcuts(app: AppHandle, view: Webview, bindings: Vec<Value>) {
    if view.label() != "main" {
        return;
    }
    let (ids, bindings) = BROWSER.with_borrow_mut(|browser| {
        browser.shortcuts = browser_shortcut_bindings(bindings);
        (browser.tabs.keys().cloned().collect::<Vec<_>>(), browser.shortcuts.clone())
    });
    for id in ids {
        if let Some(view) = app.get_webview(&label(&id)) {
            let bindings = bindings.clone();
            let _ = view.with_webview(move |platform| {
                bind_shortcuts(unsafe { &*platform.inner().cast::<WKWebView>() }, &bindings);
            });
        }
    }
}

fn render(app: &AppHandle) {
    BROWSER.with_borrow(|browser| {
        for (id, tab) in &browser.tabs {
            let Some(view) = app.get_webview(&label(id)) else {
                continue;
            };
            let bounds = browser.bounds.filter(|bounds| {
                !browser.occluded
                    && browser.selected.as_ref() == Some(id)
                    && bounds.width > 0.0
                    && bounds.height > 0.0
            });
            let target = if bounds.is_some() {
                browser.stage_window.as_deref().unwrap_or("main")
            } else {
                "main"
            };
            if view.window().label() != target {
                let _ = view.hide();
                if let Some(window) = app.get_window(target) {
                    if view.reparent(&window).is_err() {
                        continue;
                    }
                } else {
                    continue;
                }
            }
            if let Some(bounds) = bounds {
                let (width, height) = tab.viewport.unwrap_or((bounds.width, bounds.height));
                let scale = (bounds.width / width).min(bounds.height / height).min(1.0);
                let (width, height) = (width * scale, height * scale);
                let _ = view.set_bounds(Rect {
                    position: LogicalPosition::new(
                        bounds.x + (bounds.width - width) / 2.0,
                        bounds.y + (bounds.height - height) / 2.0,
                    )
                    .into(),
                    size: LogicalSize::new(width, height).into(),
                });
                let _ = view.set_zoom(scale);
                let _ = view.show();
            } else {
                let (width, height) = tab.viewport.unwrap_or(DEFAULT_SIZE);
                let _ = view.hide();
                let _ = view.set_zoom(1.0);
                let _ = view.set_bounds(Rect {
                    position: LogicalPosition::new(0.0, 0.0).into(),
                    size: LogicalSize::new(width, height).into(),
                });
            }
        }
    });
}

fn size(value: &Value) -> Option<(f64, f64)> {
    Some((value["width"].as_f64()?, value["height"].as_f64()?))
}

fn create(
    app: &AppHandle,
    tab_id: &str,
    viewport: Option<(f64, f64)>,
    profile: Option<[u8; 16]>,
    plugin: bool,
    sender: Sender<Value>,
) -> Result<(), String> {
    let window = app.get_window("main").ok_or("Rant 主窗口已关闭")?;
    let builder = WebviewBuilder::new(
        label(tab_id),
        WebviewUrl::External("about:blank".parse().unwrap()),
    );
    let profile = profile.filter(|_| {
        class!(WKWebsiteDataStore)
            .metaclass()
            .responds_to(sel!(dataStoreForIdentifier:))
    });
    let proxy = app.state::<BrowserNetwork>().proxy.clone().filter(|_| !plugin);
    let proxied = proxy.is_some();
    let builder = if let Some(proxy) = proxy {
        if profile.is_none() {
            return Err("SSH 浏览器代理需要 macOS 14 或更新版本".into());
        }
        builder.proxy_url(proxy)
    } else {
        builder
    };
    let builder = match profile {
        Some(profile) => builder.data_store_identifier(profile),
        None => builder.incognito(true),
    };
    let view = window
        .add_child(
            builder
                .focused(false)
                .devtools(true)
                .disable_drag_drop_handler()
                .on_new_window({
                    let sender = sender.clone();
                    let tab_id = tab_id.to_owned();
                    move |url, _| {
                        if matches!(url.scheme(), "http" | "https") && allowed_url(&url) {
                            let _ = sender.send(json!({
                                "event": "popup", "tabId": tab_id, "url": url.as_str()
                            }));
                        }
                        NewWindowResponse::Deny
                    }
                })
                .on_document_title_changed({
                    let sender = sender.clone();
                    let tab_id = tab_id.to_owned();
                    move |_, title| {
                        let _ =
                            sender.send(json!({"event": "title", "tabId": tab_id, "title": title}));
                    }
                }),
            LogicalPosition::new(0., 0.),
            LogicalSize::new(0., 0.),
        )
        .map_err(|error| error.to_string())?;
    view.hide().map_err(|error| error.to_string())?;
    let tab_id = tab_id.to_owned();
    let handle = app.clone();
    view.with_webview(move |platform| {
        let webview = unsafe { &*platform.inner().cast::<WKWebView>() };
        let mtm = MainThreadMarker::new().expect("WebKit main thread");
        let delegate = mtm.alloc::<PageDelegate>().set_ivars(Page {
            tab_id: tab_id.clone(),
            plugin,
            proxied,
            app: handle,
            sender,
            checks: RefCell::default(),
            sequence: Cell::new(0),
            frames: RefCell::default(),
        });
        let delegate: Retained<PageDelegate> = unsafe { objc2::msg_send![super(delegate), init] };
        unsafe {
            webview.stopLoading();
            webview
                .setNavigationDelegate(Some(objc2::runtime::ProtocolObject::from_ref(&*delegate)));
            let controller = webview.configuration().userContentController();
            if proxied {
                BROWSER.with_borrow(|browser| {
                    if let Some(rules) = &browser.loopback_rules {
                        controller.addContentRuleList(rules);
                    }
                });
            }
            controller.removeAllUserScripts();
            controller.removeScriptMessageHandlerForName(&NSString::from_str("ipc"));
            let world = browser_world();
            controller.addScriptMessageHandler_contentWorld_name(
                objc2::runtime::ProtocolObject::from_ref(&*delegate),
                &world,
                &NSString::from_str("rantBrowser"),
            );
            let script = WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                mtm.alloc::<WKUserScript>(),
                &NSString::from_str(PAGE_SCRIPT),
                WKUserScriptInjectionTime::AtDocumentStart,
                false,
                &world,
            );
            controller.addUserScript(&script);
            let diagnostics =
                WKUserScript::initWithSource_injectionTime_forMainFrameOnly_inContentWorld(
                    mtm.alloc::<WKUserScript>(),
                    &NSString::from_str(DIAGNOSTICS_SCRIPT),
                    WKUserScriptInjectionTime::AtDocumentStart,
                    true,
                    &WKContentWorld::pageWorld(mtm),
                );
            controller.addUserScript(&diagnostics);
        }
        let view = unsafe { Retained::retain(platform.inner().cast::<WKWebView>()) }
            .expect("configured WebKit view");
        BROWSER.with_borrow_mut(|browser| {
            browser
                .tabs
                .insert(tab_id, NativeTab { delegate, view, viewport })
        });
    })
    .map_err(|error| error.to_string())?;
    render(app);
    Ok(())
}

fn close(app: &AppHandle, tab_id: &str) {
    app.state::<FilePreview>().close_browser(&label(tab_id));
    let tab = BROWSER.with_borrow_mut(|browser| browser.tabs.remove(tab_id));
    if let Some(tab) = tab {
        let checks = std::mem::take(&mut *tab.delegate.ivars().checks.borrow_mut());
        for decision in checks.into_values() {
            decision(false);
        }
    }
    if let Some(view) = app.get_webview(&label(tab_id)) {
        let _ = view.close();
    }
}

fn navigate(view: &WKWebView, request: &Value, app: &AppHandle) -> Result<Value, String> {
    if let Some(raw) = request["url"].as_str() {
        let url = Url::parse(raw)
            .ok()
            .filter(|url| {
                allowed_url(url)
                    || request["tabId"].as_str().is_some_and(|tab_id| {
                        app.state::<FilePreview>()
                            .assign_browser_url(url, &label(tab_id))
                    })
            })
            .ok_or("只支持网址、空白页和已授权的本地预览")?;
        let proxied = BROWSER.with_borrow(|browser| {
            request["tabId"].as_str().and_then(|tab_id| browser.tabs.get(tab_id))
                .is_some_and(|tab| tab.delegate.ivars().proxied)
        });
        let tunneled = if proxied { browser_loopback::tunnel(&url)? } else { None };
        return Ok(json!(load_url(view, tunneled.as_ref().unwrap_or(&url))?));
    }
    let navigation = unsafe {
        match request["history"].as_str() {
            Some("back") => view.goBack(),
            Some("forward") => view.goForward(),
            Some("reload") => view.reload(),
            _ => return Err("无效的导航操作".into()),
        }
    };
    Ok(json!(navigation.is_some()))
}

fn load_url(view: &WKWebView, url: &Url) -> Result<bool, &'static str> {
    let url = objc2_foundation::NSURL::URLWithString(&NSString::from_str(url.as_str()))
        .ok_or("无效地址")?;
    let request = objc2_foundation::NSURLRequest::requestWithURL(&url);
    Ok(unsafe { view.loadRequest(&request) }.is_some())
}

fn evaluate(
    view: &WKWebView,
    frame: Option<&WKFrameInfo>,
    body: &str,
    diagnostics: bool,
    done: impl Fn(Result<Value, String>) + 'static,
) {
    let body = NSString::from_str(body);
    let callback = RcBlock::new(
        move |value: *mut objc2::runtime::AnyObject, error: *mut NSError| {
            let result = if let Some(error) = unsafe { error.as_ref() } {
                Err(error.localizedDescription().to_string())
            } else {
                let output = unsafe { Retained::retain(value) }
                    .and_then(|value| value.downcast::<NSString>().ok())
                    .map(|text| text.to_string());
                script_result(output.as_deref())
            };
            done(result);
        },
    );
    let world = if diagnostics {
        unsafe { WKContentWorld::pageWorld(MainThreadMarker::new().expect("WebKit main thread")) }
    } else {
        browser_world()
    };
    unsafe {
        view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(
            &body,
            None,
            frame,
            &world,
            Some(&callback),
        );
    }
}

fn frame_script(body: &str, document: &str) -> String {
    let document = json!(document);
    format!(
        "if (globalThis.__rantBrowserDocument !== {document}) return JSON.stringify({{error: '页面框架已改变，请先重新获取页面快照'}});\n{body}"
    )
}

fn snapshot_with_frames(view: &WKWebView, page: &Page, id: u64, body: &str, sender: Sender<Value>) {
    let frames = page.frames.borrow().clone();
    let pending = Rc::new(RefCell::new(vec![None; frames.len() + 1]));
    for (index, frame) in std::iter::once(None).chain(frames.iter().map(Some)).enumerate() {
        let results = pending.clone();
        let sender = sender.clone();
        let script = frame.map_or_else(|| body.to_owned(), |(document, _)| frame_script(body, document));
        evaluate(view, frame.map(|(_, frame)| &**frame), &script, false, move |result| {
            let mut results = results.borrow_mut();
            results[index] = Some(result);
            if results.iter().any(Option::is_none) {
                return;
            }
            let mut results = results.iter_mut().filter_map(Option::take);
            let result = results.next().expect("main frame result")
                .map(|main| browser_process::merge_snapshots(main, results.filter_map(Result::ok)));
            reply(&sender, id, result);
        });
    }
}

fn run_script(view: &WKWebView, page: &Page, id: u64, request: &Value, sender: Sender<Value>) {
    let (body, diagnostics) = script_for(request);
    if request["method"] == "snapshot" {
        snapshot_with_frames(view, page, id, &body, sender);
        return;
    }
    let document = browser_process::document_for_ref(request);
    let frames = page.frames.borrow();
    let child = document.and_then(|document| frames.iter().find(|(id, _)| id == document));
    if let Some((document, frame)) = child {
        evaluate(view, Some(frame), &frame_script(&body, document), diagnostics, move |result| reply(&sender, id, result));
    } else {
        evaluate(view, None, &body, diagnostics, move |result| reply(&sender, id, result));
    }
}

fn snapshot_rect(view: &WKWebView, clip: &Value) -> Option<NSRect> {
    let scale = unsafe { view.pageZoom() };
    let bounds = view.bounds().size;
    let x = (clip["x"].as_f64()? * scale).clamp(0., bounds.width);
    let y = (clip["y"].as_f64()? * scale).clamp(0., bounds.height);
    let width = (clip["width"].as_f64()? * scale).min(bounds.width - x);
    let height = (clip["height"].as_f64()? * scale).min(bounds.height - y);
    (width >= 1. && height >= 1.)
        .then(|| NSRect::new(NSPoint::new(x, y), NSSize::new(width, height)))
}

fn screenshot(view: &WKWebView, id: u64, clip: &Value, sender: Sender<Value>) {
    let config = if clip.is_null() {
        None
    } else if let Some(rect) = snapshot_rect(view, clip) {
        let mtm = MainThreadMarker::new().expect("WebKit main thread");
        let config = unsafe { WKSnapshotConfiguration::new(mtm) };
        unsafe { config.setRect(rect) };
        Some(config)
    } else {
        reply(&sender, id, Err("截图区域不在可见页面中".into()));
        return;
    };
    let callback = RcBlock::new(move |image: *mut NSImage, error: *mut NSError| {
        let result = (|| {
            if let Some(error) = unsafe { error.as_ref() } {
                return Err(error.localizedDescription().to_string());
            }
            let image = unsafe { image.as_ref() }.ok_or("WebView 未返回截图")?;
            screenshot_jpeg(image)
        })();
        reply(&sender, id, result);
    });
    unsafe { view.takeSnapshotWithConfiguration_completionHandler(config.as_deref(), &callback) };
}

fn screenshot_jpeg(image: &NSImage) -> Result<Value, String> {
    let tiff = image.TIFFRepresentation().ok_or("截图转换失败")?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&tiff).ok_or("截图转换失败")?;
    let data = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::JPEG, &NSDictionary::new())
    }
    .ok_or("截图转换失败")?;
    Ok(json!(STANDARD.encode(data.to_vec())))
}

fn screenshot_page(view: &WKWebView, id: u64, page_size: &Value, sender: Sender<Value>) {
    if !view.respondsToSelector(sel!(createPDFWithConfiguration:completionHandler:)) {
        reply(&sender, id, Err("当前 macOS 版本不支持整页截图".into()));
        return;
    }
    let Some((width, height)) = size(page_size) else {
        reply(&sender, id, Err("未获取到网页尺寸".into()));
        return;
    };
    let zoom = unsafe { view.pageZoom() };
    let height = (height * zoom).clamp(1., 4_000.);
    let width = (width * zoom).clamp(1., (8_000_000. / height).min(4_000.));
    let mtm = MainThreadMarker::new().expect("WebKit main thread");
    let config = unsafe { WKPDFConfiguration::new(mtm) };
    unsafe { config.setRect(NSRect::new(NSPoint::ZERO, NSSize::new(width, height))) };
    let callback = RcBlock::new(move |data: *mut NSData, error: *mut NSError| {
        let result = (|| {
            if let Some(error) = unsafe { error.as_ref() } {
                return Err(error.localizedDescription().to_string());
            }
            let data = unsafe { data.as_ref() }.ok_or("WebView 未返回整页截图")?;
            let image = NSImage::initWithData(NSImage::alloc(), data).ok_or("整页截图转换失败")?;
            screenshot_jpeg(&image)
        })();
        reply(&sender, id, result);
    });
    unsafe { view.createPDFWithConfiguration_completionHandler(Some(&config), &callback) };
}

fn dispatch(app: &AppHandle, request: Value, sender: Sender<Value>) {
    if browser_process::remote_message(app, &request, &sender) {
        return;
    }
    let Some(method) = request["method"].as_str() else {
        return;
    };
    if let Some(id) = request["id"].as_u64() {
        match method {
            "plugin-supported" | "plugin-cookies" | "plugin-set-cookies" | "plugin-clear" => {
                crate::browser_plugin_store::dispatch(id, method, &request, sender);
                return;
            }
            "download-progress" => {
                reply(&sender, id, Ok(browser_download::progress()));
                return;
            }
            "download-cancel" => {
                reply(
                    &sender,
                    id,
                    browser_download::cancel(request["downloadId"].as_str().unwrap_or("")),
                );
                return;
            }
            _ => {}
        }
    }
    let Some(tab_id) = request["tabId"].as_str() else {
        return;
    };
    if method == "decision" {
        if let Some(check_id) = request["checkId"].as_str() {
            let delegate = BROWSER
                .with_borrow(|browser| browser.tabs.get(tab_id).map(|tab| tab.delegate.clone()));
            if let Some(delegate) = delegate {
                delegate
                    .ivars()
                    .resolve(check_id, request["allow"].as_bool() == Some(true));
            }
        }
        return;
    }
    let Some(id) = request["id"].as_u64() else {
        return;
    };
    let result = match method {
        "create" => create(
            app,
            tab_id,
            size(&request["viewport"]),
            serde_json::from_value(request["profile"].clone()).ok(),
            request["plugin"].as_bool() == Some(true),
            sender.clone(),
        ),
        "close" => {
            close(app, tab_id);
            Ok(())
        }
        "viewport" => {
            BROWSER.with_borrow_mut(|browser| {
                if let Some(tab) = browser.tabs.get_mut(tab_id) {
                    tab.viewport = size(&request["viewport"]);
                }
            });
            render(app);
            Ok(())
        }
        "show-popup" => {
            if let Some(main) = active_browser_window(app) {
                let data = json!(tab_id);
                let _ = main.eval(format!(
                    "window.dispatchEvent(new CustomEvent('rant:browser-popup', {{detail: {data}}}))"
                ));
            }
            Ok(())
        }
        "devtools" => {
            if let Some(view) = app.get_webview(&label(tab_id)) {
                view.open_devtools();
                Ok(())
            } else {
                Err("标签页已关闭".into())
            }
        }
        _ => {
            let Some(view) = app.get_webview(&label(tab_id)) else {
                reply(&sender, id, Err("标签页已关闭".into()));
                return;
            };
            let tab_id = tab_id.to_owned();
            let callback_sender = sender.clone();
            let app = app.clone();
            let result = view.with_webview(move |platform| {
                let view = unsafe { &*platform.inner().cast::<WKWebView>() };
                match request["method"].as_str() {
                    Some("navigate") => reply(&callback_sender, id, navigate(view, &request, &app)),
                    Some("screenshot") => screenshot(view, id, &request["clip"], callback_sender),
                    Some("screenshot-page") => screenshot_page(view, id, &request["size"], callback_sender),
                    Some("press") if native_press(view, &request) => {
                        reply(&callback_sender, id, Ok(Value::Null));
                    }
                    _ => {
                        let delegate = BROWSER.with_borrow(|browser| {
                            browser.tabs.get(&tab_id).map(|tab| tab.delegate.clone())
                        });
                        if let Some(delegate) = delegate {
                            run_script(view, delegate.ivars(), id, &request, callback_sender);
                        } else {
                            reply(&callback_sender, id, Err("标签页已关闭".into()));
                        }
                    }
                }
            });
            if let Err(error) = result {
                reply(&sender, id, Err(error.to_string()));
            }
            return;
        }
    };
    reply(&sender, id, result.map(|()| Value::Null));
}

fn host_closed(app: &AppHandle) {
    browser_download::cancel_all();
    let ids = BROWSER.with_borrow(|browser| browser.tabs.keys().cloned().collect::<Vec<_>>());
    for id in ids {
        close(app, &id);
    }
}

pub fn launch(app: AppHandle, backend: PathBuf, home: PathBuf) {
    fn run(app: &AppHandle, backend: &Path, home: &Path, network: BrowserNetwork) {
        match browser_process::start(app, backend, home, &network, dispatch, host_closed) {
            Ok(host) => {
                watch_keyboard();
                app.manage(network);
                app.manage(host);
            }
            Err(error) => eprintln!("[rant-browser] {error}"),
        }
    }
    browser_process::with_network(app, move |handle, network| {
        if network.proxy.is_some() {
            browser_loopback::protect(move |rules| {
                BROWSER.with_borrow_mut(|browser| browser.loopback_rules = Some(rules));
                run(&handle, &backend, &home, network);
            });
        } else {
            run(&handle, &backend, &home, network);
        }
    });
}

fn active_browser_window(app: &AppHandle) -> Option<Webview> {
    app.get_webview("panel-browser")
        .or_else(|| app.get_webview("main"))
}

pub fn release_stage(app: &AppHandle, window: &str) {
    BROWSER.with_borrow_mut(|browser| {
        if browser.stage_window.as_deref() == Some(window) {
            browser.stage_window = None;
            browser.bounds = None;
            browser.selected = None;
            browser.occluded = false;
        }
    });
    render(app);
}

#[tauri::command]
pub fn browser_stage(
    app: AppHandle,
    window: Window,
    tab_id: Option<String>,
    bounds: Option<Value>,
) {
    if tab_id.is_none() {
        release_stage(&app, window.label());
        return;
    }
    if active_browser_window(&app).is_none_or(|active| active.label() != window.label()) {
        return;
    }
    BROWSER.with_borrow_mut(|browser| {
        if browser.stage_window.as_deref() != Some(window.label()) {
            browser.occluded = false;
        }
        browser.stage_window = Some(window.label().into());
        browser.selected = tab_id;
        browser.bounds = bounds.and_then(|bounds| {
            Some(Bounds {
                x: bounds["x"].as_f64()?,
                y: bounds["y"].as_f64()?,
                width: bounds["width"].as_f64()?,
                height: bounds["height"].as_f64()?,
            })
        });
    });
    render(&app);
}

#[tauri::command]
pub fn browser_occluded(app: AppHandle, window: Window, occluded: bool) {
    if active_browser_window(&app).is_none_or(|active| active.label() != window.label()) {
        return;
    }
    BROWSER.with_borrow_mut(|browser| browser.occluded = occluded);
    render(&app);
}

fn page_focus(app: &AppHandle, tab_id: &str, focused: bool) {
    if let Some(main) = active_browser_window(app) {
        let detail = json!({"tabId": tab_id, "focused": focused});
        let _ = main.eval(format!(
            "window.dispatchEvent(new CustomEvent('rant:browser-focused', {{detail:{detail}}}))"
        ));
    }
}
