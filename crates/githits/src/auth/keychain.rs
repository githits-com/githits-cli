use super::{ClientRegistration, StoredToken};
use keyring_core::{Entry, Error};
use serde::Deserialize;
use serde_json::Value;

const SERVICE: &str = "githits";

pub(super) trait Keyring: Send + Sync {
    fn read(&self, account: &str) -> keyring_core::Result<Option<String>>;
    fn write(&self, account: &str, password: &str) -> keyring_core::Result<()>;
    fn delete(&self, account: &str) -> keyring_core::Result<()>;
}

pub(super) struct SystemKeyring;

impl Keyring for SystemKeyring {
    fn read(&self, account: &str) -> keyring_core::Result<Option<String>> {
        match entry(account).and_then(|entry| entry.get_password()) {
            Ok(password) => Ok(Some(password)),
            Err(Error::NoEntry) => Ok(None),
            Err(error) => Err(error),
        }
    }

    fn write(&self, account: &str, password: &str) -> keyring_core::Result<()> {
        entry(account)?.set_password(password)
    }

    fn delete(&self, account: &str) -> keyring_core::Result<()> {
        match entry(account).and_then(|entry| entry.delete_credential()) {
            Err(Error::NoEntry) => Ok(()),
            result => result,
        }
    }
}

pub(super) enum Account {
    Tokens,
    Client,
}

impl Account {
    fn name(self, namespace: &str) -> String {
        let kind = match self {
            Self::Tokens => "tokens",
            Self::Client => "client",
        };
        format!("v1:{kind}:{namespace}")
    }
}

pub(super) fn load_tokens(
    storage: &dyn Keyring,
    namespace: &str,
) -> keyring_core::Result<Option<StoredToken>> {
    let value = read_record(storage, &Account::Tokens.name(namespace))?;
    Ok(value.as_deref().and_then(decode_token))
}

pub(super) fn load_client(
    storage: &dyn Keyring,
    namespace: &str,
) -> keyring_core::Result<Option<ClientRegistration>> {
    let value = read_record(storage, &Account::Client.name(namespace))?;
    Ok(value
        .and_then(|raw| serde_json::from_str::<ClientRegistration>(&raw).ok())
        .filter(ClientRegistration::is_complete))
}

pub(super) fn save_tokens(
    storage: &dyn Keyring,
    namespace: &str,
    tokens: &StoredToken,
) -> keyring_core::Result<()> {
    let account = Account::Tokens.name(namespace);
    let value = serde_json::to_string(tokens).expect("stored token fields serialize to JSON");
    #[cfg(windows)]
    {
        write_chunked(storage, &account, &value)
    }
    #[cfg(not(windows))]
    storage.write(&account, &value)
}

pub(super) fn clear(
    storage: &dyn Keyring,
    namespace: &str,
    kind: Account,
) -> keyring_core::Result<()> {
    let account = kind.name(namespace);
    #[cfg(windows)]
    clear_chunks(storage, &account, old_sentinel(storage, &account));
    storage.delete(&account)
}

fn read_record(storage: &dyn Keyring, account: &str) -> keyring_core::Result<Option<String>> {
    #[cfg(windows)]
    {
        read_chunked(account, |key| storage.read(key))
    }
    #[cfg(not(windows))]
    storage.read(account)
}

fn decode_token(raw: &str) -> Option<StoredToken> {
    let value: Value = serde_json::from_str(raw).ok()?;
    let token = StoredToken::deserialize(&value).ok()?;
    // The TypeScript keychain adapter rejects incomplete OAuth records.
    let present = |name| {
        value
            .get(name)
            .and_then(Value::as_str)
            .is_some_and(|s| !s.is_empty())
    };
    let expiry = value.get("expiresAt")?;
    (present("accessToken")
        && present("refreshToken")
        && present("createdAt")
        && (expiry.is_null() || present("expiresAt")))
    .then_some(token)
}

#[cfg(target_os = "macos")]
fn entry(account: &str) -> keyring_core::Result<Entry> {
    use apple_native_keyring_store::keychain::{Cred, MacKeychainDomain};
    Cred::build(MacKeychainDomain::User, SERVICE, account)
}

#[cfg(target_os = "linux")]
fn entry(account: &str) -> keyring_core::Result<Entry> {
    use keyring_core::api::CredentialStoreApi;
    use std::collections::HashMap;

    let config = HashMap::new();
    // The installed TypeScript binding selects the kernel store only when
    // Secret Service construction fails. An error reading an item stays an error.
    match dbus_secret_service_keyring_store::Store::new_with_configuration(&config) {
        Ok(store) => store.build(SERVICE, account, None),
        Err(_) => linux_keyutils_keyring_store::Store::new_with_configuration(&config)?
            .build(SERVICE, account, None),
    }
}

