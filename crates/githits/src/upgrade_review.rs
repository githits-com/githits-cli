use crate::{Environment, Failure, client, configuration, package_report, terminal};
use clap::Args;
use githits_tools::{
    Format, Target, UpgradePairInput, UpgradeReviewInput, UpgradeReviewOutcome, UpgradeReviewQuery,
    UpgradeReviewSyntax, UpgradeReviewTextOptions,
};
use std::process::ExitCode;

const RANGE_GRAMMAR: &str = "<registry>:<name>@<current>..<target>";

#[derive(Args)]
#[command(
    about = "Report dependency upgrade evidence",
    after_help = "Package range: <registry>:<name>@<current>..<target>.\n\nExamples:\n  githits pkg upgrade-review npm:zod@4.3.6..4.4.3\n  githits pkg upgrade-review npm:zod@4.3.6 --to 4.4.3\n  githits pkg upgrade-review --package npm:zod@4.3.6..4.4.3 --package npm:lint-staged@16.2.7..16.4.0"
)]
pub(crate) struct UpgradeReviewArgs {
    /// Package spec with a current version and an inline range or --to.
    spec: Option<String>,
    /// Target version or matching package spec for single-package mode.
    #[arg(long)]
    to: Option<String>,
    /// Repeat a package upgrade range for a batch of up to 30.
    #[arg(long = "package", value_name = "SPEC")]
    packages: Vec<String>,
    /// Skip transitive vulnerability summaries.
    #[arg(long)]
    no_transitive_security: bool,
    /// Compare transitive dependency issue summaries.
    #[arg(long)]
    dependency_issues: bool,
    /// Minimum severity for direct and dependency findings. Use medium, high, or critical. Set low or omit the filter to include unrated findings.
    #[arg(long)]
    min_severity: Option<String>,
    /// Changelog filter: actionable, important, or all (default: focused).
    #[arg(long)]
    changes: Option<String>,
    /// Show all matching statements, full batch reports and expanded dependency examples.
    #[arg(short, long)]
    verbose: bool,
    /// Emit summary JSON. Combine with --verbose for full evidence.
    #[arg(long)]
    json: bool,
}

impl UpgradeReviewArgs {
    pub(crate) async fn run(self, auto_login: Option<crate::AutoLogin>) -> ExitCode {
        let options = UpgradeReviewTextOptions {
            syntax: UpgradeReviewSyntax::Cli,
            width: terminal::stdout_width(80),
            color: terminal::stdout_color(),
            verbose: self.verbose,
        };
        let format = if self.json {
            Format::Json
        } else {
            Format::Text
        };
        package_report::run_cli(
            self.spec.as_deref().unwrap_or_default(),
            format,
            options.width,
            auto_login,
            self.prepare(format),
            async |query, environment, credential| {
                let outcome = query.run(&client(environment, credential)?).await?;
                Ok(render(&outcome, format, options))
            },
        )
        .await
    }

    fn prepare(&self, format: Format) -> Result<UpgradeReviewQuery, Failure> {
        let (current_field, target_field) = if !self.packages.is_empty() {
            (
                "current version in --package",
                "target version in --package",
            )
        } else if self.spec.is_some() && self.to.is_some() {
            ("current version in <spec>", "--to")
        } else {
            ("current version in <spec>", "target version in <spec>")
        };
        self.input(format)?
            .prepare_with_version_fields(current_field, target_field)
    }

    fn input(&self, format: Format) -> Result<UpgradeReviewInput, Failure> {
        let mut input = UpgradeReviewInput {
            skip_transitive_security: Some(self.no_transitive_security),
            include_dependency_issues: Some(self.dependency_issues),
            min_severity: self.min_severity.clone(),
            changes: self.changes.clone(),
            verbose: Some(self.verbose),
            format,
            ..Default::default()
        };
        if let Some(spec) = self.spec.as_deref() {
            if !self.packages.is_empty() {
                return Err(configuration(
                    "Pass one of these forms: positional <spec>@<current> --to <target>; positional <spec>@<current>..<target> range; or repeatable --package entries. Choose one form.",
                ));
            }
            let pair = parse_positional(spec, self.to.as_deref())?;
            input.registry = Some(pair.registry);
            input.package_name = Some(pair.package_name);
            input.current_version = Some(pair.current_version);
            input.target_version = Some(pair.target_version);
        } else if self.to.is_some() {
            return Err(configuration(
                "--to requires a positional <registry>:<name>@<current>.",
            ));
        } else if !self.packages.is_empty() {
            input.packages = Some(
                self.packages
                    .iter()
                    .map(|spec| parse_range(spec, RangeArgument::Package, None))
                    .collect::<Result<_, _>>()?,
            );
        }
        Ok(input)
    }
}

