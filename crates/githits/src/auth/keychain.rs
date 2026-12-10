use super::StoredToken;
use keyring_core::{Entry, Error};
use serde::Deserialize;
use serde_json::Value;

const SERVICE: &str = "githits";

pub(super) fn load_tokens(namespace: &str) -> keyring_core::Result<Option<StoredToken>> {
    let account = format!("v1:tokens:{namespace}");
    #[cfg(windows)]
    let value = read_chunked(&account, read_password)?;
    #[cfg(not(windows))]
    let value = read_password(&account)?;
    Ok(value.as_deref().and_then(decode_token))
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

fn read_password(account: &str) -> keyring_core::Result<Option<String>> {
    match entry(account).and_then(|entry| entry.get_password()) {
        Ok(password) => Ok(Some(password)),
        Err(Error::NoEntry) => Ok(None),
        Err(error) => Err(error),
    }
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
    let Some((write_id, count)) = value
        .strip_prefix("CHUNKED:")
        .and_then(|suffix| suffix.split_once(':'))
        .and_then(|(id, count)| Some((id, count.parse::<usize>().ok()?)))
        .filter(|(id, count)| !id.is_empty() && (1..=100).contains(count))
    else {
        return Ok(Some(value));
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keychain_reads_wait_for_the_shared_lock_before_reading_windows_chunks() {
        use super::super::{lock::AuthLock, locked_keychain_read};
        use std::{
            collections::HashMap,
            sync::{Arc, Mutex, mpsc},
            time::Duration,
        };

        const ACCOUNT: &str = "v1:tokens:https://mcp.example.test";
        const FIRST_CHUNK: &str = "v1:tokens:https://mcp.example.test:chunk:new:0";
        const SECOND_CHUNK: &str = "v1:tokens:https://mcp.example.test:chunk:new:1";

        let home = tempfile::tempdir().unwrap();
        let writer = AuthLock::acquire(home.path()).unwrap();
        let state_dir = home.path().to_owned();
        // Model the stale sentinel after the writer removed the old chunks.
        let records = Arc::new(Mutex::new(HashMap::from([(ACCOUNT, "CHUNKED:old:2")])));
        let reader_records = Arc::clone(&records);
        let (attempted, reader_started) = mpsc::channel();
        let (read, reader_result) = mpsc::channel();
        let reader = std::thread::spawn(move || {
            attempted.send(()).unwrap();
            let result = locked_keychain_read(&state_dir, || {
                let password = read_chunked(ACCOUNT, |key| {
                    Ok(reader_records
                        .lock()
                        .unwrap()
                        .get(key)
                        .map(|value| value.to_string()))
                })?;
                Ok(password.as_deref().and_then(decode_token))
            });
            read.send(result).unwrap();
        });
        reader_started.recv_timeout(Duration::from_secs(2)).unwrap();
        assert!(matches!(
            reader_result.recv_timeout(Duration::from_millis(100)),
            Err(mpsc::RecvTimeoutError::Timeout)
        ));

        records.lock().unwrap().extend([
            (
                FIRST_CHUNK,
                r#"{"accessToken":"fake-replacement","refreshToken":"fixture","#,
            ),
            (
                SECOND_CHUNK,
                r#""createdAt":"2026-01-01","expiresAt":null}"#,
            ),
            (ACCOUNT, "CHUNKED:new:2"),
        ]);
        drop(writer);
        let token = reader_result
            .recv_timeout(Duration::from_secs(2))
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(token.access_token, "fake-replacement");
        reader.join().unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn reads_keychain_credentials_when_filesystem_permissions_deny_the_lock() {
        use super::super::{lock::AuthLock, locked_keychain_read};
        use std::{fs, os::unix::fs::PermissionsExt};

        let directory = tempfile::tempdir().unwrap();
        let permissions = fs::metadata(directory.path()).unwrap().permissions();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o500)).unwrap();
        let write_lock = AuthLock::acquire(directory.path()).map(drop);
        let read = locked_keychain_read(directory.path(), || {
            Ok(decode_token(
                r#"{"accessToken":"fake-access","refreshToken":"fixture","createdAt":"2026-01-01","expiresAt":null}"#,
            ))
        });
        fs::set_permissions(directory.path(), permissions).unwrap();
        let error = match write_lock {
            // A privileged test runner can acquire the lock despite the mode.
            Ok(_) => return,
            Err(error) => error,
        };
        assert_eq!(error.kind(), std::io::ErrorKind::PermissionDenied);
        assert_eq!(read.unwrap().unwrap().access_token, "fake-access");
        assert!(!directory.path().join("auth.lock").exists());
    }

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
