import assert from "node:assert/strict";
import { test } from "node:test";

import { MEDIA, type Atlas, type Entry, type WordRef } from "../atlas/types.ts";
import { customRef, focusRef, focusSense, withUserData } from "../atlas/merge.ts";
import { locateWord } from "../lib/text.ts";
import { migrateAliases } from "./aliases.ts";
import { deckIndex, inRange, pausedIds, senseFor, studyRange, transferDeckWords } from "./decks.ts";
import { buildSession, nextNew, quizKind, todayPlan } from "./session.ts";
import { review, Rating } from "./srs.ts";
import { FAVORITES_DECK, CORE_DECK, emptyProgress, sanitizeProgress, sanitizeSettings, type Deck, type Progress, type Settings } from "./store.ts";

test("bulk copy and move preserve progress, metadata and unique membership", () => {
  const p = emptyProgress("t");
  p.decks = [
    { id: "a", name: "A", created: 1, words: ["chat", "chien"], note: { chat: "source", chien: "keep" }, sense: { chat: 1 } },
    { id: "b", name: "B", created: 1, words: ["chien"], note: { chien: "destination" } },
    { id: FAVORITES_DECK, name: "收藏", created: 1, words: [] },
  ];
  p.cards.chat = review(undefined, Rating.Good, Date.now());
  const copy = transferDeckWords(p, "a", "b", ["chat", "chien", "chat", "missing"], false);
  assert.deepEqual(copy.decks![0].words, ["chat", "chien"]);
  assert.deepEqual(copy.decks![1].words, ["chien", "chat"]);
  assert.deepEqual(copy.decks![1].note, { chien: "destination", chat: "source" });
  assert.equal(copy.decks![1].sense?.chat, 1);
  const moved = transferDeckWords(p, "a", "b", ["chat", "chien"], true);
  assert.deepEqual(moved.decks![0].words, []);
  assert.deepEqual(moved.decks![0].note, {});
  assert.equal(moved.cards, p.cards);
  assert.deepEqual(p.decks![0].words, ["chat", "chien"]);
  assert.equal(transferDeckWords(p, "a", "a", ["chat"], true), p);
  assert.equal(transferDeckWords(p, "a", "deleted", ["chat"], true), p);
  const saved = transferDeckWords(p, "a", FAVORITES_DECK, ["chat"], false);
  assert.deepEqual(saved.bookmarks, ["chat"]);
  const unsaved = transferDeckWords(saved, FAVORITES_DECK, "b", ["chat"], true);
  assert.deepEqual(unsaved.bookmarks, []);
  assert.deepEqual(unsaved.decks![2].words, []);
  assert.equal(unsaved.cards, p.cards);
});

const ref = (id: string, word: string, order: number, more?: string[]): WordRef => ({ id, word, zh: `释义${order}`, ipa: "", cefr: 0, topic: 0, media: 0, order, ...(more ? { more } : {}) });
const words = [ref("chat", "chat", 0), ref("chien", "chien", 1), ref("avocat", "avocat", 2, ["牛油果"]), ref("pain", "pain", 3), ref("lait", "lait", 4)];
const atlas = {
  id: "t",
  words,
  byId: new Map(words.map((w) => [w.id, w])),
  topics: [["daily", "日常"]],
  cefr: ["A1"],
  peek: () => undefined,
  entry: async (id: string) => ({ id, w: id, uk: "", us: "", senses: [{ pos: "n.m.", zh: "律师", en: "" }, { pos: "n.m.", zh: "牛油果", en: "" }], ex: [], col: [], fam: [], syn: [], ant: [], tip: "", cefr: "A1", topic: "daily", m: 0 }) as Entry,
} as unknown as Atlas;
const settings = { spell: true, dailyNew: 10, startLevel: 0, retention: 0.9, focusTopic: null, studyDecks: null } as Settings;
const deck = (id: string, ws: string[], extra: Partial<Deck> = {}): Deck => ({ id, name: id, created: 0, words: ws, ...extra });
const due = (p: Progress, ids: string[]) => {
  const t = Date.now() - 3 * 86400000;
  for (const id of ids) p.cards[id] = { ...review(undefined, Rating.Good, t), due: t };
  return p;
};

