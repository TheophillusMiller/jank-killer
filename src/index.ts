export { detectAvailableBrowsers, launchBrowser, resolveBrowser } from "./browser.js";
export {
  estimateTokens,
  formatAuditReport,
  formatCompareReport,
  formatHazardsReport,
} from "./formatter.js";
export {
  analyzeBoxShadow,
  evaluateBoxShadowHazard,
  LISTENER_TRACKER_INIT_SCRIPT,
  rankHazards,
  scanRenderHazards,
  splitBoxShadowLayers,
} from "./hazards.js";
export type { BoxShadowAnalysis, ParsedBoxShadowLayer } from "./hazards.js";
export {
  classifyAuditStatus,
  classifyEngineStatus,
  computeEngineDelta,
  computeFrameStats,
  percentile,
  round1,
  round3,
  summarizeCompareVerdict,
} from "./metrics.js";
export { auditScrollJank, comparePerf, inspectRenderHazards } from "./profiler.js";
export { createMcpServer, PACKAGE_VERSION, startMcpServer } from "./server.js";
export type {
  AuditOptions,
  AuditReport,
  AuditSummary,
  ChromiumCdpMetrics,
  CompareDelta,
  CompareOptions,
  CompareReport,
  CompareVerdict,
  EngineAuditResult,
  EngineImpact,
  EngineName,
  EngineStatus,
  FrameStats,
  GeckoDiagnostics,
  HazardCategory,
  HazardSeverity,
  HazardsOptions,
  HazardsReport,
  RenderHazard,
  ResolvedBrowser,
  ScrollMode,
  Viewport,
} from "./types.js";
