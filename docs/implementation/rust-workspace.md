# Rust workspace

The root Cargo workspace builds the experimental GitHits Rust libraries. The
published CLI and MCP package remain TypeScript.

| Crate | Ownership |
| --- | --- |
| `githits-api` | Typed requests and responses for the GitHits public API, HTTP errors, timeouts and request diagnostics. |
| `githits-tools` | Tool definitions, package target parsing, API group selection and shared text and JSON output. |

## Embedding

An embedding host can depend on `githits-tools` and register the entries returned
by `definitions()` in its own tool registry. Each entry supplies a name,
description, JSON Schema and four tool annotations. The host can deserialize the
arguments as `PkgInfoInput`, parse its target with `Target::parse()`, and route
the request based on the canonical registry, package name and optional version.
Run `Target::run()` with the host's `PackageApi` implementation, then use
`format_json()` or `format_text()` on the successful result. Text takes the
host's width, color setting and clock through `TextOptions`.
Invalid inputs and API failures return a `ToolError` with the shared error
message, code, retryability and structured details. Its JSON and text
formatters are shared across adapters. The binary supplies local credential
and command recovery instructions to the formatter.
For an unavailable version, `with_version_retry()` selects a published version
and lets the host format the retry action for both text and JSON.

The `ApiClient` implementation from `githits-api` is re-exported by
`githits-tools`. It takes a base URL, a provider that
supplies a bearer credential per request, and a diagnostics callback.
Diagnostics contain method, path, status when available, duration and response
byte count. The libraries read no configuration files, environment variables,
or keychain entries. An embedding host is responsible for credential lookup,
storage and renewal. The integration test in `githits-tools` uses its public
exports to register, execute and format `pkg_info` with a mock API.
API problems use typed codes and recovery fields. Public error output uses
library-authored messages so upstream response text stays out of errors.

`pkg_info` requests package metadata, the selected release, downloads, GitHub
metadata, security counts and lifecycle. For JSON or verbose text with an
explicit version, it also requests the selected-release changelog body to
derive a short summary. Optional public API data is omitted from JSON when
unavailable. The package-wide advisory count and selected-release affected
count retain their separate meanings.

## Local checks

The Rust toolchain file pins the compiler and installs rustfmt and Clippy.
Install `cargo-nextest` and `cargo-deny` to run the same checks as CI.

```sh
cargo build --locked --workspace --release
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo nextest run --locked --workspace
cargo deny --locked check
```
