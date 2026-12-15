import { mkdirSync, writeFileSync } from "node:fs";
import { createServer as createSocket } from "node:net";
import { resolve } from "node:path";
import { createServer } from "vite";
import { chromium } from "playwright";
import { isValidLocalRoute, pickBrowser, PROJECT_ROOT, resolveRouteUrl, routeSlug } from "./ui-shot-lib.mjs";

// Match scripts/e2e.mjs SETTINGS so the welcome screen doesn't hide the route.
const SETTINGS = JSON.stringify({ onboarded: true, splash: false, theme: "dark", sfx: false, autoplay: false });
const host = "127.0.0.1";
const screens = {
  desktop: { viewport: { width: 1280, height: 900 } },
  narrow: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

function freePort() {
  return new Promise((accept, reject) => {
    const socket = createSocket();
    socket.once("error", reject);
    socket.listen(0, host, () => {
      const { port } = socket.address();
      socket.close((error) => (error ? reject(error) : accept(port)));
    });
  });
}

async function start(out) {
  // Another process can claim the OS-assigned port between close and listen.
  for (let attempt = 1; attempt <= 3; attempt++) {
    const port = await freePort();
    const server = await createServer({
      root: PROJECT_ROOT,
      configFile: resolve(PROJECT_ROOT, "vite.config.ts"),
      cacheDir: resolve(out, ".vite-cache"),
      server: { host, port, strictPort: true, hmr: false },
    });
    try {
      await server.listen();
      return { server, url: "http://" + host + ":" + port + "/" };
    } catch (error) {
      await server.close();
      if (attempt === 3 || !(error.code === "EADDRINUSE" || /Port .*already in use/.test(error.message)))
        throw error;
    }
  }
}

async function capture(browser, result, route, viewport, out, full) {
  const context = await browser.newContext({
    ...screens[viewport],
    locale: "zh-CN",
    reducedMotion: "reduce",
    serviceWorkers: "block",
  });
  const errors = [];
  const prefix = resolve(out, routeSlug(route) + "-" + viewport);
  const shot = { route, viewport, path: prefix + ".png", overflowX: false, errors };
  result.shots.push(shot);
  try {
    await context.addInitScript((settings) => localStorage.setItem("word-atlas:settings", settings), SETTINGS);
    const page = await context.newPage();
    page.on("pageerror", (error) => {
      errors.push("pageerror: " + error.message);
      result.ok = false;
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push("console: " + msg.text());
    });
    await page.goto(resolveRouteUrl(result.url, route), { waitUntil: "load" });
    await page.locator("#root > *").first().waitFor({ state: "attached", timeout: 30000 });
    // App.tsx shows a route skeleton before the page can mount its own spinner.
    await page
      .locator(".boot:visible, .skeleton-page:visible, .spinner:visible")
      .first()
      .waitFor({ state: "hidden", timeout: 30000 });
    await page.evaluate(() => document.fonts.ready);
    shot.overflowX = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    await page.screenshot({ path: shot.path, animations: "disabled" });
    if (full) {
      const path = prefix + "-full.png";
      await page.screenshot({ path, fullPage: true, animations: "disabled" });
      result.shots.push({ ...shot, path });
    }
  } catch (error) {
    result.ok = false;
    errors.push(String(error));
  } finally {
    await context.close();
  }
}

async function main([flag, dir, ...args]) {
  const routes = args.filter((arg) => arg !== "--full");
  if (
    flag !== "--out" ||
    !dir ||
    dir.startsWith("--") ||
    !routes.length ||
    routes.some((r) => r.startsWith("--") || !isValidLocalRoute(r)) ||
    new Set(routes.map(routeSlug)).size !== routes.length
  ) {
    console.error("Usage: node scripts/ui-shot.mjs --out <DIR> [--full] <route…> (use distinct route slugs)");
    return 2;
  }
  const executablePath = pickBrowser(process.env.CHROME_PATH, chromium.executablePath());
  if (!executablePath) {
    console.error("找不到浏览器，请运行 npx playwright install chromium");
    return 2;
  }
  const out = resolve(dir);
  mkdirSync(out, { recursive: true });
  const result = { ok: true, url: "", shots: [] };
  let server, browser, interrupted;
  const stop = (signal) => {
    interrupted = signal;
    result.ok = false;
    // Interrupt any pending navigation. The finally block also closes a pending launch.
    if (browser) browser.close().catch((error) => console.error(error));
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    ({ server, url: result.url } = await start(out));
    browser = await chromium.launch({ executablePath, headless: true, handleSIGINT: false, handleSIGTERM: false });
    for (const route of routes)
      for (const viewport of Object.keys(screens)) {
        if (!interrupted) await capture(browser, result, route, viewport, out, args.includes("--full"));
      }
  } catch (error) {
    console.error(error);
    result.ok = false;
  } finally {
    try {
      await browser?.close();
    } finally {
      await server?.close();
    }
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
    writeFileSync(resolve(out, "shots.json"), JSON.stringify(result, null, 2) + "\n");
    console.log(JSON.stringify(result));
  }
  return interrupted ? (interrupted === "SIGINT" ? 130 : 143) : result.ok ? 0 : 1;
}

process.exitCode = await main(process.argv.slice(2));
