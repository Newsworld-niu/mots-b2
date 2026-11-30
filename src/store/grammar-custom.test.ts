import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { compileDrill } from "../lib/drill-compiler.ts";
import { drillId, type Drill, type GrammarData, type GrammarMeta } from "../lib/grammar.ts";
import { BUILTIN_GRAMMAR_IDS, BUILTIN_GRAMMAR_ID_LIST } from "../lib/study-items-schema.ts";
import { applyPointRound, hasPracticableDrills, practicableCount } from "./grammar.ts";
import {
  appendToGrammarOverlay,
  applyAddPointToGrammarDeck,
  applyAppendToGrammarOverlay,
  applyClearGrammarOverlay,
  applyCreateCustomGrammar,
  applyCreateGrammarDeck,
  applyDeleteCustomGrammar,
  applyDeleteGrammarDeck,
  applyRemoveOverlayItem,
  applyRemovePointFromGrammarDeck,
  applyRenameGrammarDeck,
  applyReorderGrammarDeck,
  applyReorderPointInGrammarDeck,
  applySetGrammarDeckNote,
  applyUpdateCustomGrammar,
  applyUpdateOverlayItem,
  createCustomGrammarPoint,
  createGrammarDeck,
  deleteCustomGrammarPoint,
  findSimilarGrammarPoints,
  inferIndexMap,
  orphanCustomGrammarPoints,
  withUserGrammar,
  withUserGrammarMeta,
} from "./grammar-custom.ts";
import { Rating, review } from "./srs.ts";
import { emptyProgress, sanitizeProgress, store, type Progress } from "./store.ts";

(globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };

const T0 = 1_750_000_000_000;
const drill = (marked: string, g?: string): Drill => {
  const r = compileDrill({ k: "t", marked, ...(g ? { g } : {}) });
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const value = <T,>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};
const card = (at = T0) => review(undefined, Rating.Good, at);

const META = JSON.parse(readFileSync(new URL("../../public/atlas/grammar-meta.json", import.meta.url), "utf8")) as GrammarMeta;

test("the 66 built-in point ids are exactly those of public/atlas/grammar-meta.json", () => {
  const ids = META.points.map((p) => p.id);
  assert.equal(ids.length, 66);
  assert.deepEqual([...BUILTIN_GRAMMAR_ID_LIST], ids);
  assert.equal(BUILTIN_GRAMMAR_IDS.size, 66);
  assert.ok(!BUILTIN_GRAMMAR_IDS.has("gd-abcd1234") && !BUILTIN_GRAMMAR_IDS.has("ug-abcd1234"));
});

function withPoint(): { p: Progress; id: string } {
  const out = applyCreateCustomGrammar(
    emptyProgress("t"),
    {
      title: "虚拟式的触发词",
      fr: "Les déclencheurs du subjonctif",
      level: "B1",
      category: "tense",
      intro: "Je {c:veux} que…",
      rules: [
        { h: "意愿", text: "vouloir que", ex: [["Je veux qu'il vienne.", "我要他来。"]] },
        { h: "情感", text: "être content que", ex: [] },
        { h: "怀疑", text: "douter que", ex: [] },
      ],
      traps: ["espérer que + 直陈式", "penser que 肯定句 + 直陈式"],
      drills: [drill("Je veux qu'il [vienne].", "r0"), drill("Je suis content qu'il [soit] là.", "r1"), drill("Je doute qu'il [puisse] venir.", "r2"), drill("J'espère qu'il [viendra].", "t0")],
    },
    { now: T0, id: "ug-subjtrig1" },
  );
  return { p: out.p, id: value(out.result) };
}

