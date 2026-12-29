mod app_config;
mod attribution;
mod auth;
mod changelog;
mod code_diff;
mod dependencies;
mod doctor;
mod example;
mod grep;
mod init;
mod interrupt;
mod list;
mod mcp;
mod mcp_skill;
mod package_report;
mod parser_error;
mod prompt;
mod proxy;
mod read;
mod ref_retry;
mod research;
mod resolve;
mod search;
mod service_url;
mod settings;
mod terminal;
mod update_check;
mod upgrade_review;
mod vulnerabilities;
mod vulns;

use auth::{AutoLogin, Credential, Environment};
use clap::error::ErrorKind;
use clap::{ArgMatches, CommandFactory, FromArgMatches, Parser, Subcommand};
use githits_tools::{
    ApiClient, Format, PkgInfoInput, RequestDiagnostics, Target, TextOptions, ToolError,
    format_pkg_info_batch, format_pkg_info_json, format_text, quote_cli_arg,
};
use serde_json::json;
use std::env;
use std::ffi::OsString;
use std::io::{IsTerminal, Write, stdin, stdout};
use std::process::ExitCode;

// Standalone previews share one identity across CLI, stdio and API requests.
const PREVIEW_VERSION: Option<&str> = option_env!("GITHITS_NATIVE_PREVIEW_VERSION");
const CLIENT_VERSION: &str = match PREVIEW_VERSION {
    Some(version) => version,
    None => env!("CARGO_PKG_VERSION"),
};

#[derive(Parser)]
#[command(version = CLIENT_VERSION, args_override_self = true, about = "GitHits CLI", after_help = r#"Getting started:
  githits init
  githits login
  githits mcp
  githits example "query"
  githits research npm:express "How?"
  githits resolve express

Learn more at https://githits.com
Docs: https://docs.githits.com
Support: support@githits.com"#)]
struct Cli {
    /// Disable colored output.
    #[arg(long)]
    no_color: bool,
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
    /// Connect GitHits to your coding agents.
    Init(init::InitArgs),
    /// Remove GitHits MCP configuration and supporting guidance.
    Uninstall(init::UninstallArgs),
    /// Remove stored credentials.
    #[command(long_about = "Remove stored credentials.

Removes saved GitHits sign-in details from the system keychain, file
storage and older local files. Tokens already issued stay valid until they expire.")]
    Logout,
    Example(example::ExampleArgs),
    /// Find regex or literal matches across source and documentation.
    Grep(Box<grep::GrepArgs>),
    /// List files and documentation in a target.
    List(Box<list::ListArgs>),
    /// Read an indexed file, code symbol, or docs section.
    Read(Box<read::ReadArgs>),
    /// Look up CVE/OSV IDs and their known affected packages.
    Vulns(vulns::Args),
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
    #[command(
        after_help = "In a terminal, this shows setup instructions. Redirect stdin or stdout to start
the server. Sign in before calling tools that require an account."
    )]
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
    #[command(
        after_help = "Use one package or up to 30 --package entries. Supported registries:
npm, pypi, hex, crates, nuget, maven, zig, vcpkg, packagist, rubygems, go, swift, pub.

Examples:
  githits pkg info npm:express@4.21.2
  githits pkg info --package npm:express --package pypi:requests"
    )]
    Info {
        /// Package spec, e.g. npm:express or npm:express@4.21.2.
        #[arg(required_unless_present = "packages")]
        spec: Option<String>,
        /// Repeat for a batch of up to 30 package specs.
        #[arg(long = "package", value_name = "SPEC")]
        packages: Vec<String>,
        /// Show license evidence (may request missing NuGet originals), lifecycle sources, publisher details, GitHub metadata and changelog notes.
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
    #[command(
        after_help = "Use this command in MCP configuration files. For interactive setup, run
  githits mcp"
    )]
    Start,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let mut args: Vec<_> = env::args_os().collect();
    // Keep the command at argv[1] for update policy, diagnostics and SIGINT.
    let mut operands = false;
    args.retain(|arg| {
        operands |= arg == "--";
        operands || arg != "--no-color"
    });
    // Keep the large CLI future off the Windows main thread's 1 MiB stack.
    let command = Box::pin(update_check::run(&args[1..], run_cli(&args)));
    let status = interrupt::run(command).await;
    // A previous host login may have installed Tokio's SIGINT handler.
    // Finish terminal and notice cleanup before reporting prompt interruption.
    #[cfg(unix)]
    if status == ExitCode::from(130) && args.get(1).is_some_and(|arg| arg == "init") {
        let _ = signal_hook::low_level::emulate_default_handler(signal_hook::consts::SIGINT);
    }
    status
}

