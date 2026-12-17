import type { CDPSession, Page } from "playwright-core";
import { launchBrowser, resolveBrowser } from "./browser.js";
import { LISTENER_TRACKER_INIT_SCRIPT, scanRenderHazards, rankHazards } from "./hazards.js";
import {
  classifyAuditStatus,
  classifyEngineStatus,
  computeEngineDelta,
  computeFrameStats,
  round1,
  summarizeCompareVerdict,
} from "./metrics.js";
import type {
  AuditOptions,
  AuditReport,
  ChromiumCdpMetrics,
  CompareDelta,
  CompareOptions,
  CompareReport,
  EngineAuditResult,
  EngineName,
  GeckoDiagnostics,
  HazardsOptions,
  HazardsReport,
  RenderHazard,
  Viewport,
} from "./types.js";

const DEFAULT_VIEWPORT: Viewport = { width: 1440, height: 900 };
const DEFAULT_DURATION_MS = 3500;
const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_HAZARDS = 8;

function assertHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}". Expected an http:// or https:// URL.`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http:// and https:// are supported.`);
  }
  return parsed.toString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface CdpBaseline {
  session: CDPSession;
  layoutCount: number;
  recalcStyleCount: number;
  scriptDurationSec: number;
  layoutDurationSec: number;
  paintCount: number;
  tracingActive: boolean;
  tracingDonePromise: Promise<void>;
}

function metricMapFromList(metrics: Array<{ name: string; value: number }>): Map<string, number> {
  const map = new Map<string, number>();
  for (const m of metrics) {
    map.set(m.name, m.value);
  }
  return map;
}

async function startChromiumCdp(page: Page): Promise<CdpBaseline | null> {
  try {
    const session = await page.context().newCDPSession(page);
    await session.send("Performance.enable");
    const { metrics } = await session.send("Performance.getMetrics");
    const base = metricMapFromList(metrics);

    let paintCount = 0;
    let tracingActive = false;
    let resolveTracing!: () => void;
    const tracingDonePromise = new Promise<void>((resolve) => {
      resolveTracing = resolve;
    });

    session.on("Tracing.dataCollected", (event: { value?: Array<{ name?: string }> }) => {
      if (!Array.isArray(event.value)) return;
      for (const item of event.value) {
        if (item.name === "Paint") {
          paintCount += 1;
        }
      }
    });

    session.on("Tracing.tracingComplete", () => {
      resolveTracing();
    });

    try {
      await session.send("Tracing.start", {
        categories: "devtools.timeline",
      });
      tracingActive = true;
    } catch {
      resolveTracing();
    }

    return {
      session,
      layoutCount: base.get("LayoutCount") ?? 0,
      recalcStyleCount: base.get("RecalcStyleCount") ?? 0,
      scriptDurationSec: base.get("ScriptDuration") ?? 0,
      layoutDurationSec: base.get("LayoutDuration") ?? 0,
      get paintCount() {
        return paintCount;
      },
      tracingActive,
      tracingDonePromise,
    };
  } catch {
    return null;
  }
}

async function finishChromiumCdp(baseline: CdpBaseline | null): Promise<ChromiumCdpMetrics | undefined> {
  if (!baseline) {
    return undefined;
  }
  try {
    let paintCount: number | null = null;
    if (baseline.tracingActive) {
      try {
        await baseline.session.send("Tracing.end");
        await Promise.race([baseline.tracingDonePromise, sleep(2000)]);
        paintCount = baseline.paintCount;
      } catch {
        paintCount = null;
      }
    }

    const { metrics } = await baseline.session.send("Performance.getMetrics");
    const end = metricMapFromList(metrics);

    return {
      layoutCount: Math.max(0, Math.round((end.get("LayoutCount") ?? baseline.layoutCount) - baseline.layoutCount)),
      recalcStyleCount: Math.max(
        0,
        Math.round((end.get("RecalcStyleCount") ?? baseline.recalcStyleCount) - baseline.recalcStyleCount),
      ),
      paintCount,
      scriptDurationMs: Math.max(
        0,
        round1(((end.get("ScriptDuration") ?? baseline.scriptDurationSec) - baseline.scriptDurationSec) * 1000),
      ),
      layoutDurationMs: Math.max(
        0,
        round1(((end.get("LayoutDuration") ?? baseline.layoutDurationSec) - baseline.layoutDurationSec) * 1000),
      ),
    };
  } catch {
    return undefined;
  } finally {
    try {
      await baseline.session.detach();
    } catch {
      // Ignore detach errors after browser shutdown.
    }
  }
}