test("custom point: create (empty drills allowed), sanitized through the store's own rules", () => {
  const { p, id } = withPoint();
  assert.equal(id, "ug-subjtrig1");
  assert.equal(p.customGrammar?.[id]?.drills.length, 4);
  const bare = applyCreateCustomGrammar(emptyProgress("t"), { title: "只有讲义", intro: "先存讲义，稍后补题" }, { now: T0, id: "ug-onlynote1" });
  assert.deepEqual(value(bare.result), "ug-onlynote1");
  assert.deepEqual(bare.p.customGrammar?.["ug-onlynote1"]?.drills, []);
  assert.deepEqual(bare.p.customGrammar?.["ug-onlynote1"]?.rules, []);
  assert.equal(applyCreateCustomGrammar(emptyProgress("t"), { title: "  " }).result.ok, false);
  // survives a reload
  const again = sanitizeProgress(JSON.parse(JSON.stringify(p)), "t");
  assert.deepEqual(again.customGrammar, p.customGrammar);
});

test("editing rules remaps drill tags and the learner's tag stats; removed rules take theirs along", () => {
  const { p: base, id } = withPoint();
  const p: Progress = {
    ...base,
    gramTags: { [`${id}|r0`]: { n: 5, w: 1 }, [`${id}|r1`]: { n: 4, w: 3 }, [`${id}|r2`]: { n: 2, w: 0 }, [`${id}|t0`]: { n: 1, w: 1 }, "present|r0": { n: 3, w: 0 } },
    gramSkip: [drillId(id, base.customGrammar![id].drills[1])],
  };
  const old = p.customGrammar![id];
  // remove 情感 (r1), move 怀疑 before 意愿; the drill of the removed rule goes too
  const next = applyUpdateCustomGrammar(
    p,
    id,
    { rules: [old.rules[2], old.rules[0]], drills: old.drills.filter((d) => d.g !== "r1") },
    { now: T0 + 1000 },
  );
  value(next.result);
  const pt = next.p.customGrammar![id];
  assert.deepEqual(
    pt.drills.map((d) => d.g),
    ["r1", "r0", "t0"],
    "r0 (意愿) → r1, r2 (怀疑) → r0",
  );
  assert.deepEqual(next.p.gramTags, { [`${id}|r1`]: { n: 5, w: 1 }, [`${id}|r0`]: { n: 2, w: 0 }, [`${id}|t0`]: { n: 1, w: 1 }, "present|r0": { n: 3, w: 0 } });
  assert.equal(next.p.gramSkip, undefined, "skip of a removed drill is dropped");
  assert.ok(pt.updatedAt > old.updatedAt);
  // a heading edited in place keeps its place
  assert.deepEqual(inferIndexMap(["意愿", "情感"], ["意愿（vouloir）", "情感"]), [0, 1]);
  assert.deepEqual(inferIndexMap(["a", "b", "c"], ["c", "a"]), [1, null, 0]);
});

test("deleting a custom point cleans its card, tags, skips, sets and files its mistakes under no point", () => {
  const { p: base, id } = withPoint();
  let p: Progress = {
    ...base,
    gram: { [id]: card(), present: card() },
    gramTags: { [`${id}|r0`]: { n: 1, w: 0 }, "present|r0": { n: 1, w: 0 } },
    gramSkip: [`${id}:abc`, "present:def"],
    essayNotes: [
      { id: "n1", wrong: "Je veux qu'il vient.", right: "Je veux qu'il vienne.", type: "conjugation", why: "", point: id, at: T0, from: "作文" },
      { id: "n2", wrong: "a", right: "b", type: "conjugation", why: "", point: "present", at: T0, from: "作文" },
    ],
  };
  const deck = applyCreateGrammarDeck(p, "第 3 课", { now: T0, id: "gd-lesson003" });
  p = applyAddPointToGrammarDeck(deck.p, "gd-lesson003", id, T0 + 1).p;
  p = applyAddPointToGrammarDeck(p, "gd-lesson003", "present", T0 + 2).p;
  const out = applyDeleteCustomGrammar(p, id, T0 + 10);
  assert.equal(out.customGrammar, undefined);
  assert.deepEqual(Object.keys(out.gram ?? {}), ["present"]);
  assert.deepEqual(Object.keys(out.gramTags ?? {}), ["present|r0"]);
  assert.deepEqual(out.gramSkip, ["present:def"]);
  assert.deepEqual(out.grammarDecks?.[0].points, ["present"]);
  assert.ok((out.grammarDecks?.[0].removedAt?.[id] ?? 0) > 0);
  assert.deepEqual(out.essayNotes?.map((n) => n.point), ["", "present"], "the mistake stays, without its point");
  assert.ok((out.tombstones?.[`gramCustom:${id}`] ?? 0) >= T0 + 10);
  // a finished round of the deleted point does not bring its card back
  const after = applyPointRound(out, id, [{ ok: true }, { ok: false }], "round", T0 + 20);
  assert.equal(after.gram?.[id], undefined);
  assert.equal(after.gramTags?.[`${id}|r0`], undefined);
  assert.ok(after.gramDays, "the practice still counts for the day");
});

