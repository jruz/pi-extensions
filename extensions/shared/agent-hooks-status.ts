import * as core from "../../gleam/build/dev/javascript/activity/shared_hooks.mjs";
import type {
  HookStatus,
  HookStatusContext,
  Schedule,
  Cancel,
} from "./agent-hooks-status.types.ts";
export type { HookStatus } from "./agent-hooks-status.types.ts";
export const createHookStatus = <Timer>(
  schedule: Schedule<Timer>,
  cancel: Cancel<Timer>,
): HookStatus => {
  const state: { session: core.Session$; timer?: Timer } = {
    session: core.Session$Session(0, false),
  };
  const dispatch = (event: core.Event$, ctx?: HookStatusContext): void => {
    const [session, effect] = core.update(state.session, event);
    state.session = session;
    if (core.Effect$isIgnore(effect)) return;
    if (state.timer !== undefined && !core.Event$isExpire(event))
      cancel(state.timer);
    delete state.timer;
    if (ctx === undefined) return;
    if (!core.Effect$isDisplay(effect)) {
      ctx.ui.setStatus(core.key, "");
      return;
    }
    const status = core.Effect$Display$1(effect);
    const pending = core.Status$isPending(status);
    const resultColor = core.Status$isSuccess(status) ? "success" : "error";
    const color = pending ? "warning" : resultColor;
    const symbol = core.Effect$Display$2(effect);
    const label =
      core.Effect$Display$0(effect) + ctx.ui.theme.fg(color, symbol);
    ctx.ui.setStatus(core.key, label);
    if (pending) return;
    const id = core.Session$Session$generation(session);
    const expire = core.Event$Expire(id);
    state.timer = schedule(() => {
      dispatch(expire, ctx);
    }, core.duration);
  };
  const show = (
    ctx: HookStatusContext,
    id: number,
    name: string,
    status: core.Status$,
  ) => {
    const event = core.Event$Show(id, name, status);
    dispatch(event, ctx);
  };
  const start = core.Event$Start();
  const shutdown = core.Event$Shutdown();
  const pending = core.Status$Pending();
  return {
    currentGeneration: () => core.Session$Session$generation(state.session),
    isSessionActive: (id) => core.active(state.session, id),
    showPending: (ctx, id, name) => {
      show(ctx, id, name, pending);
    },
    showResult: (ctx, id, name, status) => {
      const result =
        status === "success" ? core.Status$Success() : core.Status$Failure();
      show(ctx, id, name, result);
    },
    startSession: (ctx) => {
      dispatch(start, ctx);
    },
    stopSession: () => {
      dispatch(shutdown);
    },
  };
};
