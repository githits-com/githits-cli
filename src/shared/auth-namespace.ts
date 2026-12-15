/** Render the auth namespace without URL components that can contain credentials. */
export function authNamespaceForDisplay(namespace: string): string | undefined {
  try {
    const url = new URL(namespace);
    if (!url.host) return undefined;
    url.username = "";
    url.password = "";
    url.search = "";
    url.hash = "";
    return url.href.replace(/\/+$/, "");
  } catch {
    return undefined;
  }
}

/** Identify the non-default sign-in to repair without exposing URL credentials. */
export function authEnvironmentReminder(mcpUrl: string): string {
  const environment =
    process.env.GITHITS_MCP_URL !== undefined
      ? "a custom"
      : process.env.GITHITS_ENV === "dev"
        ? "the development"
        : undefined;
  const url = environment && authNamespaceForDisplay(mcpUrl);
  return url
    ? `  Environment: ${url}\n  You're using ${environment} environment.\n\n`
    : "";
}
