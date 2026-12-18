export type Request = Readonly<{
  provider: string;
  cached: boolean;
  timestamp: number;
}>;

export type Countdown = Readonly<
  | { state: "expired" }
  | { state: "waiting"; delay: number }
  | { state: "warning"; delay: number; minutes: number }
>;
