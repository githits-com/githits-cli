//! Shared release evidence. The gateway determines status and freshness.
use super::{date, text::format_lifecycle, wrap};
use githits_api::{Lifecycle, UpstreamSupport, Url};
use serde_json::{Value, json};

pub(super) fn support_json(s: &UpstreamSupport, verbose: bool) -> Value {
    let mut support = json!({
        "product":s.product, "line":s.line, "version":s.version, "scope":s.scope,
        "status":s.status.to_ascii_uppercase(), "endsOn":s.ends_on, "stale":s.stale,
        "securityEvidence":s.security_evidence.iter().map(|c| json!({
            "source":c.source, "observedAt":c.observed_at, "endsOn":c.ends_on,
            "authority":c.authority.to_ascii_uppercase(),"method":c.method.to_ascii_uppercase()
        })).collect::<Vec<_>>(),
        "gaps":s.gaps.iter().map(|g|json!({"source":g.source,"reason":g.reason.to_ascii_uppercase()})).collect::<Vec<_>>()
    });
    if let Some(claims) = s
        .status_evidence
        .as_ref()
        .filter(|claims| verbose || !claims.is_empty())
    {
        support["statusEvidence"] = Value::Array(claims.iter().map(|c| {
            let mut claim=json!({"source":c.source,"observedAt":c.observed_at,"status":c.status.to_ascii_uppercase()});
            if verbose {
                claim["authority"]=json!(c.authority.to_ascii_uppercase());
                claim["method"]=json!(c.method.to_ascii_uppercase());
            }
            claim
        }).collect());
    }
    support
}

pub(crate) fn has_notice(data: &Lifecycle) -> bool {
    !data.findings.is_empty() || !data.retained_warnings.is_empty()
}

pub(crate) fn registry_notice(
    raw: Option<&Lifecycle>,
    version: &str,
    width: usize,
    verbose: bool,
    heading: bool,
    verbose_flag: &str,
) -> Option<String> {
    raw.filter(|l| has_notice(l))
        .map(|l| format_lifecycle(l, verbose, version, width.max(1), heading, verbose_flag))
}

pub(crate) fn release_sections(
    raw: Option<&Lifecycle>,
    version: &str,
    width: usize,
    verbose: bool,
    overview: bool,
    verbose_flag: &str,
) -> Vec<String> {
    let mut sections = Vec::new();
    if let Some(s) = raw.and_then(|l| l.upstream_support.as_ref()) {
        let subject = format!("{} {} security support", s.product, s.line);
        let headline = match (s.status.as_str(), s.ends_on.as_deref(), s.stale) {
            ("conflicting", _, _) => Some(format!(
                "{subject} is disputed. Sources disagree on status or dates."
            )),
            ("end_of_life", Some(end), true) => Some(format!(
                "WARNING: {subject} is unconfirmed. Stale evidence last reported an end date of {end}."
            )),
            ("end_of_life", Some(end), false) => Some(format!(
                "WARNING: {subject} ended {end}. Upstream security fixes may no longer arrive."
            )),
            ("end_of_life", None, true) => Some(format!(
                "WARNING: {subject} is unconfirmed. Stale evidence last reported end of life."
            )),
            ("end_of_life", None, false) => Some(format!(
                "WARNING: {subject} ended. Upstream security fixes may no longer arrive."
            )),
            _ if !verbose && !overview => None,
            ("supported", Some(end), false) => Some(format!("{subject} ends {end}.")),
            ("supported", None, false) => Some(format!("{subject} is active.")),
            (_, Some(end), true) => Some(format!(
                "{subject} is unconfirmed. Last reported end date: {end} (stale)."
            )),
            _ => Some(format!("{subject} is unconfirmed.")),
        };
        if let Some(headline) = headline {
            sections.push(
                std::iter::once(headline)
                    .chain(evidence(s, verbose, false))
                    .map(|line| wrap(&line, width, !line.contains("://")))
                    .collect::<Vec<_>>()
                    .join("\n"),
            );
        }
    }
    sections.extend(registry_notice(
        raw,
        version,
        width,
        verbose,
        true,
        verbose_flag,
    ));
    sections
}

fn short_source(value: &str) -> String {
    Url::parse(value)
        .ok()
        .and_then(|u| u.host_str().map(str::to_owned))
        .unwrap_or_else(|| value.into())
}

fn missing_schedule(s: &UpstreamSupport) -> bool {
    s.status == "unknown" && s.gaps.iter().any(|g| g.reason == "schedule_unavailable")
}