async function navigateAndPrepare(
  page: Page,
  url: string,
  timeoutMs: number,
  waitForSelector?: string,
): Promise<void> {
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
  try {
    await page.waitForLoadState("load", { timeout: Math.min(4000, timeoutMs) });
  } catch {
    // Best-effort wait for load; heavy sites with slow third-party beacons can proceed.
  }
  if (waitForSelector) {
    await page.waitForSelector(waitForSelector, { timeout: Math.min(10000, timeoutMs) });
  }
  await sleep(350);
}

async function performScrollGesture(
  page: Page,
  viewport: Viewport,
  durationMs: number,
  scrollMode: "bidirectional" | "down",
): Promise<{ wheelEventsDispatched: number; scrollDeltaPx: number }> {
  await page.mouse.move(Math.round(viewport.width / 2), Math.round(viewport.height / 2));

  // Wake up scroll/compositor pipeline with a warmup wheel nudge and 2 rAF ticks
  // before starting the measured rAF window.
  await page.mouse.wheel(0, 260);
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const fallback = setTimeout(finish, 250);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            clearTimeout(fallback);
            finish();
          });
        });
      }),
  );

  await page.evaluate(() => {
    const w = window as unknown as {
      __jkScrollDeltaPx?: number;
      __jkLastScrollY?: number;
      __jkScrollListenerInstalled?: boolean;
      __jkResetPerfWindow?: () => void;
      __jkStartRaf?: (warmupDeltas?: number) => void;
    };
    w.__jkScrollDeltaPx = 0;
    w.__jkLastScrollY = window.scrollY;
    if (!w.__jkScrollListenerInstalled) {
      w.__jkScrollListenerInstalled = true;
      window.addEventListener(
        "scroll",
        () => {
          const cur = window.scrollY;
          w.__jkScrollDeltaPx = (w.__jkScrollDeltaPx ?? 0) + Math.abs(cur - (w.__jkLastScrollY ?? cur));
          w.__jkLastScrollY = cur;
        },
        { passive: true },
      );
    }
    w.__jkResetPerfWindow?.();
    w.__jkStartRaf?.(2);
  });

  const stepIntervalMs = 30;
  const totalSteps = Math.max(8, Math.floor(durationMs / stepIntervalMs));
  const halfSteps = Math.floor(totalSteps / 2);
  let wheelEventsDispatched = 0;

  for (let i = 0; i < totalSteps; i += 1) {
    const deltaY = scrollMode === "bidirectional" && i >= halfSteps ? -260 : 260;
    await page.mouse.wheel(0, deltaY);
    wheelEventsDispatched += 1;
    await sleep(stepIntervalMs);
  }

  // Let trailing rAF frames settle briefly.
  await sleep(60);

  const scrollDeltaPx = await page.evaluate(() => {
    const w = window as unknown as { __jkScrollDeltaPx?: number };
    return Math.round(w.__jkScrollDeltaPx ?? 0);
  });

  return { wheelEventsDispatched, scrollDeltaPx };
}