async fn run_cli(argv: &[OsString]) -> ExitCode {
    // Commander handles version before dispatching any command, even after
    // another option, and prints it bare. This includes a separate option value:
    // `--path --version` prints the version, and `--path=--version` searches.
    // A literal "--" ends option processing.
    if argv
        .iter()
        .skip(1)
        .take_while(|arg| *arg != "--")
        .any(|arg| arg == "--version" || arg.as_encoded_bytes().starts_with(b"-V"))
    {
        println!("{CLIENT_VERSION}");
        return ExitCode::SUCCESS;
    }
    let (cli, auto_login) = match parse_cli(argv) {
        Ok(parsed) => parsed,
        Err(exit) => return exit,
    };
    match cli.command {
        Command::Auth { command } => command.run().await,
        Command::Login(args) => args.run().await,
        Command::Init(args) => args.run(&argv[2..]).await,
        Command::Uninstall(args) => match args.operand_error(&argv[2..]) {
            Some(exit) => exit,
            None => args.run().await,
        },
        Command::Logout => auth::logout().await,
        Command::Code {
            command: CodeCommand::Diff(args),
        } => args.run(auto_login).await,
        Command::Example(args) => args.run(auto_login).await,
        Command::Grep(args) => args.run(auto_login).await,
        Command::List(args) => args.run(auto_login).await,
        Command::Read(args) => args.run(auto_login).await,
        Command::Vulns(args) => args.run(auto_login).await,
        Command::Resolve(args) => args.run(auto_login).await,
        Command::Research(args) => args.run(auto_login).await,
        Command::Search(args) => args.run(auto_login).await,
        Command::SearchStatus(args) => args.run(auto_login).await,
        Command::Settings(args) => args.run().await,
        Command::Doctor(args) => args.run().await,
        Command::Pkg {
            command: PackageCommand::Deps(args),
        } => args.run(auto_login).await,
        Command::Pkg {
            command: PackageCommand::Vulns(args),
        } => args.run(auto_login).await,
        Command::Pkg {
            command: PackageCommand::Changelog(args),
        } => args.run(auto_login).await,
        Command::Pkg {
            command: PackageCommand::UpgradeReview(args),
        } => args.run(auto_login).await,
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
                vulnerability_syntax: Some(githits_tools::VulnerabilitySyntax::Cli),
                unresolved_advisory_action: Some(|target| {
                    format!(
                        "githits pkg vulns '{}' --scope unknown",
                        target.replace('\'', "'\"'\"'")
                    )
                }),
                ..TextOptions::default()
            };
            let width = options.width;
            let request = prepare_package_info(&input, Surface::Cli);
            if let Err(exit) = crate::AutoLogin::after_validation(auto_login, &request).await {
                return exit;
            }
            match execute(&input, options, Surface::Cli, request).await {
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
            show_mcp_setup()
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

fn show_mcp_setup() -> ExitCode {
    if crate::PREVIEW_VERSION.is_some() {
        let path = match env::current_exe() {
            Ok(path) => path,
            Err(error) => {
                eprintln!("Cannot determine the preview executable path: {error}");
                return ExitCode::FAILURE;
            }
        };
        println!(
            "MCP Server Setup\n\
             Configure a local stdio server with this preview's absolute path.\n\
             Command: {}\n\
             Arguments: mcp\n\
             To sign in, run the same executable with the login command.",
            path.display()
        );
        return ExitCode::SUCCESS;
    }
    let (highlight, dim, reset) = if terminal::stdout_color() {
        ("\x1b[1m\x1b[36m", "\x1b[2m", "\x1b[0m")
    } else {
        ("", "", "")
    };
    println!(
        r#"MCP Server Setup
Guided setup adds MCP and skills.
  npx githits@latest init

{highlight}Claude Code{reset}
  claude mcp add --transport stdio githits -- npx -y githits@latest mcp start

{highlight}Grok Build (Cursor){reset}
  User: ~/.cursor/mcp.json
  Project: .cursor/mcp.json
{dim}  {{ "mcpServers": {{ "GitHits": {{ "url": "https://mcp.githits.com" }} }} }}{reset}
  Sign in on desktop under Customize > MCPs.
  For the TUI, check `grok inspect` for the server source before using /mcps.

{highlight}VS Code{reset}
  Project: .vscode/mcp.json
{dim}  {{"servers":{{"GitHits":{{"type":"stdio","command":"npx","args":["-y","githits@latest","mcp","start"]}}}}}}{reset}

Troubleshooting:
  https://github.com/githits-com/githits-cli/blob/main/TROUBLESHOOTING.md"#
    );
    ExitCode::SUCCESS
}

fn auto_login_continuation(path: &[&str]) -> Option<&'static str> {
    // Keep corresponding service commands aligned with the TypeScript sign-in policy.
    Some(match path {
        ["example"] => "Authentication complete. Running example search...",
        ["list"] => "Authentication complete. Listing target inventory...",
        ["resolve"] => "Authentication complete. Resolving target...",
        ["research"] => "Authentication complete. Running research...",
        ["grep" | "read" | "search" | "search-status" | "vulns"]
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
        service: auth::LoginService::PublicApi,
        continuation,
        json: args.get_flag("json"),
    })
}

fn parse_cli(argv: &[OsString]) -> Result<(Cli, Option<AutoLogin>), ExitCode> {
    let mut command = Cli::command();
    if terminal::plain_output_requested() {
        command = command.color(clap::ColorChoice::Never);
    }
    let error = match command.try_get_matches_from_mut(argv) {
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
    parser_error::print(&command, argv, &error);
    Err(ExitCode::FAILURE)
}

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

fn prepare_package_info(
    input: &PkgInfoInput,
    surface: Surface,
) -> Result<(&[String], Vec<Target>), Failure> {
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
    Ok((specs, targets))
}

async fn execute(
    input: &PkgInfoInput,
    options: TextOptions,
    surface: Surface,
    request: Result<(&[String], Vec<Target>), Failure>,
) -> Result<PackageOutput, Failure> {
    let (specs, targets) = request?;
    let batch = !input.targets.is_empty();
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    let api = client(environment, credential)?;
    let reports = if batch {
        Target::run_info_batch(&targets, &api, input.format, input.verbose).await?
    } else {
        vec![targets[0].run(&api, input.format, input.verbose).await]
    };
    let results = specs
        .iter()
        .map(String::as_str)
        .zip(reports.into_iter().map(|result| {
            result.map_err(|error| error.with_version_retry(|target| surface.retry(target, input)))
        }))
        .collect::<Vec<_>>();
    let failed = results
        .iter()
        .filter(|(_, result)| {
            result.is_err()
                || (matches!(surface, Surface::Cli)
                    && result.as_ref().is_ok_and(|report| report.throttled()))
        })
        .count();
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

fn debug_http() -> bool {
    env::var("GITHITS_DEBUG").is_ok_and(|value| {
        value
            .split(',')
            .map(str::trim)
            .any(|scope| matches!(scope, "http-request" | "*"))
    })
}

// Endpoints are already normalized. Only one-shot CLI commands benefit from
// preparing the process-wide generator on each client construction.
fn should_prepare_tls(endpoint: &str) -> bool {
    endpoint.starts_with("https://") && attribution::MCP_AGENT.try_with(|_| ()).is_err()
}

fn prepare_cli_tls() {
    // Overlap AWS-LC initialization with DNS and TCP. Runtime shutdown joins
    // blocking work before AWS-LC releases shared state. TLS still generates
    // and checks its own randomness independently of this hint.
    tokio::task::spawn_blocking(|| {
        let _ = aws_lc_rs::rand::fill(&mut [0u8; 1]);
    });
}

fn client(environment: Environment, credential: Credential) -> Result<ApiClient, Failure> {
    let prepare = should_prepare_tls(environment.api_url.as_str());
    let debug = debug_http();
    let api = credential.provide(environment.api_url, move |request| {
        if debug {
            print_diagnostics(request)
        }
    })?;
    let api = attribution::attach(api)?;
    if prepare {
        prepare_cli_tls();
    }
    Ok(api)
}

fn print_diagnostics(request: RequestDiagnostics<'_>) {
    // This synchronous sink can run while dropping an interrupted request.
    // Skip best-effort debug output if the pipe is already full.
    #[cfg(unix)]
    {
        use nix::poll::{PollFd, PollFlags, PollTimeout, poll};
        use std::os::fd::AsFd;
        let err = std::io::stderr();
        let mut fds = [PollFd::new(err.as_fd(), PollFlags::POLLOUT)];
        if matches!(poll(&mut fds, PollTimeout::ZERO), Ok(0)) {
            return;
        }
    }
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
    let _ = writeln!(std::io::stderr().lock(), "{message}");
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

// Match JavaScript String.trim for environment values shared with the published CLI.
fn trim_js(value: &str) -> &str {
    value.trim_matches(|ch: char| ch == '\u{feff}' || (ch.is_whitespace() && ch != '\u{0085}'))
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

fn auth_environment_reminder(scope: &str) -> String {
    githits_tools::Url::parse(scope)
        .ok()
        .and_then(|mut url| {
            let environment = if env::var("GITHITS_MCP_URL").is_ok() {
                "a custom"
            } else if env::var("GITHITS_ENV").as_deref() == Ok("dev") {
                "the development"
            } else {
                return None;
            };
            url.set_password(None).ok()?;
            url.set_username("").ok()?;
            url.set_query(None);
            url.set_fragment(None);
            let namespace = url.as_str().trim_end_matches('/');
            Some(format!(
                "  Environment: {namespace}\n  You're using {environment} environment.\n\n"
            ))
        })
        .unwrap_or_default()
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
            return error.text(width, Some(
                "Re-authenticate with:\n  githits login\n\nOr update GITHITS_API_TOKEN if set. If this persists, contact support@githits.com.",
            ));
        }
        "AUTH_REQUIRED"
            if error
                .details
                .as_ref()
                .is_some_and(|d| d["action"].is_string()) =>
        {
            return error.text(width, None);
        }
        "AUTH_REQUIRED" => "githits login",
        "REAUTH_REQUIRED" => {
            if let Some(action) = error
                .details
                .as_ref()
                .and_then(|details| details["action"].as_str())
            {
                return error.text(width, Some(action));
            }
            "npx githits@latest login"
        }
        _ => return error.text(width, None),
    };
    let namespace = auth_environment_reminder(&auth::auth_scope());
    let recovery = format!(
        "{namespace}To authenticate:\n  {action}\n\nOr set GITHITS_API_TOKEN environment variable.\n\nNeed help? support@githits.com"
    );
    error.text(width, Some(&recovery))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;

    #[tokio::test]
    async fn tls_preparation_is_for_https_cli_requests_only() {
        let endpoint = "https://example.org";
        assert!(super::should_prepare_tls(endpoint));
        assert!(!super::should_prepare_tls("http://127.0.0.1:8080"));
        crate::attribution::MCP_AGENT
            .scope(None, async {
                assert!(!super::should_prepare_tls(endpoint));
            })
            .await;
    }

    #[test]
    fn every_cli_command_has_an_auto_login_classification() {
        // These paths bypass the central policy. Settings owns its sign-in ordering.
        let mut excluded = BTreeMap::from([
            (
                "auth status",
                "Reports credential state, including missing credentials.",
            ),
            ("auth token", "Prints a token without interactive sign-in."),
            ("login", "Starts explicit sign-in."),
            (
                "logout",
                "Removes local credentials and must work without a session.",
            ),
            (
                "doctor",
                "Diagnoses local configuration and credential storage.",
            ),
            (
                "init",
                "Setup handles sign-in after the user chooses tools.",
            ),
            ("uninstall", "Local removal never starts sign-in."),
            ("init uninstall", "Alias for local removal."),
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
            "auth token",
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
