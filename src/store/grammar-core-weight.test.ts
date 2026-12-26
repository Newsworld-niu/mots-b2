import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  drillId,
  drillTier,
  findRuleByTag,
  resolveTag,
  tagTier,
  type Drill,
  type GrammarData,
  type GrammarPoint,
} from "../lib/grammar.ts";
import { ESSAY_TAG, mineDrills, pickDrills, ROUND, tagKey } from "./grammar.ts";
import { emptyProgress, type Progress } from "./store.ts";

const grammar = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8")) as GrammarData;
const present = grammar.points.find((p) => p.id === "present")!;
const legacyInterrogation = (
  JSON.parse(readFileSync(new URL("../../scripts/grammar/fixtures/interrogation-r1-58e4afeb.json", import.meta.url), "utf8")) as {
    point: GrammarPoint;
  }
).point;

const mkDrill = (k: Drill["k"], g: string | undefined, i: number): Drill =>
  k === "c"
    ? { k, s: `Phrase ${g ?? "none"} ${i}.`, z: "", h: "", y: "", g, b: [0, 6], o: ["Phrase", "Autre"] }
    : k === "t"
      ? { k, s: `Mot ${g ?? "none"} ${i}.`, z: "", h: "h", y: "", g, b: [0, 3], a: ["Mot"] }
      : k === "o"
        ? { k, s: `Je pars ${g ?? "none"}${i}.`, z: "", h: "", y: "", g, t: ["je", "pars", `${g ?? "none"}${i}`], p: ".", strict: true }
        : { k: "f", s: `Il sont ${g ?? "none"} ${i}.`, z: "", h: "", y: "", g, b: [3, 7], r: ["est"] };

const medianOf = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length / 2;
  return sorted.length % 2 === 1 ? sorted[Math.floor(mid)] : (sorted[mid - 1] + sorted[mid]) / 2;
};

test("tiered points draw core rules significantly more often (reproduction)", () => {
  const tiered = grammar.points.filter((pt) => pt.format === "tiered");
  assert.equal(tiered.length, 66);

  const shares = tiered.map((pt) => {
    let core = 0;
    let total = 0;
    for (let seed = 1; seed <= 60; seed++) {
      for (const d of pickDrills(pt, { cards: {} }, ROUND, seed)) {
        total++;
        if (findRuleByTag(pt, d.g)?.tier === "core") core++;
      }
    }
    return core / total;
  });

  const median = medianOf(shares);
  const belowHalf = shares.filter((v) => v < 0.5).length;
  assert.ok(median >= 0.5, `expected median core rule share >= 0.50 across tiered points, got ${(median * 100).toFixed(1)}%`);
  assert.ok(belowHalf <= 30, `expected <= 30 tiered points below 50% core share, got ${belowHalf}/${tiered.length}`);

  let presentCore = 0;
  let presentTotal = 0;
  for (let seed = 1; seed <= 200; seed++) {
    for (const d of pickDrills(present, { cards: {} }, ROUND, seed)) {
      presentTotal++;
      if (findRuleByTag(present, d.g)?.tier === "core") presentCore++;
    }
  }
  const presentShare = presentCore / presentTotal;
  assert.ok(presentShare >= 0.38, `expected present core rule share >= 0.38, got ${(presentShare * 100).toFixed(1)}%`);
});

