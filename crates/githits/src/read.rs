use crate::{Environment, Failure, client, configuration, error_text, parse_cli_number};
use clap::Args;
use githits_tools::{
    Format, MAX_READ_LINE, MAX_READ_WAIT_TIMEOUT_MS, ReadInput, ReadSyntax, ReadTextOptions,
    is_exact_file,
};
use std::{
    io::{Write, stdout},
    process::ExitCode,
};

#[derive(Args)]
#[command(
    after_help = "Read a known symbol with --selector or target#symbol. Line bounds do not
disambiguate symbols. For docs URLs, a fragment selects a heading and its
subsections. Explicit line bounds override that selection. Hosted pages can
change between reads. Use list for directories."
)]
pub(crate) struct ReadArgs {
    /// Docs locator, compact package/repository target, or path with --repo-url.
    target_or_path: Option<String>,
    /// Exact target-relative path.
    path: Option<String>,
    /// Repository URL addressing.
    #[arg(long)]
    repo_url: Option<String>,
    /// Git ref for --repo-url (code only).
    #[arg(long)]
    git_ref: Option<String>,
    /// Code symbol or logical documentation heading ID.
    #[arg(long)]
    selector: Option<String>,
    /// Treat the entire path as literal, including a :line suffix.
    #[arg(long)]
    literal_path: bool,
    /// N, N-M, N-, or -M (1-based, inclusive).
    #[arg(long, allow_negative_numbers = true)]
    lines: Option<String>,
    /// Starting line (alternative to --lines).
    #[arg(long, allow_negative_numbers = true)]
    start: Option<String>,
    /// Ending line (alternative to --lines).
    #[arg(long, allow_negative_numbers = true)]
    end: Option<String>,
    /// Indexing wait (0-210000 ms, default 30000).
    #[arg(long, allow_negative_numbers = true)]
    wait: Option<String>,
    /// Show metadata and line numbers.
    #[arg(short, long)]
    verbose: bool,
    /// Emit the JSON envelope.
    #[arg(long)]
    pub(crate) json: bool,
}

impl ReadArgs {
    pub(crate) async fn run(self, auto_login: Option<crate::AutoLogin>) -> ExitCode {
        let options = ReadTextOptions {
            syntax: ReadSyntax::Cli,
            verbose: self.verbose,
            width: crate::terminal::stdout_width(0),
            color: crate::terminal::stdout_color(),
        };
        let json = self.json;
        let read = self
            .input()
            .and_then(|input| input.prepare(ReadSyntax::Cli));
        if let Err(exit) = crate::AutoLogin::after_validation(auto_login, &read).await {
            return exit;
        }
        let target = read.as_ref().ok().map(|q| q.target().to_owned());
        let result = async {
            let read = read?;
            let environment = crate::Environment::from_env()?;
            let credential = environment.credential().await?;
            let api = client(environment, credential)?;
            read.run(&api, options).await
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
            Err(mut error) => {
                crate::auth::add_terms_action(&mut error);
                crate::ref_retry::cli(&mut error);
                if json {
                    eprintln!("{}", error.json());
                } else if error.code == "INDEXING"
                    && let Some(target) = target
                {
                    eprintln!(
                        "{}",
                        githits_tools::format_read_indexing(&error, &target, options.width)
                    );
                } else {
                    eprintln!("{}", error_text(&error, options.width));
                }
                ExitCode::FAILURE
            }
        }
    }

