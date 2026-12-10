import { afterEach, expect, it, vi } from "vitest";
import { initialNoticeModel, pendingNotices } from "./notice-model.ts";
import { dispatchNotice } from "./notice-state.ts";
import type { NoticeDelivery } from "./notice-delivery.types.ts";
import type { NoticeOutcome } from "./notice-model.types.ts";
import type { Notice } from "./notice.types.ts";

const notice: Notice = {
  content: "finished",
  customType: "worker:notice",
  details: {},
  revision: "1",
  source: "worker",
};

const setup = () => {
  const activity = {
    close: vi.fn<NoticeDelivery["activity"]["close"]>(),
    replace: vi.fn<NoticeDelivery["activity"]["replace"]>(),
  };
  const wakeActivity = {
    close: vi.fn<NoticeDelivery["wakeActivity"]["close"]>(),
    replace: vi.fn<NoticeDelivery["wakeActivity"]["replace"]>(),
  };
  const archive = vi.fn<NoticeDelivery["archive"]>();
  const send = vi.fn<NoticeDelivery["send"]>();
  const isIdle = vi.fn<NoticeDelivery["isIdle"]>(() => true);
  const delivery: NoticeDelivery = {
    activity,
    archive,
    isIdle,
    model: initialNoticeModel(),
    renderers: new Map(),
    send,
    wakeActivity,
  };
  return { activity, archive, delivery, isIdle, send, wakeActivity };
};

afterEach(() => {
  vi.useRealTimers();
});

it("groups pending notices into one wake and clears pending activity after sending", () => {
  vi.useFakeTimers();
  const { activity, delivery, send, wakeActivity } = setup();
  const sibling = { ...notice, source: "sibling" };
  dispatchNotice(delivery, { idle: true, notice, type: "publish" });
  dispatchNotice(delivery, {
    idle: true,
    notice: sibling,
    type: "publish",
  });
  expect(send).not.toHaveBeenCalled();
  expect(activity.replace).toHaveBeenLastCalledWith([
    { id: "worker:notice:worker:1", state: "working" },
    { id: "worker:notice:sibling:1", state: "working" },
  ]);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith([notice, sibling]);
  expect(wakeActivity.replace).toHaveBeenCalledExactlyOnceWith([
    { id: "queued-turn", state: "working" },
  ]);
  expect(activity.replace).toHaveBeenLastCalledWith([]);
  const pending = pendingNotices(delivery.model);
  expect(pending).toEqual([]);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith([notice, sibling]);
});

it("checks idle state when waking and leaves reports pending while busy", () => {
  vi.useFakeTimers();
  const { delivery, isIdle, send } = setup();
  dispatchNotice(delivery, { idle: true, notice, type: "publish" });
  isIdle.mockReturnValue(false);
  vi.runAllTimers();
  expect(send).not.toHaveBeenCalled();
  const pending = pendingNotices(delivery.model);
  expect(pending).toEqual([notice]);
  dispatchNotice(delivery, { idle: true, type: "schedule" });
  isIdle.mockReturnValue(true);
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith([notice]);
});

it("cancels a scheduled wake without consuming its reports", () => {
  vi.useFakeTimers();
  const { delivery, send } = setup();
  dispatchNotice(delivery, { idle: true, notice, type: "publish" });
  dispatchNotice(delivery, { type: "cancel" });
  vi.runAllTimers();
  expect(send).not.toHaveBeenCalled();
  const pending = pendingNotices(delivery.model);
  expect(pending).toEqual([notice]);
  dispatchNotice(delivery, { idle: true, type: "schedule" });
  vi.runAllTimers();
  expect(send).toHaveBeenCalledExactlyOnceWith([notice]);
});

it("preserves pending state and activity when archival fails before replacement", () => {
  const { activity, archive, delivery } = setup();
  dispatchNotice(delivery, { idle: false, notice, type: "publish" });
  activity.replace.mockClear();
  const failure = new Error("archive unavailable");
  archive.mockImplementationOnce(() => {
    throw failure;
  });
  const replacement = { ...notice, revision: "2" };
  expect(() => {
    dispatchNotice(delivery, {
      idle: false,
      notice: replacement,
      type: "publish",
    });
  }).toThrow(failure);
  const retained = pendingNotices(delivery.model);
  expect(retained).toEqual([notice]);
  expect(activity.replace).not.toHaveBeenCalled();
  dispatchNotice(delivery, {
    idle: false,
    notice: replacement,
    type: "publish",
  });
  expect(archive).toHaveBeenCalledTimes(2);
  const pending = pendingNotices(delivery.model);
  expect(pending).toEqual([replacement]);
});

it("propagates send failures without consuming reports", () => {
  const { delivery, send, wakeActivity } = setup();
  dispatchNotice(delivery, { idle: false, notice, type: "publish" });
  const failure = new Error("delivery unavailable");
  send.mockImplementationOnce(() => {
    throw failure;
  });
  expect(() => {
    dispatchNotice(delivery, { idle: true, type: "wake" });
  }).toThrow(failure);
  const pending = pendingNotices(delivery.model);
  expect(pending).toEqual([notice]);
  expect(wakeActivity.replace).toHaveBeenCalledExactlyOnceWith([
    { id: "queued-turn", state: "working" },
  ]);
  dispatchNotice(delivery, { idle: true, type: "wake" });
  const afterRetry = pendingNotices(delivery.model);
  expect(afterRetry).toEqual([]);
});

it.each<NoticeOutcome>(["error", "aborted"])(
  "suspends activity and wake delivery after %s until a completed boundary",
  (outcome) => {
    const { activity, delivery, send } = setup();
    dispatchNotice(delivery, { idle: false, notice, type: "publish" });
    const interrupted = dispatchNotice(delivery, { outcome, type: "boundary" });
    expect(interrupted).toEqual([]);
    expect(activity.replace).toHaveBeenLastCalledWith([]);
    dispatchNotice(delivery, { idle: true, type: "wake" });
    expect(send).not.toHaveBeenCalled();
    const resumed = dispatchNotice(delivery, {
      outcome: "completed",
      type: "boundary",
    });
    expect(resumed).toEqual([notice]);
    const pending = pendingNotices(delivery.model);
    expect(pending).toEqual([]);
  },
);
