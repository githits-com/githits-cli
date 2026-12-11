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
