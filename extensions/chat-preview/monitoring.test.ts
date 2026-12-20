import { describe, expect, it } from "vitest";
import { visibleWidth } from "@earendil-works/pi-tui";
import {
  monitoringPreviewCard,
  monitoringSample,
  type MonitoringPreview,
} from "./monitoring.ts";
import {
  renderNoticeCards,
  type ToolCardTheme as CardTheme,
} from "../pi/shared/tool-card-rendering.ts";

const renderMonitoringPreview = (
  preview: MonitoringPreview,
  theme: CardTheme,
) => renderNoticeCards([monitoringPreviewCard(preview)], theme, 1);
const monitoringLines = (preview: MonitoringPreview, theme: CardTheme) =>
  renderMonitoringPreview(preview, theme).render(120);

const theme: CardTheme = {
  bg: (_color, text) => text,
  bold: (text) => text,
  fg: (color, text) => `[${color}]${text}`,
};

describe("monitoring-error preview", () => {
  it("distinguishes a stopped monitor from a failed build", () => {
    const lines = monitoringLines(monitoringSample, theme);
    const text = lines.join("\n");
    expect(text).toContain("Monitoring stopped");
    expect(text).toContain("Request timed out");
    expect(text).toContain("#42 running");
    expect(text).toContain("may be stale");
    expect(text).not.toContain("· Failed");
    expect(text).toContain("View current status:");
    expect(text).not.toContain("(terminal)");
    expect(text).toContain(
      "woodpecker-cli pipeline ls 'owner/repo' --branch 'main' --limit 1",
    );
    expect(text).toContain("Resume monitoring:");
    expect(text).not.toContain("(agent tool)");
    expect(text).toContain(
      'woodpecker_watch({"branch":"main","repo":"owner/repo"})',
    );
    expect(text).toContain("Sample data");
  });

  it("does not invent a pipeline when no snapshot exists", () => {
    const lines = monitoringLines(
      { ...monitoringSample, lastPipeline: null },
      theme,
    );
    const text = lines.join("\n");
    expect(text).toContain("No last-known pipeline status available");
    expect(text).not.toContain("#42");
  });

  it("wraps the card within the terminal width", () => {
    const card = renderMonitoringPreview(monitoringSample, theme);
    const lines = card.render(40);
    const widths = lines.map(visibleWidth);
    const withinWidth = widths.every((width) => width <= 40);
    expect(withinWidth).toBe(true);
  });
});
