import type {
  ExtensionAPI,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import {
  noticeBatchCards,
  noticeDeliveryType,
  noticeHistoryType,
  noticeMessage,
  registerNoticeChannel,
} from "./notice-delivery.ts";
import { visibilityEvent, visibilityLevel } from "../../shared/compact-call.ts";
import type { NoticeIdentity } from "../../shared/notice.types.ts";
import { renderNoticeCards, renderToolCards } from "./tool-card-rendering.ts";

export {
  acknowledgeCardNotice,
  invalidateCardNotice,
} from "./notice-delivery.ts";

import type { ToolCard } from "../../shared/tool-card.types.ts";

const resultStatus = (isError: boolean, isPartial: boolean) => {
  if (isError) return { state: "failure", status: "Failed" } as const;
  if (isPartial) return { state: "running", status: "Working" } as const;
  return { state: "success", status: "Done" } as const;
};

type CallArgs<S extends TSchema, D> = Parameters<
  NonNullable<ToolDefinition<S, D, unknown>["renderCall"]>
>;
type ToolCardViews<S extends TSchema, D> = Readonly<{
  call?: (
    args: CallArgs<S, D>[0],
    context: CallArgs<S, D>[2],
  ) => readonly ToolCard[];
  result?: (
    result: Parameters<
      NonNullable<ToolDefinition<S, D, unknown>["renderResult"]>
    >[0],
    view: Parameters<
      NonNullable<ToolDefinition<S, D, unknown>["renderResult"]>
    >[1],
    context: Parameters<
      NonNullable<ToolDefinition<S, D, unknown>["renderResult"]>
    >[3],
  ) => readonly ToolCard[];
}>;

export const registerCardTool = <S extends TSchema, D>(
  pi: ExtensionAPI,
  tool: Omit<
    ToolDefinition<S, D, unknown>,
    "renderCall" | "renderResult" | "renderShell"
  > &
    Readonly<{
      renderCall?: never;
      renderResult?: never;
      renderShell?: never;
    }>,
  views: ToolCardViews<S, D> = {},
) => {
  const { label } = tool;
  pi.registerTool({
    ...tool,
    renderCall: (args, theme, context) => {
      if (!context.isPartial) return renderToolCards([], theme);
      const cards: readonly ToolCard[] =
        views.call === undefined
          ? [{ rows: [], state: "running", status: "Working", title: label }]
          : views.call(args, context);
      return renderToolCards(cards, theme);
    },
    renderResult: (result, view, theme, context) => {
      if (views.result !== undefined) {
        const cards = views.result(result, view, context);
        return renderToolCards(cards, theme);
      }
      const rows = result.content.flatMap((part) =>
        part.type === "text" ? [{ text: part.text }] : [],
      );
      const status = resultStatus(context.isError, view.isPartial);
      return renderToolCards([{ ...status, rows, title: label }], theme);
    },
  });
};

export type SendCardNotice = (
  content: string,
  details: unknown,
  identity?: NoticeIdentity,
) => void;

export const registerCardNotice = (
  pi: ExtensionAPI,
  type: string,
  cards: (
    details: unknown,
    expanded: boolean,
  ) => readonly ToolCard[] | undefined,
  options?: Readonly<{ retainOnReload: true }>,
): SendCardNotice => {
  const visibility = { level: 2 };
  pi.events.on(visibilityEvent, (value) => {
    visibility.level = visibilityLevel.parse(value);
  });
  pi.registerMessageRenderer(type, (message, view, theme) => {
    const content = cards(message.details, view.expanded);
    if (content === undefined) return undefined;
    return renderNoticeCards(content, theme, view.outputPad, visibility);
  });
  pi.registerMessageRenderer(noticeDeliveryType, (message, view, theme) => {
    const content = noticeBatchCards(pi, message.details, view.expanded);
    return renderNoticeCards(content, theme, view.outputPad, visibility);
  });
  pi.registerEntryRenderer(noticeHistoryType, (entry, view, theme) => {
    const content = noticeBatchCards(pi, entry.data, view.expanded);
    const archived = content.map((card) => ({
      ...card,
      state: "idle" as const,
      status: `Archived: ${card.status}`,
    }));
    return renderNoticeCards(archived, theme, 1, visibility);
  });
  return registerNoticeChannel(
    pi,
    type,
    cards,
    (notices) => {
      const message = noticeMessage(notices);
      pi.sendMessage(message, { triggerTurn: true });
    },
    options?.retainOnReload === true,
  );
};

export const registerCardPreview = (
  pi: ExtensionAPI,
  type: string,
  cards: (data: unknown) => readonly ToolCard[],
) => {
  pi.registerEntryRenderer(type, (entry, _view, theme) => {
    const content = cards(entry.data);
    return renderNoticeCards(content, theme, 1);
  });
};
