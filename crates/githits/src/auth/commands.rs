use super::session::{self, RefreshWhen};
use super::storage::LocalAuth;
use super::{StoredToken, auth_scope};
use crate::Failure;
use clap::Subcommand;
use icu_datetime::{DateTimeFormatter, fieldsets::YMD, input::Date, options::YearStyle};
use icu_locale::Locale;
use std::borrow::Cow;
use std::env;
use std::process::ExitCode;
use std::sync::Arc;
use time::OffsetDateTime;

const MISSING_RECOVERY: &str =
    "  githits login\n  githits login --force  # if a previous login is stale\n";
const EXPIRED_RECOVERY: &str = "  githits login --force\n";
const STORAGE_RECOVERY: &str = "For CI/automation, set GITHITS_API_TOKEN.\nIf your system keychain is locked or unavailable, unlock it and retry.\nAs a last resort, set GITHITS_AUTH_STORAGE=file to use plaintext file storage.\n";

#[derive(Subcommand)]
pub(crate) enum AuthCommand {
    /// Show authentication status.
    #[command(long_about = "Show current authentication status.

Displays details about the stored token including environment
and expiration. If GITHITS_API_TOKEN is set, reports that source
without reading local OAuth storage. Useful for debugging authentication issues.")]
    Status,
}

impl AuthCommand {
    pub(crate) async fn run(self) -> ExitCode {
        match self {
            Self::Status => print_result(status().await),
        }
    }
}

fn print_result(result: Result<String, Failure>) -> ExitCode {
    match result {
        Ok(text) => {
            print!("{text}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!(
                "{}",
                crate::error_text(&error, crate::terminal::stdout_width(80))
            );
            ExitCode::FAILURE
        }
    }
}

async fn status() -> Result<String, Failure> {
    if env::var_os("GITHITS_API_TOKEN").is_some_and(|value| !value.is_empty()) {
        return Ok(
            "Authenticated via environment variable.\n\n  Source: GITHITS_API_TOKEN\n".into(),
        );
    }
    let store = session::blocking(|| LocalAuth::configured(auth_scope()).map(Arc::new)).await?;
    status_for(store).await
}

async fn status_for(store: Arc<LocalAuth>) -> Result<String, Failure> {
    let reader = store.clone();
    let loaded = session::blocking(move || reader.load_tokens()).await?;
    let now = OffsetDateTime::now_utc();
    let scope = display_scope(&store.scope);
    let location = store.location();
    let Some(tokens) = loaded else {
        return Ok(format!(
            "Not authenticated.\n\n  Environment: {scope}\n\n  Storage: {location}\n\nRecovery steps:\n{MISSING_RECOVERY}{STORAGE_RECOVERY}"
        ));
    };
    if let Some(expired_at) = tokens.expiry().filter(|expiry| *expiry < now) {
        match session::refresh(store.clone(), RefreshWhen::Expired).await {
            Ok(Some(refreshed)) => {
                // A refresh that could not be saved leaves the expired record
                // in the store, so the next command cannot use the sign-in.
                let reader = store.clone();
                let stored = session::blocking(move || reader.load_tokens()).await?;
                if stored.as_ref() == Some(&refreshed) {
                    return Ok(current_status(
                        "Authenticated (token refreshed).",
                        &scope,
                        &location,
                        &refreshed,
                        OffsetDateTime::now_utc(),
                    ));
                }
            }
            // Storage failures are not an expired session.
            Err(error) if matches!(error.code, super::keychain::READ_TIMEOUT_CODE | "UNKNOWN") => {
                return Err(error);
            }
            _ => {}
        }
        let date = expiry_date(expired_at);
        return Ok(format!(
            "Token expired.\n\n  Environment: {scope}\n  Expired: {date}\n\n  Storage: {location}\n\nRecovery steps:\n{EXPIRED_RECOVERY}{STORAGE_RECOVERY}"
        ));
    }
    Ok(current_status(
        "Authenticated.",
        &scope,
        &location,
        &tokens,
        now,
    ))
}

fn display_scope(scope: &str) -> Cow<'_, str> {
    let Ok(mut url) = super::Url::parse(scope) else {
        return "(invalid GITHITS_MCP_URL)".into();
    };
    if url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none()
    {
        return scope.into();
    }
    let _ = url.set_password(None);
    let _ = url.set_username("");
    url.set_query(None);
    url.set_fragment(None);
    String::from(url).into()
}

fn current_status(
    headline: &str,
    scope: &str,
    location: &str,
    tokens: &StoredToken,
    now: OffsetDateTime,
) -> String {
    let expiry = if let Some(expires_at) = tokens.expiry() {
        let minutes = ((expires_at - now).as_seconds_f64() / 60.0).ceil() as i64;
        if minutes > 60 {
            let hours = (minutes as f64 / 60.0).round() as i64;
            let unit = if hours == 1 { "hour" } else { "hours" };
            format!("in {hours} {unit}")
        } else {
            let unit = if minutes == 1 { "minute" } else { "minutes" };
            format!("in {minutes} {unit}")
        }
    } else if tokens.expires_at.as_deref().is_none_or(str::is_empty) {
        "never".into()
    } else {
        "in NaN minutes".into()
    };
    format!("{headline}\n\n  Environment: {scope}\n  Expires: {expiry}\n\n  Storage: {location}\n")
}

fn expiry_date(expiry: OffsetDateTime) -> String {
    let timestamp = jiff::Timestamp::from_second(expiry.unix_timestamp());
    let local = timestamp.map(|stamp| jiff::tz::TimeZone::system().to_datetime(stamp));
    let locale = status_locale().unwrap_or(icu_locale::locale!("en-US"));
    let mut fields = YMD::short();
    fields.year_style = Some(YearStyle::Full);
    if let Ok(local) = local
        && let Ok(formatter) = DateTimeFormatter::try_new(locale.into(), fields)
        && let Ok(date) =
            Date::try_new_iso(local.year().into(), local.month() as u8, local.day() as u8)
    {
        return formatter.format(&date).to_string();
    }
    format!(
        "{}/{}/{}",
        u8::from(expiry.month()),
        expiry.day(),
        expiry.year()
    )
}

#[cfg(unix)]
fn status_locale() -> Option<Locale> {
    // Node's ICU locale selection follows the POSIX message locale.
    let locale = ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .find_map(|key| env::var(key).ok())?;
    let name = locale.split(['.', '@']).next()?;
    Some(match name {
        "C" | "POSIX" => icu_locale::locale!("en-US"),
        _ => name
            .replace('_', "-")
            .parse()
            .unwrap_or(icu_locale::locale!("und")),
    })
}

#[cfg(windows)]
fn status_locale() -> Option<Locale> {
    sys_locale::get_locale()?.parse().ok()
}

#[cfg(not(any(unix, windows)))]
fn status_locale() -> Option<Locale> {
    None
}

pub(crate) async fn logout() -> ExitCode {
    print_result(
        session::blocking(|| {
            let outcome = Arc::new(LocalAuth::for_logout(auth_scope())?)
                .acquire()?
                .logout();
            if !outcome.keychain_needs_attention.is_empty() {
                let warning = format!(
                    "The system keychain still holds your {}. Unlock it and rerun your logout command with GITHITS_AUTH_STORAGE=keychain. Approve any prompt to finish keychain cleanup.",
                    outcome.keychain_needs_attention.join(" and ")
                );
                eprintln!(
                    "{}",
                    githits_tools::wrap_terminal_prose(&warning, crate::terminal::stderr_width(80))
                );
            }
            outcome.result?;
            Ok("Logged out.\n".into())
        })
        .await,
    )
}
