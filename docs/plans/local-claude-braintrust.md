# Local Claude skills evals in Braintrust

Maintainers can validate and export a Claude CLI skills run and explicitly link a
matched candidate to its Claude baseline in the existing GitHits project. PR
[#594](https://github.com/githits-com/githits-cli/pull/594#issuecomment-7481969047)
measured Express and Rustls WebPKI locally. The harness produces run metadata,
normalized metrics and report evidence today. The named-suite contract accepts
Codex MCP only. It also requires exact timing for logical tool spans, which Claude's
normalized CLI observations cannot currently establish.

## Increment

- The harness owns run-level provenance because it has the actual invocation and
  artifacts at execution. Record the measurement checkout and report/schema
  hashes for Claude skills runs and preserve Claude's observed model separately
  from its requested model. Identify the first-party Anthropic provider explicitly
  and reject other providers for this initial scope. Normalize verified Claude terminal
  tokens and estimated cost. Keep logical calls, per-command outcomes and
  durations unknown where the Claude shell stream cannot attribute them.
  Preserve normalized CLI start observations and timestamps.
- The exporter imports an existing run via the normal report and metrics loaders
  and shares its normalized row mapper and publisher with suites. Give skills
  rows a null MCP scenario. Require a clean immutable target, contained artifacts,
  one matching report and metrics record per workload, and consistent run
  identity. Keep the Codex suite schema and default main resolver intact.
- A Claude run is explicitly designated a baseline or linked to an explicit
  Claude baseline name. The exporter owns compatibility because it has both
  normalized input and experiment metadata. Compare exact prompt/workload
  identities, provider, Claude CLI version, requested and observed models, surface,
  clean harness commit, invocation settings, report contract, and schema versions. Resolve the name to
  the experiment ID and verify the stored eval inputs before initializing a
  candidate. Verify the actual linked base after publishing. Persist the base experiment ID, name and target SHA.
- Verify rejection of malformed evidence and incompatible baselines before
  publisher initialization. Verify mapping of open CLI observations without
  inventing durations, logical counts, usage, or cost. Keep existing Codex tests.
- Run the same two public package prompts on the immutable release base
  `32bc61d481df13fccf3431b11c8cc166b270e741` and candidate
  `b0135eb10ad5f302a0b6259b8553e88ea06c79a6` through the same harness commit and
  Claude settings. Validate both, export, and read back matched rows and the
  actual linked experiment. Record execution evidence on the follow-up PR.

Assumptions and dependencies. Authenticated Claude, GitHits, and Braintrust
access are separate. The Braintrust skill defines the allowed normalized upload
and credential handling. The prior PR comment specifies package cases and model
but omits the exact prompt texts. A fresh matched pair uses new versions of
those two prompts, identical across its two runs. No open product decisions.
No CI or infrastructure change is required. Move the workflow into the
implementation documentation and retire this plan after a clean code review.
