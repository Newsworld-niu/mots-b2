import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { useMemo } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AtlasContext, useEntry } from "../atlas/context";
import { setConfusablesForTest } from "../atlas/confusables";
import { setConjForTest } from "../atlas/conj";
import { focusSense, withUserData } from "../atlas/merge";
import type { Atlas, Entry } from "../atlas/types";
import { familiesFor, setBaseFamiliesForTest } from "../lib/families";
import { setAiCacheForTest } from "../ai/cache";
import { defaultAiConfig, getAiConfig, setAiConfig } from "../ai/config";
import { cancelKeepInView, resetKeepInView, settleKeepInView } from "../lib/keep-in-view";
import { addManyToCard, addToCard, createCustomWord, setWordEdit } from "../store/decks";
import { getImage, resetImagesForTest } from "../store/images";
import { flush, resetProgress, store, useStore } from "../store/store";
import { evictingAtlas, testEntry } from "../test-atlas";
import { keepInView } from "./AiExplain";
import { EntryView } from "./EntryView";
import { toast, Toasts } from "./Toast";

const realFetch = globalThis.fetch;

/** A card as a session shows it: the sense the deck studies first. */
function Card({ id, sense, mode = "intro" }: { id: string; sense?: number; mode?: "intro" | "detail" }) {
  const { entry: raw } = useEntry(id);
  const entry = useMemo(() => raw && focusSense(raw, sense), [raw, sense]);
  return entry ? <EntryView entry={entry} mode={mode} /> : <span className="spinner" />;
}

/** The atlas as the learner sees it, rebuilt after every change (as in App), in a sheet that scrolls. */
function Shell({ base, id, sense, mode }: { base: Atlas; id: string; sense?: number; mode?: "intro" | "detail" }) {
  const custom = useStore((s) => s.progress.custom);
  const edits = useStore((s) => s.progress.edits);
  const atlas = useMemo(() => withUserData(base, custom, edits), [base, custom, edits]);
  return (
    <AtlasContext.Provider value={atlas}>
      <div className="sheet">
        <Card id={id} sense={sense} mode={mode} />
      </div>
    </AtlasContext.Provider>
  );
}

const rect = (top: number) => ({ top, bottom: top + 20, left: 0, right: 10, width: 10, height: 20, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;
const typeIn = (el: Element, value: string) => fireEvent.change(el, { target: { value } });

const frame = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  setBaseFamiliesForTest([]);
  setConjForTest({ v: 1, verbs: {} });
  setConfusablesForTest({ v: 1, groups: [], byEntry: {} });
});

afterEach(() => {
  cleanup();
  setAiCacheForTest(null);
  setAiConfig(defaultAiConfig());
  resetKeepInView();
  resetProgress();
  flush();
  setConjForTest(null);
  setConfusablesForTest(null);
  globalThis.fetch = realFetch;
  resetTestDom();
});

test("WordForm in a card: 保存并继续改 saves and keeps the form open (twice), the built-in family stays; 保存 closes it and gives the focus back", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站", { fam: ["situer｜位于"], syn: ["endroit"] })]);
  render(<Shell base={fake.atlas} id="site" />);
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  assert.ok(document.querySelector(".word-form"), "the form is open");
  assert.equal((screen.getByLabelText("同族词法语 1") as HTMLInputElement).value, "situer", "the card's own family words are in the form");

  // first save, form stays
  fireEvent.change(screen.getByLabelText("义项 1 的中文"), { target: { value: "网址" } });
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.ok(document.querySelector(".word-form"), "still open after 保存并继续改");
  assert.equal(store.get().progress.edits?.site?.zh, "网址");
  assert.equal(store.get().progress.edits?.site?.fam, undefined, "the family not changed in the form stays the atlas's own (not written over)");
  assert.ok(document.querySelector(".entry")?.textContent?.includes("situer"), "the built-in family is still on the card");
  // collocations and 注意点 not changed in the form: the card's content is not written over (no replaceContent), the
  // atlas's near word is still the atlas's own
  assert.equal(store.get().progress.edits?.site?.syn, undefined);
  assert.equal(store.get().progress.edits?.site?.replaceContent, undefined);
  assert.ok(document.querySelector(".entry")?.textContent?.includes("endroit"), "the atlas's near word is still on the card");
  assert.ok(document.querySelector(".entry .senses")?.textContent?.includes("网址"), "the card shows the change");

  // the chunk is not cached any more: another save keeps the card and the form
  fake.evict("site");
  fake.hold();
  const fr = document.querySelector<HTMLInputElement>(".wf-example input[lang=fr]")!;
  fireEvent.change(fr, { target: { value: "Ce site est utile." } });
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  assert.ok(document.querySelector(".word-form"), "still open after a second save, while the entry loads again");
  assert.equal(document.querySelector(".spinner"), null, "the card is not unmounted");
  fake.release();
  await frame();
  assert.ok(document.querySelector(".word-form"));
  assert.deepEqual(store.get().progress.edits?.site?.ex, [{ fr: "Ce site est utile.", zh: "" }]);
  assert.ok(document.querySelector(".entry .examples")?.textContent?.includes("Ce site est utile."));

  // 保存 closes the form, the focus goes back to the pencil
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(document.querySelector(".word-form"), null, "closed after 保存");
  assert.equal(document.activeElement, screen.getByRole("button", { name: "编辑这个词" }));
});

test("keepInView: what was clicked stays where it was when lines are added above it", async () => {
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  const btn = document.createElement("button");
  sheet.appendChild(btn);
  document.body.appendChild(sheet);
  let top = 300;
  btn.getBoundingClientRect = () => rect(top);
  sheet.scrollTop = 100;
  keepInView(btn, () => {
    top = 348; // a meaning was added above: the button moved down
  });
  await frame();
  assert.equal(sheet.scrollTop, 148, "the sheet scrolls by as much as the button moved");

  // on the page (no sheet): the window scrolls
  const scrolled: number[] = [];
  const realScrollBy = window.scrollBy;
  window.scrollBy = ((_x: number, y: number) => void scrolled.push(y)) as typeof window.scrollBy;
  const page = document.createElement("button");
  document.body.appendChild(page);
  let pTop = 500;
  page.getBoundingClientRect = () => rect(pTop);
  keepInView(page, () => {
    pTop = 460; // a line above was taken off
  });
  await frame();
  window.scrollBy = realScrollBy;
  assert.deepEqual(scrolled, [-40]);
});

test("WordForm on a card that studies its second sense, its chunk not cached: 从原文改 changes the right sense", async () => {
  const fake = evictingAtlas([testEntry("avocat", "avocat", "律师", { senses: [{ pos: "n.m.", zh: "律师", en: "" }, { pos: "n.m.", zh: "牛油果", en: "" }] })]);
  render(<Shell base={fake.atlas} id="avocat" sense={1} />);
  assert.ok(document.querySelector(".entry .senses")?.textContent?.startsWith("牛油果") || document.querySelector(".entry")?.textContent?.includes("牛油果"));
  fake.evict("avocat");
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  const first = screen.getByLabelText("义项 1 的中文") as HTMLInputElement;
  const second = screen.getByLabelText("义项 2 的中文") as HTMLInputElement;
  assert.equal(first.placeholder, "律师", "the atlas's own order, not the studied sense first");
  assert.equal(second.placeholder, "牛油果");
  fireEvent.click(second.closest("label")!.querySelector("button.link")!);
  assert.equal((screen.getByLabelText("义项 2 的中文") as HTMLInputElement).value, "牛油果");
  typeIn(screen.getByLabelText("义项 2 的中文"), "鳄梨");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const edit = store.get().progress.edits?.avocat;
  assert.equal(edit?.zh, undefined, "the first sense (律师) is left as it is");
  assert.deepEqual(edit?.zhMore, ["鳄梨"], "the second sense is changed");
});

test("WordForm (atlas word) kept open by 保存并继续改: what 加到卡片 added meanwhile is in the form and kept by the next save", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站", { syn: ["endroit"] })]);
  render(<Shell base={fake.atlas} id="site" />);
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  typeIn(screen.getByLabelText("义项 1 的中文"), "网址");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();

  // the AI explanation below the open form adds to the card
  fake.evict("site");
  act(() => {
    addToCard("site", { ex: { fr: "Le site marche bien.", zh: "网站运行良好。" } });
    addToCard("site", { sense: { pos: "n.m.", zh: "场所" } });
    addToCard("site", { col: "site web｜网站" });
    addToCard("site", { tip: "注意：site 是阳性。" });
    addToCard("site", { syn: "lieu (地方)" });
  });
  await frame();
  const frs = [...document.querySelectorAll<HTMLInputElement>(".word-form .wf-example input[lang=fr]")].map((x) => x.value);
  assert.ok(frs.includes("Le site marche bien."), "the added example is in the form");
  assert.ok([...document.querySelectorAll<HTMLInputElement>(".word-form input")].some((x) => x.value === "场所"), "the added meaning is in the form");

  // only the Chinese is changed, then 保存
  typeIn(screen.getByLabelText("义项 1 的中文"), "网页");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const edit = store.get().progress.edits?.site;
  assert.equal(edit?.zh, "网页");
  assert.ok(edit?.ex?.some((x) => x.fr === "Le site marche bien."), "the added example is kept");
  assert.ok(edit?.senses?.some((x) => x.zh === "场所"), "the added meaning is kept");
  assert.ok(edit?.col?.some((x) => x.startsWith("site web")), "the added collocation is kept");
  assert.ok(edit?.tip?.includes("注意：site 是阳性。"), "the added point is kept");
  assert.deepEqual(edit?.syn, ["lieu (地方)"], "the added near word is kept (the atlas's own stays the atlas's)");
  assert.equal(edit?.replaceContent, undefined, "nothing written over: collocations and 注意点 were not changed in the form");
  const text = document.querySelector(".entry")?.textContent ?? "";
  assert.ok(text.includes("endroit") && text.includes("lieu"), "both near words on the card");
});

test("WordForm (own word) kept open by 保存并继续改: what 加到卡片 added meanwhile is kept by the next save", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站")]);
  let id = "";
  act(() => {
    id = createCustomWord({ w: "truc", pos: "n.m.", zh: "东西" });
  });
  render(<Shell base={fake.atlas} id={id} />);
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  typeIn(screen.getByPlaceholderText("例如 律师；牛油果"), "玩意儿");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.equal(store.get().progress.custom?.[id]?.zh, "玩意儿");

  act(() => {
    addToCard(id, { ex: { fr: "C'est un truc utile.", zh: "这是个有用的东西。" } });
    addToCard(id, { sense: { pos: "n.m.", zh: "窍门" } });
    addToCard(id, { syn: "chose (东西)" });
  });
  await frame();
  assert.ok([...document.querySelectorAll<HTMLInputElement>(".word-form .wf-example input[lang=fr]")].some((x) => x.value === "C'est un truc utile."));

  typeIn(screen.getByPlaceholderText("例如 律师；牛油果"), "物件");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const word = store.get().progress.custom?.[id];
  assert.equal(word?.zh, "物件");
  assert.ok(word?.ex?.some((x) => x.fr === "C'est un truc utile."), "the added example is kept");
  assert.ok(word?.senses?.some((x) => x.zh === "窍门"), "the added meaning is kept");
  assert.deepEqual(word?.syn, ["chose (东西)"], "the added near word is kept");
});

