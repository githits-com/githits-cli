use super::callback::{Callback, TIMEOUT_MESSAGE};
use super::oauth::{self, bounded_line, protocol_error};
use super::session::{blocking, usable_bearer};
use super::{LocalAuth, StoredToken, auth_scope, format_timestamp, is_development};
use crate::Failure;
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use clap::Args;
use githits_tools::Url;
use sha2::{Digest, Sha256};
use std::process::ExitCode;
use std::sync::Arc;
use time::OffsetDateTime;

pub(crate) const PORT_REQUIREMENT: &str = "Port must be an integer between 1 and 65535.";
const STORAGE_FAILURE_PREFIX: &str = "Could not save your GitHits sign-in";
const FINAL_SAVE_FAILURE_MESSAGE: &str = "Sign-in completed, but GitHits could not save your credentials. Once credential storage is writable, run `githits login --force`.";

#[derive(Args, Default)]
#[command(
    about = "Sign in to your GitHits account",
    long_about = "Authenticate with your GitHits account via browser.

Opens your browser for GitHits sign-in. By default, GitHits saves your
sign-in details in the system keychain. If you have no usable keychain,
use GITHITS_API_TOKEN or explicitly configure
auth.storage = \"file\". File storage is plaintext on disk.

Use --no-browser to print the sign-in URL instead of launching a browser.
The callback still listens on this machine. If the browser is on another
computer, choose a fixed --port and forward that port over SSH.
For non-interactive automation, use GITHITS_API_TOKEN instead."
)]
pub(crate) struct LoginArgs {
    /// Print sign-in URL and callback forwarding instructions.
    #[arg(long)]
    no_browser: bool,
    /// Port for the local sign-in callback.
    #[arg(long, value_name = "port", value_parser = parse_port, allow_hyphen_values = true)]
    port: Option<u16>,
    /// Re-authenticate even if already logged in.
    #[arg(long)]
    force: bool,
}

pub(super) enum LoginOutcome {
    SignedIn,
    AlreadySignedIn,
}

impl LoginOutcome {
    fn message(self) -> &'static str {
        match self {
            Self::SignedIn => "Logged in successfully.",
            Self::AlreadySignedIn => "Already logged in.",
        }
    }
}

pub(crate) fn parse_port(raw: &str) -> Result<u16, &'static str> {
    let value = raw.trim();
    if !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err(PORT_REQUIREMENT);
    }
    value
        .parse()
        .ok()
        .filter(|port| *port > 0)
        .ok_or(PORT_REQUIREMENT)
}

impl LoginArgs {
    pub(super) fn for_setup(no_browser: bool, port: Option<u16>) -> Self {
        Self {
            no_browser,
            port,
            force: false,
        }
    }

    pub(crate) async fn run(self) -> ExitCode {
        let store = match blocking(|| {
            crate::proxy::scheme_proxies()?;
            LocalAuth::configured(auth_scope()).map(Arc::new)
        })
        .await
        {
            Ok(store) => store,
            Err(error) => {
                // Startup configuration errors use the same width as auth status,
                // including when stderr is redirected.
                super::write_stderr(format_args!(
                    "{}\n",
                    crate::error_text(&error, crate::terminal::stderr_width(80))
                ));
                return ExitCode::FAILURE;
            }
        };
        match self.sign_in(store, |message| println!("{message}")).await {
            Ok(outcome) => {
                println!("{}\n\nYou're ready to use GitHits.", outcome.message());
                ExitCode::SUCCESS
            }
            Err(error) => {
                write_login_failure(&error, recovery);
                ExitCode::FAILURE
            }
        }
    }

