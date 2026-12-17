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
  let warmupSkipCount = 0;
  let deltas = [];

  window.__jkResetPerfWindow = () => {
    window.__jkLongTasks = [];
    window.__jkCls = 0;
    warmupSkipCount = 0;
    deltas = [];
    lastTs = 0;
  };

  window.__jkStartRaf = (warmupDeltas = 2) => {
    deltas = [];
    lastTs = 0;
    warmupSkipCount = Math.max(0, Number(warmupDeltas) || 0);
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
    const frameDeltas =
      deltas.length > warmupSkipCount ? deltas.slice(warmupSkipCount) : deltas.slice();
    return {
      frameDeltas,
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
  count?: number;
  reason: string;
  suggestedFix: string;
}

export interface ParsedBoxShadowLayer {
  raw: string;
  inset: boolean;
  offsetX: number;
  offsetY: number;
  blur: number;
  spread: number;
  color: string | null;
  isTransparent: boolean;
  isZeroGeometry: boolean;
  isVisibleBlurred: boolean;
}

export interface BoxShadowAnalysis {
  layers: ParsedBoxShadowLayer[];
  visibleBlurredCount: number;
  maxBlurPx: number;
  isHazard: boolean;
}

/** Split a CSS `box-shadow` value into layers on top-level commas outside `(...)`. */
export function splitBoxShadowLayers(shadow: string): string[] {
  const trimmed = shadow.trim();
  if (!trimmed || trimmed.toLowerCase() === "none") {
    return [];
  }

  const layers: string[] = [];
  let depth = 0;
  let start = 0;

  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i]!;
    if (ch === "(") {
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (ch === "," && depth === 0) {
      const part = trimmed.slice(start, i).trim();
      if (part) layers.push(part);
      start = i + 1;
    }
  }

  const tail = trimmed.slice(start).trim();
  if (tail) layers.push(tail);
  return layers;
}

function tokenizeBoxShadowLayer(layer: string): string[] {
  const tokens: string[] = [];
  let depth = 0;
  let start = -1;

  for (let i = 0; i < layer.length; i += 1) {
    const ch = layer[i]!;
    if (ch === "(") {
      if (start === -1) start = i;
      depth += 1;
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
    } else if (/\s/.test(ch) && depth === 0) {
      if (start !== -1) {
        tokens.push(layer.slice(start, i));
        start = -1;
      }
    } else if (start === -1) {
      start = i;
    }
  }

  if (start !== -1) {
    tokens.push(layer.slice(start));
  }
  return tokens;
}

function parseCssLengthPx(token: string): number | null {
  if (token === "0") return 0;
  const match = token.match(/^([+-]?(?:\d+\.?\d*|\.\d+))(px|rem|em)$/i);
  if (!match) return null;
  const value = parseFloat(match[1]!);
  if (!Number.isFinite(value)) return null;
  const unit = match[2]!.toLowerCase();
  if (unit === "rem" || unit === "em") {
    return value * 16;
  }
  return value;
}

function isTransparentColor(color: string | null): boolean {
  if (!color) return false;
  const c = color.trim().toLowerCase();
  if (c === "transparent") return true;
  if (/^#[0-9a-f]{3}0$/i.test(c) || /^#[0-9a-f]{6}00$/i.test(c)) {
    return true;
  }
  const slashAlpha = c.match(/^[a-z-]+\([^)]*\/\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s*\)$/i);
  if (slashAlpha) {
    const alpha = parseFloat(slashAlpha[1]!);
    return Number.isFinite(alpha) && alpha <= 0;
  }
  const legacyAlpha = c.match(/^(?:rgba?|hsla?)\([^,]+,[^,]+,[^,]+,\s*([+-]?(?:\d+\.?\d*|\.\d+))(%?)\s*\)$/i);
  if (legacyAlpha) {
    const alpha = parseFloat(legacyAlpha[1]!);
    return Number.isFinite(alpha) && alpha <= 0;
  }
  return false;
}

