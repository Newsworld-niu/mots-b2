import { resetTestDom, testWindow } from "../test-dom";
import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { useMemo } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { setAiCacheForTest } from "../ai/cache";
import { AtlasContext } from "../atlas/context";
import { setConfusablesForTest } from "../atlas/confusables";
import { setConjForTest } from "../atlas/conj";
import { withUserData } from "../atlas/merge";
import type { Atlas } from "../atlas/types";
import { setBaseFamiliesForTest } from "../lib/families";
import { stopAudio } from "../lib/audio";
import { addToCard, createCustomWord } from "../store/decks";
import { go } from "../lib/router";
import { undoLastStep } from "../store/session";
import { commitJourney, flush, journeyGuard, resetProgress, store, useStore, type Step } from "../store/store";
import { evictingAtlas, testEntry, type EvictingAtlas } from "../test-atlas";

// pages import their stylesheets: load .css as an empty module here (the build handles it for real)
register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));
const { Learn } = await import("./Learn");

const realFetch = globalThis.fetch;
const realAudio = (globalThis as Record<string, unknown>).Audio;
let played: string[] = [];

/** Recordings started (new Audio(url)); they never end on their own here. */
class FakeAudio {
  playbackRate = 1;
  onended: (() => void) | null = null;
  onpause: (() => void) | null = null;
  constructor(url: string) {
    played.push(url);
  }
  async play() {}
  pause() {
    this.onpause?.();
  }
}

/** The app's shell: the atlas as the learner sees it, rebuilt after every change of a card (as in App). */
function Shell({ base }: { base: Atlas }) {
  const custom = useStore((s) => s.progress.custom);
  const edits = useStore((s) => s.progress.edits);
  const atlas = useMemo(() => withUserData(base, custom, edits), [base, custom, edits]);
  return (
    <AtlasContext.Provider value={atlas}>
      <Learn />
    </AtlasContext.Provider>
  );
}

const settle = () => act(() => new Promise<void>((r) => setTimeout(r, 20)));

function startSession(steps: Step[]) {
  store.progress((p) => ({ ...p, session: { id: "s-test", started: Date.now(), steps, index: 0, graded: {}, newIds: ["site"], reviewIds: [] } }));
}

let fake: EvictingAtlas;
beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  played = [];
  (globalThis as Record<string, unknown>).Audio = FakeAudio;
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
  setBaseFamiliesForTest([]);
  setConjForTest({ v: 1, verbs: {} });
  setConfusablesForTest({ v: 1, groups: [], byEntry: {} });
  fake = evictingAtlas(
    [
      testEntry("site", "site", "网站", { ex: [{ en: "Le site est ouvert.", zh: "网站开放了。" }] }),
      testEntry("lieu", "lieu", "地方", { ex: [{ en: "Un lieu calme.", zh: "安静的地方。" }] }),
    ],
    { audio: (ref) => `/audio/${ref.id}.mp3` },
  );
  store.settings({ autoplay: true, accent: "uk", sfx: false });
});

afterEach(() => {
  cleanup();
  go({ page: "today" }, null, true);
  stopAudio();
  resetProgress();
  flush();
  setConjForTest(null);
  setConfusablesForTest(null);
  (globalThis as Record<string, unknown>).Audio = realAudio;
  globalThis.fetch = realFetch;
  resetTestDom();
});

