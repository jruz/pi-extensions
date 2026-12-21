import type {
  ExtensionAPI,
  ExtensionContext,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Box, Text, type Component } from "@earendil-works/pi-tui";
import { summary } from "./shared/tool-card-rendering.ts";
import { nestedCall } from "../shared/tool-card.types.ts";
import { z } from "zod";
import {
  argumentLabel,
  previewLabel,
  visibilityEvent,
} from "../shared/compact-call.ts";

import {
  initialVisibility,
  updateVisibility,
} from "../tool-visibility/model.ts";
import type { VisibilityAction } from "../tool-visibility/model.types.ts";

type CallRenderer = NonNullable<ToolRenderers["renderCall"]>;
type ResultRenderer = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<CallRenderer>[2];
type Row = {
  call: Component | undefined;
  nested: Component;
  summary: Component;
  frame: Box | undefined;
  redraw: () => void;
  result: Component | undefined;
};

const empty: Component = { invalidate: () => undefined, render: () => [] };
const command = "toggle-tools";

const nestedResult = z
  .object({ calls: z.array(nestedCall).readonly() })
  .readonly();

const fallbackCall = (name: string, args: unknown): Component => {
  const summary = args === undefined ? name : `${name} ${JSON.stringify(args)}`;
  return new Text(summary, 0, 0);
};

const fallbackResult: ResultRenderer = (result, options) => {
  const text = result.content.flatMap((part) =>
    part.type === "text" ? [part.text] : [],
  );
  const lines = text.join("\n").split("\n");
  const preview = options.expanded ? lines : lines.slice(0, 10);
  const remaining = lines.length - preview.length;
  const visible =
    remaining > 0 ? [...preview, `… (${remaining} more lines)`] : preview;
  const rendered = visible.join("\n");
  return rendered.length === 0 ? empty : new Text(rendered, 0, 0);
};

const updateFrame = (
  row: Row,
  theme: Parameters<CallRenderer>[1],
  ctx: RenderContext,
): void => {
  const { call, frame, result } = row;
  if (frame === undefined) return;
  const finalColor = ctx.isError ? "toolErrorBg" : "toolSuccessBg";
  const color = ctx.isPartial ? "toolPendingBg" : finalColor;
  frame.setPaddingX(ctx.outputPad);
  frame.setBgFn((text) => theme.bg(color, text));
  frame.clear();
  if (call !== undefined) frame.addChild(call);
  if (result !== undefined) frame.addChild(result);
};

const gated = (component: Component, isHidden: () => boolean): Component => ({
  handleMouse: (event) =>
    isHidden() ? undefined : component.handleMouse?.(event),
  invalidate: () => {
    component.invalidate();
  },
  render: (width) => (isHidden() ? [] : component.render(width)),
});

