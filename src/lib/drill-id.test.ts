import assert from "node:assert/strict";
import { test } from "node:test";
import { drillIdentity, legacyDrillId } from "./drill-id.ts";
import { fillDrill } from "./drill-fill.ts";
import { drillId, fixedOf, fullOf, type ChoiceDrill, type FixDrill, type Drill } from "./grammar.ts";

function cloze(before: string, answer = "la", after = " roue: le pneu est crevé."): ChoiceDrill {
  return { k: "c", s: before + answer + after, b: [before.length, before.length + answer.length], o: [answer, "le"], h: "", y: "", z: "" };
}

test("drillId survives typography before and after the blank", () => {
  const original = cloze("Il faut changer ");
  const variants = [
    cloze("Il faut changer ", "la", " roue : le pneu est crevé."),
    cloze("Il faut changer ", "la", " roue\u00a0:\u202fle pneu est crevé…"),
    cloze("Il faut changer   "),
    cloze("Il faut changer, "),
    cloze("« Il faut changer ", "la", " roue — le pneu est crevé. »"),
    cloze("‘Il faut changer ", "la", " roue : le pneu est crevé.’"),
    cloze("Il faut changer '", "la", "' roue : le pneu est crevé."),
    cloze("Il faut 'changer' ", "la", " ‘roue’ : le pneu est crevé."),
    cloze("“Il faut changer\u2009", "la", " roue;le pneu est creve\u0301!”"),
  ];
  assert.equal(legacyDrillId("art-gender", original), "art-gender:8mtt1e");
  assert.equal(legacyDrillId("art-gender", variants[0]), "art-gender:n5nlsu");
  for (const d of variants) {
    assert.deepEqual(drillIdentity(d), drillIdentity(original));
    assert.equal(drillId("art-gender", d), drillId("art-gender", original), d.s);
  }
});

test("content ids preserve lexical distinctions, blank position and question/answer boundaries", () => {
  const id = (d: Drill) => drillId("demo", d);
  const original = cloze("L'été, Jean-Paul voit ", "la", " lune et la mer.");
  assert.equal(id(cloze("‘L’ été, Jean-Paul voit ", "la", " lune et la mer.’")), id(original));
  assert.match(id(original), /^demo:[a-z0-9]{12}$/);
  for (const a of ["’", "‘", "'", "`", "ʼ"]) {
    const d = cloze("L" + a + "\u202fété (Jean‐Paul) voit ", "la", " lune et la mer...");
    assert.deepEqual(drillIdentity(d), drillIdentity(original));
    assert.equal(id(d), id(original));
  }
  assert.equal(id(cloze("L'été, Jean‑Paul voit ", "la", " lune et la mer.")), id(original));
  for (const before of ["L'été, Jean Paul voit ", "L'été, Jean-Paulvoit ", "L'été, Jean-Paul voit 2 ", "l'été, Jean-Paul voit ", "L'ete, Jean-Paul voit ", "Lété, Jean-Paul voit ", "L'été, Jean-Paul voit-il "]) {
    const d = cloze(before, "la", " lune et la mer.");
    assert.notDeepEqual(drillIdentity(d), drillIdentity(original));
    assert.notEqual(id(d), id(original));
  }
  assert.notEqual(id(cloze("La ", "la", " la.")), id(cloze("La la ", "la", ".")));
  assert.notEqual(id(cloze("Il voit ")), id(cloze("Il voit ", "sa")));
  assert.equal(id(cloze("Donne-", "leur", " les clés.")), id(cloze("Donne‑", "leur", " les clés.")));
  assert.notEqual(id(cloze("Donne-", "leur", " les clés.")), id(cloze("Donne ", "leur", " les clés.")));
  assert.notEqual(id(cloze("", "Viens", "-tu ?")), id(cloze("", "Viens", " tu ?")));
  assert.notEqual(id(cloze("", "chat", "on")), id(cloze("", "chat", " on")));
  const common = { s: "Tu viens.", h: "", y: "", z: "" };
  const x: Drill = { ...common, k: "x", q: "Viens-tu ?", a: [common.s] };
  const o: Drill = { ...common, k: "o", t: ["tu", "viens"], p: "." };
  assert.equal(id(x), id({ ...x, q: "« Viens-tu? »", s: "Tu viens !" }));
  assert.notEqual(id(x), id({ ...x, q: "Viens-tu ici ?" }));
  assert.notEqual(id(x), id({ ...x, s: "Je viens." }));
  assert.equal(id(o), id({ ...o, s: "Tu viens…" }));
  assert.notEqual(id(o), id(x));
});

test("substitution respects elision, alternatives, Unicode letters and non-letter boundaries", () => {
  for (const space of [" ", "\u00a0", "\u202f", "  "]) {
    assert.equal(fillDrill(cloze("", "le", space + "yaourt"), "l'"), "l'yaourt");
    assert.equal(fillDrill(cloze("", "le", space + "yaourt"), "l’"), "l’yaourt");
    assert.equal(fillDrill(cloze("", "le", space + "yaourt"), "du"), "du" + space + "yaourt");
  }
  assert.equal(fillDrill(cloze("", "L’", "élève."), "Le"), "Le élève.");
  for (const tail of ["", "!", "  ami", "-il", "2", "…"]) assert.equal(fillDrill(cloze("", "L'", tail), "Le"), "Le" + tail);
  const f: FixDrill = { ...cloze("Il part ", "à cause qu'", "il est tard."), k: "f", r: ["car", "parce qu’"] };
  assert.equal(fixedOf(f), "Il part car il est tard.");
  assert.equal(fullOf(f), fixedOf(f));
  assert.equal(fillDrill(f, f.r[1]), "Il part parce qu’il est tard.");
  assert.equal(fixedOf({ ...f, r: [] }), f.s);
});
