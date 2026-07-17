//! Routine execution engine.
//!
//! A run walks the step tree sequentially, keeping a context of step outcomes
//! (keyed by name slug) and extracted variables. `{{reference}}` placeholders
//! in request fields resolve against that context at send time:
//!
//!   {{login.status}}                 → 200
//!   {{login.body.access_token}}     → dot-path into the parsed JSON body
//!   {{login.headers.content-type}}  → header value (case-insensitive)
//!   {{login.durationMs}}            → total request time
//!   {{token}}                       → variable captured by an Extract step
//!
//! Vault variables are intentionally not resolved here (deferred design);
//! an unresolved reference fails the step with a clear message.

use std::collections::HashMap;
use std::path::Path;

use serde::Serialize;
use serde_json::{json, Value};
use specta::Type;

use super::schema::{Combinator, Condition, Routine, RoutineConfig, RuleOp, Step};
use crate::error::AppResult;
use crate::http::types::{KeyValue, ResponseBody};
use crate::http::{self, HttpRequest, HttpResponse, RequestBody};
use crate::storage::network::{self, NetworkContext};
use crate::storage::workspace;
use crate::util::now_millis;

// ── Public run types ─────────────────────────────────────────────────────────

/// Lightweight progress ping for live canvas animation.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunProgress {
    pub step_id: String,
    /// `running` | `succeeded` | `failed` | `skipped`
    pub state: String,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct StepRunRecord {
    pub step_id: String,
    /// The `{{slug…}}` handle this step is referenced by.
    pub slug: String,
    /// `succeeded` | `failed` | `skipped`
    pub state: String,
    /// Failure or skip reason.
    pub detail: Option<String>,
    pub duration_ms: Option<f64>,
    /// The request as actually sent, references resolved.
    pub resolved_request: Option<HttpRequest>,
    pub response: Option<HttpResponse>,
    pub condition_result: Option<bool>,
    /// Variables produced by an Extract step (values stringified).
    pub vars: Option<Vec<KeyValue>>,
    /// A `subroutine` step's exposed outputs as a JSON object string — the
    /// child's captured vars plus its final response fields (`body`, `status`,
    /// `headers`, `durationMs`), referenced as `{{slug.…}}`. None for every
    /// other kind. (JSON crosses IPC as text, like response bodies.)
    pub outputs: Option<String>,
    /// Wall-clock time this step finished, Unix epoch milliseconds. Powers the
    /// "last run" timestamp on a canvas node; survives per-step re-runs (only
    /// the re-run step gets a fresh stamp).
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunReport {
    pub ok: bool,
    pub error: Option<String>,
    pub steps: Vec<StepRunRecord>,
}

/// A pause point: the run is waiting for the operator to answer before it
/// continues. Surfaced to the frontend, which renders the choice and replies
/// via the `submit_run_input` command.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct RunPrompt {
    pub step_id: String,
    /// `select` | `prompt`.
    pub kind: String,
    /// The step's name, shown as the prompt heading.
    pub title: String,
    /// For `prompt`: the question. Unused for `select`.
    pub label: String,
    /// For `prompt`: the pre-filled default. Unused for `select`.
    pub default: String,
    /// For `select`: the choosable options, in source order.
    pub options: Vec<String>,
}

/// The operator's answer to a [`RunPrompt`].
#[derive(Debug, Clone, serde::Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InputReply {
    /// For `select`: the chosen index into `options`.
    pub index: Option<u32>,
    /// For `prompt`: the entered text.
    pub text: Option<String>,
}

/// Shared slot holding the reply channel for the prompt currently awaiting an
/// answer. The run stores a sender here and awaits; `submit_run_input` takes it
/// and completes the round-trip. One run at a time, so one slot suffices.
pub type PendingReply = std::sync::Arc<std::sync::Mutex<Option<tokio::sync::oneshot::Sender<InputReply>>>>;

// ── Context ─────────────────────────────────────────────────────────────────

struct StepOutcome {
    status: u16,
    duration_ms: f64,
    headers: Vec<KeyValue>,
    body_text: Option<String>,
    body_json: Option<Value>,
}

#[derive(Default)]
struct RunContext {
    steps: HashMap<String, StepOutcome>,
    vars: HashMap<String, Value>,
    /// Active vault variables (already resolved, secrets included). Lowest
    /// resolution priority: step slugs and extract vars shadow vault keys.
    vault: HashMap<String, String>,
    /// Slug of the most recent request step, for legacy `$.path` captures.
    last_request: Option<String>,
}

/// Step name → reference slug. Must mirror the frontend `slugify`.
pub fn slugify(name: &str) -> String {
    let words: Vec<&str> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|w| !w.is_empty())
        .collect();
    if words.is_empty() {
        return "step".into();
    }
    words
        .iter()
        .enumerate()
        .map(|(i, w)| {
            if i == 0 {
                w.to_lowercase()
            } else {
                let mut chars = w.chars();
                match chars.next() {
                    Some(f) => f.to_uppercase().collect::<String>() + &chars.as_str().to_lowercase(),
                    None => String::new(),
                }
            }
        })
        .collect()
}

// ── Value resolution ─────────────────────────────────────────────────────────

fn dig<'v>(mut cur: &'v Value, segs: &[&str]) -> Option<&'v Value> {
    for seg in segs {
        cur = match cur {
            Value::Object(map) => map.get(*seg)?,
            Value::Array(arr) => arr.get(seg.parse::<usize>().ok()?)?,
            _ => return None,
        };
    }
    Some(cur)
}

/// Resolve a dot-path (`login.body.token`, `token`, legacy `$.token`) against
/// the run context. Optional surrounding `{{ }}` is tolerated.
fn resolve_path(ctx: &RunContext, raw: &str) -> Option<Value> {
    let mut path = raw.trim();
    if let Some(inner) = path.strip_prefix("{{").and_then(|p| p.strip_suffix("}}")) {
        path = inner.trim();
    }
    if let Some(rest) = path.strip_prefix("$.") {
        let slug = ctx.last_request.clone()?;
        return resolve_path(ctx, &format!("{slug}.body.{rest}"));
    }

    let segs: Vec<&str> = path.split('.').collect();
    let head = *segs.first()?;

    // Exact slug match first, then case-insensitive — a step named in
    // camelCase slugs to all-lowercase, and typed paths shouldn't miss on it.
    let outcome = ctx.steps.get(head).or_else(|| {
        ctx.steps
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(head))
            .map(|(_, v)| v)
    });
    if let Some(outcome) = outcome {
        return match segs.get(1).copied().unwrap_or("body") {
            "status" => Some(json!(outcome.status)),
            "durationMs" => Some(json!(outcome.duration_ms)),
            "headers" => {
                let name = segs[2..].join(".").to_lowercase();
                if name.is_empty() {
                    let map: serde_json::Map<String, Value> = outcome
                        .headers
                        .iter()
                        .map(|h| (h.name.to_lowercase(), json!(h.value)))
                        .collect();
                    Some(Value::Object(map))
                } else {
                    outcome
                        .headers
                        .iter()
                        .find(|h| h.name.to_lowercase() == name)
                        .map(|h| json!(h.value))
                }
            }
            "body" => {
                let rest = &segs[2..];
                if rest.is_empty() {
                    return outcome
                        .body_json
                        .clone()
                        .or_else(|| outcome.body_text.clone().map(Value::String));
                }
                dig(outcome.body_json.as_ref()?, rest).cloned()
            }
            _ => None,
        };
    }

    if let Some(var) = ctx.vars.get(head) {
        return if segs.len() == 1 {
            Some(var.clone())
        } else {
            dig(var, &segs[1..]).cloned()
        };
    }

    // Vault variables resolve as plain strings, by exact name only.
    if segs.len() == 1 {
        return ctx.vault.get(head).map(|v| Value::String(v.clone()));
    }
    None
}

/// Resolve an extract/capture path, first substituting any embedded `{{refs}}`
/// (e.g. `items.{{idx}}.id`) so the array/object segment can be chosen
/// dynamically, then reading the result as a path. A path that is a single
/// fully-wrapped reference keeps its historical plain-path meaning — it is not
/// double-resolved into its own value.
fn resolve_capture_path(ctx: &RunContext, raw: &str) -> Option<Value> {
    let trimmed = raw.trim();
    let single_ref = trimmed.starts_with("{{")
        && trimmed.ends_with("}}")
        && trimmed.len() >= 4
        && !trimmed[2..trimmed.len() - 2].contains("{{");
    if !single_ref && trimmed.contains("{{") {
        return interpolate(trimmed, ctx).ok().and_then(|p| resolve_path(ctx, &p));
    }
    resolve_path(ctx, trimmed)
}

/// Build the frozen-response cache (step id → last response) from seed records.
fn frozen_cache(seed: &[StepRunRecord]) -> HashMap<String, HttpResponse> {
    seed.iter()
        .filter_map(|r| r.response.clone().map(|resp| (r.step_id.clone(), resp)))
        .collect()
}

/// Render a resolved value into text (strings unquoted, JSON otherwise).
fn value_to_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// Replace every `{{…}}` in `text`. Unresolved references are hard errors so
/// broken flows fail loudly instead of sending garbage.
fn interpolate(text: &str, ctx: &RunContext) -> Result<String, String> {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return Ok(out);
        };
        let expr = after[..end].trim();
        match resolve_path(ctx, expr) {
            Some(v) => out.push_str(&value_to_string(&v)),
            None => return Err(format!("unresolved reference `{{{{{expr}}}}}`")),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    Ok(out)
}

