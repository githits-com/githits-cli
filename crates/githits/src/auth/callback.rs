use super::oauth::{protocol_error, redact};
use crate::Failure;
use githits_tools::Url;
use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::server::conn::http1;
use hyper::{Request, Response, StatusCode, service::service_fn};
use hyper_util::rt::TokioIo;
use std::convert::Infallible;
use std::io::ErrorKind;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::task::{JoinHandle, JoinSet};

pub(super) const TIMEOUT_MESSAGE: &str = "Authentication timed out after 5 minutes. The browser link has expired, so it will not work anymore. Run the same command again to try signing in again.";
const CALLBACK_TIMEOUT: Duration = Duration::from_secs(5 * 60);

type Outcome = Result<String, Failure>;

pub(super) struct Callback(JoinHandle<Result<Outcome, Failure>>);

impl Callback {
    // Hold the socket through registration. Dropping it on any early return
    // releases the port without starting a background task.
    pub(super) async fn bind(
        requested: Option<u16>,
        saved: Option<u16>,
    ) -> Result<(TcpListener, u16), Failure> {
        Self::bind_with(requested, saved, |port| {
            TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, port))
        })
        .await
    }

    async fn bind_with(
        requested: Option<u16>,
        saved: Option<u16>,
        bind: impl AsyncFn(u16) -> std::io::Result<TcpListener>,
    ) -> Result<(TcpListener, u16), Failure> {
        let failure = |error| protocol_error(format!("Failed to start callback server: {error}"));
        let listener = match (requested, saved) {
            (Some(port), _) => bind(port).await.map_err(|error| {
                let message = if error.kind() == ErrorKind::AddrInUse {
                    format!("Port {port} is already in use.")
                } else {
                    format!("Could not use port {port} for sign-in: {error}")
                };
                Failure {
                    details: Some(serde_json::json!({
                        "action": "Choose a different --port or omit it to let GitHits choose a free port."
                    })),
                    ..protocol_error(message)
                }
            })?,
            // A saved port is only a preference. Windows may have reserved it
            // since the last sign-in, which can surface as permission denied.
            (None, Some(port)) => match bind(port).await {
                Ok(listener) => listener,
                Err(_) => bind(0).await.map_err(failure)?,
            },
            (None, None) => bind(0).await.map_err(failure)?,
        };
        let port = listener.local_addr().map_err(failure)?.port();
        Ok((listener, port))
    }

    pub(super) fn start(listener: TcpListener, state: String) -> Self {
        Self(tokio::spawn(serve(listener, state)))
    }

    pub(super) async fn finish(mut self) -> Result<Outcome, Failure> {
        match tokio::time::timeout(CALLBACK_TIMEOUT, &mut self.0).await {
            Ok(result) => result.map_err(|_| protocol_error("Authentication callback failed."))?,
            Err(_) => {
                self.0.abort();
                // Wait for the listener task to release its socket, without waiting on connections.
                let _ = (&mut self.0).await;
                Err(protocol_error(TIMEOUT_MESSAGE))
            }
        }
    }
}

impl Drop for Callback {
    fn drop(&mut self) {
        self.0.abort();
    }
}

async fn serve(listener: TcpListener, state: String) -> Result<Outcome, Failure> {
    let state: Arc<str> = state.into();
    let handled = Arc::new(AtomicBool::new(false));
    let mut connections = JoinSet::new();
    loop {
        tokio::select! {
            completed = connections.join_next(), if !connections.is_empty() => {
                if let Some(Ok(Some(outcome))) = completed {
                    return Ok(outcome);
                }
            }
            accepted = listener.accept() => {
                let (stream, _) = match accepted {
                    Ok(connection) => connection,
                    // A client that vanished before accept has no bearing on the pending callback.
                    Err(error) if matches!(error.kind(), ErrorKind::ConnectionAborted | ErrorKind::ConnectionReset) => continue,
                    Err(_) => return Err(protocol_error("Authentication callback failed.")),
                };
                let handled = handled.clone();
                let state = state.clone();
                connections.spawn(async move {
                    let outcome = Mutex::new(None);
                    // Finish writing the response before the listener and remaining sockets close.
                    let _ = http1::Builder::new().keep_alive(false)
                        .serve_connection(TokioIo::new(stream), service_fn(|request| {
                            let response = response(request, &state, &handled, &outcome);
                            std::future::ready(Ok::<_, Infallible>(response))
                        }))
                        .await;
                    outcome.into_inner().expect("callback outcome")
                });
            }
        }
    }
}

