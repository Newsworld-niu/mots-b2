import test from "node:test";
import assert from "node:assert/strict";
import { sameTokenMultiset } from "../../src/lib/grammar.ts";
import { questions, keyOf, atlasQuestion } from "./questions.ts";
import { checkSamples, samples } from "./samples.ts";

const bank = questions();
test("reviewed answers and counterexamples, including legal order alternatives", () => {
  checkSamples(bank);
  const migrated = samples.filter((s) => s.migration);
  assert.ok(migrated.length >= 45);
  assert.ok(migrated.reduce((n, s) => n + s.right.length, 0) >= 96);
  assert.ok(migrated.reduce((n, s) => n + s.wrong.length, 0) >= 48);
});

test("a missing alternative, over-acceptance and untraceable samples fail", () => {
  const s = samples.find((x) => x.id === "subj-indicatif:11yxpyt")!;
  const q = bank.find((x) => x.id === s.id)!;
  for (const a of [["fasse"], ["fasse", "ne fasse", "fera"]]) {
    const start = s.stem.indexOf("fasse");
    const mutated = atlasQuestion(q.point, {
      id: q.id,
      k: "t",
      s: s.stem,
      b: [start, start + 5],
      a,
      h: "faire",
      z: "",
      y: "",
    });
    assert.throws(() => checkSamples([mutated], [s]), /ne fasse|fera/);
  }
  assert.throws(() => checkSamples([], [s]));
  assert.throws(() => checkSamples([q], [{ ...s, source: "migration" }]));
  assert.throws(() => checkSamples([q], [s, s]));
  for (const source of ["run_missing-R100", "conj:attendre/imp/5", "conj:attendre/imp/9", "conj:no-such-verb/pres/2"]) {
    assert.throws(() => checkSamples([q], [{ ...s, source }]), source);
  }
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
