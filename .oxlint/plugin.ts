import { definePlugin } from "@oxlint/plugins";
import noComments from "./no-comments.ts";
import noEnums from "./no-enums.ts";
import toolCardBoundary from "./tool-card-boundary.ts";

const plugin = definePlugin({
  meta: { name: "local" },
  rules: {
    "no-comments": noComments,
    "no-enums": noEnums,
    "tool-card-boundary": toolCardBoundary,
  },
});

export default plugin;
