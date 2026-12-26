import { stripVTControlCharacters } from "node:util";
import { highlightCode, type Theme } from "@earendil-works/pi-coding-agent";
import {
  Box,
  Container,
  Spacer,
  Text,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { formatDuration } from "../../shared/duration.ts";

import type {
  CardRow,
  ToolCard,
  CompactCall,
} from "../../shared/tool-card.types.ts";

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

const duration = (ms: number) =>
  ms < 100 ? `${Math.round(ms)}ms` : formatDuration(ms / 1000);
export const summary = (
  calls: readonly CompactCall[],
  theme: Pick<Theme, "fg">,
  padding: number,
): Component => {
  const icons = {
    cancelled: theme.fg("muted", "⊘"),
    error: theme.fg("error", "✗"),
    ok: theme.fg("success", "✓"),
    running: theme.fg("warning", "…"),
  };
  const lines = calls.map(({ name, args, durationMs, status }) => {
    const time = durationMs === undefined ? "" : duration(durationMs);
    const file = name === "read" || name === "edit" || name === "write";
    const background = name === "background" || name === "background_start";
    const tool = background ? "bg" : name;
    const compact = name === "write" ? "writ" : tool;
    const column = compact.padEnd(4);
    const title = theme.fg("toolTitle", column);
    const elapsed = time.padStart(4);
    const slow = durationMs !== undefined && durationMs > 4000;
    const label = args.replaceAll(/\s*\n\s*/gu, " ");
    const command = name === "bash" || background;
    const detail = command
      ? highlightCode(label, "bash").join(" ")
      : theme.fg(file ? "text" : "muted", label);
    return `${" ".repeat(padding)}${icons[status]} ${title} ${theme.fg(slow ? "error" : "dim", elapsed)} ${detail}`;
  });
  return {
    invalidate: () => undefined,
    render: (width) => lines.map((line) => truncateToWidth(line, width)),
  };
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
  visibility?: Readonly<{ level: number }>,
) => {
  const box = new Box(padding, 1, (line) => theme.bg("customMessageBg", line));
  const content = renderToolCards(cards, theme);
  box.addChild(content);
  if (
    visibility === undefined ||
    !cards.some((card) => card.compact !== undefined)
  )
    return box;
  const other = cards.filter((card) => card.compact === undefined);
  const notices = renderToolCards(other, theme);
  const calls = cards.flatMap((card) =>
    card.compact === undefined ? [] : card.compact,
  );
  const compact = summary(calls, theme, padding);
  return {
    invalidate: () => {
      box.invalidate();
      notices.invalidate();
    },
    render: (width: number) => {
      if (visibility.level === 2) return box.render(width);
      const lines = notices.render(width);
      if (visibility.level === 0) return lines;
      return [...lines, ...compact.render(width)];
    },
  };
};