test("new words come from the learner's decks first, then the learning path", () => {
  const p = { ...emptyProgress("t"), decks: [deck("d-trip1", ["lait", "pain"])] };
  assert.deepEqual(nextNew(atlas, p, settings, 3), ["lait", "pain", "chat"]);
  // only the trip deck: the path is not used
  assert.deepEqual(nextNew(atlas, p, { ...settings, studyDecks: ["d-trip1"] }, 5), ["lait", "pain"]);
  // only the initial deck, with a hidden word
  assert.deepEqual(nextNew(atlas, { ...p, hidden: ["chat"] }, { ...settings, studyDecks: [CORE_DECK] }, 2), ["chien", "avocat"]);
});

test("a word in two decks is one card: learned once, never offered as new again", () => {
  const p = due({ ...emptyProgress("t"), decks: [deck("d-aaaa1", ["pain"]), deck("d-bbbb1", ["pain", "lait"])] }, ["pain"]);
  assert.deepEqual(nextNew(atlas, p, { ...settings, studyDecks: ["d-bbbb1"] }, 5), ["lait"]);
  const plan = todayPlan(atlas, p, { ...settings, studyDecks: ["d-aaaa1", "d-bbbb1"] });
  assert.equal(plan.due.filter((x) => x === "pain").length, 1);
});

test("reviews come from the decks in range; the rest are counted, words in no deck are paused", () => {
  const p = due({ ...emptyProgress("t"), decks: [deck("d-trip1", ["lait"])], hidden: ["chat", "lait"] }, ["chat", "chien", "lait"]);
  const all = todayPlan(atlas, p, settings);
  assert.deepEqual(all.due.sort(), ["chien", "lait"], "chat is hidden and in no deck: paused");
  assert.deepEqual(pausedIds(atlas, p), ["chat"]);
  const trip = todayPlan(atlas, p, { ...settings, studyDecks: ["d-trip1"] });
  assert.deepEqual(trip.due, ["lait"]);
  assert.equal(trip.otherDue, 1);
  const idx = deckIndex(atlas, p);
  assert.equal(inRange(idx, studyRange(p, { studyDecks: [CORE_DECK] }), "lait"), false, "hidden from the initial deck");
  assert.equal(inRange(idx, studyRange(p, { studyDecks: ["d-trip1"] }), "lait"), true, "still in the trip deck");
});

test("unknown deck ids in the study range fall back to every deck", () => {
  const r = studyRange({ decks: [] }, { studyDecks: ["d-gone1"] });
  assert.equal(r.all, true);
});

test("a deck's sense is carried by the steps and shown first", async () => {
  const p = { ...emptyProgress("t"), decks: [deck("d-food1", ["avocat"], { sense: { avocat: 1 } })] };
  const s = { ...settings, studyDecks: ["d-food1"] };
  assert.equal(senseFor(studyRange(p, s), "avocat"), 1);
  const sess = buildSession(atlas, p, s);
  assert.ok(sess.steps.filter((x) => x.id === "avocat" && x.kind !== "pairing").every((x) => "sense" in x && x.sense === 1));
  const e = focusSense(await atlas.entry("avocat"), 1);
  assert.equal(e.senses[0].zh, "牛油果");
  assert.equal(focusRef(atlas.byId.get("avocat")!, 1).zh, "牛油果");
  assert.equal(focusRef(atlas.byId.get("avocat")!, undefined).zh, "释义2");
});

