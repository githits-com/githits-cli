//! Replay discovery arguments only where the host knows which inputs are targets.
use crate::{Cli, Failure, quote_cli_arg};
use clap::CommandFactory;
use serde_json::{Value, json};

pub(super) fn mcp(error: &mut Failure, tool: &str, args: &Value) {
    if error.code != "REF_NOT_FOUND" {
        return;
    }
    let mut changes = Vec::new();
    let mut visit = |key: String, value: &Value| {
        if let Some(next) = value.as_str().and_then(|v| error.corrected_ref_target(v)) {
            changes.push(format!("{key}={}", json!(next)));
        }
    };
    if matches!(tool, "list" | "read" | "search") {
        visit("target".into(), &args["target"]);
    }
    if matches!(tool, "grep" | "search")
        && let Some(targets) = args["targets"].as_array()
    {
        for (i, target) in targets.iter().enumerate() {
            if tool == "grep" {
                visit(format!("targets[{i}].target"), &target["target"]);
            } else {
                visit(format!("targets[{i}]"), target);
            }
        }
    }
    if !changes.is_empty() {
        let omit = match tool {
            "list" if args["after"].is_string() => " Omit after.",
            "grep" if args["cursor"].is_string() => " Omit cursor.",
            _ => "",
        };
        set_action(
            error,
            format!("Retry {tool} with {}.{omit}", changes.join(", ")),
        );
    }
}

fn set_action(error: &mut Failure, action: String) {
    if let Some(details) = &mut error.details {
        details["action"] = json!(action);
    }
}

pub(super) fn cli(error: &mut Failure) {
    if error.code == "REF_NOT_FOUND"
        && let Some(action) = command(error, std::env::args().skip(1).collect())
    {
        set_action(error, action);
    }
}

