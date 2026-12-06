import { resetTestDom, testWindow } from "../test-dom";
import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { AtlasContext } from "../atlas/context";
import type { Atlas } from "../atlas/types";
import { addToDeck, createDeck, setDeckNote } from "../store/decks";
import { flush, resetProgress, store } from "../store/store";
import { evictingAtlas, testEntry } from "../test-atlas";

// pages import their stylesheets: load .css as an empty module here (the build handles it for real)
register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));
const { Decks } = await import("./Decks");

const LONG = "景点；遗址（如 site archéologique考古遗址、site classé列级遗址）";
let atlas: Atlas;
let deckId: string;

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  atlas = evictingAtlas([testEntry("site", "site", "网站", {}), testEntry("lieu", "lieu", "地方", {})]).atlas;
  // a word with three senses (as senseGlosses reads them: zh, then more)
  atlas.byId.get("site")!.more = [LONG, "场所；地点（le site强调地点）"];
  deckId = createDeck("旅行");
  addToDeck(deckId, "site");
  addToDeck(deckId, "lieu");
});

afterEach(() => {
  cleanup();
  testWindow.happyDOM.setViewport({ width: 1024, height: 768 });
  resetProgress();
  flush();
  resetTestDom();
});

const deck = () => store.get().progress.decks!.find((d) => d.id === deckId)!;
const mount = () =>
  render(
    <AtlasContext.Provider value={atlas}>
      <Decks deckId={deckId} />
    </AtlasContext.Provider>,
  );
const rowOf = (word: string) => [...document.querySelectorAll<HTMLElement>(".deck-word")].find((li) => li.querySelector(".deck-word-main b")?.textContent === word)!;
const menu = () => document.body.querySelector<HTMLElement>(".deck-sense-menu");

test("a word with several senses: a picker shows every sense in full (no 14-character cut) in a floating list", () => {
  mount();
  const row = rowOf("site");
  assert.equal(row.querySelector("select"), null, "no native select on a deck word");
  const btn = row.querySelector<HTMLButtonElement>(".deck-sense-btn")!;
  assert.equal(btn.getAttribute("aria-haspopup"), "listbox");
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(btn.getAttribute("aria-label"), "site 在这个卡组里学哪个意思（当前：义项 1/3 网站）");
  assert.equal(btn.querySelector(".deck-sense-badge")?.textContent, "义项 1/3");
  // a single-sense word has no picker
  assert.equal(rowOf("lieu").querySelector(".deck-sense-btn"), null);

  fireEvent.click(btn);
  const list = menu();
  assert.ok(list, "the list is open");
  assert.equal(list.parentElement, document.body, "rendered in a portal on the body");
  assert.ok(!row.contains(list), "not inside the row");
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  assert.equal(list.getAttribute("role"), "listbox");
  const opts = [...list.querySelectorAll('[role="option"]')];
  assert.equal(opts.length, 3);
  assert.equal(opts[1].querySelector(".deck-sense-gloss")?.textContent, LONG, "the whole sense, uncut");
  assert.ok(!list.textContent!.includes("…"));
  assert.deepEqual(
    opts.map((o) => o.getAttribute("aria-selected")),
    ["true", "false", "false"],
  );
  // French inside the Chinese sense is set as French
  assert.ok([...opts[1].querySelectorAll('.mx-fr[lang="fr"]')].some((e) => e.textContent === "site archéologique"));

  fireEvent.click(opts[1]);
  assert.equal(deck().sense?.site, 1, "written to the deck");
  assert.equal(menu(), null, "closed after a choice");
  assert.equal(document.activeElement, rowOf("site").querySelector(".deck-sense-btn"), "focus back on the button");
  assert.equal(rowOf("site").querySelector(".deck-sense-badge")?.textContent, "义项 2/3");
  assert.equal(rowOf("site").querySelector(".deck-word-zh")?.textContent, LONG);
});