test("AI 讲解 加这个意思 while the card's chunk loads again: the button stays in place once the changed card is shown", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站")]);
  const data = { summary: "网站；场所", senses: [{ pos: "n.m.", zh: "场所", explain: "", example: "", exampleZh: "" }], synonyms: [], antonyms: [], collocations: [], tips: [], family: [] };
  setAiCacheForTest(new Map([["explain:site:site", { at: 1, provider: "openai", model: "test", data }]]));
  localStorage.setItem("word-atlas:ai-explain-open", "1");
  render(<Shell base={fake.atlas} id="site" />);
  await frame();
  const add = await screen.findByRole("button", { name: /加这个意思/ });
  // the button sits below the card's meanings: one more meaning pushes it down by 48px
  add.getBoundingClientRect = () => rect(document.querySelector(".entry .senses")?.textContent?.includes("场所") ? 348 : 300);
  const sheet = document.querySelector<HTMLElement>(".sheet")!;
  sheet.scrollTop = 100;

  fake.evict("site");
  fake.hold();
  fireEvent.click(add);
  await frame();
  assert.equal(store.get().progress.edits?.site?.senses?.[0]?.zh, "场所", "added to the card");
  assert.equal(sheet.scrollTop, 100, "the card is still loading: nothing has moved yet");

  fake.release();
  await frame();
  assert.ok(document.querySelector(".entry .senses")?.textContent?.includes("场所"), "the changed card is shown");
  assert.equal(sheet.scrollTop, 148, "scrolled by as much as the button moved when the card changed");
});

test("keepInView: a measure waiting for the card is dropped after a while", async () => {
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  const btn = document.createElement("button");
  sheet.appendChild(btn);
  document.body.appendChild(sheet);
  let top = 300;
  btn.getBoundingClientRect = () => rect(top);
  sheet.scrollTop = 100;
  keepInView(btn, () => {});
  await frame();
  const realNow = Date.now;
  Date.now = () => realNow() + 3000;
  try {
    top = 360; // something else moved it, long after the click
    settleKeepInView();
  } finally {
    Date.now = realNow;
  }
  assert.equal(sheet.scrollTop, 100, "an old click does not scroll the page");
});

/** A sheet with a button in a card, both measured by hand. */
function sheetWithButton(top: number) {
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  const card = document.createElement("article");
  card.className = "entry";
  const btn = document.createElement("button");
  card.appendChild(btn);
  sheet.appendChild(card);
  document.body.appendChild(sheet);
  const pos = { top };
  btn.getBoundingClientRect = () => rect(pos.top);
  return { sheet, card, btn, pos };
}

test("keepInView: once the changed card is on the screen and nothing moved, the measure is dropped at once", async () => {
  const { sheet, card, btn, pos } = sheetWithButton(300);
  sheet.scrollTop = 100;
  const oldEntry = { v: 1 };
  keepInView(btn, () => {}, card, oldEntry);
  await frame();
  settleKeepInView(card, { v: 2 }); // the new card: nothing above the button moved (an example added below it)
  pos.top = 360; // later, something else moves it (a picture loads)
  settleKeepInView(card, { v: 3 });
  assert.equal(sheet.scrollTop, 100, "no late scroll after the card was settled");
});

test("keepInView: the learner scrolling (wheel, touch, scroll keys) drops the measure", async () => {
  for (const fire of [
    (sheet: HTMLElement) => sheet.dispatchEvent(new Event("wheel")),
    (sheet: HTMLElement) => sheet.dispatchEvent(new Event("touchmove")),
    () => window.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown" })),
  ]) {
    const { sheet, card, btn, pos } = sheetWithButton(300);
    sheet.scrollTop = 100;
    keepInView(btn, () => {}, card, { v: 1 });
    fire(sheet);
    pos.top = 360;
    await frame();
    settleKeepInView(card, { v: 2 });
    assert.equal(sheet.scrollTop, 100, "the learner's own scrolling is not undone");
    sheet.remove();
  }
  // typing a space in a field is not scrolling
  const { sheet, card, btn, pos } = sheetWithButton(300);
  const input = document.createElement("input");
  card.appendChild(input);
  sheet.scrollTop = 100;
  keepInView(btn, () => {
    pos.top = 340;
  }, card);
  input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
  await frame();
  assert.equal(sheet.scrollTop, 140);
});

test("keepInView: a card under the sheet and the card in the sheet never settle each other's measure", async () => {
  const under = document.createElement("article");
  under.className = "entry";
  document.body.appendChild(under);
  const { sheet, card, btn, pos } = sheetWithButton(300);
  sheet.scrollTop = 100;
  keepInView(btn, () => {}, card, { v: 1 });
  await frame();
  settleKeepInView(under, { v: 9 }); // the learning card below updates too: not its measure
  pos.top = 330;
  settleKeepInView(card, { v: 2 });
  assert.equal(sheet.scrollTop, 130, "the sheet's own card settles it");
  // a card going away drops only its own measure
  keepInView(btn, () => {}, card, { v: 2 });
  cancelKeepInView(under);
  pos.top = 350;
  await frame();
  assert.equal(sheet.scrollTop, 150);
});

test("closing the edit form: the meanings under it stay in place when in sight, come up to the top when not", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站")]);
  render(<Shell base={fake.atlas} id="site" />);
  const sheet = document.querySelector<HTMLElement>(".sheet")!;
  sheet.getBoundingClientRect = () => ({ ...rect(0), top: 0, bottom: 800, height: 800 }) as DOMRect;
  const senses = () => document.querySelector<HTMLElement>(".entry .senses")!;

  // in sight: the form above them closes, they would move up by its height; the sheet follows
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  senses().getBoundingClientRect = () => rect(document.querySelector(".word-form") ? 700 : 100);
  sheet.scrollTop = 1500;
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await frame();
  assert.equal(document.querySelector(".word-form"), null);
  assert.equal(sheet.scrollTop, 900, "scrolled up by as much as the meanings moved: they stay at 700");

  // out of sight (below the screen, the learner at the form's foot): they come to the top of the sheet
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  senses().getBoundingClientRect = () => rect(document.querySelector(".word-form") ? 1400 : 900);
  sheet.scrollTop = 1000;
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await frame();
  assert.equal(sheet.scrollTop, 1000 + 900 - 16, "brought up to the sheet's top edge");
  assert.equal(document.activeElement, screen.getByRole("button", { name: "编辑这个词" }));
});

test("an example or 注意点 added in front of the card's own: the lines already shown are not mounted again", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站", { ex: [{ en: "Le site est beau.", zh: "这个地方很美。" }], tip: "词库的注意点" })]);
  render(<Shell base={fake.atlas} id="site" />);
  const exLi = document.querySelector(".examples li")!;
  const tipLi = document.querySelector(".tip-list li")!;
  act(() => {
    addToCard("site", { ex: { fr: "Ce site web marche.", zh: "这个网站能用。" } });
    addToCard("site", { tip: "注意：site 是阳性。" });
  });
  await frame();
  const exs = [...document.querySelectorAll(".examples li")];
  assert.equal(exs.length, 2);
  assert.ok(exs[0].textContent?.includes("Ce site web marche."), "the learner's example comes first");
  assert.equal(exs[1], exLi, "the atlas example is the same element");
  assert.equal(document.querySelectorAll(".tip-list li")[1], tipLi, "the atlas 注意点 is the same element");
});

test("× in a card (detail): a 注意点 twice on an atlas card loses one line; the second of two own examples with the same French goes, the first stays", async () => {
  const fake = evictingAtlas([testEntry("jia", "jia", "甲", { tip: "甲\n甲\n乙" })]);
  render(<Shell base={fake.atlas} id="jia" mode="detail" />);
  await frame();
  const tipTexts = () => [...document.querySelectorAll(".tip-list li")].map((li) => li.textContent);
  assert.deepEqual(tipTexts(), ["甲", "甲", "乙"]);
  act(() => fireEvent.click(document.querySelectorAll<HTMLElement>(".tip-list li .own-rm")[1]));
  await frame();
  assert.deepEqual(tipTexts(), ["甲", "乙"], "one 甲 left on the card");
  assert.equal(store.get().progress.edits?.jia?.tip, "甲\n乙");

  const two = [{ fr: "Bonjour !", zh: "您好！" }, { fr: "Bonjour !", zh: "早上好！" }];
  for (const kind of ["atlas", "own"] as const) {
    cleanup();
    resetProgress();
    let id = "bonjour";
    if (kind === "own") id = createCustomWord({ w: "bonjour", pos: "interj.", zh: "你好", ex: two });
    // the edit form keeps both (one French, two translations)
    else setWordEdit(id, { ex: two });
    const ex = kind === "own" ? () => store.get().progress.custom?.[id]?.ex : () => store.get().progress.edits?.[id]?.ex;
    assert.deepEqual(ex(), two, kind);
    const atlas = evictingAtlas([testEntry("bonjour", "bonjour", "你好")]);
    render(<Shell base={atlas.atlas} id={id} mode="detail" />);
    await frame();
    const shown = () => [...document.querySelectorAll(".examples .ex-zh")].map((p) => p.textContent);
    assert.deepEqual(shown(), ["您好！", "早上好！"], kind);
    act(() => fireEvent.click(screen.getByRole("button", { name: "删除例句 2" })));
    await frame();
    assert.deepEqual(shown(), ["您好！"], `${kind}: the second example is gone from the card`);
    assert.deepEqual(ex(), [two[0]], `${kind}: and from the store`);
  }
});

