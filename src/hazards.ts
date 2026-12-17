import type { Page } from "playwright-core";
import type { EngineImpact, HazardCategory, HazardSeverity, RenderHazard } from "./types.js";

/**
 * In-page init script injected before navigation to capture non-passive
 * wheel/touch listeners, long tasks, layout shifts, and rAF frame deltas.
 */
export const LISTENER_TRACKER_INIT_SCRIPT = `
(() => {
  if (window.__jkInstalled) return;
  window.__jkInstalled = true;

  const trackedEvents = new Set(["wheel", "mousewheel", "touchmove", "touchstart"]);
  window.__jkNonPassiveListeners = [];
  window.__jkLongTasks = [];
  window.__jkCls = 0;

  function describeTarget(target) {
    if (!target) return "unknown";
    if (target === window) return "window";
    if (target === document) return "document";
    if (target === document.documentElement) return "html";
    if (target === document.body) return "body";
    if (target instanceof Element) {
      const tag = target.tagName.toLowerCase();
      if (target.id) return tag + "#" + target.id;
      const cls = typeof target.className === "string"
        ? target.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2).join(".")
        : "";
      return cls ? tag + "." + cls : tag;
    }
    return String(target.constructor && target.constructor.name || "EventTarget");
  }

  const origAdd = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function(type, listener, options) {
    try {
      if (trackedEvents.has(type)) {
        const isRoot =
          this === window ||
          this === document ||
          this === document.documentElement ||
          this === document.body;
        const passiveVal =
          options && typeof options === "object" ? options.passive : undefined;
        // Root targets default to passive:true in modern browsers unless { passive: false } is explicit.
        // Non-root elements default to passive:false unless { passive: true } is explicit.
        const isNonPassive = isRoot ? passiveVal === false : passiveVal !== true;
        if (isNonPassive) {
          window.__jkNonPassiveListeners.push({
            type,
            selector: describeTarget(this),
            isRoot
          });
        }
      }
    } catch (_) {}
    return origAdd.call(this, type, listener, options);
  };

  if (typeof PerformanceObserver !== "undefined") {
    try {
      const longTaskObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          window.__jkLongTasks.push(entry.duration);
        }
      });
      longTaskObs.observe({ type: "longtask", buffered: true });
    } catch (_) {}

    try {
      const clsObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.hadRecentInput && typeof entry.value === "number") {
            window.__jkCls += entry.value;
          }
        }
      });
      clsObs.observe({ type: "layout-shift", buffered: true });
    } catch (_) {}
  }

  let rafRunning = false;
  let rafId = 0;
  let lastTs = 0;
  let deltas = [];

  window.__jkResetPerfWindow = () => {
    window.__jkLongTasks = [];
    window.__jkCls = 0;
    deltas = [];
    lastTs = 0;
  };

  window.__jkStartRaf = () => {
    deltas = [];
    lastTs = 0;
    rafRunning = true;
    const tick = (ts) => {
      if (!rafRunning) return;
      if (lastTs > 0) {
        deltas.push(ts - lastTs);
      }
      lastTs = ts;
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
  };

  window.__jkStopRaf = () => {
    rafRunning = false;
    if (rafId) cancelAnimationFrame(rafId);
    return {
      frameDeltas: deltas.slice(),
      longTasks: window.__jkLongTasks.slice(),
      cls: window.__jkCls
    };
  };
})();
`;

export interface RawHazard {
  category: HazardCategory;
  severity: HazardSeverity;
  engineImpact: EngineImpact;
  selector: string;
  dimensions?: string;
  reason: string;
  suggestedFix: string;
}

const SEVERITY_WEIGHT: Record<HazardSeverity, number> = {
  critical: 100,
  high: 70,
  medium: 40,
  low: 15,
};

const IMPACT_WEIGHT: Record<EngineImpact, number> = {
  both: 15,
  gecko: 10,
  chromium: 10,
};

/** Deduplicate, score, and deterministically rank detected render hazards. */
export function rankHazards(
  raw: Array<RawHazard | RenderHazard>,
  maxHazards = 8,
): RenderHazard[] {
  const byKey = new Map<string, RenderHazard>();

  for (const item of raw) {
    const id = `${item.category}:${item.selector}`;
    const score = SEVERITY_WEIGHT[item.severity] + IMPACT_WEIGHT[item.engineImpact];
    const candidate: RenderHazard = {
      id,
      category: item.category,
      severity: item.severity,
      engineImpact: item.engineImpact,
      selector: item.selector,
      ...(item.dimensions ? { dimensions: item.dimensions } : {}),
      reason: item.reason,
      suggestedFix: item.suggestedFix,
      score,
    };

    const existing = byKey.get(id);
    if (!existing || candidate.score > existing.score) {
      byKey.set(id, candidate);
    }
  }

  return Array.from(byKey.values())
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, Math.max(1, maxHazards));
}

