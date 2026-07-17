//! Routine schema: a flow of steps. Branches are modeled as nested step
//! sequences (a `condition` carries its own `then`/`else` sub-flows), which
//! makes the structure both serializable and trivial to auto-lay-out left to
//! right — the structure *is* the layout.

use serde::{Deserialize, Serialize};
use specta::Type;

use crate::http::HttpRequest;

pub const SCHEMA_VERSION: u32 = 1;

/// serde `skip_serializing_if` for bools that default to false — keeps the flag
/// out of the YAML unless it's set.
fn is_false(b: &bool) -> bool {
    !*b
}

/// Capture a value from the previous response into a variable.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Capture {
    pub var: String,
    /// JSONPath-ish expression, e.g. `$.data.token`.
    pub path: String,
}

/// How a condition's rules combine: all pass / any passes / exactly one passes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Combinator {
    And,
    Or,
    Xor,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum RuleOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
    Contains,
    Exists,
    NotExists,
}

/// One comparison. Each side is a single string read at run time as either a
/// literal (numbers, `true`/`false`/`null`, quoted text) or a value path into
/// the run context (`login.status`, `login.body.price`, a captured variable).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub left: String,
    pub op: RuleOp,
    /// Unused for `exists` / `notExists`.
    #[serde(default)]
    pub right: String,
}

/// Structured predicate for a condition step.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Condition {
    pub combinator: Combinator,
    pub rules: Vec<Rule>,
}

