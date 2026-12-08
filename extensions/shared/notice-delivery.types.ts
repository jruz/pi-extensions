import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import type { Notice } from "./notice.types.ts";
import type { NoticeModel } from "./notice-model.types.ts";
import type { ToolCard } from "./tool-card.ts";

export type SessionManager = ExtensionContext["sessionManager"];
export type NoticeCards = (
  details: unknown,
  expanded: boolean,
) => readonly ToolCard[] | undefined;

export type NoticeDelivery = {
  api: ExtensionAPI;
  context: ExtensionContext;
  send: (notices: readonly Notice[]) => void;
  model: NoticeModel;
  renderers: Map<string, NoticeCards>;
  timer?: ReturnType<typeof setTimeout>;
};

export type NoticeBinding = {
  current?: NoticeDelivery;
  renderers: Map<string, NoticeCards>;
  retained: Set<string>;
};
