/** A parsed single-package upgrade `target`; `range` is set for `name@from..to`. */
export interface UpgradeReviewTarget {
  registry: string;
  name: string;
  range?: { from: string; to: string };
}

/**
 * Parse an upgrade-review `target`: `registry:name` or `registry:name@from..to`.
 * Returns null when it is neither. Scoped names keep their leading `@`; any
 * other `@` in the name, a single version, an empty endpoint or a separator
 * other than exactly `..` is invalid.
 */
export function parseUpgradeReviewTarget(
  value: string,
): UpgradeReviewTarget | null {
  const target = value.trim();
  const colon = target.indexOf(":");
  if (colon <= 0) return null;
  const registry = target.slice(0, colon).trim();
  const operand = target.slice(colon + 1).trim();
  if (!registry || !operand) return null;
  const at = operand.lastIndexOf("@");
  if (at <= 0) return { registry, name: operand };
  const name = operand.slice(0, at).trim();
  const range = operand.slice(at + 1);
  const ends = range.split("..");
  if (!name || name.lastIndexOf("@") > 0 || range.includes("...")) return null;
  if (ends.length !== 2) return null;
  const [from = "", to = ""] = ends.map((end) => end.trim());
  if (!from || !to) return null;
  return { registry, name, range: { from, to } };
}
