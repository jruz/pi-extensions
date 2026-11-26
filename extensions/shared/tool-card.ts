import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  Box,
  Container,
  Spacer,
  Text,
  type Component,
} from "@earendil-works/pi-tui";

export type ToolCardTheme = Pick<Theme, "bold" | "fg">;

export const formatDuration = (seconds: number) => {
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const wholeSeconds = Math.floor(seconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const remainder = wholeSeconds % 60;
  if (minutes < 60) return `${minutes}m ${remainder}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m ${remainder}s`;
};

export const renderToolCard = (
  title: string,
  status: string,
  body: readonly Component[],
  theme: ToolCardTheme,
  elapsedSeconds?: number,
) => {
  const bold = theme.bold(title);
  const name = theme.fg("toolTitle", bold);
  const separator = theme.fg("muted", " · ");
  const suffix = theme.fg("accent", status);
  const heading = new Text(`${name}${separator}${suffix}`, 0, 0);
  if (body.length === 0 && elapsedSeconds === undefined) return heading;
  const card = new Container();
  card.addChild(heading);
  card.addChild(new Spacer(1));
  body.forEach((component) => {
    card.addChild(component);
  });
  if (elapsedSeconds !== undefined) {
    const duration = formatDuration(elapsedSeconds);
    const footer = theme.fg("muted", `Took ${duration}`);
    const line = new Text(footer, 0, 0);
    if (body.length > 0) card.addChild(new Spacer(1));
    card.addChild(line);
  }
  return card;
};

export const wrapToolCard = (
  content: Component,
  { isError, outputPad }: Readonly<{ isError: boolean; outputPad: number }>,
  theme: Pick<Theme, "bg">,
) => {
  const color = isError ? "toolErrorBg" : "toolSuccessBg";
  const box = new Box(outputPad, 1, (line) => theme.bg(color, line));
  box.addChild(content);
  return box;
};
