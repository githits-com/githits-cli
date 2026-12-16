//! Direct skills ask about available agents without inspecting MCP settings.
use super::*;
use crate::{init::Scope, prompt::Choice};
use futures_util::future::join_all;

pub(super) async fn run(
    catalog: &Catalog,
    paths: &Paths<'_>,
    ui: &Terminal<'_>,
    flow: Flow,
) -> Result<ExitCode, ExitCode> {
    let options = ui.options;
    let project = options.scope == Scope::Project;
    let p = &ui.p;
    ui.heading("Choose agents");
    let checks = catalog
        .hosts
        .keys()
        .filter(|id| guidance::supports_skills(id, options.scope))
        .map(async |id| catalog.availability(id, paths).await.map(|_| id.as_str()));
    let agents: Vec<_> = join_all(checks).await.into_iter().flatten().collect();
    if agents.is_empty() {
        p.prose("  No coding agents with supported skill folders were detected.");
        p.prose("  To install skills manually, run:");
        println!(
            "    {}",
            p.command("npx skills add githits-com/githits-cli")
        );
        p.prose("  Choose githits-code and githits-package, then sign in:");
        println!("    {}", p.command("npx -y githits@latest login"));
        return Ok(ExitCode::SUCCESS);
    }
    let choices = agents
        .iter()
        .map(|id| Choice {
            checked: true,
            ..Choice::new(&catalog.hosts[*id].name)
        })
        .collect();
    let selected: Vec<_> = questions::skills(choices, options.no_color)
        .await?
        .into_iter()
        .map(|i| (agents[i], Profile::Local))
        .collect();
    if selected.is_empty() {
        println!("  Nothing selected, no changes made.");
        return Ok(ExitCode::SUCCESS);
    }
    let mut result = Install {
        options,
        agents: vec![],
        guidance: None,
        auth: Auth::NotApplicable,
    };
    let plan = guidance::Plan::new(&selected, options.scope, result.base(paths), true);
    let current = plan.current();
    if !current {
        ui.heading("Review and confirm");
        println!("    Scope: {}", if project { "Project" } else { "User" });
        let names = selected
            .iter()
            .map(|(id, _)| catalog.hosts[*id].name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        p.prose(&format!("    Agents: {names}"));
        p.prose("    Install githits-code and githits-package, including their reference files:");
        for file in plan.skill_files() {
            println!("      {}", paths.display(&file));
        }
        p.prose(
            "    These skills use the GitHits CLI or npx; a global CLI install is not required.",
        );
        p.prose("    Existing MCP settings and other skills are kept.");
        if project {
            p.prose("    Skills are written into this project and may be committed.");
        }
        for item in report::REVIEW {
            p.prose(&format!("    • {item}"));
        }
        questions::confirm("Install CLI skills for these agents?", options.no_color).await?;
    }
    ui.heading("Sign in");
    let auth = login(ui, flow, LocalTarget::Skills).await?;
    ui.heading("Install and verify");
    let outcome = if current {
        plan.verify_skills()
    } else {
        plan.install()
    };
    result.guidance = Some(install::guidance(
        outcome,
        paths,
        || {
            let mut retry = "npx -y githits@latest init".to_owned();
            if project {
                retry.push_str(" --project");
            }
            if flow.skip_login {
                retry.push_str(" --skip-login");
            }
            if flow.no_browser {
                retry.push_str(" --no-browser");
            }
            if let Some(port) = flow.port {
                retry.push_str(&format!(" --port {port}"));
            }
            retry
        },
        "CLI skill verification failed.",
        false,
    ));
    report::sections(catalog, paths, &result, &selected);
    ui.skills_complete(
        &result,
        result.shared_skills(paths),
        auth.as_ref(),
        flow.skip_login,
    );
    Ok(if result.failed() {
        ExitCode::FAILURE
    } else {
        ExitCode::SUCCESS
    })
}
