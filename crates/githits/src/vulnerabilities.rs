use crate::auth::AutoLogin;
use crate::{Environment, Failure, client, package_report};
use clap::Args;
use githits_tools::{
    Format, VulnerabilityInput, VulnerabilityOutcome, VulnerabilitySyntax, VulnerabilityTextOptions,
};
use std::process::ExitCode;

#[derive(Args)]
#[command(
    after_help = "The version may be exact or a numeric prefix. Omit it for the default release. The report separates findings for the package from potentially applicable advisories in bundled components."
)]
pub(crate) struct VulnerabilityArgs {
    /// Package registry:name[@version], e.g. npm:express@4.17.1.
    spec: String,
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
    /// Request full source reports (unavailable in this native build).
    #[arg(long)]
    details: bool,
    /// Expand bundled evidence and coverage gaps.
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
        let input = VulnerabilityInput {
            target: self.spec.clone(),
            min_severity: self.severity,
            advisory_scope: self.scope,
            include_withdrawn: self.include_withdrawn.then_some(true),
            include_transitive: self.transitive.then_some(true),
            details: self.details.then_some(true),
            verbose: self.verbose.then_some(true),
            format,
        };
        let query = match input.prepare() {
            Ok(query) => query,
            Err(error) => {
                return package_report::print_cli_result(
                    &self.spec,
                    format,
                    options.width,
                    Err(error),
                );
            }
        };
        if let Some(auto_login) = auto_login
            && let Err(exit) = auto_login.run().await
        {
            return exit;
        }
        package_report::run_cli(
            &self.spec,
            format,
            options.width,
            async |environment, credential| {
                let report = query.run(&client(environment, credential)?).await?;
                Ok(render(&report, format, options))
            },
        )
        .await
    }
}

pub(crate) async fn execute(
    input: VulnerabilityInput,
    progress: Option<&crate::mcp::RequestProgress>,
) -> Result<String, Failure> {
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Mcp,
        verbose: input.verbose == Some(true),
        width: 80,
        color: false,
    };
    let format = input.format;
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
    Ok(render(&result, format, options))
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
