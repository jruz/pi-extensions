import { definePlugin } from "@oxlint/plugins";
import toolCardBoundary from "./tool-card-boundary.ts";
import piBoundary from "./pi-boundary.ts";

const plugin = definePlugin({
  meta: { name: "project" },
  rules: {
    "pi-boundary": piBoundary,
    "tool-card-boundary": toolCardBoundary,
  },
});

export default plugin;