fn response(
    request: Request<Incoming>,
    expected_state: &str,
    handled: &AtomicBool,
    outcome: &Mutex<Option<Outcome>>,
) -> Response<Full<Bytes>> {
    let uri = request.uri();
    let (status, body) = match uri.path() {
        "/favicon.ico" => (StatusCode::NO_CONTENT, String::new()),
        "/callback" => {
            let (status, page, result) = evaluate(uri.query(), expected_state);
            handled.store(true, Ordering::Relaxed);
            *outcome.lock().expect("callback outcome") = Some(result);
            (status, page)
        }
        _ if handled.load(Ordering::Relaxed) => {
            (StatusCode::OK, success_page("You're already signed in."))
        }
        _ => (
            StatusCode::NOT_FOUND,
            failure_page(
                "Invalid callback path.",
                Some("Run `githits login` to start authentication."),
                false,
            ),
        ),
    };
    let mut response = Response::builder().status(status);
    if status != StatusCode::NO_CONTENT {
        response = response.header("Content-Type", "text/html; charset=utf-8");
    }
    response
        .body(Full::new(Bytes::from(body)))
        .expect("callback response")
}

fn evaluate(query: Option<&str>, expected_state: &str) -> (StatusCode, String, Outcome) {
    let mut url = Url::parse("http://127.0.0.1/callback").expect("callback base URL");
    url.set_query(query);
    let first = |name| {
        url.query_pairs()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value)
    };
    let code = first("code").filter(|s| !s.is_empty());
    if let Some(error) = first("error").filter(|s| !s.is_empty()) {
        let sensitive = [code.as_deref().unwrap_or(""), expected_state];
        let description = first("error_description")
            .filter(|s| !s.is_empty())
            .map(|s| redact(s.into_owned(), &sensitive));
        let error = redact(error.into_owned(), &sensitive);
        let message = description
            .as_ref()
            .map_or_else(|| error.clone(), |detail| format!("{error}: {detail}"));
        let browser_message = if error == "access_denied" {
            "Access was denied.".into()
        } else {
            description.map_or_else(
                || "Something went wrong while signing in.".into(),
                terminal_period,
            )
        };
        return (
            StatusCode::OK,
            failure_page(&browser_message, Some(&error), true),
            Err(protocol_error(message)),
        );
    }
    let (message, detail) = match (code, first("state").filter(|s| !s.is_empty())) {
        (Some(code), Some(state)) if state == expected_state => {
            return (
                StatusCode::OK,
                success_page("You're signed in"),
                Ok(code.into_owned()),
            );
        }
        (Some(_), Some(_)) => (
            "Sign-in could not be verified for security reasons.",
            "Security validation failed (state mismatch)",
        ),
        _ => (
            "Sign-in did not complete correctly.",
            "Authentication callback missing required parameters",
        ),
    };
    (
        StatusCode::BAD_REQUEST,
        failure_page(message, None, true),
        Err(protocol_error(detail)),
    )
}

fn terminal_period(mut message: String) -> String {
    if !message.ends_with(['.', '!', '?']) {
        message.push('.');
    }
    message
}

