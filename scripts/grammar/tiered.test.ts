import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { drillId, type Drill, type GrammarData, type GrammarPoint } from "../../src/lib/grammar.ts";
import { applyDrillPatches, badTagId, checkTieredDrills, checkTieredPoint, conjPresentRows, mixedFormatErrors, resetLegacyFieldsForTiered, type ConjVerb } from "./tiered.ts";
import { parseWritten, type Problem } from "./written.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const data: GrammarData = JSON.parse(readFileSync(resolve(ROOT, "public/atlas/grammar.json"), "utf8"));
const verbs: Record<string, ConjVerb> = JSON.parse(readFileSync(resolve(ROOT, "public/atlas/conj.json"), "utf8")).verbs;

type Pt = Omit<GrammarPoint, "drills">;
const ex = (n: number): [string, string][] => Array.from({ length: n }, (_, i) => [`Je parle ${i}.`, `我说 ${i}。`]);
/** A small sound tiered point: two rules, one pitfall with an id, aliases for 2 old rules and 1 old trap. */
function point(over: Partial<Pt> = {}): Pt {
  return {
    id: "demo",
    level: "A1",
    title: "演示",
    fr: "Démo",
    intro: "",
    format: "tiered",
    rules: [
      { id: "er-basic", tier: "core", h: "-er", text: "…", ex: ex(2) },
      { id: "ger-cer", tier: "advanced", h: "-ger", text: "…", ex: ex(2) },
    ],
    traps: [],
    pitfalls: [{ id: "vous-non-ez", wrong: "a", right: "b", why: "c", tag: "er-basic" }],
    tables: [{ title: "速查", role: "quickref", headers: ["a"], rows: [["b"]] }],
    pairs: [{ a: "a", b: "b", d: "d", tag: "ger-cer" }],
    tagAliases: { r0: "er-basic", r1: "ger-cer", t0: "vous-non-ez" },
    ...over,
  };
}
const BASE = { rules: 2, traps: 1 };

test("a sound tiered point passes", () => {
  assert.deepEqual(checkTieredPoint(point(), BASE), []);
});

test("every rule needs at least 2 examples of its own", () => {
  const p = point();
  p.rules[1] = { ...p.rules[1], ex: ex(1) };
  assert.match(checkTieredPoint(p, BASE).join("\n"), /rule 1 \(ger-cer\): a rule needs at least 2 examples of its own \(has 1\)/);
  p.rules[1] = { ...p.rules[1], ex: [["Je parle.", " "], ["Tu parles.", "你说。"]] };
  assert.match(checkTieredPoint(p, BASE).join("\n"), /has 1/, "an example without its Chinese does not count");
});

test("ids: semantic, unique, never an index tag or a section name; layers must be known", () => {
  assert.equal(badTagId("er-basic"), null);
  assert.match(badTagId("r0")!, /index tag/);
  assert.match(badTagId("t12")!, /index tag/);
  assert.match(badTagId("practice")!, /reserved/);
  assert.match(badTagId("quickref")!, /reserved/);
  assert.match(badTagId("Er_basic")!, /lower-case/);
  assert.match(badTagId("x")!, /2 to 40/);
  const dup = point();
  dup.rules[1] = { ...dup.rules[1], id: "er-basic" };
  assert.match(checkTieredPoint(dup, BASE).join("\n"), /duplicate id/);
  const tier = point();
  tier.rules[0] = { ...tier.rules[0], tier: "basic" as never };
  assert.match(checkTieredPoint(tier, BASE).join("\n"), /tier must be core, advanced or detail/);
  const clash = point({ pitfalls: [{ id: "ger-cer", wrong: "a", right: "b", why: "c", tag: "er-basic" }] });
  assert.match(checkTieredPoint(clash, BASE).join("\n"), /already taken/);
});

