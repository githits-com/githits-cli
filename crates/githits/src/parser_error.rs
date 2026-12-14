//! Translate clap diagnostics at the CLI boundary. On parse failure there are
//! no parsed flags yet, so use the same raw --json check as the TypeScript CLI.
use crate::{auth, configuration};
use clap::error::{ContextKind, ContextValue, ErrorKind};
use clap::{Arg, ArgAction, Command, Error};
use std::ffi::OsString;
use std::io::{self, Write};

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
    let message = match error.kind() {
        ErrorKind::UnknownArgument if !command.has_subcommands() => {
            option_or_excess(command, args, error)
        }
        ErrorKind::InvalidSubcommand
            if matches!(command.get_name(), "mcp" | "settings" | "terms") =>
        {
            option_or_excess(command, args, error)
        }
        _ => message(command, args, error),
    };
    let output = if json {
        configuration(&message).json()
    } else {
        message
    };
    let _ = writeln!(io::stderr().lock(), "{output}");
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
        ErrorKind::UnknownArgument | ErrorKind::TooManyValues => {
            let option = args
                .iter()
                .filter_map(|s| s.to_str())
                .find(|s| *s == arg || s.split_once('=').is_some_and(|(key, _)| key == arg))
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

// Clap stops at the first extra operand. Commander checks options first,
// then reports the total operand count. Reuse clap's own option definitions
// so grouped flags, option values and -- keep their original meaning.
fn option_or_excess(command: &Command, args: &[OsString], original: &Error) -> String {
    let mut diagnostic = Command::new("diagnostic")
        .no_binary_name(true)
        .disable_help_flag(true)
        .args(
            command
                .get_arguments()
                .filter(|arg| !arg.is_positional())
                .cloned(),
        )
        .arg(Arg::new("operands").num_args(0..));
    // Commander validates the login port before rejecting --json. Let
    // clap check its value here without making --json a valid login flag.
    if command.get_name() == "login" {
        diagnostic = diagnostic.arg(Arg::new("json").long("json").action(ArgAction::SetTrue));
    }
    let parsed = match diagnostic.try_get_matches_from(args) {
        Ok(parsed) => parsed,
        Err(error) => return message(command, args, &error),
    };
    if command.get_name() == "login" && args.iter().any(|arg| arg == "--json") {
        return message(command, args, original);
    }
    let expected = command.get_positionals().count();
    let count = parsed.get_raw("operands").map_or(0, Iterator::count);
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
    let length = word.chars().count();
    let mut best = 3;
    let mut matches = Vec::new();
    for candidate in candidates {
        if candidate.len() <= 1 || candidate.len().abs_diff(length) > best {
            continue;
        }
        let distance = strsim::osa_distance(word, candidate);
        if distance > best || 5 * distance >= 3 * length.max(candidate.len()) {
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