test("custom words and edits join the atlas by id, outside the learning path", async () => {
  const merged = withUserData(atlas, { "u-abcd1": { w: "baguette", pos: "n.f.", zh: "长棍面包", ex: [{ fr: "J'achète deux baguettes.", zh: "我买两根长棍面包。" }], created: 1 } }, { chat: { zh: "猫咪" } });
  assert.equal(merged.words.length, atlas.words.length);
  assert.equal(merged.byId.get("u-abcd1")?.g, "f");
  assert.equal(merged.byId.get("chat")?.zh, "猫咪");
  const e = await merged.entry("u-abcd1");
  assert.equal(e.art, "une");
  assert.deepEqual(e.ex[0].hl, [14, 23]);
  assert.equal((await merged.entry("chat")).senses[0].zh, "猫咪");
  assert.equal(customRef("u-x0001", { w: "x", pos: "v.", zh: "y", ipa: "ʁ", created: 0 }).ipa, "/ʁ/");
});

test("不要图片: no picture, no picture question, and the choice survives a backup", async () => {
  const pics = { chat: "data:image/jpeg;base64,AAAA", "u-abcd1": "data:image/jpeg;base64,BBBB", chien: "data:image/jpeg;base64,CCCC" };
  const merged = withUserData(atlas, { "u-abcd1": { w: "baguette", pos: "n.f.", zh: "长棍面包", created: 1, noImg: true } }, { chat: { noImg: true } }, pics);
  // a picture the word had is ignored once 不要图片 is chosen
  assert.equal(merged.img(merged.byId.get("chat")!), null);
  assert.equal(merged.img(merged.byId.get("u-abcd1")!), null);
  assert.equal(merged.byId.get("chat")!.media & MEDIA.img, 0);
  assert.equal((await merged.entry("chat")).noImg, true);
  assert.equal((await merged.entry("u-abcd1")).noImg, true);
  // words without the choice keep their picture and get the picture question
  assert.equal(merged.img(merged.byId.get("chien")!), pics.chien);
  const s = { ...settings, spell: true } as Settings;
  const reps = (id: string, n: number): Progress => ({ ...emptyProgress("t"), cards: { [id]: { ...review(undefined, Rating.Good, 0), reps: n } } });
  const kinds = (id: string) => [0, 1, 2, 3, 4, 5, 6, 7].map((n) => quizKind(merged.byId.get(id)!, reps(id, n), s));
  assert.ok(!kinds("chat").includes("picture"));
  assert.ok(!kinds("u-abcd1").includes("picture"));
  assert.ok(kinds("chien").includes("picture"));
  const back = sanitizeProgress({ version: 2, cards: {}, custom: { "u-abcd1": { w: "baguette", pos: "n.f.", zh: "长棍面包", created: 1, noImg: true } }, edits: { chat: { noImg: true }, chien: { noImg: "yes" } } }, "t");
  assert.equal(back.custom?.["u-abcd1"].noImg, true);
  assert.deepEqual(back.edits, { chat: { noImg: true } });
});

test("examples written by the learner find the headword, inflected verbs included", () => {
  assert.deepEqual(locateWord("Nous parlons français.", "parler"), [5, 12]);
  assert.deepEqual(locateWord("Les chats dorment.", "chat"), [4, 9]);
  assert.equal(locateWord("Il fait beau.", "pleuvoir"), undefined);
});

test("decks, custom words and edits survive a backup round trip; bad data is dropped", () => {
  const raw = {
    version: 2,
    cards: {},
    decks: [deck("d-good1", ["chat", "chat", "u-abcd1"], { sense: { chat: 1, nope: 2 }, note: { chat: "p. 3" } }), { id: "bad", name: "x", words: [] }, deck("d-noname", [], { name: "" })],
    hidden: ["chien", 3],
    custom: { "u-abcd1": { w: "baguette", pos: "n.f.", zh: "长棍面包", created: 1 }, "u-bad!": { w: "x", zh: "y" }, "u-nozh1": { w: "x", zh: "" } },
    edits: { chat: { zh: "猫咪" }, chien: {} },
  };
  const p = sanitizeProgress(raw, "t");
  assert.deepEqual(p.decks?.map((d) => d.id), ["d-good1"]);
  assert.deepEqual(p.decks?.[0].words, ["chat", "u-abcd1"]);
  assert.deepEqual(p.decks?.[0].sense, { chat: 1 });
  assert.deepEqual(p.hidden, ["chien"]);
  assert.deepEqual(Object.keys(p.custom ?? {}), ["u-abcd1"]);
  assert.deepEqual(p.edits, { chat: { zh: "猫咪" } });
  assert.deepEqual(sanitizeSettings({ studyDecks: [CORE_DECK, "d-good1", "evil"] }).studyDecks, [CORE_DECK, "d-good1"]);
  assert.equal(sanitizeSettings({ studyDecks: [] }).studyDecks, null);
});

