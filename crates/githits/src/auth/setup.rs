//! Terminal setup checks the saved session before deciding whether to start login.
//! Only the auth module sees the store or a bearer.
use super::login::{LoginArgs, LoginOutcome};
use super::{
    LocalAuth, StagedStatus, StorageMode, auth_scope, keychain, override_status, session,
    staged_session_status,
};
use crate::Failure;
use std::sync::Arc;

pub(crate) enum Outcome {
    AlreadySignedIn,
    SignedIn,
    Failed(Failure),
    Unsaved(&'static str),
    LoginNotSaved(String),
    // A shell override takes precedence over any file setting.
    KeychainUnavailable {
        settings: Option<String>,
        during_login: bool,
    },
    CallbackExpired {
        no_browser: bool,
        port: Option<u16>,
    },
    InvalidStorage {
        error: Failure,
        setting: String,
        no_browser: bool,
        port: Option<u16>,
    },
    InvalidOverride(&'static str),
}

pub(crate) struct Pending(Arc<LocalAuth>);

pub(crate) enum Check {
    Done(Outcome),
    Login(Pending),
}

fn recover(error: Failure) -> Result<Check, Failure> {
    if error.code == keychain::READ_TIMEOUT_CODE {
        Err(error)
    } else {
        Ok(Check::Done(Outcome::Failed(error)))
    }
}

pub(crate) async fn check(no_browser: bool, port: Option<u16>) -> Result<Check, Failure> {
    // Storage settings are local and recoverable. The service settings below
    // are validated only after setup has selected a local sign-in target.
    let token = override_status();
    let store = if token.is_none() {
        match session::blocking(|| Ok(LocalAuth::resolve(auth_scope()).map(Arc::new))).await? {
            Ok(store) => Some(store),
            Err(error) => {
                if let Some(setting) = error.invalid_setting() {
                    return Ok(Check::Done(Outcome::InvalidStorage {
                        error: StorageMode::invalid(setting.clone()),
                        setting,
                        no_browser,
                        port,
                    }));
                }
                return recover(error.into_failure());
            }
        }
    } else {
        None
    };
    crate::proxy::scheme_proxies()?;
    super::is_development()?;
    crate::service_url::parse(&auth_scope(), "GITHITS_MCP_URL")
        .map_err(|message| crate::configuration(&message))?;
    let Some(store) = store else {
        return Ok(Check::Done(match token {
            Some(StagedStatus::InvalidOverride(reason)) => Outcome::InvalidOverride(reason),
            _ => Outcome::AlreadySignedIn,
        }));
    };
    let status = session::resolve_session(store.clone(), session::SaveWarning::InSetupSummary)
        .await
        .and_then(staged_session_status);
    classify(status, store)
}

fn keychain_problem(store: &LocalAuth, message: &str, during_login: bool) -> Option<Outcome> {
    store
        .unavailable_keychain_settings(message)
        .map(|path| Outcome::KeychainUnavailable {
            settings: super::env_storage_mode().is_none().then_some(path),
            during_login,
        })
}

fn classify(
    status: Result<StagedStatus, Failure>,
    store: Arc<LocalAuth>,
) -> Result<Check, Failure> {
    match status {
        Ok(StagedStatus::Authenticated) => Ok(Check::Done(Outcome::AlreadySignedIn)),
        Ok(StagedStatus::Unsaved(mode)) => Ok(Check::Done(Outcome::Unsaved(mode.save_failure()))),
        Err(error) if error.code == "INVALID_ARGUMENT" => Err(error),
        Err(error) if error.code == "RATE_LIMITED" => recover(error),
        Err(error)
            if !matches!(
                error.code,
                "AUTH_REQUIRED"
                    | "REAUTH_REQUIRED"
                    | "NETWORK"
                    | "BACKEND_ERROR"
                    | "TIMEOUT"
                    | "PROTOCOL_ERROR"
            ) =>
        {
            if let Some(outcome) = keychain_problem(&store, &error.message, false) {
                Ok(Check::Done(outcome))
            } else {
                recover(error)
            }
        }
        // Login re-reads the session and skips the browser if another process
        // has signed in since the failed exchange.
        _ => Ok(Check::Login(Pending(store))),
    }
}

impl Pending {
    pub(crate) async fn sign_in(
        self,
        no_browser: bool,
        port: Option<u16>,
        write: impl Fn(&str),
    ) -> Result<Outcome, Failure> {
        let result = LoginArgs::for_setup(no_browser, port)
            .sign_in(self.0.clone(), write)
            .await;
        self.complete(no_browser, port, result)
    }

    fn complete(
        self,
        no_browser: bool,
        port: Option<u16>,
        result: Result<LoginOutcome, Failure>,
    ) -> Result<Outcome, Failure> {
        // Login checks storage again after the user answers the question.
        if let Err(error) = &result
            && let Some(message) = super::login::storage_reason(&error.message)
            && let Some(outcome) = keychain_problem(&self.0, message, true)
        {
            return Ok(outcome);
        }
        finish(self.0.mode, no_browser, port, result)
    }
}

fn finish(
    mode: StorageMode,
    no_browser: bool,
    port: Option<u16>,
    result: Result<LoginOutcome, Failure>,
) -> Result<Outcome, Failure> {
    match result {
        Ok(LoginOutcome::SignedIn) => Ok(Outcome::SignedIn),
        Ok(LoginOutcome::AlreadySignedIn) => Ok(Outcome::AlreadySignedIn),
        Err(error) if error.message == super::callback::TIMEOUT_MESSAGE => {
            Ok(Outcome::CallbackExpired { no_browser, port })
        }
        Err(error) => {
            if let Some(reason) = super::login::final_save_reason(&error.message) {
                let reason = if let Some(io) =
                    reason.strip_prefix(super::storage::FILE_ERROR_PREFIX)
                {
                    format!("{}.", io.trim_end_matches('.'))
                } else if mode == StorageMode::File || error.code == keychain::READ_TIMEOUT_CODE {
                    reason.to_owned()
                } else {
                    let mut sentence = format!("{}.", mode.save_failure());
                    sentence[..1].make_ascii_uppercase();
                    sentence
                };
                Ok(Outcome::LoginNotSaved(reason))
            } else if matches!(error.code, keychain::READ_TIMEOUT_CODE | "INVALID_ARGUMENT") {
                Err(error)
            } else {
                Ok(Outcome::Failed(error))
            }
        }
    }
}

#[cfg(test)]
pub(crate) fn refused_keychain_write() -> Failure {
    let (_home, store, faults) = super::storage::tests::session_fixture_with_keychain_faults();
    faults.refuse_writes();
    let transaction = store.acquire().unwrap();
    transaction.probe_persistence().unwrap_err()
}

#[cfg(test)]
pub(crate) fn unavailable_keychain_fixture() -> Outcome {
    // Use the ordinary path resolver without opening a real keychain.
    let store = LocalAuth::open("fixture".into(), StorageMode::Keychain).unwrap();
    let result = classify(Err(refused_keychain_write()), Arc::new(store));
    let Ok(Check::Done(
        outcome @ Outcome::KeychainUnavailable {
            during_login: false,
            ..
        },
    )) = result
    else {
        panic!("missing keychain guidance")
    };
    outcome
}

#[cfg(test)]
pub(crate) fn refused_final_save() -> Outcome {
    let error = super::login::final_save_failure(refused_keychain_write());
    finish(StorageMode::Keychain, false, None, Err(error)).unwrap()
}

#[cfg(test)]
pub(crate) fn expired_callback_fixture(no_browser: bool, port: Option<u16>) -> Outcome {
    let error = super::oauth::protocol_error(super::callback::TIMEOUT_MESSAGE);
    finish(StorageMode::File, no_browser, port, Err(error)).unwrap()
}

#[cfg(test)]
pub(crate) fn lock_timeout_fixture() -> Outcome {
    let path = std::env::home_dir()
        .unwrap()
        .join(".githits")
        .join("auth.lock");
    let error = super::storage::file_error(super::lock::lock_timeout(&path));
    let error = super::login::final_save_failure(error);
    finish(StorageMode::Keychain, false, None, Err(error)).unwrap()
}

#[cfg(test)]
pub(crate) fn failed_file_save_fixture() -> Outcome {
    let error = super::storage::file_error(std::io::Error::other("No space left on device"));
    let error = super::login::final_save_failure(error);
    finish(StorageMode::File, false, None, Err(error)).unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::storage::tests::session_fixture;

    fn finish(
        mode: StorageMode,
        result: Result<LoginOutcome, Failure>,
    ) -> Result<Outcome, Failure> {
        super::finish(mode, false, None, result)
    }

    #[test]
    fn storage_recheck_keeps_keychain_recovery_after_consent() {
        let (_home, store, _) = crate::auth::storage::tests::session_fixture_with_keychain_faults();
        let error = crate::auth::login::storage_failure(refused_keychain_write());
        assert!(matches!(
            Pending(store).complete(true, None, Err(error)),
            Ok(Outcome::KeychainUnavailable {
                during_login: true,
                ..
            })
        ));
    }

    #[test]
    fn refresh_throttle_does_not_offer_browser_login() {
        let (_home, store) = session_fixture();
        let error = Failure::rate_limited("Too many requests.", Some(17));
        let Ok(Check::Done(Outcome::Failed(error))) = classify(Err(error), store) else {
            panic!("expected sign-in guidance");
        };
        assert_eq!(error.details.unwrap()["retryAfterSeconds"], 17);
    }

    #[test]
    fn only_a_missing_or_expired_session_goes_to_browser_login() {
        let (_home, store) = session_fixture();
        for status in [
            Ok(StagedStatus::Required),
            Err(super::super::expired_credential()),
            Err(super::super::oauth_failure("missing client")),
            Err(Failure::new("NETWORK", "fixture offline", true)),
        ] {
            assert!(matches!(
                classify(status, store.clone()),
                Ok(Check::Login(_))
            ));
        }
        assert!(matches!(
            classify(
                Ok(StagedStatus::Unsaved(crate::auth::StorageMode::File)),
                store.clone()
            ),
            Ok(Check::Done(Outcome::Unsaved(
                "the sign-in file could not be written"
            )))
        ));
        assert!(matches!(
            classify(Ok(StagedStatus::Authenticated), store),
            Ok(Check::Done(Outcome::AlreadySignedIn))
        ));
    }

    #[test]
    fn storage_configuration_is_recoverable_service_configuration_is_fatal() {
        let (_home, store) = session_fixture();
        assert!(matches!(
            recover(crate::configuration("auth.storage")),
            Ok(Check::Done(Outcome::Failed(_)))
        ));
        assert!(classify(Err(crate::configuration("HTTPS_PROXY")), store).is_err());
        assert!(
            finish(
                StorageMode::Keychain,
                Err(crate::configuration("no trusted roots"))
            )
            .is_err()
        );
    }

    #[test]
    fn unavailable_keychain_after_sign_in_has_a_short_storage_reason() {
        assert!(
            matches!(refused_final_save(), Outcome::LoginNotSaved(reason)
            if reason == "The system keychain is unavailable.")
        );
    }

    #[test]
    fn timeout_before_exchange_is_fatal() {
        let timeout = || Failure::new(keychain::READ_TIMEOUT_CODE, "fixture", true);
        assert!(recover(timeout()).is_err());
        assert!(finish(StorageMode::Keychain, Err(timeout())).is_err());
        assert!(matches!(
            finish(StorageMode::Keychain, Err(super::super::login::final_save_failure(timeout()))),
            Ok(Outcome::LoginNotSaved(reason)) if reason == "fixture"
        ));
        assert!(matches!(
            finish(
                StorageMode::Keychain,
                Err(Failure::new("NETWORK", "fixture", true))
            ),
            Ok(Outcome::Failed(_))
        ));
        assert!(matches!(
            finish(StorageMode::Keychain, Ok(LoginOutcome::SignedIn)),
            Ok(Outcome::SignedIn)
        ));
    }
}
