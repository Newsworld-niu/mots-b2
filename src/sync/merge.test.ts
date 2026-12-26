import assert from "node:assert/strict";
import { test } from "node:test";
import { mergeBackups } from "./merge.ts";

const makeBackup = (overrides: Record<string, unknown> = {}, top: Record<string, unknown> = {}) =>
  JSON.stringify({
    app: "word-atlas",
    version: 2,
    exported: "2026-11-22T01:00:00.000Z",
    ...top,
    progress: {
      version: 2,
      datasetId: "francais-b2-lexicon",
      cards: {},
      bookmarks: [],
      days: {},
      typing: [],
      session: null,
      mistakes: [],
      ...overrides,
    },
    settings: { dailyNew: 15, onboarded: true, ...(top.settings as object | undefined) },
  });

test("mergeBackups merges cards by latest timestamp, preserves unions, essays revisions, days max, and examBank", () => {
  const cardAOld = { due: 10, s: 1, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: 100, last: 200 };
  const cardANew = { due: 50, s: 5, d: 4, el: 2, sd: 4, ls: 0, reps: 3, lapses: 0, st: 2, seen: 100, last: 900 };
  const cardB = { due: 20, s: 2, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: 500 };

  const localJson = makeBackup(
    {
      cards: { bonjour: cardAOld, localOnly: cardB },
      bookmarks: ["bonjour", "localOnly"],
      mistakes: ["m1"],
      days: { "2026-11-22": { n: 5, r: 10, c: 8, t: 120 } },
      essays: [{ id: "e-test1", task: "mail-invitation", text: "V1", created: 100 }],
      essayNotes: [{ id: "n1", task: "mail-invitation", wrong: "a", right: "b", type: "grammar", why: "w", at: 100 }],
      compMisses: [{ at: 100, part: "listen", cause: "vocab", q: "0-0" }],
      decks: [{ id: "d-test1", name: "Deck", words: ["w1", "w2"], created: 10 }],
    },
    {
      exported: "2026-11-22T02:00:00.000Z",
      essayDrafts: { "fb2.essay.draft.mail-invitation": "Brouillon un" },
      examBank: {
        papers: [{ id: "p-test1", kind: "listen", level: "B2", created: 10, src: "ai", exs: [{ form: "long", intro: "i", docs: [{ text: "Document un assez long pour tester la validation.", zh: "译" }], questions: [{ doc: 0, q: "Question 1", options: ["a", "b", "c"], answer: 0, why: "y", pts: 1 }] }] }],
        attempts: { "p-test1": [{ at: 100, picked: { "0-0": 0 }, score: 1, total: 1 }] },
      },
    },
  );

  const remoteJson = makeBackup(
    {
      cards: { bonjour: cardANew, remoteOnly: cardB },
      bookmarks: ["remoteOnly", "bonjour"],
      mistakes: ["m2", "m1"],
      days: { "2026-11-22": { n: 3, r: 14, c: 12, t: 90 }, "2026-11-21": { n: 8, r: 5, c: 5, t: 60 } },
      essays: [{ id: "e-test1", task: "mail-invitation", text: "V1", created: 100, rev: { text: "V2", at: 500 } }],
      essayNotes: [{ id: "n2", task: "mail-invitation", wrong: "x", right: "y", type: "word-choice", why: "w", at: 200 }],
      compMisses: [{ at: 200, part: "read", cause: "paraphrase", q: "0-1" }],
      decks: [{ id: "d-test1", name: "Deck", words: ["w2", "w3"], created: 10 }],
    },
    {
      exported: "2026-11-22T03:00:00.000Z",
      settings: { dailyNew: 25 },
      essayDrafts: { "fb2.essay.draft.t2": "Brouillon deux" },
      examBank: {
        papers: [],
        attempts: { "p-test1": [{ at: 200, picked: { "0-0": 0 }, score: 1, total: 1 }] },
      },
    },
  );

  const res = mergeBackups(localJson, remoteJson);
  assert.equal(res.ok, true);
  if (!res.ok) return;

  const merged = JSON.parse(res.json) as any;
  assert.deepEqual(Object.keys(merged.progress.cards).sort(), ["bonjour", "localOnly", "remoteOnly"]);
  assert.equal(merged.progress.cards.bonjour.reps, 3, "newer card state wins");
  assert.deepEqual(merged.progress.bookmarks, ["bonjour", "localOnly", "remoteOnly"]);
  assert.deepEqual(merged.progress.mistakes, ["m1", "m2"]);
  assert.deepEqual(merged.progress.days["2026-11-22"], { n: 5, r: 14, c: 12, t: 120 });
  assert.deepEqual(merged.progress.days["2026-11-21"], { n: 8, r: 5, c: 5, t: 60 });
  assert.equal(merged.progress.essays[0].rev.text, "V2");
  assert.equal(merged.progress.essayNotes.length, 2);
  assert.equal(merged.progress.compMisses.length, 2);
  // a union of both copies (the order of a tie is fixed by the merge, the same either way round)
  assert.deepEqual([...merged.progress.decks[0].words].sort(), ["w1", "w2", "w3"]);
  assert.equal(merged.settings.dailyNew, 25, "newer settings timestamp wins");
  assert.equal(Object.keys(merged.essayDrafts).length, 2);
  assert.equal(merged.examBank.papers.length, 1);
  assert.equal(merged.examBank.attempts["p-test1"].length, 2);
});