test("× in a card fuller than a part may be stored: the atlas line stays, the store is untouched and a toast names the full part; an own near word still goes", async () => {
  const fake = evictingAtlas([testEntry("plein", "plein", "满的", { syn: ["rempli"], tip: "词库提示" })]);
  const own = Array.from({ length: 12 }, (_, i) => ({ syn: `mien${i + 1}` }));
  render(
    <>
      <Shell base={fake.atlas} id="plein" mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  act(() => void addManyToCard("plein", own, fake.atlas.peek("plein")));
  await frame();
  const tipTexts = () => [...document.querySelectorAll(".tip-list li")].map((li) => li.textContent);
  const synCount = () => document.querySelectorAll(".rel-item").length;
  assert.deepEqual(tipTexts(), ["词库提示"]);
  assert.equal(synCount(), 13);
  const before = store.get().progress;
  act(() => fireEvent.click(document.querySelector<HTMLElement>(".tip-list li .own-rm")!));
  await frame();
  assert.deepEqual(tipTexts(), ["词库提示"], "the atlas line is still on the card");
  assert.equal(synCount(), 13, "no near word lost");
  assert.equal(store.get().progress, before, "nothing stored");
  assert.match(document.querySelector(".toast-warn")?.textContent ?? "", /近义词超过单栏上限/);

  // an own near word comes off; the card is not replaced
  const mine = [...document.querySelectorAll<HTMLElement>(".rel-item")].find((x) => x.textContent?.includes("mien12"))!;
  act(() => fireEvent.click(mine.querySelector<HTMLElement>(".own-rm")!));
  await frame();
  assert.equal(synCount(), 12);
  assert.equal(store.get().progress.edits?.plein?.syn?.length, 11);
  assert.equal(store.get().progress.edits?.plein?.replaceContent, undefined);
  // and now the atlas line can go
  act(() => fireEvent.click(document.querySelector<HTMLElement>(".tip-list li .own-rm")!));
  await frame();
  assert.deepEqual(tipTexts(), []);
  assert.equal(synCount(), 12);
});

/** The latest warning shown (toasts from an earlier test may still be up). */
const lastWarn = () => [...document.querySelectorAll(".toast-warn")].at(-1)?.textContent ?? "";

/** A card fuller than may be stored: 12 near words of the learner's own besides the atlas's (13 on the card). */
async function fullCard() {
  const fake = evictingAtlas([testEntry("plein", "plein", "满的", { syn: ["rempli"], tip: "词库提示", col: ["plein de｜很多"] })]);
  render(
    <>
      <Shell base={fake.atlas} id="plein" mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  act(() => void addManyToCard("plein", Array.from({ length: 12 }, (_, i) => ({ syn: `mien${i + 1}` })), fake.atlas.peek("plein")));
  await frame();
  return fake;
}

test("WordForm on a full card: 保存并继续改 and 保存 with only the meaning and an example changed lose nothing", async () => {
  await fullCard();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  typeIn(screen.getByLabelText("义项 1 的中文"), "充满的");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  let edit = store.get().progress.edits?.plein;
  assert.equal(edit?.zh, "充满的");
  assert.equal(edit?.syn?.length, 12, "every own near word kept");
  assert.equal(edit?.replaceContent, undefined, "the card is not replaced");
  assert.ok(document.querySelector(".word-form"), "still open");

  typeIn(document.querySelector<HTMLInputElement>(".wf-example input[lang=fr]")!, "Le verre est plein.");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  edit = store.get().progress.edits?.plein;
  assert.equal(document.querySelector(".word-form"), null, "closed after 保存");
  assert.deepEqual(edit?.ex, [{ fr: "Le verre est plein.", zh: "" }]);
  assert.equal(edit?.syn?.length, 12, "every own near word kept");
  assert.equal(edit?.replaceContent, undefined);
  assert.equal(document.querySelectorAll(".rel-item").length, 13, "13 near words on the card");
});

test("WordForm on a full card: a changed 注意点 or collocation that cannot be stored whole saves nothing, and says which part is full", async () => {
  await fullCard();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  typeIn(screen.getByLabelText("义项 1 的中文"), "充满的");
  typeIn(document.querySelector<HTMLTextAreaElement>(".wf-note-input")!, "词库提示\n我的提示");
  const before = store.get().progress;
  for (const name of ["保存并继续改", "保存"]) {
    fireEvent.click(screen.getByRole("button", { name }));
    await frame();
    assert.equal(store.get().progress, before, `${name}: nothing stored`);
    assert.ok(document.querySelector(".word-form"), `${name}: the form stays open`);
    assert.match(lastWarn(), /近义词超出卡片能存的数量或长度，未保存/, `${name}: the full part is named`);
  }
  assert.equal(document.querySelectorAll(".rel-item").length, 13, "nothing lost on the card");
});

test("WordForm: a changed 注意点 too long for the card as a whole saves nothing", async () => {
  const fake = evictingAtlas([testEntry("long", "long", "长的", { tip: "词".repeat(700) })]);
  render(
    <>
      <Shell base={fake.atlas} id="long" mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  act(() => void addToCard("long", { tip: "我".repeat(600) }, fake.atlas.peek("long")));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  // the note shown in the form is the card's (own and atlas lines, 1302 characters): one character is taken off
  // (保存并继续改: the browser's own check of the text box's length does not stop it)
  const note = document.querySelector<HTMLTextAreaElement>(".wf-note-input")!;
  assert.equal(note.value.length, 1302);
  typeIn(note, note.value.slice(1));
  const before = store.get().progress;
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.equal(store.get().progress, before, "nothing stored");
  assert.match(lastWarn(), /注意点超出卡片能存的数量或长度/);
  assert.equal(store.get().progress.edits?.long?.tip, "我".repeat(600), "the own 注意点 is whole");
});

test("× on an atlas line while the card loads again: what was added meanwhile stays (the card as it is now, not the copy shown)", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站", { tip: "词库提示", col: ["faire un site｜建网站"] })]);
  render(
    <>
      <Shell base={fake.atlas} id="site" mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  fake.evict("site");
  fake.hold();
  // added while the chunk loads again: the card on the screen is still the copy from before
  act(() => void addToCard("site", { col: "site web｜网站" }));
  await frame();
  assert.ok(document.querySelector(".tip-list li .own-rm"));
  act(() => fireEvent.click(document.querySelector<HTMLElement>(".tip-list li .own-rm")!));
  await frame();
  fake.release();
  await frame();
  const edit = store.get().progress.edits?.site;
  assert.equal(edit?.replaceContent, true, "the atlas line made the card's content its own");
  assert.deepEqual(edit?.col, ["site web｜网站", "faire un site｜建网站"], "the collocation added meanwhile is kept");
  assert.equal(edit?.tip, undefined, "the atlas line is gone");
  const text = document.querySelector(".entry")?.textContent ?? "";
  assert.ok(text.includes("site web"), "on the card once it has loaded");
  assert.ok(!text.includes("词库提示"));
});

test("× on an atlas line while the card loads again, the card filled meanwhile: nothing is cut, a toast names the full part", async () => {
  const fake = evictingAtlas([testEntry("plein", "plein", "满的", { syn: ["rempli"], tip: "词库提示" })]);
  render(
    <>
      <Shell base={fake.atlas} id="plein" mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  const stale = fake.atlas.peek("plein");
  fake.evict("plein");
  fake.hold();
  act(() => void addManyToCard("plein", Array.from({ length: 12 }, (_, i) => ({ syn: `mien${i + 1}` })), stale));
  await frame();
  const before = store.get().progress;
  act(() => fireEvent.click(document.querySelector<HTMLElement>(".tip-list li .own-rm")!));
  await frame();
  assert.equal(store.get().progress, before, "nothing stored");
  assert.match(lastWarn(), /近义词超过单栏上限/);
  fake.release();
  await frame();
  assert.equal(store.get().progress.edits?.plein?.syn?.length, 12, "the near words added meanwhile are all kept");
  assert.equal(document.querySelectorAll(".rel-item").length, 13);
});

/* ---------- WordForm kept open while × changes the card; 一键 AI 补全 on a card fuller than it may be stored ---------- */

const formCols = () => [...document.querySelectorAll<HTMLInputElement>(".word-form .wf-col input[lang=fr]")].map((x) => x.value).filter(Boolean);
const formNote = () => document.querySelector<HTMLTextAreaElement>(".wf-note-input")!;

async function detailCard(entry: Entry) {
  const fake = evictingAtlas([entry]);
  render(
    <>
      <Shell base={fake.atlas} id={entry.id} mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  return fake;
}

test("WordForm kept open: an atlas collocation taken off with × leaves the form too, and a later save of the 注意点 only does not bring it back", async () => {
  await detailCard(testEntry("site", "site", "网站", { col: ["faire un site｜建网站"], tip: "词库提示" }));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  assert.deepEqual(formCols(), ["faire un site"], "the card's collocation is in the form");
  act(() => fireEvent.click(document.querySelector<HTMLElement>(".entry .collocations li .own-rm")!));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.col ?? [], [], "off the card");
  assert.deepEqual(formCols(), [], "and out of the form");

  typeIn(formNote(), "词库提示\n我的提示");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  let edit = store.get().progress.edits?.site;
  assert.equal(edit?.tip, "词库提示\n我的提示", "the changed 注意点 is saved");
  assert.deepEqual(edit?.col ?? [], [], "the collocation taken off stays off");
  assert.equal(document.querySelector(".entry .collocations"), null, "not back on the card");

  // 保存 as well
  typeIn(formNote(), "我的提示");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  edit = store.get().progress.edits?.site;
  assert.equal(edit?.tip, "我的提示");
  assert.deepEqual(edit?.col ?? [], []);
});

test("WordForm kept open: an atlas 注意点 taken off with × leaves the form too, and a later save of the collocations only does not bring it back", async () => {
  await detailCard(testEntry("site", "site", "网站", { col: ["faire un site｜建网站"], tip: "词库提示" }));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  assert.equal(formNote().value, "词库提示");
  act(() => fireEvent.click(document.querySelector<HTMLElement>(".tip-list li .own-rm")!));
  await frame();
  assert.equal(store.get().progress.edits?.site?.tip, undefined, "off the card");
  assert.equal(formNote().value, "", "and out of the form");

  typeIn(document.querySelector<HTMLInputElement>(".word-form .wf-col input[lang=fr]")!, "créer un site");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  const edit = store.get().progress.edits?.site;
  assert.deepEqual(edit?.col, ["créer un site｜建网站"], "the changed collocation is saved");
  assert.equal(edit?.tip, undefined, "the 注意点 taken off stays off");
  assert.equal(document.querySelector(".entry .tip-list"), null, "not back on the card");
});

/** A text AI answering 一键 AI 补全: the card's meanings, then `extras` for its collocations and 注意点. */
function fillService(extras: { col: { fr: string; zh: string }[]; tips: string[] }) {
  const card = { fam: [], valid: true, fix: "", ipa: "", senses: [{ pos: "adj.", zh: "满的", example: "", exampleZh: "" }] };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("chat/completions")) return new Response("no", { status: 404 });
    const body = String(init?.body ?? "{}");
    const content = JSON.stringify(body.includes("alreadyOnCard") ? extras : card);
    if ((JSON.parse(body) as { stream?: boolean }).stream)
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

async function aiFillAll() {
  fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
  await waitFor(() => assert.ok([...document.querySelectorAll(".toast")].some((t) => /一键补全完成|文字已填写/.test(t.textContent ?? ""))));
  await frame();
}

const atlasCols = ["plein de｜很多", "plein air｜户外", "en plein jour｜大白天", "plein temps｜全职"];
const ownCols = ["faire le plein｜加满油", "plein pot｜全速", "à plein régime｜全速运转", "battre son plein｜达到高潮", "plein emploi｜充分就业"];

for (const [name, extras] of [
  ["empty", { col: [], tips: [] }],
  ["new ones", { col: [{ fr: "plein sud", zh: "朝南" }], tips: ["注意：plein 后接 de。"] }],
] as const) {
  test(`一键 AI 补全 on a card whose 注意点 and collocations are fuller than it may be stored (AI gives ${name}): nothing in the form is cut`, async () => {
    setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
    fillService({ col: [...extras.col], tips: [...extras.tips] });
    await detailCard(testEntry("plein", "plein", "满的", { tip: "词".repeat(700), col: atlasCols }));
    act(() => setWordEdit("plein", { tip: "我".repeat(600), col: ownCols }));
    await frame();
    const before = store.get().progress.edits?.plein;
    fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
    assert.equal(formNote().value.length, 1302);
    assert.equal(formCols().length, 9);
    await aiFillAll();
    assert.equal(formNote().value.length, 1302, "the 注意点 is whole: nothing cut, the new line did not fit");
    assert.equal(formCols().length, 9, "every collocation still there, none added to a full list");
    fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
    await frame();
    const edit = store.get().progress.edits?.plein;
    assert.equal(edit?.replaceContent, undefined, "collocations and 注意点 not written over");
    assert.equal(edit?.tip, before?.tip, "the own 注意点 is whole");
    assert.deepEqual(edit?.col, before?.col, "the own collocations are whole");
  });
}

test("一键 AI 补全 adding to one part of a card whose other part is too full: saving is refused and nothing is lost", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  // the 注意点 too long as a whole, the collocations with room: the AI's collocation goes in
  fillService({ col: [{ fr: "plein sud", zh: "朝南" }], tips: ["注意：plein 后接 de。"] });
  await detailCard(testEntry("plein", "plein", "满的", { tip: "词".repeat(700), col: ["plein de｜很多"] }));
  act(() => void addToCard("plein", { tip: "我".repeat(600) }, undefined));
  await frame();
  const own = store.get().progress.edits?.plein;
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  await aiFillAll();
  assert.deepEqual(formCols(), ["plein de", "plein sud"], "the AI's collocation added after the card's");
  assert.equal(formNote().value.length, 1302, "the 注意点 is whole");
  const before = store.get().progress;
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.equal(store.get().progress, before, "nothing stored");
  assert.match(lastWarn(), /注意点超出卡片能存的数量或长度，未保存/);
  assert.deepEqual(store.get().progress.edits?.plein, own, "the card's own parts are whole");
  assert.equal(formNote().value.length, 1302, "the form keeps every line");
});

test("一键 AI 补全 adding a 注意点 to a card whose collocations are too many: saving is refused and no collocation is lost", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  fillService({ col: [{ fr: "plein sud", zh: "朝南" }], tips: ["注意：plein 后接 de。"] });
  await detailCard(testEntry("plein", "plein", "满的", { tip: "词库提示", col: atlasCols }));
  act(() => setWordEdit("plein", { col: ownCols }));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  await aiFillAll();
  assert.equal(formCols().length, 9, "no collocation added to a full list, none cut");
  assert.equal(formNote().value, "词库提示\n注意：plein 后接 de。", "the AI's 注意点 added after the card's");
  const before = store.get().progress;
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.equal(store.get().progress, before, "nothing stored");
  assert.match(lastWarn(), /常用搭配超出卡片能存的数量或长度，未保存/);
  assert.deepEqual(store.get().progress.edits?.plein?.col, ownCols, "every own collocation kept");
});

/* ---------- WordForm: a full list is refused at saving, never cut; examples taken off or put back on the card; the family left alone ---------- */

const formExamples = () => [...document.querySelectorAll<HTMLInputElement>(".word-form .wf-example:not(.wf-col) input[lang=fr]")].map((x) => x.value);
const formMore = () => [...document.querySelectorAll<HTMLInputElement>(".word-form .wf-extra-sense input")].map((x) => x.value);
const own4 = Array.from({ length: 4 }, (_, i) => ({ fr: `Phrase ${i + 1}.`, zh: `句子${i + 1}` }));
const own5Senses = Array.from({ length: 5 }, (_, i) => ({ pos: "n.m.", zh: `意思${i + 1}` }));

/** A row added at the foot of the form's examples (再加一条例句), with this French. */
function draftExample(fr: string) {
  fireEvent.click(screen.getByRole("button", { name: /再加一条例句/ }));
  const rows = document.querySelectorAll<HTMLInputElement>(".word-form .wf-example input[lang=fr]");
  typeIn(rows[rows.length - 1], fr);
}

/** A meaning added at the foot of the form's further meanings (再加一个意思), with this Chinese. */
function draftSense(zh: string) {
  fireEvent.click(screen.getByRole("button", { name: /再加一个意思/ }));
  const rows = document.querySelectorAll<HTMLInputElement>(".word-form .wf-extra-sense input");
  typeIn(rows[rows.length - 1], zh);
}

/** Both save buttons are refused: nothing stored, the form open and whole, a toast naming the full part. */
async function bothRefused(part: RegExp) {
  for (const name of ["保存并继续改", "保存"]) {
    const before = store.get().progress;
    fireEvent.click(screen.getByRole("button", { name }));
    await frame();
    assert.equal(store.get().progress, before, `${name}: nothing stored`);
    assert.ok(document.querySelector(".word-form"), `${name}: the form stays open`);
    assert.match(lastWarn(), part, `${name}: the full part is named`);
  }
}

test("WordForm (atlas word): an example 加到卡片 added while a 5th one is being written in the form is not cut at saving: refused until one row goes", async () => {
  const fake = await detailCard(testEntry("site", "site", "网站"));
  act(() => setWordEdit("site", { ex: own4 }));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  draftExample("Mon brouillon.");
  // the AI explanation adds one: the card had 4, so it goes in
  act(() => void addToCard("site", { ex: { fr: "Phrase IA.", zh: "AI 句子" } }, fake.atlas.peek("site")));
  await frame();
  assert.equal(store.get().progress.edits?.site?.ex?.length, 5, "the card took it");
  assert.deepEqual(formExamples(), [...own4.map((x) => x.fr), "Mon brouillon.", "Phrase IA."], "the form has the draft and the added one: 6 rows");
  await bothRefused(/例句超出卡片能存的数量或长度，未保存/);
  assert.deepEqual(formExamples(), [...own4.map((x) => x.fr), "Mon brouillon.", "Phrase IA."], "every row is still in the form");
  assert.equal(store.get().progress.edits?.site?.ex?.at(-1)?.fr, "Phrase IA.", "the added example is still on the card");

  // one row taken off: saved, the draft and the added one both kept
  fireEvent.click(screen.getAllByRole("button", { name: "删除这条例句" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(document.querySelector(".word-form"), null, "saved and closed");
  assert.deepEqual(store.get().progress.edits?.site?.ex?.map((x) => x.fr), ["Phrase 2.", "Phrase 3.", "Phrase 4.", "Mon brouillon.", "Phrase IA."]);
});

test("WordForm (atlas word): a meaning 加到卡片 added while a 6th one is being written in the form is not cut at saving: refused until one row goes", async () => {
  const fake = await detailCard(testEntry("site", "site", "网站"));
  act(() => setWordEdit("site", { senses: own5Senses }));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  draftSense("我写的意思");
  act(() => void addToCard("site", { sense: { pos: "n.m.", zh: "AI 意思" } }, fake.atlas.peek("site")));
  await frame();
  assert.equal(store.get().progress.edits?.site?.senses?.length, 6, "the card took it");
  assert.deepEqual(formMore(), [...own5Senses.map((x) => x.zh), "我写的意思", "AI 意思"], "7 meanings in the form");
  await bothRefused(/我加的意思超出卡片能存的数量或长度，未保存/);
  assert.deepEqual(formMore(), [...own5Senses.map((x) => x.zh), "我写的意思", "AI 意思"], "every meaning is still in the form");

  fireEvent.click(screen.getAllByRole("button", { name: "删除这个意思" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.ok(document.querySelector(".word-form"), "saved, the form stays open");
  assert.deepEqual(store.get().progress.edits?.site?.senses?.map((x) => x.zh), ["意思2", "意思3", "意思4", "意思5", "我写的意思", "AI 意思"]);
});

test("WordForm (own word): an example and a meaning 加到卡片 added while the form fills its last rows are not cut at saving (保存并继续改 and 保存)", async () => {
  const fake = evictingAtlas([testEntry("site", "site", "网站")]);
  let id = "";
  act(() => {
    id = createCustomWord({ w: "truc", pos: "n.m.", zh: "东西", ex: own4, senses: own5Senses });
  });
  render(
    <>
      <Shell base={fake.atlas} id={id} mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  draftExample("Mon brouillon.");
  draftSense("我写的意思");
  act(() => {
    addToCard(id, { ex: { fr: "Phrase IA.", zh: "AI 句子" } });
    addToCard(id, { sense: { pos: "n.m.", zh: "AI 意思" } });
  });
  await frame();
  const word = store.get().progress.custom?.[id];
  assert.equal(word?.ex?.length, 5);
  assert.equal(word?.senses?.length, 6);
  assert.equal(formExamples().length, 6);
  assert.equal(formMore().length, 7);
  await bothRefused(/例句、其他意思超出卡片能存的数量或长度，未保存/);
  assert.equal(store.get().progress.custom?.[id], word, "the word is as it was");

  fireEvent.click(screen.getAllByRole("button", { name: "删除这条例句" })[0]);
  await bothRefused(/其他意思超出卡片能存的数量或长度，未保存/);
  fireEvent.click(screen.getAllByRole("button", { name: "删除这个意思" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const saved = store.get().progress.custom?.[id];
  assert.deepEqual(saved?.ex?.map((x) => x.fr), ["Phrase 2.", "Phrase 3.", "Phrase 4.", "Mon brouillon.", "Phrase IA."]);
  assert.deepEqual(saved?.senses?.map((x) => x.zh), ["意思2", "意思3", "意思4", "意思5", "我写的意思", "AI 意思"]);
});

const twoAtlasExamples = () =>
  testEntry("site", "site", "网站", {
    ex: [
      { en: "Le site est beau.", zh: "这个地方很美。" },
      { en: "Un site web.", zh: "一个网站。" },
    ],
  });
const formExOff = () => [...document.querySelectorAll(".wf-orig-ex li")].map((li) => li.classList.contains("is-off"));

test("WordForm open: an atlas example taken off with × on the card stays off after a save of the meaning only", async () => {
  await detailCard(twoAtlasExamples());
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  act(() => fireEvent.click(screen.getByRole("button", { name: "删除例句 1" })));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.hideEx, [0]);
  assert.deepEqual(formExOff(), [true, false], "the form shows it off too");
  typeIn(screen.getByLabelText("义项 1 的中文"), "网址");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.hideEx, [0], "not brought back");
  assert.equal(store.get().progress.edits?.site?.zh, "网址");
});

test("WordForm open: atlas examples put back with 恢复 on the card stay on after a save of the meaning only", async () => {
  await detailCard(twoAtlasExamples());
  act(() => setWordEdit("site", { hideEx: [0] }));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  assert.deepEqual(formExOff(), [true, false]);
  act(() => fireEvent.click(screen.getByRole("button", { name: "恢复" })));
  await frame();
  assert.equal(store.get().progress.edits?.site?.hideEx, undefined);
  assert.deepEqual(formExOff(), [false, false], "the form shows it back too");
  typeIn(screen.getByLabelText("义项 1 的中文"), "网址");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.equal(store.get().progress.edits?.site?.hideEx, undefined, "not taken off again");
});

test("WordForm open: × on the card's first atlas example and 去掉这句 on the second in the form are both kept by the save", async () => {
  await detailCard(twoAtlasExamples());
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  const second = document.querySelectorAll(".wf-orig-ex li")[1];
  fireEvent.click(second.querySelector<HTMLButtonElement>("button")!);
  assert.deepEqual(formExOff(), [false, true], "taken off in the form (not saved yet)");
  act(() => fireEvent.click(screen.getByRole("button", { name: "删除例句 1" })));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.hideEx, [0]);
  assert.deepEqual(formExOff(), [true, true], "the card's change and the form's both shown");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.hideEx, [0, 1]);
});

const siteFamily = { id: "vacance", name: "vacance", zh: "假期", words: ["vacance", "vacancier"], examples: ["vacancier"] };

test("WordForm (atlas word, no family of its own): saved before the proposed families load, the family stays unset and the group is still proposed", async () => {
  const fake = await detailCard(testEntry("vacance", "vacance", "假期"));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  typeIn(screen.getByLabelText("义项 1 的中文"), "假日");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.equal(store.get().progress.edits?.vacance?.zh, "假日");
  assert.equal(store.get().progress.edits?.vacance?.fam, undefined, "no empty family written");

  act(() => setBaseFamiliesForTest([siteFamily]));
  await frame();
  assert.ok(familiesFor(fake.atlas, store.get().progress).some((f) => f.id === "vacance"), "the proposed group is still the word's");
  assert.equal((screen.getByLabelText("同族词法语 1") as HTMLInputElement).value, "vacancier", "the form shows the proposed group");
  typeIn(screen.getByLabelText("义项 1 的中文"), "休假");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(store.get().progress.edits?.vacance?.fam, undefined, "saving the meaning again writes no family either");
  assert.ok(familiesFor(fake.atlas, store.get().progress).some((f) => f.id === "vacance"));
});

test("WordForm (atlas word): every family word deleted in the form is stored as an empty family, and stays so after a save of the meaning only", async () => {
  setBaseFamiliesForTest([{ id: "site", name: "site", zh: "网站", words: ["site"], examples: ["situer"] }]);
  const fake = await detailCard(testEntry("site", "site", "网站", { fam: ["situer｜位于"] }));
  assert.ok(familiesFor(fake.atlas, store.get().progress).some((f) => f.id === "site"));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  fireEvent.click(screen.getByRole("button", { name: "删除同族词 1" }));
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, [], "the family cleared");
  assert.ok(!familiesFor(fake.atlas, store.get().progress).some((f) => f.id === "site"), "the proposed group goes");

  typeIn(screen.getByLabelText("义项 1 的中文"), "网址");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, [], "still cleared");
  assert.equal(store.get().progress.edits?.site?.zh, "网址");
});

test("WordForm open: a built-in family word taken off with × on the card leaves the form, and a save of the meaning only does not bring it back", async () => {
  await detailCard(testEntry("site", "site", "网站", { fam: ["situer｜位于", "sitologie｜饮食学"] }));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  assert.equal((screen.getByLabelText("同族词法语 2") as HTMLInputElement).value, "sitologie");
  const situer = [...document.querySelectorAll<HTMLElement>(".entry .rel-item")].find((x) => x.textContent?.includes("situer"))!;
  act(() => fireEvent.click(situer.querySelector<HTMLElement>(".own-rm")!));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, ["sitologie｜饮食学"]);
  assert.equal((screen.getByLabelText("同族词法语 1") as HTMLInputElement).value, "sitologie", "the form follows the card");
  assert.equal(screen.queryByLabelText("同族词法语 2"), null);

  typeIn(screen.getByLabelText("义项 1 的中文"), "网址");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, ["sitologie｜饮食学"], "not brought back");
  assert.ok(![...document.querySelectorAll(".entry .rel-item")].some((x) => x.textContent?.includes("situer")), "not back on the card");
});

test("一键 AI 补全 on a form with more examples than a card holds cuts none, leaves the built-in family unset, and saving waits for one row to go", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  fillService({ col: [], tips: [] });
  const fake = await detailCard(testEntry("site", "site", "网站", { fam: ["situer｜位于"] }));
  act(() => setWordEdit("site", { ex: own4 }));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  draftExample("Mon brouillon.");
  act(() => void addToCard("site", { ex: { fr: "Phrase IA.", zh: "AI 句子" } }, fake.atlas.peek("site")));
  await frame();
  assert.equal(formExamples().length, 6);
  await aiFillAll();
  assert.deepEqual(formExamples(), [...own4.map((x) => x.fr), "Mon brouillon.", "Phrase IA."], "no example cut by the AI's filling");
  await bothRefused(/例句超出卡片能存的数量或长度，未保存/);
  fireEvent.click(screen.getAllByRole("button", { name: "删除这条例句" })[0]);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const edit = store.get().progress.edits?.site;
  assert.equal(edit?.ex?.length, 5);
  assert.ok(edit?.ex?.some((x) => x.fr === "Phrase IA."));
  assert.equal(edit?.fam, undefined, "the AI proposed no family word: the built-in family is not written over");
});

/* ---------- WordForm: aiFill late response preserves concurrent card additions; long family glosses preserved & over-limit refused ---------- */

function sseOrJson(body: string, payload: unknown) {
  const content = JSON.stringify(payload);
  if ((JSON.parse(body) as { stream?: boolean }).stream)
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
}

test("一键 AI 补全 while fillCard is in flight: examples, senses and collocations added via 加到卡片 meanwhile are preserved in form and store", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  let releaseFill!: () => void;
  let fillStarted!: () => void;
  const fillWait = new Promise<void>((r) => {
    releaseFill = r;
  });
  const fillReady = new Promise<void>((r) => {
    fillStarted = r;
  });
  let extrasHave: string[] = [];
  const card = {
    fam: [],
    valid: true,
    fix: "",
    ipa: "",
    senses: [
      { pos: "n.m.", zh: "网站", example: "Ce site est utile.", exampleZh: "这个网站很有用。" },
      { pos: "n.m.", zh: "工地", example: "Le site ouvre demain.", exampleZh: "工地明天开工。" },
    ],
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("chat/completions")) return new Response("no", { status: 404 });
    const body = String(init?.body ?? "{}");
    if (body.includes("alreadyOnCard")) {
      const parsed = JSON.parse(body) as { messages?: { content?: string }[] };
      const userMsg = parsed.messages?.at(-1)?.content ?? "{}";
      extrasHave = (JSON.parse(userMsg) as { alreadyOnCard?: string[] }).alreadyOnCard ?? [];
      return sseOrJson(body, { col: [{ fr: "site officiel", zh: "官方网站" }], tips: [] });
    }
    fillStarted();
    await fillWait;
    return sseOrJson(body, card);
  }) as typeof fetch;

  const fake = await detailCard(testEntry("site", "site", "网站"));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
  await fillReady;

  // while fillCard is still awaiting, 加到卡片 adds an example, a meaning and a collocation to the card
  act(() => {
    addToCard("site", { ex: { fr: "Le site marche bien.", zh: "网站运行良好。" } }, fake.atlas.peek("site"));
    addToCard("site", { sense: { pos: "n.m.", zh: "场所" } }, fake.atlas.peek("site"));
    addToCard("site", { col: "site web｜网站" }, fake.atlas.peek("site"));
  });
  await frame();
  assert.ok(formExamples().includes("Le site marche bien."), "external example synced into form before fillCard resolves");
  assert.ok(formMore().includes("场所"), "external sense synced into form before fillCard resolves");
  assert.ok(formCols().includes("site web"), "external collocation synced into form before fillCard resolves");

  releaseFill();
  await waitFor(() => assert.ok([...document.querySelectorAll(".toast")].some((t) => /一键补全完成|文字已填写/.test(t.textContent ?? ""))));
  await frame();

  assert.deepEqual(formExamples(), ["Le site marche bien.", "Ce site est utile.", "Le site ouvre demain."], "external and AI examples both kept");
  assert.deepEqual(formMore(), ["场所", "工地"], "external and AI senses both kept");
  assert.ok(extrasHave.includes("site web"), "suggestExtras sees collocation added while fillCard was in flight");

  // 保存并继续改 keeps both external and AI items
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  let edit = store.get().progress.edits?.site;
  assert.deepEqual(edit?.ex?.map((x) => x.fr), ["Le site marche bien.", "Ce site est utile.", "Le site ouvre demain."]);
  assert.deepEqual(edit?.senses?.map((x) => x.zh), ["场所", "工地"]);

  // 保存 closes and keeps everything intact
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(document.querySelector(".word-form"), null);
  edit = store.get().progress.edits?.site;
  assert.deepEqual(edit?.ex?.map((x) => x.fr), ["Le site marche bien.", "Ce site est utile.", "Le site ouvre demain."]);
  assert.deepEqual(edit?.senses?.map((x) => x.zh), ["场所", "工地"]);
});

