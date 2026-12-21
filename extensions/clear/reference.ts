import type { ReferenceOption, ReferenceSession } from "./reference.types.ts";

export const referencePrompt = (sessionId: string): string =>
  `Use the referenced session as context. Read it with:\n\`agent-sessions read ${sessionId} --jsonl\``;

export const continuationPrompt = (sessionId: string): string =>
  `Continue the previous session. Read it with:\n\`agent-sessions read ${sessionId} --jsonl\``;

export const referenceOptions = (
  sessions: readonly ReferenceSession[],
  currentId: string,
): readonly ReferenceOption[] =>
  sessions
    .filter((session) => session.id !== currentId)
    .toSorted(
      (left, right) => right.modified.getTime() - left.modified.getTime(),
    )
    .map((session) => {
      const title =
        session.name === undefined ? session.firstMessage : session.name;
      return {
        id: session.id,
        label: title.replaceAll(/\s+/gu, " ").trim(),
        modified: session.modified.getTime(),
      };
    });

export const matchingReferences = (
  options: readonly ReferenceOption[],
  query: string,
): readonly ReferenceOption[] => {
  const terms = query.toLowerCase().trim().split(/\s+/u);
  return options.filter((option) => {
    const searchable = `${option.label} ${option.id}`.toLowerCase();
    return terms.every((term) => searchable.includes(term));
  });
};

export const referenceAge = (modified: number, now: number): string => {
  const minutes = Math.floor(Math.max(0, now - modified) / 60_000);
  if (minutes === 0) return "just now";
  const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  const days = Math.floor(hours / 24);
  if (days < 30) return relative.format(-days, "day");
  if (days < 365) return relative.format(-Math.floor(days / 30), "month");
  return relative.format(-Math.floor(days / 365), "year");
};
