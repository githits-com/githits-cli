/** Match the native CLI on Unicode whitespace (including NEL) and a pasted BOM. */
export function isBlankArgument(value: string): boolean {
  return /^[\p{White_Space}\uFEFF]*$/u.test(value);
}
