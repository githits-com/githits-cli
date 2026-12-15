import type { Key } from "node:readline";
import checkbox from "@inquirer/checkbox";
import confirm from "@inquirer/confirm";
import { ExitPromptError } from "@inquirer/core";
import select from "@inquirer/select";
import stringWidth from "fast-string-width";

/** Choice for checkbox prompt */
export interface CheckboxChoice<T> {
  /** Display name */
  name: string;
  /** Concise label shown after selection */
  short?: string;
  /** Value returned when selected */
  value: T;
  /** Whether pre-selected */
  checked?: boolean;
  /** Optional description shown below the choice */
  description?: string;
  /** Whether the choice is disabled */
  disabled?: boolean | string;
}

/** Choice for select prompt */
export interface SelectChoice<T> {
  /** Display name */
  name: string;
  /** Concise label shown after selection */
  short?: string;
  /** Value returned when selected */
  value: T;
  /** Optional description shown below the choice */
  description?: string;
}

/** User's confirmation choice for sequential setup */
export type ConfirmChoice = "yes" | "no" | "always";

/**
 * Service interface for interactive terminal prompts.
 * Wraps Inquirer prompt packages for dependency injection and testability.
 */
export interface PromptService {
  /** Single-select prompt */
  select<T>(
    message: string,
    choices: SelectChoice<T>[],
    defaultValue?: T,
  ): Promise<T>;

  /** Multi-select with pre-checked items */
  checkbox<T>(message: string, choices: CheckboxChoice<T>[]): Promise<T[]>;

  /** Simple yes/no confirmation for one-off actions. */
  confirm(message: string, defaultValue?: boolean): Promise<boolean>;

  /** Three-way confirmation: yes / no / always */
  confirm3(
    message: string,
    defaultValue?: ConfirmChoice,
  ): Promise<ConfirmChoice>;
}

/** Wrap plain prompt text at word boundaries, preserving authored line breaks. */
export function wrapPromptText(text: string, width: number): string {
  return text
    .split("\n")
    .map((paragraph) => {
      const indent = paragraph.match(/^ */)?.[0] ?? "";
      const words = paragraph.trim().split(/\s+/);
      const lines: string[] = [];
      let line = indent;
      for (const word of words) {
        const candidate = line.trim() ? `${line} ${word}` : `${indent}${word}`;
        if (line.trim() && stringWidth(candidate) > width) {
          lines.push(line);
          line = `${indent}${word}`;
        } else line = candidate;
      }
      return [...lines, line].join("\n");
    })
    .join("\n");
}

/** Reserve Inquirer's prefix columns when preparing selectable labels. */
function wrapChoices<
  T extends {
    name: string;
    short?: string;
    description?: string;
    disabled?: boolean | string;
  },
>(choices: T[], prefixWidth: number): T[] {
  const columns = process.stdout.columns || 80;
  return choices.map((choice) => ({
    ...choice,
    name: wrapPromptText(choice.name, columns - prefixWidth).replaceAll(
      "\n",
      `\n${" ".repeat(prefixWidth)}`,
    ),
    short: choice.short ?? choice.name,
    ...(typeof choice.disabled === "string"
      ? {
          // Inquirer adds the space between the label and disabled reason.
          disabled: wrapPromptText(
            `${choice.name} ${choice.disabled}`,
            columns - prefixWidth,
          )
            .slice(wrapPromptText(choice.name, columns - prefixWidth).length)
            .replace(/^ /, "")
            .replaceAll("\n", `\n${" ".repeat(prefixWidth)}`),
        }
      : {}),
    ...(choice.description === undefined
      ? {}
      : {
          description: wrapPromptText(choice.description, columns - 1),
        }),
  }));
}

/** Keep completed answers readable without depending on the question's length. */
export function formatPromptAnswer(text: string): string {
  if (!text) return "";
  return `\n  ${wrapPromptText(text, (process.stdout.columns || 80) - 2).replaceAll("\n", "\n  ")}`;
}

async function promptWithCancellation<T>(
  start: (signal: AbortSignal) => Promise<T>,
  onEof?: () => T,
): Promise<T> {
  // In raw terminal mode Ctrl-D closes readline without ending stdin.
  const controller = new AbortController();
  const decline = (): void => controller.abort();
  const onKey = (_text: string, key: Key): void => {
    if (key.ctrl && key.name === "d" && process.stdin.isPaused()) decline();
  };
  const answer = start(controller.signal);
  // Observe the key after readline, which pauses input only on empty-line EOF.
  process.stdin.on("keypress", onKey);
  process.stdin.once("end", decline);
  try {
    return await answer;
  } catch (error) {
    // A later Ctrl-D can abort the controller in the same input batch.
    // Preserve the first rejection through the command's cancellation cleanup.
    if (error instanceof ExitPromptError) {
      process.exitCode = 130;
      throw error;
    }
    if (!controller.signal.aborted) throw error;
    if (onEof) return onEof();
    throw new ExitPromptError();
  } finally {
    process.stdin.off("keypress", onKey);
    process.stdin.off("end", decline);
  }
}

/**
 * Production implementation using Inquirer prompt packages.
 */
export class PromptServiceImpl implements PromptService {
  async select<T>(
    message: string,
    choices: SelectChoice<T>[],
    defaultValue?: T,
  ): Promise<T> {
    return promptWithCancellation((signal) =>
      select(
        {
          message: wrapPromptText(message, (process.stdout.columns || 80) - 2),
          choices: wrapChoices(choices, 2),
          default: defaultValue,
          theme: { style: { answer: formatPromptAnswer } },
        },
        { signal },
      ),
    );
  }

  async checkbox<T>(
    message: string,
    choices: CheckboxChoice<T>[],
  ): Promise<T[]> {
    return promptWithCancellation((signal) =>
      checkbox(
        {
          message: wrapPromptText(message, (process.stdout.columns || 80) - 2),
          choices: wrapChoices(choices, 3),
          theme: { style: { answer: formatPromptAnswer } },
        },
        { signal },
      ),
    );
  }

  async confirm(message: string, defaultValue?: boolean): Promise<boolean> {
    return promptWithCancellation(
      (signal) =>
        confirm(
          {
            message: wrapPromptText(
              message,
              (process.stdout.columns || 80) - 8,
            ),
            default: defaultValue,
            theme: { style: { answer: formatPromptAnswer } },
          },
          { signal },
        ),
      () => false,
    );
  }

  async confirm3(
    message: string,
    defaultValue?: ConfirmChoice,
  ): Promise<ConfirmChoice> {
    return promptWithCancellation((signal) =>
      select(
        {
          message,
          default: defaultValue,
          theme: { style: { answer: formatPromptAnswer } },
          choices: [
            { value: "yes" as ConfirmChoice, name: "Yes" },
            { value: "no" as ConfirmChoice, name: "No" },
            {
              value: "always" as ConfirmChoice,
              name: "Yes to all",
              description: "Skip confirmation for remaining agents",
            },
          ],
        },
        { signal },
      ),
    );
  }
}
