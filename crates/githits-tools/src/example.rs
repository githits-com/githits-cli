use crate::{Format, ToolError, error, format::sanitize};
use githits_api::{
    ApiError, ExampleApi, ExampleError, ExampleLicenseMode, ExampleRequest, ExampleResponse,
    PublicProblem,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

#[derive(Debug, Deserialize)]
pub struct ExampleInput {
    pub query: String,
    pub language: Option<String>,
    pub license_mode: Option<ExampleLicenseMode>,
    #[serde(default)]
    pub format: Format,
}

/// The saved result, including the public API's evidence completeness status.
pub struct ExampleOutcome(pub ExampleResponse);

impl ExampleInput {
    /// Hosts validate before authentication, naming the language argument for their surface.
    pub fn validate(&self, language_argument: &str) -> Result<(), ToolError> {
        if crate::is_blank_argument(&self.query) {
            return Err(ToolError::argument("Provide a non-empty example query."));
        }
        if self
            .language
            .as_deref()
            .is_some_and(crate::is_blank_argument)
        {
            return Err(ToolError::argument(format!(
                "Provide a non-empty {language_argument} or omit it."
            )));
        }
        Ok(())
    }

    /// A generation can save a result and charge credits. Submit once.
    pub async fn run(self, api: &impl ExampleApi) -> Result<ExampleOutcome, ToolError> {
        self.run_with_recovery(api, None).await
    }

    /// Include host-specific recovery when a failed call may already have saved a result.
    pub async fn run_with_recovery(
        self,
        api: &impl ExampleApi,
        recovery: Option<&str>,
    ) -> Result<ExampleOutcome, ToolError> {
        self.validate("language")?;
        api.generate_example(&ExampleRequest {
            query: self.query,
            language: self.language,
            license_mode: self.license_mode,
        })
        .await
        .map(ExampleOutcome)
        .map_err(|error| example_error(error, recovery))
    }
}

impl ExampleOutcome {
    pub fn json(&self) -> String {
        #[derive(Serialize)]
        struct Payload<'a> {
            result: &'a str,
            solution_id: &'a str,
        }
        serde_json::to_string(&Payload {
            result: &self.0.result,
            solution_id: &self.0.solution_id,
        })
        .expect("serializable example result")
    }

    /// Keep code, indentation and citation URLs intact while removing terminal controls.
    pub fn cli_text(&self) -> String {
        self.0
            .result
            .replace("\r\n", "\n")
            .split(['\r', '\n'])
            .map(|line| {
                line.split('\t')
                    .map(sanitize)
                    .collect::<Vec<_>>()
                    .join("\t")
            })
            .collect::<Vec<_>>()
            .join("\n")
    }

    /// Preserve generated Markdown and append the saved-solution ID for tool users.
    pub fn mcp_text(&self) -> String {
        let result = self.0.result.trim_end_matches(|ch: char| {
            ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{0085}')
        });
        format!("{result}\n\nsolution_id: {}", self.0.solution_id)
    }
}

fn example_error(failure: ExampleError, recovery: Option<&str>) -> ToolError {
    match failure {
        ExampleError::Problem(problem) => example_problem(&problem, recovery),
        ExampleError::Api(ApiError::RateLimited {
            retry_after_seconds,
        }) => ToolError::rate_limited("Request rate limited.", retry_after_seconds),
        ExampleError::Api(ApiError::RequestDeadline(duration)) => ToolError {
            details: Some(json!({"timeoutMs": duration.as_millis()})),
            ..uncertainty("TIMEOUT", "The request timed out.", recovery)
        },
        ExampleError::Api(ApiError::Timeout) => {
            uncertainty("TIMEOUT", "The request timed out.", recovery)
        }
        ExampleError::Api(ApiError::Network) => uncertainty(
            "NETWORK",
            "The connection could not be completed.",
            recovery,
        ),
        ExampleError::Api(ApiError::MalformedResponse) => uncertainty(
            "PROTOCOL_ERROR",
            "GitHits returned an invalid example response.",
            recovery,
        ),
        ExampleError::Api(
            failure @ (ApiError::UpstreamFailure { .. } | ApiError::TargetUpstreamFailure { .. }),
        ) => uncertainty("BACKEND_ERROR", &failure.to_string(), recovery),
        ExampleError::Api(failure) => {
            error::source_transport(failure, "GitHits returned an invalid example response.")
        }
    }
}

