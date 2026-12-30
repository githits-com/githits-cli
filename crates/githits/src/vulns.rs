//! CLI-only advisory admission, paging and error routing.
mod report;
mod text;

use crate::{AutoLogin, Environment, Failure, client};
use githits_tools::{ApiClient, ApiError, advisory::*};
use serde_json::{Value, json};
use std::io::{self, Write};
use std::process::ExitCode;

#[derive(clap::Args)]
#[command(
    override_usage = "githits vulns [OPTIONS] <ids...>",
    after_help = "Reads all available package pages. Input order and duplicates are preserved.
Canonical publisher matches succeed despite an independent OSV miss or ambiguous aliases.
Partial results retain earlier evidence and exit nonzero. Coverage records
what was checked. Source fixes are unverified and ranges and fixes are
independent lists. To assess an installed version, use
  githits pkg vulns <registry>:<name>@<version>

Examples:
  githits vulns CVE-2026-26996 GHSA-3ppc-4f35-3m26
  githits vulns CVE-2026-26996 --verbose --json

Compact reports show up to ten spans. Verbose JSON uses zero-based
advisoryAffectedIndexes into advisory.originalAffected for shared evidence.
Package publisherClaims retain original statements, raw rules and bounds in both JSON modes.
Text previews claims; --verbose shows every returned claim and rule."
)]
pub(crate) struct Args {
    /// Case-sensitive advisory IDs or recorded aliases.
    #[arg(required = true)]
    ids: Vec<String>,
    /// Include source detail previews and vectors; --verbose --json keeps complete returned evidence.
    #[arg(short, long)]
    verbose: bool,
    /// Emit ordered package evidence, coverage and recovery actions as JSON.
    #[arg(long)]
    json: bool,
}

impl Args {
    pub(crate) async fn run(self, login: Option<AutoLogin>) -> ExitCode {
        let requests: Vec<_> = self.ids.iter().map(|id| AdvisoryRequest::new(id)).collect();
        let mut results = Vec::new();
        let mut api = None;
        let mut stopped: Option<Value> = None;
        if requests.iter().any(Result::is_ok) {
            if let Err(failure) = crate::attribution::validate_session_override() {
                api = Some(Err(failure));
            } else {
                let credential = match login {
                    Some(login) => match login.run().await {
                        Ok(c) => c,
                        Err(exit) => return exit,
                    },
                    None => None,
                };
                let prepared = async {
                    let environment = Environment::from_env()?;
                    let credential = match credential {
                        Some(c) => c,
                        None => environment.credential().await?,
                    };
                    client(environment, credential)
                }
                .await;
                if let Err(error) = &prepared
                    && error.code == "INVALID_ARGUMENT"
                {
                    if self.json {
                        eprintln!("{}", error.json());
                    } else {
                        eprintln!(
                            "{}",
                            crate::error_text(error, crate::terminal::stderr_width(80))
                        );
                    }
                    return ExitCode::FAILURE;
                }
                api = Some(prepared);
            }
        }
        for (input, request) in self.ids.iter().zip(requests) {
            let lookup = match (request, &stopped) {
                (Err(error), _) => Lookup::failed(transport(error)),
                (Ok(_), Some(error)) => Lookup::failed(error.clone()),
                (Ok(mut request), None) => {
                    match api.as_ref().expect("valid ID prepared a client") {
                        Err(failure) => Lookup::failed(failure_detail(failure.clone())),
                        Ok(api) => {
                            request.detailed = self.verbose;
                            lookup(api, request).await
                        }
                    }
                }
            };
            if let Some(first) = lookup.diagnostics.first()
                && stopped.is_none()
                && matches!(
                    first["code"].as_str(),
                    Some(
                        "AUTH_REQUIRED"
                            | "FORBIDDEN"
                            | "TERMS_ACCEPTANCE_REQUIRED"
                            | "ACCESS_DENIED"
                            | "UPDATE_REQUIRED"
                    )
                )
            {
                let mut skipped = first.clone();
                skipped["notAttempted"] = json!(true);
                stopped = Some(skipped);
            }
            results.push(report::project(input, lookup, self.verbose));
        }
        let failed = results.iter().any(|r| r["status"] != "success");
        let output = if self.json {
            format!("{}\n", json!({"results":results}))
        } else {
            text::render(&results, self.verbose, crate::terminal::stdout_width(80))
        };
        if io::stdout().lock().write_all(output.as_bytes()).is_err() || failed {
            ExitCode::FAILURE
        } else {
            ExitCode::SUCCESS
        }
    }
}

