import type {
  CompareDelta,
  CompareVerdict,
  EngineAuditResult,
  EngineName,
  EngineStatus,
  FrameStats,
  RenderHazard,
} from "./types.js";

/** Round a number to 1 decimal place. */
export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

/** Round a number to 3 decimal places. */
export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Compute an interpolated percentile on an already-sorted numeric array. */
export function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) {
    return 0;
  }
  const clamped = Math.min(1, Math.max(0, p));
  const idx = (sortedValues.length - 1) * clamped;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) {
    return sortedValues[lo]!;
  }
  const weight = idx - lo;
  return sortedValues[lo]! * (1 - weight) + sortedValues[hi]! * weight;
}

/** Compute FPS, frame timing percentiles, dropped/jank counts, long tasks, and CLS. */
export function computeFrameStats(
  frameDeltasMs: number[],
  longTasksMs: number[],
  cls: number,
): FrameStats {
  const valid = frameDeltasMs.filter((d) => Number.isFinite(d) && d > 0);
  const frameCount = valid.length;

  if (frameCount === 0) {
    const validLongTasks = longTasksMs.filter((d) => Number.isFinite(d) && d > 0);
    return {
      fps: 0,
      frameCount: 0,
      avgMs: 0,
      p50Ms: 0,
      p95Ms: 0,
      maxMs: 0,
      droppedFramesOver16ms: 0,
      jankFramesOver50ms: 0,
      longTaskCount: validLongTasks.length,
      longTaskTotalMs: round1(validLongTasks.reduce((sum, d) => sum + d, 0)),
      cls: round3(Number.isFinite(cls) && cls >= 0 ? cls : 0),
    };
  }

  const sorted = [...valid].sort((a, b) => a - b);
  const totalMs = valid.reduce((sum, d) => sum + d, 0);
  const avgRaw = totalMs / frameCount;
  const droppedFramesOver16ms = valid.filter((d) => d > 16.7).length;
  const jankFramesOver50ms = valid.filter((d) => d > 50).length;
  const validLongTasks = longTasksMs.filter((d) => Number.isFinite(d) && d > 0);

  return {
    fps: avgRaw > 0 ? round1(Math.min(240, 1000 / avgRaw)) : 0,
    frameCount,
    avgMs: round1(avgRaw),
    p50Ms: round1(percentile(sorted, 0.5)),
    p95Ms: round1(percentile(sorted, 0.95)),
    maxMs: round1(sorted[sorted.length - 1]!),
    droppedFramesOver16ms,
    jankFramesOver50ms,
    longTaskCount: validLongTasks.length,
    longTaskTotalMs: round1(validLongTasks.reduce((sum, d) => sum + d, 0)),
    cls: round3(Number.isFinite(cls) && cls >= 0 ? cls : 0),
  };
}

/** Classify a single engine's frame pacing into ok, janky, or critical. */
export function classifyEngineStatus(frames: FrameStats): Extract<EngineStatus, "ok" | "janky" | "critical"> {
  if (frames.frameCount === 0) {
    return "critical";
  }
  const droppedRatio = frames.droppedFramesOver16ms / frames.frameCount;
  const jankRatio = frames.jankFramesOver50ms / frames.frameCount;
  if (
    frames.fps < 30 ||
    frames.p95Ms >= 50 ||
    (frames.jankFramesOver50ms >= 3 && jankRatio >= 0.05) ||
    droppedRatio > 0.35
  ) {
    return "critical";
  }
  if (
    frames.fps < 50 ||
    frames.p95Ms >= 25 ||
    (frames.jankFramesOver50ms >= 2 && jankRatio >= 0.02) ||
    frames.jankFramesOver50ms >= 8 ||
    droppedRatio > 0.15
  ) {
    return "janky";
  }
  return "ok";
}

/** Classify overall audit health from engine runtime metrics and static DOM hazards. */
export function classifyAuditStatus(
  engines: EngineAuditResult[],
  hazards: RenderHazard[],
): "pass" | "warn" | "fail" {
  const hasActiveEngine = engines.some((e) => Boolean(e.frames));
  if (engines.some((e) => e.status === "critical" || e.status === "error") || !hasActiveEngine) {
    return "fail";
  }
  if (
    engines.some((e) => e.status === "janky") ||
    hazards.some((h) => h.severity === "critical" || h.severity === "high")
  ) {
    return "warn";
  }
  return "pass";
}

/** Compute FPS/p95/max deltas and verdict for one engine between baseline and candidate. */
export function computeEngineDelta(
  engine: EngineName,
  baselineFrames: FrameStats,
  candidateFrames: FrameStats,
): CompareDelta {
  const fpsDelta = round1(candidateFrames.fps - baselineFrames.fps);
  const p95DeltaMs = round1(candidateFrames.p95Ms - baselineFrames.p95Ms);
  const maxDeltaMs = round1(candidateFrames.maxMs - baselineFrames.maxMs);

  let verdict: CompareVerdict = "neutral";
  if (fpsDelta <= -3 || (p95DeltaMs >= 3 && fpsDelta <= 1)) {
    verdict = "regressed";
  } else if (fpsDelta >= 3 || (p95DeltaMs <= -3 && fpsDelta >= -1)) {
    verdict = "improved";
  }

  return {
    engine,
    baselineFps: baselineFrames.fps,
    candidateFps: candidateFrames.fps,
    fpsDelta,
    baselineP95Ms: baselineFrames.p95Ms,
    candidateP95Ms: candidateFrames.p95Ms,
    p95DeltaMs,
    baselineMaxMs: baselineFrames.maxMs,
    candidateMaxMs: candidateFrames.maxMs,
    maxDeltaMs,
    verdict,
  };
}

/** Collapse per-engine compare verdicts into an overall verdict. */
export function summarizeCompareVerdict(deltas: CompareDelta[]): CompareVerdict {
  if (deltas.some((d) => d.verdict === "regressed")) {
    return "regressed";
  }
  if (deltas.some((d) => d.verdict === "improved")) {
    return "improved";
  }
  return "neutral";
}