fn render(template: &str, values: &[(&str, &str)]) -> String {
    let mut rest = template.trim_end();
    let mut html = String::with_capacity(rest.len());
    while let Some((before, marker)) = rest.split_once("{{") {
        let (name, after) = marker
            .split_once("}}")
            .expect("closed callback page marker");
        let (_, value) = values
            .iter()
            .find(|(key, _)| *key == name)
            .expect("known callback page marker");
        html.push_str(before);
        html.push_str(value);
        rest = after;
    }
    html.push_str(rest);
    html
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

const COPY_ICONS: &str = include_str!("callback-pages/copy-icons.html.tmpl");
const COPY_STYLES: &str = include_str!("callback-pages/copy-controls.css");
const COPY_SCRIPT: &str = include_str!("callback-pages/copy-script.html.tmpl");
const WORDMARK: &str = include_str!("callback-pages/wordmark.html.tmpl");

fn page(template: &str, values: &[(&str, &str)]) -> String {
    let mut markers = vec![
        ("copyIcons", COPY_ICONS.trim_end()),
        ("copyStyles", COPY_STYLES.trim_end()),
        ("copyScript", COPY_SCRIPT.trim_end()),
        ("wordmark", WORDMARK.trim_end()),
    ];
    markers.extend_from_slice(values);
    render(template, &markers)
}

fn success_page(title: &str) -> String {
    page(
        include_str!("callback-pages/success.html.tmpl"),
        &[("title", &escape(title))],
    )
}

fn failure_page(message: &str, code: Option<&str>, retry: bool) -> String {
    let code = code.map_or_else(String::new, |code| {
        render(
            include_str!("callback-pages/error-code.html.tmpl"),
            &[("code", &escape(code))],
        )
    });
    let action = if retry {
        page(include_str!("callback-pages/retry-action.html.tmpl"), &[])
    } else {
        String::new()
    };
    page(
        include_str!("callback-pages/failure.html.tmpl"),
        &[
            ("message", &escape(message)),
            ("errorCode", &code),
            ("action", &action),
        ],
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpStream;

    #[tokio::test]
    async fn permission_denied_replaces_only_a_saved_port() {
        let bind = async |port| {
            if port == 0 {
                TcpListener::bind("127.0.0.1:0").await
            } else {
                Err(std::io::Error::from(ErrorKind::PermissionDenied))
            }
        };
        let (listener, port) = Callback::bind_with(None, Some(8765), bind).await.unwrap();
        assert_ne!(port, 0);
        assert_eq!(port, listener.local_addr().unwrap().port());
        let error = Callback::bind_with(Some(8765), None, bind)
            .await
            .unwrap_err();
        assert!(error.message.contains("8765"));
        assert!(
            error.details.unwrap()["action"]
                .as_str()
                .unwrap()
                .contains("--port")
        );
    }

    #[tokio::test]
    async fn failed_replacement_reports_the_system_port_error() {
        let error = Callback::bind_with(None, Some(8765), async |port| {
            Err(std::io::Error::other(if port == 0 {
                "system port unavailable"
            } else {
                "saved port unavailable"
            }))
        })
        .await
        .unwrap_err();
        assert_eq!(
            error.message,
            "Failed to start callback server: system port unavailable"
        );
    }

    #[tokio::test(start_paused = true)]
    async fn cancellation_and_five_minute_timeout_close_the_listener() {
        for cancel in [false, true] {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let address = listener.local_addr().unwrap();
            let callback = Callback(tokio::spawn(serve(listener, "fixture-state".into())));
            let listener_task = callback.0.abort_handle();
            let mut socket = TcpStream::connect(address).await.unwrap();
            // Leave an incomplete HTTP request so the socket is still open at shutdown.
            socket.write_all(b"GET / HTTP/1.1\r\n").await.unwrap();
            tokio::task::yield_now().await;
            if cancel {
                drop(callback);
            } else {
                let begin = tokio::time::Instant::now();
                let error = callback.finish().await.unwrap_err();
                assert_eq!(error.message, TIMEOUT_MESSAGE);
                assert_eq!(begin.elapsed(), Duration::from_secs(300));
            }
            // Observe the task that owns this listener. Once it exits, another
            // test can bind the same port before a reconnect probe runs.
            let read = socket.read(&mut [0]).await;
            assert!(read.is_err() || read.unwrap() == 0);
            if cancel {
                assert!(listener_task.is_finished());
            }
        }
    }

    #[tokio::test]
    async fn callback_body_finishes_and_other_open_sockets_do_not_delay_exchange() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let callback = Callback(tokio::spawn(serve(listener, "fixture-state".into())));
        let mut held = TcpStream::connect(address).await.unwrap();
        held.write_all(b"GET / HTTP/1.1\r\n").await.unwrap();
        let browser = reqwest::get(format!(
            "http://{address}/callback?state=fixture-state&code=fixture-code"
        ))
        .await
        .unwrap();
        assert_eq!(browser.status(), StatusCode::OK);
        assert_eq!(
            browser.text().await.unwrap(),
            success_page("You're signed in")
        );
        assert_eq!(callback.finish().await.unwrap().unwrap(), "fixture-code");
        let read = held.read(&mut [0]).await;
        assert!(read.is_err() || read.unwrap() == 0);
    }
}
