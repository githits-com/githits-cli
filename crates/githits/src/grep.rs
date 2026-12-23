use crate::{Failure, client, configuration, error_text};
use clap::{ArgMatches, Args};
use githits_tools::{
    Format, GrepInput, GrepInputTarget, GrepPathSelector, GrepPatternType, GrepSelectorKind,
    GrepSyntax, GrepTextOptions, MAX_GREP_CONTEXT_INPUT, MAX_GREP_WAIT_TIMEOUT_MS,
    format_grep_error, is_site_grep_target,
};
use std::io::{Write, stdout};
use std::process::ExitCode;

#[derive(Args)]
#[command(
    args_override_self = true,
    after_help = r"Search indexed code and docs. Defaults are case-sensitive RE2 regex, zero
context and all repository files. Package hosted docs are independent of
repository filters. Use -- before a pattern starting with a dash.

foo|bar alternates; foo\|bar matches a literal pipe. Lookaround and
backreferences are unsupported. Content-index regex needs literal text, while
a single exact-file route accepts anchorless regex. A path selector alone
does not guarantee that route. Quote shell patterns:
  githits grep 'foo|bar' npm:express
  githits grep 'foo\|bar' npm:express

Context is capped at 10 lines per side. --limit sets a global page cap.
For one file use --path lib/express.js. For a directory use --path-prefix lib/."
)]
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

    pub(crate) async fn run(self, auto_login: Option<crate::AutoLogin>) -> ExitCode {
        let width = crate::terminal::stdout_width(80);
        let options = GrepTextOptions {
            width,
            color: crate::terminal::stdout_color(),
            syntax: GrepSyntax::Cli,
        };
        let json = self.json;
        let target = (self.targets.len() == 1).then(|| self.targets[0].clone());
        let search = self
            .input()
            .and_then(|input| input.prepare(GrepSyntax::Cli));
        if let Err(exit) = crate::AutoLogin::after_validation(auto_login, &search).await {
            return exit;
        }
        let result = async {
            let search = search?;
            let environment = crate::Environment::from_env()?;
            let credential = environment.credential().await?;
            let api = client(environment, credential)?;
            if let Some(notice) = search.text_notice() {
                eprintln!("{notice}");
            }
            search.run(&api, options).await
        }
        .await;
        match result {
            Ok(text) if writeln!(stdout().lock(), "{text}").is_ok() => ExitCode::SUCCESS,
            Ok(_) => ExitCode::FAILURE,
            Err(mut error) => {
                crate::auth::add_terms_action(&mut error);
                crate::ref_retry::cli(&mut error);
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
}

pub(crate) async fn execute_mcp(
    input: GrepInput,
    options: GrepTextOptions,
) -> Result<String, Failure> {
    let search = input.prepare(GrepSyntax::Mcp)?;
    let environment = crate::Environment::from_env()?;
    let token = environment.credential().await?;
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Cli, Command};
    use clap::{CommandFactory, FromArgMatches};

    fn parse(operands: &[&str]) -> GrepArgs {
        let matches = Cli::command()
            .try_get_matches_from(
                ["githits", "grep", "router"]
                    .into_iter()
                    .chain(operands.iter().copied()),
            )
            .unwrap();
        let Command::Grep(mut args) = Cli::from_arg_matches(&matches).unwrap().command else {
            unreachable!();
        };
        args.order_selectors(matches.subcommand_matches("grep").unwrap());
        *args
    }

    #[test]
    fn mixed_targets_keep_selector_order_and_side_context_controls() {
        let input = parse(&[
            "npm:express",
            "site:expressjs.com/en",
            "--glob",
            "g*",
            "--path",
            "a.js",
            "--path-prefix",
            "lib/",
            "--path",
            "b.js",
            "--corpus",
            "source",
            "-C",
            "3",
            "-A",
            "1",
        ])
        .input()
        .unwrap();
        let scopes = &input.targets;
        assert_eq!(scopes[0].target, "npm:express");
        assert_eq!(scopes[0].corpus.as_deref(), Some("source"));
        assert_eq!(
            scopes[0]
                .path_selectors
                .iter()
                .map(|selector| (selector.kind, selector.value.as_str()))
                .collect::<Vec<_>>(),
            [
                (GrepSelectorKind::Glob, "g*"),
                (GrepSelectorKind::Exact, "a.js"),
                (GrepSelectorKind::Prefix, "lib/"),
                (GrepSelectorKind::Exact, "b.js")
            ]
        );
        assert_eq!(scopes[1].target, "site:expressjs.com/en");
        assert!(scopes[1].corpus.is_none());
        assert!(scopes[1].path_selectors.is_empty());
        assert_eq!(input.context_lines_before, Some(3));
        assert_eq!(input.context_lines_after, Some(1));

        let input = parse(&["npm:express", "-C", "3", "-B", "2"])
            .input()
            .unwrap();
        assert_eq!(input.context_lines_before, Some(2));
        assert_eq!(input.context_lines_after, Some(3));
    }

    #[test]
    fn site_only_targets_reject_source_flags() {
        let error = parse(&["site:expressjs.com/en", "--path", "a.js"])
            .input()
            .unwrap_err();
        assert_eq!(
            error.message,
            "Source flags require a package or repository operand."
        );
    }
}
