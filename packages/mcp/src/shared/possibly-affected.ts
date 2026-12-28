import type { VulnerabilityComponentCoverage } from "@githits/core-internal";
import { rowAdvisoryIds } from "./advisory-coverage.js";
import {
  type BundledSeverity,
  compareLibraries,
  severityBand,
} from "./bundled-severity.js";
import {
  bundledHeading,
  bundledPlatform,
  checkedPlatforms,
  componentRowLine,
  everyPlatformLines,
  foldedRowLine,
  foldRows,
  groupBy,
  mergePlatforms,
  platformNames,
} from "./platform-rows.js";
import { sanitizeTerminalText } from "./terminal-text.js";

/**
 * Bundled components whose version is in an advisory's published range while
 * GitHits could not confirm the shipped code: more than undecided, less than
 * affected. The backend decides which advisories these are.
 */

/** Which IDs a row lists. Its severity counts always cover all of them. */
export type IdListing =
  | "all"
  /** Critical and high ones; the others are only counted. */
  | "severe"
  | "none";

/**
 * The one place that sets which IDs default text lists in this section, for
 * reports and batches. They stay out until the version matches are validated.
 */
export const POSSIBLY_AFFECTED_IDS: IdListing = "none";

/** The IDs a view lists: verbose text has all of them. */
export function possiblyAffectedListing(
  verbose: boolean,
  compact: IdListing = POSSIBLY_AFFECTED_IDS,
): IdListing {
  return verbose ? "all" : compact;
}

type PossibleRow = VulnerabilityComponentCoverage &
  Required<
    Pick<
      VulnerabilityComponentCoverage,
      "versionMatchedAdvisoryIds" | "versionMatchedSeveritySummary"
    >
  >;

function possibleRows(
  rows: readonly VulnerabilityComponentCoverage[],
): PossibleRow[] {
  return rows.filter(
    (row): row is PossibleRow =>
      !!row.versionMatchedAdvisoryIds?.length &&
      !!row.versionMatchedSeveritySummary,
  );
}

/** Each advisory of the section once: platforms and components can share one. */
export function possiblyAffectedIds(
  rows: readonly VulnerabilityComponentCoverage[],
): string[] {
  return [
    ...new Set(
      possibleRows(rows).flatMap((row) => row.versionMatchedAdvisoryIds),
    ),
  ];
}

const BANDS = ["critical", "high", "medium", "low", "unscored"] as const;

/** A row's most severe advisory, to order rows like affected ones. */
function mostSevere({
  versionMatchedSeveritySummary: summary,
}: PossibleRow): BundledSeverity[] {
  const band = BANDS.find((band) => summary[band]);
  return [{ id: "", severityBand: band, severityScore: summary.highestScore }];
}

/** The row of listed IDs, most severe first. */
function idLines(row: PossibleRow, listing: IdListing): string[] {
  // The backend orders the IDs by severity and gives no severity per ID.
  const { critical, high } = row.versionMatchedSeveritySummary;
  const ids = row.versionMatchedAdvisoryIds.slice(
    0,
    { all: undefined, severe: critical + high, none: 0 }[listing],
  );
  const label = listing === "all" ? "IDs" : "Critical and high IDs";
  return ids.length ? [`    ${label}: ${ids.join(", ")}`] : [];
}

/** How much of the section's IDs the text lists; undefined without a section. */
export function possiblyAffectedListed(
  possible: number,
  listing: IdListing,
): "all" | "some" | undefined {
  if (!possible) return undefined;
  return listing === "all" ? "all" : "some";
}

/**
 * The section after the affected components, in the layout of their rows, or
 * nothing without a version match.
 */
