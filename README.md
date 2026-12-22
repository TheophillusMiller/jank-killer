# jank-killer

Cross-browser (**Chromium + Firefox/Gecko**) UI & scroll jank profiler CLI and MCP server that outputs **token-compressed bottleneck reports (~400 tokens)** so AI coding agents can diagnose and fix rendering lag in one shot.

[![npm version](https://img.shields.io/npm/v/jank-killer?color=cb3837)](https://www.npmjs.com/package/jank-killer)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/TheophillusMiller/jank-killer/blob/main/LICENSE)
[![CI](https://github.com/TheophillusMiller/jank-killer/actions/workflows/ci.yml/badge.svg)](https://github.com/TheophillusMiller/jank-killer/actions/workflows/ci.yml)

[![jank-killer MCP server – quality and maintenance score on Glama](https://glama.ai/mcp/servers/TheophillusMiller/jank-killer/badges/card.svg)](https://glama.ai/mcp/servers/TheophillusMiller/jank-killer)
[![Jank Killer MCP server](https://mcprush.com/badge/jank-killer-mcp/card.svg)](https://mcprush.com/to/jank-killer-mcp?ref=badge)

---

## Why `jank-killer`?

| Capability | Raw DevTools Trace | Chrome-only Playwright MCP | `jank-killer` |
| --- | --- | --- | --- |
| **Payload per audit** | 40,000+ tokens (JSON dump) | 3,000–10,000 tokens | **~400 tokens** (Markdown + structured JSON) |
| **Browser coverage** | Chromium only | Chromium only | **Chromium + Firefox / Gecko** |
| **Scroll & frame metrics** | Manual trace parsing | Needs custom scripts | **rAF FPS, p50/p95/max, long tasks, CLS, CDP paints/recalcs** |
| **Actionable root causes** | Generic flamegraph | Screenshot guesswork | **Exact CSS selectors, dimensions, and ranked fixes** |
| **Install footprint** | Manual export | Heavy browser downloads | **`playwright-core` + smart local browser discovery** |

---

## Real-World Case Study (`jank-killer compare`)

Live before/after audit on [`https://theophillus.is-a.dev`](https://theophillus.is-a.dev) after fixing the top hazards surfaced by `jank-killer`:

| Metric | Before → After | Impact |
| --- | --- | --- |
| **Scroll FPS** | `61.8 → 106.8 FPS` | **`+45 FPS`** |
| **Max Frame Spike** | Worst-frame delta | **`-5402.2ms`** |
| **CDP Paints** | `4,989 → 1,415` | **`-72%`** |
| **Render Hazards** | `6 → 0` | **All eliminated** |

Eliminated root causes: Lenis non-passive `wheel` hijack, `10020x60` `will-change` marquee layer, 19 persistent `will-change` promotions, and heavy paint shadows.

---

## 2-Minute Quickstart

### 1. Instant CLI Audit

```bash
npx jank-killer audit https://your-site.dev
```

Common CLI commands:

```bash
# Shorthand audit
npx jank-killer https://your-site.dev --mobile

# Fast DOM/CSS render hazard scan (no scroll wait)
npx jank-killer hazards https://your-site.dev

# Before/after regression check
npx jank-killer compare https://prod.example.com http://localhost:3000

# Full JSON output for CI pipelines
npx jank-killer audit https://your-site.dev --json
```

> **Browser discovery:** `jank-killer` uses `playwright-core` (no multi-GB postinstall downloads). It automatically finds Playwright caches or system Chrome/Edge/Brave binaries on Windows, macOS, and Linux. For Firefox/Gecko APZ & WebRender profiling, install Playwright's Gecko binary once:
>
> ```bash
> npx playwright install firefox
> ```

---

### 2. Connect as an MCP Server

#### Claude Code

```bash
claude mcp add jank-killer -- npx -y jank-killer mcp
```

Or add to `.mcp.json` / `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "jank-killer": {
      "command": "npx",
      "args": ["-y", "jank-killer", "mcp"]
    }
  }
}
```

#### Cursor (`.cursor/mcp.json`)

```json
{
  "mcpServers": {
    "jank-killer": {
      "command": "npx",
      "args": ["-y", "jank-killer", "mcp"]
    }
  }
}
```

#### Windsurf (`~/.codeium/windsurf/mcp_config.json`)

```json
{
  "mcpServers": {
    "jank-killer": {
      "command": "npx",
      "args": ["-y", "jank-killer", "mcp"]
    }
  }
}
```

#### Antigravity & Other Stdio MCP Hosts

```json
{
  "mcpServers": {
    "jank-killer": {
      "command": "npx",
      "args": ["-y", "jank-killer", "mcp"]
    }
  }
}
```

---

## Sample Compact Output

Real baseline output from `jank-killer audit https://theophillus.is-a.dev`:

```markdown
# jank-killer: https://theophillus.is-a.dev/ [WARN]
Viewport: 1440x900 dpr=1 | Scroll: bidirectional 3500ms | Hazards: 6 (1 critical)

| Engine | FPS | p50 | p95 | Max | Long Tasks | Paints | Recalcs | Status |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| chromium | 122.3 | 6.9ms | 7.1ms | 159.8ms | 0 (0ms) | 4754 | 1812 | janky |
| firefox | - | - | - | - | - | - | - | skipped |

- firefox skipped: Detected Zen Browser at C:\Program Files\Zen Browser\zen.exe, but Playwright Gecko profiling requires Playwright's patched Firefox binary. Run: npx playwright install firefox

Top Hazards:
1. [CRITICAL][gecko] `window` — Non-passive "touchmove/touchstart/wheel" listeners disable Gecko APZ async scrolling
   Fix: Pass { passive: true } or move scroll effects to CSS scroll-timeline/IntersectionObserver
2. [HIGH][both] `div.flex.w-max` (10020x60) — Oversized element (10020x60) promotes giant GPU texture via will-change: transform
   Fix: Remove persistent will-change and promote only during active short transitions
3. [HIGH][both] `nav.pointer-events-auto.flex (+18 more)` — 19 elements set persistent will-change, exploding compositor layer memory
   Fix: Remove global will-change rules; apply only to actively animating elements
4. [HIGH][both] `html.syne_ba40f8d-module__L0PX2a__variabl…` — Lenis smooth-scroll wrapper intercepts native wheel/scroll physics
   Fix: Use native browser scrolling or disable JS wheel interception on Gecko/touch
5. [MEDIUM][both] `div.pointer-events-none.absolute` (175x127) ×6 elements — Multi-pass box-shadow (2 blurred layers, up to 6px blur) inflates paint cost
   Fix: Consolidate to a single subtle shadow or pre-render glow on a pseudo-element
6. [MEDIUM][both] `div.absolute.inset-x-0` (421x257) — Heavy box-shadow (24px blur) inflates paint cost
   Fix: Consolidate to a single subtle shadow or pre-render glow on a pseudo-element
```

---

## MCP Tools Reference

| Tool | Purpose | Key Parameters | Output |
| --- | --- | --- | --- |
| `audit_scroll_jank` | Cross-browser scroll & frame-pacing audit | `url`, `engines?`, `viewport?`, `dpr?`, `scrollMode?`, `durationMs?`, `waitForSelector?`, `executablePath?` | Compact Markdown summary + `structuredContent` (`engines`, `hazards`, `summary`) |
| `inspect_render_hazards` | Fast DOM/CSS render hazard scan | `url`, `viewport?`, `dpr?`, `waitForSelector?`, `executablePath?` | Ranked culprits (scroll hijack, fixed overlays, oversized SVGs, heavy blurs/shadows, layer explosions, uncomposited animations) |
| `compare_perf` | Before/after performance diff | `candidateUrl`, `baselineUrl?` or `baselineMetrics?`, `engines?`, `viewport?`, `durationMs?` | `fpsDelta`, `p95DeltaMs`, `maxDeltaMs`, `verdict` (`improved` \| `regressed` \| `neutral`), `hazardDiff` |

---

## What Hazards Are Detected?

1. **Non-passive `wheel` / `touchmove` listeners & smooth-scroll hijackers** (`lenis`, `has-scroll-smooth`) that disable Firefox/Gecko APZ async scrolling.
2. **Full-viewport `position: fixed` overlays** (`>= 80%` viewport coverage) that break WebRender Picture Caching and cause full-screen overdraw.
3. **Oversized inline `<svg>` elements** (`>= 512px`) with active transforms/filters that trigger expensive CPU blob re-rasterization in Gecko.
4. **Heavy `backdrop-filter` blurs & multi-pass `box-shadow` stacks** on scrolling elements.
5. **Persistent `will-change` layer explosions** and oversized (`> 1600px`) rounded clipped GPU surfaces.
6. **Uncomposited CSS animations** mutating layout/paint properties (`top`, `left`, `width`, `height`, `background-position`) via `document.getAnimations()`.

---

## License

MIT © 2026 [Linkar Minn Khaing (TheophillusMiller)](https://github.com/TheophillusMiller)