fn parse_positional(spec: &str, to: Option<&str>) -> Result<UpgradePairInput, Failure> {
    if let Some((_, suffix)) = version_suffix(spec) {
        if suffix.contains("->") {
            return Err(range_error(spec, RangeArgument::Positional, true));
        }
        if suffix.contains("..") {
            return parse_range(spec, RangeArgument::Positional, to);
        }
    }
    let package = Target::parse(spec)?;
    let Some(current) = package.version.as_deref() else {
        return Err(configuration(
            "Single-package upgrade review requires <spec>@<current> and --to <target>.",
        ));
    };
    let Some(to) = to.map(str::trim).filter(|to| !to.is_empty()) else {
        return Err(configuration(
            "Single-package upgrade review requires --to <target>.",
        ));
    };
    let target = if to.contains(':') {
        let invalid_target = || {
            configuration(&format!(
                "Invalid --to target. Pass a bare version or '{}:{}@<version>'.",
                package.registry, package.name
            ))
        };
        let target = Target::parse(to).map_err(|_| invalid_target())?;
        if target.registry != package.registry || target.name != package.name {
            return Err(invalid_target());
        }
        target.version.ok_or_else(invalid_target)?
    } else {
        to.into()
    };
    Ok(make_pair(&package, current, &target))
}

#[derive(Clone, Copy)]
enum RangeArgument {
    Positional,
    Package,
}

fn version_suffix(spec: &str) -> Option<(&str, &str)> {
    let at = spec.rfind('@')?;
    (at > spec.find(':').map_or(0, |colon| colon + 1)).then(|| (&spec[..at], &spec[at + 1..]))
}

fn parse_range(
    spec: &str,
    argument: RangeArgument,
    to: Option<&str>,
) -> Result<UpgradePairInput, Failure> {
    let Some((package, suffix)) = version_suffix(spec) else {
        return Err(range_error(spec, argument, false));
    };
    if suffix.contains("->") {
        return Err(range_error(spec, argument, true));
    }
    let Some((current, target)) = suffix.split_once("..") else {
        return Err(range_error(spec, argument, false));
    };
    if current.is_empty() || target.is_empty() || suffix.contains("...") || target.contains("..") {
        return Err(range_error(spec, argument, false));
    }
    if to.is_some() {
        return Err(configuration(&format!(
            "Positional range '{spec}' already contains the target version. Use '{spec}' without --to, or split it as '{package}@{current}' --to '{target}'.",
        )));
    }
    let package = Target::parse(&format!("{package}@{current}"))?;
    Ok(make_pair(&package, current, target))
}

fn range_error(spec: &str, argument: RangeArgument, arrow: bool) -> Failure {
    let label = match argument {
        RangeArgument::Positional => "positional range",
        RangeArgument::Package => "--package",
    };
    let detail = if arrow {
        format!("The '->' delimiter is not supported; use {RANGE_GRAMMAR}.")
    } else {
        format!("Expected {RANGE_GRAMMAR}.")
    };
    configuration(&format!("Invalid {label} '{spec}'. {detail}"))
}

fn make_pair(package: &Target, current: &str, target: &str) -> UpgradePairInput {
    UpgradePairInput {
        registry: package.registry.into(),
        package_name: package.name.clone(),
        current_version: current.into(),
        target_version: target.into(),
    }
}

pub(crate) async fn execute(input: UpgradeReviewInput) -> Result<String, Failure> {
    let format = input.format;
    let options = UpgradeReviewTextOptions {
        syntax: UpgradeReviewSyntax::Mcp,
        width: 80,
        color: false,
        verbose: input.verbose == Some(true),
    };
    let query = input.prepare()?;
    let environment = Environment::from_env()?;
    let credential = environment.credential().await?;
    let outcome = query.run(&client(environment, credential)?).await?;
    Ok(render(&outcome, format, options))
}

