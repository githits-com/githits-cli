mod app_config;
mod attribution;
mod auth;
mod changelog;
mod code_diff;
mod dependencies;
mod doctor;
mod example;
mod grep;
mod list;
mod mcp;
mod mcp_skill;
mod package_report;
mod read;
mod research;
mod resolve;
mod search;
mod service_url;
mod settings;
mod terminal;
mod update_check;
mod upgrade_review;
mod vulnerabilities;

use auth::{AutoLogin, Credential, Environment};
use clap::error::{ContextKind, ErrorKind};
use clap::{ArgMatches, CommandFactory, FromArgMatches, Parser, Subcommand};
use futures_util::{StreamExt, TryStreamExt, stream};
use githits_tools::{
    ApiClient, Format, PkgInfoInput, RequestDiagnostics, Target, TextOptions, ToolError,
    format_pkg_info_batch, format_pkg_info_json, format_text,
};
use serde_json::json;
use std::env;
use std::ffi::OsString;
use std::io::{IsTerminal, Write, stdin, stdout};
use std::process::ExitCode;

#[derive(Parser)]
#[command(version, about = "GitHits CLI")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Manage authentication with GitHits.
    Auth {
        #[command(subcommand)]
        command: auth::AuthCommand,
    },
    Login(auth::LoginArgs),
    /// Remove stored credentials.
    #[command(long_about = "Remove stored credentials.

Clears all locally stored authentication data including tokens and
client registrations. OAuth tokens expire naturally; this
removes local copies from the keychain, explicit file storage, and
legacy auth file storage.")]
    Logout,
    Example(example::ExampleArgs),
    /// Find regex or literal matches across source and documentation.
    Grep(Box<grep::GrepArgs>),
    /// List files and documentation in a target.
    List(Box<list::ListArgs>),
    /// Read an indexed file, code symbol, or docs section.
    Read(Box<read::ReadArgs>),
    Resolve(resolve::ResolveArgs),
    Research(research::ResearchArgs),
    /// Explore code, documentation and symbols across known public targets.
    Search(Box<search::SearchArgs>),
    /// Observe the status and results of an earlier search.
    SearchStatus(search::SearchStatusArgs),
    Settings(settings::SettingsArgs),
    Doctor(doctor::DoctorArgs),
    /// Inspect packages and their releases.
    Pkg {
        #[command(subcommand)]
        command: PackageCommand,
    },
    /// Compare exact source changes.
    Code {
        #[command(subcommand)]
        command: CodeCommand,
    },
    /// Show MCP setup instructions or start the local MCP server.
    Mcp {
        #[command(subcommand)]
        command: Option<McpCommand>,
    },
}

