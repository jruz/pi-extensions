import { appendFile, mkdir, readFile } from "node:fs/promises";
import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  logStatusError,
  reportStatusError,
} from "../pi/status-line/effects.ts";

vi.mock("node:fs/promises", () => ({
  appendFile: vi.fn<typeof appendFile>().mockResolvedValue(undefined),
  mkdir: vi.fn<typeof mkdir>().mockResolvedValue(undefined),
  readFile: vi.fn<typeof readFile>(),
}));

vi.mock("../shared/log-path.ts", () => ({
  PI_LOG_DIRECTORY: "/synthetic/pi/log",
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const logOperations: readonly ("mkdir" | "appendFile")[] = [
  "mkdir",
  "appendFile",
];

test.each(logOperations)(
  "preserves the original diagnostic when %s fails",
  async (operation) => {
    const failure = new Error("synthetic logging failure");
    vi.mocked(operation === "mkdir" ? mkdir : appendFile).mockRejectedValueOnce(
      failure,
    );
    const reportWarning = vi.fn<(message: string) => void>();
    await reportStatusError(
      reportWarning,
      "plan",
      "read",
      "original plan diagnostic",
    );
    expect(reportWarning).toHaveBeenCalledExactlyOnceWith(
      'statusline error logging failed: synthetic logging failure; diagnostic: module=plan operation=read error="original plan diagnostic"',
    );
  },
);

describe.each([
  { name: "logStatusError", report: logStatusError },
  {
    name: "reportStatusError",
    report: (module: string, operation: string, error: unknown) => {
      const reportWarning = vi.fn<(message: string) => void>();
      return reportStatusError(reportWarning, module, operation, error);
    },
  },
])("$name", ({ report }) => {
  test.each([
    {
      error: "EACCES: permission denied reading PLAN.md",
      message: "EACCES: permission denied reading PLAN.md",
      name: "string diagnostics",
    },
    {
      error: new Error("EIO: synthetic read failure"),
      message: "EIO: synthetic read failure",
      name: "Error diagnostics",
    },
    { error: undefined, message: "unknown error", name: "unknown failures" },
  ])("preserves $name", async ({ error, message }) => {
    await report("plan", "read", error);

    expect(mkdir).toHaveBeenCalledWith("/synthetic/pi/log", {
      recursive: true,
    });
    const expectedDiagnostic = ` module=plan operation=read error=${JSON.stringify(message)}\n`;
    const expectedLine: unknown = expect.stringContaining(expectedDiagnostic);
    expect(appendFile).toHaveBeenCalledExactlyOnceWith(
      "/synthetic/pi/log/pi-status-line.log",
      expectedLine,
    );
  });
});
