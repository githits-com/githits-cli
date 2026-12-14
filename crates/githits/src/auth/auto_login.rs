use super::keychain::READ_TIMEOUT_CODE;
use super::login::{LoginArgs, LoginOutcome, auto_login_recovery};
use super::session::{blocking, resolve};
use super::{LocalAuth, auth_scope, write_stderr};
use crate::{Failure, error_text, terminal};
use std::env;
use std::io::{IsTerminal, stdin, stdout};
use std::process::ExitCode;
use std::sync::Arc;

/// The CLI supplies the continuation message and output mode after parsing.
pub(crate) struct AutoLogin {
    pub(crate) continuation: &'static str,
    pub(crate) json: bool,
}

impl AutoLogin {
    pub(crate) async fn run(&self) -> Result<(), ExitCode> {
        if !stdin().is_terminal()
            || !stdout().is_terminal()
            || env::var_os("GITHITS_API_TOKEN").is_some_and(|token| !token.is_empty())
        {
            return Ok(());
        }
        let store = match prepare().await {
            Ok(Some(store)) => store,
            Ok(None) => return Ok(()),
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
                } else if error.code == READ_TIMEOUT_CODE {
                    write_stderr(error_text(&error, terminal::stderr_width(80)));
                } else {
                    write_stderr(format_args!("{}\n", error.message));
                    auto_login_recovery(&error.message);
                }
                return Err(ExitCode::FAILURE);
            }
        }
        Ok(())
    }
}

async fn prepare() -> Result<Option<Arc<LocalAuth>>, Failure> {
    let store = blocking(|| {
        let scope = auth_scope();
        if LocalAuth::has_recent_session(&scope) {
            return Ok(None);
        }
        LocalAuth::configured(scope).map(Arc::new).map(Some)
    })
    .await?;
    let Some(store) = store else {
        return Ok(None);
    };
    if resolve(store.clone()).await?.is_some() {
        return Ok(None);
    }
    Ok(Some(store))
}

fn sign_in_failure(error: Failure) -> Failure {
    if error.code == READ_TIMEOUT_CODE {
        return error;
    }
    Failure::new("AUTH_REQUIRED", error.message, false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::auth::keychain::READ_TIMEOUT_MESSAGE;

    #[test]
    fn auto_login_preserves_a_retryable_keychain_timeout() {
        let error = sign_in_failure(Failure::new(READ_TIMEOUT_CODE, READ_TIMEOUT_MESSAGE, true));
        assert_eq!(error.code, READ_TIMEOUT_CODE);
        assert!(error.retryable);
        assert_eq!(error.message, READ_TIMEOUT_MESSAGE);
    }
}
