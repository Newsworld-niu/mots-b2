/**
 * Suite F (run by e2e-ci-gates.mjs): the deck page's batch 「AI 讲解并加到卡片」 and the learner's own card content in
 * IndexedDB (fb2-card-heavy), in a real Chromium. The AI is answered by a route (no request leaves the machine).
 *
 *  F1 old localStorage progress (edits / own words with their content) migrates to IndexedDB, localStorage is compacted
 *     (cardHeavyIndex), and after a reload every card's own content is back;
 *  F2 AI not set up: the button is greyed out with its reason. Set up: the dialog counts the cached explanations and
 *     the calls to make, the job runs through 429 answers to the end, the cards get the content, the word page opens
 *     the explanation from the cache (no call), and a second run calls nothing and adds nothing;
 *  F3 a page reloaded mid-job shows the banner and continues with the words left only;
 *  F4 a 1000-word deck (1280 px and 390x844) and a selection over 8000 words: dialog, progress and summary without
 *     horizontal overflow or page errors; the cap is said.
 */

import { pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { chromium } from "playwright";

const DS = "francais-b2-lexicon";
const KEY = `word-atlas:v2:${DS}`;
const AI_KEY = "word-atlas:ai:v1";
const AI_CONFIG = JSON.stringify({ keys: { openai: "sk-e2e-batch-not-a-real-key" }, text: { provider: "openai", model: "gpt-4o-mini" } });
const OWN_ID = "u-e2eown01";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function explanationFor(word) {
  return {
    summary: `${word} 的小结（E2E）`,
    senses: [{ pos: "n.m.", zh: `${word}·E2E义`, explain: `${word} 的用法`, example: `Phrase e2e avec ${word}.`, exampleZh: `含 ${word} 的例句` }],
    synonyms: [{ fr: `${word}-syn`, zh: "近义", diff: "语气不同" }],
    antonyms: [{ fr: `${word}-ant`, zh: "反义" }],
    collocations: [{ fr: `faire ${word}`, zh: "做" }],
    tips: [`${word} 注意 E2E`],
    family: [{ fr: `${word}-fam`, zh: "同族" }],
  };
}

function progressSeed(decks, extra = {}) {
  return JSON.stringify({
    version: 2,
    datasetId: DS,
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
    coreMigrated: true,
    decks,
    ...extra,
  });
}

/** Every [key, value] of an object store, or [] when the database or store does not exist (never created here). */
async function idbAll(page, db, store) {
  return page.evaluate(
    async ({ db, store }) => {
      const dbs = indexedDB.databases ? await indexedDB.databases() : [];
      if (!dbs.some((d) => d.name === db)) return [];
      return new Promise((resolve, reject) => {
        const r = indexedDB.open(db);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const d = r.result;
          if (!d.objectStoreNames.contains(store)) {
            d.close();
            resolve([]);
            return;
          }
          const t = d.transaction(store, "readonly");
          const s = t.objectStore(store);
          const keys = s.getAllKeys();
          const vals = s.getAll();
          t.oncomplete = () => {
            d.close();
            resolve(keys.result.map((k, i) => [k, vals.result[i]]));
          };
          t.onerror = () => reject(t.error);
        };
      });
    },
    { db, store },
  );
}

/** Put a word page explanation into the app's AI cache (word-atlas-ai/answers), as the word page keeps it. */
async function seedExplanation(page, id, word) {
  await page.evaluate(
    ({ key, value }) =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("word-atlas-ai", 1);
        r.onupgradeneeded = () => {
          if (!r.result.objectStoreNames.contains("answers")) r.result.createObjectStore("answers");
        };
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const d = r.result;
          const t = d.transaction("answers", "readwrite");
          t.objectStore("answers").put(value, key);
          t.oncomplete = () => {
            d.close();
            resolve(true);
          };
          t.onerror = () => reject(t.error);
        };
      }),
    { key: `explain:${id}:${word}`, value: { at: Date.now(), provider: "openai", model: "gpt-4o-mini", data: explanationFor(word) } },
  );
}