#[derive(Subcommand)]
enum PackageCommand {
    /// Analyze dependencies for a package.
    Deps(dependencies::DependencyArgs),
    /// List known vulnerabilities for a package release.
    Vulns(vulnerabilities::VulnerabilityArgs),
    Changelog(changelog::ChangelogArgs),
    UpgradeReview(upgrade_review::UpgradeReviewArgs),
    /// Show a package overview.
    Info {
        /// Package spec, e.g. npm:express or npm:express@4.21.2.
        #[arg(required_unless_present = "packages")]
        spec: Option<String>,
        /// Repeat for a batch of up to 30 package specs.
        #[arg(long = "package", value_name = "SPEC")]
        packages: Vec<String>,
        /// Show lifecycle sources, publisher details, GitHub metadata and changelog notes.
        #[arg(short, long)]
        verbose: bool,
        /// Emit JSON.
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum CodeCommand {
    /// Compare resolved repository trees.
    Diff(Box<code_diff::CodeDiffArgs>),
}

#[derive(Subcommand)]
enum McpCommand {
    /// Start the stdio MCP server.
    Start,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let args: Vec<_> = env::args_os().collect();
    update_check::run(&args[1..], run_cli(&args)).await
}

async fn run_cli(argv: &[OsString]) -> ExitCode {
    let (cli, auto_login) = match parse_cli(argv) {
        Ok(parsed) => parsed,
        Err(exit) => return exit,
    };
    // These commands validate their requests before offering sign-in.
    if !matches!(
        &cli.command,
        Command::Research(_)
            | Command::Search(_)
            | Command::Resolve(_)
            | Command::Code {
                command: CodeCommand::Diff(_),
            }
            | Command::Pkg {
                command: PackageCommand::Vulns(_),
            }
    ) && let Some(auto_login) = &auto_login
        && let Err(exit) = auto_login.run().await
    {
        return exit;
    }
    match cli.command {
        Command::Auth { command } => command.run().await,
        Command::Login(args) => args.run().await,
        Command::Logout => auth::logout().await,
        Command::Code {
            command: CodeCommand::Diff(args),
        } => args.run(auto_login).await,
        Command::Example(args) => args.run().await,
        Command::Grep(args) => args.run().await,
        Command::List(args) => args.run().await,
        Command::Read(args) => args.run().await,
        Command::Resolve(args) => args.run(auto_login).await,
        Command::Research(args) => args.run(auto_login).await,
        Command::Search(args) => args.run(auto_login).await,
        Command::SearchStatus(args) => args.run().await,
        Command::Settings(args) => args.run().await,
        Command::Doctor(args) => args.run().await,
        Command::Pkg {
            command: PackageCommand::Deps(args),
        } => args.run().await,
        Command::Pkg {
            command: PackageCommand::Vulns(args),
        } => args.run(auto_login).await,
        Command::Pkg {
            command: PackageCommand::Changelog(args),
        } => args.run().await,
        Command::Pkg {
            command: PackageCommand::UpgradeReview(args),
        } => args.run().await,
        Command::Pkg {
            command:
                PackageCommand::Info {
                    spec,
                    packages,
                    verbose,
                    json,
                },
        } => {
            let input = PkgInfoInput {
                target: spec,
                targets: packages,
                verbose,
                format: if json { Format::Json } else { Format::Text },
            };
            let options = TextOptions {
                width: crate::terminal::stdout_width(80),
                color: crate::terminal::stdout_color(),
                unresolved_advisory_action: Some(|target| {
                    format!(
                        "githits pkg vulns '{}' --scope unknown",
                        target.replace('\'', "'\"'\"'")
                    )
                }),
                ..TextOptions::default()
            };
            let width = options.width;
            match execute(&input, options, Surface::Cli).await {
                Ok(output) => {
                    let mut out = stdout().lock();
                    if writeln!(out, "{}", output.text.trim_end()).is_ok() && output.failed == 0 {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    }
                }
                Err(mut failure) => {
                    auth::add_terms_action(&mut failure);
                    if json {
                        eprintln!("{}", failure.json());
                    } else {
                        eprintln!("{}", error_text(&failure, width));
                    }
                    ExitCode::FAILURE
                }
            }
        }
        Command::Mcp { command: None } if stdin().is_terminal() && stdout().is_terminal() => {
            show_mcp_setup();
            ExitCode::SUCCESS
        }
        Command::Mcp { .. } => match mcp::serve_stdio().await {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("{}", error.message);
                ExitCode::FAILURE
            }
        },
    }
}

fn show_mcp_setup() {
    let (highlight, dim, reset) = if terminal::stdout_color() {
        ("\x1b[1m\x1b[36m", "\x1b[2m", "\x1b[0m")
    } else {
        ("", "", "")
    };
    let width = terminal::stdout_width(80).max(40);
    let paragraph = |text: &str| {
        let indent = text.len() - text.trim_start().len();
        let mut column = 0;
        let mut output = String::new();
        for word in text.split_ascii_whitespace() {
            if column > 0 && column + 1 + word.len() > width {
                output.push('\n');
                column = 0;
            }
            if column == 0 {
                output.push_str(&text[..indent]);
                column = indent;
            } else {
                output.push(' ');
                column += 1;
            }
            output.push_str(word);
            column += word.len();
        }
        output
    };
    let intro = paragraph(
        "Use guided setup for user or project scope. To migrate an existing entry, choose its current scope. Project files may be committed.",
    );
    let guidance = paragraph(
        "For agents that support skills, include the githits-mcp skill and instructions. Use `--no-guidance` for MCP alone.",
    );
    let manual = paragraph(
        "Use the manual examples only if GitHits is absent. Keep other servers and avoid duplicate entries, including lowercase `githits`.",
    );
    let local = paragraph(
        "Claude Code and VS Code need npx on PATH. Sign in where the MCP server runs. For SSH, see Troubleshooting for port forwarding.",
    );
    let cursor_cli = paragraph("  Or run this in the directory where you use Cursor CLI:");
    let verify = paragraph("Open a new session and check that GitHits tools are available.");
    let sign_in = paragraph(
        "  In Cursor, open Customize > MCPs, select GitHits and follow the sign-in prompts.",
    );
    println!(
        r#"MCP Server Setup
----------------

{intro}

  npx githits@latest init

{guidance}

{manual}

{local}

  npx githits@latest login

{highlight}Claude Code{reset} {dim}(recommended){reset}
  claude mcp add --transport stdio githits -- npx -y githits@latest mcp start

{highlight}Cursor{reset}
  User: ~/.cursor/mcp.json
  Project: .cursor/mcp.json
{dim}  {{ "mcpServers": {{ "GitHits": {{ "url": "https://mcp.githits.com" }} }} }}{reset}
{sign_in}

{cursor_cli}

    agent mcp login GitHits

{highlight}VS Code{reset}
  Project: .vscode/mcp.json
{dim}  {{"servers":{{"GitHits":{{"type":"stdio","command":"npx","args":["-y","githits@latest","mcp","start"]}}}}}}{reset}

{verify}

Troubleshooting:
  https://github.com/githits-com/githits-cli/blob/main/TROUBLESHOOTING.md"#
    );
}

fn auto_login_continuation(path: &[&str]) -> Option<&'static str> {
    // Keep corresponding service commands aligned with the TypeScript sign-in policy.
    Some(match path {
        ["example"] => "Authentication complete. Running example search...",
        ["list"] => "Authentication complete. Listing target inventory...",
        ["resolve"] => "Authentication complete. Resolving target...",
        ["research"] => "Authentication complete. Running research...",
        ["grep" | "read" | "search" | "search-status"]
        | ["code", "diff"]
        | [
            "pkg",
            "info" | "deps" | "vulns" | "changelog" | "upgrade-review",
        ] => "Authentication complete. Running command...",
        _ => return None,
    })
}

