use std::io;
use std::process::{Command, Stdio};

pub(super) fn open(url: &str) -> io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        let system = std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into());
        let shell = std::path::PathBuf::from(system).join(POWERSHELL);
        open_with_powershell(&shell, url)
    }
    #[cfg(not(target_os = "windows"))]
    {
        #[cfg(target_os = "linux")]
        if let Some(shell) = wsl_powershell() {
            return open_with_powershell(&shell, url);
        }
        let launcher = if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let mut command = quiet(launcher);
        #[cfg(unix)]
        if launcher == "xdg-open" {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        command.arg(url).spawn().map(|_| ())
    }
}

fn quiet(executable: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(executable);
    command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    command
}

#[cfg(any(target_os = "windows", target_os = "linux"))]
const POWERSHELL: &str = "System32/WindowsPowerShell/v1.0/powershell.exe";

#[cfg(any(target_os = "windows", target_os = "linux"))]
fn open_with_powershell(shell: &std::path::Path, url: &str) -> io::Result<()> {
    let status = quiet(shell)
        .current_dir(shell.parent().expect("PowerShell directory"))
        .args([
            "-NoLogo",
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
        ])
        .arg(powershell_command(url))
        .status()?;
    if status.success() {
        Ok(())
    } else {
        Err(io::Error::other(format!(
            "PowerShell browser launcher returned {status}"
        )))
    }
}

#[cfg(any(test, target_os = "windows", target_os = "linux"))]
fn powershell_command(url: &str) -> String {
    use base64::{Engine as _, engine::general_purpose::STANDARD};

    // Pass a single literal URL even when it contains PowerShell syntax or query separators.
    let script = format!(
        "$ErrorActionPreference = 'Stop'; Start-Process '{}'",
        url.replace('\'', "''")
    );
    let utf16: Vec<_> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
    STANDARD.encode(utf16)
}

#[cfg(target_os = "linux")]
fn wsl_powershell() -> Option<std::path::PathBuf> {
    use std::{env, fs, path::Path};

    if ["SSH_CLIENT", "SSH_TTY", "SSH_CONNECTION"]
        .iter()
        .any(|key| env::var_os(key).is_some())
        || Path::new("/.dockerenv").exists()
        || Path::new("/run/.containerenv").exists()
        || !fs::read_to_string("/proc/sys/kernel/osrelease")
            .ok()?
            .to_ascii_lowercase()
            .contains("microsoft")
    {
        return None;
    }
    let config = fs::read_to_string("/etc/wsl.conf").unwrap_or_default();
    let shell = Path::new(wsl_mount_root(&config))
        .join("c/Windows")
        .join(POWERSHELL);
    shell.is_file().then_some(shell)
}

#[cfg(any(test, target_os = "linux"))]
fn wsl_mount_root(config: &str) -> &str {
    let mut section = "";
    let mut mount = "/mnt";
    for line in config.lines().map(str::trim) {
        if let Some(name) = line.strip_prefix('[').and_then(|line| line.split_once(']')) {
            section = name.0;
        } else if section == "automount"
            && let Some(("root", value)) = line
                .split_once('=')
                .map(|(key, value)| (key.trim(), value.trim()))
        {
            mount = value.trim_matches(['\'', '"']);
        }
    }
    mount
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn powershell_receives_one_encoded_literal_url() {
        use base64::{Engine as _, engine::general_purpose::STANDARD};

        let encoded = powershell_command("https://example.test/authorize?next=a'b&keep=$value");
        let bytes = STANDARD.decode(encoded).unwrap();
        let (words, remainder) = bytes.as_chunks::<2>();
        assert!(remainder.is_empty());
        let utf16: Vec<_> = words.iter().copied().map(u16::from_le_bytes).collect();
        assert_eq!(
            String::from_utf16(&utf16).unwrap(),
            "$ErrorActionPreference = 'Stop'; Start-Process 'https://example.test/authorize?next=a''b&keep=$value'"
        );
    }

    #[test]
    fn wsl_reads_the_mount_root_from_the_automount_section() {
        assert_eq!(wsl_mount_root("[network]\nroot=/ignored"), "/mnt");
        assert_eq!(
            wsl_mount_root("[automount]\nroot = '/mount/'\n[network]\nroot=/ignored"),
            "/mount/"
        );
    }
}