test("points without tier metadata keep the exact pre-change draw sequence", () => {
  assert.notEqual(legacyInterrogation.format, "tiered");

  // Expected sequences captured on unmodified pickDrills before core-rule weighting.
  assert.deepEqual(
    pickDrills(legacyInterrogation, { cards: {} }, ROUND, 7).map((d) => drillId(legacyInterrogation.id, d)),
    [
      "interrogation:4jb2tsvr2404",
      "interrogation:7iitobj4xc51",
      "interrogation:5iw5id2mtv8f",
      "interrogation:6955fvvdx9a0",
      "interrogation:3f1uz6wn63o0",
      "interrogation:64v7bbox8u2k",
      "interrogation:3yeinlz2v9xz",
      "interrogation:3asvf556xe3s",
    ],
  );
  assert.deepEqual(
    pickDrills(legacyInterrogation, { cards: {} }, ROUND, 42).map((d) => drillId(legacyInterrogation.id, d)),
    [
      "interrogation:2ilwpy8l1mnb",
      "interrogation:1mktml10nvq3",
      "interrogation:4samio80q1ux",
      "interrogation:82zpctomt60r",
      "interrogation:4vypajp8b6qp",
      "interrogation:715st2811d39",
      "interrogation:059001qolnht",
      "interrogation:38s0bsfdsfyp",
    ],
  );

  const legacyMine = mineDrills([
    { wrong: "Est-ce que tu viens pas ?", right: "Est-ce que tu ne viens pas ?", why: "ne", at: 1 },
  ]);
  const legacyProg: Pick<Progress, "cards" | "gramSkip" | "gramTags"> = {
    cards: {},
    gramTags: {
      [tagKey(legacyInterrogation.id, "r1")]: { n: 10, w: 7 },
      [tagKey(legacyInterrogation.id, "r0")]: { n: 10, w: 0 },
    },
  };
  assert.deepEqual(
    pickDrills(legacyInterrogation, legacyProg, ROUND, 19, legacyMine).map((d) => drillId(legacyInterrogation.id, d)),
    [
      "interrogation:0g37qpsdu4a2",
      "interrogation:7iitobj4xc51",
      "interrogation:5m5p237ekrz5",
      "interrogation:4188oy88r95z",
      "interrogation:3sl5864ku1gj",
      "interrogation:2ubhlodj2020",
      "interrogation:64v7bbox8u2k",
      "interrogation:1876c5ng2n63",
    ],
  );

  // Custom point without tier metadata (including untagged drills and essay mistakes)
  const customPoint: GrammarPoint = {
    id: "custom-demo",
    level: "B1",
    title: "Custom",
    fr: "Custom",
    intro: "",
    rules: [
      { h: "Rule 0", text: "", ex: [] },
      { h: "Rule 1", text: "", ex: [] },
    ],
    traps: ["Trap 0"],
    drills: [
      ...[0, 1, 2, 3].map((i) => mkDrill("c", "r0", i)),
      ...[0, 1, 2, 3].map((i) => mkDrill("t", "r1", i)),
      ...[0, 1, 2, 3].map((i) => mkDrill("f", "t0", i)),
      ...[0, 1, 2, 3].map((i) => mkDrill("c", undefined, i)),
    ],
  };
  const customMine = mineDrills([{ wrong: "Je vas bien", right: "Je vais bien", why: "aller", at: 1 }]);
  assert.deepEqual(
    pickDrills(customPoint, { cards: {} }, ROUND, 11, customMine).map((d) => d.s),
    [
      "Il sont t0 1.",
      "Phrase none 3.",
      "Il sont t0 3.",
      "Phrase none 0.",
      "Je vas bien",
      "Il sont t0 0.",
      "Phrase none 2.",
      "Phrase r0 1.",
    ],
  );
  assert.deepEqual(
    pickDrills(customPoint, { cards: {} }, ROUND, 99, customMine).map((d) => d.s),
    [
      "Phrase r0 0.",
      "Phrase none 3.",
      "Phrase r0 3.",
      "Je vas bien",
      "Il sont t0 3.",
      "Phrase r0 1.",
      "Phrase none 1.",
      "Phrase r0 2.",
    ],
  );
});