test("alias migration moves deck words, senses, notes, hidden words and edits to the primary id", () => {
  const p: Progress = { ...emptyProgress("t"), decks: [deck("d-aaaa1", ["old", "chat"], { sense: { old: 1 }, note: { old: "n" } })], hidden: ["old"], edits: { old: { zh: "x" } } };
  const { progress, report } = migrateAliases(p, { old: "chat" });
  assert.equal(report.changed, true);
  assert.deepEqual(progress.decks?.[0].words, ["chat"]);
  assert.deepEqual(progress.decks?.[0].sense, { chat: 1 });
  assert.deepEqual(progress.decks?.[0].note, { chat: "n" });
  assert.deepEqual(progress.hidden, ["chat"]);
  assert.deepEqual(progress.edits, { chat: { zh: "x" } });
  assert.equal(migrateAliases(progress, { old: "chat" }).report.changed, false, "idempotent");
});

test("initial deck migrates once and behaves like any deck, including after backup", async () => {
  (globalThis as any).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { store, sanitizeUserData } = await import("./store.ts");
  const { migrateCoreDeck, renameDeck, createCustomWord, removeFromDeck, addToDeck, deleteDeck, deckWords, setDeckNote, setDeckSense } = await import("./decks.ts");
  const old = { ...emptyProgress("t"), hidden: ["chat"] };
  store.progress(() => old);
  migrateCoreDeck(atlas);
  assert.deepEqual(deckWords(atlas,store.get().progress,CORE_DECK),["chien","avocat","pain","lait"]);
  assert.deepEqual(store.get().progress.bookmarks,old.bookmarks);
  assert.deepEqual(store.get().progress.cards,old.cards);
  renameDeck(CORE_DECK,"我的法语");
  setDeckNote(CORE_DECK,"chien","常用");
  setDeckSense(CORE_DECK,"avocat",1);
  const id=createCustomWord({w:"bonjour",zh:"你好",pos:"interj."},CORE_DECK);
  assert.ok(store.get().progress.decks![0].words.includes(id));
  removeFromDeck(CORE_DECK,"chien");
  assert.equal(deckIndex(atlas,store.get().progress).isActive("chien"),false);
  addToDeck(CORE_DECK,"chat");
  assert.ok(deckWords(atlas,store.get().progress,CORE_DECK).includes("chat"));
  const restored=sanitizeUserData(JSON.parse(JSON.stringify(store.get().progress)));
  store.progress(p=>({...p,...restored}));
  migrateCoreDeck(atlas);
  assert.equal(store.get().progress.decks![0].name,"我的法语");
  assert.equal(store.get().progress.decks![0].sense?.avocat,1);
  assert.equal(store.get().progress.decks![0].words.includes("chien"),false);
  deleteDeck(CORE_DECK);
  store.progress(p=>({...p,...sanitizeUserData(JSON.parse(JSON.stringify(p)))}));
  migrateCoreDeck(atlas);
  assert.deepEqual(store.get().progress.decks?.map(d=>d.id),["d-favorites"]);
  assert.equal(deckIndex(atlas,store.get().progress).isActive("chat"),false);
  assert.deepEqual(nextNew(atlas,store.get().progress,settings,10),[]);
});

