import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { setAiCacheForTest } from "../ai/cache";
import { defaultAiConfig, setAiConfig } from "../ai/config";
import type { WordExplanation } from "../ai/tasks";
import { AtlasContext } from "../atlas/context";
import type { Entry } from "../atlas/types";
import { resetKeepInView } from "../lib/keep-in-view";
import { flush, resetProgress, store } from "../store/store";
import { evictingAtlas, testEntry } from "../test-atlas";
import { AiExplain, inSight } from "./AiExplain";
import { Toasts } from "./Toast";
import { addManyToCard, createCustomWord, deleteCustomWord } from "../store/decks";

const OPEN_KEY = "word-atlas:ai-explain-open";
const realFetch = globalThis.fetch;
const frame = () => act(() => new Promise<void>((r) => setTimeout(r, 5)));

const explanation = (): WordExplanation => ({
  summary: "site指网站或场所，读作 [sit]，不要写成*le site-web。",
  senses: [
    { pos: "n.m.", zh: "网站", explain: "常说un site web，口语里直接说site。", example: "Ce site est très utile.", exampleZh: "这个网站很有用。" },
    { pos: "n.m.", zh: "场所；遗址", explain: "指地点，如site archéologique。", example: "", exampleZh: "" },
  ],
  synonyms: [{ fr: "lieu", zh: "地方", diff: "lieu更泛指地点，site强调有特定用途的地方。" }],
  antonyms: [{ fr: "nulle part", zh: "无处" }],
  collocations: [
    { fr: "site web", zh: "网站" },
    { fr: "site touristique", zh: "旅游景点" },
  ],
  tips: ["注意：site是阳性，说le site。", "发音：词尾e不发音。"],
  family: [{ fr: "situer", zh: "位于" }],
});

/** The site card with one collocation and one point it has anyway. */
const site = (): Entry => testEntry("site", "site", "网站", { col: ["site web｜网站"], tip: "发音：词尾e不发音。" });

function View({ entry, inSheet = true }: { entry: Entry; inSheet?: boolean }) {
  const fake = evictingAtlas([entry, testEntry("lieu", "lieu", "地方")]);
  return (
    <AtlasContext.Provider value={fake.atlas}>
      {inSheet ? (
        <div className="sheet">
          <AiExplain entry={entry} />
        </div>
      ) : (
        <main>
          <div className="learn-top" />
          <AiExplain entry={entry} />
        </main>
      )}
    </AtlasContext.Provider>
  );
}

function mount(entry: Entry = site(), inSheet = true) {
  return render(<View entry={entry} inSheet={inSheet} />);
}

const rect = (top: number, height = 20) => ({ top, bottom: top + height, left: 0, right: 10, width: 10, height, x: 0, y: top, toJSON: () => ({}) }) as DOMRect;

const cached = (data: WordExplanation = explanation()) => setAiCacheForTest(new Map([["explain:site:site", { at: Date.UTC(2026, 10, 2), provider: "deepseek", model: "deepseek-chat", data }]]));
const withTextAi = () => setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "test-placeholder" }, text: { provider: "deepseek", model: "deepseek-chat" } });

beforeEach(() => {
  resetTestDom();
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  localStorage.removeItem(OPEN_KEY);
  setAiConfig(defaultAiConfig());
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
});

afterEach(() => {
  cleanup();
  setAiCacheForTest(null);
  setAiConfig(defaultAiConfig());
  resetKeepInView();
  resetProgress();
  flush();
  globalThis.fetch = realFetch;
  localStorage.removeItem(OPEN_KEY);
  resetTestDom();
});

test("no explanation and no AI text service: the card says where to set one up", async () => {
  setAiCacheForTest(new Map());
  mount();
  await frame();
  const card = document.querySelector(".aie.is-empty");
  assert.ok(card, "the empty card is shown");
  assert.ok(screen.getByRole("heading", { name: "AI 词汇深度讲解" }));
  const link = screen.getByRole("link", { name: "我的 → AI 接口" });
  assert.ok(link.getAttribute("href")?.includes("me"));
  assert.equal(screen.queryByRole("button", { name: /生成 AI 讲解/ }), null);
});

test("no explanation with an AI text service: 生成 AI 讲解 in the action area, busy while it is written", async () => {
  setAiCacheForTest(new Map());
  withTextAi();
  // the forwarder's ping is answered (it is asked once per run and kept); the chat request never is
  globalThis.fetch = ((input: RequestInfo | URL) => (String(input).includes("chat/completions") ? new Promise<Response>(() => {}) : Promise.resolve(new Response("no", { status: 404 })))) as typeof fetch;
  mount();
  await frame();
  const actions = document.querySelector(".aie-cta-actions");
  assert.ok(actions, "the action area is there for the next buttons");
  const make = within(actions as HTMLElement).getByRole("button", { name: /生成 AI 讲解/ });
  fireEvent.click(make);
  await frame();
  const busy = screen.getByRole("button", { name: /正在生成讲解/ });
  assert.equal((busy as HTMLButtonElement).disabled, true);
  assert.equal(busy.getAttribute("aria-busy"), "true");
  assert.ok(busy.querySelector("svg.spin"), "the icon turns");
  assert.ok(document.querySelector(".aie.is-busy"));
});