    pub(super) async fn sign_in(
        &self,
        store: Arc<LocalAuth>,
        write: impl Fn(&str),
    ) -> Result<LoginOutcome, Failure> {
        let read_store = store.clone();
        let existing = blocking(move || read_store.load_tokens())
            .await
            .map_err(storage_failure)?;
        if let Some(tokens) = &existing {
            if self.force {
                write("Signing in again...\n");
            } else if matches!(usable_bearer(tokens), Ok(Some(_))) {
                return Ok(LoginOutcome::AlreadySignedIn);
            } else {
                write("Starting sign-in...\n");
            }
        }
        is_development().map_err(start_failure)?;
        let http = oauth::transport()?;
        let probe_store = store.clone();
        blocking(move || probe_store.acquire()?.probe_persistence())
            .await
            .map_err(storage_failure)?;

        let endpoints = oauth::discover(&http, &store.scope)
            .await
            .map_err(|error| start_failure(error.login_failure()))?;
        let stored_client = if existing.is_some() {
            let read_store = store.clone();
            blocking(move || read_store.acquire()?.client())
                .await
                .map_err(storage_failure)?
        } else {
            None
        };
        // A callback the local listener cannot serve needs a fresh registration.
        let saved_port = stored_client.as_ref().and_then(|client| {
            let port = client
                .redirect_uri
                .strip_prefix("http://127.0.0.1:")?
                .strip_suffix("/callback")?;
            let parsed = parse_port(port).ok()?;
            (port == parsed.to_string()).then_some(parsed)
        });
        let port = match self.port.or(saved_port) {
            Some(port) => port,
            None => random_port()?,
        };
        let redirect = format!("http://127.0.0.1:{port}/callback");
        let mut attributed = Url::parse(&redirect).expect("validated loopback redirect URI");
        set_query(
            &mut attributed,
            &[
                ("utm_source", "githits-cli"),
                ("utm_medium", "cli"),
                ("utm_campaign", "cli-auth"),
            ],
        );
        let reused = stored_client.filter(|client| client.redirect_uri == redirect);
        let (client, reused) = match reused {
            Some(client) => (client, true),
            None => (
                endpoints
                    .register(&http, &redirect, attributed.as_str())
                    .await
                    .map_err(start_failure)?,
                false,
            ),
        };

        let verifier = URL_SAFE_NO_PAD.encode(random::<32>()?);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let state = hex::encode(random::<32>()?);
        let mut authorization = endpoints.authorization.clone();
        set_query(
            &mut authorization,
            &[
                ("response_type", "code"),
                ("client_id", &client.client_id),
                ("redirect_uri", attributed.as_str()),
                ("state", &state),
                ("code_challenge", &challenge),
                ("code_challenge_method", "S256"),
            ],
        );
        let callback = Callback::start(port, state).await?;
        if self.no_browser {
            write("Open this URL in your browser:\n");
        } else {
            write("Opening browser for GitHits sign-in...\n");
            let url = authorization.to_string();
            if let Err(error) = blocking(move || {
                super::browser::open(&url).map_err(|error| protocol_error(error.to_string()))
            })
            .await
            {
                write(&format!(
                    "Could not open browser automatically: {}\n",
                    error.message
                ));
            }
            write("If the browser did not open, open this URL:\n");
        }
        write(&format!("  {authorization}\n"));
        if self.no_browser {
            write(&format!(
                "The sign-in callback is listening on 127.0.0.1:{port} on this machine.\nIf the browser is on another computer, start an SSH tunnel from that computer:\n  ssh -N -L {port}:127.0.0.1:{port} user@remote-host\nKeep the tunnel open while signing in, and replace user@remote-host with your SSH destination.\n"
            ));
        }
        write("Waiting for sign-in to finish...\n");
        let result = callback.finish().await?;
        write("Sign-in callback received. Completing authentication...\n");
        let code = result?;
        let exchanged = endpoints
            .exchange(&http, &client, attributed.as_str(), &code, &verifier)
            .await;
        let received = match exchanged {
            Ok(received) => received,
            Err(error) => {
                if error.rejected_client
                    && reused
                    && let Some(previous) = existing
                    && let Err(error) =
                        blocking(move || store.acquire()?.clear_rejected_client(&previous, &client))
                            .await
                    && error.code == super::keychain::READ_TIMEOUT_CODE
                {
                    return Err(error);
                }
                if matches!(error.failure.code, "TIMEOUT" | "NETWORK") {
                    return Err(exchange_transport_failure(*error.failure));
                }
                if error.failure.code == "RATE_LIMITED" || login_action(&error.failure).is_some() {
                    return Err(finish_failure(*error.failure));
                }
                return Err(protocol_error(format!(
                    "Failed to complete authentication: {}",
                    error.failure.message
                )));
            }
        };
        let now = OffsetDateTime::now_utc();
        let expiry = now
            .checked_add(received.lifetime)
            .and_then(format_timestamp)
            .ok_or_else(|| finish_failure(oauth::incomplete_response()))?;
        let tokens = StoredToken {
            access_token: received.access,
            refresh_token: received.refresh,
            expires_at: Some(expiry),
            created_at: format_timestamp(now),
        };
        blocking(move || store.acquire()?.save_session(&client, &tokens))
            .await
            .map_err(final_save_failure)?;
        Ok(LoginOutcome::SignedIn)
    }
}