/** Run in-page DOM/CSS render hazard diagnostics on a loaded Playwright Page. */
export async function scanRenderHazards(
  page: Page,
  maxHazards = 8,
): Promise<RenderHazard[]> {
  const raw = await page.evaluate((): RawHazard[] => {
    const hazards: RawHazard[] = [];
    const vw = window.innerWidth || 1440;
    const vh = window.innerHeight || 900;
    const viewportArea = vw * vh;

    function shortSelector(el: Element): string {
      const tag = el.tagName.toLowerCase();
      if (el.id) {
        return `${tag}#${el.id}`;
      }
      const cls =
        typeof el.className === "string"
          ? el.className
              .trim()
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 2)
              .join(".")
          : "";
      if (cls) {
        return `${tag}.${cls}`;
      }
      const parent = el.parentElement;
      if (parent && parent !== document.documentElement) {
        const pTag = parent.tagName.toLowerCase();
        return `${pTag}>${tag}`;
      }
      return tag;
    }

    function fmtDims(rect: DOMRect): string {
      return `${Math.round(rect.width)}x${Math.round(rect.height)}`;
    }

    // 1. Non-passive wheel/touchmove listeners & smooth-scroll hijack markers
    const nonPassive: Array<{ type: string; selector: string; isRoot: boolean }> =
      (window as unknown as { __jkNonPassiveListeners?: Array<{ type: string; selector: string; isRoot: boolean }> })
        .__jkNonPassiveListeners ?? [];

    const seenListeners = new Set<string>();
    for (const entry of nonPassive) {
      const key = `${entry.type}:${entry.selector}`;
      if (seenListeners.has(key)) continue;
      seenListeners.add(key);
      hazards.push({
        category: "scroll-hijack",
        severity: entry.isRoot ? "critical" : "high",
        engineImpact: "gecko",
        selector: entry.selector,
        reason: `Non-passive "${entry.type}" listener disables Gecko APZ async scrolling`,
        suggestedFix: `Pass { passive: true } or move scroll effects to CSS scroll-timeline/IntersectionObserver`,
      });
    }

    const hijackMarkers = [
      { sel: "html.lenis, .lenis-smooth, [data-lenis-prevent]", name: "Lenis smooth-scroll" },
      { sel: ".has-scroll-smooth, [data-scroll-container]", name: "Locomotive/custom smooth-scroll" },
    ];
    for (const marker of hijackMarkers) {
      const el = document.querySelector(marker.sel);
      if (el) {
        hazards.push({
          category: "scroll-hijack",
          severity: "high",
          engineImpact: "both",
          selector: shortSelector(el),
          reason: `${marker.name} wrapper intercepts native wheel/scroll physics`,
          suggestedFix: "Use native browser scrolling or disable JS wheel interception on Gecko/touch",
        });
      }
    }

    const allElements = Array.from(document.querySelectorAll("*"));
    let willChangeCount = 0;
    const willChangeSamples: Element[] = [];

    for (const el of allElements) {
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden") {
        continue;
      }

      const rect = el.getBoundingClientRect();
      const area = rect.width * rect.height;

      // 2. Full-viewport position: fixed overlays (>= 80% viewport coverage)
      if (
        style.position === "fixed" &&
        parseFloat(style.opacity || "1") > 0 &&
        area >= viewportArea * 0.8 &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        const hasBlendOrBlur =
          (style.backdropFilter && style.backdropFilter !== "none") ||
          (style.mixBlendMode && style.mixBlendMode !== "normal");
        hazards.push({
          category: "fixed-overlay",
          severity: hasBlendOrBlur ? "critical" : "high",
          engineImpact: "gecko",
          selector: shortSelector(el),
          dimensions: fmtDims(rect),
          reason: `Full-viewport fixed overlay covers ${Math.round((area / viewportArea) * 100)}% of screen, breaking WebRender Picture Caching`,
          suggestedFix: "Scope overlay to smaller bounds, avoid full-screen fixed noise/blur layers, or use static body background",
        });
      }

      // 3. Oversized inline <svg> (>= 512px)
      if (el.tagName.toLowerCase() === "svg") {
        const maxDim = Math.max(rect.width, rect.height);
        if (maxDim >= 512) {
          const animatedOrTransformed =
            style.transform !== "none" ||
            (style.animationName && style.animationName !== "none") ||
            (style.filter && style.filter !== "none");
          hazards.push({
            category: "oversized-svg",
            severity: animatedOrTransformed || maxDim >= 800 ? "critical" : "high",
            engineImpact: "gecko",
            selector: shortSelector(el),
            dimensions: fmtDims(rect),
            reason: `Oversized inline <svg> (${fmtDims(rect)}) triggers expensive CPU blob re-rasterization in Gecko`,
            suggestedFix: "Rasterize large decorative SVGs to WebP/AVIF or CSS gradients, or cap dimensions < 512px",
          });
        }
      }

      // 4. Heavy backdrop-filter blurs & multi-pass box-shadow stacks
      const backdrop = style.backdropFilter || "";
      const blurMatch = backdrop.match(/blur\(([\d.]+)px\)/);
      const blurPx = blurMatch ? parseFloat(blurMatch[1]!) : 0;
      if (blurPx >= 8 && rect.width >= 80 && rect.height >= 80) {
        hazards.push({
          category: "heavy-paint-effect",
          severity: blurPx >= 20 || area >= viewportArea * 0.4 ? "critical" : "high",
          engineImpact: "both",
          selector: shortSelector(el),
          dimensions: fmtDims(rect),
          reason: `Heavy backdrop-filter: blur(${blurPx}px) forces per-frame backdrop readback during scroll`,
          suggestedFix: "Reduce blur radius (< 8px), shrink blurred area, or replace with translucent solid background",
        });
      }

      const shadow = style.boxShadow;
      if (shadow && shadow !== "none" && rect.width >= 120 && rect.height >= 120) {
        // Count shadow layers by splitting top-level commas outside rgb()/rgba()
        const shadowCount = shadow.split(/,(?![^(]*\))/).length;
        const maxShadowBlur = Array.from(shadow.matchAll(/(?:px\s+){2}([\d.]+)px/g)).reduce(
          (max, m) => Math.max(max, parseFloat(m[1]!)),
          0,
        );
        if (shadowCount >= 3 || maxShadowBlur >= 24) {
          hazards.push({
            category: "heavy-paint-effect",
            severity: shadowCount >= 4 || maxShadowBlur >= 48 ? "high" : "medium",
            engineImpact: "both",
            selector: shortSelector(el),
            dimensions: fmtDims(rect),
            reason: `Multi-pass box-shadow (${shadowCount} layers, up to ${Math.round(maxShadowBlur)}px blur) inflates paint cost`,
            suggestedFix: "Consolidate to a single subtle shadow or pre-render glow on a pseudo-element",
          });
        }
      }

      // 5. Large will-change / oversized rounded GPU surfaces
      const wc = style.willChange;
      if (wc && wc !== "auto") {
        willChangeCount += 1;
        willChangeSamples.push(el);
        if (Math.max(rect.width, rect.height) > 1600) {
          hazards.push({
            category: "layer-explosion",
            severity: "high",
            engineImpact: "both",
            selector: shortSelector(el),
            dimensions: fmtDims(rect),
            reason: `Oversized element (${fmtDims(rect)}) promotes giant GPU texture via will-change: ${wc}`,
            suggestedFix: "Remove persistent will-change and promote only during active short transitions",
          });
        }
      } else if (
        Math.max(rect.width, rect.height) > 1600 &&
        parseFloat(style.borderTopLeftRadius || "0") >= 16 &&
        style.overflow !== "visible" &&
        style.position !== "static"
      ) {
        hazards.push({
          category: "layer-explosion",
          severity: "medium",
          engineImpact: "gecko",
          selector: shortSelector(el),
          dimensions: fmtDims(rect),
          reason: `Oversized rounded clipped surface (${fmtDims(rect)}) stresses WebRender clip masks`,
          suggestedFix: "Avoid overflow clipping + large border-radius on >1600px containers",
        });
      }
    }

    if (willChangeCount >= 8) {
      const sample = willChangeSamples[0];
      hazards.push({
        category: "layer-explosion",
        severity: willChangeCount >= 20 ? "critical" : "high",
        engineImpact: "both",
        selector: sample ? `${shortSelector(sample)} (+${willChangeCount - 1} more)` : `will-change (${willChangeCount})`,
        reason: `${willChangeCount} elements set persistent will-change, exploding compositor layer memory`,
        suggestedFix: "Remove global will-change rules; apply only to actively animating elements",
      });
    }

    // 6. Uncomposited animated properties via document.getAnimations()
    const uncompositedProps = new Set([
      "top",
      "left",
      "right",
      "bottom",
      "width",
      "height",
      "margin",
      "marginTop",
      "marginLeft",
      "marginRight",
      "marginBottom",
      "padding",
      "paddingTop",
      "paddingLeft",
      "backgroundPosition",
      "backgroundPositionX",
      "backgroundPositionY",
      "boxShadow",
      "borderRadius",
      "fontSize",
    ]);

    if (typeof document.getAnimations === "function") {
      for (const anim of document.getAnimations()) {
        if (anim.playState !== "running") continue;
        const effect = anim.effect as KeyframeEffect | null;
        if (!effect || typeof effect.getKeyframes !== "function") continue;
        const target = effect.target;
        if (!(target instanceof Element)) continue;
        const frames = effect.getKeyframes();
        const foundProps = new Set<string>();
        for (const frame of frames) {
          for (const key of Object.keys(frame)) {
            if (uncompositedProps.has(key)) {
              foundProps.add(key);
            }
          }
        }
        if (foundProps.size > 0) {
          const propList = Array.from(foundProps).slice(0, 3).join(", ");
          hazards.push({
            category: "uncomposited-animation",
            severity: "high",
            engineImpact: "both",
            selector: shortSelector(target),
            dimensions: fmtDims(target.getBoundingClientRect()),
            reason: `Running animation mutates layout/paint property (${propList}) on main thread`,
            suggestedFix: "Animate transform/opacity on GPU compositor instead of layout/paint properties",
          });
        }
      }
    }

    return hazards;
  });

  return rankHazards(raw, maxHazards);
}