test("pitfalls with independent ids, detail rules, and untagged drills do not receive the core multiplier", () => {
  // All 8 independent pitfalls in the built-in grammar inherit core via tagTier, but are not rules.
  const idPitfalls: [string, string][] = [];
  for (const pt of grammar.points) {
    for (const pf of pt.pitfalls ?? []) {
      if (!pf.id) continue;
      idPitfalls.push([pt.id, pf.id]);
      assert.equal(tagTier(pt, pf.id), "core", `${pt.id}/${pf.id} inherits core via tagTier`);
      assert.equal(findRuleByTag(pt, pf.id), undefined, `${pt.id}/${pf.id} must not resolve as a rule`);
    }
  }
  assert.equal(idPitfalls.length, 8);

  // Real present subset with >= 8 drills per tag so none runs out: core rule vs core-hosted pitfall vs advanced rule.
  const presentSubset: GrammarPoint = {
    ...present,
    drills: present.drills.filter((d) => d.g === "er-basic" || d.g === "vous-non-ez" || d.g === "ger-cer"),
  };
  const presentCounts = new Map<string, number>();
  for (let seed = 1; seed <= 400; seed++) {
    for (const d of pickDrills(presentSubset, { cards: {} }, ROUND, seed)) {
      const g = resolveTag(presentSubset, d.g) ?? "";
      presentCounts.set(g, (presentCounts.get(g) ?? 0) + 1);
    }
  }
  const erBasic = presentCounts.get("er-basic") ?? 0;
  const vousNonEz = presentCounts.get("vous-non-ez") ?? 0;
  const gerCer = presentCounts.get("ger-cer") ?? 0;
  assert.ok(erBasic > vousNonEz * 1.2, `core rule er-basic (${erBasic}) should outdraw pitfall vous-non-ez (${vousNonEz})`);
  assert.ok(erBasic > gerCer * 1.2, `core rule er-basic (${erBasic}) should outdraw advanced rule ger-cer (${gerCer})`);
  const pitfallToAdv = vousNonEz / gerCer;
  assert.ok(
    pitfallToAdv >= 0.85 && pitfallToAdv <= 1.15,
    `pitfall vous-non-ez (${vousNonEz}) should match advanced ger-cer (${gerCer}), ratio=${pitfallToAdv.toFixed(3)}`,
  );

  // Synthetic tiered point covering inherited-core pitfall, explicit-core pitfall, detail rule, and untagged drills.
  const many = (g: string | undefined) => Array.from({ length: 20 }, (_, i) => mkDrill(i % 2 === 0 ? "c" : "t", g, i));
  const synthetic: GrammarPoint = {
    id: "synth-pitfall",
    format: "tiered",
    level: "B1",
    title: "Synth",
    fr: "Synth",
    intro: "",
    rules: [
      { id: "core-r", tier: "core", h: "Core", text: "", ex: [] },
      { id: "adv-r", tier: "advanced", h: "Adv", text: "", ex: [] },
      { id: "detail-r", tier: "detail", h: "Detail", text: "", ex: [] },
    ],
    traps: [],
    pitfalls: [
      { id: "inherited-pf", tag: "core-r", wrong: "a", right: "b", why: "w" },
      { id: "explicit-pf", tier: "core", wrong: "c", right: "d", why: "w" },
    ],
    drills: [
      ...many("core-r"),
      ...many("adv-r"),
      ...many("detail-r"),
      ...many("inherited-pf"),
      ...many("explicit-pf"),
      ...many(undefined),
    ],
  };
  assert.equal(tagTier(synthetic, "inherited-pf"), "core");
  assert.equal(tagTier(synthetic, "explicit-pf"), "core");

  const counts = new Map<string, number>();
  const afterFirst = new Map<string, number>();
  for (let seed = 1; seed <= 600; seed++) {
    const picked = pickDrills(synthetic, { cards: {} }, ROUND, seed, [], { includeDetail: true });
    picked.forEach((d, idx) => {
      const g = resolveTag(synthetic, d.g) ?? "";
      counts.set(g, (counts.get(g) ?? 0) + 1);
      if (idx > 0) afterFirst.set(g, (afterFirst.get(g) ?? 0) + 1);
    });
  }
  const coreN = counts.get("core-r") ?? 0;
  const advN = counts.get("adv-r") ?? 0;
  for (const tag of ["adv-r", "detail-r", "inherited-pf", "explicit-pf", ""]) {
    const n = counts.get(tag) ?? 0;
    assert.ok(coreN > n * 1.35, `core-r (${coreN}) should substantially exceed ${tag || "(untagged)"} (${n})`);
  }
  for (const tag of ["detail-r", "inherited-pf", "explicit-pf"]) {
    const n = counts.get(tag) ?? 0;
    const ratio = n / advN;
    assert.ok(
      ratio >= 0.85 && ratio <= 1.15,
      `${tag} (${n}) should have same weight as adv-r (${advN}), ratio=${ratio.toFixed(3)}`,
    );
  }
  // Untagged drills use key "" (skipped on index 0 because `last` initializes to ""), so compare draws 2..ROUND.
  const untaggedAfterFirst = afterFirst.get("") ?? 0;
  const advAfterFirst = afterFirst.get("adv-r") ?? 0;
  const untaggedRatio = untaggedAfterFirst / advAfterFirst;
  assert.ok(
    untaggedRatio >= 0.85 && untaggedRatio <= 1.15,
    `(untagged) draws 2..${ROUND} (${untaggedAfterFirst}) should match adv-r (${advAfterFirst}), ratio=${untaggedRatio.toFixed(3)}`,
  );
});

