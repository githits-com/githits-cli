use super::StoredToken;
use super::lock::secure_dir;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::Once;
use time::format_description::well_known::Rfc3339;
use time::{Duration, OffsetDateTime};

pub(super) const TOKENS: Records = Records {
    file: "auth.json",
    field: "tokens",
};
pub(super) const CLIENTS: Records = Records {
    file: "client.json",
    field: "clients",
};
pub(super) const SESSIONS: Records = Records {
    file: "metadata.json",
    field: "sessions",
};
pub(super) const DIAGNOSTICS: Records = Records {
    file: "diagnostics.json",
    field: "events",
};

pub(super) fn save_metadata(dir: &Path, namespace: &str, tokens: &StoredToken) {
    if let Some(created_at) = &tokens.created_at {
        let _ = SESSIONS.update(
            dir,
            namespace,
            Some(json!({
                "createdAt": created_at,
                "expiresAt": tokens.expires_at,
                "updatedAt": super::timestamp(),
            })),
        );
    }
}

pub(super) fn has_recent_session(dir: &Path, namespace: &str, now: OffsetDateTime) -> bool {
    SESSIONS
        .read(dir)
        .ok()
        .and_then(|mut sessions| sessions.remove(namespace))
        .is_some_and(|record| trust_session(&record, now))
}

fn trust_session(record: &Value, now: OffsetDateTime) -> bool {
    let parse = |value: &Value| OffsetDateTime::parse(value.as_str()?, &Rfc3339).ok();
    record["createdAt"]
        .as_str()
        .is_some_and(|date| !date.is_empty())
        && parse(&record["updatedAt"]).is_some_and(|updated| now - updated <= Duration::minutes(10))
        && record.get("expiresAt").is_some_and(|expires| {
            expires.is_null() || parse(expires).is_some_and(|expires| now < expires)
        })
}

fn choose_candidate(
    candidates: impl Iterator<Item = (bool, Option<OffsetDateTime>)>,
) -> (Option<usize>, bool) {
    let mut candidates: Vec<_> = candidates.enumerate().collect();
    if candidates.len() < 2 {
        return (candidates.first().map(|(index, _)| *index), false);
    }
    candidates.sort_by_key(|(_, (_, timestamp))| std::cmp::Reverse(*timestamp));
    if candidates
        .iter()
        .all(|(_, (_, timestamp))| timestamp.is_some())
        && candidates[0].1.1 != candidates[1].1.1
    {
        return (Some(candidates[0].0), false);
    }

    (
        candidates
            .iter()
            .find_map(|(index, (canonical, _))| canonical.then_some(*index)),
        true,
    )
}

#[derive(Debug)]
pub(super) enum DocumentError {
    Missing,
    InvalidJson,
    InvalidShape,
    InvalidData,
    Unreadable,
    Unavailable,
}

impl From<io::Error> for DocumentError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::NotFound => Self::Missing,
            io::ErrorKind::InvalidData => Self::InvalidData,
            io::ErrorKind::PermissionDenied => Self::Unreadable,
            _ => Self::Unavailable,
        }
    }
}

pub(super) struct Records {
    file: &'static str,
    field: &'static str,
}

impl Records {
    fn read_document(&self, dir: &Path) -> Result<Value, DocumentError> {
        let bytes = fs::read(dir.join(self.file))?;
        let document: Value =
            serde_json::from_slice(&bytes).map_err(|_| DocumentError::InvalidJson)?;
        (document["version"].as_u64() == Some(1) && document[self.field].is_object())
            .then_some(document)
            .ok_or(DocumentError::InvalidShape)
    }

    pub(super) fn read(&self, dir: &Path) -> Result<Map<String, Value>, DocumentError> {
        let mut document = self.read_document(dir)?;
        match document[self.field].take() {
            Value::Object(records) => Ok(records),
            _ => Err(DocumentError::InvalidShape),
        }
    }

