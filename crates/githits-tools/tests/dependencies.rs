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
            (
                self.result["package"]["registry"].as_str().unwrap(),
                self.result["package"]["name"].as_str().unwrap(),
                Some("1.2"),
            )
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

async fn render(api: &Source, args: Value, options: DependencyTextOptions) -> String {
    input(args)
        .prepare(options.syntax)
        .unwrap()
        .run(api)
        .await
        .unwrap()
        .text(options)
}

#[tokio::test]
async fn maven_selects_registry_repository_only_for_json() {
    let repository =
        json!({"id":"maven:central","name":"Maven Central","url":"https://repo1.maven.org/maven2"});
    let mut result = minimal();
    result["package"] = json!({"registry":"maven","name":"junit:junit","version":"1.2","registry_repository":repository});
    for syntax in [DependencySyntax::Cli, DependencySyntax::Mcp] {
        let mut api = Source {
            groups: vec![DependencyGroup::Direct, DependencyGroup::RegistryRepository],
            lifecycles: vec![],
            depth: None,
            result: result.clone(),
        };
        let args = json!({"target":"maven:junit:junit@1.2"});
        let report = input(args.clone())
            .prepare(syntax)
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        assert_eq!(report.json()["registryRepository"], repository);
        api.groups = vec![DependencyGroup::Direct, DependencyGroup::Groups];
        api.lifecycles = vec![DependencyLifecycle::All];
        api.result["package"]
            .as_object_mut()
            .unwrap()
            .remove("registry_repository");
        let report = input(json!({"target":"maven:junit:junit@1.2","format":"text"}))
            .prepare(syntax)
            .unwrap()
            .run(&api)
            .await
            .unwrap();
        assert!(report.json().get("registryRepository").is_none());
    }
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
async fn renders_verbose_python_groups_with_markers_and_resolved_versions() {
    let mut result = minimal();
    result["package"] = json!({"registry":"pypi","name":"fixture","version":"1.2.3"});
    result["dependencies"]["direct"] = json!({"count":1,"items":[
        {"name":"httpx","constraint":">=1","version":"1.1.0"}
    ]});
    result["dependencies"]["groups"] = json!({
        "items":[
            {"name":"async","lifecycle":"optional","condition_type":"feature","condition_value":"async",
             "selection_mode":"optional","default_enabled":false,"dependencies":[{"name":"anyio","constraint":">=4"}]},
            {"name":"runtime","lifecycle":"runtime","condition_type":"always","selection_mode":"required",
             "dependencies":[{"name":"httpx","constraint":">=1"}]}
        ],
        "environment_markers":[{"kind":"python_version","value":">=3.12"}]
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Groups],
        lifecycles: vec![DependencyLifecycle::All],
        depth: None,
        result,
    };
    let text = render(
        &api,
        json!({"target":"pypi:fixture@1.2","format":"text","lifecycle":"all"}),
        DependencyTextOptions {
            syntax: DependencySyntax::Cli,
            verbose: true,
            width: 80,
            color: false,
        },
    )
    .await;
    assert_eq!(
        text,
        "fixture @ 1.2.3 | pypi
(requested 1.2)
1 direct runtime dependency

Dependency groups:

2 groups (1 runtime, 1 optional):

environmentMarkers (1):
  python_version: >=3.12

  runtime
    httpx@1.1.0  >=1

  async (optional, extra)
    selectionMode: optional
    defaultEnabled: false
    anyio  >=4
"
    );
}

#[tokio::test]
async fn renders_depth_limited_importers_conflicts_and_cycles() {
    let mut result = minimal();
    result["dependencies"]["transitive"] = json!({
        "total_edges":3,"unique_packages_count":2,
        "graph":{"format_version":4,"nodes":[
            result["package"],
            {"registry":"npm","name":"parent","version":"1.0.0"},
            {"registry":"npm","name":"shared","version":"2.0.0"}
        ],"edges":[
            {"from_index":1,"to_index":2,"constraint":"^2"},
            {"from_index":0,"to_index":2,"constraint":"^1"},
            {"from_index":0,"to_index":1,"constraint":"^1"}
        ]},
        "conflicts":[
            {"name":"界面","required_versions":["^2","^1"],"requirements":[]},
            {"name":"tiny","required_versions":["^3","^2"],"requirements":[]}
        ],
        "cycles":[{"circular_path":["parent","shared","parent"],"cycle_start":"parent","display_chain":"parent -> shared -> parent"}]
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Transitive],
        lifecycles: vec![],
        depth: Some(2),
        result,
    };
    let text = render(
        &api,
        json!({"max_depth":2,"include_importers":true,"format":"text","lifecycle":"runtime"}),
        DependencyTextOptions {
            syntax: DependencySyntax::Cli,
            verbose: true,
            width: 80,
            color: false,
        },
    )
    .await;
    // Both conflict names occupy four terminal columns.
    assert_eq!(text, "@fixture/example @ 1.2.3 | npm
(requested 1.2)
1 direct runtime dependency | 3 transitive edges | 2 unique packages (max depth 2) | 2 conflicts | 1 cycle

Transitive packages:

  parent@1.0.0
    - ^1 required by @fixture/example@1.2.3
  shared@2.0.0
    - ^1 required by @fixture/example@1.2.3
    - ^2 required by parent@1.0.0

Conflicts (2):
  tiny:   ^2, ^3
  界面:   ^1, ^2

Circular dependencies (1):
  parent -> shared -> parent
");
}

#[tokio::test]
async fn compact_issues_limit_sorted_rows_and_use_surface_recovery() {
    let mut result = minimal();
    let indices = (1..=4).rev();
    result["dependencies"]["issues"] = json!({
        "total_count":16,"deprecated_count":4,"outdated_count":4,"duplicate_count":4,"conflict_count":4,
        "deprecated":indices.clone().map(|n| json!({"registry":"npm","name":format!("old-{n}"),"versions":["1"],"reasons":[]})).collect::<Vec<_>>(),
        "outdated":indices.clone().map(|n| json!({"registry":"npm","name":format!("stale-{n}"),"versions":[{"version":"1","severity":"minor"}],"latest_version":"2","severity":"minor"})).collect::<Vec<_>>(),
        "duplicates":indices.clone().map(|n| json!({"registry":"npm","name":format!("dup-{n}"),"versions":["1","2"]})).collect::<Vec<_>>(),
        "conflicts":indices.map(|n| json!({"registry":"npm","name":format!("conflict-{n}"),"versions":["1","2"],"required_versions":["^1","^2"],"requirements":[]})).collect::<Vec<_>>()
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Issues],
        lifecycles: vec![],
        depth: None,
        result,
    };
    let header = "@fixture/example @ 1.2.3 | npm
(requested 1.2)
1 direct runtime dependency

Runtime dependencies:

  fixture-child@2.0.0

Dependency issues: 16 (full graph)
";
    let rows = "Deprecated dependencies:
  - old-1 [1]
  - old-2 [1]
  - old-3 [1]
Outdated dependencies:
  - stale-1 [1 (MINOR)] (latest 2)
  - stale-2 [1 (MINOR)] (latest 2)
  - stale-3 [1 (MINOR)] (latest 2)
Duplicate dependencies:
  - dup-1 [1, 2]
  - dup-2 [1, 2]
  - dup-3 [1, 2]
Conflicts:
  - conflict-1 [1, 2]: ^1, ^2
  - conflict-2 [1, 2]: ^1, ^2
  - conflict-3 [1, 2]: ^1, ^2
";
    let narrow_summary = "  Deprecated 4 | Outdated 4 | Dup...\n";
    let wide_summary = "  Deprecated 4 | Outdated 4 | Duplicates 4 | Conflicts 4\n";
    // At width 80 only the omitted rows can trigger the hint.
    for (syntax, width, summary, hint) in [
        (
            DependencySyntax::Cli,
            36,
            narrow_summary,
            "Use --verbose for complete issue\ndetails.\n",
        ),
        (
            DependencySyntax::Mcp,
            36,
            narrow_summary,
            "Pass format: \"json\" for complete\nissue details.\n",
        ),
        (
            DependencySyntax::Cli,
            80,
            wide_summary,
            "Use --verbose for complete issue details.\n",
        ),
        (
            DependencySyntax::Mcp,
            80,
            wide_summary,
            "Pass format: \"json\" for complete issue details.\n",
        ),
    ] {
        let text = render(
            &api,
            json!({"include_issues":true,"format":"text","lifecycle":"runtime"}),
            DependencyTextOptions {
                syntax,
                verbose: false,
                width,
                color: false,
            },
        )
        .await;
        assert_eq!(text, format!("{header}{summary}{rows}{hint}"));
    }
}

#[tokio::test]
async fn verbose_issue_conflict_wraps_with_hanging_indents() {
    let mut result = minimal();
    let shared = json!({"registry":"npm","name":"shared-component","version":"1.0.0"});
    result["dependencies"]["issues"] = json!({
        "total_count":1,"deprecated_count":0,"outdated_count":0,"duplicate_count":0,"conflict_count":1,
        "deprecated":[],"outdated":[],"duplicates":[],
        "conflicts":[{"registry":"npm","name":"shared-component","versions":["1.0.0","2.0.0"],"required_versions":["^1","^2"],
            "requirements":[
                {"importer":{"registry":"npm","name":"long-importer-package","version":"1.0.0"},"target":shared,"constraint":"^1","dependency_type":"runtime"},
                {"importer":{"registry":"npm","name":"parent","version":"2.0.0"},"target":shared,"constraint":"^2","dependency_type":"peer"}
            ]
        }]
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Issues],
        lifecycles: vec![],
        depth: None,
        result,
    };
    let text = render(
        &api,
        json!({"include_issues":true,"format":"text","lifecycle":"runtime"}),
        DependencyTextOptions {
            syntax: DependencySyntax::Cli,
            verbose: true,
            width: 30,
            color: false,
        },
    )
    .await;
    assert_eq!(
        text,
        "@fixture/example @ 1.2.3 | npm
(requested 1.2)
1 direct runtime dependency

Runtime dependencies:

  fixture-child@2.0.0
    - ^2.0.0 required by @fixture/example@1.2.3

Dependency issues: 1 (full graph)
  Deprecated 0 | Outdated 0 |
  Duplicates 0 | Conflicts 1
Issue conflicts:
  - shared-component [1.0.0,
    2.0.0]: ^1, ^2
    - ^1 required by
      long-importer-package@1.
      0.0
    - ^2 required by
      parent@2.0.0
"
    );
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
                latest_version: None,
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

#[tokio::test]
async fn dependency_targets_use_the_shared_package_registries() {
    for (registry, name) in [
        ("nuget", "newtonsoft.json"),
        ("packagist", "monolog/monolog"),
        ("pub", "http"),
    ] {
        let mut result = minimal();
        result["package"] = json!({"registry":registry,"name":name,"version":"1.2"});
        let api = Source {
            groups: vec![DependencyGroup::Direct],
            lifecycles: vec![],
            depth: None,
            result,
        };
        for syntax in [DependencySyntax::Cli, DependencySyntax::Mcp] {
            let report = input(json!({"target":format!("{registry}:{name}@1.2")}))
                .prepare(syntax)
                .unwrap()
                .run(&api)
                .await
                .unwrap()
                .json();
            assert_eq!(report["registry"], registry);
            assert_eq!(report["name"], name);
        }
    }
}

#[tokio::test]
async fn pub_graph_preserves_flutter_sdk_packages_and_importers() {
    let mut result = minimal();
    result["package"] = json!({"registry":"pub","name":"fixture","version":"1.2"});
    result["dependencies"]["transitive"] = json!({
        "total_edges":2,"unique_packages_count":2,"conflicts":[],"cycles":[],
        "graph":{"format_version":4,"nodes":[result["package"],
            {"registry":"flutter_sdk","name":"flutter","version":"0.0.0"},
            {"registry":"pub","name":"collection","version":"1.0.0"}],
            "edges":[{"from_index":0,"to_index":1},{"from_index":1,"to_index":2,"constraint":"^1"}]}
    });
    let api = Source {
        groups: vec![DependencyGroup::Direct, DependencyGroup::Transitive],
        lifecycles: vec![],
        depth: Some(2),
        result,
    };
    for syntax in [DependencySyntax::Cli, DependencySyntax::Mcp] {
        let outcome =
            input(json!({"target":"pub:fixture@1.2","max_depth":2,"include_importers":true}))
                .prepare(syntax)
                .unwrap()
                .run(&api)
                .await
                .unwrap();
        let packages = &outcome.json()["transitive"]["packages"];
        assert_eq!(packages[1]["registry"], "flutter_sdk");
        assert_eq!(packages[0]["importers"][0]["registry"], "flutter_sdk");
        let text = outcome.text(DependencyTextOptions {
            syntax,
            verbose: true,
            width: 100,
            color: false,
        });
        assert!(
            text.contains("required by flutter@0.0.0 (flutter_sdk)"),
            "{text}"
        );
    }
}
