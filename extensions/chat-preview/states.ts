import * as core from "../../gleam/build/dev/javascript/activity/chat_preview.mjs";
import { z } from "zod";
import { previewCard } from "./card.ts";

export const statePreviewSchema = z.enum(["running", "pending"]);

export const statePreviewCard = (state: z.infer<typeof statePreviewSchema>) => {
  const card = core.state_card(state);
  return previewCard(card);
};
