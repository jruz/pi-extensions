import { fauxProvider } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import activityStatus from "../../extensions/activity-status/index.ts";
import {
  createActivityPublisher,
  publishActivity,
} from "../../extensions/shared/activity.ts";

export default function fixture(pi: ExtensionAPI) {
  const publish = publishActivity(pi.events);
  const owner: { activity?: ReturnType<typeof createActivityPublisher> } = {};
  pi.on("session_start", () => {
    owner.activity = createActivityPublisher(publish);
    owner.activity.replace([{ id: "startup-job", state: "working" }], {
      state: "done",
    });
  });
  pi.on("session_shutdown", () => {
    owner.activity?.close();
  });
  pi.registerCommand("finish-startup", {
    description: "Release the startup activity",
    handler: () => {
      owner.activity?.close();
      return Promise.resolve();
    },
  });
  activityStatus(pi);
  const provider = fauxProvider({
    models: [{ id: "activity-startup" }],
    provider: "activity-startup",
  });
  pi.registerProvider(provider.provider);
}
