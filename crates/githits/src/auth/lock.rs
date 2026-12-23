use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::process;
#[cfg(unix)]
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::thread;
use std::time::{Duration, Instant};
use uuid::Uuid;

const RETRY_DELAY: Duration = Duration::from_millis(25);
#[cfg(unix)]
const PROCESS_POLL_DELAY: Duration = Duration::from_millis(1);
const OWNER_CHECK_INTERVAL: Duration = Duration::from_secs(1);
const ABANDONED_AFTER: Duration = Duration::from_secs(5);
const LOCK_TIMEOUT: Duration = Duration::from_secs(250);
const OWNER_FILE: &str = "owner.json";

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Owner {
    id: String,
    pid: i32,
    created_at: String,
    #[serde(deserialize_with = "Deserialize::deserialize")]
    process_started_at: Option<String>,
}

enum OwnerState {
    Present(Owner),
    Missing,
    Unknown,
}

/// The lock directory and owner/reclaim records also belong to the TypeScript
/// CLI. Keep this protocol compatible while both binaries can write credentials.
pub(super) struct AuthLock {
    path: PathBuf,
    owner: Owner,
}

pub(super) fn lock_timeout(path: &Path) -> io::Error {
    io::Error::new(
        io::ErrorKind::TimedOut,
        format!(
            "Timed out waiting for GitHits auth storage lock at {}. After stopping all GitHits CLI and MCP processes, remove this directory and retry.",
            super::settings_path(path).display()
        ),
    )
}

impl AuthLock {
    pub(super) fn acquire(state_dir: &Path) -> io::Result<Self> {
        Self::acquire_with_timeout(state_dir, LOCK_TIMEOUT, false)
    }

    pub(super) fn acquire_keychain_read(state_dir: &Path) -> io::Result<Option<Self>> {
        // Windows chunked records still need the guard to read consistently.
        let allow_read_only = !cfg!(windows);
        match Self::acquire_with_timeout(state_dir, LOCK_TIMEOUT, allow_read_only) {
            Err(error) if allow_read_only && is_permission_error(&error) => Ok(None),
            result => result.map(Some),
        }
    }

    fn acquire_with_timeout(
        state_dir: &Path,
        timeout: Duration,
        allow_read_only: bool,
    ) -> io::Result<Self> {
        let path = state_dir.join("auth.lock");
        let pid = i32::try_from(process::id()).map_err(io::Error::other)?;
        let process_started_at = current_process_start(pid);
        secure_dir(state_dir, true)?;
        let start = Instant::now();
        let mut next_check = start;

        loop {
            match secure_dir(&path, false) {
                Ok(()) => {
                    let owner = Owner {
                        id: Uuid::new_v4().to_string(),
                        pid,
                        created_at: super::timestamp(),
                        process_started_at: process_started_at.clone(),
                    };
                    let encoded = serde_json::to_vec(&owner).map_err(io::Error::other)?;
                    match write_exclusive(&path.join(OWNER_FILE), &encoded) {
                        Ok(()) => return Ok(Self { path, owner }),
                        Err(error)
                            if matches!(
                                error.kind(),
                                io::ErrorKind::AlreadyExists | io::ErrorKind::NotFound
                            ) => {}
                        Err(error) => {
                            let _ = fs::remove_dir(&path);
                            return Err(error);
                        }
                    }
                }
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                    if Instant::now() >= next_check {
                        if let Err(error) = reclaim(&path)
                            && allow_read_only
                            && is_permission_error(&error)
                        {
                            return Err(error);
                        }
                        next_check = Instant::now() + OWNER_CHECK_INTERVAL;
                    }
                }
                Err(error) => return Err(error),
            }
            if start.elapsed() >= timeout {
                return Err(lock_timeout(&path));
            }
            thread::sleep(RETRY_DELAY);
        }
    }
}

impl Drop for AuthLock {
    fn drop(&mut self) {
        let mut state = read_owner(&self.path);
        for _ in 0..2 {
            if !matches!(state, OwnerState::Unknown) {
                break;
            }
            thread::sleep(RETRY_DELAY);
            state = read_owner(&self.path);
        }
        let OwnerState::Present(owner) = state else {
            return;
        };
        if owner.id != self.owner.id || !remove_file(&self.path.join(OWNER_FILE)) {
            return;
        }

        // Give the shared pathname back by rename. Removing it in place
        // can race the next mkdir on Windows.
        let release = self
            .path
            .with_file_name(format!("auth.lock.release-{}", owner_hash(&owner.id)));
        if fs::rename(&self.path, &release).is_ok() {
            let _ = fs::remove_dir(release);
        }
    }
}

