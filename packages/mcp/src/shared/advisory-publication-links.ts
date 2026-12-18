import type { AdvisoryPublication } from "@githits/core-internal";
import { shellQuoteExact } from "./shell-quote.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";

/** Locate the public record when the assessment supplies only an advisory ID. */
export function advisoryRecordUrl(id: string): string {
  const encoded = encodeURIComponent(id);
  if (id.startsWith("CVE-"))
    return `https://www.cve.org/CVERecord?id=${encoded}`;
  if (id.startsWith("GHSA-")) return `https://github.com/advisories/${encoded}`;
  return `https://osv.dev/vulnerability/${encoded}`;
}

/** Request the original advisory declarations, including Git range events. */
export function advisoryReportCommand(ids: readonly string[]): string {
  return `githits vulns --verbose --json -- ${ids.map(shellQuoteExact).join(" ")}`;
}

/** Collects references from rendered findings so each publication URL is printed once. */
export class AdvisoryPublicationLinks {
  private readonly links = new Map<
    string,
    { number: number; originals: Set<string> }
  >();

  references(
    advisoryId: string | undefined,
    publications: readonly AdvisoryPublication[] | undefined,
    limit: number = Number.POSITIVE_INFINITY,
  ): string {
    const numbers = new Set<number>();
    for (const publication of publications ?? []) {
      if (numbers.size >= limit) break;
      if (
        publication.advisoryId !== advisoryId ||
        !isPublicationUrl(publication.url)
      )
        continue;
      const { originalId, sourcePublisher, url } = publication;
      let link = this.links.get(url);
      if (!link) {
        link = { number: this.links.size + 1, originals: new Set() };
        this.links.set(url, link);
      }
      link.originals.add(
        sanitizeTerminalText(`${originalId} (${sourcePublisher})`),
      );
      numbers.add(link.number);
    }
    return numbers.size ? ` [${[...numbers].join(",")}]` : "";
  }

  format(width: number): string[] {
    if (!this.links.size) return [];
    return [
      "Advisory sources",
      ...[...this.links].flatMap(([url, { number, originals }]) =>
        wrapTerminalProse(
          `  [${number}] ${[...originals].join(", ")} - ${url}`,
          width,
          "      ",
        ),
      ),
    ];
  }
}

/** Prefer a citable original for the representative over an alias or mirror. */
export function primaryPublication(
  id: string,
  publications?: readonly AdvisoryPublication[],
): AdvisoryPublication | undefined {
  const valid = publications?.filter(
    (p) => p.advisoryId === id && isPublicationUrl(p.url),
  );
  return (
    valid?.find((p) => p.originalId === id && p.sourcePublisher !== "OSV") ??
    valid?.find((p) => p.originalId === id) ??
    valid?.[0]
  );
}

export function isPublicationUrl(value: string): boolean {
  if (
    !/^https?:\/\//i.test(value) ||
    /\s/.test(value) ||
    sanitizeTerminalText(value) !== value ||
    !URL.canParse(value)
  )
    return false;
  const url = new URL(value);
  return !url.username && !url.password;
}
