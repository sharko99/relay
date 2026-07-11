//! The app's session cookie jar — one per app run, like a browser profile:
//! responses store cookies, later requests to the same site send them back
//! (single sends and routine steps alike, which is what makes
//! login-then-call flows work). Memory only, never written to disk, gone on
//! quit. A request opts out with `options.use_cookies: false`.

use std::sync::{Arc, OnceLock};

use cookie_store::{CookieDomain, CookieExpiration, CookieStore};
use reqwest_cookie_store::CookieStoreMutex;
use serde::Serialize;
use specta::Type;

/// The shared jar; hand it to every client via `cookie_provider`.
pub fn jar() -> Arc<CookieStoreMutex> {
    static JAR: OnceLock<Arc<CookieStoreMutex>> = OnceLock::new();
    JAR.get_or_init(|| Arc::new(CookieStoreMutex::new(CookieStore::default())))
        .clone()
}

/// One stored cookie, as shown in the cookie manager.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct CookieInfo {
    pub domain: String,
    pub path: String,
    pub name: String,
    pub value: String,
    /// Expiry in ms since epoch; `None` is a session cookie.
    pub expires: Option<f64>,
    pub secure: bool,
    pub http_only: bool,
}

pub fn list() -> Vec<CookieInfo> {
    list_in(&jar().lock().unwrap())
}

pub fn remove(domain: &str, path: &str, name: &str) {
    jar().lock().unwrap().remove(domain, path, name);
}

pub fn clear() {
    jar().lock().unwrap().clear();
}

fn list_in(store: &CookieStore) -> Vec<CookieInfo> {
    store
        .iter_unexpired()
        .map(|c| CookieInfo {
            domain: match &c.domain {
                CookieDomain::HostOnly(host) => host.clone(),
                CookieDomain::Suffix(suffix) => suffix.clone(),
                _ => String::new(),
            },
            path: c.path().unwrap_or("/").to_string(),
            name: c.name().to_string(),
            value: c.value().to_string(),
            expires: match &c.expires {
                CookieExpiration::AtUtc(at) => Some(at.unix_timestamp() as f64 * 1000.0),
                CookieExpiration::SessionEnd => None,
            },
            secure: c.secure().unwrap_or(false),
            http_only: c.http_only().unwrap_or(false),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_with(entries: &[(&str, &str)]) -> CookieStore {
        let mut store = CookieStore::default();
        for (cookie, url) in entries {
            let url = reqwest::Url::parse(url).unwrap();
            store.parse(cookie, &url).unwrap();
        }
        store
    }

    #[test]
    fn lists_stored_cookies_with_attributes() {
        let store = store_with(&[
            ("sid=abc; Path=/; HttpOnly", "http://api.example.com/login"),
            ("theme=dark; Domain=example.com; Secure", "https://example.com/"),
        ]);
        let mut cookies = list_in(&store);
        cookies.sort_by(|a, b| a.name.cmp(&b.name));

        assert_eq!(cookies.len(), 2);
        assert_eq!(cookies[0].name, "sid");
        assert_eq!(cookies[0].domain, "api.example.com");
        assert_eq!(cookies[0].value, "abc");
        assert!(cookies[0].http_only);
        assert!(cookies[0].expires.is_none(), "session cookie");
        assert_eq!(cookies[1].name, "theme");
        assert_eq!(cookies[1].domain, "example.com");
        assert!(cookies[1].secure);
    }

    #[test]
    fn remove_and_clear_work_per_entry() {
        let mut store = store_with(&[
            ("a=1; Path=/", "http://x.test/"),
            ("b=2; Path=/", "http://x.test/"),
        ]);
        store.remove("x.test", "/", "a");
        assert_eq!(list_in(&store).len(), 1);
        store.clear();
        assert!(list_in(&store).is_empty());
    }
}
