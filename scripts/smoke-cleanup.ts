/** A locked rehearsal directory must not hide a launch failure on Windows. */
export async function withCleanup(
  run: () => Promise<void>,
  cleanup: () => Promise<void>,
): Promise<void> {
  const failures: unknown[] = [];
  for (const step of [run, cleanup]) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Rehearsal and cleanup failed");
}