test("AI 填写意思和例句 (!all) & 一键 AI 补全 (custom): concurrent external additions, learner-typed zh/ipa, and re-fill replacement all work without stale closures", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  let releaseFill: (() => void) | null = null;
  let fillStarted: (() => void) | null = null;
  let fillTurn = 0;
  let extrasMeaning = "";
  const cards = [
    {
      fam: [],
      valid: true,
      fix: "",
      ipa: "sit",
      senses: [
        { pos: "n.m.", zh: "网站", example: "AI v1.", exampleZh: "AI 例句1" },
        { pos: "n.m.", zh: "遗址", example: "", exampleZh: "" },
      ],
    },
    {
      fam: [],
      valid: true,
      fix: "",
      ipa: "sit",
      senses: [
        { pos: "n.m.", zh: "网站", example: "AI v2.", exampleZh: "AI 例句2" },
        { pos: "n.m.", zh: "工地", example: "", exampleZh: "" },
      ],
    },
  ];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("chat/completions")) return new Response("no", { status: 404 });
    const body = String(init?.body ?? "{}");
    if (body.includes("alreadyOnCard")) {
      const parsed = JSON.parse(body) as { messages?: { content?: string }[] };
      extrasMeaning = (JSON.parse(parsed.messages?.at(-1)?.content ?? "{}") as { meaning?: string }).meaning ?? "";
      return sseOrJson(body, { col: [], tips: [] });
    }
    const payload = cards[Math.min(fillTurn++, cards.length - 1)];
    if (fillStarted) {
      const s = fillStarted;
      fillStarted = null;
      s();
    }
    if (releaseFill) {
      await new Promise<void>((r) => {
        const done = releaseFill!;
        releaseFill = () => {
          done();
          r();
        };
      });
    }
    return sseOrJson(body, payload);
  }) as typeof fetch;

  const fake = evictingAtlas([testEntry("autre", "autre", "其他")]);
  let id = "";
  act(() => {
    id = createCustomWord({ w: "site", pos: "n.m.", zh: "网站" });
  });
  render(
    <>
      <Shell base={fake.atlas} id={id} mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));

  // First !all fill writes "遗址" and "AI v1."
  fireEvent.click(screen.getByRole("button", { name: "AI 填写意思和例句" }));
  await waitFor(() => assert.deepEqual(formMore(), ["遗址"]));
  assert.deepEqual(formExamples(), ["AI v1."]);

  // Second !all fill is delayed; while in flight, external addToCard adds a sense and an example
  let unlock!: () => void;
  const started = new Promise<void>((r) => {
    fillStarted = r;
  });
  releaseFill = () => {};
  const gate = new Promise<void>((r) => {
    unlock = r;
  });
  const baseFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body ?? "{}");
    if (String(input).includes("chat/completions") && !body.includes("alreadyOnCard")) {
      fillStarted?.();
      fillStarted = null;
      await gate;
      return sseOrJson(body, cards[1]);
    }
    return baseFetch(input, init);
  }) as typeof fetch;

  fireEvent.click(screen.getByRole("button", { name: "不满意？让 AI 重新填写" }));
  await started;
  act(() => {
    addToCard(id, { ex: { fr: "Phrase externe.", zh: "外部例句" } });
    addToCard(id, { sense: { pos: "n.m.", zh: "场所" } });
  });
  await frame();
  assert.deepEqual(formMore(), ["遗址", "场所"]);
  assert.deepEqual(formExamples(), ["AI v1.", "Phrase externe."]);

  unlock();
  await waitFor(() => assert.deepEqual(formMore(), ["场所", "工地"]));
  assert.deepEqual(formExamples(), ["Phrase externe.", "AI v2."], "AI v1 replaced while external example stays");

  // Test zhNow / ipaNow during delayed 一键 AI 补全 (all = true): user types zh and ipa while in flight
  const zhInput = screen.getByPlaceholderText("例如 律师；牛油果") as HTMLInputElement;
  const ipaInput = screen.getByPlaceholderText("avɔka") as HTMLInputElement;
  typeIn(zhInput, "");
  typeIn(ipaInput, "");
  let unlockAll!: () => void;
  const startedAll = new Promise<void>((r) => {
    fillStarted = r;
  });
  const gateAll = new Promise<void>((r) => {
    unlockAll = r;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body = String(init?.body ?? "{}");
    if (String(input).includes("chat/completions") && !body.includes("alreadyOnCard")) {
      fillStarted?.();
      fillStarted = null;
      await gateAll;
      return sseOrJson(body, { fam: [], valid: true, fix: "", ipa: "ai-ipa", senses: [{ pos: "n.m.", zh: "AI主释义", example: "", exampleZh: "" }] });
    }
    return baseFetch(input, init);
  }) as typeof fetch;

  fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
  await startedAll;
  typeIn(zhInput, "手写主释义");
  typeIn(ipaInput, "my-ipa");
  unlockAll();
  await waitFor(() => assert.ok([...document.querySelectorAll(".toast")].some((t) => /一键补全完成/.test(t.textContent ?? ""))));
  await frame();
  assert.equal(zhInput.value, "手写主释义", "learner-typed zh during fillCard wait is not overwritten");
  assert.equal(ipaInput.value, "my-ipa", "learner-typed ipa during fillCard wait is not overwritten");
  assert.equal(extrasMeaning, "手写主释义", "suggestExtras uses latest zh typed during wait");

  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const saved = store.get().progress.custom?.[id];
  assert.equal(saved?.zh, "手写主释义");
  assert.equal(saved?.ipa, "my-ipa");
  assert.deepEqual(saved?.senses?.map((x) => x.zh), ["场所", "工地"]);
  assert.deepEqual(saved?.ex?.map((x) => x.fr), ["Phrase externe.", "AI v2."]);
});

