use crate::{Failure, client, configuration, error_text};
use clap::{ArgMatches, Args};
use githits_tools::{
    Format, GrepInput, GrepInputTarget, GrepPathSelector, GrepPatternType, GrepSelectorKind,
    GrepSyntax, GrepTextOptions, MAX_GREP_CONTEXT_INPUT, MAX_GREP_WAIT_TIMEOUT_MS,
    format_grep_error, is_site_grep_target,
};
use std::io::{IsTerminal, Write, stdout};
use std::process::ExitCode;

#[derive(Args)]
#[command(args_override_self = true)]
pub(crate) struct GrepArgs {
    /// RE2 regex, or literal with -F.
    pattern: String,
    /// Ordered package, repository, or site targets.
    #[arg(required = true)]
    targets: Vec<String>,
    /// Match a literal string.
    #[arg(short = 'F', long)]
    fixed_strings: bool,
    /// Ignore case (Unicode folding).
    #[arg(short = 'i', long, overrides_with = "case_sensitive")]
    ignore_case: bool,
    /// Match case sensitively.
    #[arg(short = 's', long, overrides_with = "ignore_case")]
    case_sensitive: bool,
    /// Lines after each match.
    #[arg(short = 'A', long, allow_hyphen_values = true)]
    after_context: Vec<String>,
    /// Lines before each match.
    #[arg(short = 'B', long, allow_hyphen_values = true)]
    before_context: Vec<String>,
    /// Lines on both sides. -A and -B override their respective side.
    #[arg(short = 'C', long, allow_hyphen_values = true)]
    context: Vec<String>,
    /// Exact source path, applied to all source targets. Repeatable.
    #[arg(long, allow_hyphen_values = true)]
    path: Vec<String>,
    /// Source path prefix. Repeatable.
    #[arg(long, allow_hyphen_values = true)]
    path_prefix: Vec<String>,
    /// Source path glob. Repeatable.
    #[arg(long, allow_hyphen_values = true)]
    glob: Vec<String>,
    /// Repository files: source, documentation, or all (default all).
    #[arg(long, allow_hyphen_values = true)]
    corpus: Option<String>,
    /// Global match cap from 1 to 1000.
    #[arg(long, allow_hyphen_values = true)]
    limit: Option<String>,
    /// Continue with the same ordered operands and controls.
    #[arg(long, allow_hyphen_values = true)]
    cursor: Option<String>,
    #[arg(long, allow_hyphen_values = true, help = format!("Wait for target preparation (0-{MAX_GREP_WAIT_TIMEOUT_MS} ms, default 30000)"))]
    wait: Option<String>,
    /// Emit the detailed JSON page.
    #[arg(long)]
    json: bool,
    #[arg(skip)]
    selectors: Vec<GrepPathSelector>,
}

impl GrepArgs {
    pub(crate) fn order_selectors(&mut self, matches: &ArgMatches) {
        let mut selectors = Vec::new();
        for (name, kind, paths) in [
            ("path", GrepSelectorKind::Exact, &mut self.path),
            (
                "path_prefix",
                GrepSelectorKind::Prefix,
                &mut self.path_prefix,
            ),
            ("glob", GrepSelectorKind::Glob, &mut self.glob),
        ] {
            selectors.extend(
                matches.indices_of(name).into_iter().flatten().zip(
                    std::mem::take(paths)
                        .into_iter()
                        .map(|value| GrepPathSelector { kind, value }),
                ),
            );
        }
        selectors.sort_unstable_by_key(|(index, _)| *index);
        self.selectors = selectors
            .into_iter()
            .map(|(_, selector)| selector)
            .collect();
    }

    fn input(self) -> Result<GrepInput, Failure> {
        let symmetric = context(&self.context, "--context")?;
        let before = context(&self.before_context, "--before-context")?.or(symmetric);
        let after = context(&self.after_context, "--after-context")?.or(symmetric);
        if (self.corpus.is_some() || !self.selectors.is_empty())
            && self
                .targets
                .iter()
                .all(|target| is_site_grep_target(target))
        {
            return Err(configuration(
                "Source flags require a package or repository operand.",
            ));
        }
        Ok(GrepInput {
            targets: self
                .targets
                .into_iter()
                .map(|target| {
                    let site = is_site_grep_target(&target);
                    GrepInputTarget {
                        target,
                        corpus: if site { None } else { self.corpus.clone() },
                        path_selectors: if site {
                            Vec::new()
                        } else {
                            self.selectors.clone()
                        },
                    }
                })
                .collect(),
            pattern: self.pattern,
            pattern_type: self.fixed_strings.then_some(GrepPatternType::Literal),
            ignore_case: self.ignore_case && !self.case_sensitive,
            context_lines_before: before,
            context_lines_after: after,
            max_matches: self.limit.as_deref().map(number),
            cursor: self.cursor,
            wait_timeout_ms: self.wait.as_deref().map(number),
            format: if self.json {
                Format::Json
            } else {
                Format::Text
            },
        })
    }

    pub(crate) async fn run(self) -> ExitCode {
        let width = terminal_size::terminal_size_of(stdout())
            .map_or(80, |(terminal_size::Width(width), _)| width.into());
        let options = GrepTextOptions {
            width,
            color: stdout().is_terminal() && std::env::var_os("NO_COLOR").is_none(),
            syntax: GrepSyntax::Cli,
        };
        let json = self.json;
        let target = (self.targets.len() == 1).then(|| self.targets[0].clone());
        match self.execute(options).await {
            Ok(text) if writeln!(stdout().lock(), "{text}").is_ok() => ExitCode::SUCCESS,
            Ok(_) => ExitCode::FAILURE,
            Err(error) => {
                if json {
                    eprintln!("{}", error.json());
                } else if matches!(error.code, "AUTH_REQUIRED" | "REAUTH_REQUIRED") {
                    eprintln!("{}", error_text(&error, width));
                } else {
                    eprintln!("{}", format_grep_error(&error, target.as_deref(), options));
                }
                ExitCode::FAILURE
            }
        }
    }
    async fn execute(self, options: GrepTextOptions) -> Result<String, Failure> {
        // The CLI checks authentication before validating the search controls.
        let environment = crate::Environment::from_env()?;
        let token = environment.credential()?;
        let search = self.input()?.prepare(GrepSyntax::Cli)?;
        let api = client(environment, token)?;
        if let Some(notice) = search.text_notice() {
            eprintln!("{notice}");
        }
        search.run(&api, options).await
    }
}

pub(crate) async fn execute_mcp(
    input: GrepInput,
    options: GrepTextOptions,
) -> Result<String, Failure> {
    let search = input.prepare(GrepSyntax::Mcp)?;
    let environment = crate::Environment::from_env()?;
    let token = environment.credential()?;
    let api = client(environment, token)?;
    search.run(&api, options).await
}

fn number(value: &str) -> i64 {
    let value = value.trim();
    if value.bytes().all(|byte| byte.is_ascii_digit()) {
        value.parse().unwrap_or(-1)
    } else {
        -1
    }
}

fn context(values: &[String], name: &str) -> Result<Option<i64>, Failure> {
    let mut last = None;
    for value in values {
        let number = number(value);
        if !(0..=MAX_GREP_CONTEXT_INPUT).contains(&number) {
            return Err(configuration(&format!(
                "{name}: nonnegative safe integer required. Got {}.",
                serde_json::json!(value)
            )));
        }
        last = Some(number);
    }
    Ok(last)
}
