import type { AdvisoryPublication } from "@githits/core-internal";
import { mentionsAdvisoryId } from "./advisory-coverage.js";
import { sanitizeTerminalText, wrapTerminalProse } from "./terminal-text.js";

const publisherNames: ReadonlyMap<string, string> = new Map([
  ["CVE_LIST", "CVE List"],
  ["GITHUB_PROJECT", "GitHub"],
  ["PACKAGIST", "Packagist"],
  ["VCPKG", "vcpkg"],
]);

/** The readable name of a backend publisher code; unknown codes print as given. */
export function publisherName(code: string): string {
  return sanitizeTerminalText(publisherNames.get(code) ?? code);
}

/** Collects references from rendered findings so each publication URL is printed once. */
export class AdvisoryPublicationLinks {
  private readonly links = new Map<
    string,
    // Original ID -> its publishers, so each ID prints once.
    { number: number; originals: Map<string, Set<string>> }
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
        link = { number: this.links.size + 1, originals: new Map() };
        this.links.set(url, link);
      }
      const id = sanitizeTerminalText(originalId);
      const publishers = link.originals.get(id) ?? new Set<string>();
      publishers.add(publisherName(sourcePublisher));
      link.originals.set(id, publishers);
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
          `  [${number}] ${sourceLabel(originals, url)}${url}`,
          width,
          "      ",
        ),
      ),
    ];
  }
}

/** The publishers of a source, with its IDs unless the URL already names them. */
function sourceLabel(
  originals: ReadonlyMap<string, ReadonlySet<string>>,
  url: string,
): string {
  const [only, ...others] = [...originals];
  if (only && !others.length && mentionsAdvisoryId(url, only[0]))
    return `${[...only[1]].join(", ")}: `;
  return `${[...originals].map(([id, publishers]) => `${id} (${[...publishers].join(", ")})`).join(", ")} - `;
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