/** Answer every OpenAI-compatible chat call with an explanation of the word asked for (429 while `state.limit` > 0). */
async function mockAi(ctx, state) {
  await ctx.route(/\/v1\/chat\/completions/, async (route) => {
    const req = route.request();
    const cors = { "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "POST, OPTIONS" };
    if (req.method() === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
    let word = "mot";
    try {
      const body = JSON.parse(req.postData() || "{}");
      const user = (body.messages || []).filter((m) => m.role === "user").pop();
      const content = typeof user?.content === "string" ? user.content : (user?.content || []).map((c) => c.text || "").join("");
      word = JSON.parse(content).word || word;
    } catch {
      /* a request of another shape: answered with the default word */
    }
    state.calls.push(word);
    if (state.gate) await state.gate(word);
    if (state.failWords?.has(word)) return route.fulfill({ status: 500, headers: cors, body: '{"error":{"message":"E2E failure"}}' });
    if (state.delay) await sleep(state.delay);
    if (state.limit > 0) {
      state.limit--;
      state.limited++;
      return route.fulfill({
        status: 429,
        headers: { ...cors, "content-type": "application/json", "retry-after": "1" },
        body: JSON.stringify({ error: { message: "Rate limit reached (E2E)", type: "rate_limit_error", code: "rate_limit_exceeded" } }),
      });
    }
    return route.fulfill({
      status: 200,
      headers: { ...cors, "content-type": "application/json" },
      body: JSON.stringify({
        id: "chatcmpl-e2e",
        object: "chat.completion",
        model: "gpt-4o-mini",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(explanationFor(word)) } }],
        usage: { prompt_tokens: 600, completion_tokens: 1200, total_tokens: 1800 },
      }),
    });
  });
}

const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
/** The open sheet fits the viewport's width. */
const sheetFits = (page) =>
  page.evaluate(() => {
    const el = document.querySelector(".batch-ai-sheet") || document.querySelector("[role=dialog]");
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return r.left >= -1 && r.right <= window.innerWidth + 1 && el.scrollWidth <= el.clientWidth + 1;
  });

async function newDeckContext(browser, { viewport, settings, prog, ai }) {
  const ctx = await browser.newContext({ viewport, locale: "zh-CN", serviceWorkers: "block" });
  await ctx.addInitScript(
    ({ settings, prog, key, ai, aiKey }) => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("word-atlas:settings", settings);
        localStorage.setItem(key, prog);
        if (ai) localStorage.setItem(aiKey, ai);
        sessionStorage.setItem("seeded", "1");
      }
    },
    { settings, prog, key: KEY, ai: ai ?? null, aiKey: AI_KEY },
  );
  return ctx;
}

async function selectAll(page, n) {
  await page.locator(".deck-bulk label", { hasText: "全选" }).locator("input[type=checkbox]").check();
  await page.locator(".deck-bulk .muted", { hasText: `已选 ${n} 个` }).waitFor({ timeout: 15000 });
}

/** The value shown under a label of the dialog's figures. */
const statOf = (page, label) => page.locator(".batch-config .batch-stats > div", { hasText: label }).locator("dd").innerText();

async function waitJob(page, pred, timeout = 60000) {
  const end = Date.now() + timeout;
  for (;;) {
    const jobs = await idbAll(page, "fb2-card-heavy", "jobs");
    const job = jobs.find(([k]) => k === DS)?.[1];
    if (job && pred(job)) return job;
    if (Date.now() > end) return job ?? null;
    await sleep(250);
  }
}

