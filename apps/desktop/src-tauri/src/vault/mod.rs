//! Vaults: named containers of keys, each key holding one cell per variant.
//! A workspace/routine environment is a (vault, variant) pair. Secret values
//! live in the OS keychain; everything else is git-diffable YAML.

pub mod resolve;
pub mod schema;
pub mod secret;
pub mod store;

pub use schema::Vault;
