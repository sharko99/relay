//! Importers for foreign workspace formats. Each importer writes ordinary
//! workspace files through `storage::workspace`, so imported content behaves
//! exactly like hand-made content (naming, ordering, watching, history).

pub mod postman;