test("old blocks are gone, everything hangs under a rule or has a layer", () => {
  assert.match(checkTieredPoint(point({ traps: ["old"] }), BASE).join("\n"), /traps must be empty/);
  assert.match(checkTieredPoint(point({ exceptions: ["old"] }), BASE).join("\n"), /exceptions must be empty/);
  assert.match(checkTieredPoint(point({ pairs: [{ a: "a", b: "b", d: "d", tag: "nope" }] }), BASE).join("\n"), /tag « nope » is not a rule id/);
  assert.match(checkTieredPoint(point({ tables: [{ title: "t", headers: ["a"], rows: [["b"]] }] }), BASE).join("\n"), /hang it under a rule \(tag\) or give it a tier/);
  assert.deepEqual(checkTieredPoint(point({ tables: [{ title: "t", tier: "advanced", headers: ["a"], rows: [["b"]] }] }), BASE), []);
});

test("every old index tag keeps an alias to a rule or pitfall id", () => {
  assert.match(checkTieredPoint(point({ tagAliases: { r0: "er-basic", r1: "ger-cer" } }), BASE).join("\n"), /tagAliases: t0 is missing/);
  assert.match(checkTieredPoint(point({ tagAliases: { r0: "er-basic", r1: "nope", t0: "vous-non-ez" } }), BASE).join("\n"), /tagAliases r1: « nope »/);
  assert.match(checkTieredPoint(point({ tagAliases: undefined }), BASE).join("\n"), /tagAliases is required/);
});

const d = (s: string, g?: string, b: [number, number] = [0, 2]): Drill => ({ k: "c", s, b, o: [s.slice(...b), "zz"], z: "z", h: "h", y: "y", ...(g ? { g } : {}) });

test("drill patches hit exactly one drill; tags, layers and Chinese are set, dropped drills leave", () => {
  const drills = [d("Je parle.", "r0"), d("Soit A, soit B.", "r0", [0, 4]), d("Soit A, soit B.", "r0", [8, 12]), d("Nous mangeons.", "t0")];
  const ok = applyDrillPatches("demo", drills, [
    { match: "Je parle.", g: "er-basic", z: "我说。" },
    { match: "Soit A, soit B.", b: [0, 4], drop: true },
    { match: "Soit A, soit B.", b: [8, 12], g: "er-basic", tier: "detail" },
    { id: drillId("demo", drills[3]), g: "ger-cer" },
  ]);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(
    ok.drills.map((x) => [x.s, x.g, x.tier, x.z]),
    [
      ["Je parle.", "er-basic", undefined, "我说。"],
      ["Soit A, soit B.", "er-basic", "detail", "z"],
      ["Nous mangeons.", "ger-cer", undefined, "z"],
    ],
  );
  // the drills keep their ids (a learner's skips stay valid)
  assert.equal(drillId("demo", ok.drills[1]), drillId("demo", drills[2]));
  assert.match(applyDrillPatches("demo", drills, [{ match: "Soit A, soit B.", g: "er-basic" }]).errors.join(), /matches 2 drills/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parles.", g: "er-basic" }]).errors.join(), /matches 0 drills/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", g: "er-basic" }, { match: "Je parle.", tier: "detail" }]).errors.join(), /already patched/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", gg: "x" } as never]).errors.join(), /unknown field gg/);
});

test("every kept drill of a tiered point names a rule or pitfall: no old index tag, no unknown id", () => {
  assert.deepEqual(checkTieredDrills(point(), [d("a.", "er-basic"), d("b.", "vous-non-ez")]), []);
  assert.match(checkTieredDrills(point(), [d("a.", "r0")]).join(), /old index tag/);
  assert.match(checkTieredDrills(point(), [d("a.", "nope")]).join(), /not a rule or pitfall id/);
  assert.match(checkTieredDrills(point(), [d("a.")]).join(), /g is required/);
});