/** Parse a CSS `box-shadow` string and ignore transparent no-ops and 0px-blur hairlines. */
export function analyzeBoxShadow(shadow: string): BoxShadowAnalysis {
  const rawLayers = splitBoxShadowLayers(shadow);
  const layers: ParsedBoxShadowLayer[] = [];

  for (const raw of rawLayers) {
    const tokens = tokenizeBoxShadowLayer(raw);
    let inset = false;
    const lengths: number[] = [];
    const colorParts: string[] = [];

    for (const token of tokens) {
      if (token.toLowerCase() === "inset") {
        inset = true;
        continue;
      }
      const len = parseCssLengthPx(token);
      if (len !== null) {
        lengths.push(len);
        continue;
      }
      colorParts.push(token);
    }

    const offsetX = lengths[0] ?? 0;
    const offsetY = lengths[1] ?? 0;
    const blur = Math.max(0, lengths[2] ?? 0);
    const spread = lengths[3] ?? 0;
    const color = colorParts.length > 0 ? colorParts.join(" ") : null;
    const isTransparent = isTransparentColor(color);
    const isZeroGeometry = offsetX === 0 && offsetY === 0 && blur === 0 && spread === 0;
    const isVisibleBlurred = !isTransparent && !isZeroGeometry && blur > 0;

    layers.push({
      raw,
      inset,
      offsetX,
      offsetY,
      blur,
      spread,
      color,
      isTransparent,
      isZeroGeometry,
      isVisibleBlurred,
    });
  }

  let visibleBlurredCount = 0;
  let maxBlurPx = 0;
  for (const layer of layers) {
    if (!layer.isVisibleBlurred) continue;
    visibleBlurredCount += 1;
    if (layer.blur > maxBlurPx) {
      maxBlurPx = layer.blur;
    }
  }

  return {
    layers,
    visibleBlurredCount,
    maxBlurPx,
    isHazard: visibleBlurredCount >= 2 || maxBlurPx >= 24,
  };
}

/** Evaluate whether an element's `box-shadow` represents a meaningful paint hazard. */
export function evaluateBoxShadowHazard(
  shadow: string,
  width: number,
  height: number,
  selector: string,
): RawHazard | null {
  if (width < 100 || height < 100) {
    return null;
  }
  const analysis = analyzeBoxShadow(shadow);
  if (!analysis.isHazard) {
    return null;
  }

  const dims = `${Math.round(width)}x${Math.round(height)}`;
  const severity: HazardSeverity =
    analysis.visibleBlurredCount >= 3 || analysis.maxBlurPx >= 48 ? "high" : "medium";
  const reason =
    analysis.visibleBlurredCount >= 2
      ? `Multi-pass box-shadow (${analysis.visibleBlurredCount} blurred layers, up to ${Math.round(analysis.maxBlurPx)}px blur) inflates paint cost`
      : `Heavy box-shadow (${Math.round(analysis.maxBlurPx)}px blur) inflates paint cost`;

  return {
    category: "heavy-paint-effect",
    severity,
    engineImpact: "both",
    selector,
    dimensions: dims,
    reason,
    suggestedFix: "Consolidate to a single subtle shadow or pre-render glow on a pseudo-element",
  };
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

function componentPatternForSelector(selector: string): string {
  if (selector.includes("#") || /\s/.test(selector) || selector.includes(">")) {
    return selector;
  }
  const parts = selector.split(".").filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]}.${parts[1]}`;
  }
  return selector;
}

/** Deduplicate, collapse repeated components, score, and deterministically rank detected render hazards. */
export function rankHazards(
  raw: Array<RawHazard | RenderHazard>,
  maxHazards = 8,
): RenderHazard[] {
  const byGroup = new Map<
    string,
    { hazard: RenderHazard; selectors: Set<string>; count: number; pattern: string }
  >();

  for (const item of raw) {
    const isRanked = "id" in item && "score" in item;
    const score = SEVERITY_WEIGHT[item.severity] + IMPACT_WEIGHT[item.engineImpact];
    const pattern = componentPatternForSelector(item.selector);
    const groupKey = `${item.category}|${pattern}|${item.suggestedFix}`;
    const itemCount = item.count ?? 1;

    const candidate: RenderHazard = {
      id: isRanked ? item.id : `${item.category}:${item.selector}`,
      category: item.category,
      severity: item.severity,
      engineImpact: item.engineImpact,
      selector: item.selector,
      ...(item.dimensions ? { dimensions: item.dimensions } : {}),
      ...(itemCount > 1 ? { count: itemCount } : {}),
      reason: item.reason,
      suggestedFix: item.suggestedFix,
      score,
    };

    const existing = byGroup.get(groupKey);
    if (!existing) {
      byGroup.set(groupKey, {
        hazard: candidate,
        selectors: new Set([item.selector]),
        count: itemCount,
        pattern,
      });
    } else {
      existing.selectors.add(item.selector);
      existing.count = isRanked
        ? Math.max(existing.count, itemCount)
        : existing.count + itemCount;
      if (candidate.score > existing.hazard.score) {
        existing.hazard = candidate;
      }
    }
  }

  const usedIds = new Set<string>();
  const collapsed: RenderHazard[] = [];

  for (const group of byGroup.values()) {
    const effectiveSelector =
      group.selectors.size === 1 ? Array.from(group.selectors)[0]! : group.pattern;
    const baseId = `${group.hazard.category}:${effectiveSelector}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) {
      id = `${baseId}#${suffix}`;
      suffix += 1;
    }
    usedIds.add(id);

    collapsed.push({
      ...group.hazard,
      id,
      selector: effectiveSelector,
      ...(group.count > 1 ? { count: group.count } : {}),
    });
  }

  return collapsed
    .sort((a, b) => b.score - a.score || (b.count ?? 1) - (a.count ?? 1) || a.id.localeCompare(b.id))
    .slice(0, Math.max(1, maxHazards));
}