test("overlay: several notes, examples, pairs and drills on a built-in point; the same submission twice is stored once", () => {
  const add = {
    notes: ["老师说：espérer 后面用直陈式", "第二条笔记"],
    examples: [{ fr: "Il faut que tu {v:viennes}.", zh: "你必须来。" }],
    pitfalls: [{ wrong: "Il faut que tu viens.", right: "Il faut que tu viennes.", why: "il faut que + 虚拟式" }],
    drills: [drill("Il faut que tu [viennes]."), drill("Bien qu'il [soit] tard, on continue.")],
  };
  const first = applyAppendToGrammarOverlay(emptyProgress("t"), "subjonctif", add, T0);
  assert.deepEqual({ ...value(first.result), ids: undefined }, { added: 6, skipped: 0, ids: undefined });
  const o = first.p.grammarOverlays!.subjonctif;
  assert.equal(o.notes?.length, 2);
  assert.equal(o.examples?.[0].fr, "Il faut que tu {v:viennes}.");
  assert.ok(o.notes!.every((n) => /^on-[a-z0-9]{4,24}$/.test(n.id)));
  assert.ok(o.drills!.every((d) => /^od-/.test(d.id)));
  const twice = applyAppendToGrammarOverlay(first.p, "subjonctif", { ...add, notes: [...add.notes, "  老师说：espérer 后面用直陈式 "] }, T0 + 5);
  assert.deepEqual({ ...value(twice.result), ids: undefined }, { added: 0, skipped: 7, ids: undefined });
  assert.equal(twice.p, first.p, "nothing changes");
  // only built-in points take an overlay
  assert.equal(applyAppendToGrammarOverlay(emptyProgress("t"), "ug-abcd1234", add, T0).result.ok, false);
  assert.equal(applyAppendToGrammarOverlay(emptyProgress("t"), "gd-abcd1234", add, T0).result.ok, false);
});

test("overlay: edit one item, remove one (tombstoned), clear all (parent tombstone)", () => {
  const first = applyAppendToGrammarOverlay(emptyProgress("t"), "subjonctif", { notes: ["a note"], drills: [drill("Il faut que tu [viennes].")] }, T0);
  const noteId = first.p.grammarOverlays!.subjonctif.notes![0].id;
  const drillItem = first.p.grammarOverlays!.subjonctif.drills![0].id;
  const edited = applyUpdateOverlayItem(first.p, "subjonctif", noteId, { text: "edited note" }, T0 + 1);
  value(edited.result);
  assert.equal(edited.p.grammarOverlays!.subjonctif.notes![0].text, "edited note");
  assert.ok(edited.p.grammarOverlays!.subjonctif.notes![0].updatedAt > T0);
  assert.equal(applyUpdateOverlayItem(first.p, "subjonctif", noteId, { text: "" }, T0 + 1).result.ok, false);
  const removed = applyRemoveOverlayItem(edited.p, "subjonctif", drillItem, T0 + 2);
  assert.equal(removed.grammarOverlays!.subjonctif.drills, undefined);
  assert.ok(removed.tombstones?.[`gramOverlayItem:subjonctif:${drillItem}`]);
  const cleared = applyClearGrammarOverlay(removed, "subjonctif", T0 + 3);
  assert.equal(cleared.grammarOverlays, undefined);
  assert.ok((cleared.tombstones?.["gramOverlay:subjonctif"] ?? 0) >= T0 + 3);
});