test("mergeBackups rejects mismatched datasets or corrupt JSON", () => {
  const a = makeBackup({}, {});
  const b = makeBackup({ datasetId: "other" }, {});
  assert.equal(mergeBackups(a, b).ok, false);
  assert.equal(mergeBackups(a, "{bad").ok, false);
});

test("mergeBackups respects deletion tombstones, timestamped shortened notes/drafts, and 500 typing cap", () => {
  const now = Date.now();
  const newerTs = now - 10_000;
  const olderTs = now - 60_000;
  const delTs = now - 5_000;

  const localJson = makeBackup(
    {
      essays: [],
      texts: [],
      essayNotes: [],
      dictFavs: [],
      bookmarks: [],
      dictNotes: { prendre: "note courte" },
      dictNotesAt: { prendre: newerTs },
      typing: Array.from({ length: 260 }, (_, i) => ({ at: 1000 + i, mode: "word", items: 10, wpm: 40, accuracy: 90 })),
      tombstones: {
        "essay:e-del1": delTs,
        "text:t-del1": delTs,
        "note:n-del1": delTs,
        "fav:accueil": delTs,
        "bookmark:w-del": delTs,
        "draft:fb2.essay.draft.cleared": delTs,
      },
    },
    {
      essayDrafts: { "fb2.essay.draft.edit1": "court" },
      essayDraftsAt: { "fb2.essay.draft.edit1": newerTs },
    },
  );

  const remoteJson = makeBackup(
    {
      essays: [{ id: "e-del1", task: "mail-invitation", text: "Old deleted", created: olderTs }],
      texts: [{ id: "t-del1", title: "Old text", text: "Bonjour", created: olderTs, src: "paste" }],
      essayNotes: [{ id: "n-del1", task: "mail-invitation", wrong: "a", right: "b", type: "grammar", why: "w", at: olderTs }],
      dictFavs: ["accueil", "beau"],
      bookmarks: ["w-del", "w-keep"],
      dictNotes: { prendre: "une note beaucoup plus longue qui est plus ancienne" },
      dictNotesAt: { prendre: olderTs },
      typing: Array.from({ length: 100 }, (_, i) => ({ at: 5000 + i, mode: "word", items: 10, wpm: 45, accuracy: 95 })),
    },
    {
      essayDrafts: {
        "fb2.essay.draft.edit1": "un brouillon beaucoup plus long et plus ancien",
        "fb2.essay.draft.cleared": "brouillon supprimé localement",
      },
      essayDraftsAt: {
        "fb2.essay.draft.edit1": olderTs,
        "fb2.essay.draft.cleared": olderTs,
      },
    },
  );

  const res = mergeBackups(localJson, remoteJson);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const merged = JSON.parse(res.json) as any;

  assert.equal(merged.progress.essays ?? undefined, undefined);
  assert.equal(merged.progress.texts ?? undefined, undefined);
  assert.equal(merged.progress.essayNotes ?? undefined, undefined);
  assert.deepEqual(merged.progress.dictFavs, ["beau"]);
  assert.deepEqual(merged.progress.bookmarks, ["w-keep"]);
  assert.equal(merged.progress.dictNotes.prendre, "note courte");
  assert.equal(merged.essayDrafts["fb2.essay.draft.edit1"], "court");
  assert.equal(merged.essayDrafts["fb2.essay.draft.cleared"], undefined);
  assert.equal(merged.progress.typing.length, 360);
});

