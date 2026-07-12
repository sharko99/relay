# Auth design: OAuth2 and the remaining auth methods

Status: draft for review
Scope: request auth conveniences (API key), OAuth2 flows, and the tier below
(digest, AWS SigV4). Closes the auth gap from the Postman/Bruno comparison.

## Principles

1. **Requests stay honest.** A request is method/url/headers/body. Auth
   helpers write headers (as bearer/basic do today) or fill vault keys; no
   parallel auth object lands in request files.
2. **Tokens are secrets.** Access and refresh tokens live in the OS keychain
   under vault keys, resolve Rust-side at send time, and never reach the
   frontend, files, exports, or logs — invariant #8, no exceptions.
3. **Environment-shaped.** A token belongs to a (vault, variant), not to a
   request. Dev and Prod tokens coexist as cells of one key, exactly like
   every other secret.
4. **No scripting sandbox.** Flows are first-class features, not user code.

## Phase 1 — API key (small, ships first)

Auth tab gains `apikey` beside `none | bearer | basic`: fields **name**,
**value**, **in: header | query**. Pure frontend convenience mapping to a
header or query row, mirroring how bearer/basic map to `Authorization`.
Import parity: the Postman/OpenAPI/Bruno importers already emit these rows;
the Auth tab now recognizes and edits them.

## Phase 2 — OAuth2

### Where config lives

On the **vault**, not the request: a vault gains an optional `oauth` section
(plain YAML, no secrets in it):

```yaml
oauth:
  flow: authorizationCode        # or clientCredentials
  authUrl: https://auth.example.com/authorize
  tokenUrl: https://auth.example.com/oauth/token
  clientId: relay-desktop
  scopes: [read, write]
  audience: ...                  # optional extras passed through
  tokenKey: token                # vault key the access token fills
```

The client secret (client-credentials flow) is an ordinary secret key in the
same vault. Requests keep using `Bearer {{token}}` — nothing new in request
files, and everything (peek, completion, redaction) already understands it.

### Flows

- **Authorization Code + PKCE** (interactive): "Get token" opens the system
  browser (RFC 8252); Relay listens once on a loopback port
  (`http://127.0.0.1:<random>/callback`) for the code, exchanges it
  Rust-side, stores access + refresh token + expiry in the keychain under
  `tokenKey` for the active variant, and shows a quiet "Signed in" state.
  PKCE means no client secret for public clients.
- **Client credentials** (machine-to-machine): no browser; POST to
  `tokenUrl` with client id + secret (from the vault) at first use.
- **Refresh, transparently**: `resolve_env` already runs at send time for
  every request and routine step. If the resolved key is OAuth-backed and
  the stored expiry is near, the core refreshes against `tokenUrl`, updates
  the keychain, and hands the engine a fresh value. Sends never fail on a
  merely-stale token; a failed refresh surfaces as the send error.

### Storage

Keychain entry per (vault id, key, variant) — the existing secret slot —
holding a small JSON: `{ access, refresh?, expiresAt? }`. The vault file
records only that the key is secret, as today. Peek shows "secret"; reports
redact; exports emit the key name with no value.

### UI

- **Vault editor**: an "OAuth" section per vault — the config fields, a
  variant-aware **Get token** button, and a status line (none / valid until
  HH:MM / expired). Delete vault already purges keychain secrets; tokens
  ride that path.
- **Env selector**: unchanged. Active variant decides which token resolves.
- **Auth tab**: unchanged beyond Phase 1 (`Bearer {{token}}` is one click
  via the existing bearer kind).

### IPC surface

- `oauth_begin(vault_path, variant) -> AppResult<()>` — runs the configured
  flow to completion (browser + loopback for auth-code), stores the token.
  Cancellable (Escape contract does not apply — it is an overlay-less
  background wait with its own Cancel in the vault editor).
- `oauth_status(vault_path, variant) -> { state: none|valid|expired, expiresAt? }`
- `oauth_clear(vault_path, variant)`

### Security notes

- Loopback listener binds 127.0.0.1, single-use, random port, 2-minute
  timeout, `state` parameter checked.
- No embedded webview for auth (system browser only, per RFC 8252).
- Provider quirks (Auth0 audience, Azure tenant URLs) covered by passing
  unknown `oauth:` fields through as query/body extras rather than modeling
  each vendor.

## Phase 3 — later tier (recorded, not scheduled)

- **Digest**: needs challenge-response at the engine (reqwest lacks it;
  `diqwest` wraps it). Worth it only on demand.
- **AWS SigV4**: sign at send time with keys from the vault (`aws-sigv4`
  crate). Real demand exists (API Gateway); heavier config surface.
- **NTLM / Kerberos**: out of scope.

## Test plan

- Rust: token store round-trip (hermetic keychain per `cfg(test)` if needed,
  as trash.rs does), refresh-when-stale against a local token server (the
  run.rs mini-server idiom), PKCE verifier/challenge vectors, loopback
  callback parse.
- Frontend: vault OAuth section state logic (pure parts), no component tests.
- Manual: one real Auth0 or GitHub OAuth app end-to-end.

## Open questions

1. `oauth` config per **vault** with per-variant overrides (authUrl rarely
   differs per env, clientId sometimes does) — start vault-level only, add
   per-variant overrides when a real case appears?
2. Multiple providers per vault (two token keys)? Start with one `oauth`
   block; a list is a backwards-compatible extension.
3. Should routines get a "refresh token now" affordance, or is send-time
   transparency enough? (Recommendation: transparency is enough.)
