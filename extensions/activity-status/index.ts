import { registerActivityReporter } from "../pi/activity-status/channels.ts";
import { createActivityRegistry } from "./model.ts";

export default function activityStatus(
  pi: Parameters<typeof registerActivityReporter>[0],
) {
  const registry = createActivityRegistry();
  registerActivityReporter(pi, registry);
}