#[derive(Default)]
struct Lookup {
    canonical: Option<AdvisoryResult>,
    source: Option<SourceAdvisory>,
    projects: Vec<ProjectRecord>,
    packages: Option<Connection>,
    diagnostics: Vec<Value>,
}
impl Lookup {
    fn failed(error: Value) -> Self {
        Self {
            diagnostics: vec![error],
            ..Self::default()
        }
    }
    fn append(&mut self, diagnostics: Vec<Diagnostic>, offset: usize) {
        for d in diagnostics {
            let item = advisory_diagnostic(d, offset);
            if !self.diagnostics.contains(&item) {
                self.diagnostics.push(item);
            }
        }
    }

    fn fail(&mut self, err: AdvisoryError) {
        let primary = match err {
            AdvisoryError::Transport(error) => transport(error),
            AdvisoryError::Http {
                status,
                retry_after_seconds,
            } => {
                let mut item = diagnostic(
                    if status == 429 {
                        "RATE_LIMITED"
                    } else {
                        "UPSTREAM_ERROR"
                    },
                    &err.to_string(),
                    status == 429 || status >= 500,
                );
                if let Some(wait) = retry_after_seconds {
                    item["retryAfterSeconds"] = json!(wait);
                }
                item
            }
            AdvisoryError::Problem(problem) => {
                let mut p = problem.common;
                // A 404 is the public API's only form of an ID that no publisher recorded.
                if p.status == 404 && p.code == "NOT_FOUND" {
                    self.canonical.get_or_insert_with(|| AdvisoryResult {
                        status: "not_found".into(),
                        advisory: None,
                    });
                }
                // The HTTP summary wraps a source diagnostic. Use the specific
                // message from this response, never an earlier page or display warning.
                if let Some(source) = problem
                    .diagnostics
                    .iter()
                    .find(|d| d.path.is_none() && d.code == p.code)
                {
                    p.detail.clone_from(&source.message);
                }
                let offset = self.packages.as_ref().map_or(0, |p| p.entries.len());
                if self.packages.is_none() {
                    self.packages = problem.affected_packages;
                }
                self.append(problem.diagnostics, offset);
                let mut item = match p.status {
                    401 => transport(ApiError::Unauthenticated),
                    403 if p.code == "TERMS_ACCEPTANCE_REQUIRED" => {
                        transport(ApiError::TermsAcceptanceRequired(Box::new(p)))
                    }
                    403 => transport(ApiError::Forbidden),
                    _ => {
                        let mut item = diagnostic(
                            &p.code,
                            &p.detail,
                            p.retryable.unwrap_or(p.status >= 500 || p.status == 429),
                        );
                        if let Some(wait) = p.retry_after_seconds {
                            item["retryAfterSeconds"] = json!(wait);
                        }
                        item
                    }
                };
                candidates(
                    &mut item,
                    problem.candidate_ids,
                    problem.candidate_ids_truncated,
                );
                if let Some(index) = self
                    .diagnostics
                    .iter()
                    .position(|v| v["code"] == item["code"] && v["message"] == item["message"])
                {
                    let mut detail = self.diagnostics.remove(index);
                    detail
                        .as_object_mut()
                        .unwrap()
                        .extend(item.as_object().unwrap().clone());
                    item = detail;
                }
                item
            }
        };
        self.diagnostics.insert(0, primary);
    }
}

/// Project the current page's diagnostic before result-level deduplication.
fn advisory_diagnostic(d: Diagnostic, offset: usize) -> Value {
    let mut item = diagnostic(&d.code, &d.message, d.retryable);
    item["section"] = json!(match d.section.as_str() {
        "advisory" => "ADVISORY",
        "advisory_result" => "ADVISORY_RESULT",
        "affected_packages" => "AFFECTED_PACKAGES",
        "github_project" => "GITHUB_PROJECT",
        other => other,
    });
    if let Some(index) = d
        .path
        .as_deref()
        .and_then(|path| path.strip_prefix("/affected_packages/entries/"))
        .and_then(|tail| tail.split('/').next()?.parse::<usize>().ok())
        .and_then(|n| n.checked_add(offset))
    {
        item["packageIndex"] = json!(index);
    }
    candidates(&mut item, d.candidate_ids, d.candidate_ids_truncated);
    item
}

