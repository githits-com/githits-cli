/** Both smoke clients accept absent evidence and verify any returned ID list. */
export function assertDisagreementIds(ids: unknown, context: string): void {
  if (ids === undefined) return;
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.some(
      (id, index) =>
        typeof id !== "string" ||
        !id.trim() ||
        (index > 0 && ids[index - 1] >= id),
    )
  )
    throw new Error(`${context}: expected sorted, distinct advisory IDs`);
}
