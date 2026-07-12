//! Auth materialization: turn a request's first-class [`RequestAuth`] into the
//! effective header / query rows it contributes, applied at send time. One
//! place, shared by the engine (real sends) and the curl exporter, so the
//! wire form can never drift from what the UI promises. Interpolation of any
//! `{{references}}` has already happened by the time this runs.

use std::collections::HashSet;

use base64::Engine as _;

use super::types::{ApiKeyLocation, HttpRequest, KeyValue, RequestAuth};

/// The (headers, query) rows the auth config adds. Empty when the essential
/// value is blank, so a half-configured auth never sends a useless header.
pub fn materialize(auth: &RequestAuth) -> (Vec<KeyValue>, Vec<KeyValue>) {
    let authorization = |value: String| {
        vec![KeyValue { name: "Authorization".into(), value, enabled: true }]
    };
    match auth {
        RequestAuth::None => (vec![], vec![]),
        RequestAuth::Bearer { token } if token.is_empty() => (vec![], vec![]),
        RequestAuth::Bearer { token } => (authorization(format!("Bearer {token}")), vec![]),
        RequestAuth::Basic { username, password } if username.is_empty() && password.is_empty() => {
            (vec![], vec![])
        }
        RequestAuth::Basic { username, password } => {
            let encoded =
                base64::engine::general_purpose::STANDARD.encode(format!("{username}:{password}"));
            (authorization(format!("Basic {encoded}")), vec![])
        }
        RequestAuth::ApiKey { key, .. } if key.is_empty() => (vec![], vec![]),
        RequestAuth::ApiKey { key, value, location } => {
            let row = KeyValue { name: key.clone(), value: value.clone(), enabled: true };
            match location {
                ApiKeyLocation::Header => (vec![row], vec![]),
                ApiKeyLocation::Query => (vec![], vec![row]),
            }
        }
    }
}

/// Enabled headers plus the auth header, auth winning a name collision (its
/// header replaces a manually-set one of the same name).
pub fn effective_headers(req: &HttpRequest) -> Vec<KeyValue> {
    let (auth_headers, _) = materialize(&req.auth);
    let taken: HashSet<String> = auth_headers.iter().map(|h| h.name.to_lowercase()).collect();
    let mut out: Vec<KeyValue> = req
        .headers
        .iter()
        .filter(|h| !taken.contains(&h.name.to_lowercase()))
        .cloned()
        .collect();
    out.extend(auth_headers);
    out
}

/// The request's query rows plus any api-key-in-query row (query params may
/// repeat, so this only appends).
pub fn effective_query(req: &HttpRequest) -> Vec<KeyValue> {
    let (_, auth_query) = materialize(&req.auth);
    let mut out = req.query.clone();
    out.extend(auth_query);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base() -> HttpRequest {
        HttpRequest {
            method: "GET".into(),
            url: "https://x.test".into(),
            headers: vec![KeyValue { name: "Accept".into(), value: "*/*".into(), enabled: true }],
            query: vec![],
            body: super::super::types::RequestBody::None,
            options: Default::default(),
            auth: RequestAuth::None,
        }
    }

    #[test]
    fn bearer_and_basic_produce_authorization_and_skip_when_empty() {
        let (h, _) = materialize(&RequestAuth::Bearer { token: "t".into() });
        assert_eq!(h[0].value, "Bearer t");
        assert!(materialize(&RequestAuth::Bearer { token: String::new() }).0.is_empty());

        let (h, _) = materialize(&RequestAuth::Basic {
            username: "user".into(),
            password: "pw".into(),
        });
        assert_eq!(h[0].value, format!("Basic {}", base64::engine::general_purpose::STANDARD.encode("user:pw")));
    }

    #[test]
    fn api_key_routes_to_header_or_query() {
        let (h, q) = materialize(&RequestAuth::ApiKey {
            key: "X-Api-Key".into(),
            value: "abc".into(),
            location: ApiKeyLocation::Header,
        });
        assert_eq!(h[0].name, "X-Api-Key");
        assert!(q.is_empty());

        let (h, q) = materialize(&RequestAuth::ApiKey {
            key: "api_key".into(),
            value: "abc".into(),
            location: ApiKeyLocation::Query,
        });
        assert!(h.is_empty());
        assert_eq!(q[0].name, "api_key");
    }

    #[test]
    fn auth_header_overrides_a_manual_one() {
        let mut req = base();
        req.headers.push(KeyValue {
            name: "authorization".into(),
            value: "Bearer old".into(),
            enabled: true,
        });
        req.auth = RequestAuth::Bearer { token: "new".into() };
        let headers = effective_headers(&req);
        let auth: Vec<_> = headers.iter().filter(|h| h.name.eq_ignore_ascii_case("authorization")).collect();
        assert_eq!(auth.len(), 1, "no duplicate Authorization");
        assert_eq!(auth[0].value, "Bearer new");
        assert!(headers.iter().any(|h| h.name == "Accept"), "other headers kept");
    }
}