fn cli_auto_login(mut args: &ArgMatches) -> Option<AutoLogin> {
    let mut path = Vec::new();
    while let Some((name, subcommand)) = args.subcommand() {
        path.push(name);
        args = subcommand;
    }
    let continuation = auto_login_continuation(&path)?;
    // The native public Example API cannot serve explanations, so this is a local error.
    if path == ["example"] && args.get_flag("explain") {
        return None;
    }
    Some(AutoLogin {
        continuation,
        json: args.get_flag("json"),
    })
}

fn parse_cli(argv: &[OsString]) -> Result<(Cli, Option<AutoLogin>), ExitCode> {
    let error = match Cli::command().try_get_matches_from(argv) {
        Ok(matches) => {
            let mut cli = Cli::from_arg_matches(&matches).expect("parsed command");
            if let Command::Grep(args) = &mut cli.command {
                args.order_selectors(matches.subcommand_matches("grep").expect("grep arguments"));
            }
            return Ok((cli, cli_auto_login(&matches)));
        }
        Err(error) => error,
    };
    if matches!(
        error.kind(),
        ErrorKind::DisplayHelp | ErrorKind::DisplayVersion
    ) {
        return Err(if error.print().is_ok() {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        });
    }
    if argv.get(1).is_some_and(|arg| arg == "login")
        && error
            .get(ContextKind::InvalidArg)
            .is_some_and(|arg| arg.to_string() == "--port <port>")
    {
        if error.kind() == ErrorKind::ValueValidation {
            let value = error
                .get(ContextKind::InvalidValue)
                .map(ToString::to_string)
                .unwrap_or_default();
            eprintln!(
                "error: option '--port <port>' argument '{value}' is invalid. {}",
                auth::PORT_REQUIREMENT
            );
            return Err(ExitCode::FAILURE);
        }
        if error.kind() == ErrorKind::InvalidValue {
            eprintln!("error: option '--port <port>' argument missing");
            return Err(ExitCode::FAILURE);
        }
    }
    let example = argv.get(1).is_some_and(|arg| arg == "example");
    let grep = argv.get(1).is_some_and(|arg| arg == "grep");
    let read = argv.get(1).is_some_and(|arg| arg == "read");
    let list = argv.get(1).is_some_and(|arg| arg == "list");
    let research = argv.get(1).is_some_and(|arg| arg == "research");
    let search = argv.get(1).is_some_and(|arg| arg == "search");
    let search_status = argv.get(1).is_some_and(|arg| arg == "search-status");
    let settings = argv.get(1).is_some_and(|arg| arg == "settings");
    let doctor = argv.get(1).is_some_and(|arg| arg == "doctor");
    let package_info =
        argv.get(1).is_some_and(|arg| arg == "pkg") && argv.get(2).is_some_and(|arg| arg == "info");
    let json = argv
        .iter()
        .take_while(|arg| *arg != "--")
        .any(|arg| arg == "--json");
    if settings
        || ((example
            || grep
            || package_info
            || read
            || list
            || research
            || search
            || search_status
            || doctor)
            && json)
    {
        let message = match error.kind() {
            ErrorKind::MissingRequiredArgument => {
                let name = if example {
                    "query"
                } else if package_info {
                    "spec"
                } else if list {
                    "target"
                } else if search_status {
                    "search-ref"
                } else if settings {
                    if error
                        .get(ContextKind::InvalidArg)
                        .is_some_and(|args| args.to_string().contains("<key>"))
                    {
                        "key"
                    } else {
                        "values"
                    }
                } else if search {
                    if error
                        .get(ContextKind::InvalidArg)
                        .is_some_and(|args| args.to_string().contains("<QUERY>"))
                    {
                        "query"
                    } else {
                        "in"
                    }
                } else if error
                    .get(ContextKind::InvalidArg)
                    .is_some_and(|args| args.to_string().contains("<PATTERN>"))
                {
                    "pattern"
                } else {
                    "targets"
                };
                if search && name == "in" {
                    "Provide at least one --in target.".into()
                } else {
                    format!("error: missing required argument '{name}'")
                }
            }
            ErrorKind::ValueValidation
                if example
                    && error
                        .get(ContextKind::InvalidArg)
                        .is_some_and(|arg| arg.to_string().starts_with("--license ")) =>
            {
                let value = error
                    .get(ContextKind::InvalidValue)
                    .map(ToString::to_string)
                    .unwrap_or_default();
                format!(
                    "error: option '--license <mode>' argument '{value}' is invalid. Allowed choices are strict, yolo, custom."
                )
            }
            ErrorKind::InvalidValue | ErrorKind::ValueValidation
                if research
                    && error
                        .get(ContextKind::InvalidArg)
                        .is_some_and(|arg| arg.to_string().starts_with("--source-format "))
                    && error.get(ContextKind::InvalidValue).is_some() =>
            {
                let value = error
                    .get(ContextKind::InvalidValue)
                    .map(ToString::to_string)
                    .unwrap_or_default();
                format!(
                    "error: option '--source-format <format>' argument '{value}' is invalid. Allowed choices are cli, url."
                )
            }
            ErrorKind::InvalidSubcommand if settings => {
                let mut operands = argv
                    .iter()
                    .skip(2)
                    .filter(|arg| *arg != "--json" && *arg != "--");
                let first = operands.next();
                let (command, count) = if first.is_some_and(|arg| arg == "terms") {
                    ("terms", operands.count())
                } else {
                    ("settings", 1 + operands.count())
                };
                format!(
                    "error: too many arguments for '{command}'. Expected 0 arguments but got {count}."
                )
            }
            ErrorKind::UnknownArgument => error.get(ContextKind::InvalidArg).map_or_else(
                || "error: unknown option".into(),
                |arg| format!("error: unknown option '{arg}'"),
            ),
            _ => error
                .to_string()
                .lines()
                .next()
                .unwrap_or("error: invalid arguments")
                .to_owned(),
        };
        if json {
            eprintln!("{}", configuration(&message).json());
        } else {
            eprintln!("{message}");
        }
    } else {
        let _ = error.print();
    }
    Err(ExitCode::FAILURE)
}

