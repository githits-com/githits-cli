# Authentication

## Purpose

The CLI supports two authentication methods. Understanding which one is active and how the OAuth flow works is essential for modifying auth-related code without breaking the login experience.

## Background

The GitHits backend exposes OAuth 2.0 endpoints, allowing standard OAuth PKCE flow with Dynamic Client Registration (DCR). The CLI also supports a simpler API token for environments where browser-based OAuth isn't practical (CI, headless servers).

The two methods exist because OAuth provides full access but requires a browser, while API tokens are easy to set up in environments where browser-based OAuth isn't practical.

## Authentication Methods

API credentials accept both generations: personal `ghi-` / `sk-githits-` and
project `gh-proj-` / `sk-githits-proj-`. Both CLIs and the MCP wrapper
forward `GITHITS_API_TOKEN` without rewriting key prefixes. Both CLIs print
the value unchanged with `auth token`. TypeScript relies on Fetch to normalize
HTTP header values. Native requests strip surrounding HTTP whitespace (space,
tab, CR and LF) from the selected token when building the Authorization header.
These credentials never enter OAuth refresh, even when a new-format key is
malformed; a failure must not silently substitute a stored OAuth identity.
Existing keys do not need rotation, and project keys retain their existing
endpoint restrictions.

| Method | Source | Endpoints | Use case |
|---|---|---|---|
| **OAuth JWT** | `githits login` | REST example search (`/search`) | Interactive development |
| **Personal API token** (`ghi-*` or `sk-githits-*`) | `GITHITS_API_TOKEN` env var | REST example search (`/search`) | CI, automation, quick setup |

> **The container resolves auth at startup.** The `createContainer()` function checks for `GITHITS_API_TOKEN` first — if set, it takes precedence even when OAuth tokens are stored. If not set, it loads stored OAuth tokens and attempts auto-refresh if expired. See `src/container.ts` for the resolution logic.

## OAuth PKCE Flow

The TypeScript and native `login` commands use the same OAuth flow. The accounts
service manages sign-in and consent. The native CLI launches the browser and
serves the local callback in `crates/githits/src/auth`.

1. **Discover endpoints** — Fetch `.well-known/oauth-authorization-server` from the MCP URL. Production OAuth endpoints are served by the GitHits Supabase account host at `https://accounts.githits.com`.
2. **Reserve the callback port** — Bind to `127.0.0.1` before registering. Use the explicit port, the saved port or port zero for a system-assigned port. If binding the saved port fails for any reason, ask the operating system for a port. Never substitute another port for an explicit choice. Release the listener on any early failure.
3. **Load or register client via DCR** — Reuse the registration for an existing session, or register a new client. The stored callback must match `http://127.0.0.1:{port}/callback` with a valid port. An invalid saved callback or a different `--port` starts a fresh registration without replacing the saved session until exchange succeeds. Requests include both the base callback URI and its stable CLI-attributed variant.
4. **Build auth URL** — Construct the authorization URL with a PKCE challenge (S256) and state. The exact callback URI carries stable CLI attribution parameters; the same URI is used for the later token exchange.
5. **Open browser or print URL** — Navigate user to auth URL, or print it if `--no-browser` is set
6. **Verify state** — CSRF protection check on the callback
7. **Exchange code for tokens** — POST to token endpoint with PKCE verifier
8. **Save the session** — Store the client and tokens in the configured auth store under the shared lock. A new registration is kept in memory until exchange succeeds.

The flow has a 5-minute timeout. The callback server must start before the browser opens so it's ready to receive the redirect. After the callback response finishes or its connection closes, the CLI immediately stops the temporary listener and destroys its remaining connections. Token exchange, credential persistence, and callback error reporting continue without awaiting listener shutdown, so a proxy-held callback connection cannot block authentication completion.

OAuth discovery, registration, exchange, and refresh validate endpoint schemes immediately before network use. Remote endpoints must use HTTPS; exact loopback HTTP endpoints remain available for local development. Registration and token responses are runtime-validated, positive numeric-string `expires_in` values are normalized to numbers for OAuth-provider compatibility, and HTTP failures surface only bounded JSON error details rather than raw HTML/plain-text response bodies.

`loginFlow()` converts discovery, registration, and credential-persistence failures into its existing failed-result shape. Network, timeout, protocol, and local storage failures have distinct user-facing messages, so standalone login, init login, and interactive auto-login share the same recovery behavior.

When a successful discovery, registration, token exchange or refresh response
is invalid JSON or fails schema validation, both CLIs report an incomplete
sign-in response and give the support address. Discovery and registration
during login explain that sign-in could not start. Code exchange explains
that sign-in could not finish. Automatic sign-in keeps
`AUTH_REQUIRED` in JSON. Refresh reports `PROTOCOL_ERROR` in CLI and MCP, including after
a rejected access token. Status checks still suppress failed refreshes and
report the stored session. Automatic sign-in and refresh errors carry the
support instruction in `details.action` and do not recommend automatic retry.
Discovery distinguishes invalid URLs, insecure URLs and URLs containing
credentials without printing the returned value. Interactive setup defaults
to continuing without sign-in after these service failures.
An invalid environment selector is a configuration error. A local login check
that needs no network still skips selector validation.

The local callback pages are authored in
`crates/githits/src/auth/callback-pages/`. The TypeScript bundle and native
binary embed these files at build time. Both hosts escape dynamic callback
details when rendering the pages.

Before opening the browser, login checks the configured storage backend using
synthetic records in a reserved namespace and removes the probe records. The
storage lock covers each local operation and is released during browser sign-in.
A transient exchange failure preserves the previous session. If the endpoint
rejects a reused client, login clears that client only when the saved token and
client records still match the attempted session.

