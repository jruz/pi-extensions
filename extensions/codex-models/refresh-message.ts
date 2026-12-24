import { isDeepStrictEqual, stripVTControlCharacters } from "node:util";
import type { CatalogModel } from "./catalog.types.ts";

const name = (model: CatalogModel) =>
  stripVTControlCharacters(model.name).replaceAll(/\s+/gu, " ").trim();

const tokens = (value: number) =>
  value % 1000 === 0 ? `${value / 1000}k` : String(value);

const updateLine = (before: CatalogModel, after: CatalogModel) => {
  const title =
    before.name === after.name
      ? name(after)
      : `${name(before)} → ${name(after)}`;
  if (before.contextWindow !== after.contextWindow)
    return `  ${title}  ${tokens(before.contextWindow)} → ${tokens(after.contextWindow)} context`;
  if (before.name !== after.name) return `  ${title}`;
  return `  ${title}  metadata updated`;
};

export const refreshMessage = (
  previous: readonly CatalogModel[],
  current: readonly CatalogModel[],
): string => {
  const before = new Map(previous.map((model) => [model.id, model]));
  const after = new Map(current.map((model) => [model.id, model]));
  const added = current.filter((model) => !before.has(model.id));
  const removed = previous.filter((model) => !after.has(model.id));
  const updated = current.flatMap((model) => {
    const old = before.get(model.id);
    if (old === undefined || isDeepStrictEqual(old, model)) return [];
    return [updateLine(old, model)];
  });
  const available = `${current.length} available`;
  const counts = [
    { count: added.length, label: "added" },
    { count: removed.length, label: "removed" },
    { count: updated.length, label: "updated" },
  ]
    .filter(({ count }) => count > 0)
    .map(({ count, label }) => `${count} ${label}`);
  if (counts.length === 0) return `Codex models up to date · ${available}`;
  const header = ["Codex models refreshed", available, ...counts].join(" · ");
  return [
    header,
    ...added.map((model) => `  + ${name(model)}`),
    ...removed.map((model) => `  - ${name(model)}`),
    ...updated,
  ].join("\n");
};