async function auditSingleEngine(
  engine: EngineName,
  url: string,
  options: Required<Pick<AuditOptions, "viewport" | "dpr" | "scrollMode" | "durationMs" | "timeoutMs" | "maxHazards">> &
    Pick<AuditOptions, "waitForSelector" | "executablePath">,
): Promise<{ result: EngineAuditResult; hazards: RenderHazard[] }> {
  const resolved = resolveBrowser(engine, options.executablePath);
  if (!resolved.compatibleWithPlaywright) {
    return {
      result: {
        engine,
        browserLabel: resolved.label,
        status: "skipped",
        ...(resolved.skipReason ? { skipReason: resolved.skipReason } : {}),
      },
      hazards: [],
    };
  }

  let browser;
  try {
    browser = await launchBrowser(resolved, Math.min(15000, options.timeoutMs));
    const context = await browser.newContext({
      viewport: options.viewport,
      deviceScaleFactor: options.dpr,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(options.timeoutMs);

    await page.addInitScript(LISTENER_TRACKER_INIT_SCRIPT);
    await navigateAndPrepare(page, url, options.timeoutMs, options.waitForSelector);

    const cdpBaseline = engine === "chromium" ? await startChromiumCdp(page) : null;
    const { wheelEventsDispatched, scrollDeltaPx } = await performScrollGesture(
      page,
      options.viewport,
      options.durationMs,
      options.scrollMode,
    );

    const perfPayload = await page.evaluate(() => {
      const w = window as unknown as {
        __jkStopRaf?: () => { frameDeltas: number[]; longTasks: number[]; cls: number };
      };
      return w.__jkStopRaf ? w.__jkStopRaf() : { frameDeltas: [], longTasks: [], cls: 0 };
    });

    const cdp = engine === "chromium" ? await finishChromiumCdp(cdpBaseline) : undefined;
    const hazards = await scanRenderHazards(page, options.maxHazards);
    const frames = computeFrameStats(perfPayload.frameDeltas, perfPayload.longTasks, perfPayload.cls);
    const status = classifyEngineStatus(frames);

    let gecko: GeckoDiagnostics | undefined;
    if (engine === "firefox") {
      gecko = {
        wheelEventsDispatched,
        scrollDeltaPx,
        apzRiskCount: hazards.filter((h) => h.category === "scroll-hijack").length,
        webrenderRiskCount: hazards.filter(
          (h) => h.engineImpact !== "chromium" && h.category !== "scroll-hijack",
        ).length,
      };
    }

    await context.close();
    return {
      result: {
        engine,
        browserLabel: resolved.label,
        status,
        frames,
        ...(cdp ? { cdp } : {}),
        ...(gecko ? { gecko } : {}),
      },
      hazards,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      result: {
        engine,
        browserLabel: resolved.label,
        status: "error",
        error: message,
      },
      hazards: [],
    };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/**
 * Run a cross-browser scroll & render jank audit on `options.url`.
 * Measures rAF pacing, long tasks, CLS, Chromium CDP paint/layout/recalc totals,
 * Firefox APZ/WebRender hazards, and DOM/CSS render hazards.
 */
export async function auditScrollJank(options: AuditOptions): Promise<AuditReport> {
  const url = assertHttpUrl(options.url);
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const dpr = options.dpr ?? 1;
  const scrollMode = options.scrollMode ?? "bidirectional";
  const durationMs = options.durationMs ?? DEFAULT_DURATION_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxHazards = options.maxHazards ?? DEFAULT_MAX_HAZARDS;

  const targetEngines: EngineName[] =
    options.engines && options.engines.length > 0 ? options.engines : ["chromium", "firefox"];

  const engineResults: EngineAuditResult[] = [];
  const allHazards: RenderHazard[] = [];

  for (const engine of targetEngines) {
    const { result, hazards } = await auditSingleEngine(engine, url, {
      viewport,
      dpr,
      scrollMode,
      durationMs,
      timeoutMs,
      maxHazards,
      waitForSelector: options.waitForSelector,
      executablePath: options.executablePath,
    });
    engineResults.push(result);
    allHazards.push(...hazards);
  }

  const rankedHazards = rankHazards(allHazards, maxHazards);
  const activeFrames = engineResults
    .map((e) => e.frames)
    .filter((f): f is NonNullable<typeof f> => Boolean(f));

  const worstFps =
    activeFrames.length > 0 ? Math.min(...activeFrames.map((f) => f.fps)) : null;
  const worstP95Ms =
    activeFrames.length > 0 ? Math.max(...activeFrames.map((f) => f.p95Ms)) : null;
  const criticalHazards = rankedHazards.filter((h) => h.severity === "critical").length;
  const overallStatus = classifyAuditStatus(engineResults, rankedHazards);

  return {
    url,
    timestamp: new Date().toISOString(),
    viewport,
    dpr,
    scrollMode,
    durationMs,
    engines: engineResults,
    hazards: rankedHazards,
    summary: {
      worstFps,
      worstP95Ms,
      totalHazards: rankedHazards.length,
      criticalHazards,
      status: overallStatus,
    },
  };
}

/**
 * Fast DOM/CSS render hazard scan without a multi-second scroll window.
 * Uses the first Playwright-compatible engine found locally.
 */
export async function inspectRenderHazards(options: HazardsOptions): Promise<HazardsReport> {
  const url = assertHttpUrl(options.url);
  const viewport = options.viewport ?? DEFAULT_VIEWPORT;
  const dpr = options.dpr ?? 1;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxHazards = options.maxHazards ?? DEFAULT_MAX_HAZARDS;

  const chromiumResolved = resolveBrowser("chromium", options.executablePath);
  const firefoxResolved = resolveBrowser("firefox", options.executablePath);
  const selected = chromiumResolved.compatibleWithPlaywright
    ? chromiumResolved
    : firefoxResolved.compatibleWithPlaywright
      ? firefoxResolved
      : null;

  if (!selected) {
    throw new Error(
      [
        "No Playwright-compatible browser binary found for hazard inspection.",
        chromiumResolved.skipReason,
        firefoxResolved.skipReason,
        "Run: npx playwright install chromium firefox",
      ]
        .filter(Boolean)
        .join(" "),
    );
  }

  const browser = await launchBrowser(selected, Math.min(15000, timeoutMs));
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: dpr });
    const page = await context.newPage();
    page.setDefaultTimeout(timeoutMs);

    await page.addInitScript(LISTENER_TRACKER_INIT_SCRIPT);
    await navigateAndPrepare(page, url, timeoutMs, options.waitForSelector);
    const hazards = await scanRenderHazards(page, maxHazards);
    await context.close();

    return {
      url,
      timestamp: new Date().toISOString(),
      viewport,
      engineUsed: selected.engine,
      browserLabel: selected.label,
      hazards,
      summary: {
        totalHazards: hazards.length,
        criticalHazards: hazards.filter((h) => h.severity === "critical").length,
      },
    };
  } finally {
    await browser.close();
  }
}

function parseBaselineReport(input: AuditReport | string): AuditReport {
  if (typeof input === "string") {
    const parsed = JSON.parse(input) as AuditReport;
    if (!parsed || !Array.isArray(parsed.engines)) {
      throw new Error("baselineMetrics JSON is missing required 'engines' array.");
    }
    return parsed;
  }
  return input;
}

/**
 * Compare performance of `candidateUrl` against either a live `baselineUrl`
 * or a serialized baseline `AuditReport`.
 */
export async function comparePerf(options: CompareOptions): Promise<CompareReport> {
  if (!options.baselineUrl && !options.baselineMetrics) {
    throw new Error("comparePerf requires either 'baselineUrl' or 'baselineMetrics'.");
  }

  const candidateUrl = assertHttpUrl(options.candidateUrl);
  const shared: Omit<AuditOptions, "url"> = {
    engines: options.engines,
    viewport: options.viewport,
    dpr: options.dpr,
    scrollMode: options.scrollMode,
    durationMs: options.durationMs,
    waitForSelector: options.waitForSelector,
    executablePath: options.executablePath,
    timeoutMs: options.timeoutMs,
    maxHazards: options.maxHazards,
  };

  const baseline = options.baselineUrl
    ? await auditScrollJank({ ...shared, url: assertHttpUrl(options.baselineUrl) })
    : parseBaselineReport(options.baselineMetrics!);

  const candidate = await auditScrollJank({ ...shared, url: candidateUrl });

  const deltas: CompareDelta[] = [];
  for (const candEngine of candidate.engines) {
    if (!candEngine.frames) continue;
    const baseEngine = baseline.engines.find((e) => e.engine === candEngine.engine);
    if (!baseEngine?.frames) continue;
    deltas.push(computeEngineDelta(candEngine.engine, baseEngine.frames, candEngine.frames));
  }

  const baseHazardIds = new Set(baseline.hazards.map((h) => h.id));
  const candHazardIds = new Set(candidate.hazards.map((h) => h.id));

  const resolvedIds = baseline.hazards.filter((h) => !candHazardIds.has(h.id)).map((h) => h.id);
  const introducedIds = candidate.hazards.filter((h) => !baseHazardIds.has(h.id)).map((h) => h.id);

  return {
    baselineUrl: baseline.url,
    candidateUrl: candidate.url,
    timestamp: new Date().toISOString(),
    verdict: summarizeCompareVerdict(deltas),
    deltas,
    baseline,
    candidate,
    hazardDiff: {
      resolvedIds,
      introducedIds,
    },
  };
}
