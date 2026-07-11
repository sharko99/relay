//! Routines: file-based flows of steps with branches — authoring, storage,
//! and the execution engine. Live-linked forks land in a later milestone.

pub mod run;
pub mod schema;
pub mod store;

pub use schema::{Routine, RoutineNode};