test("Wave7.2: mergeBackups merges speakingSessions, mockRecords, weeklyPlan task progress, suspendedLeeches, dailyReviewCap, and tombstones", () => {
  const now = Date.now();
  const planA = {
    id: "plan-1",
    createdAt: now - 5000,
    focusPart: "listen",
    target: 75,
    total100: 54,
    tasks: [
      { id: "d1", day: 1, part: "listen", title: "CO 1", route: "#/real", minutes: 35, doneAt: now - 2000 },
      { id: "d2", day: 2, part: "listen", title: "CO 2", route: "#/listen", minutes: 30 },
    ],
  };
  const planB = {
    ...planA,
    tasks: [
      { id: "d1", day: 1, part: "listen", title: "CO 1", route: "#/real", minutes: 35 },
      { id: "d2", day: 2, part: "listen", title: "CO 2", route: "#/listen", minutes: 30, doneAt: now - 1000 },
    ],
  };

  const localJson = makeBackup(
    {
      speakingSessions: [
        { id: "ss-1", at: now - 3000, subjectId: "sub1", title: "S1", topic: "travail", monologueWords: 180, monologueSec: 300, debateTurns: 4, debateSec: 400, total25: 17 },
      ],
      mockRecords: [
        { id: "mk-1", at: now - 4000, setIdx: 0, label: "套卷 1", strict: true, co: 15, ce: 16, pe: 14, po: 15, total100: 60, peTaskId: "courrier-voitures", poSubjectId: "sub1" },
      ],
      weeklyPlan: planA,
      suspendedLeeches: ["abandonner"],
      tombstones: { "mock:mk-del": now - 1000 },
    },
    { exported: new Date(now - 2000).toISOString(), settings: { dailyReviewCap: 60 } },
  );

  const remoteJson = makeBackup(
    {
      speakingSessions: [
        { id: "ss-2", at: now - 1000, subjectId: "sub2", title: "S2", topic: "sante", monologueWords: 200, monologueSec: 320, debateTurns: 5, debateSec: 450, total25: 19 },
      ],
      mockRecords: [
        { id: "mk-del", at: now - 6000, setIdx: 1, label: "套卷 2", strict: false, co: 10, ce: 10, pe: 10, po: 10, total100: 40, peTaskId: "courrier-voitures", poSubjectId: "sub2" },
      ],
      weeklyPlan: planB,
      suspendedLeeches: ["pallier", "abandonner"],
    },
    { exported: new Date(now - 5000).toISOString(), settings: { dailyReviewCap: 80 } },
  );

  const res = mergeBackups(localJson, remoteJson);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const merged = JSON.parse(res.json) as any;
  assert.equal(merged.progress.speakingSessions.length, 2);
  assert.equal(merged.progress.mockRecords.length, 1);
  assert.equal(merged.progress.mockRecords[0].id, "mk-1");
  assert.ok(merged.progress.weeklyPlan.tasks[0].doneAt);
  assert.ok(merged.progress.weeklyPlan.tasks[1].doneAt);
  assert.deepEqual(merged.progress.suspendedLeeches, ["abandonner", "pallier"]);
  assert.equal(merged.settings.dailyReviewCap, 60);
});

