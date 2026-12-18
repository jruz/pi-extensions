import * as core from "../../gleam/build/dev/javascript/activity/woodpecker.mjs";
import { snapshot, type Pipeline } from "./client.ts";
import { toTarget, type WatchTarget } from "./target.ts";
export const formatWatchBaseline = (
  repo: string,
  target: WatchTarget,
  pipelines: readonly Pipeline[],
) => {
  const filter = toTarget(target);
  const values = snapshot(pipelines);
  return core.baseline(repo, filter, values);
};
