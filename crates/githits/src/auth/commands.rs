use super::session::{self, RefreshWhen};
use super::storage::LocalAuth;
use super::{StoredToken, auth_scope};
use crate::Failure;
use clap::Subcommand;
use icu_datetime::{DateTimeFormatter, fieldsets::YMD, input::Date, options::YearStyle};
use icu_locale::Locale;
use std::borrow::Cow;
#[cfg(unix)]
use std::env;
use std::io::{Write, stdout};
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
without reading your saved GitHits sign-in.")]
    Status,
    /// Print current access token
    #[command(long_about = "Print the current access token.

Writes only the bearer token to stdout so command substitution stays clean.
If the stored token has expired, GitHits uses your saved sign-in to refresh it.
Fails non-zero instead of starting an interactive login when no token is available.
If GITHITS_API_TOKEN is set, prints that value without reading your saved
GitHits sign-in.")]
    Token,
}

impl AuthCommand {
    pub(crate) async fn run(self) -> ExitCode {
        match self {
            Self::Status => print_result(status().await),
            Self::Token => print_result(token().await),
        }
    }
}

enum RefreshErrors {
    Report,
    Ignore,
}

// A missing refresh token or client requires sign-in. Status also treats
// failed exchanges as expired, but both commands surface storage and configuration errors.
async fn refresh_unusable(
    store: Arc<LocalAuth>,
    refresh_errors: RefreshErrors,
) -> Result<Option<session::Refreshed>, Failure> {
    match session::refresh(
        store,
        RefreshWhen::Unusable,
        session::SaveWarning::Immediate,
    )
    .await
    {
        Err(error) if error.code == "AUTH_REQUIRED" => Ok(None),
        Err(error)
            if matches!(
                error.code,
                super::keychain::READ_TIMEOUT_CODE | "UNKNOWN" | "INVALID_ARGUMENT"
            ) =>
        {
            Err(error)
        }
        Err(_) if matches!(refresh_errors, RefreshErrors::Ignore) => Ok(None),
        result => result,
    }
}

fn print_result(result: Result<String, Failure>) -> ExitCode {
    match result {
        Ok(text) if stdout().lock().write_all(text.as_bytes()).is_ok() => ExitCode::SUCCESS,
        Ok(_) => ExitCode::FAILURE,
        Err(error) => {
            super::write_stderr(crate::error_text(&error, crate::terminal::stderr_width(80)));
            ExitCode::FAILURE
        }
    }
}

async fn load(store: Arc<LocalAuth>) -> Result<Option<StoredToken>, Failure> {
    session::blocking(move || store.load_tokens()).await
}

async fn token() -> Result<String, Failure> {
    if let Some(value) = super::env_api_token()? {
        return Ok(format!("{value}\n"));
    }
    let store = session::blocking(|| LocalAuth::configured(auth_scope()).map(Arc::new)).await?;
    let required = || super::oauth_failure("Authentication required to print token.");
    let tokens = load(store.clone()).await?.ok_or_else(required)?;
    if matches!(session::usable_bearer(&tokens), Ok(Some(_))) {
        return Ok(format!("{}\n", tokens.access_token));
    }
    let tokens = refresh_unusable(store, RefreshErrors::Report)
        .await?
        .ok_or_else(required)?
        .tokens;
    session::usable_bearer(&tokens)
        .map_err(|_| required())?
        .ok_or_else(required)?;
    Ok(format!("{}\n", tokens.access_token))
}

async fn status() -> Result<String, Failure> {
    if let Some(status) = super::override_status() {
        if let super::StagedStatus::InvalidOverride(reason) = status {
            return Err(crate::configuration(&super::invalid_override(reason)));
        }
        return Ok(
            "Authenticated via environment variable.\n\n  Source: GITHITS_API_TOKEN\n".into(),
        );
    }
    let store = session::blocking(|| LocalAuth::configured(auth_scope()).map(Arc::new)).await?;
    status_for(store).await
}

