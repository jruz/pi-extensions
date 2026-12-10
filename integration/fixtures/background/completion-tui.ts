import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { z } from "zod";

const pendingSchema = z
  .object({ count: z.number().int().nonnegative() })
  .readonly();

export default function completionFixture(pi: ExtensionAPI) {
  const gates = new Map<string, string>();
  pi.on("session_shutdown", async () => {
    const removals = [...gates.values()].map((directory) =>
      rm(directory, { recursive: true }),
    );
    await Promise.all(removals);
    gates.clear();
  });
  const faux = fauxProvider({ models: [{ id: "probe" }], provider: "probe" });
  const start = fauxToolCall("background", {
    action: "start",
    command: "sleep 1; printf 'Padding sample\\n'",
    notify_on_exit: true,
  });
  faux.setResponses([
    fauxAssistantMessage(start),
    fauxAssistantMessage("Waiting for completion"),
    (ctx) => {
      const result = ctx.messages.find(
        (message) =>
          message.role === "toolResult" && message.toolCallId === start.id,
      );
      const content =
        result?.role === "toolResult" ? result.content[0] : undefined;
      const id =
        content?.type === "text"
          ? /Started background job (\S+)/u.exec(content.text)?.[1]
          : undefined;
      if (id === undefined) throw new Error("Missing background job ID");
      const status = fauxToolCall("background", { action: "status", id });
      return fauxAssistantMessage(status);
    },
    fauxAssistantMessage("Both cards rendered"),
  ]);
  pi.on("before_agent_start", async (event) => {
    if (
      event.messageType === "user" &&
      event.prompt === "Show busy batch notice"
    ) {
      const root = tmpdir();
      const prefix = join(root, "pi-busy-notice-");
      const directory = await mkdtemp(prefix);
      const hold = fauxToolCall("notice_hold", {});
      gates.set(hold.id, directory);
      const gate = join(directory, "closed");
      await writeFile(gate, "");
      const quotedGate = `'${gate.replaceAll("'", "'\\''")}'`;
      const wait = `while test -e ${quotedGate}; do sleep 0.01; done`;
      const start = fauxToolCall("background", {
        action: "start_batch",
        commands: [
          { command: `${wait}; printf 'finished normally\\n'` },
          { command: `${wait}; printf 'also finished\\n'` },
        ],
      });
      faux.setResponses([
        fauxAssistantMessage(start),
        fauxAssistantMessage(hold),
        (ctx) => {
          const notice = ctx.messages.some(
            (message) =>
              message.role === "user" &&
              typeof message.content !== "string" &&
              message.content.some(
                (part) =>
                  part.type === "text" &&
                  part.text.includes("Background batch "),
              ),
          );
          const completed = ctx.messages.some(
            (message) =>
              message.role === "toolResult" &&
              message.toolCallId === hold.id &&
              !message.isError &&
              message.content.some(
                (part) =>
                  part.type === "text" &&
                  part.text === "Hold tool completed normally",
              ),
          );
          if (!notice || !completed)
            throw new Error("Completion notice missed the active run");
          return fauxAssistantMessage(
            "Batch notice arrived during active run; hold tool completed normally",
          );
        },
      ]);
      return;
    }
    if (
      event.messageType !== "user" ||
      (event.prompt !== "Show batch cards" &&
        event.prompt !== "Show timing warnings")
    )
      return;
    const timing = event.prompt === "Show timing warnings";
    const batch = fauxToolCall("background", {
      action: "start_batch",
      commands: timing
        ? [
            {
              command:
                'sleep 0.5; socket="${TMUX%%,*}"; printf "timing-corruption%.0s" {1..4} > "${socket%/*}/exit.time"; echo output-preserved',
            },
            { command: "kill -KILL $$" },
          ]
        : [
            { command: "sleep 0.5; exit 0" },
            { command: "printf 'failure%s\\n' '-tail'; exit 7" },
          ],
    });
    faux.setResponses([
      fauxAssistantMessage(batch),
      fauxAssistantMessage("Waiting for batch"),
      (ctx) => {
        const result = ctx.messages.find(
          (message) =>
            message.role === "toolResult" && message.toolCallId === batch.id,
        );
        const content =
          result?.role === "toolResult" ? result.content[0] : undefined;
        const id =
          content?.type === "text"
            ? /Submitted background batch (\S+)/u.exec(content.text)?.[1]
            : undefined;
        if (id === undefined) throw new Error("Missing background batch ID");
        const status = fauxToolCall("background", { action: "status", id });
        return fauxAssistantMessage(status);
      },
      fauxAssistantMessage(
        timing ? "Timing warnings rendered" : "Batch report rendered",
      ),
    ]);
  });
  pi.registerTool({
    description: "Keep the current agent run active for a completion notice",
    execute: async (toolCallId) => {
      const directory = gates.get(toolCallId);
      if (directory === undefined) throw new Error("Missing busy notice gate");
      const completion = Promise.withResolvers<undefined>();
      const unsubscribe = pi.events.on("background:pending", (data) => {
        if (pendingSchema.parse(data).count === 0)
          completion.resolve(undefined);
      });
      try {
        const gate = join(directory, "closed");
        await rm(gate);
        await completion.promise;
      } finally {
        unsubscribe();
      }
      return {
        content: [{ text: "Hold tool completed normally", type: "text" }],
        details: undefined,
      };
    },
    label: "Notice hold",
    name: "notice_hold",
    parameters: Type.Object({}),
  });
  pi.registerProvider(faux.provider);
}
