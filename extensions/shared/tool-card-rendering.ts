import { stripVTControlCharacters } from "node:util";
import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  Box,
  Container,
  Spacer,
  Text,
  type Component,
} from "@earendil-works/pi-tui";
import { formatDuration } from "./duration.ts";
import type { CardRow, ToolCard } from "./tool-card.types.ts";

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