async fn lookup(api: &ApiClient, request: AdvisoryRequest<'_>) -> Lookup {
    let id = request.id();
    let mut result = Lookup::default();
    let report = match api.advisory(request).await {
        Ok(report) => report,
        Err(err) => {
            result.fail(err);
            return result;
        }
    };
    result.source = report.advisory;
    result.canonical = report.advisory_result;
    result.projects = report.github_project_records.unwrap_or_default();
    result.packages = report.affected_packages;
    result.append(report.diagnostics, 0);
    while let Some(connection) = result
        .packages
        .as_ref()
        .filter(|c| c.page_info.has_next_page)
    {
        let Some(cursor) = connection
            .page_info
            .end_cursor
            .as_deref()
            .filter(|s| !s.is_empty())
        else {
            result.diagnostics.insert(
                0,
                diagnostic(
                    "UPSTREAM_ERROR",
                    "Package continuation has no cursor.",
                    false,
                ),
            );
            return result;
        };
        let mut next = AdvisoryRequest::new(id).expect("validated advisory ID");
        next.after = Some(cursor);
        let mut page = match api.advisory(next).await {
            Ok(page) => page,
            Err(err) => {
                result.fail(err);
                return result;
            }
        };
        let offset = connection.entries.len();
        let Some(packages) = page.affected_packages else {
            // Select the current failure before accumulated diagnostics are deduplicated.
            let failure = if page.diagnostics.is_empty() {
                diagnostic(
                    "INCOMPLETE_PACKAGES",
                    "Package continuation failed; earlier evidence is retained.",
                    false,
                )
            } else {
                let index = page
                    .diagnostics
                    .iter()
                    .position(|d| d.section == "affected_packages")
                    .unwrap_or(0);
                advisory_diagnostic(page.diagnostics.remove(index), offset)
            };
            result.append(page.diagnostics, offset);
            result.diagnostics.retain(|d| d != &failure);
            result.diagnostics.insert(0, failure);
            return result;
        };
        page.diagnostics
            .retain(|d| d.path.is_some() || d.section == "affected_packages");
        result.append(page.diagnostics, offset);
        let connection = result.packages.as_mut().unwrap();
        connection.entries.extend(packages.entries);
        connection.page_info = packages.page_info;
    }
    if let Some(i) = result
        .diagnostics
        .iter()
        .position(|d| d["code"] != "NOT_FOUND")
    {
        result.diagnostics[..=i].rotate_right(1);
    }
    result
}

fn diagnostic(code: &str, message: &str, retryable: bool) -> Value {
    json!({"code":code,"message":message,"retryable":retryable})
}
fn candidates(item: &mut Value, ids: Option<Vec<String>>, truncated: Option<bool>) {
    if let Some(ids) = ids {
        item["candidateIds"] = json!(ids);
    }
    if truncated == Some(true) {
        item["candidateIdsTruncated"] = json!(true);
    }
}
fn transport(error: ApiError) -> Value {
    match error {
        ApiError::InvalidRequest {
            detail: Some(reason),
            ..
        } => diagnostic("VALIDATION_ERROR", &reason, false),
        ApiError::Forbidden => diagnostic("FORBIDDEN", "Access denied.", false),
        ApiError::Network | ApiError::Connect => {
            diagnostic("NETWORK", "Could not reach the advisory service.", true)
        }
        ApiError::RequestDeadline(duration) => {
            let mut item = diagnostic("TIMEOUT", "Advisory request timed out.", true);
            item["timeoutMs"] = json!(duration.as_millis());
            item
        }
        ApiError::Timeout => diagnostic("TIMEOUT", "Advisory request timed out.", true),
        ApiError::MalformedResponse => diagnostic(
            "UPSTREAM_ERROR",
            "Malformed advisory lookup response.",
            false,
        ),
        other => failure_detail(Failure::from_batch_api(other)),
    }
}
fn failure_detail(mut failure: Failure) -> Value {
    crate::auth::add_terms_action(&mut failure);
    let mut item = diagnostic(failure.code, &failure.message, failure.retryable);
    if let Some(details) = &failure.details {
        for key in ["action", "hint", "retryAfterSeconds", "timeoutMs"] {
            if let Some(value) = details.get(key) {
                item[key] = value.clone();
            }
        }
    }
    if failure.code == "AUTH_REQUIRED" && item.get("action").is_none() {
        item["action"] = json!("githits login");
        if failure
            .details
            .as_ref()
            .is_some_and(|d| d["authSource"] == "server")
        {
            item["message"] = json!(format!(
                "{} Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.",
                failure.message
            ));
        } else if failure.message == "No local GitHits authentication token found." {
            item["message"] = json!(
                "No local GitHits authentication token found. Run `githits login` to authenticate or set GITHITS_API_TOKEN."
            );
        }
    }
    item
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_local_advisory_deadlines_report_a_duration() {
        let deadline = transport(ApiError::RequestDeadline(std::time::Duration::from_secs(
            250,
        )));
        assert_eq!(deadline["timeoutMs"], 250000);
        assert!(transport(ApiError::Timeout).get("timeoutMs").is_none());
        let refresh = transport(ApiError::AuthenticationRefreshTimeout {
            message: "Sign-in timed out.".into(),
            timeout_ms: Some(120000),
        });
        assert_eq!(refresh["timeoutMs"], 120000);
    }
}
