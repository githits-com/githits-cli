use super::oauth::{self, Rejection};
use super::storage::{LocalAuth, LockedAuth};
use super::{StoredToken, expired_credential, format_timestamp, oauth_failure};
use crate::Failure;
use githits_tools::BearerToken;
use std::sync::Arc;
use time::OffsetDateTime;

pub(super) enum RefreshWhen {
    Proactive,
    Expired,
    Rejected(BearerToken),
}

impl RefreshWhen {
    fn needed(&self, tokens: &StoredToken, now: OffsetDateTime) -> bool {
        if tokens.is_expired(now) {
            return true;
        }
        match self {
            Self::Proactive => proactive_due(tokens, now),
            Self::Expired => false,
            Self::Rejected(rejected) => {
                BearerToken::new(&tokens.access_token).is_ok_and(|token| token == *rejected)
            }
        }
    }
}

pub(super) fn proactive_due(tokens: &StoredToken, now: OffsetDateTime) -> bool {
    if tokens.is_expired(now) {
        return true;
    }
    let Some((created, expires)) = tokens.created().zip(tokens.expiry()) else {
        return false;
    };
    let lifetime = expires - created;
    lifetime.is_positive() && now >= created + lifetime * 0.9_f64
}

pub(super) async fn refresh(
    store: Arc<LocalAuth>,
    when: RefreshWhen,
) -> Result<Option<StoredToken>, Failure> {
    let scope = store.scope.clone();
    let (transaction, before) = blocking(move || {
        let transaction = store.acquire()?;
        let tokens = transaction.tokens()?;
        Ok((transaction, tokens))
    })
    .await?;
    let Some(before) = before else {
        return Ok(None);
    };
    if !when.needed(&before, OffsetDateTime::now_utc()) {
        return Ok(Some(before));
    }
    let refresh_token = before
        .refresh_token
        .clone()
        .ok_or_else(|| oauth_failure("Stored GitHits credentials are missing a refresh token."))?;
    let (transaction, client) = blocking(move || {
        let client = transaction.client()?;
        Ok((transaction, client))
    })
    .await?;
    let client = client.filter(super::ClientRegistration::is_complete).ok_or_else(|| {
        oauth_failure(
            "Stored GitHits credentials cannot be refreshed because the OAuth client registration is missing or unreadable.",
        )
    })?;
    super::is_development()?;

    // Once the exchange begins it may consume the refresh token. Complete
    // reconciliation even if an individual MCP request stops waiting.
    tokio::spawn(async move {
        let response = oauth::refresh(&scope, &client, &refresh_token).await;
        blocking(move || settle(transaction, before, response)).await
    })
    .await
    .map_err(|_| {
        Failure::new(
            "UNKNOWN",
            "GitHits credential refresh did not complete.",
            false,
        )
    })?
}

fn settle(
    transaction: LockedAuth,
    before: StoredToken,
    response: Result<oauth::RefreshedToken, oauth::RefreshError>,
) -> Result<Option<StoredToken>, Failure> {
    let Some(current) = transaction.tokens()? else {
        return Ok(None);
    };
    let unchanged = current == before;
    match response {
        Ok(response) => {
            if !unchanged
                && (response.refresh.is_none() || current.refresh_token != before.refresh_token)
            {
                return Ok(Some(current));
            }
            BearerToken::new(&response.access).map_err(|_| {
                oauth::protocol_error("The OAuth response contained an invalid credential.")
            })?;
            let now = OffsetDateTime::now_utc();
            let expiry = now
                .checked_add(response.lifetime)
                .and_then(format_timestamp)
                .ok_or_else(|| {
                    oauth::protocol_error("The OAuth response contained an invalid expiration.")
                })?;
            let tokens = StoredToken {
                access_token: response.access,
                refresh_token: response.refresh.or(before.refresh_token),
                expires_at: Some(expiry),
                created_at: format_timestamp(now),
            };
            transaction.save_tokens(&tokens)?;
            Ok(Some(tokens))
        }
        Err(_) if !unchanged => Ok(Some(current)),
        Err(oauth::RefreshError::Rejected(rejection)) => {
            transaction.clear_terminal(rejection == Rejection::InvalidClient)?;
            Ok(None)
        }
        Err(oauth::RefreshError::Failed(error)) => Err(error),
    }
}

