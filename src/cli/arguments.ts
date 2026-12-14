import { InvalidArgumentError } from "commander";

/** Plain argument guidance can reflow without changing a quoted operand. */
export class BlankArgumentError extends InvalidArgumentError {}

export { isBlankArgument } from "@githits/core-internal/browser";