impl Default for Condition {
    fn default() -> Self {
        Condition {
            combinator: Combinator::And,
            rules: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Step {
    Request {
        id: String,
        name: String,
        request: HttpRequest,
        /// When set, this step mirrors the workspace request with this id (a
        /// dragged-in "reference"); `request` is then only a fallback
        /// snapshot. Deleting the source inside Relay detaches references
        /// into isolated copies; a reference whose source is gone (deleted
        /// externally) renders as an invalid node and is skipped at run time.
        #[serde(rename = "sourceId", default, skip_serializing_if = "Option::is_none")]
        source_id: Option<String>,
        /// When true, a run serves this step's last recorded response instead of
        /// sending — "freeze" a result to iterate on downstream steps without
        /// re-hitting (or re-charging) the API. The response comes from the
        /// routine's persisted last run; if none is cached, the step sends.
        #[serde(default, skip_serializing_if = "is_false")]
        frozen: bool,
    },
    /// References another routine and runs it as a nested sub-flow. `sourceId`
    /// is the referenced routine's id (a reference, not a copy — edits to the
    /// source reflect); a missing source is skipped at run time, and a cycle is
    /// a run error. `inputs` bind the child's declared inputs to templates
    /// resolved in the caller's context; unbound inputs fall back to the child's
    /// declared defaults. The child's captured vars and final response are
    /// exposed under this step's slug (`{{name.var}}`, `{{name.body.x}}`,
    /// `{{name.status}}`).
    Subroutine {
        id: String,
        name: String,
        #[serde(rename = "sourceId", default, skip_serializing_if = "Option::is_none")]
        source_id: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        inputs: Vec<InputArg>,
    },
    Extract {
        id: String,
        name: String,
        captures: Vec<Capture>,
    },
    Delay {
        id: String,
        name: String,
        ms: u64,
    },
    /// Pauses the run and asks the operator to pick one item from an array in a
    /// prior response; the pick is stored under `capture` for downstream refs.
    Select {
        id: String,
        name: String,
        /// Path to an array in the run context, e.g. `list.body.items`.
        source: String,
        /// Per-item label template; `{{item.*}}` resolves against each element.
        label: String,
        /// Variable the picked item is stored under.
        capture: String,
    },
    /// Pauses the run and asks the operator for a scalar value, stored under
    /// `var` (the mid-run sibling of a declared `{{inputs.*}}`).
    Prompt {
        id: String,
        name: String,
        var: String,
        /// The question shown to the operator.
        label: String,
        #[serde(default)]
        default: String,
    },
    Condition {
        id: String,
        name: String,
        /// Structured predicate; `default` keeps pre-structured files loading
        /// (their legacy `expr` string is dropped).
        #[serde(default)]
        condition: Condition,
        #[serde(rename = "thenBranch")]
        then_branch: Vec<Step>,
        #[serde(rename = "elseBranch")]
        else_branch: Vec<Step>,
    },
    /// A test: the condition must hold or the step fails (stopping the run
    /// unless `continueOnError`). The failure detail names the rules that
    /// didn't hold and what their left side actually resolved to.
    Assert {
        id: String,
        name: String,
        #[serde(default)]
        condition: Condition,
    },
}

/// A declared routine input: referenced as `{{inputs.<name>}}`, resolved to
/// its default value (run-time prompting can layer on later).
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutineInput {
    pub name: String,
    #[serde(default)]
    pub default: String,
}

/// One argument bound on a `subroutine` step: the referenced routine's input
/// `name` receives `value`, a template interpolated in the caller's context.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InputArg {
    pub name: String,
    pub value: String,
}

/// Per-routine execution settings, editable from the routine's gear popup.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RoutineConfig {
    /// Pause inserted before every request after the first, so an unpaced
    /// routine can't hammer an API. Explicit Wait steps come on top.
    #[serde(default = "default_delay_ms")]
    pub default_delay_ms: u64,
    /// Keep running after a step fails (the report still marks the failure).
    #[serde(default)]
    pub continue_on_error: bool,
    /// Extra send attempts after a network failure (HTTP status codes are
    /// responses, not failures — branch on them with an If).
    #[serde(default)]
    pub retry_attempts: u32,
    /// Pause between retry attempts.
    #[serde(default = "default_backoff_ms")]
    pub retry_backoff_ms: u64,
    /// Declared inputs, resolved as `{{inputs.<name>}}`.
    #[serde(default)]
    pub inputs: Vec<RoutineInput>,
    /// Headers injected into every request step; a step's own header of the
    /// same name wins.
    #[serde(default)]
    pub default_headers: Vec<crate::http::types::KeyValue>,
    /// Hard budget for a whole run, in ms. 0 = unlimited.
    #[serde(default)]
    pub max_duration_ms: u64,
}

fn default_delay_ms() -> u64 {
    10
}

fn default_backoff_ms() -> u64 {
    500
}

impl Default for RoutineConfig {
    fn default() -> Self {
        RoutineConfig {
            default_delay_ms: default_delay_ms(),
            continue_on_error: false,
            retry_attempts: 0,
            retry_backoff_ms: default_backoff_ms(),
            inputs: Vec::new(),
            default_headers: Vec::new(),
            max_duration_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct Routine {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    /// Absent in pre-config files → defaults.
    #[serde(default)]
    pub config: RoutineConfig,
    pub steps: Vec<Step>,
    /// Optional environment binding (vault file path + variant id) this routine
    /// runs against. A fork can override these.
    pub vault_path: Option<String>,
    pub variant: Option<String>,
}

impl Routine {
    pub fn new(name: impl Into<String>) -> Self {
        Routine {
            schema_version: SCHEMA_VERSION,
            id: uuid::Uuid::new_v4().to_string(),
            name: name.into(),
            config: RoutineConfig::default(),
            steps: Vec::new(),
            vault_path: None,
            variant: None,
        }
    }
}

/// A node in the routines sidebar tree: a folder (a real directory) or a
/// routine leaf. Mirrors the requests `TreeNode` — a folder's `id`/`path` are
/// both its directory path; a routine's `id` is its uuid and `path` its file.
#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum RoutineNode {
    Folder {
        id: String,
        name: String,
        path: String,
        children: Vec<RoutineNode>,
    },
    Routine {
        id: String,
        name: String,
        path: String,
        #[serde(rename = "stepCount")]
        step_count: u32,
    },
}