fn set_query(url: &mut Url, updates: &[(&str, &str)]) {
    let mut pairs: Vec<_> = url
        .query_pairs()
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    for (key, value) in updates {
        let mut found = false;
        pairs.retain_mut(|(name, current)| {
            if name != key {
                return true;
            }
            if found {
                return false;
            }
            found = true;
            *current = (*value).to_owned();
            true
        });
        if !found {
            pairs.push(((*key).into(), (*value).into()));
        }
    }
    url.query_pairs_mut().clear().extend_pairs(pairs);
}

fn random<const N: usize>() -> Result<[u8; N], Failure> {
    let mut bytes = [0; N];
    getrandom::fill(&mut bytes)
        .map_err(|_| protocol_error("Could not generate sign-in randomness."))?;
    Ok(bytes)
}

fn random_port() -> Result<u16, Failure> {
    Ok(8000 + u16::from_ne_bytes(random()?) % 2000)
}

pub(super) fn final_save_failure(error: Failure) -> Failure {
    let message = format!(
        "{FINAL_SAVE_FAILURE_MESSAGE}\n{}",
        bounded_line(&error.message)
    );
    if error.code == super::keychain::READ_TIMEOUT_CODE {
        return Failure { message, ..error };
    }
    protocol_error(message)
}

pub(super) fn storage_failure(error: Failure) -> Failure {
    if error.code == super::keychain::READ_TIMEOUT_CODE {
        return error;
    }
    protocol_error(format!(
        "{STORAGE_FAILURE_PREFIX}: {}",
        bounded_line(&error.message)
    ))
}

fn exchange_transport_failure(mut error: Failure) -> Failure {
    if error.code == "NETWORK" {
        error.message = "The GitHits sign-in service could not be reached.".into();
    }
    error.details = Some(
        serde_json::json!({"action":"Check your connection and proxy settings, then try again."}),
    );
    finish_failure(error)
}

#[test]
fn exchange_transport_failures_keep_the_retry_action() {
    for code in ["TIMEOUT", "NETWORK"] {
        let failure = exchange_transport_failure(Failure::new(code, "fixture", true));
        assert!(failure.retryable);
        assert!(login_action(&failure).is_some());
    }
}

fn finish_failure(mut error: Failure) -> Failure {
    error.message = format!("Could not finish sign-in: {}", error.message);
    error
}

fn start_failure(mut error: Failure) -> Failure {
    if error.code == "RATE_LIMITED" || login_action(&error).is_some() {
        error.message = format!("Could not start sign-in: {}", error.message);
        return error;
    }
    match error.code {
        "INVALID_ARGUMENT" => error,
        "TIMEOUT" => protocol_error(
            "GitHits timed out while starting sign-in. Check your connection and proxy settings, then try again.",
        ),
        "NETWORK" => protocol_error(
            "Could not reach GitHits to start sign-in. Check your connection and proxy settings, then try again.",
        ),
        _ => protocol_error(format!(
            "Could not start sign-in: {}",
            bounded_line(&error.message)
        )),
    }
}

fn login_action(error: &Failure) -> Option<&str> {
    error.details.as_ref()?.get("action")?.as_str()
}

