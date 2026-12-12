use crate::{AutoLogin, Environment, Failure, client, error_text, parse_cli_number, terminal};
use clap::Args;
use githits_tools::{
    ApiClient, Format, MAX_RESOLVE_TARGET_LIMIT, ResolveTargetInput, ResolveTargetOutcome,
    ResolveTargetSyntax, ResolveTargetTextOptions,
};
use std::io::{Write, stdout};
use std::process::ExitCode;

#[derive(Args)]
#[command(
    about = "Resolve a package, repository, or documentation-site name",
    after_help = "Resolve unclear names and use known canonical targets directly. Query, preferred kind and intent hints rank existing candidates. Follow confidence, malicious-content and ambiguity guidance before continuing."
)]
pub(crate) struct ResolveArgs {
    /// Package, public repository, or documentation-site name.
    name: String,
    /// Task context used as a soft ranking hint.
    #[arg(short, long)]
    query: Option<String>,
    /// Comma-separated registry filter for package candidates.
    #[arg(long)]
    registry: Option<String>,
    /// Soft preference: package, repository, or site.
    #[arg(long)]
    prefer_kind: Option<String>,
    /// Soft intent hint (repeatable).
    #[arg(long = "intent-hint")]
    intent_hints: Vec<String>,
    /// Direct ranked matches (1-20, default 8). Related and protected targets may be additional.
    #[arg(short = 'n', long, allow_negative_numbers = true)]
    limit: Option<String>,
    /// Include coarse lexical name-similarity evidence.
    #[arg(short, long)]
    verbose: bool,
    /// Emit structured diagnostic JSON.
    #[arg(long)]
    json: bool,
}

impl ResolveArgs {
    pub(crate) async fn run(self, auto_login: Option<AutoLogin>) -> ExitCode {
        let format = if self.json {
            Format::Json
        } else {
            Format::Text
        };
        let options = ResolveTargetTextOptions {
            syntax: ResolveTargetSyntax::Cli,
            verbose: self.verbose,
            color: terminal::stdout_color(),
            width: terminal::stdout_width(80),
        };
        let query = match self
            .input(format)
            .and_then(|input| input.prepare(ResolveTargetSyntax::Cli))
        {
            Ok(query) => query,
            Err(error) => return print_result(Err(error), format, options),
        };
        if let Some(auto_login) = auto_login
            && let Err(exit) = auto_login.run().await
        {
            return exit;
        }
        let result = match resolve_client().await {
            Ok(api) => query.run(&api).await,
            Err(error) => Err(error),
        };
        print_result(result, format, options)
    }

    fn input(self, format: Format) -> Result<ResolveTargetInput, Failure> {
        Ok(ResolveTargetInput {
            name: self.name,
            query: self.query,
            registries: self
                .registry
                .map(|values| values.split(',').map(str::to_owned).collect())
                .unwrap_or_default(),
            preferred_kind: self.prefer_kind,
            intent_hints: self.intent_hints,
            limit: parse_cli_number(
                self.limit.as_deref(),
                "--limit",
                1,
                MAX_RESOLVE_TARGET_LIMIT.into(),
            )?
            .map(f64::from),
            verbose: self.verbose,
            format,
        })
    }
}

async fn resolve_client() -> Result<ApiClient, Failure> {
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    client(environment, credential)
}

fn print_result(
    result: Result<ResolveTargetOutcome, Failure>,
    format: Format,
    options: ResolveTargetTextOptions,
) -> ExitCode {
    match result {
        Ok(outcome) => {
            let output = render(&outcome, format, options);
            let mut out = stdout().lock();
            let written = match format {
                Format::Json => writeln!(out, "{output}"),
                Format::Text => out.write_all(output.as_bytes()),
            };
            if written.is_ok() && outcome.best().is_some() {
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

pub(crate) async fn execute(input: ResolveTargetInput) -> Result<String, Failure> {
    let format = input.format;
    let options = ResolveTargetTextOptions {
        syntax: ResolveTargetSyntax::Mcp,
        verbose: input.verbose,
        color: false,
        width: 80,
    };
    let query = input.prepare(ResolveTargetSyntax::Mcp)?;
    let outcome = query.run(&resolve_client().await?).await?;
    Ok(render(&outcome, format, options))
}

fn render(
    outcome: &ResolveTargetOutcome,
    format: Format,
    options: ResolveTargetTextOptions,
) -> String {
    match format {
        Format::Json => outcome.json().to_string(),
        Format::Text => outcome.text(options),
    }
}