/// Interpolate every text surface of a request: URL, header/query values,
/// body text and field values, file path.
fn interpolate_request(req: &HttpRequest, ctx: &RunContext) -> Result<HttpRequest, String> {
    let mut out = req.clone();
    out.url = interpolate(&out.url, ctx)?;
    for h in &mut out.headers {
        h.value = interpolate(&h.value, ctx)?;
    }
    for q in &mut out.query {
        q.value = interpolate(&q.value, ctx)?;
    }
    out.body = match out.body {
        RequestBody::None => RequestBody::None,
        RequestBody::Text { text, content_type } => RequestBody::Text {
            text: interpolate(&text, ctx)?,
            content_type,
        },
        RequestBody::Json { text } => RequestBody::Json {
            text: interpolate(&text, ctx)?,
        },
        RequestBody::Form { mut fields } => {
            for f in &mut fields {
                f.value = interpolate(&f.value, ctx)?;
            }
            RequestBody::Form { fields }
        }
        RequestBody::Multipart { mut fields } => {
            for f in &mut fields {
                f.value = interpolate(&f.value, ctx)?;
            }
            RequestBody::Multipart { fields }
        }
        RequestBody::File { path, content_type } => RequestBody::File {
            path: interpolate(&path, ctx)?,
            content_type,
        },
        RequestBody::Graphql { query, variables } => RequestBody::Graphql {
            query: interpolate(&query, ctx)?,
            variables: interpolate(&variables, ctx)?,
        },
    };
    Ok(out)
}

// ── Condition evaluation ─────────────────────────────────────────────────────

/// A rule side: literal number / bool / null / quoted string, else a path.
fn rule_side(ctx: &RunContext, raw: &str) -> Option<Value> {
    let t = raw.trim();
    if t.is_empty() {
        return None;
    }
    if let Ok(n) = t.parse::<f64>() {
        return Some(json!(n));
    }
    match t {
        "true" => return Some(json!(true)),
        "false" => return Some(json!(false)),
        "null" => return Some(Value::Null),
        _ => {}
    }
    if (t.starts_with('"') && t.ends_with('"') && t.len() >= 2)
        || (t.starts_with('\'') && t.ends_with('\'') && t.len() >= 2)
    {
        return Some(json!(t[1..t.len() - 1].to_string()));
    }
    resolve_path(ctx, t)
}

fn as_num(v: &Value) -> Option<f64> {
    match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    }
}

/// Loose equality: numeric when both sides read as numbers, JSON otherwise.
fn loose_eq(l: &Value, r: &Value) -> bool {
    match (as_num(l), as_num(r)) {
        (Some(a), Some(b)) => a == b,
        _ => l == r,
    }
}

fn eval_rule(ctx: &RunContext, rule: &super::schema::Rule) -> bool {
    match rule.op {
        RuleOp::Exists | RuleOp::NotExists => {
            let present = matches!(resolve_path(ctx, &rule.left), Some(v) if !v.is_null());
            (rule.op == RuleOp::Exists) == present
        }
        op => {
            let (Some(l), Some(r)) = (rule_side(ctx, &rule.left), rule_side(ctx, &rule.right))
            else {
                return false; // missing data never satisfies a comparison
            };
            match op {
                RuleOp::Eq => loose_eq(&l, &r),
                RuleOp::Ne => !loose_eq(&l, &r),
                RuleOp::Gt | RuleOp::Gte | RuleOp::Lt | RuleOp::Lte => {
                    let ord = match (as_num(&l), as_num(&r)) {
                        (Some(a), Some(b)) => a.partial_cmp(&b),
                        _ => match (&l, &r) {
                            (Value::String(a), Value::String(b)) => Some(a.cmp(b)),
                            _ => None,
                        },
                    };
                    let Some(ord) = ord else { return false };
                    match op {
                        RuleOp::Gt => ord.is_gt(),
                        RuleOp::Gte => ord.is_ge(),
                        RuleOp::Lt => ord.is_lt(),
                        RuleOp::Lte => ord.is_le(),
                        _ => unreachable!(),
                    }
                }
                RuleOp::Contains => match &l {
                    Value::String(s) => s.contains(&value_to_string(&r)),
                    Value::Array(items) => items.iter().any(|it| loose_eq(it, &r)),
                    Value::Object(map) => map.contains_key(&value_to_string(&r)),
                    _ => false,
                },
                _ => unreachable!(),
            }
        }
    }
}

fn op_label(op: RuleOp) -> &'static str {
    match op {
        RuleOp::Eq => "==",
        RuleOp::Ne => "!=",
        RuleOp::Gt => ">",
        RuleOp::Gte => ">=",
        RuleOp::Lt => "<",
        RuleOp::Lte => "<=",
        RuleOp::Contains => "contains",
        RuleOp::Exists => "exists",
        RuleOp::NotExists => "not exists",
    }
}

fn clip(text: &str) -> String {
    if text.chars().count() <= 80 {
        return text.to_string();
    }
    let cut: String = text.chars().take(80).collect();
    format!("{cut}…")
}

/// A readable assert failure: the rules that didn't hold, with what their
/// left side actually resolved to. Secrets are scrubbed later by `redact`.
fn assert_failure(ctx: &RunContext, cond: &Condition) -> String {
    let rules: Vec<_> = cond.rules.iter().filter(|r| !r.left.trim().is_empty()).collect();
    if cond.combinator == Combinator::Xor {
        let passed = rules.iter().filter(|r| eval_rule(ctx, r)).count();
        if passed > 1 {
            return format!("assertion failed: exactly one rule must pass ({passed} passed)");
        }
    }
    let failed: Vec<String> = rules
        .iter()
        .filter(|r| !eval_rule(ctx, r))
        .map(|r| {
            let text = match r.op {
                RuleOp::Exists | RuleOp::NotExists => {
                    format!("{} {}", r.left.trim(), op_label(r.op))
                }
                op => format!("{} {} {}", r.left.trim(), op_label(op), r.right.trim()),
            };
            match rule_side(ctx, &r.left) {
                Some(v) => format!("{text} (got {})", clip(&value_to_string(&v))),
                None => format!("{text} (no value)"),
            }
        })
        .collect();
    format!("assertion failed: {}", failed.join(", "))
}

/// Empty (or all-blank) conditions pass — the then branch always runs.
fn eval_condition(ctx: &RunContext, cond: &Condition) -> bool {
    let rules: Vec<_> = cond.rules.iter().filter(|r| !r.left.trim().is_empty()).collect();
    if rules.is_empty() {
        return true;
    }
    let passed = rules.iter().filter(|r| eval_rule(ctx, r)).count();
    match cond.combinator {
        Combinator::And => passed == rules.len(),
        Combinator::Or => passed > 0,
        Combinator::Xor => passed == 1,
    }
}

// ── Runner ──────────────────────────────────────────────────────────────────

enum Flow {
    Continue,
    Done,
}

struct Runner<'e> {
    sources: HashMap<String, HttpRequest>,
    /// Referenced routines by id, for `subroutine` steps (loaded once up front).
    routines: HashMap<String, Routine>,
    /// Routine-id stack of the current nesting, for cycle detection. Seeded with
    /// the top routine's id; a `subroutine` whose target is already here errors.
    run_stack: Vec<String>,
    emit: Box<dyn Fn(RunProgress) + Send + Sync + 'e>,
    /// Surfaces an interactive step's prompt to the frontend.
    emit_prompt: Box<dyn Fn(RunPrompt) + Send + Sync + 'e>,
    /// Where the operator's reply lands (filled by `submit_run_input`).
    pending: PendingReply,
    /// Last-run responses (step id → response) that `frozen` steps serve
    /// instead of sending. Built from the run's seed records.
    frozen: HashMap<String, HttpResponse>,
    ctx: RunContext,
    records: Vec<StepRunRecord>,
    error: Option<String>,
    until: Option<String>,
    config: RoutineConfig,
    sent_any_request: bool,
    /// Full runs walk condition branches; explicit step-list runs do not.
    descend_branches: bool,
    /// Machine-local proxy / mTLS / CA settings for this workspace, resolved
    /// once and applied to every send.
    net: NetworkContext,
}

fn record(step_id: &str, slug: &str, state: &str) -> StepRunRecord {
    StepRunRecord {
        step_id: step_id.into(),
        slug: slug.into(),
        state: state.into(),
        detail: None,
        duration_ms: None,
        resolved_request: None,
        response: None,
        condition_result: None,
        vars: None,
        outputs: None,
        finished_at: None,
    }
}

/// A subroutine's exposed outputs from its final context: its captured vars
/// (excluding the child's own `inputs`) plus its final response fields, so a
/// caller resolves `{{slug.var}}`, `{{slug.body.x}}`, `{{slug.status}}`.
fn subroutine_outputs(ctx: &RunContext) -> Value {
    let mut obj = serde_json::Map::new();
    if let Some(slug) = &ctx.last_request {
        if let Some(o) = ctx.steps.get(slug) {
            obj.insert("status".into(), json!(o.status));
            obj.insert("durationMs".into(), json!(o.duration_ms));
            let headers: serde_json::Map<String, Value> = o
                .headers
                .iter()
                .map(|h| (h.name.to_lowercase(), json!(h.value)))
                .collect();
            obj.insert("headers".into(), Value::Object(headers));
            let body = o
                .body_json
                .clone()
                .or_else(|| o.body_text.clone().map(Value::String))
                .unwrap_or(Value::Null);
            obj.insert("body".into(), body);
        }
    }
    // Explicitly captured vars win over the reserved response keys.
    for (k, v) in &ctx.vars {
        if k != "inputs" {
            obj.insert(k.clone(), v.clone());
        }
    }
    Value::Object(obj)
}

