//! The Accounts API owns account settings. The CLI owns validation and output.

use crate::{Failure, auth, configuration, service_url};
use clap::{Args, Subcommand};
use githits_tools::{BearerToken, Url};
use reqwest::{Client, Method, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::io::{self, IsTerminal, Write};
use std::process::ExitCode;
use std::time::{Duration, Instant};
use uuid::Uuid;

const SETTINGS_TIMEOUT: Duration = Duration::from_secs(120);
const PATH: &str = "/functions/v1/settings/me";
const TERMS_URL: &str = "https://githits.com/legal/terms-of-service/";
const REFRESH_WARNING: &str = "Terms acceptance was saved, but authentication refresh failed. Run `githits login --force` before retrying other commands.";
const KEYS: &str = "default-language-id, license-mode, blocked-license-ids, marketing-emails";
const CLEARABLE_KEYS: &str = "default-language-id, blocked-license-ids";
const INVALID_RESPONSE: &str = "GitHits returned an invalid settings response.";
const CONNECTION_ERROR: &str = "Could not reach GitHits account settings. Check your connection and GITHITS_ACCOUNTS_URL, then try again.";

#[derive(Args)]
#[command(about = "View and update GitHits preferences, privacy, terms, and account limits.")]
pub(crate) struct SettingsArgs {
    /// Output the result as JSON.
    #[arg(long, global = true)]
    json: bool,
    #[command(subcommand)]
    command: Option<Command>,
}

#[derive(Subcommand)]
enum Command {
    /// Show preferences, privacy, terms, and account limits.
    Show,
    /// Get one writable account setting by its public name.
    Get {
        #[arg(value_name = "key", help = format!("Setting name: {KEYS}"))]
        key: String,
    },
    /// Set one writable account setting using its public name.
    #[command(
        after_help = "Values:\n  default-language-id <uuid>\n  license-mode <safe|yolo|custom>\n  blocked-license-ids <uuid> [uuid...]\n  marketing-emails <enabled|disabled>\n\nUse `githits settings clear <key>` for an empty or unset value."
    )]
    Set {
        #[arg(value_name = "key", help = format!("Setting name: {KEYS}"))]
        key: String,
        /// Typed setting value or list of values.
        #[arg(value_name = "values", required = true, num_args = 1..)]
        values: Vec<String>,
    },
    /// Clear a language setting or replace blocked license IDs with an empty list.
    Clear {
        #[arg(value_name = "key", help = format!("Setting name: {CLEARABLE_KEYS}"))]
        key: String,
    },
    /// Show the current Terms of Service acceptance requirement.
    Terms {
        #[command(subcommand)]
        command: Option<TermsCommand>,
    },
}

#[derive(Subcommand)]
enum TermsCommand {
    /// Accept the current Terms of Service.
    Accept {
        /// Accept without an interactive confirmation.
        #[arg(long)]
        yes: bool,
    },
}

#[derive(Clone, Copy)]
enum Key {
    DefaultLanguageId,
    LicenseMode,
    BlockedLicenseIds,
    MarketingEmails,
}

impl Key {
    fn parse(value: &str, clear: bool) -> Result<Self, Failure> {
        let key = match value {
            "default-language-id" => Some(Self::DefaultLanguageId),
            "license-mode" if !clear => Some(Self::LicenseMode),
            "blocked-license-ids" => Some(Self::BlockedLicenseIds),
            "marketing-emails" if !clear => Some(Self::MarketingEmails),
            _ => None,
        };
        key.ok_or_else(|| {
            let reason = if clear {
                format!("Setting '{value}' cannot be cleared. Expected one of: {CLEARABLE_KEYS}.")
            } else {
                format!("Unknown setting '{value}'. Expected one of: {KEYS}.")
            };
            configuration(&format!(
                "error: command-argument value '{value}' is invalid for argument 'key'. {reason}"
            ))
        })
    }