test("the présent tables come from conj.json, looked up by infinitive (pouvoir is « pouvoir-v »)", () => {
  assert.deepEqual(conjPresentRows(verbs, ["pouvoir", "savoir"]), [
    ["pouvoir", "peux", "peux", "peut", "pouvons", "pouvez", "peuvent"],
    ["savoir", "sais", "sais", "sait", "savons", "savez", "savent"],
  ]);
  assert.throws(() => conjPresentRows(verbs, ["pouvoirr"]), /0 non-pronominal verbs/);
  // the built atlas: present's 10-verb table is conj.json cell for cell
  const present = data.points.find((p) => p.id === "present")!;
  const table = present.tables!.find((t) => t.title === "高频不规则动词速查表")!;
  const ten = ["être", "avoir", "aller", "faire", "prendre", "venir", "pouvoir", "vouloir", "devoir", "savoir"];
  assert.deepEqual(table.rows.map((r) => r[0]), ten);
  for (const row of table.rows) {
    const v = Object.values(verbs).find((x) => x.i === row[0] && !x.p)!;
    assert.deepEqual(row.slice(1), v.f.pres, row[0]);
  }
  assert.equal(table.tier, "advanced");
});

test("a point made tiered in one file and patched by index in another is refused, whatever the file order", () => {
  const tieredFile = { file: "b.json", points: { demo: { format: "tiered", rules: [], traps: [], tagAliases: {} } } };
  const legacyFile = { file: "a.json", points: { demo: { rulesPatch: [{ index: 0, h: "x" }] }, other: { appendTraps: ["t"] } } };
  // old patch first, tiered later
  const first = mixedFormatErrors([legacyFile, tieredFile]);
  assert.equal(first.length, 1);
  assert.match(first[0], /^demo: tiered in b\.json but patched the old way in a\.json \(rulesPatch\)/);
  // tiered first, old patch later
  const second = mixedFormatErrors([tieredFile, { file: "c.json", points: { demo: { appendRules: [], trapsPatch: [] } } }]);
  assert.equal(second.length, 1);
  assert.match(second[0], /c\.json \(appendRules, trapsPatch\)/);
  // the same file, and appendTraps alone
  assert.equal(mixedFormatErrors([{ file: "d.json", points: { demo: { format: "tiered", appendTraps: ["t"] } } }]).length, 1);
  // old patches on another point, or no tiered point at all: fine
  assert.deepEqual(mixedFormatErrors([tieredFile, { file: "e.json", points: { other: { rulesPatch: [] } } }]), []);
  assert.deepEqual(mixedFormatErrors([legacyFile]), []);
});

test("mixedFormatErrors: a tiered point cannot split across multiple enrichment files in either order", () => {
  const tieredA = { file: "a.json", points: { demo: { format: "tiered", rules: [], traps: [], tagAliases: {} } } };
  const tieredB = { file: "b.json", points: { demo: { format: "tiered", rules: [], traps: [], tagAliases: {} } } };
  const extraNonLegacy = { file: "c.json", points: { demo: { tables: [], pitfalls: [], intro: "x" } } };
  // non-legacy patch before tiered, and tiered before non-legacy patch
  const before = mixedFormatErrors([extraNonLegacy, tieredA]);
  assert.equal(before.length, 1);
  assert.match(before[0], /^demo: tiered in a\.json must live in a single enrichment file, found in c\.json, a\.json$/);
  const after = mixedFormatErrors([tieredA, extraNonLegacy]);
  assert.equal(after.length, 1);
  assert.match(after[0], /^demo: tiered in a\.json must live in a single enrichment file, found in a\.json, c\.json$/);
  // duplicate tiered declaration across two files
  const dup = mixedFormatErrors([tieredA, tieredB]);
  assert.equal(dup.length, 1);
  assert.match(dup[0], /^demo: tiered in a\.json, b\.json must live in a single enrichment file/);
});

