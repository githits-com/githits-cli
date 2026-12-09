use githits_tools::{
    CodeDiffApi, CodeDiffError, CodeDiffFields, CodeDiffMcpInput, CodeDiffOptions, CodeDiffQuery,
    CodeDiffRequest, CodeDiffResponse, CodeDiffSide, CodeDiffView, code_diff_retry,
    tool_definition,
};
use serde_json::{Value, json};
use std::sync::Mutex;

struct Source {
    result: Value,
    failure: bool,
    requests: Mutex<Vec<(CodeDiffFields, Value)>>,
}

impl Source {
    fn new(result: Value) -> Self {
        Self {
            result,
            failure: false,
            requests: Mutex::default(),
        }
    }
}

impl CodeDiffApi for Source {
    async fn code_diff(
        &self,
        request: &CodeDiffRequest<'_>,
    ) -> Result<CodeDiffResponse, CodeDiffError> {
        self.requests
            .lock()
            .unwrap()
            .push((request.fields, serde_json::to_value(request).unwrap()));
        if self.failure {
            return Err(CodeDiffError::Problem(
                serde_json::from_value(self.result.clone()).unwrap(),
            ));
        }
        Ok(serde_json::from_value(self.result.clone()).unwrap())
    }
}

fn evidence() -> Value {
    json!({
        "package":{"registry":"npm","name":"@fixture/example","repo_url":"https://github.com/fixture/example"},
        "from_resolution":{"requested":"1","ref":"refs/tags/1.1.0","ref_kind":"tag","commit_sha":"aa","version_source":"registry","resolved_version":"1.1.0"},
        "to_resolution":{"requested":"2","ref":"refs/tags/2.0.0","ref_kind":"tag","commit_sha":"bb","version_source":"registry","resolved_version":"2.0.0"},
        "summary":{"files_changed":3,"added":1,"deleted":1,"modified":1,"mode_changed":1,"type_changed":0,"inventory_complete":true,"unprojectable_files":0},
        "scope":{"status":"repository","path_glob":"lib/**"},
        "has_more_files":true,"content_coverage":"partial",
        "content_failure":{"code":"UPSTREAM_ERROR","retryable":true,"retry_after_ms":2500,"stage":"content"},
        "files":[
            {"path":"lib/example\t\\\".rs","path_encoding":"utf8","status":"added","content_status":"patch","mode_changed":false,"type_changed":false,"additions":1,"deletions":0,
             "patch":"--- a/file\n+++ b/file\n@@ -0,0 +1 @@\n+one\n","content_safety":{"filtered":false,"modifications":[]}},
            {"path":"lib/opaque\\377","path_encoding":"byte_escaped","status":"deleted","content_status":"omitted","mode_changed":true,"type_changed":false,"content_omission_reason":"total_patch_bytes",
             "content_safety":{"filtered":true,"modifications":["invisible_controls_stripped"]}}
        ]
    })
}

fn mcp(input: Value) -> CodeDiffMcpInput {
    serde_json::from_value(input).unwrap()
}

#[tokio::test]
async fn selects_each_default_and_emits_only_the_view_fields() {
    let source = Source::new(evidence());
    let cli = CodeDiffQuery::prepare_cli(
        Some("npm:@fixture/example"),
        None,
        " 1 .. 2 ",
        CodeDiffOptions {
            path_glob: Some("lib/**".into()),
            max_files: Some(2),
            max_patch_bytes: Some(4096),
            ..CodeDiffOptions::default()
        },
    )
    .unwrap()
    .run(&source)
    .await
    .unwrap()
    .json();
    let agent = mcp(json!({"target":"npm:@fixture/example","from":" 1 ","to":" 2 ","path_glob":"lib/**","max_files":2}))
        .prepare().unwrap().run(&source).await.unwrap().json();
    assert_eq!(
        *source.requests.lock().unwrap(),
        [
            (
                CodeDiffFields::Patch,
                json!({"registry":"npm","name":"@fixture/example","from_version":"1","to_version":"2","path_glob":"lib/**","max_files":2,"max_patch_bytes":4096})
            ),
            (
                CodeDiffFields::Inventory,
                json!({"registry":"npm","name":"@fixture/example","from_version":"1","to_version":"2","path_glob":"lib/**","max_files":2})
            ),
        ]
    );
    assert_eq!(cli["view"], "patch");
    assert_eq!(
        cli["target"],
        json!({"kind":"package","registry":"npm","name":"@fixture/example","repoUrl":"https://github.com/fixture/example"})
    );
    assert_eq!(
        cli["from"],
        json!({"requested":"1","ref":"refs/tags/1.1.0","refKind":"tag","commitSha":"aa","resolvedVersion":"1.1.0","versionSource":"registry"})
    );
    assert_eq!(
        cli["scope"],
        json!({"status":"repository", "pathGlob":"lib/**"})
    );
    assert_eq!(cli["contentCoverage"], "partial");
    assert_eq!(
        cli["contentFailure"],
        json!({"code":"UPSTREAM_ERROR","retryable":true,"retryAfterMs":2500,"stage":"content"})
    );
    assert_eq!(cli["hasMoreFiles"], true);
    assert_eq!(
        cli["files"][0]["patch"],
        "--- /dev/null\n+++ \"b/lib/example\\011\\\\\\\".rs\"\n@@ -0,0 +1 @@\n+one\n"
    );
    assert_eq!(cli["files"][0]["deletions"], 0);
    assert_eq!(
        cli["files"][1]["contentOmissionReason"],
        "total_patch_bytes"
    );
    assert_eq!(
        cli["files"][1]["contentSafety"]["modifications"],
        json!(["invisible_controls_stripped"])
    );
    assert!(cli["files"][1].get("additions").is_none());
    assert_eq!(agent["view"], "name-status");
    assert_eq!(
        agent["files"][1],
        json!({"path":"lib/opaque\\377","pathEncoding":"byte_escaped","status":"deleted"})
    );
}

