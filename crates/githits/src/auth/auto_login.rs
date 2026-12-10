use super::login::{LoginArgs, LoginOutcome, auto_login_recovery};
use super::session::{blocking, resolve};
use super::{LocalAuth, auth_scope};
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
    pub(crate) async fn run(self) -> Result<(), ExitCode> {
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
                    eprintln!("{}", error.json());
                } else {
                    eprintln!("{}", error_text(&error, terminal::stderr_width(80)));
                }
                return Err(ExitCode::FAILURE);
            }
        };
        match LoginArgs::default()
            .sign_in(store, |message| eprintln!("{message}"))
            .await
        {
            Ok(LoginOutcome::SignedIn) => eprintln!("{}", self.continuation),
            Ok(LoginOutcome::AlreadySignedIn) => {}
            Err(error) => {
                let message = error.message;
                if self.json {
                    eprintln!("{}", Failure::new("AUTH_REQUIRED", message, false).json());
                } else {
                    eprintln!("{message}\n");
                    auto_login_recovery(&message);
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
    let writer = store.clone();
    blocking(move || writer.acquire()?.clear_stale_session_metadata()).await?;
    Ok(Some(store))
}
