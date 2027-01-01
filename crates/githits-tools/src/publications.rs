//! Original advisory links shared by package findings and upgrade reviews.
use crate::sanitize;
use githits_api::{Url, VulnerabilityPublication};
use serde_json::{Value, json};

#[derive(Default)]
pub(crate) struct Links(pub Vec<AdvisoryLink>);

pub(crate) struct AdvisoryLink {
    pub url: String,
    /// Each original advisory ID once, with the publishers that carry it.
    pub originals: Vec<(String, Vec<String>)>,
}

impl AdvisoryLink {
    /// The sources row: its publishers, with the advisory IDs unless the URL
    /// already names the only one, e.g. `CVE List: https://...`.
    pub fn row(&self) -> String {
        if let [(id, publishers)] = self.originals.as_slice()
            && crate::vulnerabilities::mentions_advisory_id(&self.url, id)
        {
            return format!("{}: {}", publishers.join(", "), self.url);
        }
        let originals = self
            .originals
            .iter()
            .map(|(id, publishers)| format!("{id} ({})", publishers.join(", ")))
            .collect::<Vec<_>>()
            .join(", ");
        format!("{originals} - {}", self.url)
    }
}

impl Links {
    pub fn references<'a>(
        &mut self,
        publications: impl Iterator<Item = &'a VulnerabilityPublication>,
        limit: usize,
    ) -> String {
        let mut refs = Vec::new();
        for p in publications.filter(|p| is_publication_url(&p.advisory_url)) {
            let number = self.advisory_reference(p).to_string();
            if !refs.contains(&number) {
                refs.push(number);
                if refs.len() == limit {
                    break;
                }
            }
        }
        if refs.is_empty() {
            String::new()
        } else {
            format!(" [{}]", refs.join(","))
        }
    }

    fn advisory_reference(&mut self, publication: &VulnerabilityPublication) -> usize {
        let index = self
            .0
            .iter()
            .position(|link| link.url == publication.advisory_url)
            .unwrap_or_else(|| {
                self.0.push(AdvisoryLink {
                    url: publication.advisory_url.clone(),
                    originals: Vec::new(),
                });
                self.0.len() - 1
            });
        let source = sanitize(publisher_name(&publication.source));
        let id = sanitize(&publication.advisory_id);
        let originals = &mut self.0[index].originals;
        match originals.iter_mut().find(|(known, _)| *known == id) {
            Some((_, publishers)) if !publishers.contains(&source) => publishers.push(source),
            Some(_) => {}
            None => originals.push((id, vec![source])),
        }
        index + 1
    }
}
pub(crate) fn is_publication_url(value: &str) -> bool {
    value.split_once("://").is_some_and(|(scheme, _)| {
        scheme.eq_ignore_ascii_case("https") || scheme.eq_ignore_ascii_case("http")
    }) && !value.chars().any(char::is_whitespace)
        && sanitize(value) == value
        && Url::parse(value).is_ok_and(|url| url.username().is_empty() && url.password().is_none())
}

pub(super) fn publisher(source: &str) -> &str {
    match source {
        "osv" => "OSV",
        "vcpkg" => "VCPKG",
        "github_project" => "GITHUB_PROJECT",
        "cve_list" => "CVE_LIST",
        "packagist" => "PACKAGIST",
        other => other,
    }
}

/// The readable name of a publisher in text. JSON keeps the code.
pub(super) fn publisher_name(source: &str) -> &str {
    match source {
        "osv" => "OSV",
        "cve_list" => "CVE List",
        "github_project" => "GitHub",
        "packagist" => "Packagist",
        other => other,
    }
}

pub(crate) fn publication_json(id: Option<&str>, p: &VulnerabilityPublication) -> Value {
    json!({"advisoryId":id,"originalId":p.advisory_id,"sourcePublisher":publisher(&p.source),"url":p.advisory_url})
}

pub(crate) fn primary<'a>(
    id: &str,
    publications: &'a [VulnerabilityPublication],
) -> Option<&'a VulnerabilityPublication> {
    primary_by(id, publications.iter(), |p| {
        (&p.advisory_id, &p.source, &p.advisory_url)
    })
}

/// Both wire formats rank a publisher's own record ahead of mirrors and aliases.
pub(crate) fn primary_by<'a, T>(
    id: &str,
    publications: impl Iterator<Item = &'a T>,
    fields: impl Fn(&T) -> (&str, &str, &str),
) -> Option<&'a T> {
    publications
        .filter_map(|publication| {
            let (original, publisher, url) = fields(publication);
            if !is_publication_url(url) {
                return None;
            }
            let rank = (
                original != id,
                original == id && publisher.eq_ignore_ascii_case("osv"),
            );
            Some((rank, publication))
        })
        .min_by_key(|(rank, _)| *rank)
        .map(|(_, publication)| publication)
}
