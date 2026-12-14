//! The native host owns environment policy. Build only on network paths.
use crate::{Failure, configuration};
use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{Client, ClientBuilder, Proxy, Url};

pub(crate) fn client_builder() -> Result<ClientBuilder, Failure> {
    let builder = Client::builder().no_proxy();
    let read = |key: &str| std::env::var_os(key).map(|value| value.to_string_lossy().into_owned());
    let http = proxy_url(
        select("http_proxy", "HTTP_PROXY", read).or_else(|| select("all_proxy", "ALL_PROXY", read)),
    )?;
    let https = proxy_url(select("https_proxy", "HTTPS_PROXY", read))?.or_else(|| http.clone());
    if http.is_none() && https.is_none() {
        return Ok(builder);
    }
    let bypass = select("no_proxy", "NO_PROXY", read)
        .map(|(_, value)| value.to_ascii_lowercase())
        .unwrap_or_default();
    // reqwest 0.13 does not consult Proxy::no_proxy for custom selectors.
    // Use its underlying matcher for networks and keep port rules in the host.
    let networks = bypass
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|entry| entry.contains('/'))
        .collect::<Vec<_>>()
        .join(",");
    let matcher = Matcher::builder()
        .http(http.as_ref().map(Url::as_str).unwrap_or_default())
        .https(https.as_ref().map(Url::as_str).unwrap_or_default())
        .no(networks)
        .build();
    Ok(builder.proxy(Proxy::custom(move |target| {
        if bypasses(target, &bypass) {
            return None;
        }
        matcher.intercept(&target.as_str().parse().ok()?)?;
        match target.scheme() {
            "http" => http.clone(),
            "https" => https.clone(),
            _ => None,
        }
    })))
}

fn select(
    lower: &'static str,
    upper: &'static str,
    read: impl Fn(&str) -> Option<String>,
) -> Option<(&'static str, String)> {
    read(lower)
        .map(|value| (lower, value))
        .or_else(|| read(upper).map(|value| (upper, value)))
        .filter(|(_, value)| !value.is_empty())
}

fn proxy_url(selection: Option<(&str, String)>) -> Result<Option<Url>, Failure> {
    let Some((name, value)) = selection else {
        return Ok(None);
    };
    let mut url = Url::parse(&value)
        .ok()
        .filter(|url| matches!(url.scheme(), "http" | "https") && url.has_host())
        .ok_or_else(|| {
            configuration(&format!("{name} must be an http:// or https:// proxy URL."))
        })?;
    url.set_path("/");
    url.set_query(None);
    url.set_fragment(None);
    Ok(Some(url))
}

fn bypasses(target: &Url, entries: &str) -> bool {
    let hostname = target
        .host_str()
        .unwrap_or_default()
        .trim_matches(['[', ']']);
    entries
        .split(|c: char| c == ',' || c.is_whitespace())
        .filter(|e| !e.is_empty())
        .any(|entry| {
            if entry == "*" {
                return true;
            }
            let host = match entry.rsplit_once(':') {
                Some((host, port))
                    if (!host.contains(':') || host.ends_with(']'))
                        && !port.is_empty()
                        && port.bytes().all(|c| c.is_ascii_digit()) =>
                {
                    match port.parse::<u16>() {
                        Ok(0) => (),
                        Ok(port) if Some(port) == target.port_or_known_default() => (),
                        _ => return false,
                    }
                    host
                }
                _ => entry,
            };
            let host = host.trim_matches(['[', ']']);
            let suffix = host
                .strip_prefix("*.")
                .or_else(|| host.strip_prefix('.'))
                .unwrap_or(host);
            hostname == suffix
                || hostname
                    .strip_suffix(suffix)
                    .is_some_and(|prefix| prefix.ends_with('.'))
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lowercase_including_empty_shadows_uppercase() {
        for value in ["", "http://lower.test"] {
            let selected = select("http_proxy", "HTTP_PROXY", |key| {
                Some(if key == "http_proxy" {
                    value.into()
                } else {
                    "http://upper.test".into()
                })
            });
            assert_eq!(
                selected,
                (!value.is_empty()).then(|| ("http_proxy", value.into()))
            );
        }
    }

    #[test]
    fn bypass_matches_host_boundaries_ports_and_ipv6() {
        for (target, entries, expected) in [
            (
                "https://api.example.test",
                "other, *.example.test:443",
                true,
            ),
            ("https://example.test", ".example.test", true),
            ("https://badexample.test", "example.test", false),
            ("http://example.test", "example.test:443", false),
            ("http://example.test:9000", "other example.test:9000", true),
            ("https://[::1]", "[::1]:443", true),
            ("https://[::1]", "::1", true),
            ("https://[::1]", "[::1]:80", false),
            ("https://example.test", "other,*", true),
        ] {
            assert_eq!(
                bypasses(&Url::parse(target).unwrap(), entries),
                expected,
                "{target} {entries}"
            );
        }
    }
}
