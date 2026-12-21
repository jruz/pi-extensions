import {
  DynamicBorder,
  getSelectListTheme,
  type ExtensionCommandContext,
} from "@earendil-works/pi-coding-agent";
import { Input, SelectList, truncateToWidth } from "@earendil-works/pi-tui";
import { matchingReferences } from "../../clear/reference.ts";
import type { ReferenceOption } from "../../clear/reference.types.ts";
import { renderReferenceRows } from "./reference-picker-view.ts";

export const pickReference = async (
  options: readonly ReferenceOption[],
  ctx: ExtensionCommandContext,
): Promise<string | undefined> => {
  if (ctx.mode !== "tui") {
    const labels = options.map(
      (option, index) => `${index + 1}. ${option.label}`,
    );
    const selected = await ctx.ui.select("Reference a session", labels);
    if (selected === undefined) return undefined;
    const index = labels.indexOf(selected);
    const session = options[index];
    if (session === undefined) throw new Error("Selected session not found");
    return session.id;
  }
  return ctx.ui.custom<string | undefined>((tui, theme, keybindings, done) => {
    const input = new Input({
      placeholder: "Type a session title…",
      prompt: "Search: ",
    });
    const border = new DynamicBorder((text) => theme.fg("muted", text));
    const createList = (matches: readonly ReferenceOption[]) => {
      const items = matches.map((option) => ({
        label: option.label,
        value: option.id,
      }));
      const listTheme = getSelectListTheme();
      const list = new SelectList(items, 8, listTheme);
      list.onSelect = (item) => {
        done(item.value);
      };
      list.onCancel = () => {
        done(undefined);
      };
      return list;
    };
    const resources = { list: createList(options) };
    return {
      capturesViewportInput: true,
      get focused() {
        return input.focused;
      },
      set focused(value: boolean) {
        input.focused = value;
      },
      handleInput(data: string) {
        resources.list.handleInput(data);
        if (
          keybindings.matches(data, "tui.select.confirm") ||
          keybindings.matches(data, "tui.select.cancel")
        )
          return;
        const previous = input.getValue();
        input.handleInput(data);
        const query = input.getValue();
        if (query !== previous) {
          const matches = matchingReferences(options, query);
          resources.list = createList(matches);
        }
        tui.requestRender();
      },
      invalidate() {
        input.invalidate();
        resources.list.invalidate();
        border.invalidate();
      },
      render(width: number) {
        const panelWidth = Math.min(width, 88);
        const contentWidth = Math.max(1, panelWidth - 4);
        const query = input.getValue();
        const matches = matchingReferences(options, query);
        const count = matches.length;
        const title = theme.fg("accent", "Reference a session");
        const summary =
          query.trim() === ""
            ? `${options.length} sessions · most recent first`
            : `${count} of ${options.length} sessions`;
        const status = theme.fg("muted", summary);
        const selected = resources.list.getSelectedItem();
        const now = Date.now();
        const rows = renderReferenceRows(
          matches,
          selected?.value,
          contentWidth,
          now,
          theme,
        );
        const hint = theme.fg(
          "dim",
          "↑↓ navigate · enter reference · esc cancel",
        );
        const lines = [
          ...border.render(contentWidth),
          title,
          status,
          "",
          ...input.render(contentWidth),
          "",
          ...rows,
          "",
          hint,
          ...border.render(contentWidth),
        ];
        return lines.map((line) => {
          const clipped = truncateToWidth(line, contentWidth);
          return `  ${clipped}`;
        });
      },
    };
  });
};
