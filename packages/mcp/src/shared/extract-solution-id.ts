const FOOTER_SEPARATOR = "\n\n---\n\n";
const SOLUTION_FOOTER_RE =
  /^\[Open in GitHits Web App\]\(https?:\/\/[^\s)]+\/solutions\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\)$/i;

/** Read the saved solution ID from the generated Markdown's final footer. */
export function extractSolutionId(markdown: string): string | undefined {
  const trimmed = markdown.trimEnd();
  const separator = trimmed.lastIndexOf(FOOTER_SEPARATOR);
  if (separator === -1) return undefined;
  const footer = trimmed.slice(separator + FOOTER_SEPARATOR.length);
  return SOLUTION_FOOTER_RE.exec(footer)?.[1];
}
