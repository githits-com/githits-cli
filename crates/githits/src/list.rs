use crate::{Environment, Failure, client, error_text};
use clap::Args;
use githits_tools::{Format, ListInput, ListSyntax, ListTextOptions, format_list_error};
use std::io::{Write, stdout};
use std::process::ExitCode;

#[derive(Args)]
#[command(
    after_help = "Limit recursion to the paths you need. Reuse the returned target-relative
paths with read. If you already know the file or symbol, read it directly."
)]
pub(crate) struct ListArgs {
    /// Package, repository, or hosted-documentation site.
    target: String,
    /// Literal path selectors or glob patterns.
    paths: Vec<String>,
    /// Traverse selected directories recursively.
    #[arg(short = 'R', long)]
    recursive: bool,
    /// Include these file types (repeatable).
    #[arg(long = "file-type")]
    file_types: Vec<String>,
    /// Include these languages (repeatable).
    #[arg(long = "language")]
    languages: Vec<String>,
    /// Include these file intents (repeatable).
    #[arg(long = "intent")]
    intents: Vec<String>,
    /// Maximum entries on the page (1-500).
    #[arg(long, allow_negative_numbers = true)]
    limit: Option<String>,
    /// Continue with an opaque cursor.
    #[arg(long)]
    after: Option<String>,
    /// Preparation wait (0-210000 ms, default 30000).
    #[arg(long, allow_negative_numbers = true)]
    wait: Option<String>,
    /// Emit only paths in text mode.
    #[arg(short, long)]
    silent: bool,
    /// Emit JSON.
    #[arg(long)]
    json: bool,
}

impl ListArgs {
    pub(crate) async fn run(self, auto_login: Option<crate::AutoLogin>) -> ExitCode {
        let options = ListTextOptions {
            syntax: ListSyntax::Cli,
            silent: self.silent,
            width: crate::terminal::stdout_width(0),
            color: crate::terminal::stdout_color(),
        };
        let json = self.json;
        let target = self.target.clone();
        let list = self.input().prepare(ListSyntax::Cli);
        if let Err(exit) = crate::AutoLogin::after_validation(auto_login, &list).await {
            return exit;
        }
        let result = async {
            let list = list?;
            let environment = crate::Environment::from_env()?;
            let credential = environment.credential().await?;
            let api = client(environment, credential)?;
            list.run(&api, options).await
        }
        .await;
        match result {
            Ok(output) => {
                if output.is_empty() || writeln!(stdout().lock(), "{output}").is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(mut error) => {
                crate::auth::add_terms_action(&mut error);
                crate::ref_retry::cli(&mut error);
                if json {
                    eprintln!("{}", error.json());
                } else if error.code == "INDEXING" {
                    eprintln!("{}", format_list_error(&error, &target, options.width));
                } else {
                    eprintln!("{}", error_text(&error, options.width));
                }
                ExitCode::FAILURE
            }
        }
    }

    fn input(self) -> ListInput {
        ListInput {
            target: self.target,
            paths: self.paths,
            recursive: self.recursive.then_some(true),
            file_types: self.file_types,
            languages: self.languages,
            intents: self.intents,
            limit: number(self.limit),
            after: self.after,
            wait_timeout_ms: number(self.wait),
            format: if self.json {
                Format::Json
            } else {
                Format::Text
            },
        }
    }
}

fn number(raw: Option<String>) -> Option<i64> {
    raw.map(|raw| {
        let value = raw.trim();
        if value.bytes().all(|byte| byte.is_ascii_digit())
            && let Ok(parsed) = value.parse::<i64>()
        {
            return parsed;
        }
        // Let shared range validation report malformed numbers in field order.
        i64::MIN
    })
}

pub(crate) async fn execute(input: ListInput, options: ListTextOptions) -> Result<String, Failure> {
    let list = input.prepare(options.syntax)?;
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    list.run(&client(environment, credential)?, options).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[test]
    fn cli_wait_range_preserves_the_upper_bound() {
        let crate::Command::List(args) = crate::Cli::try_parse_from([
            "githits", "list", "npm:demo", "--wait", "210000", "--json",
        ])
        .unwrap()
        .command
        else {
            unreachable!()
        };
        let input = args.input();
        assert_eq!(input.wait_timeout_ms, Some(210000));
        assert!(input.prepare(ListSyntax::Cli).is_ok());
    }
}
