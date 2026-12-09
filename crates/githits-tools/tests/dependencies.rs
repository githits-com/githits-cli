use githits_tools::{
    ApiError, DependencyApi, DependencyGroup, DependencyInput, DependencyLifecycle,
    DependencyReport, DependencyRequest, DependencySyntax, DependencyTextOptions, tool_definition,
};
use serde_json::{Value, json};

struct Source {
    groups: Vec<DependencyGroup>,
    lifecycles: Vec<DependencyLifecycle>,
    depth: Option<u8>,
    result: Value,
}

impl DependencyApi for Source {
    async fn package_dependencies(
        &self,
        request: DependencyRequest<'_>,
    ) -> Result<DependencyReport, ApiError> {
        assert_eq!(
            (request.registry, request.name, request.version),
            ("npm", "@fixture/example", Some("1.2"))
        );
        assert_eq!(request.groups, self.groups);
        assert_eq!(request.lifecycles, self.lifecycles);
        assert_eq!(request.max_depth, self.depth);
        Ok(serde_json::from_value(self.result.clone()).unwrap())
    }
}

fn input(extra: Value) -> DependencyInput {
    let mut args = json!({"target":"npm:@fixture/example@1.2","format":"json"});
    for (name, value) in extra.as_object().unwrap() {
        args[name] = value.clone();
    }
    serde_json::from_value(args).unwrap()
}

fn minimal() -> Value {
    json!({
        "package":{"registry":"npm","name":"@fixture/example","version":"1.2.3"},
        "analysis":{"lifecycle":["runtime"],"max_depth":null,"traversal":"none"},
        "dependencies":{"direct":{"count":1,"items":[
            {"name":"fixture-child","constraint":"^2.0.0","version":"2.0.0"}
        ]}}
    })
}

#[tokio::test]
async fn requests_direct_only_for_compact_json() {
    for (args, expected_filter) in [
        (json!({}), None),
        (
            json!({"lifecycle":" runtime, RUNTIME "}),
            Some(json!({"lifecycles":["runtime"]})),
        ),
    ] {
        let api = Source {
            groups: vec![DependencyGroup::Direct],
            lifecycles: vec![],
            depth: None,
            result: minimal(),
        };
        let report = input(args)
            .prepare(DependencySyntax::Cli)
            .unwrap()
            .run(&api)
            .await
            .unwrap()
            .json();
        assert_eq!(report["requestedVersion"], "1.2");
        assert_eq!(
            report["runtime"],
            json!({
                "count":1,"items":[{"name":"fixture-child","constraint":"^2.0.0","version":"2.0.0"}]
            })
        );
        assert_eq!(report.get("filter"), expected_filter.as_ref());
        assert!(report.get("groups").is_none());
        assert!(report.get("transitive").is_none());
    }
}

