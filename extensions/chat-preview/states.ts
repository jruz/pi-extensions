import { z } from "zod";
import { updateCard } from "../woodpecker/presentation.ts";

export const statePreviewSchema = z.enum(["running", "pending"]);

export const statePreviewCard = (state: z.infer<typeof statePreviewSchema>) => {
  const card = updateCard({
    kind: "status",
    pipeline: {
      branch: "main",
      commit: "a1b2c3d",
      id: 42,
      number: 42,
      status: state,
    },
    repo: "owner/repo",
  });
  return {
    ...card,
    rows: [
      ...card.rows,
      { text: "Sample data · layout preview", tone: "muted" } as const,
    ],
  };
};
