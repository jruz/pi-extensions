export type SettledTurnEntry = Readonly<{
  type: string;
  message?: Readonly<{
    role: string;
    stopReason?: string;
  }>;
}>;
