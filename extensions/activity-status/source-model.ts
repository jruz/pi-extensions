import type { Activity, ActivityOutcome } from "../shared/activity.ts";
import type {
  SourceEvent,
  SourceModel,
  SourceTransition,
} from "./source.types.ts";

export const init = (): SourceModel => ({
  activities: [],
  outcome: { state: "idle" },
  sequence: 0,
});

const failure = (message: string | undefined): ActivityOutcome => ({
  message: message?.split(/\r?\n/, 1)[0]?.trim(),
  state: "error",
});

const start = (model: SourceModel, activity: Activity): SourceTransition => {
  const activities = model.activities.some((item) => item.id === activity.id)
    ? model.activities.map((item) =>
        item.id === activity.id ? activity : item,
      )
    : [...model.activities, activity];
  return { model: { ...model, activities }, publications: [undefined] };
};

const finish = (
  model: SourceModel,
  id: string,
  outcome?: ActivityOutcome,
): SourceTransition => {
  const activities = model.activities.filter((item) => item.id !== id);
  return { model: { ...model, activities }, publications: [outcome] };
};

export const update = (
  model: SourceModel,
  event: SourceEvent,
): SourceTransition => {
  switch (event.type) {
    case "runRequested":
    case "runStarted": {
      if (
        event.type === "runStarted" &&
        model.activities.some((item) => item.id === "run")
      )
        return { model, publications: [] };
      const outcome: ActivityOutcome = { state: "done" };
      const run = start({ ...model, outcome }, { id: "run", state: "working" });
      return { model: run.model, publications: [...run.publications, outcome] };
    }
    case "assistantFinished": {
      const outcome: ActivityOutcome = event.failed
        ? failure(event.error)
        : { state: "done" };
      return { model: { ...model, outcome }, publications: [] };
    }
    case "runSettled":
      return finish(
        model,
        "run",
        event.aborted ? { state: "idle" } : model.outcome,
      );
    case "toolStarted":
      return start(model, { id: `tool:${event.id}`, state: "working" });
    case "toolFinished":
      return finish(model, `tool:${event.id}`);
    case "compactionStarted":
      return start(model, { id: "compaction", state: "working" });
    case "compactionFinished":
      return finish(
        model,
        "compaction",
        event.manual ? { state: "done" } : undefined,
      );
    case "compactionFailed": {
      const outcome: ActivityOutcome = event.aborted
        ? { state: "idle" }
        : failure(event.error);
      return finish({ ...model, outcome }, "compaction", outcome);
    }
    case "promptOpened": {
      const sequence = model.sequence + 1;
      return start(
        { ...model, sequence },
        {
          id: `prompt:${event.kind}:${sequence}`,
          kind: event.kind === "confirm" ? "permission" : "question",
          message: event.title,
          state: "blocked",
        },
      );
    }
    case "promptClosed": {
      const prompt = model.activities.findLast(
        (item) =>
          item.id.startsWith(`prompt:${event.kind}:`) &&
          item.state === "blocked" &&
          item.message === event.title,
      );
      return prompt === undefined
        ? { model, publications: [] }
        : finish(model, prompt.id);
    }
  }
};
