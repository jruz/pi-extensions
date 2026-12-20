import { registerWoodpecker } from "../pi/woodpecker/channels.ts";
import { schedulePoll } from "./watches.ts";

export default registerWoodpecker.bind(null, schedulePoll);