interface ShadowCandidate {
  selector: string;
  width: number;
  height: number;
  boxShadow: string;
}

/** Run in-page DOM/CSS render hazard diagnostics on a loaded Playwright Page. */
export async function scanRenderHazards(
  page: Page,
  maxHazards = 8,
): Promise<RenderHazard[]> {
  const { hazards, shadowCandidates } = await page.evaluate(
    (): { hazards: RawHazard[]; shadowCandidates: ShadowCandidate[] } => {
      const hazards: RawHazard[] = [];
      const shadowCandidates: ShadowCandidate[] = [];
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

    const listenersBySelector = new Map<string, { types: Set<string>; isRoot: boolean }>();
    for (const entry of nonPassive) {
      const existing = listenersBySelector.get(entry.selector);
      if (existing) {
        existing.types.add(entry.type);
        existing.isRoot = existing.isRoot || entry.isRoot;
      } else {
        listenersBySelector.set(entry.selector, {
          types: new Set([entry.type]),
          isRoot: entry.isRoot,
        });
      }
    }
    for (const [selector, info] of listenersBySelector.entries()) {
      const typeList = Array.from(info.types).sort().join("/");
      hazards.push({
        category: "scroll-hijack",
        severity: info.isRoot ? "critical" : "high",
        engineImpact: "gecko",
        selector,
        reason: `Non-passive "${typeList}" ${info.types.size > 1 ? "listeners disable" : "listener disables"} Gecko APZ async scrolling`,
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
      if (shadow && shadow !== "none" && rect.width >= 100 && rect.height >= 100) {
        shadowCandidates.push({
          selector: shortSelector(el),
          width: rect.width,
          height: rect.height,
          boxShadow: shadow,
        });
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

      return { hazards, shadowCandidates };
    },
  );

  for (const candidate of shadowCandidates) {
    const shadowHazard = evaluateBoxShadowHazard(
      candidate.boxShadow,
      candidate.width,
      candidate.height,
      candidate.selector,
    );
    if (shadowHazard) {
      hazards.push(shadowHazard);
    }
  }

  return rankHazards(hazards, maxHazards);
}
