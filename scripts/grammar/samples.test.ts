import test from "node:test";
import assert from "node:assert/strict";
import { sameTokenMultiset } from "../../src/lib/grammar.ts";
import { questions, keyOf } from "./questions.ts";
import { checkSamples, samples } from "./samples.ts";

const bank = questions();
test("reviewed answers and counterexamples, including legal order alternatives", () => {
  checkSamples(bank);
  assert.ok(samples.filter(s => s.migration).reduce((n, s) => n + s.right.length, 0) >= 96);
});

test("a missing alternative, over-acceptance and untraceable samples fail", () => {
  const s = samples[0];
  const q = bank.find(x => x.id === s.id)!;
  for (const input of [s.right[1], s.wrong[0]]) {
    const grade = (x: typeof input) => x === input ? (q.grade(x) === "wrong" ? "right" : "wrong") : q.grade(x);
    assert.throws(() => checkSamples([{ ...q, grade }], [s]));
  }
  assert.throws(() => checkSamples([], [s]));
  assert.throws(() => checkSamples([q], [{ ...s, source: "migration" }]));
  assert.throws(() => checkSamples([q], [s, s]));
});

test("every published order is reachable with the supplied tokens and all answers normalize to nonempty values", () => {
  for (const q of bank) {
    for (const answer of q.answers) assert.ok(keyOf(answer), q.id);
    if (q.kind !== "o") continue;
    const [canonical, ...alts] = q.answers;
    assert.ok(Array.isArray(canonical) && canonical.length > 1, q.id);
    for (const alt of alts) {
      assert.ok(Array.isArray(alt), q.id);
      assert.equal(alt.length, canonical.length, q.id);
      assert.ok(sameTokenMultiset(alt, canonical), q.id);
      assert.notEqual(keyOf(alt), keyOf(canonical), q.id);
    }
  }
});