    fn patch(self, key: &str, values: &[String]) -> Result<Value, Failure> {
        if matches!(self, Self::BlockedLicenseIds) {
            if !values.iter().all(|value| valid_uuid(value)) {
                return Err(configuration("Expected one or more UUIDs."));
            }
            return Ok(json!({"blocked_license_ids": values}));
        }
        let [value] = values else {
            return Err(configuration(&format!(
                "Setting '{key}' expects exactly one value."
            )));
        };
        match self {
            Self::DefaultLanguageId if valid_uuid(value) => {
                Ok(json!({"default_language_id": value}))
            }
            Self::DefaultLanguageId => Err(configuration("Expected a UUID.")),
            Self::LicenseMode if matches!(value.as_str(), "safe" | "yolo" | "custom") => {
                Ok(json!({"license_mode": value}))
            }
            Self::LicenseMode => Err(configuration("Expected 'safe', 'yolo', or 'custom'.")),
            Self::MarketingEmails if matches!(value.as_str(), "enabled" | "disabled") => {
                Ok(json!({"marketing_email_opted_out": value == "disabled"}))
            }
            Self::MarketingEmails => Err(configuration("Expected 'enabled' or 'disabled'.")),
            Self::BlockedLicenseIds => unreachable!("list handled above"),
        }
    }
}

impl SettingsArgs {
    pub(crate) async fn run(self) -> ExitCode {
        let key = match &self.command {
            Some(Command::Get { key } | Command::Set { key, .. }) => {
                Key::parse(key, false).map(Some)
            }
            Some(Command::Clear { key }) => Key::parse(key, true).map(Some),
            _ => Ok(None),
        };
        let key = match key {
            Ok(key) => key,
            Err(error) => {
                if self.json {
                    eprintln!("{}", error.json());
                } else {
                    eprintln!("{error}");
                }
                return ExitCode::FAILURE;
            }
        };
        match self.execute(key).await {
            Ok(exit) => exit,
            Err(error) => {
                if self.json {
                    eprintln!("{}", error.json());
                } else if error.code == "INVALID_ARGUMENT" {
                    eprintln!(
                        "{}",
                        githits_tools::wrap_terminal_prose(
                            &error.message,
                            crate::terminal::stderr_width(80)
                        )
                    );
                } else if error.code != "UNKNOWN" {
                    eprintln!(
                        "{}",
                        crate::error_text(&error, crate::terminal::stderr_width(80))
                    );
                } else {
                    eprintln!(
                        "{}\nRun 'githits doctor' to diagnose, or report this at https://github.com/githits-com/githits-cli/issues",
                        error.message
                    );
                }
                ExitCode::FAILURE
            }
        }
    }

