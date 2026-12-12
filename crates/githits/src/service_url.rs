//! URL policy for host service configuration and diagnostics.

use githits_tools::{ApiClient, Url};
use std::ffi::OsStr;

pub(crate) const PUBLIC_API_URL_ENV: &str = "GITHITS_PUBLIC_API_URL";

pub(crate) fn default_api_url(development: bool) -> &'static str {
    if development {
        "https://api-dev.githits.dev"
    } else {
        "https://api.githits.dev"
    }
}

pub(crate) fn api_url(value: &OsStr) -> Result<Url, String> {
    let url = value
        .to_str()
        .and_then(|value| Url::parse(value).ok())
        .ok_or_else(|| invalid_url(PUBLIC_API_URL_ENV))?;
    ApiClient::validate_base_url(&url).map_err(|_| invalid_transport(PUBLIC_API_URL_ENV))?;
    Ok(url)
}

/// Keep invalid OS strings distinct from an absent override in Settings and doctor.
pub(crate) fn accounts_override() -> Option<Result<String, String>> {
    const NAME: &str = "GITHITS_ACCOUNTS_URL";
    std::env::var_os(NAME).map(|value| {
        let url = parse(value.to_str().ok_or_else(|| invalid_url(NAME))?, NAME)?;
        if !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(format!(
                "Invalid {NAME}: remove userinfo, query and fragment."
            ));
        }
        Ok(url.as_str().trim_end_matches('/').to_owned())
    })
}

pub(crate) fn parse(value: &str, name: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| invalid_url(name))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() == "https" || url.scheme() == "http" && loopback {
        Ok(url)
    } else {
        Err(invalid_transport(name))
    }
}

fn invalid_transport(name: &str) -> String {
    format!(
        "Invalid {name}: use HTTPS. Plain HTTP is allowed only for localhost, 127.0.0.1, or [::1]."
    )
}

pub(crate) fn invalid_url(name: &str) -> String {
    format!("Invalid {name}: expected an HTTPS URL or an HTTP loopback URL.")
}