test("WordForm: a 50-char family Chinese gloss added via 加到卡片 stays whole across manual save, AI 补充词族, 一键 AI 补全, and WikiImport", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  const longZh = "意".repeat(50);
  const fake = await detailCard(testEntry("site", "site", "网站"));
  act(() => {
    addToCard("site", { fam: `situer (${longZh})` }, fake.atlas.peek("site"));
  });
  await frame();

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("fr.wiktionary.org")) {
      return new Response(JSON.stringify({ parse: { title: "site", revid: 42, wikitext: "== {{langue|fr}} ==\n=== {{S|dérivés}} ===\n* [[siter]]" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (!url.includes("chat/completions")) return new Response("no", { status: 404 });
    const body = String(init?.body ?? "{}");
    if (body.includes("alreadyOnCard")) return sseOrJson(body, { col: [], tips: [] });
    if (body.includes("You write one flashcard"))
      return sseOrJson(body, { fam: ["situé｜位于"], valid: true, fix: "", ipa: "", senses: [{ pos: "n.m.", zh: "网站", example: "", exampleZh: "" }] });
    return sseOrJson(body, { fam: ["site web｜网站"] });
  }) as typeof fetch;

  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  assert.equal((screen.getByLabelText("同族词法语 1") as HTMLInputElement).value, "situer");
  assert.equal((screen.getByLabelText("同族词中文 1") as HTMLInputElement).value, longZh, "full 50-char Chinese gloss shown in form");

  // 1) Add another family word manually and save
  fireEvent.click(screen.getByRole("button", { name: /添加同族词/ }));
  typeIn(screen.getByLabelText("同族词法语 2"), "sitologie");
  typeIn(screen.getByLabelText("同族词中文 2"), "饮食学");
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, [`situer｜${longZh}`, "sitologie｜饮食学"], "50-char gloss not cut to 38 on manual save");

  // 2) AI 补充词族 preserves 50-char gloss
  fireEvent.click(screen.getByRole("button", { name: "AI 补充词族" }));
  await waitFor(() => assert.equal((screen.getByLabelText("同族词法语 3") as HTMLInputElement).value, "site web"));
  assert.equal((screen.getByLabelText("同族词中文 1") as HTMLInputElement).value, longZh, "50-char gloss intact after AI 补充词族");

  // 3) 一键 AI 补全 preserves 50-char gloss
  await aiFillAll();
  assert.equal((screen.getByLabelText("同族词法语 4") as HTMLInputElement).value, "situé");
  assert.equal((screen.getByLabelText("同族词中文 1") as HTMLInputElement).value, longZh, "50-char gloss intact after 一键 AI 补全");

  // 4) WikiImport family merge preserves 50-char gloss
  fireEvent.click(screen.getByRole("button", { name: "从维基词典导入内容" }));
  const wikiCheckbox = await screen.findByRole("checkbox");
  fireEvent.click(wikiCheckbox);
  fireEvent.click(screen.getByRole("button", { name: /添加所选 1 项到表单/ }));
  await frame();
  assert.equal((screen.getByLabelText("同族词法语 5") as HTMLInputElement).value, "siter");
  assert.equal((screen.getByLabelText("同族词中文 1") as HTMLInputElement).value, longZh, "50-char gloss intact after WikiImport");

  // Final save preserves all 5 items with full 50-char gloss
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, [`situer｜${longZh}`, "sitologie｜饮食学", "site web｜网站", "situé｜位于", "siter"]);
});

