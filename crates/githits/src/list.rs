use crate::{Environment, Failure, client, configuration, error_text};
use clap::Args;
use githits_tools::{
    Format, ListInput, ListSyntax, ListTextOptions, MAX_LIST_WAIT_TIMEOUT_MS, format_list_error,
};
use std::io::{IsTerminal, Write, stdout};
use std::{env, process::ExitCode};

#[derive(Args)]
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
    pub(crate) async fn run(self) -> ExitCode {
        let options = ListTextOptions {
            syntax: ListSyntax::Cli,
            silent: self.silent,
            width: terminal_size::terminal_size_of(stdout())
                .map_or(0, |(terminal_size::Width(width), _)| width.into()),
            color: stdout().is_terminal() && env::var_os("NO_COLOR").is_none(),
        };
        let json = self.json;
        let target = self.target.clone();
        match self.execute(options).await {
            Ok(output) => {
                if output.is_empty() || writeln!(stdout().lock(), "{output}").is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(error) => {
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

    async fn execute(self, options: ListTextOptions) -> Result<String, Failure> {
        let environment = Environment::from_env()?;
        let credential = environment.credential()?;
        let list = self.input()?.prepare(ListSyntax::Cli)?;
        list.run(&client(environment, credential)?, options).await
    }

    fn input(self) -> Result<ListInput, Failure> {
        Ok(ListInput {
            target: self.target,
            paths: self.paths,
            recursive: self.recursive.then_some(true),
            file_types: self.file_types,
            languages: self.languages,
            intents: self.intents,
            limit: number(self.limit, "--limit", 1, 500)?,
            after: self.after,
            wait_timeout_ms: number(self.wait, "--wait", 0, MAX_LIST_WAIT_TIMEOUT_MS)?,
            format: if self.json {
                Format::Json
            } else {
                Format::Text
            },
        })
    }
}

fn number(raw: Option<String>, field: &str, min: u32, max: u32) -> Result<Option<i64>, Failure> {
    raw.map(|raw| {
        let value = raw.trim();
        if value.bytes().all(|byte| byte.is_ascii_digit())
            && let Ok(value) = value.parse::<i64>()
        {
            return Ok(value);
        }
        Err(configuration(&format!(
            "{field} must be an integer from {min} to {max}."
        )))
    })
    .transpose()
}

pub(crate) async fn execute(input: ListInput, options: ListTextOptions) -> Result<String, Failure> {
    let list = input.prepare(options.syntax)?;
    let environment = Environment::from_env()?;
    let credential = environment.credential()?;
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
        let input = args.input().unwrap();
        assert_eq!(input.wait_timeout_ms, Some(210000));
        assert!(input.prepare(ListSyntax::Cli).is_ok());
    }
}
