import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createWatchEffects } from "../../extensions/pi/woodpecker/effects.ts";

export default (pi: ExtensionAPI): void => {
  pi.registerCommand("diagnostic-output", {
    description: "Exercise the monitor diagnostic reporter",
    handler: (_args, ctx) => {
      const effects = createWatchEffects(pi, ctx, () => undefined)(
        "diagnostic-check",
        "owner/repo",
        new AbortController(),
      );
      effects.reportFailure(new Error("synthetic notice failure"));
      return Promise.resolve();
    },
  });
};