test("Intro: adding a meaning, an example or a new card does not read the word again, and the card stays mounted", async () => {
  startSession([
    { id: "site", kind: "intro" },
    { id: "site", kind: "meaning", options: ["site", "lieu"] },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.ok(document.querySelector(".intro .entry"), "the card is shown");
  assert.deepEqual(played, ["/audio/site.mp3"], "read once when the card shows");

  // the chunk was pushed out of the cache meanwhile: every change below makes an atlas whose peek misses
  fake.evict("site");
  fake.hold();
  const unmounted: string[] = [];
  const watch = new MutationObserver(() => {
    if (!document.querySelector(".intro .entry")) unmounted.push(document.querySelector(".learn-stage")?.innerHTML ?? "");
  });
  watch.observe(document.body, { childList: true, subtree: true });

  act(() => {
    addToCard("site", { sense: { pos: "n.m.", zh: "场所" } });
  });
  assert.ok(document.querySelector(".intro .entry"), "the card stays while the changed entry loads");
  act(() => {
    addToCard("site", { ex: { fr: "Ce site est utile.", zh: "这个网站很有用。" } });
  });
  act(() => {
    createCustomWord({ w: "truc", pos: "n.m.", zh: "东西" });
  });
  assert.ok(document.querySelector(".intro .entry"));
  fake.release();
  await settle();
  await act(async () => {
    await new Promise<void>((r) => setTimeout(r, 0));
  });
  watch.disconnect();

  assert.equal(unmounted.length, 0, "never unmounted (no spinner, no scroll back to the top)");
  assert.deepEqual(played, ["/audio/site.mp3"], "not read again after the card changed");
  const text = document.querySelector(".intro .entry")?.textContent ?? "";
  assert.ok(text.includes("场所"), "the added meaning is shown");
  assert.ok(text.includes("Ce site est utile."), "the added example is shown");
});

test("Intro: the next word, or another voice, is read as usual", async () => {
  startSession([
    { id: "site", kind: "intro" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"]);
  act(() => store.settings({ accent: "us" }));
  await settle();
  assert.equal(played.length, 2, "another voice reads it again");
  act(() => {
    document.querySelector<HTMLButtonElement>(".intro-verdict-row .btn-primary")!.click();
  });
  await settle();
  assert.equal(played.at(-1), "/audio/lieu.mp3", "the next card is read");
});

test("Quiz (listen): changing the card does not play the word again", async () => {
  startSession([{ id: "site", kind: "listen", options: ["site", "lieu"] }]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"]);
  act(() => {
    addToCard("site", { ex: { fr: "Ce site est utile.", zh: "这个网站很有用。" } });
  });
  act(() => {
    createCustomWord({ w: "truc", pos: "n.m.", zh: "东西" });
  });
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"]);
});

test("Quiz (dictation): changing the card does not play the sentence again; undoing the answer plays it again", async () => {
  go({ page: "learn" }, null, true);
  startSession([
    { id: "site", kind: "dictation" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"], "the sentence plays when the question shows");

  fake.evict("site");
  act(() => {
    addToCard("site", { sense: { pos: "n.m.", zh: "场所" } });
  });
  act(() => {
    addToCard("site", { col: "site web｜网站" });
  });
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"], "not played again after the card changed");

  // answer, then undo: the question is asked again and plays again
  const input = document.querySelector<HTMLInputElement>(".learn-stage input")!;
  assert.ok(input, "the dictation field");
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
    set.call(input, "site");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    if (input.form) input.form.requestSubmit();
    else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  assert.ok(store.get().progress.session?.pending, "answered");
  const before = played.length;
  act(() => {
    undoLastStep();
  });
  await settle();
  assert.equal(store.get().progress.session?.pending, undefined, "the answer is undone");
  assert.equal(played.length, before + 1, "the question plays again");
  assert.equal(played.at(-1), "/audio/site.mp3");
});

test("Intro: not read while a word sheet is open on top (#/learn?w=…); read once it closes", async () => {
  go({ page: "learn" }, "lieu", true);
  startSession([{ id: "site", kind: "intro" }]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, [], "the sheet is open: nothing read");
  act(() => go({ page: "learn" }, null));
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"], "read once the sheet closed");
  act(() => go({ page: "learn" }, "lieu"));
  await settle();
  act(() => go({ page: "learn" }, null));
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"], "already read: not again after another sheet");
});

test("Quiz (listen): not played under an open word sheet, played once it closes", async () => {
  go({ page: "learn" }, "lieu", true);
  startSession([{ id: "site", kind: "listen", options: ["site", "lieu"] }]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, []);
  act(() => go({ page: "learn" }, null));
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"]);
});

test("Intro: turning 自动播放 on for the card shown reads it once", async () => {
  store.settings({ autoplay: false });
  go({ page: "learn" }, null, true);
  startSession([{ id: "site", kind: "intro" }]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, []);
  act(() => store.settings({ autoplay: true }));
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"]);
  act(() => store.settings({ autoplay: false }));
  act(() => store.settings({ autoplay: true }));
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"], "not again for the same card");
});

test("Feedback: each sense of a word with several is one flex item (number + one span of mixed text)", async () => {
  go({ page: "learn" }, null, true);
  startSession([
    { id: "site", kind: "dictation" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  act(() => {
    addToCard("site", { sense: { pos: "n.m.", zh: "场所；地点（le site强调地点）" } });
  });
  await settle();
  const input = document.querySelector<HTMLInputElement>(".learn-stage input")!;
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
    set.call(input, "site");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    if (input.form) input.form.requestSubmit();
    else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
  await settle();
  const senses = [...document.querySelectorAll<HTMLElement>(".feedback-sense")];
  assert.equal(senses.length, 2, "both senses shown");
  for (const s of senses) {
    assert.equal(s.childNodes.length, 2, "the number and one span, no loose tokens");
    assert.equal(s.children[0].tagName, "B");
    assert.equal(s.children[1].tagName, "SPAN");
  }
  const mixed = senses[1].children[1];
  assert.equal(mixed.textContent, "场所；地点（le site强调地点）");
  assert.equal(mixed.querySelector('.mx-fr[lang="fr"]')?.textContent, "le site");
});

test("Intro: 全部加到卡片 from a saved AI explanation puts it all on the card without reading the word again or remounting it", async () => {
  setAiCacheForTest(
    new Map([
      [
        "explain:site:site",
        {
          at: 1,
          provider: "deepseek",
          model: "deepseek-chat",
          data: {
            summary: "site指网站或场所。",
            senses: [{ pos: "n.m.", zh: "场所", explain: "指地点。", example: "Ce site est utile.", exampleZh: "这个地方很有用。" }],
            synonyms: [{ fr: "lieu", zh: "地方", diff: "lieu更泛。" }],
            antonyms: [],
            collocations: [{ fr: "site web", zh: "网站" }],
            tips: ["注意：site是阳性。"],
            family: [],
          },
        },
      ],
    ]),
  );
  startSession([
    { id: "site", kind: "intro" },
    { id: "site", kind: "meaning", options: ["site", "lieu"] },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.deepEqual(played, ["/audio/site.mp3"]);
  const card = document.querySelector(".intro .entry");
  fake.evict("site");
  fireEvent.click(await screen.findByRole("button", { name: /全部加到卡片/ }));
  await settle();
  await settle();
  assert.equal(document.querySelector(".intro .entry"), card, "the same card element");
  assert.deepEqual(played, ["/audio/site.mp3"], "not read again");
  const text = card?.textContent ?? "";
  assert.ok(text.includes("场所") && text.includes("Ce site est utile.") && text.includes("小结：site指网站或场所。"));
  setAiCacheForTest(null);
});

function typeAndSubmit(input: HTMLInputElement, value: string) {
  act(() => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")!.set!;
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  act(() => {
    if (input.form) input.form.requestSubmit();
    else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  });
}

test("Quiz (spell): giving up hides empty box and hanging answer, and fills the example blank", async () => {
  go({ page: "learn" }, null, true);
  startSession([
    { id: "site", kind: "spell" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.ok(document.querySelector(".spell-field"), "input is shown before answering");
  assert.notEqual(document.querySelector(".prompt .blank")?.textContent?.trim(), "site", "blank is empty before answering");

  fireEvent.click(screen.getByRole("button", { name: "不会，看卡片" }));
  await settle();
  act(() => go({ page: "learn" }, null));
  await settle();

  assert.equal(document.querySelectorAll(".spell-field").length, 0, "no empty input box after give-up");
  assert.equal(document.querySelectorAll(".spell-right").length, 0, "no hanging answer next to an empty box");
  assert.equal(document.querySelector(".prompt .blank")?.textContent, "site", "example blank filled with sentence hidden form");
  assert.ok(document.querySelector('.feedback[role="status"]')?.textContent?.includes("site"), "feedback card still exposes the answer");
});

test("Quiz (spell): typing wrong shows <del> typed word and <ins> target, fills example blank, and undo restores focused input", async () => {
  go({ page: "learn" }, null, true);
  startSession([
    { id: "site", kind: "spell" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  const input = document.querySelector<HTMLInputElement>(".spell-field")!;
  assert.ok(input, "spelling input present");
  typeAndSubmit(input, "sitte");
  await settle();

  assert.equal(document.querySelectorAll(".spell-field").length, 0, "input is replaced by static result after submit");
  assert.equal(document.querySelector(".spell-alone del")?.textContent, "sitte", "wrong input shown semantically in <del>");
  assert.equal(document.querySelector(".spell-alone ins")?.textContent, "site", "correct answer shown semantically in <ins>");
  assert.equal(document.querySelector(".prompt .blank")?.textContent, "site", "example blank filled after wrong answer");

  fireEvent.click(screen.getByRole("button", { name: /撤销/ }));
  await settle();

  assert.equal(store.get().progress.session?.pending, undefined, "pending cleared after undo");
  const restored = document.querySelector<HTMLInputElement>(".spell-field")!;
  assert.ok(restored, "input restored after undo");
  assert.equal(document.activeElement === restored, true, "input regains focus after undo");
  assert.notEqual(document.querySelector(".prompt .blank")?.textContent?.trim(), "site", "example blank cleared again after undo");

  typeAndSubmit(restored, "site");
  await settle();
  assert.equal(store.get().progress.session?.pending?.correct, true, "can submit right answer after undo");
  assert.equal(document.querySelector(".prompt .blank")?.textContent, "site", "example blank filled after right answer");
  assert.equal(document.querySelectorAll(".spell-field").length, 0, "no readonly input box left after right answer");
  assert.equal(document.querySelector(".spell-alone")?.textContent, "site", "accepted answer shown cleanly");
});

test("Quiz (dictation): giving up displays target in the sentence blank with no empty box", async () => {
  go({ page: "learn" }, null, true);
  startSession([
    { id: "site", kind: "dictation" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.ok(document.querySelector(".spell-sentence .spell-field"), "dictation input in sentence before answering");

  fireEvent.click(screen.getByRole("button", { name: "不会，看卡片" }));
  await settle();
  act(() => go({ page: "learn" }, null));
  await settle();

  assert.equal(document.querySelectorAll(".spell-field").length, 0, "no empty input box in dictation after give-up");
  assert.equal(document.querySelectorAll(".spell-sentence del").length, 0, "no wrong-word deletion after give-up");
  assert.equal(document.querySelector(".spell-sentence ins")?.textContent, "site", "sentence blank shows target in <ins>");
  assert.ok(document.querySelector(".spell-sentence")?.textContent?.includes("Le ") && document.querySelector(".spell-sentence")?.textContent?.includes(" est ouvert."));
});

test("Quiz (dictation): typing wrong shows <del> and <ins> in sentence, and undo returns to focused input", async () => {
  go({ page: "learn" }, null, true);
  startSession([
    { id: "site", kind: "dictation" },
    { id: "lieu", kind: "intro" },
  ]);
  render(<Shell base={fake.atlas} />);
  await settle();
  const input = document.querySelector<HTMLInputElement>(".spell-sentence .spell-field")!;
  typeAndSubmit(input, "sitte");
  await settle();

  assert.equal(document.querySelectorAll(".spell-field").length, 0, "input replaced by inline diff after submit");
  assert.equal(document.querySelector(".spell-sentence del")?.textContent, "sitte", "wrong word in <del> inside sentence");
  assert.equal(document.querySelector(".spell-sentence ins")?.textContent, "site", "target in <ins> inside sentence");

  fireEvent.click(screen.getByRole("button", { name: /撤销/ }));
  await settle();

  const restored = document.querySelector<HTMLInputElement>(".spell-sentence .spell-field")!;
  assert.ok(restored, "dictation input restored on undo");
  assert.equal(document.activeElement === restored, true, "dictation input focused on undo");
});

test("Quiz (spell): noun with article keeps sentence form in blank and article+noun in target; no-sentence give-up keeps answer in feedback", async () => {
  const custom = evictingAtlas(
    [
      testEntry("maison", "maison", "房子", {
        art: "une",
        g: "f",
        senses: [{ pos: "n.f.", zh: "房子", en: "" }],
        ex: [{ en: "Cette maison est belle.", zh: "这房子很美。" }],
      }),
      testEntry("bref", "bref", "简短的", { senses: [{ pos: "adj.", zh: "简短的", en: "" }], ex: [] }),
    ],
    { audio: (ref) => `/audio/${ref.id}.mp3` },
  );
  go({ page: "learn" }, null, true);
  startSession([
    { id: "maison", kind: "spell" },
    { id: "bref", kind: "spell" },
  ]);
  render(<Shell base={custom.atlas} />);
  await settle();

  const input = document.querySelector<HTMLInputElement>(".spell-field")!;
  typeAndSubmit(input, "un maison");
  await settle();

  assert.equal(document.querySelector(".spell-alone del")?.textContent, "un maison", "typed wrong-article form shown in <del>");
  assert.equal(document.querySelector(".spell-alone ins")?.textContent, "une maison", "full article+noun target shown in <ins>");
  assert.equal(document.querySelector(".prompt .blank")?.textContent, "maison", "example blank uses sentence hidden form, not article+noun target");
  assert.ok(document.querySelector(".feedback-verdict")?.textContent?.includes("冠词要用 une"), "article-wrong verdict preserved");

  fireEvent.click(screen.getByRole("button", { name: /继续/ }));
  await settle();
  fireEvent.click(screen.getByRole("button", { name: "不会，看卡片" }));
  await settle();
  act(() => go({ page: "learn" }, null));
  await settle();

  assert.equal(document.querySelectorAll(".spell-field").length, 0, "no empty box on no-sentence give-up");
  assert.equal(document.querySelectorAll(".spell-right").length, 0, "no hanging answer on no-sentence give-up");
  assert.ok(document.querySelector('.feedback[role="status"]')?.textContent?.includes("bref"), "feedback status exposes answer when no example sentence");
});

test("Quiz (spell): restored give-up session shows no empty box and fills blank; accent-only keeps ok state", async () => {
  const custom = evictingAtlas(
    [
      testEntry("ecouter", "écouter", "听", { senses: [{ pos: "v.", zh: "听", en: "" }], ex: [{ en: "J'aime écouter la radio.", zh: "我喜欢听广播。" }] }),
    ],
    { audio: (ref) => `/audio/${ref.id}.mp3` },
  );
  go({ page: "learn" }, null, true);
  // Restored session already in give-up state (pending.value === "")
  store.progress((p) => ({
    ...p,
    session: {
      id: "s-restored",
      started: Date.now(),
      steps: [{ id: "ecouter", kind: "spell" }],
      index: 0,
      graded: {},
      newIds: [],
      reviewIds: ["ecouter"],
      pending: { correct: false, value: "" },
    },
  }));
  const first = render(<Shell base={custom.atlas} />);
  await settle();
  assert.equal(document.querySelectorAll(".spell-field").length, 0, "restored give-up has no empty input box");
  assert.equal(document.querySelectorAll(".spell-right").length, 0, "restored give-up has no hanging answer");
  assert.equal(document.querySelector(".prompt .blank")?.textContent, "écouter", "restored give-up fills example blank");
  first.unmount();

  // Accent-only answer still shows ok state and fills example blank
  startSession([{ id: "ecouter", kind: "spell" }]);
  render(<Shell base={custom.atlas} />);
  await settle();
  typeAndSubmit(document.querySelector<HTMLInputElement>(".spell-field")!, "ecouter");
  await settle();
  assert.equal(document.querySelectorAll(".spell-field").length, 0, "no readonly input box after accent-only answer");
  assert.equal(document.querySelector(".spell-alone .spell-ok")?.textContent, "ecouter", "typed word shown in ok state");
  assert.equal(document.querySelector(".prompt .blank")?.textContent, "écouter", "example blank filled with accented form");
  assert.ok(document.querySelector(".feedback-verdict")?.textContent?.includes("只是重音不对"), "accent-only verdict preserved");
});

test("the active journey always offers today's plan editor", async () => {
  startSession([{ id: "site", kind: "intro" }]);
  render(<Shell base={fake.atlas} />);
  await settle();
  assert.ok(screen.queryByRole("button", { name: "调整今日计划" }));
});

test("cancel and Escape keep a spelling draft and keyboard input never grades under the editor", async () => {
  go({ page: "learn" }, null, true);
  startSession([{ id: "site", kind: "spell" }]);
  render(<Shell base={fake.atlas} />);
  const input = await screen.findByRole("textbox");
  fireEvent.change(input, { target: { value: "sit" } });
  const before = store.get().progress;
  fireEvent.click(screen.getByRole("button", { name: "调整今日计划" }));
  const total = await screen.findByLabelText("新词今日总量");
  fireEvent.change(total, { target: { value: "-1" } });
  assert.equal(total.getAttribute("aria-invalid"), "true");
  assert.equal(screen.getByText("仅应用到今天").hasAttribute("disabled"), true);
  fireEvent.keyDown(document.body, { key: "Enter" });
  fireEvent.keyDown(document.body, { key: "Escape" });
  assert.equal(screen.queryByRole("dialog"), null);
  assert.equal(store.get().progress, before);
  assert.equal(document.querySelector<HTMLInputElement>(".spell-field")?.value, "sit");
  assert.equal(input.isConnected, true);
});

test("in-journey stop is reversible, zero stays distinct and saving defaults is opt-in", async () => {
  const defaults = store.get().settings;
  startSession([{ id: "site", kind: "intro" }, { id: "site", kind: "meaning", options: ["site", "lieu"] }]);
  render(<Shell base={fake.atlas} />);
  fireEvent.click(screen.getByRole("button", { name: "调整今日计划" }));
  fireEvent.click(await screen.findByText("今天到此为止"));
  fireEvent.click(screen.getByText("仅应用到今天"));
  await screen.findByText("今天已暂停");
  assert.equal(store.get().progress.today?.mode, "stop");
  assert.equal(store.get().progress.today?.dailyNew, 1);
  assert.equal(store.get().settings.dailyNew, defaults.dailyNew);
  fireEvent.click(screen.getByRole("button", { name: "调整今日计划" }));
  fireEvent.click(await screen.findByText("两项都学"));
  fireEvent.change(screen.getByLabelText("复习今日总量"), { target: { value: "5" } });
  fireEvent.click(screen.getByLabelText(/同时保存为每日设置/));
  fireEvent.click(screen.getByText("应用并保存每日"));
  await screen.findByText("初次见面");
  assert.equal(store.get().settings.dailyReviewCap, 5);
  assert.equal(store.get().settings.dailyNew, 1);
  assert.equal(store.get().progress.session?.newIds.length, 1);
});

import { Toasts } from "../ui/Toast";
import { Rating } from "../store/srs";

for (const action of ["完成", "再练 1 个错词"]) {
  test("summary uses updated defaults for " + action, async () => {
    Object.assign(globalThis, {
      screen: testWindow.screen, ResizeObserver: testWindow.ResizeObserver, IntersectionObserver: testWindow.IntersectionObserver,
      matchMedia: testWindow.matchMedia.bind(testWindow), devicePixelRatio: testWindow.devicePixelRatio,
    });
    store.settings({ dailyNew: 10 });
    startSession([{ id: "site", kind: "meaning" }]);
    store.progress(p => ({ ...p, session: {
      ...p.session!, source: "daily", index: 1, finished: Date.now(), graded: { site: Rating.Again },
    } }));
    flush();
    render(<Shell base={fake.atlas} />);
    await act(async () => {
      assert.equal(await commitJourney(journeyGuard(), "defaults", () => store.settings({ dailyNew: 20 })), "ok");
    });
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: action })); });
    const session = store.get().progress.session;
    if (action === "完成") assert.equal(session, null);
    else {
      assert.equal(session?.source, "selection");
      assert.deepEqual(session.newIds, ["site"]);
    }
  });
}

for (const intro of [true, false]) {
  test(`two clicks before the lock is released submit one ${intro ? "intro" : "answer"} without a false conflict`, async t => {
    startSession([...(intro ? [{ id: "site", kind: "intro" as const }] : []),
      { id: "site", kind: "meaning", options: ["site", "lieu"] }]);
    flush();
    render(<><Shell base={fake.atlas} /><Toasts /></>);
    const button = intro ? await screen.findByText("认识") : await screen.findByText("地方");
    const previous = new Set(screen.queryAllByText(/日期、计划或当前步骤已变化/));
    const held: (() => void)[] = [];
    Object.defineProperty(navigator, "locks", { configurable: true, value: {
      request: (_: string, run: () => Promise<unknown>) => new Promise(resolve => held.push(() => resolve(run()))),
    } });
    t.after(() => Reflect.deleteProperty(navigator, "locks"));
    fireEvent.click(button);
    fireEvent.click(button);
    for (const release of held) await act(async () => release());
    const { session, days } = store.get().progress;
    assert.equal(session?.index, Number(intro));
    if (!intro) assert.equal(session?.steps.filter(step => "retry" in step && step.retry).length, 1);
    assert.equal(Object.values(days).reduce((n, d) => n + d.r, 0), Number(!intro));
    assert.ok(screen.queryAllByText(/日期、计划或当前步骤已变化/).every(item => previous.has(item)));
  });
}

test("a different tab advancing before submit still reports the stale step", async () => {
  startSession([{ id: "site", kind: "meaning", options: ["site", "lieu"] }]);
  flush();
  render(<><Shell base={fake.atlas} /><Toasts /></>);
  const button = await screen.findByText("网站");
  const previous = document.querySelector(".toast:last-child");
  const key = "word-atlas:v2:francais-b2-lexicon";
  const other = JSON.parse(localStorage.getItem(key)!);
  other.journey = { generation: 5, revision: 7 };
  other.session.id = "other-tab";
  localStorage.setItem(key, JSON.stringify(other));
  await act(async () => { fireEvent.click(button); });
  assert.equal(store.get().progress.session?.id, "other-tab");
  assert.deepEqual(store.get().progress.cards, {});
  const latest = document.querySelector(".toast:last-child");
  assert.notEqual(latest, previous);
  assert.match(latest?.textContent ?? "", /日期、计划或当前步骤已变化/);
});

test("summary rejects a late daily serial once and accepts the next deliberate click", async () => {
  Object.assign(globalThis, {
    screen: testWindow.screen, ResizeObserver: testWindow.ResizeObserver, IntersectionObserver: testWindow.IntersectionObserver,
    matchMedia: testWindow.matchMedia.bind(testWindow), devicePixelRatio: testWindow.devicePixelRatio,
  });
  startSession([{ id: "site", kind: "meaning" }]);
  store.progress(p => ({ ...p, session: {
    ...p.session!, source: "daily", index: 1, finished: Date.now(), graded: { site: Rating.Again },
  } }));
  flush();
  render(<><Shell base={fake.atlas} /><Toasts /></>);
  const previous = document.querySelector(".toast:last-child");
  const clickDone = () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "完成" })); });
  localStorage.setItem("word-atlas:journeys", JSON.stringify({ heads: {}, serial: 9 }));
  await clickDone();
  assert.equal(store.get().progress.session?.id, "s-test");
  const latest = document.querySelector(".toast:last-child");
  assert.notEqual(latest, previous);
  assert.match(latest?.textContent ?? "", /日期、计划或当前步骤已变化/);
  await clickDone();
  assert.equal(store.get().progress.session, null);
});
