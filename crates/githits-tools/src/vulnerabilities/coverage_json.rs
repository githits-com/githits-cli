//! What GitHits could not decide, as JSON. Single and batch reports have the
//! same evidence, but a single report writes its codes in capitals.
use crate::format::json_score;
use githits_api::{
    VulnerabilityComponentCoverage as Coverage, VulnerabilityCoverageGap as Gap,
    VulnerabilityDistributionOrigin as Origin, VulnerabilityMatchedSeverity,
};
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

/// How a report writes the backend's codes.
#[derive(Clone, Copy)]
pub(super) enum Codes {
    /// As the backend sends them, in a batch.
    Plain,
    /// In capitals, in a single report and in upgrade guidance.
    Capital,
}

impl Codes {
    fn write(self, code: &str) -> String {
        match self {
            Self::Plain => code.into(),
            Self::Capital => code.to_ascii_uppercase(),
        }
    }
}

pub(super) fn origins(origins: &[Origin], codes: Codes) -> Value {
    origins
        .iter()
        .map(|origin| {
            json!({
                "evidenceKind": codes.write(&origin.evidence_kind),
                "packageType": origin.package_type.as_ref().map(|kind| codes.write(kind)),
                "distribution": origin.distribution,
                "packageName": origin.package_name,
                "release": origin.release,
                "stream": origin.stream,
                "architecture": origin.architecture,
                "memberPaths": origin.member_paths,
                "sourcePackage": origin.source_package,
                "purl": origin.purl,
                "declarationPath": origin.declaration_path,
                "originalPath": origin.original_path,
            })
        })
        .collect()
}

pub(super) fn rows(rows: &[Coverage], codes: Codes) -> Value {
    rows.iter()
        .map(|row| {
            let severity = &row.version_matched_severity;
            let mut projected = json!({
                "component": row.component,
                "componentVersion": row.component_version,
                "platform": row.platform,
                "unresolvedAdvisoryCount": row.unresolved_advisory_count,
                "continuingAdvisoryCount": row.continuing_advisory_count,
                "reasons": row.reasons.iter().map(|reason| json!({
                    "reasonCode": reason.reason_code,
                    "summary": reason.summary,
                    "nextStep": reason.next_step,
                    "progress": codes.write(&reason.progress),
                    "advisoryCount": reason.advisory_count,
                    "advisoryIds": reason.advisory_ids,
                })).collect::<Vec<_>>(),
                "versionMatchedAdvisoryIds": row.version_matched_advisory_ids,
                "versionMatchedAdvisoryCount": row.version_matched_advisory_ids.len(),
                "versionMatchedSeveritySummary": severity_json(severity),
                "memberCount": row.member_count,
                "uncheckedVendorPatchMemberCount": row.unchecked_vendor_patch_member_count,
            });
            if !row.distribution_origins.is_empty() {
                projected["distributionOrigins"] = origins(&row.distribution_origins, codes);
            }
            projected
        })
        .collect()
}

/// Every check of a release. An absent fact is left out, except that no
/// undecided IDs (`null`) marks a check of the whole report.
pub(super) fn gaps(gaps: &[Gap], codes: Codes) -> Value {
    gaps.iter()
        .map(|gap| {
            let mut projected = json!(gap);
            projected["undecidedAdvisoryIds"] = json!(gap.undecided_advisory_ids);
            if let Some(progress) = &gap.progress {
                projected["progress"] = json!(codes.write(progress));
            }
            if !gap.distribution_origins.is_empty() {
                projected["distributionOrigins"] = origins(&gap.distribution_origins, codes);
            }
            projected
        })
        .collect()
}

/// Which place of the upgrade guidance a check belongs to. Each names what its
/// surroundings do not already say.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Place {
    Guidance,
    Candidate,
    Profile,
}

pub(super) fn upgrade_gaps(gaps: &[Gap], place: Place) -> Value {
    gaps.iter()
        .map(|gap| {
            let mut projected = json!({
                "check": gap.check,
                "reason": gap.reason,
                "message": gap.message,
                "nextStep": gap.next_step,
                "retryAt": gap.retry_at,
                "progress": gap.progress.as_ref().map(|code| Codes::Capital.write(code)),
                "advisoryId": gap.advisory_id,
                "advisoryCount": gap.advisory_count,
                "sampleAdvisoryIds": gap.sample_advisory_ids,
                "divergedFixBoundary": gap.diverged_fix_boundary,
            });
            if place != Place::Guidance {
                projected["component"] = json!(gap.component);
            }
            if place == Place::Profile {
                projected["componentVersion"] = json!(gap.component_version);
                projected["platform"] = json!(gap.platform);
            }
            projected
        })
        .collect()
}

