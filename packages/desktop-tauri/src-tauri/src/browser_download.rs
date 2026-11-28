use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    fs,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    sync::mpsc::Sender,
};

use block2::{Block, RcBlock};
use objc2::{
    define_class, rc::Retained, runtime::ProtocolObject, DefinedClass, MainThreadMarker,
    MainThreadOnly,
};
use objc2_foundation::{
    NSData, NSError, NSHTTPURLResponse, NSObject, NSObjectProtocol, NSProgressReporting, NSString,
    NSURLRequest, NSURLResponse, NSURL,
};
use objc2_web_kit::{WKDownload, WKDownloadDelegate, WKDownloadRedirectPolicy};
use serde_json::{json, Value};
use tauri::{AppHandle, Url};
use uuid::Uuid;

use crate::browser_download_files::{directory, filename, move_into_place};

struct Download {
    id: String,
    tab_id: String,
    url: Option<Url>,
    directory: PathBuf,
    sender: Sender<Value>,
    target: RefCell<Option<PathBuf>>,
    cancelling: Cell<bool>,
    finished: Cell<bool>,
}

impl Download {
    fn staging(&self) -> PathBuf {
        self.directory.join(format!(".rant-download-{}", self.id))
    }

    fn partial(&self) -> PathBuf {
        self.staging().join("partial")
    }

    fn emit(&self, event: &str, details: Value) {
        let _ = self.sender.send(json!({
            "event": event, "tabId": self.tab_id, "downloadId": self.id, "details": details
        }));
    }

    fn finish(&self, state: &str) {
        if self.finished.replace(true) {
            return;
        }
        let received = fs::metadata(self.partial())
            .map(|info| info.len())
            .unwrap_or_default();
        let mut state = state;
        let mut path = None;
        if state == "completed" {
            if let Some(target) = self.target.borrow().as_ref() {
                path = move_into_place(&self.partial(), target).ok();
            }
            if path.is_none() {
                state = "interrupted";
            }
        }
        let _ = fs::remove_file(self.partial());
        let _ = fs::remove_dir(self.staging());
        self.emit(
            "download-finished",
            json!({"state": state, "path": path, "receivedBytes": received}),
        );
        DOWNLOADS.with_borrow_mut(|active| active.remove(&self.id));
    }
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = Download]
    struct Delegate;

    unsafe impl NSObjectProtocol for Delegate {}

    unsafe impl WKDownloadDelegate for Delegate {
        #[unsafe(method(download:decideDestinationUsingResponse:suggestedFilename:completionHandler:))]
        fn destination(
            &self,
            _: &WKDownload,
            response: &NSURLResponse,
            suggested: &NSString,
            callback: &Block<dyn Fn(*mut NSURL)>,
        ) {
            let download = self.ivars();
            if download.cancelling.get() {
                callback.call((std::ptr::null_mut(),));
                return;
            }
            let filename = filename(&suggested.to_string());
            let target = download.directory.join(&filename);
            let staged = fs::create_dir_all(&download.directory)
                .and_then(|()| fs::DirBuilder::new().mode(0o700).create(download.staging()));
            if staged.is_err() {
                callback.call((std::ptr::null_mut(),));
                download.finish("interrupted");
                return;
            }
            let url =
                NSURL::fileURLWithPath(&NSString::from_str(&download.partial().to_string_lossy()));
            download.target.replace(Some(target));
            download.emit(
                "download-started",
                json!({
                    "filename": filename,
                    "url": download.url.as_ref().map(Url::as_str).unwrap_or(""),
                    "totalBytes": response.expectedContentLength().max(0),
                }),
            );
            callback.call((Retained::as_ptr(&url).cast_mut(),));
        }

        #[unsafe(method(download:willPerformHTTPRedirection:newRequest:decisionHandler:))]
        fn redirect(
            &self,
            _: &WKDownload,
            _: &NSHTTPURLResponse,
            request: &NSURLRequest,
            callback: &Block<dyn Fn(WKDownloadRedirectPolicy)>,
        ) {
            let url = request
                .URL()
                .and_then(|url| url.absoluteString())
                .and_then(|url| Url::parse(&url.to_string()).ok());
            let same_origin =
                self.ivars()
                    .url
                    .as_ref()
                    .zip(url.as_ref())
                    .is_some_and(|(original, next)| {
                        matches!(next.scheme(), "https" | "http")
                            && original.origin() == next.origin()
                    });
            callback.call((if same_origin {
                WKDownloadRedirectPolicy::Allow
            } else {
                WKDownloadRedirectPolicy::Cancel
            },));
        }

        #[unsafe(method(downloadDidFinish:))]
        fn finished(&self, _: &WKDownload) {
            self.ivars().finish("completed");
        }

        #[unsafe(method(download:didFailWithError:resumeData:))]
        fn failed(&self, _: &WKDownload, _: &NSError, _: Option<&NSData>) {
            self.ivars().finish(if self.ivars().cancelling.get() {
                "cancelled"
            } else {
                "interrupted"
            });
        }
    }
);