const PACKAGE_REQUEST_CONCURRENCY: usize = 4;

#[derive(Clone, Copy)]
enum Surface {
    Cli,
    Mcp,
}

struct PackageOutput {
    text: String,
    failed: usize,
    total: usize,
}

impl Surface {
    fn retry(self, target: &str, input: &PkgInfoInput) -> String {
        match self {
            Self::Mcp => format!("Retry pkg_info with target={}.", json!(target)),
            Self::Cli => {
                let operand = quote_cli_arg(target);
                let verbose = if input.verbose { " --verbose" } else { "" };
                let json = if input.format == Format::Json {
                    " --json"
                } else {
                    ""
                };
                format!("Try: githits pkg info {operand}{verbose}{json}")
            }
        }
    }
}

async fn execute(
    input: &PkgInfoInput,
    options: TextOptions,
    surface: Surface,
) -> Result<PackageOutput, Failure> {
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    let batch = !input.targets.is_empty();
    if matches!(surface, Surface::Cli) && batch && input.target.is_some() {
        return Err(configuration(
            "Pass a positional package spec or repeatable --package entries, not both.",
        ));
    }
    let specs = input.specs()?;
    let targets = specs
        .iter()
        .map(|spec| Target::parse(spec))
        .collect::<Result<Vec<_>, _>>()?;
    let api = client(environment, credential)?;
    let reports: Vec<_> = stream::iter(targets)
        .map(|target| {
            let api = &api;
            async move {
                let result = target.run(api, input.format, input.verbose).await;
                Ok(match result {
                    Err(error)
                        if matches!(
                            error.code,
                            "AUTH_REQUIRED" | "ACCESS_DENIED" | "TERMS_ACCEPTANCE_REQUIRED"
                        ) =>
                    {
                        return Err(error);
                    }
                    Err(error) => {
                        Err(error.with_version_retry(|target| surface.retry(target, input)))
                    }
                    Ok(report) => Ok(report),
                })
            }
        })
        .buffered(PACKAGE_REQUEST_CONCURRENCY)
        .try_collect()
        .await?;
    let results: Vec<_> = specs.iter().map(String::as_str).zip(reports).collect();
    let failed = results.iter().filter(|(_, result)| result.is_err()).count();
    let text = if batch {
        format_pkg_info_batch(&results, input.format, options)
    } else {
        let (target, result) = results
            .into_iter()
            .next()
            .expect("a single lookup has one result");
        match (input.format, result) {
            (Format::Text, Ok(report)) => format_text(&report, options),
            (Format::Json, Ok(report)) => format_pkg_info_json(target, Ok(&report)).to_string(),
            (Format::Json, Err(error)) if error.is_lookup_error() => {
                format_pkg_info_json(target, Err(&error)).to_string()
            }
            (_, Err(error)) => return Err(error),
        }
    };
    Ok(PackageOutput {
        text,
        failed,
        total: specs.len(),
    })
}

