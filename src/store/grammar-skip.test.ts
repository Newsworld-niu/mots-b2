import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { drillId, drillKeys, legacyDrillId } from "../lib/drill-id.ts";
import type { Drill, GrammarData, TypeDrill } from "../lib/grammar.ts";
import { mergeBackups } from "../sync/merge.ts";
import { dueExpr, exprMapOf } from "./expr.ts";
import { countMatchingDrills, pickDrills } from "./grammar.ts";
import { applyAppendToGrammarOverlay, applyCreateCustomGrammar, applyUpdateCustomGrammar, applyUpdateOverlayItem, withUserGrammar } from "./grammar-custom.ts";
import { Rating, review } from "./srs.ts";
import { emptyProgress, sanitizeProgress, type Progress } from "./store.ts";

const point = "ug-test1234";
const letter = "lettre-l-expression-de-mes-salutations-distinguees";
const now = 1750000000000;
const own: TypeDrill = { k: "t", s: "Tu viens ?", b: [3, 8], a: ["viens"], h: "", z: "", y: "" };
const extra: TypeDrill = { ...own, s: "Tu viens aussi ?" };
const custom = applyCreateCustomGrammar(emptyProgress("test"), { title: "问句", drills: [own] }, { id: point, now }).p;
const overlay = applyAppendToGrammarOverlay(custom, "present", { drills: [extra] }, now).p;
const old = legacyDrillId(point, own);
const key = drillId(point, own);
const overlayOld = legacyDrillId("present", extra);
const overlayKey = drillId("present", extra);
const skip = ["art-gender:8mtt1e", "adj-agree:imzf1u", old, overlayOld, "unknown:deadbeef"];
const clean = (p: Progress) => sanitizeProgress(JSON.parse(JSON.stringify(p)), "test");

test("old v2 skips migrate without an atlas, preserving unknown ids, both generations and every FSRS field", () => {
  assert.equal(old, "ug-test1234:hdqd01");
  assert.equal(key, "ug-test1234:3rlcfciu4oyt");
  const original = {
    ...overlay, gramSkip: skip, gram: { present: review(undefined, Rating.Good, now) },
    gramTags: { "present|r0": { n: 9, w: 3 } }, expr: { [letter]: review(undefined, Rating.Hard, now) },
  };
  const migrated = clean(original);
  assert.deepEqual(migrated.gramSkip, [...skip, key, overlayKey]);
  assert.deepEqual(migrated.gram, original.gram);
  assert.deepEqual(migrated.gramTags, original.gramTags);
  assert.deepEqual(migrated.expr, original.expr);
  assert.deepEqual(clean(migrated), migrated);
  assert.equal(exprMapOf(migrated).get(letter)?.fr, "l'expression de ma considération distinguée");
  assert.deepEqual(dueExpr(migrated, original.expr[letter].due), [letter]);

  const atlas: GrammarData = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8"));
  const present = atlas.points.find((p) => p.id === "present")!;
  present.drillAliases = { [present.drills[0].id!]: ["prior:abc"] };
  const data = withUserGrammar(atlas, migrated);
  assert.deepEqual(data.points.find((p) => p.id === "present")!.drillAliases, present.drillAliases);
  for (const [i, id] of ["art-gender", "adj-agree", point, "present"].entries()) {
    const p = data.points.find((p) => p.id === id)!;
    const target = p.drills.find((d) => d.id === skip[i] || legacyDrillId(id, d) === skip[i]);
    assert.ok(target, skip[i]);
    const filter = { includeDetail: true };
    for (const source of [original, migrated]) {
      assert.equal(countMatchingDrills(p, source, [], filter), p.drills.length - 1);
      const drawn = pickDrills(p, source, p.drills.length, 1, [], filter);
      assert.equal(drawn.length, p.drills.length - 1);
      assert.ok(!drawn.includes(target));
    }
    if (i < 2) {
      const { legacy, content } = drillKeys(id, target);
      assert.notEqual(legacy, target.id);
      for (const k of [legacy, content]) assert.equal(countMatchingDrills({ ...p, drills: [target] }, { gramSkip: [k] }, [], filter), 0);
      const cached = { ...target };
      delete cached.id;
      cached.s = cached.s.replace(/ ([!:])/, "$1");
      assert.equal(countMatchingDrills({ ...p, drills: [cached] }, original, [], filter), 0);
    }
  }
});

