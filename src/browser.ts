import { existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, firefox, type Browser } from "playwright-core";
import type { EngineName, ResolvedBrowser } from "./types.js";

interface BrowserCandidate {
  label: string;
  path: string;
}

function getPlaywrightCacheDirs(): string[] {
  const dirs: string[] = [];
  if (process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== "0") {
    dirs.push(process.env.PLAYWRIGHT_BROWSERS_PATH);
  }
  const home = os.homedir();
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA ?? path.join(home, "AppData", "Local");
    dirs.push(path.join(localAppData, "ms-playwright"));
  } else if (process.platform === "darwin") {
    dirs.push(path.join(home, "Library", "Caches", "ms-playwright"));
  } else {
    const xdgCache = process.env.XDG_CACHE_HOME ?? path.join(home, ".cache");
    dirs.push(path.join(xdgCache, "ms-playwright"));
  }
  return dirs;
}

function findPlaywrightCachedExecutable(engine: EngineName): string | undefined {
  const cacheDirs = getPlaywrightCacheDirs();
  for (const cacheDir of cacheDirs) {
    if (!existsSync(cacheDir)) {
      continue;
    }
    let entries: string[];
    try {
      entries = readdirSync(cacheDir).sort().reverse();
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (engine === "chromium") {
        if (!entry.startsWith("chromium-") && !entry.startsWith("chromium_headless_shell-")) {
          continue;
        }
        const candidates =
          process.platform === "win32"
            ? [
                path.join(cacheDir, entry, "chrome-win", "chrome.exe"),
                path.join(cacheDir, entry, "chrome-win64", "chrome.exe"),
                path.join(cacheDir, entry, "chrome-headless-shell-win64", "chrome-headless-shell.exe"),
              ]
            : process.platform === "darwin"
              ? [
                  path.join(cacheDir, entry, "chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"),
                  path.join(cacheDir, entry, "chrome-mac-arm64", "Chromium.app", "Contents", "MacOS", "Chromium"),
                ]
              : [
                  path.join(cacheDir, entry, "chrome-linux", "chrome"),
                  path.join(cacheDir, entry, "chrome-linux64", "chrome"),
                  path.join(cacheDir, entry, "chrome-headless-shell-linux64", "chrome-headless-shell"),
                ];
        const hit = candidates.find((p) => existsSync(p));
        if (hit) {
          return hit;
        }
      } else {
        if (!entry.startsWith("firefox-")) {
          continue;
        }
        const candidates =
          process.platform === "win32"
            ? [path.join(cacheDir, entry, "firefox", "firefox.exe")]
            : process.platform === "darwin"
              ? [path.join(cacheDir, entry, "firefox", "Nightly.app", "Contents", "MacOS", "firefox")]
              : [path.join(cacheDir, entry, "firefox", "firefox")];
        const hit = candidates.find((p) => existsSync(p));
        if (hit) {
          return hit;
        }
      }
    }
  }
  return undefined;
}