    fn input(self) -> Result<ReadInput, Failure> {
        let compact = self.repo_url.is_none();
        let (target, mut path) = match self.repo_url {
            Some(url) => {
                if self.path.is_some() {
                    let message = if self.selector.is_some() {
                        "In --repo-url mode, pass at most one <path> positional."
                    } else {
                        "In --repo-url mode, pass only the <path> positional — the package spec is replaced by --repo-url."
                    };
                    return Err(configuration(message));
                }
                if self.selector.is_none()
                    && self
                        .target_or_path
                        .as_ref()
                        .is_none_or(|path| path.trim().is_empty())
                {
                    return Err(configuration(
                        "A <path> argument is required — pass the path to the file within the package or repo.",
                    ));
                }
                githits_tools::validate_repository_target(&url)?;
                let target = match self.git_ref {
                    Some(reference) if !reference.is_empty() => format!("{url}@{reference}"),
                    _ => url,
                };
                (target, self.target_or_path)
            }
            None => {
                if self.git_ref.is_some() {
                    return Err(configuration(
                        "Provide either a compact target or --repo-url with optional --git-ref, not both.",
                    ));
                }
                (self.target_or_path.unwrap_or_default(), self.path)
            }
        };
        let exact_file = is_exact_file(&target, path.as_deref(), self.selector.as_deref());
        let path_range = if exact_file && !self.literal_path {
            split_path_range(&mut path)?
        } else {
            None
        };
        let has_bounds = self.start.is_some() || self.end.is_some();
        if (self.lines.is_some() || path_range.is_some()) && has_bounds {
            return Err(configuration(if exact_file {
                "Use one line-range form only — path:start-end, --lines, or --start / --end. Pick one."
            } else {
                "Use --lines or --start / --end, not both."
            }));
        }
        if self.lines.is_some() && path_range.is_some() {
            return Err(configuration(
                "Use one line-range form only — path:start-end or --lines. Pick one.",
            ));
        }
        let (start, end) = if let Some((start, end)) = path_range {
            (Some(start), Some(end))
        } else if let Some(value) = self.lines.as_deref() {
            let (start, end) = parse_lines(value)?;
            (
                start.or_else(|| (exact_file && end.is_some()).then_some(1)),
                end,
            )
        } else {
            (
                parse_cli_number(self.start.as_deref(), "--start", 1, MAX_READ_LINE)?,
                parse_cli_number(self.end.as_deref(), "--end", 1, MAX_READ_LINE)?,
            )
        };
        if compact && exact_file {
            githits_tools::validate_read_file_target(&target)?;
        }
        Ok(ReadInput {
            target,
            path,
            selector: self.selector,
            start_line: start.map(f64::from),
            end_line: end.map(f64::from),
            wait_timeout_ms: parse_cli_number(
                self.wait.as_deref(),
                "--wait",
                0,
                MAX_READ_WAIT_TIMEOUT_MS,
            )?
            .map(f64::from),
            format: if self.json {
                Format::Json
            } else {
                Format::Text
            },
        })
    }
}

fn split_path_range(path: &mut Option<String>) -> Result<Option<(u32, u32)>, Failure> {
    let Some(path_with_range) = path.as_deref() else {
        return Ok(None);
    };
    let Some((file, range)) = path_with_range.rsplit_once(':') else {
        return Ok(None);
    };
    let (start, end) = range.split_once('-').unwrap_or((range, ""));
    if start.is_empty()
        || !start
            .bytes()
            .chain(end.bytes())
            .all(|byte| byte.is_ascii_digit())
    {
        return Ok(None);
    }
    if file.trim().is_empty() {
        return Err(configuration(&format!(
            "Invalid path with range: '{path_with_range}'. Use <path>:<start>-<end>."
        )));
    }
    let start = positive_line(start, "path range start")?;
    let end = if end.is_empty() {
        start
    } else {
        positive_line(end, "path range end")?
    };
    if start > end {
        return Err(configuration(&format!(
            "Path range is reversed: {start} > {end}."
        )));
    }
    *path = Some(file.to_owned());
    Ok(Some((start, end)))
}

fn parse_lines(raw: &str) -> Result<(Option<u32>, Option<u32>), Failure> {
    let bad_syntax = || configuration("--lines: use N, N-M, N-, or -M (positive integers).");
    let range = raw.trim();
    if range.is_empty() {
        return Err(bad_syntax());
    }
    let Some((start, end)) = range.split_once('-') else {
        let line = positive_line(range, "--lines line")?;
        return Ok((Some(line), Some(line)));
    };
    let (start, end) = (start.trim(), end.trim());
    if start.is_empty() && end.is_empty() {
        return Err(bad_syntax());
    }
    let start = (!start.is_empty())
        .then(|| positive_line(start, "--lines start"))
        .transpose()?;
    let end = (!end.is_empty())
        .then(|| positive_line(end, "--lines end"))
        .transpose()?;
    if let (Some(start), Some(end)) = (start, end)
        && start > end
    {
        return Err(configuration(&format!(
            "--lines range is reversed: {start} > {end}."
        )));
    }
    Ok((start, end))
}

