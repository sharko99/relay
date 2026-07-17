//! Optional custom DNS resolver. When a workspace pins a DNS server in Network
//! settings, reqwest is handed a `hickory-resolver` that queries that server
//! directly (plain DNS, port 53) instead of the OS resolver — handy when the
//! local/ISP resolver is slow or unreliable. Unset means "use the system
//! resolver" (the default; this module isn't touched). Resolvers are built once
//! per server IP and reused, since construction sets up sockets.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, OnceLock};

use hickory_resolver::config::{NameServerConfigGroup, ResolverConfig, ResolverOpts};
use hickory_resolver::TokioAsyncResolver;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};

/// A reqwest DNS resolver backed by a hickory resolver pointed at one server.
/// Public so it can name reqwest's `dns_resolver<R: Resolve>(Arc<R>)` bound
/// (which needs a sized type, not `Arc<dyn Resolve>`).
pub struct HickoryResolver(Arc<TokioAsyncResolver>);

impl Resolve for HickoryResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let resolver = self.0.clone();
        Box::pin(async move {
            let lookup = resolver.lookup_ip(name.as_str()).await?;
            // Port 0 is a placeholder — reqwest fills in the request URL's port.
            let addrs: Addrs = Box::new(lookup.into_iter().map(|ip| SocketAddr::new(ip, 0)));
            Ok(addrs)
        })
    }
}

/// Process-wide cache: one resolver per server IP.
fn cache() -> &'static Mutex<HashMap<IpAddr, Arc<HickoryResolver>>> {
    static CACHE: OnceLock<Mutex<HashMap<IpAddr, Arc<HickoryResolver>>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// A reqwest resolver that queries `server` directly (plain DNS on port 53),
/// cached by server IP so repeated sends reuse one resolver.
pub fn resolver_for(server: IpAddr) -> Arc<HickoryResolver> {
    let mut map = cache().lock().unwrap();
    if let Some(existing) = map.get(&server) {
        return existing.clone();
    }
    let group = NameServerConfigGroup::from_ips_clear(&[server], 53, true);
    let config = ResolverConfig::from_parts(None, vec![], group);
    let resolver = TokioAsyncResolver::tokio(config, ResolverOpts::default());
    let handle = Arc::new(HickoryResolver(Arc::new(resolver)));
    map.insert(server, handle.clone());
    handle
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn builds_and_caches_a_resolver_per_server() {
        let a = resolver_for("1.1.1.1".parse().unwrap());
        let b = resolver_for("1.1.1.1".parse().unwrap());
        // Same IP → same cached handle (pointer-equal).
        assert!(Arc::ptr_eq(&a, &b));
        let c = resolver_for("9.9.9.9".parse().unwrap());
        assert!(!Arc::ptr_eq(&a, &c));
    }
}
