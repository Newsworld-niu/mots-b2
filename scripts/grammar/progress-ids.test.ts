import assert from "node:assert/strict";
import { test } from "node:test";
import { EXPRESSIONS } from "../../src/lib/expressions.ts";
import { fillDrill } from "../../src/lib/drill-fill.ts";
import { drillIdentity, legacyDrillId } from "../../src/lib/drill-id.ts";
import type { ChoiceDrill, Drill, GrammarData } from "../../src/lib/grammar.ts";
import { countMatchingDrills, pickDrills } from "../../src/store/grammar.ts";
import { checkAtlas, checkExpressions, checkHistory, publication, type Publication } from "./check-progress-ids.ts";
import { DrillLedger, parseLedger, type Binding, type Change } from "./drill-ledger.ts";
import { applyDrillPatches } from "./tiered.ts";
import { AutoExamples } from "./auto-examples.ts";

const current = publication();
const demo = (drills: Drill[]): GrammarData => ({ v: 1, points: [{ ...current.atlas.points[0], id: "demo", drills }] });
const choice = (after: string): ChoiceDrill => ({ k: "c", s: "Le " + after, b: [0, 2], o: ["Le", "La"], z: "", h: "", y: "" });
const row = (d: Drill): Binding => ({ id: legacyDrillId("demo", d), key: drillIdentity(d) });
const first = row(choice("train part."));
const second = row(choice("bus part."));
const third = row(choice("bateau part."));
const rows = [first, second, third];

test("every live id and alias matches the append-only drill ledger and the expression snapshot", () => {
  checkAtlas(current);
  checkExpressions(current, EXPRESSIONS);
  assert.ok(parseLedger(current.ledger).length >= 7942);
  assert.ok(current.expressions.length >= 196);
});

test("all published bindings survive combined quote, apostrophe, Unicode and spacing edits", () => {
  const ledger = new DrillLedger(parseLedger(current.ledger));
  const style = (s: string) => s.normalize("NFD").replaceAll(" ", "\u202f ").replaceAll("'", "’\u00a0").replaceAll("-", "‑");
  const quote = (s: string) => "‘" + style(s) + "’";
  for (const p of current.atlas.points) for (const d of p.drills) {
    const edited = { ...d, s: quote(d.s) };
    delete edited.id;
    if ("b" in edited) {
      const [start, end] = edited.b;
      edited.b = [1 + style(d.s.slice(0, start)).length, 1 + style(d.s.slice(0, end)).length];
    } else if (edited.k === "x") edited.q = quote(edited.q);
    assert.equal(ledger.forPatch(p.id, edited).id, d.id, edited.s);
  }
});

test("the published pool survives typography across the length threshold, cap, patch and written dedup", () => {
  const ledger = new DrillLedger([first, second]);
  const edited = choice("train" + " ".repeat(90) + "part !");
  const picked = ledger.select("demo", [choice("bateau part."), choice("bus part."), edited], [], 2);
  assert.deepEqual(picked.map((d) => d.s), [edited.s, "Le bus part."]);
  const patched = applyDrillPatches("demo", picked.map((d) => ledger.forPatch("demo", d)), [{ id: first.id, g: "train" }]);
  assert.deepEqual(patched.errors, []);
  assert.equal(patched.drills[0].g, "train");
  const data = demo(patched.drills);
  ledger.publish(data, []);
  assert.deepEqual(data.points[0].drills.map((d) => d.id), [first.id, second.id]);
  assert.deepEqual(ledger.additions, []);
  assert.deepEqual(ledger.select("demo", [edited], [choice("train part.")], 2), []);
  assert.throws(() => new DrillLedger([first]).publish(demo([choice("avion part.")]), []), /No live target/);
});

