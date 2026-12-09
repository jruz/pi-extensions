import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Container, formatProgramStatus } from "@earendil-works/pi-tui";
import { z } from "zod";
import { activityUpdateSchema, publishActivity } from "../shared/activity.ts";
import { createActivityRegistry } from "./model.ts";
import { registerActivitySource } from "./source.ts";

import type { ActivityBinding } from "./index.types.ts";

const nativeReporting = z.literal("0", {
  error: "Activity status requires PI_PROGRAM_STATUS=0 before starting Pi",
});

const bindTerminal = (
  { mode, ui }: ExtensionContext,
  registry: ReturnType<typeof createActivityRegistry>,
): ActivityBinding | undefined => {
  if (mode !== "tui" || process.env["HC_TERMINAL_ID"] === undefined)
    return undefined;
  nativeReporting.parse(process.env["PI_PROGRAM_STATUS"]);
  const terminal: { write?: (value: string) => void } = {};
  const output: {
    pending: boolean;
    phase: "open" | "closed";
    previous?: string;
  } = {
    pending: false,
    phase: "open",
  };
  const report = () => {
    output.pending = false;
    if (output.phase === "closed") return;
    const status = registry.status();
    const message = "message" in status ? status.message : undefined;
    const record = formatProgramStatus({
      app: "pi",
      ...(status.state === "blocked" ? { kind: status.kind } : {}),
      ...(message === undefined ? {} : { message }),
      state: status.state,
    });
    if (record === output.previous) return;
    if (terminal.write === undefined)
      throw new Error("Activity status terminal unavailable");
    terminal.write(record);
    output.previous = record;
  };
  ui.setWidget(
    "activity-status",
    (tui) => {
      terminal.write = (value) => {
        tui.terminal.write(value);
      };
      return new Container();
    },
    { placement: "belowEditor" },
  );
  report();
  return {
    close: () => {
      output.phase = "closed";
      if (terminal.write === undefined)
        throw new Error("Activity status terminal unavailable");
      const record = formatProgramStatus({ app: "pi", state: "clear" });
      terminal.write(record);
      ui.setWidget("activity-status", undefined);
    },
    refresh: () => {
      if (output.pending) return;
      output.pending = true;
      queueMicrotask(report);
    },
  };
};

export default function activityStatus(pi: ExtensionAPI) {
  const registry = createActivityRegistry();
  const owner: { binding?: ActivityBinding } = {};
  const unsubscribe = pi.events.on("activity:update", (value) => {
    const update = activityUpdateSchema.parse(value);
    registry.send(update);
    owner.binding?.refresh();
  });
  pi.on("session_start", (_event, ctx) => {
    owner.binding?.close();
    const binding = bindTerminal(ctx, registry);
    if (binding === undefined) delete owner.binding;
    else owner.binding = binding;
  });
  pi.on("session_shutdown", () => {
    unsubscribe();
    owner.binding?.close();
    delete owner.binding;
  });
  const publish = publishActivity(pi.events);
  registerActivitySource(pi, publish);
}
