import type { SubagentRole } from "./config.ts";
import { initialModel, update } from "./runtime-model.ts";
import type { Effect, Msg } from "./runtime-model.types.ts";
import type {
  Outcome,
  Reply,
  Resources,
  Running,
  SubagentRuntime,
  SubagentStatus,
  WorkerId,
} from "./runtime.types.ts";
import type { OpenResult, Worker, WorkerTurn } from "./worker.ts";

export type {
  RuntimeError,
  SubagentRuntime,
  SubagentStatus,
} from "./runtime.types.ts";

export const createSubagentRuntime = (
  open: (role: SubagentRole) => Promise<OpenResult>,
  notify: (outcome: Outcome) => void,
  onActiveChange?: (count: number) => void,
): SubagentRuntime => {
  const resources: Resources = {
    cleanups: new Map<WorkerId, Promise<boolean>>(),
    workers: new Map<WorkerId, Worker>(),
  };
  const state = { model: initialModel(), resources };
  const workerFor = (id: WorkerId): Worker => {
    const worker = state.resources.workers.get(id);
    if (worker === undefined) throw new Error("Subagent worker missing");
    return worker;
  };
  const dispose = (id: WorkerId): Promise<boolean> => {
    const owned = state.resources.cleanups.get(id);
    if (owned !== undefined) return owned;
    const worker = workerFor(id);
    const cleanup = Promise.resolve().then(async () => {
      await worker.close();
      return true;
    });
    state.resources = {
      cleanups: new Map([...state.resources.cleanups, [id, cleanup]]),
      workers: new Map(
        [...state.resources.workers].filter(([key]) => key !== id),
      ),
    };
    return cleanup;
  };
  const currentTurn = (status: Running) =>
    state.model.slots.some(
      (slot) =>
        slot.phase === "running" &&
        slot.status.id === status.id &&
        slot.status.revision === status.revision,
    );
  const settle = (status: Running, worker: Worker, turn: WorkerTurn) => {
    if (!currentTurn(status)) return;
    dispatch({
      context: worker.context?.(),
      id: status.id,
      revision: status.revision,
      transcript: worker.transcript,
      turn,
      type: "settled",
    });
  };
  const prompt = (status: Running, message: string) => {
    if (!currentTurn(status)) return;
    const worker = workerFor(status.id);
    Promise.resolve()
      .then(() => {
        if (!currentTurn(status)) return;
        return worker.prompt(message).then(
          (turn) => {
            settle(status, worker, turn);
          },
          (error: unknown) => {
            settle(status, worker, { error: String(error), replies: [] });
          },
        );
      })
      .catch((error: unknown) => {
        process.emitWarning(`Subagent notification failed: ${String(error)}`);
      });
  };
  const execute = (
    effect: Effect,
  ): Promise<boolean | undefined> | undefined => {
    switch (effect.type) {
      case "dispose":
        return dispose(effect.id);
      case "publish":
        onActiveChange?.(effect.count);
        return;
      case "notify":
        if (
          state.model.slots.some(
            (slot) =>
              slot.phase === "settled" && slot.status === effect.outcome,
          )
        )
          notify(effect.outcome);
        return;
      case "prompt":
        prompt(effect.status, effect.message);
        return;
      case "steer":
        return workerFor(effect.id)
          .steer(effect.message)
          .then((result) => (result === false ? false : undefined));
    }
  };
  const dispatch = (msg: Msg) => {
    const transition = update(state.model, msg);
    state.model = transition.model;
    const pending = transition.effects.flatMap((effect) => {
      const task = execute(effect);
      return task === undefined ? [] : [task];
    });
    return { ...transition, pending };
  };
  const replyFor = (reply: Reply | undefined): Reply => {
    if (reply === undefined) throw new Error("Subagent reply missing");
    return reply;
  };
  const status = (): readonly SubagentStatus[] =>
    state.model.slots.map((slot) => {
      if (slot.phase !== "running") return slot.status;
      const context = workerFor(slot.status.id).context?.();
      return context === undefined ? slot.status : { ...slot.status, context };
    });

  return {
    close: async (id) => {
      const present = state.model.slots.some((slot) => slot.status.id === id);
      const transition = dispatch({ id, type: "close" });
      await Promise.all(transition.pending);
      return present;
    },
    closeAll: async () => {
      state.model.slots.forEach(({ status: slot }) => {
        dispatch({ id: slot.id, type: "close" });
      });
      const closing = [...state.resources.cleanups];
      const pending = closing.map(([, task]) => task);
      const closed = await Promise.allSettled(pending);
      const successful = closing.flatMap(([id], index) =>
        closed[index]?.status === "fulfilled" ? [id] : [],
      );
      state.resources = {
        ...state.resources,
        cleanups: new Map(
          [...state.resources.cleanups].filter(
            ([id]) => !successful.includes(id),
          ),
        ),
      };
      const failures = closed.flatMap((outcome): readonly unknown[] =>
        outcome.status === "rejected" ? [outcome.reason] : [],
      );
      if (failures.length > 0)
        throw new AggregateError(failures, "subagents: cleanup failed");
    },
    start: async (assignment, role) => {
      const opening = dispatch({ role, type: "start" });
      const id = opening.model.sequence;
      const opened = await open(role).catch((error: unknown) => {
        dispatch({ id, type: "open-failed" });
        throw error;
      });
      if (!opened.success) {
        dispatch({ id, type: "open-failed" });
        return opened;
      }
      state.resources = {
        ...state.resources,
        workers: new Map([...state.resources.workers, [id, opened.data]]),
      };
      const transition = dispatch({
        assignment,
        id,
        transcript: opened.data.transcript,
        type: "opened",
      });
      await Promise.all(transition.pending);
      return replyFor(transition.reply);
    },
    status,
    steer: async (id, feedback) => {
      const slot = state.model.slots.find((entry) => entry.status.id === id);
      const transition = dispatch({
        id,
        message: feedback,
        streaming: slot?.phase === "running" && workerFor(id).isStreaming(),
        type: "feedback",
      });
      const results = await Promise.all(transition.pending);
      if (results.includes(false))
        return { error: { code: "context-stopped" }, success: false };
      return replyFor(transition.reply);
    },
  };
};
