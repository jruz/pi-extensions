import { definePlugin } from "@oxlint/plugins";
import toolCardBoundary from "./tool-card-boundary.ts";

const plugin = definePlugin({
  meta: { name: "project" },
  rules: {
    "tool-card-boundary": toolCardBoundary,
  },
});

export default plugin;
