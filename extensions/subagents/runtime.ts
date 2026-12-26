import type { SubagentRole } from "./config.ts";
import {
  currentOutcome,
  feedbackReply,
  initialModel,
  runningTurn,
  update,
} from "./runtime-model.ts";
import type { Effect, Msg } from "./runtime-model.types.ts";
import type {
  Outcome,
  Reply,
  Resources,
  Running,
  SubagentRuntime,
  SubagentStatus,
  SubagentId,
} from "./runtime.types.ts";
import type { OpenResult, Subagent, SubagentTurn } from "./subagent.types.ts";

export type { SubagentRuntime } from "./runtime.types.ts";

export const createSubagentRuntime = (
  open: (role: SubagentRole, cwd: string) => Promise<OpenResult>,
  notify: (outcome: Outcome) => void,
  report: (error: unknown) => void,
  onActiveChange?: (count: number) => void,
): SubagentRuntime => {
  const resources: Resources = {
    cleanups: new Map<SubagentId, Promise<boolean>>(),
    subagents: new Map<SubagentId, Subagent>(),
  };
  const state = { model: initialModel(), resources };
  const subagentFor = (id: SubagentId): Subagent => {
    const subagent = state.resources.subagents.get(id);
    if (subagent === undefined) throw new Error("Subagent missing");
    return subagent;
  };
  const dispose = (id: SubagentId): Promise<boolean> => {
    const owned = state.resources.cleanups.get(id);
    if (owned !== undefined) return owned;
    const subagent = subagentFor(id);
    const cleanup = Promise.resolve().then(async () => {
      await subagent.close();
      return true;
    });
    state.resources = {
      cleanups: new Map([...state.resources.cleanups, [id, cleanup]]),
      subagents: new Map(
        [...state.resources.subagents].filter(([key]) => key !== id),
      ),
    };
    return cleanup;
  };
  const currentTurn = (status: Running) =>
    runningTurn(state.model, status.id)?.revision === status.revision;
  const settle = (status: Running, subagent: Subagent, turn: SubagentTurn) => {
    if (!currentTurn(status)) return;
    dispatch({
      context: subagent.context?.(),
      id: status.id,
      revision: status.revision,
      transcript: subagent.transcript,
      turn,
      type: "settled",
    });
  };
  const prompt = (status: Running, message: string) => {
    if (!currentTurn(status)) return;
    const subagent = subagentFor(status.id);
    Promise.resolve()
      .then(() => {
        if (!currentTurn(status)) return;
        return subagent.prompt(message).then(
          (turn) => {
            settle(status, subagent, turn);
          },
          (error: unknown) => {
            settle(status, subagent, { error: String(error), replies: [] });
          },
        );
      })
      .catch(report);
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
        if (currentOutcome(state.model, effect.outcome)) notify(effect.outcome);
        return;
      case "prompt":
        prompt(effect.status, effect.message);
        return;
      case "steer":
        return subagentFor(effect.id)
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
      const context = subagentFor(slot.status.id).context?.();
      return context === undefined ? slot.status : { ...slot.status, context };
    });

  return {
    close: async (id) => {
      const transition = dispatch({ id, type: "close" });
      await Promise.all(transition.pending);
      return transition.closed === true;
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
    conversation: (sessionId) => {
      const subagent = [...state.resources.subagents.values()].find(
        (agent) => agent.sessionId === sessionId,
      );
      return subagent?.conversation();
    },
    roster: () =>
      state.model.slots.flatMap(({ status }) => {
        if (status.state === "opening") return [];
        const { cwd, id, role, sessionId, state } = status;
        return [{ cwd, id, role, sessionId, state }];
      }),
    start: async (assignment, role, directory) => {
      const cwd = directory === undefined ? "." : directory;
      const opening = dispatch({ cwd, role, type: "start" });
      const id = opening.model.sequence;
      const opened = await open(role, cwd).catch((error: unknown) => {
        dispatch({ id, type: "open-failed" });
        throw error;
      });
      if (!opened.success) {
        dispatch({ id, type: "open-failed" });
        return opened;
      }
      state.resources = {
        ...state.resources,
        subagents: new Map([...state.resources.subagents, [id, opened.data]]),
      };
      const transition = dispatch({
        assignment,
        id,
        sessionId: opened.data.sessionId,
        transcript: opened.data.transcript,
        type: "opened",
      });
      await Promise.all(transition.pending);
      return replyFor(transition.reply);
    },
    status,
    steer: async (id, feedback) => {
      const running = runningTurn(state.model, id);
      const transition = dispatch({
        id,
        message: feedback,
        streaming: running !== undefined && subagentFor(id).isStreaming(),
        type: "feedback",
      });
      const results = await Promise.all(transition.pending);
      const reply = replyFor(transition.reply);
      const accepted = !results.includes(false);
      return feedbackReply(reply, accepted);
    },
  };
};
