import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeMisses, sanitizeSources } from "../lib/listening-schema";
import { sanitizeMisses as missesViaListening, sanitizeSources as sourcesViaListening } from "../lib/listening";
import { sanitizeTexts } from "../lib/reader-schema";
import { sanitizeTexts as textsViaReader } from "../lib/reader";
import { TOPICS, topicOf } from "../lib/topics";
import { TOPICS as topicsViaExam, topicOf as topicOfViaExam } from "../lib/exam";
import { dueGrammarCountFromMeta, untouchedGrammarErrorCount } from "./grammar-due";
import { duePoints, untouchedWithErrors } from "./grammar";
import { validateGrammarMarks } from "../lib/grammar-marks";
import { sanitizeProgress, sanitizeSettings } from "./sanitize";
import { defaultSettings, emptyProgress, markTombstone, TOMBSTONE_KEY_RE, type Progress } from "./types";

test("settings.goal defaults to everyday and keeps a valid stored value", () => {
  assert.equal(defaultSettings.goal, "everyday");
  assert.equal(sanitizeSettings({}).goal, "everyday");
  assert.equal(sanitizeSettings(null).goal, "everyday");
  assert.equal(sanitizeSettings({ goal: "exam" }).goal, "exam");
  assert.equal(sanitizeSettings({ goal: "everyday", examDate: "2027-03-14" }).goal, "everyday");
});

test("settings.goal is inferred for learners from before the mode switch", () => {
  assert.equal(sanitizeSettings({ examDate: "2027-03-14" }).goal, "exam");
  assert.equal(sanitizeSettings({ examDate: "" }).goal, "everyday");
  assert.equal(sanitizeSettings({ examDate: "2027-02-30" }).goal, "everyday", "an invalid date is dropped, so nothing to infer");
  assert.equal(sanitizeSettings({ examTrack: "tcf" }).goal, "exam");
  assert.equal(sanitizeSettings({ goal: "sprint", examDate: "2027-03-14" }).goal, "exam", "an unknown value falls back to inference");
  assert.equal(sanitizeSettings({ goal: 1 }).goal, "everyday");
});

test("schema modules are the same functions their old homes re-export", () => {
  assert.equal(missesViaListening, sanitizeMisses);
  assert.equal(sourcesViaListening, sanitizeSources);
  assert.equal(textsViaReader, sanitizeTexts);
  assert.equal(topicsViaExam, TOPICS);
  assert.equal(topicOfViaExam, topicOf);
  assert.equal(topicOf(TOPICS[0].id), TOPICS[0]);
});

test("sanitizeMisses and sanitizeTexts still validate untrusted data", () => {
  assert.equal(sanitizeMisses("x"), undefined);
  const misses = sanitizeMisses([{ at: 1, part: "listen", cause: "vocab", q: "1-2" }, { at: 2, part: "x", cause: "vocab" }]);
  assert.deepEqual(misses, [{ at: 1, part: "listen", cause: "vocab", q: "1-2" }]);
  const texts = sanitizeTexts([{ id: "t-abcd", text: "Bonjour tout le monde\nSuite", created: 5 }, { id: "bad", text: "x" }]);
  assert.equal(texts?.length, 1);
  assert.equal(texts?.[0].title, "Bonjour tout le monde");
  assert.equal(sanitizeSources([{ id: "s-abcd", url: "https://example.org/a", created: 1, start: 5, end: 2 }])?.[0].end, 5);
});

test("light grammar counters agree with store/grammar on due and untouched points", () => {
  const now = 1_800_000_000_000;
  const card = (due: number, last?: number) => ({ due, s: 1, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: 1000, ...(last ? { last } : {}) });
  const meta = [{ id: "subjonctif" }, { id: "passif" }, { id: "gerondif" }, { id: "but" }];
  const p = {
    gram: {
      subjonctif: card(now - 1),
      passif: card(now + 86_400_000, 2000),
      gerondif: card(now + 86_400_000, 2000),
    },
    essayNotes: [
      { id: "n1", wrong: "il faut que tu viens", right: "il faut que tu viennes", why: "", point: "passif", at: 5000, from: "篇章" },
      { id: "n2", wrong: "pour que il", right: "pour qu'il", why: "", point: "but", at: 6000, from: "口语纠错" },
      { id: "n3", wrong: "same", right: "same", why: "", point: "gerondif", at: 9000, from: "篇章" },
    ],
    essays: [],
    speakCorrections: [],
  } as unknown as Pick<Progress, "gram" | "essayNotes" | "essays" | "speakCorrections">;
  const data = { points: meta };
  assert.equal(dueGrammarCountFromMeta(meta, p, now), duePoints(data, p, now).length);
  assert.equal(dueGrammarCountFromMeta(meta, p, now), 2, "the due card and the point with a newer mistake");
  assert.equal(untouchedGrammarErrorCount(meta, p), untouchedWithErrors(data, p).length);
  assert.equal(untouchedGrammarErrorCount(meta, p), 1);
  assert.equal(dueGrammarCountFromMeta(null, p, now), 0);
  assert.equal(dueGrammarCountFromMeta(meta, { ...p, gram: undefined }, now), 0);
});