test("custom and overlay ids cannot be supplied by an import", () => {
  const forged = structuredClone(overlay);
  forged.customGrammar![point].drills[0].id = "present:injected";
  forged.grammarOverlays!.present.drills![0].drill.id = "present:injected";
  const p = clean(forged);
  assert.equal(p.customGrammar![point].drills[0].id, undefined);
  assert.equal(p.grammarOverlays!.present.drills![0].drill.id, undefined);
});

test("editing legacy-only skips resolves the old sentence before pruning; punctuation survives but a word edit releases", () => {
  const before = { ...overlay, gramSkip: [old, overlayOld] };
  const revised = { ...own, s: "Tu viens?" };
  const edit = (p: Progress, d: Drill) => applyUpdateCustomGrammar(p, point, { drills: [d] }, { now: now + 10 }).p;
  const after = edit(before, revised);
  assert.ok(after.gramSkip?.includes(old));
  assert.ok(after.gramSkip?.includes(key));
  assert.ok(after.gramSkip?.includes(overlayOld));
  const changed = edit(after, { ...revised, s: "Tu viens demain ?" });
  assert.ok(!changed.gramSkip?.some((id) => id.startsWith(point + ":")));
  const sub = overlay.grammarOverlays!.present.drills![0].id;
  const edited = applyUpdateOverlayItem(before, "present", sub, { drill: { ...extra, s: "Tu viens aussi?" } }, now + 10);
  assert.ok(edited.result.ok);
  assert.ok(edited.p.gramSkip?.includes(overlayKey));
});

test("deduplicate before capping, evict redundant legacy keys before unique skips", () => {
  const others = Array.from({ length: 4999 }, (_, i) => "other:" + i.toString(36));
  const result = clean({ ...custom, gramSkip: [old, old, ...others, key] });
  assert.deepEqual(result.gramSkip, [...others, key]);
  assert.deepEqual(clean(result), result);
  assert.equal(clean({ ...custom, gramSkip: [...others, "aa:x", "aa:y"] }).gramSkip?.length, 5000);
});

function merge(a: Progress, b: Progress): Progress {
  const backup = (progress: Progress) => JSON.stringify({ app: "word-atlas", version: 2, progress });
  const result = mergeBackups(backup(a), backup(b));
  assert.ok(result.ok);
  return JSON.parse(result.json).progress;
}

test("old union + legacy pruning and new merge reach a fixed point in both directions, even when content and skips arrive separately", () => {
  const legacy = { ...custom, gramSkip: [old] };
  const other = { ...emptyProgress("test"), gramSkip: ["unknown:foo"] };
  const oldMerge = (a: Progress, b: Progress) => {
    const allowed = new Set(a.customGrammar![point].drills.map((d) => legacyDrillId(point, d)));
    const union = new Set([...(a.gramSkip ?? []), ...(b.gramSkip ?? [])]);
    return { ...a, gramSkip: [...union].filter((k) => !k.startsWith(point + ":") || allowed.has(k)) };
  };
  for (const [a, b] of [[legacy, other], [other, legacy], [custom, { ...other, gramSkip: [old] }]]) {
    const first = merge(a, b);
    assert.deepEqual(first.gramSkip, merge(b, a).gramSkip);
    assert.ok(first.gramSkip?.includes(old) && first.gramSkip.includes(key));
    assert.deepEqual(merge(first, first), first);
    const old1 = oldMerge(legacy, first);
    assert.ok(old1.gramSkip.includes(old) && !old1.gramSkip.includes(key));
    const second = merge(first, old1);
    assert.deepEqual(merge(old1, first), first);
    assert.deepEqual(second, first);
    const old2 = oldMerge(old1, second);
    assert.deepEqual(old2, old1);
    assert.deepEqual(merge(second, old2), second);
  }
});