test("withUserGrammar / withUserGrammarMeta add the learner's data without touching the cached base", () => {
  const base: GrammarData = {
    v: 1,
    points: [{ id: "subjonctif", level: "B1", title: "虚拟式", fr: "Le subjonctif", intro: "", rules: [], traps: [], drills: [drill("Il faut que je [parte].")] }],
  };
  const frozen = JSON.stringify(base);
  const { p: withCustom } = withPoint();
  const p = applyAppendToGrammarOverlay(withCustom, "subjonctif", { notes: ["n"], drills: [drill("Il faut que tu [viennes].")] }, T0).p;
  const full = withUserGrammar(base, p);
  assert.equal(JSON.stringify(base), frozen, "base never changed in place");
  assert.equal(full.points.length, 2);
  assert.equal(full.points[0].drills.length, 2, "overlay drill practised with the point's own");
  assert.equal(full.points[0].user?.overlay?.notes?.[0].text, "n");
  assert.equal(full.points[1].id, "ug-subjtrig1");
  assert.equal(full.points[1].user?.custom, true);
  assert.equal(withUserGrammar(base, p), full, "memoized while the data is the same");
  assert.equal(withUserGrammar(base, emptyProgress("t")), base);
  const meta = withUserGrammarMeta(META, p);
  assert.equal(meta.points.length, 67);
  assert.equal(META.points.length, 66);
  assert.deepEqual(meta.points[66], { id: "ug-subjtrig1", title: "虚拟式的触发词", level: "B1", fr: "Les déclencheurs du subjonctif", category: "tense" });
  // practicable drills: skipped ones do not count, a point without drills cannot start
  const pt = full.points[0];
  assert.equal(practicableCount(pt, { gramSkip: [drillId("subjonctif", pt.drills[1])] }), 1);
  assert.ok(!hasPracticableDrills({ ...pt, drills: [] }, {}));
  assert.ok(hasPracticableDrills({ ...pt, drills: [] }, {}, [{ k: "f", s: "a b", b: [0, 1], r: ["c"], z: "", h: "", y: "" }]));
});

