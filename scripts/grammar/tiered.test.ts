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
  const drills = [d("Je parle.", "r0"), d("Soit A, soit B.", "r0", [0, 4]), d("Soit A, soit B.", "r0", [8, 12]), { ...d("Nous mangeons.", "t0"), id: "demo:published" }];
  assert.match(applyDrillPatches("demo", drills, [{ id: drillId("demo", drills[0]), g: "er-basic" }]).errors.join(), /matches 0 drills/);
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

test("drill patches override y, h, and e (partial merge) cleanly without mutating input or changing drillId", () => {
  const cDrill: Drill = {
    k: "c",
    s: "Je parle français.",
    b: [3, 8],
    o: ["parle", "parles", "parlent"],
    e: { parles: "旧错因1", parlent: "旧错因2" },
    z: "我说英语。",
    h: "旧提示c",
    y: "旧解析c",
    g: "r0",
  };
  const tDrill: Drill = { k: "t", s: "Tu parles vite.", b: [3, 9], a: ["parles"], z: "你说得快。", h: "旧提示t", y: "旧解析t", g: "r0" };
  const fDrill: Drill = { k: "f", s: "Il parle bien.", b: [3, 8], r: [], z: "他说得好。", h: "旧提示f", y: "旧解析f", g: "r0" };
  const xDrill: Drill = { k: "x", q: "Elle chante.", s: "Elle ne chante pas.", a: ["Elle ne chante pas."], z: "她不唱歌。", h: "旧提示x", y: "旧解析x", g: "r0" };
  const oDrill: Drill = { k: "o", s: "Nous mangeons.", t: ["nous", "mangeons"], p: ".", z: "我们吃。", h: "旧提示o", y: "旧解析o", g: "r0" };
  const input: Drill[] = [cDrill, tDrill, fDrill, xDrill, oDrill];
  const origIds = input.map((item) => drillId("demo", item));

  const res = applyDrillPatches("demo", input, [
    { match: "Je parle français.", g: "er-basic", y: "新解析c {c:parle}", h: "新提示c {v:parler}", e: { parles: "新错因1 {c:tu}" } },
    { match: "Tu parles vite.", g: "er-basic", y: "新解析t", h: "新提示t" },
    { match: "Il parle bien.", g: "er-basic", y: "新解析f", h: "新提示f" },
    { match: "Elle chante.", g: "er-basic", y: "新解析x", h: "新提示x" },
    { match: "Nous mangeons.", g: "ger-cer", y: "新解析o", h: "新提示o" },
  ]);

  assert.deepEqual(res.errors, []);
  assert.equal(res.drills.length, 5);
  assert.deepEqual(
    res.drills.map((item) => drillId("demo", item)),
    origIds,
    "overriding y/h/e must not change drillId",
  );
  assert.deepEqual(
    res.drills.map((item) => [item.y, item.h]),
    [
      ["新解析c {c:parle}", "新提示c {v:parler}"],
      ["新解析t", "新提示t"],
      ["新解析f", "新提示f"],
      ["新解析x", "新提示x"],
      ["新解析o", "新提示o"],
    ],
  );
  const patchedC = res.drills[0];
  assert.equal(patchedC.k, "c");
  assert.deepEqual(patchedC.e, { parles: "新错因1 {c:tu}", parlent: "旧错因2" });
  assert.deepEqual(Object.keys(patchedC.e!), ["parles", "parlent"], "key order of e must be preserved");
  assert.equal(cDrill.e!.parles, "旧错因1", "input drill.e must not be mutated in place");
});