    pub(super) fn migrate<T: DeserializeOwned>(
        &self,
        namespace: &str,
        canonical: &Path,
        legacy: &[PathBuf],
        timestamp_field: &str,
    ) -> io::Result<Option<T>> {
        let candidates: Vec<_> = std::iter::once(canonical)
            .chain(legacy.iter().map(PathBuf::as_path))
            .filter_map(|path| {
                let entry = self.read(path).ok()?.remove(namespace)?;
                let record = T::deserialize(&entry).ok()?;
                let timestamp = entry[timestamp_field]
                    .as_str()
                    .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok());
                Some((path, entry, record, timestamp))
            })
            .collect();
        let (index, ambiguous) = choose_candidate(
            candidates
                .iter()
                .map(|(path, _, _, at)| (*path == canonical, *at)),
        );
        let Some(index) = index else {
            if ambiguous {
                static AMBIGUOUS_WARNING: Once = Once::new();
                AMBIGUOUS_WARNING.call_once(|| {
                    super::write_stderr(
                        "Warning: multiple legacy plaintext auth entries exist with ambiguous timestamps; no canonical config-path entry was found, so the legacy entries were left intact."
                    );
                });
            }
            return Ok(None);
        };
        let (source, entry, record, _) = candidates
            .into_iter()
            .nth(index)
            .expect("candidate index was selected from this list");
        if ambiguous || source != canonical {
            self.update(canonical, namespace, Some(entry))?;
            for path in legacy.iter().filter(|path| {
                path.as_path() != canonical && (ambiguous || path.as_path() == source)
            }) {
                let _ = self.update(path, namespace, None);
            }
        }
        Ok(Some(record))
    }

    pub(super) fn update(
        &self,
        dir: &Path,
        namespace: &str,
        record: Option<Value>,
    ) -> io::Result<()> {
        let doc = self
            .read_document(dir)
            .unwrap_or_else(|_| json!({"version": 1, self.field: {}}));
        self.update_document(dir, namespace, record, doc)
    }

    pub(super) fn clear_confirmed(&self, dir: &Path, namespace: &str) -> io::Result<()> {
        let doc = match self.read_document(dir) {
            Ok(document) => document,
            Err(DocumentError::Missing) => return Ok(()),
            Err(error) => {
                let kind = match error {
                    DocumentError::Unreadable => io::ErrorKind::PermissionDenied,
                    DocumentError::Unavailable => io::ErrorKind::Other,
                    _ => io::ErrorKind::InvalidData,
                };
                return Err(io::Error::new(
                    kind,
                    format!(
                        "Cannot clear credential file {}. Check its permissions or move the unreadable file aside, then retry logout.",
                        dir.join(self.file).display()
                    ),
                ));
            }
        };
        self.update_document(dir, namespace, None, doc)
    }

    fn update_document(
        &self,
        dir: &Path,
        namespace: &str,
        record: Option<Value>,
        mut doc: Value,
    ) -> io::Result<()> {
        let path = dir.join(self.file);
        let entries = doc[self.field].as_object_mut().expect("map was validated");
        if let Some(record) = record {
            entries.insert(namespace.to_owned(), record);
        } else {
            if entries.remove(namespace).is_none() {
                return Ok(());
            }
            if entries.is_empty() {
                return fs::remove_file(path);
            }
        }
        secure_dir(dir, true)?;
        write_json(&path, dir, &doc)
    }
}