test("resetLegacyFieldsForTiered: deletes baseline new-points attachments cleanly and preserves pairs slot when incoming.pairs is set", () => {
  const basePoint: Pt = {
    ...point({ tagAliases: { r0: "er-basic", r1: "ger-cer", t0: "er-basic" } }),
    tables: [{ title: "old-t", headers: ["a"], rows: [["b"]] }],
    pitfalls: [{ wrong: "old-w", right: "old-r", why: "old-why", tag: "t0" }],
    exceptions: ["old-exc"],
    pairs: [{ a: "old-a", b: "old-b", d: "old-d" }],
  };
  resetLegacyFieldsForTiered(basePoint);
  assert.equal("tables" in basePoint, false);
  assert.equal("pitfalls" in basePoint, false);
  assert.equal("exceptions" in basePoint, false);
  assert.equal("pairs" in basePoint, false);
  assert.deepEqual(checkTieredPoint(basePoint, BASE), []);
  // if an enrichment illegally re-adds exceptions after reset, checkTieredPoint still rejects it
  basePoint.exceptions = ["illegal-exc"];
  assert.match(checkTieredPoint(basePoint, BASE).join("\n"), /exceptions must be empty/);

  // two-argument form: when incoming.pairs is provided, keep the pairs slot in-place (no key-order drift) while deleting tables/pitfalls/exceptions
  const withIncomingPairs: Pt = {
    ...point({ tagAliases: { r0: "er-basic", r1: "ger-cer", t0: "er-basic" } }),
    pairs: [{ a: "old-a", b: "old-b", d: "old-d" }],
    motto: "keep-after-pairs",
    tables: [{ title: "old-t", headers: ["a"], rows: [["b"]] }],
    pitfalls: [{ wrong: "old-w", right: "old-r", why: "old-why", tag: "t0" }],
    exceptions: ["old-exc"],
  };
  const incomingPairs = [{ a: "new-a", b: "new-b", d: "new-d", tag: "er-basic" }];
  const expectedKeys = Object.keys(withIncomingPairs).filter((k) => k !== "tables" && k !== "pitfalls" && k !== "exceptions");
  resetLegacyFieldsForTiered(withIncomingPairs, { pairs: incomingPairs });
  assert.equal("tables" in withIncomingPairs, false);
  assert.equal("pitfalls" in withIncomingPairs, false);
  assert.equal("exceptions" in withIncomingPairs, false);
  assert.equal("pairs" in withIncomingPairs, true);
  withIncomingPairs.pairs = incomingPairs;
  assert.deepEqual(Object.keys(withIncomingPairs), expectedKeys, "pairs key position must not drift relative to remaining keys");
  assert.deepEqual(checkTieredPoint(withIncomingPairs, BASE), []);
});

test("the built present passes its own checks", () => {
  const present = data.points.find((p) => p.id === "present")!;
  assert.deepEqual(checkTieredPoint(present, { rules: 4, traps: 4 }), []);
  assert.deepEqual(checkTieredDrills(present, present.drills), []);
});

test("parseWritten: a tiered point takes its rule / pitfall ids and its old index tags within the old counts", () => {
  const typed = (g: string) => ({ k: "t", s: "Nous [mangeons] du pain.", h: "manger", z: "我们吃面包。", y: "-ger", g });
  const ids = new Set(["er-basic", "ger-cer", "vous-non-ez"]);
  const run = (list: unknown[], counts: { rules: number; traps: number; ids?: ReadonlySet<string> }) => {
    const problems: Problem[] = [];
    const drills = parseWritten("demo", list, counts, problems);
    return { drills, msgs: problems.map((x) => x.msg) };
  };
  // semantic rule and pitfall ids, old r0 / t1 within the pre-migration counts
  const ok = run([typed("er-basic"), typed("vous-non-ez"), typed("r0"), typed("t1")], { rules: 2, traps: 2, ids });
  assert.deepEqual(ok.msgs, []);
  assert.deepEqual(
    ok.drills.map((d) => d.g),
    ["er-basic", "vous-non-ez", "r0", "t1"],
  );
  // an old index tag beyond the pre-migration counts, and an id the point does not have
  const bad = run([typed("r5"), typed("t2"), typed("no-such-rule")], { rules: 2, traps: 2, ids });
  assert.equal(bad.drills.length, 0);
  assert.match(bad.msgs[0], /tag r5 out of range/);
  assert.match(bad.msgs[1], /tag t2 out of range/);
  assert.match(bad.msgs[2], /bad tag no-such-rule/);
  // a point in the old format (no ids) still refuses a semantic id
  const old = run([typed("er-basic"), typed("r1")], { rules: 2, traps: 0 });
  assert.equal(old.msgs.length, 1);
  assert.match(old.msgs[0], /bad tag er-basic/);
  assert.deepEqual(
    old.drills.map((d) => d.g),
    ["r1"],
  );
});