test("favorites deck follows existing and new bookmarks across all entry points and backups", async () => {
  (globalThis as any).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { store, FAVORITES_DECK, toggleBookmark, sanitizeProgress } = await import("./store.ts");
  const { migrateCoreDeck, addToDeck, removeFromDeck, deleteDeck, renameDeck, createCustomWord, deleteCustomWord, setDeckNote } = await import("./decks.ts");
  store.progress(()=>({...emptyProgress("t"),bookmarks:["chat"]}));
  migrateCoreDeck(atlas);
  const favorite=()=>store.get().progress.decks!.find(d=>d.id===FAVORITES_DECK)!;
  assert.deepEqual(favorite().words,["chat"]);
  toggleBookmark("chien");
  assert.deepEqual(favorite().words,["chien","chat"]);
  setDeckNote(FAVORITES_DECK,"chien","收藏备注");
  addToDeck(FAVORITES_DECK,"chien");
  assert.deepEqual(favorite().words,["chien","chat"]);
  const restored=sanitizeProgress(JSON.parse(JSON.stringify(store.get().progress)),"t");
  assert.deepEqual(restored.decks!.find(d=>d.id===FAVORITES_DECK)?.words,["chien","chat"]);
  assert.equal(favorite().note?.chien,"收藏备注");
  assert.deepEqual(nextNew(atlas,restored,{...settings,studyDecks:[FAVORITES_DECK]},10),["chien","chat"]);
  removeFromDeck(FAVORITES_DECK,"chien");
  assert.deepEqual(store.get().progress.bookmarks,["chat"]);
  assert.equal(favorite().note?.chien,undefined);
  assert.ok(store.get().progress.decks!.find(d=>d.id===CORE_DECK)!.words.includes("chien"));
  toggleBookmark("chat");
  assert.deepEqual(favorite().words,[]);
  const id=createCustomWord({w:"bonjour",zh:"你好",pos:"interj."},FAVORITES_DECK);
  assert.deepEqual(favorite().words,[id]);
  deleteCustomWord(id);
  assert.deepEqual(favorite().words,[]);
  deleteDeck(FAVORITES_DECK);
  renameDeck(FAVORITES_DECK,"改名");
  assert.equal(favorite().name,"收藏");
});

