/** Supported Playwright browser engine identifiers. */
export type EngineName = "chromium" | "firefox";

/** Supported scroll gesture patterns during profiling. */
export type ScrollMode = "bidirectional" | "down";

/** Hazard severity levels ordered from highest to lowest urgency. */
export type HazardSeverity = "critical" | "high" | "medium" | "low";

/** Browser engines affected by a detected rendering hazard. */
export type EngineImpact = "both" | "gecko" | "chromium";

/** Viewport dimensions in CSS pixels. */
export interface Viewport {
  width: number;
  height: number;
}

/** Frame pacing, long-task, and layout-shift summary for a scroll run. */
export interface FrameStats {
  fps: number;
  frameCount: number;
  avgMs: number;
  p50Ms: number;
  p95Ms: number;
  maxMs: number;
  droppedFramesOver16ms: number;
  jankFramesOver50ms: number;
  longTaskCount: number;
  longTaskTotalMs: number;
  cls: number;
}

/** Chromium DevTools Protocol layout, style, script, and paint totals during scroll. */
export interface ChromiumCdpMetrics {
  layoutCount: number;
  recalcStyleCount: number;
  paintCount: number | null;
  scriptDurationMs: number;
  layoutDurationMs: number;
}

/** Firefox/Gecko scroll throughput and APZ/WebRender hazard counts. */
export interface GeckoDiagnostics {
  wheelEventsDispatched: number;
  scrollDeltaPx: number;
  apzRiskCount: number;
  webrenderRiskCount: number;
}

/** Outcome status for a single engine audit run. */
export type EngineStatus = "ok" | "janky" | "critical" | "skipped" | "error";

/** Per-engine profiling result inside an AuditReport. */
export interface EngineAuditResult {
  engine: EngineName;
  browserLabel: string;
  status: EngineStatus;
  frames?: FrameStats;
  cdp?: ChromiumCdpMetrics;
  gecko?: GeckoDiagnostics;
  skipReason?: string;
  error?: string;
}

/** Categorized DOM/CSS rendering bottleneck detected on the page. */
export type HazardCategory =
  | "scroll-hijack"
  | "fixed-overlay"
  | "oversized-svg"
  | "heavy-paint-effect"
  | "layer-explosion"
  | "uncomposited-animation";

/** Concrete, actionable DOM/CSS rendering hazard with selector and fix. */
export interface RenderHazard {
  id: string;
  category: HazardCategory;
  severity: HazardSeverity;
  engineImpact: EngineImpact;
  selector: string;
  dimensions?: string;
  count?: number;
  reason: string;
  suggestedFix: string;
  score: number;
}

/** Input options for `auditScrollJank`. */
export interface AuditOptions {
  url: string;
  engines?: EngineName[];
  viewport?: Viewport;
  dpr?: number;
  scrollMode?: ScrollMode;
  durationMs?: number;
  waitForSelector?: string;
  executablePath?: string;
  timeoutMs?: number;
  maxHazards?: number;
}

/** Aggregate health summary across all audited engines. */
export interface AuditSummary {
  worstFps: number | null;
  worstP95Ms: number | null;
  totalHazards: number;
  criticalHazards: number;
  status: "pass" | "warn" | "fail";
}

/** Full cross-browser scroll & render jank audit report. */
export interface AuditReport {
  url: string;
  timestamp: string;
  viewport: Viewport;
  dpr: number;
  scrollMode: ScrollMode;
  durationMs: number;
  engines: EngineAuditResult[];
  hazards: RenderHazard[];
  summary: AuditSummary;
}

/** Input options for `inspectRenderHazards`. */
export interface HazardsOptions {
  url: string;
  viewport?: Viewport;
  dpr?: number;
  waitForSelector?: string;
  executablePath?: string;
  timeoutMs?: number;
  maxHazards?: number;
}

/** Fast DOM/CSS render hazard scan report. */
export interface HazardsReport {
  url: string;
  timestamp: string;
  viewport: Viewport;
  engineUsed: EngineName;
  browserLabel: string;
  hazards: RenderHazard[];
  summary: {
    totalHazards: number;
    criticalHazards: number;
  };
}

/** Input options for `comparePerf`. */
export interface CompareOptions {
  candidateUrl: string;
  baselineUrl?: string;
  baselineMetrics?: AuditReport | string;
  engines?: EngineName[];
  viewport?: Viewport;
  dpr?: number;
  scrollMode?: ScrollMode;
  durationMs?: number;
  waitForSelector?: string;
  executablePath?: string;
  timeoutMs?: number;
  maxHazards?: number;
}

/** Comparison verdict between baseline and candidate runs. */
export type CompareVerdict = "improved" | "regressed" | "neutral";

/** Per-engine metric delta between baseline and candidate. */
export interface CompareDelta {
  engine: EngineName;
  baselineFps: number;
  candidateFps: number;
  fpsDelta: number;
  baselineP95Ms: number;
  candidateP95Ms: number;
  p95DeltaMs: number;
  baselineMaxMs: number;
  candidateMaxMs: number;
  maxDeltaMs: number;
  verdict: CompareVerdict;
}

/** Before/after performance comparison report. */
export interface CompareReport {
  baselineUrl: string;
  candidateUrl: string;
  timestamp: string;
  verdict: CompareVerdict;
  deltas: CompareDelta[];
  baseline: AuditReport;
  candidate: AuditReport;
  hazardDiff: {
    resolvedIds: string[];
    introducedIds: string[];
  };
}

/** Result of resolving a local Playwright or system browser binary. */
export interface ResolvedBrowser {
  engine: EngineName;
  found: boolean;
  compatibleWithPlaywright: boolean;
  executablePath?: string;
  label: string;
  source: "override" | "playwright" | "system-chromium" | "system-gecko" | "none";
  skipReason?: string;
}
