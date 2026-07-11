//! curl ⇄ request conversion: paste a curl to import, export a request to curl.

pub mod export;
pub mod parse;

pub use export::export;
pub use parse::parse;