    async fn execute(&self, key: Option<Key>) -> Result<ExitCode, Failure> {
        let patch = match (&self.command, key) {
            (Some(Command::Set { key: name, values }), Some(key)) => Some(key.patch(name, values)?),
            (Some(Command::Clear { .. }), Some(Key::DefaultLanguageId)) => {
                Some(json!({"default_language_id": null}))
            }
            (Some(Command::Clear { .. }), Some(Key::BlockedLicenseIds)) => {
                Some(json!({"blocked_license_ids": []}))
            }
            _ => None,
        };
        if matches!(
            &self.command,
            Some(Command::Terms {
                command: Some(TermsCommand::Accept { yes: false }),
            })
        ) && !tokio::task::spawn_blocking(confirm)
            .await
            .map_err(|_| unknown("Could not read the confirmation."))??
        {
            if self.json {
                println!("{}", json!({"accepted": false}));
            } else {
                println!("Terms were not accepted.");
            }
            return Ok(ExitCode::SUCCESS);
        }
        let continuation = match &self.command {
            None | Some(Command::Show) => "Authentication complete. Loading account settings...",
            Some(Command::Get { .. }) => "Authentication complete. Loading account setting...",
            Some(Command::Set { .. }) => "Authentication complete. Updating account settings...",
            Some(Command::Clear { .. }) => "Authentication complete. Clearing account setting...",
            Some(Command::Terms { command: None }) => {
                "Authentication complete. Loading terms status..."
            }
            Some(Command::Terms {
                command: Some(TermsCommand::Accept { .. }),
            }) => "Authentication complete. Accepting terms...",
        };
        let base = accounts_url()?;
        let auto_login = auth::AutoLogin {
            service: auth::LoginService::Accounts,
            continuation,
            json: self.json,
        };
        let credential = match auto_login.run().await {
            Ok(Some(credential)) => credential,
            Ok(None) => auth::credential_for_request(&auth::auth_scope()).await?,
            Err(exit) => return Ok(exit),
        };
        let accounts = Accounts::new(base, credential.bearer())?;
        if crate::should_prepare_tls(&accounts.base) {
            crate::prepare_cli_tls();
        }
        match &self.command {
            None | Some(Command::Show) => self.print_settings(&accounts.get().await?),
            Some(Command::Get { key: name }) => {
                let settings = accounts.get().await?;
                let value = settings.setting(key.expect("validated get key"));
                if self.json {
                    println!("{}", json!({"key": name, "value": value}));
                } else {
                    match value {
                        Value::String(value) => println!("{value}"),
                        Value::Array(values) if !values.is_empty() => {
                            for value in values {
                                println!("{}", value.as_str().expect("validated license ID"));
                            }
                        }
                        _ => println!("None"),
                    }
                }
            }
            Some(Command::Set { .. } | Command::Clear { .. }) => {
                self.print_settings(
                    &accounts
                        .patch(patch.expect("validated settings patch"))
                        .await?,
                );
            }
            Some(Command::Terms { command: None }) => {
                let settings = accounts.get().await?;
                if self.json {
                    println!("{}", json!({"terms_required": settings.terms_required}));
                } else {
                    println!(
                        "Terms of Service\n  Status: {}\n  URL: {TERMS_URL}",
                        settings.terms_status()
                    );
                }
            }
            Some(Command::Terms {
                command: Some(TermsCommand::Accept { .. }),
            }) => {
                let settings = accounts.accept_terms().await?;
                let (refreshed, warning) = if credential.is_environment_override() {
                    (None, None)
                } else {
                    match credential.refresh_after_terms().await {
                        Some(Ok(())) => (Some(true), None),
                        // The session already reports a failed save on stderr.
                        Some(Err(mode)) => (Some(false), self.json.then(|| format!("Could not save your refreshed GitHits sign-in: {}. Once credential storage is writable, run `githits login --force`.", mode.save_failure()))),
                        None => (Some(false), Some(REFRESH_WARNING.to_owned())),
                    }
                };
                if self.json {
                    let mut output = json!({
                        "accepted": !settings.terms_required,
                        "token_refreshed": refreshed,
                        "settings": settings,
                    });
                    if let Some(warning) = warning {
                        output["warning"] = json!(warning);
                    }
                    println!("{output}");
                } else {
                    if settings.terms_required {
                        println!("The account still requires Terms of Service acceptance.");
                    } else {
                        println!("Terms of Service accepted.");
                    }
                    if let Some(warning) = warning {
                        eprintln!("{warning}");
                    }
                }
            }
        }
        Ok(ExitCode::SUCCESS)
    }

    fn print_settings(&self, settings: &Settings) {
        if self.json {
            println!(
                "{}",
                serde_json::to_string(settings).expect("serializable settings")
            );
        } else {
            let ids = settings
                .blocked_license_ids
                .as_deref()
                .filter(|ids| !ids.is_empty());
            let limit = settings
                .example_generation_limit
                .map_or_else(|| "Default".into(), |limit| limit.to_string());
            println!(
                "Preferences\n  Default language ID: {}\n  License mode: {}\n  Blocked license IDs: {}\n\nPrivacy and terms\n  Marketing emails: {}\n  Terms: {}\n  Terms URL: {TERMS_URL}\n\nAccount limits\n  Example generation limit: {limit}",
                settings.default_language_id.as_deref().unwrap_or("Not set"),
                settings.license_mode,
                ids.map_or_else(|| "None".into(), |ids| ids.join(", ")),
                if settings.marketing_email_opted_out {
                    "Disabled"
                } else {
                    "Enabled"
                },
                settings.terms_status(),
            );
        }
    }
}

fn confirm() -> Result<bool, Failure> {
    if !(io::stdin().is_terminal() && io::stdout().is_terminal()) {
        return Err(configuration(
            "Confirmation required. Review the Terms of Service, then run `githits settings terms accept --yes`.",
        ));
    }
    let mut input = String::new();
    loop {
        print!("? Accept the GitHits Terms of Service at {TERMS_URL}? (y/N) ");
        io::stdout()
            .flush()
            .map_err(|_| unknown("Could not show the confirmation prompt."))?;
        let read = io::stdin()
            .read_line(&mut input)
            .map_err(|_| unknown("Could not read the confirmation."))?;
        if read == 0 {
            return Ok(false);
        }
        if let Some(answer) = confirmation_answer(&input) {
            return Ok(answer);
        }
        println!("You must answer with \"Yes\" or \"No\"");
        input.clear();
    }
}