fn evidence(s: &UpstreamSupport, verbose: bool, upgrade: bool) -> Vec<String> {
    let mut lines = Vec::new();
    if verbose {
        if !s.scope.is_empty() {
            lines.push(format!("Scope: {}", s.scope));
        }
        for c in &s.security_evidence {
            lines.push(format!("Source: {}", c.source));
            lines.push(format!(
                "{} | {} | end {} | observed {}",
                c.authority.to_ascii_uppercase(),
                c.method.to_ascii_uppercase(),
                c.ends_on,
                c.observed_at
            ));
        }
        for c in s.status_evidence.iter().flatten() {
            lines.push(format!("Source: {}", c.source));
            lines.push(format!(
                "{} | {} | {} | observed {}",
                c.authority.to_ascii_uppercase(),
                c.method.to_ascii_uppercase(),
                c.status.to_ascii_uppercase(),
                c.observed_at
            ));
        }
        for g in &s.gaps {
            lines.push(format!(
                "Support gap: {} ({})",
                g.source,
                g.reason.to_ascii_uppercase()
            ));
        }
    } else {
        let mut sources = Vec::new();
        let mut add = |value| {
            if !sources.contains(&value) {
                sources.push(value)
            }
        };
        if upgrade && missing_schedule(s) {
            for gap in s.gaps.iter().filter(|g| g.reason == "schedule_unavailable") {
                add(short_source(&gap.source));
            }
        } else {
            let dated = s
                .security_evidence
                .iter()
                .map(|c| (&c.source, &c.observed_at));
            let undated = s
                .status_evidence
                .iter()
                .flatten()
                .map(|c| (&c.source, &c.observed_at));
            for (source, at) in dated.chain(undated) {
                let mut label = short_source(source);
                if s.stale {
                    let observed = date(Some(at)).unwrap_or_else(|| at.clone());
                    label.push_str(&format!(" (stale, observed {observed})"));
                }
                add(label);
            }
        }
        if sources.is_empty() && s.status_evidence.is_none() && s.ends_on.is_none() {
            for gap in s
                .gaps
                .iter()
                .filter(|g| g.reason == "security_date_unknown")
            {
                lines.push(format!(
                    "End date unavailable from {}",
                    short_source(&gap.source)
                ));
            }
        }
        if !sources.is_empty() {
            lines.push(format!("Source: {}", sources.join(", ")));
        }
    }
    lines
}

pub(crate) fn upgrade_support(
    current: Option<&Lifecycle>,
    target: Option<&Lifecycle>,
    verbose: bool,
) -> Vec<String> {
    let sides = [current, target].map(|l| l.and_then(|data| data.upstream_support.as_ref()));
    if !sides.iter().flatten().any(|s| {
        verbose || missing_schedule(s) || s.status == "conflicting" || s.status == "end_of_life"
    }) {
        return Vec::new();
    }
    let sources = sides.map(|s| s.map(|s| evidence(s, verbose, true)).unwrap_or_default());
    let shared = !verbose && sources[0] == sources[1];
    let mut lines = Vec::new();
    let mut ended = Vec::new();
    for (i, label) in ["Current", "Target"].into_iter().enumerate() {
        let Some(s) = sides[i] else {
            lines.push(format!("{label}: unconfirmed"));
            continue;
        };
        let fact = match (s.status.as_str(), s.ends_on.as_deref(), s.stale) {
            _ if missing_schedule(s) => "schedule unavailable".into(),
            ("conflicting", _, _) => "disputed (sources disagree)".into(),
            (_, Some(end), true) => format!("unconfirmed (stale end date {end})"),
            ("end_of_life", None, true) => "unconfirmed (stale end-of-life report)".into(),
            ("end_of_life", end, false) => {
                ended.push(label.to_ascii_lowercase());
                end.map_or_else(|| "ended".into(), |end| format!("ended {end}"))
            }
            ("supported", None, false) => "supported".into(),
            ("supported", Some(end), false) => format!("supported until {end}"),
            _ => "unconfirmed".into(),
        };
        lines.push(format!("{label}: {} {} {fact}", s.product, s.line));
        if !shared || i == 1 {
            lines.extend_from_slice(&sources[i]);
        }
    }
    if let Some(side) = ended.first() {
        let releases = if ended.len() == 2 {
            "either release".into()
        } else {
            format!("the {side} release")
        };
        lines.push(format!(
            "WARNING: Upstream security fixes may no longer arrive for {releases}."
        ));
    }
    lines
}
