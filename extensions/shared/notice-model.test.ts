import { expect, it } from "vitest";
import {
  initialNoticeModel,
  pendingNotices,
  updateNotice,
} from "./notice-model.ts";
import type { Notice } from "./notice.types.ts";

const report = (revision: string, source: string): Notice => ({
  content: `${source}: ${revision}`,
  customType: "worker:notice",
  details: { revision },
  revision,
  source,
});

it("acknowledges exact revisions without consuming a newer failure", () => {
  const completed = report("completed", "worker");
  const failure = report("failed", "worker");
  const initialModel = initialNoticeModel();
  const first = updateNotice(initialModel, {
    idle: false,
    notice: completed,
    type: "publish",
  });
  const replacement = updateNotice(first.model, {
    idle: false,
    notice: failure,
    type: "publish",
  });
  expect(replacement.effects).toEqual([
    { notices: [completed], type: "archive" },
  ]);
  const acknowledged = updateNotice(replacement.model, {
    customType: completed.customType,
    identity: completed,
    type: "acknowledge",
  });
  const acknowledgedPending = pendingNotices(acknowledged.model);
  expect(acknowledgedPending).toEqual([failure]);
  expect(acknowledged.effects).toEqual([]);
  const replayed = updateNotice(acknowledged.model, {
    idle: false,
    notice: completed,
    type: "publish",
  });
  const replayedPending = pendingNotices(replayed.model);
  expect(replayedPending).toEqual([failure]);
  expect(replayed.effects).toEqual([]);
  const consumed = updateNotice(replayed.model, {
    customType: failure.customType,
    identity: failure,
    type: "acknowledge",
  });
  const consumedPending = pendingNotices(consumed.model);
  expect(consumedPending).toEqual([]);
  expect(consumed.effects).toEqual([{ notices: [failure], type: "archive" }]);
});

it("suppresses a late completion acknowledged before publication but accepts another revision", () => {
  const completed = report("completed", "worker");
  const initialModel = initialNoticeModel();
  const acknowledged = updateNotice(initialModel, {
    customType: completed.customType,
    identity: completed,
    type: "acknowledge",
  });
  const late = updateNotice(acknowledged.model, {
    idle: false,
    notice: completed,
    type: "publish",
  });
  const duplicate = updateNotice(late.model, {
    idle: false,
    notice: completed,
    type: "publish",
  });
  const duplicatePending = pendingNotices(duplicate.model);
  expect(duplicatePending).toEqual([]);
  expect([
    ...acknowledged.effects,
    ...late.effects,
    ...duplicate.effects,
  ]).toEqual([]);
  const failure = report("failed", "worker");
  const next = updateNotice(duplicate.model, {
    idle: false,
    notice: failure,
    type: "publish",
  });
  const nextPending = pendingNotices(next.model);
  expect(nextPending).toEqual([failure]);
});

it("collapses revisions and archives each superseded report once", () => {
  const first = report("1", "worker");
  const second = report("2", "worker");
  const third = report("3", "worker");
  const initialModel = initialNoticeModel();
  const initial = updateNotice(initialModel, {
    idle: false,
    notice: first,
    type: "publish",
  });
  const duplicate = updateNotice(initial.model, {
    idle: false,
    notice: first,
    type: "publish",
  });
  const replacement = updateNotice(duplicate.model, {
    idle: false,
    notice: second,
    type: "publish",
  });
  const latest = updateNotice(replacement.model, {
    idle: false,
    notice: third,
    type: "publish",
  });
  const oldFirst = updateNotice(latest.model, {
    idle: false,
    notice: first,
    type: "publish",
  });
  const oldSecond = updateNotice(oldFirst.model, {
    idle: false,
    notice: second,
    type: "publish",
  });
  const oldSecondPending = pendingNotices(oldSecond.model);
  expect(oldSecondPending).toEqual([third]);
  expect([
    ...initial.effects,
    ...duplicate.effects,
    ...replacement.effects,
    ...latest.effects,
    ...oldFirst.effects,
    ...oldSecond.effects,
  ]).toEqual([
    { notices: [first], type: "archive" },
    { notices: [second], type: "archive" },
  ]);
});

it("scopes acknowledgement and repeated invalidation by channel and source", () => {
  const first = report("1", "first");
  const sibling = report("1", "second");
  const background = {
    ...report("1", "first"),
    customType: "background:notice",
  };
  const initialModel = initialNoticeModel();
  const one = updateNotice(initialModel, {
    idle: false,
    notice: first,
    type: "publish",
  });
  const two = updateNotice(one.model, {
    idle: false,
    notice: sibling,
    type: "publish",
  });
  const three = updateNotice(two.model, {
    idle: false,
    notice: background,
    type: "publish",
  });
  const invalidated = updateNotice(three.model, {
    customType: first.customType,
    source: first.source,
    type: "invalidate",
  });
  const repeated = updateNotice(invalidated.model, {
    customType: first.customType,
    source: first.source,
    type: "invalidate",
  });
  const acknowledged = updateNotice(repeated.model, {
    customType: first.customType,
    identity: first,
    type: "acknowledge",
  });
  const acknowledgedPending = pendingNotices(acknowledged.model);
  expect(acknowledgedPending).toEqual([sibling, background]);
  expect([
    ...invalidated.effects,
    ...repeated.effects,
    ...acknowledged.effects,
  ]).toEqual([{ notices: [first], type: "archive" }]);
  const replacement = report("2", "first");
  const next = updateNotice(acknowledged.model, {
    idle: false,
    notice: replacement,
    type: "publish",
  });
  const nextPending = pendingNotices(next.model);
  expect(nextPending).toEqual([replacement, sibling, background]);
});

