use crate::{AutoLogin, Environment, Failure, client, error_text, parse_cli_number};
use clap::Args;
use githits_tools::{
    ApiClient, Format, MAX_SEARCH_WAIT_TIMEOUT_MS, SearchInput, SearchOutcome, SearchStatusInput,
    SearchSyntax, SearchTextOptions,
};
use std::io::{Write, stdout};
use std::process::ExitCode;

#[derive(Args)]
#[command(
    after_help = "Repeat --in to search multiple targets. Use @ref for repository revisions and site:<host[/path]> for hosted docs. Follow a returned
search-status action for PENDING, INDEXING or SEARCHING when you need updates.
Use visible hits immediately. Keep returned paths, selectors and line bounds.

Query terms use implicit AND. Use uppercase OR, parentheses, quoted phrases
or a leading minus to exclude terms. Flags further restrict the query.

Examples:
  githits search router --in npm:express
  githits search --in npm:express -- '-deprecated router'
  githits search middleware --source docs --in site:expressjs.com"
)]
pub(crate) struct SearchArgs {
    /// Focused query, with optional boolean operators and search qualifiers.
    #[arg(allow_negative_numbers = true)]
    query: String,
    /// Package, repository, or documentation site (repeatable).
    #[arg(long = "in", required = true, value_name = "TARGET")]
    targets: Vec<String>,
    /// Restrict results to docs, code, or symbol. Omit for automatic selection.
    #[arg(long, value_parser = parse_search_source)]
    source: Option<String>,
    /// Precise symbol kind.
    #[arg(long, value_parser = ["function", "method", "constructor", "getter", "setter", "operator", "class", "interface", "trait", "struct", "enum", "record", "protocol", "extension", "delegate", "mixin", "actor", "annotation", "type", "module", "namespace", "package", "object", "field", "property", "event", "constant", "doc_section"])]
    kind: Option<String>,
    /// Broad symbol category.
    #[arg(long, value_parser = ["callable", "type", "module", "data", "documentation"])]
    category: Option<String>,
    /// Code-only path prefix.
    #[arg(long)]
    path_prefix: Option<String>,
    /// Restrict results to a file intent.
    #[arg(long, value_parser = ["production", "test", "benchmark", "example", "generated", "fixture", "build", "vendor"])]
    intent: Option<String>,
    /// Filter code and symbol results to public APIs.
    #[arg(long)]
    public: bool,
    /// AND-combine a name qualifier with the query.
    #[arg(long)]
    name: Option<String>,
    /// AND-combine a language qualifier with the query.
    #[arg(long)]
    lang: Option<String>,
    /// Return ready results while work continues (default).
    #[arg(long, overrides_with = "no_allow_partial")]
    allow_partial: bool,
    /// Wait for all runnable target/source pairs before returning results.
    #[arg(long, overrides_with = "allow_partial")]
    no_allow_partial: bool,
    /// Maximum results on a page (1-100, default 10).
    #[arg(long, allow_negative_numbers = true)]
    limit: Option<String>,
    /// Zero-based result offset. Use the response's next offset to paginate.
    #[arg(long, allow_negative_numbers = true)]
    offset: Option<String>,
    /// Preparation wait (0-210000 ms, default 30000).
    #[arg(long, allow_negative_numbers = true)]
    wait: Option<String>,
    /// Emit JSON.
    #[arg(long)]
    json: bool,
}

#[derive(Args)]
#[command(
    after_help = "Use the exact reference from an active search continuation. Completed, deferred, timed-out, and failed sessions do not offer a status action."
)]
pub(crate) struct SearchStatusArgs {
    /// Search reference returned by an earlier search.
    search_ref: String,
    /// Progress wait (0-210000 ms, default 30000).
    #[arg(long, allow_negative_numbers = true)]
    wait: Option<String>,
    /// Emit JSON.
    #[arg(long)]
    json: bool,
}

impl SearchArgs {
    pub(crate) async fn run(self, auto_login: Option<AutoLogin>) -> ExitCode {
        let format = output_format(self.json);
        let options = cli_options();
        let query = match self
            .input()
            .and_then(|input| input.prepare(SearchSyntax::Cli))
        {
            Ok(query) => query,
            Err(error) => return print_result(Err(error), format, options, false),
        };
        if let Some(auto_login) = auto_login
            && let Err(exit) = auto_login.run().await
        {
            return exit;
        }
        let result = match search_client().await {
            Ok(api) => query.run(&api, format, options).await,
            Err(error) => Err(error),
        };
        print_result(result, format, options, false)
    }

    fn input(self) -> Result<SearchInput, Failure> {
        Ok(SearchInput {
            query: self.query,
            target: None,
            targets: self.targets,
            source: self.source.filter(|source| !source.is_empty()),
            public_only: self.public.then_some(true),
            allow_partial_results: (self.allow_partial || self.no_allow_partial)
                .then_some(!self.no_allow_partial),
            limit: parse_cli_number(self.limit.as_deref(), "--limit", 1, 100)?.map(i64::from),
            offset: parse_cli_number(self.offset.as_deref(), "--offset", 0, i32::MAX as u32)?
                .map(i64::from),
            wait_timeout_ms: wait_value(self.wait.as_deref())?,
            kind: self.kind,
            category: self.category,
            path_prefix: self.path_prefix,
            file_intent: self.intent,
            name: self.name,
            language: self.lang,
        })
    }
}

