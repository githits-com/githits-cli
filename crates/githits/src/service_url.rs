//! URL policy for host service configuration and diagnostics.

use githits_tools::Url;

pub(crate) fn parse(value: &str, name: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| invalid_url(name))?;
    let loopback = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if url.scheme() == "https" || url.scheme() == "http" && loopback {
        Ok(url)
    } else {
        Err(format!(
            "Invalid {name}: use HTTPS. Plain HTTP is allowed only for localhost, 127.0.0.1, or [::1]."
        ))
    }
}

pub(crate) fn invalid_url(name: &str) -> String {
    format!("Invalid {name}: expected an HTTPS URL or an HTTP loopback URL.")
}
