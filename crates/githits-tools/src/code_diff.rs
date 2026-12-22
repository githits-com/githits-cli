mod error;
mod input;
mod project;
mod text;

pub use error::{CodeDiffRetry, code_diff_retry, format_code_diff_error};
pub use input::{CodeDiffMcpInput, CodeDiffOptions};
pub use text::{CodeDiffTerminal, CodeDiffTerminalOptions};

use crate::ToolError;
use githits_api::{CodeDiffApi, CodeDiffFields, CodeDiffRequest, CodeDiffResponse, CodeDiffTarget};
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum CodeDiffView {
    #[default]
    Patch,
    Stat,
    NameOnly,
    NameStatus,
}

impl CodeDiffView {
    fn fields(self) -> CodeDiffFields {
        match self {
            Self::Patch => CodeDiffFields::Patch,
            Self::Stat => CodeDiffFields::Stats,
            Self::NameOnly | Self::NameStatus => CodeDiffFields::Inventory,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Syntax {
    Cli,
    Mcp,
}

#[derive(Debug)]
enum Target {
    Package {
        registry: &'static str,
        name: String,
    },
    Repository {
        url: String,
    },
}

pub struct CodeDiffQuery {
    target: Target,
    from: String,
    to: String,
    view: CodeDiffView,
    path_glob: Option<String>,
    max_files: Option<u16>,
    max_patch_bytes: Option<u32>,
    syntax: Syntax,
}

pub struct CodeDiffOutcome {
    query: CodeDiffQuery,
    result: CodeDiffResponse,
}

impl CodeDiffQuery {
    pub async fn run(self, api: &impl CodeDiffApi) -> Result<CodeDiffOutcome, ToolError> {
        self.run_for(api, crate::Format::Json).await
    }

    /// JSON carries assessments even when null. Text only reports uncertain
    /// package matches, so a repository diff needs no extra source selection.
    pub async fn run_for(
        self,
        api: &impl CodeDiffApi,
        format: crate::Format,
    ) -> Result<CodeDiffOutcome, ToolError> {
        let target = match &self.target {
            Target::Package { registry, name } => CodeDiffTarget::Package {
                registry,
                name,
                from_version: &self.from,
                to_version: &self.to,
            },
            Target::Repository { url } => CodeDiffTarget::Repository {
                repo_url: url,
                from_ref: &self.from,
                to_ref: &self.to,
            },
        };
        let result = api
            .code_diff(&CodeDiffRequest {
                target,
                fields: self.view.fields(),
                resolution_details: format == crate::Format::Json
                    || matches!(target, CodeDiffTarget::Package { .. }),
                max_files: self.max_files,
                max_patch_bytes: self.max_patch_bytes,
                path_prefix: None,
                path_glob: self.path_glob.as_deref(),
            })
            .await
            .map_err(|error| error::map(error, self.syntax))?;
        Ok(CodeDiffOutcome {
            query: self,
            result,
        })
    }
}

impl CodeDiffOutcome {
    pub fn json(&self) -> Value {
        project::project(self)
    }
}
