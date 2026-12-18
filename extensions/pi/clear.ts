import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import * as core from "../../gleam/build/dev/javascript/activity/session_commands.mjs";

export default function clear(pi: ExtensionAPI): void {
  const commands = core.commands();
  [...commands].forEach((command) => {
    const name = core.Command$Command$name(command);
    const description = core.Command$Command$description(command);
    const event = core.Command$Command$event(command);
    pi.registerCommand(name, {
      description,
      handler: async (_args, ctx) => {
        const effect = core.update(event, () =>
          ctx.sessionManager.getSessionId(),
        );
        if (core.Effect$isStartEmpty(effect)) {
          await ctx.newSession();
          return;
        }
        const prompt = core.Effect$StartWithMessage$prompt(effect);
        await ctx.newSession({
          withSession: async (replacement) => {
            await replacement.sendUserMessage(prompt);
          },
        });
      },
    });
  });
}
