import type { z } from "zod";
import type { visibilityLevel } from "../shared/compact-call.ts";

type Level = z.infer<typeof visibilityLevel>;
type VisibleLevel = Exclude<Level, 0>;

export type VisibilityAction = Level | "toggle";
export type Visibility =
  | Readonly<{ level: 0; restore: VisibleLevel }>
  | Readonly<{ level: VisibleLevel }>;
