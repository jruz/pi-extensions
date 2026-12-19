import * as core from "../../gleam/build/dev/javascript/activity/shared.mjs";
import { isAbsolute, resolve } from "node:path";
export const resolvePiLogDirectory = (
  xdgStateHome: string | undefined,
  homeDirectory: string,
) => {
  const state = xdgStateHome === undefined ? "" : xdgStateHome;
  const absolute = isAbsolute(state);
  const path = core.log_directory(state, absolute, homeDirectory);
  return resolve(path);
};