test("shownNow: a copy of an atlas card kept while it loads again is read with the latest edit, senses and examples included", async () => {
  // the store saves a moment after each change: no saving in this test
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addManyToCard, hideExample, hideSense, ownParts, planExplanationApply, setWordEdit, shownNow } = await import("./decks.ts");
  const { editedEntry } = await import("../atlas/merge.ts");
  const { store, resetProgress } = await import("./store.ts");
  const base: Entry = {
    id: "site", w: "site", uk: "", us: "", cefr: "B1", topic: "t", m: MEDIA.ex | MEDIA.ex2, col: [], fam: [], syn: [], ant: [], tip: "",
    senses: [{ pos: "n.m.", zh: "网站", en: "website" }, { pos: "n.m.", zh: "场所", en: "place" }],
    ex: [{ en: "Ce site est très utile.", zh: "这个网站很有用。" }, { en: "Le site est fermé.", zh: "景点关门了。" }],
  };
  const explain = (zh: string, example = "") => ({ summary: "", senses: [{ pos: "n.m.", zh, explain: "", example, exampleZh: "" }], synonyms: [], antonyms: [], collocations: [], tips: [], family: [] });
  const zhs = (e: Entry) => e.senses.map((s) => s.zh);
  const frs = (e: Entry) => e.ex.map((x) => x.en);
  const now = () => store.get().progress.edits?.site;
  const own = () => ownParts(store.get().progress, "site");

  // an atlas example taken off: the copy still has it, the card does not
  resetProgress();
  hideExample("site", 1);
  assert.deepEqual(frs(shownNow(base, now())), ["Ce site est très utile."]);
  let plan = planExplanationApply(own(), shownNow(base, now()), explain("网站", "Le site est fermé."), true);
  assert.deepEqual([plan.added, plan.alreadyPresent], [1, 1], "the example goes in again, the meaning is there");
  assert.equal(addManyToCard("site", [{ ex: { fr: "Le site est fermé.", zh: "景点关门了。" } }], base).added, 1);
  assert.equal(now()?.ex?.[0].fr, "Le site est fermé.");

  // an atlas meaning taken off
  resetProgress();
  hideSense("site", 1);
  assert.deepEqual(zhs(shownNow(base, now())), ["网站"]);
  plan = planExplanationApply(own(), shownNow(base, now()), explain("场所"), true);
  assert.deepEqual([plan.added, plan.alreadyPresent], [1, 0]);
  assert.equal(addManyToCard("site", [{ sense: { pos: "n.m.", zh: "场所" } }], base).added, 1);
  assert.deepEqual(now()?.senses, [{ pos: "n.m.", zh: "场所" }]);

  // the first meaning changed: the old gloss is no longer on the card, the new one is
  resetProgress();
  const stale = editedEntry(base, {});
  setWordEdit("site", { zh: "网址" });
  assert.deepEqual(zhs(shownNow(stale, now())), ["网址", "场所"]);
  assert.equal(planExplanationApply(own(), shownNow(stale, now()), explain("网址"), true).alreadyPresent, 1, "the new gloss is there");
  plan = planExplanationApply(own(), shownNow(stale, now()), explain("网站"), true);
  assert.deepEqual([plan.added, plan.alreadyPresent], [1, 0], "the old one is not");
  assert.equal(addManyToCard("site", [{ sense: { pos: "n.m.", zh: "网站" } }], stale).added, 1);

  // own examples and meanings taken off again (the edit gone altogether): the copy still shows them, the card does not
  resetProgress();
  setWordEdit("site", { ex: [{ fr: "Mon site marche.", zh: "我的网站能用。" }], senses: [{ pos: "n.m.", zh: "站点" }] });
  const withOwn = editedEntry(base, now()!);
  assert.deepEqual(frs(withOwn), ["Mon site marche.", "Ce site est très utile.", "Le site est fermé."]);
  store.progress((p) => ({ ...p, edits: {} }));
  assert.equal(now(), undefined);
  assert.deepEqual(frs(shownNow(withOwn, now())), frs(base), "the atlas's own examples");
  assert.deepEqual(zhs(shownNow(withOwn, now())), zhs(base), "the atlas's own meanings");
  plan = planExplanationApply(own(), shownNow(withOwn, now()), explain("站点", "Mon site marche."), true);
  assert.deepEqual([plan.added, plan.alreadyPresent], [2, 0]);
  const res = addManyToCard("site", [{ sense: { pos: "n.m.", zh: "站点" } }, { ex: { fr: "Mon site marche.", zh: "我的网站能用。" } }], withOwn);
  assert.deepEqual([res.added, res.alreadyPresent], [2, 0]);

  // only the own example taken off, the own meaning kept
  resetProgress();
  setWordEdit("site", { ex: [{ fr: "Mon site marche.", zh: "" }], senses: [{ pos: "n.m.", zh: "站点" }] });
  const both = editedEntry(base, now()!);
  store.progress((p) => ({ ...p, edits: { site: { senses: [{ pos: "n.m.", zh: "站点" }] } } }));
  assert.deepEqual(frs(shownNow(both, now())), frs(base));
  assert.deepEqual(zhs(shownNow(both, now())), ["网站", "场所", "站点"]);
  assert.equal(addManyToCard("site", [{ ex: { fr: "Mon site marche.", zh: "" } }, { sense: { pos: "n.m.", zh: "站点" } }], both).added, 1);

  // a card that studies its second meaning (focusSense): the atlas's own read by their text
  resetProgress();
  const focused = focusSense(base, 1);
  assert.deepEqual(zhs(shownNow(focused, undefined)), ["网站", "场所"]);
  hideSense("site", 0);
  assert.deepEqual(shownNow(focused, now()).senses.map((s) => [s.pos, s.zh, s.en]), [["n.m.", "场所", "place"]]);
  resetProgress();
});

test("daily queue stays empty after deletion of the sole selected deck", () => {
  const p = due(emptyProgress("t"), ["chat"]);
  const session = buildSession(atlas, p, { ...settings, studyDecks: ["d-gone1"] });
  assert.deepEqual(session.steps, []);
});