function getSystemChromiumCandidates(): BrowserCandidate[] {
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles ?? "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return [
      { label: "Google Chrome", path: path.join(pf, "Google", "Chrome", "Application", "chrome.exe") },
      { label: "Google Chrome", path: path.join(pf86, "Google", "Chrome", "Application", "chrome.exe") },
      { label: "Google Chrome", path: path.join(local, "Google", "Chrome", "Application", "chrome.exe") },
      { label: "Microsoft Edge", path: path.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe") },
      { label: "Microsoft Edge", path: path.join(pf, "Microsoft", "Edge", "Application", "msedge.exe") },
      { label: "Brave Browser", path: path.join(pf, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { label: "Brave Browser", path: path.join(local, "BraveSoftware", "Brave-Browser", "Application", "brave.exe") },
      { label: "Chromium", path: path.join(local, "Chromium", "Application", "chrome.exe") },
    ];
  }
  if (process.platform === "darwin") {
    return [
      { label: "Google Chrome", path: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { label: "Microsoft Edge", path: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { label: "Brave Browser", path: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" },
      { label: "Chromium", path: "/Applications/Chromium.app/Contents/MacOS/Chromium" },
    ];
  }
  return [
    { label: "Google Chrome", path: "/usr/bin/google-chrome" },
    { label: "Google Chrome", path: "/usr/bin/google-chrome-stable" },
    { label: "Chromium", path: "/usr/bin/chromium" },
    { label: "Chromium", path: "/usr/bin/chromium-browser" },
    { label: "Chromium (Snap)", path: "/snap/bin/chromium" },
    { label: "Microsoft Edge", path: "/usr/bin/microsoft-edge" },
    { label: "Brave Browser", path: "/usr/bin/brave-browser" },
  ];
}

function getSystemGeckoCandidates(): BrowserCandidate[] {
  if (process.platform === "win32") {
    const pf = process.env.ProgramFiles ?? "C:\\Program Files";
    const pf86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    const local = process.env.LOCALAPPDATA ?? path.join(os.homedir(), "AppData", "Local");
    return [
      { label: "Mozilla Firefox", path: path.join(pf, "Mozilla Firefox", "firefox.exe") },
      { label: "Mozilla Firefox", path: path.join(pf86, "Mozilla Firefox", "firefox.exe") },
      { label: "Firefox Developer Edition", path: path.join(pf, "Firefox Developer Edition", "firefox.exe") },
      { label: "Firefox Nightly", path: path.join(pf, "Firefox Nightly", "firefox.exe") },
      { label: "Zen Browser", path: path.join(pf, "Zen Browser", "zen.exe") },
      { label: "Zen Browser", path: path.join(local, "Zen Browser", "zen.exe") },
    ];
  }
  if (process.platform === "darwin") {
    return [
      { label: "Mozilla Firefox", path: "/Applications/Firefox.app/Contents/MacOS/firefox" },
      { label: "Firefox Developer Edition", path: "/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox" },
      { label: "Firefox Nightly", path: "/Applications/Firefox Nightly.app/Contents/MacOS/firefox" },
      { label: "Zen Browser", path: "/Applications/Zen Browser.app/Contents/MacOS/zen" },
      { label: "Zen Browser", path: "/Applications/Zen.app/Contents/MacOS/zen" },
    ];
  }
  return [
    { label: "Mozilla Firefox", path: "/usr/bin/firefox" },
    { label: "Mozilla Firefox (Snap)", path: "/snap/bin/firefox" },
    { label: "Zen Browser", path: "/usr/bin/zen-browser" },
    { label: "Zen Browser", path: "/opt/zen-browser/zen" },
  ];
}

function getPlaywrightDefaultExecutable(engine: EngineName): string | undefined {
  try {
    const exe = engine === "chromium" ? chromium.executablePath() : firefox.executablePath();
    if (exe && existsSync(exe)) {
      return exe;
    }
  } catch {
    // Playwright throws if no cache exists or unsupported platform.
  }
  return undefined;
}

/**
 * Resolve a Playwright-compatible binary for `chromium` or `firefox`.
 * Detects Playwright browser caches and system browsers across Windows, macOS, and Linux.
 */
export function resolveBrowser(engine: EngineName, executablePathOverride?: string): ResolvedBrowser {
  if (executablePathOverride) {
    if (!existsSync(executablePathOverride)) {
      return {
        engine,
        found: false,
        compatibleWithPlaywright: false,
        label: `${engine} (override)`,
        source: "override",
        skipReason: `Provided executablePath does not exist: ${executablePathOverride}`,
      };
    }
    return {
      engine,
      found: true,
      compatibleWithPlaywright: true,
      executablePath: executablePathOverride,
      label: path.basename(executablePathOverride),
      source: "override",
    };
  }

  const pwExe = getPlaywrightDefaultExecutable(engine) ?? findPlaywrightCachedExecutable(engine);
  if (pwExe) {
    return {
      engine,
      found: true,
      compatibleWithPlaywright: true,
      executablePath: pwExe,
      label: engine === "chromium" ? "Playwright Chromium" : "Playwright Firefox",
      source: "playwright",
    };
  }

  if (engine === "chromium") {
    const systemHit = getSystemChromiumCandidates().find((c) => existsSync(c.path));
    if (systemHit) {
      return {
        engine,
        found: true,
        compatibleWithPlaywright: true,
        executablePath: systemHit.path,
        label: systemHit.label,
        source: "system-chromium",
      };
    }
    return {
      engine,
      found: false,
      compatibleWithPlaywright: false,
      label: "Chromium",
      source: "none",
      skipReason: "No Chromium browser found. Run: npx playwright install chromium (or install Chrome/Edge/Brave).",
    };
  }

  // Stock Firefox / Zen Browser binaries lack Playwright's Juggler protocol patches,
  // so launching them via firefox.launch({ executablePath }) hangs or fails.
  const systemGeckoHit = getSystemGeckoCandidates().find((c) => existsSync(c.path));
  if (systemGeckoHit) {
    return {
      engine,
      found: true,
      compatibleWithPlaywright: false,
      executablePath: systemGeckoHit.path,
      label: systemGeckoHit.label,
      source: "system-gecko",
      skipReason: `Detected ${systemGeckoHit.label} at ${systemGeckoHit.path}, but Playwright Gecko profiling requires Playwright's patched Firefox binary. Run: npx playwright install firefox`,
    };
  }

  return {
    engine,
    found: false,
    compatibleWithPlaywright: false,
    label: "Firefox",
    source: "none",
    skipReason: "No Firefox/Gecko browser found. Run: npx playwright install firefox",
  };
}

/** Detect availability of both Chromium and Firefox engines on the host machine. */
export function detectAvailableBrowsers(
  executablePathOverride?: string,
): Record<EngineName, ResolvedBrowser> {
  return {
    chromium: resolveBrowser("chromium", executablePathOverride),
    firefox: resolveBrowser("firefox", executablePathOverride),
  };
}

/** Launch a resolved Playwright browser headlessly with sensible defaults. */
export async function launchBrowser(
  resolved: ResolvedBrowser,
  timeoutMs = 15000,
): Promise<Browser> {
  if (!resolved.compatibleWithPlaywright || !resolved.executablePath) {
    throw new Error(resolved.skipReason ?? `No compatible ${resolved.engine} binary available.`);
  }

  if (resolved.engine === "chromium") {
    const args = ["--headless=new"];
    if (process.platform === "linux") {
      args.push("--disable-dev-shm-usage");
    }
    return chromium.launch({
      executablePath: resolved.executablePath,
      headless: true,
      timeout: timeoutMs,
      args,
    });
  }

  return firefox.launch({
    executablePath: resolved.executablePath,
    headless: true,
    timeout: timeoutMs,
  });
}