/* ---------- the learner's own grammar / expression data ---------- */


const typeDrill = (s: string, b: [number, number]) => ({ k: "t", s, b, a: [s.slice(b[0], b[1])], z: "", h: "", y: "" });
const point = (id: string, drills: unknown[]) => ({ id, title: "自建", level: "B1", category: "tense", fr: "", intro: "", rules: [{ h: "规则", text: "", ex: [] }], traps: [], drills, created: 1, updatedAt: 2 });

test("custom grammar: map key must be the item id, drill spans must lie inside the sentence", () => {
  const s = "Il faut que tu viennes.";
  const good = typeDrill(s, [15, 22]);
  const raw = {
    ...emptyProgress("t"),
    customGrammar: {
      "ug-good0001": point("ug-good0001", [
        good,
        typeDrill(s, [15, 99]), // past the end
        { ...good, b: [-1, 3] }, // negative
        { ...good, b: [5, 5] }, // empty
        { ...good, b: [1.5, 4] }, // not an integer
        { k: "c", s, b: [15, 22], o: ["viens", "venais"], z: "", h: "", y: "" }, // answer not among the options
        { k: "c", s, b: [15, 22], o: ["viennes", "viens"], z: "", h: "", y: "", g: "r7" }, // tag of a rule that does not exist
        { k: "o", s: "a b", t: ["a"], p: ".", z: "", h: "", y: "" }, // one word
        { k: "x", s: "", q: "x", a: [], z: "", h: "", y: "" },
        { k: "zz", s },
      ]),
      "ug-mismatch1": point("ug-other0001", []),
      "not-custom": point("not-custom", []),
    },
  };
  const p = sanitizeProgress(raw, "t");
  assert.deepEqual(Object.keys(p.customGrammar ?? {}), ["ug-good0001"]);
  const drills = p.customGrammar!["ug-good0001"].drills;
  assert.equal(drills.length, 2);
  assert.deepEqual(drills[0], good);
  assert.equal(drills[1].k, "c");
  assert.equal(drills[1].g, undefined, "a tag past the point's rules is dropped");
  for (const d of drills) if (d.k === "c" || d.k === "t" || d.k === "f") assert.ok(0 <= d.b[0] && d.b[0] < d.b[1] && d.b[1] <= d.s.length);
});

test("custom grammar texts with broken {marks} are repaired so they always render", () => {
  const p = sanitizeProgress({ ...emptyProgress("t"), customGrammar: { "ug-marks0001": { ...point("ug-marks0001", []), intro: "Je {c:lui {v:parle}", traps: ["{v:parle"] } } }, "t");
  const g = p.customGrammar!["ug-marks0001"];
  assert.equal(validateGrammarMarks(g.intro), null);
  assert.equal(validateGrammarMarks(g.traps[0]), null);
  assert.ok(g.intro.includes("lui") && g.intro.includes("parle"));
});

test("overlays only on real built-in points; empty overlays and bad sub-item ids go", () => {
  const note = { id: "on-abcd1234", text: "笔记", created: 1, updatedAt: 1 };
  const p = sanitizeProgress(
    {
      ...emptyProgress("t"),
      grammarOverlays: {
        subjonctif: { notes: [note, { ...note, id: "oe-wrongkind" }, { ...note, id: "on-abcd1234", text: "older", updatedAt: 0 }], drills: [{ id: "od-abcd1234", drill: typeDrill("Il [vient].", [20, 30]) }], updatedAt: 1 },
        "ug-abcd1234": { notes: [note], updatedAt: 1 },
        "gd-abcd1234": { notes: [note], updatedAt: 1 },
        present: { notes: [], updatedAt: 1 },
      },
    },
    "t",
  );
  assert.deepEqual(Object.keys(p.grammarOverlays ?? {}), ["subjonctif"]);
  assert.deepEqual(p.grammarOverlays!.subjonctif.notes, [note]);
  assert.equal(p.grammarOverlays!.subjonctif.drills, undefined, "drill with an out-of-range span dropped");
});

