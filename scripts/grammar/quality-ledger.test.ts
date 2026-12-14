import test from "node:test";
import assert from "node:assert/strict";
import { atlasQuestion } from "./questions.ts";
import { inspect } from "./variants.ts";
import { checkBudget, leaks, relaxations } from "./declarations.ts";
import { compareHistory, reconcile, snapshot, verify } from "./quality-ledger.ts";

const make = (h: string) =>
  atlasQuestion("test", {
    id: "test:a",
    k: "t",
    s: "Avant que tu partes.",
    b: [13, 19],
    a: ["partes"],
    g: "rule",
    h,
    y: "",
    z: "",
  });
const old = inspect(make("partir")).hits;
const current = inspect(make("partir！")).hits;
const frozen = old.map((h) => ({ ...h, group: h.rule }));
const decisions = old.map((h) => ({
  ...h,
  conclusion: "invalid-candidate" as const,
  reason: "测试用裁决，省略赘词的限制需要结合完整题面核查。",
  reference: "run_3e3b25-R18",
}));

test("registration is exact and changing just a hint invalidates both kinds of decision", () => {
  assert.equal(old.length, 1);
  reconcile(old, frozen, []);
  reconcile(old, [], decisions);
  assert.throws(() => reconcile(current, frozen, []));
  assert.throws(() => reconcile(current, [], decisions));
  assert.throws(() => reconcile([], frozen, []));
  assert.throws(() => reconcile(old, frozen, decisions));
  assert.throws(() => reconcile(old, [...frozen, ...frozen], []));
  assert.throws(() =>
    reconcile(
      old,
      [],
      decisions.map((d) => ({ ...d, reason: "正确" })),
    ),
  );
  assert.throws(() =>
    reconcile(
      old,
      [],
      decisions.map((d) => ({ ...d, reason: "该答案被题面指令排除，不是本题合适的正确选项。" })),
    ),
  );
});
test("initial introduction is explicit, no resurrection or substitution on later branches", () => {
  compareHistory(undefined, frozen);
  compareHistory(frozen, []);
  assert.throws(() => compareHistory([], frozen));
  assert.throws(() =>
    compareHistory(
      frozen,
      current.map((h) => ({ ...h, group: h.rule })),
    ),
  );
});
test("form practice can explicitly name a tense, discrimination cannot", () => {
  const q = make("用虚拟式，选 parte 或 partes");
  const policy = { point: q.point, tags: ["rule"], tense: [], choices: [] };
  assert.deepEqual(leaks(q, policy), ["tense", "choices"]);
  assert.deepEqual(leaks(make("用虚拟式"), { ...policy, tense: ["rule"] }), []);
  assert.throws(() => leaks(q, { ...policy, tags: [] }));
});
test("changes in exercise count or proportion must be visible", () => {
  const b = {
    file: "x",
    point: "p",
    min: 1,
    max: 2,
    minCorrect: 0,
    maxCorrect: 0.5,
    reason: "原句正确题不超过本批改错题的一半。",
  };
  assert.throws(() => checkBudget(b, [{ k: "f", r: [] }]));
  assert.throws(() => checkBudget(b, [{}, {}, {}]));
  assert.throws(() => relaxations([b], [{ ...b, max: 3 }]));
  assert.equal(relaxations([b], [{ ...b, max: 3, reason: "增加一题用于辨析原句正确的情况。" }]).length, 1);
});
test("all three banks match the current review register without git or a language service", () => {
  const report = snapshot();
  verify(report);
  assert.ok(report.analyzed / report.eligible >= 0.37, "morphology/variant coverage regressed");
});