test("Lounge: mergeBackups merges bookProgress & mediaProgress by newest updatedAt preserving done, loungeDays max, and loungeClips with tombstones", () => {
  const now = Date.now();
  const localJson = makeBackup(
    {
      bookProgress: {
        "petit-prince": { ch: 2, para: 4, ratio: 0.5, updatedAt: now - 5000, done: now - 5000, title: "Le Petit Prince" },
        "local-book": { ch: 1, para: 0, ratio: 0.2, updatedAt: now - 1000, title: "Contes" },
      },
      mediaProgress: {
        "vid-1": { pos: 30, dur: 120, updatedAt: now - 4000, done: now - 4000, title: "Arte 1", shelf: "videos" },
      },
      loungeDays: { "2026-11-22": 2, "2026-11-23": 1 },
      loungeClips: [
        { id: "lc-keep-local", fr: "On ne voit bien qu'avec le cœur.", zh: "只有用心才能看清。", source: "小王子", created: now - 2000 },
      ],
      tombstones: { "loungeClip:lc-deleted": now - 1000 },
    },
    { exported: new Date(now - 1000).toISOString(), settings: { loungeMode: "study" } },
  );

  const remoteJson = makeBackup(
    {
      bookProgress: {
        "petit-prince": { ch: 3, para: 8, ratio: 0.85, updatedAt: now - 1000 },
      },
      mediaProgress: {
        "vid-1": { pos: 95, updatedAt: now - 500 },
        "read-1": { pos: 1, dur: 1, updatedAt: now - 800, done: now - 800, title: "Café", shelf: "reads" },
      },
      loungeDays: { "2026-11-22": 1, "2026-11-23": 4 },
      loungeClips: [
        { id: "lc-deleted", fr: "Ancienne phrase", zh: "旧句", source: "旧来源", created: now - 5000 },
        { id: "lc-keep-remote", fr: "L'essentiel est invisible pour les yeux.", zh: "本质用眼睛是看不见的。", source: "小王子", created: now - 500 },
      ],
    },
    { exported: new Date(now - 5000).toISOString(), settings: { loungeMode: "chill" } },
  );

  const res = mergeBackups(localJson, remoteJson);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  const merged = JSON.parse(res.json) as {
    progress: {
      bookProgress: Record<string, { ch: number; ratio: number; done?: number; title?: string }>;
      mediaProgress: Record<string, { pos: number; dur?: number; done?: number; shelf?: string }>;
      loungeDays: Record<string, number>;
      loungeClips: { id: string }[];
    };
    settings: { loungeMode: string };
  };

  assert.equal(merged.progress.bookProgress["petit-prince"].ch, 3);
  assert.equal(merged.progress.bookProgress["petit-prince"].ratio, 0.85);
  assert.equal(merged.progress.bookProgress["petit-prince"].done, now - 5000, "preserves done across devices");
  assert.equal(merged.progress.bookProgress["petit-prince"].title, "Le Petit Prince", "preserves title fallback");
  assert.equal(merged.progress.bookProgress["local-book"].ch, 1);

  assert.equal(merged.progress.mediaProgress["vid-1"].pos, 95);
  assert.equal(merged.progress.mediaProgress["vid-1"].done, now - 4000, "preserves media done");
  assert.equal(merged.progress.mediaProgress["vid-1"].dur, 120);
  assert.equal(merged.progress.mediaProgress["vid-1"].shelf, "videos");
  assert.equal(merged.progress.mediaProgress["read-1"].shelf, "reads");

  assert.deepEqual(merged.progress.loungeDays, { "2026-11-23": 4, "2026-11-22": 2 });
  assert.deepEqual(
    merged.progress.loungeClips.map((c) => c.id),
    ["lc-keep-remote", "lc-keep-local"],
  );
  assert.equal(merged.settings.loungeMode, "study");
});

/* ---------- the learner's own grammar / expression data ---------- */

import { canonicalJson, mergeCustomFields } from "../store/custom-merge.ts";
import {
  applyAddPointToGrammarDeck,
  applyCreateGrammarDeck,
  applyRemovePointFromGrammarDeck,
  applySetGrammarDeckNote,
} from "../store/grammar-custom.ts";
import { handleStorageEvent, mergeTabCustomData, sanitizeProgress, store } from "../store/store.ts";

(globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };

const NOW = Date.now();
const card = { due: NOW, s: 1, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: NOW - 1000, last: NOW - 1000 };
const tDrill = (s: string, b: [number, number]) => ({ k: "t", s, b, a: [s.slice(b[0], b[1])], z: "", h: "", y: "" });
const customFields = (json: string) => {
  const p = JSON.parse(json).progress;
  return canonicalJson([p.customGrammar, p.grammarOverlays, p.grammarDecks, p.customExpr, p.gram, p.expr, p.essayNotes]);
};