pub(super) fn secure_dir(path: &Path, recursive: bool) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    builder.recursive(recursive);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn write_exclusive(path: &Path, bytes: &[u8]) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)?.write_all(bytes)
}

fn read_owner(path: &Path) -> OwnerState {
    match fs::read(path.join(OWNER_FILE)) {
        Ok(bytes) => match serde_json::from_slice::<Owner>(&bytes) {
            Ok(owner) if owner.pid > 0 => OwnerState::Present(owner),
            _ => OwnerState::Unknown,
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => OwnerState::Missing,
        Err(_) => OwnerState::Unknown,
    }
}

fn is_permission_error(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::PermissionDenied | io::ErrorKind::ReadOnlyFilesystem
    )
}

fn reclaim(path: &Path) -> io::Result<()> {
    match read_owner(path) {
        OwnerState::Present(owner) if owner_is_dead(&owner, inspect_process) => {
            return reclaim_owner(path, &owner);
        }
        OwnerState::Missing => reclaim_ownerless(path),
        _ => {}
    }
    Ok(())
}

fn owner_hash(id: &str) -> String {
    hex::encode(Sha256::digest(id.as_bytes()))
}

fn reclaim_owner(path: &Path, owner: &Owner) -> io::Result<()> {
    let claim = path.join(format!("reclaim-{}", owner_hash(&owner.id)));
    write_exclusive(&claim, &[])?;
    // A reclaimer delayed between inspection and claiming may now see a
    // successor. Only remove the owner record whose identity we proved dead.
    let removed = matches!(read_owner(path), OwnerState::Present(current) if current.id == owner.id)
        && remove_file(&path.join(OWNER_FILE));
    if remove_file(&claim) && removed {
        let _ = fs::remove_dir(path);
    }
    Ok(())
}

fn reclaim_ownerless(path: &Path) {
    let elapsed = fs::metadata(path)
        .and_then(|metadata| metadata.modified())
        .ok()
        .and_then(|modified| modified.elapsed().ok());
    if !elapsed.is_some_and(|age| age >= ABANDONED_AFTER) {
        return;
    }
    let Ok(entries) =
        fs::read_dir(path).and_then(|entries| entries.collect::<io::Result<Vec<_>>>())
    else {
        return;
    };
    if entries.iter().any(|entry| {
        let name = entry.file_name();
        !name
            .to_str()
            .and_then(|name| name.strip_prefix("reclaim-"))
            .is_some_and(|hash| {
                hash.len() == 64
                    && hash
                        .bytes()
                        .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
            })
    }) {
        return;
    }
    if entries.iter().all(|entry| remove_file(&entry.path())) {
        let _ = fs::remove_dir(path);
    }
}

fn remove_file(path: &Path) -> bool {
    for attempt in 0..3 {
        match fs::remove_file(path) {
            Ok(()) => return true,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return true,
            Err(error)
                if cfg!(windows)
                    && attempt < 2
                    && matches!(error.raw_os_error(), Some(5 | 32 | 33)) =>
            {
                thread::sleep(RETRY_DELAY);
            }
            Err(_) => return false,
        }
    }
    false
}

fn current_process_start(pid: i32) -> Option<String> {
    static PROCESS_START: OnceLock<String> = OnceLock::new();
    if let Some(value) = PROCESS_START.get() {
        return Some(value.clone());
    }
    let (_, start) = inspect_process(pid);
    if let Some(value) = &start {
        let _ = PROCESS_START.set(value.clone());
    }
    start
}

fn owner_is_dead(owner: &Owner, inspect: impl FnOnce(i32) -> (bool, Option<String>)) -> bool {
    let (gone, start) = inspect(owner.pid);
    gone || owner
        .process_started_at
        .as_ref()
        .zip(start.as_ref())
        .is_some_and(|(expected, observed)| expected != observed)
}

#[cfg(unix)]
fn inspect_process(pid: i32) -> (bool, Option<String>) {
    use nix::errno::Errno;
    use nix::sys::signal::kill;
    use nix::unistd::Pid;

    match kill(Pid::from_raw(pid), None) {
        Err(Errno::ESRCH) => return (true, None),
        Err(_) => return (false, None),
        Ok(()) => {}
    }
    // A signalable setuid process (e.g. login) may hide its start time from
    // proc_pidinfo. Keep ps for reclaiming another process's lock.
    #[cfg(target_os = "macos")]
    let start = if pid == process::id() as i32 {
        mac_process_start(pid).or_else(|| ps_process_start(pid))
    } else {
        ps_process_start(pid)
    };
    #[cfg(not(target_os = "macos"))]
    let start = ps_process_start(pid);
    (
        false,
        start.and_then(|time| unambiguous_start_time(time, &jiff::tz::TimeZone::system())),
    )
}