test("WordForm: family rows exceeding store limits (>120 total chars, fr >80 chars, or >12 heads) are refused without silent truncation", async () => {
  await detailCard(testEntry("site", "site", "网站"));
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));

  // 1) Total length > 120 (6 + 1 + 114 = 121): refused, form keeps full text
  fireEvent.click(screen.getByRole("button", { name: /添加同族词/ }));
  typeIn(screen.getByLabelText("同族词法语 1"), "situer");
  typeIn(screen.getByLabelText("同族词中文 1"), "意".repeat(114));
  await bothRefused(/词族超出卡片能存的数量或长度，未保存/);
  assert.equal((screen.getByLabelText("同族词中文 1") as HTMLInputElement).value, "意".repeat(114));
  assert.equal(store.get().progress.edits?.site, undefined);

  // Exact 120 boundary (6 + 1 + 113 = 120): saves whole
  typeIn(screen.getByLabelText("同族词中文 1"), "意".repeat(113));
  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.deepEqual(store.get().progress.edits?.site?.fam, [`situer｜${"意".repeat(113)}`]);

  // 2) French head > 80 chars: refused, previous store data untouched
  typeIn(screen.getByLabelText("同族词法语 1"), "a".repeat(81));
  typeIn(screen.getByLabelText("同族词中文 1"), "");
  await bothRefused(/词族超出卡片能存的数量或长度，未保存/);
  assert.deepEqual(store.get().progress.edits?.site?.fam, [`situer｜${"意".repeat(113)}`]);

  // 3) More than 12 distinct family heads: refused, nothing sliced
  cleanup();
  resetProgress();
  const fake2 = await detailCard(testEntry("plein", "plein", "满的"));
  const own11 = Array.from({ length: 11 }, (_, i) => `mot${i + 1}｜词${i + 1}`);
  act(() => setWordEdit("plein", { fam: own11 }));
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  fireEvent.click(screen.getByRole("button", { name: /添加同族词/ }));
  typeIn(screen.getByLabelText("同族词法语 12"), "brouillon12");
  act(() => void addToCard("plein", { fam: "externe13｜外部词" }, fake2.atlas.peek("plein")));
  await frame();
  assert.equal(store.get().progress.edits?.plein?.fam?.length, 12);
  await bothRefused(/词族超出卡片能存的数量或长度，未保存/);
  assert.equal(store.get().progress.edits?.plein?.fam?.length, 12, "store untouched with external 12th item");
  assert.ok(store.get().progress.edits?.plein?.fam?.some((x) => x.startsWith("externe13")));

  // Drop 1 row -> 12 distinct heads -> saves cleanly
  fireEvent.click(screen.getByRole("button", { name: "删除同族词 1" }));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(document.querySelector(".word-form"), null);
  assert.equal(store.get().progress.edits?.plein?.fam?.length, 12);
  assert.ok(store.get().progress.edits?.plein?.fam?.includes("brouillon12"));
  assert.ok(store.get().progress.edits?.plein?.fam?.includes("externe13｜外部词"));
});

/* ---------- WordForm: AI replies after their wait work on the latest form, for the row and the word they were asked for ---------- */

type AiKind = "example" | "fill" | "extras" | "family";
/** The text AI as a queue of requests answered by the test (each held until `answer`). */
function heldAi() {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });
  const held: { kind: AiKind; body: string; answer: (payload: unknown) => void }[] = [];
  const asked: { kind: AiKind; body: string }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("chat/completions")) return new Response("no", { status: 404 });
    const body = String(init?.body ?? "{}");
    const kind: AiKind = body.includes("clearly different from every sentence")
      ? "example"
      : body.includes("alreadyOnCard")
        ? "extras"
        : body.includes("You write one flashcard")
          ? "fill"
          : "family";
    asked.push({ kind, body });
    const payload = await new Promise<unknown>((answer) => held.push({ kind, body, answer }));
    return sseOrJson(body, payload);
  }) as typeof fetch;
  return {
    asked,
    /** The next request of this kind, once sent. */
    async next(kind: AiKind) {
      await waitFor(() => assert.ok(held.some((h) => h.kind === kind), `a ${kind} request is sent`));
      return held.splice(
        held.findIndex((h) => h.kind === kind),
        1,
      )[0];
    },
  };
}

async function ownWordForm(word: Parameters<typeof createCustomWord>[0]) {
  const fake = evictingAtlas([testEntry("autre", "autre", "其他")]);
  let id = "";
  act(() => {
    id = createCustomWord(word);
  });
  render(
    <>
      <Shell base={fake.atlas} id={id} mode="detail" />
      <Toasts />
    </>,
  );
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
  await frame();
  return id;
}

const exampleRows = () => [...document.querySelectorAll<HTMLElement>(".word-form .wf-example:not(.wf-col)")];
const formExampleZh = () => exampleRows().map((r) => r.querySelector<HTMLInputElement>('input[placeholder="中文翻译（可不填）"]')!.value);
// The portal can still contain notices from an earlier test. Count additions
// even when a notice expires or is evicted before the next assertion.
function observeToasts(pattern: RegExp) {
  const added: string[] = [];
  const record = (records: MutationRecord[]) => {
    for (const r of records) for (const n of r.addedNodes) {
      if (n instanceof Element && n.matches(".toast") && pattern.test(n.textContent ?? "")) added.push(n.textContent ?? "");
    }
  };
  const observer = new MutationObserver(record);
  observer.observe(document.querySelector(".toasts")!, { childList: true });
  return {
    read() {
      record(observer.takeRecords());
      return added;
    },
    stop() {
      observer.disconnect();
    },
  };
}

test("让 AI 换一句: an example 加到卡片 added while the sentence is written stays in the form and is kept by 保存并继续改 and 保存", async () => {
  const ai = heldAi();
  const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站", ex: [{ fr: "Phrase A.", zh: "A" }, { fr: "Phrase B.", zh: "B" }] });
  fireEvent.click(screen.getAllByRole("button", { name: "让 AI 换一句" })[0]);
  const req = await ai.next("example");
  act(() => {
    addToCard(id, { ex: { fr: "Phrase externe.", zh: "外部" } });
  });
  await frame();
  assert.deepEqual(formExamples(), ["Phrase A.", "Phrase B.", "Phrase externe."], "the added example is in the form while the AI writes");
  req.answer({ fr: "Phrase IA.", zh: "AI 句" });
  await waitFor(() => assert.deepEqual(formExamples(), ["Phrase IA.", "Phrase B.", "Phrase externe."]));
  assert.deepEqual(formExampleZh(), ["AI 句", "B", "外部"]);

  fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
  await frame();
  assert.deepEqual(store.get().progress.custom?.[id]?.ex?.map((x) => x.fr), ["Phrase IA.", "Phrase B.", "Phrase externe."]);
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(document.querySelector(".word-form"), null);
  assert.deepEqual(store.get().progress.custom?.[id]?.ex?.map((x) => x.fr), ["Phrase IA.", "Phrase B.", "Phrase externe."]);
});

test("让 AI 换一句 on a row deleted, or changed by the learner, meanwhile: the reply is dropped, the row does not come back and the change stays", async () => {
  const ai = heldAi();
  const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站", ex: [{ fr: "Phrase A.", zh: "A" }, { fr: "Phrase B.", zh: "B" }, { fr: "Phrase C.", zh: "C" }] });

  // the row asked for is deleted while the AI writes: it does not come back, nothing else is replaced
  const dropped = observeToasts(/已经改动或删除/);
  fireEvent.click(screen.getAllByRole("button", { name: "让 AI 换一句" })[1]);
  let req = await ai.next("example");
  fireEvent.click(screen.getAllByRole("button", { name: "删除这条例句" })[1]);
  await frame();
  assert.deepEqual(formExamples(), ["Phrase A.", "Phrase C."]);
  req.answer({ fr: "Phrase IA 1.", zh: "AI 1" });
  await waitFor(() => assert.equal(dropped.read().length, 1));
  dropped.stop();
  assert.deepEqual(formExamples(), ["Phrase A.", "Phrase C."], "the deleted row stays deleted and no other row is replaced");

  // the row asked for is changed by the learner while the AI writes: the learner's change stays
  fireEvent.click(screen.getAllByRole("button", { name: "让 AI 换一句" })[0]);
  req = await ai.next("example");
  typeIn(exampleRows()[0].querySelector('input[placeholder="中文翻译（可不填）"]')!, "我改的译文");
  await frame();
  req.answer({ fr: "Phrase IA 2.", zh: "AI 2" });
  await frame();
  await frame();
  assert.deepEqual(formExamples(), ["Phrase A.", "Phrase C."]);
  assert.deepEqual(formExampleZh(), ["我改的译文", "C"], "the learner's change is not written over");

  // a row before the one asked for is deleted meanwhile: the reply still goes into the row asked for
  fireEvent.click(screen.getAllByRole("button", { name: "让 AI 换一句" })[1]);
  req = await ai.next("example");
  fireEvent.click(screen.getAllByRole("button", { name: "删除这条例句" })[0]);
  await frame();
  assert.deepEqual(formExamples(), ["Phrase C."]);
  req.answer({ fr: "Phrase IA 3.", zh: "AI 3" });
  await waitFor(() => assert.deepEqual(formExamples(), ["Phrase IA 3."]));

  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.deepEqual(store.get().progress.custom?.[id]?.ex, [{ fr: "Phrase IA 3.", zh: "AI 3" }]);
});