#[tokio::test]
async fn selects_text_groups_and_issue_analysis_independently() {
    for (args, groups, lifecycles, syntax) in [
        (
            json!({"format":"text"}),
            vec![DependencyGroup::Direct, DependencyGroup::Groups],
            vec![DependencyLifecycle::All],
            DependencySyntax::Cli,
        ),
        (
            json!({"include_issues":true,"include_importers":true}),
            vec![DependencyGroup::Direct, DependencyGroup::Issues],
            vec![],
            DependencySyntax::Cli,
        ),
        (
            json!({"include_importers":true}),
            vec![DependencyGroup::Direct, DependencyGroup::Transitive],
            vec![],
            DependencySyntax::Mcp,
        ),
    ] {
        let api = Source {
            groups,
            lifecycles,
            depth: None,
            result: minimal(),
        };
        input(args)
            .prepare(syntax)
            .unwrap()
            .run(&api)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn echoes_runtime_without_exposing_it_in_a_concrete_group_filter() {
    let mut result = minimal();
    result["dependencies"]["groups"] = json!({
        "items":[
            {"name":"runtime","lifecycle":"runtime","condition_type":"always","selection_mode":"required","dependencies":[]},
            {"name":"development","lifecycle":"development","condition_type":"always","selection_mode":"required","dependencies":[]}
        ]
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Groups],
        lifecycles: vec![DependencyLifecycle::Development],
        depth: None,
        result,
    };
    let report = input(json!({"lifecycle":"runtime,development"}))
        .prepare(DependencySyntax::Cli)
        .unwrap()
        .run(&api)
        .await
        .unwrap()
        .json();
    assert_eq!(report["runtime"]["count"], 1);
    assert_eq!(
        report["filter"]["lifecycles"],
        json!(["runtime", "development"])
    );
    assert_eq!(report["groups"]["items"].as_array().unwrap().len(), 1);
    assert_eq!(report["groups"]["items"][0]["lifecycle"], "development");
}

#[tokio::test]
async fn renders_the_same_runtime_evidence_with_surface_specific_group_hints() {
    let mut result = minimal();
    result["dependencies"]["groups"] = json!({
        "items":[{"name":"peer","lifecycle":"peer","condition_type":"always","selection_mode":"required","dependencies":[]}]
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Groups],
        lifecycles: vec![DependencyLifecycle::All],
        depth: None,
        result,
    };
    for (syntax, hint) in [
        (DependencySyntax::Cli, "use --lifecycle all."),
        (DependencySyntax::Mcp, "pass lifecycle=\"all\"."),
    ] {
        let output = input(json!({"format":"text"}))
            .prepare(syntax)
            .unwrap()
            .run(&api)
            .await
            .unwrap()
            .text(DependencyTextOptions {
                syntax,
                verbose: false,
                width: 80,
                color: false,
            });
        assert!(output.contains("1 direct runtime dependency\n"));
        assert!(output.contains(&format!("Hidden groups: peer - {hint}")));
        assert!(output.contains("\n\nRuntime dependencies:\n\n  fixture-child@2.0.0"));
    }
}

#[tokio::test]
async fn projects_issues_and_graph_without_inventing_ambiguous_origins() {
    let mut report = minimal();
    report["dependencies"]["groups"] = json!({
        "primary_group":"runtime","environment_markers":[{"kind":"platform","value":"linux"}],
        "items":[
            {"name":"extra","lifecycle":"optional","condition_type":"feature","selection_mode":"optional","dependencies":[]},
            {"name":"runtime","lifecycle":"runtime","condition_type":"always","selection_mode":"required","dependencies":[]},
            {"name":"peer","lifecycle":"peer","condition_type":"always","selection_mode":"required","dependencies":[]}
        ]
    });
    let package = report["package"].clone();
    let child = json!({"registry":"npm","name":"fixture-child","version":"2.0.0"});
    let edge =
        json!({"from_index":0,"to_index":3,"constraint":"^2.0.0","dependency_type":"runtime"});
    report["dependencies"]["transitive"] = json!({
        "total_edges": 2, "unique_packages_count": 2, "conflicts": [], "cycles": [],
        "graph":{
            "format_version":4,
            "nodes":[
                package,
                {"registry":"npm","name":"@fixture/example","version":"2.0.0"},
                {"registry":"swift","name":"@fixture/example","version":"1.2.3"},
                child
            ],
            "edges":[edge,edge,{"from_index":null,"to_index":2}]
        }
    });
    report["dependencies"]["issues"] = json!({
        "total_count": 2, "deprecated_count":0, "outdated_count":1,"duplicate_count":0,"conflict_count":1,
        "deprecated":[],"duplicates":[],
        "outdated":[{
            "registry":"npm","name":"fixture-child","versions":[{"version":"2.0.0","severity":"major"}],
            "latest_version":"3.0.0","severity":"major"
        }],
        "conflicts":[{
            "registry":null,"name":"fixture-child","versions":["2.0.0","3.0.0"],"required_versions":["^3","^2"],
            "requirements":[{"importer":null,"target":child,"constraint":"^2","dependency_type":"runtime"}]
        }]
    });
    let api = Source {
        groups: vec![
            DependencyGroup::Direct,
            DependencyGroup::Groups,
            DependencyGroup::Transitive,
            DependencyGroup::Issues,
        ],
        lifecycles: vec![DependencyLifecycle::Peer, DependencyLifecycle::Optional],
        depth: Some(2),
        result: report,
    };
    let report = input(json!({
        "lifecycle": ["optional, Peer", " peer "], "include_importers":true, "include_issues":true, "max_depth":2.0
    }))
    .prepare(DependencySyntax::Mcp).unwrap().run(&api).await.unwrap().json();
    assert_eq!(report["filter"]["lifecycles"], json!(["peer", "optional"]));
    assert!(report["groups"].get("primaryGroup").is_none());
    assert_eq!(report["groups"]["items"][0]["name"], "peer");
    assert_eq!(report["groups"]["items"][1]["name"], "extra");
    assert_eq!(
        report["groups"]["environmentMarkers"],
        json!([{"type":"platform","value":"linux"}])
    );
    assert_eq!(
        report["transitive"]["packages"],
        json!([
            {"name":"@fixture/example","version":"1.2.3"},
            {"name":"fixture-child","version":"2.0.0","registry":"npm","importers":[
                {"registry":"npm","name":"@fixture/example","version":"1.2.3","constraint":"^2.0.0"}
            ]}
        ])
    );
    assert_eq!(
        report["issues"]["scope"],
        json!({"mode":"depth_limited","maxDepth":2})
    );
    assert_eq!(
        report["issues"]["outdated"]["items"][0]["severity"],
        "MAJOR"
    );
    assert!(
        report["issues"]["conflicts"]["items"][0]["requirements"][0]
            .get("importer")
            .is_none()
    );
}

#[tokio::test]
async fn recovers_only_from_typed_version_suggestions() {
    struct Missing(Vec<String>);
    impl DependencyApi for Missing {
        async fn package_dependencies(
            &self,
            _: DependencyRequest<'_>,
        ) -> Result<DependencyReport, ApiError> {
            Err(ApiError::VersionNotFound {
                available_versions: self.0.clone(),
                detail: Some("Did you mean 3.0.0?".into()),
            })
        }
    }

    for (versions, retry) in [(vec![], false), (vec!["3.0.0".to_owned()], true)] {
        let query = input(json!({})).prepare(DependencySyntax::Cli).unwrap();
        let Err(error) = query.run(&Missing(versions)).await else {
            panic!("expected a version error");
        };
        assert_eq!(error.code, "VERSION_NOT_FOUND");
        assert_eq!(error.message, "Did you mean 3.0.0?");
        let error = error.with_version_retry(|target| format!("Try: githits pkg deps {target}"));
        let text = error.text(80, None);
        if retry {
            assert_eq!(
                text,
                "Version not found: npm:@fixture/example@1.2.\n\nTry: githits pkg deps npm:@fixture/example@3.0.0"
            );
        } else {
            assert_eq!(text, "Did you mean 3.0.0?");
        }
        let details = error.details.unwrap();
        assert_eq!(details.get("availablePackageVersions").is_some(), retry);
        assert_eq!(
            details.get("action").and_then(Value::as_str),
            retry.then_some("Try: githits pkg deps npm:@fixture/example@3.0.0")
        );
    }
}

#[tokio::test]
async fn rejects_graph_edges_outside_the_node_array() {
    let mut result = minimal();
    result["dependencies"]["transitive"] = json!({
        "total_edges":1,"unique_packages_count":1,"conflicts":[],
        "graph":{"format_version":4,"nodes":[],"edges":[{"to_index":0}]}
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Transitive],
        lifecycles: vec![],
        depth: Some(1),
        result,
    };
    let query = input(json!({"max_depth": 1}))
        .prepare(DependencySyntax::Mcp)
        .unwrap();
    let Err(error) = query.run(&api).await else {
        panic!("expected a malformed graph error");
    };
    assert_eq!(error.code, "PROTOCOL_ERROR");
}

#[test]
fn rejects_bad_depth_and_lifecycle_or_release_syntax() {
    for (args, expected) in [
        (
            json!({"max_depth":11}),
            "Transitive depth must be an integer between 1 and 10. Got 11.",
        ),
        (
            json!({"max_depth":1.5}),
            "Transitive depth must be an integer between 1 and 10. Got 1.5.",
        ),
        (
            json!({"lifecycle":"runtime, all"}),
            "lifecycle=all cannot be combined with other lifecycle values.",
        ),
        (
            json!({"lifecycle":["runtime","test"]}),
            "Unknown lifecycle 'test'.",
        ),
        (
            json!({"target":"npm:fixture@v1.0.0"}),
            "Invalid version 'v1.0.0': it looks like a git tag.",
        ),
    ] {
        let Some(error) = input(args).prepare(DependencySyntax::Mcp).err() else {
            panic!("expected invalid dependency arguments");
        };
        assert_eq!(error.code, "INVALID_ARGUMENT");
        assert!(error.message.starts_with(expected));
    }
}

#[test]
fn descriptor_first_sentence_fits_the_discovery_prefix() {
    let descriptor = tool_definition("pkg_deps").unwrap();
    let expected = "Inspect what a package depends on, directly or transitively.";
    let (first, _) = descriptor.description.split_once(". ").unwrap();
    assert_eq!(format!("{first}."), expected);
    assert!(
        descriptor
            .description
            .chars()
            .take(80)
            .collect::<String>()
            .starts_with(expected)
    );
}
