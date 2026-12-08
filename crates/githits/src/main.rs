mod auth;
mod mcp;

use auth::Environment;
use clap::error::{ContextKind, ErrorKind};
use clap::{Parser, Subcommand};
use githits_tools::{
    ApiClient, Format, PkgInfoInput, RequestDiagnostics, Target, TextOptions, ToolError,
    format_json, format_text,
};
use serde_json::{Value, json};
use std::env;
use std::io::{IsTerminal, Write, stdout};
use std::process::ExitCode;

#[derive(Parser)]
#[command(version, about = "GitHits CLI")]
struct Cli {
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Inspect packages and their releases.
    Pkg {
        #[command(subcommand)]
        command: PackageCommand,
    },
    /// Run GitHits as an MCP server.
    Mcp {
        #[command(subcommand)]
        command: McpCommand,
    },
}

#[derive(Subcommand)]
enum PackageCommand {
    /// Show a package overview.
    Info {
        /// Package spec, e.g. npm:express or npm:express@4.21.2.
        spec: String,
        /// Show lifecycle sources, publisher details, GitHub metadata and changelog notes.
        #[arg(short, long)]
        verbose: bool,
        /// Emit JSON.
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum McpCommand {
    /// Start the stdio MCP server.
    Start,
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    let cli = match parse_cli() {
        Ok(cli) => cli,
        Err(exit) => return exit,
    };
    match cli.command {
        Command::Pkg {
            command:
                PackageCommand::Info {
                    spec,
                    verbose,
                    json,
                },
        } => {
            let input = PkgInfoInput {
                target: spec,
                verbose,
                format: if json { Format::Json } else { Format::Text },
            };
            let options = TextOptions {
                width: terminal_size::terminal_size_of(stdout())
                    .map_or(80, |(terminal_size::Width(width), _)| width.into()),
                color: stdout().is_terminal() && env::var_os("NO_COLOR").is_none(),
                unresolved_advisory_action: Some(|target| {
                    format!(
                        "githits pkg vulns '{}' --scope unknown",
                        target.replace('\'', "'\"'\"'")
                    )
                }),
                ..TextOptions::default()
            };
            let width = options.width;
            match execute(&input, options).await {
                Ok(output) => {
                    let mut out = stdout().lock();
                    let written = if json {
                        writeln!(out, "{output}")
                    } else {
                        write!(out, "{output}")
                    };
                    if written.is_ok() {
                        ExitCode::SUCCESS
                    } else {
                        ExitCode::FAILURE
                    }
                }
                Err(failure) => {
                    let failure = failure.with_version_retry(|target| {
                        let operand = if target.bytes().all(|byte| {
                            byte.is_ascii_alphanumeric() || b"_:@%+=,./-".contains(&byte)
                        }) {
                            target.to_owned()
                        } else {
                            format!("'{}'", target.replace('\'', "'\"'\"'"))
                        };
                        let verbose = if verbose { " --verbose" } else { "" };
                        let json = if json { " --json" } else { "" };
                        format!("Try: githits pkg info {operand}{verbose}{json}")
                    });
                    if json {
                        if let Some(result) = lookup_error_result(&failure, &input.target) {
                            println!("{result}");
                        } else {
                            eprintln!("{}", failure.json());
                        }
                    } else {
                        eprintln!("{}", error_text(&failure, width));
                    }
                    ExitCode::FAILURE
                }
            }
        }
        Command::Mcp {
            command: McpCommand::Start,
        } => {
            if mcp::serve_stdio().await.is_ok() {
                ExitCode::SUCCESS
            } else {
                eprintln!("The MCP server could not complete its stdio session.");
                ExitCode::FAILURE
            }
        }
    }
}

fn parse_cli() -> Result<Cli, ExitCode> {
    let argv: Vec<_> = env::args_os().collect();
    let error = match Cli::try_parse_from(&argv) {
        Ok(cli) => return Ok(cli),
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
    let package_json = argv.get(1).is_some_and(|arg| arg == "pkg")
        && argv.get(2).is_some_and(|arg| arg == "info")
        && argv
            .iter()
            .skip(3)
            .take_while(|arg| *arg != "--")
            .any(|arg| arg == "--json");
    if package_json {
        let message = match error.kind() {
            ErrorKind::MissingRequiredArgument => "error: missing required argument 'spec'".into(),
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
        eprintln!("{}", configuration(&message).json());
    } else {
        let _ = error.print();
    }
    Err(ExitCode::FAILURE)
}

async fn execute(input: &PkgInfoInput, options: TextOptions) -> Result<String, Failure> {
    let environment = Environment::from_env()?;
    let credential = environment.credential()?;
    let target = Target::parse(&input.target)?;
    let debug = env::var("GITHITS_DEBUG").is_ok_and(|value| {
        value
            .split(',')
            .map(str::trim)
            .any(|scope| matches!(scope, "http-request" | "*"))
    });
    let api = ApiClient::new(
        environment.api_url,
        move || Ok(credential.clone()),
        move |request| {
            if debug {
                print_diagnostics(request)
            }
        },
    )
    .map_err(|_| configuration("Invalid GITHITS_PUBLIC_API_URL."))?;
    let report = target.run(&api, input.format, input.verbose).await?;
    Ok(match input.format {
        Format::Text => format_text(&report, options),
        Format::Json => {
            single_result(json!({"target": input.target, "info": format_json(&report)}))
        }
    })
}

fn single_result(item: Value) -> String {
    json!({"results": [item]}).to_string()
}

fn lookup_error_result(error: &Failure, target: &str) -> Option<String> {
    matches!(error.code, "NOT_FOUND" | "VERSION_NOT_FOUND").then(|| {
        let mut item = json!(error);
        item["target"] = json!(target);
        single_result(item)
    })
}

fn print_diagnostics(request: RequestDiagnostics<'_>) {
    eprintln!(
        "{}",
        json!({
            "area": "http-request",
            "method": request.method,
            "path": request.path,
            "status": request.status,
            "durationMs": request.duration.as_secs_f64() * 1000.0,
            "responseBytes": request.bytes,
        })
    );
}

type Failure = ToolError;

fn configuration(message: &str) -> Failure {
    Failure::new("INVALID_ARGUMENT", message, false)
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
        "REAUTH_REQUIRED" => "npx githits@latest login",
        _ => return error.text(width, None),
    };
    let namespace = Environment::from_env()
        .ok()
        .and_then(|env| {
            let mut url = githits_tools::Url::parse(&env.mcp_namespace).ok()?;
            url.set_password(None).ok()?;
            url.set_username("").ok()?;
            url.set_query(None);
            url.set_fragment(None);
            let namespace = url.as_str().trim_end_matches('/');
            (namespace != "https://mcp.githits.com").then(|| {
                format!("  Environment: {namespace}\n  You're using a custom environment.\n\n")
            })
        })
        .unwrap_or_default();
    let recovery = format!(
        "{namespace}To authenticate:\n  {action}\n\nOr set GITHITS_API_TOKEN environment variable.\n\nNeed help? support@githits.com"
    );
    error.text(width, Some(&recovery))
}
