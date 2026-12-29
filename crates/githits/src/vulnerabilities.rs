use crate::auth::AutoLogin;
use crate::{Environment, Failure, client, package_report};
use clap::Args;
use githits_tools::{
    Format, VulnerabilityBatchQuery, VulnerabilityInput, VulnerabilityOutcome, VulnerabilitySyntax,
    VulnerabilityTextOptions,
};
use std::process::ExitCode;

#[derive(Args)]
#[command(
    after_help = "One package accepts a default release or numeric prefix and includes bundled evidence.

For 2 to 30 releases, supply exact versions for direct findings and bundled
component summaries. Each position counts, including duplicates. Only
--verbose and --json apply to batches.
Results follow input order. Text shows the inspected version when it differs
from your request and flags unconfirmed releases. JSON keeps your input in
target and the inspected release in assessment.version (null if unconfirmed).
Failed lookups set exit status 1 and leave other results on stdout.

Example: githits pkg vulns npm:express@4.18.2 npm:lodash@4.17.21"
)]
pub(crate) struct VulnerabilityArgs {
    /// Package registry:name[@version], e.g. npm:express@4.17.1.
    #[arg(required = true, value_name = "SPEC")]
    specs: Vec<String>,
    /// Filter by minimum severity (low, medium, high, or critical).
    #[arg(short, long)]
    severity: Option<String>,
    /// Select affected, non_affecting, unknown, or all advisories.
    #[arg(long)]
    scope: Option<String>,
    /// Include withdrawn advisories.
    #[arg(long)]
    include_withdrawn: bool,
    /// Include resolved direct and indirect dependency findings (up to 500).
    /// Applies severity and scope, always excludes withdrawn advisories. Unavailable for vcpkg.
    #[arg(long)]
    transitive: bool,
    /// Request current OSV reports for package, bundled and Related advisories.
    #[arg(long)]
    details: bool,
    /// Expand bundled evidence and coverage gaps, or batch aliases.
    #[arg(short, long)]
    verbose: bool,
    /// Emit the JSON report.
    #[arg(long)]
    json: bool,
}

impl VulnerabilityArgs {
    pub(crate) async fn run(self, auto_login: Option<AutoLogin>) -> ExitCode {
        let options = VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: self.verbose,
            width: crate::terminal::stdout_width(80),
            color: crate::terminal::stdout_color(),
        };
        let format = if self.json {
            Format::Json
        } else {
            Format::Text
        };
        let spec = &self.specs[0];
        enum Query<'a> {
            Single(githits_tools::VulnerabilityQuery),
            Batch(VulnerabilityBatchQuery<'a>),
        }
        let query = if self.specs.len() == 1 {
            VulnerabilityInput {
                target: spec.clone(),
                min_severity: self.severity,
                advisory_scope: self.scope,
                include_withdrawn: self.include_withdrawn.then_some(true),
                include_transitive: self.transitive.then_some(true),
                details: self.details.then_some(true),
                verbose: self.verbose.then_some(true),
                format,
            }
            .prepare()
            .map(Query::Single)
        } else if self.severity.is_some()
            || self.scope.is_some()
            || self.include_withdrawn
            || self.transitive
            || self.details
        {
            Err(crate::configuration(
                "Only --verbose and --json are supported with multiple vulnerability targets.",
            ))
        } else {
            VulnerabilityBatchQuery::prepare(&self.specs).map(Query::Batch)
        };
        let mut failed = false;
        let exit = package_report::run_cli(
            spec,
            format,
            options.width,
            auto_login,
            query,
            async |query, environment, credential| {
                let api = client(environment, credential)?;
                match query {
                    Query::Single(query) => {
                        let report = query.run(&api).await?;
                        failed = report.source_failed();
                        Ok(render(&report, format, options))
                    }
                    Query::Batch(query) => {
                        let profiles = format == Format::Text || options.verbose;
                        let report = query.run(&api, profiles).await?;
                        failed = report.failed() > 0;
                        // Retrying the whole batch would charge successful positions again.
                        let retry = |target: &str| {
                            let operand = crate::quote_cli_arg(target);
                            let color = if crate::terminal::plain_output_requested() {
                                " --no-color"
                            } else {
                                ""
                            };
                            let verbose = if options.verbose { " --verbose" } else { "" };
                            let json = if format == Format::Json {
                                " --json"
                            } else {
                                ""
                            };
                            format!("Try: githits{color} pkg vulns {operand}{verbose}{json}")
                        };
                        Ok(match format {
                            Format::Json => report.json(options.verbose, retry).to_string(),
                            Format::Text => format!("{}\n", report.text(options, retry)),
                        })
                    }
                }
            },
        )
        .await;
        if failed { ExitCode::FAILURE } else { exit }
    }
}

#[derive(serde::Deserialize)]
pub(crate) struct McpInput {
    #[serde(default)]
    targets: Vec<String>,
    #[serde(flatten)]
    pub(crate) single: VulnerabilityInput,
}

pub(crate) async fn execute(
    McpInput {
        targets,
        single: input,
    }: McpInput,
    progress: Option<&crate::mcp::RequestProgress>,
) -> Result<(String, bool), Failure> {
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Mcp,
        verbose: input.verbose == Some(true),
        width: 80,
        color: false,
    };
    let format = input.format;
    if !targets.is_empty() {
        if !input.target.trim().is_empty() {
            return Err(crate::configuration(
                "Pass either target or targets, not both.",
            ));
        }
        if [
            input.min_severity.as_deref(),
            input.advisory_scope.as_deref(),
        ]
        .into_iter()
        .flatten()
        .any(|value| !value.trim().is_empty())
            || input.include_withdrawn == Some(true)
            || input.include_transitive == Some(true)
            || input.details == Some(true)
        {
            return Err(crate::configuration(
                "Only verbose and JSON output apply to vulnerability batches. Use one target for filters, details or dependency checks.",
            ));
        }
        let query = VulnerabilityBatchQuery::prepare(&targets)?;
        let environment = Environment::from_env()?;
        let credential = environment.credential().await?;
        let report = query
            .run(
                &client(environment, credential)?,
                format == Format::Text || options.verbose,
            )
            .await?
            .for_mcp();
        let retry = |target: &str| {
            let verbose = if options.verbose {
                ", verbose=true"
            } else {
                ""
            };
            let json = if format == Format::Json {
                r#", format="json""#
            } else {
                ""
            };
            format!(
                "Retry pkg_vulns with target={}{verbose}{json}.",
                serde_json::json!(target)
            )
        };
        let output = match format {
            Format::Json => report.json(options.verbose, retry).to_string(),
            Format::Text => report.text(options, retry),
        };
        return Ok((output, report.failed() == targets.len()));
    }
    if input.target.trim().is_empty() {
        return Err(crate::configuration(
            "Pass a target or a nonempty targets array.",
        ));
    }
    let transitive = input.include_transitive == Some(true);
    let query = input.prepare_for(VulnerabilitySyntax::Mcp)?;
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    if transitive && let Some(progress) = progress {
        progress
            .emit(
                0.0,
                "Checking resolved dependencies for vulnerabilities".into(),
            )
            .await;
    }
    let result = query.run(&client(environment, credential)?).await?;
    Ok((render(&result, format, options), false))
}

fn render(
    result: &VulnerabilityOutcome,
    format: Format,
    options: VulnerabilityTextOptions,
) -> String {
    match format {
        Format::Json => result.json().to_string(),
        Format::Text => result.text(options),
    }
}
