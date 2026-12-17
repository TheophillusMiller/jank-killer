import { readFileSync } from "node:fs";
import { formatAuditReport, formatCompareReport, formatHazardsReport } from "./formatter.js";
import { auditScrollJank, comparePerf, inspectRenderHazards } from "./profiler.js";
import { PACKAGE_VERSION, startMcpServer } from "./server.js";
import type { EngineName, ScrollMode } from "./types.js";

interface ParsedFlags {
  engines?: EngineName[];
  mobile: boolean;
  dpr?: number;
  scrollMode?: ScrollMode;
  durationMs?: number;
  waitForSelector?: string;
  executablePath?: string;
  baselineFile?: string;
  json: boolean;
}

function printHelp(): void {
  process.stdout.write(`jank-killer v${PACKAGE_VERSION} — Cross-browser UI/scroll jank profiler & MCP server

Usage:
  jank-killer mcp                         Start MCP stdio server (also default when stdin is piped)
  jank-killer audit <url> [options]       Run cross-browser scroll & render jank audit
  jank-killer <https://...> [options]     Shorthand for "jank-killer audit <url>"
  jank-killer hazards <url> [options]     Fast DOM/CSS render hazard scan
  jank-killer compare <base> <cand>       Compare baseline vs candidate URLs

Options:
  --engines <list>          Comma-separated engines: chromium,firefox
  --mobile                  Use 390x844 mobile viewport with dpr=2
  --dpr <number>            Device pixel ratio (default: 1)
  --mode <mode>             Scroll mode: bidirectional | down (default: bidirectional)
  --duration <ms>           Scroll duration in ms (default: 3500)
  --wait-for <selector>     Wait for CSS selector before profiling
  --executable-path <path>  Override browser executable path
  --baseline-file <path>    Baseline AuditReport JSON file for compare
  --json                    Print full JSON report instead of compact table
  -h, --help                Show help
  -v, --version             Show version
`);
}

function parseArgs(argv: string[]): { positional: string[]; flags: ParsedFlags; help: boolean; version: boolean } {
  const positional: string[] = [];
  const flags: ParsedFlags = { mobile: false, json: false };
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "-h" || arg === "--help") {
      help = true;
    } else if (arg === "-v" || arg === "--version") {
      version = true;
    } else if (arg === "--mobile") {
      flags.mobile = true;
    } else if (arg === "--json") {
      flags.json = true;
    } else if (arg === "--engines" && argv[i + 1]) {
      const list = argv[++i]!
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s): s is EngineName => s === "chromium" || s === "firefox");
      if (list.length > 0) flags.engines = list;
    } else if (arg === "--dpr" && argv[i + 1]) {
      const val = Number(argv[++i]);
      if (Number.isFinite(val) && val > 0) flags.dpr = val;
    } else if (arg === "--mode" && argv[i + 1]) {
      const mode = argv[++i]!.toLowerCase();
      if (mode === "bidirectional" || mode === "down") flags.scrollMode = mode;
    } else if (arg === "--duration" && argv[i + 1]) {
      const val = Number(argv[++i]);
      if (Number.isFinite(val) && val >= 500) flags.durationMs = Math.round(val);
    } else if (arg === "--wait-for" && argv[i + 1]) {
      flags.waitForSelector = argv[++i];
    } else if (arg === "--executable-path" && argv[i + 1]) {
      flags.executablePath = argv[++i];
    } else if (arg === "--baseline-file" && argv[i + 1]) {
      flags.baselineFile = argv[++i];
    } else if (!arg.startsWith("-")) {
      positional.push(arg);
    } else {
      throw new Error(`Unknown flag: ${arg}. Run "jank-killer --help" for usage.`);
    }
  }

  return { positional, flags, help, version };
}

function buildSharedOptions(flags: ParsedFlags) {
  const viewport = flags.mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
  const dpr = flags.dpr ?? (flags.mobile ? 2 : 1);
  return {
    ...(flags.engines ? { engines: flags.engines } : {}),
    viewport,
    dpr,
    ...(flags.scrollMode ? { scrollMode: flags.scrollMode } : {}),
    ...(flags.durationMs ? { durationMs: flags.durationMs } : {}),
    ...(flags.waitForSelector ? { waitForSelector: flags.waitForSelector } : {}),
    ...(flags.executablePath ? { executablePath: flags.executablePath } : {}),
  };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const { positional, flags, help, version } = parseArgs(argv);

  if (version) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return;
  }

  if (help) {
    printHelp();
    return;
  }

  if (positional.length === 0) {
    if (!process.stdin.isTTY) {
      await startMcpServer();
      return;
    }
    printHelp();
    return;
  }

  const command = positional[0]!;
  if (command === "mcp") {
    await startMcpServer();
    return;
  }

  const shared = buildSharedOptions(flags);

  if (command === "audit" || command.startsWith("http://") || command.startsWith("https://")) {
    const url = command === "audit" ? positional[1] : command;
    if (!url) {
      throw new Error('Missing URL. Usage: jank-killer audit <url> [--engines chromium,firefox]');
    }
    const report = await auditScrollJank({ ...shared, url });
    process.stdout.write(`${flags.json ? JSON.stringify(report, null, 2) : formatAuditReport(report)}\n`);
    return;
  }

  if (command === "hazards") {
    const url = positional[1];
    if (!url) {
      throw new Error("Missing URL. Usage: jank-killer hazards <url>");
    }
    const report = await inspectRenderHazards({
      url,
      viewport: shared.viewport,
      dpr: shared.dpr,
      waitForSelector: shared.waitForSelector,
      executablePath: shared.executablePath,
    });
    process.stdout.write(`${flags.json ? JSON.stringify(report, null, 2) : formatHazardsReport(report)}\n`);
    return;
  }

  if (command === "compare") {
    if (flags.baselineFile) {
      const candidateUrl = positional[1];
      if (!candidateUrl) {
        throw new Error("Missing candidate URL. Usage: jank-killer compare --baseline-file <file.json> <candidateUrl>");
      }
      const baselineMetrics = readFileSync(flags.baselineFile, "utf8");
      const report = await comparePerf({ ...shared, baselineMetrics, candidateUrl });
      process.stdout.write(`${flags.json ? JSON.stringify(report, null, 2) : formatCompareReport(report)}\n`);
      return;
    }
    const baselineUrl = positional[1];
    const candidateUrl = positional[2];
    if (!baselineUrl || !candidateUrl) {
      throw new Error("Missing URLs. Usage: jank-killer compare <baselineUrl> <candidateUrl>");
    }
    const report = await comparePerf({ ...shared, baselineUrl, candidateUrl });
    process.stdout.write(`${flags.json ? JSON.stringify(report, null, 2) : formatCompareReport(report)}\n`);
    return;
  }

  throw new Error(`Unknown command "${command}". Run "jank-killer --help" for usage.`);
}

main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`jank-killer error: ${message}`);
  process.exit(1);
});
