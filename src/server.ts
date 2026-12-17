import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { z } from "zod/v4";
import { formatAuditReport, formatCompareReport, formatHazardsReport } from "./formatter.js";
import { auditScrollJank, comparePerf, inspectRenderHazards } from "./profiler.js";

export const PACKAGE_VERSION = "0.1.2";

const EngineSchema = z.enum(["chromium", "firefox"]);
const ViewportSchema = z.object({
  width: z.number().int().positive().describe("Viewport width in CSS pixels"),
  height: z.number().int().positive().describe("Viewport height in CSS pixels"),
});

const stderrLogger = {
  log: (...args: unknown[]) => console.error(...args),
  debug: (...args: unknown[]) => console.error(...args),
  info: (...args: unknown[]) => console.error(...args),
  warn: (...args: unknown[]) => console.error(...args),
  error: (...args: unknown[]) => console.error(...args),
};

const StructuredObjectSchema = z.record(z.string(), z.unknown());

/** Create and configure the jank-killer MCP server with all 3 profiling tools. */
export function createMcpServer(): McpServer {
  const server = new McpServer(
    {
      name: "jank-killer",
      version: PACKAGE_VERSION,
    },
    {
      logger: stderrLogger,
    },
  );

  server.registerTool(
    "audit_scroll_jank",
    {
      title: "Audit Scroll & Render Jank",
      description:
        "Run a cross-browser (Chromium + Firefox/Gecko) scroll & frame-pacing audit on a URL and return a token-compressed bottleneck report with ranked DOM/CSS render hazards.",
      inputSchema: z.object({
        url: z.string().url().describe("Target http:// or https:// URL to profile"),
        engines: z
          .array(EngineSchema)
          .min(1)
          .optional()
          .describe("Browser engines to run (defaults to both chromium and firefox, skipping missing ones)"),
        viewport: ViewportSchema.optional().describe("Viewport dimensions (default 1440x900)"),
        dpr: z.number().positive().optional().describe("Device pixel ratio (default 1)"),
        scrollMode: z
          .enum(["bidirectional", "down"])
          .optional()
          .describe("Scroll pattern during profiling (default bidirectional)"),
        durationMs: z
          .number()
          .int()
          .min(500)
          .max(30000)
          .optional()
          .describe("Scroll profiling window in milliseconds (default 3500)"),
        waitForSelector: z
          .string()
          .optional()
          .describe("Optional CSS selector to wait for before scrolling"),
        executablePath: z
          .string()
          .optional()
          .describe("Optional explicit browser executable path override"),
      }),
      outputSchema: StructuredObjectSchema,
    },
    async (args) => {
      try {
        const report = await auditScrollJank(args);
        const text = formatAuditReport(report);
        return {
          content: [{ type: "text", text }],
          structuredContent: report as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `audit_scroll_jank failed: ${message}` }],
        };
      }
    },
  );

  server.registerTool(
    "inspect_render_hazards",
    {
      title: "Inspect DOM/CSS Render Hazards",
      description:
        "Fast DOM and CSS render hazard scan on a URL returning ranked fixes for scroll-hijacking, full-viewport fixed overlays, oversized SVGs, heavy backdrop-filters/box-shadows, layer explosions, and uncomposited animations.",
      inputSchema: z.object({
        url: z.string().url().describe("Target http:// or https:// URL to scan"),
        viewport: ViewportSchema.optional().describe("Viewport dimensions (default 1440x900)"),
        dpr: z.number().positive().optional().describe("Device pixel ratio (default 1)"),
        waitForSelector: z
          .string()
          .optional()
          .describe("Optional CSS selector to wait for before scanning"),
        executablePath: z
          .string()
          .optional()
          .describe("Optional explicit browser executable path override"),
      }),
      outputSchema: StructuredObjectSchema,
    },
    async (args) => {
      try {
        const report = await inspectRenderHazards(args);
        const text = formatHazardsReport(report);
        return {
          content: [{ type: "text", text }],
          structuredContent: report as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `inspect_render_hazards failed: ${message}` }],
        };
      }
    },
  );

  server.registerTool(
    "compare_perf",
    {
      title: "Compare Baseline vs Candidate Performance",
      description:
        "Run scroll jank audits on candidateUrl vs baselineUrl (or baselineMetrics JSON) and output exact FPS/p95/max deltas and hazard diffs.",
      inputSchema: z.object({
        candidateUrl: z.string().url().describe("Candidate http:// or https:// URL to verify"),
        baselineUrl: z
          .string()
          .url()
          .optional()
          .describe("Baseline http:// or https:// URL to compare against"),
        baselineMetrics: z
          .union([z.string(), StructuredObjectSchema])
          .optional()
          .describe("Previously captured baseline AuditReport JSON or object"),
        engines: z
          .array(EngineSchema)
          .min(1)
          .optional()
          .describe("Browser engines to run (defaults to chromium and firefox)"),
        viewport: ViewportSchema.optional().describe("Viewport dimensions (default 1440x900)"),
        dpr: z.number().positive().optional().describe("Device pixel ratio (default 1)"),
        scrollMode: z
          .enum(["bidirectional", "down"])
          .optional()
          .describe("Scroll pattern during profiling (default bidirectional)"),
        durationMs: z
          .number()
          .int()
          .min(500)
          .max(30000)
          .optional()
          .describe("Scroll profiling window in milliseconds (default 3500)"),
        waitForSelector: z
          .string()
          .optional()
          .describe("Optional CSS selector to wait for before scrolling"),
        executablePath: z
          .string()
          .optional()
          .describe("Optional explicit browser executable path override"),
      }),
      outputSchema: StructuredObjectSchema,
    },
    async (args) => {
      try {
        const report = await comparePerf({
          ...args,
          baselineMetrics: args.baselineMetrics as unknown as string | undefined,
        });
        const text = formatCompareReport(report);
        return {
          content: [{ type: "text", text }],
          structuredContent: report as unknown as Record<string, unknown>,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [{ type: "text", text: `compare_perf failed: ${message}` }],
        };
      }
    },
  );

  return server;
}

/** Start the MCP server over stdio. Never writes non-protocol bytes to stdout. */
export async function startMcpServer(): Promise<void> {
  const server = createMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(`jank-killer v${PACKAGE_VERSION} MCP server listening on stdio`);
}