pub(super) async fn resolve(store: Arc<LocalAuth>) -> Result<StoredToken, Failure> {
    let reader = store.clone();
    let loaded = blocking(move || reader.load_tokens())
        .await?
        .ok_or_else(super::missing_credential)?;
    if !proactive_due(&loaded, OffsetDateTime::now_utc()) {
        return Ok(loaded);
    }
    match refresh(store, RefreshWhen::Proactive).await {
        Ok(Some(tokens)) if !tokens.is_expired(OffsetDateTime::now_utc()) => Ok(tokens),
        Ok(Some(_)) => Err(expired_credential()),
        Ok(None) => Err(super::missing_credential()),
        Err(_) if !loaded.is_expired(OffsetDateTime::now_utc()) => Ok(loaded),
        Err(error) => Err(error),
    }
}

pub(super) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|_| Failure::new("UNKNOWN", "Could not read the GitHits credential.", false))?
}

#[cfg(test)]
mod tests {
    use super::super::storage::tests::session_fixture;
    use super::*;

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "requires the isolated Windows keychain smoke fixture"]
    async fn trace_windows_keychain_refresh() {
        use super::super::{Url, auth_scope, keychain};

        let scope = auth_scope();
        let fixture_url = Url::parse(&scope).expect("invalid smoke URL");
        assert!(
            std::env::var("GITHITS_KEYCHAIN_SMOKE").as_deref() == Ok("windows")
                && fixture_url.scheme() == "http"
                && fixture_url.host_str() == Some("127.0.0.1")
                && fixture_url.path().starts_with("/keychain-smoke/")
        );
        eprintln!("fixture trace: opening auth store");
        let Ok(store) = blocking(|| LocalAuth::configured(auth_scope()).map(Arc::new)).await else {
            panic!("could not open fixture auth store");
        };
        let read_scope = scope.clone();
        eprintln!("fixture trace: reading token directly from Credential Manager");
        let Ok(true) = tokio::task::spawn_blocking(move || {
            keychain::load_tokens(&keychain::SystemKeyring, &read_scope)
                .is_ok_and(|value| value.is_some())
        })
        .await
        else {
            panic!("could not read fixture token");
        };
        eprintln!("fixture trace: reading token through auth lock");
        let reader = store.clone();
        let Ok(Some(_)) = blocking(move || reader.load_tokens()).await else {
            panic!("could not read locked fixture token");
        };
        eprintln!("fixture trace: acquiring refresh lock");
        let Ok(transaction) = blocking(move || store.acquire()).await else {
            panic!("could not acquire fixture refresh lock");
        };
        eprintln!("fixture trace: reading credentials for refresh");
        let Ok((transaction, Some(token), Some(client))) = blocking(move || {
            let tokens = transaction.tokens()?;
            let client = transaction.client()?;
            Ok((transaction, tokens, client))
        })
        .await
        else {
            panic!("could not read fixture credentials for refresh");
        };
        eprintln!("fixture trace: sending OAuth refresh");
        let Some(refresh_token) = &token.refresh_token else {
            panic!("fixture refresh token missing");
        };
        let response = oauth::refresh(&scope, &client, refresh_token).await;
        assert!(response.is_ok(), "fixture refresh exchange failed");
        eprintln!("fixture trace: OAuth refresh received");
        drop(transaction);
    }

    #[test]
    fn refresh_settlement_respects_session_replacement_and_removal() {
        for (replacement, expected) in [
            (None, None),
            (Some("another-session"), Some("fake-other-access")),
            (Some("fake-refresh"), Some("fake-renewed-access")),
        ] {
            let (_home, store) = session_fixture();
            let transaction = store.clone().acquire().unwrap();
            let before = transaction.tokens().unwrap().unwrap();
            if let Some(refresh_token) = replacement {
                transaction
                    .save_tokens(&StoredToken {
                        access_token: "fake-other-access".into(),
                        refresh_token: Some(refresh_token.into()),
                        ..before.clone()
                    })
                    .unwrap();
            } else {
                transaction.logout();
            }

            let result = settle(
                transaction,
                before,
                Ok(oauth::RefreshedToken {
                    access: "fake-renewed-access".into(),
                    refresh: Some("fake-renewed-refresh".into()),
                    lifetime: time::Duration::hours(1),
                }),
            )
            .unwrap();
            assert_eq!(
                result.as_ref().map(|value| value.access_token.as_str()),
                expected
            );
            assert!(store.load_tokens().unwrap() == result);
        }
    }
}
