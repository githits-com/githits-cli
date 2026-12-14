//! Translate clap diagnostics at the CLI boundary. On parse failure there are
//! no parsed flags yet, so use the same raw --json check as the TypeScript CLI.
use crate::{auth, configuration};
use clap::error::{ContextKind, ContextValue, ErrorKind};
use clap::{Command, Error};
use std::ffi::OsString;

pub(super) fn print(root: &Command, argv: &[OsString], error: &Error) {
    let json = argv[1..].iter().any(|arg| arg == "--json");
    let settings = argv.get(1).is_some_and(|s| s == "settings");
    let login = argv.get(1).is_some_and(|s| s == "login");
    let port_error = login
        && error
            .get(ContextKind::InvalidArg)
            .is_some_and(|arg| arg.to_string() == "--port <port>");
    if !json && !settings && !port_error {
        let _ = error.print();
        return;
    }
    let mut command = root;
    let mut args = &argv[1..];
    while let Some(first) = args.first() {
        if settings && first == "--json" {
            args = &args[1..];
        } else if let Some(sub) = first
            .to_str()
            .and_then(|name| command.find_subcommand(name))
        {
            command = sub;
            args = &args[1..];
        } else {
            break;
        }
    }
    let message = message(command, args, error);
    if json {
        eprintln!("{}", configuration(&message).json());
    } else {
        eprintln!("{message}");
    }
}

fn message(command: &Command, args: &[OsString], error: &Error) -> String {
    let name = command.get_name();
    let arg = error
        .get(ContextKind::InvalidArg)
        .map(ToString::to_string)
        .unwrap_or_default();
    let value = error
        .get(ContextKind::InvalidValue)
        .map(ToString::to_string)
        .unwrap_or_default();
    // Login has no JSON output flag. Commander validates its port before
    // rejecting --json, whereas clap reports the unknown flag first.
    if name == "login" && arg == "--json" {
        let mut tokens = args
            .iter()
            .map(|arg| arg.to_string_lossy())
            .take_while(|arg| arg != "--");
        while let Some(token) = tokens.next() {
            let port = if token == "--port" {
                let Some(port) = tokens.next() else {
                    return "error: option '--port <port>' argument missing".into();
                };
                port
            } else if let Some(port) = token.strip_prefix("--port=") {
                port.into()
            } else {
                continue;
            };
            if let Err(reason) = auth::parse_port(&port) {
                return format!(
                    "error: option '--port <port>' argument '{port}' is invalid. {reason}"
                );
            }
        }
    }
    match error.kind() {
        ErrorKind::MissingRequiredArgument => {
            if let Some(ContextValue::Strings(missing)) = error.get(ContextKind::InvalidArg) {
                if let Some(positional) = missing.iter().find(|s| s.starts_with('<')) {
                    let label = positional
                        .trim_end_matches("...")
                        .trim_matches(['<', '>'])
                        .to_lowercase()
                        .replace('_', "-");
                    return format!("error: missing required argument '{label}'");
                }
                if name == "search" {
                    return "Provide at least one --in target.".into();
                }
            }
        }
        ErrorKind::InvalidSubcommand if name == "help" => {
            return "Unknown or missing command. Run githits --help for usage.".into();
        }
        ErrorKind::InvalidSubcommand if matches!(name, "settings" | "terms") => {
            return excess(command, args);
        }
        ErrorKind::InvalidSubcommand if name == "mcp" => {
            return "error: unknown option '--json'".into();
        }
        ErrorKind::InvalidSubcommand => {
            if let Some(sub) = error.get(ContextKind::InvalidSubcommand) {
                let sub = sub.to_string();
                // Commander registers these groups only when invoked by name.
                let names = command
                    .get_subcommands()
                    .map(Command::get_name)
                    .filter(|s| !matches!(*s, "pkg" | "code" | "search" | "search-status"));
                return format!(
                    "error: unknown command '{sub}'{}",
                    suggestion(&sub, names, "")
                );
            }
        }
        ErrorKind::UnknownArgument if !arg.starts_with('-') => return excess(command, args),
        ErrorKind::UnknownArgument | ErrorKind::TooManyValues => {
            let option = args
                .iter()
                .filter_map(|s| s.to_str())
                .find(|s| s.split_once('=').is_some_and(|(key, _)| key == arg))
                .unwrap_or(&arg);
            let hint = option
                .strip_prefix("--")
                .map(|word| {
                    suggestion(
                        word,
                        command.get_arguments().filter_map(clap::Arg::get_long),
                        "--",
                    )
                })
                .unwrap_or_default();
            return format!("error: unknown option '{option}'{hint}");
        }
        ErrorKind::InvalidValue | ErrorKind::ValueValidation => {
            let long = arg.split_whitespace().next().unwrap_or_default();
            let option = option_label(long, name);
            if error.kind() == ErrorKind::InvalidValue
                && value.is_empty()
                && args.last().is_some_and(|s| {
                    s == long
                        || s.to_string_lossy().len() == 2 && s.to_string_lossy().starts_with('-')
                })
            {
                return format!("error: option '{option}' argument missing");
            }
            let reason = match long {
                "--port" => auth::PORT_REQUIREMENT.to_owned(),
                "--license" => "Allowed choices are strict, yolo, custom.".into(),
                "--source" => return format!("Unsupported source '{value}'."),
                _ => match error.get(ContextKind::ValidValue) {
                    Some(ContextValue::Strings(choices)) if !choices.is_empty() => {
                        format!("Allowed choices are {}.", choices.join(", "))
                    }
                    _ => return error.to_string().lines().next().unwrap().to_owned(),
                },
            };
            return format!("error: option '{option}' argument '{value}' is invalid. {reason}");
        }
        _ => {}
    }
    error.to_string().lines().next().unwrap().to_owned()
}