test("tag filter (including legacy aliases) returns only matching drills and preserves pre-change order", () => {
  const mine = mineDrills([
    { wrong: "Est-ce que tu viens pas ?", right: "Est-ce que tu ne viens pas ?", why: "ne", at: 1 },
  ]);
  const expected: Record<string, string[]> = {
    "er-basic": [
      "present:1nsn2bv",
      "present:28wz9z",
      "present:1op2ba6",
      "present:f5ww5h",
      "present:nqm167",
      "present:zhyiha",
      "present:4xkbuk",
      "present:mlfxlt",
    ],
    r0: [
      "present:1nsn2bv",
      "present:28wz9z",
      "present:1op2ba6",
      "present:f5ww5h",
      "present:nqm167",
      "present:zhyiha",
      "present:4xkbuk",
      "present:mlfxlt",
    ],
    "vous-non-ez": [
      "present:10mw9e5",
      "present:198p5d3",
      "present:1p3s2ai",
      "present:1w8thzc",
      "present:1kt5fxf",
      "present:hu8bsh",
      "present:zlgm6e",
      "present:1y6r7uq",
    ],
    t1: [
      "present:10mw9e5",
      "present:198p5d3",
      "present:1p3s2ai",
      "present:1w8thzc",
      "present:1kt5fxf",
      "present:hu8bsh",
      "present:zlgm6e",
      "present:1y6r7uq",
    ],
    "ger-cer": [
      "present:7or53f",
      "present:1vludb9",
      "present:zycq61",
      "present:1b4n58k",
      "present:inxsnu",
      "present:1vjubcx",
      "present:ksjr1e",
      "present:49jiz9",
    ],
  };

  for (const [tag, ids] of Object.entries(expected)) {
    const picked = pickDrills(present, { cards: {} }, ROUND, 13, mine, { tag });
    const canon = resolveTag(present, tag);
    assert.ok(picked.every((d) => resolveTag(present, d.g) === canon), `all drills for ${tag} must resolve to ${canon}`);
    assert.deepEqual(picked.map((d) => drillId(present.id, d)), ids, `sequence unchanged for tag filter ${tag}`);
  }
});

test("detail drills stay excluded by default across tiered points", () => {
  const tiered = grammar.points.filter((pt) => pt.format === "tiered");
  for (const pt of tiered) {
    for (let seed = 1; seed <= 20; seed++) {
      for (const d of pickDrills(pt, { cards: {} }, 15, seed)) {
        assert.notEqual(drillTier(pt, d), "detail", `${pt.id} drew detail drill by default: ${d.s}`);
      }
    }
  }
  let sawDetailWithOptIn = false;
  for (let seed = 1; seed <= 40; seed++) {
    if (pickDrills(present, { cards: {} }, 15, seed, [], { includeDetail: true }).some((d) => drillTier(present, d) === "detail")) {
      sawDetailWithOptIn = true;
      break;
    }
  }
  assert.ok(sawDetailWithOptIn, "includeDetail: true should still allow detail drills");
});