/// The checks of compact JSON: how many there are for each reason, and each
/// distinct next step.
pub(super) fn compact_gaps(gaps: &[Gap], summary: &mut Map<String, Value>) {
    #[derive(Default)]
    struct Count<'a> {
        count: u64,
        ids: BTreeSet<&'a String>,
        /// `None` while every check is about the whole report.
        undecided: Option<Vec<&'a String>>,
        origins: Vec<Value>,
    }
    let mut steps = Vec::new();
    let mut counts = BTreeMap::<_, Count<'_>>::new();
    for gap in gaps {
        let mut step = json!({"nextStep": gap.next_step});
        if let Some(at) = &gap.retry_at {
            step["retryAt"] = json!(at);
        }
        if let Some(progress) = &gap.progress {
            step["progress"] = json!(Codes::Capital.write(progress));
        }
        if !steps.contains(&step) {
            steps.push(step);
        }
        let count = counts.entry((&gap.check, &gap.reason)).or_default();
        count.count += 1;
        count.ids.extend(&gap.advisory_id);
        if let Some(ids) = &gap.undecided_advisory_ids {
            let undecided = count.undecided.get_or_insert_default();
            for id in ids {
                if !undecided.contains(&id) {
                    undecided.push(id);
                }
            }
        }
        // These checks do not name their component otherwise.
        if let Some(component) = &gap.component
            && !gap.distribution_origins.is_empty()
        {
            let mut place = json!({
                "component": component,
                "distributionOrigins": origins(&gap.distribution_origins, Codes::Capital),
            });
            for (key, value) in [
                ("componentVersion", &gap.component_version),
                ("platform", &gap.platform),
            ] {
                if let Some(value) = value {
                    place[key] = json!(value);
                }
            }
            if !count.origins.contains(&place) {
                count.origins.push(place);
            }
        }
    }
    summary.insert("coverageNextSteps".into(), Value::Array(steps));
    let counts = counts
        .into_iter()
        .map(|((check, reason), count)| {
            let mut entry = json!({
                "check": check, "reason": reason, "count": count.count,
                "undecidedAdvisoryIds": count.undecided,
            });
            if !count.ids.is_empty() {
                entry["advisoryIds"] = json!(count.ids);
            }
            if !count.origins.is_empty() {
                entry["componentOrigins"] = Value::Array(count.origins);
            }
            entry
        })
        .collect();
    summary.insert("coverageGapCounts".into(), counts);
}

