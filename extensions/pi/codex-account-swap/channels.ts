import { resolve } from "node:path";
import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  accountCompletions,
  requestedSelection,
  type SelectionErrorCode,
  type SelectionFailure,
} from "../../codex-account-swap/selection.ts";
import {
  readAccountStatus,
  swapCredentials,
} from "../../codex-account-swap/storage.ts";
import { logError } from "../../shared/log.ts";

const selectionMessages: Readonly<Record<SelectionErrorCode, string>> = {
  "session-busy": "account swap: stop the current run first",
  "unknown-account": "account swap: unknown account",
};

const selectionMessage = (failure: SelectionFailure): string => {
  const message = selectionMessages[failure.code];
  return failure.code === "unknown-account"
    ? `${message} ${failure.selection}`
    : message;
};

export default function (pi: ExtensionAPI): void {
  const directory = getAgentDir();
  const authPath = resolve(directory, "auth.json");
  let accountNames: readonly string[] = [];
  const refreshAccount = async (ctx: ExtensionContext): Promise<void> => {
    try {
      const status = await readAccountStatus(authPath);
      accountNames = status === undefined ? [] : status.names;
      ctx.ui.setStatus("codex-account-swap", status?.active);
    } catch (error) {
      accountNames = [];
      ctx.ui.setStatus("codex-account-swap", "err");
      await logError("codex-account-swap", error, {
        cwd: ctx.cwd,
        operation: "read",
      });
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    await refreshAccount(ctx);
  });
  pi.on("before_agent_start", async (_event, ctx) => {
    await refreshAccount(ctx);
  });

  pi.registerCommand("codex-account-swap", {
    description: "Swap Codex credentials between the two configured accounts",
    getArgumentCompletions: (prefix) =>
      accountCompletions(accountNames, prefix),
    handler: async (args, ctx) => {
      try {
        const idle = ctx.isIdle();
        const selection = requestedSelection(args, idle);
        const result = selection.success
          ? await swapCredentials(authPath, selection.data)
          : selection;
        if (!result.success) throw new Error(selectionMessage(result.error));
        const { previous, selected: account } = result.data;
        ctx.ui.setStatus("codex-account-swap", account);
        pi.events.emit("codex-account-swap:changed", { account });
        ctx.ui.notify(
          `Codex account swapped: ${previous} -> ${account}`,
          "warning",
        );
        const hasConversation = ctx.sessionManager
          .getBranch()
          .some(
            (entry) =>
              entry.type === "message" && entry.message.role === "user",
          );
        if (!hasConversation) return;
        pi.sendUserMessage("continue");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(message, "error");
        await logError("codex-account-swap", error, {
          cwd: ctx.cwd,
          operation: "swap",
        });
      }
    },
  });
}
