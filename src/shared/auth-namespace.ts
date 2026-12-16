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

/** A copied logout must never switch from a one-shot override to production. */
export function logoutRetry(
  needsKeychain: boolean,
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
): string {
  const targetOverride =
    env.GITHITS_ENV !== undefined || env.GITHITS_MCP_URL !== undefined;
  if (needsKeychain) {
    return targetOverride || platform === "win32"
      ? "then run the same command again with GITHITS_AUTH_STORAGE set to keychain."
      : "then run this again:\n\n  GITHITS_AUTH_STORAGE=keychain npx -y githits@latest logout";
  }
  return targetOverride || env.GITHITS_AUTH_STORAGE !== undefined
    ? "then run the same command again."
    : "then run this again:\n\n  npx -y githits@latest logout";
}