test("the picker works from the keyboard: arrows, Home / End, Enter, Escape", () => {
  mount();
  const btn = () => rowOf("site").querySelector<HTMLButtonElement>(".deck-sense-btn")!;
  fireEvent.keyDown(btn(), { key: "ArrowDown" });
  let list = menu()!;
  assert.ok(list);
  assert.equal(document.activeElement, list, "the list takes the focus");
  const active = () => list.getAttribute("aria-activedescendant");
  const optId = (i: number) => list.querySelectorAll('[role="option"]')[i].id;
  assert.equal(active(), optId(0));
  fireEvent.keyDown(list, { key: "ArrowDown" });
  fireEvent.keyDown(list, { key: "ArrowDown" });
  assert.equal(active(), optId(2));
  fireEvent.keyDown(list, { key: "ArrowDown" });
  assert.equal(active(), optId(2), "stays on the last");
  fireEvent.keyDown(list, { key: "Home" });
  assert.equal(active(), optId(0));
  fireEvent.keyDown(list, { key: "End" });
  assert.equal(active(), optId(2));
  fireEvent.keyDown(list, { key: "ArrowUp" });
  fireEvent.keyDown(list, { key: "Enter" });
  assert.equal(deck().sense?.site, 1);
  assert.equal(menu(), null);
  assert.equal(document.activeElement, btn());

  // Escape closes without a change and gives the focus back
  fireEvent.keyDown(btn(), { key: "Enter" });
  list = menu()!;
  fireEvent.keyDown(list, { key: "ArrowDown" });
  const outer: string[] = [];
  const spy = (e: Event) => outer.push((e as KeyboardEvent).key);
  window.addEventListener("keydown", spy);
  fireEvent.keyDown(list, { key: "Escape" });
  window.removeEventListener("keydown", spy);
  assert.deepEqual(outer, [], "Escape does not reach the page");
  assert.equal(menu(), null);
  assert.equal(deck().sense?.site, 1, "unchanged");
  assert.equal(document.activeElement, btn());

  // Space chooses too; back to the first sense clears the deck's choice
  fireEvent.keyDown(btn(), { key: " " });
  list = menu()!;
  fireEvent.keyDown(list, { key: "Home" });
  fireEvent.keyDown(list, { key: " " });
  assert.equal(deck().sense?.site, undefined);
});

test("the picker closes on a click elsewhere", () => {
  mount();
  fireEvent.click(rowOf("site").querySelector(".deck-sense-btn")!);
  assert.ok(menu());
  fireEvent.pointerDown(document.body);
  assert.equal(menu(), null);
  assert.equal(deck().sense, undefined);
});