test("core weight multiplies mastery weight: a very weak advanced rule still outranks a mastered core rule", () => {
  const many = (g: string) => Array.from({ length: 20 }, (_, i) => mkDrill(i % 2 === 0 ? "c" : "t", g, i));
  const pt: GrammarPoint = {
    id: "synth-weak-adv",
    format: "tiered",
    level: "B2",
    title: "WeakAdv",
    fr: "WeakAdv",
    intro: "",
    rules: [
      { id: "core-mastered", tier: "core", h: "Core mastered", text: "", ex: [] },
      { id: "adv-weak", tier: "advanced", h: "Adv weak", text: "", ex: [] },
      { id: "adv-mastered-1", tier: "advanced", h: "Adv mastered 1", text: "", ex: [] },
      { id: "adv-mastered-2", tier: "advanced", h: "Adv mastered 2", text: "", ex: [] },
    ],
    traps: [],
    drills: [...many("core-mastered"), ...many("adv-weak"), ...many("adv-mastered-1"), ...many("adv-mastered-2")],
  };

  // Reference weights:
  //   adv-weak       (n=20, w=18): 0.6 + 2*19/22 ≈ 2.327
  //   core-mastered  (n=20, w=0): (0.6 + 2*1/22) * 2 ≈ 1.382
  //   adv-mastered-* (n=20, w=0):  0.6 + 2*1/22 ≈ 0.691
  const prog = emptyProgress("t");
  prog.gramTags = {
    [tagKey(pt.id, "core-mastered")]: { n: 20, w: 0 },
    [tagKey(pt.id, "adv-weak")]: { n: 20, w: 18 },
    [tagKey(pt.id, "adv-mastered-1")]: { n: 20, w: 0 },
    [tagKey(pt.id, "adv-mastered-2")]: { n: 20, w: 0 },
  };
  const counts = new Map<string, number>();
  for (let seed = 1; seed <= 500; seed++) {
    for (const d of pickDrills(pt, prog, ROUND, seed)) {
      counts.set(d.g!, (counts.get(d.g!) ?? 0) + 1);
    }
  }
  const advWeak = counts.get("adv-weak") ?? 0;
  const coreMastered = counts.get("core-mastered") ?? 0;
  const advMastered1 = counts.get("adv-mastered-1") ?? 0;
  const advMastered2 = counts.get("adv-mastered-2") ?? 0;
  assert.ok(advWeak > coreMastered * 1.25, `very weak advanced (${advWeak}) should outdraw mastered core (${coreMastered})`);
  assert.ok(coreMastered > advMastered1 * 1.4, `mastered core (${coreMastered}) should still outdraw mastered adv 1 (${advMastered1})`);
  assert.ok(coreMastered > advMastered2 * 1.4, `mastered core (${coreMastered}) should still outdraw mastered adv 2 (${advMastered2})`);

  // Unpractised core rule (1.6 * 2 = 3.2) also gets the multiplier over unpractised advanced (1.6).
  const unpractisedPt: GrammarPoint = {
    ...pt,
    id: "synth-unpractised",
    rules: [
      { id: "core-new", tier: "core", h: "Core new", text: "", ex: [] },
      { id: "adv-new", tier: "advanced", h: "Adv new", text: "", ex: [] },
      { id: "adv-done-1", tier: "advanced", h: "Adv done 1", text: "", ex: [] },
      { id: "adv-done-2", tier: "advanced", h: "Adv done 2", text: "", ex: [] },
    ],
    drills: [...many("core-new"), ...many("adv-new"), ...many("adv-done-1"), ...many("adv-done-2")],
  };
  const unpractisedProg = emptyProgress("t");
  unpractisedProg.gramTags = {
    [tagKey(unpractisedPt.id, "adv-done-1")]: { n: 20, w: 0 },
    [tagKey(unpractisedPt.id, "adv-done-2")]: { n: 20, w: 0 },
  };
  const newCounts = new Map<string, number>();
  for (let seed = 1; seed <= 500; seed++) {
    for (const d of pickDrills(unpractisedPt, unpractisedProg, ROUND, seed)) {
      newCounts.set(d.g!, (newCounts.get(d.g!) ?? 0) + 1);
    }
  }
  const coreNew = newCounts.get("core-new") ?? 0;
  const advNew = newCounts.get("adv-new") ?? 0;
  const advDone1 = newCounts.get("adv-done-1") ?? 0;
  assert.ok(coreNew > advNew * 1.3, `unpractised core (${coreNew}) should outdraw unpractised adv (${advNew})`);
  assert.ok(advNew > advDone1 * 1.5, `unpractised adv (${advNew}) should still outdraw mastered adv (${advDone1})`);
});

