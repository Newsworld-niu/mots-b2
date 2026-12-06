import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { webcrypto } from "node:crypto";
import { runBatchAiSuite } from "./e2e-batch-ai.mjs";

const require = createRequire(process.cwd() + "/package.json");
const { chromium } = require("playwright");

const BASE = (process.env.FR_URL ?? "http://127.0.0.1:5191/").replace(/\/?$/, "/");
const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME = process.env.CHROME_PATH || (existsSync(MAC_CHROME) ? MAC_CHROME : undefined);
const DATASET_KEY = "word-atlas:v2:francais-b2-lexicon";

const SETTINGS_DEFAULT = JSON.stringify({
  onboarded: true,
  splash: false,
  theme: "dark",
  sfx: false,
  autoplay: false,
});
/** Same settings with B1 as the learner's start level (grammar catalog order: B1, B2, A1, A2). */
const SETTINGS_START_B1 = JSON.stringify({ ...JSON.parse(SETTINGS_DEFAULT), startLevel: 2 });

/** Decrypt an uploaded E2EE envelope the way the app does (HKDF-SHA256 → AES-GCM-256), to inspect what the cloud holds. */
async function decryptWire(raw, syncCode, datasetId = "francais-b2-lexicon") {
  const env = JSON.parse(raw);
  const enc = new TextEncoder();
  const subtle = webcrypto.subtle;
  const ikm = await subtle.importKey("raw", enc.encode(syncCode), "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("mots-b2-sync-e2ee-salt-v1"), info: enc.encode(`mots-b2-aes-gcm-256-v1:${datasetId}`) },
    ikm,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await subtle.decrypt(
    { name: "AES-GCM", iv: Buffer.from(env.iv, "base64"), additionalData: enc.encode(`word-atlas:v2:${datasetId}`) },
    key,
    Buffer.from(env.ct, "base64"),
  );
  return JSON.parse(new TextDecoder().decode(plain));
}

const ENVELOPE_KEYS = JSON.stringify(["app", "ct", "datasetId", "enc", "iv", "version"]);
const isStrictEnvelope = (raw) => {
  try {
    const p = JSON.parse(raw);
    return JSON.stringify(Object.keys(p).sort()) === ENVELOPE_KEYS && p.enc === "aes-gcm-v1";
  } catch {
    return false;
  }
};

const results = [];
function assertCheck(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (!ok) process.exitCode = 1;
}

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), headless: true });