test("deck notes: mixed text, save, cancel, Escape and Ctrl+Enter", async () => {
  setDeckNote(deckId, "site", "常见搭配：le site强调地点");
  mount();
  const note = () => rowOf("site").querySelector<HTMLButtonElement>(".deck-note")!;
  assert.equal(note().getAttribute("aria-label"), "编辑 site 在此卡组的备注");
  assert.equal(note().getAttribute("title"), "常见搭配：le site强调地点");
  assert.equal(note().textContent, "常见搭配：le site强调地点");
  const fr = note().querySelector('.mx-fr[lang="fr"]');
  assert.equal(fr?.textContent, "le site");
  assert.ok(fr?.classList.contains("is-gap-r"));
  const empty = rowOf("lieu").querySelector<HTMLButtonElement>(".deck-note")!;
  assert.ok(empty.classList.contains("is-empty"));
  assert.equal(empty.getAttribute("aria-label"), "给 lieu 添加卡组备注");

  // the note changed elsewhere (sync) after the row was drawn: the editor opens on the current note
  act(() => setDeckNote(deckId, "site", "le site强调地点（新）"));
  fireEvent.click(note());
  const area = () => rowOf("site").querySelector<HTMLTextAreaElement>(".deck-note-form textarea")!;
  assert.equal(area().value, "le site强调地点（新）");
  assert.equal(area().getAttribute("rows"), "3");

  // cancel restores
  fireEvent.change(area(), { target: { value: "草稿" } });
  fireEvent.click([...rowOf("site").querySelectorAll("button")].find((b) => b.textContent === "取消")!);
  assert.equal(rowOf("site").querySelector(".deck-note-form"), null);
  assert.equal(deck().note?.site, "le site强调地点（新）");
  await act(() => new Promise<void>((r) => setTimeout(r, 0)));
  assert.equal(document.activeElement, note(), "focus back on the note");

  // Escape cancels too, without reaching the page
  fireEvent.click(note());
  fireEvent.change(area(), { target: { value: "草稿二" } });
  const outer: string[] = [];
  const spy = (e: Event) => outer.push((e as KeyboardEvent).key);
  window.addEventListener("keydown", spy);
  fireEvent.keyDown(area(), { key: "Escape" });
  window.removeEventListener("keydown", spy);
  assert.deepEqual(outer, []);
  assert.equal(rowOf("site").querySelector(".deck-note-form"), null);
  assert.equal(deck().note?.site, "le site强调地点（新）");

  // reopening shows the saved note, not the dropped draft; Ctrl+Enter saves
  fireEvent.click(note());
  assert.equal(area().value, "le site强调地点（新）");
  fireEvent.change(area(), { target: { value: "注意：chassé-croisé" } });
  fireEvent.keyDown(area(), { key: "Enter", ctrlKey: true });
  assert.equal(deck().note?.site, "注意：chassé-croisé");
  assert.equal(note().querySelector(".mx-keep")?.textContent, "chassé-croisé");

  // the save button submits
  fireEvent.click(empty);
  const lieuArea = rowOf("lieu").querySelector<HTMLTextAreaElement>(".deck-note-form textarea")!;
  fireEvent.change(lieuArea, { target: { value: "lieu指地方" } });
  fireEvent.click([...rowOf("lieu").querySelectorAll("button")].find((b) => b.textContent === "保存")!);
  assert.equal(deck().note?.lieu, "lieu指地方");
  assert.ok(rowOf("lieu").classList.contains("has-sub"));
});

test("the picker: Escape on the button closes it; Tab / Shift+Tab hand the focus back to the button without blocking the browser; focus leaving closes it", () => {
  mount();
  const btn = () => rowOf("site").querySelector<HTMLButtonElement>(".deck-sense-btn")!;
  // Escape while the focus is still on the button (a click opened it, then the focus came back)
  fireEvent.click(btn());
  assert.ok(menu());
  btn().focus();
  const outer: string[] = [];
  const spy = (e: Event) => outer.push((e as KeyboardEvent).key);
  window.addEventListener("keydown", spy);
  const esc = fireEvent.keyDown(btn(), { key: "Escape" });
  window.removeEventListener("keydown", spy);
  assert.equal(esc, false, "default prevented");
  assert.deepEqual(outer, [], "Escape does not reach the page");
  assert.equal(menu(), null);
  assert.equal(document.activeElement, btn());

  // Tab: the focus is back on the button and the list closed, the browser's own Tab is not prevented
  for (const shiftKey of [false, true]) {
    fireEvent.keyDown(btn(), { key: "ArrowDown" });
    const list = menu()!;
    assert.equal(document.activeElement, list);
    const tab = fireEvent.keyDown(list, { key: "Tab", shiftKey });
    assert.equal(tab, true, "Tab not prevented");
    assert.equal(menu(), null);
    assert.equal(document.activeElement, btn());
  }

  // the focus moving out of the list and the button closes it
  fireEvent.click(btn());
  assert.ok(menu());
  act(() => rowOf("lieu").querySelector<HTMLButtonElement>(".deck-note")!.focus());
  assert.equal(menu(), null);
  assert.equal(deck().sense, undefined);
});

test("the picker: the button names the sense chosen", () => {
  mount();
  const btn = rowOf("site").querySelector<HTMLButtonElement>(".deck-sense-btn")!;
  fireEvent.click(btn);
  fireEvent.click(menu()!.querySelectorAll('[role="option"]')[2]);
  assert.equal(rowOf("site").querySelector(".deck-sense-btn")!.getAttribute("aria-label"), "site 在这个卡组里学哪个意思（当前：义项 3/3 场所；地点（le site强调地点））");
});