struct Transfer {
    handle: Retained<WKDownload>,
    delegate: Retained<Delegate>,
}

thread_local! {
    static DOWNLOADS: RefCell<HashMap<String, Transfer>> = RefCell::default();
}

pub fn start(app: &AppHandle, tab_id: &str, sender: Sender<Value>, native: &WKDownload) {
    let Some(directory) = directory(app) else {
        unsafe { native.cancel(None) };
        return;
    };
    let url = unsafe { native.originalRequest() }
        .and_then(|req| req.URL())
        .and_then(|url| url.absoluteString())
        .and_then(|url| Url::parse(&url.to_string()).ok());
    let id = Uuid::new_v4().to_string();
    let mtm = MainThreadMarker::new().expect("WebKit main thread");
    let delegate = mtm.alloc::<Delegate>().set_ivars(Download {
        id: id.clone(),
        tab_id: tab_id.into(),
        url,
        directory,
        sender,
        target: RefCell::default(),
        cancelling: Cell::new(false),
        finished: Cell::new(false),
    });
    let delegate: Retained<Delegate> = unsafe { objc2::msg_send![super(delegate), init] };
    let handle: Retained<WKDownload> = Retained::from(native);
    unsafe { handle.setDelegate(Some(ProtocolObject::from_ref(&*delegate))) };
    DOWNLOADS.with_borrow_mut(|active| active.insert(id, Transfer { handle, delegate }));
}

pub fn progress() -> Value {
    DOWNLOADS.with_borrow(|active| {
        let progress: Vec<_> = active
            .values()
            .filter_map(|transfer| {
                let download = transfer.delegate.ivars();
                if download.target.borrow().is_none() {
                    return None;
                }
                let progress = transfer.handle.progress();
                Some(json!({
                    "id": download.id,
                    "receivedBytes": progress.completedUnitCount().max(0),
                    "totalBytes": progress.totalUnitCount().max(0),
                }))
            })
            .collect();
        json!(progress)
    })
}

pub fn cancel(id: &str) -> Result<Value, String> {
    let transfer = DOWNLOADS.with_borrow(|active| {
        active
            .get(id)
            .map(|transfer| (transfer.handle.clone(), transfer.delegate.clone()))
    });
    let (handle, delegate) = transfer.ok_or("下载已经结束")?;
    if !delegate.ivars().cancelling.replace(true) {
        let callback = RcBlock::new(move |_: *mut NSData| delegate.ivars().finish("cancelled"));
        unsafe { handle.cancel(Some(&callback)) };
    }
    Ok(Value::Null)
}

pub fn cancel_all() {
    let ids = DOWNLOADS.with_borrow(|active| active.keys().cloned().collect::<Vec<_>>());
    for id in ids {
        let _ = cancel(&id);
    }
}

