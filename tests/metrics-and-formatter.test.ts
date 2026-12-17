import { describe, expect, it } from "vitest";
import {
  analyzeBoxShadow,
  classifyAuditStatus,
  classifyEngineStatus,
  computeEngineDelta,
  computeFrameStats,
  estimateTokens,
  evaluateBoxShadowHazard,
  formatAuditReport,
  rankHazards,
  splitBoxShadowLayers,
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

  it("classifies high-FPS runs with 2 isolated 50ms+ frames as smooth while flagging sustained stalls", () => {
    const smoothHighFps = computeFrameStats([...Array(358).fill(8.2), 58, 72], [], 0);
    expect(smoothHighFps.frameCount).toBe(360);
    expect(smoothHighFps.fps).toBeGreaterThanOrEqual(115);
    expect(smoothHighFps.p95Ms).toBeLessThan(16);
    expect(smoothHighFps.longTaskCount).toBe(0);
    expect(smoothHighFps.jankFramesOver50ms).toBe(2);
    expect(classifyEngineStatus(smoothHighFps)).toBe("ok");
    expect(
      classifyAuditStatus(
        [
          {
            engine: "chromium",
            browserLabel: "Google Chrome",
            status: classifyEngineStatus(smoothHighFps),
            frames: smoothHighFps,
          },
        ],
        [],
      ),
    ).toBe("pass");

    const eightStalls = computeFrameStats(
      [...Array(352).fill(8.2), 58, 62, 68, 74, 56, 61, 65, 70],
      [],
      0,
    );
    expect(classifyEngineStatus(eightStalls)).toBe("janky");
    expect(
      classifyAuditStatus(
        [
          {
            engine: "chromium",
            browserLabel: "Google Chrome",
            status: classifyEngineStatus(eightStalls),
            frames: eightStalls,
          },
        ],
        [],
      ),
    ).toBe("warn");

    const sustainedCritical = computeFrameStats(
      [...Array(340).fill(8.2), ...Array(20).fill(62)],
      [],
      0,
    );
    expect(classifyEngineStatus(sustainedCritical)).toBe("critical");
    expect(
      classifyAuditStatus(
        [
          {
            engine: "chromium",
            browserLabel: "Google Chrome",
            status: classifyEngineStatus(sustainedCritical),
            frames: sustainedCritical,
          },
        ],
        [],
      ),
    ).toBe("fail");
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

  it("ignores Tailwind transparent ring/shadow stacks and 0px hairlines", () => {
    const tailwindCssStack = "0 0 #0000, 0 0 #0000, 0 0 0 1px rgb(255 255 255 / 0.1)";
    const computedChromeStack =
      "rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(0, 0, 0, 0) 0px 0px 0px 0px, rgba(255, 255, 255, 0.1) 0px 0px 0px 1px";

    expect(splitBoxShadowLayers(tailwindCssStack)).toHaveLength(3);
    expect(analyzeBoxShadow(tailwindCssStack)).toMatchObject({
      visibleBlurredCount: 0,
      maxBlurPx: 0,
      isHazard: false,
    });
    expect(evaluateBoxShadowHazard(tailwindCssStack, 623, 693, "article.group.flex")).toBeNull();

    expect(splitBoxShadowLayers(computedChromeStack)).toHaveLength(3);
    expect(analyzeBoxShadow(computedChromeStack)).toMatchObject({
      visibleBlurredCount: 0,
      maxBlurPx: 0,
      isHazard: false,
    });
    expect(evaluateBoxShadowHazard(computedChromeStack, 623, 693, "article.group.flex")).toBeNull();
  });

  it("ignores transparent blurred layers, zero geometry, small elements, and mild single blurs", () => {
    const transparentBlurs =
      "0 12px 32px rgba(0, 0, 0, 0), 0 8px 24px transparent, 0 4px 16px #0000, 0 4px 16px #00000000, 0px 0px 0px 0px";
    expect(analyzeBoxShadow(transparentBlurs).isHazard).toBe(false);
    expect(evaluateBoxShadowHazard(transparentBlurs, 400, 300, "div.card")).toBeNull();

    const mildSingleBlur = "0 8px 16px rgba(0, 0, 0, 0.2)";
    expect(evaluateBoxShadowHazard(mildSingleBlur, 400, 300, "div.card")).toBeNull();

    const multiLayerOnSmallBadge =
      "0 10px 15px -3px rgb(0 0 0 / 0.15), 0 4px 6px -4px rgb(0 0 0 / 0.1)";
    expect(evaluateBoxShadowHazard(multiLayerOnSmallBadge, 80, 40, "span.badge")).toBeNull();
  });

  it("flags real multi-layer blurred shadows and single heavy blurs on sizable elements", () => {
    const realMultiLayer =
      "0 0 #0000, 0 10px 15px -3px rgb(0 0 0 / 0.15), 0 4px 6px -4px rgb(0 0 0 / 0.1)";
    const multiHazard = evaluateBoxShadowHazard(realMultiLayer, 360, 240, "article.card");
    expect(multiHazard).not.toBeNull();
    expect(multiHazard!.category).toBe("heavy-paint-effect");
    expect(multiHazard!.severity).toBe("medium");
    expect(multiHazard!.reason).toContain("2 blurred layers");
    expect(multiHazard!.reason).toContain("15px blur");

    const singleHeavyBlur = "0 20px 32px -4px rgba(0, 0, 0, 0.35)";
    const heavyHazard = evaluateBoxShadowHazard(singleHeavyBlur, 300, 200, "div.modal");
    expect(heavyHazard).not.toBeNull();
    expect(heavyHazard!.category).toBe("heavy-paint-effect");
    expect(heavyHazard!.reason).toContain("32px blur");
  });

  it("collapses repeated component hazards without double-counting across engines", () => {
    const cards = [
      {
        category: "heavy-paint-effect" as const,
        severity: "high" as const,
        engineImpact: "both" as const,
        selector: "article.group.flex",
        dimensions: "623x693",
        reason: "Multi-pass box-shadow (3 blurred layers, up to 24px blur) inflates paint cost",
        suggestedFix: "Consolidate to a single subtle shadow or pre-render glow on a pseudo-element",
      },
      {
        category: "heavy-paint-effect" as const,
        severity: "high" as const,
        engineImpact: "both" as const,
        selector: "article.group.grid",
        dimensions: "1277x660",
        reason: "Multi-pass box-shadow (3 blurred layers, up to 24px blur) inflates paint cost",
        suggestedFix: "Consolidate to a single subtle shadow or pre-render glow on a pseudo-element",
      },
      {
        category: "heavy-paint-effect" as const,
        severity: "high" as const,
        engineImpact: "both" as const,
        selector: "article.group.flex",
        dimensions: "623x693",
        reason: "Multi-pass box-shadow (3 blurred layers, up to 24px blur) inflates paint cost",
        suggestedFix: "Consolidate to a single subtle shadow or pre-render glow on a pseudo-element",
      },
      {
        category: "heavy-paint-effect" as const,
        severity: "high" as const,
        engineImpact: "both" as const,
        selector: "article.group.card",
        dimensions: "400x300",
        reason: "Multi-pass box-shadow (3 blurred layers, up to 24px blur) inflates paint cost",
        suggestedFix: "Consolidate to a single subtle shadow or pre-render glow on a pseudo-element",
      },
    ];

    const collapsed = rankHazards(cards);
    expect(collapsed).toHaveLength(1);
    expect(collapsed[0]!.selector).toBe("article.group");
    expect(collapsed[0]!.count).toBe(4);

    // Re-ranking across two engines must not double-count 4 into 8.
    const merged = rankHazards([...collapsed, ...collapsed]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.count).toBe(4);

    const formatted = formatAuditReport({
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
          status: "ok",
          frames: computeFrameStats(Array(100).fill(8.3), [], 0),
        },
      ],
      hazards: merged,
      summary: {
        worstFps: 120.5,
        worstP95Ms: 8.3,
        totalHazards: 1,
        criticalHazards: 0,
        status: "warn",
      },
    });
    expect(formatted).toContain("`article.group` (623x693) ×4 elements");
  });

  it("distinguishes sustained jank from an isolated spike or static DOM hazards", () => {
    // 120fps / ~7-8ms p95 with a single isolated 150ms spike -> ok
    const isolatedSpike = computeFrameStats([...Array(99).fill(7.5), 150], [], 0);
    expect(isolatedSpike.fps).toBeGreaterThan(100);
    expect(isolatedSpike.p95Ms).toBeLessThan(10);
    expect(classifyEngineStatus(isolatedSpike)).toBe("ok");

    // 2 >50ms jank frames -> janky
    const twoJanks = computeFrameStats([...Array(58).fill(12), 55, 62], [], 0);
    expect(classifyEngineStatus(twoJanks)).toBe("janky");

    // 3+ >50ms jank frames with >=5% jank ratio, p95 >= 50ms, or droppedRatio > 0.35 -> critical
    const threeJanks = computeFrameStats([...Array(57).fill(12), 55, 62, 68], [], 0);
    expect(classifyEngineStatus(threeJanks)).toBe("critical");
    const highDropped = computeFrameStats([...Array(30).fill(12), ...Array(20).fill(20)], [], 0);
    expect(classifyEngineStatus(highDropped)).toBe("critical");

    // 800-frame 120fps/7ms-p95 run with ~8 intermittent >50ms hitches (~1% jank ratio) -> janky, NOT critical
    const intermittentHitches = computeFrameStats(
      [...Array(792).fill(7.1), ...Array(8).fill(65)],
      [],
      0,
    );
    expect(intermittentHitches.fps).toBeGreaterThan(100);
    expect(intermittentHitches.p95Ms).toBeLessThan(10);
    expect(classifyEngineStatus(intermittentHitches)).toBe("janky");

    const okEngine = [
      {
        engine: "chromium" as const,
        browserLabel: "Google Chrome",
        status: "ok" as const,
        frames: isolatedSpike,
      },
    ];
    const staticCriticalHazard = rankHazards([
      {
        category: "scroll-hijack" as const,
        severity: "critical" as const,
        engineImpact: "gecko" as const,
        selector: "window",
        reason: 'Non-passive "wheel" listener',
        suggestedFix: "Pass { passive: true }",
      },
    ]);

    expect(classifyAuditStatus(okEngine, staticCriticalHazard)).toBe("warn");
    expect(classifyAuditStatus(okEngine, [])).toBe("pass");
    expect(
      classifyAuditStatus(
        [{ ...okEngine[0]!, status: "critical" as const, frames: threeJanks }],
        [],
      ),
    ).toBe("fail");
  });
});