fn confirmation_answer(input: &str) -> Option<bool> {
    match input.trim().to_ascii_lowercase().as_str() {
        "" | "n" | "no" => Some(false),
        "y" | "ye" | "yes" => Some(true),
        _ => None,
    }
}

#[derive(Deserialize, Serialize)]
struct Settings {
    user_id: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    default_language_id: Option<String>,
    license_mode: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    blocked_license_ids: Option<Vec<String>>,
    marketing_email_opted_out: bool,
    #[serde(deserialize_with = "account_limit")]
    example_generation_limit: Option<u64>,
    terms_required: bool,
}

impl Settings {
    fn valid(&self) -> bool {
        valid_uuid(&self.user_id)
            && self.default_language_id.as_deref().is_none_or(valid_uuid)
            && matches!(self.license_mode.as_str(), "safe" | "yolo" | "custom")
            && self
                .blocked_license_ids
                .as_deref()
                .is_none_or(|ids| ids.iter().all(|id| valid_uuid(id)))
    }

    fn setting(&self, key: Key) -> Value {
        match key {
            Key::DefaultLanguageId => json!(self.default_language_id),
            Key::LicenseMode => json!(self.license_mode),
            Key::BlockedLicenseIds => json!(self.blocked_license_ids),
            Key::MarketingEmails if self.marketing_email_opted_out => json!("disabled"),
            Key::MarketingEmails => json!("enabled"),
        }
    }

    fn terms_status(&self) -> &'static str {
        if self.terms_required {
            "Acceptance required"
        } else {
            "Accepted"
        }
    }
}

fn account_limit<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<u64>, D::Error> {
    let value = Option::<f64>::deserialize(deserializer)?;
    value
        .map(|limit| {
            if limit.fract() == 0.0 && (0.0..=9_007_199_254_740_991.0).contains(&limit) {
                Ok(limit as u64)
            } else {
                Err(serde::de::Error::custom(
                    "expected a nonnegative safe integer",
                ))
            }
        })
        .transpose()
}

fn valid_uuid(value: &str) -> bool {
    value.len() == 36
        && Uuid::try_parse(value).is_ok_and(|id| {
            id.is_nil()
                || id.is_max()
                || (id.get_variant() == uuid::Variant::RFC4122
                    && (1..=8).contains(&id.get_version_num()))
        })
}

pub(crate) fn default_accounts_url(development: bool) -> &'static str {
    if development {
        "https://zcwquvryvmjuwckxdevg.supabase.co"
    } else {
        "https://accounts.githits.com"
    }
}

struct Accounts<'a> {
    client: Client,
    base: String,
    bearer: &'a BearerToken,
}

fn accounts_url() -> Result<String, Failure> {
    let development = auth::is_development()?;
    service_url::accounts_override()
        .transpose()
        .map_err(|message| configuration(&message))
        .map(|base| base.unwrap_or_else(|| default_accounts_url(development).into()))
}

