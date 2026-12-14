use crate::{
    AutoLogin, Environment, Failure, Surface, client, configuration, error_text, terminal,
};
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
    pub(crate) async fn run(self, auto_login: Option<AutoLogin>) -> ExitCode {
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
        } else if let Err(error) = validate_example(&input, "--lang") {
            Err(error)
        } else {
            if let Some(auto_login) = auto_login
                && let Err(exit) = auto_login.run().await
            {
                return exit;
            }
            generate(input, Surface::Cli).await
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
                    Format::Text => error_text(&error, terminal::stderr_width(80)),
                };
                eprintln!("{output}");
                ExitCode::FAILURE
            }
        }
    }
}

async fn generate(input: ExampleInput, surface: Surface) -> Result<ExampleOutcome, Failure> {
    let environment = Environment::from_env()?;
    let app_url = environment.app_url;
    let credential = environment.credential().await?;
    let recovery = match surface {
        Surface::Cli => format!(
            "Open Agent sessions at {app_url} and allow 5-10 minutes for the example to appear before running again."
        ),
        Surface::Mcp => format!(
            "Do not resubmit automatically. Ask the user to check Agent sessions at {app_url}; the example can take 5-10 minutes to appear."
        ),
    };
    input
        .run_with_recovery(&client(environment, credential)?, Some(&recovery))
        .await
}

pub(crate) async fn execute(input: ExampleInput) -> Result<String, Failure> {
    validate_example(&input, "language")?;
    let format = input.format;
    let outcome = generate(input, Surface::Mcp).await?;
    Ok(match format {
        Format::Json => outcome.json(),
        Format::Text => outcome.mcp_text(),
    })
}

fn validate_example(input: &ExampleInput, language: &str) -> Result<(), Failure> {
    if githits_tools::is_blank_argument(&input.query) {
        return Err(configuration("Provide a non-empty example query."));
    }
    if input
        .language
        .as_deref()
        .is_some_and(githits_tools::is_blank_argument)
    {
        return Err(configuration(&format!(
            "Provide a non-empty {language} or omit it."
        )));
    }
    Ok(())
}