pub(super) async fn status_for(store: Arc<LocalAuth>) -> Result<String, Failure> {
    let loaded = load(store.clone()).await?;
    let now = OffsetDateTime::now_utc();
    let scope = display_scope(&store.scope);
    let location = store.location();
    let Some(tokens) = loaded else {
        return Ok(format!(
            "Not authenticated.\n\n  Environment: {scope}\n\n  Storage: {location}\n\nRecovery steps:\n{MISSING_RECOVERY}{STORAGE_RECOVERY}"
        ));
    };
    if let Some(expired_at) = tokens.expiry().filter(|expiry| *expiry < now) {
        // Status describes the persisted sign-in, even when this invocation
        // could use a refreshed token that failed to save.
        if let Some(refreshed) = refresh_unusable(store.clone(), RefreshErrors::Ignore).await?
            && refreshed.save.is_ok()
        {
            return Ok(current_status(
                "Authenticated (token refreshed).",
                &scope,
                &location,
                &refreshed.tokens,
                OffsetDateTime::now_utc(),
            ));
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

// A redacted URL can name a different stored account. Never direct manual
// deletion to a namespace that differs from the one searched.
fn cleanup_target(scope: &str) -> &str {
    let namespace = scope.trim_end_matches('/');
    if display_scope(scope) == scope
        && super::Url::parse(scope)
            .is_ok_and(|url| url.has_host() && url.as_str().trim_end_matches('/') == namespace)
    {
        namespace
    } else {
        "<server>"
    }
}

pub(crate) async fn logout() -> ExitCode {
    let scope = auth_scope();
    let target_scope = scope.clone();
    let (mode, outcome) = match session::blocking(move || {
        let session = Arc::new(LocalAuth::for_logout(target_scope)?).acquire()?;
        Ok((session.mode(), session.logout()))
    })
    .await
    {
        Ok(outcome) => outcome,
        Err(error) => return print_result(Err(error)),
    };
    if !outcome.keychain_duplicates.is_empty() {
        let target = cleanup_target(&scope);
        let accounts = outcome
            .keychain_duplicates
            .iter()
            .map(|kind| format!("`keyring:{}@githits`", kind.name(target)))
            .collect::<Vec<_>>()
            .join(" and ");
        let mut warning = format!(
            "Your system keychain has duplicate entries for your GitHits sign-in. In your keychain manager, remove all entries named {accounts}."
        );
        if target == "<server>" {
            warning.push_str(
                " Replace <server> with the value of GITHITS_MCP_URL, omitting trailing slashes.",
            );
        }
        super::write_stderr(githits_tools::wrap_terminal_prose(
            &warning,
            crate::terminal::stderr_width(80),
        ));
    }
    let needs_keychain = !outcome.keychain_needs_attention.is_empty();
    if needs_keychain || outcome.result.is_err() {
        let mut problems = Vec::new();
        if needs_keychain {
            problems.push("Your system keychain still contains part of your GitHits sign-in. Unlock the keychain and approve any prompts.".to_owned());
        }
        let failed = outcome.result.is_err();
        if let Err(error) = outcome.result {
            problems.push(error.message);
        }
        let target_override = std::env::var_os("GITHITS_ENV").is_some()
            || std::env::var_os("GITHITS_MCP_URL").is_some();
        let retry = logout_retry(
            needs_keychain,
            target_override,
            std::env::var_os("GITHITS_AUTH_STORAGE").is_some(),
        );
        let (instruction, command) = retry.split_once("\n\n").unwrap_or((retry, ""));
        let prose = format!(
            "{}, {instruction}",
            problems.join("\n").trim_end_matches('.')
        );
        let mut text =
            githits_tools::wrap_terminal_prose(&prose, crate::terminal::stderr_width(80));
        if !command.is_empty() {
            text.push_str("\n\n");
            text.push_str(command);
        }
        super::write_stderr(text);
        if failed {
            return ExitCode::FAILURE;
        }
    }
    let mut message = String::from("Logged out.\n");
    if cfg!(target_os = "linux")
        && mode == super::StorageMode::Keychain
        && no_session_bus(
            std::env::var_os("DBUS_SESSION_BUS_ADDRESS").as_deref(),
            std::env::var_os("XDG_RUNTIME_DIR").as_deref(),
        )
    {
        message.push_str(&githits_tools::wrap_terminal_prose(
            "This session has no desktop keychain. If you also signed in from the desktop, run logout there too.",
            crate::terminal::stdout_width(80),
        ));
        message.push('\n');
    }
    print_result(Ok(message))
}

fn no_session_bus(address: Option<&std::ffi::OsStr>, runtime: Option<&std::ffi::OsStr>) -> bool {
    address.is_none_or(|value| value.is_empty())
        && !runtime
            .is_some_and(|dir| !dir.is_empty() && std::path::Path::new(dir).join("bus").exists())
}

#[test]
fn desktop_logout_advice_checks_only_the_session_address_and_runtime_bus() {
    let dir = tempfile::tempdir().unwrap();
    let runtime = Some(dir.path().as_os_str());
    assert!(no_session_bus(None, None));
    assert!(no_session_bus(Some("".as_ref()), runtime));
    assert!(!no_session_bus(
        Some("unix:path=/missing".as_ref()),
        runtime
    ));
    std::fs::write(dir.path().join("bus"), "").unwrap();
    assert!(!no_session_bus(None, runtime));
}

fn logout_retry(
    needs_keychain: bool,
    target_override: bool,
    storage_override: bool,
) -> &'static str {
    if needs_keychain {
        if cfg!(windows) || target_override {
            "then run the same command again with GITHITS_AUTH_STORAGE set to keychain."
        } else {
            "then run this again:\n\n  GITHITS_AUTH_STORAGE=keychain npx -y githits@latest logout"
        }
    } else if target_override || storage_override {
        "then run the same command again."
    } else {
        "then run this again:\n\n  npx -y githits@latest logout"
    }
}

#[test]
fn logout_retry_keeps_the_selected_server_and_storage() {
    for prompt in [false, true] {
        assert!(!logout_retry(prompt, true, false).contains("npx"));
    }
    assert!(!logout_retry(false, false, true).contains("npx"));
    assert!(logout_retry(false, false, false).ends_with("  npx -y githits@latest logout"));
    #[cfg(not(windows))]
    assert!(
        logout_retry(true, false, true)
            .ends_with("  GITHITS_AUTH_STORAGE=keychain npx -y githits@latest logout")
    );
}

#[test]
fn duplicate_cleanup_never_targets_a_different_account() {
    assert_eq!(
        cleanup_target("https://mcp.example.test/"),
        "https://mcp.example.test"
    );
    for url in [
        "https://mcp.example.test:443",
        "https://mcp.example.test?tenant=fixture",
    ] {
        let target = cleanup_target(url);
        assert_eq!(target, "<server>");
        assert!(!target.contains("mcp.example.test"));
    }
}