test("saved explanation, folded: the summary and a glance at what is inside; the head and foot buttons open and fold it, remembered", async () => {
  cached();
  mount();
  await frame();
  assert.ok(document.querySelector(".aie-summary")?.textContent?.includes("site指网站或场所"), "the summary is shown folded");
  assert.deepEqual(
    [...document.querySelectorAll(".aie-glance li")].map((x) => x.textContent),
    ["2 个义项", "2 组搭配", "1 组辨析", "2 个反义 / 同族词", "2 条注意"],
  );
  assert.equal(document.querySelector(".aie-sense"), null, "the sections are folded away");

  const head = screen.getByRole("button", { name: "展开详情" });
  assert.equal(head.getAttribute("aria-expanded"), "false");
  const body = document.getElementById(head.getAttribute("aria-controls")!);
  assert.ok(body?.hidden, "the body it controls is hidden");
  fireEvent.click(head);
  assert.equal(localStorage.getItem(OPEN_KEY), "1");
  assert.equal(document.querySelectorAll(".aie-sense").length, 2);
  assert.equal(screen.getByRole("button", { name: "收起" }).getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelector(".aie-glance"), null, "no glance when open");
  assert.ok(document.querySelector(".aie-summary"), "the summary stays");

  // the foot: where it came from, and fold again
  assert.match(document.querySelector(".aie-foot .aie-meta")?.textContent ?? "", /DeepSeek · deepseek-chat · .* · 本地缓存/);
  fireEvent.click(screen.getByRole("button", { name: "收起讲解" }));
  assert.equal(localStorage.getItem(OPEN_KEY), "0");
  assert.equal(document.querySelector(".aie-sense"), null);
  assert.ok(document.querySelector(".aie-glance"));

  // the bar under the glance opens it too; the head button folds it again
  fireEvent.click(screen.getByRole("button", { name: "展开全部讲解" }));
  assert.equal(localStorage.getItem(OPEN_KEY), "1");
  assert.ok(document.querySelector(".aie-sense"));
  fireEvent.click(screen.getByRole("button", { name: "收起" }));
  assert.equal(localStorage.getItem(OPEN_KEY), "0");
});

test("opened as last time: French in the Chinese is set with MixedText, the example marks the word", async () => {
  cached();
  localStorage.setItem(OPEN_KEY, "1");
  mount();
  await frame();
  const summary = document.querySelector(".aie-summary") as HTMLElement;
  assert.equal(summary.querySelector(".mx-fr[lang=fr]")?.textContent, "site");
  assert.equal(summary.querySelector(".mx-ipa")?.textContent, "[sit]");
  assert.equal(summary.querySelector("s.mx-wrong")?.textContent, "le site-web");

  const explain = document.querySelector(".aie-sense-explain") as HTMLElement;
  assert.ok([...explain.querySelectorAll("[lang=fr]")].some((x) => x.textContent?.includes("site web")));
  const diff = document.querySelector(".aie-diff") as HTMLElement;
  assert.deepEqual(
    [...diff.querySelectorAll(".mx-fr")].map((x) => x.textContent),
    ["lieu", "site"],
  );
  const tip = document.querySelector(".aie-tip-text") as HTMLElement;
  assert.equal(tip.querySelector(".mx-lead")?.textContent, "注意：");
  assert.ok(tip.querySelector(".mx-fr[lang=fr]"));

  const ex = document.querySelector(".aie-example-fr") as HTMLElement;
  assert.equal(ex.querySelector("[lang=fr] mark")?.textContent, "site");
  assert.equal(document.querySelector(".aie-example-zh")?.textContent, "这个网站很有用。");
  // the near word is in the atlas: a link to it; the antonym is not
  assert.ok(screen.getByRole("button", { name: "lieu" }).classList.contains("is-link"));
  assert.equal(document.querySelector(".aie-rel b.aie-word")?.textContent, "nulle part");
  // the sections, in order
  assert.deepEqual(
    [...document.querySelectorAll(".aie-sec-title")].map((h) => h.firstChild?.textContent),
    ["核心义项与例句", "近义辨析", "常用搭配", "反义词", "同根词族", "易错与注意点"],
  );
});

