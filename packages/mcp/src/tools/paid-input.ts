import { isBlankArgument } from "@githits/core-internal/browser";
import { z } from "zod";
import { mcpMappedErrorResult } from "./shared.js";
import type { ToolExecutionContext, ToolResult } from "./types.js";

/** Keep minLength in published schemas without transforming the caller's text. */
export const paidArgument = z
  .string()
  .min(1, { abort: true, message: "Must not be blank." })
  .refine((value) => !isBlankArgument(value), "Must not be blank.");

/** Direct factory callers can bypass the MCP server's input validation. */
export function validatePaidInput(
  schema: z.ZodObject,
  args: { format?: "text" | "json" },
  context?: ToolExecutionContext,
): ToolResult | undefined {
  const parsed = schema.safeParse(args);
  if (parsed.success) return;

  return mcpMappedErrorResult(
    {
      code: "INVALID_ARGUMENT",
      retryable: false,
      message: parsed.error.issues
        .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
        .join("\n"),
    },
    context,
    args.format,
  );
}