/** A deck of n words, every other one with three senses. */
function bigDeck(n: number) {
  const entries = Array.from({ length: n }, (_, i) => testEntry(`w${i}`, `mot${i}`, `词${i}`, {}));
  atlas = evictingAtlas(entries).atlas;
  for (let i = 0; i < n; i += 2) atlas.byId.get(`w${i}`)!.more = [`景点；遗址（如 site archéologique）${i}`, `场所（le site强调地点）${i}`];
  deckId = createDeck("大卡组");
  for (const e of entries) addToDeck(deckId, e.id);
}
const rows = () => document.querySelectorAll(".deck-words > .deck-word");
const list = () => document.querySelector<HTMLElement>(".deck-words")!;

test("a deck of more than 80 words: below 1200px every row is drawn (rows of two lines never jump); from 1200px it is windowed", () => {
  bigDeck(120);
  testWindow.happyDOM.setViewport({ width: 1024, height: 768 });
  mount();
  assert.equal(rows().length, 120, "the whole list below 1200px");
  assert.equal(list().style.paddingTop, "");
  assert.equal(list().style.paddingBottom, "");
  // every word with several senses has its picker; it works on the last rows too
  assert.equal(document.querySelectorAll(".deck-sense-btn").length, 60);
  const last = rowOf("mot118").querySelector<HTMLButtonElement>(".deck-sense-btn")!;
  fireEvent.click(last);
  fireEvent.click(menu()!.querySelectorAll('[role="option"]')[1]);
  assert.equal(deck().sense?.w118, 1);
  assert.equal(rowOf("mot118").querySelector(".deck-word-zh")?.textContent, "景点；遗址（如 site archéologique）118");

  // wider: windowed with a fixed row height
  act(() => testWindow.happyDOM.setViewport({ width: 1280, height: 800 }));
  assert.ok(rows().length < 120, `windowed from 1200px (${rows().length} rows)`);
  assert.equal(list().style.paddingTop, "0px");
  assert.equal(list().style.paddingBottom, `${(120 - rows().length) * 68}px`);
});

test("a deck of more than 80 words from 1200px: an open note editor draws the whole list until it closes", () => {
  bigDeck(100);
  testWindow.happyDOM.setViewport({ width: 1280, height: 800 });
  mount();
  const windowed = rows().length;
  assert.ok(windowed < 100);
  fireEvent.click(rowOf("mot1").querySelector<HTMLButtonElement>(".deck-note")!);
  assert.ok(rowOf("mot1").classList.contains("is-editing-note"));
  assert.ok(rowOf("mot1").classList.contains("has-sub"));
  assert.equal(rows().length, 100, "the whole list while a note is edited");
  assert.equal(list().style.paddingTop, "");
  const area = rowOf("mot1").querySelector<HTMLTextAreaElement>(".deck-note-form textarea")!;
  fireEvent.change(area, { target: { value: "注意：mot1的备注" } });
  fireEvent.keyDown(area, { key: "Enter", ctrlKey: true });
  assert.equal(deck().note?.w1, "注意：mot1的备注");
  assert.ok(!rowOf("mot1").classList.contains("is-editing-note"));
  assert.equal(rows().length, windowed, "windowed again");
});