// Use the parser's option definitions to distinguish target operands from a
// pattern, a file name or an option value with exactly the same spelling.
fn command(error: &Failure, args: Vec<String>) -> Option<String> {
    let start = args.iter().position(|a| a != "--no-color")?;
    let name = &args[start];
    let cli = Cli::command();
    let cmd = cli.find_subcommand(name)?;
    let mut next = args[..=start].to_vec();
    let mut rest = args[start + 1..].iter();
    let mut operands = false;
    let mut position = 0;
    let mut changed = false;
    let repo_mode = name == "read"
        && args
            .iter()
            .take_while(|a| *a != "--")
            .any(|a| a == "--repo-url" || a.starts_with("--repo-url="));
    while let Some(arg) = rest.next() {
        let mut replacement = None;
        if !operands && arg == "--" {
            operands = true;
        } else if !operands && let Some(long) = arg.strip_prefix("--") {
            let (flag, attached) = long
                .split_once('=')
                .map_or((long, None), |(k, v)| (k, Some(v)));
            if cmd
                .get_arguments()
                .any(|a| a.get_long() == Some(flag) && a.get_action().takes_values())
            {
                let value = match attached {
                    Some(v) => v,
                    None => rest.next()?,
                };
                if matches!(flag, "after" | "cursor") {
                    // A continuation belongs to the old target selection.
                    continue;
                }
                let corrected = match (name.as_str(), flag) {
                    ("search", "in") => error.corrected_ref_target(value),
                    ("read", "git-ref") => {
                        let repo = error.details.as_ref()?["repoUrl"].as_str()?;
                        let prefix = format!("{repo}@");
                        error
                            .corrected_ref_target(&format!("{prefix}{value}"))
                            .and_then(|s| s.strip_prefix(&prefix).map(str::to_owned))
                    }
                    _ => None,
                };
                changed |= corrected.is_some();
                let result = corrected.as_deref().unwrap_or(value);
                if attached.is_some() {
                    next.push(format!("--{flag}={result}"));
                } else {
                    next.extend([arg.clone(), result.into()]);
                }
                continue;
            }
        } else if !operands && arg.starts_with('-') && arg.len() > 1 {
            let takes_value = arg.char_indices().skip(1).find(|(_, short)| {
                cmd.get_arguments()
                    .any(|a| a.get_short() == Some(*short) && a.get_action().takes_values())
            });
            if takes_value.is_some_and(|(offset, _)| offset + 1 == arg.len()) {
                next.extend([arg.clone(), rest.next()?.clone()]);
                continue;
            }
        } else {
            let target = match name.as_str() {
                "grep" => position > 0,
                "list" | "read" => position == 0 && !repo_mode,
                _ => false,
            };
            if target {
                replacement = error.corrected_ref_target(arg);
            }
            position += 1;
        }
        changed |= replacement.is_some();
        next.push(replacement.unwrap_or_else(|| arg.clone()));
    }
    changed.then(|| {
        format!(
            "Try: githits {}",
            next.iter()
                .map(|arg| quote_cli_arg(arg))
                .collect::<Vec<_>>()
                .join(" ")
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn failure() -> Failure {
        Failure {
            details: Some(
                json!({"repoUrl":"https://github.com/x/y","requestedRef":"bad",
                "suggestedRefs":[{"ref":"v2"}],"availableRefs":[{"ref":"main"}]}),
            ),
            ..Failure::new("REF_NOT_FOUND", "Missing.", false)
        }
    }

    #[test]
    fn replay_changes_only_the_matching_target_and_drops_stale_continuations() {
        for (input, expected) in [
            (
                "grep -FiC2 github:x/y@bad github:x/y@bad --path github:x/y@bad --cursor abc --json",
                "grep -FiC2 github:x/y@bad github:x/y@v2 --path github:x/y@bad --json",
            ),
            (
                "list -Rs --after=abc github:x/y@bad github:x/y@bad",
                "list -Rs github:x/y@v2 github:x/y@bad",
            ),
            (
                "read --repo-url https://github.com/x/y --git-ref=bad github:x/y@bad",
                "read --repo-url https://github.com/x/y --git-ref=v2 github:x/y@bad",
            ),
            (
                "read -- github:x/y@bad#foo -file",
                "read -- 'github:x/y@v2#foo' -file",
            ),
            (
                "search router --in=github:x/y@bad --in github:z/y@bad --wait 0",
                "search router --in=github:x/y@v2 --in github:z/y@bad --wait 0",
            ),
        ] {
            let args = input.split_whitespace().map(str::to_owned).collect();
            assert_eq!(
                command(&failure(), args).unwrap(),
                format!("Try: githits {expected}")
            );
        }
    }

    #[test]
    fn mcp_names_only_the_affected_inputs_and_prefers_suggestions() {
        for (tool, args, changes) in [
            (
                "read",
                json!({"target":"github:x/y@bad"}),
                r#"target="github:x/y@v2""#,
            ),
            (
                "search",
                json!({"targets":["npm:y","github:x/y@bad"]}),
                r#"targets[1]="github:x/y@v2""#,
            ),
            (
                "grep",
                json!({"targets":[{"target":"github:a/y@bad"},{"target":"github:x/y@bad"}]}),
                r#"targets[1].target="github:x/y@v2""#,
            ),
        ] {
            let mut error = failure();
            mcp(&mut error, tool, &args);
            assert_eq!(
                error.details.as_ref().unwrap()["action"],
                format!("Retry {tool} with {changes}.")
            );
            assert_eq!(
                error.text(80, None),
                format!(
                    "Repository https://github.com/x/y has no ref bad.\n\nRetry {tool} with {changes}."
                )
            );
        }
    }
}

#[cfg(test)]
mod review_tests {
    use super::*;
    fn missing() -> Failure {
        Failure {
            details: Some(
                json!({"repoUrl":"https://github.com/x/y","requestedRef":"bad","availableRefs":[{"ref":"main"}]}),
            ),
            ..Failure::new("REF_NOT_FOUND", "Missing.", false)
        }
    }
    #[test]
    fn exact_pattern_survives_terminal_rendering() {
        let args = ["grep", "-F", "a\tb", "github:x/y@bad"].map(str::to_owned);
        let mut error = missing();
        let action = command(&error, args.to_vec()).unwrap();
        set_action(&mut error, action);
        assert!(
            error
                .text(80, None)
                .ends_with(r"Try: githits grep -F $'a\x09b' github:x/y@main")
        );
    }
    #[test]
    fn retry_names_only_declared_targets_and_discards_the_cursor() {
        for (tool, args, expected) in [
            (
                "list",
                json!({"target":"github:x/y@bad","after":"page"}),
                r#"Retry list with target="github:x/y@main". Omit after."#,
            ),
            (
                "grep",
                json!({"target":"github:x/y@bad","targets":[{"target":"github:x/y@bad"}],"cursor":"page"}),
                r#"Retry grep with targets[0].target="github:x/y@main". Omit cursor."#,
            ),
        ] {
            let mut error = missing();
            mcp(&mut error, tool, &args);
            assert_eq!(error.details.unwrap()["action"], expected);
        }
    }
    #[test]
    fn fragment_delimiters_in_suggested_refs_are_not_replayed_as_selectors() {
        let mut error = missing();
        error.details.as_mut().unwrap()["availableRefs"][0]["ref"] = json!("release#2");
        assert_eq!(error.corrected_ref_target("github:x/y@bad"), None);
    }
}