test("each 加到卡片 adds its item and takes it off again; what the card has anyway is 卡片已有", async () => {
  cached();
  localStorage.setItem(OPEN_KEY, "1");
  mount();
  await frame();
  const edits = () => store.get().progress.edits?.site;
  const pick = (name: RegExp) => screen.getByRole("button", { name });
  const roundTrip = async (add: RegExp, has: () => boolean, what: string) => {
    const b = pick(add);
    assert.equal(b.getAttribute("aria-pressed"), "false", `${what}: not added yet`);
    fireEvent.click(b);
    await frame();
    assert.ok(has(), `${what}: added`);
    const on = pick(new RegExp(`已加 · 移除：${add.source.split("：")[1]}`));
    assert.equal(on.getAttribute("aria-pressed"), "true");
    assert.ok(on.classList.contains("is-mine"));
    fireEvent.click(on);
    await frame();
    assert.ok(!has(), `${what}: taken off again`);
    assert.ok(pick(add), `${what}: can be added again`);
  };

  await roundTrip(/加这个意思：场所；遗址/, () => !!edits()?.senses?.some((s) => s.zh === "场所；遗址"), "meaning");
  await roundTrip(/加这条例句：Ce site est très utile\./, () => !!edits()?.ex?.some((x) => x.fr === "Ce site est très utile." && x.zh === "这个网站很有用。"), "example");
  await roundTrip(/加到卡片：lieu/, () => !!edits()?.syn?.includes("lieu (地方)"), "near word");
  await roundTrip(/加到卡片：nulle part/, () => !!edits()?.ant?.includes("nulle part (无处)"), "antonym");
  await roundTrip(/加到卡片：site touristique/, () => !!edits()?.col?.includes("site touristique｜旅游景点"), "collocation");
  await roundTrip(/加到卡片：注意点 1/, () => (edits()?.tip ?? "").includes("注意：site是阳性，说le site。"), "point");
  await roundTrip(/加到卡片：situer/, () => !!edits()?.fam?.includes("situer (位于)"), "family word");

  // already on the card: the meaning 网站, the collocation site web, the second point
  for (const name of [/卡片已有：网站/, /卡片已有：site web/, /卡片已有：注意点 2/]) {
    const b = pick(name) as HTMLButtonElement;
    assert.equal(b.disabled, true, String(name));
    assert.ok(b.classList.contains("is-card"));
  }
});

test("an explanation with nothing but a summary: no fold buttons, the source line stays", async () => {
  cached({ summary: "网站。", senses: [], synonyms: [], antonyms: [], collocations: [], tips: [], family: [] });
  mount();
  await frame();
  assert.ok(document.querySelector(".aie-summary"));
  assert.equal(screen.queryByRole("button", { name: /展开/ }), null);
  assert.ok(document.querySelector(".aie-meta-solo")?.textContent?.includes("DeepSeek"));
  assert.ok(screen.getByRole("button", { name: /重新生成/ }));
});

test("收起讲解 in a sheet: only the sheet scrolls, to just below its top edge; the focus goes to the head's toggle", async () => {
  cached();
  localStorage.setItem(OPEN_KEY, "1");
  mount();
  await frame();
  const sheet = document.querySelector<HTMLElement>(".sheet")!;
  const card = document.querySelector<HTMLElement>(".aie")!;
  sheet.getBoundingClientRect = () => rect(100, 700);
  card.getBoundingClientRect = () => rect(-200, 400); // the card's top went above the sheet's
  sheet.scrollTop = 900;
  const sheetCalls: ScrollToOptions[] = [];
  sheet.scrollTo = ((o: ScrollToOptions) => void sheetCalls.push(o)) as typeof sheet.scrollTo;
  const realScrollTo = window.scrollTo;
  let pageScrolled = 0;
  window.scrollTo = (() => void pageScrolled++) as typeof window.scrollTo;
  try {
    fireEvent.click(screen.getByRole("button", { name: "收起讲解" }));
    await frame();
  } finally {
    window.scrollTo = realScrollTo;
  }
  assert.deepEqual(sheetCalls, [{ top: 900 - 200 - 100 - 16, behavior: "smooth" }], "the sheet scrolls the card's top back 16px below its own");
  assert.equal(pageScrolled, 0, "the page does not move");
  const toggle = screen.getByRole("button", { name: "展开详情" });
  assert.equal(document.activeElement, toggle, "the focus is on the head's toggle, not lost to the body");
});

test("收起讲解 on a page: the window scrolls the card below the sticky bar; a card still in view does not move", async () => {
  cached();
  localStorage.setItem(OPEN_KEY, "1");
  mount(site(), false);
  await frame();
  const card = document.querySelector<HTMLElement>(".aie")!;
  document.querySelector<HTMLElement>(".learn-top")!.getBoundingClientRect = () => rect(0, 60);
  card.getBoundingClientRect = () => rect(-200, 400);
  const realScrollTo = window.scrollTo;
  const realY = Object.getOwnPropertyDescriptor(window, "scrollY");
  Object.defineProperty(window, "scrollY", { value: 1000, configurable: true });
  const calls: ScrollToOptions[] = [];
  window.scrollTo = ((o: ScrollToOptions) => void calls.push(o)) as typeof window.scrollTo;
  try {
    fireEvent.click(screen.getByRole("button", { name: "收起讲解" }));
    await frame();
    assert.deepEqual(calls, [{ top: 1000 - 200 - 72, behavior: "smooth" }], "12px below the sticky bar's bottom");

    // open again and fold with the card's top already in view: nothing scrolls
    fireEvent.click(screen.getByRole("button", { name: "展开详情" }));
    card.getBoundingClientRect = () => rect(140, 400);
    fireEvent.click(screen.getByRole("button", { name: "收起讲解" }));
    await frame();
    assert.equal(calls.length, 1);
  } finally {
    window.scrollTo = realScrollTo;
    if (realY) Object.defineProperty(window, "scrollY", realY);
    else delete (window as { scrollY?: number }).scrollY;
  }
});

