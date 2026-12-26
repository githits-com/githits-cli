/**
 * Stable, locale-independent version compare used to sort upgrade
 * paths. Handles semver-ish `MAJOR.MINOR.PATCH[-pre]` shapes, including
 * Swift's common `vMAJOR.MINOR.PATCH` tag form, well enough for display
 * ordering. Unparseable segments fall back to lexicographic compare so
 * exotic strings never crash the pipeline.
 */
export function compareVersionsAscending(a: string, b: string): number {
  const pa = parseVersionForSort(a);
  const pb = parseVersionForSort(b);
  const len = Math.max(pa.main.length, pb.main.length);
  for (let i = 0; i < len; i++) {
    const diff = (pa.main[i] ?? 0) - (pb.main[i] ?? 0);
    if (diff !== 0) return diff;
  }
  // Base versions equal. Pre-release sorts below the clean release
  // (matches semver: 4.0.0-rc1 < 4.0.0).
  if (pa.pre === undefined && pb.pre === undefined) return 0;
  if (pa.pre === undefined) return 1;
  if (pb.pre === undefined) return -1;
  return pa.pre < pb.pre ? -1 : pa.pre > pb.pre ? 1 : 0;
}

function parseVersionForSort(v: string): { main: number[]; pre?: string } {
  const [rawMainStr, ...preParts] = v.split("-");
  const pre = preParts.length > 0 ? preParts.join("-") : undefined;
  const mainStr = rawMainStr?.replace(/^v(?=\d)/i, "");
  const main = (mainStr ?? "").split(".").map((segment) => {
    const n = Number.parseInt(segment, 10);
    return Number.isFinite(n) ? n : 0;
  });
  return { main, pre };
}

interface Release {
  /** Versions of different schemes have no order. */
  scheme: "date" | "stamp" | "number";
  /** The leading numbers, dotted. */
  numbers: string;
  /** Everything but a vcpkg port revision. */
  base: string;
  revision?: number;
}

function parseRelease(registry: string, version: string): Release | undefined {
  const port =
    registry.toLowerCase() === "vcpkg"
      ? /^(.*)#(\d+)$/.exec(version)
      : undefined;
  const base = port?.[1] ?? version;
  const revision = port ? Number(port[2]) : undefined;
  if (registry.toLowerCase() === "vcpkg") {
    if (/^\d{4}-\d{2}-\d{2}(?:\.\d+)*$/.test(base))
      return {
        scheme: "date",
        numbers: base.replaceAll("-", "."),
        base,
        revision,
      };
    if (/^\d{8}(?:\.\d+)*$/.test(base))
      return { scheme: "stamp", numbers: base, base, revision };
  }
  // A PyPI epoch (`1!2.0`) outranks the numbers after it.
  const numbers = /^v?(\d+(?:\.\d+)*)(?![\d!])/i.exec(base)?.[1];
  return numbers ? { scheme: "number", numbers, base, revision } : undefined;
}

/**
 * Whether `version` is newer or older than `installed`, or undefined when their
 * numbers do not tell. The backend lists newer versions first but does not mark
 * where older ones start. Suffix order depends on the registry, so of two
 * releases with the same numbers only a stable one after a prerelease is newer.
 */
export function releaseDirection(
  registry: string,
  installed: string,
  version: string,
): "newer" | "older" | undefined {
  const from = parseRelease(registry, installed);
  const to = parseRelease(registry, version);
  if (!from || !to || from.scheme !== to.scheme) return undefined;
  const order =
    compareVersionsAscending(to.numbers, from.numbers) ||
    (to.base === from.base &&
    to.revision !== undefined &&
    from.revision !== undefined
      ? to.revision - from.revision
      : 0);
  if (order) return order > 0 ? "newer" : "older";
  return isPrerelease(registry, installed) && !isPrerelease(registry, version)
    ? "newer"
    : undefined;
}

/** Whether the registry's version scheme makes this a prerelease. */
export function isPrerelease(registry: string, version: string): boolean {
  const [public_ = version] = version.split("+");
  switch (registry.toLowerCase()) {
    case "rubygems":
      return /[a-z]/i.test(public_);
    case "pypi":
      return /\d[-_.]?(?:a|b|c|rc|alpha|beta|pre|preview|dev)[-_.]?\d*(?=$|[-_.])/i.test(
        public_,
      );
    // A qualifier such as `-jre` or `.Final` is a stable release.
    case "maven":
    case "packagist":
      return /(?:^|[-_.\d])(?:alpha|beta|milestone|preview|snapshot|dev|rc|cr|[abm](?=[-.]?\d))(?=$|[-_.\d])/i.test(
        public_,
      );
    // Its version dates are not prereleases.
    case "vcpkg":
      return (
        /^\d+\.\d+\.\d+-/.test(public_) && !/^\d{4}-\d{2}-\d{2}/.test(public_)
      );
    default:
      return /^v?\d+(?:\.\d+)*-/i.test(public_);
  }
}
