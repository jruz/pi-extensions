import { createSubagents } from "./channels.ts";
import { openWorker } from "./worker.ts";

export { registerSubagents } from "./channels.ts";

export default createSubagents((cwd, role, publish, createRuntime) =>
  openWorker(cwd, role, createRuntime, publish),
);
