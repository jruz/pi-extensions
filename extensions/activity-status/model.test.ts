import { describe, expect, it } from "vitest";
import type { ActivityOutcome, ActivityUpdate } from "../shared/activity.ts";
import { createActivityRegistry } from "./model.ts";

const restingStates: readonly ActivityOutcome["state"][] = [
  "error",
  "done",
  "idle",
];

describe("createActivityRegistry", () => {
  it("starts idle and keeps overlapping sources independent", () => {
    const registry = createActivityRegistry();
    const initialStatus = registry.status();
    expect(initialStatus).toEqual({ state: "idle" });
    registry.send({
      activities: [{ id: "turn", state: "working" }],
      source: "agent",
      type: "replace",
    });
    registry.send({
      activities: [{ id: "job", state: "working" }],
      source: "background",
      type: "replace",
    });
    registry.send({
      activities: [],
      outcome: { state: "done" },
      source: "agent",
      type: "replace",
    });
    const overlappingStatus = registry.status();
    expect(overlappingStatus).toEqual({ state: "working" });
    registry.send({ source: "background", type: "remove" });
    const finishedStatus = registry.status();
    expect(finishedStatus).toEqual({ state: "done" });
  });

  it("replaces a source snapshot without losing sibling tools", () => {
    const registry = createActivityRegistry();
    registry.send({
      activities: [
        { id: "read", state: "working" },
        { id: "bash", state: "working" },
      ],
      source: "tools",
      type: "replace",
    });
    registry.send({
      activities: [{ id: "bash", state: "working" }],
      outcome: { message: "read failed", state: "error" },
      source: "tools",
      type: "replace",
    });
    const siblingStatus = registry.status();
    expect(siblingStatus).toEqual({ state: "working" });
    registry.send({ activities: [], source: "tools", type: "replace" });
    const restingStatus = registry.status();
    expect(restingStatus).toEqual({
      message: "read failed",
      state: "error",
    });
  });

  it("does not accumulate duplicate activities on repeated replace", () => {
    const registry = createActivityRegistry();
    const update: ActivityUpdate = {
      activities: [{ id: "job", state: "working" }],
      source: "background",
      type: "replace",
    };
    registry.send(update);
    registry.send(update);
    const repeatedStatus = registry.status();
    expect(repeatedStatus).toEqual({ state: "working" });
    registry.send({ activities: [], source: "background", type: "replace" });
    const clearedStatus = registry.status();
    expect(clearedStatus).toEqual({ state: "idle" });
  });

  it("removes only its own source and tolerates repeated or unknown removal", () => {
    const registry = createActivityRegistry();
    registry.send({
      activities: [{ id: "shared", state: "working" }],
      source: "agent",
      type: "replace",
    });
    registry.send({
      activities: [{ id: "shared", state: "working" }],
      source: "tools",
      type: "replace",
    });
    registry.send({ source: "agent", type: "remove" });
    registry.send({ source: "agent", type: "remove" });
    registry.send({ source: "unknown", type: "remove" });
    const remainingStatus = registry.status();
    expect(remainingStatus).toEqual({ state: "working" });
    registry.send({ source: "tools", type: "remove" });
    registry.send({ source: "tools", type: "remove" });
    const removedStatus = registry.status();
    expect(removedStatus).toEqual({ state: "idle" });
  });

  it("prioritizes blocked over working and resting outcomes", () => {
    const registry = createActivityRegistry();
    registry.send({
      activities: [{ id: "prompt", kind: "permission", state: "blocked" }],
      source: "permission",
      type: "replace",
    });
    registry.send({
      activities: [{ id: "job", state: "working" }],
      outcome: { message: "failed", state: "error" },
      source: "background",
      type: "replace",
    });
    const blockedStatus = registry.status();
    expect(blockedStatus).toEqual({ kind: "permission", state: "blocked" });
    registry.send({ source: "permission", type: "remove" });
    const workingStatus = registry.status();
    expect(workingStatus).toEqual({ state: "working" });
    registry.send({ source: "background", type: "remove" });
    const restingStatus = registry.status();
    expect(restingStatus).toEqual({ message: "failed", state: "error" });
  });

  it("selects the last blocked activity in the latest updated source", () => {
    const registry = createActivityRegistry();
    const permission: ActivityUpdate = {
      activities: [
        { id: "permission", kind: "permission", state: "blocked" },
        {
          id: "question",
          kind: "question",
          message: "Continue?",
          state: "blocked",
        },
        { id: "job", state: "working" },
      ],
      source: "prompts",
      type: "replace",
    };
    registry.send(permission);
    registry.send({
      activities: [
        { id: "auth", kind: "auth", message: "Sign in", state: "blocked" },
      ],
      source: "auth",
      type: "replace",
    });
    const authStatus = registry.status();
    expect(authStatus).toEqual({
      kind: "auth",
      message: "Sign in",
      state: "blocked",
    });
    registry.send(permission);
    registry.send(permission);
    const questionStatus = registry.status();
    expect(questionStatus).toEqual({
      kind: "question",
      message: "Continue?",
      state: "blocked",
    });
    registry.send({ activities: [], source: "prompts", type: "replace" });
    const remainingPromptStatus = registry.status();
    expect(remainingPromptStatus).toEqual({
      kind: "auth",
      message: "Sign in",
      state: "blocked",
    });
  });

  it.each(restingStates)(
    "preserves the latest explicit %s outcome after sources finish",
    (state) => {
      const registry = createActivityRegistry();
      registry.send({
        activities: [{ id: "job", state: "working" }],
        source: "background",
        type: "replace",
      });
      registry.send({
        activities: [],
        outcome: { state: "done" },
        source: "agent",
        type: "replace",
      });
      registry.send({
        activities: [],
        outcome: { message: "latest outcome", state },
        source: "tools",
        type: "replace",
      });
      const workingStatus = registry.status();
      expect(workingStatus).toEqual({ state: "working" });
      registry.send({ activities: [], source: "agent", type: "replace" });
      registry.send({ source: "tools", type: "remove" });
      registry.send({ source: "background", type: "remove" });
      const restingStatus = registry.status();
      expect(restingStatus).toEqual({ message: "latest outcome", state });
      registry.send({
        activities: [],
        outcome: { state },
        source: "agent",
        type: "replace",
      });
      const messageFreeStatus = registry.status();
      expect(messageFreeStatus).toEqual({ state });
    },
  );

  it("resets snapshots, blocked ordering, and the resting outcome", () => {
    const registry = createActivityRegistry();
    registry.send({
      activities: [{ id: "job", state: "working" }],
      outcome: { message: "failed", state: "error" },
      source: "background",
      type: "replace",
    });
    registry.send({
      activities: [{ id: "prompt", kind: "question", state: "blocked" }],
      source: "prompts",
      type: "replace",
    });
    registry.reset();
    const resetStatus = registry.status();
    expect(resetStatus).toEqual({ state: "idle" });
    registry.send({
      activities: [{ id: "new", state: "working" }],
      source: "agent",
      type: "replace",
    });
    const newActivityStatus = registry.status();
    expect(newActivityStatus).toEqual({ state: "working" });
    registry.send({ source: "agent", type: "remove" });
    const removedStatus = registry.status();
    expect(removedStatus).toEqual({ state: "idle" });
    registry.reset();
    const repeatedResetStatus = registry.status();
    expect(repeatedResetStatus).toEqual({ state: "idle" });
  });
});
