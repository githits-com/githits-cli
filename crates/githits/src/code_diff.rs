use crate::{AutoLogin, Environment, Failure, client, configuration, error_text, parse_cli_number};
use clap::Args;
use githits_tools::{
    CodeDiffMcpInput, CodeDiffOptions, CodeDiffQuery, CodeDiffTerminalOptions, CodeDiffView,
    Format, code_diff_retry, format_code_diff_error,
};
use serde_json::json;
use std::{
    env,
    io::{Write, stderr, stdout},
    process::ExitCode,
};

#[derive(Args)]
#[command(
    override_usage = "githits code diff [options] <target> <from>..<to> [-- <path-glob>]\n       githits code diff [options] --repo-url <url> <from>..<to> [-- <path-glob>]",
    after_help = concat!(
        "Diffs cover the entire repository, including for package targets. Versions and refs belong in the range.\n",
        "After `--`, pass one repository-relative glob. Use `*`, `?`, or a whole `**` path component.\n",
        "A backslash escapes the next non-slash character. Use two dots for a left-to-right comparison.\n",
        "Empty diffs exit 0. Suppressed patch output exits 1. Raw diffs do not prove upgrade safety."
    )
)]
pub(crate) struct CodeDiffArgs {
    /// Target, or range when --repo-url is specified.
    first: Option<String>,
    /// Range, or path glob when --repo-url is specified.
    second: Option<String>,
    /// Repository-relative glob after --.
    third: Option<String>,
    /// Public GitHub, GitLab, or Codeberg repository URL.
    #[arg(long)]
    repo_url: Option<String>,
    /// Emit bounded patches (default).
    #[arg(short, long)]
    patch: bool,
    /// Emit per-file line statistics.
    #[arg(long)]
    stat: bool,
    /// Emit changed paths only.
    #[arg(long)]
    name_only: bool,
    /// Emit change status and path.
    #[arg(long)]
    name_status: bool,
    /// Maximum relevance-ranked returned files (1-300).
    #[arg(long, allow_negative_numbers = true)]
    max_files: Option<String>,
    /// Maximum aggregate patch bytes (1024-2097152; patch view only).
    #[arg(long, allow_negative_numbers = true)]
    max_patch_bytes: Option<String>,
    /// Emit exact resolution and scope diagnostics.
    #[arg(short, long)]
    verbose: bool,
    /// Emit the JSON envelope.
    #[arg(long)]
    json: bool,
}

impl CodeDiffArgs {
    pub(crate) async fn run(self, auto_login: Option<AutoLogin>) -> ExitCode {
        let query = self.prepare();
        if query.is_ok()
            && let Some(auto_login) = auto_login
            && let Err(exit) = auto_login.run().await
        {
            return exit;
        }
        let result = async {
            let query = query?;
            let environment = Environment::from_env()?;
            let credential = environment.credential().await?;
            query
                .run_for(
                    &client(environment, credential)?,
                    if self.json {
                        Format::Json
                    } else {
                        Format::Text
                    },
                )
                .await
        }
        .await;
        match result {
            Ok(result) if self.json => {
                if writeln!(stdout().lock(), "{}", result.json()).is_ok() {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Ok(result) => {
                let output = result.terminal(CodeDiffTerminalOptions {
                    width: crate::terminal::stderr_width(80),
                    color: crate::terminal::stdout_color(),
                    verbose: self.verbose,
                });
                let wrote_stdout = stdout().lock().write_all(output.stdout.as_bytes()).is_ok();
                let wrote_stderr = stderr().lock().write_all(output.stderr.as_bytes()).is_ok();
                if wrote_stderr && wrote_stdout && !output.patch_suppressed {
                    ExitCode::SUCCESS
                } else {
                    ExitCode::FAILURE
                }
            }
            Err(mut error) => {
                crate::auth::add_terms_action(&mut error);
                if let Some(retry) = code_diff_retry(&error)
                    && let Some(range) = if self.repo_url.is_some() {
                        self.first.as_deref()
                    } else {
                        self.second.as_deref()
                    }
                    && let Some(action) =
                        retry.cli_action(&env::args().skip(1).collect::<Vec<_>>(), range)
                    && let Some(details) = &mut error.details
                {
                    details["action"] = json!(action);
                }
                if self.json {
                    eprintln!("{}", error.json());
                } else if matches!(error.code, "AUTH_REQUIRED" | "REAUTH_REQUIRED") {
                    eprintln!("{}", error_text(&error, 80));
                } else {
                    eprintln!(
                        "{}",
                        format_code_diff_error(&error, true, crate::terminal::stderr_width(80))
                    );
                }
                ExitCode::FAILURE
            }
        }
    }

    fn prepare(&self) -> Result<CodeDiffQuery, Failure> {
        let (target, range, path_glob) = self.positionals()?;
        if let Some(glob) = path_glob {
            let mut args = env::args().rev();
            if args.next().as_deref() != Some(glob) || args.next().as_deref() != Some("--") {
                return Err(configuration(
                    "Pass the repository-relative <path-glob> after `--`.",
                ));
            }
        }
        let mut views = [
            (self.patch, CodeDiffView::Patch),
            (self.stat, CodeDiffView::Stat),
            (self.name_only, CodeDiffView::NameOnly),
            (self.name_status, CodeDiffView::NameStatus),
        ]
        .into_iter()
        .filter_map(|(selected, view)| selected.then_some(view));
        let view = views.next();
        if views.next().is_some() {
            return Err(configuration(
                "Choose only one diff view: --patch, --stat, --name-only, or --name-status.",
            ));
        }
        let options = CodeDiffOptions {
            view,
            path_glob: path_glob.map(str::to_owned),
            max_files: parse_cli_number(self.max_files.as_deref(), "--max-files", 1, 300)?
                .map(i64::from),
            max_patch_bytes: parse_cli_number(
                self.max_patch_bytes.as_deref(),
                "--max-patch-bytes",
                1024,
                2_097_152,
            )?
            .map(i64::from),
        };
        CodeDiffQuery::prepare_cli(target, self.repo_url.as_deref(), range, options)
    }

    fn positionals(&self) -> Result<(Option<&str>, &str, Option<&str>), Failure> {
        let (first, second, third) = (
            self.first.as_deref(),
            self.second.as_deref(),
            self.third.as_deref(),
        );
        if self.repo_url.is_some() {
            if third.is_some() {
                return Err(configuration(
                    "Pass at most one repository-relative <path-glob> after `--`.",
                ));
            }
            let range = first.ok_or_else(|| {
                configuration("A <from>..<to> range is required after --repo-url.")
            })?;
            return Ok((None, range, second));
        }
        let target = first.ok_or_else(|| {
            configuration("An unversioned <target> and <from>..<to> range are required.")
        })?;
        let range = second
            .ok_or_else(|| configuration("A <from>..<to> range is required after the target."))?;
        Ok((Some(target), range, third))
    }
}

pub(crate) async fn execute(input: CodeDiffMcpInput) -> Result<String, Failure> {
    let format = input.format;
    let query = input.prepare()?;
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    let result = query
        .run_for(&client(environment, credential)?, format)
        .await?;
    Ok(match format {
        Format::Json => result.json().to_string(),
        Format::Text => result.mcp_text(),
    })
}