fn render(
    outcome: &UpgradeReviewOutcome,
    format: Format,
    options: UpgradeReviewTextOptions,
) -> String {
    match format {
        Format::Json => outcome.json().to_string(),
        Format::Text => outcome.text(options),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    #[derive(Parser)]
    struct Parsed {
        #[command(flatten)]
        args: UpgradeReviewArgs,
    }

    #[test]
    fn cli_repeated_packages_and_inline_ranges_preserve_scopes() {
        let parsed = Parsed::try_parse_from([
            "fixture",
            "--package",
            "npm:@fixture/a@1.2.3..2.0.0",
            "--package",
            "go:example.org/project@1.0.0..v2.0.0",
            "--no-transitive-security",
            "--json",
        ])
        .unwrap()
        .args;
        let input = parsed.input(Format::Json).unwrap();
        assert_eq!(input.skip_transitive_security, Some(true));
        let pairs = input.packages.unwrap();
        assert_eq!(pairs[0].package_name, "@fixture/a");
        assert_eq!(pairs[0].target_version, "2.0.0");
        assert_eq!(pairs[1].current_version, "1.0.0");
    }

    #[test]
    fn cli_qualified_targets_keep_the_source_identity_and_bare_version() {
        for (spec, to, registry, name, version) in [
            (
                "pypi:httpx@0.27.2",
                "pypi:httpx@0.28.1",
                "pypi",
                "httpx",
                "0.28.1",
            ),
            ("cargo:sample@1", "crates:sample@2", "crates", "sample", "2"),
            (
                "npm:@fixture/a@1",
                "npm:@fixture/a@2",
                "npm",
                "@fixture/a",
                "2",
            ),
            (
                "maven:fixture:lib@1",
                "maven:fixture:lib@2",
                "maven",
                "fixture:lib",
                "2",
            ),
            (
                "go:example.org/lib@1.0.0",
                "go:example.org/lib@2.0.0",
                "go",
                "example.org/lib",
                "2.0.0",
            ),
        ] {
            let args = Parsed::try_parse_from(["fixture", spec, "--to", to])
                .unwrap()
                .args;
            let input = args.input(Format::Json).unwrap();
            assert_eq!(input.registry.as_deref(), Some(registry));
            assert_eq!(input.package_name.as_deref(), Some(name));
            assert_eq!(input.target_version.as_deref(), Some(version));
            assert!(args.prepare(Format::Json).is_ok());
        }
    }

    #[test]
    fn cli_rejects_mismatched_and_malformed_targets() {
        for to in [
            "pypi:starlette@0.28.1",
            "npm:httpx@0.28.1",
            "pypi:httpx",
            "pypi:httpx@",
            "httpx@0.28.1",
            "pypi:httpx@0.28.1..0.29.0",
            "0.28.1..0.29.0",
        ] {
            let args = Parsed::try_parse_from(["fixture", "pypi:httpx@0.27.2", "--to", to])
                .unwrap()
                .args;
            let error = args.prepare(Format::Json).err().unwrap();
            assert!(
                error.message.starts_with("Invalid --to"),
                "{}",
                error.message
            );
        }
        let args = Parsed::try_parse_from([
            "fixture",
            "--package",
            "pypi:httpx@0.27.2..0.28.1",
            "--to",
            "0.28.1",
        ])
        .unwrap()
        .args;
        let error = args.prepare(Format::Json).err().unwrap();
        assert!(error.message.starts_with("--to requires a positional"));
    }

    #[test]
    fn cli_invalid_versions_name_the_argument_that_contains_them() {
        for (args, expected) in [
            (
                vec!["fixture", "npm:express@5.0.0", "--to", "v5.2.1"],
                "Invalid --to 'v5.2.1'",
            ),
            (
                vec!["fixture", "npm:express@5.0.0..v5.2.1"],
                "Invalid target version in <spec> 'v5.2.1'",
            ),
            (
                vec!["fixture", "--package", "npm:express@v5.0.0..5.2.1"],
                "Invalid current version in --package 'v5.0.0'",
            ),
        ] {
            let input = Parsed::try_parse_from(args).unwrap().args;
            let error = input.prepare(Format::Json).err().unwrap();
            assert!(error.message.starts_with(expected), "{}", error.message);
        }
    }

    #[tokio::test]
    async fn mcp_names_an_unsupported_registry_once() {
        let input = UpgradeReviewInput {
            registry: Some(" Foobar ".into()),
            package_name: Some("express".into()),
            current_version: Some("5.0.0".into()),
            target_version: Some("5.2.1".into()),
            ..Default::default()
        };
        let error = execute(input).await.unwrap_err();
        assert!(
            error
                .message
                .starts_with("Unsupported registry \"foobar\". Supported: ")
        );
        assert_eq!(error.message.matches("Unsupported registry").count(), 1);
    }

    #[test]
    fn conflicting_and_incomplete_cli_ranges_name_the_public_operand() {
        for (spec, to, fragment) in [
            (
                "npm:@fixture/a@1.2.3..2.0.0",
                Some("3.0.0"),
                "already contains the target version",
            ),
            (
                "npm:@fixture/a@1.2.3...2.0.0",
                None,
                "Invalid positional range",
            ),
            (
                "npm:@fixture/a@1.2.3->2.0.0",
                None,
                "The '->' delimiter is not supported",
            ),
            ("npm:@fixture/a@1.2.3", None, "requires --to <target>"),
        ] {
            let error = parse_positional(spec, to).unwrap_err();
            assert!(error.message.contains(fragment));
        }
    }
}
