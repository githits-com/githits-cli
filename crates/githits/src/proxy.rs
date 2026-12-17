//! The native host owns environment policy. Build only on network paths.
use crate::{Failure, configuration};
use hyper_util::client::proxy::matcher::Matcher;
use reqwest::{Client, ClientBuilder, Proxy, Url};

fn read(key: &str) -> Option<String> {
    std::env::var_os(key).map(|value| value.to_string_lossy().into_owned())
}

// Validate both explicit settings before a network command touches the session.
pub(crate) fn scheme_proxies() -> Result<(Option<Url>, Option<Url>), Failure> {
    let http = proxy_url(select("http_proxy", "HTTP_PROXY", read))?;
    let https = proxy_url(select("https_proxy", "HTTPS_PROXY", read))?;
    Ok((http, https))
}

fn fallback() -> Option<Url> {
    match proxy_url(select("all_proxy", "ALL_PROXY", read)) {
        Ok(url) => url,
        Err(error) => {
            if crate::debug_http() {
                static WARNING: std::sync::Once = std::sync::Once::new();
                WARNING.call_once(|| {
                    use std::io::Write;
                    let event = serde_json::json!({
                        "area": "http-request",
                        "event": "proxy-ignored",
                        "reason": error.message,
                    });
                    let _ = writeln!(std::io::stderr().lock(), "{event}");
                });
            }
            None
        }
    }
}

/// Empty directory entries do not override automatic trust store discovery.
pub(crate) fn has_certificate_directory(paths: &std::ffi::OsStr) -> bool {
    std::env::split_paths(paths).any(|path| !path.as_os_str().is_empty())
}

fn pem_overrides(file: Option<&std::ffi::OsStr>, dir: Option<&std::ffi::OsStr>) -> (bool, bool) {
    (file.is_some(), dir.is_some_and(has_certificate_directory))
}

fn configured_pem_overrides() -> (bool, bool) {
    pem_overrides(
        std::env::var_os("SSL_CERT_FILE").as_deref(),
        std::env::var_os("SSL_CERT_DIR").as_deref(),
    )
}

pub(crate) fn client_error(error: &reqwest::Error, context: &str) -> Failure {
    // The Linux platform verifier reports an empty trust store through
    // rustls's General error. reqwest has no typed predicate for this cause.
    if cfg!(target_os = "linux")
        && std::error::Error::source(error).is_some_and(|cause| {
            cause
                .to_string()
                .ends_with("No CA certificates were loaded from the system")
        })
    {
        return configuration(match configured_pem_overrides() {
            (false, false) => context,
            (true, false) => {
                "GitHits found no trusted certificates in SSL_CERT_FILE. Point it to a trusted PEM certificate bundle, or unset it to use the system certificates."
            }
            (false, true) => {
                "GitHits found no trusted certificates in SSL_CERT_DIR. Point it to a directory of trusted PEM certificates, or unset it to use the system certificates."
            }
            (true, true) => {
                "GitHits found no trusted certificates in SSL_CERT_FILE or SSL_CERT_DIR. Point them to trusted PEM certificates, or unset both to use the system certificates."
            }
        });
    }
    configuration(context)
}

// Linux's platform verifier uses the same native loader and discards malformed
// anchors. Select exactly one trust source, even if only one local root works.
#[cfg(target_os = "linux")]
fn select_roots(
    system: &mut rustls_native_certs::CertificateResult,
) -> &[rustls_pki_types::CertificateDer<'static>] {
    system
        .certs
        .retain(|der| webpki::anchor_from_trusted_cert(der).is_ok());
    if system.certs.is_empty() {
        webpki_root_certs::TLS_SERVER_ROOT_CERTS
    } else {
        &system.certs
    }
}

// Both host defaults use HTTPS. Leave endpoint validation to the request path.
fn uses_tls(endpoint: Option<&std::ffi::OsStr>) -> bool {
    endpoint.is_none_or(|value| {
        value
            .to_str()
            .and_then(|s| Url::parse(s).ok())
            .is_some_and(|url| url.scheme() == "https")
    })
}

/// Overlap AWS-LC's process-wide entropy initialization with sign-in and connection setup.
pub(crate) fn prepare_tls(endpoint: Option<&std::ffi::OsStr>) {
    if uses_tls(endpoint) {
        // Tokio waits for blocking tasks on exit, including failed sign-ins. This
        // one-shot thread owns no request state and need not outlive the command.
        // TLS still initializes and checks its own randomness if this cannot run.
        let _ = std::thread::Builder::new().spawn(|| {
            let _ = aws_lc_rs::rand::fill(&mut [0u8; 1]);
        });
    }
}

pub(crate) fn client_builder() -> Result<ClientBuilder, Failure> {
    let (http, https) = scheme_proxies()?;
    let builder = Client::builder().no_proxy();
    #[cfg(target_os = "linux")]
    let builder = if configured_pem_overrides() == (false, false) {
        let mut system = rustls_native_certs::load_native_certs();
        let roots = select_roots(&mut system).iter().map(|der| {
            reqwest::Certificate::from_der(der).expect("rustls accepts DER certificate bytes")
        });
        builder.tls_certs_only(roots)
    } else {
        builder
    };
    let https = https.or_else(|| http.clone());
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
    Ok(builder.proxy(Proxy::custom(move |target| {
        if bypasses(target, &bypass) {
            return None;
        }
        let proxy = match target.scheme() {
            "http" => http.clone(),
            "https" => https.clone(),
            _ => return None,
        }
        .or_else(fallback)?;
        if !networks.is_empty() {
            Matcher::builder()
                .all(proxy.as_str())
                .no(networks.as_str())
                .build()
                .intercept(&target.as_str().parse().ok()?)?;
        }
        Some(proxy)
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
            if let Ok(address) = host.parse::<std::net::Ipv6Addr>() {
                return hostname.parse() == Ok(address);
            }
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

    #[cfg(target_os = "linux")]
    #[test]
    fn only_https_service_endpoints_need_tls_preparation() {
        assert!(super::uses_tls(None));
        assert!(super::uses_tls(Some("HTTPS://example.org".as_ref())));
        assert!(!super::uses_tls(Some("http://127.0.0.1:8080".as_ref())));
        assert!(!super::uses_tls(Some("invalid".as_ref())));
    }

    #[test]
    fn empty_directory_entries_allow_system_and_bundled_roots() {
        for value in ["", ":", "::"] {
            assert_eq!(pem_overrides(None, Some(value.as_ref())), (false, false));
            assert_eq!(
                pem_overrides(Some("".as_ref()), Some(value.as_ref())),
                (true, false)
            );
        }
        assert_eq!(
            pem_overrides(None, Some(":/roots:".as_ref())),
            (false, true)
        );
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn only_an_empty_system_store_uses_bundled_roots() {
        let bundled = webpki_root_certs::TLS_SERVER_ROOT_CERTS;
        let mut system = rustls_native_certs::CertificateResult::default();
        assert_eq!(select_roots(&mut system), bundled);
        system.certs.push(vec![1, 2, 3].into());
        assert_eq!(select_roots(&mut system), bundled);
        system.certs.push(vec![1, 2, 3].into());
        system.certs.push(bundled[0].clone());
        assert_eq!(select_roots(&mut system), &bundled[..1]);
    }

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
            ("https://[::1]", "0:0:0:0:0:0:0:1", true),
            ("https://[::1]:8443", "[0:0:0:0:0:0:0:1]:8443", true),
            ("https://[::1]:8443", "[0:0:0:0:0:0:0:1]:443", false),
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