#[tokio::test]
async fn canonicalizes_repository_target_and_preserves_stat_or_name_projection() {
    let mut result = evidence();
    result["package"] = Value::Null;
    for key in ["from_resolution", "to_resolution"] {
        result[key]["resolved_version"] = Value::Null;
        result[key]["version_source"] = Value::Null;
    }
    let source = Source::new(result);
    for (view, fields, row) in [
        (
            CodeDiffView::NameOnly,
            CodeDiffFields::Inventory,
            json!({"path":"lib/opaque\\377","pathEncoding":"byte_escaped"}),
        ),
        (
            CodeDiffView::Stat,
            CodeDiffFields::Stats,
            json!({"path":"lib/opaque\\377","pathEncoding":"byte_escaped","status":"deleted","modeChanged":true,"typeChanged":false,"contentStatus":"omitted"}),
        ),
    ] {
        let output = CodeDiffQuery::prepare_cli(
            None,
            Some("gitlab:fixture/nested/example"),
            "feature/one..next",
            CodeDiffOptions {
                view: Some(view),
                ..CodeDiffOptions::default()
            },
        )
        .unwrap()
        .run(&source)
        .await
        .unwrap()
        .json();
        assert_eq!(
            source.requests.lock().unwrap().pop().unwrap(),
            (
                fields,
                json!({"repo_url":"https://gitlab.com/fixture/nested/example","from_ref":"feature/one","to_ref":"next"})
            )
        );
        assert_eq!(
            output["target"],
            json!({"kind":"repository","repoUrl":"https://gitlab.com/fixture/nested/example"})
        );
        assert!(output["from"].get("resolvedVersion").is_none());
        assert!(output["to"].get("versionSource").is_none());
        assert_eq!(output["files"][1], row);
    }
}

#[tokio::test]
async fn preserves_recovery_facts_and_chooses_only_a_typed_alternative_on_the_failed_side() {
    for (problem, expected_code, expected_replacement) in [
        (
            json!({"code":"VERSION_NOT_FOUND","detail":"The package version does not exist.","side":"to","published_versions":["3.0.0"],"published_versions_truncated":true,"available_versions":[{"ref":"HEAD","version":null},{"ref":"v2.0.0","version":"2.0.0"}]}),
            "VERSION_NOT_FOUND",
            Some((CodeDiffSide::To, "2.0.0")),
        ),
        (
            json!({"code":"REF_NOT_FOUND","detail":"The ref does not exist.","side":"from","repo_url":"https://github.com/fixture/example","git_ref":"bad","available_refs":[],"suggested_refs":[{"ref":"feature/next","version":null}]}),
            "REF_NOT_FOUND",
            Some((CodeDiffSide::From, "feature/next")),
        ),
        (
            json!({"code":"AMBIGUOUS_REF","detail":"This ref is ambiguous.","side":"from","ref_kinds":["branch","tag"],"suggested_refs":[{"ref":"refs/heads/main","version":null}]}),
            "REF_NOT_FOUND",
            None,
        ),
        (
            json!({"code":"REPOSITORY_NOT_FOUND","detail":"The repository does not exist.","side":"from","repo_url":"https://github.com/fixture/example","git_ref":"bad"}),
            "NOT_FOUND",
            None,
        ),
        (
            json!({"code":"VERSION_NOT_FOUND","detail":"Use 2.0.0.","side":"to"}),
            "VERSION_NOT_FOUND",
            None,
        ),
        (
            json!({"code":"REF_NOT_FOUND","detail":"Check both refs.","available_refs":[{"ref":"main","version":null}]}),
            "REF_NOT_FOUND",
            None,
        ),
    ] {
        let source = Source {
            failure: true,
            ..Source::new(problem.clone())
        };
        let error = CodeDiffQuery::prepare_cli(
            Some("npm:example"),
            None,
            "1..2",
            CodeDiffOptions::default(),
        )
        .unwrap()
        .run(&source)
        .await
        .err()
        .unwrap();
        assert_eq!(error.code, expected_code);
        assert_eq!(error.message, problem["detail"]);
        assert_eq!(
            code_diff_retry(&error).map(|retry| (retry.side, retry.replacement)),
            expected_replacement
        );
        let details = error.details.unwrap();
        assert_eq!(details.get("side"), problem.get("side"));
        assert_eq!(details.get("repoUrl"), problem.get("repo_url"));
        assert_eq!(details.get("gitRef"), problem.get("git_ref"));
        assert_eq!(
            details.get("publishedVersions"),
            problem.get("published_versions")
        );
        if problem["available_versions"].is_array() {
            assert_eq!(details["availableVersions"][0], json!({"ref":"HEAD"}));
            assert_eq!(
                details["availableVersions"][1],
                json!({"ref":"v2.0.0","version":"2.0.0"})
            );
        }
        assert!(details.get("codeDiffResolution").is_none());
    }
}