#[cfg(windows)]
fn entry(account: &str) -> keyring_core::Result<Entry> {
    use keyring_core::api::CredentialStoreApi;
    use std::collections::HashMap;

    windows_native_keyring_store::Store::new_with_configuration(&HashMap::new())?
        .build(SERVICE, account, None)
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
fn entry(_account: &str) -> keyring_core::Result<Entry> {
    Err(Error::NoEntry)
}

#[cfg(any(windows, test))]
fn read_chunked(
    account: &str,
    read: impl Fn(&str) -> keyring_core::Result<Option<String>>,
) -> keyring_core::Result<Option<String>> {
    let Some(value) = read(account)? else {
        return Ok(None);
    };
    if !value.starts_with("CHUNKED:") {
        return Ok(Some(value));
    }
    let Some((write_id, count)) = parse_sentinel(&value) else {
        return Ok(None);
    };

    let mut password = String::new();
    for index in 0..count {
        let chunk = format!("{account}:chunk:{write_id}:{index}");
        let Some(chunk) = read(&chunk)? else {
            eprintln!(
                "Warning: Incomplete chunked keychain entry for \"{account}\" (missing chunk {index} of {count}). Treating as missing."
            );
            return Ok(None);
        };
        password.push_str(&chunk);
    }
    Ok(Some(password))
}

#[cfg(any(windows, test))]
fn parse_sentinel(value: &str) -> Option<(&str, usize)> {
    let (id, count) = value.strip_prefix("CHUNKED:")?.split_once(':')?;
    let count = count.parse().ok()?;
    (!id.is_empty() && (1..=100).contains(&count)).then_some((id, count))
}

#[cfg(windows)]
fn old_sentinel(storage: &dyn Keyring, account: &str) -> Option<(String, usize)> {
    let raw = storage.read(account).ok()??;
    let (id, count) = parse_sentinel(&raw)?;
    Some((id.to_owned(), count))
}

#[cfg(windows)]
fn clear_chunks(storage: &dyn Keyring, account: &str, sentinel: Option<(String, usize)>) {
    if let Some((id, count)) = sentinel {
        for index in 0..count {
            let _ = storage.delete(&format!("{account}:chunk:{id}:{index}"));
        }
    }
}

#[cfg(windows)]
fn write_chunked(storage: &dyn Keyring, account: &str, value: &str) -> keyring_core::Result<()> {
    let old = old_sentinel(storage, account);
    let chunks = split_chunks(value);
    if chunks.len() == 1 {
        storage.write(account, value)?;
    } else {
        if chunks.len() > 100 {
            return Err(Error::Invalid(
                "credential".into(),
                "The credential exceeds the Windows keychain chunk limit.".into(),
            ));
        }
        let id = uuid::Uuid::new_v4().simple();
        for (index, chunk) in chunks.iter().enumerate() {
            storage.write(&format!("{account}:chunk:{id}:{index}"), chunk)?;
        }
        // Keep the old credential readable until all new chunks are present.
        storage.write(account, &format!("CHUNKED:{id}:{}", chunks.len()))?;
    }
    clear_chunks(storage, account, old);
    Ok(())
}

#[cfg(any(windows, test))]
fn split_chunks(value: &str) -> Vec<&str> {
    let mut chunks = Vec::new();
    let mut start = 0;
    let mut units = 0;
    for (index, ch) in value.char_indices() {
        if units + ch.len_utf16() > 1200 {
            chunks.push(&value[start..index]);
            start = index;
            units = 0;
        }
        units += ch.len_utf16();
    }
    chunks.push(&value[start..]);
    chunks
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_typescript_keychain_record_and_rejects_missing_refresh_or_expiry() {
        assert!(
            decode_token(
                r#"{"accessToken":"fake-access","createdAt":"2026-01-01","expiresAt":null}"#
            )
            .is_none()
        );
        assert!(decode_token(r#"{"accessToken":"fake-access","refreshToken":"fake-refresh","createdAt":"2026-01-01"}"#).is_none());
        assert!(decode_token(r#"{"accessToken":"fake-access","refreshToken":"fake-refresh","createdAt":"2026-01-01","expiresAt":null}"#).is_some());
    }

    #[test]
    fn windows_chunks_keep_surrogate_pairs_intact() {
        let value = format!("{}💡end", "x".repeat(1199));
        let chunks = split_chunks(&value);
        assert!(
            chunks
                .iter()
                .all(|chunk| chunk.encode_utf16().count() <= 1200)
        );
        assert_eq!(chunks.concat(), value);
    }

    #[test]
    fn joins_windows_chunks_in_order_and_reports_a_missing_chunk_as_missing() {
        let account = "v1:tokens:https://mcp.example.test";
        let read = |key: &str, missing: bool| match key.strip_prefix(account).unwrap() {
            "" => Some("CHUNKED:a1b2c3:2".to_owned()),
            ":chunk:a1b2c3:0" => Some("fake-".to_owned()),
            ":chunk:a1b2c3:1" if !missing => Some("value".to_owned()),
            _ => None,
        };
        assert_eq!(
            read_chunked(account, |key| Ok(read(key, false)))
                .unwrap()
                .as_deref(),
            Some("fake-value")
        );
        assert_eq!(
            read_chunked(account, |key| Ok(read(key, true))).unwrap(),
            None
        );
        let inaccessible = read_chunked(account, |key| {
            if key == account {
                Ok(read(key, false))
            } else {
                Err(Error::NoStorageAccess("fixture".into()))
            }
        });
        assert!(matches!(inaccessible, Err(Error::NoStorageAccess(_))));
    }
}
