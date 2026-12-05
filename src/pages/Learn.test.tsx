import { resetTestDom } from "../test-dom";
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
import { flush, resetProgress, store, useStore, type Step } from "../store/store";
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