fn outcome_of(resp: &HttpResponse) -> StepOutcome {
    let body_text = match &resp.body {
        ResponseBody::Text { text } => Some(text.clone()),
        _ => None,
    };
    let body_json = body_text.as_deref().and_then(|t| serde_json::from_str(t).ok());
    StepOutcome {
        status: resp.status,
        duration_ms: resp.timing.total_ms,
        headers: resp.headers.clone(),
        body_text,
        body_json,
    }
}

impl Runner<'_> {
    fn ping(&self, step_id: &str, state: &str) {
        (self.emit)(RunProgress {
            step_id: step_id.into(),
            state: state.into(),
        });
    }

    /// Stamp a record with its wall-clock finish time and store it.
    fn push(&mut self, rec: StepRunRecord) {
        self.records.push(StepRunRecord {
            finished_at: Some(now_millis()),
            ..rec
        });
    }

    /// Surface a prompt and await the operator's reply. Returns `None` if the
    /// reply channel closes without an answer — in practice a cancel, which the
    /// outer race also handles by dropping this future.
    async fn request_input(&self, prompt: RunPrompt) -> Option<InputReply> {
        let (tx, rx) = tokio::sync::oneshot::channel();
        *self.pending.lock().unwrap() = Some(tx);
        (self.emit_prompt)(prompt);
        rx.await.ok()
    }

    fn fail(&mut self, rec: StepRunRecord, message: String) -> Flow {
        let step_id = rec.step_id.clone();
        self.ping(&step_id, "failed");
        self.push(StepRunRecord {
            state: "failed".into(),
            detail: Some(message.clone()),
            ..rec
        });
        // The run's error is the first failure, even when it keeps going.
        if self.error.is_none() {
            self.error = Some(message);
        }
        if self.config.continue_on_error {
            self.stop_if_until(&step_id)
        } else {
            Flow::Done
        }
    }

    fn run_seq<'s>(
        &'s mut self,
        steps: &'s [Step],
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Flow> + Send + 's>> {
        Box::pin(async move {
            for step in steps {
                if matches!(self.run_step(step).await, Flow::Done) {
                    return Flow::Done;
                }
            }
            Flow::Continue
        })
    }

    /// Run `child` as a nested sub-flow and return its final context + error.
    /// The caller's vault carries over; the child's inputs are its declared
    /// defaults overlaid with the resolved `args`. The runner's own state is
    /// swapped to the child's for the duration and restored afterward, and the
    /// child's step records are dropped — only its outputs surface, so no child
    /// resolved-request (and thus no child secret) reaches the parent report.
    async fn run_subroutine(
        &mut self,
        child: &Routine,
        child_id: &str,
        args: HashMap<String, String>,
    ) -> (RunContext, Option<String>) {
        let mut inputs_map = serde_json::Map::new();
        for i in child.config.inputs.iter().filter(|i| !i.name.trim().is_empty()) {
            inputs_map.insert(i.name.trim().to_string(), json!(i.default));
        }
        for (k, v) in args {
            inputs_map.insert(k, json!(v));
        }
        let mut child_ctx = RunContext {
            vault: self.ctx.vault.clone(),
            ..RunContext::default()
        };
        child_ctx.vars.insert("inputs".into(), Value::Object(inputs_map));

        // Swap runner state to the child's for the duration of its run.
        let saved_ctx = std::mem::replace(&mut self.ctx, child_ctx);
        let saved_config = std::mem::replace(&mut self.config, child.config.clone());
        let saved_sent = std::mem::replace(&mut self.sent_any_request, false);
        let saved_until = self.until.take();
        let saved_descend = std::mem::replace(&mut self.descend_branches, true);
        let saved_error = self.error.take();
        let saved_frozen = std::mem::take(&mut self.frozen);
        let mark = self.records.len();
        self.run_stack.push(child_id.to_string());

        self.run_seq(&child.steps).await;

        // Extract the child's results, then restore the caller's state.
        self.run_stack.pop();
        self.records.truncate(mark);
        let child_error = std::mem::replace(&mut self.error, saved_error);
        let child_ctx = std::mem::replace(&mut self.ctx, saved_ctx);
        self.config = saved_config;
        self.sent_any_request = saved_sent;
        self.until = saved_until;
        self.descend_branches = saved_descend;
        self.frozen = saved_frozen;

        (child_ctx, child_error)
    }

    async fn run_step(&mut self, step: &Step) -> Flow {
        let (id, slug) = match step {
            Step::Request { id, name, .. }
            | Step::Subroutine { id, name, .. }
            | Step::Extract { id, name, .. }
            | Step::Delay { id, name, .. }
            | Step::Select { id, name, .. }
            | Step::Prompt { id, name, .. }
            | Step::Condition { id, name, .. }
            | Step::Assert { id, name, .. } => (id.clone(), slugify(name)),
        };
        self.ping(&id, "running");
        let base = record(&id, &slug, "succeeded");

        match step {
            Step::Request { request, source_id, frozen, .. } => {
                // A reference resolves to its source's *current* content; a
                // missing source is skipped, never fatal.
                let mut effective = match source_id {
                    Some(sid) => match self.sources.get(sid) {
                        Some(src) => src.clone(),
                        None => {
                            self.ping(&id, "skipped");
                            self.push(StepRunRecord {
                                state: "skipped".into(),
                                detail: Some("source request no longer exists".into()),
                                ..base
                            });
                            return self.stop_if_until(&id);
                        }
                    },
                    None => request.clone(),
                };
                // Config default headers apply when the step doesn't set the
                // same header itself (its own always wins).
                for dh in self.config.default_headers.iter().filter(|h| h.enabled) {
                    let taken = effective.headers.iter().any(|h| {
                        h.enabled && h.name.eq_ignore_ascii_case(&dh.name)
                    });
                    if !dh.name.is_empty() && !taken {
                        effective.headers.push(dh.clone());
                    }
                }
                let resolved = match interpolate_request(&effective, &self.ctx) {
                    Ok(r) => r,
                    Err(e) => return self.fail(base, e),
                };
                // Frozen: serve the last recorded response instead of sending,
                // so downstream steps re-run against real data without hitting
                // the API. Falls through to a live send if nothing is cached.
                if *frozen {
                    if let Some(resp) = self.frozen.get(&id).cloned() {
                        let outcome = outcome_of(&resp);
                        let duration = outcome.duration_ms;
                        self.ctx.steps.insert(slug.clone(), outcome);
                        self.ctx.last_request = Some(slug.clone());
                        self.ping(&id, "succeeded");
                        self.push(StepRunRecord {
                            duration_ms: Some(duration),
                            detail: Some("frozen".into()),
                            resolved_request: Some(resolved),
                            response: Some(resp),
                            ..base
                        });
                        return self.stop_if_until(&id);
                    }
                }
                if self.sent_any_request && self.config.default_delay_ms > 0 {
                    tokio::time::sleep(std::time::Duration::from_millis(
                        self.config.default_delay_ms,
                    ))
                    .await;
                }
                self.sent_any_request = true;
                // Network failures retry with a fixed backoff; HTTP statuses
                // are responses (branch on them), so they never retry.
                let mut outcome = http::send(resolved.clone(), &self.net).await;
                for _ in 0..self.config.retry_attempts {
                    if outcome.is_ok() {
                        break;
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(
                        self.config.retry_backoff_ms,
                    ))
                    .await;
                    outcome = http::send(resolved.clone(), &self.net).await;
                }
                match outcome {
                    Ok(resp) => {
                        let outcome = outcome_of(&resp);
                        let duration = outcome.duration_ms;
                        self.ctx.steps.insert(slug.clone(), outcome);
                        self.ctx.last_request = Some(slug.clone());
                        self.ping(&id, "succeeded");
                        self.push(StepRunRecord {
                            duration_ms: Some(duration),
                            resolved_request: Some(resolved),
                            response: Some(resp),
                            ..base
                        });
                    }
                    Err(e) => {
                        let rec = StepRunRecord {
                            resolved_request: Some(resolved),
                            ..base
                        };
                        return self.fail(rec, e.to_string());
                    }
                }
            }

            Step::Subroutine { source_id, inputs, .. } => {
                // A reference resolves to the current source routine; a missing
                // (or unset) source is skipped, never fatal — like a request ref.
                let child = match source_id.as_ref().and_then(|sid| {
                    self.routines.get(sid).cloned().map(|r| (sid.clone(), r))
                }) {
                    Some(pair) => pair,
                    None => {
                        self.ping(&id, "skipped");
                        self.push(StepRunRecord {
                            state: "skipped".into(),
                            detail: Some("referenced routine no longer exists".into()),
                            ..base
                        });
                        return self.stop_if_until(&id);
                    }
                };
                let (child_id, child) = child;
                // A routine can't (transitively) call itself.
                if self.run_stack.contains(&child_id) {
                    return self.fail(base, format!("circular routine reference: {}", child.name));
                }
                // Bind the child's inputs from templates resolved in *this*
                // context; unbound inputs keep the child's declared defaults.
                let mut args: HashMap<String, String> = HashMap::new();
                for arg in inputs
                    .iter()
                    .filter(|a| !a.name.trim().is_empty() && !a.value.trim().is_empty())
                {
                    match interpolate(&arg.value, &self.ctx) {
                        Ok(v) => {
                            args.insert(arg.name.trim().to_string(), v);
                        }
                        Err(e) => return self.fail(base, e),
                    }
                }
                let (child_ctx, child_error) =
                    self.run_subroutine(&child, &child_id, args).await;
                if let Some(e) = child_error {
                    return self.fail(base, format!("{}: {e}", child.name));
                }
                // Expose the child's outputs under this step's slug and record
                // them (as a JSON string, the IPC-friendly shape).
                let outputs = subroutine_outputs(&child_ctx);
                let outputs_str = serde_json::to_string(&outputs).unwrap_or_else(|_| "{}".into());
                self.ctx.vars.insert(slug.clone(), outputs);
                self.ping(&id, "succeeded");
                self.push(StepRunRecord {
                    outputs: Some(outputs_str),
                    ..base
                });
            }

            Step::Extract { captures, .. } => {
                let mut vars = Vec::new();
                let mut missing = Vec::new();
                for c in captures.iter().filter(|c| !c.var.trim().is_empty()) {
                    match resolve_capture_path(&self.ctx, &c.path) {
                        Some(v) => {
                            vars.push(KeyValue {
                                name: c.var.trim().to_string(),
                                value: value_to_string(&v),
                                enabled: true,
                            });
                            self.ctx.vars.insert(c.var.trim().to_string(), v);
                        }
                        None => missing.push(c.path.clone()),
                    }
                }
                if !missing.is_empty() {
                    return self.fail(base, format!("could not resolve {}", missing.join(", ")));
                }
                self.ping(&id, "succeeded");
                self.push(StepRunRecord {
                    vars: Some(vars),
                    ..base
                });
            }

            Step::Delay { ms, .. } => {
                tokio::time::sleep(std::time::Duration::from_millis(*ms)).await;
                self.ping(&id, "succeeded");
                self.push(StepRunRecord {
                    duration_ms: Some(*ms as f64),
                    ..base
                });
            }

            Step::Select { name, source, label, capture, .. } => {
                let items = match resolve_path(&self.ctx, source) {
                    Some(Value::Array(items)) => items,
                    Some(_) => return self.fail(base, format!("`{source}` is not a list")),
                    None => return self.fail(base, format!("`{source}` did not resolve")),
                };
                if items.is_empty() {
                    return self.fail(base, format!("`{source}` is empty — nothing to pick"));
                }
                // Render one label per item, with `{{item.*}}` bound to it.
                let mut options = Vec::with_capacity(items.len());
                for it in &items {
                    self.ctx.vars.insert("item".into(), it.clone());
                    options.push(interpolate(label, &self.ctx).unwrap_or_else(|_| value_to_string(it)));
                }
                self.ctx.vars.remove("item");

                let reply = self
                    .request_input(RunPrompt {
                        step_id: id.clone(),
                        kind: "select".into(),
                        title: name.clone(),
                        label: String::new(),
                        default: String::new(),
                        options,
                    })
                    .await;
                let Some(idx) = reply.and_then(|r| r.index).map(|i| i as usize) else {
                    self.ping(&id, "skipped");
                    self.push(StepRunRecord {
                        state: "skipped".into(),
                        detail: Some("no selection".into()),
                        ..base
                    });
                    return Flow::Done;
                };
                let picked = items.get(idx).cloned().unwrap_or(Value::Null);
                let display = value_to_string(&picked);
                let var = capture.trim().to_string();
                if !var.is_empty() {
                    self.ctx.vars.insert(var.clone(), picked);
                }
                self.ping(&id, "succeeded");
                self.push(StepRunRecord {
                    vars: Some(vec![KeyValue { name: var, value: display, enabled: true }]),
                    ..base
                });
            }

            Step::Prompt { name, var, label, default, .. } => {
                let reply = self
                    .request_input(RunPrompt {
                        step_id: id.clone(),
                        kind: "prompt".into(),
                        title: name.clone(),
                        label: label.clone(),
                        default: default.clone(),
                        options: Vec::new(),
                    })
                    .await;
                let Some(reply) = reply else {
                    self.ping(&id, "skipped");
                    self.push(StepRunRecord {
                        state: "skipped".into(),
                        detail: Some("no input".into()),
                        ..base
                    });
                    return Flow::Done;
                };
                let text = reply.text.unwrap_or_else(|| default.clone());
                let name = var.trim().to_string();
                if !name.is_empty() {
                    self.ctx.vars.insert(name.clone(), json!(text.clone()));
                }
                self.ping(&id, "succeeded");
                self.push(StepRunRecord {
                    vars: Some(vec![KeyValue { name, value: text, enabled: true }]),
                    ..base
                });
            }

            Step::Condition { condition, then_branch, else_branch, .. } => {
                let result = eval_condition(&self.ctx, condition);
                self.ping(&id, "succeeded");
                self.push(StepRunRecord {
                    condition_result: Some(result),
                    ..base
                });
                if let Flow::Done = self.stop_if_until(&id) {
                    return Flow::Done;
                }
                if !self.descend_branches {
                    return Flow::Continue;
                }
                let branch = if result { then_branch } else { else_branch };
                return self.run_seq(branch).await;
            }

            Step::Assert { condition, .. } => {
                if !eval_condition(&self.ctx, condition) {
                    return self.fail(
                        StepRunRecord { condition_result: Some(false), ..base },
                        assert_failure(&self.ctx, condition),
                    );
                }
                self.ping(&id, "succeeded");
                self.push(StepRunRecord { condition_result: Some(true), ..base });
            }
        }

        self.stop_if_until(&id)
    }

    fn stop_if_until(&self, id: &str) -> Flow {
        if self.until.as_deref() == Some(id) {
            Flow::Done
        } else {
            Flow::Continue
        }
    }
}