export async function runBatchAiSuite({ browser, BASE, assertCheck, SETTINGS_DEFAULT }) {
  const idx = await (await fetch(BASE + "atlas/index.json")).json();
  const seen = new Set();
  // words with distinct, plain spellings (a word is found by its spelling)
  const words = idx.words.filter((w) => /^[a-zà-ÿ]+$/i.test(w[1]) && !seen.has(w[1]) && seen.add(w[1]));
  const deckA = words.slice(0, 6);
  const deckR = words.slice(6, 18);
  const deckK = words.slice(18, 1018);
  const own = { w: "bidulex", pos: "n.m.", zh: "玩意儿", created: 1700000000000, ex: [{ fr: "Passe-moi le bidulex.", zh: "把那玩意递给我。" }], note: "口语里常用（E2E 自建词）", col: ["un bidulex utile｜有用的玩意"] };
  const edits = {
    [deckA[0][0]]: { ex: [{ fr: "Exemple ajouté par moi E2E.", zh: "我自己加的例句。" }], tip: "我自己写的注意点 E2E", fam: [] },
    [deckA[1][0]]: { senses: [{ pos: "n.m.", zh: "我加的释义E2E" }], col: ["collocation perso｜我的搭配"], zh: "改过的中文" },
  };
  const decks = [
    { id: "d-e2eai", name: "E2E 批量讲解", created: 1700000000000, words: [...deckA.map((w) => w[0]), OWN_ID] },
    { id: "d-e2eres", name: "E2E 续跑", created: 1700000000001, words: deckR.map((w) => w[0]) },
    { id: "d-e2ekilo", name: "E2E 千词", created: 1700000000002, words: deckK.map((w) => w[0]) },
  ];
  const prog = progressSeed(decks, { edits, custom: { [OWN_ID]: own } });

  /* ---------- F1 + F2 + F3 (1280 px) ---------- */
  {
    const ctx = await newDeckContext(browser, { viewport: { width: 1280, height: 900 }, settings: SETTINGS_DEFAULT, prog });
    const ai = { calls: [], delay: 0, limit: 0, limited: 0 };
    await mockAi(ctx, ai);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE + "#/decks?d=d-e2eai", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words", { timeout: 15000 });

    // F1: migrated to IndexedDB, localStorage compacted
    await page.waitForFunction((key) => !!JSON.parse(localStorage.getItem(key) || "{}").cardHeavyIndex, KEY, { timeout: 15000 });
    const ls = await page.evaluate((key) => JSON.parse(localStorage.getItem(key)), KEY);
    const cards0 = new Map(await idbAll(page, "fb2-card-heavy", "cards"));
    const recA = cards0.get(`${DS}:e:${deckA[0][0]}`);
    const recB = cards0.get(`${DS}:e:${deckA[1][0]}`);
    const recOwn = cards0.get(`${DS}:c:${OWN_ID}`);
    assertCheck(
      "Suite F1: old localStorage card content migrates into IndexedDB fb2-card-heavy (fam: [] kept)",
      recA?.fields?.tip === edits[deckA[0][0]].tip && Array.isArray(recA?.fields?.fam) && recA.fields.fam.length === 0 && recB?.fields?.senses?.[0]?.zh === "我加的释义E2E" && recOwn?.fields?.note === own.note,
      JSON.stringify({ a: recA?.fields, own: recOwn?.fields }),
    );
    assertCheck(
      "Suite F1: localStorage keeps the light part with a cardHeavyIndex (no heavy fields left)",
      ls.cardHeavyIndex?.v === 1 && !ls.edits?.[deckA[0][0]] && ls.edits?.[deckA[1][0]]?.zh === "改过的中文" && !ls.edits?.[deckA[1][0]]?.senses && ls.custom?.[OWN_ID]?.w === "bidulex" && !ls.custom?.[OWN_ID]?.note,
      JSON.stringify({ index: ls.cardHeavyIndex, editB: ls.edits?.[deckA[1][0]], own: ls.custom?.[OWN_ID] }),
    );
    await page.reload({ waitUntil: "networkidle" });
    await page.goto(BASE + `#/decks?d=d-e2eai&w=${deckA[0][0]}`, { waitUntil: "networkidle" });
    const exBack = await page.getByText("Exemple ajouté par moi E2E.").first().waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
    await page.goto(BASE + `#/decks?d=d-e2eai&w=${OWN_ID}`, { waitUntil: "networkidle" });
    const ownBack = await page.getByText("Passe-moi le bidulex.").first().waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
    assertCheck("Suite F1: after a reload the cards' own content is back (an atlas word's example, an own word's example)", exBack && ownBack, JSON.stringify({ exBack, ownBack }));

    // F2: AI not set up: greyed out with its reason
    await page.goto(BASE + "#/decks?d=d-e2eai", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words", { timeout: 15000 });
    await selectAll(page, 7);
    const aiBtn = page.locator(".deck-bulk-ai");
    const disabled = await aiBtn.isDisabled();
    const why = await page.locator("#deck-bulk-ai-why").innerText().catch(() => "");
    assertCheck("Suite F2: AI not set up: 「AI 讲解并加到卡片」 is greyed out and says why (with a link to settings)", disabled && /需先配置文本 AI 接口/.test(why) && (await page.locator("#deck-bulk-ai-why a[href='#/me']").count()) === 1, why);

    // set up: an explanation already on this device for one word
    await page.evaluate(({ k, v }) => localStorage.setItem(k, v), { k: AI_KEY, v: AI_CONFIG });
    await seedExplanation(page, deckA[2][0], deckA[2][1]);
    await page.reload({ waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words", { timeout: 15000 });
    await selectAll(page, 7);
    await aiBtn.click();
    await page.locator(".batch-config .batch-stats").waitFor({ timeout: 15000 });
    const total = await statOf(page, "将处理");
    const cached = await statOf(page, "已有讲解缓存");
    const need = await statOf(page, "需新调用 AI");
    const cost = await statOf(page, "粗略预估");
    const kindsOn = await page.locator(".batch-kind input[type=checkbox]:checked").count();
    assertCheck(
      "Suite F2: the dialog shows 7 words, 1 cached (no call), 6 calls to make, a token / cost estimate, all 7 parts ticked",
      /^7/.test(total) && /^1/.test(cached) && /^6/.test(need) && /tokens/.test(cost) && kindsOn === 7,
      JSON.stringify({ total, cached, need, cost, kindsOn }),
    );
    assertCheck("Suite F2: nothing is sent before the learner confirms", ai.calls.length === 0, `calls=${ai.calls.length}`);
    // the first two calls are rate limited (429, Retry-After: 1)
    ai.limit = 2;
    await page.getByRole("button", { name: /开始处理 7 个词/ }).click();
    await page.locator(".batch-summary", { hasText: "全部处理完毕" }).waitFor({ timeout: 90000 });
    const job = await waitJob(page, (j) => j.status === "done");
    const uniq = new Set(ai.calls);
    assertCheck(
      "Suite F2: the job runs through two 429 answers to the end; cached words are not sent; nothing failed",
      job?.status === "done" && Object.keys(job.failed || {}).length === 0 && ai.limited === 2 && ai.calls.length === 8 && uniq.size === 6 && !uniq.has(deckA[2][1]) && job.stats.cachedWords === 1 && job.stats.aiCalledWords === 6,
      JSON.stringify({ status: job?.status, failed: job?.failed, calls: ai.calls.length, limited: ai.limited, stats: job?.stats }),
    );
    const cards1 = new Map(await idbAll(page, "fb2-card-heavy", "cards"));
    const allGot = [...deckA.map((w) => [`${DS}:e:${w[0]}`, w[1]]), [`${DS}:c:${OWN_ID}`, "bidulex"]].every(([k, w]) =>
      (cards1.get(k)?.fields?.ex || []).some((e) => e.fr === `Phrase e2e avec ${w}.`),
    );
    const keptMine = cards1.get(`${DS}:e:${deckA[0][0]}`)?.fields?.ex?.some((e) => e.fr === "Exemple ajouté par moi E2E.");
    assertCheck("Suite F2: every card got the explanation's content in IndexedDB; the learner's own content stays", allGot && keptMine, JSON.stringify({ allGot, keptMine }));
    await page.keyboard.press("Escape");
    // the word page opens the explanation from the cache (same key and record): no call
    const before = ai.calls.length;
    await page.goto(BASE + `#/decks?d=d-e2eai&w=${deckA[3][0]}`, { waitUntil: "networkidle" });
    const savedShown = await page.locator(".ai-explain.is-saved .aie-badge", { hasText: "本地已存" }).first().waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
    const onCard = await page.getByText(`Phrase e2e avec ${deckA[3][1]}.`).first().waitFor({ state: "visible", timeout: 5000 }).then(() => true, () => false);
    assertCheck("Suite F2: the word page shows the batch's explanation from this device's cache (no AI call) and the card has it", savedShown && onCard && ai.calls.length === before, JSON.stringify({ savedShown, onCard, calls: ai.calls.length - before }));

    // a second run: all cached, nothing called, nothing added twice
    await page.goto(BASE + "#/decks?d=d-e2eai", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words", { timeout: 15000 });
    await selectAll(page, 7);
    await aiBtn.click();
    await page.getByRole("button", { name: /为所选的 7 个词新建任务/ }).click({ timeout: 3000 }).catch(() => undefined);
    await page.locator(".batch-config .batch-stats").waitFor({ timeout: 15000 });
    const cached2 = await statOf(page, "已有讲解缓存");
    const need2 = await statOf(page, "需新调用 AI");
    await page.getByRole("button", { name: /开始处理 7 个词/ }).click();
    await page.locator(".batch-summary", { hasText: "全部处理完毕" }).waitFor({ timeout: 60000 });
    const job2 = await waitJob(page, (j) => j.status === "done" && j.jobId !== job.jobId);
    const cards2 = new Map(await idbAll(page, "fb2-card-heavy", "cards"));
    const sameCards = [...cards1].every(([k, v]) => JSON.stringify(cards2.get(k)?.fields) === JSON.stringify(v.fields));
    assertCheck(
      "Suite F2: a second run reuses every cached explanation (0 calls) and adds nothing twice",
      /^7/.test(cached2) && /^0/.test(need2) && ai.calls.length === before && job2?.stats?.itemsAdded === 0 && job2?.stats?.cachedWords === 7 && sameCards,
      JSON.stringify({ cached2, need2, calls: ai.calls.length - before, stats: job2?.stats, sameCards }),
    );
    await page.keyboard.press("Escape");

    // F3: reloaded mid-job: the banner offers to continue, and only the words left are explained
    ai.delay = 600;
    ai.calls.length = 0;
    await page.goto(BASE + "#/decks?d=d-e2eres", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words", { timeout: 15000 });
    await selectAll(page, 12);
    await aiBtn.click();
    await page.getByRole("button", { name: /为所选的 12 个词新建任务/ }).click({ timeout: 3000 }).catch(() => undefined);
    await page.locator(".batch-config .batch-stats").waitFor({ timeout: 15000 });
    await page.locator('input[type=range][aria-label="并发数"]').press("Home");
    await page.getByRole("button", { name: /开始处理 12 个词/ }).click();
    const mid = await waitJob(page, (j) => j.status === "running" && j.stats.done >= 3, 30000);
    await page.reload({ waitUntil: "networkidle" });
    const keptBefore = await waitJob(page, () => true);
    const doneBefore = new Set(deckR.map((w) => w[0]).filter((id) => !keptBefore.queue.includes(id)));
    const banner = page.locator(".batch-banner");
    const bannerOk = await banner.getByRole("button", { name: "继续未完成的词" }).waitFor({ state: "visible", timeout: 10000 }).then(() => true, () => false);
    const bannerText = await banner.innerText().catch(() => "");
    assertCheck("Suite F3: after a reload mid-job the banner says the job stopped and offers 「继续未完成的词」", bannerOk && /已暂停/.test(bannerText) && !!mid, bannerText.replace(/\s+/g, " "));
    ai.delay = 50;
    const callsAtReload = ai.calls.length;
    await banner.getByRole("button", { name: "继续未完成的词" }).click();
    const finished = await waitJob(page, (j) => j.status === "done", 60000);
    const after = ai.calls.slice(callsAtReload);
    const spelling = new Map(deckR.map((w) => [w[1], w[0]]));
    const redone = after.filter((w) => doneBefore.has(spelling.get(w)));
    const cards3 = new Map(await idbAll(page, "fb2-card-heavy", "cards"));
    const allR = deckR.every((w) => (cards3.get(`${DS}:e:${w[0]}`)?.fields?.ex || []).some((e) => e.fr === `Phrase e2e avec ${w[1]}.`));
    assertCheck(
      "Suite F3: continued after the reload: the words done before are kept and not explained again; all 12 cards written",
      finished?.status === "done" && finished.stats.done === 12 && doneBefore.size >= 3 && redone.length === 0 && allR,
      JSON.stringify({ status: finished?.status, done: finished?.stats?.done, before: doneBefore.size, redone, allR }),
    );
    assertCheck("Suite F1–F3: zero page errors", errors.length === 0, JSON.stringify(errors.slice(0, 3)));
    await ctx.close();
  }

  for (const scenario of ["subset", "pause", "retry", "tabs"]) {
    const group = words.slice(18, scenario === "pause" ? 30 : 22);
    const deck = { id: "d-e2etest", name: "E2E", created: 1700000000000, words: group.map(w => w[0]) };
    const url = BASE + "#/decks?d=" + deck.id;
    const ctx = await browser.newContext({ locale: "zh-CN", serviceWorkers: "block", storageState: {
      cookies: [], origins: [{ origin: new URL(BASE).origin, localStorage: [
        { name: KEY, value: progressSeed([deck]) }, { name: AI_KEY, value: AI_CONFIG }, { name: "word-atlas:settings", value: SETTINGS_DEFAULT },
      ] }],
    } });
    const errors = [];
    ctx.on("page", p => p.on("pageerror", error => errors.push(error.message)));
    const ai = { calls: [], failWords: new Set() };
    let release;
    try {
      await mockAi(ctx, ai);
      const openDeck = async () => {
        const page = await ctx.newPage();
        await page.goto(url);
        await page.locator(".deck-words").waitFor();
        await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).cardHeavyIndex, KEY);
        return page;
      };
      const page = await openDeck();
      const peer = scenario === "tabs" ? await openDeck() : null;
      if (peer) await peer.evaluate(key => {
        window.addEventListener("storage", e => { if (e.key === key) document.body.dataset.peerUpdate = "1"; });
      }, KEY);
      await selectAll(page, group.length);
      await page.locator(".deck-bulk-ai").click();
      await page.locator(".batch-config .batch-stats").waitFor();
      if (scenario === "subset") {
        for (const label of await page.locator(".batch-kind").all()) {
          if (!/例句|提示/.test(await label.innerText())) await label.locator("input").uncheck();
        }
      }
      // Block requests beyond a checkpoint until the control click has landed.
      let limit = 3;
      if (scenario === "pause") {
        await page.getByRole("slider", { name: "并发数" }).press("Home");
        ai.delay = 650;
        ai.gate = () => ai.calls.length > limit ? new Promise(resolve => { release = resolve; }) : Promise.resolve();
      }
      if (scenario === "retry") ai.failWords.add(group[1][1]);
      await page.getByRole("button", { name: /开始处理/ }).click();
      const records = async () => new Map(await idbAll(page, "fb2-card-heavy", "cards"));
      if (scenario === "pause") {
        const running = await waitJob(page, j => j.stats.done > 0 && j.status === "running");
        assertCheck("F5 batch checkpoint persisted", running?.stats.done > 0);
        await page.getByRole("button", { name: "暂停", exact: true }).click();
        limit = Infinity;
        release?.();
        const paused = await waitJob(page, j => j.status === "paused");
        assertCheck("F5 paused with remaining words", paused?.status === "paused" && paused.queue.length > 0);
        limit = ai.calls.length + 2;
        await page.getByRole("button", { name: "继续", exact: true }).click();
        await waitJob(page, j => j.stats.done > paused.stats.done);
        await page.getByRole("button", { name: "取消", exact: true }).click();
        limit = Infinity;
        release?.();
        const cancelled = await waitJob(page, j => j.status === "cancelled");
        const summary = await page.locator(".batch-summary", { hasText: "任务已取消。" }).innerText();
        assertCheck("F5 cancellation retains exactly completed cards", cancelled.stats.done > paused.stats.done &&
          (await records()).size === cancelled.stats.done && cancelled.queue.length === group.length - cancelled.stats.done &&
          summary.includes(cancelled.queue.length + " 个未处理"));
      } else {
        await page.locator(".batch-summary").waitFor({ timeout: 90000 });
        if (scenario === "subset") {
          const cards = await records();
          assertCheck("F5 only examples and tips persisted", group.every(([id]) => {
            const f = cards.get(DS + ":e:" + id)?.fields;
            return f?.ex?.length && f.tip && Object.keys(f).length === 2;
          }));
        } else if (scenario === "retry") {
          const failures = page.locator(".batch-failed");
          const failed = group[1][1];
          assertCheck("F6 one failed word listed", (await failures.innerText()).includes("失败的词（1）") &&
            await failures.getByRole("button", { name: failed, exact: true }).isVisible() && (await records()).size === 3);
          const before = ai.calls.length;
          ai.failWords.clear();
          await page.getByRole("button", { name: "一键重试失败项" }).click();
          await failures.waitFor({ state: "hidden" });
          const finalJob = await waitJob(page, j => j.status === "done" && !Object.keys(j.failed).length);
          const retried = ai.calls.slice(before);
          assertCheck("F6 retry calls only the failed word", finalJob?.status === "done" && !Object.keys(finalJob.failed).length && retried.length > 0 && retried.every(w => w === failed) && (await records()).size === 4);
        } else {
          const [id, word] = group[0];
          await peer.waitForSelector("body[data-peer-update]");
          const cardUrl = url + "&w=" + id;
          await peer.goto(cardUrl);
          const example = "Phrase e2e avec " + word + ".";
          await peer.locator(".examples .ex-en").filter({ hasText: example }).first().waitFor();
          const before = await records();
          const legacy = await ctx.newPage();
          await legacy.goto(BASE + "atlas/index.json");
          await legacy.evaluate(key => {
            const p = JSON.parse(localStorage.getItem(key));
            delete p.cardHeavyIndex;
            localStorage.setItem(key, JSON.stringify(p));
          }, KEY);
          await page.waitForFunction(key => JSON.parse(localStorage.getItem(key)).cardHeavyIndex, KEY);
          await page.reload();
          await page.goto(cardUrl);
          await page.locator(".examples .ex-en").filter({ hasText: example }).first().waitFor();
          const after = await records();
          assertCheck("F7 peer observed batch and legacy write preserved every card", before.size === group.length &&
            [...before].every(([k,v]) => JSON.stringify(v.fields) === JSON.stringify(after.get(k)?.fields)));
        }
      }
      assertCheck("Batch " + scenario + " zero page errors", errors.length === 0, JSON.stringify(errors));
    } finally {
      release?.();
      await ctx.close();
    }
  }

  /* ---------- F4: big decks, desktop and phone ---------- */
  for (const viewport of [
    { width: 1280, height: 900 },
    { width: 390, height: 844 },
  ]) {
    const tag = `${viewport.width}px`;
    const ctx = await newDeckContext(browser, { viewport, settings: SETTINGS_DEFAULT, prog, ai: AI_CONFIG });
    const ai = { calls: [], delay: 0, limit: 0, limited: 0 };
    await mockAi(ctx, ai);
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE + "#/decks?d=d-e2ekilo", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words .deck-word-lex", { timeout: 20000 });
    // Count work on deck IDs in this page only, from checkbox interaction
    // through the "selected" render. A linear search per row costs ~500k.
    const measure = await page.evaluateHandle((words) => {
      const ids = new Set(words);
      const { has, add } = Set.prototype;
      const { includes, indexOf } = Array.prototype;
      let visits = 0;
      for (const [proto, methods] of [[Set.prototype, { has, add }], [Array.prototype, { includes, indexOf }]]) {
        for (const [name, method] of Object.entries(methods)) {
          proto[name] = function (value, ...args) {
            if (has.call(ids, value)) visits += Array.isArray(this) ? this.length : 1;
            return method.call(this, value, ...args);
          };
        }
      }
      return () => {
        Object.assign(Set.prototype, { has, add });
        Object.assign(Array.prototype, { includes, indexOf });
        const rows = document.querySelectorAll(".deck-word-select");
        return { visits, mounted: rows.length, checked: [...rows].filter(row => row.checked).length };
      };
    }, deckK.map((w) => w[0]));
    let work;
    try {
      await selectAll(page, 1000);
    } finally {
      work = await measure.evaluate((finish) => finish());
      await measure.dispose();
    }
    // Decks.tsx windows fixed-height rows only at >=1200px. At narrow
    // widths each row renders two membership checks; set construction
    // and filtering add two more visits per ID. Allow one more render.
    const rowsFit = viewport.width >= 1200 ? work.mounted > 0 && work.mounted < 100 : work.mounted === deckK.length;
    const bounded = work.visits >= deckK.length && work.visits <= 8 * deckK.length &&
      rowsFit && work.checked === work.mounted;
    await page.locator(".deck-bulk-ai").click();
    await page.locator(".batch-config .batch-stats").waitFor({ timeout: 20000 });
    const totalK = await statOf(page, "将处理");
    const fitsCfg = (await noOverflow(page)) && (await sheetFits(page));
    assertCheck(`Suite F4 (${tag}): 1000-word deck: select all is quick and the dialog counts 1000 words without overflow`, /^1,000/.test(totalK) && bounded && fitsCfg, JSON.stringify({ totalK, work, fitsCfg }));
    await page.keyboard.press("Escape");

    // progress and summary of a small job
    await page.goto(BASE + "#/decks?d=d-e2eai", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words", { timeout: 15000 });
    ai.delay = 400;
    await selectAll(page, 7);
    await page.locator(".deck-bulk-ai").click();
    await page.locator(".batch-config .batch-stats").waitFor({ timeout: 15000 });
    await page.getByRole("button", { name: /开始处理 7 个词/ }).click();
    await page.locator(".batch-progress").waitFor({ timeout: 10000 });
    const fitsRun = (await noOverflow(page)) && (await sheetFits(page));
    await page.locator(".batch-summary", { hasText: "全部处理完毕" }).waitFor({ timeout: 60000 });
    const fitsDone = (await noOverflow(page)) && (await sheetFits(page));
    assertCheck(`Suite F4 (${tag}): the progress and summary dialogs fit (no horizontal overflow)`, fitsRun && fitsDone, JSON.stringify({ fitsRun, fitsDone }));
    await page.keyboard.press("Escape");
    assertCheck(`Suite F4 (${tag}): zero page errors`, errors.length === 0, JSON.stringify(errors.slice(0, 3)));
    await ctx.close();
  }

  /* ---------- F4: more than 8000 words chosen ---------- */
  {
    const allIds = idx.words.map((w) => w[0]);
    const custom = {};
    const extra = [];
    for (let i = 0; extra.length + allIds.length <= 8000 + 24; i++) {
      const id = `u-e2emax${String(i).padStart(4, "0")}`;
      custom[id] = { w: `motmax${i}`, pos: "n.m.", zh: `词${i}`, created: 1700000000000 + i };
      extra.push(id);
    }
    const maxProg = progressSeed([{ id: "d-e2emax", name: "E2E 超大", created: 1700000000003, words: [...allIds, ...extra] }], { custom });
    const n = allIds.length + extra.length;
    const ctx = await newDeckContext(browser, { viewport: { width: 1280, height: 900 }, settings: SETTINGS_DEFAULT, prog: maxProg, ai: AI_CONFIG });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(BASE + "#/decks?d=d-e2emax", { waitUntil: "networkidle" });
    await page.waitForSelector(".deck-words .deck-word-lex", { timeout: 30000 });
    await selectAll(page, n);
    await page.locator(".deck-bulk-ai").click();
    await page.locator(".batch-config .batch-stats").waitFor({ timeout: 30000 });
    const alert = await page.locator(".batch-config .batch-alert").first().innerText().catch(() => "");
    const totalMax = await statOf(page, "将处理");
    assertCheck(
      `Suite F4: ${n.toLocaleString("zh-CN")} words chosen: the dialog says only 8,000 are done this time, and counts 8,000`,
      /单次最多处理 8,000/.test(alert) && /^8,000/.test(totalMax) && (await noOverflow(page)),
      JSON.stringify({ alert, totalMax }),
    );
    assertCheck("Suite F4 (8000+): zero page errors", errors.length === 0, JSON.stringify(errors.slice(0, 3)));
    await ctx.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mac = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || (existsSync(mac) ? mac : undefined) });
  try {
    await runBatchAiSuite({ browser, BASE: (process.env.FR_URL || "http://127.0.0.1:5191/").replace(/\/?$/, "/"),
      SETTINGS_DEFAULT: JSON.stringify({ onboarded: true, splash: false, theme: "dark", sfx: false, autoplay: false }),
      assertCheck(name, ok, details) {
        if (!ok) throw new Error(name + " " + (details ?? ""));
        console.log("PASS", name);
      },
    });
  } finally { await browser.close(); }
}
