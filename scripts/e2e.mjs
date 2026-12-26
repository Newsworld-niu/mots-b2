/* Browser checks for the French edition against a running server (FR_URL, default http://127.0.0.1:5190/).
 * Uses CHROME_PATH if set, macOS Chrome if present, or Playwright's bundled Chromium. Writes screenshots and a JSON log to output/. */
import { journeyChecks } from "./e2e-journey.mjs";
import { chromium } from "playwright";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";
import { captureWaitError, evaluateWaitCheck } from "./e2e-lib.mjs";

const BASE = (process.env.FR_URL ?? "http://127.0.0.1:5190/").replace(/\/?$/, "/");
const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const CHROME = process.env.CHROME_PATH || (existsSync(MAC_CHROME) ? MAC_CHROME : undefined);
mkdirSync("output/e2e", { recursive: true });
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
};
const SETTINGS = JSON.stringify({ onboarded: true, splash: false, theme: "dark", sfx: false, autoplay: false });
const COLD_BOOT_TIMEOUT_MS = 30000;
const settle = (p, ms = 900) => p.waitForTimeout(ms);

const browser = await chromium.launch({ ...(CHROME ? { executablePath: CHROME } : {}), headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
await ctx.addInitScript((s) => {
  if (!sessionStorage.getItem("seeded")) {
    localStorage.setItem("word-atlas:settings", s);
    sessionStorage.setItem("seeded", "1");
  }
}, SETTINGS);
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
page.on("console", (m) => m.type() === "error" && errors.push(`console: ${m.text()}`));

// 1) Atlas data loads from the generated lexicon
await page.goto(BASE + "#/atlas");
await page.waitForSelector(".tile");
const expectCount = JSON.parse(await (await fetch(BASE + "atlas/index.json")).text()).count;
await settle(page, 400);
check("atlas lists every lexicon entry", (await page.getByText(`${expectCount.toLocaleString("en-US")} 个结果`).count()) === 1, `expected ${expectCount}`);
const idx = await page.evaluate(async (u) => (await fetch(u)).json(), BASE + "atlas/index.json");
check("index.json carries the French dataset id", idx.id === "francais-b2-lexicon", idx.id);

// 2) Level filter exposes 等级待核实
await page.getByRole("button", { name: "A1", exact: true }).first().click();
await settle(page, 300);
const a1 = idx.words.filter((w) => w[4] === 0).length;
check("level filter A1 shows the estimated A1 words from index.json", (await page.getByText(`${a1.toLocaleString("en-US")} 个结果`).count()) === 1, `A1 words=${a1}`);
// a level only gets a filter button when some word has it; every word now has an estimate
const unv = idx.words.filter((w) => w[4] === 6).length;
const unvButtons = await page.getByRole("button", { name: "等级待核实", exact: true }).count();
check("等级待核实 filter appears exactly when some word has no estimate", unv > 0 ? unvButtons > 0 : unvButtons === 0, `unverified=${unv} buttons=${unvButtons}`);

// 3) Entry sheet: estimated level, numbered meanings, translated examples, collocations
await page.goto(BASE + "#/atlas?w=entretien");
await page.waitForSelector(".sheet .headword");
await settle(page, 500);
const sheetText = await page.locator(".sheet").innerText();
check("entry sheet shows its 推定 level", /推定 (A1|A2|B1|B2)/.test(sheetText));
check("entry sheet shows each meaning and a translated example", /面试/.test(sheetText) && /维护/.test(sheetText) && /entretien d'embauche lundi matin/.test(sheetText) && /求职面试/.test(sheetText));
check("entry sheet shows collocations", /常用搭配/.test(sheetText) && /passer un entretien/.test(sheetText));
await page.screenshot({ path: "output/e2e/entry-sheet.png" });
await page.keyboard.press("Escape");

// 4) Learning session: intro cards, quiz kinds, summary, progress persisted
await page.goto(BASE + "#/");
await page.getByRole("button", { name: /开始今天的旅程/ }).click();
await page.waitForURL(/#\/learn/);
await settle(page, 600);
await page.screenshot({ path: "output/e2e/learn-first-step.png" });
let answered = 0, intros = 0;
const kinds = new Set();
for (let i = 0; i < 300; i++) {
  if (await page.locator(".summary").count()) break;
  // the intro card's verdicts: 不认识 / 认识 / 完全认识
  const introBtn = page.locator(".intro-verdicts button").filter({ hasText: /^认识/ }).first();
  if (await introBtn.count()) {
    intros++;
    await introBtn.click();
    await settle(page, 150);
    continue;
  }
  if (await page.locator(".option:not([disabled])").count()) {
    kinds.add("option");
    answered++;
    await page.locator(".option:not([disabled])").first().click();
  } else if (await page.locator(".spell-field").count()) {
    kinds.add("spell");
    answered++;
    await page.locator(".spell-field").first().fill("zzz");
    await page.keyboard.press("Enter");
  } else { await settle(page, 200); }
  await settle(page, 150);
  const cont = page.getByRole("button", { name: /^(继续|下一题)/ }).first();
  if (await cont.count()) {
    await cont.click();
    await settle(page, 120);
  }
  if (answered > 200) break;
}
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:v2:francais-b2-lexicon") || "null"));
check("learning session runs and saves progress", answered > 0 && stored && Object.keys(stored.cards || {}).length > 0, `answered=${answered} intros=${intros} cards=${Object.keys(stored?.cards || {}).length}`);
check("progress stored under word-atlas:v2:francais-b2-lexicon", stored?.datasetId === "francais-b2-lexicon");

// 5) Practice: typing a French sentence is scored with accents respected
await page.goto(BASE + "#/practice");
{
  // the page is lazy-loaded: wait for its heading instead of a fixed pause (a cold start can take longer)
  const heading = page.getByText("听、读、写、说，分科击破。", { exact: true });
  let detail = "";
  const visible = await heading
    .first()
    .waitFor({ state: "visible", timeout: COLD_BOOT_TIMEOUT_MS })
    .then(() => true)
    .catch((e) => ((detail = String(e?.message ?? e).split("\n")[0]), false));
  check("practice page renders its own heading", visible && (await heading.count()) === 1, detail || `count=${await heading.count()}`);
}
await page.screenshot({ path: "output/e2e/practice.png" });

// 6) Migration: a prototype payload (mots-b2:v1) is carried over on first load
const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
const legacy = {
  progress: {
    version: 1,
    cards: {
      entretien: { due: Date.now() + 86400000 * 3, s: 9, d: 4, el: 2, sd: 6, ls: 0, reps: 4, lapses: 0, st: 2, seen: Date.now() - 86400000 * 30, last: Date.now() - 86400000 },
      pollution: { due: Date.now() - 1000, s: 0.5, d: 6, el: 0, sd: 0, ls: 2, reps: 1, lapses: 1, st: 1, seen: Date.now() - 86400000 * 2 },
    },
    bookmarks: ["entretien"],
    days: {},
    typing: [],
    session: null,
    mistakes: ["pollution"],
  },
  settings: { dailyNew: 12, retention: 0.9, autoplay: true, spell: true, theme: "dark" },
};
await ctx2.addInitScript((payload) => {
  if (!sessionStorage.getItem("legacy-seeded")) {
    localStorage.setItem("mots-b2:v1", payload);
    localStorage.setItem("word-atlas:settings", JSON.stringify({ onboarded: true, splash: false, theme: "dark", sfx: false }));
    sessionStorage.setItem("legacy-seeded", "1");
  }
}, JSON.stringify(legacy));
const p2 = await ctx2.newPage();
await p2.goto(BASE + "#/me");
await p2.locator(".page.me").waitFor({ state: "visible", timeout: COLD_BOOT_TIMEOUT_MS });
await p2.waitForFunction(
  () => {
    const raw = localStorage.getItem("word-atlas:v2:francais-b2-lexicon");
    if (!raw) return false;
    const v2 = JSON.parse(raw);
    return Boolean(v2?.coreMigrated && v2?.datasetId === "francais-b2-lexicon");
  },
  null,
  { timeout: COLD_BOOT_TIMEOUT_MS },
);
const migrated = await p2.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:v2:francais-b2-lexicon") || "null"));
check("legacy prototype cards are migrated to v2 storage", Object.keys(migrated?.cards || {}).length === 2, `cards=${Object.keys(migrated?.cards || {}).length}`);
check("migrated bookmark and mistake are kept", migrated?.bookmarks?.[0] === "entretien" && migrated?.mistakes?.[0] === "pollution");
check("migrated reps survive the v2 validator", migrated?.cards?.entretien?.reps === 4 && migrated?.cards?.entretien?.s === 9);
check("migrated card ids still exist in the atlas with the same lemma", idx.words.some((w) => w[0] === "entretien" && w[1] === "entretien") && idx.words.some((w) => w[0] === "pollution" && w[1] === "pollution"));
await p2.goto(BASE + "#/");
await p2.locator(".page.me").waitFor({ state: "detached", timeout: COLD_BOOT_TIMEOUT_MS });
await p2.locator(".mini-stats").first().waitFor({ state: "visible", timeout: COLD_BOOT_TIMEOUT_MS });
const learnedText = await p2.locator(".mini-stats").first().innerText();
check("Today shows the migrated words as learned", /2/.test(learnedText), learnedText.replace(/\s+/g, " ").slice(0, 80));
await p2.screenshot({ path: "output/e2e/today-migrated.png" });
await ctx2.close();

// 7) Noun articles, the un/une drill and the 变位 section
await page.goto(BASE + "#/atlas?w=maison");
await page.waitForSelector(".sheet .headword");
check("noun sheet shows its indefinite article (une maison)", (await page.locator(".sheet .headword .art").first().textContent()) === "une");
await page.keyboard.press("Escape");
await page.goto(BASE + "#/practice");
await settle(page, 500);
await page.locator(".mode-cards .mode-card", { hasText: /名词性数/ }).click();
await page.getByRole("button", { name: "学习路线" }).click();
await page.getByRole("button", { name: "开始一轮" }).click();
await settle(page, 400);
check("un/une drill starts with two article buttons", (await page.locator(".options-gender .option").count()) === 2);
await page.goto(BASE + "#/conj");
await page.waitForSelector(".conj-stats");
check("变位 section lists the verbs learned in the session above", !/可练动词\s*0/.test(await page.locator(".conj-stats").innerText()));
await page.goto(BASE + "#/atlas?w=etre");
await page.waitForSelector(".sheet .headword");
await page.locator(".conj-entry summary").click();
await page.getByRole("tab", { name: "imparfait" }).click();
check("verb sheet shows conjugation tables (j'étais)", (await page.locator(".conj-entry .conj-table").innerText()).replace(/\s+/g, " ").trim().startsWith("j'étais"));
await page.keyboard.press("Escape");

// 8) 篇章写作 without an AI service: draft kept, saved, checked against the grid by the learner
const LETTER = [
  "Chère Julie,",
  "Merci beaucoup pour ton message et pour ta gentille invitation. Je suis très contente de savoir que tu organises une fête pour ton anniversaire samedi prochain.",
  "Malheureusement, je ne pourrai pas venir le soir parce que je dois travailler jusqu'à vingt heures. Hier, je suis allée voir mon chef et il fait beau, mais il n'a pas voulu changer mon emploi du temps.",
  "En revanche, je peux passer chez toi dans l'après-midi pour t'aider à préparer le repas et à décorer la maison. Je pourrais aussi apporter un gâteau au chocolat, puisque tu l'aimes beaucoup.",
  "Dis-moi si cela te convient et à quelle heure je peux arriver. J'ai hâte de te voir et de rencontrer tes nouveaux amis de l'université.",
  "Je t'embrasse très fort,",
  "Claire",
].join("\n\n");
const STUDIO_READY = [
  { match: /篇章写作/, url: /#\/essay$/, ready: ".essay-ai" },
  { match: /听力理解/, url: /#\/listen$/, ready: ".exam-setup" },
  { match: /应试阅读/, url: /#\/examread$/, ready: ".exam-setup" },
  { match: /口语/, url: /#\/speak$/, ready: ".exam-draw-actions" },
];
const openStudio = async (p, card) => {
  await p.goto(BASE + "#/practice");
  await p.locator(".practice-exam-grid .mode-card").first().waitFor({ state: "visible", timeout: COLD_BOOT_TIMEOUT_MS });
  await p.locator(".practice-exam-grid .mode-card").filter({ hasText: card }).first().click();
  const spec = STUDIO_READY.find((s) => s.match.test(card));
  if (spec) {
    await p.waitForURL(spec.url, { timeout: COLD_BOOT_TIMEOUT_MS });
  } else {
    await p.waitForFunction(() => !/^#\/practice(?:$|\?)/.test(location.hash), null, { timeout: COLD_BOOT_TIMEOUT_MS });
  }
  await p.locator(".practice-exam-grid").waitFor({ state: "detached", timeout: COLD_BOOT_TIMEOUT_MS });
  await p.locator(spec ? spec.ready : ".page .deck-back, .page h1").first().waitFor({ state: "visible", timeout: COLD_BOOT_TIMEOUT_MS });
  await p.locator(".skeleton-page").waitFor({ state: "detached", timeout: COLD_BOOT_TIMEOUT_MS });
};
const progressOf = (p) =>
  p.evaluate(async () => {
    const raw = JSON.parse(localStorage.getItem("word-atlas:v2:francais-b2-lexicon") || "null");
    if (!raw || typeof indexedDB === "undefined") return raw;
    try {
      const heavy = await new Promise((resolve) => {
        const req = indexedDB.open("fb2-vault", 1);
        req.onupgradeneeded = () => resolve(null);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("heavy")) { db.close(); return resolve(null); }
          const r = db.transaction("heavy", "readonly").objectStore("heavy").get("francais-b2-lexicon");
          r.onsuccess = () => { db.close(); resolve(r.result ?? null); };
          r.onerror = () => { db.close(); resolve(null); };
        };
        req.onerror = () => resolve(null);
      });
      if (heavy?.essays && !raw.essays?.length) raw.essays = heavy.essays;
      if (heavy?.texts && !raw.texts?.length) raw.texts = heavy.texts;
    } catch {}
    return raw;
  });

await openStudio(page, "篇章写作");
check("篇章 studio opens on its task list", (await page.getByText("把句子，连成一篇。").count()) === 1);
check("篇章 without AI says marking needs an AI service", (await page.getByText(/还没有设置 AI 接口/).count()) > 0);
const recTitle = (await page.locator(".essay-task.is-rec b").innerText()).trim();
await page.locator(".essay-task.is-rec").click();
await page.locator(".essay-input").fill(LETTER);
await settle(page, 300);
check("篇章 counts the words as you write", /^\d+ 词 · (?:要求|至少)/.test((await page.locator(".essay-count").innerText()).trim()), await page.locator(".essay-count").innerText());
await page.getByRole("button", { name: /返回题目/ }).click();
await settle(page, 300);
check("篇章 keeps the draft and marks the task 有草稿", /有草稿/.test(await page.locator(".essay-task", { hasText: recTitle }).first().innerText()));
await page.locator(".essay-task", { hasText: recTitle }).first().click();
check("篇章 reopens the draft", (await page.locator(".essay-input").inputValue()) === LETTER);
await page.getByRole("button", { name: /保存并自己检查/ }).click();
await settle(page, 400);
check("篇章 without AI shows the five-part grid to check by yourself", (await page.getByText("离线对照官方评分表自评（0–5 分）").count()) === 1 && (await page.locator(".speak-rubric-row").count()) === 5);
const p8 = await progressOf(page);
check("篇章 saves the unmarked essay and clears the draft", p8?.essays?.length === 1 && !p8.essays[0].fb && !(await page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("fb2.essay.draft.")))));

// 9–11) The AI studios with the AI service answered by the test: nothing leaves the machine, every answer is fixed
const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
await ctx3.addInitScript((s) => {
  if (!sessionStorage.getItem("ai-seeded")) {
    localStorage.setItem("word-atlas:settings", s);
    localStorage.setItem("word-atlas:ai:v1", JSON.stringify({ keys: { openai: "e2e-test-key" }, text: { provider: "openai", model: "gpt-5-mini" } }));
    sessionStorage.setItem("ai-seeded", "1");
  }
  // device speech that "finishes" at once and remembers what it read; no speech recognition (typed answers)
  const spoken = [];
  window.__spoken = spoken;
  const synth = {
    speaking: false, pending: false, paused: false, onvoiceschanged: null,
    speak(u) { spoken.push(u.text); setTimeout(() => u.onend?.(new Event("end")), 20); },
    cancel() {}, pause() {}, resume() {}, getVoices: () => [], addEventListener() {}, removeEventListener() {},
  };
  Object.defineProperty(window, "speechSynthesis", { value: synth, configurable: true });
  Object.defineProperty(window, "SpeechRecognition", { value: undefined, configurable: true });
  Object.defineProperty(window, "webkitSpeechRecognition", { value: undefined, configurable: true });
}, SETTINGS);
const p3 = await ctx3.newPage();
p3.on("pageerror", (e) => errors.push(`pageerror (AI studios): ${e.message}`));
p3.on("console", (m) => m.type() === "error" && errors.push(`console (AI studios): ${m.text()}`));

const aiCalls = [];
const sent = (name, k = 0) => aiCalls.filter((c) => c.name === name)[k]?.input;
const marks = (scores, corrections, rewrite) => ({ scores, comment: "整体清楚，时态还要注意。", strengths: ["回应了邀请"], todo: ["注意过去时的配合"], corrections, rewrite });
const ERR = { wrong: "il fait beau", right: "il faisait beau", type: "tense", why: "过去的背景用未完成过去时。", point: "imparfait" };
const SAY = "Je pense que les écrans prennent trop de place dans la vie des enfants. D'abord, ils dorment moins. Ensuite, ils bougent moins. Cependant, les outils numériques peuvent aussi aider à apprendre.";
const longDoc = (n) => `Document ${n}. ` + "Selon une étude récente, de plus en plus de jeunes Français choisissent de travailler à distance, mais beaucoup regrettent le manque de contacts avec leurs collègues. ".repeat(5);
const QS = (doc) => [0, 1, 2].map((a) => ({ doc, q: `Selon le document, la question ${a + 1}…`, options: ["augmente", "diminue", "reste stable"], answer: a, why: "见第一段。", difficulty: a + 1 }));
const PAGE_WORDS = ["pagezorbalune", "pagezorbadeux", "pagezorbatrois"];
const studyBlock = (type, text, more = {}) => ({ type, text, zh: "", wrong: "", right: "", rows: [], ...more });
const STUDY_PAGES = [
  { title: "Le subjonctif (cours)", blocks: [studyBlock("rule", "Après il faut que, on emploie le subjonctif."), studyBlock("example", "Il faut que tu viennes.", { zh: "你必须来。" })], unsure: [] },
  { title: "Le ne explétif", blocks: [studyBlock("rule", "Après avant que et avoir peur que, on peut ajouter un ne explétif."), studyBlock("pair", "", { wrong: "avant qu'il pleut", right: "avant qu'il ne pleuve" })], unsure: [] },
  { title: "Exprimer la concession", blocks: [studyBlock("expression", "quitte à", { zh: "哪怕要" }), studyBlock("expression", "à l'instar de", { zh: "仿照" })], unsure: [] },
];
const studyDrill = (sentence, options) => ({ kind: "c", sentence, zh: "", hint: "", why: "看主句。", options, answers: [], wrong: "", right: "", given: "", tag: "r0" });
const studyGrammar = (title, fr, builtinId, drills) => ({
  title, fr, level: "B2", category: "clause", intro: `${title}：课堂讲义`, motto: "", decide: [], tables: [], pitfalls: [], note: "", traps: [],
  rules: [{ h: `${title} · 规则`, text: "见讲义。", formula: [], examples: [{ fr: "Il faut que tu viennes.", zh: "你必须来。" }] }],
  drills, builtinId,
});
const studyExpr = (fr, zh, ex) => ({ group: "conn", fn: "让步 · 课堂", fr, zh, ex, exZh: "", note: "", alt: [], syn: [], frDef: "" });
const MOCK = {
  essay_marking: (k) => (k === 0 ? marks({ task: 3, coherence: 3, socio: 3, lexique: 3, morpho: 3 }, [ERR], LETTER.replace("il fait beau", "il faisait beau")) : marks({ task: 3, coherence: 3, socio: 3, lexique: 5, morpho: 3 }, [], "")),
  essay_model: () => ({ text: "Chère Julie,\n\nMerci mille fois pour ton invitation…", patterns: [{ fr: "Merci mille fois pour", zh: "非常感谢" }] }),
  essay_task: () => ({ title: "邀请同学参加读书会", situation: "你在学校组织读书会，给同学写邮件。", consigne: "Vous écrivez un courriel pour inviter vos camarades.", doc: "", topic: "", points: ["说明时间地点", "介绍活动", "请对方回复"], plan: [{ zh: "称呼", fr: "Chers amis, …" }, { zh: "说明活动", fr: "Je vous écris pour…" }, { zh: "结尾", fr: "À bientôt, …" }], phrases: [{ fr: "J'espère vous y voir.", zh: "希望在那儿见到你们。" }] }),
  comprehension: (_k, input) =>
    input.form === "short"
      ? { intro: "Vous écoutez trois enregistrements.", title: "Le travail", docs: [1, 2, 3].map((n) => ({ text: longDoc(n), zh: "译文" })), questions: [0, 0, 1, 1, 2, 2].map((d, j) => ({ ...QS(d)[j % 2 === 0 ? 0 : 1], doc: d })) }
      : { intro: "Vous lisez l'opinion de ces trois personnes sur un forum…", title: "Faut-il travailler à distance ?", docs: [{ text: `Léa\n${longDoc(1)}\nMarc\n${longDoc(2)}\nSonia\n${longDoc(3)}`, zh: "译文" }], questions: [0, 1, 2, 0, 1, 2].map((a, j) => ({ doc: 0, q: `Point de vue ${j + 1}`, options: ["Léa", "Marc", "Sonia"], answer: a, why: "见原文。", difficulty: 3 })) },
  comprehension_blind_solver: (_k, input) => ({
    items: (input.questions ?? []).map((q, i) => ({
      index: q.index ?? i,
      answer: q.options?.[0] === "Léa" ? i % 3 : i % 2 === 0 ? 0 : 1,
      ambiguousDistractor: false,
      reason: "见原文。",
    })),
  }),
  debate_question: (k) => ({ question: k === 0 ? "Vous dites que les enfants dorment moins : avez-vous un exemple concret ?" : "Certains diraient que l'école doit utiliser les écrans. Qu'en pensez-vous ?" }),
  speaking_assessment: () => marks({ monologue: 3, interaction: 3, lexique: 3, morpho: 1 }, [{ wrong: "ils bougent moins", right: "ils bougent moins", type: "other", why: "", point: "" }], "Je suis convaincu que…"),
  // 拍照识别: one page per request; each call answers the next page's word list
  page: (k) => ({ kind: "list", text: "", rows: [PAGE_WORDS[k % PAGE_WORDS.length]].map((word) => ({ word, article: "", gender: "", pos: "", translation: "测试释义", translationLang: "zh", note: "", example: "", exampleTranslation: "", unsure: false })), unsureWords: [] }),
  // 导入讲义: one transcript per page (by call order), then grammar points / expressions drawn from each page's text
  study_material_page: (k) => STUDY_PAGES[k % STUDY_PAGES.length],
  grammar_extract: (_k, _input, text) =>
    /subjonctif/i.test(text)
      ? { items: [studyGrammar("虚拟式（Edito 第 3 课讲义）", "le subjonctif", "subjonctif", [studyDrill("Il faut que tu [viennes] demain.", ["viens", "viendras"])])] }
      : /expl[ée]tif/i.test(text)
        ? { items: [studyGrammar("虚词 ne explétif", "le ne explétif", "", [studyDrill("Pars avant qu'il ne [pleuve].", ["pleut", "pleuvra"]), studyDrill("J'ai peur qu'il ne [soit] malade.", ["est", "sera"])])] }
        : { items: [] },
  expr_extract: (_k, _input, text) =>
    /quitte à/.test(text)
      ? { items: [studyExpr("quitte à", "哪怕要", "Je viendrai, [quitte à] rentrer tard."), studyExpr("à l'instar de", "仿照；如同", "[À l'instar de] ses parents, il est devenu médecin.")] }
      : { items: [] },
  grammar_draft: () => {
    const { builtinId: _b, ...point } = studyGrammar("AI 生成的语法点", "la mise en relief", "", [studyDrill("[C'est] lui qui a gagné.", ["Il est", "Ce sont"])]);
    return point;
  },
  grammar_drills: () => ({ drills: [studyDrill("Il faut que nous [partions].", ["partons", "partirons"])] }),
  expr_draft: () => studyExpr("quitte à", "哪怕要", "Je viendrai, [quitte à] rentrer tard."),
  ping: () => ({ ok: true }),
  gemini_models: () => ({ ok: true }),
  models_list: () => ({ ok: true }),
};
/** Which task a Gemini request is (it names no schema): told by the answer's schema, wherever the request carries it. */
const geminiTask = (body) => {
  const g = body.generationConfig ?? {};
  let schema = g.responseJsonSchema ?? g.responseSchema;
  if (!schema) {
    const sys = (body.systemInstruction?.parts ?? []).map((p) => p.text ?? "").join("\n");
    const at = sys.indexOf("following this JSON schema exactly:\n");
    try { schema = JSON.parse(sys.slice(at + "following this JSON schema exactly:\n".length)); } catch {}
  }
  const props = schema?.properties ?? {};
  const scores = props.scores?.properties ?? {};
  const item = props.items?.items?.properties ?? {};
  if ("blocks" in props && "unsure" in props) return "study_material_page";
  if ("builtinId" in item && "drills" in item) return "grammar_extract";
  if ("group" in item && "frDef" in item) return "expr_extract";
  if ("rules" in props && "drills" in props && !("builtinId" in props)) return "grammar_draft";
  if ("drills" in props && Object.keys(props).length === 1) return "grammar_drills";
  if ("group" in props && "frDef" in props) return "expr_draft";
  if ("consigne" in props) return "essay_task";
  if ("patterns" in props) return "essay_model";
  if ("docs" in props) return "comprehension";
  if ("items" in props) return "comprehension_blind_solver";
  if ("monologue" in scores) return "speaking_assessment";
  if ("coherence" in scores) return "essay_marking";
  if ("question" in props) return "debate_question";
  if ("rows" in props && "unsureWords" in props) return "page";
  if ("ok" in props) return "ping";
  return "?";
};
let forceNextStudyPageTruncated = false;
const answerAi = async (route) => {
  const req = route.request();
  if (/\/ping$/.test(req.url())) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: false }) });
  const gemini = /generativelanguage\.googleapis\.com|\/ai-proxy\/gemini\//.test(req.url());
  if (req.method() === "GET" && /\/models(?:\?|$)/.test(req.url())) {
    if (gemini) {
      aiCalls.push({ name: "gemini_models", input: {}, auth: req.headers().authorization, gemini: true, googKey: req.headers()["x-goog-api-key"], url: req.url() });
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          models: [
            { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] },
          ],
        }),
      });
    }
    aiCalls.push({ name: "models_list", input: {}, auth: req.headers().authorization, gemini: false, url: req.url() });
    return route.fulfill({ contentType: "application/json", body: JSON.stringify({ data: [{ id: "gpt-5-mini" }] }) });
  }
  let body = {};
  try { body = JSON.parse(req.postData() || "{}"); } catch {}
  let name, input = {}, rawText = "";
  if (gemini) {
    name = geminiTask(body);
    const lastUser = [...(body.contents ?? [])].reverse().find((c) => c.role === "user");
    rawText = (lastUser?.parts ?? []).filter((p) => typeof p.text === "string").map((p) => p.text).join("");
    try { input = JSON.parse(rawText); } catch {}
  } else {
    name = body.response_format?.json_schema?.name ?? "?";
    const user = body.messages?.[1]?.content;
    rawText = Array.isArray(user) ? user[0].text : user ?? "";
    try { input = JSON.parse(rawText); } catch {}
  }
  const k = aiCalls.filter((c) => c.name === name).length;
  const images = gemini ? (body.contents ?? []).flatMap((c) => c.parts ?? []).filter((p) => p.inlineData).map((p) => p.inlineData.data) : [];
  aiCalls.push({ name, input, rawText, auth: req.headers().authorization, gemini, googKey: req.headers()["x-goog-api-key"], url: req.url(), images });
  if (name === "study_material_page" && forceNextStudyPageTruncated) {
    forceNextStudyPageTruncated = false;
    const trunc = { candidates: [{ content: { role: "model", parts: [{ text: '{"title":"Lecon' }] }, finishReason: "MAX_TOKENS" }] };
    return route.fulfill({ contentType: "text/event-stream", body: `data: ${JSON.stringify(trunc)}\r\n\r\n` });
  }
  const make0 = MOCK[name];
  const make = make0 && ((kk, ii) => make0(kk, ii, rawText));
  if (!make) return route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: { message: `no mock for ${name}` } }) });
  await new Promise((r) => setTimeout(r, 150));
  if (!gemini) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ choices: [{ message: { content: JSON.stringify(make(k, input)) }, finish_reason: "stop" }] }) });
  // Gemini's native answer: streamed over SSE in two pieces, or one GenerateContentResponse
  const text = JSON.stringify(make(k, input));
  const cut = Math.floor(text.length / 2);
  const chunk = (t, done) => ({ candidates: [{ content: { role: "model", parts: [{ text: t }] }, ...(done ? { finishReason: "STOP" } : {}) }], usageMetadata: { promptTokenCount: 40, candidatesTokenCount: done ? 80 : 30, thoughtsTokenCount: 12 } });
  if (/:streamGenerateContent/.test(req.url()))
    return route.fulfill({ contentType: "text/event-stream", body: [chunk(text.slice(0, cut), false), chunk(text.slice(cut), true)].map((c) => `data: ${JSON.stringify(c)}\r\n\r\n`).join("") });
  return route.fulfill({ contentType: "application/json", body: JSON.stringify(chunk(text, true)) });
};
// the local forwarder is refused (404 on its ping), so requests go to the service itself, where the test answers
await ctx3.route(/\/ai-proxy\//, answerAi);
for (const host of ["https://api.openai.com/**", "https://api.deepseek.com/**", "https://api.anthropic.com/**", "https://openrouter.ai/**", "https://generativelanguage.googleapis.com/**"]) await ctx3.route(host, answerAi);

// 9) 篇章写作 with AI: marked on the grid, a correction kept in the 错句本, a second draft compared, a model text, a new task
await openStudio(p3, "篇章写作");
const aiTitle = (await p3.locator(".essay-task.is-rec b").innerText()).trim();
await p3.locator(".essay-task.is-rec").click();
await p3.locator(".essay-input").fill(LETTER);
await p3.getByRole("button", { name: /交给 AI 批改/ }).click();
await p3.waitForSelector(".essay-total", { timeout: 10000 }).catch(() => {});
check(
  "篇章 sends the essay with its task for marking",
  sent("essay_marking")?.learnerText === LETTER &&
    !!sent("essay_marking")?.instruction &&
    Array.isArray(sent("essay_marking")?.grammarPoints) &&
    sent("essay_marking").grammarPoints.some((p) => p.id === "imparfait") &&
    aiCalls[0]?.auth === "Bearer e2e-test-key",
);
check("篇章 shows the grid score (5 × 3 = 15/25)", (await p3.locator(".essay-total").first().innerText()).replace(/\s+/g, "") === "15/25");
check("篇章 shows the corrected version", (await p3.getByText("改好的版本").count()) === 1);
await p3.locator("summary", { hasText: "逐处修改" }).first().click();
const essayPointWait = await captureWaitError(
  p3.locator(".essay-point").first().waitFor({ state: "visible", timeout: 10000 }),
);
const keepNoteBtn = p3.getByRole("button", { name: /存进错句本/ }).first();
await keepNoteBtn.waitFor({ state: "visible", timeout: 10000 });
await keepNoteBtn.click();
const keepNoteBtnWait = await captureWaitError(
  p3.getByRole("button", { name: /已存进错句本/ }).first().waitFor({ state: "visible", timeout: 10000 }),
);
const keepNoteStoreWait = await captureWaitError(
  p3.waitForFunction(
    () => (JSON.parse(localStorage.getItem("word-atlas:v2:francais-b2-lexicon") || "{}").essayNotes?.length ?? 0) === 1,
    null,
    { timeout: 10000 },
  ),
);
const keepNoteCheck = evaluateWaitCheck(
  (await progressOf(p3))?.essayNotes?.length === 1 && (await p3.getByRole("button", { name: /已存进错句本/ }).count()) === 1,
  [essayPointWait, keepNoteBtnWait, keepNoteStoreWait],
);
check("篇章 keeps a correction in the 错句本", keepNoteCheck.ok, keepNoteCheck.detail);
await p3.getByRole("button", { name: /照批改改一稿/ }).click();
const second = (await p3.locator(".essay-input").inputValue()).replace("il fait beau", "il faisait beau");
await p3.locator(".essay-input").fill(second);
await p3.getByRole("button", { name: /交第二稿/ }).click();
await p3.waitForSelector(".essay-gain", { timeout: 10000 }).catch(() => {});
check("篇章 marks the second draft and shows the gain (15 → 17, +2)", /15\s*17\s*\/25\s*\+2/.test((await p3.locator(".essay-gain").innerText().catch(() => "")).replace(/\n/g, " ")));
check("篇章 counts the first draft's error as fixed", /改掉了 1 处/.test(await p3.locator(".essay-rev").innerText().catch(() => "")));
await p3.getByRole("button", { name: /看范文/ }).click();
await p3.waitForSelector(".essay-model", { timeout: 10000 }).catch(() => {});
check("篇章 shows a model text with patterns to reuse", /Merci mille fois pour/.test(await p3.locator(".essay-model").innerText().catch(() => "")) && sent("essay_model")?.learnerText === second);
await p3.getByRole("button", { name: /返回题目/ }).click();
const historyWait = await captureWaitError(
  p3.locator(".essay-history").waitFor({ state: "visible", timeout: 10000 }),
);
const historyText = historyWait.ok ? await p3.locator(".essay-history").innerText() : "";
const historyCheck = evaluateWaitCheck(
  /15\/25 → 二稿 17\/25/.test(historyText) && /错句本（1）/.test(await p3.locator("main").innerText()),
  [historyWait],
);
check("篇章 history lists both drafts' scores", historyCheck.ok, historyCheck.detail);
await p3.getByRole("button", { name: /出题并开始写/ }).click();
const newTaskTitleWait = await captureWaitError(p3.waitForSelector(".essay-title", { timeout: 10000 }));
const newTaskStoreWait = await captureWaitError(
  p3.waitForFunction(
    () => (JSON.parse(localStorage.getItem("word-atlas:v2:francais-b2-lexicon") || "{}").essayTasks?.length ?? 0) === 1,
    null,
    { timeout: 10000 },
  ),
);
const newTitle = await p3.locator(".essay-title").innerText().catch(() => "");
const keptTasks = (await progressOf(p3))?.essayTasks?.length;
const newTaskCheck = evaluateWaitCheck(
  newTitle === "邀请同学参加读书会" && keptTasks === 1,
  [newTaskTitleWait, newTaskStoreWait],
  `title=${newTitle} kept=${keptTasks} calls=${aiCalls.map((c) => c.name).join(",")}`,
);
check("篇章 opens a new AI task and keeps it", newTaskCheck.ok, newTaskCheck.detail);
check("篇章 asks for the new task away from the written titles", Array.isArray(sent("essay_task")?.avoid) && !!aiTitle);

// 10) 听力理解: three short recordings, read aloud at the exam's rhythm, answered and scored
await openStudio(p3, "听力理解");
await p3.getByRole("button", { name: /三段短录音/ }).click();
await p3.getByRole("button", { name: /出一个练习/ }).click();
await p3.waitForSelector(".exam-exercise", { timeout: 10000 }).catch(() => {});
check("听力 asks for a short-recordings exercise", sent("comprehension")?.kind === "listen" && sent("comprehension")?.form === "short" && sent("comprehension")?.questions === 6);
check("听力 hides the documents before they are heard", (await p3.locator(".exam-doc").count()) === 0 && (await p3.locator(".exam-option").count()) === 18);
await p3.getByRole("button", { name: /开始这个练习/ }).click();
for (let i = 0; i < 120 && !(await p3.getByText("这个练习的录音已经放完").count()); i++) {
  const skipBtn = p3.getByRole("button", { name: /跳过等待/ });
  if (await skipBtn.count()) await skipBtn.click().catch(() => {});
  await settle(p3, 150);
}
const spoken = await p3.evaluate(() => window.__spoken ?? []);
check("听力 reads all three recordings aloud, once each", (await p3.getByText("这个练习的录音已经放完").count()) === 1 && [1, 2, 3].every((n) => spoken.filter((t) => t.includes(`Document ${n}.`)).length === 1), `spoken pieces=${spoken.length}`);
const lq = p3.locator(".exam-questions > li");
for (let j = 0; j < (await lq.count()); j++) await lq.nth(j).locator(".exam-option").nth(j % 2 === 0 ? 0 : 1).click();
await p3.getByRole("button", { name: /交卷/ }).click();
await settle(p3, 300);
check("听力 scores every right answer (7/7)", (await p3.locator(".essay-total").innerText()).replace(/\s+/g, "") === "7/7" && (await p3.locator(".exam-option.is-wrong").count()) === 0);
check("听力 shows the transcripts after the answers", (await p3.locator(".exam-doc").count()) === 3);
check("听力 logs the score", (await progressOf(p3))?.examLog?.some((r) => r.part === "listen" && r.score === 7 && r.total === 7));

// 应试阅读 (same studio, reading form): 三人观点, every answer wrong
await openStudio(p3, "应试阅读");
await p3.getByRole("button", { name: /三人观点/ }).click();
await p3.getByRole("button", { name: "不限时" }).click();
await p3.getByRole("button", { name: /出一个练习/ }).click();
await p3.waitForSelector(".exam-exercise", { timeout: 10000 }).catch(() => {});
check("阅读 shows the text at once and the three names as options", (await p3.locator(".exam-doc").count()) === 1 && (await p3.locator(".exam-questions > li").first().locator(".exam-option").allInnerTexts()).join(" ").includes("Marc"));
const rq = p3.locator(".exam-questions > li");
for (let j = 0; j < (await rq.count()); j++) await rq.nth(j).locator(".exam-option").nth(((j % 3) + 1) % 3).click();
await p3.getByRole("button", { name: /交卷/ }).click();
await settle(p3, 300);
check("阅读 scores every wrong answer (0/7) and marks them", (await p3.locator(".essay-total").innerText()).replace(/\s+/g, "") === "0/7" && (await p3.locator(".exam-option.is-wrong").count()) === 6);

// 11) 口语: draw, prepare, talk (typed), debate with the AI examiner, marked on four criteria plus self-rated pronunciation
await openStudio(p3, "PO 口语独白与辩论");
await p3.getByRole("button", { name: /抽内置题库|抽两个题/ }).click();
check("口语 draws two subjects", (await p3.locator(".exam-draw .essay-task").count()) === 2);
await p3.locator(".exam-draw .essay-task").first().click();
check("口语 starts the 30-minute preparation", /准备 (30:00|29:5\d)/.test(await p3.locator(".exam-top").innerText()));
await p3.getByRole("button", { name: /准备好了/ }).click();
await p3.getByRole("button", { name: /说完了/ }).click();
await p3.getByLabel("你说的内容").fill(SAY);
await p3.getByRole("button", { name: /进入辩论/ }).click();
await p3.waitForSelector(".exam-live .exam-q", { timeout: 10000 }).catch(() => {});
const q1 = await p3.locator(".exam-live .exam-q").innerText().catch(() => "");
check("口语 examiner asks about the talk and reads the question aloud", /dorment moins/.test(q1) && sent("debate_question")?.talk === SAY && (await p3.evaluate(() => window.__spoken)).includes(q1));
await p3.getByLabel("你的回答").fill("Oui, mon petit frère joue sur sa tablette tard le soir.");
await p3.getByRole("button", { name: /下一个问题/ }).click();
await p3.waitForFunction(() => /Certains diraient/.test(document.querySelector(".exam-live .exam-q")?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
check("口语 second question carries the first exchange", sent("debate_question", 1)?.exchanges?.[0]?.candidate?.includes("petit frère") && (await p3.locator(".exam-debate li").count()) === 1);
await p3.getByLabel("你的回答").fill("Je pense que l'école peut les utiliser, mais avec des limites.");
await p3.getByRole("button", { name: /结束辩论，批改/ }).click();
await p3.waitForSelector(".essay-total", { timeout: 10000 }).catch(() => {});
check(
  "口语 sends the talk and both answers for marking",
  sent("speaking_assessment")?.talk === SAY &&
    sent("speaking_assessment")?.debate?.length === 2 &&
    Array.isArray(sent("speaking_assessment")?.grammarPoints) &&
    sent("speaking_assessment").grammarPoints.some((p) => p.id === "imparfait"),
);
// Short typed monologue (<80w) + 2-turn debate (<3 turns) triggers real calibration caps (0+1+1+1 = 3/20, +3 pron = 6/25)
check("口语 calibrates and shows the four AI criteria (0+1+1+1 = 3/20)", (await p3.locator(".essay-total").innerText().catch(() => "")).replace(/\s+/g, "") === "3/20");
await p3.locator(".essay-box .segmented button", { hasText: /^3 ·/ }).click();
check("口语 adds the self-rated pronunciation (6/25)", (await p3.locator(".essay-total").innerText()).replace(/\s+/g, "") === "6/25");
const speakLogWait = await captureWaitError(
  p3.waitForFunction(
    () =>
      (JSON.parse(localStorage.getItem("word-atlas:v2:francais-b2-lexicon") || "{}").examLog ?? []).some(
        (r) => r.part === "speak" && r.score === 6 && r.total === 25 && r.typed === true,
      ),
    null,
    { timeout: 10000 },
  ),
);
const speakLogCheck = evaluateWaitCheck(
  Boolean((await progressOf(p3))?.examLog?.some((r) => r.part === "speak" && r.score === 6 && r.total === 25 && r.typed === true)),
  [speakLogWait],
);
check("口语 updates examLog score out of 25 with typed marker", speakLogCheck.ok, speakLogCheck.detail);
await p3.screenshot({ path: "output/e2e/speaking-result.png", fullPage: true });

// 12) Google Gemini native protocol: configured via 我的 → AI 接口 1-step wizard, then used in 篇章写作 (x-goog-api-key, never in URL)
await p3.goto(BASE + "#/me", { waitUntil: "networkidle" });
await p3.getByRole("button", { name: /设置 AI 接口/ }).click();
await p3.getByRole("button", { name: /Google Gemini/ }).click();
await p3.getByLabel("Google Gemini API Key").fill("AIzaSy-e2e-key");
const usageBefore = await p3.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:ai-usage:v1") || '{"promptTokens":0,"completionTokens":0}'));
await p3.getByRole("button", { name: /保存并自动配齐/ }).click();
await p3.waitForFunction(() => /连接成功/.test(document.querySelector('[role="status"]')?.textContent ?? ""), null, { timeout: 10000 }).catch(() => {});
check(
  "Gemini: 1-step wizard probes and saves Gemini without leaking the key in any URL",
  await p3.evaluate(() => {
    const ai = JSON.parse(localStorage.getItem("word-atlas:ai:v1") || "{}");
    return ai.keys?.gemini === "AIzaSy-e2e-key" && ai.text?.provider === "gemini" && ai.vision?.provider === "gemini";
  }),
);
const beforeGemini = aiCalls.length;
await openStudio(p3, "篇章写作");
await p3.getByRole("button", { name: /出题并开始写/ }).click();
await p3.waitForSelector(".essay-title", { timeout: 10000 }).catch(() => {});
await settle(p3, 400);
const gCall = aiCalls.slice(beforeGemini).find((c) => c.gemini && c.name === "essay_task");
check(
  "Gemini: the new task is asked of Gemini natively with x-goog-api-key, the key never in the URL",
  gCall?.name === "essay_task" && gCall.googKey === "AIzaSy-e2e-key" && !gCall.auth && /\/v1beta\/models\/gemini-2\.5-flash:streamGenerateContent\?alt=sse$/.test(gCall.url) && !/AIza|key=/.test(gCall.url),
  `${gCall?.name} ${gCall?.url}`,
);
check("Gemini: the streamed answer is shown as the new task", (await p3.locator(".essay-title").innerText().catch(() => "")) === "邀请同学参加读书会" && Array.isArray(gCall?.input?.avoid));
check("Gemini: usage is counted once per call (2 calls × [prompt 40, output 80 + thoughts 12] = +80 / +184)", await p3.evaluate((prev) => {
  const u = JSON.parse(localStorage.getItem("word-atlas:ai-usage:v1") || "{}");
  return u.promptTokens - (prev.promptTokens || 0) === 80 && u.completionTokens - (prev.completionTokens || 0) === 184;
}, usageBefore));

// 13) 拍照识别 with Gemini: 3 photos are read one per request (never one bundled multi-photo request) and merged
/** A solid-colour PNG of the given size (distinct photos for the upload). */
const png = (w, h, [r, g, b]) => {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.concat(Array.from({ length: h }, () => Buffer.from([0, ...Array.from({ length: w }, () => [r, g, b]).flat()])));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
};
await p3.goto(BASE + "#/decks", { waitUntil: "networkidle" });
await p3.getByLabel("新卡组名称").fill("三页照片");
await p3.getByRole("button", { name: /新建/ }).click();
await settle(p3, 500);
await p3.getByRole("button", { name: /导入词（文字 · 拍照 · 文件）/ }).click();
await p3.getByRole("tab", { name: /拍照识别/ }).click();
await p3.locator('.extract input[type="file"][multiple]').setInputFiles(
  [[200, 40, 40], [40, 200, 40], [40, 40, 200]].map((rgb, i) => ({ name: `page${i + 1}.png`, mimeType: "image/png", buffer: png(16 + i * 8, 12 + i * 4, rgb) })),
);
await p3.waitForFunction(() => document.querySelectorAll(".extract-photos figure").length === 3, null, { timeout: 10000 }).catch(() => {});
const beforePages = aiCalls.length;
await p3.getByRole("button", { name: /找出生词/ }).click();
await p3.waitForSelector(".extract-item", { timeout: 15000 }).catch(() => {});
await settle(p3, 400);
const pageCalls = aiCalls.slice(beforePages).filter((c) => c.name === "page");
check(
  "拍照识别 (Gemini): 3 photos go as 3 separate one-photo Gemini requests",
  pageCalls.length === 3 && pageCalls.every((c) => c.gemini && c.images.length === 1 && c.googKey === "AIzaSy-e2e-key") && new Set(pageCalls.map((c) => c.images[0])).size === 3,
  `calls=${pageCalls.length} images=${pageCalls.map((c) => c.images.length).join(",")}`,
);
const extractText = await p3.locator(".extract").evaluate((el) => el.textContent ?? "").catch(() => "");
check("拍照识别 (Gemini): the candidates of all three pages are merged into one list", PAGE_WORDS.every((w) => extractText.includes(w)) && /3 张图片/.test(extractText), extractText.slice(0, 120));
await p3.screenshot({ path: "output/e2e/extract-three-photos.png", fullPage: true });

// 14) 语法集 + 导入讲义: two sets made and reordered, three handout photos read one per Gemini request, the built-in
//     point found on page 1 gets 课堂补充, page 2 becomes a custom point, page 3 gives expressions; then practice
const gram = (p) => progressOf(p);
await p3.goto(BASE + "#/grammar", { waitUntil: "networkidle" });
await p3.getByRole("button", { name: "语法集", exact: true }).click();
for (const name of ["Edito B2 第 3 课", "Edito B2 第 4 课"]) {
  await p3.getByLabel("新语法集名称").fill(name);
  await p3.getByRole("button", { name: "新建", exact: true }).click();
  await settle(p3, 250);
}
await p3.getByRole("button", { name: "下移「Edito B2 第 3 课」" }).click();
await settle(p3, 300);
const deckNames = await p3.locator(".gram-deck-card .deck-name").allInnerTexts();
check("语法集: two sets are made and reordered (第 4 课 first)", JSON.stringify(deckNames) === JSON.stringify(["Edito B2 第 4 课", "Edito B2 第 3 课"]), deckNames.join(" | "));
await p3.locator(".gram-deck-card", { hasText: "Edito B2 第 3 课" }).click();
await p3.waitForURL(/#\/grammar\?d=gd-/);
const deckId = new URL(p3.url()).hash.match(/d=(gd-[a-z0-9]+)/)?.[1];
await p3.getByRole("button", { name: /导入本课语法（文字 · 拍照 · 文件 · AI）/ }).click();
await p3.locator(".capture").first().waitFor({ timeout: 10000 });
await p3.getByRole("checkbox", { name: /表达句型/ }).check();
await p3.locator('.capture input[type="file"][multiple]').setInputFiles(
  [[220, 60, 60], [60, 220, 60], [60, 60, 220]].map((rgb, i) => ({ name: `lecon${i + 1}.png`, mimeType: "image/png", buffer: png(20 + i * 6, 14 + i * 4, rgb) })),
);
await p3.waitForFunction(() => document.querySelectorAll(".capture .extract-photos figure").length === 3, null, { timeout: 10000 }).catch(() => {});
const beforeStudy = aiCalls.length;
await p3.getByRole("button", { name: /识别 3 张讲义/ }).click();
await p3.waitForSelector(".capture-item", { timeout: 20000 }).catch(() => {});
await settle(p3, 400);
const studyCalls = aiCalls.slice(beforeStudy);
const pageReads = studyCalls.filter((c) => c.name === "study_material_page");
check(
  "导入讲义 (Gemini): 3 photos are read as 3 one-photo Gemini requests, once each, for grammar and expressions together",
  pageReads.length === 3 && pageReads.every((c) => c.gemini && c.images.length === 1 && c.googKey === "AIzaSy-e2e-key") && new Set(pageReads.map((c) => c.images[0])).size === 3,
  `reads=${pageReads.length} images=${pageReads.map((c) => c.images.length).join(",")}`,
);
check(
  "导入讲义: grammar and expressions are drawn from each page's transcript (3 + 3 text requests, no re-read)",
  studyCalls.filter((c) => c.name === "grammar_extract").length === 3 && studyCalls.filter((c) => c.name === "expr_extract").length === 3,
  studyCalls.map((c) => c.name).join(","),
);
const overlayChoice = await p3.getByLabel("虚拟式（Edito 第 3 课讲义） 怎么加入").inputValue().catch(() => "");
check("导入讲义: the handout's 虚拟式 is recognised as the built-in point and added to it by default", overlayChoice === "overlay");
await p3.getByRole("button", { name: "加入「Edito B2 第 3 课」" }).click();
await settle(p3, 600);
const g14 = await gram(p3);
const ugId = Object.keys(g14?.customGrammar ?? {})[0];
const deck14 = g14?.grammarDecks?.find((d) => d.id === deckId);
check(
  "导入讲义: 课堂补充 on 虚拟式 (notes + drill), a new custom point, both in the set, and two custom expressions",
  (g14?.grammarOverlays?.subjonctif?.drills?.length ?? 0) === 1 &&
    (g14?.grammarOverlays?.subjonctif?.notes?.length ?? 0) >= 1 &&
    /^ug-/.test(ugId ?? "") &&
    g14.customGrammar[ugId].drills.length === 2 &&
    deck14?.points.includes("subjonctif") &&
    deck14?.points.includes(ugId) &&
    Object.values(g14?.customExpr ?? {}).map((e) => e.fr).sort().join("|") === "quitte à|à l'instar de",
  `overlay=${JSON.stringify(g14?.grammarOverlays?.subjonctif ? Object.keys(g14.grammarOverlays.subjonctif) : null)} ug=${ugId} deck=${deck14?.points?.join(",")} expr=${Object.keys(g14?.customExpr ?? {}).length}`,
);
check("语法集: the set lists the imported points", (await p3.locator(".gram-deck-point").count()) === 2 && /虚词 ne explétif/.test(await p3.locator(".gram-deck-points").innerText()));
await p3.screenshot({ path: "output/e2e/grammar-deck-import.png", fullPage: true });

// the custom point, opened from its set: back button to the set, then a whole round
await p3.locator(".gram-deck-point a", { hasText: "虚词 ne explétif" }).click();
await p3.waitForURL(/#\/grammar\?p=ug-[a-z0-9]+&d=gd-/);
await p3.waitForSelector(".gram-point-head", { timeout: 10000 }).catch(() => {});
const backCount = await p3.getByRole("button", { name: "返回「Edito B2 第 3 课」" }).count();
const badgeCount = await p3.locator(".gram-point-head .gram-card-top .chip-mine", { hasText: "自建" }).count();
check("自建语法点: opened from the set, its page offers 返回「Edito B2 第 3 课」 and the 自建 badge", backCount === 1 && badgeCount === 1, `back=${backCount} badge=${badgeCount}`);
await p3.locator(".gram-read-end .btn-primary").click();
for (let i = 0; i < 20 && !(await p3.locator(".gram-summary").count()); i++) {
  const opt = p3.locator(".options .option:not([disabled])").first();
  if (await opt.count()) await opt.click();
  await settle(p3, 150);
  const cont = p3.getByRole("button", { name: /^继续/ }).first();
  if (await cont.count()) await cont.click();
  await settle(p3, 150);
}
await settle(p3, 400);
const g15 = await gram(p3);
check("自建语法点: a round runs to its summary and schedules the custom point", (await p3.locator(".gram-summary").count()) === 1 && !!g15?.gram?.[ugId] && /虚词 ne explétif/.test(await p3.locator(".gram-result").innerText().catch(() => "")));

// the built-in point shows the 课堂补充 in its own section
await p3.goto(BASE + `#/grammar?p=subjonctif&d=${deckId}`, { waitUntil: "networkidle" });
await p3.waitForSelector("#gram-sec-overlay", { timeout: 10000 }).catch(() => {});
check("内置点: 我的课堂补充 section and TOC entry on 虚拟式现在时", (await p3.locator("#gram-sec-overlay").count()) === 1 && (await p3.locator(".gram-toc-card button", { hasText: "我的课堂补充" }).count()) === 1);

// #/expr: the imported expressions are listed and come first in a new round
await p3.goto(BASE + "#/expr", { waitUntil: "networkidle" });
await p3.getByRole("button", { name: /我添加的表达 · 2/ }).click();
check("#/expr: the two custom expressions are listed with 自建 badges", (await p3.locator(".expr-own-list li").count()) === 2 && /quitte à/.test(await p3.locator(".expr-own-list").innerText()));
await p3.getByRole("button", { name: /学新表达|开始复习/ }).click();
await p3.waitForSelector(".writing-stage", { timeout: 10000 }).catch(() => {});
const cue = await p3.locator(".expr-sentence").first().innerText().catch(() => "");
const answer = /rentrer tard/.test(cue) ? "quitte à" : /ses parents/.test(cue) ? "À l'instar de" : "";
await p3.getByLabel("空里的法语表达").fill(answer || "zzz");
await p3.keyboard.press("Enter");
await settle(p3, 300);
const verdict = await p3.locator(".writing-verdict").innerText().catch(() => "");
await p3.getByRole("button", { name: /下一题|看结果/ }).click();
await settle(p3, 400);
const g16 = await gram(p3);
check("#/expr: a new round starts with a custom expression, checks it and schedules it", !!answer && /写对了/.test(verdict) && Object.keys(g16?.expr ?? {}).some((id) => /^conn-u-/.test(id)), `cue=${cue} verdict=${verdict}`);
await p3.screenshot({ path: "output/e2e/expr-custom-round.png", fullPage: true });

// 15) EXIF-6 camera photo (empty MIME) + automatic half-page split recovery in real Chromium
const exif6CameraJpeg = Buffer.from(
  await p3.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 500; // raw sensor landscape 500×360; EXIF 6 = 90° CW -> upright portrait 360×500
    c.height = 360;
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#f4efe6";
    ctx.fillRect(0, 0, 500, 360);
    ctx.fillStyle = "#1c1917";
    ctx.fillRect(20, 20, 120, 40);
    const blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
    const raw = new Uint8Array(await blob.arrayBuffer());
    const app1 = new Uint8Array(36);
    const av = new DataView(app1.buffer);
    app1[0] = 0xff;
    app1[1] = 0xe1;
    av.setUint16(2, 34, false);
    app1.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00], 4);
    av.setUint16(10, 0x4949, false);
    av.setUint16(12, 0x002a, true);
    av.setUint32(14, 8, true);
    av.setUint16(18, 1, true);
    av.setUint16(20, 0x0112, true);
    av.setUint16(22, 3, true);
    av.setUint32(24, 1, true);
    av.setUint16(28, 6, true); // Orientation = 6 (90° CW)
    const out = new Uint8Array(2 + app1.length + (raw.length - 2));
    out[0] = 0xff;
    out[1] = 0xd8;
    out.set(app1, 2);
    out.set(raw.subarray(2), 2 + app1.length);
    return Array.from(out);
  }),
);
const readB64JpegSof = (b64) => {
  const bytes = Buffer.from(b64, "base64");
  let p = 2;
  while (p + 8 < bytes.length && bytes[p] === 0xff) {
    const m = bytes[p + 1];
    p += 2;
    if (m === 0xff) { p--; continue; }
    if (m === 0xd9 || m === 0xda) break;
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) continue;
    const len = bytes.readUInt16BE(p);
    if (m === 0xc0 || m === 0xc1 || m === 0xc2) return { h: bytes.readUInt16BE(p + 3), w: bytes.readUInt16BE(p + 5) };
    p += len;
  }
  return null;
};
const p4 = await ctx3.newPage();
await p4.addInitScript(() => {
  localStorage.setItem(
    "word-atlas:ai:v1",
    JSON.stringify({
      keys: { gemini: "AIzaSy-e2e-key" },
      text: { provider: "gemini", model: "gemini-2.5-flash" },
      vision: { provider: "gemini", model: "gemini-2.5-flash" },
    }),
  );
});
p4.on("pageerror", (e) => errors.push(String(e)));
await p4.goto(BASE + "#/grammar", { waitUntil: "networkidle" });
await settle(p4, 400);
await p4.getByRole("button", { name: /导入讲义/ }).click();
await p4.locator(".capture").first().waitFor({ timeout: 10000 });
await p4.locator('.capture input[type="file"][multiple]').setInputFiles([
  { name: "IMG_20261130_140851.jpg", mimeType: "", buffer: exif6CameraJpeg },
]);
await p4.waitForFunction(() => document.querySelectorAll(".capture .extract-photos figure").length === 1, null, { timeout: 10000 }).catch(() => {});
const beforeExifSplit = aiCalls.length;
forceNextStudyPageTruncated = true;
await p4.getByRole("button", { name: /识别 1 张讲义/ }).click();
await p4.waitForSelector(".capture-item", { timeout: 20000 }).catch(() => {});
await settle(p4, 400);
await p4.close();
const exifReads = aiCalls.slice(beforeExifSplit).filter((c) => c.name === "study_material_page");
const dims = exifReads.map((c) => readB64JpegSof(c.images[0] || ""));
check(
  "拍照识别 (EXIF-6 + 截断分片): 500×360 EXIF-6 camera JPEG with empty MIME rotates once to 360×500 portrait and splits into 360×280 halves on truncation",
  exifReads.length === 3 &&
    dims[0]?.w === 360 &&
    dims[0]?.h === 500 &&
    dims[1]?.w === 360 &&
    dims[1]?.h === 280 &&
    dims[2]?.w === 360 &&
    dims[2]?.h === 280 &&
    /upper half/.test(exifReads[1]?.rawText || "") &&
    /lower half/.test(exifReads[2]?.rawText || ""),
  `calls=${exifReads.length} dims=${JSON.stringify(dims)}`,
);

