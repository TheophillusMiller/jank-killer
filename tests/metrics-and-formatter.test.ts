import { describe, expect, it } from "vitest";
import {
  classifyEngineStatus,
  computeEngineDelta,
  computeFrameStats,
  estimateTokens,
  formatAuditReport,
  rankHazards,
  summarizeCompareVerdict,
} from "../src/index.js";
import type { AuditReport } from "../src/index.js";

describe("metrics & frame timing math", () => {
  it("computes fps, percentiles, dropped frames, jank frames, long tasks, and CLS", () => {
    // 10 frames: eight ~16.6ms (60fps), one 28ms (dropped >16.7), one 64ms (dropped & jank >50)
    const deltas = [16.6, 16.6, 16.6, 16.6, 16.6, 16.6, 16.6, 16.6, 28, 64];
    const stats = computeFrameStats(deltas, [55, 72.4], 0.0412);

    expect(stats.frameCount).toBe(10);
    expect(stats.avgMs).toBe(22.5);
    expect(stats.fps).toBe(44.5);
    expect(stats.p50Ms).toBe(16.6);
    expect(stats.p95Ms).toBe(47.8);
    expect(stats.maxMs).toBe(64);
    expect(stats.droppedFramesOver16ms).toBe(2);
    expect(stats.jankFramesOver50ms).toBe(1);
    expect(stats.longTaskCount).toBe(2);
    expect(stats.longTaskTotalMs).toBe(127.4);
    expect(stats.cls).toBe(0.041);
  });

  it("handles empty or invalid frame deltas cleanly", () => {
    const stats = computeFrameStats([0, -5, Number.NaN], [], -1);
    expect(stats.frameCount).toBe(0);
    expect(stats.fps).toBe(0);
    expect(stats.p95Ms).toBe(0);
    expect(stats.cls).toBe(0);
    expect(classifyEngineStatus(stats)).toBe("critical");
  });

  it("classifies engine status accurately as ok, janky, or critical", () => {
    const smooth = computeFrameStats(Array(60).fill(16.6), [], 0);
    expect(classifyEngineStatus(smooth)).toBe("ok");

    const janky = computeFrameStats([...Array(40).fill(16.6), ...Array(15).fill(26)], [], 0);
    expect(classifyEngineStatus(janky)).toBe("janky");

    const critical = computeFrameStats([...Array(20).fill(16.6), 55, 62, 110], [], 0.1);
    expect(classifyEngineStatus(critical)).toBe("critical");
  });

  it("computes compare verdicts for improved, regressed, and neutral deltas", () => {
    const base = computeFrameStats(Array(50).fill(25), [], 0); // 40 fps, p95 25ms
    const better = computeFrameStats(Array(50).fill(16.6), [], 0); // 60.2 fps, p95 16.6ms
    const worse = computeFrameStats(Array(50).fill(40), [], 0); // 25 fps, p95 40ms
    const same = computeFrameStats(Array(50).fill(24.8), [], 0); // 40.3 fps, p95 24.8ms

    const dBetter = computeEngineDelta("chromium", base, better);
    expect(dBetter.verdict).toBe("improved");
    expect(dBetter.fpsDelta).toBeGreaterThan(15);

    const dWorse = computeEngineDelta("firefox", base, worse);
    expect(dWorse.verdict).toBe("regressed");
    expect(dWorse.p95DeltaMs).toBeGreaterThan(10);

    const dSame = computeEngineDelta("chromium", base, same);
    expect(dSame.verdict).toBe("neutral");

    expect(summarizeCompareVerdict([dBetter, dWorse])).toBe("regressed");
    expect(summarizeCompareVerdict([dBetter, dSame])).toBe("improved");
    expect(summarizeCompareVerdict([dSame])).toBe("neutral");
  });
});

describe("hazard ranking & token-budget formatter", () => {
  it("deduplicates hazards and ranks critical/both above lower severities", () => {
    const ranked = rankHazards([
      {
        category: "heavy-paint-effect",
        severity: "medium",
        engineImpact: "both",
        selector: "div.card",
        reason: "Multi-pass box shadow",
        suggestedFix: "Simplify shadow",
      },
      {
        category: "fixed-overlay",
        severity: "critical",
        engineImpact: "gecko",
        selector: "div.noise-overlay",
        dimensions: "1440x900",
        reason: "Full-viewport fixed overlay",
        suggestedFix: "Remove fixed fullscreen overlay",
      },
      {
        category: "fixed-overlay",
        severity: "high",
        engineImpact: "gecko",
        selector: "div.noise-overlay",
        dimensions: "1440x900",
        reason: "Duplicate lower severity",
        suggestedFix: "Remove fixed fullscreen overlay",
      },
    ]);

    expect(ranked).toHaveLength(2);
    expect(ranked[0]!.selector).toBe("div.noise-overlay");
    expect(ranked[0]!.severity).toBe("critical");
  });

  it("formats a dual-engine report with 6+ hazards under 700 estimated tokens", () => {
    const hazards = rankHazards(
      Array.from({ length: 8 }, (_, i) => ({
        category: "heavy-paint-effect" as const,
        severity: i < 2 ? ("critical" as const) : ("high" as const),
        engineImpact: i % 2 === 0 ? ("gecko" as const) : ("both" as const),
        selector: `section#hero-${i}.glass-panel.extra-long-class-name`,
        dimensions: "1440x900",
        reason: `Heavy backdrop-filter blur(24px) causes per-frame readback on scroll pass ${i}`,
        suggestedFix: `Replace backdrop-filter with semi-opaque surface and reduce blur radius`,
      })),
    );

    const report: AuditReport = {
      url: "https://example.com/",
      timestamp: "2026-12-17T00:00:00.000Z",
      viewport: { width: 1440, height: 900 },
      dpr: 1,
      scrollMode: "bidirectional",
      durationMs: 3500,
      engines: [
        {
          engine: "chromium",
          browserLabel: "Google Chrome",
          status: "janky",
          frames: computeFrameStats([...Array(40).fill(16.7), ...Array(10).fill(29)], [60], 0.01),
          cdp: {
            layoutCount: 4,
            recalcStyleCount: 24,
            paintCount: 18,
            scriptDurationMs: 112.4,
            layoutDurationMs: 14.2,
          },
        },
        {
          engine: "firefox",
          browserLabel: "Playwright Firefox",
          status: "critical",
          frames: computeFrameStats([...Array(25).fill(35), ...Array(5).fill(80)], [120], 0.02),
          gecko: {
            wheelEventsDispatched: 100,
            scrollDeltaPx: 4200,
            apzRiskCount: 1,
            webrenderRiskCount: 4,
          },
        },
      ],
      hazards,
      summary: {
        worstFps: 23.5,
        worstP95Ms: 80,
        totalHazards: hazards.length,
        criticalHazards: 2,
        status: "fail",
      },
    };

    const text = formatAuditReport(report);
    expect(text).toContain("| Engine | FPS | p50 | p95 | Max | Long Tasks | Paints | Recalcs | Status |");
    expect(text).toContain("| chromium |");
    expect(text).toContain("| firefox |");
    expect(estimateTokens(text)).toBeLessThan(700);
  });
});
