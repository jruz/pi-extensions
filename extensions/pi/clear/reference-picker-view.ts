import type { Theme } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { referenceAge } from "../../clear/reference.ts";
import type { ReferenceOption } from "../../clear/reference.types.ts";

export const renderReferenceRows = (
  options: readonly ReferenceOption[],
  selectedId: string | undefined,
  width: number,
  now: number,
  theme: Theme,
): string[] => {
  if (options.length === 0) return [theme.fg("muted", "No matching sessions")];
  const selectedIndex = options.findIndex((option) => option.id === selectedId);
  const boundedStart = Math.min(selectedIndex - 4, options.length - 8);
  const start = Math.max(0, boundedStart);
  const visible = options.slice(start, start + 8);
  const ages = visible.map((option) => referenceAge(option.modified, now));
  const ageWidths = ages.map((age) => visibleWidth(age));
  const dateWidth = Math.max(...ageWidths);
  const titleWidth = Math.max(1, width - dateWidth - 4);
  const rows = visible.map((option) => {
    const title = truncateToWidth(option.label, titleWidth, "…");
    const titleColumns = visibleWidth(title);
    const gap = " ".repeat(titleWidth - titleColumns + 2);
    const selected = option.id === selectedId;
    const main = `${selected ? "→ " : "  "}${title}`;
    const primary = selected ? theme.fg("accent", main) : main;
    const age = referenceAge(option.modified, now);
    const secondary = theme.fg("muted", age);
    return `${primary}${gap}${secondary}`;
  });
  if (options.length <= 8) return rows;
  const position = theme.fg(
    "dim",
    `  (${selectedIndex + 1}/${options.length})`,
  );
  return [...rows, position];
};
