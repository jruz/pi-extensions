import { createSubagents } from "./channels.ts";
import { openWorker } from "./worker.ts";

export { registerSubagents } from "./channels.ts";

export default createSubagents((cwd, role, publish) =>
  openWorker(cwd, role, undefined, publish),
);
