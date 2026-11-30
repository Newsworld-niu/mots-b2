import assert from "node:assert/strict";
import { test } from "node:test";

import { checkExpr, EXPRESSIONS } from "../lib/expressions.ts";
import {
  allExpressions,
  answerExpr,
  applyCreateCustomExpr,
  applyDeleteCustomExpr,
  applyUpdateCustomExpr,
  createCustomExpr,
  deleteCustomExpr,
  dueExpr,
  EXPR_DUE_MAX,
  EXPR_NEW,
  exprCounts,
  exprGrade,
  exprMapOf,
  exprRound,
  findSimilarExpr,
  freshExpr,
  updateCustomExpr,
  validateCustomExprDraft,
} from "./expr.ts";
import { Rating, review } from "./srs.ts";
import { emptyProgress, sanitizeProgress, store } from "./store.ts";

const DAY = 86400000;

test("sanitize keeps valid expression cards only", () => {
  const card = review(undefined, Rating.Good, Date.now());
  const p = sanitizeProgress({ ...emptyProgress("t"), expr: { "conn-cependant": card, "../x": card, "conn-bad": { due: "no" }, "zzz-a": card } }, "t");
  assert.deepEqual(Object.keys(p.expr ?? {}), ["conn-cependant"]);
  assert.equal(sanitizeProgress({ ...emptyProgress("t"), expr: "nope" }, "t").expr, undefined);
  assert.equal(sanitizeProgress({ ...emptyProgress("t"), expr: {} }, "t").expr, undefined);
});

test("a round: due cards most overdue first, then new ones in teaching order", () => {
  const now = Date.now();
  const p = emptyProgress("t");
  const [a, b, c] = EXPRESSIONS;
  p.expr = {
    [a.id]: { ...review(undefined, Rating.Good, now - 10 * DAY), due: now - DAY },
    [b.id]: { ...review(undefined, Rating.Good, now - 10 * DAY), due: now - 5 * DAY },
    [c.id]: { ...review(undefined, Rating.Good, now), due: now + DAY },
    "conn-gone": { ...review(undefined, Rating.Good, now - 10 * DAY), due: now - DAY },
  };
  assert.deepEqual(dueExpr(p, now), [b.id, a.id]);
  const fresh = freshExpr(p, EXPR_NEW);
  assert.equal(fresh.length, EXPR_NEW);
  assert.ok(!fresh.includes(a.id) && !fresh.includes(c.id));
  assert.deepEqual(exprRound(p, null, now), [b.id, a.id, ...fresh]);
  assert.deepEqual(exprCounts(p), { total: EXPRESSIONS.length, started: 3 });
  // a group filter applies to both
  const lettre = exprRound(p, "lettre", now);
  assert.ok(lettre.length === EXPR_NEW && lettre.every((id) => id.startsWith("lettre-")));
  assert.ok(EXPR_DUE_MAX >= EXPR_NEW);
});

test("grades: wrong → Again; accent, near miss, hint or slow → Hard; quick → Easy", () => {
  assert.equal(exprGrade("wrong", false, 1000), Rating.Again);
  assert.equal(exprGrade("accent", false, 1000), Rating.Hard);
  assert.equal(exprGrade("synonym", false, 1000), Rating.Hard);
  assert.equal(exprGrade("exact", true, 1000), Rating.Hard);
  assert.equal(exprGrade("exact", false, 30000), Rating.Hard);
  assert.equal(exprGrade("exact", false, 8000), Rating.Good);
  assert.equal(exprGrade("exact", false, 2000), Rating.Easy);
});

test("answering schedules the card; unknown ids are ignored", () => {
  // the store saves through window timers
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const id = EXPRESSIONS[0].id;
  const now = Date.now();
  answerExpr(id, Rating.Good, now);
  answerExpr("conn-not-a-card", Rating.Good, now);
  const expr = store.get().progress.expr ?? {};
  assert.ok(expr[id] && expr[id].due > now);
  assert.equal(expr["conn-not-a-card"], undefined);
});

const T0 = 1_750_000_000_000;
const draft = {
  group: "conn" as const,
  fn: "让步 · 连词",
  fr: "quand bien même",
  zh: "即使",
  ex: "[Quand bien même] il pleuvrait, nous sortirions.",
  exZh: "即使下雨，我们也会出门。",
  note: "+ 条件式",
};
const ok = <T,>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

test("custom expression: create checks the [gap], id carries the group, built-in data untouched", () => {
  const before = EXPRESSIONS.length;
  const { p, result } = applyCreateCustomExpr(emptyProgress("t"), draft, { now: T0, id: "conn-u-quandbien1" });
  assert.equal(ok(result), "conn-u-quandbien1");
  assert.equal(p.customExpr?.["conn-u-quandbien1"]?.fr, "quand bien même");
  assert.equal(EXPRESSIONS.length, before, "EXPRESSIONS is never changed");
  assert.equal(allExpressions(p).length, before + 1);
  assert.equal(exprMapOf(p).get("conn-u-quandbien1")?.custom, true);
  assert.match(validateCustomExprDraft({ ...draft, ex: "Quand bien même il pleuvrait." }) ?? "", /\[ \]/);
  assert.match(validateCustomExprDraft({ ...draft, ex: "[Quand] bien [même] il pleuvrait." }) ?? "", /一处/);
  assert.match(validateCustomExprDraft({ ...draft, ex: "[ ] il pleuvrait." }) ?? "", /答案/);
  assert.equal(applyCreateCustomExpr(emptyProgress("t"), { ...draft, zh: "" }).result.ok, false);
  // survives a reload; a key that is not the item's id, or a prefix that is not its group, does not
  const back = sanitizeProgress(JSON.parse(JSON.stringify(p)), "t");
  assert.deepEqual(back.customExpr, p.customExpr);
  const bad = sanitizeProgress(
    { ...emptyProgress("t"), customExpr: { "conn-u-other0001": p.customExpr!["conn-u-quandbien1"], "arg-u-wronggrp1": { ...p.customExpr!["conn-u-quandbien1"], id: "arg-u-wronggrp1" } } },
    "t",
  );
  assert.equal(bad.customExpr, undefined);
});

