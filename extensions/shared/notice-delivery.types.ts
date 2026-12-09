import type { Notice } from "./notice.types.ts";
import type { NoticeModel } from "./notice-model.types.ts";
import type { ToolCard } from "./tool-card.types.ts";
import type { createActivityPublisher } from "./activity.ts";

export type NoticeCards = (
  details: unknown,
  expanded: boolean,
) => readonly ToolCard[] | undefined;

export type NoticeDelivery = {
  activity: ReturnType<typeof createActivityPublisher>;
  archive: (notices: readonly Notice[]) => void;
  isIdle: () => boolean;
  send: (notices: readonly Notice[]) => void;
  model: NoticeModel;
  renderers: Map<string, NoticeCards>;
  timer?: ReturnType<typeof setTimeout>;
  wakeActivity: ReturnType<typeof createActivityPublisher>;
};

export type NoticeBinding = {
  current?: NoticeDelivery;
  renderers: Map<string, NoticeCards>;
  retained: Set<string>;
};