#[test]
fn validates_cli_and_mcp_coordinates_before_a_request() {
    for (target, url, range, expected) in [
        (
            Some("npm:example@1"),
            None,
            "1..2",
            "put both versions in `<from>..<to>`",
        ),
        (
            Some("github:fixture/example@main"),
            None,
            "1..2",
            "put both refs in `<from>..<to>`",
        ),
        (
            None,
            Some("npm:example"),
            "1..2",
            "`--repo-url` must identify a repository target",
        ),
        (Some("npm:example"), None, "1...2", "not `...`"),
        (Some("npm:example"), None, "1..2..3", "exactly one"),
        (
            Some("npm:example"),
            None,
            " ..2",
            "endpoints must not be empty",
        ),
        (
            Some("pub:path"),
            None,
            "1..2",
            "does not support the pub registry",
        ),
        (
            Some("launchpad:launchpad"),
            None,
            "1..2",
            "supports GitHub, GitLab, and Codeberg",
        ),
        (
            None,
            Some("https://android.googlesource.com/platform/system/core"),
            "HEAD..HEAD",
            "supports GitHub, GitLab, and Codeberg",
        ),
    ] {
        let error = CodeDiffQuery::prepare_cli(target, url, range, CodeDiffOptions::default())
            .err()
            .unwrap();
        assert_eq!(error.code, "INVALID_ARGUMENT");
        assert!(error.message.contains(expected), "{error}");
    }
    for (input, message) in [
        (
            json!({"target":"npm:example","from":" ","to":"1"}),
            "Diff from endpoint must not be empty.",
        ),
        (
            json!({"target":"github:fixture/example#main","from":"1","to":"2"}),
            "legacy #ref syntax",
        ),
        (
            json!({"target":"npm:example","from":"1","to":"2","max_files":301}),
            "Maximum files must be an integer from 1 through 300.",
        ),
        (
            json!({"target":"npm:example","from":"1","to":"2","max_patch_bytes":1024}),
            "only when the view is patch",
        ),
    ] {
        let error = mcp(input).prepare().err().unwrap();
        assert!(error.message.contains(message), "{error}");
    }
}

#[test]
fn invalid_target_guidance_lists_only_public_admissions() {
    let error =
        CodeDiffQuery::prepare_cli(Some("invalid"), None, "1..2", CodeDiffOptions::default())
            .err()
            .unwrap();
    assert!(error.message.contains("github:expressjs/express"));
    assert!(!error.message.contains("launchpad") && !error.message.contains(", pub"));
}

#[test]
fn validates_the_bounded_glob_without_rewriting_valid_paths() {
    for (glob, phrase) in [
        ("", "must not be empty"),
        (":(glob)x", "Git pathspec magic"),
        ("x//y", "non-empty repository-relative components"),
        ("x/\\../y", "must not contain `.` or `..`"),
        ("x[a]", "unescaped brackets"),
        ("x\\/y", "one following non-slash character"),
        ("x**/y", "exact `**` component"),
    ] {
        let error = CodeDiffQuery::prepare_cli(
            Some("npm:example"),
            None,
            "1..2",
            CodeDiffOptions {
                path_glob: Some(glob.into()),
                ..CodeDiffOptions::default()
            },
        )
        .err()
        .unwrap();
        assert!(error.message.starts_with("`<path-glob>`"), "{error}");
        assert!(error.message.contains(phrase), "{error}");
    }
    for glob in [
        r"lib/**/literal\[name\].rs",
        r"src/\**.ts",
        "lib/名前.rs",
        "a/?",
    ] {
        assert!(
            CodeDiffQuery::prepare_cli(
                Some("npm:example"),
                None,
                "1..2",
                CodeDiffOptions {
                    path_glob: Some(glob.into()),
                    ..CodeDiffOptions::default()
                }
            )
            .is_ok(),
            "{glob}"
        );
    }
}

#[test]
fn uses_the_shared_diff_descriptor() {
    let descriptor = tool_definition("code_diff").unwrap();
    assert!(descriptor.description.starts_with("Compare"));
    assert_eq!(
        descriptor.input_schema["required"],
        json!(["target", "from", "to"])
    );
}