test("independent scopes choose the corresponding deck sense for each class and never fill a shortfall across sides", () => {
  const p = due(emptyProgress("t"), ["pain", "chat"]);
  p.decks = [
    deck("d-test1", ["avocat", "chat", "pain"], { sense: { avocat: 1 } }),
    deck("d-test2", ["pain", "avocat"], { sense: { pain: 2 } }),
  ];
  const defaults = sanitizeSettings({ dailyNew: 2, dailyReviewCap: 3, studyDecks: ["d-test1"], reviewScope: { studyDecks: ["d-test2"] } });
  const session = buildSession(atlas, p, defaults);
  assert.deepEqual(session.newIds, ["avocat"]);
  assert.deepEqual(session.reviewIds, ["pain"]);
  for (const step of session.steps) {
    assert.ok("sense" in step);
    assert.equal(step.sense, step.id === "pain" ? 2 : 1);
  }
  const plan = todayPlan(atlas, p, defaults);
  assert.deepEqual([plan.newShort, plan.reviewShort, plan.otherDue], [1, 2, 1]);
  const explicitAll = sanitizeSettings({ ...defaults, newScope: { studyDecks: null } });
  assert.deepEqual(buildSession(atlas, p, explicitAll).newIds, ["avocat", "chien"]);
  assert.deepEqual(buildSession(atlas, p, explicitAll).reviewIds, ["pain"]);
});

import { dropWordsFromSession } from "./custom-merge.ts";
import { sessionStats } from "./session.ts";

test("removing a word prunes tasks, choices and affected pairings but retains scored categories in the summary", () => {
  const gone = (id: string) => id === "u-removed" || id === "u-unseen";
  const session = dropWordsFromSession({
    id: "s", started: 1, index: 1, graded: { "u-removed": 3 }, unknown: ["u-unseen"],
    newIds: ["u-unseen", "u-removed"], reviewIds: ["chat"],
    steps: [
      { id: "u-removed", kind: "intro" },
      { id: "chat", kind: "meaning", options: ["u-removed", "chat", "chien"] },
      { id: "chat", kind: "pairing", ids: ["chat", "u-removed"], matched: ["chat"] },
      { id: "u-unseen", kind: "intro" },
    ],
  }, gone);
  assert.ok(session);
  assert.deepEqual(sessionStats(session), { fresh: 1, reviewed: 0, total: 1, correct: 1, accuracy: 100 });
  assert.equal(session.index, 0);
  assert.deepEqual(session.unknown, []);
  assert.deepEqual(session.steps, [{ id: "chat", kind: "meaning", options: ["chat", "chien"] }]);
  assert.equal(dropWordsFromSession(session, gone), session);
  assert.equal(dropWordsFromSession(session, id => id === "chat"), null);
});

import { dailyDefaults } from "./daily.ts";
import { rearrange } from "./session.ts";

test("a compatible retry follows the newly selected deck sense while original feedback keeps its meaning", () => {
  const p = due(emptyProgress("t"), ["avocat", "pain"]);
  p.decks = [
    deck("d-left1", ["avocat", "pain"], { sense: { avocat: 1 } }),
    deck("d-right", ["avocat", "pain"], { sense: { avocat: 2 } }),
  ];
  const today = dailyDefaults(settings);
  today.dailyNew = 0;
  today.reviewScope.studyDecks = ["d-right"];
  const now = Date.now();
  p.cards.avocat = review(p.cards.avocat, Rating.Again, now);
  p.session = {
    started: now, id: "review", source: "daily", newIds: [], reviewIds: ["avocat", "pain"], index: 0,
    steps: [
      { kind: "meaning", id: "avocat", sense: 1 },
      { kind: "meaning", id: "pain" },
      { kind: "cloze", id: "avocat", sense: 1, retry: true },
    ],
    graded: { avocat: 1 }, pending: { correct: false, value: "pain", grade: 1 },
  };
  const s = rearrange(atlas, p, settings, today).session!;
  assert.deepEqual(s.steps[s.index], p.session.steps[0]);
  assert.deepEqual(s.pending, p.session.pending);
  const retry = s.steps.find(st => "retry" in st && st.retry);
  assert.ok(retry && "sense" in retry);
  assert.equal(retry.sense, 2);
});

