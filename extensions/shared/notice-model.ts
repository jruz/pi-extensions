import type { Notice, NoticeIdentity } from "./notice.types.ts";
import type {
  NoticeEffect,
  NoticeModel,
  NoticeMsg,
  NoticeSource,
  NoticeTransition,
} from "./notice-model.types.ts";

export const initialNoticeModel = (): NoticeModel => ({
  outcome: "completed",
  sources: [],
  wake: "idle",
});

export const pendingNotices = (model: NoticeModel): readonly Notice[] =>
  model.sources.flatMap(({ pending }) =>
    pending === undefined ? [] : [pending],
  );

const sameSource = (
  first: NoticeSource,
  second: Pick<NoticeSource, "customType" | "source">,
) => first.customType === second.customType && first.source === second.source;

const sourceFor = (
  model: NoticeModel,
  customType: string,
  source: string,
): NoticeSource => {
  const current = model.sources.find(
    (entry) => entry.customType === customType && entry.source === source,
  );
  return current === undefined ? { consumed: [], customType, source } : current;
};

const withSource = (model: NoticeModel, source: NoticeSource): NoticeModel => {
  const present = model.sources.some((entry) => sameSource(entry, source));
  const sources = present
    ? model.sources.map((entry) => (sameSource(entry, source) ? source : entry))
    : [...model.sources, source];
  return { ...model, sources };
};

const consumedSource = (
  source: NoticeSource,
  revision: string,
): NoticeSource => {
  const { pending, ...identity } = source;
  const consumed = source.consumed.includes(revision)
    ? source.consumed
    : [...source.consumed, revision];
  return pending === undefined || pending.revision === revision
    ? { ...identity, consumed }
    : { ...identity, consumed, pending };
};

const archived = (notice: Notice | undefined): readonly NoticeEffect[] =>
  notice === undefined ? [] : [{ notices: [notice], type: "archive" }];

const acknowledge = (
  model: NoticeModel,
  customType: string,
  identity: NoticeIdentity,
): NoticeTransition => {
  const source = sourceFor(model, customType, identity.source);
  const notice =
    source.pending?.revision === identity.revision ? source.pending : undefined;
  const consumed = consumedSource(source, identity.revision);
  return {
    effects: archived(notice),
    model: withSource(model, consumed),
  };
};

const schedule = (
  transition: NoticeTransition,
  idle: boolean,
): NoticeTransition => {
  const { model, effects } = transition;
  if (
    !idle ||
    model.outcome !== "completed" ||
    model.wake === "scheduled" ||
    pendingNotices(model).length === 0
  )
    return transition;
  return {
    effects: [...effects, { type: "schedule" }],
    model: { ...model, wake: "scheduled" },
  };
};

const publish = (model: NoticeModel, notice: Notice): NoticeTransition => {
  const source = sourceFor(model, notice.customType, notice.source);
  if (
    source.consumed.includes(notice.revision) ||
    source.pending?.revision === notice.revision
  )
    return { effects: [], model };
  const consumed =
    source.pending === undefined
      ? source.consumed
      : [...source.consumed, source.pending.revision];
  return {
    effects: archived(source.pending),
    model: withSource(model, { ...source, consumed, pending: notice }),
  };
};

const boundary = (model: NoticeModel): NoticeTransition => {
  if (model.outcome !== "completed") return { effects: [], model };
  const notices = pendingNotices(model);
  if (notices.length === 0) return { effects: [], model };
  return {
    effects: [{ notices, type: "continue" }],
    model: {
      ...model,
      sources: model.sources.map((source) =>
        source.pending === undefined
          ? source
          : consumedSource(source, source.pending.revision),
      ),
    },
  };
};

export const updateNotice = (
  model: NoticeModel,
  message: NoticeMsg,
): NoticeTransition => {
  switch (message.type) {
    case "publish": {
      const published = publish(model, message.notice);
      return schedule(published, message.idle);
    }
    case "acknowledge":
      return acknowledge(model, message.customType, message.identity);
    case "invalidate": {
      const source = sourceFor(model, message.customType, message.source);
      return source.pending === undefined
        ? { effects: [], model }
        : acknowledge(model, message.customType, source.pending);
    }
    case "delivered": {
      const source = sourceFor(
        model,
        message.notice.customType,
        message.notice.source,
      );
      const consumed = consumedSource(source, message.notice.revision);
      return { effects: [], model: withSource(model, consumed) };
    }
    case "reset": {
      const removed = model.sources.filter(
        (source) => source.customType === message.customType,
      );
      return {
        effects: removed.flatMap((source) => archived(source.pending)),
        model: {
          ...model,
          sources: model.sources.filter(
            (source) => source.customType !== message.customType,
          ),
        },
      };
    }
    case "boundary":
      return boundary({ ...model, outcome: message.outcome });
    case "schedule":
      return schedule({ effects: [], model }, message.idle);
    case "wake": {
      const next = { ...model, wake: "idle" as const };
      const notices = pendingNotices(model);
      return {
        effects:
          message.idle && model.outcome === "completed" && notices.length > 0
            ? [{ notices, type: "send" }]
            : [],
        model: next,
      };
    }
    case "cancel":
      return {
        effects: [{ type: "cancel" }],
        model: { ...model, wake: "idle" },
      };
  }
};
