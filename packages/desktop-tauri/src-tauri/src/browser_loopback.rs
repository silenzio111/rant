use std::{cell::RefCell, net::IpAddr};

use block2::RcBlock;
use objc2::{rc::Retained, MainThreadMarker};
use objc2_foundation::{NSError, NSString};
use objc2_web_kit::{WKContentRuleList, WKContentRuleListStore};
use serde_json::json;
use tauri::Url;

const SUFFIX: &str = ".rant-ssh.localhost";

pub fn protect(ready: impl FnOnce(Retained<WKContentRuleList>) + 'static) {
    let mtm = MainThreadMarker::new().expect("WebKit main thread");
    let Some(store) = (unsafe { WKContentRuleListStore::defaultStore(mtm) }) else {
        eprintln!("[rant-browser] 无法创建 SSH 浏览器的回环过滤规则");
        return;
    };
    let hosts = [
        r"localhost\.?",
        r"127\.[0-9.]+",
        r"0\.0\.0\.0",
        r"\[::1?\]",
        r"\[::ffff:7f[0-9a-f]*:[0-9a-f]+\]",
        r"\[::ffff:127\.[0-9.]+\]",
        r"\[::ffff:0:0\]",
    ];
    let rules: Vec<_> = ["https?", "wss?"]
        .into_iter()
        .flat_map(|scheme| {
            hosts.map(|host| json!({
                "trigger": { "url-filter": format!(r"^{scheme}://([^/@?#]*@)?{host}[:/]") },
                "action": { "type": "block" }
            }))
        })
        .collect();
    let ready = RefCell::new(Some(ready));
    let completion = RcBlock::new(move |rules: *mut WKContentRuleList, error: *mut NSError| {
        if let Some(rules) = unsafe { Retained::retain(rules) } {
            if let Some(ready) = ready.take() {
                ready(rules);
            }
        } else if let Some(error) = unsafe { error.as_ref() } {
            eprintln!("[rant-browser] {}", error.localizedDescription());
        }
    });
    unsafe {
        store.compileContentRuleListForIdentifier_encodedContentRuleList_completionHandler(
            Some(&NSString::from_str("rant-ssh-loopback")),
            Some(&NSString::from_str(&json!(rules).to_string())),
            Some(&completion),
        );
    }
}

fn host(url: &Url) -> Option<&str> {
    Some(url.host_str()?.trim_matches(['[', ']']).trim_end_matches('.'))
}

fn loopback(host: &str) -> bool {
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V6(address)) => {
            address.is_loopback()
                || address.is_unspecified()
                || address
                    .to_ipv4_mapped()
                    .is_some_and(|mapped| mapped.is_loopback() || mapped.is_unspecified())
        }
        Ok(address) => address.is_loopback() || address.is_unspecified(),
        Err(_) => host == "localhost" || host.ends_with(".localhost"),
    }
}

pub fn is_unmapped(url: &Url) -> bool {
    host(url).is_some_and(|host| loopback(host) && original_host(host).is_none())
}

pub fn tunnel(url: &Url) -> Result<Option<Url>, &'static str> {
    let Some(host) = host(url).filter(|_| is_unmapped(url)) else {
        return Ok(None);
    };
    if url.scheme() != "http" {
        return Err("内置浏览器目前只能通过 SSH 打开远端回环上的 HTTP 页面");
    }
    let name = if host.contains(':') {
        format!("v6-{}-addr", host.replace(':', "-"))
    } else {
        host.to_owned()
    };
    let mut tunneled = url.clone();
    tunneled
        .set_host(Some(&format!("{name}{SUFFIX}")))
        .map_err(|_| "无效的 SSH 浏览器地址")?;
    Ok(Some(tunneled))
}

fn original_host(host: &str) -> Option<String> {
    let name = host.strip_suffix(SUFFIX)?;
    let address = match name
        .strip_prefix("v6-")
        .and_then(|value| value.strip_suffix("-addr"))
    {
        Some(value) => value.replace('-', ":"),
        None => name.to_owned(),
    };
    loopback(&address).then_some(address)
}

pub fn original(mut url: Url) -> Url {
    if let Some(host) = host(&url).and_then(original_host) {
        let address = if host.contains(':') {
            format!("[{host}]")
        } else {
            host
        };
        let _ = url.set_host(Some(&address));
    }
    url
}

#[cfg(test)]
mod tests {
    use super::{is_unmapped, original, tunnel, Url};

    #[test]
    fn preserves_ports_paths_and_the_remote_address_shown_in_the_app() {
        for address in ["localhost", "app.localhost", "127.0.0.4", "0.0.0.0", "[::1]", "[::ffff:127.0.0.1]"] {
            let url = Url::parse(&format!("http://{address}:3030/a?key=value#section")).unwrap();
            let tunneled = tunnel(&url).unwrap().unwrap();
            assert!(tunneled.host_str().unwrap().ends_with(".rant-ssh.localhost"));
            assert!(!is_unmapped(&tunneled));
            assert_eq!(original(tunneled), url);
        }
    }

    #[test]
    fn leaves_non_loopback_urls_alone_and_preserves_tls_validation() {
        let public = Url::parse("https://example.com/path").unwrap();
        assert_eq!(tunnel(&public).unwrap(), None);
        assert_eq!(original(public.clone()), public);
        assert!(tunnel(&Url::parse("https://localhost:3030").unwrap()).is_err());
        assert!(is_unmapped(&Url::parse("http://example.com.rant-ssh.localhost").unwrap()));
    }
}