test("two devices each add a note and a drill to the same built-in point: all four survive, one shared card", () => {
  const local = makeBackup({
    gram: { subjonctif: card },
    grammarOverlays: {
      subjonctif: {
        notes: [{ id: "on-local0001", text: "本机笔记", created: NOW - 50, updatedAt: NOW - 50 }],
        drills: [{ id: "od-local0001", drill: tDrill("Il faut que tu viennes.", [15, 22]), created: NOW - 50, updatedAt: NOW - 50 }],
        updatedAt: NOW - 50,
      },
    },
  });
  const remote = makeBackup({
    gram: { subjonctif: { ...card, reps: 2, last: NOW - 500 } },
    grammarOverlays: {
      subjonctif: {
        notes: [{ id: "on-remote001", text: "另一台设备的笔记", created: NOW - 40, updatedAt: NOW - 40 }],
        drills: [{ id: "od-remote001", drill: tDrill("Bien qu'il soit tard.", [12, 16]), created: NOW - 40, updatedAt: NOW - 40 }],
        updatedAt: NOW - 40,
      },
    },
  });
  const r = mergeBackups(local, remote);
  assert.ok(r.ok);
  const p = JSON.parse(r.json).progress;
  assert.deepEqual(p.grammarOverlays.subjonctif.notes.map((n: { id: string }) => n.id), ["on-local0001", "on-remote001"]);
  assert.deepEqual(p.grammarOverlays.subjonctif.drills.map((n: { id: string }) => n.id), ["od-local0001", "od-remote001"]);
  assert.deepEqual(Object.keys(p.gram), ["subjonctif"]);
  assert.equal(r.summary.customGrammar, 1, "one built-in point with additions");
  // commutative and idempotent
  const back = mergeBackups(remote, local);
  assert.ok(back.ok);
  assert.equal(customFields(back.json), customFields(r.json));
  const again = mergeBackups(r.json, r.json);
  assert.ok(again.ok);
  assert.equal(customFields(again.json), customFields(r.json));
});

test("overlay tombstones: a cleared point drops older items; a removed item stays removed", () => {
  const items = {
    notes: [
      { id: "on-old00001", text: "旧笔记", created: NOW - 100, updatedAt: NOW - 100 },
      { id: "on-gone0001", text: "删掉的", created: NOW - 100, updatedAt: NOW - 100 },
    ],
    updatedAt: NOW - 100,
  };
  const local = makeBackup({ grammarOverlays: { subjonctif: items, present: items }, tombstones: { "gramOverlay:present": NOW - 10, "gramOverlayItem:subjonctif:on-gone0001": NOW - 10 } });
  const remote = makeBackup({
    grammarOverlays: { subjonctif: items, present: { notes: [...items.notes, { id: "on-new00001", text: "清空之后写的", created: NOW - 5, updatedAt: NOW - 5 }], updatedAt: NOW - 5 } },
  });
  const r = mergeBackups(local, remote);
  assert.ok(r.ok);
  const o = JSON.parse(r.json).progress.grammarOverlays;
  assert.deepEqual(o.subjonctif.notes.map((n: { id: string }) => n.id), ["on-old00001"]);
  assert.deepEqual(o.present.notes.map((n: { id: string }) => n.id), ["on-new00001"], "only what was written after the clearing");
});

test("grammar sets: a removal beats an older copy, a re-add beats the removal, cleared notes stay cleared", () => {
  const deck = (over: Record<string, unknown>) => ({ id: "gd-lesson001", name: "第一课", order: 0, created: 1, updatedAt: 10, points: ["present", "subjonctif"], addedAt: { present: 5, subjonctif: 5 }, ...over });
  const removedHere = makeBackup({ grammarDecks: [deck({ points: ["present"], removedAt: { subjonctif: 20 }, updatedAt: 20, note: {}, notesAt: { present: 20 } })] });
  const oldThere = makeBackup({ grammarDecks: [deck({ note: { present: "旧备注" }, notesAt: { present: 6 } })] });
  const r1 = mergeBackups(removedHere, oldThere);
  assert.ok(r1.ok);
  const d1 = JSON.parse(r1.json).progress.grammarDecks[0];
  assert.deepEqual(d1.points, ["present"]);
  assert.equal(d1.note, undefined, "the clearing (later) wins");
  // the other device puts it back later (and adds a point of its own)
  const readded = makeBackup({ grammarDecks: [deck({ points: ["subjonctif", "present", "passif"], addedAt: { present: 5, subjonctif: 30, passif: 31 }, removedAt: { subjonctif: 20 }, updatedAt: 31 })] });
  const r2 = mergeBackups(removedHere, readded);
  assert.ok(r2.ok);
  assert.deepEqual(JSON.parse(r2.json).progress.grammarDecks[0].points, ["subjonctif", "present", "passif"], "newer copy's order");
  const r3 = mergeBackups(readded, removedHere);
  assert.ok(r3.ok);
  assert.equal(customFields(r3.json), customFields(r2.json));
  // a deleted set does not come back
  const deleted = makeBackup({ tombstones: { "gramDeck:gd-lesson001": NOW } });
  const r4 = mergeBackups(deleted, oldThere);
  assert.ok(r4.ok);
  assert.equal(JSON.parse(r4.json).progress.grammarDecks, undefined);
  assert.equal(r1.summary.grammarDecks, 1);
});

