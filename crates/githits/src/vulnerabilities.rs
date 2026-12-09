use crate::{Environment, Failure, client, error_text, retry_package_command};
use clap::Args;
use githits_tools::{
    Format, VulnerabilityInput, VulnerabilityOutcome, VulnerabilitySyntax, VulnerabilityTextOptions,
};
use std::io::{IsTerminal, Write, stdout};
use std::{env, process::ExitCode};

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
    /// Request a transitive assessment through a host with graph coverage.
    #[arg(long)]
    transitive: bool,
    /// Request full source reports through a host with source coverage.
    #[arg(long)]
    details: bool,
    /// Expand advisory fields and show bundled advisory IDs.
    #[arg(short, long)]
    verbose: bool,
    /// Emit the JSON report.
    #[arg(long)]
    json: bool,
}

impl VulnerabilityArgs {
    pub(crate) async fn run(self) -> ExitCode {
        let options = VulnerabilityTextOptions {
            syntax: VulnerabilitySyntax::Cli,
            verbose: self.verbose,
            width: terminal_size::terminal_size_of(stdout())
                .map_or(80, |(terminal_size::Width(width), _)| width.into()),
            color: stdout().is_terminal() && env::var_os("NO_COLOR").is_none(),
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
        let result = async {
            let environment = Environment::from_env()?;
            let credential = environment.credential()?;
            input
                .prepare()?
                .run(&client(environment, credential)?)
                .await
        }
        .await;
        match result {
            Ok(report) => {
                let mut out = stdout().lock();
                let output = render(&report, format, options);
                let written = if self.json {
                    writeln!(out, "{output}")
                } else {
                    out.write_all(output.as_bytes())
                };
                if written.is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(error) => {
                let mut error = error.with_version_retry(|target| {
                    let args: Vec<_> = env::args().skip(1).collect();
                    retry_package_command(&args, &self.spec, target)
                });
                crate::auth::add_terms_action(&mut error);
                if self.json {
                    eprintln!("{}", error.json());
                } else {
                    eprintln!("{}", error_text(&error, options.width));
                }
                ExitCode::FAILURE
            }
        }
    }
}

pub(crate) async fn execute(input: VulnerabilityInput) -> Result<String, Failure> {
    let options = VulnerabilityTextOptions {
        syntax: VulnerabilitySyntax::Mcp,
        verbose: input.verbose == Some(true),
        width: 80,
        color: false,
    };
    let format = input.format;
    let query = input.prepare()?;
    let environment = Environment::from_env()?;
    let credential = environment.credential()?;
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
