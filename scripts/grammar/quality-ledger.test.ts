import test from "node:test";
import assert from "node:assert/strict";
import { atlasQuestion } from "./questions.ts";
import { inspect, rules, type Hit } from "./variants.ts";
import { checkBudget, leaks, relaxations } from "./declarations.ts";
import {
  compareHistory,
  describeAdvisories,
  reconcile,
  snapshot,
  variantReport,
  verify,
  type Frozen,
} from "./quality-ledger.ts";
import { readJson } from "./check-base.ts";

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

// What the four advisory rules do with a finding nobody has registered. Every
// other check keeps failing on one, and so does each register entry.
const advisoryIds = ["agreement", "future", "ne", "superlative"];
const cloze = (s: string, answer: string) => {
  const start = s.indexOf(answer);
  return atlasQuestion("test", {
    id: "test:advisory",
    k: "t",
    s,
    b: [start, start + answer.length],
    a: [answer],
    g: "rule",
    h: "",
    y: "",
    z: "",
  });
};
const fresh: Record<string, { hits: Hit[]; form: string }> = {
  superlative: { hits: inspect(cloze("C'est le meilleur film que je connais.", "connais")).hits, form: "connaisse" },
  future: { hits: inspect(cloze("Quand tu finiras ce livre, tu me le rendras.", "finiras")).hits, form: "auras fini" },
  ne: { hits: inspect(cloze("Avant que tu partes, appelle-moi.", "partes")).hits, form: "ne partes" },
  agreement: { hits: inspect(cloze("Je suis partie tôt.", "suis partie")).hits, form: "suis parti" },
};
const unregistered = (rule: string, direction: Hit["direction"]): Hit => ({ ...old[0], rule, direction, form: "nouveau" });
const blocking = [
  ...rules.filter((r) => !advisoryIds.includes(r.id)).map((r) => unregistered(r.id, "missing")),
  unregistered("evidence", "unsupported"),
  unregistered("instruction", "instruction"),
  unregistered("punctuation", "spacing"),
  unregistered("hint", "hint"),
];
const bank = snapshot();
const withHits = (...hits: Hit[]) => ({ ...bank, hits: [...bank.hits, ...hits] });

test("exactly four rules only remind, each with a written reason", () => {
  // Extending this list loosens the gate and needs its own review.
  const declared = rules.filter((r) => r.advisory !== undefined);
  assert.deepEqual(declared.map((r) => r.id).sort(), advisoryIds);
  assert.equal(new Set(declared.map((r) => r.advisory)).size, advisoryIds.length);
  assert.equal(blocking.length, rules.length - advisoryIds.length + 4);
});
for (const rule of advisoryIds)
  test("an unregistered finding is reported without failing · " + rule, () => {
    const { hits, form } = fresh[rule];
    assert.deepEqual(hits.map((h) => [h.rule, h.form]), [[rule, form]]);
    assert.deepEqual(reconcile(hits, [], []), hits);
    assert.deepEqual(verify(withHits(...hits)).advisory, hits);
    // A repeated finding is still an error of the checks themselves.
    assert.throws(() => verify(withHits(...hits, ...hits)), /duplicate finding/);
  });
for (const hit of blocking)
  test("an unregistered finding still fails, alone or beside a reminder · " + hit.rule, () => {
    assert.throws(() => reconcile([hit], [], []), /unregistered: 1 /);
    assert.throws(() => verify(withHits(hit)), /unregistered: 1 /);
    const reminder = fresh.superlative.hits[0];
    assert.throws(
      () => verify(withHits(reminder, hit)),
      (e: Error) =>
        e.message.includes("unregistered: 1 ") &&
        e.message.includes(JSON.stringify(hit.rule)) &&
        describeAdvisories([reminder]).every((line) => e.message.includes(line)),
    );
  });
for (const rule of advisoryIds)
  test("registered findings of an advisory rule stay under the register · " + rule, () => {
    const pending = readJson<Frozen[]>("data/grammar/checks/frozen.json").filter((h) => h.rule === rule);
    assert.ok(pending.length);
    for (const entry of pending) {
      const gone = bank.hits.filter((h) => !(h.rule === rule && h.id === entry.id && h.form === entry.form));
      assert.ok(gone.length < bank.hits.length);
      assert.throws(() => verify({ hits: gone }), /stale, duplicate or conflicting: [1-9]/);
    }
    // A changed question leaves a stale entry, the new finding cannot replace it.
    const changed = bank.hits.map((h) => (h.rule === rule ? { ...h, fingerprint: "changed" } : h));
    assert.throws(() => verify({ hits: changed }), /stale, duplicate or conflicting: [1-9]/);
    const added = fresh[rule].hits.map((h) => ({ ...h, group: h.rule }));
    assert.throws(() => compareHistory(pending, [...pending, ...added]), /new or revived/);
    assert.deepEqual(reconcile(added, added, []), []);
  });
test("the report lists every reminder and marks it in the written file, zero included", () => {
  assert.match(describeAdvisories([]).join("\n"), / 0 条$/);
  const many = Array.from({ length: 25 }, (_, i) => ({ ...fresh.ne.hits[0], id: "test:many" + i }));
  const lines = describeAdvisories(many);
  assert.match(lines[0], / 25 条$/);
  for (const h of many)
    assert.ok(lines.some((l) => l.endsWith([h.rule, h.source, h.id, h.direction, h.form].join(" "))), h.id);
  const report = variantReport(withHits(...many, blocking[0]));
  assert.deepEqual(
    report.hits.filter((h) => h.advisory).map((h) => h.id),
    many.map((h) => h.id),
  );
});