test("展开全部讲解 goes away once open: the focus moves to the head's 收起", async () => {
  cached();
  mount();
  await frame();
  const bar = screen.getByRole("button", { name: "展开全部讲解" });
  bar.focus();
  fireEvent.click(bar);
  await frame();
  assert.equal(screen.queryByRole("button", { name: "展开全部讲解" }), null);
  assert.equal(document.activeElement, screen.getByRole("button", { name: "收起" }));
});

/** A DeepSeek reply held until `release`; the signal of each chat request is kept. */
function heldService(data: WordExplanation) {
  const signals: AbortSignal[] = [];
  const waiting: (() => void)[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes("chat/completions")) return new Response("no", { status: 404 });
    if (init?.signal) signals.push(init.signal);
    await new Promise<void>((r) => waiting.push(r));
    const body = JSON.parse(String(init?.body ?? "{}")) as { stream?: boolean };
    const content = JSON.stringify(data);
    if (body.stream)
      return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  return { signals, held: () => waiting.length, release: () => waiting.splice(0).forEach((r) => r()) };
}

test("the word's spelling changes while its explanation is written: the old request stops and its answer is not shown", async () => {
  const cache = new Map<string, unknown>();
  setAiCacheForTest(cache);
  withTextAi();
  const svc = heldService(explanation());
  const view = mount();
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /生成 AI 讲解/ }));
  await waitFor(() => assert.equal(svc.held(), 1));

  view.rerender(<View entry={{ ...site(), w: "sites" }} />);
  await frame();
  assert.ok(svc.signals[0].aborted, "the old request is stopped");
  assert.equal(screen.getByRole("button", { name: /生成 AI 讲解/ }).getAttribute("aria-busy"), "false", "the new spelling is not busy");

  svc.release();
  await frame();
  await frame();
  assert.ok(document.querySelector(".aie-summary") === null, "the old answer is not shown for the new spelling");
  assert.ok(document.querySelector(".aie.is-empty"));
  assert.equal(cache.has("explain:site:sites"), false, "nor saved under the new spelling");
});

test("the spelling changes while the answer is being saved: kept under its own word, not shown for the new spelling", async () => {
  let onSet: (() => void) | null = null;
  class SavingCache extends Map<string, unknown> {
    set(k: string, v: unknown) {
      super.set(k, v);
      const hook = onSet;
      onSet = null;
      hook?.();
      return this;
    }
  }
  const cache = new SavingCache();
  setAiCacheForTest(cache);
  withTextAi();
  const svc = heldService(explanation());
  const view = mount();
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /生成 AI 讲解/ }));
  await waitFor(() => assert.equal(svc.held(), 1));
  // the card's spelling changes in the middle of saving the answer
  onSet = () => act(() => view.rerender(<View entry={{ ...site(), w: "sites" }} />));
  svc.release();
  await waitFor(() => assert.ok(cache.has("explain:site:site"), "the answer is kept for the word it was written for"));
  await frame();
  await frame();
  assert.ok(document.querySelector(".aie-summary") === null, "the new spelling does not show it");
  assert.ok(document.querySelector(".aie.is-empty"));
  assert.equal(screen.getByRole("button", { name: /生成 AI 讲解/ }).getAttribute("aria-busy"), "false");
  assert.equal(localStorage.getItem(OPEN_KEY), null, "nor is it opened");
});

test("unmounted while the explanation is written: the request is stopped", async () => {
  setAiCacheForTest(new Map());
  withTextAi();
  const svc = heldService(explanation());
  const view = mount();
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /生成 AI 讲解/ }));
  await waitFor(() => assert.equal(svc.held(), 1));
  view.unmount();
  assert.ok(svc.signals[0].aborted);
  svc.release();
  await frame();
});

test("the written answer comes back: saved under its word, shown and opened", async () => {
  const cache = new Map<string, unknown>();
  setAiCacheForTest(cache);
  withTextAi();
  const svc = heldService(explanation());
  mount();
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /生成 AI 讲解/ }));
  await waitFor(() => assert.equal(svc.held(), 1));
  svc.release();
  await waitFor(() => assert.ok(document.querySelector(".aie-summary")));
  assert.ok(cache.has("explain:site:site"));
  assert.equal(localStorage.getItem(OPEN_KEY), "1");
  assert.equal(document.querySelectorAll(".aie-sense").length, 2);
});

test("empty lists leave their sections out; family words alone are counted as 个同族词", async () => {
  const d = explanation();
  cached({ ...d, synonyms: [], antonyms: [], collocations: [], tips: [] });
  mount();
  await frame();
  assert.deepEqual(
    [...document.querySelectorAll(".aie-glance li")].map((x) => x.textContent),
    ["2 个义项", "1 个同族词"],
  );
  fireEvent.click(screen.getByRole("button", { name: "展开详情" }));
  assert.deepEqual(
    [...document.querySelectorAll(".aie-sec-title")].map((h) => h.firstChild?.textContent),
    ["核心义项与例句", "同根词族"],
  );
  assert.equal(document.querySelector(".aie-syns, .aie-cols, .aie-tips"), null);
  // the meaning without an example has no example block; the one with no translation has no empty placeholder
  cleanup();
  cached({ ...d, senses: [{ ...d.senses[0], exampleZh: "" }] });
  mount();
  await frame();
  const foot = document.querySelector(".aie-example-foot")!;
  assert.equal(foot.children.length, 1, "only the 加这条例句 pill");
  assert.ok(foot.firstElementChild?.classList.contains("ai-add"));
});

