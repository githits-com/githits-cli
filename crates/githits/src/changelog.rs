use crate::{Environment, Failure, client, configuration, error_text, retry_package_command};
use clap::Args;
use githits_tools::{
    ChangelogInput, ChangelogOutcome, ChangelogSyntax, ChangelogTextOptions, Format,
};
use std::io::{IsTerminal, Write, stdout};
use std::{env, process::ExitCode};

#[derive(Args)]
#[command(
    about = "Find release notes and changelog history for a package",
    after_help = "Package spec: <registry>:<name>[@<version> | @<from>..<to>]. Ranges exclude the start and include the end. Use @from.. or @..to for an open bound. Supported registries: npm, pypi, hex, crates, nuget, maven, zig, vcpkg, packagist, rubygems, go, swift, pub."
)]
pub(crate) struct ChangelogArgs {
    /// Package spec, e.g. npm:express, npm:express@5.2.1, or npm:express@4.21.2..5.2.1.
    spec: String,
    /// Exclusive start of a version range. Disables --limit.
    #[arg(long)]
    from: Option<String>,
    /// Inclusive end of the range or latest-mode cap.
    #[arg(long)]
    to: Option<String>,
    /// Release count for latest mode or @..to (1-50, default 10).
    #[arg(long, allow_hyphen_values = true)]
    limit: Option<String>,
    /// Only show the version, date, and URL timeline.
    #[arg(long)]
    no_body: bool,
    /// Show full original release notes instead of parsed statements.
    #[arg(long)]
    verbatim: bool,
    /// Deprecated alias for --verbatim.
    #[arg(short, long)]
    verbose: bool,
    /// Statement filter: actionable, important, or all (default).
    #[arg(long)]
    changes: Option<String>,
    /// Emit the JSON report.
    #[arg(long)]
    json: bool,
}

impl ChangelogArgs {
    pub(crate) async fn run(self) -> ExitCode {
        let options = ChangelogTextOptions {
            syntax: ChangelogSyntax::Cli,
            width: terminal_size::terminal_size_of(stdout())
                .map_or(80, |(terminal_size::Width(width), _)| width.into()),
            color: stdout().is_terminal() && env::var_os("NO_COLOR").is_none(),
        };
        let format = if self.json {
            Format::Json
        } else {
            Format::Text
        };
        let result = async {
            let environment = Environment::from_env()?;
            let credential = environment.credential()?;
            let limit = self.limit.as_deref().map(parse_limit).transpose()?;
            let input = ChangelogInput {
                target: self.spec.clone(),
                from_version: self.from,
                to_version: self.to,
                limit,
                omit_bodies: Some(self.no_body),
                verbatim: Some(self.verbatim),
                verbose: Some(self.verbose),
                body_lines: None,
                changes: self.changes,
                format,
            };
            input
                .prepare()?
                .run(&client(environment, credential)?)
                .await
        }
        .await;
        match result {
            Ok(report) => {
                let mut out = stdout().lock();
                let text = render(&report, format, options);
                let written = if self.json {
                    writeln!(out, "{text}")
                } else {
                    out.write_all(text.as_bytes())
                };
                if written.is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(error) => {
                let mut error = error.with_version_retry(|target| {
                    let argv: Vec<_> = env::args().skip(1).collect();
                    retry_package_command(&argv, &self.spec, target)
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

fn parse_limit(raw: &str) -> Result<f64, Failure> {
    let value = raw.trim();
    let digits = value.strip_prefix('-').unwrap_or(value);
    if !digits.is_empty()
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && let Ok(parsed) = value.parse::<f64>()
    {
        return Ok(parsed + 0.0);
    }
    Err(configuration(&format!(
        "--limit expects an integer between 1 and 50. Got '{raw}'."
    )))
}

pub(crate) async fn execute(input: ChangelogInput) -> Result<String, Failure> {
    let format = input.format;
    let query = input.prepare()?;
    let environment = Environment::from_env()?;
    let credential = environment.credential()?;
    let report = query.run(&client(environment, credential)?).await?;
    Ok(render(
        &report,
        format,
        ChangelogTextOptions {
            syntax: ChangelogSyntax::Mcp,
            width: 80,
            color: false,
        },
    ))
}

fn render(report: &ChangelogOutcome, format: Format, options: ChangelogTextOptions) -> String {
    match format {
        Format::Json => report.json().to_string(),
        Format::Text => report.text(options),
    }
}
