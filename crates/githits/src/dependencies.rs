use crate::{Environment, Failure, client, configuration, error_text, quote_cli_arg};
use clap::Args;
use githits_tools::{
    DependencyInput, DependencyLifecycleInput, DependencySyntax, DependencyTextOptions, Format,
    Target,
};
use std::io::{IsTerminal, Write, stdout};
use std::{env, process::ExitCode};

#[derive(Args)]
#[command(
    after_help = "Use --lifecycle all for declaration groups, --depth for transitive packages, and --issues for issue analysis."
)]
pub(crate) struct DependencyArgs {
    /// Package registry:name[@version], e.g. npm:express@5.2.1.
    spec: String,
    /// Runtime, development, build, peer, optional, or all. Separate multiple values with commas.
    #[arg(short, long)]
    lifecycle: Option<String>,
    /// Show transitive dependencies through this depth (1-10).
    #[arg(long, allow_negative_numbers = true)]
    depth: Option<String>,
    /// Analyze deprecated, outdated, duplicate, and conflicting dependencies.
    #[arg(long)]
    issues: bool,
    /// Show group metadata, issue rows, and importer details.
    #[arg(short, long)]
    verbose: bool,
    /// Emit the JSON envelope.
    #[arg(long)]
    json: bool,
}

impl DependencyArgs {
    pub(crate) async fn run(self) -> ExitCode {
        let options = DependencyTextOptions {
            syntax: DependencySyntax::Cli,
            verbose: self.verbose,
            width: terminal_size::terminal_size_of(stdout())
                .map_or(80, |(terminal_size::Width(width), _)| width.into()),
            color: stdout().is_terminal() && env::var_os("NO_COLOR").is_none(),
        };
        let json = self.json;
        let result = async {
            let environment = Environment::from_env()?;
            let credential = environment.credential()?;
            let input = self.input()?;
            let format = input.format;
            let prepared = input.prepare(DependencySyntax::Cli)?;
            let api = client(environment, credential)?;
            let result = prepared.run(&api).await?;
            Ok::<_, Failure>(render(result, format, options))
        }
        .await;
        match result {
            Ok(output) => {
                let mut out = stdout().lock();
                let result = if json {
                    writeln!(out, "{output}")
                } else {
                    out.write_all(output.as_bytes())
                };
                if result.is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(error) => {
                let mut error = error.with_version_retry(|target| {
                    let args: Vec<_> = env::args().skip(1).collect();
                    retry_command(&args, &self.spec, target)
                });
                crate::auth::add_terms_action(&mut error);
                if json {
                    eprintln!("{}", error.json());
                } else {
                    eprintln!("{}", error_text(&error, options.width));
                }
                ExitCode::FAILURE
            }
        }
    }

    fn input(&self) -> Result<DependencyInput, Failure> {
        let depth = self.depth.as_deref().map(parse_depth).transpose();
        // TypeScript reports a malformed package before a malformed depth.
        let max_depth = depth.or_else(|error| {
            Target::parse(&self.spec)?;
            Err(error)
        })?;
        Ok(DependencyInput {
            target: self.spec.clone(),
            lifecycle: self.lifecycle.clone().map(DependencyLifecycleInput::One),
            include_importers: Some(self.verbose),
            include_issues: Some(self.issues),
            max_depth,
            format: if self.json {
                Format::Json
            } else {
                Format::Text
            },
        })
    }
}

fn parse_depth(value: &str) -> Result<f64, Failure> {
    let trimmed = value.trim();
    let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
    if !digits.is_empty()
        && digits.bytes().all(|byte| byte.is_ascii_digit())
        && let Ok(parsed) = trimmed.parse::<f64>()
    {
        // TypeScript prints negative zero as zero in the validation error.
        return Ok(parsed + 0.0);
    }
    Err(configuration(&format!(
        "--depth expects an integer between 1 and 10. Got '{value}'."
    )))
}

fn retry_command(original: &[String], spec: &str, target: &str) -> String {
    // The parsed package spec cannot be a valid depth or lifecycle value.
    let args = original
        .iter()
        .map(|arg| quote_cli_arg(if arg == spec { target } else { arg }))
        .collect::<Vec<_>>()
        .join(" ");
    format!("Try: githits {args}")
}

pub(crate) async fn execute(
    input: DependencyInput,
    options: DependencyTextOptions,
) -> Result<String, Failure> {
    let format = input.format;
    let prepared = input.prepare(options.syntax)?;
    let environment = Environment::from_env()?;
    let credential = environment.credential()?;
    let api = client(environment, credential)?;
    let result = prepared.run(&api).await?;
    Ok(render(result, format, options))
}

fn render(
    result: githits_tools::DependencyOutcome,
    format: Format,
    options: DependencyTextOptions,
) -> String {
    match format {
        Format::Json => result.json().to_string(),
        Format::Text => result.text(options),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_changes_only_the_package_operand() {
        let args = [
            "pkg",
            "deps",
            "-vl",
            "peer, optional",
            "--depth=3",
            "npm:@fixture/a@9",
            "--issues",
            "--json",
        ]
        .map(str::to_owned);
        assert_eq!(
            retry_command(&args, "npm:@fixture/a@9", "npm:@fixture/a@1.2.0"),
            "Try: githits pkg deps -vl 'peer, optional' --depth=3 npm:@fixture/a@1.2.0 --issues --json"
        );
    }

    #[test]
    fn malformed_package_precedes_malformed_depth() {
        let args = DependencyArgs {
            spec: "invalid".into(),
            lifecycle: None,
            depth: Some("no".into()),
            issues: false,
            verbose: false,
            json: true,
        };
        assert!(
            args.input()
                .unwrap_err()
                .message
                .contains("missing a registry prefix")
        );
    }

    #[test]
    fn negative_zero_depth_uses_the_same_error_as_zero() {
        assert_eq!(parse_depth("-0").unwrap().to_string(), "0");
    }
}