/// Pending until the cancel flag flips to true; never resolves otherwise —
/// including when the sender is dropped without ever cancelling.
async fn cancelled(rx: Option<tokio::sync::watch::Receiver<bool>>) {
    if let Some(mut rx) = rx {
        if rx.wait_for(|c| *c).await.is_ok() {
            return;
        }
    }
    std::future::pending::<()>().await;
}

/// Execute a routine (optionally only up to and including `until_step`).
/// The report is exhaustive for every step that ran; a step failure stops the
/// run but still yields a report. `vault_vars` are the active environment's
/// resolved variables; `secret_values` are redacted from the report so
/// keychain secrets never reach the frontend. Flipping `cancel` to true stops
/// the run between steps or mid-step (dropping any in-flight request).
#[allow(clippy::too_many_arguments)] // interactive prompts add a sink + reply slot
pub async fn run(
    root: &Path,
    routine: &Routine,
    until_step: Option<String>,
    seed: &[StepRunRecord],
    vault_vars: HashMap<String, String>,
    secret_values: Vec<String>,
    cancel: Option<tokio::sync::watch::Receiver<bool>>,
    pending: PendingReply,
    emit: impl Fn(RunProgress) + Send + Sync,
    emit_prompt: impl Fn(RunPrompt) + Send + Sync,
) -> AppResult<RunReport> {
    *pending.lock().unwrap() = None; // drop any stale reply channel
    let sources: HashMap<String, HttpRequest> =
        workspace::collect_requests(&root.join("requests"))
            .into_iter()
            .map(|n| (n.id, n.request))
            .collect();

    let mut ctx = RunContext {
        vault: vault_vars,
        ..RunContext::default()
    };
    seed_inputs(&mut ctx, &routine.config);

    let mut runner = Runner {
        sources,
        routines: super::store::all_by_id(root),
        run_stack: vec![routine.id.clone()],
        emit: Box::new(emit),
        emit_prompt: Box::new(emit_prompt),
        pending,
        frozen: frozen_cache(seed),
        ctx,
        records: Vec::new(),
        error: None,
        until: until_step,
        config: routine.config.clone(),
        sent_any_request: false,
        descend_branches: true,
        net: network::context_for(root),
    };

    // 0 = unlimited; otherwise the whole run races a hard budget. Either way
    // it also races the cancel signal — losing drops the runner future, which
    // aborts any in-flight request or sleep.
    let budget_ms = routine.config.max_duration_ms;
    let interruption = {
        let work = async {
            if budget_ms == 0 {
                runner.run_seq(&routine.steps).await;
                None
            } else {
                let budget = std::time::Duration::from_millis(budget_ms);
                match tokio::time::timeout(budget, runner.run_seq(&routine.steps)).await {
                    Ok(_) => None,
                    Err(_) => Some(format!("run exceeded the {budget_ms} ms budget")),
                }
            }
        };
        tokio::select! {
            note = work => note,
            () = cancelled(cancel) => Some("run cancelled".into()),
        }
    };
    if let Some(note) = interruption {
        if runner.error.is_none() {
            runner.error = Some(note);
        }
    }

    let mut records = runner.records;
    let mut error = runner.error;
    redact(&mut records, &mut error, &secret_values);

    Ok(RunReport { ok: error.is_none(), error, steps: records })
}

