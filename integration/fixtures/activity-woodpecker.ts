import {
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import activityStatus from "../../extensions/activity-status/index.ts";
import { registerWoodpecker } from "../../extensions/pi/woodpecker/channels.ts";

export default function fixture(pi: ExtensionAPI) {
  const server = { failed: false };
  const respond = (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
    );
    const data = url.pathname.includes("/lookup/") ? { id: 1 } : [];
    const response = server.failed
      ? new Response(null, { status: 401 })
      : Response.json(data);
    return Promise.resolve(response);
  };
  globalThis.fetch = Object.assign(respond, globalThis.fetch);
  activityStatus(pi);
  const tick = new EventTarget();
  registerWoodpecker((poll) => {
    tick.addEventListener("poll", poll, { once: true });
    return () => {
      tick.removeEventListener("poll", poll);
    };
  }, pi);
  const parent = fauxProvider({
    models: [{ id: "activity-ci" }],
    provider: "activity-ci",
  });
  const target = { branch: "main", repo: "owner/repo" };
  const sibling = { branch: "release", repo: "owner/repo" };
  const watches = [
    fauxToolCall("woodpecker_watch", target),
    fauxToolCall("woodpecker_watch", sibling),
  ];
  const duplicate = fauxToolCall("woodpecker_watch", target);
  const stopFirst = fauxToolCall("woodpecker_unwatch", target);
  const stopLast = fauxToolCall("woodpecker_unwatch", sibling);
  parent.setResponses([
    fauxAssistantMessage(watches),
    fauxAssistantMessage("Watching both targets"),
    fauxAssistantMessage(duplicate),
    fauxAssistantMessage("Duplicate watch checked"),
    fauxAssistantMessage(stopFirst),
    fauxAssistantMessage("First watch stopped"),
    fauxAssistantMessage(stopLast),
    fauxAssistantMessage("All watches stopped"),
  ]);
  pi.registerProvider(parent.provider);
  pi.registerCommand("fail-ci", {
    description: "Fail the next CI poll",
    handler: () => {
      server.failed = true;
      parent.setResponses([fauxAssistantMessage("CI monitoring stopped")]);
      tick.dispatchEvent(new Event("poll"));
      return Promise.resolve();
    },
  });
}