test("the picker never scrolls the page to show a sense (a page scroll would close it), and stays open; a scroll that moves the button closes it", () => {
  const proto = testWindow.Element.prototype as unknown as { scrollIntoView?: (...a: unknown[]) => void };
  const real = proto.scrollIntoView;
  let calls = 0;
  // as in Chromium: scrolling an option into view scrolls the document too
  proto.scrollIntoView = function () {
    calls++;
    document.dispatchEvent(new Event("scroll"));
  };
  try {
    mount();
    const btn = rowOf("site").querySelector<HTMLButtonElement>(".deck-sense-btn")!;
    fireEvent.click(btn);
    let list = menu()!;
    assert.ok(list, "open after a click");
    fireEvent.keyDown(list, { key: "ArrowDown" });
    fireEvent.keyDown(list, { key: "End" });
    fireEvent.keyDown(list, { key: "Home" });
    assert.equal(calls, 0, "no scrollIntoView");
    assert.ok(menu(), "still open");

    // the list scrolls itself to keep the active sense in view
    let top = 0;
    const opts = [...list.querySelectorAll<HTMLElement>('[role="option"]')];
    opts.forEach((o, i) => {
      Object.defineProperty(o, "offsetTop", { configurable: true, get: () => 6 + i * 50 });
      Object.defineProperty(o, "offsetHeight", { configurable: true, get: () => 50 });
    });
    Object.defineProperty(list, "clientHeight", { configurable: true, get: () => 80 });
    Object.defineProperty(list, "scrollTop", { configurable: true, get: () => top, set: (v: number) => (top = v) });
    fireEvent.keyDown(list, { key: "End" });
    assert.equal(top, 6 + 2 * 50 + 50 - 80, "the last sense brought up from below");
    fireEvent.keyDown(list, { key: "Home" });
    assert.equal(top, 6, "the first sense brought down from above");

    // a scroll event that leaves the button in place does not close; one that moves it does
    act(() => {
      document.dispatchEvent(new Event("scroll"));
    });
    assert.ok(menu(), "a scroll that did not move the button keeps it open");
    btn.getBoundingClientRect = () => ({ top: -40, bottom: -8, left: 0, right: 100, width: 100, height: 32, x: 0, y: -40, toJSON: () => ({}) }) as DOMRect;
    act(() => {
      document.dispatchEvent(new Event("scroll"));
    });
    assert.equal(menu(), null, "the page scrolled under it: closed");
    list = menu()!;
    assert.equal(list, null);
  } finally {
    if (real) proto.scrollIntoView = real;
    else delete proto.scrollIntoView;
  }
});

test("a deck note: its lead in bold, its French, suffix and pronunciation set apart, the text itself unchanged", () => {
  const note = "常见搭配：l’afflux de vacanciers（度假人群涌入），由vacance加后缀-ier构成，读音/vakɑ̃sje/。";
  act(() => setDeckNote(deckId, "lieu", note));
  mount();
  const btn = rowOf("lieu").querySelector<HTMLElement>(".deck-note")!;
  assert.ok(btn.closest(".deck-word-lex"), "a lexicon deck row (the styles are scoped to it)");
  assert.equal(btn.querySelector(".mx-lead")?.textContent, "常见搭配：");
  assert.deepEqual([...btn.querySelectorAll('.mx-fr[lang="fr"]')].map((e) => e.textContent), ["l’afflux de vacanciers", "vacance", "-ier"]);
  assert.equal(btn.querySelector(".mx-ipa")?.textContent, "/vakɑ̃sje/");
  assert.equal(btn.textContent, note);
  assert.equal(btn.getAttribute("title"), note, "the whole note in the title");
});

test("the sense picker's menu shows French inside a sense as French (the menu is in the body, out of the row)", () => {
  mount();
  fireEvent.click(rowOf("site").querySelector<HTMLButtonElement>(".deck-sense-btn")!);
  const m = menu()!;
  assert.equal(m.parentElement, document.body);
  const third = m.querySelectorAll('[role="option"]')[2];
  assert.ok(third.classList.contains("deck-sense-opt"));
  assert.equal(third.querySelector('.mx-fr[lang="fr"]')?.textContent, "le site");
});

/* ---------- 批量 AI 讲解并加到卡片 ---------- */

import { waitFor } from "@testing-library/react";
import { setAiCacheForTest } from "../ai/cache";
import { defaultAiConfig, setAiConfig } from "../ai/config";
import type { WordExplanation } from "../ai/tasks/lexicon";

const batchExplanation = (w: string): WordExplanation => ({
  summary: `${w} 小结`,
  senses: [{ pos: "n.m.", zh: `${w}的新义`, explain: "用法说明", example: `Exemple ${w}.`, exampleZh: "例句" }],
  synonyms: [{ fr: `${w}-syn`, zh: "近义", diff: "" }],
  antonyms: [],
  collocations: [],
  tips: [],
  family: [],
});

