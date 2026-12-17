use super::login::{LoginArgs, LoginOutcome, auto_login_recovery, needs_login_recovery};
use super::session::{blocking, resolve};
use super::{Credential, LocalAuth, auth_scope, write_stderr};
use crate::{Failure, error_text, service_url, terminal};
use std::io::{IsTerminal, stdin, stdout};
use std::process::ExitCode;
use std::sync::Arc;

pub(crate) enum LoginService {
    PublicApi,
    Accounts,
}

/// The CLI supplies the continuation message and output mode after parsing.
pub(crate) struct AutoLogin {
    pub(crate) service: LoginService,
    pub(crate) continuation: &'static str,
    pub(crate) json: bool,
}

enum Prepared {
    Skip,
    Authenticated(Credential),
    SignIn(Arc<LocalAuth>),
}

impl AutoLogin {
    /// Let the command render its own preparation failure without touching credentials.
    pub(crate) async fn after_validation<T>(
        login: Option<Self>,
        request: &Result<T, Failure>,
    ) -> Result<(), ExitCode> {
        if request.is_ok()
            && let Some(login) = login
        {
            login.run().await?;
        }
        Ok(())
    }

    pub(crate) async fn run(&self) -> Result<Option<Credential>, ExitCode> {
        // CLI-only boundary after request validation, before credential lookup.
        let endpoint = match self.service {
            LoginService::PublicApi => service_url::PUBLIC_API_URL_ENV,
            LoginService::Accounts => service_url::ACCOUNTS_URL_ENV,
        };
        crate::proxy::prepare_tls(std::env::var_os(endpoint).as_deref());

        if !stdin().is_terminal() || !stdout().is_terminal() || super::raw_env_api_token().is_some()
        {
            return Ok(None);
        }
        let store = match prepare(&self.service).await {
            Ok(Prepared::SignIn(store)) => store,
            Ok(Prepared::Skip) => return Ok(None),
            Ok(Prepared::Authenticated(credential)) => return Ok(Some(credential)),
            Err(error) => {
                if self.json {
                    write_stderr(error.json());
                } else {
                    write_stderr(error_text(&error, terminal::stderr_width(80)));
                }
                return Err(ExitCode::FAILURE);
            }
        };
        match LoginArgs::default()
            .sign_in(store, |message| write_stderr(message))
            .await
        {
            Ok(LoginOutcome::SignedIn) => write_stderr(self.continuation),
            Ok(LoginOutcome::AlreadySignedIn) => {}
            Err(error) => {
                if self.json {
                    write_stderr(sign_in_failure(error).json());
                } else if !needs_login_recovery(&error) {
                    write_stderr(error_text(&error, terminal::stderr_width(80)));
                } else {
                    super::login::write_login_failure(&error, auto_login_recovery);
                }
                return Err(ExitCode::FAILURE);
            }
        }
        Ok(None)
    }
}

async fn prepare(service: &LoginService) -> Result<Prepared, Failure> {
    crate::proxy::scheme_proxies()?;
    let scope = match service {
        LoginService::PublicApi => super::Environment::from_env()?.mcp_namespace,
        // Settings has already validated its own endpoint and selector.
        LoginService::Accounts => auth_scope(),
    };
    let store = blocking(move || {
        if LocalAuth::has_recent_session(&scope) {
            return Ok(None);
        }
        LocalAuth::configured(scope).map(Arc::new).map(Some)
    })
    .await?;
    let Some(store) = store else {
        return Ok(Prepared::Skip);
    };
    Ok(match resolve(store.clone()).await? {
        Some(credential) => Prepared::Authenticated(credential),
        None => Prepared::SignIn(store),
    })
}

fn sign_in_failure(error: Failure) -> Failure {
    if !needs_login_recovery(&error) {
        return error;
    }
    Failure {
        code: "AUTH_REQUIRED",
        retryable: false,
        ..error
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::keychain::{READ_TIMEOUT_CODE, READ_TIMEOUT_MESSAGE};

    #[test]
    fn auto_login_preserves_the_sign_in_retry_window() {
        let error = sign_in_failure(Failure::rate_limited("Too many requests.", Some(17)));
        assert_eq!(error.code, "RATE_LIMITED");
        assert_eq!(error.details.unwrap()["retryAfterSeconds"], 17);
    }

    #[test]
    fn auto_login_preserves_invalid_proxy_configuration() {
        let error = sign_in_failure(crate::configuration("Invalid HTTP_PROXY"));
        assert_eq!(error.code, "INVALID_ARGUMENT");
    }

    #[test]
    fn auto_login_preserves_a_retryable_keychain_timeout() {
        let error = sign_in_failure(Failure::new(READ_TIMEOUT_CODE, READ_TIMEOUT_MESSAGE, true));
        assert_eq!(error.code, READ_TIMEOUT_CODE);
        assert!(error.retryable);
        assert_eq!(error.message, READ_TIMEOUT_MESSAGE);
    }
}
