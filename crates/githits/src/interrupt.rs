//! Protect the refresh POST and save, leaving each host's other signal
//! handling alone. Nothing here runs while discovering the token endpoint.
use std::io::{IsTerminal, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use tokio::sync::Notify;

static INTERRUPTED: AtomicBool = AtomicBool::new(false);
static CANCEL: Notify = Notify::const_new();

#[cfg(unix)]
static IMMEDIATE: std::sync::LazyLock<std::sync::Arc<AtomicBool>> =
    std::sync::LazyLock::new(|| std::sync::Arc::new(AtomicBool::new(true)));

// From here on the command handles Ctrl-C itself (including output).
pub(crate) fn command_handles_interrupts() {
    #[cfg(unix)]
    IMMEDIATE.store(false, Ordering::SeqCst);
}

pub(crate) fn interrupted() -> bool {
    INTERRUPTED.load(Ordering::SeqCst)
}

fn terminate() -> ! {
    #[cfg(unix)]
    let _ = signal_hook::low_level::emulate_default_handler(signal_hook::consts::SIGINT);
    #[cfg(windows)]
    std::process::exit(0xc000013a_u32 as i32);
    #[cfg(not(windows))]
    std::process::exit(130)
}

/// Runs in the detached exchange task. Poll the listener before handing the
/// request to HTTP. After that point the issuer may consume the credential.
pub(crate) async fn protect<T>(exchange: impl Future<Output = T>) -> T {
    #[cfg(unix)]
    let previous = IMMEDIATE.swap(false, Ordering::SeqCst);
    tokio::pin!(exchange);
    tokio::select! {
        biased;
        Ok(()) = tokio::signal::ctrl_c() => {
            INTERRUPTED.store(true, Ordering::SeqCst);
            CANCEL.notify_one();
            let terminal = std::io::stdin().is_terminal();
            let message = if terminal {
                "Waiting for GitHits to finish refreshing and saving your sign-in. Press Ctrl-C again to exit now. You may need to sign in again."
            } else {
                "Waiting for GitHits to finish refreshing and saving your sign-in."
            };
            let _ = writeln!(std::io::stderr(), "{message}");
            // With piped stdin the npm launcher forwards SIGINT, which may
            // also have reached the child directly from its process group.
            #[cfg(unix)]
            IMMEDIATE.store(terminal, Ordering::SeqCst);
            loop {
                tokio::select! {
                    Ok(()) = tokio::signal::ctrl_c() => if terminal { terminate() },
                    result = &mut exchange => return result,
                }
            }
        }
        result = &mut exchange => {
            // Research may have been handling Ctrl-C before a rejected request.
            #[cfg(unix)]
            IMMEDIATE.store(previous, Ordering::SeqCst);
            result
        },
    }
}

pub(crate) async fn run(command: impl Future<Output = ExitCode>) -> ExitCode {
    // Unix Tokio keeps its handler after the listener drops. Preserve default
    // SIGINT outside rotation, including during a synchronous pipe write.
    #[cfg(unix)]
    let _ = signal_hook::flag::register_conditional_default(
        signal_hook::consts::SIGINT,
        IMMEDIATE.clone(),
    );
    let status = tokio::select! {
        biased;
        () = CANCEL.notified() => ExitCode::from(130),
        result = command => result,
    };
    crate::auth::finish_rotation().await;
    if interrupted() {
        terminate();
    }
    status
}