/// The counts of a severity summary. A null score means no advisory has one.
pub(crate) fn severity_json(severity: &VulnerabilityMatchedSeverity) -> Value {
    json!({
        "highestScore": severity.highest_score.map(json_score),
        "critical": severity.critical,
        "high": severity.high,
        "medium": severity.medium,
        "low": severity.low,
        "unscored": severity.unscored,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn origin() -> Value {
        json!({
            "evidence_kind": "verified_build", "package_type": "rpm", "distribution": "centos",
            "package_name": "krb5-libs", "release": "1.el7", "stream": "centos:7",
            "architecture": "x86_64", "member_paths": ["libs/libkrb5.so"], "source_package": "krb5",
            "purl": null, "declaration_path": null, "original_path": null
        })
    }

    fn origin_json(kind: &str, package: &str) -> Value {
        json!([{
            "evidenceKind": kind, "packageType": package, "distribution": "centos",
            "packageName": "krb5-libs", "release": "1.el7", "stream": "centos:7",
            "architecture": "x86_64", "memberPaths": ["libs/libkrb5.so"], "sourcePackage": "krb5",
            "purl": null, "declarationPath": null, "originalPath": null
        }])
    }

    fn gap(extra: Value) -> Gap {
        let mut gap = json!({
            "check": "shipped_components", "reason": "unresolved", "message": "Open.",
            "next_step": "Look.", "retry_at": null, "advisory_id": null, "advisory_count": null,
            "sample_advisory_ids": null, "component": null, "component_version": null,
            "platform": null, "progress": "stopped", "undecided_advisory_ids": null
        });
        for (key, value) in extra.as_object().unwrap() {
            gap[key] = value.clone();
        }
        serde_json::from_value(gap).unwrap()
    }

    #[test]
    fn rows_keep_every_fact_and_leave_out_missing_origins() {
        let mut row = json!({
            "component": "krb5", "component_version": "1", "platform": "manylinux",
            "unresolved_advisory_count": 2, "continuing_advisory_count": 1,
            "advisory_ids": ["A", "B"], "version_matched_advisory_ids": ["A"],
            "version_matched_severity": {
                "highest_score": 9.8, "critical": 1, "high": 0, "medium": 0, "low": 0, "unscored": 0
            },
            "member_count": 4, "unchecked_vendor_patch_member_count": 1,
            "distribution_origins": [origin()],
            "reasons": [{
                "reason_code": "unresolved", "summary": "Open.", "next_step": "Look.",
                "progress": "continuing", "advisory_count": 2, "advisory_ids": ["B", "A"]
            }]
        });
        let of = |row: &Value, codes| {
            let row: Coverage = serde_json::from_value(row.clone()).unwrap();
            rows(&[row], codes)[0].clone()
        };
        let mut expected = json!({
            "component": "krb5", "componentVersion": "1", "platform": "manylinux",
            "unresolvedAdvisoryCount": 2, "continuingAdvisoryCount": 1,
            "reasons": [{
                "reasonCode": "unresolved", "summary": "Open.", "nextStep": "Look.",
                "progress": "continuing", "advisoryCount": 2, "advisoryIds": ["B", "A"]
            }],
            "versionMatchedAdvisoryIds": ["A"], "versionMatchedAdvisoryCount": 1,
            "versionMatchedSeveritySummary": {
                "highestScore": 9.8, "critical": 1, "high": 0, "medium": 0, "low": 0, "unscored": 0
            },
            "distributionOrigins": origin_json("verified_build", "rpm"),
            "memberCount": 4, "uncheckedVendorPatchMemberCount": 1
        });
        assert_eq!(of(&row, Codes::Plain), expected);
        expected["reasons"][0]["progress"] = json!("CONTINUING");
        expected["distributionOrigins"] = origin_json("VERIFIED_BUILD", "RPM");
        assert_eq!(of(&row, Codes::Capital), expected);
        row["distribution_origins"] = json!([]);
        assert!(of(&row, Codes::Plain).get("distributionOrigins").is_none());
    }

    #[test]
    fn compact_checks_join_their_undecided_advisories_and_name_origins() {
        let of_krb5 = json!({
            "advisory_id": "B", "undecided_advisory_ids": ["C", "B"], "component": "krb5",
            "platform": "manylinux", "distribution_origins": [origin()]
        });
        let mut summary = Map::new();
        compact_gaps(
            &[
                gap(of_krb5.clone()),
                gap(json!({"advisory_id": "A", "undecided_advisory_ids": ["B", "A"]})),
                gap(of_krb5),
                gap(json!({"advisory_id": "D", "undecided_advisory_ids": [], "reason": "decided"})),
                gap(json!({"check": "import", "progress": null, "retry_at": "2026-12-10"})),
            ],
            &mut summary,
        );
        assert_eq!(
            Value::Object(summary),
            json!({
                "coverageNextSteps": [
                    {"nextStep": "Look.", "progress": "STOPPED"},
                    {"nextStep": "Look.", "retryAt": "2026-12-10"}
                ],
                "coverageGapCounts": [
                    // No undecided IDs is a check of the whole report.
                    {"check": "import", "reason": "unresolved", "count": 1,
                     "undecidedAdvisoryIds": null},
                    {"check": "shipped_components", "reason": "decided", "count": 1,
                     "advisoryIds": ["D"], "undecidedAdvisoryIds": []},
                    {"check": "shipped_components", "reason": "unresolved", "count": 3,
                     "advisoryIds": ["A", "B"], "undecidedAdvisoryIds": ["C", "B", "A"],
                     "componentOrigins": [{
                         "component": "krb5", "platform": "manylinux",
                         "distributionOrigins": origin_json("VERIFIED_BUILD", "RPM")
                     }]}
                ]
            })
        );
    }

    #[test]
    fn a_check_states_its_fix_boundary_and_place() {
        let boundary = json!({"subject": "abc", "fixes": ["def"]});
        let row = [gap(json!({
            "component": "krb5", "component_version": "1", "platform": "manylinux",
            "advisory_ids": ["A"], "undecided_advisory_ids": ["A"],
            "diverged_fix_boundary": boundary
        }))];
        assert_eq!(
            gaps(&row, Codes::Capital),
            json!([{
                "check": "shipped_components", "reason": "unresolved", "message": "Open.",
                "nextStep": "Look.", "progress": "STOPPED", "component": "krb5",
                "componentVersion": "1", "platform": "manylinux", "advisoryIds": ["A"],
                "undecidedAdvisoryIds": ["A"], "divergedFixBoundary": boundary
            }])
        );
        for (place, named) in [
            (Place::Guidance, [false, false]),
            (Place::Candidate, [true, false]),
            (Place::Profile, [true, true]),
        ] {
            let projected = &upgrade_gaps(&row, place)[0];
            assert_eq!(projected["progress"], "STOPPED");
            assert_eq!(projected["divergedFixBoundary"], boundary);
            assert_eq!(
                ["component", "platform"].map(|key| projected.get(key).is_some()),
                named
            );
        }
    }
}