fn positive_line(raw: &str, name: &str) -> Result<u32, Failure> {
    if !raw.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(configuration(&format!(
            "{name}: positive integer required. Got '{raw}'."
        )));
    }
    let Ok(value) = raw.parse::<u32>() else {
        return Err(configuration(&format!(
            "{name}: maximum {MAX_READ_LINE}. Got '{raw}'."
        )));
    };
    if value == 0 {
        return Err(configuration(&format!("{name}: minimum 1. Got '{raw}'.")));
    }
    if value > MAX_READ_LINE {
        return Err(configuration(&format!(
            "{name}: maximum {MAX_READ_LINE}. Got '{raw}'."
        )));
    }
    Ok(value)
}

pub(crate) async fn execute(input: ReadInput, options: ReadTextOptions) -> Result<String, Failure> {
    let read = input.prepare(options.syntax)?;
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    read.run(&client(environment, credential)?, options).await
}

#[cfg(test)]
mod tests {
    use crate::{Cli, Command};
    use clap::Parser;

    fn input(args: &[&str]) -> Result<super::ReadInput, super::Failure> {
        let cli = Cli::try_parse_from(["githits", "read"].into_iter().chain(args.iter().copied()))
            .expect("CLI grammar");
        let Command::Read(read) = cli.command else {
            panic!("expected read command")
        };
        read.input()
    }

    #[test]
    fn exact_read_ranges_keep_shorthand_and_literal_operands_distinct() {
        for (args, path, start, end) in [
            (
                vec!["npm:demo", "src/a.ts:2-9"],
                "src/a.ts",
                Some(2.0),
                Some(9.0),
            ),
            (
                vec!["npm:demo", "src/a.ts:4-"],
                "src/a.ts",
                Some(4.0),
                Some(4.0),
            ),
            (
                vec!["npm:demo", "src/a.ts:9", "--literal-path"],
                "src/a.ts:9",
                None,
                None,
            ),
            (
                vec!["npm:demo", "src/a.ts", "--lines", "2"],
                "src/a.ts",
                Some(2.0),
                Some(2.0),
            ),
            (
                vec!["npm:demo", "src/a.ts", "--lines", "2-"],
                "src/a.ts",
                Some(2.0),
                None,
            ),
            (
                vec!["npm:demo", "src/a.ts", "--lines", "-9"],
                "src/a.ts",
                Some(1.0),
                Some(9.0),
            ),
            (
                vec!["npm:demo", "src/a.ts", "--start", "2", "--end", "9"],
                "src/a.ts",
                Some(2.0),
                Some(9.0),
            ),
            (
                vec!["site:docs.test/en", "/a:9", "--lines", "-3"],
                "/a:9",
                None,
                Some(3.0),
            ),
        ] {
            let parsed = input(&args).unwrap();
            assert_eq!(parsed.path.as_deref(), Some(path), "{args:?}");
            assert_eq!(
                (parsed.start_line, parsed.end_line),
                (start, end),
                "{args:?}"
            );
        }
    }

    #[test]
    fn read_repo_flags_and_conflicting_ranges_validate_before_transport() {
        let parsed = input(&[
            "--repo-url",
            "https://github.com/example/demo",
            "--git-ref",
            "v1",
            "--wait",
            "210000",
            "--",
            "-path",
        ])
        .unwrap();
        assert_eq!(parsed.target, "https://github.com/example/demo@v1");
        assert_eq!(parsed.path.as_deref(), Some("-path"));
        assert_eq!(parsed.wait_timeout_ms, Some(210000.0));
        assert_eq!(
            input(&["npm:demo", "src/a.ts", "--wait", "-0"])
                .unwrap()
                .wait_timeout_ms,
            Some(0.0),
        );
        for (args, message) in [
            (
                vec!["npm:demo", "src/a.ts:2-9", "--lines", "2"],
                "Use one line-range form only",
            ),
            (
                vec!["npm:demo", "src/a.ts", "--end", "3", "--lines", "2"],
                "Use one line-range form only",
            ),
            (vec!["npm:demo", "src/a.ts:9-2"], "Path range is reversed"),
            (
                vec!["npm:demo", "src/a.ts", "--wait", "210001"],
                "--wait expects an integer between 0 and 210000",
            ),
            (
                vec!["npm:demo", "src/a.ts", "--lines", "2147483648"],
                "--lines line: maximum 2147483647",
            ),
        ] {
            assert!(
                input(&args).unwrap_err().message.starts_with(message),
                "{args:?}"
            );
        }
    }
}