test("same updatedAt on both sides: the result is the same whichever side is local", () => {
  const pt = (title: string) => ({ "ug-same0001": { id: "ug-same0001", title, level: "B1", category: "tense", fr: "", intro: "", rules: [], traps: [], drills: [], created: 1, updatedAt: 50 } });
  const a = makeBackup({ customGrammar: pt("版本甲") });
  const b = makeBackup({ customGrammar: pt("版本乙") });
  const ab = mergeBackups(a, b);
  const ba = mergeBackups(b, a);
  assert.ok(ab.ok && ba.ok);
  assert.equal(customFields(ab.json), customFields(ba.json));
  const fa = mergeCustomFields(JSON.parse(a).progress, JSON.parse(b).progress, undefined);
  const fb = mergeCustomFields(JSON.parse(b).progress, JSON.parse(a).progress, undefined);
  assert.equal(canonicalJson(fa), canonicalJson(fb));
});

test("deleted custom point / expression: no resurrection, and their orphaned records are cleaned", () => {
  const point = { id: "ug-gone0001", title: "删掉的点", level: "B1", category: "tense", fr: "", intro: "", rules: [], traps: [], drills: [], created: 1, updatedAt: 5 };
  const expr = { id: "conn-u-gone0001", group: "conn", fn: "自建", fr: "en outre", zh: "此外", ex: "[En outre], il pleut.", exZh: "", created: 1, updatedAt: 5 };
  const deletedHere = makeBackup({ tombstones: { "gramCustom:ug-gone0001": NOW, "exprCustom:conn-u-gone0001": NOW } });
  const stillThere = makeBackup({
    customGrammar: { "ug-gone0001": point },
    customExpr: { "conn-u-gone0001": expr },
    gram: { "ug-gone0001": card, present: card },
    gramTags: { "ug-gone0001|r0": { n: 1, w: 0 } },
    gramSkip: ["ug-gone0001:abc"],
    expr: { "conn-u-gone0001": card, "conn-cependant": card },
    grammarDecks: [{ id: "gd-lesson001", name: "课", order: 0, created: 1, updatedAt: 5, points: ["ug-gone0001", "present"], note: { "ug-gone0001": "备注" } }],
    essayNotes: [{ id: "n1", task: "t", wrong: "a", right: "b", type: "grammar", why: "", point: "ug-gone0001", at: 100, from: "作文" }],
  });
  const r = mergeBackups(deletedHere, stillThere);
  assert.ok(r.ok);
  const p = JSON.parse(r.json).progress;
  assert.equal(p.customGrammar, undefined);
  assert.equal(p.customExpr, undefined);
  assert.deepEqual(Object.keys(p.gram), ["present"]);
  assert.equal(p.gramTags, undefined);
  assert.equal(p.gramSkip, undefined);
  assert.deepEqual(Object.keys(p.expr), ["conn-cependant"]);
  assert.deepEqual(p.grammarDecks[0].points, ["present"]);
  assert.equal(p.grammarDecks[0].note, undefined);
  assert.equal(p.essayNotes[0].point, "", "the mistake stays, without its point");
});

