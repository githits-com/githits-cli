# CI test reporting

The reusable `.github/workflows/ci.yml` owns test reporting. Its Rust job and
both `Test / ubuntu-latest` and `Test / windows-latest` jobs use Avrea runners,
which collect fresh supported JUnit from the checked-out workspace after each
job. Organization and repository collection must both be enabled in Avrea.
Build, compatibility checks, secret scanning and standalone smoke scripts retain
their existing exit-status gates; they do not emit test-suite JUnit.

## Report inventory

| Job | Invocation | Workspace-root report |
| --- | --- | --- |
| Rust | `cargo nextest run --locked --workspace --profile ci` | `junit-nextest.xml` |
| Rust | Five ignored `compare_init_hosts` comparisons via nextest | `junit-hosts.xml` |
| Linux Test | Entire `bun test` selection with Bun's JUnit reporter | `junit-bun.xml` |
| Windows Test | Entire `bun test` selection with Bun's JUnit reporter | `junit-bun.xml` |
| Windows Test | Five ignored `compare_init_hosts` comparisons via nextest | `junit-hosts.xml` |
| Windows Test | Native CLI unit tests via nextest, `--workspace --bin githits` | `junit-nextest.xml` |

Nextest is already the Rust suite runner. The same pinned nextest version is
installed on Windows. The Cargo-selected native CLI and ignored setup comparisons
use nextest's built-in JUnit support with their existing binary, name and ignore
filters; `--no-fail-fast` preserves running the selected tests after a failure.
No test retry, timeout, selection or required check name is changed.

`.config/nextest.toml` enables reporting only for the CI profiles. Paths are
relative to `target/nextest/<profile>` and deliberately point back to the workspace
root, outside Cargo's build tree. Separate profiles prevent the comparison run
from overwriting the unit report. Unit reports include ignored tests as skipped;
the comparison report includes only the selected executed tests. Nextest omits
captured stdout/stderr from reports, including on failure. Tests must keep
credentials out of names, assertion messages and Bun's report output. Use
printable labels for control-character fixtures: literal U+FEFF and U+007F in
Bun test names cause Avrea to reject those occurrences as `parse_incomplete`.
The raw fixture inputs and assertions remain unchanged.

The existing artifact action retains these same XML files for seven days under
`junit-rust`, `junit-ubuntu-latest` and `junit-windows-latest`, even when a test
fails. Missing files produce an upload warning without masking the original
step's outcome. Collection requires no upload action or extra filename setting:
these names match Avrea's built-in `junit-*.xml` pattern. There was no previous
JUnit uploader to replace.

## Verify an exact CI attempt

Start with the staged or installed Avrea test-analysis skill and
`avr skill show diagnose`. For the intended GitHub run and job attempt:

```sh
avr tests list <github-run-url> --all-jobs
avr tests list <github-job-url> --summary
gh run download <run-id> --name junit-rust --dir /tmp/junit-rust
```

Compare each job's per-outcome occurrence counts and report inventory with its
retained XML. `Reporting: complete` describes collected reports, not the
standalone smoke scripts. A PR's tested merge commit can differ from its head;
record both, along with the run attempt, job ID and Avrea execution ID. Keep
execution evidence on the PR rather than in this document.