test("automatic extraction uses published typography; new offsets, options and final punctuation follow the source", () => {
  const example = new AutoExamples([{ ...first, example: ["train", "J'ai pris le train."] }]);
  const editedSentence = "Jʼai pris le train !";
  example.analyse("train", editedSentence);
  const projected = example.restore({ ...choice("train."), w: "train", s: "J'ai pris le train.", b: [10, 12], o: ["le", "la"] });
  assert.ok(projected.k === "c");
  assert.equal(projected.s.slice(...projected.b), "le");
  const bindings = parseLedger(current.ledger);
  const examples = new AutoExamples(bindings);
  const originals = new Map(bindings.map((r) => [r.id, r.example]));
  for (const p of current.atlas.points) for (const d of p.drills) {
    if (!d.w) continue;
    const published = originals.get(d.id!);
    assert.ok(published);
    const edited = "  " + d.s.replaceAll(" ", "\u202f ").replaceAll("'", "’").normalize("NFD");
    const original = examples.analyse(d.w, d.s, "b" in d ? d.b : null);
    const analysis = examples.analyse(d.w, edited);
    assert.equal(analysis.fr, published[1]);
    const extracted = { ...d, s: analysis.fr };
    if (extracted.k === "c" && d.k === "c") {
      extracted.b = original.hl!;
      extracted.o = d.o.map((o) => o === d.s.slice(...d.b) ? original.fr.slice(...original.hl!) : o);
    }
    const restored = examples.restore(extracted);
    assert.equal(restored.s, edited);
    assert.deepEqual(drillIdentity(restored), drillIdentity(d));
    if (restored.k === "c") {
      assert.ok(restored.o.includes(restored.s.slice(...restored.b)));
      const highlight = examples.analyse(d.w, edited, restored.b);
      assert.deepEqual(highlight.hl, original.hl);
    }
    assert.equal(examples.analyse(d.w, "Autre " + edited).fr, "Autre " + edited);
  }
});