test("antonyms alone are counted as 个反义词", async () => {
  const d = explanation();
  cached({ ...d, family: [] });
  mount();
  await frame();
  assert.ok([...document.querySelectorAll(".aie-glance li")].some((x) => x.textContent === "1 个反义词"));
});

const toastText = () => document.querySelector(".toasts")?.textContent ?? "";
const own = () => store.get().progress.edits?.site;

test("一键生成并加到卡片: both buttons wait while it is written, then the whole explanation is on the card and shown", async () => {
  const cache = new Map<string, unknown>();
  setAiCacheForTest(cache);
  withTextAi();
  const svc = heldService(explanation());
  mount();
  render(<Toasts />);
  await frame();
  const go = screen.getByRole("button", { name: "一键生成并加到卡片" });
  assert.ok(go.classList.contains("btn-primary"), "the main action");
  assert.ok(screen.getByRole("button", { name: "生成 AI 讲解" }), "generating only is still there");
  fireEvent.click(go);
  await waitFor(() => assert.equal(svc.held(), 1));
  const busy = screen.getByRole("button", { name: /正在生成并加入/ });
  assert.equal(busy.getAttribute("aria-busy"), "true");
  assert.equal((busy as HTMLButtonElement).disabled, true);
  assert.equal((screen.getByRole("button", { name: "生成 AI 讲解" }) as HTMLButtonElement).disabled, true, "no second request meanwhile");
  assert.equal(own(), undefined, "nothing on the card yet");

  svc.release();
  await waitFor(() => assert.ok(document.querySelector(".aie-summary")));
  const e = own()!;
  assert.deepEqual(e.senses?.map((x) => x.zh), ["场所；遗址"], "网站 is the card's own meaning already");
  assert.deepEqual(e.ex, [{ fr: "Ce site est très utile.", zh: "这个网站很有用。" }]);
  assert.deepEqual(e.col, ["site touristique｜旅游景点"], "site web is on the card already");
  assert.deepEqual([e.syn, e.ant, e.fam], [["lieu (地方)"], ["nulle part (无处)"], ["situer (位于)"]]);
  assert.ok(e.tip?.startsWith("小结：site指网站或场所"));
  assert.ok(!e.tip?.split("\n").includes("发音：词尾e不发音。"), "a point the card has is not repeated");
  assert.ok(cache.has("explain:site:site"));
  assert.match(toastText(), /已加入卡片（共 \d+ 项：1 个意思、1 条例句、1 组搭配、1 个近义词、1 个反义词、1 个同族词、\d+ 条注意点）/);
  assert.equal(localStorage.getItem(OPEN_KEY), "1");
  assert.ok(screen.getByText("本地已存"));
});

test("the request fails: the panel says why (and a toast), and both buttons are back", async () => {
  setAiCacheForTest(new Map());
  withTextAi();
  globalThis.fetch = (async (input: RequestInfo | URL) =>
    String(input).includes("chat/completions") ? new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }) : new Response("no", { status: 404 })) as typeof fetch;
  mount();
  render(<Toasts />);
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "一键生成并加到卡片" }));
  const alert = await screen.findByRole("alert");
  assert.ok(alert.textContent && alert.textContent.length > 0);
  assert.ok(toastText().length > 0, "a toast too");
  assert.equal((screen.getByRole("button", { name: "一键生成并加到卡片" }) as HTMLButtonElement).disabled, false);
  assert.equal(own(), undefined, "nothing put on the card");
  fireEvent.click(screen.getByRole("button", { name: "关闭错误提示" }));
  assert.equal(screen.queryByRole("alert"), null);
});

test("this device cannot keep it: shown and put on the card all the same, and said so (no 本地已存)", async () => {
  class FullCache extends Map<string, unknown> {
    set(): this {
      throw new Error("QuotaExceededError");
    }
  }
  setAiCacheForTest(new FullCache());
  withTextAi();
  const svc = heldService(explanation());
  mount();
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "一键生成并加到卡片" }));
  await waitFor(() => assert.equal(svc.held(), 1));
  svc.release();
  await waitFor(() => assert.ok(document.querySelector(".aie-summary")));
  assert.ok(own()?.senses?.length, "on the card");
  assert.equal(screen.queryByText("本地已存"), null);
  assert.ok(screen.getByText("未写入本地缓存"));
  assert.match(document.querySelector(".aie-foot .aie-meta")?.textContent ?? "", /未写入本地缓存/);
});

test("a damaged saved explanation is no explanation: the empty card, no crash", async () => {
  setAiCacheForTest(new Map([["explain:site:site", { at: 1, provider: "x", model: "y", data: { senses: "nope", tips: [null] } }]]));
  withTextAi();
  mount();
  await frame();
  assert.ok(document.querySelector(".aie.is-empty"));
  assert.ok(screen.getByRole("button", { name: "一键生成并加到卡片" }));
});