#[cfg(target_os = "macos")]
fn mac_process_start(pid: i32) -> Option<time::OffsetDateTime> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

    let pid = Pid::from_u32(pid.try_into().ok()?);
    let mut system = System::new().ok()?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing(),
    );
    // sysinfo uses zero for processes without readable start information.
    // Unknown identity cannot prove PID reuse.
    let seconds = std::num::NonZeroU64::new(system.process(pid)?.start_time())?;
    time::OffsetDateTime::from_unix_timestamp(seconds.get().try_into().ok()?).ok()
}

#[cfg(unix)]
fn ps_process_start(pid: i32) -> Option<time::OffsetDateTime> {
    use time::PrimitiveDateTime;
    use time::macros::format_description;

    let mut command = Command::new("ps");
    command
        .env("LC_ALL", "C")
        .env("TZ", "UTC")
        .args(["-p", &pid.to_string(), "-o", "lstart="]);
    process_output(command).and_then(|(status, output)| {
        if !status.success() {
            return None;
        }
        let (_, date) = output.trim().split_once(' ')?;
        let normalized = date.split_whitespace().collect::<Vec<_>>().join(" ");
        let parsed = PrimitiveDateTime::parse(
            &normalized,
            format_description!(
                "[month repr:short] [day padding:none] [hour]:[minute]:[second] [year]"
            ),
        )
        .ok()?;
        Some(parsed.assume_utc())
    })
}

#[cfg(unix)]
fn unambiguous_start_time(
    start: time::OffsetDateTime,
    zone: &jiff::tz::TimeZone,
) -> Option<String> {
    let timestamp = jiff::Timestamp::from_second(start.unix_timestamp()).ok()?;
    let local_start = zone.to_datetime(timestamp);
    // TypeScript reads the local ps timestamp. During a repeated hour it
    // can report the other occurrence for the same running process.
    if zone.to_ambiguous_timestamp(local_start).is_ambiguous() {
        return None;
    }
    super::format_timestamp(start)
}

#[cfg(windows)]
fn inspect_process(pid: i32) -> (bool, Option<String>) {
    use winsafe::{HPROCESS, co};

    let access = co::PROCESS::QUERY_LIMITED_INFORMATION | co::PROCESS::SYNCHRONIZE;
    let process = match HPROCESS::OpenProcess(access, false, pid as u32) {
        Ok(process) => process,
        Err(co::ERROR::INVALID_PARAMETER) => return (true, None),
        Err(_) => return (false, None),
    };
    // An exited process can still appear in a snapshot. Check its termination
    // signal without blocking and read creation time from the same handle.
    match process.WaitForSingleObject(Some(0)) {
        Ok(co::WAIT::OBJECT_0) => (true, None),
        Ok(co::WAIT::TIMEOUT) => {
            let start = process
                .GetProcessTimes()
                .ok()
                .and_then(|(created, ..)| windows_process_start(created.into()));
            (false, start)
        }
        _ => (false, None),
    }
}

#[cfg(any(windows, test))]
fn windows_process_start(ticks: u64) -> Option<String> {
    const UNIX_EPOCH_TICKS: i128 = 116_444_736_000_000_000;
    let nanos = (i128::from(ticks) - UNIX_EPOCH_TICKS) * 100;
    let start = time::OffsetDateTime::from_unix_timestamp_nanos(nanos).ok()?;
    // TypeScript compares the UTC PowerShell `o` format byte for byte.
    start
        .format(time::macros::format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second].[subsecond digits:7]Z"
        ))
        .ok()
}

#[cfg(not(any(unix, windows)))]
fn inspect_process(_pid: i32) -> (bool, Option<String>) {
    (false, None)
}

