import { createSubagents } from "../pi/subagents/channels.ts";
import { openSubagent } from "./subagent.ts";

export { registerSubagents } from "../pi/subagents/channels.ts";

export default createSubagents((cwd, role, publish, createRuntime) =>
  openSubagent(cwd, role, createRuntime, publish),
);