export default function toolVisibility(pi: ExtensionAPI): void {
  let view = initialVisibility;
  const hideFull = () => view.level !== 2;
  let rows = new WeakMap<object, Row>();
  const redraw = new Set<WeakRef<Row>>();

  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode === "tui") ctx.ui.setHiddenThinkingLabel();
    pi.events.emit(visibilityEvent, initialVisibility.level);
  });
  pi.on("session_shutdown", () => {
    view = initialVisibility;
    rows = new WeakMap();
    redraw.clear();
  });

  pi.registerToolRenderer((name, next) => {
    const original = next();
    const call = original?.renderCall;
    const result = original?.renderResult;
    return {
      renderCall: (args, theme, ctx) => {
        const state: unknown = ctx.state;
        if (typeof state !== "object" || state === null)
          throw new Error("tool renderer state is not an object");
        const existing = rows.get(state);
        if (existing === undefined && ctx.executionStarted)
          return call === undefined ? empty : call(args, theme, ctx);
        const row =
          existing === undefined
            ? {
                call: undefined,
                frame: original?.renderShell === "self" ? undefined : new Box(),
                nested: empty,
                redraw: ctx.invalidate,
                result: undefined,
                summary: empty,
              }
            : existing;
        if (existing === undefined) {
          rows.set(state, row);
          const reference = new WeakRef(row);
          redraw.add(reference);
        }
        const innerContext = { ...ctx, lastComponent: row.call };
        const component =
          call === undefined
            ? fallbackCall(name, args)
            : call(args, theme, innerContext);
        row.call = component;
        updateFrame(row, theme, ctx);
        const visible = row.frame === undefined ? component : row.frame;
        const status = ctx.isError ? "error" : "ok";
        row.summary =
          name === "codemode"
            ? new Text(theme.fg("toolTitle", "code"), ctx.outputPad, 0)
            : summary(
                [
                  {
                    args: argumentLabel(args),
                    durationMs: ctx.durationMs,
                    name,
                    status: ctx.isPartial ? "running" : status,
                  },
                ],
                theme,
                ctx.outputPad,
              );
        const full = gated(visible, hideFull);
        return {
          ...full,
          render: (width) =>
            view.level === 1
              ? [...row.summary.render(width), ...row.nested.render(width)]
              : full.render(width),
        };
      },
      renderResult: (value, options, theme, ctx) => {
        const state: unknown = ctx.state;
        if (typeof state !== "object" || state === null)
          throw new Error("tool renderer state is not an object");
        const row = rows.get(state);
        if (row === undefined)
          return result === undefined
            ? empty
            : result(value, options, theme, ctx);
        const render = result === undefined ? fallbackResult : result;
        const innerContext = { ...ctx, lastComponent: row.result };
        const component = render(value, options, theme, innerContext);
        row.result = component;
        if (name === "codemode") {
          const calls =
            value.details === undefined
              ? []
              : nestedResult.parse(value.details).calls;
          const labels = calls.map((call) => ({
            ...call,
            args: previewLabel(call.args),
          }));
          const padding = ctx.outputPad;
          const nested = new Box(0, 0);
          const children = summary(labels, theme, padding);
          nested.addChild(children);
          if (ctx.isError) {
            const output = value.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n");
            const message = output
              .split("Script error:\n")
              .at(-1)
              ?.split("\n")[0];
            const error = message ? `✗ script  ${message}` : "✗ script";
            nested.addChild(new Text(theme.fg("error", error), padding, 0));
          }
          row.nested = nested;
        }
        updateFrame(row, theme, ctx);
        return row.frame === undefined ? gated(component, hideFull) : empty;
      },
      renderShell: "self",
    };
  });

  const description = "Hide or restore agent tool text";
  const select = (ctx: ExtensionContext, action: VisibilityAction): void => {
    if (ctx.mode !== "tui") return;
    const next = updateVisibility(view, action);
    pi.events.emit(visibilityEvent, next.level);
    view = next;
    ctx.ui.setHiddenThinkingLabel(view.level === 0 ? "" : undefined);
    redraw.forEach((reference) => {
      const row = reference.deref();
      if (row === undefined) redraw.delete(reference);
      else row.redraw();
    });
    ctx.ui.setStatus(
      command,
      view.level === 0 ? "Tool text hidden" : undefined,
    );
  };

  const toggle = (ctx: ExtensionContext): void => {
    select(ctx, "toggle");
  };
  pi.registerShortcut("ctrl+0", {
    description: "Hide tools",
    handler: (ctx) => {
      select(ctx, 0);
    },
  });
  pi.registerShortcut("ctrl+1", {
    description: "Show tool calls only",
    handler: (ctx) => {
      select(ctx, 1);
    },
  });
  pi.registerShortcut("ctrl+2", {
    description: "Show tool calls and output",
    handler: (ctx) => {
      select(ctx, 2);
    },
  });
  pi.registerShortcut("alt+o", { description, handler: toggle });
  pi.registerCommand(command, {
    description,
    handler: (_args, ctx) => {
      toggle(ctx);
      return Promise.resolve();
    },
  });
}
