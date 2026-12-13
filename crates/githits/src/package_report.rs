use crate::auth::Credential;
use crate::{Environment, Failure, error_text, retry_package_command};
use githits_tools::Format;
use std::io::{Write, stdout};
use std::{env, process::ExitCode};

pub(crate) async fn run_cli(
    spec: &str,
    format: Format,
    width: usize,
    run: impl AsyncFnOnce(Environment, Credential) -> Result<String, Failure>,
) -> ExitCode {
    let result = async {
        let environment = Environment::from_env()?;
        let credential = environment.credential().await?;
        run(environment, credential).await
    }
    .await;
    print_cli_result(spec, format, width, result)
}

pub(crate) fn print_cli_result(
    spec: &str,
    format: Format,
    width: usize,
    result: Result<String, Failure>,
) -> ExitCode {
    match result {
        Ok(output) => {
            let mut out = stdout().lock();
            let written = match format {
                Format::Json => writeln!(out, "{output}"),
                Format::Text => out.write_all(output.as_bytes()),
            };
            if written.is_ok() {
                ExitCode::SUCCESS
            } else {
                ExitCode::FAILURE
            }
        }
        Err(error) => {
            let mut error = error.with_version_retry(|target| {
                let args: Vec<_> = env::args().skip(1).collect();
                retry_package_command(&args, spec, target)
            });
            crate::auth::add_terms_action(&mut error);
            let output = match format {
                Format::Json => error.json(),
                Format::Text => error_text(&error, width),
            };
            eprintln!("{output}");
            ExitCode::FAILURE
        }
    }
}