test("grammar sets: create, rename, move sets, add / remove / move points, notes set and cleared", () => {
  let p = emptyProgress("t");
  p = applyCreateGrammarDeck(p, "第一课", { now: T0, id: "gd-first0001" }).p;
  p = applyCreateGrammarDeck(p, "第二课", { now: T0 + 1, id: "gd-second001" }).p;
  p = applyCreateGrammarDeck(p, "第三课", { now: T0 + 2, id: "gd-third0001" }).p;
  assert.deepEqual(p.grammarDecks!.map((d) => d.id), ["gd-first0001", "gd-second001", "gd-third0001"]);
  p = applyRenameGrammarDeck(p, "gd-first0001", "  Leçon 1  ", T0 + 3).p;
  assert.equal(applyRenameGrammarDeck(p, "gd-first0001", " ", T0 + 3).result.ok, false);
  assert.equal(p.grammarDecks![0].name, "Leçon 1");
  p = applyReorderGrammarDeck(p, "gd-third0001", -1, T0 + 4);
  assert.deepEqual(p.grammarDecks!.map((d) => d.id), ["gd-first0001", "gd-third0001", "gd-second001"]);
  assert.equal(applyReorderGrammarDeck(p, "gd-first0001", -1, T0 + 5), p, "the first set cannot move up");

  p = applyAddPointToGrammarDeck(p, "gd-first0001", "subjonctif", T0 + 6).p;
  p = applyAddPointToGrammarDeck(p, "gd-first0001", "present", T0 + 7).p;
  p = applyAddPointToGrammarDeck(p, "gd-first0001", "passe-compose", T0 + 8).p;
  assert.equal(applyAddPointToGrammarDeck(p, "gd-first0001", "ug-notthere1", T0).result.ok, false, "unknown custom point");
  p = applyReorderPointInGrammarDeck(p, "gd-first0001", "passe-compose", -1, T0 + 9);
  assert.deepEqual(p.grammarDecks![0].points, ["subjonctif", "passe-compose", "present"]);
  p = applySetGrammarDeckNote(p, "gd-first0001", "present", "复习 être / avoir", T0 + 10);
  assert.equal(p.grammarDecks![0].note?.present, "复习 être / avoir");
  p = applySetGrammarDeckNote(p, "gd-first0001", "present", "", T0 + 11);
  assert.equal(p.grammarDecks![0].note, undefined);
  assert.equal(p.grammarDecks![0].notesAt?.present, T0 + 11, "clearing is dated so it syncs");
  p = applyRemovePointFromGrammarDeck(p, "gd-first0001", "subjonctif", T0 + 12);
  assert.deepEqual(p.grammarDecks![0].points, ["passe-compose", "present"]);
  // re-added after removal: the add is later than the removal
  p = applyAddPointToGrammarDeck(p, "gd-first0001", "subjonctif", T0 + 13).p;
  const d = p.grammarDecks![0];
  assert.ok(d.addedAt!.subjonctif > d.removedAt!.subjonctif);
  assert.deepEqual(sanitizeProgress(JSON.parse(JSON.stringify(p)), "t").grammarDecks, p.grammarDecks);
});

test("deleting a set: orphan custom points are found, and dropped only when asked", () => {
  const { p: base, id } = withPoint();
  let p = applyCreateGrammarDeck(base, "A", { now: T0, id: "gd-aaaa0001" }).p;
  p = applyCreateGrammarDeck(p, "B", { now: T0, id: "gd-bbbb0001" }).p;
  const other = "ug-other0001";
  p = applyCreateCustomGrammar(p, { title: "另一个" }, { now: T0, id: other }).p;
  p = applyAddPointToGrammarDeck(p, "gd-aaaa0001", id, T0 + 1).p;
  p = applyAddPointToGrammarDeck(p, "gd-aaaa0001", other, T0 + 1).p;
  p = applyAddPointToGrammarDeck(p, "gd-aaaa0001", "present", T0 + 1).p;
  p = applyAddPointToGrammarDeck(p, "gd-bbbb0001", other, T0 + 1).p;
  assert.deepEqual(orphanCustomGrammarPoints(p, "gd-aaaa0001"), [id]);
  const keep = applyDeleteGrammarDeck(p, "gd-aaaa0001", false, T0 + 2);
  assert.ok(keep.customGrammar?.[id]);
  assert.ok(keep.tombstones?.["gramDeck:gd-aaaa0001"]);
  const drop = applyDeleteGrammarDeck(p, "gd-aaaa0001", true, T0 + 2);
  assert.equal(drop.customGrammar?.[id], undefined);
  assert.ok(drop.customGrammar?.[other], "a point also in another set stays");
  assert.ok(drop.tombstones?.[`gramCustom:${id}`]);
});

