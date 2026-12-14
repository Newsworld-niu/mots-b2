import { test } from "node:test";
import assert from "node:assert/strict";
import { gradeWritten, slotContextsFor, type WrittenDrill } from "./grammar-scoring";
import { DISCOURSE_EXERCISES } from "./grammar-discourse";

const common = { s: "Il écoute.", h: "écouter", z: "", y: "" };
const type = { ...common, b: [3, 9], k: "t", a: ["écoute"] } satisfies WrittenDrill;
const fix = { ...common, b: [3, 9], k: "f", r: ["entend"] } satisfies WrittenDrill;
const cases: [WrittenDrill, string, string, string][] = [
  [type, "ecoute", "accent", "answer"],
  [type, " écoute ", "right", "answer"],
  [type, "écoutent", "wrong", "answer"],
  [fix, "ÉCOUTE", "wrong", "unchanged"],
  [fix, "entend", "right", "answer"],
  [{ ...fix, r: [] }, "écoute", "right", "unchanged"],
  [{ ...fix, r: [] }, "entend", "wrong", "unnecessary"],
  [{ ...common, k: "x", a: ["Il écoute."], q: "écouter" }, "Il écoute", "right", "answer"],
];
test("written answers distinguish the two early exits from normal grading", () => {
  for (const [drill, input, result, branch] of cases) assert.deepEqual(gradeWritten(drill, input), { result, branch });
});

test("adjacent slots take a trimmed answer or fall back to the canonical answer", () => {
  const slots = ["je", "aime"].map((word) => ({ ...DISCOURSE_EXERCISES[0].slots[0], id: word, answer: [word] }));
  const parts = ["", "{{0}}", "{{1}}", "."];
  assert.deepEqual(slotContextsFor(parts, slots, { je: " j' ", aime: " " }), {
    je: { before: "", after: "aime" },
    aime: { before: "j'", after: "." },
  });
  const split = "{{0}}{{1}}.".split(/(\{\{\d+\}\})/g);
  assert.deepEqual(slotContextsFor(split, slots, { je: " j' ", aime: " " }), {
    je: { before: "", after: "aime" },
    aime: { before: "j'", after: "." },
  });
});