fn client(environment: Environment, credential: Credential) -> Result<ApiClient, Failure> {
    let debug = env::var("GITHITS_DEBUG").is_ok_and(|value| {
        value
            .split(',')
            .map(str::trim)
            .any(|scope| matches!(scope, "http-request" | "*"))
    });
    let api = credential.provide(environment.api_url, move |request| {
        if debug {
            print_diagnostics(request)
        }
    })?;
    attribution::attach(api)
}

fn print_diagnostics(request: RequestDiagnostics<'_>) {
    let mut message = json!({
        "area": "http-request",
        "method": request.method,
        "path": request.path,
        "status": request.status,
        "durationMs": request.duration.as_secs_f64() * 1000.0,
        "responseBytes": request.bytes,
    });
    if request.ignored_trailing_research_bytes != 0 {
        message["ignoredTrailingResearchBytes"] = json!(request.ignored_trailing_research_bytes);
    }
    eprintln!("{message}");
}

type Failure = ToolError;

fn retry_package_command(original: &[String], spec: &str, target: &str) -> String {
    // A validated package operand cannot also be a valid filter value.
    let args = original
        .iter()
        .map(|arg| quote_cli_arg(if arg == spec { target } else { arg }))
        .collect::<Vec<_>>()
        .join(" ");
    format!("Try: githits {args}")
}