test("AutoExamples.restore handles TypeDrill, FixDrill and TransformDrill and still rejects unprojectable blanks", () => {
  const examples = new AutoExamples([
    { ...first, example: ["train", "J'ai pris le train."] },
    { ...second, example: ["train", "Le train est pris."] },
  ]);
  const editedMain = "J’ai pris le train !";
  const editedAlt = "Le train est pris !";
  examples.analyse("train", editedMain);
  examples.analyse("train", editedAlt);

  // TypeDrill (k: "t")
  const typeRestored = examples.restore({
    k: "t",
    w: "train",
    s: "J'ai pris le train.",
    b: [0, 4],
    a: ["J'ai", "j'ai"],
    h: "",
    y: "",
    z: "",
  });
  assert.equal(typeRestored.k, "t");
  assert.equal(typeRestored.s, editedMain);
  assert.equal(typeRestored.s.slice(...typeRestored.b), "J’ai");
  assert.deepEqual(typeRestored.a, ["J’ai", "j'ai"]);

  // FixDrill (k: "f")
  const fixRestored = examples.restore({
    k: "f",
    w: "train",
    s: "J'ai pris le train.",
    b: [10, 12],
    r: ["un"],
    h: "",
    y: "",
    z: "",
  });
  assert.equal(fixRestored.k, "f");
  assert.equal(fixRestored.s, editedMain);
  assert.equal(fixRestored.s.slice(...fixRestored.b), "le");
  assert.deepEqual(fixRestored.r, ["un"]);

  // TransformDrill (k: "x"): restoring both q and s, and updating matching entry in a
  const xRestored = examples.restore({
    k: "x",
    w: "train",
    q: "J'ai pris le train.",
    s: "Le train est pris.",
    a: ["Le train est pris.", "Le train a été pris."],
    h: "改写为被动",
    y: "",
    z: "",
  });
  assert.equal(xRestored.k, "x");
  assert.equal(xRestored.q, editedMain);
  assert.equal(xRestored.s, editedAlt);
  assert.deepEqual(xRestored.a, [editedAlt, "Le train a été pris."]);

  // TransformDrill when only q matches an edited auto example (s unchanged)
  const xOnlyQ = examples.restore({
    k: "x",
    w: "train",
    q: "J'ai pris le train.",
    s: "On a pris le train.",
    a: ["On a pris le train."],
    h: "",
    y: "",
    z: "",
  });
  assert.equal(xOnlyQ.k, "x");
  assert.equal(xOnlyQ.q, editedMain);
  assert.equal(xOnlyQ.s, "On a pris le train.");

  // Elision boundaries on TypeDrill (k: "t") and FixDrill (k: "f") keep the apostrophe,
  // preserving drillIdentity and fillDrill round-trip without duplicating the apostrophe.
  const elisionPublished = "Cette plante a besoin d'eau tous les deux jours.";
  const elisionEdited = "Cette plante a besoin d’eau tous les deux jours.";
  const elisionExamples = new AutoExamples([{ ...first, example: ["eau", elisionPublished] }]);
  elisionExamples.analyse("eau", elisionEdited);

  const elisionTypeOriginal: Drill = {
    k: "t",
    w: "eau",
    s: elisionPublished,
    b: [22, 24],
    a: ["d'"],
    h: "",
    y: "",
    z: "",
  };
  const elisionTypeRestored = elisionExamples.restore(elisionTypeOriginal);
  assert.equal(elisionTypeRestored.k, "t");
  assert.equal(elisionTypeRestored.s, elisionEdited);
  assert.deepEqual(elisionTypeRestored.b, [22, 24]);
  assert.equal(elisionTypeRestored.s.slice(...elisionTypeRestored.b), "d’");
  assert.deepEqual(elisionTypeRestored.a, ["d’"]);
  assert.deepEqual(drillIdentity(elisionTypeRestored), drillIdentity(elisionTypeOriginal));
  assert.equal(fillDrill(elisionTypeRestored, "d'"), elisionPublished);
  assert.equal(fillDrill(elisionTypeRestored, "de"), "Cette plante a besoin de eau tous les deux jours.");

  const elisionFixOriginal: Drill = {
    k: "f",
    w: "eau",
    s: elisionPublished,
    b: [22, 24],
    r: ["de"],
    h: "",
    y: "",
    z: "",
  };
  const elisionFixRestored = elisionExamples.restore(elisionFixOriginal);
  assert.equal(elisionFixRestored.k, "f");
  assert.equal(elisionFixRestored.s, elisionEdited);
  assert.deepEqual(elisionFixRestored.b, [22, 24]);
  assert.equal(elisionFixRestored.s.slice(...elisionFixRestored.b), "d’");
  assert.deepEqual(drillIdentity(elisionFixRestored), drillIdentity(elisionFixOriginal));
  assert.equal(fillDrill(elisionFixRestored, "d'"), elisionPublished);
  assert.equal(fillDrill(elisionFixRestored, "de"), "Cette plante a besoin de eau tous les deux jours.");

  // Multi-word elision blank with spacing/quote typography edits ("de l'")
  const partitivePublished = "Je ne bois jamais de l'alcool.";
  const partitiveEdited = "‘Je ne bois jamais de l’\u00a0alcool.’";
  const partitiveExamples = new AutoExamples([{ ...second, example: ["alcool", partitivePublished] }]);
  partitiveExamples.analyse("alcool", partitiveEdited);
  const partitiveFixOriginal: Drill = {
    k: "f",
    w: "alcool",
    s: partitivePublished,
    b: [18, 23],
    r: ["d'"],
    h: "",
    y: "",
    z: "",
  };
  const partitiveFixRestored = partitiveExamples.restore(partitiveFixOriginal);
  assert.equal(partitiveFixRestored.k, "f");
  assert.equal(partitiveFixRestored.s.slice(...partitiveFixRestored.b), "de l’");
  assert.deepEqual(drillIdentity(partitiveFixRestored), drillIdentity(partitiveFixOriginal));
  assert.equal(fillDrill(partitiveFixRestored, "d'"), "‘Je ne bois jamais d'alcool.’");

  // Unprojectable punctuation-only blanks (including apostrophe-only) must still throw
  for (const badSpan of [
    [18, 19] as [number, number], // "." only
    [1, 2] as [number, number], // "'" only
  ]) {
    assert.throws(
      () =>
        examples.restore({
          k: "t",
          w: "train",
          s: "J'ai pris le train.",
          b: badSpan,
          a: ["J'ai pris le train.".slice(...badSpan)],
          h: "",
          y: "",
          z: "",
        }),
      /Cannot project automatic blank/,
    );
    assert.throws(
      () =>
        examples.restore({
          k: "f",
          w: "train",
          s: "J'ai pris le train.",
          b: badSpan,
          r: ["!"],
          h: "",
          y: "",
          z: "",
        }),
      /Cannot project automatic blank/,
    );
  }
});