export function possiblyAffectedLines(
  rows: readonly VulnerabilityComponentCoverage[],
  options: {
    /** The affected groups, whose platforms were checked too. */
    groups: readonly { platform: string }[];
    /** The IDs of every reported affected advisory. */
    confirmed?: Iterable<string>;
    /**
     * The report has a severity filter. The backend applies none here, and
     * its totals are per row, so each row says that it has every severity.
     */
    severityFiltered?: boolean;
    listing: IdListing;
    /** The affected section, which can explain rows without platforms. */
    above?: string;
    /** The row with the call for the reasons, when only this section needs it. */
    command?: string;
  },
): string[] {
  const { groups, severityFiltered, listing } = options;
  const possible = possibleRows(rows);
  if (!possible.length) return [];
  const checked = checkedPlatforms(groups, rows);
  const platforms = new Set(
    possible.map(({ platform }) => bundledPlatform(platform)),
  );
  // As for affected components, one platform is in the heading.
  const named = platforms.size === 1 ? checkedPlatforms(possible) : checked;
  const merged = mergePlatforms(possible, (scope) =>
    scope.map((row) => [
      row.versionMatchedAdvisoryIds,
      row.versionMatchedSeveritySummary,
    ]),
  );
  const count = (row: readonly PossibleRow[]): number =>
    row[0]?.versionMatchedAdvisoryIds.length ?? 0;
  const severity = (row: readonly PossibleRow[]): BundledSeverity[] =>
    row[0] ? mostSevere(row[0]) : [];
  merged.sort(
    (a, b) => compareLibraries(severity(a), severity(b)) || count(b) - count(a),
  );
  const lines = [
    bundledHeading("Possibly affected bundled components", platforms),
    `  Not confirmed: published version ranges include these versions, but GitHits could not confirm that the shipped code is affected.${stillChecked(possible, new Set(options.confirmed)) ? " Some are still being checked; read again later." : ""}`,
    ...everyPlatformLines(
      merged.map((row) => platformNames(row, named)),
      options.above,
    ),
  ];
  // Versions of a library stay together, as in the affected rows.
  for (const versions of groupBy(merged, (row) => row[0]?.component).values()) {
    for (const { row, folded } of foldRows(versions, (row) => ({
      version: row[0]?.componentVersion ?? "",
      advisories: new Map(
        row[0]?.versionMatchedAdvisoryIds.map((id) => [id, ""]),
      ),
    }))) {
      const [first] = row;
      if (!first) continue;
      const summary = first.versionMatchedSeveritySummary;
      lines.push(
        componentRowLine({
          ...first,
          platforms: platformNames(row, named),
          count: count(row),
          qualifier: severityFiltered ? "of any severity" : undefined,
          spread: BANDS.filter((band) => summary[band])
            .map(
              (band) =>
                `${summary[band]} ${severityBand({ severityBand: band })}`,
            )
            .join(", "),
          highest: summary.highestScore,
        }),
        ...idLines(first, listing),
        ...folded.map((smaller) => {
          const own = new Set(smaller[0]?.versionMatchedAdvisoryIds);
          return foldedRowLine({
            platforms: smaller,
            count: own.size,
            highest: smaller[0]?.versionMatchedSeveritySummary.highestScore,
            // Naming the others needs a list to compare them with.
            missing:
              listing === "all"
                ? first.versionMatchedAdvisoryIds.filter((id) => !own.has(id))
                : [],
          });
        }),
      );
    }
  }
  if (options.command) lines.push(`  ${options.command}`);
  return lines.map((line) => sanitizeTerminalText(line));
}

/**
 * Whether a check still running can only be about these advisories. Where a
 * row has others that the undecided statement counts, that statement says it.
 */
function stillChecked(
  possible: readonly PossibleRow[],
  confirmed: ReadonlySet<string>,
): boolean {
  return possible.some((row) => {
    const matched = new Set(row.versionMatchedAdvisoryIds);
    return (
      row.continuingAdvisoryCount > 0 &&
      rowAdvisoryIds(row).every((id) => matched.has(id) || confirmed.has(id))
    );
  });
}

/**
 * What heads the component rows of verbose text. Those give the reasons of
 * the possibly affected advisories too, which the statement leaves out.
 */
export function possiblyAffectedReasons(
  statement: string | undefined,
  possible: number,
): string | undefined {
  if (!possible) return statement;
  return [
    statement,
    "The reasons below include those of the possibly affected advisories.",
  ]
    .filter(Boolean)
    .join(" ");
}
