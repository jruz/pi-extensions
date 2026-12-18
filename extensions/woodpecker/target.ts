import * as core from "../../gleam/build/dev/javascript/activity/woodpecker.mjs";
import { z } from "zod";

const commitSchema = z.string().regex(/^[a-f0-9]{40}$/);

export const watchTargetSchema = z
  .union([
    z.object({ branch: z.string().min(1), commit: z.never().optional() }),
    z.object({ branch: z.never().optional(), commit: commitSchema }),
  ])
  .transform((input) => {
    if (input.branch !== undefined)
      return { kind: "branch" as const, value: input.branch };
    return { kind: "commit" as const, value: input.commit };
  });

export type WatchTarget = Readonly<z.infer<typeof watchTargetSchema>>;

export const toTarget = (target: WatchTarget) =>
  target.kind === "branch"
    ? core.Target$Branch(target.value)
    : core.Target$Commit(target.value);
export const subscriptionKey = (repo: string, target: WatchTarget) => {
  const filter = toTarget(target);
  return core.subscription_key(repo, filter);
};
export const pipelineQuery = (target: WatchTarget) => {
  const filter = toTarget(target);
  return core.query(filter);
};