test("不满意？让 AI 重新填写: a meaning whose part of speech the learner changed and an example whose translation was changed are kept; the AI rows left alone are replaced", async () => {
  const ai = heldAi();
  const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站" });
  fireEvent.click(screen.getByRole("button", { name: "AI 填写意思和例句" }));
  (await ai.next("fill")).answer({
    fam: [],
    valid: true,
    fix: "",
    ipa: "sit",
    senses: [
      { pos: "n.m.", zh: "网站", example: "Ex un.", exampleZh: "例一" },
      { pos: "n.m.", zh: "遗址", example: "Ex deux.", exampleZh: "例二" },
      { pos: "n.m.", zh: "工地", example: "", exampleZh: "" },
    ],
  });
  await waitFor(() => assert.deepEqual(formMore(), ["遗址", "工地"]));
  assert.deepEqual(formExamples(), ["Ex un.", "Ex deux."]);

  // the learner changes only the part of speech of 遗址, and only the translation of "Ex un."
  const senseSelects = [...document.querySelectorAll<HTMLSelectElement>(".word-form .wf-extra-sense select")];
  fireEvent.change(senseSelects[0], { target: { value: "n.f." } });
  typeIn(exampleRows()[0].querySelector('input[placeholder="中文翻译（可不填）"]')!, "我改的例一");
  await frame();

  fireEvent.click(screen.getByRole("button", { name: "不满意？让 AI 重新填写" }));
  (await ai.next("fill")).answer({
    fam: [],
    valid: true,
    fix: "",
    ipa: "sit",
    senses: [
      { pos: "n.m.", zh: "网站", example: "Ex trois.", exampleZh: "例三" },
      { pos: "n.m.", zh: "古迹", example: "Ex quatre.", exampleZh: "例四" },
    ],
  });
  await waitFor(() => assert.deepEqual(formMore(), ["遗址", "古迹"]));
  assert.equal(document.querySelector<HTMLSelectElement>(".word-form .wf-extra-sense select")!.value, "n.f.");
  assert.deepEqual(formExamples(), ["Ex un.", "Ex trois.", "Ex quatre."], "the changed example stays, the AI one left alone (Ex deux.) is replaced");
  assert.deepEqual(formExampleZh(), ["我改的例一", "例三", "例四"]);

  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const saved = store.get().progress.custom?.[id];
  assert.deepEqual(saved?.senses, [{ pos: "n.f.", zh: "遗址" }, { pos: "n.m.", zh: "古迹" }]);
  assert.deepEqual(saved?.ex?.map((x) => [x.fr, x.zh]), [["Ex un.", "我改的例一"], ["Ex trois.", "例三"], ["Ex quatre.", "例四"]]);
});

test("AI 填写 / 一键 AI 补全 / AI 补充词族 for site, the French changed to visite meanwhile: nothing for site is written, and visite fills and saves", async () => {
  const ai = heldAi();
  const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站" });
  const french = screen.getByPlaceholderText("例如 avocat") as HTMLInputElement;
  const familyRowsNow = () => [...document.querySelectorAll<HTMLInputElement>(".word-form .wf-family-row input[lang=fr]")].map((x) => x.value).filter(Boolean);
  const siteCard = {
    fam: ["sitologie｜网站学"],
    valid: true,
    fix: "",
    ipa: "sit",
    senses: [
      { pos: "n.m.", zh: "网址", example: "Ce site est utile.", exampleZh: "这个网站很有用。" },
      { pos: "n.m.", zh: "工地", example: "Le site ouvre demain.", exampleZh: "工地明天开工。" },
    ],
  };

  // 一键 AI 补全 for site: the word changes while the AI writes
  const completion = observeToasts(/一键补全完成|已填写/);
  fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
  const oldFill = await ai.next("fill");
  typeIn(french, "visite");
  await frame();
  assert.ok(!(screen.getByRole("button", { name: "一键 AI 补全" }) as HTMLButtonElement).disabled, "the buttons are free at once for the new word");
  oldFill.answer(siteCard);
  await frame();
  await frame();
  assert.equal((screen.getByPlaceholderText("例如 律师；牛油果") as HTMLInputElement).value, "网站", "site's meaning is not written");
  assert.deepEqual(formMore(), []);
  assert.deepEqual(formExamples().filter(Boolean), []);
  assert.deepEqual(familyRowsNow(), []);
  assert.deepEqual(formCols(), []);
  assert.equal(ai.asked.filter((x) => x.kind === "extras").length, 0, "no collocations are asked for the word before");
  assert.deepEqual(completion.read(), [], "no toast for the word before");
  completion.stop();

  // AI 补充词族 for visite: the word changes again while the AI writes
  fireEvent.click(screen.getByRole("button", { name: "AI 补充词族" }));
  const oldFamily = await ai.next("family");
  assert.match(oldFamily.body, /visite/);
  typeIn(french, "visites");
  await frame();
  assert.ok(!(screen.getByRole("button", { name: "AI 补充词族" }) as HTMLButtonElement).disabled);
  oldFamily.answer({ fam: ["visiteur｜参观者"] });
  await frame();
  await frame();
  assert.deepEqual(familyRowsNow(), [], "visite's family is not written for visites");

  // back to visite: AI 填写 works for it and the form saves
  typeIn(french, "visite");
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "AI 填写意思和例句" }));
  const fill = await ai.next("fill");
  assert.match(fill.body, /visite/);
  fill.answer({
    fam: ["visiteur｜参观者"],
    valid: true,
    fix: "",
    ipa: "vizit",
    senses: [
      { pos: "n.f.", zh: "参观", example: "La visite dure une heure.", exampleZh: "参观持续一小时。" },
      { pos: "n.f.", zh: "拜访", example: "", exampleZh: "" },
    ],
  });
  await waitFor(() => assert.deepEqual(formExamples(), ["La visite dure une heure."]));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  const saved = store.get().progress.custom?.[id];
  assert.equal(saved?.w, "visite");
  assert.equal(saved?.zh, "参观");
  assert.deepEqual(saved?.senses?.map((x) => x.zh), ["拜访"]);
  assert.deepEqual(saved?.ex?.map((x) => x.fr), ["La visite dure une heure."]);
  assert.deepEqual(saved?.fam, ["visiteur｜参观者"]);
  assert.ok(!JSON.stringify(saved).includes("site est") && !JSON.stringify(saved).includes("sitologie") && !JSON.stringify(saved).includes("工地"));
});

/* ---------- WordForm: a part of speech none of the usual ones is kept; a draft example with only its translation stays; a picture chosen while the AI draws stays ---------- */

const senseSelects = () => [...document.querySelectorAll<HTMLSelectElement>(".word-form .wf-extra-sense select")];

test("WordForm open: a meaning 加到卡片 stores with part of speech v.pr. keeps it through 保存并继续改 and 保存 (own word and atlas word)", async () => {
  for (const kind of ["own", "atlas"] as const) {
    cleanup();
    resetProgress();
    let saved: () => { pos: string; zh: string }[] | undefined;
    let id = "";
    if (kind === "own") {
      id = await ownWordForm({ w: "lever", pos: "v.", zh: "举起" });
      saved = () => store.get().progress.custom?.[id]?.senses;
    } else {
      id = "site";
      await detailCard(testEntry("site", "site", "网站"));
      fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
      await frame();
      saved = () => store.get().progress.edits?.site?.senses;
    }
    act(() => {
      addToCard(id, { sense: { pos: "v.pr.", zh: "起床" } });
    });
    await frame();
    assert.equal(senseSelects()[0]?.value, "v.pr.", `${kind}: the form shows v.pr. as it is`);
    assert.ok([...senseSelects()[0].options].some((o) => o.value === "v.pr."), `${kind}: v.pr. is one of the choices`);
    fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
    await frame();
    assert.deepEqual(saved(), [{ pos: "v.pr.", zh: "起床" }], `${kind}: 保存并继续改 keeps v.pr.`);
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await frame();
    assert.deepEqual(saved(), [{ pos: "v.pr.", zh: "起床" }], `${kind}: 保存 keeps v.pr.`);
  }
});

