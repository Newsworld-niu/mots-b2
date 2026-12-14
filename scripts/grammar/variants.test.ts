import assert from "node:assert/strict";
import test from "node:test";
import { atlasQuestion } from "./questions.ts";
import { analyze, indicativeDistractors } from "./morphology.ts";
import { inspect, type Instruction } from "./variants.ts";

function make(before: string, answer: string, after = ".", options?: string[], hint = "") {
  const base = { s: before + answer + after, b: [before.length, before.length + answer.length] as [number,number], h: hint, z: "", y: "", id: "probe:1" };
  return atlasQuestion("probe", options ? { ...base, k: "c", o: [answer, ...options], e: Object.fromEntries(options.map(o => [o, "从句语境"])) } : { ...base, k: "t", a: [answer] });
}

test("syntax-2: indicative alternatives preserve the subject, including auxiliaries", () => {
  const probe = (s: string, ans: string, o: string[]) => {
    const at = s.indexOf(ans);
    return indicativeDistractors({ s, b: [at, at + ans.length], ans, o });
  };
  // The check must catch the forms that were once distractors here, and accept legal new drills.
  assert.deepEqual(
    probe("En Bretagne, même en juillet, il arrive qu'il fasse frais le soir.", "fasse", ["fasse", "fait", "fera", "faisait", "a fait", "faire", "font"]).bad,
    ["fait", "fera", "faisait", "a fait"],
  );
  assert.deepEqual(
    probe("Il arrive que les trains soient retardés.", "soient", ["soient", "sont", "seront", "étaient"]).bad,
    ["sont", "seront", "étaient"],
  );
  assert.deepEqual(
    probe("Il arrivait que les trains soient retardés.", "soient", ["soient", "ont été", "avaient été"]).bad,
    ["ont été", "avaient été"],
  );
  assert.deepEqual(
    probe("Il arrive qu'il fasse froid.", "fasse", ["fasse", "aura fait", "ont fait", "avaient fait", "avoir fait", "ait fait"]).bad,
    ["aura fait"],
  );
  assert.deepEqual(
    probe("Il arrive que les trains soient retardés.", "soient", ["soient", "soit", "est", "être", "étant"]),
    { verbs: ["être"], bad: [] },
  );
  assert.deepEqual(
    probe("Il arrivait que le directeur ait passé la nuit au bureau.", "ait passé", ["ait passé", "a passé", "avait passé", "passait", "avoir passé", "ont passé"]),
    { verbs: ["avoir", "passer"], bad: ["a passé", "avait passé", "passait"] },
  );
  // A verb whose subjunctive and indicative share a form: the plural is wrong by agreement, not an indicative variant.
  assert.deepEqual(
    probe("Parfois, il arrive que le bus passe sans s'arrêter.", "passe", ["passe", "passent", "passer", "passant", "passera"]),
    { verbs: ["passer"], bad: ["passera"] },
  );
});

test("homographs retain every lemma, unsupported tenses are not fabricated", () => {
  assert.ok(new Set(analyze("suis").map(m => m.verb.i)).size >= 2);
  assert.deepEqual(analyze("fût venu"), []);
  assert.deepEqual(analyze("vînt"), []);
  assert.deepEqual(analyze("xyzzy"), []);
  assert.ok(analyze("ne se soient pas levées").some(m => m.verb.i === "lever" && m.person === 5));
});

test("ne explétif works in both directions, respecting the editable span, real negation and punctuation", () => {
  for (const [before, answer, expected] of [
    ["Avant qu'il ", "parte", "ne parte"], ["À moins qu'elle ", "n'arrive", "arrive"],
    ["Je crains que tu ", "te trompes", "ne te trompes"], ["Ils craignent qu'il ", "ait fini", "n'ait fini"],
  ]) assert.ok(inspect(make(before,answer)).hits.some(x => x.form === expected), before);
  for (const [before, answer, after] of [
    ["Avant qu'il ne ", "parte", "."], ["Je crains qu'elle ", "ne vienne pas", "."],
    ["Je crains qu'elle ", "ne vienne", " jamais."], ["Avant qu'il parte ; il ", "chante", "."],
    ["Avant qu'il parte : elle ", "chante", "."], ["Avant qu'il parte. Elle ", "chante", "."],
  ]) assert.ok(!inspect(make(before,answer,after)).hits.some(x => x.rule === "ne"), before);
});

// The examples deliberately use new verbs, people and wording. Nothing depends on a point id or option rationale.
for (const [batch, before, answer, other, directive] of [
  ["3a", "Dès que vous ", "aurez fermé", "fermerez", { tense: "fut", compound: true }],
  ["8d", "Peut-être ", "viendront-elles", "elles viendront", { structure: "inversion" }],
  ["3b", "Je ne crois pas que vous ", "fassiez", "faites", { tense: "subj" }],
  ["5b", "Voici le médecin ", "à qui", "auquel", { structure: "simple-relative" }],
] as const) {
  test(batch + " detects a legitimate distractor, missing answer, contrary instruction and respects an explicit restriction", () => {
    const choice = make(before, answer, " demain.", [other]);
    const typed = make(before, answer, " demain.");
    const restriction: Instruction = { ...directive, cue: "限定", source: "book:Grammaire#Exercice" };
    assert.ok(inspect(choice).hits.some(h => h.form === other && h.direction === "distractor"));
    assert.ok(inspect(typed).hits.some(h => h.form === other && h.direction === "missing"));
    assert.ok(!inspect({ ...choice, hint: "限定" }, restriction).hits.some(h => h.form === other));
    assert.ok(inspect({ ...typed, hint: "限定", answers: [answer, other] }, restriction).hits.some(h => h.form === other && h.direction === "instruction"));
  });
}

test("unproven alternatives and punctuation are findings even without a linguistic trigger", () => {
  const q = make("Vous ", "dormez", "?");
  const { hits } = inspect({ ...q, answers: ["dormez", "ronflez"] });
  assert.ok(hits.some(x => x.direction === "unsupported"));
  assert.ok(hits.some(x => x.direction === "spacing"));
});