test("custom expressions join the rounds: new ones first, due ones by date, counts include them, the check sees them", () => {
  const now = T0 + 86400000;
  let p = applyCreateCustomExpr(emptyProgress("t"), draft, { now: T0, id: "conn-u-quandbien1" }).p;
  p = applyCreateCustomExpr(p, { ...draft, fr: "en dépit de", ex: "[En dépit de] la pluie, nous sortons.", fn: "让步 · 介词" }, { now: T0 + 1, id: "conn-u-endepit001" }).p;
  const fresh = freshExpr(p, 3);
  assert.deepEqual(fresh.slice(0, 2), ["conn-u-quandbien1", "conn-u-endepit001"]);
  assert.equal(fresh[2], EXPRESSIONS[0].id);
  p = { ...p, expr: { "conn-u-endepit001": { ...review(undefined, Rating.Good, T0), due: now - 1 }, [EXPRESSIONS[0].id]: { ...review(undefined, Rating.Good, T0), due: now - DAY } } };
  assert.deepEqual(dueExpr(p, now), [EXPRESSIONS[0].id, "conn-u-endepit001"]);
  assert.deepEqual(exprRound(p, "conn", now, 1), [EXPRESSIONS[0].id, "conn-u-endepit001", "conn-u-quandbien1"]);
  assert.deepEqual(exprCounts(p), { total: EXPRESSIONS.length + 2, started: 2 });
  assert.equal(exprCounts(p, "lettre").total, EXPRESSIONS.filter((e) => e.group === "lettre").length);
  const e = exprMapOf(p).get("conn-u-quandbien1")!;
  assert.equal(checkExpr("quand bien meme", e, allExpressions(p)).verdict, "accent");
  assert.equal(checkExpr("Quand bien même", e).verdict, "exact");
  assert.deepEqual(findSimilarExpr("Quand bien même", p).map((x) => x.id), ["conn-u-quandbien1"]);
  assert.deepEqual(findSimilarExpr("en dépit", p).map((x) => x.id).includes("conn-u-endepit001"), true);
});

test("changing the group moves the card's review history to the new id and tombstones the old one", () => {
  const card = review(undefined, Rating.Good, T0);
  let p = applyCreateCustomExpr(emptyProgress("t"), draft, { now: T0, id: "conn-u-quandbien1" }).p;
  p = { ...p, expr: { "conn-u-quandbien1": card } };
  const same = applyUpdateCustomExpr(p, "conn-u-quandbien1", { zh: "即便" }, { now: T0 + 1 });
  assert.equal(ok(same.result), "conn-u-quandbien1");
  assert.equal(same.p.customExpr?.["conn-u-quandbien1"]?.zh, "即便");
  const moved = applyUpdateCustomExpr(p, "conn-u-quandbien1", { group: "arg" }, { now: T0 + 2 });
  const newId = ok(moved.result);
  assert.equal(newId, "arg-u-quandbien1");
  assert.equal(moved.p.customExpr?.["conn-u-quandbien1"], undefined);
  assert.equal(moved.p.customExpr?.[newId]?.group, "arg");
  assert.deepEqual(moved.p.expr, { [newId]: card });
  assert.ok((moved.p.tombstones?.["exprCustom:conn-u-quandbien1"] ?? 0) > T0);
  // deleting: card and item go, tombstoned
  const gone = applyDeleteCustomExpr(moved.p, newId, T0 + 3);
  assert.equal(gone.customExpr, undefined);
  assert.equal(gone.expr, undefined);
  assert.ok(gone.tombstones?.[`exprCustom:${newId}`]);
});

test("store: an answer to a custom expression deleted meanwhile is not written back", () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  store.useDataset("expr-custom-store");
  const id = ok(createCustomExpr(draft));
  assert.match(id, /^conn-u-[a-z0-9]{4,24}$/);
  answerExpr(id, Rating.Good);
  assert.ok(store.get().progress.expr?.[id]);
  const renamed = ok(updateCustomExpr(id, { group: "reform" }));
  assert.ok(store.get().progress.expr?.[renamed] && !store.get().progress.expr?.[id]);
  deleteCustomExpr(renamed);
  answerExpr(renamed, Rating.Good);
  assert.equal(store.get().progress.expr?.[renamed], undefined, "no resurrection by a late answer");
  assert.equal(store.get().progress.customExpr?.[renamed], undefined);
});