test("multi-hop changes target just one live drill across points, and retirement is explicit", () => {
  const old = { ...first, id: "other:abc" };
  const data = demo([choice("bateau part."), choice("train arrive.")]);
  const ledger = new DrillLedger([old, second, third]);
  ledger.publish(data, [{ from: old.id, to: second.id }, { from: second.id, to: third.id }]);
  const p = data.points[0];
  assert.deepEqual(p.drillAliases, { [third.id]: [old.id, second.id] });
  ledger.publish(data, [{ from: old.id, to: second.id }, { from: second.id, to: third.id }]);
  assert.deepEqual(p.drillAliases, { [third.id]: [old.id, second.id] });
  for (const skip of [old.id, second.id, third.id]) {
    const progress = { gramSkip: [skip], cards: {} };
    assert.equal(countMatchingDrills(p, progress), 1);
    assert.deepEqual(pickDrills(p, progress, 8), [p.drills[1]]);
  }
  assert.equal(ledger.additions.length, 1);
  assert.equal(ledger.additions[0].id, legacyDrillId("demo", p.drills[1]));
  const collision = { ...first, id: second.id };
  const minted = () => {
    const l = new DrillLedger([collision]);
    l.publish(demo([choice("bus part.")]), [{ from: collision.id, retired: "Exercise removed" }]);
    return l.additions[0].id;
  };
  assert.notEqual(minted(), collision.id);
  assert.equal(minted(), minted());
});

test("build rejects duplicate bindings, empty blanks, missing, conflicting, cyclic or dangling changes", () => {
  assert.throws(() => new DrillLedger([...rows, first]), /duplicate drill id/);
  assert.throws(() => new DrillLedger([...rows, { ...first, id: "demo:new" }]), /Duplicate drill identity/);
  assert.throws(() => new DrillLedger([]).publish(demo([{ ...choice("!"), b: [3, 4] }]), []), /Empty normalized blank/);
  assert.throws(() => new DrillLedger([]).publish(demo([choice("train."), choice("train !")]), []), /Duplicate live/);
  const invalid: Change[][] = [
    [],
    [{ from: first.id, to: second.id }, { from: first.id, to: third.id }],
    [{ from: first.id, to: second.id }, { from: second.id, to: first.id }],
    [{ from: first.id, to: "demo:unknown" }],
    [{ from: first.id, to: second.id }, { from: second.id, retired: "removed" }],
    [{ from: third.id, retired: "still live" }],
    [{ from: first.id, retired: " " }],
    [{ from: "demo:unknown", to: third.id }],
  ];
  for (const changes of invalid) assert.throws(() => new DrillLedger(rows).publish(demo([choice("bateau part.")]), changes));
});

test("merge-base check locks the first publication as well as later ledgers, mappings and expression keys", () => {
  const atlas = demo([choice("bateau part.")]);
  const base: Publication = { atlas, ledger: "", changes: [], expressions: ["arg-old"], retired: [] };
  const live = structuredClone(base);
  live.ledger = rows.map((r) => JSON.stringify(r) + "\n").join("");
  live.changes = [{ from: first.id, to: third.id }, { from: second.id, retired: "removed" }];
  live.atlas = demo([choice("bateau part !")]);
  new DrillLedger(rows).publish(live.atlas, live.changes);
  checkHistory(base, live);
  checkHistory(live, live);
  assert.throws(() => checkHistory(base, { ...live, ledger: live.ledger.replace(third.id, "demo:changed") }), /binding changed/);
  assert.throws(() => checkHistory(live, { ...live, ledger: live.ledger.split("\n").slice(1).join("\n") }), /append-only/);
  assert.throws(() => checkHistory(live, { ...live, changes: [{ from: first.id, retired: "changed" }] }), /append-only/);
  assert.throws(() => checkHistory(live, { ...live, expressions: [] }), /append-only/);
  const switched = structuredClone(live);
  switched.atlas.points[0].drills[0].id = "demo:new";
  switched.changes.push({ from: third.id, retired: "typography" });
  assert.throws(() => checkHistory(live, switched), /Invalid drill change source/);
  assert.throws(() => checkAtlas({ ...live, atlas: demo([choice("bateau part !")]) }), /Wrong aliases/);
});

test("expression removals need retirement reasons and ids cannot change group or occupy custom space", () => {
  const e = EXPRESSIONS[0];
  const single = { expressions: [e.id], retired: [] };
  assert.throws(() => checkExpressions(single, []), /Missing expression/);
  assert.throws(() => checkExpressions({ ...single, retired: [{ id: e.id, reason: "" }] }, []), /Missing retirement/);
  checkExpressions({ ...single, retired: [{ id: e.id, reason: "Obsolete card" }] }, []);
  checkExpressions(single, [{ ...e, fr: "revised wording" }]);
  assert.throws(() => checkExpressions(single, [{ ...e, group: "arg" }]), /Wrong group/);
  const id = e.group + "-u-123456";
  assert.throws(() => checkExpressions({ expressions: [id], retired: [] }, [{ ...e, id }]), /Invalid built-in/);
});