fn quote_cli_arg(argument: &str) -> String {
    if !argument.is_empty()
        && argument
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"_:@%+=,./-".contains(&byte))
    {
        argument.to_owned()
    } else {
        format!("'{}'", argument.replace('\'', "'\"'\"'"))
    }
}

fn rate_limited(message: &str, response: &reqwest::Response) -> Failure {
    Failure::rate_limited(
        message,
        response
            .headers()
            .get(reqwest::header::RETRY_AFTER)
            .and_then(githits_tools::retry_after),
    )
}

fn configuration(message: &str) -> Failure {
    Failure::new("INVALID_ARGUMENT", message, false)
}

fn parse_cli_number(
    raw: Option<&str>,
    name: &str,
    min: u32,
    max: u32,
) -> Result<Option<u32>, Failure> {
    raw.map(|value| {
        let trimmed = value.trim();
        trimmed
            .strip_prefix('-')
            .unwrap_or(trimmed)
            .bytes()
            .all(|byte| byte.is_ascii_digit())
            .then(|| trimmed.parse::<i64>().ok())
            .flatten()
            .and_then(|number| u32::try_from(number).ok())
            .filter(|number| (min..=max).contains(number))
            .ok_or_else(|| {
                configuration(&format!(
                    "{name} expects an integer between {min} and {max}. Got '{value}'."
                ))
            })
    })
    .transpose()
}

fn auth_failure(code: &'static str, message: &str, source: &str) -> Failure {
    Failure {
        details: Some(json!({"authSource": source})),
        ..Failure::new(code, message, false)
    }
}