test("grammar sets: valid ids only, members built-in or custom, notes only for members", () => {
  const p = sanitizeProgress(
    {
      ...emptyProgress("t"),
      grammarDecks: [
        { id: "gd-aaaa0001", name: "B", order: 1, created: 1, updatedAt: 1, points: ["present", "ug-abcd1234", "nope", "gd-aaaa0002", "present"], note: { present: "注", nope: "x", subjonctif: "y" }, addedAt: { present: 5, nope: 1 } },
        { id: "gd-aaaa0002", name: "", order: 0, created: 1, updatedAt: 1, points: [] },
        { id: "d-wrong001", name: "x", order: 0, created: 1, updatedAt: 1, points: [] },
        { id: "gd-aaaa0003", name: "A", order: 0, created: 1, updatedAt: 1, points: [] },
        { id: "gd-aaaa0003", name: "dup", order: 0, created: 1, updatedAt: 1, points: [] },
      ],
    },
    "t",
  );
  assert.deepEqual(p.grammarDecks?.map((d) => d.name), ["A", "B"], "sorted by order, one per id");
  assert.deepEqual(p.grammarDecks?.[1].points, ["present", "ug-abcd1234"]);
  assert.deepEqual(p.grammarDecks?.[1].note, { present: "注" });
  assert.deepEqual(p.grammarDecks?.[1].addedAt, { present: 5 });
});

test("tombstones: the new strict keys are accepted, malformed ones are not", () => {
  for (const k of ["gramCustom:ug-abcd1234", "gramOverlay:subjonctif", "gramOverlayItem:subjonctif:on-abcd1234", "gramDeck:gd-abcd1234", "exprCustom:conn-u-abcd1234"])
    assert.ok(TOMBSTONE_KEY_RE.test(k), k);
  for (const k of ["gramCustom:present", "gramOverlayItem:subjonctif:xx-abcd1234", "gramDeck:d-abcd1234", "exprCustom:conn-cependant", "gramDeck:"]) assert.ok(!TOMBSTONE_KEY_RE.test(k), k);
  const p = markTombstone(emptyProgress("t"), "gramDeck:gd-abcd1234", Date.now());
  assert.ok(p.tombstones?.["gramDeck:gd-abcd1234"]);
});

test("large journey keeps every member and unknown flag on reload", () => {
  const ids = Array.from({ length: 2000 }, (_, i) => "w" + i);
  const session = { id: "large", started: 1, index: 1000, steps: ids.map(id => ({ id, kind: "intro" })), graded: {}, newIds: ids, unknown: ids, reviewIds: [] };
  const restored = sanitizeProgress({ ...emptyProgress("t"), session }, "t");
  assert.equal(restored.session?.newIds.length, 2000);
  assert.deepEqual(restored.session, session);
});

test("zero and single-digit review limits survive settings reload", () => {
  for (const dailyReviewCap of [0, 1, 5, 9, 10, 300, null]) {
    assert.equal(sanitizeSettings({ dailyReviewCap }).dailyReviewCap, dailyReviewCap);
  }
});

test("dropping corrupt steps preserves position and cannot attach old feedback to a different question", () => {
  const broken = { id: "bad id", kind: "meaning" };
  const current = { id: "chat", kind: "meaning" };
  const after = { id: "maison", kind: "meaning" };
  const pending = { value: "chat", correct: true, grade: 3 };
  const load = (steps: unknown[]) => sanitizeProgress({
    ...emptyProgress("t"),
    session: { id: "old", started: 12, index: 1, steps, graded: { chat: 3 }, reviewIds: ["chat", "maison"], pending },
  }, "t").session!;
  const kept = load([broken, current, after]);
  assert.equal(kept.steps[kept.index].id, "chat");
  assert.deepEqual(kept.pending, pending);
  const removed = load([current, broken, after]);
  assert.equal(removed.steps[removed.index].id, "maison");
  assert.equal(removed.pending, undefined);
  assert.equal(load([current, { kind: "intro", id: "maison" }]).pending, undefined);
});

test("missing review defaults remain distinct from explicit unlimited and zero after a settings roundtrip", () => {
  for (const cap of [undefined, null, 0]) {
    const loaded = sanitizeSettings(JSON.parse(JSON.stringify(sanitizeSettings({ dailyReviewCap: cap }))));
    assert.equal(loaded.dailyReviewCap, cap);
  }
});
