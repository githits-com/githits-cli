use githits_tools::{
    CodeDiffApi, CodeDiffError, CodeDiffFields, CodeDiffMcpInput, CodeDiffOptions, CodeDiffQuery,
    CodeDiffRequest, CodeDiffResponse, CodeDiffSide, CodeDiffView, ToolError, code_diff_retry,
    format_code_diff_error, tool_definition,
};
use serde_json::{Value, json};
use std::sync::Mutex;

#[test]
fn missing_version_shows_each_choice_once_without_losing_retry_or_json_refs() {
    let commit = "a".repeat(40);
    let mut error = ToolError {
        details: Some(json!({
            "side":"to", "action":"Retry code_diff with to=\"2.0.0\".",
            "availableVersions":[{"version":"2.0.0","ref":commit},{"version":"1.0.0","ref":"v1"}]
        })),
        ..ToolError::new(
            "VERSION_NOT_FOUND",
            "Missing. Indexed alternatives: 2.0.0, 1.0.0. Choose one.",
            false,
        )
    };
    for cli in [false, true] {
        let text = format_code_diff_error(&error, cli, 80);
        assert_eq!(text.matches("2.0.0, 1.0.0").count(), 1);
        assert!(!text.contains("Available versions/refs"));
        assert!(text.contains("Comparison side: to"));
        assert!(text.contains("Retry code_diff"));
    }
    assert_eq!(
        error.details.as_ref().unwrap()["availableVersions"][0]["ref"],
        commit
    );
    for message in ["Missing.", "Indexed alternatives: 2.0.0, 1.0.01."] {
        error.message = message.into();
        let text = format_code_diff_error(&error, false, 80);
        assert!(text.contains("Available versions/refs: 2.0.0, 1.0.0"));
        assert!(!text.contains(&commit));
    }
    error.details.as_mut().unwrap()["availableVersions"][1] = json!({"ref":"main"});
    assert!(
        format_code_diff_error(&error, true, 80).contains("Available versions/refs: 2.0.0, main")
    );
}

#[test]
fn keep_a_ref_only_choice_when_retry_uses_a_published_version() {
    let error = ToolError {
        details: Some(json!({
            "side":"to", "action":"Retry code_diff with to=\"2.0.0\".",
            "availableVersions":[{"ref":"main"}],
            "publishedVersions":["2.0.0","1.0.0"]
        })),
        ..ToolError::new("VERSION_NOT_FOUND", "Missing.", false)
    };
    let text = format_code_diff_error(&error, false, 80);
    assert!(text.contains("Available versions/refs: main"));
    assert!(text.ends_with("Retry code_diff with to=\"2.0.0\"."));
}

#[test]
fn code_diff_error_text_preserves_lookup_and_rate_limit_recovery() {
    let lookup = ToolError {
        details: Some(json!({
            "side":"to",
            "publishedVersions":["2.0.0","2.1.0"],
            "action":"Retry code_diff with to=\"2.0.0\"."
        })),
        ..ToolError::new(
            "VERSION_NOT_FOUND",
            "The requested release is unavailable.",
            false,
        )
    };
    assert_eq!(
        format_code_diff_error(&lookup, false, 80),
        "The requested release is unavailable.\nPublished versions: 2.0.0, 2.1.0\nComparison side: to\n\nRetry code_diff with to=\"2.0.0\"."
    );

    let rate_limit = ToolError {
        details: Some(json!({"retryAfterMs":1200,"side":"from","stage":"resolution"})),
        ..ToolError::new(
            "RATE_LIMITED",
            "Rate limited; retry after the limit resets.",
            true,
        )
    };
    assert_eq!(
        format_code_diff_error(&rate_limit, true, 80),
        "Rate limited. Try again in 2 seconds.\n  side: from\n  stage: resolution"
    );
    assert_eq!(
        format_code_diff_error(&rate_limit, false, 80),
        "Rate limited. Try again in 2 seconds.\nComparison side: from"
    );
}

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
        if matches!(request.target, githits_api::CodeDiffTarget::Package { .. }) {
            assert!(request.resolution_details);
        }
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

