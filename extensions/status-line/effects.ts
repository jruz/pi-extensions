import { appendFile, mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { PI_LOG_DIRECTORY } from "../shared/log-path.ts";
import { parsePlanProgress } from "./values.ts";
import type { PlanState } from "./footer.types.ts";

const STATUS_LINE_LOG_PATH = resolve(PI_LOG_DIRECTORY, "pi-status-line.log");

export const logStatusError = async (
  module: string,
  operation: string,
  error: unknown,
): Promise<void> => {
  const message = error instanceof Error ? error.message : "unknown error";
  const line = `timestamp=${new Date().toISOString()} module=${module} operation=${operation} error=${JSON.stringify(message)}\n`;
  await mkdir(PI_LOG_DIRECTORY, { recursive: true });
  await appendFile(STATUS_LINE_LOG_PATH, line);
};

export const warnLoggingFailure = (loggingError: unknown): void => {
  const message =
    loggingError instanceof Error ? loggingError.message : "unknown error";
  process.emitWarning(
    `statusline error logging failed: ${message}`,
    "StatuslineError",
  );
};

export const reportStatusError = (
  module: string,
  operation: string,
  error: unknown,
): Promise<void> =>
  logStatusError(module, operation, error).catch(warnLoggingFailure);

export const reportPlanReadError = (error: unknown): Promise<void> =>
  reportStatusError("plan", "read", error);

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
