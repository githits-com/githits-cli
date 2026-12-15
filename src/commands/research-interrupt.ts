import {
  parseRetryAfterSeconds,
  readAgenticAskResponseId,
} from "@githits/core-internal";
import {
  type mapAgenticAskError,
  RESEARCH_ACCESS_GUIDANCE,
} from "@githits/mcp/internal";

/** Report only the facts known before the pending Research body was interrupted. */
export class ResearchInterrupt extends Error {
  constructor(private readonly response?: Response) {
    super("Research interrupted");
  }

  failure(submittedThread?: string): ReturnType<typeof mapAgenticAskError> {
    const headers = this.response?.headers;
    const toolCallId = readAgenticAskResponseId(
      headers?.get("X-GitHits-Tool-Call-Id") ?? null,
    );
    const threadId = readAgenticAskResponseId(
      headers?.get("X-GitHits-Thread-Id") ?? null,
    );
    const ids = { toolCallId, threadId: threadId ?? submittedThread };
    const status = this.response?.status;
    const knownRun = toolCallId || threadId;
    if (!knownRun && (status === 400 || status === 401 || status === 403)) {
      return {
        ...ids,
        mapped: {
          code: status === 400 ? "INVALID_ARGUMENT" : "ACCESS_DENIED",
          message:
            status === 400
              ? "GitHits rejected your Research request. Check the target and question."
              : status === 403
                ? `Access to Research is denied. ${RESEARCH_ACCESS_GUIDANCE}`
                : "GitHits rejected your Research request before it ran.",
          details: { status },
          retryable: false,
        },
      };
    }
    if (status === 429) {
      // The response body distinguishes short-term limits from a daily quota.
      const delay = parseRetryAfterSeconds(
        headers?.get("Retry-After") ?? null,
        Date.now(),
      );
      const advice = delay
        ? `Wait at least ${delay} ${delay === 1 ? "second" : "seconds"} before trying again.`
        : "Check your limits before trying again.";
      return {
        ...ids,
        support: Boolean(knownRun),
        mapped: {
          code: "RATE_LIMITED",
          message: knownRun
            ? `GitHits received your Research request but hit the Research rate limit. ${advice}`
            : `Research rate limit reached. ${advice}`,
          retryable: false,
          details: { status, retryAfterSeconds: delay },
        },
      };
    }
    const receipt =
      this.response?.ok || knownRun ? "received" : "may have received";
    const recovery = `Research stopped. GitHits ${receipt} your request, so it may still use credits. Running it again may use more credits.`;
    return {
      ...ids,
      support: Boolean(ids.toolCallId || ids.threadId),
      mapped: { code: "NETWORK", message: recovery, retryable: false },
    };
  }
}
