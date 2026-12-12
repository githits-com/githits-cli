use githits_tools::{ResearchInput, ResearchSourceFormat, ResolveTargetInput, ResolveTargetSyntax};
use serde_json::json;

const GIT: &str = "https://git.kernel.org/pub/scm/git/git.git";

#[test]
fn kernel_org_resolve_recognizes_exact_origins() {
    for name in [GIT.to_owned(), format!("{GIT}@v2.48.0")] {
        let input: ResolveTargetInput = serde_json::from_value(json!({"name": name})).unwrap();
        let error = input.prepare(ResolveTargetSyntax::Mcp).err().unwrap();
        assert!(error.message.starts_with("Canonical target"));
    }
}

#[test]
fn kernel_org_research_corrects_legacy_refs_before_generation() {
    let input: ResearchInput = serde_json::from_value(json!({
        "target": format!("{GIT}#v2.48.0"), "question": "How are options parsed?"
    }))
    .unwrap();
    let error = input.prepare(ResearchSourceFormat::Cli).unwrap_err();
    assert!(error.message.contains(&format!("{GIT}@v2.48.0")));
}