fn write_json(path: &Path, dir: &Path, value: &Value) -> io::Result<()> {
    let mut options = tempfile::Builder::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Apply the cap before writing credential contents.
        let mode = fs::metadata(path)
            .map(|metadata| metadata.permissions().mode() & 0o600)
            .unwrap_or(0o600);
        options.permissions(fs::Permissions::from_mode(mode));
    }
    let mut temporary = options.prefix(".githits-auth-").tempfile_in(dir)?;
    serde_json::to_writer_pretty(temporary.as_file_mut(), value).map_err(io::Error::other)?;
    temporary.flush()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn auto_login_trusts_only_recent_metadata_with_a_valid_expiry_shape() {
        let now = OffsetDateTime::parse("2026-01-02T03:04:05.001Z", &Rfc3339).unwrap();
        let recent = "2026-01-02T02:54:05.001Z";
        let stale = "2026-01-02T02:54:05.000Z";
        let valid = json!("2026-01-02T04:04:05.000Z");
        for (created, updated, expires, trusted) in [
            (recent, recent, valid, true),
            (recent, recent, Value::Null, true),
            (recent, recent, json!("2026-01-02T03:04:05.001Z"), false),
            (recent, recent, json!("invalid"), false),
            (recent, stale, Value::Null, false),
            (recent, "invalid", Value::Null, false),
            ("", recent, Value::Null, false),
        ] {
            let record = json!({"createdAt":created,"updatedAt":updated,"expiresAt":expires});
            assert_eq!(trust_session(&record, now), trusted, "{record}");
        }
        let missing_expiry = json!({"createdAt":recent,"updatedAt":recent});
        assert!(!trust_session(&missing_expiry, now));
    }

    const NAMESPACE: &str = "https://mcp.example.test";
    const OTHER_NAMESPACE: &str = "https://other.example.test";

    fn load_tokens(
        namespace: &str,
        canonical: &Path,
        legacy: &[PathBuf],
        state_dir: &Path,
    ) -> io::Result<Option<StoredToken>> {
        let _guard = super::super::lock::AuthLock::acquire(state_dir)?;
        let tokens = TOKENS.migrate(namespace, canonical, legacy, "createdAt")?;
        if let Some(tokens) = &tokens {
            save_metadata(canonical, namespace, tokens);
        }
        Ok(tokens)
    }

    fn record(access: &str, created_at: &str) -> Value {
        json!({
            "accessToken": access,
            "refreshToken": "fake-refresh",
            "createdAt": created_at,
            "expiresAt": null
        })
    }

    #[test]
    fn migrates_the_newest_file_per_namespace_and_preserves_surrounding_records() {
        let home = tempfile::tempdir().unwrap();
        let canonical = home.path().join("config/auth");
        let legacy = home.path().join(".githits");
        let old = record("old-fixture", "2025-01-01T00:00:00Z");
        let current = record("new-fixture", "2026-01-01T00:00:00Z");
        TOKENS
            .update(&canonical, NAMESPACE, Some(old.clone()))
            .unwrap();
        TOKENS
            .update(&canonical, OTHER_NAMESPACE, Some(old.clone()))
            .unwrap();
        TOKENS
            .update(&legacy, NAMESPACE, Some(current.clone()))
            .unwrap();
        TOKENS
            .update(&legacy, OTHER_NAMESPACE, Some(old.clone()))
            .unwrap();

        let tokens = load_tokens(
            NAMESPACE,
            &canonical,
            std::slice::from_ref(&legacy),
            &legacy,
        )
        .unwrap()
        .unwrap();
        assert_eq!(tokens.access_token, "new-fixture");
        let canonical_tokens = TOKENS.read(&canonical).unwrap();
        assert_eq!(canonical_tokens[NAMESPACE], current);
        assert_eq!(canonical_tokens[OTHER_NAMESPACE], old);
        assert_eq!(TOKENS.read(&legacy).unwrap().len(), 1);
        assert_eq!(TOKENS.read(&legacy).unwrap()[OTHER_NAMESPACE], old);

        let metadata = SESSIONS.read(&canonical).unwrap();
        assert_eq!(metadata[NAMESPACE]["createdAt"], current["createdAt"]);
        assert!(metadata[NAMESPACE]["expiresAt"].is_null());
        assert!(
            OffsetDateTime::parse(metadata[NAMESPACE]["updatedAt"].as_str().unwrap(), &Rfc3339)
                .is_ok()
        );
        assert_eq!(metadata[NAMESPACE].as_object().unwrap().len(), 3);
    }

    #[test]
    fn keeps_ambiguous_legacy_records_without_a_canonical_record() {
        let home = tempfile::tempdir().unwrap();
        let canonical = home.path().join("config/auth");
        let legacy = [home.path().join(".githits"), home.path().join("legacy")];
        let first = record("first-fixture", "2026-01-01T00:00:00Z");
        let second = record("second-fixture", "2026-01-01T00:00:00Z");
        TOKENS
            .update(&legacy[0], NAMESPACE, Some(first.clone()))
            .unwrap();
        TOKENS
            .update(&legacy[1], NAMESPACE, Some(second.clone()))
            .unwrap();

        assert!(
            load_tokens(NAMESPACE, &canonical, &legacy, &legacy[0])
                .unwrap()
                .is_none()
        );
        assert!(!canonical.exists());
        assert_eq!(TOKENS.read(&legacy[0]).unwrap()[NAMESPACE], first);
        assert_eq!(TOKENS.read(&legacy[1]).unwrap()[NAMESPACE], second);

        let canonical_record = record("canonical-fixture", "2026-01-01T00:00:00Z");
        TOKENS
            .update(&canonical, NAMESPACE, Some(canonical_record.clone()))
            .unwrap();
        let read = load_tokens(NAMESPACE, &canonical, &legacy, &legacy[0])
            .unwrap()
            .unwrap();
        assert_eq!(read.access_token, "canonical-fixture");
        assert_eq!(
            TOKENS.read(&canonical).unwrap()[NAMESPACE],
            canonical_record
        );
        assert!(
            legacy
                .iter()
                .all(|dir| matches!(TOKENS.read(dir), Err(DocumentError::Missing)))
        );
    }

    #[cfg(unix)]
    #[test]
    fn atomic_rewrites_cap_permissions_and_preserve_a_stricter_mode() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let location = dir.path().join("auth.json");
        let fixture = record("fake-key", "2026-01-01T00:00:00Z");
        for (old_mode, expected_mode) in [(0o666, 0o600), (0o400, 0o400)] {
            if !location.exists() {
                TOKENS
                    .update(dir.path(), NAMESPACE, Some(fixture.clone()))
                    .unwrap();
            }
            fs::set_permissions(&location, fs::Permissions::from_mode(old_mode)).unwrap();
            TOKENS
                .update(dir.path(), NAMESPACE, Some(fixture.clone()))
                .unwrap();
            assert_eq!(
                fs::metadata(&location).unwrap().permissions().mode() & 0o777,
                expected_mode
            );
        }
    }
}
