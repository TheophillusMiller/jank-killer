import type { AuditReport, CompareReport, EngineAuditResult, HazardsReport, RenderHazard } from "./types.js";

/** Rough GPT/Claude token estimate (~4 characters per token). */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

function truncate(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(0, maxLen - 1))}…`;
}

function formatEngineRow(e: EngineAuditResult): string {
  if (e.status === "skipped") {
    return `| ${e.engine} | - | - | - | - | - | - | - | skipped |`;
  }
  if (e.status === "error" || !e.frames) {
    return `| ${e.engine} | - | - | - | - | - | - | - | error |`;
  }
  const f = e.frames;
  const lt = `${f.longTaskCount} (${f.longTaskTotalMs}ms)`;
  const paints = e.cdp ? (e.cdp.paintCount !== null ? String(e.cdp.paintCount) : "n/a") : "-";
  const recalcs = e.cdp ? String(e.cdp.recalcStyleCount) : "-";
  return `| ${e.engine} | ${f.fps} | ${f.p50Ms}ms | ${f.p95Ms}ms | ${f.maxMs}ms | ${lt} | ${paints} | ${recalcs} | ${e.status} |`;
}

function formatHazardLine(h: RenderHazard, idx: number): string {
  const dims = h.dimensions ? ` (${h.dimensions})` : "";
  const countTag = h.count && h.count > 1 ? ` ×${h.count} elements` : "";
  const header = `${idx + 1}. [${h.severity.toUpperCase()}][${h.engineImpact}] \`${truncate(h.selector, 42)}\`${dims}${countTag} — ${truncate(h.reason, 110)}`;
  const fix = `   Fix: ${truncate(h.suggestedFix, 110)}`;
  return `${header}\n${fix}`;
}

/** Format an AuditReport into a token-compressed (~300-550 tokens) Markdown report. */
export function formatAuditReport(report: AuditReport): string {
  const lines: string[] = [
    `# jank-killer: ${report.url} [${report.summary.status.toUpperCase()}]`,
    `Viewport: ${report.viewport.width}x${report.viewport.height} dpr=${report.dpr} | Scroll: ${report.scrollMode} ${report.durationMs}ms | Hazards: ${report.summary.totalHazards} (${report.summary.criticalHazards} critical)`,
    "",
    "| Engine | FPS | p50 | p95 | Max | Long Tasks | Paints | Recalcs | Status |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    ...report.engines.map(formatEngineRow),
  ];

  const skippedOrErrors = report.engines.filter((e) => e.skipReason || e.error);
  if (skippedOrErrors.length > 0) {
    lines.push("");
    for (const e of skippedOrErrors) {
      if (e.skipReason) lines.push(`- ${e.engine} skipped: ${truncate(e.skipReason, 240)}`);
      if (e.error) lines.push(`- ${e.engine} error: ${truncate(e.error, 240)}`);
    }
  }

  lines.push("");
  if (report.hazards.length === 0) {
    lines.push("Hazards: none detected.");
  } else {
    lines.push("Top Hazards:");
    const capped = report.hazards.slice(0, 6);
    for (let i = 0; i < capped.length; i += 1) {
      lines.push(formatHazardLine(capped[i]!, i));
    }
    if (report.hazards.length > capped.length) {
      lines.push(`... +${report.hazards.length - capped.length} more`);
    }
  }

  return lines.join("\n");
}

/** Format a HazardsReport into a token-compressed Markdown summary. */
export function formatHazardsReport(report: HazardsReport): string {
  const lines: string[] = [
    `# jank-killer hazards: ${report.url}`,
    `Engine: ${report.engineUsed} (${report.browserLabel}) | Viewport: ${report.viewport.width}x${report.viewport.height} | Found: ${report.summary.totalHazards} (${report.summary.criticalHazards} critical)`,
    "",
  ];

  if (report.hazards.length === 0) {
    lines.push("No render hazards detected.");
  } else {
    const capped = report.hazards.slice(0, 8);
    for (let i = 0; i < capped.length; i += 1) {
      lines.push(formatHazardLine(capped[i]!, i));
    }
  }

  return lines.join("\n");
}

/** Format a CompareReport into a concise before/after delta table. */
export function formatCompareReport(report: CompareReport): string {
  const sign = (n: number, unit = "") => `${n > 0 ? "+" : ""}${n}${unit}`;
  const lines: string[] = [
    `# jank-killer compare [${report.verdict.toUpperCase()}]`,
    `Baseline: ${report.baselineUrl}`,
    `Candidate: ${report.candidateUrl}`,
    "",
    "| Engine | FPS (Base -> Cand) | FPS Delta | p95 Delta | Max Delta | Verdict |",
    "| --- | --- | ---: | ---: | ---: | --- |",
  ];

  if (report.deltas.length === 0) {
    lines.push("| - | no overlapping active engines | - | - | - | neutral |");
  } else {
    for (const d of report.deltas) {
      lines.push(
        `| ${d.engine} | ${d.baselineFps} -> ${d.candidateFps} | ${sign(d.fpsDelta)} | ${sign(d.p95DeltaMs, "ms")} | ${sign(d.maxDeltaMs, "ms")} | ${d.verdict} |`,
      );
    }
  }

  lines.push("");
  lines.push(
    `Hazards: ${report.hazardDiff.resolvedIds.length} resolved, ${report.hazardDiff.introducedIds.length} introduced`,
  );
  if (report.hazardDiff.resolvedIds.length > 0) {
    lines.push(`- Resolved: ${report.hazardDiff.resolvedIds.slice(0, 5).join(", ")}`);
  }
  if (report.hazardDiff.introducedIds.length > 0) {
    lines.push(`- Introduced: ${report.hazardDiff.introducedIds.slice(0, 5).join(", ")}`);
  }

  return lines.join("\n");
}
