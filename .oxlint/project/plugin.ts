import { definePlugin } from "@oxlint/plugins";
import toolCardBoundary from "./tool-card-boundary.ts";
import piBoundary from "./pi-boundary.ts";
import diagnosticOutput from "./diagnostic-output.ts";

const plugin = definePlugin({
  meta: { name: "project" },
  rules: {
    "diagnostic-output": diagnosticOutput,
    "pi-boundary": piBoundary,
    "tool-card-boundary": toolCardBoundary,
  },
});

export default plugin;