impl SearchStatusArgs {
    pub(crate) async fn run(self, auto_login: Option<crate::AutoLogin>) -> ExitCode {
        let format = output_format(self.json);
        let options = cli_options();
        let query = wait_value(self.wait.as_deref()).and_then(|wait_timeout_ms| {
            SearchStatusInput {
                search_ref: self.search_ref,
                wait_timeout_ms,
            }
            .prepare(SearchSyntax::Cli)
        });
        if let Err(exit) = crate::AutoLogin::after_validation(auto_login, &query).await {
            return exit;
        }
        let result = async { query?.run(&search_client().await?, format, options).await }.await;
        print_result(result, format, options, true)
    }
}

fn parse_search_source(value: &str) -> Result<String, String> {
    let source = value.to_ascii_lowercase();
    if matches!(source.as_str(), "" | "docs" | "code" | "symbol") {
        Ok(source)
    } else {
        Err(format!(
            "Unsupported source '{value}'. Expected docs, code, or symbol."
        ))
    }
}

fn wait_value(raw: Option<&str>) -> Result<Option<i64>, Failure> {
    Ok(parse_cli_number(raw, "--wait", 0, MAX_SEARCH_WAIT_TIMEOUT_MS)?.map(i64::from))
}

fn output_format(json: bool) -> Format {
    if json { Format::Json } else { Format::Text }
}

fn cli_options() -> SearchTextOptions {
    SearchTextOptions {
        syntax: SearchSyntax::Cli,
        width: crate::terminal::stdout_width(80),
        color: crate::terminal::stdout_color(),
    }
}

async fn search_client() -> Result<ApiClient, Failure> {
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    client(environment, credential)
}

fn print_result(
    result: Result<SearchOutcome, Failure>,
    format: Format,
    options: SearchTextOptions,
    status: bool,
) -> ExitCode {
    match result {
        Ok(result) => {
            if writeln!(stdout().lock(), "{}", render(&result, format, options)).is_ok() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Err(mut error) => {
            crate::auth::add_terms_action(&mut error);
            crate::ref_retry::cli(&mut error);
            if format == Format::Json {
                eprintln!("{}", error.json());
            } else {
                eprintln!("{}", error_text(&error, options.width));
                if status && error.code == "NOT_FOUND" {
                    eprintln!(
                        "  Search sessions expire; run `githits search ...` to start a new one."
                    );
                }
            }
            ExitCode::FAILURE
        }
    }
}

pub(crate) async fn execute(input: SearchInput, format: Format) -> Result<SearchOutcome, Failure> {
    let query = input.prepare(SearchSyntax::Mcp)?;
    query
        .run(
            &search_client().await?,
            format,
            SearchTextOptions::default(),
        )
        .await
}

pub(crate) async fn execute_status(
    input: SearchStatusInput,
    format: Format,
) -> Result<SearchOutcome, Failure> {
    let query = input.prepare(SearchSyntax::Mcp)?;
    query
        .run(
            &search_client().await?,
            format,
            SearchTextOptions::default(),
        )
        .await
}

pub(crate) fn render(
    outcome: &SearchOutcome,
    format: Format,
    options: SearchTextOptions,
) -> String {
    match format {
        Format::Json => outcome.json().to_string(),
        Format::Text => outcome.text(options),
    }
}

#[cfg(test)]
mod tests {
    use clap::Parser;

    #[test]
    fn search_cli_treats_an_explicit_empty_source_as_automatic_selection() {
        let cli = crate::Cli::try_parse_from([
            "githits",
            "search",
            "router",
            "--in",
            "npm:express",
            "--source",
            "",
        ])
        .unwrap();
        let crate::Command::Search(args) = cli.command else {
            panic!("expected search command");
        };
        assert!(args.input().unwrap().source.is_none());
    }

    #[test]
    fn search_cli_preserves_the_last_partial_results_flag() {
        for (flags, expected) in [
            (vec![], None),
            (vec!["--allow-partial"], Some(true)),
            (vec!["--allow-partial", "--no-allow-partial"], Some(false)),
            (vec!["--no-allow-partial", "--allow-partial"], Some(true)),
        ] {
            let cli = crate::Cli::try_parse_from(
                ["githits", "search", "router", "--in", "npm:express"]
                    .into_iter()
                    .chain(flags),
            )
            .unwrap();
            let crate::Command::Search(args) = cli.command else {
                panic!("expected search command");
            };
            assert_eq!(args.input().unwrap().allow_partial_results, expected);
        }
    }

    #[test]
    fn search_cli_reports_numeric_errors_in_option_order() {
        for (limit, offset, expected) in [
            (
                "0",
                "-1",
                "--limit expects an integer between 1 and 100. Got '0'.",
            ),
            (
                "1",
                "-1",
                "--offset expects an integer between 0 and 2147483647. Got '-1'.",
            ),
            (
                "1",
                "0",
                "--wait expects an integer between 0 and 210000. Got '210001'.",
            ),
        ] {
            let cli = crate::Cli::try_parse_from([
                "githits",
                "search",
                "router",
                "--in",
                "npm:express",
                "--limit",
                limit,
                "--offset",
                offset,
                "--wait",
                "210001",
            ])
            .unwrap();
            let crate::Command::Search(args) = cli.command else {
                panic!("expected search command");
            };
            assert_eq!(args.input().unwrap_err().message, expected);
        }
    }
}
