import { z } from "zod";
import { result } from "../shared/text-result.ts";

export const sessionTools: readonly string[] = [
  "sessions_list",
  "sessions_read_chat",
  "sessions_read_tool",
];
export const listRequest = z
  .strictObject({
    page: z.int().positive().optional(),
    role: z.enum(["main", "subagent", "all"]).optional(),
  })
  .readonly();

const saved = z
  .object({
    firstMessage: z.string(),
    id: z.uuid(),
    modified: z.date(),
    name: z.string().optional(),
    role: z.enum(["main", "subagent"]),
  })
  .readonly();
export const savedSessions = z.array(saved).readonly();

const pageSize = 10;

const row = (session: z.infer<typeof saved>) => {
  const title =
    session.name === undefined ? session.firstMessage : session.name;
  const compact = title.replaceAll(/\s+/gu, " ").trim();
  return {
    date: session.modified.toISOString(),
    id: session.id,
    role: session.role,
    title: compact.length > 120 ? `${compact.slice(0, 119)}…` : compact,
  };
};

export const listResult = (
  sessions: z.infer<typeof savedSessions>,
  page: number,
) => {
  const total = sessions.length;
  const pages = Math.ceil(total / pageSize);
  const start = (page - 1) * pageSize;
  const rows = sessions
    .toSorted(
      (a, b) =>
        b.modified.getTime() - a.modified.getTime() || b.id.localeCompare(a.id),
    )
    .slice(start, start + pageSize)
    .map(row);
  const text = [{ page, pages, total }, ...rows]
    .map((item) => JSON.stringify(item))
    .join("\n");
  const summary = `Page ${page} · ${total} ${total === 1 ? "session" : "sessions"}`;
  return result(text, false, { label: "List", summary });
};
