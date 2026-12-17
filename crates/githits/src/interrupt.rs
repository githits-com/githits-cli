//! A sent OAuth exchange is the only reason to delay a normal interrupt.
//! Install the listener just before the first exchange. Keep the platform's
//! normal exit semantics, including Unix pipelines and shell loops.
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
#[cfg(unix)]
use tokio::signal::unix::Signal;
#[cfg(windows)]
use tokio::signal::windows::CtrlC as Signal;
use tokio::sync::oneshot;

// Hand the host its one listener synchronously before sending the first POST.
// Installing Tokio's listener sooner would alter ordinary prompt and pipe exits.
static STARTED: Mutex<Option<oneshot::Sender<Signal>>> = Mutex::new(None);
static INTERRUPTED: AtomicBool = AtomicBool::new(false);

static IMMEDIATE: LazyLock<Arc<AtomicBool>> = LazyLock::new(|| Arc::new(AtomicBool::new(true)));

pub(crate) struct Exchange;

impl Exchange {
    pub(crate) fn begin() -> Self {
        IMMEDIATE.store(false, Ordering::SeqCst);
        if let Some(host) = STARTED.lock().unwrap().take() {
            #[cfg(unix)]
            let listener =
                tokio::signal::unix::signal(tokio::signal::unix::SignalKind::interrupt());
            #[cfg(windows)]
            let listener = tokio::signal::windows::ctrl_c();
            if let Ok(listener) = listener {
                let _ = host.send(listener);
            }
        }
        Self
    }
}

impl Drop for Exchange {
    fn drop(&mut self) {
        IMMEDIATE.store(true, Ordering::SeqCst);
    }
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

pub(crate) async fn run(command: impl Future<Output = ExitCode>, own_handler: bool) -> ExitCode {
    let (sender, receiver) = oneshot::channel();
    *STARTED.lock().unwrap() = Some(sender);
    let shutdown = async {
        let Ok(mut listener) = receiver.await else {
            return std::future::pending().await;
        };
        #[cfg(unix)]
        if !own_handler {
            // Tokio never uninstalls its handler. Restore immediate interrupts
            // outside the exchange, even during a blocking pipe write.
            let _ = signal_hook::flag::register_conditional_default(
                signal_hook::consts::SIGINT,
                IMMEDIATE.clone(),
            );
        }
        while listener.recv().await.is_some() {
            if !IMMEDIATE.load(Ordering::SeqCst) {
                return listener;
            }
            if !own_handler {
                terminate();
            }
        }
        std::future::pending().await
    };
    let mut listener = tokio::select! {
        biased;
        listener = shutdown => listener,
        result = async {
            let status = command.await;
            crate::auth::finish_rotation().await;
            status
        } => return result,
    };
    INTERRUPTED.store(true, Ordering::SeqCst);
    IMMEDIATE.store(true, Ordering::SeqCst);
    eprintln!(
        "Finishing your sign-in refresh. Press Ctrl-C again to exit now. You may need to sign in again."
    );
    tokio::select! {
        () = crate::auth::finish_rotation() => {},
        _ = listener.recv() => {},
    }
    terminate()
}
