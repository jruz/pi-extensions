import { isAbsolute, resolve } from "node:path";

export const resolvePiLogDirectory = (
  xdgStateHome: string | undefined,
  homeDirectory: string,
): string => {
  if (xdgStateHome !== undefined && isAbsolute(xdgStateHome)) {
    return resolve(xdgStateHome, "pi", "log");
  }
  return resolve(homeDirectory, ".local", "state", "pi", "log");
};