fn error_text(error: &Failure, width: usize) -> String {
    let action = match error.code {
        "AUTH_REQUIRED"
            if error
                .details
                .as_ref()
                .and_then(|details| details.get("authSource"))
                .and_then(serde_json::Value::as_str)
                == Some("server") =>
        {
            return format!(
                "{error} Re-authenticate with `githits login` or update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com."
            );
        }
        "AUTH_REQUIRED" => "githits login",
        "REAUTH_REQUIRED"
            if error
                .details
                .as_ref()
                .and_then(|details| details["action"].as_str())
                .is_some() =>
        {
            return error.text(width, None);
        }
        "REAUTH_REQUIRED" => "npx githits@latest login",
        _ => return error.text(width, None),
    };
    let namespace = Environment::from_env()
        .ok()
        .and_then(|env| {
            let environment = if env::var("GITHITS_MCP_URL").is_ok() {
                "a custom"
            } else if env::var("GITHITS_ENV").as_deref() == Ok("dev") {
                "the development"
            } else {
                return None;
            };
            let mut url = githits_tools::Url::parse(&env.mcp_namespace).ok()?;
            url.set_password(None).ok()?;
            url.set_username("").ok()?;
            url.set_query(None);
            url.set_fragment(None);
            let namespace = url.as_str().trim_end_matches('/');
            Some(format!(
                "  Environment: {namespace}\n  You're using {environment} environment.\n\n"
            ))
        })
        .unwrap_or_default();
    let recovery = format!(
        "{namespace}To authenticate:\n  {action}\n\nOr set GITHITS_API_TOKEN environment variable.\n\nNeed help? support@githits.com"
    );
    error.text(width, Some(&recovery))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn every_cli_command_has_an_auto_login_classification() {
        // These paths bypass the central policy. Settings owns its sign-in ordering.
        let mut excluded = BTreeMap::from([
            (
                "auth status",
                "Reports credential state, including missing credentials.",
            ),
            ("login", "Starts explicit sign-in."),
            (
                "logout",
                "Removes local credentials and must work without a session.",
            ),
            (
                "doctor",
                "Diagnoses local configuration and credential storage.",
            ),
            ("mcp", "Setup instructions and stdio never start sign-in."),
            (
                "mcp start",
                "Agent hosts start stdio MCP without interactive sign-in.",
            ),
            (
                "settings",
                "Loads preferences using sign-in in the Settings handler.",
            ),
            (
                "settings show",
                "Loads preferences using sign-in in the Settings handler.",
            ),
            (
                "settings get",
                "Validates the key before sign-in in the Settings handler.",
            ),
            (
                "settings set",
                "Validates the change before sign-in in the Settings handler.",
            ),
            (
                "settings clear",
                "Validates the key before sign-in in the Settings handler.",
            ),
            (
                "settings terms",
                "Loads terms status using sign-in in the Settings handler.",
            ),
            (
                "settings terms accept",
                "Confirms acceptance before sign-in in the Settings handler.",
            ),
        ]);

        fn walk<'a>(
            command: &'a clap::Command,
            path: &mut Vec<&'a str>,
            excluded: &mut BTreeMap<&str, &str>,
        ) {
            if !path.is_empty()
                && (command.get_subcommands().next().is_none()
                    || !command.is_subcommand_required_set())
            {
                let eligible = auto_login_continuation(path).is_some();
                let label = path.join(" ");
                let reason = excluded.remove(label.as_str());
                assert_ne!(
                    eligible,
                    reason.is_some(),
                    "classify `{label}` exactly once"
                );
                if eligible {
                    assert!(
                        command.get_arguments().any(|arg| arg.get_id() == "json"),
                        "`{label}` needs a JSON flag"
                    );
                }
            }
            for subcommand in command.get_subcommands() {
                path.push(subcommand.get_name());
                walk(subcommand, path, excluded);
                path.pop();
            }
        }

        // Walk authored commands before Clap adds its generated help subcommands.
        walk(&Cli::command(), &mut Vec::new(), &mut excluded);
        assert!(excluded.is_empty(), "stale exclusions: {excluded:?}");
    }

    #[test]
    fn auto_login_uses_the_cli_command_and_its_json_flag() {
        let generic = "Authentication complete. Running command...";
        for (command, continuation) in [
            (
                "example query",
                "Authentication complete. Running example search...",
            ),
            (
                "list npm:express",
                "Authentication complete. Listing target inventory...",
            ),
            (
                "resolve express",
                "Authentication complete. Resolving target...",
            ),
            (
                "research npm:express question",
                "Authentication complete. Running research...",
            ),
            ("grep router npm:express", generic),
            ("code diff npm:express 4.18.1..4.18.2", generic),
            ("read npm:express README.md", generic),
            ("search query --in npm:express", generic),
            ("search-status fixture-ref", generic),
            ("pkg info npm:express", generic),
            ("pkg deps npm:express", generic),
            ("pkg vulns npm:express", generic),
            ("pkg changelog npm:express", generic),
            ("pkg upgrade-review npm:express --to 5.0.0", generic),
        ] {
            for json in [false, true] {
                let argv = ["githits"]
                    .into_iter()
                    .chain(command.split_whitespace())
                    .chain(json.then_some("--json"));
                let matches = Cli::command().try_get_matches_from(argv).unwrap();
                let auto_login = cli_auto_login(&matches).expect(command);
                assert_eq!(auto_login.continuation, continuation, "{command}");
                assert_eq!(auto_login.json, json, "{command}");
            }
        }

        for command in [
            "example query --explain --json",
            "settings terms accept --json",
            "auth status",
            "login",
            "logout",
            "doctor --json",
            "mcp",
            "mcp start",
        ] {
            let argv = ["githits"].into_iter().chain(command.split_whitespace());
            let matches = Cli::command().try_get_matches_from(argv).unwrap();
            assert!(cli_auto_login(&matches).is_none(), "{command}");
        }
    }
}
