import { registerWoodpecker } from "../pi/woodpecker/channels.ts";
import { schedulePoll } from "./watches.ts";

export {
  changedPipelines,
  formatPipeline,
  formatPipelineLocation,
} from "./client.ts";
export { selectErrorLines } from "./diagnostics.ts";
export default registerWoodpecker.bind(null, schedulePoll);
