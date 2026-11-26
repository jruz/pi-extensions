import type {
  ExtensionAPI,
  ExtensionContext,
  ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Box, Text, type Component } from "@earendil-works/pi-tui";

type CallRenderer = NonNullable<ToolRenderers["renderCall"]>;
type ResultRenderer = NonNullable<ToolRenderers["renderResult"]>;
type RenderContext = Parameters<CallRenderer>[2];
type Row = {
  call: Component | undefined;
  frame: Box | undefined;
  redraw: () => void;
  result: Component | undefined;
};

const empty: Component = { invalidate: () => undefined, render: () => [] };
const command = "toggle-tools";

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
  let hidden = false;
  let rows = new WeakMap<object, Row>();
  const redraw = new Set<WeakRef<Row>>();

  pi.on("session_shutdown", () => {
    hidden = false;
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
                redraw: ctx.invalidate,
                result: undefined,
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
        return gated(visible, () => hidden);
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
        updateFrame(row, theme, ctx);
        return row.frame === undefined ? gated(component, () => hidden) : empty;
      },
      renderShell: "self",
    };
  });

  const description = "Hide or restore agent tool text";
  const toggle = (ctx: ExtensionContext): void => {
    if (ctx.mode !== "tui") return;
    hidden = !hidden;
    redraw.forEach((reference) => {
      const row = reference.deref();
      if (row === undefined) redraw.delete(reference);
      else row.redraw();
    });
    ctx.ui.setStatus(command, hidden ? "Tool text hidden" : undefined);
  };

  pi.registerShortcut("alt+o", { description, handler: toggle });
  pi.registerCommand(command, {
    description,
    handler: (_args, ctx) => {
      toggle(ctx);
      return Promise.resolve();
    },
  });
}
