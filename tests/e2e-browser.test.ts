import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  auditScrollJank,
  detectAvailableBrowsers,
  estimateTokens,
  formatAuditReport,
  formatHazardsReport,
  inspectRenderHazards,
} from "../src/index.js";

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>jank-killer fixture</title>
  <style>
    body { margin: 0; font-family: sans-serif; }
    .spacer { height: 4200px; background: linear-gradient(#f8fafc, #e2e8f0); padding: 32px; }
    .fixed-backdrop {
      position: fixed;
      inset: 0;
      pointer-events: none;
      backdrop-filter: blur(16px);
      background: rgba(255, 255, 255, 0.12);
      z-index: 10;
    }
    .hero-svg {
      display: block;
      width: 900px;
      height: 900px;
      transform: translate3d(0, 0, 0);
    }
    @keyframes shiftTop {
      0% { top: 20px; }
      50% { top: 48px; }
      100% { top: 20px; }
    }
    .uncomposited-box {
      position: relative;
      width: 200px;
      height: 100px;
      background: #0ea5e9;
      animation: shiftTop 1s infinite linear;
    }
  </style>
</head>
<body>
  <div class="fixed-backdrop"></div>
  <div class="spacer">
    <h1>Scroll Fixture</h1>
    <div class="uncomposited-box">Moving</div>
    <svg class="hero-svg" width="900" height="900" viewBox="0 0 900 900">
      <circle cx="450" cy="450" r="400" fill="#6366f1" />
    </svg>
  </div>
  <script>
    window.addEventListener("wheel", function () {}, { passive: false });
  </script>
</body>
</html>`;

describe("e2e browser smoke test against local fixture", () => {
  let server: http.Server;
  let fixtureUrl: string;

  beforeAll(async () => {
    server = http.createServer((_req, res) => {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(FIXTURE_HTML);
    });

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = server.address() as AddressInfo;
    fixtureUrl = `http://127.0.0.1:${addr.port}/`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it("profiles a real local browser and detects planted rendering hazards", async () => {
    const detected = detectAvailableBrowsers();
    const hasPlaywrightEngine =
      detected.chromium.compatibleWithPlaywright || detected.firefox.compatibleWithPlaywright;

    if (!hasPlaywrightEngine) {
      throw new Error("Expected at least one local Playwright-compatible browser on this machine.");
    }

    const report = await auditScrollJank({
      url: fixtureUrl,
      durationMs: 1100,
    });

    const activeEngines = report.engines.filter((e) => e.frames && e.status !== "skipped" && e.status !== "error");
    expect(activeEngines.length).toBeGreaterThanOrEqual(1);
    expect(activeEngines[0]!.frames!.fps).toBeGreaterThan(0);
    expect(activeEngines[0]!.frames!.frameCount).toBeGreaterThan(5);

    const categories = new Set(report.hazards.map((h) => h.category));
    expect(categories.has("fixed-overlay")).toBe(true);
    expect(categories.has("oversized-svg")).toBe(true);
    expect(categories.has("scroll-hijack")).toBe(true);

    const formatted = formatAuditReport(report);
    expect(estimateTokens(formatted)).toBeLessThan(700);

    const hazardsOnly = await inspectRenderHazards({ url: fixtureUrl });
    expect(hazardsOnly.hazards.length).toBeGreaterThanOrEqual(3);
    expect(estimateTokens(formatHazardsReport(hazardsOnly))).toBeLessThan(700);
  }, 45000);
});
