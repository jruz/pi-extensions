import { stripVTControlCharacters } from "node:util";
import type {
  ExtensionAPI,
  Theme,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import {
  Box,
  Container,
  Spacer,
  Text,
  type Component,
} from "@earendil-works/pi-tui";
import type { TSchema } from "typebox";
import {
  noticeBatchCards,
  noticeDeliveryType,
  noticeHistoryType,
  noticeMessage,
  registerNoticeChannel,
} from "./notice-delivery.ts";
import type { NoticeIdentity } from "./notice.types.ts";

export {
  acknowledgeCardNotice,
  invalidateCardNotice,
} from "./notice-delivery.ts";

export type CardState = "idle" | "pending" | "running" | "success" | "failure";
export type CardRow = Readonly<{
  text: string;
  singleLine?: boolean;
  tone?: "text" | "muted" | "accent" | "error" | "warning" | "toolOutput";
}>;
export type ToolCard = Readonly<{
  title: string;
  status: string;
  state: CardState;
  rows: readonly CardRow[];
  tail?: Readonly<{ text: string; expanded: boolean }>;
  elapsedSeconds?: number;
}>;
export type ToolCardTheme = Pick<Theme, "bold" | "fg" | "bg">;

const styles = {
  failure: { circle: "●", color: "error" },
  idle: { circle: "○", color: "muted" },
  pending: { circle: "○", color: "muted" },
  running: { circle: "●", color: "accent" },
  success: { circle: "●", color: "success" },
} as const;

const cleanLine = (text: string) =>
  stripVTControlCharacters(text).replace(/\p{Cc}/gu, " ");

const cleanDetail = (text: string) =>
  text.replace(/\p{Cc}/gu, (character) => (character === "\t" ? "   " : " "));

export const formatDuration = (seconds: number) => {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = wholeSeconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
};

const heading = (card: ToolCard, theme: ToolCardTheme) => {
  const { circle, color } = styles[card.state];
  const title = cleanLine(card.title);
  const status = cleanLine(card.status);
  const bold = theme.bold(title);
  const name = theme.fg("toolTitle", bold);
  return `${theme.fg(color, circle)} ${name}${theme.fg("muted", " · ")}${theme.fg(color, status)}`;
};

const rowText = (row: CardRow, theme: ToolCardTheme) => {
  const tone = row.tone === undefined ? "text" : row.tone;
  const lines =
    row.singleLine === true
      ? [cleanLine(row.text)]
      : stripVTControlCharacters(row.text).split("\n");
  return lines
    .map((line) => {
      if (line === "") return "";
      const text = cleanDetail(line);
      return theme.fg(tone, text);
    })
    .join("\n");
};

const renderRow = (row: CardRow, theme: ToolCardTheme) => {
  if (row.text === "") return new Spacer(1);
  const text = rowText(row, theme);
  return new Text(text, 2, 0);
};

const tailText = (
  tail: NonNullable<ToolCard["tail"]>,
  theme: ToolCardTheme,
): Component => {
  const output = renderRow({ text: tail.text, tone: "toolOutput" }, theme);
  const hint = renderRow(
    { text: "… expand to view earlier output", tone: "muted" },
    theme,
  );
  return {
    invalidate: () => {
      output.invalidate();
      hint.invalidate();
    },
    render: (width) => {
      const rows = output.render(width);
      return tail.expanded || rows.length <= 3
        ? rows
        : [...rows.slice(-3), ...hint.render(width)];
    },
  };
};

const renderCard = (card: ToolCard, theme: ToolCardTheme) => {
  const group = new Container();
  const title = heading(card, theme);
  const header = new Text(title, 0, 0);
  group.addChild(header);
  if (card.rows.length > 0 || card.tail !== undefined) {
    group.addChild(new Spacer(1));
  }
  card.rows.forEach((row) => {
    const rendered = renderRow(row, theme);
    group.addChild(rendered);
  });
  if (card.tail !== undefined) {
    const tail = tailText(card.tail, theme);
    group.addChild(tail);
  }
  if (card.elapsedSeconds !== undefined) {
    group.addChild(new Spacer(1));
    const text = `Took ${formatDuration(card.elapsedSeconds)}`;
    const elapsed = renderRow({ text, tone: "muted" }, theme);
    group.addChild(elapsed);
  }
  return group;
};

export const renderToolCards = (
  cards: readonly ToolCard[],
  theme: ToolCardTheme,
) => {
  const group = new Container();
  cards.forEach((card, index) => {
    if (index > 0) group.addChild(new Spacer(1));
    const rendered = renderCard(card, theme);
    group.addChild(rendered);
  });
  return group;
};

export const renderNoticeCards = (
  cards: readonly ToolCard[],
  theme: ToolCardTheme,
  padding: number,
) => {
  const box = new Box(padding, 1, (line) => theme.bg("customMessageBg", line));
  const content = renderToolCards(cards, theme);
  box.addChild(content);
  return box;
};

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
  pi.registerMessageRenderer(type, (message, view, theme) => {
    const content = cards(message.details, view.expanded);
    if (content === undefined) return undefined;
    return renderNoticeCards(content, theme, view.outputPad);
  });
  pi.registerMessageRenderer(noticeDeliveryType, (message, view, theme) => {
    const content = noticeBatchCards(pi, message.details, view.expanded);
    return renderNoticeCards(content, theme, view.outputPad);
  });
  pi.registerEntryRenderer(noticeHistoryType, (entry, view, theme) => {
    const content = noticeBatchCards(pi, entry.data, view.expanded);
    const archived = content.map((card) => ({
      ...card,
      state: "idle" as const,
      status: `Archived: ${card.status}`,
    }));
    return renderNoticeCards(archived, theme, 1);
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