#[cfg(unix)]
fn process_output(mut command: Command) -> Option<(process::ExitStatus, String)> {
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let output = child.wait_with_output().ok()?;
                return Some((status, String::from_utf8(output.stdout).ok()?));
            }
            Ok(None) if started.elapsed() < ABANDONED_AFTER => thread::sleep(PROCESS_POLL_DELAY),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_process_start_matches_typescript_lock_timestamp() {
        assert_eq!(
            windows_process_start(116_444_736_012_345_671).as_deref(),
            Some("1970-01-01T00:00:01.2345671Z")
        );
    }

    #[cfg(windows)]
    #[test]
    fn windows_process_inspection_recognizes_an_exited_child_with_an_open_handle() {
        use std::process::Command;

        let current = i32::try_from(process::id()).unwrap();
        assert!(matches!(inspect_process(current), (false, Some(_))));

        let mut child = Command::new("cmd.exe")
            .args(["/d", "/c", "exit", "0"])
            .spawn()
            .unwrap();
        let pid = i32::try_from(child.id()).unwrap();
        assert!(child.wait().unwrap().success());
        // The child's process handle remains open until Child is dropped.
        assert_eq!(inspect_process(pid), (true, None));

        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let mut owner = fixture_owner("exited-child");
        owner.pid = pid;
        owner.process_started_at = None;
        set_owner(&path, &owner);
        reclaim(&path).unwrap();
        assert!(!path.exists());
        drop(child);
    }

    #[test]
    fn contenders_wait_for_the_shared_owner_and_release_its_directory() {
        let home = tempfile::tempdir().unwrap();
        let lock = AuthLock::acquire(home.path()).unwrap();
        let path = home.path().join("auth.lock");
        let raw: serde_json::Value =
            serde_json::from_slice(&fs::read(path.join("owner.json")).unwrap()).unwrap();
        assert_eq!(raw["pid"], process::id());
        assert_eq!(raw["id"], lock.owner.id);
        assert!(raw["createdAt"].as_str().unwrap().ends_with('Z'));
        assert!(raw.get("processStartedAt").is_some());
        #[cfg(unix)]
        if let Some(started_at) = raw["processStartedAt"].as_str() {
            assert!(started_at.ends_with(".000Z"));
        }

        let result = AuthLock::acquire_with_timeout(home.path(), RETRY_DELAY, false);
        assert!(matches!(result, Err(error) if error.kind() == io::ErrorKind::TimedOut));
        drop(lock);
        assert!(!path.exists());
        assert!(AuthLock::acquire(home.path()).is_ok());
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_reused_pid_can_belong_to_a_setuid_process() {
        // Like login, top can be signalable while its start time is hidden from proc_pidinfo.
        let mut child = Command::new("/usr/bin/top")
            .args(["-l", "0", "-pid", &process::id().to_string()])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap();
        let pid = i32::try_from(child.id()).unwrap();
        let expected = ps_process_start(pid);
        let observed = inspect_process(pid);
        let _ = child.kill();
        child.wait().unwrap();
        let start = expected.expect("ps can inspect top");
        assert_eq!(
            observed,
            (
                false,
                unambiguous_start_time(start, &jiff::tz::TimeZone::system())
            )
        );
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn mac_lock_identity_matches_the_shared_ps_timestamp() {
        let pid = i32::try_from(process::id()).unwrap();
        let observed = mac_process_start(pid).expect("current process start time");
        assert_eq!(Some(observed), ps_process_start(pid));
    }

    #[cfg(unix)]
    #[test]
    fn ambiguous_local_start_time_is_not_evidence_of_a_reused_pid() {
        use jiff::tz::TimeZone;
        use time::macros::datetime;

        let zone = TimeZone::get("America/New_York").unwrap();
        for start in [
            datetime!(2026-11-01 05:30 UTC),
            datetime!(2026-11-01 06:30 UTC),
        ] {
            assert_eq!(unambiguous_start_time(start, &zone), None);
        }
        let start = datetime!(2026-11-01 07:30 UTC);
        assert_eq!(
            unambiguous_start_time(start, &zone).as_deref(),
            Some("2026-11-01T07:30:00.000Z")
        );
    }

    #[cfg(unix)]
    #[test]
    fn reclaims_only_a_proven_dead_owner() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let record = Owner {
            id: "dead-fixture-owner".into(),
            pid: i32::MAX,
            created_at: super::super::timestamp(),
            process_started_at: None,
        };
        write_exclusive(
            &path.join(OWNER_FILE),
            &serde_json::to_vec(&record).unwrap(),
        )
        .unwrap();

        let lock =
            AuthLock::acquire_with_timeout(home.path(), Duration::from_secs(2), false).unwrap();
        assert_ne!(lock.owner.id, record.id);
        assert_eq!(fs::read_dir(path).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn read_only_keychain_can_bypass_a_dead_owners_inaccessible_reclaim_claim() {
        use std::os::unix::fs::PermissionsExt;

        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let mut owner = fixture_owner("dead-owner");
        owner.pid = i32::MAX;
        set_owner(&path, &owner);
        let permissions = fs::metadata(&path).unwrap().permissions();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o500)).unwrap();
        // Privileged runners do not exhibit the permission error.
        if tempfile::tempfile_in(&path).is_ok() {
            fs::set_permissions(&path, permissions).unwrap();
            return;
        }
        let read = AuthLock::acquire_with_timeout(home.path(), RETRY_DELAY, true);
        let write = AuthLock::acquire_with_timeout(home.path(), RETRY_DELAY, false);
        fs::set_permissions(&path, permissions).unwrap();

        assert!(matches!(read, Err(error) if is_permission_error(&error)));
        assert!(matches!(write, Err(error) if error.kind() == io::ErrorKind::TimedOut));
        assert!(
            matches!(read_owner(&path), OwnerState::Present(current) if current.id == owner.id)
        );
    }

    fn fixture_owner(id: &str) -> Owner {
        Owner {
            id: id.into(),
            pid: i32::try_from(process::id()).unwrap(),
            created_at: "2026-01-02T03:04:05.000Z".into(),
            process_started_at: Some("2026-01-02T02:03:04.000Z".into()),
        }
    }

    fn set_owner(path: &Path, owner: &Owner) {
        fs::write(path.join(OWNER_FILE), serde_json::to_vec(owner).unwrap()).unwrap();
    }

    #[test]
    fn distinguishes_pid_reuse_from_live_or_unknown_ownership() {
        let owner = fixture_owner("original");
        assert!(owner_is_dead(&owner, |pid| {
            assert_eq!(pid, owner.pid);
            (false, Some("2026-01-02T04:05:06.000Z".into()))
        }));
        assert!(!owner_is_dead(&owner, |_| {
            (false, owner.process_started_at.clone())
        }));
        assert!(!owner_is_dead(&owner, |_| (false, None)));
    }

    #[test]
    fn keeps_an_owner_record_when_another_reclaimer_has_the_claim() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let owner = fixture_owner("claimed");
        let claim = path.join(format!("reclaim-{}", owner_hash(&owner.id)));
        set_owner(&path, &owner);
        write_exclusive(&claim, &[]).unwrap();

        assert_eq!(
            reclaim_owner(&path, &owner).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );

        assert!(
            matches!(read_owner(&path), OwnerState::Present(current) if current.id == owner.id)
        );
        assert!(claim.exists());
    }

    #[test]
    fn a_delayed_reclaimer_keeps_a_successor() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let old_owner = fixture_owner("old");
        let successor = fixture_owner("successor");
        set_owner(&path, &successor);

        reclaim_owner(&path, &old_owner).unwrap();

        assert!(
            matches!(read_owner(&path), OwnerState::Present(current) if current.id == successor.id)
        );
        assert_eq!(fs::read_dir(path).unwrap().count(), 1);
    }

    #[cfg(unix)]
    #[test]
    fn stale_ownerless_reclamation_only_removes_known_claims() {
        use std::fs::{File, FileTimes};
        use std::time::SystemTime;

        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let unknown = path.join("reclaim-unexpected");
        let claim = path.join(format!("reclaim-{}", owner_hash("stale")));
        write_exclusive(&unknown, &[]).unwrap();
        write_exclusive(&claim, &[]).unwrap();

        let age_directory = || {
            File::open(&path)
                .unwrap()
                .set_times(
                    FileTimes::new()
                        .set_modified(SystemTime::now() - ABANDONED_AFTER - Duration::from_secs(2)),
                )
                .unwrap();
        };
        reclaim_ownerless(&path);
        assert!(claim.exists());
        age_directory();
        reclaim_ownerless(&path);
        assert!(unknown.exists());
        assert!(claim.exists());

        fs::remove_file(unknown).unwrap();
        age_directory();
        reclaim_ownerless(&path);
        assert!(!path.exists());
    }

    #[test]
    fn drop_leaves_a_lock_whose_owner_record_has_changed() {
        let home = tempfile::tempdir().unwrap();
        let lock = AuthLock::acquire(home.path()).unwrap();
        let path = home.path().join("auth.lock");
        let successor = fixture_owner("successor");
        set_owner(&path, &successor);

        drop(lock);

        assert!(
            matches!(read_owner(&path), OwnerState::Present(current) if current.id == successor.id)
        );
    }

    #[test]
    fn leaves_unknown_ownership_intact() {
        let home = tempfile::tempdir().unwrap();
        let path = home.path().join("auth.lock");
        secure_dir(&path, false).unwrap();
        let malformed = br#"{"id":"fixture","pid":2147483647,"createdAt":"2026-01-01T00:00:00Z"}"#;
        write_exclusive(&path.join(OWNER_FILE), malformed).unwrap();

        let result = AuthLock::acquire_with_timeout(home.path(), RETRY_DELAY, false);
        assert!(matches!(result, Err(error) if error.kind() == io::ErrorKind::TimedOut));
        assert_eq!(fs::read(path.join(OWNER_FILE)).unwrap(), malformed);
    }
}
