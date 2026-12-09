import { expect, it } from "vitest";
import { ZodError } from "zod";
import { createActivityRegistry } from "../activity-status/model.ts";
import { createActivityForwarder } from "./activity-forwarder.ts";
import {
  activityUpdateSchema,
  createActivityPublisher,
  publishActivity,
  type ActivityUpdate,
} from "./activity.ts";

it("validates bus publications without accepting malformed activities", () => {
  const records: ActivityUpdate[] = [];
  const publish = publishActivity({
    emit: (channel, value) => {
      expect(channel).toBe("activity:update");
      const update = activityUpdateSchema.parse(value);
      records.push(update);
    },
  });
  const first = createActivityPublisher(publish);
  const second = createActivityPublisher(publish);
  first.replace([{ id: "turn", state: "working" }]);
  second.replace([{ id: "turn", state: "working" }]);
  expect(records[0]?.source).not.toBe(records[1]?.source);
  expect(() =>
    activityUpdateSchema.parse({
      activities: [{ id: "tool", state: "finished" }],
      source: "agent",
      type: "replace",
    }),
  ).toThrow(ZodError);
});

it("removes an owned publisher once and ignores late updates after closure", () => {
  const records: ActivityUpdate[] = [];
  const publisher = createActivityPublisher((update) => records.push(update));
  publisher.replace([{ id: "job", state: "working" }]);
  publisher.close();
  publisher.close();
  publisher.replace([{ id: "stale-job", state: "working" }]);
  expect(records).toHaveLength(2);
  const last = records.at(-1);
  expect(last).toEqual({
    source: records[0]?.source,
    type: "remove",
  });
});

it("closes every forwarded child source without clearing an unrelated main activity", () => {
  const registry = createActivityRegistry();
  const main = createActivityPublisher(registry.send);
  main.replace([{ id: "main", state: "working" }], { state: "done" });
  const child = createActivityForwarder(registry.send);
  child.send({
    activities: [{ id: "tool", state: "working" }],
    source: "child-tool",
    type: "replace",
  });
  child.send({
    activities: [{ id: "job", state: "working" }],
    source: "child-background",
    type: "replace",
  });
  child.send({ source: "child-tool", type: "remove" });
  child.close();
  child.close();
  const working = registry.status();
  expect(working).toEqual({ state: "working" });
  main.replace([]);
  const done = registry.status();
  expect(done).toEqual({ state: "done" });
  child.send({
    activities: [{ id: "late-job", state: "working" }],
    source: "child-background",
    type: "replace",
  });
  const afterLate = registry.status();
  expect(afterLate).toEqual({ state: "done" });
});
