use std::{
    ptr::NonNull,
    sync::{atomic::{AtomicUsize, Ordering}, mpsc::Sender, Arc},
};

use block2::RcBlock;
use objc2::{class, rc::Retained, sel, MainThreadMarker};
use objc2_foundation::{NSArray, NSDate, NSDictionary, NSHTTPCookie, NSString, NSURL, NSUUID};
use objc2_web_kit::WKWebsiteDataStore;
use serde_json::{json, Value};
use tauri::Url;

pub fn persistent_profiles() -> bool {
    class!(WKWebsiteDataStore)
        .metaclass()
        .responds_to(sel!(dataStoreForIdentifier:))
}

fn store(profile: &Value) -> Result<Retained<WKWebsiteDataStore>, String> {
    let bytes = serde_json::from_value::<[u8; 16]>(profile.clone())
        .ok()
        .filter(|bytes| bytes.iter().any(|byte| *byte != 0))
        .ok_or("无效的插件浏览器会话")?;
    if !persistent_profiles() {
        return Err("插件网页登录需要 macOS 14 或更新版本".into());
    }
    let mtm = MainThreadMarker::new().expect("WebKit main thread");
    Ok(unsafe { WKWebsiteDataStore::dataStoreForIdentifier(&NSUUID::from_bytes(bytes), mtm) })
}

fn domain_matches(host: &str, domain: &str) -> bool {
    let host = host.to_ascii_lowercase();
    let domain = domain.to_ascii_lowercase();
    if let Some(domain) = domain.strip_prefix('.') {
        !domain.is_empty() && (host == domain || host.ends_with(&format!(".{domain}")))
    } else {
        host == domain
    }
}

fn path_matches(request: &str, path: &str) -> bool {
    request == path
        || request
            .strip_prefix(path)
            .is_some_and(|suffix| path.ends_with('/') || suffix.starts_with('/'))
}

fn address(value: &Value) -> Option<Url> {
    let url = Url::parse(value.as_str()?).ok()?;
    (url.scheme() == "https"
        && url.has_host()
        && url.username().is_empty()
        && url.password().is_none())
    .then_some(url)
}

pub fn dispatch(id: u64, method: &str, request: &Value, sender: Sender<Value>) {
    if method == "plugin-supported" {
        super::browser::reply(&sender, id, Ok(json!(persistent_profiles())));
        return;
    }
    let store = match store(&request["profile"]) {
        Ok(store) => store,
        Err(error) => {
            super::browser::reply(&sender, id, Err(error));
            return;
        }
    };
    if method == "plugin-clear" {
        let mtm = MainThreadMarker::new().expect("WebKit main thread");
        let callback = RcBlock::new(move || super::browser::reply(&sender, id, Ok(Value::Null)));
        unsafe {
            store.removeDataOfTypes_modifiedSince_completionHandler(
                &WKWebsiteDataStore::allWebsiteDataTypes(mtm),
                &NSDate::distantPast(),
                &callback,
            );
        }
        return;
    }
    let Some(url) = address(&request["url"]) else {
        super::browser::reply(&sender, id, Err("无效的插件请求地址".into()));
        return;
    };
    let cookies = unsafe { store.httpCookieStore() };
    if method == "plugin-cookies" {
        let callback = RcBlock::new(move |items: NonNull<NSArray<NSHTTPCookie>>| {
            let cookies = unsafe { items.as_ref() };
            let mut selected = (0..cookies.count())
                .filter_map(|index| {
                    let cookie = cookies.objectAtIndex(index);
                    let path = cookie.path().to_string();
                    if !domain_matches(url.host_str()?, &cookie.domain().to_string())
                        || !path_matches(url.path(), &path)
                        || cookie.expiresDate().is_some_and(|date| date.timeIntervalSinceNow() <= 0.)
                    {
                        return None;
                    }
                    let name = cookie.name().to_string();
                    let value = cookie.value().to_string();
                    if name.bytes().any(|byte| byte <= b' ' || matches!(byte, b'=' | b';'))
                        || value.bytes().any(|byte| byte < b' ' || matches!(byte, b';' | 127))
                    {
                        return None;
                    }
                    Some((path.len(), format!("{name}={value}")))
                })
                .collect::<Vec<_>>();
            selected.sort_by_key(|(length, _)| std::cmp::Reverse(*length));
            let header = selected
                .into_iter()
                .take(128)
                .map(|(_, pair)| pair)
                .collect::<Vec<_>>()
                .join("; ");
            super::browser::reply(&sender, id, Ok(json!(header)));
        });
        unsafe { cookies.getAllCookies(&callback) };
        return;
    }
    let Some(native_url) = NSURL::URLWithString(&NSString::from_str(url.as_str())) else {
        super::browser::reply(&sender, id, Err("无效的插件请求地址".into()));
        return;
    };
    let key = NSString::from_str("Set-Cookie");
    let updates = request["cookies"]
        .as_array()
        .into_iter()
        .flatten()
        .take(50)
        .filter_map(|value| value.as_str().filter(|value| value.len() <= 4096))
        .flat_map(|value| {
            let headers = NSDictionary::<NSString, NSString>::from_slices(
                &[&*key],
                &[&*NSString::from_str(value)],
            );
            let found = NSHTTPCookie::cookiesWithResponseHeaderFields_forURL(&headers, &native_url);
            (0..found.count())
                .map(|index| found.objectAtIndex(index))
                .collect::<Vec<_>>()
        })
        .filter(|cookie| {
            url.host_str().is_some_and(|host| {
                host.eq_ignore_ascii_case(cookie.domain().to_string().trim_start_matches('.'))
            })
        })
        .collect::<Vec<_>>();
    if updates.is_empty() {
        super::browser::reply(&sender, id, Ok(Value::Null));
        return;
    }
    let remaining = Arc::new(AtomicUsize::new(updates.len()));
    for cookie in updates {
        let sender = sender.clone();
        let remaining = remaining.clone();
        let callback = RcBlock::new(move || {
            if remaining.fetch_sub(1, Ordering::AcqRel) == 1 {
                super::browser::reply(&sender, id, Ok(Value::Null));
            }
        });
        unsafe {
            if cookie.expiresDate().is_some_and(|date| date.timeIntervalSinceNow() <= 0.) {
                cookies.deleteCookie_completionHandler(&cookie, Some(&callback));
            } else {
                cookies.setCookie_completionHandler(&cookie, Some(&callback));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{domain_matches, path_matches};

    #[test]
    fn respects_cookie_domain_and_path_boundaries() {
        assert!(domain_matches("Forum.Example.org", ".example.org"));
        assert!(domain_matches("example.org", ".example.org"));
        assert!(!domain_matches("other.example.org", "example.org"));
        assert!(!domain_matches("notexample.org", ".example.org"));
        assert!(path_matches("/forum/messages", "/forum"));
        assert!(!path_matches("/forum-admin", "/forum"));
    }
}