test("existing round invariants hold on tiered points (no consecutive same tag, varied kinds, at most 2 essay drills)", () => {
  const mine = mineDrills([
    { wrong: "Vous faisez bien", right: "Vous faites bien", why: "faire", at: 5 },
    { wrong: "Vous disez vrai", right: "Vous dites vrai", why: "dire", at: 4 },
    { wrong: "Nous mangons vite", right: "Nous mangeons vite", why: "-ger", at: 3 },
    { wrong: "Ils prenont le bus", right: "Ils prennent le bus", why: "prendre", at: 2 },
    { wrong: "Je finis pas", right: "Je ne finis pas", why: "neg", at: 1 },
  ]);

  let roundsWith3PlusKinds = 0;
  for (let seed = 1; seed <= 50; seed++) {
    const picked = pickDrills(present, { cards: {} }, ROUND, seed, mine);
    assert.equal(picked.length, ROUND);
    const essayCount = picked.filter((d) => d.g === ESSAY_TAG).length;
    assert.equal(essayCount, 2, `seed ${seed}: at most 2 own mistakes in a mixed round`);
    const nonEssay = picked.filter((d) => d.g !== ESSAY_TAG);
    for (let i = 1; i < nonEssay.length; i++) {
      assert.notEqual(
        resolveTag(present, nonEssay[i].g),
        resolveTag(present, nonEssay[i - 1].g),
        `seed ${seed}: consecutive drills must not share a tag`,
      );
    }
    if (new Set(picked.map((d) => d.k)).size >= 3) roundsWith3PlusKinds++;
  }
  assert.ok(roundsWith3PlusKinds >= 35, `expected most present rounds to mix >= 3 kinds, got ${roundsWith3PlusKinds}/50`);

  // When every tag offers all four kinds (c, t, o, f), every 8-drill round must cover all four kinds.
  const allKinds = (g: string) =>
    (["c", "t", "o", "f"] as const).flatMap((k) => [0, 1, 2].map((i) => mkDrill(k, g, i)));
  const variedPt: GrammarPoint = {
    id: "synth-varied-kinds",
    format: "tiered",
    level: "B1",
    title: "Varied",
    fr: "Varied",
    intro: "",
    rules: [
      { id: "core-a", tier: "core", h: "Core A", text: "", ex: [] },
      { id: "core-b", tier: "core", h: "Core B", text: "", ex: [] },
      { id: "adv-a", tier: "advanced", h: "Adv A", text: "", ex: [] },
    ],
    traps: [],
    drills: [...allKinds("core-a"), ...allKinds("core-b"), ...allKinds("adv-a")],
  };
  for (let seed = 1; seed <= 30; seed++) {
    const picked = pickDrills(variedPt, { cards: {} }, ROUND, seed);
    assert.equal(new Set(picked.map((d) => d.k)).size, 4, `seed ${seed}: should draw all 4 drill kinds`);
    for (let i = 1; i < picked.length; i++) {
      assert.notEqual(picked[i].g, picked[i - 1].g, `seed ${seed}: no consecutive identical tag`);
    }
  }
});
