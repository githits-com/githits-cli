/** Keep host overrides on the developer or CI machine out of default-path fixtures. */
export function isolateInitHomes(): () => void {
  const saved = new Map<string, string | undefined>();
  for (const key of [
    "CLINE_MCP_SETTINGS_PATH",
    "CLINE_DATA_DIR",
    "CLINE_DIR",
    "VSCODE_APPDATA",
    "VSCODE_PORTABLE",
    "VSCODE_CWD",
    "WSL_DISTRO_NAME",
    "WSL_INTEROP",
    "CODEX_HOME",
    "COPILOT_HOME",
    "GEMINI_CLI_HOME",
    "KILO_CONFIG_DIR",
    "OPENCODE_CONFIG_DIR",
    "XDG_CONFIG_HOME",
  ]) {
    saved.set(key, process.env[key]);
    delete process.env[key];
  }
  return () => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}