fn example_problem(problem: &PublicProblem, recovery: Option<&str>) -> ToolError {
    match (problem.status, problem.code.as_str()) {
        (401, "REAUTH_REQUIRED") => ToolError {
            details: Some(
                json!({"action":"Sign in again in the GitHits app, then retry your request."}),
            ),
            ..ToolError::new(
                "REAUTH_REQUIRED",
                "Please sign in again to continue.",
                false,
            )
        },
        (401, _) => error::source_auth(
            "GitHits could not accept the authentication token.",
            "server",
        ),
        (403, "TERMS_ACCEPTANCE_REQUIRED") => error::source_terms(problem, false),
        (403, _) => ToolError::new("ACCESS_DENIED", "Access denied.", false),
        (429, _) => ToolError::rate_limited("Request rate limited.", problem.retry_after_seconds),
        (504, _) => uncertainty("TIMEOUT", "The request timed out.", recovery),
        (500..=599, _) => uncertainty("BACKEND_ERROR", &problem.detail, recovery),
        (400, _) => ToolError {
            details: Some(json!({"apiCode":problem.code})),
            ..ToolError::argument(&problem.detail)
        },
        _ => ToolError::new("BACKEND_ERROR", &problem.detail, false),
    }
}

fn uncertainty(code: &'static str, message: &str, recovery: Option<&str>) -> ToolError {
    let mut message =
        format!("Failed to get example: {message} A result may already have been saved.");
    if let Some(recovery) = recovery {
        message.push(' ');
        message.push_str(recovery);
    }
    ToolError::new(code, message, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use githits_api::ExampleSearchStatus;

    #[tokio::test]
    async fn blank_arguments_never_reach_an_injected_example_api() {
        struct NoCalls;
        impl ExampleApi for NoCalls {
            async fn generate_example(
                &self,
                _: &ExampleRequest,
            ) -> Result<ExampleResponse, ExampleError> {
                panic!("unexpected paid submission")
            }
        }
        for args in [
            json!({"query":"\u{feff}"}),
            json!({"query":"ok","language":"\u{85} "}),
        ] {
            let input: ExampleInput = serde_json::from_value(args).unwrap();
            let error = input.run(&NoCalls).await.err().unwrap();
            assert_eq!(error.code, "INVALID_ARGUMENT");
            assert!(!error.retryable);
        }
    }

    fn public_problem(status: u16, code: &str, retry_after_seconds: Option<u64>) -> ExampleError {
        let mut problem: PublicProblem = serde_json::from_value(json!({
            "code":code,
            "detail":"The example request failed.",
        }))
        .unwrap();
        problem.status = status;
        problem.retry_after_seconds = retry_after_seconds;
        ExampleError::Problem(Box::new(problem))
    }

    #[test]
    fn connection_failure_before_submission_allows_retry_without_saved_result_guidance() {
        let error = example_error(ApiError::Connect.into(), Some("Check Agent sessions."));
        assert_eq!(error.code, "NETWORK");
        assert!(error.retryable);
        assert_eq!(error.message, ApiError::Connect.to_string());
    }

    #[test]
    fn only_the_local_example_deadline_has_a_duration() {
        let local = example_error(
            ApiError::RequestDeadline(std::time::Duration::from_secs(245)).into(),
            None,
        );
        let gateway = example_error(public_problem(504, "TIMEOUT", None), None);
        assert_eq!(local.code, "TIMEOUT");
        assert!(!local.retryable);
        assert_eq!(local.message, gateway.message);
        assert_eq!(local.details, Some(json!({"timeoutMs":245000})));
        assert!(gateway.details.is_none());
    }

    #[test]
    fn uncertain_generation_failures_include_host_recovery_without_recommending_retry() {
        let recovery = "Find this request in the host's session history.";
        for (failure, code) in [
            (ApiError::Network.into(), "NETWORK"),
            (ApiError::Timeout.into(), "TIMEOUT"),
            (ApiError::MalformedResponse.into(), "PROTOCOL_ERROR"),
            (
                ApiError::UpstreamFailure { retryable: true }.into(),
                "BACKEND_ERROR",
            ),
            (
                public_problem(503, "UPSTREAM_UNAVAILABLE", None),
                "BACKEND_ERROR",
            ),
            (public_problem(504, "TIMEOUT", None), "TIMEOUT"),
        ] {
            let error = example_error(failure, Some(recovery));
            assert_eq!(error.code, code);
            assert!(!error.retryable);
            assert!(
                error
                    .message
                    .contains("A result may already have been saved.")
            );
            assert!(error.message.ends_with(recovery));
        }
    }

    #[test]
    fn preserves_public_validation_quota_and_provider_recovery() {
        for (problem, code, retryable, details) in [
            (
                public_problem(400, "VALIDATION_ERROR", None),
                "INVALID_ARGUMENT",
                false,
                json!({"apiCode":"VALIDATION_ERROR"}),
            ),
            (
                public_problem(429, "RATE_LIMITED", Some(12)),
                "RATE_LIMITED",
                true,
                json!({"status":429,"retryAfterSeconds":12}),
            ),
            (
                public_problem(401, "REAUTH_REQUIRED", None),
                "REAUTH_REQUIRED",
                false,
                json!({"action":"Sign in again in the GitHits app, then retry your request."}),
            ),
        ] {
            let error = example_error(problem, Some("Host recovery for uncertain failures."));
            assert_eq!(error.code, code);
            assert_eq!(error.retryable, retryable);
            assert_eq!(error.details, Some(details));
            assert!(!error.message.contains("Host recovery"));
        }
    }

    #[test]
    fn a_definite_backend_rejection_keeps_its_original_message() {
        let error = example_error(
            public_problem(404, "NOT_FOUND", None),
            Some("Host recovery for uncertain failures."),
        );
        assert_eq!(error.code, "BACKEND_ERROR");
        assert_eq!(error.message, "The example request failed.");
    }

    #[test]
    fn descriptor_guards_the_generation_contract() {
        crate::catalog::assert_input_contract(
            "get_example",
            json!({
                "type":"object",
                "properties":{
                    "query":{"type":"string","minLength":1},
                    "language":{"type":"string","minLength":1},
                    "license_mode":{"type":"string","enum":["strict","yolo","custom"]},
                    "format":{"type":"string","enum":["text","json"],"default":"text"},
                },
                "required":["query"],
            }),
        );
        let descriptor = crate::tool_definition("get_example").unwrap();
        let sentence = "Find code examples from projects across open source.";
        assert_eq!(
            descriptor.description.split_once(". ").unwrap().0,
            &sentence[..sentence.len() - 1]
        );
        assert!(
            descriptor
                .description
                .chars()
                .take(80)
                .collect::<String>()
                .starts_with(sentence)
        );
        assert!(!descriptor.annotations.read_only);
        assert!(!descriptor.annotations.idempotent);
    }

    #[test]
    fn rendered_markdown_keeps_source_layout_and_uses_the_authoritative_identity() {
        let markdown = "  [Earlier link](https://example.test/solutions/incorrect)\r\n\tvalue\u{1b}[31m!\r\u{feff}";
        let id = "01900000-0000-7000-8000-000000000012";
        let output = ExampleOutcome(ExampleResponse {
            result: markdown.into(),
            solution_id: id.into(),
            search_status: ExampleSearchStatus::Degraded,
        });
        assert_eq!(
            output.cli_text(),
            "  [Earlier link](https://example.test/solutions/incorrect)\n\tvalue!\n\u{feff}"
        );
        assert_eq!(
            output.mcp_text(),
            format!(
                "{}\n\nsolution_id: {id}",
                markdown.trim_end_matches(['\r', '\u{feff}'])
            )
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&output.json()).unwrap(),
            json!({"result":markdown,"solution_id":id})
        );
    }
}