If the OAuth exchange succeeds and saving the credentials fails, make the
configured store writable and run `githits login --force`. The message includes
the storage error. A previous access token may still look valid locally.
`--force` starts a new exchange even when plain login would report an existing
session.

## Token Lifecycle

Tokens are JWTs with a configurable expiration (typically 1 hour). The CLI handles expiration through a `TokenManager` (see `src/services/token-manager.ts`):

- **Proactive refresh** — When 90% of the token lifetime has elapsed (e.g., at ~54 minutes for a 1-hour token), the `TokenManager` refreshes before expiry. This avoids a stale-token window.
- **Reactive refresh** — If the token is already expired, refresh is attempted immediately.
- **401 retry** — The `RefreshingGitHitsService` decorator wraps `GitHitsServiceImpl` and retries once on `AuthenticationError`, calling `forceRefresh()` to handle clock skew or server-side revocation.
- **Refresh token rotation** — Refresh tokens are single-use; after one refresh call spends a token, concurrent refresh calls with the same stored token will fail.
- **Shared retry helper** — GitHits REST calls and package/source service calls both use the same token-refresh/retry flow, so auth drift is handled consistently across both service families. REST HTTP 401 and package/source GraphQL `AUTHENTICATION_REQUIRED` or `UNAUTHORIZED` responses enter this flow; `FORBIDDEN` stays an access-denied error. A backend `retryable: false` does not disable the one credential-refresh attempt, and a second authentication failure of the same request is returned without another refresh. Vulnerability reports, vulnerability batches and changelogs read in several pages apply this flow to each request, so a refused page repeats alone, later pages use the renewed token, and a report can recover from more than one refusal. These requests treat an authentication error anywhere in a GraphQL response as a refusal, also beside errors that a report would otherwise tolerate. The native client does the same for every public API request.
- **Concurrent coalescing** — Soft refreshes from `getToken()` coalesce with each other, and strict refreshes from `forceRefresh()` coalesce with each other. A strict refresh waits for any in-flight soft refresh to finish, then refreshes the latest stored token instead of reusing a soft result that may not have hit the token endpoint. When that soft refresh exchanged the token, the strict refresh reuses its result, also when the save failed, instead of sending the spent refresh token again. Once a strict refresh is active, later `getToken()` calls join it instead of serving cached credentials, even if the cached token still looks time-valid. Refresh attempts run inside the auth storage lock, covering storage reload, token endpoint refresh, and token save/clear as one cross-process transaction. The lock is per OS user, not per active config directory, because keychain credentials are shared even when `APPDATA` or `XDG_CONFIG_HOME` differs between agents. This prevents parallel agents from spending the same rotating refresh token at the same time. After a successful exchange the manager saves the new tokens without reading storage again: the exchange consumed the previous refresh token, so a failed or timed-out read must not discard its replacement. When the save fails, the request still completes: the manager keeps the new tokens in memory until the process's next refresh and reports once that the sign-in could not be saved and `githits login --force` is needed once storage is writable. The report goes to stderr and, during an MCP tool call, to the client as a warning-level `githits.auth` log subject to the client’s log threshold. On MCP 2026-07-28, requests without a log level receive neither save warnings nor keychain waiting logs. A progress token enables waiting progress only. A keychain waiting notice is separate and can appear once per request. The save is not retried, because a delayed write could overwrite a newer sign-in. `githits auth status` reports from the refresh result without reading storage again: a saved refresh shows as authenticated with the new expiry even when a later read would stall, and an unsaved one shows as expired, because the stored record is. `githits settings terms accept --json` reports `token_refreshed: false` and a warning naming the keychain or sign-in file when the save fails. If a proactive refresh already failed to save, Terms acceptance uses its in-memory access token and skips a second exchange with the spent refresh token. The stored record then still holds the spent refresh token, and presenting it after the issuer's reuse interval revokes the session, so a later refresh, in the next process or in this one, fails and the user must run `githits login`. Keychain writes and deletes run off the JS thread without a deadline and show the same waiting notice as a slow read after 500 ms. The oldest supported CLI version is 0.6.4. Every writer from 0.4.14 on shares `~/.githits/auth.lock`, so each supported writer waits for this lock and a logout or sign-in started during a refresh runs after the save and wins. Terminal-failure clears still compare against stored tokens. Before refreshing a cached token, the manager reloads storage so long-running MCP servers use credentials written by a separate login/refresh.
- **Terminal refresh failures** — An OAuth refresh endpoint's 4xx `invalid_grant` response rejects the refresh credentials regardless of whether its optional description is absent, unfamiliar, or mentions a client mismatch (RFC 6749 section 5.2). The CLI reloads storage to recover credentials replaced during the request, then conditionally clears only unchanged rejected tokens from the active backend. Grant rejection preserves the client registration. Invalid-client failures such as `invalid_client` or deleted client registrations additionally clear that registration so the next login performs fresh dynamic client registration. Description phrases alone do not establish grant rejection.
- **Supabase refresh responses** — The same terminal handling recognizes `refresh_token_not_found`, `refresh_token_already_used`, `session_not_found`, and `session_expired`. The parser accepts OAuth `error`, Supabase's legacy `error_code`/`msg` envelope (whose numeric `code` is an HTTP status), and its versioned string `code`/`message` envelope. Unknown codes, rate limits, and refresh conflicts do not become terminal grant failures. These formats are defined in Supabase Auth's [refresh handler](https://github.com/supabase/auth/blob/0907af9bd6be3c76f472c40a7dcc0dc34abeffaf/internal/api/oauthserver/handlers.go#L487), [token service](https://github.com/supabase/auth/blob/0907af9bd6be3c76f472c40a7dcc0dc34abeffaf/internal/tokens/service.go#L195), and [HTTP error serializer](https://github.com/supabase/auth/blob/0907af9bd6be3c76f472c40a7dcc0dc34abeffaf/internal/api/errors.go#L151).
- OAuth deadlines cover response bodies. A reset during a read is a network failure. Only malformed JSON is a parsing failure. Refresh throttling returns retryable `RATE_LIMITED` with `details.retryAfterSeconds` when supplied.
- **Transient refresh failures** — Transport, timeout, and 5xx failures never clear refresh credentials. If the access token is expired, the current authenticated call surfaces the underlying refresh failure instead of misreporting that no local token exists, while leaving the expired candidate cached and persisted so the next `getToken()` call attempts refresh again. Both CLIs report refresh failures on `auth token` stderr with retry guidance when applicable, exit 1 and leave stdout empty. Missing or rejected credentials still lead to sign-in guidance. `auth status` continues to report an expired sign-in. Interactive init deliberately uses the non-throwing status mode for its initial stored-token probe so an expired refresh failure can proceed to normal browser login instead of looping before OAuth. A still-valid access token from the current session remains usable when proactive refresh encounters a transient OAuth failure. A keychain read deadline surfaces as retryable `KEYCHAIN_TIMEOUT` with unlock or prompt approval guidance. The client rechecks expiration after the attempt and excludes tokens rejected by the OAuth server. A later successful refresh persists token rotation normally.
- **Missing client registration** — Refresh requires the stored dynamic OAuth client registration as well as the refresh token. If tokens exist but that companion keychain entry is missing or unreadable, authenticated calls return an explicit re-login error instead of the generic missing-token message. Interactive init treats this result as no usable token and proceeds to normal browser login, which can register a fresh client.
- **Active-backend-scoped automatic clears** — Automatic refresh-failure cleanup (`TokenManager`) and login's client re-registration cleanup clear only the **active storage backend class**, never the inactive one. The active class is everything the active-mode load reads: keychain in keychain mode; the file store plus all legacy plaintext stores in file mode (a leftover legacy copy would otherwise be re-migrated on the next load and resurrect the just-cleared credential). This prevents a stale credential in an inactive backend — e.g. a keychain token left over from a launch without `GITHITS_AUTH_STORAGE=file` — from wiping the good credential in the mode the user actually runs. Only explicit `logout` (`clearAuthSession`) attempts cleanup in every backend. In file mode, a deadline reading the inactive keychain does not fail logout when local file cleanup succeeds. Local file removal failures are reported after all plaintext stores have been tried. The composite methods are `clearActiveTokensIfUnchanged` / `clearActiveClient` on `AuthStorage`; single-backend stores delegate them to the unscoped clear.
- **At login** (`src/commands/login.ts`) — Checks whether the existing token is still valid before starting OAuth. `--force` starts sign-in regardless. A fresh registration stays in memory until exchange succeeds. Callback and token exchange failures preserve stored credentials unless the exchange explicitly rejects the reused client. In that case the CLI clears the active client only if both stored records still match the attempted session while it holds the auth lock. After a successful exchange, the CLI saves the client and tokens in separate writes under the same lock. If the second write fails after replacing the client, the old tokens remain paired with the new client and the next refresh requires signing in again.
- **At init** (`src/commands/init/init.ts`) — Resolves terminal sign-in through `createInitAuthDependencies()` at the login step so successful stored-token refresh still avoids browser login. Terminal setup requests the non-throwing refresh mode: an expired unclassified/transient refresh failure or missing/unreadable companion client registration yields `hasValidToken=false`, then `loginFlow()` opens OAuth. Staged `--install-agents` uses local status dependencies with the default throwing refresh policy. When the init probe yields no token, the container clears only the missing session's non-secret auto-login metadata. If a refresh could not be saved, staged setup recommends forced login even if the new access token expired while storage was waiting.
- **After a rejected refresh** — When `auth status` or `auth token` clears an invalid refresh token or client, it records the reason for `doctor` in the same diagnostics store as other refresh paths.
- **Configuration failures** — When refresh encounters invalid service or proxy settings, `auth status` reports the setting and exits 1. Interactive setup also propagates configuration failures from expired-session checks. Staged setup reports a failed configuration check even if a proactive refresh could still fall back to an unexpired bearer for an ordinary request. A newer session found during refresh still takes precedence.
- **At auth status** (`src/commands/auth-status.ts`) — Attempts refresh before reporting "Token expired", and reports the refreshed sign-in from the refresh result, which says whether the save succeeded, instead of reading storage again.

For short-lived CLI commands, each invocation gets a fresh `TokenManager`. For the long-running MCP server, the same `TokenManager` + `RefreshingGitHitsService` instance is reused across all tool calls, ensuring tokens stay fresh throughout the session.

Uninstall intentionally leaves authentication untouched. To clear tokens manually after uninstall, use `npx githits@latest logout`. This removes stored tokens for the current MCP URL without server-side revocation (tokens expire naturally).

## Storage

Credentials are stored in the **system keychain** by default (macOS Keychain, Windows Credential Manager, Linux Secret Service) via `@napi-rs/keyring`. A missing entry is reported as unauthenticated, while a keychain access failure is surfaced as a storage error. The CLI does not silently downgrade OAuth credentials to plaintext files when the keychain is unavailable.

Machines without a usable keychain can explicitly opt into plaintext OAuth storage with `auth.storage = "file"` in `config.toml` or `GITHITS_AUTH_STORAGE=file`. `GITHITS_API_TOKEN` remains the preferred automation/CI path because it avoids storing OAuth refresh credentials.

### Keychain storage (primary)

Each credential is a separate keychain entry using service name `"githits"`:

| Account key pattern | Content |
|---|---|
| `v1:tokens:<normalizedUrl>` | JSON-serialized `TokenData` (accessToken, refreshToken, expiresAt, createdAt) |
| `v1:client:<normalizedUrl>` | JSON-serialized `ClientRegistration` (clientId, clientSecret, redirectUri, registeredAt) |

The `v1:` prefix allows future key format changes without collisions.

#### Windows chunked storage

Windows Credential Manager limits credential blobs to `CRED_MAX_CREDENTIAL_BLOB_SIZE` (2560 **bytes**). The `@napi-rs/keyring` binding encodes passwords as UTF-16 (2 bytes per character), so the effective character limit is 1280. Since JSON-serialized token data (especially JWT access tokens) can exceed this, the CLI wraps the `KeyringService` with a `ChunkingKeyringService` decorator on Windows (`process.platform === "win32"`). This decorator is not applied on macOS or Linux, which have no practical per-entry size limits.

When a value exceeds `WINDOWS_MAX_ENTRY_SIZE` (1200 characters — a conservative threshold providing 80-char margin from the 1280 limit), the decorator splits it across multiple keyring entries. The chunk size is configurable via the `ChunkingKeyringService` constructor, so the same decorator can be reused if other platforms have different limits:

| Account key pattern | Content |
|---|---|
| `<original-key>` | Sentinel: `CHUNKED:<writeId>:<count>` |
| `<original-key>:chunk:<writeId>:0` | First chunk of the JSON value |
| `<original-key>:chunk:<writeId>:N` | Nth chunk of the JSON value |

Each write uses a unique `writeId` to namespace chunk keys. This ensures atomicity: new chunks are written before the sentinel is updated, so a crash at any point leaves valid data. Old chunks are cleaned up after the sentinel is committed. The write reads the previous sentinel only to locate those chunks. If that read times out during sign-in, both clients stop before replacing either record so logout can still locate its chunks. Rotation proceeds because the new credential exists nowhere else. A delete stops on the same timeout. Chunks left behind by rotation are not reachable from the sentinel, so a later logout does not remove them. The OAuth issuer rotates the refresh token on every refresh, so after a refresh they hold a refresh token that is already spent.

During deletion, chunk removal is best effort. If Credential Manager refuses
a chunk deletion but removes the main entry, the sign-in is no longer
loadable. Orphaned fragments can remain and a later logout cannot locate
them through the deleted sentinel.

Values under 1200 characters are stored directly with no sentinel, maintaining full backward compatibility with pre-chunking CLI versions. If a user downgrades the CLI after tokens were stored as chunks, the old CLI reads the sentinel as raw text, fails JSON parsing (via `parseJsonOrNull`), and prompts re-login. The same applies to chunked client registrations, which would trigger re-registration. Both are acceptable graceful degradation.

The `getStorageLocation()` method returns a platform-specific label: "macOS Keychain (githits)" on macOS, "Windows Credential Manager (githits)" on Windows, and "System keychain (githits)" on Linux.

### File storage (explicit)

When `auth.storage = "file"`, auth data is stored under the platform config auth directory with two files:

| File | Content | Structure |
|---|---|---|
| `auth.json` | OAuth tokens | `{ version: 1, tokens: { [mcpUrl]: { accessToken, refreshToken, expiresAt (string\|null), createdAt } } }` |
| `client.json` | DCR client registration | `{ version: 1, clients: { [mcpUrl]: { clientId, clientSecret, redirectUri, registeredAt } } }` |

On POSIX, new files and successful rewrites are capped at 0600 permissions; an existing more-restrictive mode such as 0400 is preserved. The directory is requested with 0700 when created. Rewrites use `FileSystemService.atomicWriteFile()` so readers do not observe half-written JSON, but no power-loss durability is claimed. POSIX mode bits are not a Windows ACL guarantee. File storage protects against other local users where those modes apply, but does not encrypt credentials at rest.

Typical Linux layout:

```text
~/.config/githits/
  config.toml
  auth/
    auth.json
    client.json
```

The legacy `~/.githits/auth.json` and `~/.githits/client.json` path is still read for migration and cleared by logout, but new file-mode writes go to the platform config auth directory.

### Migration

`MigratingAuthStorage` only performs same-storage-class migration. Switching `auth.storage` between `keychain` and `file` intentionally does not move credentials; run `githits login` after changing modes.

Keychain mode:

1. Check keychain — if found, return it
2. Do not inspect plaintext file storage or legacy plaintext paths
3. If the keychain has no matching entry, return null
4. If the keychain cannot be accessed, fail with storage guidance instead of treating the credential as missing

File mode:

1. Read canonical and legacy plaintext candidates without inspecting keychain credentials.
2. Select the unique newest valid timestamp when one exists.
3. For tied or invalid timestamps, prefer the canonical candidate when present, re-persist it, then clear all legacy copies best-effort.
4. If ambiguity exists only between legacy stores, return no candidate, leave every legacy entry intact, and warn instead of guessing.

The canonical target write must succeed before any legacy source entry is deleted. Tokens and client registrations migrate independently, and cleanup across independent stores is not transactionally atomic.

### Architecture

```
Container (createAuthStorage)
  └─ LockedAuthStorage (cross-process auth mutation/refresh lock)
       └─ MigratingAuthStorage (decorator)
            ├─ KeychainAuthStorage
            │    └─ ChunkingKeyringService (Windows only, decorator)
            │         └─ KeyringServiceImpl ← @napi-rs/keyring
            ├─ ModeAwareFileAuthStorage
            │    └─ AuthStorageImpl ← platform config auth path
            └─ AuthStorageImpl ← legacy ~/.githits path
```

All credential types are keyed by normalized MCP base URL (trailing slashes stripped), supporting multiple environments simultaneously.

`LockedAuthStorage` serializes credential loads and mutations across CLI processes and long-running MCP servers with a per-user `~/.githits/auth.lock` directory. File-mode loads can migrate legacy records. Keychain loads participate so Windows readers see a consistent chunk set, and session metadata updates use the same lock. The lock records PID and process start time so definitely dead owners and reused PIDs can be reclaimed without stealing live locks. `ESRCH` is the only process-probe result treated as definite absence; permission and unexpected probe failures retain the lock. A missing or failed process-start lookup is also unknown evidence and retains the lock. PowerShell and `ps` identity probes are capped at five seconds. Unreadable or malformed owner metadata retains the lock, while a genuinely missing owner file permits age-bounded recovery when the directory is empty or contains only valid reclaim claims. Contenders retry normal lock acquisition every 25 ms but throttle the heavier stale-owner identity check to once per second. Each operation retains its exact acquired owner identity through release, so overlapping operations on one storage instance cannot release each other's locks. On release, owner metadata is read up to three times when temporarily unavailable, and transient Windows sharing violations while removing cleanup files are retried. After removing its verified owner record, the releaser atomically renames the now-empty directory to an owner-hashed sibling before removing it. Successors therefore create `auth.lock` without overlapping removal of that same Windows pathname, avoiding the Windows/Bun handoff where `mkdir(auth.lock)` can return `EPERM` while `rmdir(auth.lock)` completes. Token refresh holds this lock while it reloads stored credentials, calls the token endpoint, and saves or clears the result. Nothing rereads the stored tokens between a successful exchange and the save.

On macOS and Linux, a keychain read can proceed without the lock if filesystem permissions deny acquisition or deny the reclaim claim for a proven dead owner. It skips metadata updates in that case. Windows chunked keychain reads, file migrations, and all credential mutations require the lock.

When an owner is proven dead, contenders serialize reclamation with an exclusive file whose name contains a SHA-256 hash of that owner ID. The claim holder re-reads `owner.json`, removes it only if the owner ID still matches, releases its exact claim with bounded sharing-violation retries, and removes only an empty lock directory. A delayed reclaimer that no longer sees its exact owner removes only its own claim, never the directory. This prevents dead-owner reclaimers from deleting a successor lock or a directory being released by its real owner. An abandoned valid claim in an old ownerless directory is swept before empty-directory removal; a matching owner-scoped claim abandoned beside its retained dead-owner metadata still requires manual recovery. A release-time owner read or deletion failure retains the lock while the recorded process lives, then becomes reclaimable after that process exits if its metadata can be read. A failed normal-release rename leaves an ownerless `auth.lock` eligible for the existing age-bounded recovery; a crash or cleanup failure after a successful rename can leave an inert `auth.lock.release-<owner-hash>` sibling, potentially containing a reclaim claim, that does not block future work. Persistently malformed or unreadable owner metadata, unknown ownerless entries, matching owner-scoped claims abandoned beside their retained dead-owner metadata, cleanup files that cannot be removed after bounded retries, or contested lock directories that cannot be removed during stale recovery remain fail-closed and surface the existing timeout with manual-removal guidance. Stop all GitHits CLI and MCP processes before removing the reported `auth.lock` directory manually. Because older processes do not honor reclaim claims or the rename-away release handoff, restart long-running local MCP processes after upgrading the CLI so every local auth consumer uses the hardened protocol.

Known limitation: POSIX `ps -o lstart=` identifies process starts only to the
second. If a PID is reused within that same second, stale-lock recovery
conservatively retains the lock and reaches the existing timeout/manual-removal
path; it does not reclaim a live owner's lock.

## How Auth Flows Through the System

```
CLI startup / MCP server start
  └─ createContainer()
       ├─ GITHITS_API_TOKEN set? → use GitHitsServiceImpl directly (no refresh needed)
       └─ no env token → create TokenManager + RefreshingGitHitsService
            └─ TokenManager.getToken() for initial check
                 ├─ stored token valid? → use it
                 ├─ stored token near-expiry (≥90% lifetime)? → proactive refresh
                 ├─ stored token expired? → reactive refresh
                  │    ├─ refresh success → save new tokens, use them
                  │    ├─ transient failure → reload storage; retain unchanged refresh credentials; throw by default or return no token for the interactive init probe
                  │    └─ terminal failure → reload storage; clear the active backend only if unchanged
                  └─ no stored token → hasValidToken=false

Per API call (via RefreshingGitHitsService):
  └─ TokenProvider.getToken() → get fresh token
       └─ on AuthenticationError or TERMS_ACCEPTANCE_REQUIRED → forceRefresh() → retry once
```

The MCP server starts without a synchronous auth gate. Tool calls resolve tokens through the shared token provider and return per-tool auth errors when no valid token is available.

Clients treat tokens as opaque values. After a refreshable error, the request
wrapper delegates to `TokenProvider.forceRefresh()` without inspecting the token
format. Static providers return `undefined` without I/O, preserving the original
backend error without retrying. Custom providers must implement the same no-op
when their credentials cannot refresh; refresh hooks are no longer suppressed
based on known API-key prefixes.

## Troubleshooting

- **"Authentication required" from a command or MCP tool** — No valid token found. Run `githits login` or set `GITHITS_API_TOKEN`.
- **"Terms acceptance required"** — Run `githits settings terms accept` or open the environment-specific `acceptance_url` returned by the backend. OAuth sessions refresh after acceptance; static API tokens remain unchanged because their provider has no refresh flow and the backend re-evaluates them server-side.
- **Different auth behavior across terminals or agents** — Run `githits doctor` or `githits doctor --json` to compare redacted runtime, environment, config, and auth-storage diagnostics without exposing token values.
- **"Already logged in."** — Token is still valid. Use `githits login --force` to re-authenticate.
- **Port conflicts on login** — GitHits asks the operating system for a free loopback port on first sign-in or if it cannot bind the saved port. If the system cannot assign a port, sign-in reports that error. Both clients honor an explicit `--port <port>` for SSH forwarding. If it is unavailable, choose another port or omit the option.
- **Token refresh fails during init** — The token manager first reloads storage in case another process refreshed credentials. Interactive init treats an unclassified/transient expired-token refresh failure as no usable token and starts the normal browser sign-in flow; choosing retry performs another complete sign-in attempt instead of repeating only the pre-login refresh. Transient failures retain unchanged refresh credentials, and only classified terminal failures clear stale state from the active backend.
- **Logged out after running in a different storage mode** — Credentials saved under one `auth.storage` mode are invisible to the other (keychain and file modes do not cross-inspect). An inconsistent `GITHITS_AUTH_STORAGE` across contexts (e.g. set for the MCP server but not the interactive shell) looks like a logout. Automatic clears no longer compound this by wiping the other mode's credentials, but the fix for the phantom logout is to make the mode consistent everywhere (prefer `auth.storage` in `config.toml` over the env var) and `githits login --force` once.
- **Clearing auth** — Run `githits logout` to remove stored tokens and client registration for the current environment.
- **System keychain unavailable** — In default keychain mode, reads and writes fail with storage guidance rather than treating credentials as missing or writing plaintext credentials. Use `GITHITS_API_TOKEN`, fix/unlock the keychain, or explicitly configure `auth.storage = "file"` if plaintext local storage is acceptable.
- **Windows "password encoded as UTF-16 is longer than platform limit"** — The Windows Credential Manager limits credential blobs to 2560 bytes (`CRED_MAX_CREDENTIAL_BLOB_SIZE`). Since passwords are stored as UTF-16 (2 bytes per char), the effective limit is 1280 characters. The `ChunkingKeyringService` decorator handles this automatically by splitting large values across multiple entries. If this error occurs on an older CLI version, upgrade to get chunked storage support.

## Diagnostics

- **Telemetry (opt-in, local repro only)** — When `GITHITS_TELEMETRY` is enabled, auth spans carry diagnostic attributes: `auth.fingerprint` records the resolved storage `mode`, platform, and which scope-determining env vars are set (booleans only, never values); token/client clear spans carry a `reason` (`terminal_invalid_refresh_token`, `terminal_invalid_client`, `logout`). This flushes to stderr and is invisible to external users running the MCP server, so it only helps when we reproduce locally with the flag on.
- **Persisted auth-clear breadcrumb (doctor-visible)** — Because the only diagnostic channel that reaches an external user is persisted state surfaced by `githits doctor`, the last auth-clear `{ reason, at }` is persisted to `auth/diagnostics.json` and rendered by `doctor` as `last clear: ...`. Unless a newer session exists, `doctor` explains whether GitHits rejected the saved sign-in, no longer recognizes the CLI, or the user signed out. A stored file token suppresses this advice only in file mode. Writes happen at the clear sites — `logout` and `TokenManager` terminal refresh failures — and are best-effort, so a diagnostics write can never break the path it observes. The file lives separately from `metadata.json` because credential clears wipe metadata and a breadcrumb stored there would erase itself; it is only ever overwritten by the next event, never cleared. Each event holds a reason and timestamp, without credentials. Like the credential store, the file uses the configured MCP URL as the key. Keep secrets out of that URL. Like other auth-associated files, successful POSIX rewrites are capped at 0600.

## Rust host compatibility

The Rust binary uses the same MCP URL namespace, keychain service, and credential
accounts as the TypeScript CLI. It reads and writes Windows chunked entries
and uses the Secret Service entry attributes on Linux. On Linux, credential
lookup uses the kernel keyring when Secret Service initialization fails, as
the TypeScript keyring binding does. A failed keychain read does not switch
the app to plaintext file storage. The Linux binary builds and starts without
the C libdbus library. Desktop credential access still uses a running Secret
Service provider. See [Native auth storage](rust-workspace.md#native-auth-storage)
for the Linux and Windows release checks.

In explicit file mode, Rust reconciles legacy token records and updates
the non-secret session metadata under the same per-user `auth.lock` as
TypeScript. Both processes can take turns using one credential directory.
The host owns storage and passes a bearer token into the public API client.

`githits auth status` reports the existing token source, MCP environment,
storage location and expiry. An environment override gets the same local
header check as setup, using each host's request normalization described
above. Whitespace-only values or embedded line breaks exit 1 without
trying stored credentials. Status does not verify acceptance by the server.
It attempts OAuth refresh only for an expired
stored token. `githits logout` clears the selected MCP URL from the keychain,
canonical and legacy files, and session metadata. Both clients use the
configured mode and fall back to keychain mode if auth configuration is
invalid. In file mode, keychain cleanup is best effort when a read times out.
On Linux, file-mode logout clears the plaintext stores and session metadata
under the shared `auth.lock` before trying the inactive keychain. It removes
unique unlocked Secret Service matches without opening a prompt. If an item
requires an unlock or confirmation, logout names the remaining credentials and
shows how to rerun logout in keychain mode and approve any prompt.
Both clients leave duplicate matches untouched, name the affected credentials
and direct the user to remove all matching entries for that server in their
keychain manager.
The TypeScript CLI loads its D-Bus adapter only on the Linux file-mode logout
path. Both clients use the kernel keyring for cleanup when the Secret Service
connection fails. A successful kernel keyring cleanup can leave a desktop
sign-in intact. After successful Linux keychain-mode logout, both CLIs remind
the user to repeat logout from the desktop when the session bus address is
unset or empty and there is no `$XDG_RUNTIME_DIR/bus`. This is a local hint,
not a connectivity check. A stale bus address, stale socket or unavailable
provider on a running bus can suppress the reminder even when the desktop
sign-in remains. Missing entries still count as success.

In keychain mode, explicit logout fails if either keychain record cannot be
removed. A missing entry counts as cleared. If the Linux keychain service
is unavailable and the kernel keyring cannot be used, start a Secret Service
provider such as GNOME Keyring. For duplicate matches, remove the matching
entries in the keychain manager. For denied access, unlock the keychain and
approve the prompt. Recovery uses the existing deletion result without an
additional read. When `GITHITS_ENV`, `GITHITS_MCP_URL` or
`GITHITS_AUTH_STORAGE` is set, ask the user to repeat the original command.
A copyable default command could otherwise sign out a different account.
For inactive Linux cleanup that needs consent, show the keychain override
only without a server or environment override. Otherwise ask the user to
repeat the same command with `GITHITS_AUTH_STORAGE` set to `keychain`.

In both modes, attempt every canonical and legacy file and session metadata
under the auth lock. Preserve unreadable or invalid documents. Report every
failed path alongside any active keychain failure, with one retry instruction.
Only explicit logout requires strict UTF-8 before rewriting sign-in files.
If inactive Linux keychain cleanup needs consent and file cleanup failed,
the combined retry selects keychain mode to handle both. Storage probes and
automatic refresh cleanup retain their existing behavior.

Only successful logout records a non-secret diagnostic and prints
`Logged out.` Incomplete logout exits 1. Neither path revokes credentials
on the server.

Native `githits auth token` writes only the access token and a newline to
stdout. It uses a nonempty `GITHITS_API_TOKEN` without reading OAuth storage.
An override that is not valid UTF-8 fails with `INVALID_ARGUMENT` for token
output, status and authenticated requests. It never selects a stored identity.

Without an override, the command attempts refresh if the stored bearer is
invalid or its expiry has passed or cannot be parsed. It checks usability
again after saving. Even if saving fails, it prints a usable refreshed token
and sends the notice to stderr. Without a usable token it exits with status 1
and never starts interactive sign-in. Missing or rejected credentials prompt
sign-in guidance. Other refresh failures preserve the stored session and
report the underlying error with retry guidance when applicable.
Plain `githits login` uses the same
usability check before reporting that the user is already signed in.

Authenticated native tool calls also refresh at 90 percent of the stored
token lifetime. The host reloads and updates credentials under the shared
auth lock during an exchange. After a successful exchange it saves the new
tokens without reading the store again, because the exchange consumed the
previous refresh token and a failed or timed-out read must not discard its
replacement. When the save fails, the request still completes with the new
access token, and the host reports once per process that the sign-in could not
be saved and `githits login --force` is needed once storage is writable.
The report goes to stderr and, during an MCP request, to the client as a warning-level `githits.auth` log subject to the
client’s log threshold. On MCP 2026-07-28, requests without a log level
receive neither save warnings nor keychain waiting logs. A progress token enables waiting progress only. A waiting notice can still appear once per request.
The native stdio host sends eligible notices while the tool runs and finishes
sending them in order before returning the tool response.
The save is not retried, because a delayed write could overwrite a newer sign-in. The stored record then still
holds the spent refresh token, and presenting it after the issuer's reuse
interval revokes the session, so a later refresh fails and the user must run
`githits login`. `githits auth status` reports such a sign-in as expired,
using the refresh result without reading the store again.
`githits settings terms accept --json` reports `token_refreshed: false` and
a warning naming the keychain or sign-in file when the save fails. If a proactive refresh already failed
to save, Terms acceptance uses its in-memory access token and skips a second
exchange with the spent refresh token. Native keychain writes and deletes have no deadline. One that is still waiting after half a second
shows the same waiting notice as a slow read, on stderr or as an MCP progress
or log notification. The oldest supported TypeScript CLI is 0.6.4, and every
writer from 0.4.14 on shares
`~/.githits/auth.lock`, so a logout or sign-in started during a refresh runs
after the save and wins. On Windows, both clients read the previous
sentinels before replacing either sign-in record. Sign-in and deletion stop on a read
timeout. Rotation still saves the replacement on timeout and leaves the
superseded chunks behind. A later logout does not remove those
chunks. The OAuth issuer rotates the refresh token on every refresh, so after
a refresh they hold a refresh token that is already spent. If an expired session cannot refresh because
OAuth transport is unavailable, the call reports a retryable network, timeout,
or backend error without clearing the stored credentials. Both clients surface
keychain read deadlines before the exchange and after a failed exchange.
A terminal OAuth
rejection clears the rejected session and asks the user to sign in again.
For HTTP 401 `AUTHENTICATION_REQUIRED` or 403 `TERMS_ACCEPTANCE_REQUIRED`,
the native host can refresh OAuth and retry once with the same client and
session attribution. A fresh token can reflect terms accepted in the app.
Environment tokens, provider reconnect and unrelated denials do not trigger
refresh. Refresh throttling returns retryable `RATE_LIMITED` with the supplied
delay, including after a bearer rejection. Connection failures during refresh
report `NETWORK`. A local sign-in deadline reports `TIMEOUT` with
`details.timeoutMs`. An HTTP 504 reports `TIMEOUT` without a local duration.
The native auth session coordinates refresh across parallel requests, including
independent stdio tool calls. The process compares the sign-in read under the
cross-process lock with the previous exchange. Calls that started acquiring
the same credential before that exchange finished share its result, including
a throttle, even if a rejection arrives later. A later call can try again.
If saving failed, the process keeps using the replacement while the same
spent credential remains in storage. A different sign-in supersedes it.

Cancellation stops the caller from waiting. The exchange retains both locks
through the save. Before the runtime stops, the host waits for that work to
finish, including after a sibling error or stdio EOF. It does not wait for
discarded public API responses.

Once GitHits starts the token POST (including connection setup), Ctrl-C stops
the command and explains that GitHits is finishing the refresh and save. The
exchange has a 120-second deadline. A system keychain write can wait for
approval indefinitely, so there is no fixed upper bound on the total wait.
On a terminal a second Ctrl-C exits immediately and can leave the sign-in
unusable. With piped input the npm launcher can duplicate a group signal,
so repeated SIGINT waits for the save. SIGTERM and SIGKILL still stop the
process on Unix. The normal interrupt exit is SIGINT on Unix and
STATUS_CONTROL_C_EXIT on Windows. This applies to every command and stdio. Outside the exchange,
Research and setup keep their own interruption handling.

### Interactive automatic sign-in

The native CLI offers automatic sign-in for eligible commands, including
`grep` and `code diff`. It offers browser sign-in only when both stdin and
stdout are terminals. Piped commands and MCP retain their ordinary
authentication errors. Both hosts prepare the request locally before
automatic sign-in or credential refresh. This covers Example, Research,
resolve, search, search-status, read, list, grep, code diff and all package
commands. The TypeScript CLI also checks code files, code read, code grep,
docs list and docs read. It validates advisory IDs individually for
`vulns` and only requests credentials when at least one ID can be looked up.
Settings validates keys and values and obtains
any required Terms of Service confirmation before offering sign-in.
Both hosts validate the Accounts base after these local checks and before
automatic sign-in or credential refresh. Declining Terms stays local even
with an invalid base.
The native command classification test requires each invocable command path to
declare its eligibility or its reason for bypassing the central sign-in check.

The bootstrap skips browser sign-in when an environment token is set or
the current MCP namespace has session metadata at most ten minutes old
with an unexpired or null expiry. Both hosts treat future update timestamps
as recent. Otherwise the bootstrap checks the configured credential store,
including the usual OAuth refresh. A credential read that finds no stored
session clears its metadata on a best-effort basis while holding the storage
lock. When the bootstrap finds no session it runs the standalone browser
flow. Errors resolving the existing session surface before sign-in.

The CLI writes browser progress and its continuation message to stderr,
then runs the original command with the saved session. A failed sign-in
exits without running the command. With `--json`, stderr ends with a
non-retryable `AUTH_REQUIRED` object. A keychain read deadline while saving
exchanged credentials returns retryable `KEYCHAIN_TIMEOUT` and tells the user
to unlock the keychain and rerun `githits login --force`. An interactive terms confirmation can print its prompt to stdout before sign-in. Terms errors
returned by the original command keep that command's normal error contract.

## Key Reference Files

| File | What it demonstrates |
|---|---|
| `src/commands/login.ts`, `crates/githits/src/auth/login.rs` | Browser OAuth sign-in in each CLI host |
| `src/commands/logout.ts` | Token and client removal and storage cleanup |
| `src/container.ts` | Dependency wiring and auth-command container without eager token refresh |
| `src/services/token-manager.ts` | `TokenProvider` interface, `TokenManager` (proactive refresh, coalescing) |
| `src/services/refreshing-githits-service.ts` | `GitHitsService` decorator with token refresh and 401 retry |
| `src/services/execute-with-token-refresh.ts` | Shared helper for token-authenticated retry-on-refresh flows |
| `src/services/code-navigation-service.ts` | Package/source service client using the shared refresh helper |
| `src/services/auth-service.ts` | OAuth operations (DCR, PKCE, token exchange, callback server) |
| `src/services/auth-storage.ts` | `AuthStorage` interface and file-based implementation |
| `src/services/auth-diagnostics-storage.ts` | Persisted, retained-across-clears breadcrumb of why auth was last cleared |
| `src/services/locked-auth-storage.ts` | Cross-process auth-storage lock and conditional write serialization |
| `src/services/auth-config.ts` | `config.toml` and `GITHITS_AUTH_STORAGE` parsing |
| `src/services/app-config-paths.ts` | Platform-specific config/auth path resolution |
| `src/commands/doctor.ts` | Redacted runtime/config/auth diagnostics for support and environment comparisons |
| `src/services/mode-aware-file-auth-storage.ts` | File-write guard for `auth.storage` policy |
| `src/services/keyring-service.ts` | `KeyringService` interface wrapping `@napi-rs/keyring` |
| `src/services/chunking-keyring-service.ts` | `KeyringService` decorator for chunked storage (Windows 2560-char limit) |
| `src/services/keychain-auth-storage.ts` | `AuthStorage` implementation backed by system keychain |
| `src/services/migrating-auth-storage.ts` | Active-mode auth storage plus legacy plaintext-to-plaintext migration |
| `src/services/filesystem-service.ts` | File system abstraction for testable storage |
| `src/auth/pkce.ts` | PKCE cryptographic primitives |
| `src/services/config.ts` | URL and API token configuration |
