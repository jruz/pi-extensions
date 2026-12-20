import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  activityUpdateSchema,
  publishActivity,
} from "../../shared/activity.ts";
import type { createActivityRegistry } from "../../activity-status/model.ts";
import { bindTerminal } from "./rendering.ts";
import { registerActivitySource } from "./source.ts";
import type { ActivityBinding } from "../../activity-status/index.types.ts";

export const registerActivityReporter = (
  pi: ExtensionAPI,
  registry: ReturnType<typeof createActivityRegistry>,
) => {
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
};
