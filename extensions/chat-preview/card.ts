import { z } from "zod";
import * as cards from "../../gleam/build/dev/javascript/activity/woodpecker_cards.mjs";
import type { CardRow, ToolCard } from "../shared/tool-card.types.ts";

const states = z.enum(["running", "pending", "failure", "success"]);
const tones = z.enum(["muted", "accent"]);

const row = (value: cards.Row$): CardRow => {
  const text = cards.Row$Row$text(value);
  const tone = cards.Row$Row$tone(value);
  if (cards.Row$Row$single(value)) return { singleLine: true, text };
  return tone === "" ? { text } : { text, tone: tones.parse(tone) };
};

export const previewCard = (value: cards.Card$): ToolCard => {
  const rows = [...cards.Card$Card$rows(value)];
  const state = cards.Card$Card$state(value);
  return {
    rows: rows.map(row),
    state: states.parse(state),
    status: cards.Card$Card$status(value),
    title: "Woodpecker CI",
  };
};
