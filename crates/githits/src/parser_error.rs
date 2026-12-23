//! Translate clap diagnostics at the CLI boundary. On parse failure there are
//! no parsed flags yet, so use the same raw --json check as the TypeScript CLI.
use crate::{auth, configuration};
use clap::error::{ContextKind, ContextValue, ErrorKind};
use clap::{Arg, ArgAction, Command, Error};
use std::ffi::OsString;
use std::io::{self, Write};

pub(super) fn print(root: &Command, argv: &[OsString], error: &Error) {
    let json = argv[1..].iter().any(|arg| arg == "--json");
    if let Some(message) = retired_docs(&argv[1..]) {
        let output = if json {
            configuration(message).json()
        } else {
            githits_tools::wrap_terminal_prose(message, crate::terminal::stderr_width(80))
        };
        let _ = writeln!(io::stderr().lock(), "{output}");
        return;
    }
    let init = argv.get(1).is_some_and(|s| s == "init");
    let uninstall = argv.get(1).is_some_and(|s| s == "uninstall");
    let settings = argv.get(1).is_some_and(|s| s == "settings");
    let login = argv.get(1).is_some_and(|s| s == "login");
    let port_error = login
        && error
            .get(ContextKind::InvalidArg)
            .is_some_and(|arg| arg.to_string() == "--port <port>");
    if !json
        && error.kind() == ErrorKind::InvalidSubcommand
        && argv
            .get(1)
            .and_then(|arg| arg.to_str())
            .is_some_and(|name| {
                root.find_subcommand(name).is_none() && name != "help" && !name.starts_with('-')
            })
    {
        let name = argv[1].to_string_lossy();
        let hint = suggestion(&name, root.get_subcommands().map(Command::get_name), "");
        let _ = writeln!(
            io::stderr().lock(),
            "error: unknown command '{name}'{hint}\n\nUsage: githits [OPTIONS] <COMMAND>\n\nFor help, run\n  githits --help"
        );
        return;
    }
    if !json && !init && !uninstall && !settings && !port_error {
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
        // Setup and removal count excess operands after parsing all flags.
        ErrorKind::UnknownArgument if !init && !uninstall && !command.has_subcommands() => {
            option_or_excess(command, args)
        }
        ErrorKind::InvalidSubcommand
            if matches!(command.get_name(), "mcp" | "settings" | "terms") =>
        {
            option_or_excess(command, args)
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

fn retired_docs(args: &[OsString]) -> Option<&'static str> {
    let mut args = args.iter().filter(|arg| *arg != "--no-color");
    let mut group = args.next()?;
    if group == "help" {
        group = args.next()?;
    }
    if group != "docs" {
        return None;
    }
    match args.next().and_then(|action| action.to_str()) {
        Some("list") => Some(
            "`githits docs list` has been removed.\n\nFor a documentation website, use\n  githits list site:<host[/path]>\n\nFor package files, use\n  githits list <package>",
        ),
        Some("read") if args.any(|arg| arg.as_encoded_bytes().starts_with(b"repo-page:")) => Some(
            "`githits docs read` has been removed.\n\nPage IDs without a branch, tag or commit cannot be read directly. Find the page again with\n  githits search \"<topic>\" --source docs --in <repo>\n\nThen read the target it returns, or a page ID that names a branch, tag or commit, with\n  githits read <target>",
        ),
        Some("read") => Some(
            "`githits docs read` has been removed.\n\nFor a page URL or page ID, use\n  githits read <target>",
        ),
        _ => Some(
            "`githits docs` has been removed.\n\nFor a documentation website, use\n  githits list site:<host[/path]>\n\nFor package files, use\n  githits list <package>\n\nFor a page URL or page ID, use\n  githits read <target>",
        ),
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
                    .filter(|s| {
                        name != "githits"
                            || !matches!(*s, "pkg" | "code" | "search" | "search-status")
                    });
                return format!(
                    "error: unknown command '{sub}'{}",
                    suggestion(&sub, names, "")
                );
            }
        }
        ErrorKind::UnknownArgument | ErrorKind::TooManyValues => {
            // Commander reports a missing option value before unknown flags.
            if name == "init" {
                if let Some(message) = init_value_error(command, args) {
                    return message;
                }
            } else if !args.iter().any(|arg| arg == "--")
                && let Some(last) = args.last().and_then(|s| s.to_str())
                && let Some(opt) = command.get_opts().find(|opt| {
                    opt.get_action().takes_values()
                        && (opt
                            .get_long()
                            .is_some_and(|long| last.strip_prefix("--") == Some(long))
                            || opt
                                .get_short()
                                .is_some_and(|short| last == format!("-{short}")))
                })
                && let Some(long) = opt.get_long()
            {
                return format!(
                    "error: option '{}' argument missing",
                    option_label(command, &format!("--{long}"))
                );
            }
            let option = args
                .iter()
                .filter_map(|s| s.to_str())
                .find_map(|token| {
                    // Login's diagnostic parse recognizes --json only to validate
                    // the port. It is still an unknown option in input order.
                    if (name == "login" && token == "--json")
                        || token == arg
                        || token.split_once('=').is_some_and(|(key, _)| key == arg)
                    {
                        return Some(token.to_owned());
                    }
                    // Clap names the first rejected letter. Commander reports the
                    // unconsumed suffix of a group of short flags.
                    if !arg.starts_with('-') || arg.starts_with("--") {
                        return None;
                    }
                    let flags = token.strip_prefix('-')?;
                    let suffix = flags.trim_start_matches(|c| {
                        command
                            .get_arguments()
                            .any(|a| a.get_short() == Some(c) && !a.get_action().takes_values())
                    });
                    suffix.starts_with(&arg[1..]).then(|| format!("-{suffix}"))
                })
                .unwrap_or(arg);
            let hint = option
                .strip_prefix("--")
                .map(|word| {
                    suggestion(
                        word,
                        command
                            .get_arguments()
                            .filter_map(clap::Arg::get_long)
                            .chain(["version"]),
                        "--",
                    )
                })
                .unwrap_or_default();
            return format!("error: unknown option '{option}'{hint}");
        }
        ErrorKind::InvalidValue | ErrorKind::ValueValidation => {
            let long = arg.split_whitespace().next().unwrap_or_default();
            let option = option_label(command, long);
            if error.kind() == ErrorKind::InvalidValue
                && value.is_empty()
                && !args
                    .iter()
                    .any(|s| s.to_string_lossy().strip_suffix('=') == Some(long))
                && !args
                    .windows(2)
                    .any(|pair| pair[0] == long && pair[1].is_empty())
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

// Commander validates init's value options before reporting unknown flags.
// An option value may itself look like a flag, including the "--" delimiter.
fn init_value_error(command: &Command, args: &[OsString]) -> Option<String> {
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        let raw = arg.to_str()?;
        if raw == "--" {
            break;
        }
        let (option, inline) = raw
            .split_once('=')
            .map_or((raw, None), |(key, value)| (key, Some(value)));
        if !matches!(option, "--install-agents" | "--port") {
            continue;
        }
        let Some(value) = inline.or_else(|| args.next()?.to_str()) else {
            return Some(format!(
                "error: option '{}' argument missing",
                option_label(command, option)
            ));
        };
        if option == "--port"
            && let Err(reason) = auth::parse_port(value)
        {
            return Some(format!(
                "error: option '{}' argument '{value}' is invalid. {reason}",
                option_label(command, option)
            ));
        }
    }
    None
}

// Commander includes the option's public value label and short spelling.
fn option_label(command: &Command, long: &str) -> String {
    let name = long.trim_start_matches('-');
    let short = command
        .get_opts()
        .find(|opt| opt.get_long() == Some(name))
        .and_then(Arg::get_short)
        .map_or_else(String::new, |short| format!("-{short}, "));
    // Native help uses clap's uppercase metavariables. Keep those separate
    // from the public labels in the TypeScript parser diagnostics.
    let label = match name {
        "install-agents" => "ids",
        "query" | "intent-hint" => "text",
        "lang" => "language",
        "severity" => "level",
        "lifecycle" => "phases",
        "before-context" | "after-context" | "context" | "depth" | "limit" | "offset" | "start"
        | "end" | "max-files" => "n",
        "max-patch-bytes" => "bytes",
        "package" => "spec",
        "license" => "mode",
        "wait" => "ms",
        "in" => "target",
        "registry" => "list",
        "prefer-kind" => "kind",
        "thread" => "UUID",
        "source-format" => "format",
        "from" | "to" => "version",
        "changes" => "view",
        "git-ref" => "ref",
        "repo-url" => "url",
        "file-type" => "type",
        "selector" => "name",
        "path-prefix" => "prefix",
        "lines" => "range",
        "after" => "cursor",
        _ => name,
    };
    format!("{short}{long} <{label}>")
}

// Clap stops at the first extra operand. Commander checks options first,
// then reports the total operand count. Reuse clap's own option definitions
// so grouped flags, option values and -- keep their original meaning.
fn option_or_excess(command: &Command, args: &[OsString]) -> String {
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
        return "error: unknown option '--json'".into();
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
    // Commander's JavaScript strings use UTF-16. Candidate names are ASCII,
    // so each surrogate counts as one non-matching character.
    let word: String = word
        .encode_utf16()
        .map(|unit| char::from_u32(unit.into()).unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect();
    let length = word.chars().count();
    let mut best = 3;
    let mut matches = Vec::new();
    for candidate in candidates {
        if candidate.len() <= 1 || candidate.len().abs_diff(length) > best {
            continue;
        }
        let distance = strsim::osa_distance(&word, candidate);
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
    matches.dedup();
    match matches.as_slice() {
        [] => String::new(),
        [one] => format!("\n(Did you mean {one}?)"),
        _ => format!("\n(Did you mean one of {}?)", matches.join(", ")),
    }
}
