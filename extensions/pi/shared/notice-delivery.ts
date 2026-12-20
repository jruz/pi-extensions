import { randomUUID } from "node:crypto";
import type {
  BoundaryResult,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  noticeBatchSchema,
  type Notice,
  type NoticeIdentity,
} from "../../shared/notice.types.ts";
import { initialNoticeModel } from "../../shared/notice-model.ts";
import { dispatchNotice } from "../../shared/notice-state.ts";
import {
  createActivityPublisher,
  publishActivity,
} from "../../shared/activity.ts";
import type {
  NoticeModel,
  NoticeOutcome,
} from "../../shared/notice-model.types.ts";
import type {
  NoticeBinding,
  NoticeCards,
  NoticeDelivery,
} from "../../shared/notice-delivery.types.ts";
import type { ToolCard } from "../../shared/tool-card.types.ts";

type SessionManager = ExtensionContext["sessionManager"];

export const noticeDeliveryType = "reports:delivery";
export const noticeHistoryType = "reports:history";

declare global {
  var piCardNoticeModels: WeakMap<SessionManager, NoticeModel> | undefined;
}

const retainedModels =
  globalThis.piCardNoticeModels === undefined
    ? new WeakMap<SessionManager, NoticeModel>()
    : globalThis.piCardNoticeModels;
globalThis.piCardNoticeModels = retainedModels;
const sessions = new WeakMap<SessionManager, NoticeDelivery>();
const bindings = new WeakMap<ExtensionAPI, NoticeBinding>();

export const noticeMessage = (notices: readonly Notice[]) => {
  const first = notices[0];
  if (first === undefined) throw new Error("reports: empty delivery");
  if (notices.length === 1) return { ...first, display: true };
  return {
    content: notices.map(({ content }) => content).join("\n\n"),
    customType: noticeDeliveryType,
    details: { notices },
    display: true,
  };
};

const boundary = (
  binding: NoticeBinding,
  event: Readonly<{
    entries: NonNullable<BoundaryResult["entries"]>;
    outcome: NoticeOutcome;
  }>,
): BoundaryResult | undefined => {
  const delivery = binding.current;
  if (delivery === undefined) return undefined;
  const notices = dispatchNotice(delivery, {
    outcome: event.outcome,
    type: "boundary",
  });
  if (notices.length === 0) return undefined;
  const entries = notices.map((notice) => ({
    ...notice,
    display: true,
    type: "custom_message" as const,
  }));
  return { continue: true, entries: [...event.entries, ...entries] };
};

const bind = (
  pi: ExtensionAPI,
  send: NoticeDelivery["send"],
): NoticeBinding => {
  const current = bindings.get(pi);
  if (current !== undefined) return current;
  const binding: NoticeBinding = { renderers: new Map(), retained: new Set() };
  const publish = publishActivity(pi.events);
  bindings.set(pi, binding);
  pi.on("session_start", (_event, ctx) => {
    const running = sessions.get(ctx.sessionManager);
    const retained = retainedModels.get(ctx.sessionManager);
    const delivery: NoticeDelivery =
      running === undefined
        ? {
            activity: createActivityPublisher(publish),
            archive: (notices) => {
              pi.appendEntry(noticeHistoryType, { notices });
            },
            isIdle: () => ctx.isIdle(),
            model: retained === undefined ? initialNoticeModel() : retained,
            renderers: new Map(),
            send,
            wakeActivity: createActivityPublisher(publish),
          }
        : running;
    binding.renderers.forEach((cards, type) =>
      delivery.renderers.set(type, cards),
    );
    binding.current = delivery;
    sessions.set(ctx.sessionManager, delivery);
    retainedModels.delete(ctx.sessionManager);
    dispatchNotice(delivery, { idle: ctx.isIdle(), type: "schedule" });
  });
  pi.on("before_agent_start", () => {
    binding.current?.wakeActivity.replace([]);
  });
  pi.on("turn_end", (event) => boundary(binding, event));
  pi.on("agent_before_settle", (event) => boundary(binding, event));
  pi.on("agent_settled", (event) => {
    const delivery = binding.current;
    if (delivery === undefined) return;
    if (event.aborted) {
      delivery.wakeActivity.replace([]);
      return;
    }
    dispatchNotice(delivery, { idle: delivery.isIdle(), type: "schedule" });
  });
  pi.on("session_shutdown", ({ reason }, ctx) => {
    const delivery = binding.current;
    if (delivery === undefined) return;
    dispatchNotice(delivery, { type: "cancel" });
    binding.renderers.forEach((_cards, customType) => {
      if (reason !== "reload" || !binding.retained.has(customType))
        dispatchNotice(delivery, { customType, type: "reset" });
    });
    if (reason === "reload")
      retainedModels.set(ctx.sessionManager, delivery.model);
    else retainedModels.delete(ctx.sessionManager);
    delivery.activity.close();
    delivery.wakeActivity.close();
    sessions.delete(ctx.sessionManager);
    delete binding.current;
  });
  return binding;
};

const active = (pi: ExtensionAPI) => {
  const delivery = bindings.get(pi)?.current;
  if (delivery === undefined) throw new Error("reports: no active session");
  return delivery;
};

export const registerNoticeChannel = (
  pi: ExtensionAPI,
  customType: string,
  cards: NoticeCards,
  send: NoticeDelivery["send"],
  retainOnReload: boolean,
) => {
  const binding = bind(pi, send);
  binding.renderers.set(customType, cards);
  if (retainOnReload) binding.retained.add(customType);
  return (content: string, details: unknown, identity?: NoticeIdentity) => {
    const delivery = active(pi);
    const report =
      identity === undefined
        ? { revision: "1", source: randomUUID() }
        : identity;
    dispatchNotice(delivery, {
      idle: delivery.isIdle(),
      notice: { ...report, content, customType, details },
      type: "publish",
    });
  };
};

export const acknowledgeCardNotice = (
  pi: ExtensionAPI,
  customType: string,
  identity: NoticeIdentity,
) => {
  const delivery = active(pi);
  dispatchNotice(delivery, { customType, identity, type: "acknowledge" });
};

export const invalidateCardNotice = (
  pi: ExtensionAPI,
  customType: string,
  source: string,
) => {
  const delivery = active(pi);
  dispatchNotice(delivery, { customType, source, type: "invalidate" });
};

export const noticeBatchCards = (
  pi: ExtensionAPI,
  details: unknown,
  expanded: boolean,
): readonly ToolCard[] => {
  const { notices } = noticeBatchSchema.parse(details);
  const { renderers } = active(pi);
  return notices.flatMap((notice) => {
    const render = renderers.get(notice.customType);
    if (render === undefined)
      return [
        {
          rows: [],
          state: "idle",
          status: "Saved report",
          tail: { expanded, text: notice.content },
          title: notice.customType,
        },
      ];
    const cards = render(notice.details, expanded);
    return cards === undefined ? [] : cards;
  });
};