test("drill patches validate y, h, e, drop exclusivity, and unknown x field", () => {
  const cWithE: Drill = {
    k: "c",
    s: "Je parle.",
    b: [3, 8],
    o: ["parle", "parles", "parlent"],
    e: { parles: "旧1", parlent: "旧2" },
    z: "我说。",
    h: "提示",
    y: "解析",
    g: "r0",
  };
  const cWithoutE: Drill = { k: "c", s: "Tu parles.", b: [3, 9], o: ["parles", "parle"], z: "你说。", h: "提示", y: "解析", g: "r0" };
  const tDrill: Drill = { k: "t", s: "Il parle.", b: [3, 8], a: ["parle"], z: "他说。", h: "提示", y: "解析", g: "r0" };
  const fDrill: Drill = { k: "f", s: "Elle parle.", b: [5, 10], r: [], z: "她说。", h: "提示", y: "解析", g: "r0" };
  const xDrill: Drill = { k: "x", q: "On parle.", s: "On ne parle pas.", a: ["On ne parle pas."], z: "我们不说。", h: "提示", y: "解析", g: "r0" };
  const oDrill: Drill = { k: "o", s: "Vous parlez.", t: ["vous", "parlez"], p: ".", z: "你们说。", h: "提示", y: "解析", g: "r0" };
  const drills: Drill[] = [cWithE, cWithoutE, tDrill, fDrill, xDrill, oDrill];

  // y / h validation: empty, whitespace, non-string, malformed grammar mark
  for (const field of ["y", "h"] as const) {
    assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", [field]: "" }]).errors.join("\n"), new RegExp(`${field} must be a non-empty string`));
    assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", [field]: "   " }]).errors.join("\n"), new RegExp(`${field} must be a non-empty string`));
    assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", [field]: 123 } as never]).errors.join("\n"), new RegExp(`${field} must be a non-empty string`));
    assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", [field]: "坏标记 {v:bad" }]).errors.join("\n"), new RegExp(`${field} has malformed mark`));
    // invalid value must not dirty-write
    const badRes = applyDrillPatches("demo", drills, [{ match: "Je parle.", [field]: "" }]);
    assert.equal(badRes.drills[0][field], cWithE[field]);
  }

  // e container validation: null, array, primitive, empty object (must not throw and must not dirty-write)
  for (const badE of [null, [], "str", 42]) {
    const r = applyDrillPatches("demo", drills, [{ match: "Je parle.", e: badE } as never]);
    assert.match(r.errors.join("\n"), /e must be a plain object/);
    assert.deepEqual((r.drills[0] as Extract<Drill, { k: "c" }>).e, cWithE.e);
  }
  {
    const r = applyDrillPatches("demo", drills, [{ match: "Je parle.", e: {} }]);
    assert.match(r.errors.join("\n"), /e must not be empty/);
    assert.deepEqual((r.drills[0] as Extract<Drill, { k: "c" }>).e, cWithE.e);
  }

  // e entry values: empty, whitespace, non-string, malformed mark
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", e: { parles: "" } }]).errors.join("\n"), /e\["parles"\] must be a non-empty string/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", e: { parles: "  \t " } }]).errors.join("\n"), /e\["parles"\] must be a non-empty string/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", e: { parles: 99 } } as never]).errors.join("\n"), /e\["parles"\] must be a non-empty string/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", e: { parles: "错 {v:bad" } }]).errors.join("\n"), /e\["parles"\] has malformed mark/);

  // e mixed valid + invalid value + nonexistent key collects all errors without dirty-writing bad value
  {
    const r = applyDrillPatches("demo", drills, [{ match: "Je parle.", e: { parles: "有效说明", parlent: "", missing: "不存在" } }]);
    const joined = r.errors.join("\n");
    assert.match(joined, /e\["parlent"\] must be a non-empty string/);
    assert.match(joined, /e key « missing » does not exist on drill/);
    assert.equal((r.drills[0] as Extract<Drill, { k: "c" }>).e!.parlent, "旧2");
  }

  // e on non-choice drills (t, f, x, o)
  for (const m of ["Il parle.", "Elle parle.", "On parle.", "Vous parlez."]) {
    assert.match(applyDrillPatches("demo", drills, [{ match: m, e: { parles: "说明" } }]).errors.join("\n"), /e is only valid on choice drills/);
  }
  // e on choice drill without e map
  assert.match(applyDrillPatches("demo", drills, [{ match: "Tu parles.", e: { parle: "说明" } }]).errors.join("\n"), /drill has no e map to override/);

  // e nonexistent key, correct answer key, and prototype key "toString"
  for (const key of ["nope", "parle", "toString"]) {
    assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", e: { [key]: "说明" } }]).errors.join("\n"), new RegExp(`e key « ${key} » does not exist on drill`));
  }

  // drop exclusivity with y / h / e
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", drop: true, y: "新解析" }]).errors.join("\n"), /a dropped drill takes no other change/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", drop: true, h: "新提示" }]).errors.join("\n"), /a dropped drill takes no other change/);
  assert.match(applyDrillPatches("demo", drills, [{ match: "Je parle.", drop: true, e: { parles: "新错因" } }]).errors.join("\n"), /a dropped drill takes no other change/);

  // unknown field x gives explicit hint to use e
  assert.match(
    applyDrillPatches("demo", drills, [{ match: "Je parle.", x: "bad" } as never]).errors.join("\n"),
    /unknown field x \(choice distractors are compiled to e; use e to override explanations\)/,
  );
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

test("parseWritten: a choice drill with a separate e field is rejected", () => {
  const counts = { rules: 1, traps: 0 };
  const badProblems: Problem[] = [];
  const badDrills = parseWritten(
    "demo",
    [{ s: "Bien qu'il [soit] malade, il travaille.", x: ["est", "sera"], e: { est: "直陈式", sera: "将来时" }, y: "y", z: "z" }],
    counts,
    badProblems,
  );
  assert.equal(badDrills.length, 0);
  assert.ok(
    badProblems.some((p) => /separate e field/.test(p.msg)),
    `expected separate e field problem, got: ${JSON.stringify(badProblems)}`,
  );

  const okProblems: Problem[] = [];
  const okDrills = parseWritten(
    "demo",
    [{ s: "Bien qu'il [soit] malade, il travaille.", x: [["est", "直陈式"], ["sera", "将来时"]], y: "y", z: "z" }],
    counts,
    okProblems,
  );
  assert.deepEqual(okProblems, []);
  assert.equal(okDrills.length, 1);
  assert.equal(okDrills[0].k, "c");
  assert.deepEqual(okDrills[0].e, { est: "直陈式", sera: "将来时" });
});
