import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { registerCardTool } from "../shared/tool-card.ts";
import { createClient } from "../../woodpecker/client.ts";
import {
  createWatchEffects,
  createWatchNotices,
  reportError,
} from "./effects.ts";
import type { SchedulePoll } from "../../woodpecker/watch.types.ts";
import { createWatches } from "../../woodpecker/watches.ts";
import {
  unwatchResult,
  watchCall,
  watchList,
  watchResult,
} from "../../woodpecker/presentation.ts";

const branchParameter = Type.String({
  description:
    "Exact Woodpecker branch field. Use either branch or commit, not both.",
  minLength: 1,
});
const commitParameter = Type.String({
  description:
    "Full commit SHA to watch across push and tag pipelines. Use either commit or branch, not both.",
  pattern: "^[a-f0-9]{40}$",
});
const watchParameters = Type.Object({
  branch: Type.Optional(branchParameter),
  commit: Type.Optional(commitParameter),
  repo: Type.String({ minLength: 1 }),
});

const resultText = (response: {
  readonly content: readonly {
    readonly type: string;
    readonly text?: string;
  }[];
}) =>
  response.content
    .flatMap((part) =>
      part.type === "text" && part.text !== undefined ? [part.text] : [],
    )
    .join("\n");

export const registerWoodpecker = (
  schedulePoll: SchedulePoll,
  pi: ExtensionAPI,
) => {
  const { notify, monitoringStopped } = createWatchNotices(pi);
  const watches = createWatches({
    createClient: () => createClient(reportError),
    monitoringStopped,
    report: reportError,
    schedulePoll,
  });
  registerCardTool(
    pi,
    {
      description:
        "Subscribe this session to Woodpecker CI status changes for a repository and either an exact branch or full commit SHA. Prefer commit after pushing to capture both push and later tag-release pipelines. Branch mode does not match tags. Polls every five seconds over the latest 20 pipelines. Existing pipelines are a baseline, not replayed as alerts. Push success does not imply release success. Subscriptions end on session close or reload.",
      async execute(_id, { repo, branch, commit }, signal, _onUpdate, ctx) {
        const effects = createWatchEffects(pi, ctx, notify);
        return watches.watch({ branch, commit, repo }, signal, effects);
      },
      label: "Watch CI",
      name: "woodpecker_watch",
      parameters: watchParameters,
    },
    {
      call: watchCall,
      result: (response, { expanded, isPartial }, { args, isError }) => {
        const text = resultText(response);
        return watchResult(response.details, text, {
          args,
          expanded,
          isError,
          isPartial,
        });
      },
    },
  );

  registerCardTool(
    pi,
    {
      description:
        "Stop this session's Woodpecker subscription for a repository and the same branch or commit used to subscribe.",
      execute(_id, { repo, branch, commit }) {
        const response = watches.unwatch({ branch, commit, repo });
        return Promise.resolve(response);
      },
      label: "Unwatch CI",
      name: "woodpecker_unwatch",
      parameters: watchParameters,
    },
    {
      call: (args) =>
        unwatchResult(undefined, "", {
          args,
          expanded: false,
          isError: false,
          isPartial: true,
        }),
      result: (response, { expanded, isPartial }, { args, isError }) => {
        const text = resultText(response);
        return unwatchResult(response.details, text, {
          args,
          expanded,
          isError,
          isPartial,
        });
      },
    },
  );

  registerCardTool(
    pi,
    {
      description:
        "List this session's active CI subscriptions and their most recently polled pipeline statuses.",
      execute() {
        const response = watches.status();
        return Promise.resolve(response);
      },
      label: "CI subscriptions",
      name: "woodpecker_status",
      parameters: Type.Object({}),
    },
    {
      call: (args) =>
        watchList(undefined, "", {
          args,
          expanded: false,
          isError: false,
          isPartial: true,
        }),
      result: (response, { expanded, isPartial }, { args, isError }) => {
        const text = resultText(response);
        return watchList(response.details, text, {
          args,
          expanded,
          isError,
          isPartial,
        });
      },
    },
  );

  pi.on("session_shutdown", () => {
    watches.close();
  });
};
