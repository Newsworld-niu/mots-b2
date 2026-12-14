import { checkSource } from "./samples.ts";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import { atlasPath, readJson, root } from "./check-base.ts";
import type { GrammarData } from "../../src/lib/grammar.ts";
import { type Question } from "./questions.ts";

export interface HintPolicy {
  point: string;
  tags: string[];
  tense: string[];
  choices: string[];
}
export interface Budget {
  file: string;
  point: string;
  min: number;
  max: number;
  minCorrect: number;
  maxCorrect: number;
  reason: string;
}
export const hints = readJson<HintPolicy[]>("data/grammar/checks/hints.json");
export const budgets = readJson<Budget[]>("data/grammar/checks/budgets.json");
const policies = new Map(hints.map((h) => [h.point, h]));
export function validateHints(data = readJson<GrammarData>(atlasPath)) {
  assert.equal(policies.size, hints.length);
  assert.equal(data.points.length, hints.length);
  for (const p of data.points) {
    const policy = policies.get(p.id);
    assert.ok(policy, p.id);
    const tags = new Set([
      ...p.rules.map((r, i) => r.id ?? "r" + i),
      ...(p.pitfalls ?? []).map((r, i) => r.id ?? "t" + i),
      ...p.drills.map((d) => d.g),
    ]);
    assert.deepEqual(policy.tags, [...tags].sort(), "declare hint policy for " + p.id);
    for (const list of [policy.tense, policy.choices]) {
      assert.equal(new Set(list).size, list.length);
      for (const tag of list) assert.ok(tags.has(tag), p.id + "#" + tag);
    }
  }
}

export function leaks(q: Question, policy = policies.get(q.point)) {
  if (q.source !== "atlas" || !q.hint) return [];
  assert.ok(policy && q.tag && policy.tags.includes(q.tag), "undeclared hint policy: " + q.id);
  const issues: string[] = [];
  if (
    !policy.tense.includes(q.tag) &&
    /虚拟式?|直陈式?|条件式|先将来|简单将来|将来时|复合过去|未完成过去|未完成时|愈过去|简单过去|现在时|过去时|\b(?:subjonctif|indicatif|conditionnel|imparfait|futur|passé composé)\b/iu.test(
      q.hint,
    )
  )
    issues.push("tense");
  if (
    !policy.choices.includes(q.tag) &&
    /\p{Script=Latin}[」”）)]?\s*(?:或(?:者)?|还是|\/|、|\bou\b)\s*[「“（(]?\p{Script=Latin}/iu.test(q.hint)
  )
    issues.push("choices");
  return issues;
}

export function checkBudget(b: Budget, drills: { k?: string; r?: string[] }[]) {
  const key = b.file + "/" + b.point;
  assert.ok(b.reason.trim().length >= 12 && Number.isInteger(b.min) && Number.isInteger(b.max) && b.min >= 0, key);
  assert.ok(b.min <= drills.length && drills.length <= b.max, key + ": " + drills.length);
  assert.ok(0 <= b.minCorrect && b.minCorrect <= b.maxCorrect && b.maxCorrect <= 1, key);
  const fix = drills.filter((d) => d.k === "f");
  if (fix.length) {
    const ratio = fix.filter((d) => d.r?.length === 0).length / fix.length;
    assert.ok(b.minCorrect <= ratio && ratio <= b.maxCorrect, key + ": r=[] ratio " + ratio);
  }
}

const budgetKey = (b: Budget) => b.file + "/" + b.point;
export function validateBudgets() {
  const byKey = new Map(budgets.map((b) => [budgetKey(b), b]));
  assert.equal(byKey.size, budgets.length);
  const dir = "data/grammar/new-drills";
  for (const file of readdirSync(resolve(root, dir)).filter((f) => f.endsWith(".json"))) {
    const { drills } = readJson<{ drills: Record<string, { k?: string; r?: string[] }[]> }>(dir + "/" + file);
    for (const [point, rows] of Object.entries(drills)) {
      const b = byKey.get(file + "/" + point);
      assert.ok(b, "missing budget: " + file + "/" + point);
      checkBudget(b, rows);
      byKey.delete(budgetKey(b));
    }
  }
  assert.deepEqual([...byKey.keys()], [], "stale budgets");
}

export function relaxations(previous: Budget[], current = budgets) {
  const notes: string[] = [];
  for (const old of previous) {
    const key = budgetKey(old);
    const b = current.find((x) => budgetKey(x) === key);
    if (!b) notes.push("removed " + key);
    else if (old.min > b.min || old.max < b.max || old.minCorrect > b.minCorrect || old.maxCorrect < b.maxCorrect) {
      notes.push(JSON.stringify({ old, b }));
      assert.notEqual(b.reason.trim(), old.reason.trim(), "explain relaxed budget: " + key);
    }
  }
  return notes;
}

interface ChoiceGuard {
  point: string;
  tag?: string;
  stem?: string;
  answer?: string;
  companion?: string;
  allOptions?: boolean;
  form: string;
  source: string;
}
const guards = readJson<ChoiceGuard[]>("data/grammar/checks/choice-guards.json");
export function checkChoices(bank: Question[]) {
  assert.ok(guards.length >= 19, "lost reviewed option guards");
  for (const g of guards) {
    checkSource(g.source);
    const pattern = new RegExp(g.form, "iu");
    for (const q of bank) {
      if (q.kind !== "c" || g.point !== q.point || (g.tag && q.tag !== g.tag)) continue;
      if (g.stem && !new RegExp(g.stem, "iu").test(q.stem)) continue;
      const answer = String(q.answers[0]);
      if (g.answer && !new RegExp(g.answer, "iu").test(answer)) continue;
      const forms = g.allOptions ? [answer, ...q.distractors] : q.distractors;
      if (g.companion && !forms.includes(g.companion)) continue;
      for (const form of forms) assert.doesNotMatch(form, pattern, q.id + " " + form);
    }
  }
}