test("a saved explanation: 全部加到卡片 (with how many) puts it all on, offline; then 已全部在卡片上", async () => {
  cached();
  globalThis.fetch = (async () => {
    throw new Error("offline");
  }) as typeof fetch;
  mount();
  render(<Toasts />);
  await frame();
  const all = screen.getByRole("button", { name: /全部加到卡片/ });
  const n = Number(all.querySelector(".aie-apply-count")?.textContent);
  assert.ok(n > 5);
  fireEvent.click(all);
  await frame();
  assert.ok(own()?.senses?.length && own()?.tip?.includes("辨析：lieu — "), "the meanings and the prose are on the card");
  assert.match(toastText(), new RegExp(`共 ${n} 项`), "the count shown is what was added");
});

test("全部加到卡片 on a card that has it all: 已全部在卡片上, disabled", async () => {
  cached({ ...explanation(), senses: [{ pos: "n.m.", zh: "网站", explain: "", example: "", exampleZh: "" }], synonyms: [], antonyms: [], family: [], collocations: [{ fr: "site web", zh: "网站" }], tips: ["发音：词尾e不发音。"], summary: "" });
  mount();
  await frame();
  const done = screen.getByRole("button", { name: /已全部在卡片上/ });
  assert.equal((done as HTMLButtonElement).disabled, true);
});

test("一键生成并加到卡片 for an own word deleted while it is written: nothing is written anywhere", async () => {
  setAiCacheForTest(new Map());
  withTextAi();
  let id = "";
  act(() => {
    id = createCustomWord({ w: "truc", pos: "n.m.", zh: "东西" });
  });
  const svc = heldService(explanation());
  mount({ ...testEntry(id, "truc", "东西") });
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "一键生成并加到卡片" }));
  await waitFor(() => assert.equal(svc.held(), 1));
  act(() => deleteCustomWord(id));
  svc.release();
  await frame();
  await frame();
  assert.equal(store.get().progress.custom?.[id], undefined, "the word is not brought back");
  assert.equal(document.querySelector(".aie-summary"), null);
});

test("一键生成并加到卡片 while the word list changes: the answer is dropped", async () => {
  setAiCacheForTest(new Map());
  withTextAi();
  const svc = heldService(explanation());
  mount();
  await frame();
  fireEvent.click(screen.getByRole("button", { name: "一键生成并加到卡片" }));
  await waitFor(() => assert.equal(svc.held(), 1));
  act(() => store.useDataset("another-list"));
  svc.release();
  await frame();
  await frame();
  assert.equal(store.get().progress.edits?.site, undefined, "nothing written to the other list");
  store.useDataset("francais-b2-lexicon");
});

/* ---------- one rule for a single 加到卡片, 全部加到卡片 and 移除 ---------- */

const tipLinesOf = () => (own()?.tip ?? "").split("\n").filter(Boolean);
const MULTI = "注意：site是阳性，\n说le site。";
const MULTI_LINE = "注意：site是阳性， 说le site。";

test("a point written over two lines: one point on the card, added once whichever button comes first, and removable", async () => {
  // single first, then 全部加到卡片
  cached({ ...explanation(), tips: [MULTI] });
  localStorage.setItem(OPEN_KEY, "1");
  mount();
  render(<Toasts />);
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /^加到卡片：注意点 1/ }));
  await frame();
  assert.deepEqual(tipLinesOf(), [MULTI_LINE], "joined on one line, as the batch writes it");
  fireEvent.click(screen.getByRole("button", { name: /全部加到卡片/ }));
  await frame();
  assert.equal(tipLinesOf().filter((t) => t.includes("site是阳性")).length, 1, "not twice, in no form");
  const on = screen.getByRole("button", { name: /^已加 · 移除：注意点 1/ });
  fireEvent.click(on);
  await frame();
  assert.ok(!tipLinesOf().includes(MULTI_LINE), "taken off again");
  assert.ok(screen.getByRole("button", { name: /^加到卡片：注意点 1/ }));
  cleanup();

  // 全部加到卡片 first, then the single button says 已加 and removes it
  resetProgress();
  cached({ ...explanation(), tips: [MULTI] });
  mount();
  render(<Toasts />);
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /全部加到卡片/ }));
  await frame();
  assert.equal(tipLinesOf().filter((t) => t.includes("site是阳性")).length, 1);
  const mine = screen.getByRole("button", { name: /^已加 · 移除：注意点 1/ });
  fireEvent.click(mine);
  await frame();
  assert.ok(!tipLinesOf().some((t) => t.includes("site是阳性")));
  assert.ok(!toastText().includes("满了"), "nothing said to be full");
});