it("does not consume an unpublished future revision on invalidation", () => {
  const initialModel = initialNoticeModel();
  const invalidated = updateNotice(initialModel, {
    customType: "worker:notice",
    source: "worker",
    type: "invalidate",
  });
  const notice = report("1", "worker");
  const published = updateNotice(invalidated.model, {
    idle: false,
    notice,
    type: "publish",
  });
  const publishedPending = pendingNotices(published.model);
  expect(publishedPending).toEqual([notice]);
  expect([...invalidated.effects, ...published.effects]).toEqual([]);
});

it("consumes delivered snapshots without archiving or replaying them", () => {
  const notice = report("1", "worker");
  const initialModel = initialNoticeModel();
  const published = updateNotice(initialModel, {
    idle: false,
    notice,
    type: "publish",
  });
  const delivered = updateNotice(published.model, {
    notice,
    type: "delivered",
  });
  const replayed = updateNotice(delivered.model, {
    idle: false,
    notice,
    type: "publish",
  });
  const repeated = updateNotice(replayed.model, { notice, type: "delivered" });
  const repeatedPending = pendingNotices(repeated.model);
  expect(repeatedPending).toEqual([]);
  expect([
    ...delivered.effects,
    ...replayed.effects,
    ...repeated.effects,
  ]).toEqual([]);
});

it("resets only the selected channel and archives its pending reports once", () => {
  const worker = report("1", "first");
  const sibling = report("1", "second");
  const background = {
    ...report("1", "first"),
    customType: "background:notice",
  };
  const initialModel = initialNoticeModel();
  const one = updateNotice(initialModel, {
    idle: false,
    notice: worker,
    type: "publish",
  });
  const two = updateNotice(one.model, {
    idle: false,
    notice: sibling,
    type: "publish",
  });
  const three = updateNotice(two.model, {
    idle: false,
    notice: background,
    type: "publish",
  });
  const reset = updateNotice(three.model, {
    customType: worker.customType,
    type: "reset",
  });
  const repeated = updateNotice(reset.model, {
    customType: worker.customType,
    type: "reset",
  });
  const repeatedPending = pendingNotices(repeated.model);
  expect(repeatedPending).toEqual([background]);
  expect([...reset.effects, ...repeated.effects]).toEqual([
    { notices: [worker], type: "archive" },
    { notices: [sibling], type: "archive" },
  ]);
  const reused = updateNotice(repeated.model, {
    idle: false,
    notice: worker,
    type: "publish",
  });
  const reusedSibling = updateNotice(reused.model, {
    idle: false,
    notice: sibling,
    type: "publish",
  });
  const reusedSiblingPending = pendingNotices(reusedSibling.model);
  expect(reusedSiblingPending).toEqual([background, worker, sibling]);
});

it("clears acknowledged and delivered revisions only in the reset channel", () => {
  const acknowledged = report("1", "acknowledged");
  const delivered = report("1", "delivered");
  const background = {
    ...report("1", "acknowledged"),
    customType: "background:notice",
  };
  const initialModel = initialNoticeModel();
  const one = updateNotice(initialModel, {
    customType: acknowledged.customType,
    identity: acknowledged,
    type: "acknowledge",
  });
  const two = updateNotice(one.model, { notice: delivered, type: "delivered" });
  const three = updateNotice(two.model, {
    notice: background,
    type: "delivered",
  });
  const reset = updateNotice(three.model, {
    customType: acknowledged.customType,
    type: "reset",
  });
  const first = updateNotice(reset.model, {
    idle: false,
    notice: acknowledged,
    type: "publish",
  });
  const second = updateNotice(first.model, {
    idle: false,
    notice: delivered,
    type: "publish",
  });
  const replayed = updateNotice(second.model, {
    idle: false,
    notice: background,
    type: "publish",
  });
  const replayedPending = pendingNotices(replayed.model);
  expect(replayedPending).toEqual([acknowledged, delivered]);
  expect(reset.effects).toEqual([]);
  expect(replayed.effects).toEqual([]);
});

it("keeps a newer revision when delivery of an older snapshot completes", () => {
  const first = report("1", "worker");
  const second = report("2", "worker");
  const initialModel = initialNoticeModel();
  const published = updateNotice(initialModel, {
    idle: false,
    notice: first,
    type: "publish",
  });
  const replaced = updateNotice(published.model, {
    idle: false,
    notice: second,
    type: "publish",
  });
  const delivered = updateNotice(replaced.model, {
    notice: first,
    type: "delivered",
  });
  const deliveredPending = pendingNotices(delivered.model);
  expect(deliveredPending).toEqual([second]);
  expect(replaced.effects).toEqual([{ notices: [first], type: "archive" }]);
  expect(delivered.effects).toEqual([]);
});
