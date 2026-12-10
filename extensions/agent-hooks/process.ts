import { spawnWithDiagnostics, type Subprocess } from "../../lib/subprocess.ts";
import type { HookResult } from "./hook.types.ts";

const HOOK_TIMEOUT_MS = 5 * 60 * 1000;
const DIAGNOSTIC_TAIL_LENGTH = 4096;
const tailOf = (text: string): string => text.slice(-DIAGNOSTIC_TAIL_LENGTH);

export const runHook = async (
  path: string,
  args: readonly string[],
  input?: string,
): Promise<HookResult> => {
  let diagnostics = "";
  const recordDiagnostic = (chunk: Buffer): void => {
    diagnostics = tailOf(diagnostics + chunk.toString("utf8"));
  };
  let child: Subprocess;
  try {
    child = spawnWithDiagnostics(path, args, recordDiagnostic);
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    return { failure: { kind: "start", message }, status: "failure" };
  }

  const chunks: Buffer[] = [];
  child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
  child.stdin.on("error", (error: Error) => {
    const diagnostic = Buffer.from(`hook stdin: ${error.message}\n`);
    recordDiagnostic(diagnostic);
  });

  const result = await new Promise<HookResult>((resolve) => {
    let settled = false;
    const finish = (result: HookResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      resolve(result);
    };
    const timeout = setTimeout(() => {
      child.kill();
      finish({
        failure: { diagnostics, kind: "timeout", message: "hook timed out" },
        status: "failure",
      });
    }, HOOK_TIMEOUT_MS);
    child.once("error", (error) => {
      const message = error instanceof Error ? error.message : "unknown error";
      finish({ failure: { kind: "start", message }, status: "failure" });
    });
    child.once("close", (exitCode) => {
      if (exitCode === 0) {
        finish({
          output: Buffer.concat(chunks).toString("utf8").trim(),
          status: "success",
        });
        return;
      }
      const failure =
        exitCode === null
          ? {
              diagnostics,
              kind: "exit" as const,
              message: "hook closed without an exit status",
            }
          : {
              diagnostics,
              exitCode,
              kind: "exit" as const,
              message: "hook exited unsuccessfully",
            };
      finish({ failure, status: "failure" });
    });
    if (input !== undefined) child.stdin.write(input);
    child.stdin.end();
  });
  return result;
};
