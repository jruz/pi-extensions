import { homedir } from "node:os";
import { resolvePiLogDirectory } from "./log-directory.ts";

const HOME_DIRECTORY = homedir();

export const PI_LOG_DIRECTORY = resolvePiLogDirectory(
  process.env["XDG_STATE_HOME"],
  HOME_DIRECTORY,
);
