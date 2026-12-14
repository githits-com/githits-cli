import { MalformedAgenticAskResponseError } from "@githits/core-internal/browser";

/** Read the sole text primitive; JSON callers bypass display extraction entirely. */
export function extractAgenticAskDisplay(response: unknown): string {
  if (typeof response !== "object" || response === null) {
    throw new MalformedAgenticAskResponseError();
  }
  if (
    !("display_markdown" in response) ||
    typeof response.display_markdown !== "string"
  ) {
    throw new MalformedAgenticAskResponseError(
      undefined,
      "tool_call_id" in response && typeof response.tool_call_id === "string"
        ? response.tool_call_id
        : undefined,
      "thread_id" in response && typeof response.thread_id === "string"
        ? response.thread_id
        : undefined,
    );
  }
  return response.display_markdown;
}