try {
  // Suite A: Offline route navigation & home zero-prefetch gate
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    await ctx.addInitScript((s) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("word-atlas:settings", s);
        sessionStorage.setItem("seeded", "1");
      }
    }, SETTINGS_DEFAULT);
    const page = await ctx.newPage();
    const reqs = [];
    const resps = [];
    const errors = [];
    page.on("request", (req) => reqs.push(req.url()));
    page.on("response", (res) => resps.push({ url: res.url(), status: res.status() }));
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(BASE, { waitUntil: "networkidle" });
    await page.waitForTimeout(400);

    const grammarHits = reqs.filter((u) => /\/atlas\/grammar\.json(?:\?|$)/.test(u));
    const familiesHits = reqs.filter((u) => /\/atlas\/families\.json(?:\?|$)/.test(u));
    const meta200 = resps.filter((r) => /\/atlas\/grammar-meta\.json(?:\?|$)/.test(r.url) && r.status === 200);

    assertCheck("Suite A: home loads zero requests to atlas/grammar.json", grammarHits.length === 0, `hits=${grammarHits.length}`);
    assertCheck("Suite A: home loads zero requests to atlas/families.json", familiesHits.length === 0, `hits=${familiesHits.length}`);
    assertCheck("Suite A: home loads atlas/grammar-meta.json HTTP 200", meta200.length >= 1, `hits=${meta200.length}`);
    const commHits = reqs.filter((u) => /\/assets\/[^/]*(?:communication|Communication|CommForm)[^/]*\.js(?:\?|$)/.test(u));
    assertCheck("Suite A: home loads zero 交际 content / page chunks", commHits.length === 0, JSON.stringify(commHits));

    const swStatus = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return { supported: false, active: false, controlled: false };
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((_, rej) => setTimeout(() => rej(new Error("SW ready timeout")), 15000)),
      ]);
      const keys = await caches.keys();
      return {
        supported: true,
        active: Boolean(reg.active),
        controlled: Boolean(navigator.serviceWorker.controller),
        caches: keys,
      };
    });
    if (!swStatus.controlled) {
      await page.reload({ waitUntil: "networkidle" });
      await page.waitForTimeout(400);
    }
    const controlled = await page.evaluate(() => Boolean(navigator.serviceWorker?.controller));
    assertCheck("Suite A: service worker active and controlling", swStatus.active && controlled, JSON.stringify({ ...swStatus, controlled }));

    const offlineErrors = [];
    page.removeAllListeners("pageerror");
    page.on("pageerror", (e) => offlineErrors.push(e.message));

    await ctx.setOffline(true);
    const offlineRoutes = [
      { hash: "#/mock", marker: 'button:has-text("开始四项全真模考")' },
      { hash: "#/dict", marker: ".dict-search-bar" },
      { hash: "#/practice", marker: ".practice-list, .page-head" },
      { hash: "#/speak", marker: ".page-head" },
      { hash: "#/reflow", marker: ".reflow-tabs, .page-head" },
    ];
    for (const { hash, marker } of offlineRoutes) {
      await page.goto(BASE + hash, { waitUntil: "domcontentloaded" });
      await page.waitForSelector(marker, { timeout: 10000 });
      await page.waitForFunction(() => (document.body.innerText || "").trim().length > 40, { timeout: 5000 });
      const info = await page.evaluate(() => {
        const txt = (document.body.innerText || "").trim();
        const crashed = txt.includes("页面遇到意外错误") || txt.includes("页面资源需要刷新更新");
        return { len: txt.length, crashed };
      });
      assertCheck(`Suite A: offline ${hash} renders without ErrorBoundary`, info.len > 40 && !info.crashed, JSON.stringify(info));
    }
    // 交际 never opened online: offline, its first visit still renders a topic from the service worker cache and opens the form
    {
      await page.goto(BASE + "#/communication?t=saluer-aborder", { waitUntil: "domcontentloaded" });
      const rendered = await page
        .waitForFunction(() => /Excusez-moi de vous déranger\./.test(document.body.innerText || ""), null, { timeout: 15000 })
        .then(() => true)
        .catch(() => false);
      let formOpened = false;
      if (rendered) {
        await page.locator(".comm-topic-head").getByRole("button", { name: /添加表达/ }).click();
        formOpened = await page
          .waitForSelector(".comm-form", { timeout: 10000 })
          .then(() => true)
          .catch(() => false);
      }
      assertCheck("Suite A: offline first visit to #/communication?t=saluer-aborder renders the phrases and opens 添加表达", rendered && formOpened, JSON.stringify({ rendered, formOpened }));
    }
    assertCheck("Suite A: zero uncaught pageerrors online or offline", errors.length === 0 && offlineErrors.length === 0, JSON.stringify([...errors, ...offlineErrors]));
    await ctx.close();
  }

  // Suite B: End-to-end encrypted cloud sync merge gate (Device A registers & pushes, Device B pairs & merges)
  {
    const users = new Map();
    const wireUploads = [];

    const corsHeaders = {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,PUT,DELETE,OPTIONS",
      "access-control-allow-headers": "authorization,content-type,if-match,if-none-match",
      "access-control-expose-headers": "ETag",
    };

    const installMockSyncApi = async (ctx) => {
      await ctx.route("**/api/**", async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const method = req.method().toUpperCase();

        if (method === "OPTIONS") {
          await route.fulfill({ status: 204, headers: corsHeaders });
          return;
        }

        if (method === "POST" && url.pathname.endsWith("/api/register")) {
          const body = JSON.parse(req.postData() || "{}");
          if (!body.inviteCode || !body.authToken) {
            await route.fulfill({
              status: 400,
              headers: { ...corsHeaders, "content-type": "application/json" },
              body: JSON.stringify({ error: "bad_request" }),
            });
            return;
          }
          users.set(body.authToken, { etag: null, seq: 0, body: null });
          await route.fulfill({
            status: 200,
            headers: { ...corsHeaders, "content-type": "application/json" },
            body: JSON.stringify({ authVersion: 2 }),
          });
          return;
        }

        const syncMatch = url.pathname.match(/\/api\/sync\/([^/]+)$/);
        if (syncMatch) {
          const auth = req.headers()["authorization"] || "";
          const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
          const record = users.get(bearer);
          if (!record) {
            await route.fulfill({
              status: 401,
              headers: { ...corsHeaders, "content-type": "application/json" },
              body: JSON.stringify({ error: "unauthorized" }),
            });
            return;
          }
          if (method === "GET") {
            const inm = req.headers()["if-none-match"];
            if (record.body === null) {
              await route.fulfill({
                status: 404,
                headers: { ...corsHeaders, "content-type": "application/json" },
                body: JSON.stringify({ error: "not_found" }),
              });
              return;
            }
            if (inm && inm === record.etag) {
              await route.fulfill({ status: 304, headers: { ...corsHeaders, etag: record.etag } });
              return;
            }
            await route.fulfill({
              status: 200,
              headers: { ...corsHeaders, "content-type": "application/json", etag: record.etag },
              body: record.body,
            });
            return;
          }
          if (method === "PUT") {
            const inm = req.headers()["if-none-match"];
            const im = req.headers()["if-match"];
            if (inm === "*" && record.body !== null) {
              await route.fulfill({ status: 412, headers: corsHeaders });
              return;
            }
            if (im && im !== record.etag) {
              await route.fulfill({ status: 412, headers: corsHeaders });
              return;
            }
            const raw = req.postData() || "";
            wireUploads.push(raw);
            record.seq += 1;
            record.etag = `"v${record.seq}"`;
            record.body = raw;
            await route.fulfill({
              status: 200,
              headers: { ...corsHeaders, "content-type": "application/json", etag: record.etag },
              body: JSON.stringify({ etag: record.etag }),
            });
            return;
          }
        }

        if (/\/api\/sync\/[^/]+\/history$/.test(url.pathname) && method === "GET") {
          await route.fulfill({
            status: 200,
            headers: { ...corsHeaders, "content-type": "application/json" },
            body: "[]",
          });
          return;
        }

        await route.fulfill({ status: 404, headers: corsHeaders });
      });
    };

    const makeSeed = (bookmark, fav, mins) =>
      JSON.stringify({
        version: 2,
        datasetId: "francais-b2-lexicon",
        started: 1700000000000,
        target: 10,
        cards: {
          [bookmark]: { due: 100, s: 2, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: 1 },
        },
        essays: [],
        essayNotes: [],
        bookmarks: [bookmark],
        hidden: [],
        days: { "2026-11-22": { n: 1, r: 1, c: 1, t: mins } },
        typing: [],
        session: null,
        mistakes: [],
        dictFavs: [fav],
      });

    // Device A registers and uploads E2EE payload
    const ctxA = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    await installMockSyncApi(ctxA);
    await ctxA.addInitScript(
      ({ settings, prog, key }) => {
        if (!sessionStorage.getItem("seeded")) {
          localStorage.setItem("word-atlas:settings", settings);
          localStorage.setItem(key, prog);
          sessionStorage.setItem("seeded", "1");
        }
      },
      { settings: SETTINGS_DEFAULT, prog: makeSeed("n-maison", "accueil", 10), key: DATASET_KEY },
    );
    const pageA = await ctxA.newPage();
    const syncErrors = [];
    pageA.on("pageerror", (e) => syncErrors.push(`A:${e.message}`));

    await pageA.goto(BASE + "#/me", { waitUntil: "networkidle" });
    await pageA.getByPlaceholder("输入邀请码（如 inv_...）").fill("inv_ci_e2e");
    await pageA.getByRole("button", { name: "注册并生成同步码" }).click();
    await pageA.waitForSelector(".sync-code-text", { timeout: 10000 });
    const syncCode = (await pageA.locator(".sync-code-text").innerText()).trim();
    await pageA.waitForSelector(".sync-badge.is-ok", { timeout: 10000 });

    const firstWire = wireUploads[0] || "";
    const parsedWire = JSON.parse(firstWire || "{}");
    const encryptedOk =
      syncCode.startsWith("mb2_") &&
      wireUploads.length >= 1 &&
      parsedWire.version === 2 &&
      parsedWire.enc === "aes-gcm-v1" &&
      typeof parsedWire.iv === "string" &&
      typeof parsedWire.ct === "string" &&
      !firstWire.includes("n-maison") &&
      !firstWire.includes("accueil");
    assertCheck("Suite B: Device A registers and uploads AES-GCM ciphertext without plaintext leakage", encryptedOk, `codePrefix=${syncCode.slice(0, 6)} uploads=${wireUploads.length}`);
    await ctxA.close();

    // Device B pairs and smart-merges diverged progress
    const ctxB = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    await installMockSyncApi(ctxB);
    await ctxB.addInitScript(
      ({ settings, prog, key }) => {
        if (!sessionStorage.getItem("seeded")) {
          localStorage.setItem("word-atlas:settings", settings);
          localStorage.setItem(key, prog);
          sessionStorage.setItem("seeded", "1");
        }
      },
      { settings: SETTINGS_DEFAULT, prog: makeSeed("n-eau", "prendre", 5), key: DATASET_KEY },
    );
    const pageB = await ctxB.newPage();
    pageB.on("pageerror", (e) => syncErrors.push(`B:${e.message}`));

    await pageB.goto(BASE + "#/me", { waitUntil: "networkidle" });
    await pageB.getByRole("tab", { name: "已有同步码" }).click();
    await pageB.getByPlaceholder("输入已有同步码（mb2_...）").fill(syncCode);
    await pageB.getByRole("button", { name: "配对并同步" }).click();
    await pageB.getByRole("button", { name: /智能合并两端/ }).click();
    await pageB.waitForSelector(".sync-badge.is-ok", { timeout: 10000 });
    await pageB.waitForTimeout(450);

    const merged = await pageB.evaluate((k) => JSON.parse(localStorage.getItem(k) || "{}"), DATASET_KEY);
    const secondWire = wireUploads[wireUploads.length - 1] || "";
    const parsedSecond = JSON.parse(secondWire || "{}");
    const mergeOk =
      Array.isArray(merged.bookmarks) &&
      merged.bookmarks.includes("n-maison") &&
      merged.bookmarks.includes("n-eau") &&
      Boolean(merged.cards?.["n-maison"]) &&
      Boolean(merged.cards?.["n-eau"]) &&
      Array.isArray(merged.dictFavs) &&
      merged.dictFavs.includes("accueil") &&
      merged.dictFavs.includes("prendre") &&
      wireUploads.length >= 2 &&
      parsedSecond.version === 2 &&
      parsedSecond.enc === "aes-gcm-v1" &&
      typeof parsedSecond.iv === "string" &&
      typeof parsedSecond.ct === "string" &&
      !secondWire.includes("n-maison") &&
      !secondWire.includes("n-eau") &&
      !secondWire.includes("accueil") &&
      !secondWire.includes("prendre");
    assertCheck("Suite B: Device B pairs and merges both devices cards, bookmarks & dictFavs cleanly", mergeOk, JSON.stringify({ bookmarks: merged.bookmarks, cards: Object.keys(merged.cards || {}), dictFavs: merged.dictFavs, uploads: wireUploads.length }));
    assertCheck("Suite B: zero pageerrors during E2EE register, pair & merge", syncErrors.length === 0, JSON.stringify(syncErrors));
    await ctxB.close();

    // Suite B (AI): AI settings + API keys travel only inside the E2EE payload; switching key sync off removes them from the cloud
    {
      const SECRETS = {
        openai: "sk-e2e-openai-SECRET-0123456789",
        gemini: "AIzaSyE2E-gemini-SECRET-0123456",
        azure: "e2eazureSECRETkey0123456789abcd",
      };
      const RELAY = "https://relay-e2e.example.com/v1";
      const aiSeed = JSON.stringify({
        keys: { openai: SECRETS.openai, gemini: SECRETS.gemini, azure: SECRETS.azure },
        openaiBaseUrl: RELAY,
        azureRegion: "westeurope",
        azureVoice: "fr-FR-VivienneMultilingualNeural",
        text: { provider: "openai", model: "gpt-5-mini" },
      });
      const aiErrors = [];
      const leaks = (raw) => Object.values(SECRETS).some((k) => raw.includes(k)) || raw.includes(RELAY);
      const keySwitchLabel = (page) => page.locator(".cloud-sync .ai-sync-toggle", { hasText: "将 API Key" });
      const uploadsBefore = wireUploads.length;

      const ctxA3 = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
      await installMockSyncApi(ctxA3);
      await ctxA3.addInitScript(
        ({ settings, prog, key, ai }) => {
          if (!sessionStorage.getItem("seeded")) {
            localStorage.setItem("word-atlas:settings", settings);
            localStorage.setItem(key, prog);
            localStorage.setItem("word-atlas:ai:v1", ai);
            sessionStorage.setItem("seeded", "1");
          }
        },
        { settings: SETTINGS_DEFAULT, prog: makeSeed("n-ami", "chat", 3), key: DATASET_KEY, ai: aiSeed },
      );
      const pageA3 = await ctxA3.newPage();
      pageA3.on("pageerror", (e) => aiErrors.push(`A:${e.message}`));
      await pageA3.goto(BASE + "#/me", { waitUntil: "networkidle" });
      // preset before pairing: include the API keys in the encrypted sync
      await keySwitchLabel(pageA3).click();
      const presetOn = await pageA3.locator(".cloud-sync").getByRole("switch", { name: "将 API Key 一并纳入端到端加密同步" }).isChecked();
      await pageA3.getByPlaceholder("输入邀请码（如 inv_...）").fill("inv_ci_ai");
      await pageA3.getByRole("button", { name: "注册并生成同步码" }).click();
      await pageA3.waitForSelector(".sync-code-text", { timeout: 10000 });
      const aiCode = (await pageA3.locator(".sync-code-text").innerText()).trim();
      await pageA3.waitForSelector(".sync-badge.is-ok", { timeout: 10000 });
      const aUploads = wireUploads.slice(uploadsBefore);
      const aPlain = aUploads.length ? await decryptWire(aUploads[aUploads.length - 1], aiCode) : {};
      assertCheck(
        "Suite B (AI): Device A uploads AI config + API keys only as AES-GCM ciphertext (no key / base URL / code on the wire)",
        presetOn &&
          aUploads.length >= 1 &&
          aUploads.every((raw) => isStrictEnvelope(raw) && !leaks(raw) && !raw.includes(aiCode)) &&
          aPlain.aiConfig?.includeKeys === true &&
          aPlain.aiConfig?.keys?.openai === SECRETS.openai &&
          aPlain.aiConfig?.config?.openaiBaseUrl === RELAY,
        JSON.stringify({ presetOn, uploads: aUploads.length, includeKeys: aPlain.aiConfig?.includeKeys }),
      );
      await ctxA3.close();

      const ctxB3 = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
      await installMockSyncApi(ctxB3);
      await ctxB3.addInitScript((settings) => {
        if (!sessionStorage.getItem("seeded")) {
          localStorage.setItem("word-atlas:settings", settings);
          sessionStorage.setItem("seeded", "1");
        }
      }, SETTINGS_DEFAULT);
      const pageB3 = await ctxB3.newPage();
      pageB3.on("pageerror", (e) => aiErrors.push(`B:${e.message}`));
      await pageB3.goto(BASE + "#/me", { waitUntil: "networkidle" });
      await pageB3.getByRole("tab", { name: "已有同步码" }).click();
      await pageB3.getByPlaceholder("输入已有同步码（mb2_...）").fill(aiCode);
      await pageB3.getByRole("button", { name: "配对并同步" }).click();
      await pageB3.waitForSelector(".sync-badge.is-ok", { timeout: 10000 });
      await pageB3.waitForTimeout(300);
      const readAi = () => pageB3.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:ai:v1") || "{}"));
      const restored = await readAi();
      await pageB3.getByRole("button", { name: "设置 AI 接口" }).click();
      const dialog = pageB3.getByRole("dialog", { name: "AI 接口" });
      await dialog.waitFor();
      const dialogKeySwitchOn = await dialog.getByRole("switch", { name: "将 API Key 一并纳入端到端加密同步" }).isChecked();
      const dialogStatus = await dialog.locator(".ai-sync-status").innerText();
      await pageB3.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assertCheck(
        "Suite B (AI): Device B pairs, decrypts and restores AI config + keys, and both panels show key sync on",
        restored.keys?.openai === SECRETS.openai &&
          restored.keys?.gemini === SECRETS.gemini &&
          restored.keys?.azure === SECRETS.azure &&
          restored.openaiBaseUrl === RELAY &&
          restored.azureVoice === "fr-FR-VivienneMultilingualNeural" &&
          dialogKeySwitchOn,
        JSON.stringify({ baseUrl: restored.openaiBaseUrl, dialogKeySwitchOn, dialogStatus }),
      );

      const beforeOff = wireUploads.length;
      await keySwitchLabel(pageB3).click();
      const deadline = Date.now() + 10000;
      while (wireUploads.length === beforeOff && Date.now() < deadline) await pageB3.waitForTimeout(100);
      const offRaw = wireUploads[wireUploads.length - 1] || "";
      const offPlain = wireUploads.length > beforeOff ? await decryptWire(offRaw, aiCode) : {};
      const keptLocal = await readAi();
      assertCheck(
        "Suite B (AI): switching 同步 API Key off uploads at once; the latest ciphertext holds no key while B keeps its keys",
        wireUploads.length > beforeOff &&
          isStrictEnvelope(offRaw) &&
          !leaks(offRaw) &&
          offPlain.aiConfig?.includeKeys === false &&
          !("keys" in (offPlain.aiConfig ?? {})) &&
          !JSON.stringify(offPlain).includes(SECRETS.openai) &&
          keptLocal.keys?.openai === SECRETS.openai &&
          keptLocal.keys?.azure === SECRETS.azure,
        JSON.stringify({
          uploads: wireUploads.length - beforeOff,
          includeKeys: offPlain.aiConfig?.includeKeys,
          lastError: await pageB3.evaluate(() => JSON.parse(localStorage.getItem("fb2.sync") || "{}").lastError ?? null),
          keyPolicy: await pageB3.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:ai-sync:v1") || "{}").keyPolicy ?? null),
        }),
      );
      assertCheck("Suite B (AI): zero pageerrors during AI config E2EE sync", aiErrors.length === 0, JSON.stringify(aiErrors));
      await ctxB3.close();

      // Reverse path: default non-key sync preserves Device D's local private key & requires endpoint confirmation
      const PRIVATE_KEY_D = "sk-e2e-private-local-D-999999";
      const ctxD = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
      await installMockSyncApi(ctxD);
      await ctxD.addInitScript(
        ({ settings, ai }) => {
          if (!sessionStorage.getItem("seeded")) {
            localStorage.setItem("word-atlas:settings", settings);
            localStorage.setItem("word-atlas:ai:v1", ai);
            sessionStorage.setItem("seeded", "1");
          }
        },
        { settings: SETTINGS_DEFAULT, ai: JSON.stringify({ keys: { openai: PRIVATE_KEY_D } }) },
      );
      const pageD = await ctxD.newPage();
      pageD.on("pageerror", (e) => aiErrors.push(`D:${e.message}`));
      await pageD.goto(BASE + "#/me", { waitUntil: "networkidle" });
      await pageD.getByRole("tab", { name: "已有同步码" }).click();
      await pageD.getByPlaceholder("输入已有同步码（mb2_...）").fill(aiCode);
      await pageD.getByRole("button", { name: "配对并同步" }).click();
      await pageD.waitForSelector(".sync-badge.is-ok", { timeout: 10000 });
      await pageD.waitForTimeout(250);

      const dAfterPair = await pageD.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:ai:v1") || "{}"));
      await pageD.getByRole("button", { name: "设置 AI 接口" }).click();
      const dialogD = pageD.getByRole("dialog", { name: "AI 接口" });
      await dialogD.waitFor();
      const confirmBannerVisible = (await dialogD.locator(".ai-endpoint-confirm").count()) === 1;
      if (confirmBannerVisible) {
        await dialogD.getByRole("button", { name: "信任并启用" }).click();
      }
      const confirmCleared = (await dialogD.locator(".ai-endpoint-confirm").count()) === 0;
      const dGuardAfter = await pageD.evaluate(() => localStorage.getItem("word-atlas:ai-endpoint-guard:v1"));
      assertCheck(
        "Suite B (AI): non-key sync updates Base URL & voice while keeping Device D's local key and guarding unconfirmed endpoint",
        dAfterPair.keys?.openai === PRIVATE_KEY_D &&
          dAfterPair.openaiBaseUrl === RELAY &&
          dAfterPair.azureVoice === "fr-FR-VivienneMultilingualNeural" &&
          confirmBannerVisible &&
          confirmCleared &&
          dGuardAfter === null &&
          !wireUploads.some((raw) => raw.includes(PRIVATE_KEY_D)),
        JSON.stringify({ keyKept: dAfterPair.keys?.openai === PRIVATE_KEY_D, baseUrl: dAfterPair.openaiBaseUrl, confirmBannerVisible, confirmCleared }),
      );
      await ctxD.close();
    }
  }

  // Suite C: 390x844 mobile layout & 6-tab nav gate (360 / 390 bottom bar, 760 top bar)
  {
    const ctxMob = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    await ctxMob.addInitScript((s) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("word-atlas:settings", s);
        sessionStorage.setItem("seeded", "1");
      }
    }, SETTINGS_DEFAULT);
    const pageMob = await ctxMob.newPage();
    const mobErrors = [];
    pageMob.on("pageerror", (e) => mobErrors.push(e.message));

    await pageMob.goto(BASE, { waitUntil: "networkidle" });
    await pageMob.waitForSelector(".tabbar a");
    const mobNav = (await pageMob.locator(".tabbar a").allInnerTexts()).map((x) => x.trim());
    assertCheck("Suite C: mobile 390px tabbar shows 6 unified tabs", JSON.stringify(mobNav) === JSON.stringify(["今日", "应试", "词库", "语法", "交际", "我的"]), JSON.stringify(mobNav));

    /** The boxes of a nav's items (and any other top-bar items): none overlaps another, none leaves the screen, labels stay on one line. */
    const navBoxes = (sel) =>
      pageMob.evaluate((selector) => {
        const els = [...document.querySelectorAll(selector)].filter((el) => el.getBoundingClientRect().width > 0);
        const boxes = els.map((el) => {
          const r = el.getBoundingClientRect();
          const label = el.querySelector("span") ?? el;
          const lineH = parseFloat(getComputedStyle(label).lineHeight) || 16;
          return { t: (el.textContent || "").trim() || el.getAttribute("aria-label") || el.tagName, l: r.left, r: r.right, top: r.top, b: r.bottom, wrapped: label.getBoundingClientRect().height > lineH * 1.6 };
        });
        const overlaps = [];
        for (let i = 0; i < boxes.length; i++)
          for (let j = i + 1; j < boxes.length; j++) {
            const a = boxes[i];
            const b = boxes[j];
            if (a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.top < b.b - 0.5 && b.top < a.b - 0.5) overlaps.push([a.t, b.t]);
          }
        return {
          count: boxes.length,
          overlaps,
          outside: boxes.filter((x) => x.l < -0.5 || x.r > document.documentElement.clientWidth + 0.5).map((x) => x.t),
          wrapped: boxes.filter((x) => x.wrapped).map((x) => x.t),
          sw: document.documentElement.scrollWidth,
          cw: document.documentElement.clientWidth,
        };
      }, sel);
    for (const width of [390, 360]) {
      await pageMob.setViewportSize({ width, height: width === 360 ? 800 : 844 });
      await pageMob.goto(BASE + "#/communication", { waitUntil: "networkidle" });
      await pageMob.waitForTimeout(300);
      const tab = await navBoxes(".tabbar a");
      assertCheck(
        `Suite C: ${width}px bottom bar holds 6 tabs on one line without overlap or overflow`,
        tab.count === 6 && !tab.overlaps.length && !tab.outside.length && !tab.wrapped.length && tab.sw <= tab.cw,
        JSON.stringify(tab),
      );
    }
    await pageMob.setViewportSize({ width: 760, height: 900 });
    await pageMob.goto(BASE + "#/communication", { waitUntil: "networkidle" });
    await pageMob.waitForTimeout(300);
    const top = await navBoxes(".topbar-logo, .topnav a, .topbar-tools > *");
    const topNav = (await pageMob.locator(".topnav a").allInnerTexts()).map((x) => x.trim());
    const oneLine = await pageMob.evaluate(() => {
      const items = [...document.querySelectorAll(".topbar-logo, .topnav a, .topbar-tools > *")].filter((el) => el.getBoundingClientRect().width > 0);
      const mids = items.map((el) => {
        const r = el.getBoundingClientRect();
        return (r.top + r.bottom) / 2;
      });
      return Math.max(...mids) - Math.min(...mids) < 12;
    });
    assertCheck(
      "Suite C: 760px top bar fits the logo, 6 pillars, search, ambience and theme on one line without overlap or overflow",
      JSON.stringify(topNav) === JSON.stringify(["今日", "应试", "词库", "语法", "交际", "我的"]) && oneLine && !top.overlaps.length && !top.outside.length && !top.wrapped.length && top.sw <= top.cw,
      JSON.stringify({ topNav, oneLine, ...top }),
    );
    await pageMob.setViewportSize({ width: 390, height: 844 });

    const routes = ["#/", "#/practice", "#/dict", "#/grammar", "#/conj", "#/me", "#/mock", "#/reflow", "#/read", "#/learn", "#/communication", "#/communication?t=decliner-negocier"];
    const overflows = [];
    for (const r of routes) {
      await pageMob.goto(BASE + r, { waitUntil: "networkidle" });
      await pageMob.waitForTimeout(300);
      const ov = await pageMob.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      if (ov.sw > ov.cw) overflows.push({ route: r, ...ov });
    }
    assertCheck(`Suite C: 390x844 zero horizontal overflow across all ${routes.length} routes`, overflows.length === 0, JSON.stringify(overflows));

    // 360 px: a 交际 topic page with one of the learner's own phrases (deck button + edit + delete) and a long reply
    {
      await pageMob.setViewportSize({ width: 360, height: 800 });
      await pageMob.goto(BASE + "#/communication?t=commander-repas", { waitUntil: "networkidle" });
      await pageMob.locator(".comm-topic-head").getByRole("button", { name: /添加表达/ }).click();
      await pageMob.waitForSelector(".comm-form", { timeout: 10000 });
      await pageMob.getByLabel("法语表达").fill("Est-ce que vous pourriez me conseiller un vin qui accompagne bien ce plat, s'il vous plaît ?");
      await pageMob.getByLabel("中文意思").fill("能推荐一款配这道菜的葡萄酒吗？我对酒不太了解，想听听店员的意见。");
      await pageMob.getByLabel("对方可能的回应").fill("Avec plaisir : je vous propose un petit côtes-du-rhône, très souple et parfait avec le bœuf.");
      await pageMob.locator(".comm-form").getByRole("button", { name: "添加", exact: true }).click();
      await pageMob.waitForSelector(".comm-phrase.is-mine", { timeout: 10000 });
      await pageMob.waitForTimeout(300);
      const own = await pageMob.evaluate(() => {
        const cw = document.documentElement.clientWidth;
        const card = document.querySelector(".comm-phrase.is-mine");
        const box = (sel) => {
          const el = card?.querySelector(sel);
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { l: r.left, r: r.right, w: r.width, top: r.top, b: r.bottom };
        };
        const zh = box(".comm-phrase-zh");
        const actions = box(".comm-phrase-actions");
        const reply = box(".comm-phrase-reply");
        return {
          sw: document.documentElement.scrollWidth,
          cw,
          zh,
          actions,
          reply,
          // the actions sit on their own row below the 中文, and nothing of the card leaves the screen
          actionsBelow: !!zh && !!actions && actions.top >= zh.b - 0.5,
          inside: [zh, actions, reply].every((b) => b && b.l >= -0.5 && b.r <= cw + 0.5),
        };
      });
      assertCheck(
        "Suite C: 360px 交际 topic page with an own phrase: zero horizontal overflow, its actions on their own row, the 中文 and reply inside the screen",
        own.sw <= own.cw && own.actionsBelow && own.inside && (own.zh?.w ?? 0) > 200,
        JSON.stringify(own),
      );
      // 360 px: each dialogue speaker sits on its own row above its line, so the French keeps (nearly) the full width
      const lines = await pageMob.evaluate(() =>
        [...document.querySelectorAll(".comm-line:not(.is-nospeaker)")].map((li) => {
          const sp = li.querySelector(".comm-speaker")?.getBoundingClientRect();
          const fr = li.querySelector(".comm-line-fr")?.getBoundingClientRect();
          return sp && fr ? { above: sp.bottom <= fr.top + 0.5, frW: Math.round(fr.width) } : null;
        }),
      );
      assertCheck(
        "Suite C: 360px 交际 dialogue: every speaker above its line, the French at least 220px wide",
        lines.length > 0 && lines.every((l) => l && l.above && l.frW >= 220),
        JSON.stringify(lines.slice(0, 4)),
      );
      // 1024 px (sidebar shown): one column — the dialogue full width, 跳到常用表达 kept, an own phrase's actions on their
      // own row; from 1200 px the dialogue and the first phrases sit side by side and the jump button goes
      const layoutAt = async (width) => {
        await pageMob.setViewportSize({ width, height: 900 });
        await pageMob.waitForTimeout(200);
        return pageMob.evaluate(() => {
          const work = document.querySelector(".comm-work");
          const cols = work ? getComputedStyle(work).gridTemplateColumns.split(" ").filter(Boolean).length : 0;
          const jump = document.querySelector(".comm-jump");
          const dlg = document.querySelector(".comm-dialogue")?.getBoundingClientRect();
          const card = document.querySelector(".comm-phrase-grid > .comm-phrase.is-mine, .comm-phrase.is-mine");
          const zh = card?.querySelector(".comm-phrase-zh")?.getBoundingClientRect();
          const actions = card?.querySelector(".comm-phrase-actions")?.getBoundingClientRect();
          return {
            sw: document.documentElement.scrollWidth,
            cw: document.documentElement.clientWidth,
            cols,
            jump: !!jump && getComputedStyle(jump).display !== "none",
            dlgW: Math.round(dlg?.width ?? 0),
            actionsBelow: !!zh && !!actions && actions.top >= zh.bottom - 0.5,
          };
        });
      };
      const narrow = await layoutAt(1024);
      assertCheck(
        "Suite C: 1024px 交际 topic page: one column, dialogue ≥ 600px wide, 跳到常用表达 shown, own phrase actions on their own row",
        narrow.sw <= narrow.cw && narrow.cols === 1 && narrow.jump && narrow.dlgW >= 600 && narrow.actionsBelow,
        JSON.stringify(narrow),
      );
      const wide = await layoutAt(1280);
      assertCheck("Suite C: 1280px 交际 topic page: dialogue beside the phrases, no jump button", wide.sw <= wide.cw && wide.cols === 2 && !wide.jump, JSON.stringify(wide));
      await pageMob.setViewportSize({ width: 390, height: 844 });
    }

    // 我的 → 云同步 and 我的 → AI 接口 (both carry the AI sync switches) stay within 390 px
    await pageMob.goto(BASE + "#/me", { waitUntil: "networkidle" });
    await pageMob.locator(".cloud-sync .ai-sync-controls").scrollIntoViewIfNeeded();
    const cloudPanel = await pageMob.evaluate(() => {
      const el = document.querySelector(".cloud-sync .ai-sync-controls");
      const r = el?.getBoundingClientRect();
      return {
        found: Boolean(el),
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        inner: el ? el.scrollWidth <= el.clientWidth : false,
        right: r ? Math.round(r.right) : 0,
      };
    });
    await pageMob.getByRole("button", { name: "设置 AI 接口" }).click();
    const mobDialog = pageMob.getByRole("dialog", { name: "AI 接口" });
    await mobDialog.waitFor();
    await mobDialog.locator(".ai-sync-controls").waitFor();
    const sheetPanel = await pageMob.evaluate(() => {
      const sheet = document.querySelector(".sheet[aria-label='AI 接口']");
      const ctl = sheet?.querySelector(".ai-sync-controls");
      const switches = [...(sheet?.querySelectorAll(".ai-sync-toggle .switch") ?? [])].map((s) => Math.round(s.getBoundingClientRect().width));
      return {
        found: Boolean(ctl),
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
        sheet: sheet ? sheet.scrollWidth <= sheet.clientWidth : false,
        inner: ctl ? ctl.scrollWidth <= ctl.clientWidth : false,
        switches,
      };
    });
    await pageMob.keyboard.press("Escape");
    assertCheck(
      "Suite C: 390x844 云同步 panel and AI 接口 sheet show the AI sync switches without overflow or squeezed switches",
      cloudPanel.found &&
        cloudPanel.inner &&
        cloudPanel.sw <= cloudPanel.cw &&
        cloudPanel.right <= cloudPanel.cw &&
        sheetPanel.found &&
        sheetPanel.sheet &&
        sheetPanel.inner &&
        sheetPanel.sw <= sheetPanel.cw &&
        sheetPanel.switches.length === 2 &&
        sheetPanel.switches.every((w) => w === 48),
      JSON.stringify({ cloudPanel, sheetPanel }),
    );
    assertCheck("Suite C: zero uncaught pageerrors on 390x844 routes", mobErrors.length === 0, JSON.stringify(mobErrors));
    await ctxMob.close();

    // Grammar catalog on 390px: the level quick-jump is on the first screen and opens a collapsed level in one tap
    const ctxMobGram = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    await ctxMobGram.addInitScript((s) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("word-atlas:settings", s);
        sessionStorage.setItem("seeded", "1");
      }
    }, SETTINGS_START_B1);
    const pageMG = await ctxMobGram.newPage();
    const mobGramErrors = [];
    pageMG.on("pageerror", (e) => mobGramErrors.push(e.message));
    await pageMG.goto(BASE + "#/grammar", { waitUntil: "networkidle" });
    await pageMG.waitForSelector(".gram-level-jump");
    await pageMG.evaluate(() => window.scrollTo(0, 0));
    const jumpA2 = pageMG.locator(".gram-level-jump").getByRole("button", { name: /^直达 A2/ });
    const jumpBox = await jumpA2.boundingBox();
    const scrollY0 = await pageMG.evaluate(() => window.scrollY);
    assertCheck(
      "Suite C: 390x844 grammar level quick-jump A2 is visible on the first screen",
      scrollY0 === 0 && !!jumpBox && jumpBox.y >= 0 && jumpBox.y + jumpBox.height <= 844,
      JSON.stringify({ scrollY0, jumpBox }),
    );
    await jumpA2.click();
    await pageMG.waitForFunction(
      () => {
        const toggle = document.getElementById("gram-toggle-level-A2");
        const panel = document.getElementById("gram-panel-level-A2");
        const tools = document.querySelector(".gram-catalog-tools");
        if (!toggle || !panel || panel.hidden || document.activeElement?.id !== "gram-toggle-level-A2") return false;
        const tRect = toggle.getBoundingClientRect();
        const toolsBottom = tools ? tools.getBoundingClientRect().bottom : 68;
        return tRect.top >= toolsBottom - 2 && tRect.bottom <= window.innerHeight;
      },
      null,
      { timeout: 5000 },
    );
    const mobJump = await pageMG.evaluate(() => {
      const toggle = document.getElementById("gram-toggle-level-A2");
      const panel = document.getElementById("gram-panel-level-A2");
      const tools = document.querySelector(".gram-catalog-tools");
      const tRect = toggle?.getBoundingClientRect();
      return {
        expanded: toggle?.getAttribute("aria-expanded"),
        panelHidden: panel ? panel.hidden : null,
        focused: document.activeElement?.id,
        toggleTop: tRect ? Math.round(tRect.top) : null,
        toggleBottom: tRect ? Math.round(tRect.bottom) : null,
        toolsBottom: tools ? Math.round(tools.getBoundingClientRect().bottom) : 68,
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      };
    });
    const panelVisible = !(await pageMG.locator("#gram-panel-level-A2").isHidden());
    assertCheck(
      "Suite C: 390x844 quick-jump opens A2 below the sticky header with zero horizontal overflow",
      mobJump.expanded === "true" &&
        mobJump.panelHidden === false &&
        panelVisible &&
        mobJump.focused === "gram-toggle-level-A2" &&
        mobJump.toggleTop !== null &&
        mobJump.toggleBottom !== null &&
        mobJump.toggleTop >= mobJump.toolsBottom - 2 &&
        mobJump.toggleBottom <= 844 &&
        mobJump.sw <= mobJump.cw,
      JSON.stringify({ ...mobJump, panelVisible }),
    );
    assertCheck("Suite C: zero pageerrors on 390x844 grammar quick-jump", mobGramErrors.length === 0, JSON.stringify(mobGramErrors));
    await ctxMobGram.close();
  }

  // Suite D: Grammar 4-dimension upgrade E2E gate (matrices, rich point layout, 390px wide tables, focused+retry loop & offline deep link)
  {
    const ctxGram = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    await ctxGram.addInitScript((s) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("word-atlas:settings", s);
        sessionStorage.setItem("seeded", "1");
      }
    }, SETTINGS_START_B1);
    const pageG = await ctxGram.newPage();
    const gramErrors = [];
    pageG.on("pageerror", (e) => gramErrors.push(e.message));

    await pageG.goto(BASE + "#/grammar", { waitUntil: "networkidle" });
    await pageG.waitForSelector(".gram-group-toggle");
    const levelToggleState = () =>
      pageG.evaluate(() =>
        Object.fromEntries(
          ["A1", "A2", "B1", "B2"].map((lv) => [lv, document.getElementById(`gram-toggle-level-${lv}`)?.getAttribute("aria-expanded") ?? null]),
        ),
      );
    const firstScreen = await pageG.evaluate(() =>
      ["A1", "A2", "B1", "B2"].map((lv) => {
        const el = document.getElementById(`gram-toggle-level-${lv}`);
        const r = el?.getBoundingClientRect();
        return { lv, expanded: el?.getAttribute("aria-expanded") ?? null, bottom: r ? Math.round(r.bottom) : null };
      }),
    );
    assertCheck(
      "Suite D: grammar overview shows all 4 level groups collapsed within the first 900px",
      firstScreen.every((g) => g.expanded === "false" && g.bottom !== null && g.bottom <= 900),
      JSON.stringify(firstScreen),
    );

    await pageG.focus("#gram-toggle-level-A2");
    await pageG.keyboard.press("Enter");
    await pageG.waitForTimeout(200);
    const a2Expanded = await pageG.getAttribute("#gram-toggle-level-A2", "aria-expanded");
    const a2Cards = await pageG.locator("#gram-panel-level-A2 .gram-card:visible").count();
    assertCheck("Suite D: Enter on the A2 group toggle opens its 10 points", a2Expanded === "true" && a2Cards === 10, `expanded=${a2Expanded} cards=${a2Cards}`);

    const searchBox = pageG.getByRole("searchbox", { name: "搜索语法点" });
    await searchBox.fill("subjonctif");
    await pageG.waitForTimeout(200);
    const searchState = await levelToggleState();
    const searchVisible = await pageG.locator(".gram-card:visible").count();
    assertCheck(
      "Suite D: searching auto-expands the matching level groups",
      searchState.B1 === "true" && searchState.B2 === "true" && searchVisible > 0,
      JSON.stringify({ ...searchState, searchVisible }),
    );
    await pageG.getByRole("button", { name: "清空搜索" }).click();
    await pageG.waitForTimeout(200);
    const afterClear = await levelToggleState();
    assertCheck(
      "Suite D: clearing the search restores only A2 open",
      afterClear.A2 === "true" && afterClear.A1 === "false" && afterClear.B1 === "false" && afterClear.B2 === "false",
      JSON.stringify(afterClear),
    );

    await pageG.reload({ waitUntil: "networkidle" });
    await pageG.waitForSelector(".gram-group-toggle");
    const afterReload = await levelToggleState();
    assertCheck(
      "Suite D: open grammar groups persist across reload",
      afterReload.A2 === "true" && afterReload.A1 === "false" && afterReload.B1 === "false" && afterReload.B2 === "false",
      JSON.stringify(afterReload),
    );

    await pageG.getByRole("button", { name: "全部展开" }).click();
    await pageG.waitForTimeout(200);
    const totalCards = await pageG.locator(".gram-card:visible").count();
    assertCheck("Suite D: grammar overview expands all groups to render all 66 points", totalCards === 66, `visibleCards=${totalCards}`);

    // Open comparison matrices hub (#/grammar?sheet=1)
    await pageG.goto(BASE + "#/grammar?sheet=1", { waitUntil: "networkidle" });
    await pageG.waitForSelector(".gram-matrix");
    const matrixCount = await pageG.locator(".gram-matrix").count();
    const rawMarkLeakSheet = await pageG.evaluate(() => /\{[vpcak]:/.test(document.body.innerText || ""));
    assertCheck("Suite D: comparison hub renders 12 cross-chapter matrices with zero raw mark leaks", matrixCount === 12 && !rawMarkLeakSheet, `matrices=${matrixCount} leak=${rawMarkLeakSheet}`);

    // Open new B2 point causatif with deep-link section=r3
    await pageG.goto(BASE + "#/grammar?p=causatif&section=r3", { waitUntil: "networkidle" });
    await pageG.waitForSelector("#gram-sec-r3");
    const hasRich = await pageG.evaluate(() => ({
      formulas: document.querySelectorAll(".gram-formula").length,
      tables: document.querySelectorAll(".gram-table").length,
      pitfalls: document.querySelectorAll(".gram-pitfall").length,
      marks: document.querySelectorAll(".gm-affix, .gm-pill").length,
      leak: /\{[vpcak]:/.test(document.body.innerText || ""),
    }));
    assertCheck(
      "Suite D: PointView renders formulas, tables, ✓/✗ pitfalls & semantic highlights without raw mark leaks",
      hasRich.formulas >= 1 && hasRich.tables >= 1 && hasRich.pitfalls >= 1 && hasRich.marks >= 3 && !hasRich.leak,
      JSON.stringify(hasRich),
    );

    // Deterministically answer 1st ChoiceDrill wrong & rest right -> verify inline .gram-glance auto-opens -> Summary -> Retry Missed -> 再来一轮 restores focused mode
    const causatifChoices = await pageG.evaluate(async (u) => {
      const g = await (await fetch(u)).json();
      return g.points.find((p) => p.id === "causatif").drills.filter((d) => d.k === "c");
    }, BASE + "atlas/grammar.json");
    await pageG.locator(".gram-kind-filter button", { hasText: "选择" }).click();
    await pageG.locator(".gram-practice-go").click();
    await pageG.waitForSelector(".gram-run");
    let sawAutoOpenGlance = false;
    for (let step = 0; step < 12; step++) {
      if (!(await pageG.locator(".gram-run").count())) break;
      const opts = pageG.locator(".gram-run .option:not([disabled])");
      const optCount = await opts.count();
      if (optCount > 0) {
        const texts = await pageG.locator(".gram-run .option span[lang='fr']").allInnerTexts();
        const key = [...texts].sort().join("\0");
        const matched = causatifChoices.find((d) => [...d.o].sort().join("\0") === key);
        const rightAns = matched ? matched.s.slice(matched.b[0], matched.b[1]) : null;
        const targetIdx = rightAns
          ? texts.findIndex((t) => (step === 0 ? t !== rightAns : t === rightAns))
          : 0;
        await opts.nth(targetIdx >= 0 ? targetIdx : 0).click();
        await pageG.waitForTimeout(100);
        if (step === 0) {
          const openCount = await pageG.locator(".conj-feedback.is-wrong .gram-glance.is-open button[aria-expanded='true']").count();
          if (openCount === 1) sawAutoOpenGlance = true;
        }
      }
      const nextBtn = pageG.getByRole("button", { name: /^继续/ });
      if (await nextBtn.count()) {
        await nextBtn.click();
        await pageG.waitForTimeout(100);
      }
    }
    await pageG.waitForSelector(".typing-done");
    await pageG.waitForTimeout(350); // store persists to localStorage after a 250ms debounce
    const repsAfterRound = await pageG.evaluate((k) => {
      const p = JSON.parse(localStorage.getItem(k) || "{}");
      return p.gram?.causatif?.reps ?? 0;
    }, DATASET_KEY);
    assertCheck("Suite D: focused round auto-opens .gram-glance on wrong answer and records initial FSRS state", sawAutoOpenGlance && repsAfterRound === 1, `sawAutoOpenGlance=${sawAutoOpenGlance} reps=${repsAfterRound}`);

    const retryBtn = pageG.getByRole("button", { name: /重练本轮错题/ });
    const hasRetryBtn = (await retryBtn.count()) === 1;
    let repsAfterRetry = -1;
    let restoredModeBanner = "";
    if (hasRetryBtn) {
      await retryBtn.click();
      await pageG.waitForSelector(".gram-run-mode.is-retry");
      for (let step = 0; step < 4; step++) {
        if (!(await pageG.locator(".gram-run").count())) break;
        const opts = pageG.locator(".gram-run .option:not([disabled])");
        if (await opts.count()) {
          await opts.first().click();
          await pageG.waitForTimeout(100);
        }
        const nextBtn = pageG.getByRole("button", { name: /^继续/ });
        if (await nextBtn.count()) {
          await nextBtn.click();
          await pageG.waitForTimeout(100);
        }
      }
      await pageG.waitForSelector(".typing-done");
      await pageG.waitForTimeout(350);
      repsAfterRetry = await pageG.evaluate((k) => {
        const p = JSON.parse(localStorage.getItem(k) || "{}");
        return p.gram?.causatif?.reps ?? 0;
      }, DATASET_KEY);
      const againBtn = pageG.getByRole("button", { name: /再来一轮/ });
      await againBtn.click();
      await pageG.waitForSelector(".gram-run-mode.is-focused");
      restoredModeBanner = await pageG.locator(".gram-run-mode").innerText();
    }
    assertCheck(
      "Suite D: retry round preserves FSRS reps and 再来一轮 restores original focused mode & label",
      hasRetryBtn && repsAfterRetry === repsAfterRound && restoredModeBanner.includes("专项 · 选择题") && !restoredModeBanner.includes("错题重练"),
      `hasRetry=${hasRetryBtn} before=${repsAfterRound} after=${repsAfterRetry} banner=${restoredModeBanner}`,
    );

    // Offline reload of grammar deep link + mobile 390px overflow gate across matrices & ALL 66 grammar points
    await pageG.goto(BASE + "#/grammar?p=double-pronoms&section=r1", { waitUntil: "networkidle" });
    await pageG.evaluate(() => navigator.serviceWorker?.ready);
    await ctxGram.setOffline(true);
    await pageG.reload({ waitUntil: "domcontentloaded" });
    await pageG.waitForSelector("#gram-sec-r1", { timeout: 10000 });
    const offlineTitle = await pageG.locator("h1.gram-title").innerText();
    assertCheck("Suite D: offline full reload of #/grammar?p=double-pronoms&section=r1 succeeds from SW cache", offlineTitle.includes("两个宾语代词"), offlineTitle);
    await ctxGram.setOffline(false);

    await pageG.setViewportSize({ width: 390, height: 844 });
    const metaPts = await pageG.evaluate(async (u) => (await fetch(u)).json(), BASE + "atlas/grammar-meta.json");
    const gramMobRoutes = ["#/grammar?sheet=1", ...metaPts.points.map((pt) => `#/grammar?p=${pt.id}`)];
    const gramOverflows = [];
    for (const r of gramMobRoutes) {
      await pageG.goto(BASE + r, { waitUntil: "networkidle" });
      const ov = await pageG.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      if (ov.sw > ov.cw) gramOverflows.push({ route: r, ...ov });
    }
    assertCheck(`Suite D: 390x844 zero horizontal overflow across matrices & all ${metaPts.points.length} grammar point pages`, gramOverflows.length === 0, JSON.stringify(gramOverflows));
    assertCheck("Suite D: zero uncaught pageerrors across grammar E2E flows", gramErrors.length === 0, JSON.stringify(gramErrors));
    await ctxGram.close();
  }

  // Suite E: 1280x900 big deck (>80 words): the windowed list keeps every row at one height (no note / a two-line
  // mixed Chinese-French note / a sense picker), no drift down to the last row, and the last rows still work
  {
    const idx = await (await fetch(BASE + "atlas/index.json")).json();
    // 100 words with distinct spellings (a row is found by its word)
    const seen = new Set();
    const words = idx.words.filter((w) => !seen.has(w[1]) && seen.add(w[1])).slice(0, 100);
    const ids = words.map((w) => w[0]);
    const multiAt = words.map((w, i) => (Array.isArray(w[8]) && w[8].length ? i : -1)).filter((i) => i >= 0);
    const longNote = "常见搭配：l’afflux de vacanciers（度假人群涌入）、les vacanciers d'été（暑期度假者）；词源：由vacance加后缀-ier构成，读音/vakɑ̃sje/，注意阴性 vacancière。";
    const note = {};
    // the first row has no note; every other row from the second on, and the last two, have the long one
    ids.forEach((id, i) => {
      if (i > 0 && (i % 2 === 1 || i >= ids.length - 2)) note[id] = longNote;
    });
    // (deck ids: « d- » and 4–24 lower-case letters or digits)
    const deck = { id: "d-e2ebig", name: "E2E 大卡组", created: 1700000000000, words: ids, note };
    const prog = JSON.stringify({
      version: 2,
      datasetId: "francais-b2-lexicon",
      started: 1700000000000,
      target: 10,
      cards: {},
      essays: [],
      essayNotes: [],
      bookmarks: [],
      hidden: [],
      days: {},
      typing: [],
      session: null,
      mistakes: [],
      decks: [deck],
    });
    const ctxDeck = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
    await ctxDeck.addInitScript(
      ({ settings, prog, key }) => {
        if (!sessionStorage.getItem("seeded")) {
          localStorage.setItem("word-atlas:settings", settings);
          localStorage.setItem(key, prog);
          sessionStorage.setItem("seeded", "1");
        }
      },
      { settings: SETTINGS_DEFAULT, prog, key: DATASET_KEY },
    );
    const pageD = await ctxDeck.newPage();
    const deckErrors = [];
    pageD.on("pageerror", (e) => deckErrors.push(e.message));
    await pageD.goto(BASE + "#/decks?d=d-e2ebig", { waitUntil: "networkidle" });
    await pageD.waitForSelector(".deck-words .deck-word-lex", { timeout: 15000 });
    await pageD.waitForTimeout(300);

    /** Every drawn row: its place in the deck, height, offset from where a fixed-height list puts it, and whether its note fits. */
    const measure = () =>
      pageD.evaluate((ids) => {
        const ul = document.querySelector(".deck-words");
        const rows = [...ul.querySelectorAll(":scope > .deck-word-lex")];
        // windowed, the list's top padding stands for the rows above the window: a row's offset is its index × 68px
        const ulTop = ul.getBoundingClientRect().top;
        return {
          virtual: rows.length < ids.length && parseFloat(ul.style.paddingBottom || "0") >= 0 && ul.style.paddingTop !== "",
          drawn: rows.length,
          rows: rows.map((li) => {
            const word = li.querySelector(".deck-word-select")?.getAttribute("aria-label")?.replace(/^选择 /, "") ?? "";
            const r = li.getBoundingClientRect();
            const n = li.querySelector(".deck-note:not(.is-empty)");
            const nr = n?.getBoundingClientRect();
            return { word, top: r.top - ulTop, h: r.height, hasNote: !!n, noteFits: !nr || (nr.top >= r.top - 0.5 && nr.bottom <= r.bottom + 0.5), sense: !!li.querySelector(".deck-sense-btn") };
          }),
        };
      }, ids);

    const top = await measure();
    assertCheck("Suite E: 1280px deck of 100 words is windowed", top.virtual, `drawn=${top.drawn}`);
    const first = top.rows[0];
    const withNote = top.rows.find((r) => r.hasNote);
    const withSense = top.rows.find((r) => r.sense);
    const hs = top.rows.map((r) => r.h);
    assertCheck(
      "Suite E: first row (no note) and rows with a two-line mixed note / a sense picker are all 68px",
      Math.abs(first.h - 68) < 0.6 && withNote && withSense && hs.every((h) => Math.abs(h - 68) < 0.6) && !first.hasNote,
      JSON.stringify({ first: first.h, note: withNote?.h, sense: withSense?.h, min: Math.min(...hs), max: Math.max(...hs) }),
    );
    assertCheck("Suite E: every drawn note stays inside its row (clamped, not cut by the next row)", top.rows.every((r) => r.noteFits), JSON.stringify(top.rows.filter((r) => !r.noteFits).map((r) => r.word)));

    // to the end of the page: the window moves, the rows stay on their 68px grid, the last word is drawn
    await pageD.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await pageD.waitForTimeout(400);
    const bottom = await measure();
    const wordIdx = (w) => words.findIndex((x) => x[1] === w);
    const drift = bottom.rows.map((r) => r.top - wordIdx(r.word) * 68);
    const last = bottom.rows[bottom.rows.length - 1];
    assertCheck("Suite E: scrolled to the end, the last word is drawn last", last && wordIdx(last.word) === ids.length - 1 && last.hasNote, JSON.stringify(last));
    assertCheck(
      "Suite E: no drift: every drawn row sits at its index × 68px (top and bottom of the list)",
      drift.every((d) => Math.abs(d - drift[0]) < 1) && Math.abs(drift[0]) < 1 && bottom.rows.every((r) => Math.abs(r.h - 68) < 0.6),
      JSON.stringify({ drift: [Math.min(...drift), Math.max(...drift)], drawn: bottom.drawn }),
    );
    const lastBox = await pageD.evaluate(() => {
      const rows = document.querySelectorAll(".deck-words > .deck-word-lex");
      const r = rows[rows.length - 1].getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, vh: window.innerHeight };
    });
    assertCheck("Suite E: the last row is on screen at the end of the page", lastBox.top >= 0 && lastBox.bottom <= lastBox.vh, JSON.stringify(lastBox));

    // the last rows work: a sense picker near the end picks another sense, the last note opens, saves and closes
    const lastMulti = multiAt[multiAt.length - 1];
    const multiWord = words[lastMulti][1];
    const senseRow = pageD.locator(".deck-word-lex", { has: pageD.getByRole("checkbox", { name: `选择 ${multiWord}`, exact: true }) });
    await senseRow.scrollIntoViewIfNeeded();
    await senseRow.locator(".deck-sense-btn").click();
    await pageD.waitForSelector(".deck-sense-menu [role=option]", { timeout: 5000 });
    await pageD.locator(".deck-sense-menu [role=option]").nth(1).click();
    await pageD.waitForTimeout(600);
    const picked = await pageD.evaluate(({ key, id }) => JSON.parse(localStorage.getItem(key) || "{}").decks?.find((d) => d.id === "d-e2ebig")?.sense?.[id], { key: DATASET_KEY, id: ids[lastMulti] });
    assertCheck("Suite E: a sense picker near the end of the windowed list picks sense 2", picked === 1, `word=${multiWord} sense=${picked}`);

    await pageD.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await pageD.waitForTimeout(300);
    const lastWord = words[ids.length - 1][1];
    await pageD.getByRole("button", { name: `编辑 ${lastWord} 在此卡组的备注`, exact: true }).click();
    const area = pageD.getByRole("textbox", { name: `${lastWord} 在这个卡组里的备注` });
    await area.fill("末项备注：fin de liste");
    await area.press("Control+Enter");
    await pageD.waitForTimeout(300);
    const savedNote = await pageD.evaluate(({ key, id }) => JSON.parse(localStorage.getItem(key) || "{}").decks?.find((d) => d.id === "d-e2ebig")?.note?.[id], { key: DATASET_KEY, id: ids[ids.length - 1] });
    const after = await measure();
    assertCheck("Suite E: the last row's note opens, saves and closes; the list is windowed again at 68px", savedNote === "末项备注：fin de liste" && after.virtual && after.rows.every((r) => Math.abs(r.h - 68) < 0.6), JSON.stringify({ savedNote, virtual: after.virtual }));
    const ov = await pageD.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    assertCheck("Suite E: zero horizontal overflow and zero pageerrors on the big deck", ov && deckErrors.length === 0, JSON.stringify(deckErrors));
    await ctxDeck.close();
  }

  // Suite F: batch 「AI 讲解并加到卡片」 and card content in IndexedDB (fb2-card-heavy): migration and reload, the
  // dialog's counts and estimate, 429, the word page's cache, a second run, a reload mid-job, big decks on desktop and
  // phone, more than 8000 words (see e2e-batch-ai.mjs; the AI is answered by a route)
  await runBatchAiSuite({ browser, BASE, assertCheck, SETTINGS_DEFAULT });
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok).length;
console.log(`\nCI gates summary: ${results.length - failed}/${results.length} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