test("« 场所;遗址 » from AI and « 场所；遗址 » on the card are the same meaning: one state for single and batch, removable, never « full »", async () => {
  cached({ ...explanation(), senses: [{ pos: "n.m.", zh: "场所;遗址", explain: "", example: "", exampleZh: "" }] });
  localStorage.setItem(OPEN_KEY, "1");
  act(() => void addManyToCard("site", [{ sense: { pos: "n.m.", zh: "场所；遗址" } }]));
  mount();
  render(<Toasts />);
  await frame();
  const on = screen.getByRole("button", { name: /^已加 · 移除：场所;遗址/ });
  assert.equal(on.getAttribute("aria-pressed"), "true");
  // the batch does not count it either
  const before = own()?.senses?.length;
  fireEvent.click(screen.getByRole("button", { name: /全部加到卡片/ }));
  await frame();
  assert.equal(own()?.senses?.length, before, "not added a second time");
  fireEvent.click(screen.getByRole("button", { name: /^已加 · 移除：场所;遗址/ }));
  await frame();
  assert.deepEqual(own()?.senses ?? [], [], "removed");
  fireEvent.click(screen.getByRole("button", { name: /^加这个意思：场所;遗址/ }));
  await frame();
  assert.deepEqual(own()?.senses?.map((s) => s.zh), ["场所;遗址"]);
  assert.ok(!toastText().includes("满了"), "nothing said to be full");
});

test("an example over 400 characters and a meaning over 300: stored cut, then shown as 已加 · 移除 and removable", async () => {
  const longEx = `Ce site ${"est vraiment très utile ".repeat(20)}.`;
  const longZh = `场所${"非常".repeat(160)}`;
  assert.ok(longEx.length > 400 && longZh.length > 300);
  cached({ ...explanation(), senses: [{ pos: "n.m.", zh: longZh, explain: "", example: longEx, exampleZh: "例句。" }] });
  localStorage.setItem(OPEN_KEY, "1");
  mount();
  render(<Toasts />);
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /^加这条例句：Ce site/ }));
  fireEvent.click(screen.getByRole("button", { name: /^加这个意思：场所/ }));
  await frame();
  assert.equal(own()?.ex?.[0].fr.length, 400, "the example is cut as stored");
  assert.equal(own()?.senses?.[0].zh.length, 300, "the meaning is cut as stored");
  const exOn = screen.getByRole("button", { name: /^已加 · 移除：Ce site/ });
  const senseOn = screen.getByRole("button", { name: /^已加 · 移除：场所/ });
  // the batch sees them as there too
  assert.match(screen.getByRole("button", { name: /全部加到卡片|已全部在卡片上/ }).textContent ?? "", /./);
  fireEvent.click(exOn);
  fireEvent.click(senseOn);
  await frame();
  assert.deepEqual(own()?.ex ?? [], []);
  assert.deepEqual(own()?.senses ?? [], []);
  // clicked again: added again, no « full » message
  fireEvent.click(screen.getByRole("button", { name: /^加这条例句：Ce site/ }));
  await frame();
  assert.equal(own()?.ex?.length, 1);
  assert.ok(!toastText().includes("满了"));
});

test("a single 加到卡片 on a full part says so; one already there is never called full", async () => {
  cached();
  localStorage.setItem(OPEN_KEY, "1");
  act(() => void addManyToCard("site", Array.from({ length: 6 }, (_, i) => ({ sense: { pos: "n.m.", zh: `意思${i}` } }))));
  mount();
  render(<Toasts />);
  await frame();
  fireEvent.click(screen.getByRole("button", { name: /^加这个意思：场所；遗址/ }));
  await frame();
  assert.match(toastText(), /满了/);
});

/* ---------- 一键生成并加到卡片 and where the panel is ---------- */

test("inSight: in a sheet, only the sheet's visible part counts (its margins cut what scrolled past its edges)", () => {
  const sheet = document.createElement("div");
  sheet.className = "sheet";
  const el = document.createElement("section");
  sheet.append(el);
  document.body.append(sheet);
  sheet.getBoundingClientRect = () => rect(32, 600); // 32 … 632 on a 768 screen
  const at = (top: number, height: number) => {
    el.getBoundingClientRect = () => rect(top, height);
    return inSight(el);
  };
  assert.equal(at(-100, 116), false, "bottom at 16: above the sheet's top edge (32)");
  assert.equal(at(-100, 140), true, "bottom at 40: inside");
  assert.equal(at(640, 100), false, "top below the sheet's bottom (632)");
  assert.equal(at(600, 100), true);
  sheet.remove();
  // on a page: the screen
  document.body.append(el);
  el.getBoundingClientRect = () => rect(-50, 40);
  assert.equal(inSight(el), false);
  el.getBoundingClientRect = () => rect(-50, 60);
  assert.equal(inSight(el), true);
  el.remove();
});

async function generateAndAddWithPanelAt(panel: { top: number; height: number }) {
  setAiCacheForTest(new Map());
  withTextAi();
  const svc = heldService(explanation());
  mount();
  await frame();
  const sheet = document.querySelector<HTMLElement>(".sheet")!;
  const card = document.querySelector<HTMLElement>(".aie")!;
  sheet.getBoundingClientRect = () => rect(32, 600);
  sheet.scrollTop = 500;
  let top = panel.top;
  card.getBoundingClientRect = () => rect(top, panel.height);
  fireEvent.click(screen.getByRole("button", { name: "一键生成并加到卡片" }));
  await waitFor(() => assert.equal(svc.held(), 1));
  // the card grows above the panel as the answer goes on it: the panel moves 60px down
  const stop = store.subscribe(() => {
    top = panel.top + 60;
  });
  svc.release();
  await waitFor(() => assert.ok(document.querySelector(".aie-summary")));
  await frame();
  stop();
  return sheet.scrollTop;
}