pub(super) fn write_login_failure(error: &Failure, recovery: fn(&str)) {
    if error.code == "RATE_LIMITED" {
        super::write_stderr(crate::error_text(error, crate::terminal::stderr_width(80)));
        return;
    }
    if let Some(action) = login_action(error) {
        use std::io::IsTerminal;
        let text = format!("{}\n\n{action}", error.message);
        super::write_stderr(if std::io::stderr().is_terminal() {
            githits_tools::wrap_terminal_prose(&text, crate::terminal::stderr_width(80))
        } else {
            text
        });
        return;
    }
    write_login_error(&error.message);
    if needs_login_recovery(error) {
        recovery(&error.message);
    }
}

fn write_login_error(message: &str) {
    use std::io::IsTerminal;

    // Preserve structured storage guidance and the piped error format.
    if std::io::stderr().is_terminal() && !message.contains('\n') {
        let prose = githits_tools::wrap_terminal_prose(message, crate::terminal::stderr_width(80));
        super::write_stderr(format_args!("{prose}\n"));
    } else {
        super::write_stderr(format_args!("{message}\n"));
    }
}

pub(super) fn needs_login_recovery(error: &Failure) -> bool {
    !matches!(
        error.code,
        super::keychain::READ_TIMEOUT_CODE | "INVALID_ARGUMENT" | "RATE_LIMITED"
    )
}

pub(super) fn storage_reason(message: &str) -> Option<&str> {
    message
        .strip_prefix(STORAGE_FAILURE_PREFIX)?
        .strip_prefix(": ")
}

pub(super) fn final_save_reason(message: &str) -> Option<&str> {
    message
        .strip_prefix(FINAL_SAVE_FAILURE_MESSAGE)
        .map(str::trim)
}

fn recovery(message: &str) {
    if final_save_reason(message).is_some() {
        return;
    }
    println!("Recovery steps:");
    if message == TIMEOUT_MESSAGE {
        println!(
            "  Run the same command again to open a fresh sign-in link.\n  githits login --no-browser  # if the browser did not open or you are on SSH\n  githits logout && githits login  # if sign-in keeps failing after a retry"
        );
        return;
    }
    println!("  githits auth status\n  githits login --force");
    if message.contains(STORAGE_FAILURE_PREFIX) {
        println!(
            "If your system keychain is locked or unavailable, unlock it and retry.\nFor CI/automation, set GITHITS_API_TOKEN.\nAs a last resort, set GITHITS_AUTH_STORAGE=file to use plaintext file storage."
        );
    }
}

pub(super) fn auto_login_recovery(message: &str) {
    if final_save_reason(message).is_some() {
        return;
    }
    if message == TIMEOUT_MESSAGE {
        super::write_stderr("Run the same command again to open a fresh sign-in link.");
        super::write_stderr(
            "If the browser did not open, run `githits login --no-browser` and follow the printed link.",
        );
        super::write_stderr(
            "If sign-in keeps failing after a retry, run `githits logout` and then run your command again.",
        );
        return;
    }
    super::write_stderr("Run the same command again to try signing in again.");
    super::write_stderr("Run `githits auth status` to check whether you are signed in.");
    if message.contains(STORAGE_FAILURE_PREFIX) {
        super::write_stderr(
            "If your system keychain is locked or unavailable, unlock it and try again.",
        );
        super::write_stderr("For CI/automation, set GITHITS_API_TOKEN.");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::keychain::{READ_TIMEOUT_CODE, READ_TIMEOUT_MESSAGE};

    #[test]
    fn setup_forwards_browser_and_callback_options_without_forcing_login() {
        let options = LoginArgs::for_setup(true, Some(49152));
        assert!(options.no_browser);
        assert_eq!(options.port, Some(49152));
        assert!(!options.force);
    }

    #[test]
    fn final_save_preserves_the_keychain_timeout_and_recovery() {
        let error = final_save_failure(Failure::new(READ_TIMEOUT_CODE, READ_TIMEOUT_MESSAGE, true));
        assert_eq!(
            final_save_reason(&error.message),
            Some(READ_TIMEOUT_MESSAGE)
        );
        assert_eq!(error.code, READ_TIMEOUT_CODE);
        assert!(error.retryable);
        assert!(error.message.starts_with(FINAL_SAVE_FAILURE_MESSAGE));
        assert!(error.message.ends_with(READ_TIMEOUT_MESSAGE));
    }
}
