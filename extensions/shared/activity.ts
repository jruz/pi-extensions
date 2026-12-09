import { randomUUID } from "node:crypto";
import { z } from "zod";

const identity = z.string().min(1);
const blocked = z
  .object({
    id: identity,
    kind: z.enum(["permission", "question", "auth"]),
    message: z.string().optional(),
    state: z.literal("blocked"),
  })
  .readonly();
const working = z
  .object({ id: identity, state: z.literal("working") })
  .readonly();
const activity = z.discriminatedUnion("state", [working, blocked]);
const outcome = z
  .object({
    message: z.string().optional(),
    state: z.enum(["done", "idle", "error"]),
  })
  .readonly();

export const activityUpdateSchema = z.discriminatedUnion("type", [
  z
    .object({
      activities: z.array(activity).readonly(),
      outcome: outcome.optional(),
      source: identity,
      type: z.literal("replace"),
    })
    .readonly(),
  z.object({ source: identity, type: z.literal("remove") }).readonly(),
]);

export type Activity = z.infer<typeof activity>;
export type ActivityOutcome = z.infer<typeof outcome>;
export type ActivityUpdate = z.infer<typeof activityUpdateSchema>;
export type ActivitySink = (update: ActivityUpdate) => void;
export type ActivityBus = Readonly<{
  emit: (channel: string, value: unknown) => void;
}>;

export const publishActivity =
  (bus: ActivityBus): ActivitySink =>
  (update) => {
    bus.emit("activity:update", update);
  };

export const createActivityPublisher = (publish: ActivitySink) => {
  const source = randomUUID();
  const lifecycle: { phase: "open" | "closed" } = { phase: "open" };
  return {
    close: () => {
      if (lifecycle.phase === "closed") return;
      lifecycle.phase = "closed";
      publish({ source, type: "remove" });
    },
    replace: (activities: readonly Activity[], outcome?: ActivityOutcome) => {
      if (lifecycle.phase === "closed") return;
      publish({ activities, outcome, source, type: "replace" });
    },
  };
};
