import { createEventBus } from "@earendil-works/pi-coding-agent";
import { afterEach, expect, it, vi } from "vitest";
import { createWatchEffects } from "../pi/woodpecker/effects.ts";

afterEach(() => {
  vi.restoreAllMocks();
});

const message =
  "woodpecker: monitor cleanup or notification failed: notice unavailable";

it.each([
  { hasUI: true, notifications: [[message, "error"]], warnings: [] },
  { hasUI: false, notifications: [], warnings: [[message]] },
])(
  "reports monitor failures with hasUI=$hasUI",
  ({ hasUI, notifications, warnings }) => {
    const notify =
      vi.fn<Parameters<typeof createWatchEffects>[1]["ui"]["notify"]>();
    const warning = vi
      .spyOn(process, "emitWarning")
      .mockImplementation(() => undefined);
    const send = vi.fn<Parameters<typeof createWatchEffects>[2]>();
    const effects = createWatchEffects(
      {
        events: createEventBus(),
        exec: vi.fn<Parameters<typeof createWatchEffects>[0]["exec"]>(),
      },
      {
        hasUI,
        ui: {
          notify,
          setStatus:
            vi.fn<
              Parameters<typeof createWatchEffects>[1]["ui"]["setStatus"]
            >(),
          theme: { fg: (_color, content) => content },
        },
      },
      send,
    )("watch", "owner/repo", new AbortController());

    effects.reportFailure(new Error("notice unavailable"));

    expect(notify.mock.calls).toEqual(notifications);
    expect(warning.mock.calls).toEqual(warnings);
  },
);
