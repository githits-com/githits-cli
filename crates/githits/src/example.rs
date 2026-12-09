use crate::{Environment, Failure, client, error_text, terminal};
use clap::Args;
use githits_tools::{ExampleInput, ExampleLicenseMode, ExampleOutcome, Format};
use std::{
    io::{Write, stdout},
    process::ExitCode,
};

#[derive(Args)]
#[command(
    about = "Find real-world implementations from open-source code",
    after_help = "Use `githits search` to look up existing source or documentation in a known target."
)]
pub(crate) struct ExampleArgs {
    /// Natural language example-search query.
    query: String,
    /// Optional programming language, inferred when omitted.
    #[arg(short, long)]
    lang: Option<String>,
    /// License filter: strict (default), custom (account blocklist), or yolo (unfiltered).
    #[arg(long)]
    license: Option<ExampleLicenseMode>,
    /// Request an AI-generated explanation (currently unavailable through the public API).
    #[arg(long)]
    explain: bool,
    /// Output as JSON for piping.
    #[arg(long)]
    json: bool,
}

impl ExampleArgs {
    pub(crate) async fn run(self) -> ExitCode {
        let format = if self.json {
            Format::Json
        } else {
            Format::Text
        };
        let input = ExampleInput {
            query: self.query,
            language: self.lang,
            license_mode: self.license,
            format,
        };
        let result = if self.explain {
            Err(Failure::new(
                "UNSUPPORTED_OPTION",
                "--explain is not available through the public API. Omit --explain to generate an example.",
                false,
            ))
        } else {
            generate(input).await
        };
        match result {
            Ok(outcome) => {
                let output = match format {
                    Format::Json => outcome.json(),
                    Format::Text => outcome.cli_text(),
                };
                if writeln!(stdout().lock(), "{output}").is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(mut error) => {
                crate::auth::add_terms_action(&mut error);
                let output = match format {
                    Format::Json => error.json(),
                    Format::Text => error_text(&error, terminal::stdout_width(80)),
                };
                eprintln!("{output}");
                ExitCode::FAILURE
            }
        }
    }
}

async fn generate(input: ExampleInput) -> Result<ExampleOutcome, Failure> {
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    input.run(&client(environment, credential)?).await
}

pub(crate) async fn execute(input: ExampleInput) -> Result<String, Failure> {
    let format = input.format;
    let outcome = generate(input).await?;
    Ok(match format {
        Format::Json => outcome.json(),
        Format::Text => outcome.mcp_text(),
    })
}
