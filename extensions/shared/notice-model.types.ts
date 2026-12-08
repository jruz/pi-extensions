import type { Notice, NoticeIdentity } from "./notice.types.ts";

export type NoticeSource = Readonly<{
  customType: string;
  source: string;
  consumed: readonly string[];
  pending?: Notice;
}>;

export type NoticeOutcome = "completed" | "aborted" | "error";

export type NoticeModel = Readonly<{
  sources: readonly NoticeSource[];
  outcome: NoticeOutcome;
  wake: "idle" | "scheduled";
}>;

export type NoticeMsg =
  | Readonly<{ type: "publish"; notice: Notice; idle: boolean }>
  | Readonly<{
      type: "acknowledge";
      customType: string;
      identity: NoticeIdentity;
    }>
  | Readonly<{ type: "invalidate"; customType: string; source: string }>
  | Readonly<{ type: "delivered"; notice: Notice }>
  | Readonly<{ type: "reset"; customType: string }>
  | Readonly<{ type: "boundary"; outcome: NoticeOutcome }>
  | Readonly<{ type: "schedule" | "wake"; idle: boolean }>
  | Readonly<{ type: "cancel" }>;

export type NoticeEffect =
  | Readonly<{
      type: "archive" | "send" | "continue";
      notices: readonly Notice[];
    }>
  | Readonly<{ type: "schedule" | "cancel" }>;

export type NoticeTransition = Readonly<{
  model: NoticeModel;
  effects: readonly NoticeEffect[];
}>;
