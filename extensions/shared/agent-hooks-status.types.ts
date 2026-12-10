type HookStatusColor = "error" | "success" | "warning";

type HookStatusTheme = Readonly<{
  fg: (color: HookStatusColor, text: string) => string;
}>;

export type HookStatusContext = Readonly<{
  ui: Readonly<{
    theme: HookStatusTheme;
    setStatus: (key: string, value: string) => void;
  }>;
}>;

export type HookStatus = Readonly<{
  startSession: (ctx: HookStatusContext) => void;
  stopSession: () => void;
  currentGeneration: () => number;
  isSessionActive: (generation: number) => boolean;
  showPending: (
    ctx: HookStatusContext,
    generation: number,
    name: string,
  ) => void;
  showResult: (
    ctx: HookStatusContext,
    generation: number,
    name: string,
    status: "success" | "failure",
  ) => void;
}>;

export type Schedule<Timer> = (callback: () => void, duration: number) => Timer;
export type Cancel<Timer> = (timer: Timer) => void;