#[tokio::test]
async fn pub_diff_preserves_the_registry_on_both_hosts() {
    let mut response = evidence();
    response["package"]["registry"] = json!("pub");
    response["package"]["name"] = json!("collection");
    let source = Source::new(response);
    for query in [
        CodeDiffQuery::prepare_cli(
            Some("pub:collection"),
            None,
            "1..2",
            CodeDiffOptions::default(),
        )
        .unwrap(),
        mcp(json!({"target":"pub:collection","from":"1","to":"2"}))
            .prepare()
            .unwrap(),
    ] {
        let result = query.run(&source).await.unwrap().json();
        assert_eq!(result["target"]["registry"], "pub");
    }
    for (_, request) in source.requests.lock().unwrap().iter() {
        assert_eq!(request["registry"], "pub");
        assert_eq!(request["name"], "collection");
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
            Some("launchpad:launchpad"),
            None,
            "1..2",
            "supports GitHub, GitLab, and Codeberg",
        ),
        (
            None,
            Some("https://git.kernel.org/pub/scm/git/git.git"),
            "HEAD..HEAD",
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
fn kernel_org_provider_limit_precedes_ref_corrections() {
    for suffix in ["@main", "#v2.48.0"] {
        let target = format!("https://git.kernel.org/pub/scm/git/git.git{suffix}");
        let cli =
            CodeDiffQuery::prepare_cli(None, Some(&target), "1..2", CodeDiffOptions::default());
        let tool = mcp(json!({"target":target,"from":"1","to":"2"})).prepare();
        for result in [cli, tool] {
            let error = result.err().unwrap();
            assert_eq!(
                error.message,
                "The public code diff API supports GitHub, GitLab, and Codeberg repository targets."
            );
        }
    }
}

#[test]
fn invalid_target_guidance_lists_only_public_admissions() {
    let error =
        CodeDiffQuery::prepare_cli(Some("invalid"), None, "1..2", CodeDiffOptions::default())
            .err()
            .unwrap();
    assert!(error.message.contains("github:expressjs/express"));
    assert!(!error.message.contains("launchpad"));
    assert!(error.message.contains(", pub"));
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

#[tokio::test]
async fn only_explicit_bounds_authorize_bounded_patch_output() {
    use githits_tools::CodeDiffTerminalOptions;
    let mut result = evidence();
    result["files"][1]["path_encoding"] = json!("utf8");
    result["files"][1]["content_safety"] = json!({"filtered":false,"modifications":[]});
    let source = Source::new(result.clone());
    let render = |files, bytes| {
        CodeDiffQuery::prepare_cli(
            Some("npm:@fixture/example"),
            None,
            "1..2",
            CodeDiffOptions {
                max_files: files,
                max_patch_bytes: bytes,
                ..CodeDiffOptions::default()
            },
        )
        .unwrap()
    };
    for (files, bytes) in [(None, None), (Some(2), None), (None, Some(1024))] {
        let output = render(files, bytes)
            .run(&source)
            .await
            .unwrap()
            .terminal(CodeDiffTerminalOptions::default());
        assert!(output.patch_suppressed);
        assert!(output.stdout.is_empty());
        assert!(output.stderr.contains("Patch output was suppressed"));
    }
    let output = render(Some(2), Some(1024))
        .run(&source)
        .await
        .unwrap()
        .terminal(CodeDiffTerminalOptions::default());
    assert!(!output.patch_suppressed);
    assert!(output.stdout.starts_with("--- /dev/null\n+++ "));
    assert!(output.stdout.ends_with(" (total_patch_bytes)\n"));
    assert!(
        output
            .stderr
            .contains("More matching files exist than the 2 returned")
    );

    for (field, replacement) in [
        ("path_encoding", json!("byte_escaped")),
        ("content_status", json!("binary")),
        (
            "content_safety",
            json!({"filtered":true,"modifications":["invisible_controls_stripped"]}),
        ),
        ("content_omission_reason", json!("other_bound")),
    ] {
        let mut unsafe_result = result.clone();
        unsafe_result["files"][1][field] = replacement;
        let output = render(Some(2), Some(1024))
            .run(&Source::new(unsafe_result))
            .await
            .unwrap()
            .terminal(CodeDiffTerminalOptions::default());
        assert!(output.patch_suppressed, "{field}");
        assert!(output.stdout.is_empty(), "{field}");
    }
}

#[tokio::test]
async fn mcp_bounds_patch_previews_and_clearly_reports_omitted_rows() {
    let mut result = evidence();
    let file = result["files"][0].clone();
    let mut files = vec![file; 21];
    files[0]["patch"] = json!(format!("--- a/file\n+++ b/file\n+{}", "界".repeat(150)));
    for (index, file) in files.iter_mut().enumerate().skip(1) {
        file["path"] = json!(format!("lib/row-{index:02}.rs"));
    }
    result["files"] = json!(files);
    let output = mcp(json!({"target":"npm:@fixture/example","from":"1","to":"2","view":"patch"}))
        .prepare()
        .unwrap()
        .run(&Source::new(result))
        .await
        .unwrap()
        .mcp_text();
    assert!(output.contains("patch preview (truncated): --- /dev/null"));
    assert!(output.contains("1 additional file(s) omitted from compact text"));
    assert!(output.contains("1 preview truncated"));
    assert!(output.contains("JSON cannot recover backend-omitted content"));
    assert!(!output.contains("row-20.rs"));
    let preview = output
        .lines()
        .find(|line| line.starts_with("      +界"))
        .unwrap();
    assert!(preview.len() <= 326);
}

#[test]
fn retry_replaces_only_the_failed_range_side_and_preserves_flags_and_glob() {
    let original = [
        "code",
        "diff",
        "--repo-url",
        "https://github.com/fixture/example",
        "missing..v2",
        "--stat",
        "--max-files=2",
        "--",
        "lib/a..b\nfile",
    ]
    .map(str::to_owned);
    let retry = githits_tools::CodeDiffRetry {
        side: CodeDiffSide::From,
        replacement: "v1",
    };
    assert_eq!(
        retry.cli_action(&original, "missing..v2").as_deref(),
        Some(
            r"Try: githits code diff --repo-url https://github.com/fixture/example v1..v2 --stat --max-files=2 -- $'lib/a..b\x0afile'"
        )
    );
}

#[tokio::test]
async fn failed_diff_retains_only_a_complete_pair_of_resolved_commits() {
    let mut fixture: Value = serde_json::from_str(include_str!(
        "../../githits-api/tests/fixtures/code-diff-selected.json"
    ))
    .unwrap();
    let mut problem = json!({"code":"RAW_DIFF_UNAVAILABLE","status":422,"detail":"Cannot compare these revisions.",
        "package":fixture["package"],"from_resolution":fixture["from_resolution"],"to_resolution":fixture["to_resolution"]});
    for complete in [true, false] {
        if !complete {
            problem.as_object_mut().unwrap().remove("to_resolution");
        }
        let mut source = Source::new(problem.clone());
        source.failure = true;
        let error = mcp(json!({"target":"npm:express","from":"4.21.2","to":"5.0.0"}))
            .prepare()
            .unwrap()
            .run(&source)
            .await
            .err()
            .unwrap();
        assert_eq!(error.code, "RAW_DIFF_UNAVAILABLE");
        let pair = error
            .details
            .as_ref()
            .and_then(|d| d.get("codeDiffResolution"));
        assert_eq!(pair.is_some(), complete);
        if let Some(pair) = pair {
            assert_eq!(pair["package"]["registry"], "NPM");
            assert_eq!(pair["from"]["refKind"], "TAG");
            assert_eq!(
                pair["from"]["commitSha"],
                fixture["from_resolution"]["commit_sha"]
            );
            assert_eq!(
                pair["to"]["commitSha"],
                fixture["to_resolution"]["commit_sha"]
            );
        }
        for cli in [true, false] {
            assert_eq!(
                format_code_diff_error(&error, cli, 140).contains("Compared commits:"),
                complete
            );
        }
    }
    fixture["from_resolution"]["release_correspondence"] = json!("tag_inferred");
    let source = Source::new(fixture);
    let result = mcp(json!({"target":"npm:express","from":"4.21.2","to":"5.0.0"}))
        .prepare()
        .unwrap()
        .run(&source)
        .await
        .unwrap();
    assert_eq!(
        result.json()["from"]["releaseCorrespondence"],
        "tag_inferred"
    );
    assert_eq!(
        result.json()["to"].get("releaseCorrespondence"),
        Some(&Value::Null)
    );
    let terminal = result.terminal(Default::default());
    assert!(!terminal.stdout.contains("From source:"));
    for text in [terminal.stderr, result.mcp_text()] {
        assert!(
            text.contains("From source: github:expressjs/express@refs/tags/4.21.2"),
            "{text}"
        );
        assert!(!text.contains("To source:"));
    }
}

#[tokio::test]
async fn repository_text_omits_release_evidence_while_json_requests_it() {
    struct Selection(bool);
    impl CodeDiffApi for Selection {
        async fn code_diff(
            &self,
            request: &CodeDiffRequest<'_>,
        ) -> Result<CodeDiffResponse, CodeDiffError> {
            assert_eq!(request.resolution_details, self.0);
            Ok(serde_json::from_value(evidence()).unwrap())
        }
    }
    use githits_tools::Format;
    for format in [Format::Json, Format::Text] {
        mcp(json!({"target":"github:owner/project","from":"main","to":"next"}))
            .prepare()
            .unwrap()
            .run_for(&Selection(format == Format::Json), format)
            .await
            .unwrap();
    }
}
