import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { useMemo } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AtlasContext, useEntry } from "../atlas/context";
import { setConfusablesForTest } from "../atlas/confusables";
import { setConjForTest } from "../atlas/conj";
import { focusSense, withUserData } from "../atlas/merge";
import type { Atlas } from "../atlas/types";
import { setBaseFamiliesForTest } from "../lib/families";
import { setAiCacheForTest } from "../ai/cache";
import { resetKeepInView, settleKeepInView } from "../lib/keep-in-view";
import { addToCard, createCustomWord } from "../store/decks";
import { flush, resetProgress, store, useStore } from "../store/store";
import { evictingAtlas, testEntry } from "../test-atlas";
import { keepInView } from "./AiExplain";
import { EntryView } from "./EntryView";

const realFetch = globalThis.fetch;

/** A card as a session shows it: the sense the deck studies first. */
function Card({ id, sense }: { id: string; sense?: number }) {
  const { entry: raw } = useEntry(id);
  const entry = useMemo(() => raw && focusSense(raw, sense), [raw, sense]);
  return entry ? <EntryView entry={entry} mode="intro" /> : <span className="spinner" />;
}

/** The atlas as the learner sees it, rebuilt after every change (as in App), in a sheet that scrolls. */
function Shell({ base, id, sense }: { base: Atlas; id: string; sense?: number }) {
  const custom = useStore((s) => s.progress.custom);
  const edits = useStore((s) => s.progress.edits);
  const atlas = useMemo(() => withUserData(base, custom, edits), [base, custom, edits]);
  return (
    <AtlasContext.Provider value={atlas}>
      <div className="sheet">
        <Card id={id} sense={sense} />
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
  assert.deepEqual(store.get().progress.edits?.site?.fam, ["situer｜位于"], "the built-in family is kept");
  assert.deepEqual(store.get().progress.edits?.site?.syn, ["endroit"]);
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
  assert.deepEqual(edit?.syn, ["endroit", "lieu (地方)"], "the near words, the added one too");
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