test("updatedAt === 0 items survive self-merge without tombstones, and removed+re-added deck member does not resurrect old note", () => {
  const zeroBackup = makeBackup({
    customGrammar: { "ug-zero0001": { id: "ug-zero0001", title: "零时间戳", level: "B1", category: "tense", fr: "", intro: "", rules: [], traps: [], drills: [], created: 0, updatedAt: 0 } },
    grammarOverlays: { subjonctif: { updatedAt: 0, notes: [{ id: "on-zero0001", text: "零时间课堂笔记", created: 0, updatedAt: 0 }] } },
    grammarDecks: [{ id: "gd-zero0001", name: "零时间集", order: 0, created: 0, updatedAt: 0, points: ["subjonctif"] }],
    customExpr: { "conn-u-zero0001": { id: "conn-u-zero0001", group: "conn", fn: "自建", fr: "par suite", zh: "因此", ex: "[Par suite], il part.", exZh: "", created: 0, updatedAt: 0 } },
  });
  const self = mergeBackups(zeroBackup, zeroBackup);
  assert.ok(self.ok);
  const sp = JSON.parse(self.json).progress;
  assert.ok(sp.customGrammar?.["ug-zero0001"]);
  assert.equal(sp.grammarOverlays?.subjonctif?.notes?.length, 1);
  assert.equal(sp.grammarDecks?.length, 1);
  assert.ok(sp.customExpr?.["conn-u-zero0001"]);

  // Deck member removed (clearing note and bumping notesAt) then re-added without a note: merging older backup does not resurrect note
  let p = sanitizeProgress({ version: 2, datasetId: "francais-b2-lexicon" }, "francais-b2-lexicon");
  p = applyCreateGrammarDeck(p, "第1课", { now: 10, id: "gd-note0001" }).p;
  p = applyAddPointToGrammarDeck(p, "gd-note0001", "present", 20).p;
  p = applySetGrammarDeckNote(p, "gd-note0001", "present", "旧备注", 30);
  const olderBackup = makeBackup({ grammarDecks: p.grammarDecks });
  p = applyRemovePointFromGrammarDeck(p, "gd-note0001", "present", 40);
  p = applyAddPointToGrammarDeck(p, "gd-note0001", "present", 50).p;
  const newerBackup = makeBackup({ grammarDecks: p.grammarDecks });
  const m1 = mergeBackups(olderBackup, newerBackup);
  const m2 = mergeBackups(newerBackup, olderBackup);
  assert.ok(m1.ok && m2.ok);
  assert.equal(JSON.parse(m1.json).progress.grammarDecks[0].note, undefined, "deleted note stays deleted after re-add");
  assert.equal(JSON.parse(m2.json).progress.grammarDecks[0].note, undefined);
});

test("cross-tab merge: reconciles custom FSRS cards by recency, keeps re-added bookmark tombstones cleared, and honors reset/import replace epochs", () => {
  const exprItem = { id: "arg-u-tab00001", group: "arg" as const, fn: "观点", fr: "à mon sens", zh: "在我看来", ex: "[À mon sens], c'est vrai.", exZh: "", created: 10, updatedAt: 10 };
  const oldCard = { due: 100, s: 1, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: 50, last: 100 };
  const newCard = { due: 500, s: 6, d: 4, el: 3, sd: 5, ls: 0, reps: 4, lapses: 0, st: 2, seen: 50, last: 900 };

  const tabA = sanitizeProgress(
    {
      version: 2,
      datasetId: "francais-b2-lexicon",
      bookmarks: ["bonjour"],
      tombstones: { "bookmark:bonjour": 500 },
      customExpr: { "arg-u-tab00001": exprItem },
      expr: { "arg-u-tab00001": newCard },
    },
    "francais-b2-lexicon",
  );
  // Tab B re-bookmarked "bonjour" (cleared bookmark:bonjour tombstone) from an older FSRS snapshot
  const incomingFromTabB = sanitizeProgress(
    {
      version: 2,
      datasetId: "francais-b2-lexicon",
      bookmarks: ["bonjour"],
      customExpr: { "arg-u-tab00001": exprItem },
      expr: { "arg-u-tab00001": oldCard },
    },
    "francais-b2-lexicon",
  );
  const reconciled = mergeTabCustomData(tabA, incomingFromTabB);
  assert.equal(reconciled.expr?.["arg-u-tab00001"]?.reps, 4, "completed FSRS review in Tab A is not rolled back by stale Tab B");
  assert.equal(reconciled.tombstones?.["bookmark:bonjour"], undefined, "cleared non-custom tombstone is not resurrected");

  // Wholesale reset in Tab A carries replacedAt > Tab B's replacedAt, so Tab B accepts empty state without resurrecting customExpr
  store.useDataset("francais-b2-lexicon");
  store.progress((prev) => ({ ...prev, customExpr: { "arg-u-tab00001": exprItem } }));
  const resetPayload = JSON.stringify({ ...sanitizeProgress({ version: 2, datasetId: "francais-b2-lexicon" }, "francais-b2-lexicon"), replacedAt: Date.now() + 5000 });
  handleStorageEvent({ key: "word-atlas:v2:francais-b2-lexicon", newValue: resetPayload });
  assert.equal(store.get().progress.customExpr, undefined, "sibling tab accepts wholesale reset without resurrecting custom items");
});

