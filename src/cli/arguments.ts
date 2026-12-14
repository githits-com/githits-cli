/** Before Commander parses, only options preceding the operand separator count. */
export function isJsonInvocation(args: readonly string[]): boolean {
  for (const arg of args) {
    if (arg === "--") return false;
    if (arg === "--json") return true;
  }
  return false;
}

/** Match the native CLI on Unicode whitespace (including NEL) and a pasted BOM. */
export function isBlankArgument(value: string): boolean {
  return /^[\p{White_Space}\uFEFF]*$/u.test(value);
}