check("AI studios never reached a real AI service", aiCalls.length > 0 && aiCalls.every((c) => MOCK[c.name]), aiCalls.map((c) => c.name).join(","));
await ctx3.close();

// 16) 交际: the sixth pillar — scenarios, search, an own phrase found under 我添加的, a phrase put in the deck 交际表达
const ctxComm = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN" });
await ctxComm.addInitScript((s) => {
  if (!sessionStorage.getItem("seeded")) {
    localStorage.setItem("word-atlas:settings", s);
    sessionStorage.setItem("seeded", "1");
  }
}, SETTINGS);
const pc = await ctxComm.newPage();
pc.on("pageerror", (e) => errors.push(`communication: ${e.message}`));
await pc.goto(BASE + "#/", { waitUntil: "networkidle" });
await pc.locator(".sidebar a", { hasText: "交际" }).first().click();
await pc.waitForSelector(".comm-home", { timeout: 10000 }).catch(() => {});
const commLede = await pc.locator(".comm-head .lede").innerText().catch(() => "");
check("交际: the 交际 pillar opens the overview with 14 scenarios, 42 topics and all 336 phrases", /14 个生活情景 · 42 个交际主题 · 336 条/.test(commLede) && /#\/communication$/.test(pc.url()), commLede.slice(0, 60));
const commCardCounts = await pc.locator(".comm-group.is-open .comm-topic-card .comm-topic-foot").allInnerTexts();
check("交际: every built-in topic card holds exactly 8 phrases", commCardCounts.length === 3 && commCardCounts.every((t) => /共 8 条表达/.test(t)), JSON.stringify(commCardCounts));
await pc.locator(".comm-scenario-bar a", { hasText: "餐厅点餐" }).click();
await pc.waitForURL(/#\/communication\?s=restaurant/);
await settle(pc, 300);
check("交际: a scenario chip shows its banner and its three topics", (await pc.locator(".comm-banner").count()) === 1 && (await pc.locator(".comm-scenario .comm-topic-card").count()) === 3);
await pc.goto(BASE + "#/communication", { waitUntil: "networkidle" });
await pc.getByLabel("搜索交际内容").fill("deja quelque");
await settle(pc, 300);
check("交际: searching without accents finds « déjà » in the quick-look list", /j'ai déjà quelque chose de prévu/.test(await pc.locator(".comm-hits").innerText().catch(() => "")));
await pc.getByLabel("搜索交际内容").fill("");
await pc.getByRole("button", { name: /添加表达/ }).first().click();
await pc.waitForSelector(".comm-form", { timeout: 10000 });
await pc.getByLabel("情景", { exact: true }).selectOption("restaurant");
await pc.getByLabel("主题", { exact: true }).selectOption("commander-repas");
await pc.getByLabel("法语表达").fill("Vous avez des plats sans gluten ?");
await pc.getByLabel("中文意思").fill("有无麸质的菜吗？");
await pc.locator(".comm-form").getByRole("button", { name: "添加", exact: true }).click();
await settle(pc, 500);
await pc.getByRole("button", { name: /我添加的/ }).click();
await settle(pc, 300);
const mineHits = await pc.locator(".comm-hits").innerText().catch(() => "");
check("交际: an own phrase is added to a built-in topic and listed under 我添加的", /sans gluten/.test(mineHits) && (await pc.locator(".comm-catalog .comm-topic-card").count()) === 1, mineHits.slice(0, 80));
await pc.goto(BASE + "#/communication?t=saluer-aborder", { waitUntil: "networkidle" });
await pc.getByRole("button", { name: "把「Bonjour, Madame.」加入卡组" }).click();
await settle(pc, 1600);
const pComm = await progressOf(pc);
const commDeck = pComm?.decks?.find((d) => d.id === "d-commexpr");
check(
  "交际: 加入卡组 makes the deck 交际表达 and links the phrase, saved in localStorage",
  commDeck?.name === "交际表达" && commDeck.words.length === 1 && pComm?.commCardLinks?.["saluer-aborder-1"] === commDeck.words[0] && pComm?.commOverlays?.["commander-repas"]?.phrases?.length === 1,
  JSON.stringify({ deck: commDeck, links: pComm?.commCardLinks }),
);
await pc.reload({ waitUntil: "networkidle" });
await pc.locator(".comm-topic-page .comm-phrase").first().waitFor({ state: "visible", timeout: COLD_BOOT_TIMEOUT_MS });
check("交际: after a reload the phrase still shows 已加入卡组", (await pc.getByRole("button", { name: "「Bonjour, Madame.」已加入卡组" }).count()) === 1);
await pc.screenshot({ path: "output/e2e/communication-topic.png", fullPage: true });
await ctxComm.close();

// 17) Spell & dictation layout: no-image centerline alignment, give-up/wrong states, and 390px long-phrase bounds
{
  const spellCustom = {
    "u-long": {
      w: "punir",
      pos: "v.",
      zh: "惩罚，处罚",
      ex: [{ fr: "Hélas! si tous les héros n'ont pas été récompensés comme ils le voulaient, on voudrait punir tous les traîtres.", zh: "唉。" }],
      created: 1,
    },
    "u-dormir": {
      w: "dormir chez les habitants",
      pos: "loc.",
      zh: "住在当地居民家中；住民宿",
      ex: [{ fr: "Pendant notre voyage, nous préférons dormir chez les habitants.", zh: "旅行时我们更喜欢住民宿。" }],
      created: 1,
    },
    "u-dormirlong": {
      w: "dormir chez les habitants",
      pos: "v.",
      zh: "住在当地居民家中；住民宿",
      ex: [
        {
          fr: "Pendant notre voyage en France, nous préférons dormir chez les habitants pour découvrir la vie quotidienne de la région.",
          zh: "在法国旅行期间，我们更喜欢住民宿以了解当地的日常生活。",
        },
      ],
      created: 1,
    },
    "u-dicttall": {
      w: "dormir chez les habitants",
      pos: "loc.",
      zh: "住在当地居民家中；住民宿",
      senses: [
        { pos: "loc.", zh: "寄宿在当地人家中体验风土人情" },
        { pos: "loc.", zh: "旅行时选择民宿而非酒店" },
      ],
      ex: [
        {
          fr: "Pendant notre long voyage en France cet été, nous préférons vraiment dormir chez les habitants pour découvrir calmement la vie quotidienne, la cuisine familiale et les traditions locales de toute la région.",
          zh: "今年夏天在法国长途旅行期间，我们更喜欢住民宿，以便从容了解当地的日常生活、家常美食与地方传统。",
        },
      ],
      created: 1,
    },
  };
  const measureSpell = async (p) =>
    p.evaluate(async () => {
      await document.fonts.ready;
      const anims = [
        ...(document.querySelector(".learn-stage")?.getAnimations() ?? []),
        ...(document.querySelector(".feedback")?.getAnimations() ?? []),
      ];
      await Promise.all(
        anims.map((a) =>
          a.finished.catch((err) => {
            if (err?.name !== "AbortError") throw err;
          }),
        ),
      );
      const vw = window.innerWidth;
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: +r.left.toFixed(1), r: +r.right.toFixed(1), cx: +((r.left + r.right) / 2).toFixed(1), y: +r.top.toFixed(1), b: +r.bottom.toFixed(1) };
      };
      const textBox = (el) => {
        if (!el) return null;
        const range = document.createRange();
        range.selectNodeContents(el);
        const r = range.getBoundingClientRect();
        return { x: +r.left.toFixed(1), r: +r.right.toFixed(1), cx: +((r.left + r.right) / 2).toFixed(1), y: +r.top.toFixed(1), b: +r.bottom.toFixed(1) };
      };
      const styleOf = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const cs = getComputedStyle(el);
        return { fontSize: cs.fontSize, fontFamily: cs.fontFamily };
      };
      const zh = textBox(document.querySelector(".spell-zh"));
      const cloze = textBox(document.querySelector(".cloze"));
      const clozeBox = box(document.querySelector(".cloze"));
      const art = box(document.querySelector(".prompt-spell .spell-art"));
      const field = box(document.querySelector(".spell-field"));
      const wrong = textBox(document.querySelector(".spell-wrong"));
      const right = textBox(document.querySelector(".spell-right"));
      const rightBox = box(document.querySelector(".spell-right"));
      const keys = box(document.querySelector(".accent-keys"));
      const actions = box(document.querySelector(".spell-actions"));
      const buttons = [...document.querySelectorAll(".spell-actions button")].map((b) => box(b));
      const feedback = box(document.querySelector(".feedback"));
      const blank = document.querySelector(".prompt .blank")?.textContent ?? null;
      return {
        vw,
        vh: window.innerHeight,
        sh: document.documentElement.scrollHeight,
        ox: document.documentElement.scrollWidth - vw,
        scrollY: window.scrollY,
        zh,
        cloze,
        clozeBox,
        art,
        field,
        wrong,
        right,
        rightBox,
        keys,
        actions,
        buttons,
        feedback,
        blank,
        styles: { wrong: styleOf(".spell-wrong"), right: styleOf(".spell-right") },
      };
    });

  // Desktop 1280×900: no-image wrapped example spell alignment, wrong stacked diff, and give-up
  const ctxSpellDesk = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: "zh-CN", reducedMotion: "reduce" });
  await ctxSpellDesk.addInitScript(
    ([s, c]) => {
      if (sessionStorage.getItem("spell-desk")) return;
      sessionStorage.setItem("spell-desk", "1");
      localStorage.setItem("word-atlas:settings", s);
      localStorage.setItem(
        "word-atlas:v2:francais-b2-lexicon",
        JSON.stringify({
          version: 2,
          datasetId: "francais-b2-lexicon",
          cards: {},
          days: {},
          bookmarks: [],
          mistakes: [],
          custom: c,
          session: { id: "s-desk", started: Date.now(), steps: [{ id: "u-long", kind: "spell" }, { id: "maison", kind: "intro" }], index: 0, graded: {}, newIds: [], reviewIds: ["u-long"] },
        }),
      );
    },
    [SETTINGS, spellCustom],
  );
  const pd = await ctxSpellDesk.newPage();
  pd.on("pageerror", (e) => errors.push(`spell-desk: ${e.message}`));
  await pd.goto(BASE + "#/learn");
  await pd.waitForSelector(".spell-field", { timeout: COLD_BOOT_TIMEOUT_MS });
  const mTyping = await measureSpell(pd);
  check(
    "spell (1280px no-image): meaning, wrapped example, and input share centerline within 2px",
    mTyping.zh && mTyping.cloze && mTyping.field && Math.abs(mTyping.zh.cx - mTyping.cloze.cx) <= 2 && Math.abs(mTyping.zh.cx - mTyping.field.cx) <= 2 && Math.abs(mTyping.cloze.cx - mTyping.field.cx) <= 2,
    `zh=${mTyping.zh?.cx} cloze=${mTyping.cloze?.cx} field=${mTyping.field?.cx}`,
  );
  await pd.locator(".spell-field").fill("punnir");
  await pd.keyboard.press("Enter");
  await pd.waitForSelector(".spell-wrong", { timeout: 10000 });
  const mWrong = await measureSpell(pd);
  check(
    "spell (1280px wrong): wrong stacks above right with matching font, centered, example filled, above feedback",
    mWrong.field === null &&
      mWrong.blank === "punir" &&
      mWrong.wrong &&
      mWrong.right &&
      mWrong.feedback &&
      mWrong.wrong.b <= mWrong.right.y &&
      mWrong.right.b <= mWrong.feedback.y + 0.5 &&
      Math.abs(mWrong.wrong.cx - mWrong.zh.cx) <= 2 &&
      Math.abs(mWrong.right.cx - mWrong.zh.cx) <= 2 &&
      mWrong.styles.wrong?.fontSize === mWrong.styles.right?.fontSize &&
      mWrong.styles.wrong?.fontFamily === mWrong.styles.right?.fontFamily,
    JSON.stringify({ blank: mWrong.blank, wrong: mWrong.wrong, right: mWrong.right, fbY: mWrong.feedback?.y, styles: mWrong.styles }),
  );
  await pd.getByRole("button", { name: /撤销/ }).click();
  await pd.waitForSelector(".spell-field", { timeout: 10000 });
  await pd.getByRole("button", { name: "不会，看卡片" }).click();
  await pd.waitForSelector(".sheet", { timeout: 10000 });
  await pd.keyboard.press("Escape");
  await pd.locator(".sheet").waitFor({ state: "detached", timeout: 10000 });
  const mGiveUp = await measureSpell(pd);
  check(
    "spell (1280px give-up): no empty box or hanging answer, and example blank is filled",
    mGiveUp.field === null && mGiveUp.right === null && mGiveUp.blank === "punir",
    JSON.stringify({ field: mGiveUp.field, right: mGiveUp.right, blank: mGiveUp.blank }),
  );
  await ctxSpellDesk.close();

  // Phone 390×844: long phrase ("dormir chez les habitants") stays within viewport in spell & dictation
  const ctxSpellPhone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN", reducedMotion: "reduce" });
  await ctxSpellPhone.addInitScript(
    ([s, c]) => {
      if (sessionStorage.getItem("spell-phone")) return;
      sessionStorage.setItem("spell-phone", "1");
      localStorage.setItem("word-atlas:settings", s);
      localStorage.setItem(
        "word-atlas:v2:francais-b2-lexicon",
        JSON.stringify({
          version: 2,
          datasetId: "francais-b2-lexicon",
          cards: {},
          days: {},
          bookmarks: [],
          mistakes: [],
          custom: c,
          session: {
            id: "s-phone",
            started: Date.now(),
            steps: [
              { id: "u-dormir", kind: "spell" },
              { id: "u-dormir", kind: "dictation" },
              { id: "maison", kind: "intro" },
            ],
            index: 0,
            graded: {},
            newIds: [],
            reviewIds: ["u-dormir"],
          },
        }),
      );
    },
    [SETTINGS, spellCustom],
  );
  const pp = await ctxSpellPhone.newPage();
  pp.on("pageerror", (e) => errors.push(`spell-phone: ${e.message}`));
  const inBounds = (m, boxes) => boxes.filter(Boolean).every((r) => r.x >= -0.5 && r.r <= m.vw + 0.5);

  await pp.goto(BASE + "#/learn");
  await pp.waitForSelector(".spell-field", { timeout: COLD_BOOT_TIMEOUT_MS });
  const pmSpellType = await measureSpell(pp);
  check(
    "spell (390px long phrase typing): centered within 2px and input/keys/buttons stay within viewport",
    pmSpellType.zh &&
      pmSpellType.cloze &&
      pmSpellType.field &&
      Math.abs(pmSpellType.zh.cx - pmSpellType.cloze.cx) <= 2 &&
      Math.abs(pmSpellType.zh.cx - pmSpellType.field.cx) <= 2 &&
      inBounds(pmSpellType, [pmSpellType.field, pmSpellType.keys, pmSpellType.actions, ...pmSpellType.buttons]),
    JSON.stringify({ zh: pmSpellType.zh?.cx, cloze: pmSpellType.cloze?.cx, field: pmSpellType.field, keys: pmSpellType.keys, buttons: pmSpellType.buttons }),
  );
  await pp.locator(".spell-field").fill("dormir chez l'habitant");
  await pp.keyboard.press("Enter");
  await pp.waitForSelector(".spell-wrong", { timeout: 10000 });
  const pmSpellWrong = await measureSpell(pp);
  check(
    "spell (390px long phrase wrong): wrong and right stay inside 390px and above feedback",
    pmSpellWrong.wrong &&
      pmSpellWrong.right &&
      pmSpellWrong.feedback &&
      inBounds(pmSpellWrong, [pmSpellWrong.wrong, pmSpellWrong.right]) &&
      pmSpellWrong.right.b <= pmSpellWrong.feedback.y + 0.5,
    JSON.stringify({ wrong: pmSpellWrong.wrong, right: pmSpellWrong.right, fbY: pmSpellWrong.feedback?.y }),
  );

  await pp.getByRole("button", { name: /继续/ }).click();
  await pp.waitForSelector(".spell-sentence .spell-field", { timeout: 10000 });
  const pmDictType = await measureSpell(pp);
  check(
    "dictation (390px long phrase typing): input, accent keys, and action buttons stay within 390px",
    pmDictType.field && inBounds(pmDictType, [pmDictType.field, pmDictType.keys, pmDictType.actions, ...pmDictType.buttons]),
    JSON.stringify({ field: pmDictType.field, keys: pmDictType.keys, buttons: pmDictType.buttons }),
  );
  await pp.locator(".spell-sentence .spell-field").fill("dormir chez l'habitant");
  await pp.keyboard.press("Enter");
  await pp.waitForSelector(".spell-sentence .spell-wrong", { timeout: 10000 });
  const pmDictWrong = await measureSpell(pp);
  check(
    "dictation (390px long phrase wrong): inline diff wraps within 390px and stays above feedback",
    pmDictWrong.field === null &&
      pmDictWrong.wrong &&
      pmDictWrong.right &&
      pmDictWrong.feedback &&
      inBounds(pmDictWrong, [pmDictWrong.wrong, pmDictWrong.right]) &&
      pmDictWrong.right.b <= pmDictWrong.feedback.y + 0.5,
    JSON.stringify({ wrong: pmDictWrong.wrong, right: pmDictWrong.right, fbY: pmDictWrong.feedback?.y }),
  );
  await pp.getByRole("button", { name: /撤销/ }).click();
  await pp.waitForSelector(".spell-sentence .spell-field", { timeout: 10000 });
  await pp.getByRole("button", { name: "不会，看卡片" }).click();
  await pp.waitForSelector(".sheet", { timeout: 10000 });
  await pp.keyboard.press("Escape");
  await pp.locator(".sheet").waitFor({ state: "detached", timeout: 10000 });
  const pmDictGiveUp = await measureSpell(pp);
  check(
    "dictation (390px give-up): target shown directly in sentence with no empty box and within 390px",
    pmDictGiveUp.field === null && pmDictGiveUp.wrong === null && pmDictGiveUp.right && inBounds(pmDictGiveUp, [pmDictGiveUp.right]),
    JSON.stringify({ field: pmDictGiveUp.field, wrong: pmDictGiveUp.wrong, right: pmDictGiveUp.right }),
  );
  await ctxSpellPhone.close();

  // Phone 390×844 tall overflow: pictured spell (exact long-example case) & tall dictation keep results above feedback without scrolling
  for (const theme of ["light", "dark"]) {
    const ctxTall = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "zh-CN" });
    const seedPage = await ctxTall.newPage();
    seedPage.on("pageerror", (e) => errors.push(`spell-tall-seed-${theme}: ${e.message}`));
    // Seed IndexedDB + localStorage on a static same-origin asset before booting the app so no init/unload writes race.
    await seedPage.goto(BASE + "manifest.webmanifest", { waitUntil: "domcontentloaded" });
    await seedPage.evaluate(
      async ([c, th]) => {
        const canvas = document.createElement("canvas");
        canvas.width = 300;
        canvas.height = 300;
        const g = canvas.getContext("2d");
        g.fillStyle = "#789";
        g.fillRect(0, 0, 300, 300);
        const dataUrl = canvas.toDataURL("image/png");
        await new Promise((resolve, reject) => {
          const req = indexedDB.open("word-atlas-images", 1);
          req.onupgradeneeded = () => {
            if (!req.result.objectStoreNames.contains("images")) req.result.createObjectStore("images");
          };
          req.onerror = () => reject(req.error);
          req.onsuccess = () => {
            const db = req.result;
            const tx = db.transaction("images", "readwrite");
            tx.objectStore("images").put(dataUrl, "francais-b2-lexicon:u-dormirlong");
            tx.oncomplete = () => {
              db.close();
              resolve();
            };
            tx.onerror = () => reject(tx.error);
          };
        });
        localStorage.setItem("word-atlas:settings", JSON.stringify({ onboarded: true, splash: false, theme: th, sfx: false, autoplay: false }));
        localStorage.setItem(
          "word-atlas:v2:francais-b2-lexicon",
          JSON.stringify({
            version: 2,
            datasetId: "francais-b2-lexicon",
            cards: {},
            days: {},
            bookmarks: [],
            mistakes: [],
            custom: c,
            session: {
              id: `s-tall-${th}`,
              started: Date.now(),
              steps: [
                { id: "u-dormirlong", kind: "spell" },
                { id: "u-dicttall", kind: "dictation" },
                { id: "maison", kind: "intro" },
              ],
              index: 0,
              graded: {},
              newIds: [],
              reviewIds: ["u-dormirlong", "u-dicttall"],
            },
          }),
        );
      },
      [spellCustom, theme],
    );
    await seedPage.close();

    const pt = await ctxTall.newPage();
    pt.on("pageerror", (e) => errors.push(`spell-tall-${theme}: ${e.message}`));
    await pt.goto(BASE + "#/learn");
    await pt.waitForSelector(".prompt-spell .spell-art", { timeout: COLD_BOOT_TIMEOUT_MS });
    await pt.waitForSelector(".spell-field", { timeout: 10000 });
    await pt.locator(".spell-field").fill("dormir chez les habitents");
    await pt.keyboard.press("Enter");
    await pt.waitForSelector(".spell-wrong", { timeout: 10000 });
    await pt.waitForSelector(".feedback", { timeout: 10000 });
    const mImgWrong = await measureSpell(pt);
    check(
      `spell (390px ${theme} pictured long example wrong): no scroll needed, art left of text, example/wrong/right text bottom <= feedback top`,
      mImgWrong.sh > mImgWrong.vh &&
        mImgWrong.scrollY === 0 &&
        mImgWrong.ox === 0 &&
        mImgWrong.art &&
        mImgWrong.cloze &&
        mImgWrong.wrong &&
        mImgWrong.right &&
        mImgWrong.rightBox &&
        mImgWrong.feedback &&
        mImgWrong.art.r <= mImgWrong.cloze.x &&
        mImgWrong.wrong.b <= mImgWrong.right.y &&
        mImgWrong.cloze.b <= mImgWrong.feedback.y &&
        mImgWrong.wrong.b <= mImgWrong.feedback.y &&
        mImgWrong.right.b <= mImgWrong.feedback.y &&
        mImgWrong.rightBox.b <= mImgWrong.feedback.y &&
        inBounds(mImgWrong, [mImgWrong.art, mImgWrong.cloze, mImgWrong.wrong, mImgWrong.right]),
      JSON.stringify({
        vh: mImgWrong.vh,
        sh: mImgWrong.sh,
        scrollY: mImgWrong.scrollY,
        artR: mImgWrong.art?.r,
        clozeX: mImgWrong.cloze?.x,
        clozeB: mImgWrong.cloze?.b,
        wrongB: mImgWrong.wrong?.b,
        rightB: mImgWrong.right?.b,
        rightBoxB: mImgWrong.rightBox?.b,
        fbY: mImgWrong.feedback?.y,
      }),
    );

    if (theme === "light") {
      await pt.getByRole("button", { name: /继续/ }).click();
      await pt.waitForSelector(".spell-sentence .spell-field", { timeout: 10000 });
      await pt.locator(".spell-sentence .spell-field").fill("dormir chez les habitents");
      await pt.keyboard.press("Enter");
      await pt.waitForSelector(".spell-sentence .spell-wrong", { timeout: 10000 });
      await pt.waitForSelector(".feedback", { timeout: 10000 });
      const mDictTall = await measureSpell(pt);
      check(
        "dictation (390px tall overflow wrong): no scroll needed, sentence/wrong/right text bottom <= feedback top",
        mDictTall.sh > mDictTall.vh &&
          mDictTall.scrollY === 0 &&
          mDictTall.ox === 0 &&
          mDictTall.cloze &&
          mDictTall.wrong &&
          mDictTall.right &&
          mDictTall.rightBox &&
          mDictTall.feedback &&
          mDictTall.cloze.b <= mDictTall.feedback.y &&
          mDictTall.wrong.b <= mDictTall.feedback.y &&
          mDictTall.right.b <= mDictTall.feedback.y &&
          mDictTall.rightBox.b <= mDictTall.feedback.y &&
          inBounds(mDictTall, [mDictTall.clozeBox, mDictTall.wrong, mDictTall.right]),
        JSON.stringify({
          vh: mDictTall.vh,
          sh: mDictTall.sh,
          scrollY: mDictTall.scrollY,
          clozeB: mDictTall.cloze?.b,
          wrongB: mDictTall.wrong?.b,
          rightB: mDictTall.right?.b,
          rightBoxB: mDictTall.rightBox?.b,
          fbY: mDictTall.feedback?.y,
        }),
      );
    }
    await ctxTall.close();
  }
}

await journeyChecks(browser, BASE, check);
check("no uncaught page errors", errors.length === 0, errors.slice(0, 3).join(" | "));
writeFileSync("output/e2e/results.json", JSON.stringify(checks, null, 2));
await browser.close();
const failed = checks.filter((c) => !c.ok).length;
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
process.exit(failed ? 1 : 0);