/// Declared inputs resolve as `{{inputs.<name>}}` via the vars object.
fn seed_inputs(ctx: &mut RunContext, config: &RoutineConfig) {
    if config.inputs.is_empty() {
        return;
    }
    let map: serde_json::Map<String, Value> = config
        .inputs
        .iter()
        .filter(|i| !i.name.trim().is_empty())
        .map(|i| (i.name.trim().to_string(), json!(i.default)))
        .collect();
    ctx.vars.insert("inputs".into(), Value::Object(map));
}

/// Rebuild a run context from a previous report's records, so a single step
/// can execute against cached upstream data instead of re-running the flow.
fn seed_context(records: &[StepRunRecord]) -> RunContext {
    let mut ctx = RunContext::default();
    for rec in records.iter().filter(|r| r.state == "succeeded") {
        if let Some(resp) = &rec.response {
            let mut outcome = outcome_of(resp);
            if let Some(d) = rec.duration_ms {
                outcome.duration_ms = d;
            }
            ctx.last_request = Some(rec.slug.clone());
            ctx.steps.insert(rec.slug.clone(), outcome);
        }
        if let Some(vars) = &rec.vars {
            for kv in vars {
                // Recover the JSON type where possible (numbers, booleans…);
                // plain strings stay strings.
                let value = serde_json::from_str(&kv.value)
                    .unwrap_or_else(|_| Value::String(kv.value.clone()));
                ctx.vars.insert(kv.name.clone(), value);
            }
        }
        // A subroutine's outputs resolve under its slug (`{{slug.…}}`).
        if let Some(outputs) = &rec.outputs {
            if let Ok(value) = serde_json::from_str::<Value>(outputs) {
                ctx.vars.insert(rec.slug.clone(), value);
            }
        }
    }
    ctx
}

fn find_step<'a>(steps: &'a [Step], id: &str) -> Option<&'a Step> {
    for step in steps {
        let (step_id, branches) = match step {
            Step::Request { id, .. }
            | Step::Subroutine { id, .. }
            | Step::Extract { id, .. }
            | Step::Delay { id, .. }
            | Step::Select { id, .. }
            | Step::Prompt { id, .. }
            | Step::Assert { id, .. } => (id, None),
            Step::Condition { id, then_branch, else_branch, .. } => {
                (id, Some((then_branch, else_branch)))
            }
        };
        if step_id == id {
            return Some(step);
        }
        if let Some((then_branch, else_branch)) = branches {
            if let Some(hit) = find_step(then_branch, id).or_else(|| find_step(else_branch, id)) {
                return Some(hit);
            }
        }
    }
    None
}

/// Execute an explicit list of steps (in the given order) against a context
/// seeded from a previous run's records — the "run this step only" mode.
/// Condition steps evaluate and record their verdict but never walk branches.
#[allow(clippy::too_many_arguments)] // mirrors `run` — same inputs, plus the seed
pub async fn run_steps(
    root: &Path,
    routine: &Routine,
    step_ids: &[String],
    seed: &[StepRunRecord],
    vault_vars: HashMap<String, String>,
    secret_values: Vec<String>,
    cancel: Option<tokio::sync::watch::Receiver<bool>>,
    pending: PendingReply,
    emit: impl Fn(RunProgress) + Send + Sync,
    emit_prompt: impl Fn(RunPrompt) + Send + Sync,
) -> AppResult<RunReport> {
    *pending.lock().unwrap() = None; // drop any stale reply channel
    let sources: HashMap<String, HttpRequest> =
        workspace::collect_requests(&root.join("requests"))
            .into_iter()
            .map(|n| (n.id, n.request))
            .collect();

    let mut ctx = seed_context(seed);
    ctx.vault = vault_vars;
    seed_inputs(&mut ctx, &routine.config);

    let mut runner = Runner {
        sources,
        routines: super::store::all_by_id(root),
        run_stack: vec![routine.id.clone()],
        emit: Box::new(emit),
        emit_prompt: Box::new(emit_prompt),
        pending,
        frozen: frozen_cache(seed),
        ctx,
        records: Vec::new(),
        error: None,
        until: None,
        config: routine.config.clone(),
        sent_any_request: false,
        descend_branches: false,
        net: network::context_for(root),
    };
    let was_cancelled = {
        let work = async {
            for id in step_ids {
                let Some(step) = find_step(&routine.steps, id) else {
                    continue;
                };
                if matches!(runner.run_step(step).await, Flow::Done) {
                    break;
                }
            }
        };
        tokio::select! {
            () = work => false,
            () = cancelled(cancel) => true,
        }
    };
    if was_cancelled && runner.error.is_none() {
        runner.error = Some("run cancelled".into());
    }

    let mut records = runner.records;
    let mut error = runner.error;
    redact(&mut records, &mut error, &secret_values);
    Ok(RunReport { ok: error.is_none(), error, steps: records })
}