test("deleting the only chosen deck and a scored custom card preserves facts and cannot silently open the core path", async () => {
  const { store } = await import("./store.ts");
  const { deleteCustomWord, deleteDeck } = await import("./decks.ts");
  const { counts, wordDay } = await import("./daily.ts");
  const chosen = "d-rare1";
  const id = "u-test01";
  const defaults = sanitizeSettings({ dailyNew: 3, dailyReviewCap: 2, studyDecks: [chosen], reviewScope: { studyDecks: [chosen] } });
  const plan = dailyDefaults(defaults);
  const now = Date.now();
  const p = due(emptyProgress("t"), ["pain"]);
  p.cards[id] = review(undefined, Rating.Good, now);
  store.settings(defaults);
  store.progress(() => ({
    ...p, decks: [deck(chosen, [id, "chat", "pain"])], today: plan,
    custom: { [id]: { w: "voyager", zh: "旅行", pos: "v.", created: now - 1 } },
  }));
  deleteCustomWord(id);
  deleteDeck(chosen);
  const current = store.get();
  const restored = sanitizeProgress(JSON.parse(JSON.stringify(current.progress)), "t");
  const restoredSettings = sanitizeSettings(JSON.parse(JSON.stringify(current.settings)));
  assert.deepEqual(counts(wordDay(restored)), { learned: 1, reviewed: 0 });
  assert.deepEqual(restored.today, plan);
  for (const target of [restored.today!, dailyDefaults(restoredSettings)]) {
    const result = todayPlan(atlas, restored, restoredSettings, target);
    assert.equal(result.newRange.invalid, true);
    assert.equal(result.reviewRange.invalid, true);
    assert.deepEqual([result.newShort, result.reviewShort, result.otherDue], [2, 2, 1]);
    assert.deepEqual(result.fresh, []);
    assert.deepEqual(result.due, []);
  }
});

test("removing daily membership prunes queued work on that side without changing scores or a legacy queue", async () => {
  const { store } = await import("./store.ts");
  const { deleteDeck, removeFromDeck } = await import("./decks.ts");
  const { suspendLeech } = await import("./session.ts");
  const first = "d-only1", second = "d-only2";
  const p = due(emptyProgress("t"), ["pain", "lait"]);
  p.decks = [deck(first, ["chat", "chien", "pain"]), deck(second, ["pain", "lait", "chat"])];
  const defaults = sanitizeSettings({ dailyNew: 2, dailyReviewCap: 2, newScope: { studyDecks: [first] }, reviewScope: { studyDecks: [second] } });
  const target = dailyDefaults(defaults);
  const planned = rearrange(atlas, p, defaults, target);
  const initial = planned.session!;
  assert.deepEqual(initial.newIds, ["chat", "chien"]);
  assert.equal(initial.reviewIds.length, 2);
  store.progress(() => planned);
  removeFromDeck(first, "chat");
  const afterRemoval = store.get().progress.session!;
  assert.deepEqual(afterRemoval.newIds, ["chien"]);
  assert.deepEqual(afterRemoval.reviewIds, initial.reviewIds);
  assert.equal(afterRemoval.steps.some(st => st.id === "chat"), false);
  deleteDeck(first);
  const remaining = store.get().progress.session!;
  assert.deepEqual(remaining.newIds, []);
  assert.deepEqual(remaining.steps.map(st => st.id), initial.reviewIds);
  suspendLeech("lait");
  assert.deepEqual(store.get().progress.session?.reviewIds, ["pain"]);
  deleteDeck(second);
  const empty = store.get().progress;
  assert.equal(empty.session, null);
  assert.deepEqual(empty.today, target);
  assert.deepEqual(empty.cards, p.cards);
  assert.deepEqual(empty.days, p.days);
  const legacy = { ...initial, source: undefined };
  store.progress(() => ({ ...p, session: legacy }));
  deleteDeck(first);
  assert.deepEqual(store.get().progress.session, legacy);
});
