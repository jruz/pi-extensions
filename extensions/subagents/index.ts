import { createSubagents } from "../pi/subagents/channels.ts";
import { openWorker } from "./worker.ts";

export { registerSubagents } from "../pi/subagents/channels.ts";

export default createSubagents((cwd, role, publish, createRuntime) =>
  openWorker(cwd, role, createRuntime, publish),
);
