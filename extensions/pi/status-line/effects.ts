import { appendFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { PI_LOG_DIRECTORY } from "../../shared/log-path.ts";
import { parsePlanProgress } from "../../status-line/values.ts";
import type { PlanState } from "../../status-line/footer.types.ts";

const STATUS_LINE_LOG_PATH = resolve(PI_LOG_DIRECTORY, "pi-status-line.log");

const statusErrorMessage = (error: unknown): string => {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "unknown error";
};

export const logStatusError = async (
  module: string,
  operation: string,
  error: unknown,
): Promise<void> => {
  const message = statusErrorMessage(error);
  const line = `timestamp=${new Date().toISOString()} module=${module} operation=${operation} error=${JSON.stringify(message)}\n`;
  await mkdir(PI_LOG_DIRECTORY, { recursive: true });
  await appendFile(STATUS_LINE_LOG_PATH, line);
};

export const statusWarningReporter = (ctx: ExtensionContext) => {
  if (ctx.mode === "tui") {
    const ui = ctx.ui;
    const notify = ui.notify.bind(ui);
    return (message: string): void => {
      notify(message, "error");
    };
  }
  return (message: string): void => {
    process.emitWarning(message, "StatuslineError");
  };
};

export const statusLoggingFailureReporter =
  (
    reportWarning: (message: string) => void,
    module: string,
    operation: string,
    error: unknown,
  ) =>
  (loggingError: unknown): void => {
    const message = statusErrorMessage(error);
    reportWarning(
      `statusline error logging failed: ${statusErrorMessage(loggingError)}; diagnostic: module=${module} operation=${operation} error=${JSON.stringify(message)}`,
    );
  };

export const reportStatusError = (
  reportWarning: (message: string) => void,
  module: string,
  operation: string,
  error: unknown,
): Promise<void> => {
  const reportFailure = statusLoggingFailureReporter(
    reportWarning,
    module,
    operation,
    error,
  );
  return logStatusError(module, operation, error).catch(reportFailure);
};

export const readPlanProgress = async (cwd: string): Promise<PlanState> => {
  try {
    const planPath = resolve(cwd, "PLAN.md");
    const content = await readFile(planPath, "utf8");
    const progress = parsePlanProgress(content);
    return { status: "success", value: progress };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { status: "missing" };
    }
    const message = error instanceof Error ? error.message : "unknown error";
    return { message, status: "error" };
  }
};