test("batch AI explanation: greyed out with the reason and a link to the settings while no text AI is set up", () => {
  setAiConfig(defaultAiConfig());
  mount();
  const btn = [...document.querySelectorAll<HTMLButtonElement>(".deck-bulk button")].find((b) => b.textContent?.includes("AI 讲解并加到卡片"))!;
  assert.ok(btn);
  assert.equal(btn.disabled, true);
  const note = document.getElementById("deck-bulk-ai-why")!;
  assert.match(note.textContent ?? "", /需先配置文本 AI 接口/);
  assert.equal(note.querySelector("a")?.getAttribute("href"), "#/me");
  assert.equal(btn.getAttribute("aria-describedby"), "deck-bulk-ai-why");
});

test("batch AI explanation: the dialog counts cached words, lets parts be chosen, and only starts when confirmed; cached words call no AI", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  const cache = new Map<string, unknown>([
    ["explain:site:site", { at: 1, provider: "deepseek", model: "deepseek-chat", data: batchExplanation("site") }],
    ["explain:lieu:lieu", { at: 1, provider: "deepseek", model: "deepseek-chat", data: batchExplanation("lieu") }],
  ]);
  setAiCacheForTest(cache);
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetched++;
    return new Response("{}", { status: 500 });
  }) as typeof fetch;
  try {
    mount();
    const all = document.querySelector<HTMLInputElement>(".deck-bulk label input")!;
    fireEvent.click(all);
    const btn = [...document.querySelectorAll<HTMLButtonElement>(".deck-bulk button")].find((b) => b.textContent?.includes("AI 讲解并加到卡片"))!;
    assert.equal(btn.disabled, false);
    fireEvent.click(btn);
    await waitFor(() => assert.ok(document.querySelector(".batch-config .batch-stats")), { timeout: 3000 });
    const stats = [...document.querySelectorAll(".batch-config .batch-stats > div")].map((d) => d.textContent);
    assert.match(stats[0] ?? "", /将处理2 个词/);
    assert.match(stats[1] ?? "", /已有讲解缓存2/);
    assert.match(stats[2] ?? "", /需新调用 AI0/);
    // every part chosen by default; take 例句 off
    const kinds = [...document.querySelectorAll<HTMLInputElement>(".batch-kind input")];
    assert.equal(kinds.length, 7);
    assert.ok(kinds.every((k) => k.checked));
    const exBox = [...document.querySelectorAll<HTMLLabelElement>(".batch-kind")].find((l) => l.textContent?.startsWith("例句"))!.querySelector("input")!;
    fireEvent.click(exBox);
    // concurrency 1–10, 10 by default
    const range = document.querySelector<HTMLInputElement>(".batch-concurrency input")!;
    assert.equal(range.min, "1");
    assert.equal(range.max, "10");
    assert.equal(range.value, "10");
    assert.equal(store.get().progress.edits, undefined, "nothing happens before the confirmation");
    const start = [...document.querySelectorAll<HTMLButtonElement>(".batch-actions button")].find((b) => b.textContent?.includes("开始处理"))!;
    await act(async () => {
      fireEvent.click(start);
    });
    await waitFor(() => assert.ok(store.get().progress.edits?.site?.senses?.length), { timeout: 3000 });
    const site = store.get().progress.edits!.site;
    assert.deepEqual(site.senses, [{ pos: "n.m.", zh: "site的新义" }]);
    assert.equal(site.ex, undefined, "例句 was not chosen");
    assert.deepEqual(site.syn, ["site-syn (近义)"]);
    assert.equal(fetched, 0, "cached words call no AI");
    await waitFor(() => assert.match(document.querySelector(".batch-summary")?.textContent ?? "", /全部处理完毕/), { timeout: 3000 });
  } finally {
    globalThis.fetch = realFetch;
    setAiCacheForTest(null);
    setAiConfig(defaultAiConfig());
  }
});
