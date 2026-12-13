use super::oauth::{self, Rejection};
use super::storage::{LocalAuth, LockedAuth};
use super::{
    KEYCHAIN_WAIT_NOTICE, StoredToken, expired_credential, format_timestamp, oauth_failure,
};
use crate::Failure;
use githits_tools::BearerToken;
use std::sync::Arc;
use time::OffsetDateTime;

pub(super) enum RefreshWhen {
    Proactive(StoredToken),
    Expired,
    Rejected(BearerToken),
}

impl RefreshWhen {
    fn needed(&self, tokens: &StoredToken, now: OffsetDateTime) -> bool {
        if tokens.is_expired(now) {
            return true;
        }
        match self {
            Self::Proactive(_) => proactive_due(tokens, now),
            Self::Expired => false,
            Self::Rejected(rejected) => {
                BearerToken::new(&tokens.access_token).is_ok_and(|token| token == *rejected)
            }
        }
    }

    fn keychain_timeout_before_exchange(
        &self,
        error: Failure,
        current: Option<&StoredToken>,
    ) -> Result<Option<StoredToken>, Failure> {
        if let Self::Proactive(loaded) = self
            && error.code == super::keychain::READ_TIMEOUT_CODE
        {
            let candidate = current.unwrap_or(loaded);
            if !candidate.is_expired(OffsetDateTime::now_utc()) {
                return Ok(Some(candidate.clone()));
            }
        }
        Err(error)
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
    let (transaction, before) = match blocking(move || {
        let transaction = store.acquire()?;
        let tokens = transaction.tokens()?;
        Ok((transaction, tokens))
    })
    .await
    {
        Ok(candidate) => candidate,
        Err(error) => return when.keychain_timeout_before_exchange(error, None),
    };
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
    let (transaction, client) = match blocking(move || {
        let client = transaction.client()?;
        Ok((transaction, client))
    })
    .await
    {
        Ok(candidate) => candidate,
        Err(error) => return when.keychain_timeout_before_exchange(error, Some(&before)),
    };
    let client = client.filter(super::ClientRegistration::is_complete).ok_or_else(|| {
        oauth_failure(
            "Stored GitHits credentials cannot be refreshed because the OAuth client registration is missing or unreadable.",
        )
    })?;
    super::is_development()?;

    // Once the exchange begins it may consume the refresh token. Complete
    // reconciliation even if an individual MCP request stops waiting.
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    tokio::spawn(KEYCHAIN_WAIT_NOTICE.scope(notice, async move {
        let response = oauth::refresh(&scope, &client, &refresh_token).await;
        blocking(move || settle(transaction, before, response)).await
    }))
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

pub(super) async fn resolve(store: Arc<LocalAuth>) -> Result<Option<super::Credential>, Failure> {
    use super::{Credential, RefreshSource, missing_credential};
    let reader = store.clone();
    let Some(loaded) = blocking(move || reader.load_tokens()).await? else {
        return Ok(None);
    };
    let (tokens, source) = if proactive_due(&loaded, OffsetDateTime::now_utc()) {
        match refresh(store.clone(), RefreshWhen::Proactive(loaded.clone())).await {
            Ok(Some(tokens)) if !tokens.is_expired(OffsetDateTime::now_utc()) => {
                (tokens, RefreshSource::Local(store))
            }
            Ok(Some(_)) => return Err(expired_credential()),
            Ok(None) => return Ok(None),
            Err(error)
                if !error.retryable
                    || error.code == super::keychain::READ_TIMEOUT_CODE
                    || loaded.is_expired(OffsetDateTime::now_utc()) =>
            {
                return Err(error);
            }
            // Try the valid bearer, but don't repeat a throttled exchange if
            // this same request is rejected.
            Err(error) if error.code == "RATE_LIMITED" => (loaded, RefreshSource::Throttled(error)),
            Err(_) => (loaded, RefreshSource::Local(store)),
        }
    } else {
        (loaded, RefreshSource::Local(store))
    };
    Ok(Some(Credential {
        bearer: BearerToken::new(&tokens.access_token).map_err(|_| missing_credential())?,
        refresh: source,
    }))
}

pub(super) async fn blocking<T: Send + 'static>(
    task: impl FnOnce() -> Result<T, Failure> + Send + 'static,
) -> Result<T, Failure> {
    let notice = KEYCHAIN_WAIT_NOTICE.try_with(Clone::clone).ok().flatten();
    tokio::task::spawn_blocking(move || KEYCHAIN_WAIT_NOTICE.sync_scope(notice, task))
        .await
        .map_err(|_| Failure::new("UNKNOWN", "Could not read the GitHits credential.", false))?
}

#[cfg(test)]
mod tests {
    use super::super::storage::tests::session_fixture;
    use super::*;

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
                transaction.logout().unwrap();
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
