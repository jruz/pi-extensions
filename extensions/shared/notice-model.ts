import * as core from "../../gleam/build/dev/javascript/activity/shared_notice.mjs";
import { toList } from "../../gleam/boundary/list.ts";
import type { Notice } from "./notice.types.ts";
import type {
  NoticeModel,
  NoticeMsg,
  NoticeSource,
  NoticeTransition,
  NoticeEffect,
} from "./notice-model.types.ts";
const outcomes = {
  aborted: core.Outcome$Aborted(),
  completed: core.Outcome$Completed(),
  error: core.Outcome$Failed(),
};
const keyFor = ({
  customType,
  source,
}: Pick<NoticeSource, "source" | "customType">) =>
  core.Key$Key(customType, source);
const report = (n: Notice) => {
  const key = keyFor(n);
  return core.Notice$Notice(key, n.revision, n);
};
const pending = (notice: Notice | undefined): core.Pending$<Notice> => {
  if (notice === undefined) return core.Pending$Empty();
  const item = report(notice);
  return core.Pending$Report(item);
};
const source = (entry: NoticeSource) => {
  const key = keyFor(entry);
  const consumed = toList(entry.consumed);
  const current = pending(entry.pending);
  return core.Source$Source(key, consumed, current);
};
const input = (model: NoticeModel) => {
  const entries = model.sources.map(source);
  const sources = toList(entries);
  return core.Model$Model(
    sources,
    outcomes[model.outcome],
    model.wake === "scheduled",
  );
};
const value = (n: core.Notice$<Notice>) => core.Notice$Notice$value(n);
const sourceOutput = (s: core.Source$<Notice>): NoticeSource => {
  const key = core.Source$Source$key(s);
  const revisions = core.Source$Source$consumed(s);
  const base = {
    consumed: Array.from(revisions),
    customType: core.Key$Key$channel(key),
    source: core.Key$Key$source(key),
  };
  const current = core.Source$Source$pending(s);
  if (core.Pending$isEmpty(current)) return base;
  const notice = core.Pending$Report$notice<Notice>(current);
  return { ...base, pending: value(notice) };
};
const output = (model: core.Model$<Notice>): NoticeModel => {
  const sources = core.Model$Model$sources(model);
  const outcome = core.Model$Model$outcome(model);
  const failed = core.Outcome$isAborted(outcome) ? "aborted" : "error";
  return {
    outcome: core.Outcome$isCompleted(outcome) ? "completed" : failed,
    sources: Array.from(sources, sourceOutput),
    wake: core.Model$Model$scheduled(model) ? "scheduled" : "idle",
  };
};
const event = (msg: NoticeMsg): core.Event$<Notice> => {
  switch (msg.type) {
    case "publish": {
      const n = report(msg.notice);
      return core.Event$Publish(n, msg.idle);
    }
    case "acknowledge": {
      const key = core.Key$Key(msg.customType, msg.identity.source);
      return core.Event$Acknowledge(key, msg.identity.revision);
    }
    case "invalidate": {
      const key = keyFor(msg);
      return core.Event$Invalidate(key);
    }
    case "delivered": {
      const key = keyFor(msg.notice);
      return core.Event$Delivered(key, msg.notice.revision);
    }
    case "reset":
      return core.Event$Reset(msg.customType);
    case "boundary":
      return core.Event$Boundary(outcomes[msg.outcome]);
    case "schedule":
      return core.Event$Schedule(msg.idle);
    case "wake":
      return core.Event$Wake(msg.idle);
    case "cancel":
      return core.Event$Cancel();
  }
};
const notices = (items: Iterable<core.Notice$<Notice>>) =>
  Array.from(items, value);
const effect = (item: core.Effect$<Notice>): NoticeEffect => {
  if (core.Effect$isArchive(item)) {
    const n = core.Effect$Archive$0<Notice>(item);
    return { notices: [value(n)], type: "archive" };
  }
  if (core.Effect$isSend(item)) {
    const batch = core.Effect$Send$0<Notice>(item);
    return { notices: notices(batch), type: "send" };
  }
  if (core.Effect$isContinue(item)) {
    const batch = core.Effect$Continue$0<Notice>(item);
    return { notices: notices(batch), type: "continue" };
  }
  return { type: core.Effect$isScheduleWake(item) ? "schedule" : "cancel" };
};
export const initialNoticeModel = () => {
  const model = core.initial();
  return output(model);
};
export const pendingNotices = (model: NoticeModel): readonly Notice[] => {
  const current = input(model);
  const sources = core.Model$Model$sources(current);
  const items = core.pending(sources);
  return notices(items);
};
export const workingIds = (
  outcome: NoticeModel["outcome"],
  items: readonly Notice[],
) => {
  const reports = items.map(report);
  const batch = toList(reports);
  const ids = core.working(outcomes[outcome], batch);
  return Array.from(ids);
};
export const updateNotice = (
  model: NoticeModel,
  msg: NoticeMsg,
): NoticeTransition => {
  const current = input(model);
  const message = event(msg);
  const next = core.update(current, message);
  const effects = core.Transition$Transition$effects(next);
  const updated = core.Transition$Transition$model(next);
  return { effects: Array.from(effects, effect), model: output(updated) };
};
