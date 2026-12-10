import type {
  RequiredUpdateNotice,
  UpdateCheckNotice,
  UpdateCheckService,
} from "../services/update-check-service.js";
import {
  formatRequiredUpdateNotice,
  formatUpdateNotice,
  shouldRunRequiredUpdateEnforcement,
  shouldRunUpdateCheck,
} from "../services/update-check-service.js";

interface UpdateCheckTask {
  promise: Promise<UpdateCheckNotice | undefined>;
  installedChecked?: Promise<void>;
  abort: () => void;
}

export interface UpdateCheckOutput {
  write(chunk: string): unknown;
}

function startAdvisoryUpdateCheck(
  service: UpdateCheckService,
): UpdateCheckTask {
  const controller = new AbortController();
  let markInstalledChecked!: () => void;
  const installedChecked = new Promise<void>((resolve) => {
    markInstalledChecked = resolve;
  });
  return {
    promise: service
      .checkForUpdate(controller.signal, markInstalledChecked)
      .finally(markInstalledChecked),
    installedChecked,
    abort: () => controller.abort(),
  };
}

export function startUpdateChecksForInvocation(options: {
  args: string[];
  env: Record<string, string | undefined>;
  stderrIsTTY: boolean;
  stdinIsTTY: boolean;
  stdoutIsTTY: boolean;
  createService: () => UpdateCheckService;
}): UpdateCheckTask | undefined {
  if (!shouldRunRequiredUpdateEnforcement(options)) {
    return undefined;
  }
  const service = options.createService();
  if (shouldRunUpdateCheck(options)) {
    return startAdvisoryUpdateCheck(service);
  }

  const controller = new AbortController();
  return {
    promise: service
      .refreshRequiredUpdateStatus(controller.signal)
      .then(() => undefined),
    abort: () => controller.abort(),
  };
}

export async function enforceCachedRequiredUpdateForInvocation(options: {
  args: string[];
  env: Record<string, string | undefined>;
  createService: () => UpdateCheckService;
  stderr: UpdateCheckOutput;
  exit: (code: number) => never;
}): Promise<void> {
  if (
    !shouldRunRequiredUpdateEnforcement({
      args: options.args,
      env: options.env,
    })
  ) {
    return;
  }

  const notice = await options.createService().getRequiredUpdateNotice();
  if (!notice) {
    return;
  }

  if (isJsonInvocation(options.args)) {
    options.stderr.write(`${JSON.stringify(requiredUpdateEnvelope(notice))}\n`);
  } else {
    options.stderr.write(`${formatRequiredUpdateNotice(notice)}\n`);
  }
  options.exit(1);
}

export async function runWithUpdateCheckFlush<T>(
  action: () => Promise<T>,
  task: UpdateCheckTask | undefined,
  options: {
    stderr: UpdateCheckOutput;
    timeoutMs?: number;
  },
): Promise<T> {
  try {
    return await action();
  } finally {
    await flushUpdateCheckNotice(task, options);
  }
}

async function flushUpdateCheckNotice(
  task: UpdateCheckTask | undefined,
  options: {
    stderr: UpdateCheckOutput;
    timeoutMs?: number;
  },
): Promise<void> {
  if (!task) {
    return;
  }

  const timeoutMs = options.timeoutMs ?? 50;
  // Advisory invocations give the installed-version check its own flush window.
  if (task.installedChecked) {
    await waitForUpdateWork(task.installedChecked, timeoutMs);
  }
  const result = await waitForUpdateWork(task.promise, timeoutMs);
  if (result === updateTimeout) {
    task.abort();
    return;
  }

  if (!result) {
    return;
  }

  options.stderr.write(`${formatUpdateNotice(result)}\n`);
}

const updateTimeout = Symbol("update timeout");

async function waitForUpdateWork<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T | typeof updateTimeout> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<typeof updateTimeout>((resolve) => {
    timeout = setTimeout(() => resolve(updateTimeout), timeoutMs);
  });
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timeout);
  }
}

function isJsonInvocation(args: string[]): boolean {
  return args.includes("--json");
}

function requiredUpdateEnvelope(notice: RequiredUpdateNotice): {
  error: string;
  code: "UPDATE_REQUIRED";
  retryable: false;
  details: {
    currentVersion: string;
    latestKnownVersion?: string;
    updateCommand: string;
    reason: string;
  };
} {
  return {
    error: `Update required: ${notice.reason}`,
    code: "UPDATE_REQUIRED",
    retryable: false,
    details: {
      currentVersion: notice.currentVersion,
      ...(notice.latestKnownVersion
        ? { latestKnownVersion: notice.latestKnownVersion }
        : {}),
      updateCommand: notice.updateCommand,
      reason: notice.reason,
    },
  };
}