import { dayKey } from "../store/types.ts";
import { review, Rating } from "../store/srs.ts";

test("a current fact table merges with recovered same-day legacy scores in either order", () => {
  const day = dayKey();
  const now = Date.now();
  const fresh = review(undefined, Rating.Good, now);
  const old = review(review(undefined, Rating.Good, now - 2 * 86400000), Rating.Again, now);
  const a = makeBackup({ cards: { a: fresh }, vocab: { [day]: { words: { a: "new" }, unidentified: 0 } } });
  const b = makeBackup({ cards: { a: fresh, b: old, c: fresh }, days: { [day]: { n: 2, r: 7, c: 4, t: 15 } } });
  for (const [local, remote] of [[a,b], [b,a]]) {
    const result = mergeBackups(local, remote);
    assert.ok(result.ok);
    const { progress } = JSON.parse(result.json);
    assert.deepEqual(progress.vocab[day].words, { a: "new", b: "review", c: "new" });
    assert.equal(progress.vocab[day].unidentified, 0);
    assert.equal(progress.days[day].r, 7);
  }
});

for (const fresh of [true, false]) for (const pulled of [true, false]) {
  test(`offline review after compaction respects an undo (new=${fresh}, pulled score=${pulled})`, t => {
    const now = Date.now(), at = now - 10 * 86400000;
    t.mock.timers.enable({ apis: ["Date"], now: at });
    const day = dayKey(), today = dayKey(new Date(now));
    const before = fresh ? undefined : review(undefined, Rating.Good, at - 86400000 * 5);
    const contribution = { n: Number(fresh), r: 1, c: 1, t: 4 };
    const undo = makeBackup({
      cards: { chat: before },
      vocab: { [day]: { words: {}, unidentified: 0, changes: {
        chat: { at: at + 5000, attempt: at, undone: true, contribution },
      } } },
    });
    // The control device scored the same word independently, at a different time.
    const attempt = pulled ? at : at - 1;
    const chat = review(before, Rating.Good, attempt);
    const chien = review(undefined, Rating.Good, at);
    const totals = { n: 1 + contribution.n, r: 3, c: 2, t: 17 }; // chat, chien and a note
    const scored = makeBackup({
      cards: { chat, chien }, days: { [day]: totals },
      vocab: { [day]: { words: { chat: fresh ? "new" : "review", chien: "new" }, unidentified: 0, changes: {
        chat: { at: attempt, attempt, contribution },
        chien: { at, attempt: at, contribution: { n: 1, r: 1, c: 1, t: 6 } },
      } } },
    });
    const merge = (a: string, b: string) => {
      const result = mergeBackups(a, b);
      assert.ok(result.ok);
      return result.json;
    };
    const synced = JSON.parse(merge(makeBackup(), scored)).progress;
    t.mock.timers.setTime(now);
    const offline = sanitizeProgress(synced, synced.datasetId);
    assert.ok(!offline.vocab?.[day]?.changes?.chat);
    const latest = review(chat, Rating.Good, now);
    offline.cards.chat = latest;
    const delta = { n: 0, r: 1, c: 1, t: 8 };
    offline.days[today] = delta;
    offline.vocab = { ...offline.vocab, [today]: {
      words: { chat: "review" }, unidentified: 0, changes: { chat: { at: now, attempt: now, contribution: delta } },
    } };
    const peer = makeBackup({ ...sanitizeProgress(offline, synced.datasetId) });
    const once = merge(undo, peer);
    const p = JSON.parse(once).progress;
    assert.deepEqual(p.days[day], pulled ? { n: 1, r: 2, c: 1, t: 13 } : totals);
    assert.deepEqual(p.days[today], delta);
    assert.deepEqual(p.cards, { chat: latest, chien });
    for (const again of [merge(peer, undo), merge(once, peer), merge(peer, once), merge(once, undo), merge(once, once)]) {
      assert.deepEqual(JSON.parse(again).progress, p);
    }
  });
}
