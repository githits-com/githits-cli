/**
 * A real `process.exit` inside `bun test` ends the run without a summary and
 * skips every later test. Command actions exit on errors, so an assertion
 * failing inside a mocked service would surface only as the command's error
 * text. Turn an unexpected exit into a thrown error, which fails that test.
 * Tests that expect an exit spy on `process.exit` as before.
 */
process.exit = ((code?: number | string | null) => {
  throw new Error(`process.exit(${code ?? ""}) called during a test`);
}) as typeof process.exit;
