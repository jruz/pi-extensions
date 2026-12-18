import * as core from "../../gleam/build/dev/javascript/activity/activity.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type {
  Activity,
  ActivityOutcome,
} from "../../extensions/shared/activity.ts";
import type {
  SourceEvent,
  SourceModel,
  SourceTransition,
} from "../../extensions/activity-status/source.types.ts";

const boundary = core.Boundary$Boundary<
  Activity,
  string | undefined,
  ActivityOutcome
>(
  { state: "idle" },
  { state: "done" },
  (message) => ({
    message: message?.split(/\r?\n/, 1)[0]?.trim(),
    state: "error",
  }),
  (id) => ({ id, state: "working" }),
  (id, permission, message) => ({
    id,
    kind: permission ? "permission" : "question",
    message,
    state: "blocked",
  }),
);

const encode = (event: SourceEvent): core.Event$<string | undefined> => {
  switch (event.type) {
    case "runRequested":
      return core.Event$RunRequested();
    case "runStarted":
      return core.Event$RunStarted();
    case "assistantFinished":
      return core.Event$AssistantFinished(event.failed, event.error);
    case "runSettled":
      return core.Event$RunSettled(event.aborted);
    case "toolStarted":
      return core.Event$ToolStarted(event.id);
    case "toolFinished":
      return core.Event$ToolFinished(event.id);
    case "compactionStarted":
      return core.Event$CompactionStarted();
    case "compactionFinished":
      return core.Event$CompactionFinished(event.manual);
    case "compactionFailed":
      return core.Event$CompactionFailed(event.aborted, event.error);
    case "promptOpened":
      return core.Event$PromptOpened(event.kind, event.title);
    case "promptClosed":
      return core.Event$PromptClosed(event.kind, event.title);
  }
};

const encodeActivity = (
  activity: Activity,
): core.Activity$<Activity, string | undefined> =>
  activity.state === "working"
    ? core.Activity$Working(activity.id, activity)
    : core.Activity$Blocked(activity.id, activity, activity.message);

const decode = (model: ReturnType<typeof encodeModel>): SourceModel => ({
  activities: [...core.Model$Model$activities(model)].map(core.Activity$value),
  outcome: core.Model$Model$outcome(model),
  sequence: core.Model$Model$sequence(model),
});

const encodeModel = (model: SourceModel) => {
  const values = model.activities.map(encodeActivity);
  const activities = toList(values);
  return core.Model$Model(activities, model.outcome, model.sequence);
};

export const init = (): SourceModel => {
  const model = core.init(boundary);
  return decode(model);
};

export const update = (
  model: SourceModel,
  event: SourceEvent,
): SourceTransition => {
  const current = encodeModel(model);
  const input = encode(event);
  const transition = core.update(current, input, boundary);
  const next = core.Transition$Transition$model(transition);
  const publications = core.Transition$Transition$publications(transition);
  return {
    model: decode(next),
    publications: [...publications].map((publication) =>
      core.Publication$isPublish(publication)
        ? core.Publication$Publish$0(publication)
        : undefined,
    ),
  };
};