test("WordForm opened on a meaning (and a word) whose part of speech is v.pr.: saved as it is untouched; another choice, or 其他, is written", async () => {
  const id = await ownWordForm({ w: "lever", pos: "v.pr.", zh: "起床", senses: [{ pos: "v.pr.", zh: "站起来" }] });
  const mainPos = () => document.querySelector<HTMLSelectElement>(".word-form .wf-row select")!;
  assert.equal(mainPos().value, "v.pr.", "the word's own part of speech is shown as it is");
  assert.equal(senseSelects()[0].value, "v.pr.");
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await frame();
  assert.equal(store.get().progress.custom?.[id]?.pos, "v.pr.");
  assert.deepEqual(store.get().progress.custom?.[id]?.senses, [{ pos: "v.pr.", zh: "站起来" }], "nothing changed: v.pr. stays");

  for (const pick of ["n.f.", ""]) {
    fireEvent.click(screen.getByRole("button", { name: "编辑这个词" }));
    await frame();
    fireEvent.change(senseSelects()[0], { target: { value: pick } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await frame();
    assert.deepEqual(store.get().progress.custom?.[id]?.senses, [{ pos: pick, zh: "站起来" }], `the choice ${JSON.stringify(pick)} is written`);
  }
  assert.equal(store.get().progress.custom?.[id]?.pos, "v.pr.", "the word's own part of speech is still kept");
});

for (const button of ["一键 AI 补全", "AI 填写意思和例句"] as const) {
  test(`${button}: a row begun with only its translation while the AI writes stays, the AI's sentences come after it`, async () => {
    const ai = heldAi();
    const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站" });
    fireEvent.click(screen.getByRole("button", { name: button }));
    const fill = await ai.next("fill");
    fireEvent.click(screen.getByRole("button", { name: /再加一条例句/ }));
    const rows = exampleRows();
    typeIn(rows[rows.length - 1].querySelector('input[placeholder="中文翻译（可不填）"]')!, "我先写的译文");
    await frame();
    fill.answer({
      fam: [],
      valid: true,
      fix: "",
      ipa: "sit",
      senses: [{ pos: "n.m.", zh: "网站", example: "Ce site est utile.", exampleZh: "这个网站很有用。" }],
    });
    if (button === "一键 AI 补全") (await ai.next("extras")).answer({ col: [], tips: [] });
    await waitFor(() => assert.ok(formExamples().includes("Ce site est utile.")));
    await frame();
    assert.deepEqual(formExampleZh(), ["我先写的译文", "这个网站很有用。"], "the translation-only draft is kept, the AI sentence comes after it");
    assert.deepEqual(formExamples(), ["", "Ce site est utile."]);

    // the learner then writes its French: both are saved
    typeIn(exampleRows()[0].querySelector("input[lang=fr]")!, "Mon site est lent.");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await frame();
    assert.deepEqual(store.get().progress.custom?.[id]?.ex?.map((x) => [x.fr, x.zh]), [["Mon site est lent.", "我先写的译文"], ["Ce site est utile.", "这个网站很有用。"]]);
  });
}

for (const choice of ["自己上传", "不要图片", "去掉 then 自动配图"] as const) {
  test(`一键 AI 补全 in AI 生成: the learner chooses ${choice} while the picture is drawn; the late AI picture is not put in, and the save keeps the choice`, async () => {
    const ai = heldAi();
    const textFetch = globalThis.fetch;
    const cfg = getAiConfig();
    setAiConfig({ ...cfg, keys: { ...cfg.keys, openai: "test-placeholder" } });
    let releasePicture!: () => void;
    let pictureAsked!: () => void;
    const pictureHeld = new Promise<void>((r) => (releasePicture = r));
    const pictureSent = new Promise<void>((r) => (pictureAsked = r));
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes("/images/generations")) return textFetch(input, init);
      pictureAsked();
      await pictureHeld;
      return new Response(JSON.stringify({ data: [{ b64_json: "QUk=" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    // pictures as data URLs named after their file (no canvas in the test DOM)
    const g = globalThis as unknown as Record<string, unknown>;
    const realBitmap = g.createImageBitmap;
    g.createImageBitmap = async (f: File) => ({ width: 10, height: 10, close() {}, name: f.name });
    const canvasProto = Object.getPrototypeOf(document.createElement("canvas")) as Record<string, unknown>;
    const realGetContext = canvasProto.getContext;
    const realToDataURL = canvasProto.toDataURL;
    canvasProto.getContext = function (this: { drawn?: string }) {
      return { fillStyle: "", fillRect() {}, drawImage: (b: { name: string }) => (this.drawn = b.name) };
    };
    canvasProto.toDataURL = function (this: { drawn?: string }) {
      return `data:image/jpeg;base64,${(this.drawn ?? "").replace(/[^A-Za-z0-9]/g, "")}`;
    };
    const mine = "data:image/jpeg;base64,minepng";
    let completion: ReturnType<typeof observeToasts> | undefined;
    let picError: ReturnType<typeof observeToasts> | undefined;
    try {
      // Seed stale toasts from a prior test before mounting/observing so regression to global reads fails.
      toast("图片：旧测试残留", "warn");
      toast("一键补全完成", "ok");
      const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站" });
      if (choice === "去掉 then 自动配图") {
        // a picture picked by hand first, then taken off: the form has none, so the AI draws one
        fireEvent.click(screen.getByRole("radio", { name: /自己上传/ }));
        fireEvent.change(document.querySelector<HTMLInputElement>('.word-form input[type="file"]')!, { target: { files: [new File(["x"], "first.png", { type: "image/png" })] } });
        await waitFor(() => assert.ok(document.querySelector(".word-form .wf-picture img")));
        fireEvent.click(screen.getByRole("button", { name: "去掉图片" }));
        await frame();
      }
      fireEvent.click(screen.getByRole("radio", { name: /AI 生成/ }));
      await frame();
      completion = observeToasts(/一键补全完成|文字已填写/);
      picError = observeToasts(/图片：/);
      fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
      (await ai.next("fill")).answer({ fam: [], valid: true, fix: "", ipa: "sit", senses: [{ pos: "n.m.", zh: "网站", example: "", exampleZh: "" }] });
      (await ai.next("extras")).answer({ col: [], tips: [] });
      await pictureSent;

      // the learner's choice while the picture is drawn
      if (choice === "自己上传") {
        fireEvent.click(screen.getByRole("radio", { name: /自己上传/ }));
        fireEvent.change(document.querySelector<HTMLInputElement>('.word-form input[type="file"]')!, { target: { files: [new File(["x"], "mine.png", { type: "image/png" })] } });
        await waitFor(() => assert.equal(document.querySelector<HTMLImageElement>(".word-form .wf-picture img")?.getAttribute("src"), mine));
      } else if (choice === "不要图片") {
        fireEvent.click(screen.getByRole("radio", { name: /不要图片/ }));
      } else {
        fireEvent.click(screen.getByRole("radio", { name: /自动配图/ }));
      }
      await frame();
      assert.deepEqual(completion.read(), [], "stale pre-existing completion toast must not satisfy the wait early");
      const activeCompletion = completion;
      releasePicture();
      await waitFor(() => assert.ok(activeCompletion.read().length > 0, JSON.stringify(activeCompletion.read())));
      await frame();
      assert.deepEqual(picError.read(), [], "no error for a picture no longer wanted");
      const shown = () => document.querySelector<HTMLImageElement>(".word-form .wf-picture img")?.getAttribute("src") ?? null;
      if (choice === "自己上传") assert.equal(shown(), mine, "the learner's picture stays");
      else if (choice === "不要图片") {
        fireEvent.click(screen.getByRole("radio", { name: /自己上传/ }));
        await frame();
        assert.equal(shown(), null, "the AI picture was not put in meanwhile");
        fireEvent.click(screen.getByRole("radio", { name: /不要图片/ }));
        await frame();
      } else assert.equal(shown(), null, "自动配图 chosen: the AI picture is not put in");

      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await frame();
      await frame();
      if (choice === "自己上传") assert.equal(getImage(id), mine, "the learner's picture is saved");
      else assert.equal(getImage(id), undefined, "no AI picture is saved");
      if (choice === "不要图片") assert.equal(store.get().progress.custom?.[id]?.noImg, true);
    } finally {
      completion?.stop();
      picError?.stop();
      g.createImageBitmap = realBitmap;
      canvasProto.getContext = realGetContext;
      canvasProto.toDataURL = realToDataURL;
      resetImagesForTest();
    }
  });
}

for (const start of ["a picture in AI 生成, 去掉图片", "no picture in 自己上传, then AI 生成"] as const) {
  test(`一键 AI 补全 started with ${start} while the collocations are written: no picture is asked for, none is put in or saved`, async () => {
    const ai = heldAi();
    const textFetch = globalThis.fetch;
    const cfg = getAiConfig();
    setAiConfig({ ...cfg, keys: { ...cfg.keys, openai: "test-placeholder" } });
    let pictureCalls = 0;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).includes("/images/generations")) return textFetch(input, init);
      pictureCalls++;
      return new Response(JSON.stringify({ data: [{ b64_json: "QUk=" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
    const g = globalThis as unknown as Record<string, unknown>;
    const realBitmap = g.createImageBitmap;
    g.createImageBitmap = async (f: File) => ({ width: 10, height: 10, close() {}, name: f.name });
    const canvasProto = Object.getPrototypeOf(document.createElement("canvas")) as Record<string, unknown>;
    const realGetContext = canvasProto.getContext;
    const realToDataURL = canvasProto.toDataURL;
    canvasProto.getContext = function (this: { drawn?: string }) {
      return { fillStyle: "", fillRect() {}, drawImage: (b: { name: string }) => (this.drawn = b.name) };
    };
    canvasProto.toDataURL = function (this: { drawn?: string }) {
      return `data:image/jpeg;base64,${(this.drawn ?? "").replace(/[^A-Za-z0-9]/g, "")}`;
    };
    const shown = () => document.querySelector<HTMLImageElement>(".word-form .wf-picture img")?.getAttribute("src") ?? null;
    let completion: ReturnType<typeof observeToasts> | undefined;
    let picError: ReturnType<typeof observeToasts> | undefined;
    try {
      toast("图片：旧测试残留", "warn");
      toast("一键补全完成", "ok");
      const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站" });
      if (start === "a picture in AI 生成, 去掉图片") {
        // the card has a picture of its own (saved), and AI 生成 is chosen when the fill starts
        fireEvent.click(screen.getByRole("radio", { name: /自己上传/ }));
        fireEvent.change(document.querySelector<HTMLInputElement>('.word-form input[type="file"]')!, { target: { files: [new File(["x"], "mine.png", { type: "image/png" })] } });
        await waitFor(() => assert.equal(shown(), "data:image/jpeg;base64,minepng"));
        fireEvent.click(screen.getByRole("button", { name: "保存并继续改" }));
        await waitFor(() => assert.equal(getImage(id), "data:image/jpeg;base64,minepng"));
        fireEvent.click(screen.getByRole("radio", { name: /AI 生成/ }));
        await frame();
        assert.equal(shown(), "data:image/jpeg;base64,minepng", "the picture stays in AI 生成");
      } else {
        fireEvent.click(screen.getByRole("radio", { name: /自己上传/ }));
        await frame();
        assert.equal(shown(), null);
      }
      completion = observeToasts(/一键补全完成|文字已填写/);
      picError = observeToasts(/图片：/);
      fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
      (await ai.next("fill")).answer({ fam: [], valid: true, fix: "", ipa: "sit", senses: [{ pos: "n.m.", zh: "网站", example: "", exampleZh: "" }] });
      const extras = await ai.next("extras");

      // while the collocations are written, the picture side changes
      if (start === "a picture in AI 生成, 去掉图片") fireEvent.click(screen.getByRole("button", { name: "去掉图片" }));
      else fireEvent.click(screen.getByRole("radio", { name: /AI 生成/ }));
      await frame();
      assert.equal(shown(), null);
      assert.deepEqual(completion.read(), [], "stale pre-existing completion toast must not satisfy the wait early");

      const activeCompletion = completion;
      extras.answer({ col: [], tips: [] });
      await waitFor(() => assert.ok(activeCompletion.read().length > 0, JSON.stringify(activeCompletion.read())));
      await frame();
      await frame();
      assert.equal(pictureCalls, 0, "no picture is asked of the image model");
      assert.equal(shown(), null, "no picture is put in the form");
      assert.deepEqual(picError.read(), [], "no picture error");

      fireEvent.click(screen.getByRole("button", { name: "保存" }));
      await frame();
      await frame();
      assert.equal(getImage(id), undefined, "the card is saved without a picture");
      assert.equal(pictureCalls, 0);
    } finally {
      completion?.stop();
      picError?.stop();
      g.createImageBitmap = realBitmap;
      canvasProto.getContext = realGetContext;
      canvasProto.toDataURL = realToDataURL;
      resetImagesForTest();
    }
  });
}

test("一键 AI 补全 in AI 生成, nothing chosen meanwhile: the AI picture is put in and saved", async () => {
  const ai = heldAi();
  const textFetch = globalThis.fetch;
  const cfg = getAiConfig();
  setAiConfig({ ...cfg, keys: { ...cfg.keys, openai: "test-placeholder" } });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (!String(input).includes("/images/generations")) return textFetch(input, init);
    return new Response(JSON.stringify({ data: [{ b64_json: "QUk=" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  const g = globalThis as unknown as Record<string, unknown>;
  const realBitmap = g.createImageBitmap;
  g.createImageBitmap = async (f: File) => ({ width: 10, height: 10, close() {}, name: f.name });
  const canvasProto = Object.getPrototypeOf(document.createElement("canvas")) as Record<string, unknown>;
  const realGetContext = canvasProto.getContext;
  const realToDataURL = canvasProto.toDataURL;
  canvasProto.getContext = function (this: { drawn?: string }) {
    return { fillStyle: "", fillRect() {}, drawImage: (b: { name: string }) => (this.drawn = b.name) };
  };
  canvasProto.toDataURL = function (this: { drawn?: string }) {
    return `data:image/jpeg;base64,${(this.drawn ?? "").replace(/[^A-Za-z0-9]/g, "")}`;
  };
  try {
    const id = await ownWordForm({ w: "site", pos: "n.m.", zh: "网站" });
    fireEvent.click(screen.getByRole("radio", { name: /AI 生成/ }));
    await frame();
    fireEvent.click(screen.getByRole("button", { name: "一键 AI 补全" }));
    (await ai.next("fill")).answer({ fam: [], valid: true, fix: "", ipa: "sit", senses: [{ pos: "n.m.", zh: "网站", example: "", exampleZh: "" }] });
    (await ai.next("extras")).answer({ col: [], tips: [] });
    await waitFor(() => assert.equal(document.querySelector<HTMLImageElement>(".word-form .wf-picture img")?.getAttribute("src"), "data:image/jpeg;base64,aipng"));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await frame();
    await frame();
    assert.equal(getImage(id), "data:image/jpeg;base64,aipng");
  } finally {
    g.createImageBitmap = realBitmap;
    canvasProto.getContext = realGetContext;
    canvasProto.toDataURL = realToDataURL;
    resetImagesForTest();
  }
});
