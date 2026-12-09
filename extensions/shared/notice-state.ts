import { pendingNotices, updateNotice } from "./notice-model.ts";
import type { NoticeEffect, NoticeMsg } from "./notice-model.types.ts";
import type { NoticeDelivery } from "./notice-delivery.types.ts";

const execute = (delivery: NoticeDelivery, effect: NoticeEffect) => {
  switch (effect.type) {
    case "archive":
    case "continue":
      return;
    case "schedule":
      delivery.timer = setTimeout(() => {
        delete delivery.timer;
        dispatchNotice(delivery, { idle: delivery.isIdle(), type: "wake" });
      }, 0);
      delivery.timer.unref();
      return;
    case "cancel":
      clearTimeout(delivery.timer);
      delete delivery.timer;
      return;
    case "send":
      delivery.wakeActivity.replace([{ id: "queued-turn", state: "working" }]);
      delivery.send(effect.notices);
      effect.notices.forEach((notice) =>
        dispatchNotice(delivery, { notice, type: "delivered" }),
      );
  }
};

export const dispatchNotice = (
  delivery: NoticeDelivery,
  message: NoticeMsg,
) => {
  const { model, effects } = updateNotice(delivery.model, message);
  effects.forEach((effect) => {
    if (effect.type === "archive") delivery.archive(effect.notices);
  });
  delivery.model = model;
  delivery.activity.replace(
    model.outcome === "completed"
      ? pendingNotices(model).map((notice) => ({
          id: `${notice.customType}:${notice.source}:${notice.revision}`,
          state: "working",
        }))
      : [],
  );
  effects.forEach((effect) => {
    execute(delivery, effect);
  });
  return effects.flatMap((effect) =>
    effect.type === "continue" ? effect.notices : [],
  );
};