// Commander includes the option's public value label and short spelling.
fn option_label(long: &str, name: &str) -> String {
    let label = match long {
        "--limit" if name == "resolve" => "-n, --limit <n>",
        "--query" => "-q, --query <text>",
        "--lang" if name == "example" => "-l, --lang <language>",
        "--severity" => "-s, --severity <level>",
        "--lifecycle" => "-l, --lifecycle <phases>",
        "--before-context" => "-B, --before-context <n>",
        "--after-context" => "-A, --after-context <n>",
        "--context" => "-C, --context <n>",
        "--depth" | "--limit" | "--offset" | "--start" | "--end" | "--max-files" => {
            return format!("{long} <n>");
        }
        "--max-patch-bytes" => "--max-patch-bytes <bytes>",
        "--package" => "--package <spec>",
        "--license" => "--license <mode>",
        "--wait" => "--wait <ms>",
        "--in" => "--in <target>",
        "--registry" => "--registry <list>",
        "--intent-hint" => "--intent-hint <text>",
        "--prefer-kind" => "--prefer-kind <kind>",
        "--thread" => "--thread <UUID>",
        "--source-format" => "--source-format <format>",
        "--from" | "--to" => return format!("{long} <version>"),
        "--changes" => "--changes <view>",
        "--git-ref" => "--git-ref <ref>",
        "--repo-url" => "--repo-url <url>",
        "--file-type" => "--file-type <type>",
        "--selector" => "--selector <name>",
        "--path-prefix" => "--path-prefix <prefix>",
        "--lines" => "--lines <range>",
        "--lang" => "--lang <language>",
        "--after" => "--after <cursor>",
        _ => return format!("{long} <{}>", long.trim_start_matches('-')),
    };
    label.to_owned()
}

fn excess(command: &Command, args: &[OsString]) -> String {
    let expected = command.get_positionals().count();
    let mut count = 0;
    let mut tokens = args.iter();
    while let Some(token) = tokens.next() {
        if token == "--" {
            count += tokens.count();
            break;
        }
        let word = token.to_string_lossy();
        if !word.starts_with('-') {
            count += 1;
        } else if command.get_opts().any(|opt| {
            opt.get_action().takes_values()
                && (opt.get_long() == word.strip_prefix("--")
                    || opt
                        .get_short()
                        .is_some_and(|short| word == format!("-{short}")))
        }) {
            tokens.next();
        }
    }
    let noun = if expected == 1 {
        "argument"
    } else {
        "arguments"
    };
    format!(
        "error: too many arguments for '{}'. Expected {expected} {noun} but got {count}.",
        command.get_name()
    )
}

// Match Commander 14's nearest edit-distance ties and similarity cutoff.
fn suggestion<'a>(word: &str, candidates: impl Iterator<Item = &'a str>, prefix: &str) -> String {
    let mut best = 3;
    let mut matches = Vec::new();
    for candidate in candidates {
        if candidate.len() <= 1 || candidate.len().abs_diff(word.len()) > best {
            continue;
        }
        let distance = strsim::osa_distance(word, candidate);
        if distance > best || 5 * distance >= 3 * word.len().max(candidate.len()) {
            continue;
        }
        if distance < best {
            matches.clear();
            best = distance;
        }
        matches.push(format!("{prefix}{candidate}"));
    }
    matches.sort();
    match matches.as_slice() {
        [] => String::new(),
        [one] => format!("\n(Did you mean {one}?)"),
        _ => format!("\n(Did you mean one of {}?)", matches.join(", ")),
    }
}
