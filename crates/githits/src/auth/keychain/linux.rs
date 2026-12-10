//! Host adapter for the existing GitHits entries in Linux Secret Service.

use super::{Keyring, SERVICE, SystemKeyring};
use keyring_core::{Entry, Error, Result, api::CredentialStoreApi, error::decode_password};
use secret_service::{
    EncryptionType, Error as ServiceError, SearchItemsResult,
    blocking::{Item, SecretService},
};
use std::collections::HashMap;

const PASSWORD_CONTENT_TYPE: &str = "text/plain";

impl Keyring for SystemKeyring {
    fn read(&self, account: &str) -> Result<Option<String>> {
        use_store(
            account,
            |store| {
                find_item(&store, account)?
                    .map(|item| decode_password(item.get_secret().map_err(store_error)?))
                    .transpose()
            },
            |entry| match entry.get_password() {
                Ok(password) => Ok(Some(password)),
                Err(Error::NoEntry) => Ok(None),
                Err(error) => Err(error),
            },
        )
    }

    fn write(&self, account: &str, password: &str) -> Result<()> {
        use_store(
            account,
            |store| {
                if let Some(item) = find_item(&store, account)? {
                    return item
                        .set_secret(password.as_bytes(), PASSWORD_CONTENT_TYPE)
                        .map_err(store_error);
                }
                let collection = store.get_default_collection().map_err(store_error)?;
                unlock_if_locked(collection.is_locked().map_err(store_error)?, || {
                    collection.unlock()
                })?;
                collection
                    .create_item(
                        &format!("keyring:{account}@{SERVICE}"),
                        attributes(account),
                        password.as_bytes(),
                        true,
                        PASSWORD_CONTENT_TYPE,
                    )
                    .map(|_| ())
                    .map_err(store_error)
            },
            |entry| entry.set_password(password),
        )
    }

    fn delete(&self, account: &str) -> Result<()> {
        use_store(
            account,
            |store| {
                if let Some(item) = find_item(&store, account)? {
                    item.delete().map_err(store_error)?;
                }
                Ok(())
            },
            |entry| match entry.delete_credential() {
                Err(Error::NoEntry) => Ok(()),
                result => result,
            },
        )
    }
}

fn use_store<T>(
    account: &str,
    secret_service: impl FnOnce(SecretService<'_>) -> Result<T>,
    keyutils: impl FnOnce(Entry) -> Result<T>,
) -> Result<T> {
    after_connection(
        SecretService::connect(EncryptionType::Dh),
        secret_service,
        || {
            let store =
                linux_keyutils_keyring_store::Store::new_with_configuration(&HashMap::new())?;
            keyutils(store.build(SERVICE, account, None)?)
        },
    )
}

fn after_connection<S, T>(
    connection: std::result::Result<S, ServiceError>,
    operation: impl FnOnce(S) -> Result<T>,
    fallback: impl FnOnce() -> Result<T>,
) -> Result<T> {
    // A connected store's lookup or unlock failure must never select keyutils.
    match connection {
        Ok(store) => operation(store),
        Err(_) => fallback(),
    }
}

fn attributes(account: &str) -> HashMap<&str, &str> {
    HashMap::from([("service", SERVICE), ("username", account)])
}

fn find_item<'a>(store: &'a SecretService<'a>, account: &str) -> Result<Option<Item<'a>>> {
    let found = store
        .search_items(attributes(account))
        .map_err(store_error)?;
    unique_match(found, |locked| {
        store.unlock_all(&locked.iter().collect::<Vec<_>>())
    })
}

fn unique_match<T>(
    found: SearchItemsResult<T>,
    unlock: impl FnOnce(&[T]) -> std::result::Result<(), ServiceError>,
) -> Result<Option<T>> {
    unlock_if_locked(!found.locked.is_empty(), || unlock(&found.locked))?;
    let mut items = found.unlocked.into_iter().chain(found.locked);
    let item = items.next();
    if items.next().is_some() {
        return Err(Error::PlatformFailure(
            "Multiple matching Secret Service credentials".into(),
        ));
    }
    Ok(item)
}

fn unlock_if_locked(
    locked: bool,
    unlock: impl FnOnce() -> std::result::Result<(), ServiceError>,
) -> Result<()> {
    if locked {
        unlock().map_err(store_error)?;
    }
    Ok(())
}

fn store_error(error: ServiceError) -> Error {
    match error {
        ServiceError::Locked | ServiceError::NoResult | ServiceError::Prompt => {
            Error::NoStorageAccess(Box::new(error))
        }
        _ => Error::PlatformFailure(Box::new(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_refused_unlock_is_not_missing_and_does_not_fall_back() {
        let error = after_connection(
            Ok(()),
            |()| {
                unique_match(
                    SearchItemsResult {
                        locked: vec!["locked item"],
                        unlocked: Vec::new(),
                    },
                    |locked| {
                        assert_eq!(locked, ["locked item"]);
                        Err(ServiceError::Prompt)
                    },
                )
            },
            || panic!("a refused unlock must never switch stores"),
        );
        assert!(matches!(error, Err(Error::NoStorageAccess(_))));
        assert!(matches!(
            unlock_if_locked(true, || Err(ServiceError::Prompt)),
            Err(Error::NoStorageAccess(_))
        ));
    }

    #[test]
    fn duplicate_items_are_not_selected_for_use_or_replacement() {
        let found = SearchItemsResult {
            locked: vec![],
            unlocked: vec!["one", "two"],
        };
        assert!(unique_match(found, |_| panic!("both items are unlocked")).is_err());
    }

    #[tokio::test]
    #[ignore = "requires the private Secret Service session from scripts/linux-keychain-smoke.sh"]
    async fn creates_keychain_smoke_item() {
        assert_eq!(
            std::env::var("GITHITS_KEYCHAIN_SMOKE").as_deref(),
            Ok("linux")
        );
        let namespace = std::env::var("GITHITS_KEYCHAIN_SMOKE_NAMESPACE").unwrap();
        let url = githits_tools::Url::parse(&namespace).unwrap();
        assert_eq!(url.host_str(), Some("127.0.0.1"));
        assert!(url.path().starts_with("/keychain-smoke-create/"));
        let account = super::super::Account::Tokens.name(&namespace);
        tokio::task::spawn_blocking(move || {
            assert!(SystemKeyring.read(&account).unwrap().is_none());
            SystemKeyring
                .write(
                    &account,
                    r#"{"accessToken":"fixture-native-create","refreshToken":"fixture-refresh","expiresAt":null,"createdAt":"2025-01-02T03:04:05.000Z"}"#,
                )
                .unwrap();
        })
        .await
        .unwrap();
    }
}