test("一键生成并加到卡片 with the panel scrolled above the sheet's top edge: the sheet is not pulled", async () => {
  assert.equal(await generateAndAddWithPanelAt({ top: -100, height: 116 }), 500, "bottom at 16 < sheet top 32: out of sight, left alone");
});

test("一键生成并加到卡片 with the panel below the sheet's bottom edge: the sheet is not pulled", async () => {
  assert.equal(await generateAndAddWithPanelAt({ top: 640, height: 200 }), 500);
});

test("一键生成并加到卡片 with the panel in the sheet's visible part: it stays where it was", async () => {
  assert.equal(await generateAndAddWithPanelAt({ top: 100, height: 200 }), 560, "the sheet scrolls by as much as the panel moved");
});

/* ---------- the card changed while the entry shown is a copy kept while it loads again ---------- */

const twoSenses = (): Entry =>
  testEntry("site", "site", "网站", { senses: [{ pos: "n.m.", zh: "网站", en: "" }, { pos: "n.m.", zh: "场所", en: "" }], ex: [{ en: "Ce site est très utile.", zh: "这个网站很有用。" }] });
const senseAndExample = (): WordExplanation => ({
  summary: "",
  senses: [{ pos: "n.m.", zh: "场所", explain: "", example: "Ce site est très utile.", exampleZh: "这个网站很有用。" }],
  synonyms: [],
  antonyms: [],
  collocations: [],
  tips: [],
  family: [],
});
const applyCount = () => Number(screen.getByRole("button", { name: /全部加到卡片/ }).querySelector(".aie-apply-count")?.textContent);

test("an atlas example and meaning taken off while the card loads again: the buttons, the count and 全部加到卡片 go by the card as it is now", async () => {
  cached(senseAndExample());
  localStorage.setItem(OPEN_KEY, "1");
  const { hideExample, hideSense } = await import("../store/decks");
  // the entry shown stays the copy from before (the chunk loads again): only the store changes
  mount(twoSenses());
  render(<Toasts />);
  await frame();
  assert.equal((screen.getByRole("button", { name: /已全部在卡片上/ }) as HTMLButtonElement).disabled, true, "both on the card at first");
  assert.ok(screen.getByRole("button", { name: /卡片已有：场所/ }));

  act(() => {
    hideExample("site", 0);
    hideSense("site", 1);
  });
  await frame();
  assert.equal(applyCount(), 2, "the meaning and the example can go in again");
  for (const name of [/加这个意思：场所/, /加这条例句：Ce site est très utile\./]) {
    const b = screen.getByRole("button", { name }) as HTMLButtonElement;
    assert.equal(b.disabled, false, String(name));
    assert.equal(b.getAttribute("aria-pressed"), "false");
  }
  fireEvent.click(screen.getByRole("button", { name: /全部加到卡片/ }));
  await frame();
  assert.deepEqual(own()?.senses, [{ pos: "n.m.", zh: "场所" }]);
  assert.deepEqual(own()?.ex?.map((x) => x.fr), ["Ce site est très utile."]);
  assert.match(toastText(), /共 2 项/, "the count shown is what was added");
  assert.ok(screen.getByRole("button", { name: /已全部在卡片上/ }));
  assert.ok(screen.getByRole("button", { name: /已加 · 移除：场所/ }));
});

test("own example and meaning taken off while the card loads again: they can be added again, one by one or all at once", async () => {
  cached(senseAndExample());
  localStorage.setItem(OPEN_KEY, "1");
  const { removeFromCard, setWordEdit } = await import("../store/decks");
  const { editedEntry } = await import("../atlas/merge");
  const base = testEntry("site", "site", "网站");
  act(() => setWordEdit("site", { ex: [{ fr: "Ce site est très utile.", zh: "这个网站很有用。" }], senses: [{ pos: "n.m.", zh: "场所" }] }));
  // the copy shown has them (made before they were taken off)
  mount(editedEntry(base, own()!));
  render(<Toasts />);
  await frame();
  assert.ok(screen.getByRole("button", { name: /已加 · 移除：场所/ }));
  act(() => {
    removeFromCard("site", { ex: "Ce site est très utile." });
    removeFromCard("site", { sense: "场所" });
  });
  await frame();
  assert.equal(own(), undefined, "nothing of the learner's left");
  assert.equal(applyCount(), 2);
  fireEvent.click(screen.getByRole("button", { name: /加这个意思：场所/ }));
  await frame();
  assert.deepEqual(own()?.senses, [{ pos: "n.m.", zh: "场所" }], "added one by one");
  assert.equal(applyCount(), 1, "the example is still to add");
  fireEvent.click(screen.getByRole("button", { name: /全部加到卡片/ }));
  await frame();
  assert.deepEqual(own()?.ex?.map((x) => x.fr), ["Ce site est très utile."]);
  assert.ok(screen.getByRole("button", { name: /已全部在卡片上/ }));
});
