//! URL policy for host service configuration and diagnostics.

use githits_tools::{ApiClient, Url};
use std::ffi::OsStr;

pub(crate) const ACCOUNTS_URL_ENV: &str = "GITHITS_ACCOUNTS_URL";
pub(crate) const PUBLIC_API_URL_ENV: &str = "GITHITS_PUBLIC_API_URL";

pub(crate) fn default_api_url(development: bool) -> &'static str {
    if development {
        "https://api-dev.githits.dev"
    } else {
        "https://api.githits.dev"
    }
}

pub(crate) fn api_url(value: &OsStr) -> Result<Url, String> {
    service_base(value, PUBLIC_API_URL_ENV)
}

fn service_base(value: &OsStr, name: &str) -> Result<Url, String> {
    let url = parse(value.to_str().ok_or_else(|| invalid_url(name))?, name)?;
    // Transport was checked above. Both bases must also be safe to append routes to.
    ApiClient::validate_base_url(&url).map_err(|_| {
        format!("Invalid {name}: remove the user name, password, query and fragment.")
    })?;
    Ok(url)
}

/// Keep invalid OS strings distinct from an absent override in Settings and doctor.
pub(crate) fn accounts_override() -> Option<Result<String, String>> {
    std::env::var_os(ACCOUNTS_URL_ENV).map(|value| {
        let url = service_base(&value, ACCOUNTS_URL_ENV)?;
        Ok(url.as_str().trim_end_matches('/').to_owned())
    })
}

pub(crate) fn parse(value: &str, name: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| invalid_url(name))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() == "https" || url.scheme() == "http" && loopback {
        if name == "GITHITS_MCP_URL" && (!url.username().is_empty() || url.password().is_some()) {
            return Err(format!(
                "Invalid {name}: remove the user name and password."
            ));
        }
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
    format!("Invalid {name}: enter a full https:// URL.")
}