/// Scrub resolved secret values from the report — resolved requests, failure
/// details, captured vars, and the run error. Everything was already sent
/// with the real values; the report is display-only.
fn redact(records: &mut [StepRunRecord], error: &mut Option<String>, secret_values: &[String]) {
    let secrets: Vec<&String> = secret_values.iter().filter(|s| !s.is_empty()).collect();
    if secrets.is_empty() {
        return;
    }
    let scrub = |s: &mut String| {
        for secret in &secrets {
            if s.contains(secret.as_str()) {
                *s = s.replace(secret.as_str(), "•••••");
            }
        }
    };
    if let Some(error) = error {
        scrub(error);
    }
    for record in records {
        // Failure details and captured vars can carry resolved values too
        // (an assert's "got …", an extract that grabbed a vault ref).
        if let Some(detail) = &mut record.detail {
            scrub(detail);
        }
        for var in record.vars.iter_mut().flatten() {
            scrub(&mut var.value);
        }
        if let Some(req) = &mut record.resolved_request {
            scrub(&mut req.url);
            for h in &mut req.headers {
                scrub(&mut h.value);
            }
            for q in &mut req.query {
                scrub(&mut q.value);
            }
            match &mut req.body {
                RequestBody::Text { text, .. } | RequestBody::Json { text } => scrub(text),
                RequestBody::Graphql { query, variables } => {
                    scrub(query);
                    scrub(variables);
                }
                RequestBody::Form { fields } => {
                    for f in fields {
                        scrub(&mut f.value);
                    }
                }
                RequestBody::Multipart { fields } => {
                    for f in fields {
                        scrub(&mut f.value);
                    }
                }
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::http::RequestOptions;

    fn ctx_with_login() -> RunContext {
        let mut ctx = RunContext::default();
        ctx.steps.insert(
            "login".into(),
            StepOutcome {
                status: 200,
                duration_ms: 42.0,
                headers: vec![KeyValue {
                    name: "Content-Type".into(),
                    value: "application/json".into(),
                    enabled: true,
                }],
                body_text: Some(r#"{"access_token":"abc","items":[{"id":7}]}"#.into()),
                body_json: serde_json::from_str(r#"{"access_token":"abc","items":[{"id":7}]}"#)
                    .ok(),
            },
        );
        ctx.last_request = Some("login".into());
        ctx.vars.insert("token".into(), json!("abc"));
        ctx
    }

    #[test]
    fn pre_config_routines_default_to_ten_ms() {
        let yaml = "schemaVersion: 1\nid: x\nname: Old\nsteps: []\nvaultPath: null\nvariant: null\n";
        let routine: Routine = serde_yaml::from_str(yaml).unwrap();
        assert_eq!(routine.config.default_delay_ms, 10);
        assert!(!routine.config.continue_on_error);
        assert_eq!(routine.config.retry_attempts, 0);
        assert_eq!(routine.config.max_duration_ms, 0);
    }

    fn block_run(routine: &Routine) -> RunReport {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(run(
            Path::new("/nonexistent"),
            routine,
            None,
            &[],
            HashMap::new(),
            Vec::new(),
            None,
            Default::default(),
            |_| {},
            |_| {},
        ))
        .unwrap()
    }

    #[test]
    fn cancel_stops_the_run_mid_step() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let mut routine = Routine::new("Slow");
        routine.steps = vec![Step::Delay {
            id: "wait".into(),
            name: "Long wait".into(),
            ms: 60_000,
        }];
        let (tx, rx) = tokio::sync::watch::channel(false);
        let started = std::time::Instant::now();
        let report = rt.block_on(async {
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                let _ = tx.send(true);
            });
            run(
                Path::new("/nonexistent"),
                &routine,
                None,
                &[],
                HashMap::new(),
                Vec::new(),
                Some(rx),
                Default::default(),
                |_| {},
                |_| {},
            )
            .await
            .unwrap()
        });
        // Cancelled long before the 60s delay — not run to completion.
        assert!(started.elapsed() < std::time::Duration::from_secs(5));
        assert!(!report.ok);
        assert_eq!(report.error.as_deref(), Some("run cancelled"));
        // The interrupted step never completed, so it leaves no record.
        assert!(report.steps.is_empty());
    }

    #[test]
    fn run_steps_executes_only_listed_steps_on_seeded_context() {
        let mut routine = Routine::new("Flow");
        routine.steps = vec![
            Step::Request {
                id: "req".into(),
                name: "Login".into(),
                request: HttpRequest {
                    method: "POST".into(),
                    url: "https://never-called.test".into(),
                    headers: vec![],
                    query: vec![],
                    body: RequestBody::None,
                    options: crate::http::RequestOptions::default(),
                    auth: crate::http::RequestAuth::None,
                },
                source_id: None,
                frozen: false,
            },
            Step::Extract {
                id: "ext".into(),
                name: "Capture token".into(),
                captures: vec![super::super::schema::Capture {
                    var: "token".into(),
                    path: "login.body.access_token".into(),
                }],
            },
        ];

        // Cached record for the request step — its response seeds the context.
        let seed = vec![StepRunRecord {
            step_id: "req".into(),
            slug: "login".into(),
            state: "succeeded".into(),
            detail: None,
            duration_ms: Some(12.0),
            resolved_request: None,
            response: Some(HttpResponse {
                status: 200,
                status_text: "OK".into(),
                http_version: "HTTP/1.1".into(),
                headers: vec![],
                body: crate::http::types::ResponseBody::Text {
                    text: r#"{"access_token":"abc"}"#.into(),
                },
                size_bytes: 22,
                truncated: false,
                final_url: "https://never-called.test".into(),
                redirected: false,
                timing: crate::http::types::Timing::default(),
            }),
            condition_result: None,
            vars: None,
            outputs: None,
            finished_at: None,
        }];

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let report = rt
            .block_on(run_steps(
                Path::new("/nonexistent"),
                &routine,
                &["ext".to_string()],
                &seed,
                HashMap::new(),
                Vec::new(),
                None,
                Default::default(),
                |_| {},
                |_| {},
            ))
            .unwrap();

        assert!(report.ok, "run failed: {:?}", report.error);
        // Only the extract ran — the request step was served from cache.
        assert_eq!(report.steps.len(), 1);
        assert_eq!(report.steps[0].step_id, "ext");
        assert_eq!(report.steps[0].vars.as_ref().unwrap()[0].value, "abc");
    }

    #[test]
    fn assert_step_passes_then_fails_with_readable_detail() {
        let mut routine = Routine::new("Checks");
        let rule = |left: &str, right: &str| super::super::schema::Rule {
            left: left.into(),
            op: RuleOp::Eq,
            right: right.into(),
        };
        routine.steps = vec![
            Step::Assert {
                id: "ok".into(),
                name: "Status ok".into(),
                condition: Condition {
                    combinator: Combinator::And,
                    rules: vec![rule("login.status", "200")],
                },
            },
            Step::Assert {
                id: "bad".into(),
                name: "Token check".into(),
                condition: Condition {
                    combinator: Combinator::And,
                    rules: vec![rule("login.body.access_token", "\"nope\"")],
                },
            },
        ];

        let seed = vec![StepRunRecord {
            step_id: "req".into(),
            slug: "login".into(),
            state: "succeeded".into(),
            detail: None,
            duration_ms: Some(12.0),
            resolved_request: None,
            response: Some(HttpResponse {
                status: 200,
                status_text: "OK".into(),
                http_version: "HTTP/1.1".into(),
                headers: vec![],
                body: crate::http::types::ResponseBody::Text {
                    text: r#"{"access_token":"abc"}"#.into(),
                },
                size_bytes: 22,
                truncated: false,
                final_url: "https://x.test".into(),
                redirected: false,
                timing: Default::default(),
            }),
            condition_result: None,
            vars: None,
            outputs: None,
            finished_at: None,
        }];

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let report = rt
            .block_on(run_steps(
                Path::new("/nonexistent"),
                &routine,
                &["ok".to_string(), "bad".to_string()],
                &seed,
                HashMap::new(),
                Vec::new(),
                None,
                Default::default(),
                |_| {},
                |_| {},
            ))
            .unwrap();

        assert!(!report.ok);
        assert_eq!(report.steps.len(), 2);
        assert_eq!(report.steps[0].state, "succeeded");
        assert_eq!(report.steps[0].condition_result, Some(true));
        assert_eq!(report.steps[1].state, "failed");
        assert_eq!(report.steps[1].condition_result, Some(false));
        let detail = report.steps[1].detail.as_deref().unwrap();
        assert_eq!(detail, "assertion failed: login.body.access_token == \"nope\" (got abc)");
        assert_eq!(report.error.as_deref(), Some(detail));
    }

    #[test]
    fn assert_failure_reports_missing_values_and_xor_counts() {
        let ctx = ctx_with_login();
        let cond = Condition {
            combinator: Combinator::And,
            rules: vec![super::super::schema::Rule {
                left: "nowhere.body.x".into(),
                op: RuleOp::Exists,
                right: String::new(),
            }],
        };
        assert_eq!(
            assert_failure(&ctx, &cond),
            "assertion failed: nowhere.body.x exists (no value)"
        );

        let both_pass = Condition {
            combinator: Combinator::Xor,
            rules: vec![
                super::super::schema::Rule {
                    left: "login.status".into(),
                    op: RuleOp::Eq,
                    right: "200".into(),
                },
                super::super::schema::Rule {
                    left: "token".into(),
                    op: RuleOp::Eq,
                    right: "\"abc\"".into(),
                },
            ],
        };
        assert!(!eval_condition(&ctx, &both_pass));
        assert_eq!(
            assert_failure(&ctx, &both_pass),
            "assertion failed: exactly one rule must pass (2 passed)"
        );
    }

    #[test]
    fn redact_scrubs_details_vars_and_error() {
        let mut rec = record("a", "a", "failed");
        rec.detail = Some("assertion failed: token == \"x\" (got sk-live-42)".into());
        rec.vars = Some(vec![KeyValue {
            name: "token".into(),
            value: "sk-live-42".into(),
            enabled: true,
        }]);
        let mut records = vec![rec];
        let mut error = Some("assertion failed: (got sk-live-42)".to_string());
        redact(&mut records, &mut error, &["sk-live-42".to_string()]);
        assert_eq!(
            records[0].detail.as_deref(),
            Some("assertion failed: token == \"x\" (got •••••)")
        );
        assert_eq!(records[0].vars.as_ref().unwrap()[0].value, "•••••");
        assert_eq!(error.as_deref(), Some("assertion failed: (got •••••)"));
    }

    #[test]
    fn select_step_pauses_then_captures_the_pick() {
        // A prior "list" request whose body is an array to choose from.
        let seed = vec![StepRunRecord {
            step_id: "list".into(),
            slug: "list".into(),
            state: "succeeded".into(),
            detail: None,
            duration_ms: Some(5.0),
            resolved_request: None,
            response: Some(HttpResponse {
                status: 200,
                status_text: "OK".into(),
                http_version: "HTTP/1.1".into(),
                headers: vec![],
                body: crate::http::types::ResponseBody::Text {
                    text: r#"[{"id":"a"},{"id":"b"},{"id":"c"}]"#.into(),
                },
                size_bytes: 0,
                truncated: false,
                final_url: "https://x.test".into(),
                redirected: false,
                timing: crate::http::types::Timing::default(),
            }),
            condition_result: None,
            vars: None,
            outputs: None,
            finished_at: None,
        }];

        let mut routine = Routine::new("Pick");
        routine.steps = vec![Step::Select {
            id: "pick".into(),
            name: "Pick one".into(),
            source: "list.body".into(),
            label: "{{item.id}}".into(),
            capture: "chosen".into(),
        }];

        let pending: PendingReply = Default::default();
        let answerer = pending.clone();
        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let report = rt
            .block_on(run_steps(
                Path::new("/nonexistent"),
                &routine,
                &["pick".to_string()],
                &seed,
                HashMap::new(),
                Vec::new(),
                None,
                pending,
                |_| {},
                move |prompt| {
                    // The operator sees a rendered label per item; pick "b".
                    assert_eq!(prompt.options, vec!["a", "b", "c"]);
                    if let Some(tx) = answerer.lock().unwrap().take() {
                        let _ = tx.send(InputReply { index: Some(1), text: None });
                    }
                },
            ))
            .unwrap();

        assert!(report.ok, "run failed: {:?}", report.error);
        let rec = report.steps.iter().find(|r| r.step_id == "pick").unwrap();
        assert_eq!(rec.state, "succeeded");
        // The whole picked item is captured under `chosen`, JSON-stringified.
        let vars = rec.vars.as_ref().unwrap();
        assert_eq!(vars[0].name, "chosen");
        assert_eq!(vars[0].value, r#"{"id":"b"}"#);
    }

    #[test]
    fn frozen_request_serves_cached_response_without_sending() {
        // A live send would fail (unreachable host); the frozen step must not.
        let mut routine = Routine::new("Frozen");
        routine.steps = vec![Step::Request {
            id: "get".into(),
            name: "Get".into(),
            request: HttpRequest {
                method: "GET".into(),
                url: "https://never-called.test".into(),
                headers: vec![],
                query: vec![],
                body: RequestBody::None,
                options: crate::http::RequestOptions::default(),
                auth: crate::http::RequestAuth::None,
            },
            source_id: None,
            frozen: true,
        }];
        let seed = vec![StepRunRecord {
            step_id: "get".into(),
            slug: "get".into(),
            state: "succeeded".into(),
            detail: None,
            duration_ms: Some(9.0),
            resolved_request: None,
            response: Some(HttpResponse {
                status: 200,
                status_text: "OK".into(),
                http_version: "HTTP/1.1".into(),
                headers: vec![],
                body: crate::http::types::ResponseBody::Text { text: r#"{"ok":true}"#.into() },
                size_bytes: 11,
                truncated: false,
                final_url: "https://x.test".into(),
                redirected: false,
                timing: crate::http::types::Timing::default(),
            }),
            condition_result: None,
            vars: None,
            outputs: None,
            finished_at: None,
        }];

        let rt = tokio::runtime::Builder::new_current_thread().enable_all().build().unwrap();
        let report = rt
            .block_on(run(
                Path::new("/nonexistent"),
                &routine,
                None,
                &seed,
                HashMap::new(),
                Vec::new(),
                None,
                Default::default(),
                |_| {},
                |_| {},
            ))
            .unwrap();

        assert!(report.ok, "run failed: {:?}", report.error);
        let rec = &report.steps[0];
        assert_eq!(rec.state, "succeeded");
        assert_eq!(rec.detail.as_deref(), Some("frozen"));
        assert_eq!(rec.response.as_ref().unwrap().status, 200);
    }

    #[test]
    fn continue_on_error_keeps_running() {
        let mut routine = Routine::new("Flow");
        routine.config.continue_on_error = true;
        routine.config.default_delay_ms = 0;
        routine.steps = vec![
            // Unresolvable reference → the step fails.
            Step::Request {
                id: "a".into(),
                name: "Broken".into(),
                request: HttpRequest {
                    method: "GET".into(),
                    url: "https://x.test/{{nope}}".into(),
                    headers: vec![],
                    query: vec![],
                    body: RequestBody::None,
                    options: crate::http::RequestOptions::default(),
                    auth: crate::http::RequestAuth::None,
                },
                source_id: None,
                frozen: false,
            },
            Step::Delay { id: "b".into(), name: "After".into(), ms: 1 },
        ];
        let report = block_run(&routine);
        assert!(!report.ok);
        assert_eq!(report.steps.len(), 2, "run should continue past the failure");
        assert_eq!(report.steps[0].state, "failed");
        assert_eq!(report.steps[1].state, "succeeded");
    }

    #[test]
    fn max_duration_cuts_the_run() {
        let mut routine = Routine::new("Slow");
        routine.config.max_duration_ms = 40;
        routine.steps = vec![Step::Delay { id: "d".into(), name: "Long".into(), ms: 5_000 }];
        let report = block_run(&routine);
        assert!(!report.ok);
        assert!(report.error.unwrap().contains("budget"));
    }

    #[test]
    fn inputs_resolve_and_shadow_nothing() {
        let mut ctx = ctx_with_login();
        ctx.vars.insert(
            "inputs".into(),
            json!({ "email": "logan@x.dev", "count": "3" }),
        );
        assert_eq!(resolve_path(&ctx, "inputs.email"), Some(json!("logan@x.dev")));
        assert_eq!(
            interpolate("hi {{inputs.email}} ×{{inputs.count}}", &ctx).unwrap(),
            "hi logan@x.dev ×3"
        );
    }

    #[test]
    fn slugify_matches_frontend() {
        assert_eq!(slugify("Get profile"), "getProfile");
        assert_eq!(slugify("Create OAuth Token"), "createOauthToken");
        assert_eq!(slugify("  "), "step");
    }

    #[test]
    fn resolve_paths() {
        let ctx = ctx_with_login();
        assert_eq!(resolve_path(&ctx, "login.status"), Some(json!(200)));
        assert_eq!(resolve_path(&ctx, "login.body.access_token"), Some(json!("abc")));
        assert_eq!(resolve_path(&ctx, "login.body.items.0.id"), Some(json!(7)));
        assert_eq!(resolve_path(&ctx, "login.headers.content-type"), Some(json!("application/json")));
        assert_eq!(resolve_path(&ctx, "{{ login.durationMs }}"), Some(json!(42.0)));
        assert_eq!(resolve_path(&ctx, "token"), Some(json!("abc")));
        // Legacy JSONPath resolves against the last request's body.
        assert_eq!(resolve_path(&ctx, "$.access_token"), Some(json!("abc")));
        assert_eq!(resolve_path(&ctx, "login.body.nope"), None);
        // Head segment matches case-insensitively (camelCase names slug to
        // lowercase; a hand-typed path shouldn't miss on casing).
        assert_eq!(resolve_path(&ctx, "Login.body.access_token"), Some(json!("abc")));
    }

    #[test]
    fn capture_paths_interpolate_embedded_refs() {
        let mut ctx = ctx_with_login();
        ctx.vars.insert("idx".into(), json!(0));

        // Embedded reference picks the array index dynamically.
        assert_eq!(
            resolve_capture_path(&ctx, "login.body.items.{{idx}}.id"),
            Some(json!(7)),
        );
        // Plain paths are unchanged.
        assert_eq!(
            resolve_capture_path(&ctx, "login.body.access_token"),
            Some(json!("abc")),
        );
        // A fully-wrapped single reference keeps its plain-path meaning rather
        // than resolving to its own value and then re-resolving that.
        assert_eq!(resolve_capture_path(&ctx, "{{token}}"), Some(json!("abc")));
        // An unresolved embedded reference yields nothing (the step then fails).
        assert_eq!(resolve_capture_path(&ctx, "login.body.items.{{missing}}.id"), None);
    }

    #[test]
    fn vault_vars_resolve_with_lowest_priority() {
        let mut ctx = ctx_with_login();
        ctx.vault.insert("baseUrl".into(), "https://api.x".into());
        ctx.vault.insert("token".into(), "vault-shadowed".into());
        assert_eq!(resolve_path(&ctx, "baseUrl"), Some(json!("https://api.x")));
        // Extract var wins over the vault key of the same name.
        assert_eq!(resolve_path(&ctx, "token"), Some(json!("abc")));
        assert_eq!(
            interpolate("{{baseUrl}}/me", &ctx).unwrap(),
            "https://api.x/me"
        );
    }

    #[test]
    fn secrets_are_redacted_from_reports() {
        let mut rec = record("id", "login", "succeeded");
        rec.resolved_request = Some(HttpRequest {
            method: "GET".into(),
            url: "https://x.test?key=sk-live-42".into(),
            headers: vec![KeyValue {
                name: "Authorization".into(),
                value: "Bearer sk-live-42".into(),
                enabled: true,
            }],
            query: vec![],
            body: RequestBody::Json {
                text: r#"{"secret":"sk-live-42"}"#.into(),
            },
            options: crate::http::RequestOptions::default(),
            auth: crate::http::RequestAuth::None,
        });
        let mut records = vec![rec];
        redact(&mut records, &mut None, &["sk-live-42".to_string()]);
        let req = records[0].resolved_request.as_ref().unwrap();
        assert_eq!(req.url, "https://x.test?key=•••••");
        assert_eq!(req.headers[0].value, "Bearer •••••");
        match &req.body {
            RequestBody::Json { text } => assert_eq!(text, r#"{"secret":"•••••"}"#),
            other => panic!("unexpected body {other:?}"),
        }
    }

    #[test]
    fn interpolate_and_errors() {
        let ctx = ctx_with_login();
        assert_eq!(
            interpolate("Bearer {{login.body.access_token}}", &ctx).unwrap(),
            "Bearer abc"
        );
        assert_eq!(interpolate("no refs", &ctx).unwrap(), "no refs");
        let err = interpolate("x {{missing.thing}}", &ctx).unwrap_err();
        assert!(err.contains("missing.thing"));
    }

    #[test]
    fn interpolate_request_covers_graphql_query_and_variables() {
        let ctx = ctx_with_login();
        let req = HttpRequest {
            method: "POST".into(),
            url: "https://x.test/graphql".into(),
            headers: vec![],
            query: vec![],
            body: RequestBody::Graphql {
                query: "query { u(id: {{login.status}}) { id } }".into(),
                variables: "{\"t\":\"{{token}}\"}".into(),
            },
            options: RequestOptions::default(),
            auth: crate::http::RequestAuth::None,
        };
        let out = interpolate_request(&req, &ctx).unwrap();
        let RequestBody::Graphql { query, variables } = out.body else {
            panic!("expected graphql body")
        };
        assert_eq!(query, "query { u(id: 200) { id } }");
        assert_eq!(variables, "{\"t\":\"abc\"}");
    }

    #[test]
    fn condition_semantics() {
        use super::super::schema::Rule;
        let ctx = ctx_with_login();
        let rule = |left: &str, op: RuleOp, right: &str| Rule {
            left: left.into(),
            op,
            right: right.into(),
        };
        let cond = |combinator, rules| Condition { combinator, rules };

        // numeric coercion both ways
        assert!(eval_rule(&ctx, &rule("login.status", RuleOp::Eq, "200")));
        assert!(eval_rule(&ctx, &rule("login.status", RuleOp::Gte, "200")));
        assert!(eval_rule(&ctx, &rule("token", RuleOp::Eq, "\"abc\"")));
        assert!(eval_rule(&ctx, &rule("token", RuleOp::Contains, "\"b\"")));
        assert!(eval_rule(&ctx, &rule("login.body.access_token", RuleOp::Exists, "")));
        assert!(eval_rule(&ctx, &rule("login.body.nope", RuleOp::NotExists, "")));
        // missing data fails comparisons
        assert!(!eval_rule(&ctx, &rule("login.body.nope", RuleOp::Eq, "1")));

        let t = rule("login.status", RuleOp::Eq, "200");
        let f = rule("login.status", RuleOp::Eq, "500");
        assert!(eval_condition(&ctx, &cond(Combinator::And, vec![t.clone(), t.clone()])));
        assert!(!eval_condition(&ctx, &cond(Combinator::And, vec![t.clone(), f.clone()])));
        assert!(eval_condition(&ctx, &cond(Combinator::Or, vec![f.clone(), t.clone()])));
        assert!(eval_condition(&ctx, &cond(Combinator::Xor, vec![t.clone(), f.clone()])));
        assert!(!eval_condition(&ctx, &cond(Combinator::Xor, vec![t.clone(), t.clone()])));
        // no rules → then always runs
        assert!(eval_condition(&ctx, &cond(Combinator::And, vec![])));
    }

    /// End-to-end against a local mini HTTP server: OAuth-style token fetch,
    /// extract, condition, then an authorized request using `{{token}}`.
    #[test]
    fn oauth_flow_end_to_end() {
        use std::io::{Read, Write};
        use std::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen_auth = std::sync::Arc::new(std::sync::Mutex::new(String::new()));
        let seen = seen_auth.clone();

        std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = Vec::new();
                let mut tmp = [0u8; 1024];
                while !buf.windows(4).any(|w| w == b"\r\n\r\n") {
                    let n = stream.read(&mut tmp).unwrap();
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&tmp[..n]);
                }
                let head = String::from_utf8_lossy(&buf).to_string();
                let body = if head.starts_with("POST /token") {
                    r#"{"access_token":"tok-42"}"#
                } else {
                    if let Some(line) = head
                        .lines()
                        .find(|l| l.to_lowercase().starts_with("authorization:"))
                    {
                        *seen.lock().unwrap() = line.split_once(':').unwrap().1.trim().to_string();
                    }
                    r#"{"name":"Logan"}"#
                };
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                stream.write_all(resp.as_bytes()).unwrap();
            }
        });

        let req = |method: &str, url: String, headers: Vec<KeyValue>| HttpRequest {
            method: method.into(),
            url,
            headers,
            query: vec![],
            body: RequestBody::None,
            options: RequestOptions::default(),
            auth: crate::http::RequestAuth::None,
        };
        let sid = || uuid::Uuid::new_v4().to_string();

        // 60ms paces the 2nd request; asserted on elapsed time below. The
        // default header is injected into both requests and interpolates.
        let routine = Routine {
            config: super::super::schema::RoutineConfig {
                default_delay_ms: 60,
                default_headers: vec![KeyValue {
                    name: "X-Relay-Routine".into(),
                    value: "paced".into(),
                    enabled: true,
                }],
                ..Default::default()
            },
            steps: vec![
                Step::Request {
                    id: sid(),
                    name: "Create OAuth Token".into(),
                    request: req("POST", format!("http://127.0.0.1:{port}/token"), vec![]),
                    source_id: None,
                    frozen: false,
                },
                Step::Extract {
                    id: sid(),
                    name: "Capture token".into(),
                    captures: vec![super::super::schema::Capture {
                        var: "token".into(),
                        path: "createOauthToken.body.access_token".into(),
                    }],
                },
                Step::Condition {
                    id: sid(),
                    name: "If token present".into(),
                    condition: Condition {
                        combinator: Combinator::And,
                        rules: vec![super::super::schema::Rule {
                            left: "token".into(),
                            op: RuleOp::Exists,
                            right: String::new(),
                        }],
                    },
                    then_branch: vec![Step::Request {
                        id: sid(),
                        name: "Get profile".into(),
                        request: req(
                            "GET",
                            format!("http://127.0.0.1:{port}/me"),
                            vec![KeyValue {
                                name: "Authorization".into(),
                                value: "Bearer {{token}}".into(),
                                enabled: true,
                            }],
                        ),
                        source_id: None,
                        frozen: false,
                    }],
                    else_branch: vec![],
                },
            ],
            ..Routine::new("OAuth flow")
        };

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let started = std::time::Instant::now();
        let report = rt
            .block_on(run(
                Path::new("/nonexistent"),
                &routine,
                None,
                &[],
                HashMap::new(),
                Vec::new(),
                None,
                Default::default(),
                |_| {},
                |_| {},
            ))
            .unwrap();
        // The config delay paces the second request (lower bound is not flaky).
        assert!(started.elapsed() >= std::time::Duration::from_millis(60));

        assert!(report.ok, "run failed: {:?}", report.error);
        assert_eq!(report.steps.len(), 4);
        assert!(report.steps.iter().all(|s| s.state == "succeeded"));
        assert_eq!(report.steps[2].condition_result, Some(true));
        assert_eq!(*seen_auth.lock().unwrap(), "Bearer tok-42");
        // The resolved request in the report shows the interpolated header.
        let resolved = report.steps[3].resolved_request.as_ref().unwrap();
        assert_eq!(resolved.headers[0].value, "Bearer tok-42");
        // Config default header was injected alongside the step's own.
        let injected = resolved
            .headers
            .iter()
            .find(|h| h.name == "X-Relay-Routine")
            .unwrap();
        assert_eq!(injected.value, "paced");
    }

    // ── subroutine (nested routine references) ──────────────────────────────

    use std::path::PathBuf;

    use super::super::schema::{Capture, InputArg, RoutineInput};

    fn temp_ws() -> PathBuf {
        let p = std::env::temp_dir().join(format!("relay-subrun-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(p.join("routines")).unwrap();
        p
    }

    fn write_routine(root: &Path, r: &Routine) {
        let path = root.join("routines").join(format!("{}.routine.yaml", r.name));
        crate::storage::yaml::write_yaml(&path, r).unwrap();
    }

    fn block_run_at(root: &Path, routine: &Routine) -> RunReport {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(run(
            root,
            routine,
            None,
            &[],
            HashMap::new(),
            Vec::new(),
            None,
            Default::default(),
            |_| {},
            |_| {},
        ))
        .unwrap()
    }

    /// A child that captures its `greeting` input into an output var `out`.
    fn echo_child() -> Routine {
        let mut child = Routine::new("Child");
        child.id = "child".into();
        child.config.inputs = vec![RoutineInput { name: "greeting".into(), default: "hi".into() }];
        child.steps = vec![Step::Extract {
            id: "c-ext".into(),
            name: "Capture".into(),
            captures: vec![Capture { var: "out".into(), path: "inputs.greeting".into() }],
        }];
        child
    }

    /// A parent whose `Sub` step calls `child` (bound or not) and captures
    /// `{{sub.out}}` into `echo`.
    fn caller(bind: Option<&str>) -> Routine {
        let mut parent = Routine::new("Parent");
        parent.id = "parent".into();
        parent.steps = vec![
            Step::Subroutine {
                id: "s".into(),
                name: "Sub".into(),
                source_id: Some("child".into()),
                inputs: bind
                    .map(|v| vec![InputArg { name: "greeting".into(), value: v.into() }])
                    .unwrap_or_default(),
            },
            Step::Extract {
                id: "p-ext".into(),
                name: "Echo".into(),
                captures: vec![Capture { var: "echo".into(), path: "sub.out".into() }],
            },
        ];
        parent
    }

    fn captured(report: &RunReport, slug: &str, var: &str) -> Option<String> {
        report
            .steps
            .iter()
            .find(|r| r.slug == slug)?
            .vars
            .as_ref()?
            .iter()
            .find(|kv| kv.name == var)
            .map(|kv| kv.value.clone())
    }

    #[test]
    fn subroutine_runs_nested_and_passes_inputs() {
        let root = temp_ws();
        write_routine(&root, &echo_child());
        let parent = caller(Some("hello"));
        write_routine(&root, &parent);

        let report = block_run_at(&root, &parent);
        assert!(report.ok, "run failed: {:?}", report.error);
        // The passed input flowed through the child's output into the parent.
        assert_eq!(captured(&report, "echo", "echo").as_deref(), Some("hello"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn subroutine_falls_back_to_declared_default() {
        let root = temp_ws();
        write_routine(&root, &echo_child());
        let parent = caller(None); // no binding → child's default "hi"
        write_routine(&root, &parent);

        let report = block_run_at(&root, &parent);
        assert!(report.ok, "run failed: {:?}", report.error);
        assert_eq!(captured(&report, "echo", "echo").as_deref(), Some("hi"));
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn subroutine_cycle_is_an_error() {
        let root = temp_ws();
        let mut a = Routine::new("A");
        a.id = "a".into();
        a.steps = vec![Step::Subroutine {
            id: "a-s".into(),
            name: "Call B".into(),
            source_id: Some("b".into()),
            inputs: vec![],
        }];
        let mut b = Routine::new("B");
        b.id = "b".into();
        b.steps = vec![Step::Subroutine {
            id: "b-s".into(),
            name: "Call A".into(),
            source_id: Some("a".into()),
            inputs: vec![],
        }];
        write_routine(&root, &a);
        write_routine(&root, &b);

        let report = block_run_at(&root, &a);
        assert!(!report.ok);
        assert!(
            report.error.as_deref().unwrap_or_default().contains("circular"),
            "expected a circular-reference error, got {:?}",
            report.error
        );
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn subroutine_missing_source_is_skipped_not_fatal() {
        let root = temp_ws();
        let mut p = Routine::new("P");
        p.id = "p".into();
        p.steps = vec![Step::Subroutine {
            id: "s".into(),
            name: "Ghost".into(),
            source_id: Some("does-not-exist".into()),
            inputs: vec![],
        }];
        write_routine(&root, &p);

        let report = block_run_at(&root, &p);
        assert!(report.ok, "a missing reference must never fail the run");
        let rec = report.steps.iter().find(|r| r.slug == "ghost").unwrap();
        assert_eq!(rec.state, "skipped");
        std::fs::remove_dir_all(&root).unwrap();
    }
}