test("duplicate check: built-in points are found by French name or title, built-in first", () => {
  const all = [...META.points, { id: "ug-mysubj001", title: "虚拟式（我的笔记）", fr: "Le subjonctif présent" }];
  const hits = findSimilarGrammarPoints({ title: "虚拟式现在时", fr: "Le subjonctif présent" }, all);
  assert.deepEqual(
    hits.slice(0, 2).map((h) => [h.id, h.builtin, h.score]),
    [
      ["subjonctif", true, 1],
      ["ug-mysubj001", false, 1],
    ],
    "same French name: both score 1, the built-in point first",
  );
  const byFr = findSimilarGrammarPoints({ fr: "subjonctif" }, META.points);
  assert.ok(byFr.some((h) => h.id === "subjonctif"));
  assert.ok(byFr.slice(0, 3).every((h) => h.id.startsWith("subj")), "only subjonctif points rank first");
  const byTitle = findSimilarGrammarPoints({ title: "否定句" }, META.points);
  assert.equal(byTitle[0].id, "negation");
  assert.deepEqual(findSimilarGrammarPoints({ title: "完全无关的东西", fr: "zzzz" }, META.points), []);
});

test("store actions: create / delete and overlay append through the store", () => {
  store.useDataset("grammar-custom-store");
  const id = value(createCustomGrammarPoint({ title: "store point", drills: [drill("Il [vient].")] }));
  assert.ok(store.get().progress.customGrammar?.[id]);
  const deck = value(createGrammarDeck("store deck"));
  assert.ok(store.get().progress.grammarDecks?.some((d) => d.id === deck));
  const r = value(appendToGrammarOverlay("present", { notes: ["store note"] }));
  assert.equal(r.added, 1);
  assert.equal(value(appendToGrammarOverlay("present", { notes: ["store note"] })).added, 0);
  deleteCustomGrammarPoint(id);
  assert.equal(store.get().progress.customGrammar?.[id], undefined);
  assert.ok(store.get().progress.tombstones?.[`gramCustom:${id}`]);
});

test("sanitize & update: strips marks from title, cleans out-of-range tags, deduplicates traps before remapping, and clears optional fields", () => {
  let p = emptyProgress("ds");
  const r = applyCreateCustomGrammar(
    p,
    {
      title: "虚拟式 {v:subjonctif}",
      motto: "旧口诀",
      note: "旧笔记",
      decide: ["第一步"],
      rules: [{ h: "规则一", text: "说明", ex: [] }],
      traps: ["陷阱A", "陷阱B"],
      tables: [{ title: "表", headers: ["a"], rows: [["b"]], tag: "t9" }],
      pitfalls: [{ wrong: "a", right: "b", why: "w", tag: "r5" }],
      drills: [drill("Il [faut] partir.", "t1")],
    },
    { now: T0, id: "ug-clean001" },
  );
  p = { ...r.p, gramTags: { "ug-clean001|t1": { n: 4, w: 2 }, "ug-clean001|t8": { n: 1, w: 1 } } };
  const created = p.customGrammar!["ug-clean001"];
  assert.equal(created.title, "虚拟式 subjonctif", "marks stripped from plain title");
  assert.equal(created.tables?.[0].tag, undefined, "out-of-range table tag dropped");
  assert.equal(created.pitfalls?.[0].tag, undefined, "out-of-range pitfall tag dropped");

  // Update with duplicate traps ["同形陷阱", "同形陷阱", "陷阱B"] and explicit clears of motto/note/decide/tables/pitfalls
  const u = applyUpdateCustomGrammar(
    p,
    "ug-clean001",
    {
      traps: ["同形陷阱", "同形陷阱", "陷阱B"],
      motto: "",
      note: "",
      decide: [],
      tables: [],
      pitfalls: [],
    },
    { now: T0 + 10 },
  );
  const after = u.p.customGrammar!["ug-clean001"];
  assert.deepEqual(after.traps, ["同形陷阱", "陷阱B"]);
  assert.equal(after.drills[0].g, "t1", "陷阱B moved to deduplicated index 1, not pre-dedupe index 2");
  assert.deepEqual(u.p.gramTags, { "ug-clean001|t1": { n: 4, w: 2 } }, "out-of-bounds t8 dropped, t1 preserved");
  assert.equal(after.motto, undefined);
  assert.equal(after.note, undefined);
  assert.equal(after.decide, undefined);
  assert.equal(after.tables, undefined);
  assert.equal(after.pitfalls, undefined);
});