impl<'a> Accounts<'a> {
    fn new(base: String, bearer: &'a BearerToken) -> Result<Self, Failure> {
        let client = crate::proxy::client_builder()?
            .timeout(SETTINGS_TIMEOUT)
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|error| crate::proxy::client_error(&error, CONNECTION_ERROR))?;
        Ok(Self {
            client,
            base,
            bearer,
        })
    }

    async fn get(&self) -> Result<Settings, Failure> {
        self.request(Method::GET, "", None).await
    }

    async fn patch(&self, body: Value) -> Result<Settings, Failure> {
        self.request(Method::PATCH, "", Some(body)).await
    }

    async fn accept_terms(&self) -> Result<Settings, Failure> {
        self.request(Method::POST, "/terms/accept", Some(json!({})))
            .await
    }

    async fn request(
        &self,
        method: Method,
        suffix: &str,
        body: Option<Value>,
    ) -> Result<Settings, Failure> {
        let endpoint = format!("{}{PATH}{suffix}", self.base);
        let url = Url::parse(&endpoint).map_err(|_| configuration(CONNECTION_ERROR))?;
        let mut request = self
            .client
            .request(method, url)
            .header(reqwest::header::ACCEPT, "application/json");
        if let Some(body) = body {
            request = request.json(&body);
        }
        let started = Instant::now();
        let response = self
            .bearer
            .authorize_request(request)
            .send()
            .await
            .map_err(|error| transport_failure(error, started))?;
        let status = response.status();
        if status == StatusCode::UNAUTHORIZED {
            return Err(crate::auth_failure(
                "AUTH_REQUIRED",
                "GitHits could not accept the authentication token.",
                "server",
            ));
        }
        if status == StatusCode::TOO_MANY_REQUESTS {
            return Err(crate::rate_limited(
                "GitHits account settings request rate limited.",
                &response,
            ));
        }
        if !status.is_success() {
            let body = response.bytes().await;
            let details = body
                .as_ref()
                .err()
                .and_then(|error| deadline_details(error, started));
            let bytes = body.unwrap_or_default();
            let value = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
            let detail = [&value["error"], &value["message"], &value["reason"]]
                .into_iter()
                .find(|value| !value.is_null())
                .and_then(Value::as_str);
            let code = match status {
                StatusCode::FORBIDDEN => "ACCESS_DENIED",
                StatusCode::NOT_FOUND => "NOT_FOUND",
                _ if status.is_server_error() => "BACKEND_ERROR",
                _ => "INVALID_ARGUMENT",
            };
            return Err(Failure {
                details,
                ..Failure::new(
                    code,
                    detail
                        .filter(|detail| !detail.trim().is_empty())
                        .map_or_else(
                            || {
                                format!(
                                    "Account settings request failed with status {}.",
                                    status.as_u16()
                                )
                            },
                            normalize_error_detail,
                        ),
                    status.is_server_error(),
                )
            });
        }
        let bytes = response
            .bytes()
            .await
            .map_err(|error| transport_failure(error, started))?;
        let settings: Settings = serde_json::from_slice(&bytes)
            .map_err(|_| Failure::new("PROTOCOL_ERROR", INVALID_RESPONSE, false))?;
        if settings.valid() {
            Ok(settings)
        } else {
            Err(Failure::new("PROTOCOL_ERROR", INVALID_RESPONSE, false))
        }
    }
}

fn deadline_details(error: &reqwest::Error, started: Instant) -> Option<Value> {
    (error.is_timeout() && started.elapsed() >= SETTINGS_TIMEOUT)
        .then(|| json!({"timeoutMs":SETTINGS_TIMEOUT.as_millis()}))
}

fn transport_failure(error: reqwest::Error, started: Instant) -> Failure {
    if error.is_timeout() {
        Failure {
            details: deadline_details(&error, started),
            ..Failure::new(
                "TIMEOUT",
                "GitHits account settings request timed out.",
                true,
            )
        }
    } else {
        Failure::new("NETWORK", CONNECTION_ERROR, true)
    }
}

fn unknown(message: impl Into<String>) -> Failure {
    Failure::new("UNKNOWN", message, false)
}

fn normalize_error_detail(detail: &str) -> String {
    let safe = detail
        .split(|c: char| c.is_ascii_control() || c.is_whitespace() || c == '\u{feff}')
        .filter(|word| !word.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    if safe.is_empty() {
        "Unexpected error.".into()
    } else {
        safe
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn settings_timeout_only_reports_a_deadline_that_elapsed() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_millis(100))
            .build()
            .unwrap();
        let start = Instant::now();
        let error = client
            .get(format!("http://{}/", listener.local_addr().unwrap()))
            .send()
            .await
            .unwrap_err();
        assert!(error.is_timeout());
        assert_eq!(deadline_details(&error, start), None);
        assert_eq!(
            deadline_details(&error, start - SETTINGS_TIMEOUT),
            Some(json!({"timeoutMs":120000}))
        );
    }

    #[test]
    fn confirmation_matches_default_no_and_partial_english_answers() {
        for yes in ["y", "ye", "YeS\n"] {
            assert_eq!(confirmation_answer(yes), Some(true));
        }
        for no in ["", "n", " No \n"] {
            assert_eq!(confirmation_answer(no), Some(false));
        }
        for invalid in ["yess", "maybe"] {
            assert_eq!(confirmation_answer(invalid), None);
        }
    }
}
