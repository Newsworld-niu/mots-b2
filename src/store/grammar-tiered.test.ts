/**
 * The tiered format of a grammar point (present is the first one): ids instead of indices, old tags as aliases,
 * the 细节 layer kept out of rounds unless asked for, and nothing changed for the points still in the old format.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { compileDrill } from "../lib/drill-compiler.ts";
import {
  drillTier,
  findPitfallById,
  findRuleByTag,
  resolveTag,
  sectionForTag,
  tagLabel,
  tagsOf,
  tagTier,
  tierForSection,
  type Drill,
  type GrammarData,
  type GrammarPoint,
} from "../lib/grammar.ts";
import {
  applyPointRound,
  applySprintResult,
  countMatchingDrills,
  effectiveTagStat,
  matchesFilter,
  nextPoint,
  pickDrills,
  practicableCount,
  tagKey,
} from "./grammar.ts";
import { applyAppendToGrammarOverlay, withUserGrammar } from "./grammar-custom.ts";
import { emptyProgress, sanitizeProgress, type Progress } from "./store.ts";

const grammar = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8")) as GrammarData;
const present = grammar.points.find((p) => p.id === "present")!;
const legacyPoint = (
  JSON.parse(readFileSync(new URL("../../scripts/grammar/fixtures/interrogation-r1-58e4afeb.json", import.meta.url), "utf8")) as {
    point: GrammarPoint;
  }
).point;
const T0 = 1_750_000_000_000;

test("present is tiered: 29 rules by id in three layers, every rule with two examples of its own", () => {
  assert.equal(present.format, "tiered");
  assert.equal(present.level, "A1", "the level field stays");
  assert.deepEqual(
    Object.fromEntries((["core", "advanced", "detail"] as const).map((t) => [t, present.rules.filter((r) => r.tier === t).length])),
    { core: 7, advanced: 18, detail: 4 },
  );
  for (const r of present.rules) assert.ok(r.ex.length >= 2, `${r.id}: ${r.ex.length} examples`);
  assert.deepEqual(present.traps, []);
  assert.equal(present.exceptions, undefined);
  // every drill names a rule or a pitfall of the point, never an index
  const tags = new Set(tagsOf(present));
  for (const d of present.drills) assert.ok(d.g && tags.has(d.g) && !/^[rt]\d+$/.test(d.g), `${d.s}: ${d.g}`);
  // prendre belongs to one rule only
  assert.deepEqual(
    present.rules.filter((r) => /prendre/.test(r.h)).map((r) => r.id),
    ["three-stems"],
  );
});

test("old r0 / t1 tags of present resolve through its aliases", () => {
  assert.equal(resolveTag(present, "r0"), "er-basic");
  assert.equal(resolveTag(present, "t1"), "vous-non-ez");
  assert.equal(resolveTag(present, "er-basic"), "er-basic");
  assert.equal(findRuleByTag(present, "r0")?.id, "er-basic");
  assert.equal(findRuleByTag(present, "r2")?.id, "etre-avoir-aller-faire");
  assert.equal(findPitfallById(present, "t1")?.id, "vous-non-ez");
  // sections: a rule is its own; a pitfall goes to its rule; the old « traps » section still lands on a rule
  assert.equal(sectionForTag(present, "r0"), "er-basic");
  assert.equal(sectionForTag(present, "t1"), "etre-avoir-aller-faire");
  assert.equal(sectionForTag(present, "t0"), "ger-cer");
  assert.ok(present.rules.some((r) => r.id === sectionForTag(present, "traps")));
  assert.equal(sectionForTag(present, "practice"), "practice");
  assert.equal(sectionForTag(present, "nope"), undefined);
  assert.equal(tierForSection(present, "ger-cer"), "advanced");
  assert.equal(tierForSection(present, "yer"), "detail");
  assert.equal(tierForSection(present, "tier-detail"), "detail");
  assert.equal(tagLabel(present, "r0"), "-er 动词的基本变位");
  assert.match(tagLabel(present, "t1"), /vous êtes/);
  assert.equal(tagTier(present, "vous-non-ez"), "core", "a pitfall takes its rule's layer");
});

test("an indexed point keeps its index tags, labels and sections", () => {
  assert.notEqual(legacyPoint.format, "tiered");
  assert.deepEqual(tagsOf(legacyPoint).slice(0, 2), ["r0", "r1"]);
  assert.equal(resolveTag(legacyPoint, "r0"), "r0");
  assert.equal(findRuleByTag(legacyPoint, "r1"), legacyPoint.rules[1]);
  assert.equal(sectionForTag(legacyPoint, "r1"), "r1");
  assert.equal(sectionForTag(legacyPoint, "t0"), "traps");
  assert.equal(tagTier(legacyPoint, "r0"), undefined);
  assert.equal(drillTier(legacyPoint, legacyPoint.drills[0]), undefined);
  // no detail filter on an indexed point
  assert.equal(countMatchingDrills(legacyPoint, {}, [], {}), legacyPoint.drills.length);
});

test("« 包含细节题 »: 细节 drills only when asked, a tag filter and the switch are independent", () => {
  const detail = present.drills.filter((d) => drillTier(present, d) === "detail");
  assert.equal(detail.length, 19);
  assert.equal(countMatchingDrills(present, {}, []), present.drills.length - 19);
  assert.equal(countMatchingDrills(present, {}, [], { includeDetail: true }), present.drills.length);
  assert.equal(practicableCount(present, {}, []), present.drills.length - 19);
  assert.equal(practicableCount(present, {}, [], { includeDetail: true }), present.drills.length);
  // the switch off: no round ever draws a 细节 drill
  for (let seed = 1; seed <= 40; seed++)
    for (const d of pickDrills(present, { cards: {} }, 15, seed)) assert.notEqual(drillTier(present, d), "detail", d.s);
  // a hard sentence tagged under a core rule is 细节 by itself
  const hard = present.drills.find((d) => d.s.startsWith("Nous nous réunissons"))!;
  assert.equal(hard.g, "finir");
  assert.equal(drillTier(present, hard), "detail");
  assert.equal(matchesFilter(present, hard, { tag: "finir" }), false);
  assert.equal(matchesFilter(present, hard, { tag: "finir", includeDetail: true }), true);
  // an old alias as the tag filter finds the rule's drills
  assert.equal(countMatchingDrills(present, {}, [], { tag: "r1" }), countMatchingDrills(present, {}, [], { tag: "finir" }));
  // the dropped sentences are gone
  for (const s of ["gel ou de la mousse", "la Corse", "commémorer"]) assert.equal(present.drills.filter((d) => d.s.includes(s) && drillTier(present, d) !== "detail").length, 0, s);
  assert.equal(present.drills.filter((d) => d.s.includes("la Corse") || d.s.includes("coiffure tienne")).length, 0);
});

test("an old statistic fades into its rule: weak before the rewrite, calm after a window of right answers", () => {
  const legacy = { [tagKey("present", "r0")]: { n: 20, w: 20 } };
  // nothing new yet: the old tag counts for the rule, in full
  assert.deepEqual(effectiveTagStat(present, legacy, "er-basic"), { n: 20, w: 20 });
  assert.deepEqual(effectiveTagStat(present, legacy, "r0"), { n: 20, w: 20 }, "the alias reads the same");
  let p: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "er-basic", ok: true }));
  p = applyPointRound(p, "present", ok(8), "focused", T0);
  p = applyPointRound(p, "present", ok(8), "focused", T0 + 1);
  const s = effectiveTagStat(present, p.gramTags, "er-basic")!;
  assert.equal(s.n, 20);
  assert.ok(s.w / s.n < 0.25, `error rate ${s.w / s.n}`);
  // reading never writes: the old key is untouched, reading twice gives the same
  assert.deepEqual(p.gramTags![tagKey("present", "r0")], { n: 20, w: 20 });
  assert.deepEqual(effectiveTagStat(present, p.gramTags, "er-basic"), s);
  // a full window of its own: the old one is out
  p = applyPointRound(p, "present", ok(8), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(present, p.gramTags, "er-basic"), p.gramTags![tagKey("present", "er-basic")]);
  // an indexed point reads its own statistic only
  assert.equal(effectiveTagStat(legacyPoint, legacy, "r0"), undefined);
});

test("rule-id statistics survive the store's sanitizer; sprints and discourse record them", () => {
  const p = sanitizeProgress({
    ...emptyProgress("t"),
    gramTags: {
      "present|er-basic": { n: 3, w: 1 },
      "present|vous-non-ez": { n: 2, w: 2 },
      "present|r0": { n: 4, w: 1 },
      "present|discourse": { n: 1, w: 0 },
      "present|Bad Tag": { n: 1, w: 0 },
      "present|-x": { n: 1, w: 0 },
    },
  }, "t");
  assert.deepEqual(Object.keys(p.gramTags ?? {}).sort(), ["present|discourse", "present|er-basic", "present|r0", "present|vous-non-ez"]);
  const sprint = applySprintResult(emptyProgress("t"), [{ point: "present", tag: "three-stems", ok: false }], T0);
  assert.deepEqual(sprint.gramTags?.["present|three-stems"], { n: 1, w: 1 });
});

test("课堂补充 on present: practised with the point, never hidden by the 细节 switch; an old tag becomes its rule", () => {
  const add = {
    drills: [compileDrill({ k: "t", marked: "Nous [finissons] le travail." }), compileDrill({ k: "t", marked: "Tu [parles] vite." })].map((r) => {
      if (!r.ok) throw new Error(r.error);
      return r.value;
    }),
  };
  const { p, result } = applyAppendToGrammarOverlay(emptyProgress("t"), "present", add, T0);
  assert.ok(result.ok);
  const stored = sanitizeProgress(JSON.parse(JSON.stringify(p)), "t");
  const full = withUserGrammar(grammar, stored);
  const pt = full.points.find((x) => x.id === "present")!;
  assert.equal(pt.drills.length, present.drills.length + 2);
  const own = pt.drills.slice(-2);
  for (const d of own) {
    assert.equal(d.g, undefined, "a supplement drill on a built-in point has no tag");
    assert.equal(drillTier(pt, d), undefined);
  }
  assert.equal(countMatchingDrills(pt, {}, []), present.drills.length - 19 + 2);
  const drawn = new Set<string>();
  for (let seed = 1; seed <= 60; seed++) for (const d of pickDrills(pt, { cards: {} }, 15, seed)) drawn.add(d.s);
  for (const d of own) assert.ok(drawn.has(d.s), `${d.s} is drawn`);

  // a supplement kept in memory with an old index tag (r0, t1): counted under the rule / pitfall that replaced it
  const tagged = (g: string): Drill => ({ k: "t", s: "Je mange.", b: [3, 8], a: ["mange"], z: "", h: "", y: "", g });
  const mem: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      present: {
        updatedAt: T0,
        drills: [
          { id: "od-aaaa1111", drill: tagged("r0"), created: T0, updatedAt: T0 },
          { id: "od-bbbb2222", drill: { ...tagged("t1"), s: "Vous faites.", b: [5, 11], a: ["faites"] }, created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const mapped = withUserGrammar(grammar, mem).points.find((x) => x.id === "present")!;
  assert.deepEqual(mapped.drills.slice(-2).map((d) => d.g), ["er-basic", "vous-non-ez"]);
  assert.equal(grammar.points.find((x) => x.id === "present")!.drills.length, present.drills.length, "the cached base is untouched");
});

test("推荐下一个学什么 is unchanged: it still follows the level field", () => {
  const empty = emptyProgress("t");
  assert.equal(nextPoint(grammar, empty, 0)?.id, "art-gender");
  assert.equal(nextPoint(grammar, empty, 1)?.id, "passe-compose");
  assert.equal(nextPoint(grammar, empty, 2)?.id, "subjonctif");
  assert.equal(nextPoint(grammar, empty, 3)?.id, "subj-indicatif");
  // the first point started: the A1 order goes on with the next A1 point, exactly as before
  const started = { ...empty, gram: { "art-gender": { due: 0 } } } as unknown as Progress;
  assert.equal(nextPoint(grammar, started, 0)?.id, "contraction");
});

test("a pitfall hung under no rule (only a layer) is a tag of its own: its layer, its label, a section at the end of its layer", () => {
  const point = {
    ...present,
    pitfalls: [...(present.pitfalls ?? []), { id: "loose-pf", tier: "advanced" as const, wrong: "Je suis 20 ans.", right: "J'ai 20 ans.", why: "年龄用 avoir" }],
    pairs: [...(present.pairs ?? []), { a: "Il part.", b: "Il est parti.", d: "现在 / 已经离开", tier: "detail" as const }],
  };
  assert.ok(tagsOf(point).includes("loose-pf"));
  assert.equal(findPitfallById(point, "loose-pf")?.right, "J'ai 20 ans.");
  assert.equal(findRuleByTag(point, "loose-pf"), undefined);
  assert.equal(tagTier(point, "loose-pf"), "advanced");
  assert.equal(tagLabel(point, "loose-pf"), "J'ai 20 ans.");
  // no host rule: the section is its layer, and the layer opens for it
  assert.equal(sectionForTag(point, "loose-pf"), "tier-advanced");
  assert.equal(tierForSection(point, sectionForTag(point, "loose-pf")), "advanced");
  // a pitfall hung under a rule still goes to its rule
  assert.equal(sectionForTag(point, "vous-non-ez"), "etre-avoir-aller-faire");
  // neither a rule nor a layer: nowhere to go
  const bare = { ...point, pitfalls: [{ id: "bare-pf", wrong: "a", right: "b", why: "c" }] };
  assert.equal(sectionForTag(bare, "bare-pf"), undefined);
});

test("tense-a batch: old r/t aliases resolve to rule ids and expand their layer", () => {
  const cases: {
    id: string;
    checks: [oldTag: string, targetId: string, expectedTier: "core" | "advanced" | "detail"][];
  }[] = [
    {
      id: "passe-compose",
      checks: [
        ["r0", "avoir-basic", "core"],
        ["r1", "etre-verbs", "core"],
        ["r2", "etre-agree", "core"],
        ["t0", "trans-avoir", "advanced"],
        ["t1", "avoir-cod-agree", "advanced"],
        ["t2", "manner-avoir", "advanced"],
      ],
    },
    {
      id: "imparfait",
      checks: [
        ["r0", "imp-stem-endings", "core"],
        ["r1", "imp-vs-pc", "core"],
        ["t0", "ier-yer", "advanced"],
        ["t1", "ger-cer", "advanced"],
      ],
    },
    {
      id: "pc-imparfait",
      checks: [
        ["r0", "pc-events", "core"],
        ["r1", "imp-background", "core"],
        ["r2", "bg-interrupted", "core"],
        ["r3", "signal-words", "advanced"],
        ["r4", "et-si-suggest", "advanced"],
        ["t0", "bounded-duration", "core"],
        ["t1", "sequence-vs-parallel", "advanced"],
        ["t2", "state-verb-shift", "advanced"],
        ["t3", "signal-words", "advanced"],
      ],
    },
    {
      id: "futur",
      checks: [
        ["r0", "futur-regular", "core"],
        ["r1", "irreg-stems-core", "core"],
        ["t0", "quand-futur", "advanced"],
        ["t1", "futur-vs-cond", "advanced"],
        ["t2", "si-no-futur", "core"],
        ["t3", "futur-vs-proche", "core"],
      ],
    },
    {
      id: "imperatif",
      checks: [
        ["r0", "imp-basic", "core"],
        ["r1", "imp-irreg", "core"],
        ["r2", "aff-pronoun", "core"],
        ["r3", "neg-pronoun", "advanced"],
        ["t0", "tu-drop-s", "core"],
        ["t1", "tu-keep-s-y-en", "advanced"],
        ["t2", "aff-double-pronouns", "advanced"],
        ["t3", "reflexive-imp", "advanced"],
      ],
    },
  ];
  for (const { id, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    for (const [oldTag, targetId, expectedTier] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), targetId, `${id} sectionForTag(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
    }
    // legacy « traps » anchor still resolves to a valid rule of the point
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
});

test("passe-compose: 课堂补充 old tag mapping, 20-answer fade window, and 细节 drills excluded by default", () => {
  const pc = grammar.points.find((p) => p.id === "passe-compose")!;
  const detailCount = pc.drills.filter((d) => drillTier(pc, d) === "detail").length;
  assert.ok(detailCount > 0, "passe-compose has detail drills");
  assert.equal(countMatchingDrills(pc, {}, []), pc.drills.length - detailCount);
  assert.equal(countMatchingDrills(pc, {}, [], { includeDetail: true }), pc.drills.length);
  assert.equal(practicableCount(pc, {}, []), pc.drills.length - detailCount);
  assert.equal(practicableCount(pc, {}, [], { includeDetail: true }), pc.drills.length);
  for (let seed = 1; seed <= 40; seed++) {
    for (const d of pickDrills(pc, { cards: {} }, 15, seed)) {
      assert.notEqual(drillTier(pc, d), "detail", `detail drill drawn by default: ${d.s}`);
    }
  }

  // 课堂补充 with old tags r0 / r1 / t0 maps cleanly via tagAliases
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "passe-compose": {
        updatedAt: T0,
        drills: [
          { id: "od-pc111111", drill: mk("J'ai fini.", [0, 9], "J'ai fini", "r0"), created: T0, updatedAt: T0 },
          { id: "od-pc222222", drill: mk("Elle est partie.", [5, 15], "est partie", "r1"), created: T0, updatedAt: T0 },
          { id: "od-pc333333", drill: mk("J'ai sorti le chien.", [0, 10], "J'ai sorti", "t0"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const mapped = withUserGrammar(grammar, overlayProg).points.find((p) => p.id === "passe-compose")!;
  assert.deepEqual(mapped.drills.slice(-3).map((d) => d.g), ["avoir-basic", "etre-verbs", "trans-avoir"]);

  // Legacy r1 stat fades into etre-verbs over a 20-answer window without mutating old key
  const legacy = { [tagKey("passe-compose", "r1")]: { n: 20, w: 20 } };
  assert.deepEqual(effectiveTagStat(pc, legacy, "etre-verbs"), { n: 20, w: 20 });
  assert.deepEqual(effectiveTagStat(pc, legacy, "r1"), { n: 20, w: 20 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "etre-verbs", ok: true }));
  prog = applyPointRound(prog, "passe-compose", ok(10), "focused", T0);
  const mid = effectiveTagStat(pc, prog.gramTags, "etre-verbs")!;
  assert.equal(mid.n, 20);
  assert.equal(mid.w, 10);
  assert.deepEqual(prog.gramTags![tagKey("passe-compose", "r1")], { n: 20, w: 20 });
  prog = applyPointRound(prog, "passe-compose", ok(10), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(pc, prog.gramTags, "etre-verbs"), prog.gramTags![tagKey("passe-compose", "etre-verbs")]);
});

test("tense-b1 batch: old r/t aliases resolve to rule/pitfall ids and expand their layer", () => {
  const cases: {
    id: string;
    checks: [oldTag: string, targetId: string, expectedSection: string, expectedTier: "core" | "advanced" | "detail", isPitfall?: boolean][];
  }[] = [
    {
      id: "conditionnel",
      checks: [
        ["r0", "cond-regular", "cond-regular", "core"],
        ["r1", "si-hypothese", "si-hypothese", "core"],
        ["r2", "cond-advice-expect", "cond-advice-expect", "advanced"],
        ["t0", "si-no-cond", "si-hypothese", "core", true],
        ["t1", "cond-vs-futur", "cond-vs-futur", "advanced"],
        ["t2", "si-suggest", "si-suggest", "advanced"],
      ],
    },
    {
      id: "cond-incertain",
      checks: [
        ["r0", "incertain-pres", "incertain-pres", "core"],
        ["r1", "incertain-passe", "incertain-passe", "core"],
        ["r2", "incertain-vs-ind", "incertain-vs-ind", "core"],
        ["t0", "incertain-il-parait", "incertain-il-parait", "advanced"],
        ["t1", "incertain-vs-other-cond", "incertain-vs-other-cond", "advanced"],
        ["t2", "incertain-etre-agree", "incertain-etre-agree", "advanced"],
      ],
    },
    {
      id: "subjonctif",
      checks: [
        ["r0", "subj-regular", "subj-regular", "core"],
        ["r1", "subj-core-irreg", "subj-core-irreg", "core"],
        ["r2", "subj-triggers-verbs", "subj-triggers-verbs", "core"],
        ["t0", "subj-vs-esperer-penser", "subj-vs-esperer-penser", "advanced"],
        ["t1", "subj-same-subject", "subj-same-subject", "core"],
        ["t2", "subj-apres-que", "subj-apres-que", "advanced"],
      ],
    },
    {
      id: "plus-que-parfait",
      checks: [
        ["r0", "pqp-formation", "pqp-formation", "core"],
        ["r1", "pqp-before-past", "pqp-before-past", "core"],
        ["r2", "si-pqp", "si-pqp", "core"],
        ["t0", "pqp-before-past", "pqp-before-past", "core"],
        ["t1", "pqp-formation", "pqp-formation", "core"],
        ["t2", "si-no-cond-pqp", "si-pqp", "core", true],
      ],
    },
    {
      id: "gerondif",
      checks: [
        ["r0", "ger-formation", "ger-formation", "core"],
        ["r1", "ger-meanings", "ger-meanings", "core"],
        ["t0", "ger-same-subject", "ger-same-subject", "core"],
        ["t1", "ger-no-inf", "ger-formation", "core", true],
        ["t2", "ger-cer-spell", "ger-cer-spell", "advanced"],
        ["t3", "ger-pronouns", "ger-pronouns", "advanced"],
        ["t4", "ger-vs-ppres", "ger-vs-ppres", "advanced"],
      ],
    },
    {
      id: "modaux",
      checks: [
        ["r0", "devoir-obligation-guess", "devoir-obligation-guess", "core"],
        ["r1", "pouvoir-vs-savoir", "pouvoir-vs-savoir", "core"],
        ["r2", "permission-ability-phrases", "permission-ability-phrases", "advanced"],
        ["r3", "periphrases-stages", "periphrases-stages", "core"],
        ["t0", "venir-de-no-time", "venir-de-no-time", "advanced"],
        ["t1", "en-train-de-no-state", "en-train-de-no-state", "advanced"],
        ["t2", "devoir-pc-ambiguous", "devoir-pc-ambiguous", "advanced"],
        ["t3", "prohibition-vs-unnecessary", "prohibition-vs-unnecessary", "core"],
      ],
    },
  ];
  for (const { id, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, "B1", id);
    for (const [oldTag, targetId, expectedSection, expectedTier, isPitfall] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      if (isPitfall) {
        assert.equal(findPitfallById(pt, oldTag)?.id, targetId, `${id} findPitfallById(${oldTag})`);
        assert.equal(findRuleByTag(pt, oldTag), undefined, `${id} pitfall alias ${oldTag} should not match a rule directly`);
      } else {
        assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
      }
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
});

test("plus-que-parfait: 细节 drills excluded by default, 课堂补充 t0 alias overlay, and r1+t0 dual-alias fade window", () => {
  const pqp = grammar.points.find((p) => p.id === "plus-que-parfait")!;
  const detailCount = pqp.drills.filter((d) => drillTier(pqp, d) === "detail").length;
  assert.equal(detailCount, 10, "plus-que-parfait has 10 effective detail drills");
  assert.equal(countMatchingDrills(pqp, {}, []), pqp.drills.length - detailCount);
  assert.equal(countMatchingDrills(pqp, {}, [], { includeDetail: true }), pqp.drills.length);
  assert.equal(practicableCount(pqp, {}, []), pqp.drills.length - detailCount);
  assert.equal(practicableCount(pqp, {}, [], { includeDetail: true }), pqp.drills.length);
  for (let seed = 1; seed <= 40; seed++) {
    for (const d of pickDrills(pqp, { cards: {} }, 15, seed)) {
      assert.notEqual(drillTier(pqp, d), "detail", `detail drill drawn by default: ${d.s}`);
    }
  }

  // 课堂补充 overlay with legacy t0 alias maps to pqp-before-past without mutating base grammar or overlay
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "plus-que-parfait": {
        updatedAt: T0,
        drills: [
          { id: "od-pqp11111", drill: mk("Quand je suis rentré, il avait fini.", [25, 35], "avait fini", "t0"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const overlaySnap = JSON.stringify(overlayProg.grammarOverlays);
  const mapped = withUserGrammar(grammar, overlayProg).points.find((p) => p.id === "plus-que-parfait")!;
  assert.equal(mapped.drills.at(-1)?.g, "pqp-before-past");
  assert.equal(practicableCount(mapped, {}, []), pqp.drills.length - detailCount + 1);
  assert.equal(JSON.stringify(overlayProg.grammarOverlays), overlaySnap, "overlay input is not mutated");
  assert.equal(grammar.points.find((p) => p.id === "plus-que-parfait")!.drills.length, pqp.drills.length, "cached base grammar is untouched");

  // Dual-alias convergence: r1 and t0 both point to pqp-before-past and pool their legacy stats
  const legacy = {
    [tagKey("plus-que-parfait", "r1")]: { n: 10, w: 6 },
    [tagKey("plus-que-parfait", "t0")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(pqp, legacy, "pqp-before-past"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(pqp, legacy, "r1"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(pqp, legacy, "t0"), { n: 20, w: 10 });

  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "pqp-before-past", ok: true }));
  // After 19 new right answers, 1 slot of the 20-answer window is still filled by combined legacy rate (10/20 = 0.5)
  prog = applyPointRound(prog, "plus-que-parfait", ok(10), "focused", T0);
  prog = applyPointRound(prog, "plus-que-parfait", ok(9), "focused", T0 + 1);
  const at19 = effectiveTagStat(pqp, prog.gramTags, "pqp-before-past")!;
  assert.equal(at19.n, 20);
  assert.equal(at19.w, 0.5);
  assert.deepEqual(prog.gramTags![tagKey("plus-que-parfait", "r1")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("plus-que-parfait", "t0")], { n: 10, w: 4 });

  // After the 20th answer, legacy aliases are completely out while old keys stay untouched
  prog = applyPointRound(prog, "plus-que-parfait", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(pqp, prog.gramTags, "pqp-before-past"), { n: 20, w: 0 });
  assert.deepEqual(effectiveTagStat(pqp, prog.gramTags, "pqp-before-past"), prog.gramTags![tagKey("plus-que-parfait", "pqp-before-past")]);
  assert.deepEqual(prog.gramTags![tagKey("plus-que-parfait", "r1")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("plus-que-parfait", "t0")], { n: 10, w: 4 });
});

test("tense-b2 batch: old r/t aliases resolve to rule/pitfall ids and expand their layer", () => {
  const cases: {
    id: string;
    checks: [oldTag: string, targetId: string, expectedSection: string, expectedTier: "core" | "advanced" | "detail", isPitfall?: boolean][];
  }[] = [
    {
      id: "cond-passe",
      checks: [
        ["r0", "cp-formation", "cp-formation", "core"],
        ["r1", "cp-si-past", "cp-si-past", "core"],
        ["r2", "cp-regret-reproach", "cp-regret-reproach", "core"],
        ["r3", "cp-cond-subjonctif", "cp-cond-subjonctif", "advanced"],
        ["r4", "cp-mixed-hypothese", "cp-mixed-hypothese", "advanced"],
        ["t0", "cp-si-no-cond", "cp-si-past", "core", true],
        ["t1", "cp-si-three", "cp-si-three", "core"],
        ["t2", "cp-aurais-du-vs-ai-du", "cp-aurais-du-vs-ai-du", "advanced"],
        ["t3", "cp-au-cas-ou", "cp-au-cas-ou", "advanced"],
        ["t4", "cp-et-que", "cp-et-que", "detail"],
      ],
    },
    {
      id: "futur-anterieur",
      checks: [
        ["r0", "fa-formation", "fa-formation", "core"],
        ["r1", "fa-time-clause", "fa-time-clause", "core"],
        ["r2", "fa-deadline", "fa-deadline", "core"],
        ["t0", "fa-time-clause", "fa-time-clause", "core"],
        ["t1", "fa-vs-cond-passe", "fa-vs-cond-passe", "advanced"],
        ["t2", "fa-si-boundary", "fa-si-boundary", "advanced"],
      ],
    },
    {
      id: "subj-indicatif",
      checks: [
        ["r0", "mood-ind-certain", "mood-ind-certain", "core"],
        ["r1", "mood-subj-triggers", "mood-subj-triggers", "core"],
        ["r2", "mood-neg-inv-opinion", "mood-neg-inv-opinion", "advanced"],
        ["r3", "mood-dual-meaning", "mood-dual-meaning", "advanced"],
        ["t0", "mood-esperer-souhaiter", "mood-esperer-souhaiter", "advanced"],
        ["t1", "mood-apres-avant-que", "mood-apres-avant-que", "advanced"],
        ["t2", "mood-probable-possible", "mood-probable-possible", "advanced"],
        ["t3", "mood-same-subject", "mood-same-subject", "core"],
        ["t4", "mood-trouver-eval", "mood-trouver-eval", "advanced"],
        ["t5", "mood-past-main", "mood-past-main", "advanced"],
      ],
    },
    {
      id: "subj-passe",
      checks: [
        ["r0", "sp-formation", "sp-formation", "core"],
        ["r1", "sp-triggers", "sp-triggers", "core"],
        ["t0", "sp-anteriority", "sp-anteriority", "core"],
        ["t1", "sp-agreement", "sp-agreement", "advanced"],
        ["t2", "sp-aie-spelling", "sp-aie-spelling", "core"],
      ],
    },
    {
      id: "participe-present",
      checks: [
        ["r0", "ppres-formation", "ppres-formation", "core"],
        ["r1", "ppres-spell-pairs", "ppres-spell-pairs", "advanced"],
        ["r2", "ppres-comp-form", "ppres-comp-form", "core"],
        ["r3", "ppres-clause", "ppres-clause", "advanced"],
        ["t0", "ppres-vs-adj", "ppres-vs-adj", "core"],
        ["t1", "ppres-vs-adj", "ppres-vs-adj", "core"],
        ["t2", "ppres-vs-gerondif", "ppres-vs-gerondif", "advanced"],
        ["t3", "ppres-register-oral", "ppres-register-oral", "advanced"],
        ["t4", "ppres-formal-letters", "ppres-formal-letters", "advanced"],
      ],
    },
    {
      id: "infinitif",
      checks: [
        ["r0", "inf-same-subject", "inf-same-subject", "core"],
        ["r1", "inf-conj-pairs", "inf-conj-pairs", "core"],
        ["r2", "inf-passe", "inf-passe", "core"],
        ["r3", "inf-negation", "inf-negation", "advanced"],
        ["r4", "inf-perception-motion", "inf-perception-motion", "advanced"],
        ["t0", "inf-no-same-que", "inf-same-subject", "core", true],
        ["t1", "inf-opinion-both", "inf-opinion-both", "advanced"],
        ["t2", "inf-il-faut", "inf-il-faut", "core"],
        ["t3", "inf-adj-de", "inf-adj-de", "core"],
      ],
    },
    {
      id: "passe-simple",
      checks: [
        ["r0", "ps-er-a", "ps-er-a", "core"],
        ["r1", "ps-ir-re-i", "ps-ir-re-i", "core"],
        ["r2", "ps-u-type", "ps-u-type", "core"],
        ["r3", "ps-core-irreg", "ps-core-irreg", "core"],
        ["r4", "ps-stem-diff-pp", "ps-stem-diff-pp", "advanced"],
        ["t0", "ps-fut-vs-fit", "ps-fut-vs-fit", "advanced"],
        ["t1", "ps-homographs", "ps-homographs", "advanced"],
        ["t2", "ps-vs-imparfait", "ps-vs-imparfait", "advanced"],
        ["t3", "ps-eut-pron", "ps-eut-pron", "advanced"],
      ],
    },
  ];
  for (const { id, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, "B2", id);
    for (const [oldTag, targetId, expectedSection, expectedTier, isPitfall] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      if (isPitfall) {
        assert.equal(findPitfallById(pt, oldTag)?.id, targetId, `${id} findPitfallById(${oldTag})`);
        assert.equal(findRuleByTag(pt, oldTag), undefined, `${id} pitfall alias ${oldTag} should not match a rule directly`);
      } else {
        assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
      }
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
});

test("futur-anterieur: 细节 drills excluded by default, 课堂补充 t0/r1 overlay mapping, r1+t0 dual-alias 19→20 fade window, and canonical sprint write", () => {
  const fa = grammar.points.find((p) => p.id === "futur-anterieur")!;
  const detailCount = fa.drills.filter((d) => drillTier(fa, d) === "detail").length;
  assert.equal(detailCount, 10, "futur-anterieur has 10 effective detail drills");
  assert.equal(countMatchingDrills(fa, {}, []), fa.drills.length - detailCount);
  assert.equal(countMatchingDrills(fa, {}, [], { includeDetail: true }), fa.drills.length);
  assert.equal(practicableCount(fa, {}, []), fa.drills.length - detailCount);
  assert.equal(practicableCount(fa, {}, [], { includeDetail: true }), fa.drills.length);
  for (let seed = 1; seed <= 40; seed++) {
    for (const d of pickDrills(fa, { cards: {} }, 15, seed)) {
      assert.notEqual(drillTier(fa, d), "detail", `detail drill drawn by default: ${d.s}`);
    }
  }

  // 课堂补充 overlay with legacy t0 alias maps to fa-time-clause and matches both r1 and fa-time-clause filters
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "futur-anterieur": {
        updatedAt: T0,
        drills: [
          { id: "od-fa111111", drill: mk("Dès que tu auras fini, appelle-moi.", [11, 21], "auras fini", "t0"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const overlaySnap = JSON.stringify(overlayProg.grammarOverlays);
  const mapped = withUserGrammar(grammar, overlayProg).points.find((p) => p.id === "futur-anterieur")!;
  const added = mapped.drills.at(-1)!;
  assert.equal(added.g, "fa-time-clause");
  assert.equal(matchesFilter(mapped, added, { tag: "r1" }), true);
  assert.equal(matchesFilter(mapped, added, { tag: "fa-time-clause" }), true);
  assert.equal(practicableCount(mapped, {}, []), fa.drills.length - detailCount + 1);
  assert.equal(JSON.stringify(overlayProg.grammarOverlays), overlaySnap, "overlay input is not mutated");
  assert.equal(grammar.points.find((p) => p.id === "futur-anterieur")!.drills.length, fa.drills.length, "cached base grammar is untouched");

  // Dual-alias convergence: r1 and t0 both point to fa-time-clause and pool their legacy stats
  const legacy = {
    [tagKey("futur-anterieur", "r1")]: { n: 10, w: 6 },
    [tagKey("futur-anterieur", "t0")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(fa, legacy, "fa-time-clause"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(fa, legacy, "r1"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(fa, legacy, "t0"), { n: 20, w: 10 });

  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "fa-time-clause", ok: true }));
  // After 19 new right answers, 1 slot of the 20-answer window is still filled by combined legacy rate (10/20 = 0.5)
  prog = applyPointRound(prog, "futur-anterieur", ok(10), "focused", T0);
  prog = applyPointRound(prog, "futur-anterieur", ok(9), "focused", T0 + 1);
  const at19 = effectiveTagStat(fa, prog.gramTags, "fa-time-clause")!;
  assert.equal(at19.n, 20);
  assert.equal(at19.w, 0.5);
  assert.deepEqual(prog.gramTags![tagKey("futur-anterieur", "r1")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("futur-anterieur", "t0")], { n: 10, w: 4 });

  // After the 20th answer, legacy aliases are completely out while old keys stay untouched
  prog = applyPointRound(prog, "futur-anterieur", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(fa, prog.gramTags, "fa-time-clause"), { n: 20, w: 0 });
  assert.deepEqual(effectiveTagStat(fa, prog.gramTags, "fa-time-clause"), prog.gramTags![tagKey("futur-anterieur", "fa-time-clause")]);
  assert.deepEqual(prog.gramTags![tagKey("futur-anterieur", "r1")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("futur-anterieur", "t0")], { n: 10, w: 4 });

  // Sprint answers write canonical semantic keys
  const sprint = applySprintResult(emptyProgress("t"), [{ point: "futur-anterieur", tag: "fa-time-clause", ok: false }], T0);
  assert.deepEqual(sprint.gramTags?.["futur-anterieur|fa-time-clause"], { n: 1, w: 1 });
});

test("determiner batch (Batch 4): old r/t aliases resolve to rule or pitfall ids and expand their layer", () => {
  const cases: {
    id: string;
    level: "A1" | "B1" | "B2";
    checks: [oldTag: string, targetId: string, expectedSection: string, expectedTier: "core" | "advanced" | "detail", isPitfall?: boolean][];
  }[] = [
    {
      id: "art-gender",
      level: "A1",
      checks: [
        ["r0", "articles-basic", "articles-basic", "core"],
        ["r1", "suffix-tendencies", "suffix-tendencies", "core"],
        ["t0", "exc-age-fem", "exc-age-fem", "advanced"],
        ["t1", "homonym-gender", "homonym-gender", "advanced"],
        ["t2", "hidden-gender-l", "hidden-gender-l", "advanced"],
      ],
    },
    {
      id: "contraction",
      level: "A1",
      checks: [
        ["r0", "a-contract", "a-contract", "core"],
        ["r1", "de-contract", "de-contract", "core"],
        ["r2", "partitif-vs-contract", "partitif-vs-contract", "core"],
        ["t0", "no-raw-a-le-de-le", "a-contract", "core", true],
        ["t1", "pronoun-no-contract", "pronoun-no-contract", "advanced"],
        ["t2", "negation-de-vs-contract", "negation-de-vs-contract", "advanced"],
      ],
    },
    {
      id: "adj-agree",
      level: "A1",
      checks: [
        ["r0", "adj-regular", "adj-regular", "core"],
        ["r1", "adj-suffix-families", "adj-suffix-families", "core"],
        ["r2", "adj-bel-nouvel-vieil", "adj-bel-nouvel-vieil", "core"],
        ["t0", "adj-mixed-gender", "adj-mixed-gender", "core"],
        ["t1", "adj-color-invar", "adj-color-invar", "advanced"],
      ],
    },
    {
      id: "partitif",
      level: "A1",
      checks: [
        ["r0", "partitif-forms", "partitif-forms", "core"],
        ["r1", "negation-de", "negation-de", "core"],
        ["r2", "preference-def", "preference-def", "core"],
        ["r3", "zero-article-fixed", "zero-article-fixed", "advanced"],
        ["t0", "etre-neg-keep", "etre-neg-keep", "advanced"],
        ["t1", "faire-jouer-partitif", "faire-jouer-partitif", "advanced"],
        ["t2", "adj-before-plural-de", "adj-before-plural-de", "advanced"],
        ["t3", "besoin-envie-de", "besoin-envie-de", "advanced"],
      ],
    },
    {
      id: "pluriel",
      level: "A1",
      checks: [
        ["r0", "pl-regular-sxz", "pl-regular-sxz", "core"],
        ["r1", "pl-eau-au-eu", "pl-eau-au-eu", "core"],
        ["r2", "pl-al-aux", "pl-al-aux", "core"],
        ["r3", "pl-ou-seven-x", "pl-ou-seven-x", "advanced"],
        ["t0", "pl-fem-adj-regular", "pl-fem-adj-regular", "advanced"],
        ["t1", "pl-surnames", "pl-surnames", "advanced"],
        ["t2", "pl-article-sound", "pl-article-sound", "core"],
      ],
    },
    {
      id: "adj-place",
      level: "B1",
      checks: [
        ["r0", "adj-after-default", "adj-after-default", "core"],
        ["r1", "adj-before-bags", "adj-before-bags", "core"],
        ["r2", "adj-meaning-shift", "adj-meaning-shift", "core"],
        ["r3", "adj-dernier-prochain", "adj-dernier-prochain", "advanced"],
        ["r4", "adj-before-elision", "adj-before-elision", "advanced"],
        ["t0", "adj-two-around", "adj-two-around", "core"],
        ["t1", "adj-subjective-front", "adj-subjective-front", "advanced"],
        ["t2", "adj-differents-divers", "adj-differents-divers", "advanced"],
      ],
    },
    {
      id: "accord-pp",
      level: "B2",
      checks: [
        ["r0", "pp-etre-passive", "pp-etre-passive", "core"],
        ["r1", "pp-avoir-cod", "pp-avoir-cod", "core"],
        ["r2", "pp-pronominal-cod-coi", "pp-pronominal-cod-coi", "core"],
        ["t0", "pp-en-invar", "pp-en-invar", "advanced"],
        ["t1", "pp-fait-inf-invar", "pp-fait-inf-invar", "advanced"],
        ["t2", "pp-coi-no-agree", "pp-coi-no-agree", "core"],
        ["t3", "pp-audible-fem", "pp-audible-fem", "advanced"],
        ["t4", "pp-se-coi-rendre-compte", "pp-pronominal-cod-coi", "core", true],
      ],
    },
    {
      id: "proportion",
      level: "B2",
      checks: [
        ["r0", "prop-fractions-pct", "prop-fractions-pct", "core"],
        ["r1", "prop-approx-words", "prop-approx-words", "core"],
        ["r2", "prop-verb-agree", "prop-verb-agree", "core"],
        ["r3", "prop-change-de-a", "prop-change-de-a", "core"],
        ["t0", "prop-plupart-det", "prop-plupart-det", "advanced"],
        ["t1", "prop-million-vs-mille", "prop-million-vs-mille", "advanced"],
        ["t2", "prop-change-de-a", "prop-change-de-a", "core"],
        ["t3", "prop-decimals-format", "prop-decimals-format", "advanced"],
      ],
    },
    {
      id: "articles-nuances",
      level: "B2",
      checks: [
        ["r0", "art-de-bare-vs-def", "art-de-bare-vs-def", "core"],
        ["r1", "art-noun-de-noun", "art-noun-de-noun", "core"],
        ["r2", "art-zero-structures", "art-zero-structures", "core"],
        ["r3", "art-generic-choice", "art-generic-choice", "core"],
        ["r4", "art-body-and-price", "art-body-and-price", "advanced"],
        ["t0", "art-neg-keep", "art-neg-keep", "advanced"],
        ["t1", "art-besoin-envie-de", "art-besoin-envie-de", "advanced"],
        ["t2", "art-adj-plural-de", "art-adj-plural-de", "advanced"],
        ["t3", "art-des-two-origins", "art-des-two-origins", "advanced"],
      ],
    },
  ];
  for (const { id, level, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, level, id);
    for (const [oldTag, targetId, expectedSection, expectedTier, isPitfall] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      if (isPitfall) {
        assert.equal(findPitfallById(pt, oldTag)?.id, targetId, `${id} findPitfallById(${oldTag})`);
        assert.equal(findRuleByTag(pt, oldTag), undefined, `${id} pitfall alias ${oldTag} should not match a rule directly`);
      } else {
        assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
      }
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
});

test("determiner batch runtime: accord-pp 细节 exclusion & named pitfall overlay mapping, proportion dual-alias r3+t2 convergence", () => {
  const app = grammar.points.find((p) => p.id === "accord-pp")!;
  const detailCount = app.drills.filter((d) => drillTier(app, d) === "detail").length;
  assert.equal(detailCount, 17, "accord-pp has 17 detail drills (2 inherited + 15 coverage detail drills)");
  assert.equal(countMatchingDrills(app, {}, []), app.drills.length - detailCount);
  assert.equal(countMatchingDrills(app, {}, [], { includeDetail: true }), app.drills.length);
  for (let seed = 1; seed <= 40; seed++) {
    for (const d of pickDrills(app, { cards: {} }, 15, seed)) {
      assert.notEqual(drillTier(app, d), "detail", `detail drill drawn by default: ${d.s}`);
    }
  }
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "accord-pp": {
        updatedAt: T0,
        drills: [
          { id: "od-ap111111", drill: mk("Elle s'est rendu compte de son erreur.", [11, 16], "rendu", "t4"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const mapped = withUserGrammar(grammar, overlayProg).points.find((p) => p.id === "accord-pp")!;
  const added = mapped.drills.at(-1)!;
  assert.equal(added.g, "pp-se-coi-rendre-compte");
  assert.equal(matchesFilter(mapped, added, { tag: "t4" }), true);
  assert.equal(matchesFilter(mapped, added, { tag: "pp-se-coi-rendre-compte" }), true);

  // proportion dual-alias: r3 and t2 both converge onto prop-change-de-a
  const prop = grammar.points.find((p) => p.id === "proportion")!;
  const legacy = {
    [tagKey("proportion", "r3")]: { n: 10, w: 6 },
    [tagKey("proportion", "t2")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(prop, legacy, "prop-change-de-a"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(prop, legacy, "r3"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(prop, legacy, "t2"), { n: 20, w: 10 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "prop-change-de-a", ok: true }));
  prog = applyPointRound(prog, "proportion", ok(10), "focused", T0);
  prog = applyPointRound(prog, "proportion", ok(9), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(prop, prog.gramTags, "prop-change-de-a"), { n: 20, w: 0.5 });
  prog = applyPointRound(prog, "proportion", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(prop, prog.gramTags, "prop-change-de-a"), { n: 20, w: 0 });
  const sprint = applySprintResult(emptyProgress("t"), [{ point: "accord-pp", tag: "pp-fait-inf-invar", ok: false }], T0);
  assert.deepEqual(sprint.gramTags?.["accord-pp|pp-fait-inf-invar"], { n: 1, w: 1 });
});

test("pronoun batch (Batch 5) tiered points: tagAliases, sectionForTag, tagTier, tierForSection, traps anchor", () => {
  const cases: { id: string; level: string; checks: [string, string, string, "core" | "advanced" | "detail"][] }[] = [
    {
      id: "poss-dem",
      level: "A1",
      checks: [
        ["r0", "poss-adj-basic", "poss-adj-basic", "core"],
        ["r1", "poss-pron-basic", "poss-pron-basic", "advanced"],
        ["r2", "dem-adj-forms", "dem-adj-forms", "core"],
        ["r3", "dem-pron-celui", "dem-pron-celui", "core"],
        ["t0", "poss-adj-basic", "poss-adj-basic", "core"],
        ["t1", "poss-adj-leur", "poss-adj-leur", "core"],
        ["t2", "poss-pron-contract", "poss-pron-contract", "advanced"],
        ["t3", "poss-pron-basic", "poss-pron-basic", "advanced"],
        ["t4", "poss-body-def", "poss-body-def", "advanced"],
        ["t5", "dem-time-ci-la", "dem-time-ci-la", "advanced"],
        ["t6", "poss-on-chacun", "poss-on-chacun", "advanced"],
      ],
    },
    {
      id: "toniques",
      level: "A1",
      checks: [
        ["r0", "ton-after-prep", "ton-after-prep", "core"],
        ["r1", "ton-emphasis-standalone", "ton-emphasis-standalone", "core"],
        ["r2", "ton-aussi-non-plus", "ton-aussi-non-plus", "advanced"],
        ["r3", "ton-penser-a", "ton-penser-a", "advanced"],
        ["t0", "ton-after-prep", "ton-after-prep", "core"],
        ["t1", "ton-eux-elles", "ton-eux-elles", "core"],
        ["t2", "ton-soi-generic", "ton-soi-generic", "advanced"],
      ],
    },
    {
      id: "pronoms-objet",
      level: "A2",
      checks: [
        ["r0", "obj-cod-basic", "obj-cod-basic", "core"],
        ["r1", "obj-coi-basic", "obj-coi-basic", "core"],
        ["r2", "obj-place-simple-compound", "obj-place-simple-compound", "core"],
        ["t0", "obj-cod-traps", "obj-cod-traps", "advanced"],
        ["t1", "obj-coi-basic", "obj-coi-basic", "core"],
        ["t2", "obj-penser-a-tonic", "obj-penser-a-tonic", "advanced"],
        ["t3", "obj-generic-ca", "obj-generic-ca", "advanced"],
        ["t4", "obj-coi-special-verbs", "obj-coi-special-verbs", "advanced"],
      ],
    },
    {
      id: "y-en",
      level: "A2",
      checks: [
        ["r0", "y-place-and-a-thing", "y-place-and-a-thing", "core"],
        ["r1", "en-de-partitif-place", "en-de-partitif-place", "core"],
        ["r2", "yen-clause-neutral", "yen-clause-neutral", "advanced"],
        ["t0", "y-no-person", "y-no-person", "advanced"],
        ["t1", "en-person-boundary", "en-person-boundary", "advanced"],
        ["t2", "yen-position-neg", "yen-position-neg", "core"],
        ["t3", "yen-imperatif-s", "yen-imperatif-s", "advanced"],
        ["t4", "yen-il-y-en-a", "yen-il-y-en-a", "advanced"],
        ["t5", "en-quantity-un", "en-quantity-un", "core"],
      ],
    },
    {
      id: "pronominaux",
      level: "A2",
      checks: [
        ["r0", "pron-forms-meanings", "pron-forms-meanings", "core"],
        ["r1", "pron-pc-etre-neg", "pron-pc-etre-neg", "core"],
        ["r2", "pron-imperatif", "pron-imperatif", "core"],
        ["t0", "pron-infinitive-match", "pron-infinitive-match", "core"],
        ["t1", "pron-pp-coi-no-agree", "pron-pp-coi-no-agree", "advanced"],
        ["t2", "pron-pp-post-cod", "pron-pp-post-cod", "advanced"],
        ["t3", "pron-body-def", "pron-body-def", "advanced"],
      ],
    },
    {
      id: "relatifs",
      level: "B1",
      checks: [
        ["r0", "rel-qui-subject", "rel-qui-subject", "core"],
        ["r1", "rel-que-cod", "rel-que-cod", "core"],
        ["r2", "rel-dont-de", "rel-dont-de", "core"],
        ["r3", "rel-ou-place", "rel-ou-place", "core"],
        ["t0", "rel-ou-time", "rel-ou-time", "core"],
        ["t1", "rel-qui-subject", "rel-qui-subject", "core"],
        ["t2", "rel-que-pp-agree", "rel-que-pp-agree", "advanced"],
        ["t3", "rel-facon-dont", "rel-facon-dont", "advanced"],
        ["t4", "rel-dont-among", "rel-dont-among", "advanced"],
        ["t5", "rel-inversion", "rel-inversion", "advanced"],
      ],
    },
    {
      id: "double-pronoms",
      level: "B1",
      checks: [
        ["r0", "dp-before-12-and-3", "dp-before-12-and-3", "core"],
        ["r1", "dp-imperatif-aff", "dp-imperatif-aff", "core"],
        ["r2", "dp-imperatif-neg", "dp-imperatif-neg", "core"],
        ["t0", "dp-before-3-and-3", "dp-before-3-and-3", "core"],
        ["t1", "dp-y-en-order", "dp-y-en-order", "advanced"],
        ["t2", "dp-forbidden-combo", "dp-forbidden-combo", "advanced"],
      ],
    },
    {
      id: "indefinis",
      level: "B1",
      checks: [
        ["r0", "indef-tout-adj", "indef-tout-adj", "core"],
        ["r1", "indef-chaque-chacun", "indef-chaque-chacun", "core"],
        ["r2", "indef-quelques-plusieurs", "indef-quelques-plusieurs", "core"],
        ["r3", "indef-aucun-personne-rien", "indef-aucun-personne-rien", "core"],
        ["r4", "indef-quelquun-de-adj", "indef-quelquun-de-adj", "core"],
        ["r5", "indef-nimporte-nulle-part", "indef-nimporte-nulle-part", "advanced"],
        ["t0", "indef-chaque-chacun", "indef-chaque-chacun", "core"],
        ["t1", "indef-aucun-personne-rien", "indef-aucun-personne-rien", "core"],
        ["t2", "indef-tous-pronunciation", "indef-tous-pronunciation", "advanced"],
        ["t3", "indef-quelques-plusieurs", "indef-quelques-plusieurs", "core"],
        ["t4", "indef-autre-dautres", "indef-autre-dautres", "advanced"],
        ["t5", "indef-tout-pron", "indef-tout-pron", "core"],
      ],
    },
    {
      id: "relatifs-composes",
      level: "B2",
      checks: [
        ["r0", "rc-prep-lequel", "rc-prep-lequel", "core"],
        ["r1", "rc-contract-a-de", "rc-contract-a-de", "core"],
        ["r2", "rc-ce-qui-que-dont", "rc-ce-qui-que-dont", "core"],
        ["r3", "rc-clause-antecedent", "rc-clause-antecedent", "advanced"],
        ["t0", "rc-prep-phrase-duquel", "rc-prep-phrase-duquel", "core"],
        ["t1", "rc-contract-a-de", "rc-contract-a-de", "core"],
        ["t2", "rc-prep-lequel", "rc-prep-lequel", "core"],
        ["t3", "rc-person-vs-thing", "rc-person-vs-thing", "advanced"],
        ["t4", "rc-parmi-entre-lesquels", "rc-parmi-entre-lesquels", "advanced"],
      ],
    },
  ];
  for (const { id, level, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, level, id);
    for (const [oldTag, targetId, expectedSection, expectedTier] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
});

test("pronoun batch runtime: double-pronoms r1 deep link & drop, relatifs-composes & poss-dem detail exclusion, dual-alias r0+t0 convergence", () => {
  // double-pronoms: r1 deep-link resolves to dp-imperatif-aff; dropped ambiguous gender drill is absent
  // Coverage pronoun-5a batch adds 45 new drills (90 + 45 = 135).
  const dp = grammar.points.find((p) => p.id === "double-pronoms")!;
  assert.equal(sectionForTag(dp, "r1"), "dp-imperatif-aff");
  assert.equal(dp.drills.length, 135);
  assert.equal(
    dp.drills.some((d) => d.s === "Il me lui a présenté au festival."),
    false,
    "ambiguous gender drill double-pronoms[74] must stay dropped",
  );

  // relatifs-composes: 18 detail drills across the 5 detail rules (rc-indirect-q-quoi 5, rc-chez-lequel 3, rc-lequel-subject-literary 3, rc-noun-inversion 3, rc-mood-boundary 4; 5+3+3+3+4=18) excluded by default, restored with includeDetail
  const rc = grammar.points.find((p) => p.id === "relatifs-composes")!;
  const rcDetail = rc.drills.filter((d) => drillTier(rc, d) === "detail");
  assert.equal(rcDetail.length, 18);
  assert.deepEqual(
    [...new Set(rcDetail.map((d) => d.g))].sort(),
    ["rc-chez-lequel", "rc-indirect-q-quoi", "rc-lequel-subject-literary", "rc-mood-boundary", "rc-noun-inversion"],
  );
  assert.equal(countMatchingDrills(rc, {}, []), rc.drills.length - 18);
  assert.equal(countMatchingDrills(rc, {}, [], { includeDetail: true }), rc.drills.length);
  for (let seed = 1; seed <= 40; seed++) {
    for (const d of pickDrills(rc, { cards: {} }, 15, seed)) {
      assert.notEqual(drillTier(rc, d), "detail", `rc detail drill drawn by default: ${d.s}`);
    }
  }
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "relatifs-composes": {
        updatedAt: T0,
        drills: [
          { id: "od-rc111111", drill: mk("Le bureau à côté duquel je travaille est calme.", [17, 23], "duquel", "t0"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const mappedRc = withUserGrammar(grammar, overlayProg).points.find((p) => p.id === "relatifs-composes")!;
  const addedRc = mappedRc.drills.at(-1)!;
  assert.equal(addedRc.g, "rc-prep-phrase-duquel");
  assert.equal(matchesFilter(mappedRc, addedRc, { tag: "t0" }), true);
  assert.equal(matchesFilter(mappedRc, addedRc, { tag: "rc-prep-phrase-duquel" }), true);

  // poss-dem (A1 point): 17 detail drills (4 detail rules) excluded by default + dual-alias r0+t0 convergence
  const pd = grammar.points.find((p) => p.id === "poss-dem")!;
  const pdDetail = pd.drills.filter((d) => drillTier(pd, d) === "detail");
  assert.equal(pdDetail.length, 17);
  assert.equal(pdDetail[0].g, "poss-dem-h-aspire");
  assert.deepEqual(
    [...new Set(pdDetail.map((d) => d.g))],
    ["poss-dem-h-aspire", "poss-emphatic-a-moi", "dem-celui-ci-la-literary", "poss-literary-idioms"],
  );
  assert.equal(countMatchingDrills(pd, {}, []), pd.drills.length - 17);
  assert.equal(countMatchingDrills(pd, {}, [], { includeDetail: true }), pd.drills.length);
  const legacy = {
    [tagKey("poss-dem", "r0")]: { n: 10, w: 6 },
    [tagKey("poss-dem", "t0")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(pd, legacy, "poss-adj-basic"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(pd, legacy, "r0"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(pd, legacy, "t0"), { n: 20, w: 10 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "poss-adj-basic", ok: true }));
  prog = applyPointRound(prog, "poss-dem", ok(10), "focused", T0);
  prog = applyPointRound(prog, "poss-dem", ok(9), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(pd, prog.gramTags, "poss-adj-basic"), { n: 20, w: 0.5 });
  prog = applyPointRound(prog, "poss-dem", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(pd, prog.gramTags, "poss-adj-basic"), { n: 20, w: 0 });
  const sprint = applySprintResult(emptyProgress("t"), [{ point: "double-pronoms", tag: "dp-forbidden-combo", ok: false }], T0);
  assert.deepEqual(sprint.gramTags?.["double-pronoms|dp-forbidden-combo"], { n: 1, w: 1 });
});

test("syntax-1 batch (Batch 6) tiered points: tagAliases, sectionForTag, tagTier, tierForSection, traps anchor", () => {
  const cases: { id: string; level: string; checks: [string, string, string, "core" | "advanced" | "detail"][] }[] = [
    {
      id: "negation",
      level: "A1",
      checks: [
        ["r0", "neg-simple-tense", "neg-simple-tense", "core"],
        ["r1", "neg-compound-tense", "neg-compound-tense", "core"],
        ["r2", "neg-pronoun-order", "neg-pronoun-order", "advanced"],
        ["r3", "neg-personne-aucun-pos", "neg-personne-aucun-pos", "advanced"],
        ["t0", "neg-article-de", "neg-article-de", "core"],
        ["t1", "neg-infinitive", "neg-infinitive", "core"],
        ["t2", "neg-register-ne", "neg-register-ne", "advanced"],
        ["t3", "neg-que-ni-bridge", "neg-que-ni-bridge", "advanced"],
        ["t4", "neg-chain-and-encore", "neg-chain-and-encore", "advanced"],
      ],
    },
    {
      id: "cest-ilest",
      level: "A1",
      checks: [
        ["r0", "ci-cest-det-noun", "ci-cest-det-noun", "core"],
        ["r1", "ci-ilest-adj-job", "ci-ilest-adj-job", "core"],
        ["r2", "ci-cest-comment", "ci-cest-comment", "core"],
        ["r3", "ci-time-date", "ci-time-date", "core"],
        ["r4", "ci-il-y-a-voila", "ci-il-y-a-voila", "core"],
        ["t0", "ci-ilest-adj-job", "ci-ilest-adj-job", "core"],
        ["t1", "ci-job-modified", "ci-job-modified", "advanced"],
        ["t2", "ci-cest-comment", "ci-cest-comment", "core"],
        ["t3", "ci-job-category", "ci-job-category", "advanced"],
        ["t4", "ci-weather-il-fait", "ci-weather-il-fait", "advanced"],
      ],
    },
    {
      id: "passif",
      level: "B1",
      checks: [
        ["r0", "passif-formation", "passif-formation", "core"],
        ["r1", "passif-agent-par", "passif-agent-par", "core"],
        ["r2", "passif-alternatives", "passif-alternatives", "core"],
        ["t0", "passif-pc-a-ete", "passif-pc-a-ete", "core"],
        ["t1", "passif-no-coi", "passif-no-coi", "advanced"],
        ["t2", "passif-vs-etre-pc", "passif-vs-etre-pc", "advanced"],
        ["t3", "passif-agent-pronoun", "passif-agent-pronoun", "advanced"],
        ["t4", "passif-modal-inf", "passif-modal-inf", "advanced"],
      ],
    },
    {
      id: "interrogation",
      level: "B1",
      checks: [
        ["r0", "int-three-registers", "int-three-registers", "core"],
        ["r1", "int-inv-t-euphonique", "int-inv-t-euphonique", "core"],
        ["r2", "int-qui-que-quoi", "int-qui-que-quoi", "core"],
        ["r3", "int-quel-lequel", "int-quel-lequel", "core"],
        ["r4", "int-exclam-basic", "int-exclam-basic", "advanced"],
        ["t0", "int-three-registers", "int-three-registers", "core"],
        ["t1", "int-qui-que-quoi", "int-qui-que-quoi", "core"],
        ["t2", "int-prep-and-quoi", "int-prep-and-quoi", "core"],
        ["t3", "int-lequel-contract", "int-lequel-contract", "advanced"],
        ["t4", "int-indirect-q", "int-indirect-q", "core"],
      ],
    },
    {
      id: "restriction",
      level: "B1",
      checks: [
        ["r0", "rest-ne-que-pos", "rest-ne-que-pos", "core"],
        ["r1", "rest-ne-faire-que", "rest-ne-faire-que", "advanced"],
        ["r2", "rest-ni-ni-basic", "rest-ni-ni-basic", "core"],
        ["t0", "rest-ne-que-article", "rest-ne-que-article", "core"],
        ["t1", "rest-ni-ni-basic", "rest-ni-ni-basic", "core"],
        ["t2", "rest-ni-ni-article", "rest-ni-ni-article", "core"],
        ["t3", "rest-subject-seul", "rest-subject-seul", "advanced"],
      ],
    },
    {
      id: "passif-autres",
      level: "B2",
      checks: [
        ["r0", "pa-on-active", "pa-on-active", "core"],
        ["r1", "pa-pronominal-passive", "pa-pronominal-passive", "core"],
        ["r2", "pa-se-faire-laisser", "pa-se-faire-laisser", "core"],
        ["r3", "pa-coi-no-passive", "pa-coi-no-passive", "core"],
        ["r4", "pa-agent-de", "pa-agent-de", "advanced"],
        ["t0", "pa-se-faire-invar", "pa-se-faire-invar", "advanced"],
        ["t1", "pa-pronominal-passive", "pa-pronominal-passive", "core"],
        ["t2", "pa-on-active", "pa-on-active", "core"],
        ["t3", "pa-pronominal-modal", "pa-pronominal-modal", "advanced"],
      ],
    },
    {
      id: "negation-nuances",
      level: "B2",
      checks: [
        ["r0", "nn-strengthen-weaken", "nn-strengthen-weaken", "core"],
        ["r1", "nn-correlatives", "nn-correlatives", "core"],
        ["r2", "nn-chain-position", "nn-chain-position", "core"],
        ["r3", "nn-ne-expletif-subj", "nn-ne-expletif-subj", "advanced"],
        ["r4", "nn-ne-alone", "nn-ne-alone", "advanced"],
        ["t0", "nn-ne-expletif-subj", "nn-ne-expletif-subj", "advanced"],
        ["t1", "nn-register-ne", "nn-register-ne", "advanced"],
        ["t2", "nn-plus-pronunciation", "nn-plus-pronunciation", "advanced"],
        ["t3", "nn-pas-de-ni-de", "nn-pas-de-ni-de", "advanced"],
      ],
    },
  ];
  for (const { id, level, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, level, id);
    for (const [oldTag, targetId, expectedSection, expectedTier] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
});

test("syntax-1 batch runtime: detail exclusion across Batch 6, 课堂补充 overlay mapping, dual-alias fade window, and canonical sprint write", () => {
  // Expected detail drill counts across all 7 syntax-1 points
  const expectedDetail: Record<string, number> = {
    negation: 8,
    "cest-ilest": 6,
    passif: 8,
    interrogation: 7,
    restriction: 16,
    "passif-autres": 24,
    "negation-nuances": 20,
  };
  for (const [id, wantDetail] of Object.entries(expectedDetail)) {
    const pt = grammar.points.find((p) => p.id === id)!;
    const det = pt.drills.filter((d) => drillTier(pt, d) === "detail");
    assert.equal(det.length, wantDetail, `${id}: expected ${wantDetail} detail drills, got ${det.length}`);
    assert.equal(countMatchingDrills(pt, {}, []), pt.drills.length - wantDetail, `${id}: default count excludes detail`);
    assert.equal(countMatchingDrills(pt, {}, [], { includeDetail: true }), pt.drills.length, `${id}: includeDetail restores all`);
    if (wantDetail > 0) {
      for (let seed = 1; seed <= 40; seed++) {
        for (const d of pickDrills(pt, { cards: {} }, 15, seed)) {
          assert.notEqual(drillTier(pt, d), "detail", `${id}: detail drill drawn by default: ${d.s}`);
        }
      }
    }
  }

  // 课堂补充 overlay mapping on interrogation (t4 -> int-indirect-q) and negation (t0 -> neg-article-de)
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      interrogation: {
        updatedAt: T0,
        drills: [
          { id: "od-int11111", drill: mk("Dis-moi ce que tu veux.", [8, 14], "ce que", "t4"), created: T0, updatedAt: T0 },
        ],
      },
      negation: {
        updatedAt: T0,
        drills: [
          { id: "od-neg11111", drill: mk("Je n'ai pas de temps.", [12, 14], "de", "t0"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const overlaySnap = JSON.stringify(overlayProg.grammarOverlays);
  const fullWithOverlay = withUserGrammar(grammar, overlayProg);
  const mappedInt = fullWithOverlay.points.find((p) => p.id === "interrogation")!;
  const addedInt = mappedInt.drills.at(-1)!;
  assert.equal(addedInt.g, "int-indirect-q");
  assert.equal(matchesFilter(mappedInt, addedInt, { tag: "t4" }), true);
  assert.equal(matchesFilter(mappedInt, addedInt, { tag: "int-indirect-q" }), true);
  const mappedNeg = fullWithOverlay.points.find((p) => p.id === "negation")!;
  assert.equal(mappedNeg.drills.at(-1)?.g, "neg-article-de");
  assert.equal(JSON.stringify(overlayProg.grammarOverlays), overlaySnap, "overlay input is not mutated");

  // Dual-alias 20-answer fade window on negation-nuances (r3 + t0 -> nn-ne-expletif-subj)
  const nn = grammar.points.find((p) => p.id === "negation-nuances")!;
  const legacy = {
    [tagKey("negation-nuances", "r3")]: { n: 10, w: 6 },
    [tagKey("negation-nuances", "t0")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(nn, legacy, "nn-ne-expletif-subj"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(nn, legacy, "r3"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(nn, legacy, "t0"), { n: 20, w: 10 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "nn-ne-expletif-subj", ok: true }));
  prog = applyPointRound(prog, "negation-nuances", ok(10), "focused", T0);
  prog = applyPointRound(prog, "negation-nuances", ok(9), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(nn, prog.gramTags, "nn-ne-expletif-subj"), { n: 20, w: 0.5 });
  prog = applyPointRound(prog, "negation-nuances", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(nn, prog.gramTags, "nn-ne-expletif-subj"), { n: 20, w: 0 });
  assert.deepEqual(prog.gramTags![tagKey("negation-nuances", "r3")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("negation-nuances", "t0")], { n: 10, w: 4 });

  // Canonical sprint write for Batch 6 tags
  const sprint = applySprintResult(
    emptyProgress("t"),
    [
      { point: "interrogation", tag: "int-indirect-q", ok: false },
      { point: "passif-autres", tag: "pa-se-voir", ok: true },
    ],
    T0,
  );
  assert.deepEqual(sprint.gramTags?.["interrogation|int-indirect-q"], { n: 1, w: 1 });
  assert.deepEqual(sprint.gramTags?.["passif-autres|pa-se-voir"], { n: 1, w: 0 });
});

test("syntax-2 batch (Batch 7) tiered points: all 42 tagAliases, sectionForTag, tagTier, tierForSection, traps anchor", () => {
  const cases: { id: string; checks: [string, string, string, "core" | "advanced" | "detail"][] }[] = [
    {
      id: "mise-en-relief",
      checks: [
        ["r0", "mr-cest-qui", "mr-cest-qui", "core"],
        ["r1", "mr-prep-fronted", "mr-prep-fronted", "core"],
        ["r2", "mr-ce-qui-que", "mr-ce-qui-que", "core"],
        ["r3", "mr-dislocation", "mr-dislocation", "advanced"],
        ["r4", "mr-voila-duree", "mr-voila-duree", "advanced"],
        ["t0", "mr-cest-qui", "mr-cest-qui", "core"],
        ["t1", "mr-cest-que", "mr-cest-que", "core"],
        ["t2", "mr-prep-fronted", "mr-prep-fronted", "core"],
        ["t3", "mr-ce-dont-a-quoi", "mr-ce-dont-a-quoi", "advanced"],
      ],
    },
    {
      id: "nominalisation",
      checks: [
        ["r0", "nom-verb-suffixes", "nom-verb-suffixes", "core"],
        ["r1", "nom-verb-irregular", "nom-verb-irregular", "core"],
        ["r2", "nom-adj-suffixes", "nom-adj-suffixes", "core"],
        ["r3", "nom-sentence-restructure", "nom-sentence-restructure", "core"],
        ["t0", "nom-gender-agreement", "nom-gender-agreement", "advanced"],
        ["t1", "nom-same-verb-diff-sense", "nom-same-verb-diff-sense", "advanced"],
        ["t2", "nom-verb-irregular", "nom-verb-irregular", "core"],
        ["t3", "nom-same-verb-diff-sense", "nom-same-verb-diff-sense", "advanced"],
      ],
    },
    {
      id: "impersonnel",
      checks: [
        ["r0", "imp-adj-mood", "imp-adj-mood", "advanced"],
        ["r1", "imp-faut-vaut-suffit", "imp-faut-vaut-suffit", "core"],
        ["r2", "imp-semble-vs-me-semble", "imp-semble-vs-me-semble", "advanced"],
        ["r3", "imp-passive", "imp-passive", "advanced"],
        ["t0", "imp-sagir-de", "imp-sagir-de", "core"],
        ["t1", "imp-il-est-adj-de", "imp-il-est-adj-de", "core"],
        ["t2", "imp-postposed-singular", "imp-postposed-singular", "core"],
        ["t3", "imp-probable-vs-possible", "imp-probable-vs-possible", "advanced"],
        ["t4", "imp-sagir-de", "imp-sagir-de", "core"],
      ],
    },
    {
      id: "causatif",
      checks: [
        ["r0", "caus-faire-basic", "caus-faire-basic", "core"],
        ["r1", "caus-se-faire-laisser", "caus-se-faire-laisser", "advanced"],
        ["r2", "caus-pronoun-pos", "caus-pronoun-pos", "core"],
        ["r3", "caus-perception-pp", "caus-perception-pp", "advanced"],
        ["t0", "caus-fait-invar", "caus-fait-invar", "core"],
        ["t1", "caus-agent-a-par", "caus-agent-a-par", "core"],
        ["t2", "caus-pronoun-pos", "caus-pronoun-pos", "core"],
        ["t3", "caus-perception-pp", "caus-perception-pp", "advanced"],
      ],
    },
    {
      id: "registre-inversion",
      checks: [
        ["r0", "ri-adverb-inv-basic", "ri-adverb-inv-basic", "core"],
        ["r1", "ri-compound-inversion", "ri-compound-inversion", "core"],
        ["r2", "ri-a-peine-que", "ri-a-peine-que", "advanced"],
        ["r3", "ri-register-upgrade", "ri-register-upgrade", "advanced"],
        ["t0", "ri-aussi-therefore", "ri-aussi-therefore", "core"],
        ["t1", "ri-t-euphonique", "ri-t-euphonique", "core"],
        ["t2", "ri-adverb-inv-basic", "ri-adverb-inv-basic", "core"],
        ["t3", "ri-register-upgrade", "ri-register-upgrade", "advanced"],
      ],
    },
  ];
  let totalAliases = 0;
  for (const { id, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, "B2", id);
    assert.equal(Object.keys(pt.tagAliases ?? {}).length, checks.length, `${id} alias count`);
    totalAliases += checks.length;
    for (const [oldTag, targetId, expectedSection, expectedTier] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
  assert.equal(totalAliases, 42);
});

test("syntax-2 batch runtime: detail exclusion across Batch 7, 课堂补充 overlay mapping, dual-alias fade window, and canonical sprint write", () => {
  const expectedDetail: Record<string, number> = {
    "mise-en-relief": 11,
    nominalisation: 12,
    impersonnel: 12,
    causatif: 9,
    "registre-inversion": 18,
  };
  for (const [id, wantDetail] of Object.entries(expectedDetail)) {
    const pt = grammar.points.find((p) => p.id === id)!;
    const det = pt.drills.filter((d) => drillTier(pt, d) === "detail");
    assert.equal(det.length, wantDetail, `${id}: expected ${wantDetail} detail drills, got ${det.length}`);
    assert.equal(countMatchingDrills(pt, {}, []), pt.drills.length - wantDetail, `${id}: default count excludes detail`);
    assert.equal(countMatchingDrills(pt, {}, [], { includeDetail: true }), pt.drills.length, `${id}: includeDetail restores all`);
    for (let seed = 1; seed <= 40; seed++) {
      for (const d of pickDrills(pt, { cards: {} }, 15, seed)) {
        assert.notEqual(drillTier(pt, d), "detail", `${id}: detail drill drawn by default: ${d.s}`);
      }
    }
  }

  // 课堂补充 overlay mapping on causatif (t0 -> caus-fait-invar) and registre-inversion (t1 -> ri-t-euphonique)
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      causatif: {
        updatedAt: T0,
        drills: [
          { id: "od-cau11111", drill: mk("La maison qu'ils ont fait construire.", [21, 25], "fait", "t0"), created: T0, updatedAt: T0 },
        ],
      },
      "registre-inversion": {
        updatedAt: T0,
        drills: [
          { id: "od-ri111111", drill: mk("Peut-être viendra-t-il demain.", [10, 22], "viendra-t-il", "t1"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const overlaySnap = JSON.stringify(overlayProg.grammarOverlays);
  const fullWithOverlay = withUserGrammar(grammar, overlayProg);
  const mappedCaus = fullWithOverlay.points.find((p) => p.id === "causatif")!;
  const addedCaus = mappedCaus.drills.at(-1)!;
  assert.equal(addedCaus.g, "caus-fait-invar");
  assert.equal(matchesFilter(mappedCaus, addedCaus, { tag: "t0" }), true);
  assert.equal(matchesFilter(mappedCaus, addedCaus, { tag: "caus-fait-invar" }), true);
  const mappedRi = fullWithOverlay.points.find((p) => p.id === "registre-inversion")!;
  assert.equal(mappedRi.drills.at(-1)?.g, "ri-t-euphonique");
  assert.equal(JSON.stringify(overlayProg.grammarOverlays), overlaySnap, "overlay input is not mutated");

  // Dual-alias 20-answer fade window on mise-en-relief (r0 + t0 -> mr-cest-qui)
  const mr = grammar.points.find((p) => p.id === "mise-en-relief")!;
  const legacy = {
    [tagKey("mise-en-relief", "r0")]: { n: 10, w: 6 },
    [tagKey("mise-en-relief", "t0")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(mr, legacy, "mr-cest-qui"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(mr, legacy, "r0"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(mr, legacy, "t0"), { n: 20, w: 10 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "mr-cest-qui", ok: true }));
  prog = applyPointRound(prog, "mise-en-relief", ok(10), "focused", T0);
  prog = applyPointRound(prog, "mise-en-relief", ok(9), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(mr, prog.gramTags, "mr-cest-qui"), { n: 20, w: 0.5 });
  prog = applyPointRound(prog, "mise-en-relief", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(mr, prog.gramTags, "mr-cest-qui"), { n: 20, w: 0 });
  assert.deepEqual(prog.gramTags![tagKey("mise-en-relief", "r0")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("mise-en-relief", "t0")], { n: 10, w: 4 });

  // Canonical sprint write for Batch 7 tags
  const sprint = applySprintResult(
    emptyProgress("t"),
    [
      { point: "causatif", tag: "caus-fait-invar", ok: false },
      { point: "registre-inversion", tag: "ri-toujours-encore", ok: true },
    ],
    T0,
  );
  assert.deepEqual(sprint.gramTags?.["causatif|caus-fait-invar"], { n: 1, w: 1 });
  assert.deepEqual(sprint.gramTags?.["registre-inversion|ri-toujours-encore"], { n: 1, w: 0 });
});

test("preposition batch (Batch 8) tiered points: all 76 tagAliases, sectionForTag, tagTier, tierForSection, traps anchor", () => {
  const cases: {
    id: string;
    level: "A1" | "A2" | "B1" | "B2";
    checks: [string, string, string, "core" | "advanced" | "detail"][];
  }[] = [
    {
      id: "place-prep",
      level: "A1",
      checks: [
        ["r0", "pp-country-fem-vowel", "pp-country-fem-vowel", "core"],
        ["r1", "pp-from-places", "pp-from-places", "core"],
        ["r2", "pp-regions-mountains", "pp-regions-mountains", "advanced"],
        ["t0", "pp-masc-e-exceptions", "pp-masc-e-exceptions", "advanced"],
        ["t1", "pp-vowel-masc-countries", "pp-vowel-masc-countries", "advanced"],
        ["t2", "pp-origin-products", "pp-origin-products", "advanced"],
      ],
    },
    {
      id: "mots-confondus",
      level: "A2",
      checks: [
        ["r0", "mc-avoir-etats", "mc-avoir-etats", "core"],
        ["r1", "mc-savoir-connaitre", "mc-savoir-connaitre", "core"],
        ["r2", "mc-aller-venir-retour", "mc-aller-venir-retour", "core"],
        ["r3", "mc-visiter-aller-voir", "mc-visiter-aller-voir", "core"],
        ["r4", "mc-bon-bien-adj-adv", "mc-bon-bien-adj-adv", "core"],
        ["r5", "mc-an-jour-duree", "mc-an-jour-duree", "advanced"],
        ["t0", "mc-avoir-etats", "mc-avoir-etats", "core"],
        ["t1", "mc-savoir-connaitre", "mc-savoir-connaitre", "core"],
        ["t2", "mc-savoir-vs-pouvoir", "mc-savoir-vs-pouvoir", "advanced"],
        ["t3", "mc-cest-bon-bien", "mc-cest-bon-bien", "advanced"],
        ["t4", "mc-avoir-tres-etats", "mc-avoir-tres-etats", "advanced"],
        ["t5", "mc-aimer-degres", "mc-aimer-degres", "advanced"],
      ],
    },
    {
      id: "nombres-temps",
      level: "A2",
      checks: [
        ["r0", "nt-vingt-cent-mille", "nt-vingt-cent-mille", "core"],
        ["r1", "nt-date-weekday", "nt-date-weekday", "core"],
        ["r2", "nt-month-year-season", "nt-month-year-season", "core"],
        ["r3", "nt-clock-basic", "nt-clock-basic", "core"],
        ["r4", "nt-frequency-tous-par", "nt-frequency-tous-par", "advanced"],
        ["t0", "nt-et-un-hyphens", "nt-et-un-hyphens", "core"],
        ["t1", "nt-demi-agree", "nt-demi-agree", "advanced"],
        ["t2", "nt-frequency-tous-par", "nt-frequency-tous-par", "advanced"],
        ["t3", "nt-time-of-day", "nt-time-of-day", "advanced"],
      ],
    },
    {
      id: "temps-expr",
      level: "B1",
      checks: [
        ["r0", "te-depuis-present", "te-depuis-present", "core"],
        ["r1", "te-ilya-dans", "te-ilya-dans", "core"],
        ["r2", "te-pendant-duree", "te-pendant-duree", "core"],
        ["r3", "te-en-accomplish", "te-en-accomplish", "core"],
        ["t0", "te-depuis-present", "te-depuis-present", "core"],
        ["t1", "te-depuis-neg-pc", "te-depuis-neg-pc", "advanced"],
        ["t2", "te-en-accomplish", "te-en-accomplish", "core"],
        ["t3", "te-pendant-duree", "te-pendant-duree", "core"],
        ["t4", "te-ref-plus-tard", "te-ref-plus-tard", "advanced"],
        ["t5", "te-depuis-que", "te-depuis-que", "advanced"],
        ["t6", "te-desormais-dorenavant", "te-desormais-dorenavant", "advanced"],
      ],
    },
    {
      id: "adverbes",
      level: "B1",
      checks: [
        ["r0", "adv-ment-basic", "adv-ment-basic", "core"],
        ["r1", "adv-ant-ent", "adv-ant-ent", "core"],
        ["r2", "adv-irregular-common", "adv-irregular-common", "core"],
        ["r3", "adv-position-basic", "adv-position-basic", "core"],
        ["r4", "adv-tout-agree", "adv-tout-agree", "advanced"],
        ["t0", "adv-ant-ent", "adv-ant-ent", "core"],
        ["t1", "adv-position-basic", "adv-position-basic", "core"],
        ["t2", "adv-adj-invariable", "adv-adj-invariable", "advanced"],
        ["t3", "adv-position-long-place-time", "adv-position-long-place-time", "advanced"],
        ["t4", "adv-ment-basic", "adv-ment-basic", "core"],
      ],
    },
    {
      id: "prepositions",
      level: "B1",
      checks: [
        ["r0", "prep-a-use-feature", "prep-a-use-feature", "core"],
        ["r1", "prep-de-content-cat", "prep-de-content-cat", "core"],
        ["r2", "prep-en-generic-state", "prep-en-generic-state", "core"],
        ["r3", "prep-par-core", "prep-par-core", "advanced"],
        ["r4", "prep-pour-core", "prep-pour-core", "advanced"],
        ["t0", "prep-de-content-cat", "prep-de-content-cat", "core"],
        ["t1", "prep-en-vs-dans", "prep-en-vs-dans", "core"],
        ["t2", "prep-transport", "prep-transport", "core"],
        ["t3", "prep-repeat-coord", "prep-repeat-coord", "advanced"],
      ],
    },
    {
      id: "lieu",
      level: "B1",
      checks: [
        ["r0", "lieu-dans-sur-a", "lieu-dans-sur-a", "core"],
        ["r1", "lieu-locutions-de", "lieu-locutions-de", "advanced"],
        ["r2", "lieu-direction-scope", "lieu-direction-scope", "advanced"],
        ["r3", "lieu-adv-vs-prep", "lieu-adv-vs-prep", "core"],
        ["t0", "lieu-transport-dans", "lieu-transport-dans", "core"],
        ["t1", "lieu-sur-vs-au-dessus", "lieu-sur-vs-au-dessus", "core"],
        ["t2", "lieu-adv-vs-prep", "lieu-adv-vs-prep", "core"],
        ["t3", "lieu-nulle-part", "lieu-nulle-part", "advanced"],
      ],
    },
    {
      id: "verbes-prep",
      level: "B2",
      checks: [
        ["r0", "vp-verb-a-inf", "vp-verb-a-inf", "core"],
        ["r1", "vp-verb-de-inf", "vp-verb-de-inf", "core"],
        ["r2", "vp-direct-inf", "vp-direct-inf", "core"],
        ["r3", "vp-verb-a-de-noun", "vp-verb-a-de-noun", "core"],
        ["r4", "vp-meaning-shift-prep", "vp-meaning-shift-prep", "advanced"],
        ["t0", "vp-direct-noun-traps", "vp-direct-noun-traps", "core"],
        ["t1", "vp-coi-person-pronoun", "vp-coi-person-pronoun", "advanced"],
        ["t2", "vp-commencer-finir-decider", "vp-commencer-finir-decider", "advanced"],
        ["t3", "vp-manquer-pairs", "vp-manquer-pairs", "advanced"],
        ["t4", "vp-adj-noun-phrases", "vp-adj-noun-phrases", "advanced"],
        ["t5", "vp-direct-inf", "vp-direct-inf", "core"],
      ],
    },
  ];
  let totalAliases = 0;
  for (const { id, level, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, level, id);
    assert.equal(Object.keys(pt.tagAliases ?? {}).length, checks.length, `${id} alias count`);
    totalAliases += checks.length;
    for (const [oldTag, targetId, expectedSection, expectedTier] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
  assert.equal(totalAliases, 76);
});

test("preposition batch runtime: detail exclusion across Batch 8, 课堂补充 overlay mapping, dual-alias fade window, and canonical sprint write", () => {
  const expectedDetail: Record<string, number> = {
    "place-prep": 3,
    "mots-confondus": 15,
    "nombres-temps": 11,
    "temps-expr": 10,
    adverbes: 27,
    prepositions: 3,
    lieu: 12,
    "verbes-prep": 3,
  };
  for (const [id, wantDetail] of Object.entries(expectedDetail)) {
    const pt = grammar.points.find((p) => p.id === id)!;
    const det = pt.drills.filter((d) => drillTier(pt, d) === "detail");
    assert.equal(det.length, wantDetail, `${id}: expected ${wantDetail} detail drills, got ${det.length}`);
    assert.equal(countMatchingDrills(pt, {}, []), pt.drills.length - wantDetail, `${id}: default count excludes detail`);
    assert.equal(countMatchingDrills(pt, {}, [], { includeDetail: true }), pt.drills.length, `${id}: includeDetail restores all`);
    for (let seed = 1; seed <= 40; seed++) {
      for (const d of pickDrills(pt, { cards: {} }, 15, seed)) {
        assert.notEqual(drillTier(pt, d), "detail", `${id}: detail drill drawn by default: ${d.s}`);
      }
    }
  }

  // 课堂补充 overlay mapping on temps-expr (t2 -> te-en-accomplish) and verbes-prep (t2 -> vp-commencer-finir-decider)
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "temps-expr": {
        updatedAt: T0,
        drills: [
          { id: "od-te111111", drill: mk("Il a lu ce roman en deux jours.", [17, 19], "en", "t2"), created: T0, updatedAt: T0 },
        ],
      },
      "verbes-prep": {
        updatedAt: T0,
        drills: [
          { id: "od-vp111111", drill: mk("Elle a fini de rédiger son rapport.", [12, 14], "de", "t2"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const overlaySnap = JSON.stringify(overlayProg.grammarOverlays);
  const fullWithOverlay = withUserGrammar(grammar, overlayProg);
  const mappedTe = fullWithOverlay.points.find((p) => p.id === "temps-expr")!;
  const addedTe = mappedTe.drills.at(-1)!;
  assert.equal(addedTe.g, "te-en-accomplish");
  assert.equal(matchesFilter(mappedTe, addedTe, { tag: "t2" }), true);
  assert.equal(matchesFilter(mappedTe, addedTe, { tag: "te-en-accomplish" }), true);
  const mappedVp = fullWithOverlay.points.find((p) => p.id === "verbes-prep")!;
  assert.equal(mappedVp.drills.at(-1)?.g, "vp-commencer-finir-decider");
  assert.equal(JSON.stringify(overlayProg.grammarOverlays), overlaySnap, "overlay input is not mutated");

  // Dual-alias 20-answer fade window on temps-expr (r0 + t0 -> te-depuis-present)
  const te = grammar.points.find((p) => p.id === "temps-expr")!;
  const legacy = {
    [tagKey("temps-expr", "r0")]: { n: 10, w: 6 },
    [tagKey("temps-expr", "t0")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(te, legacy, "te-depuis-present"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(te, legacy, "r0"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(te, legacy, "t0"), { n: 20, w: 10 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "te-depuis-present", ok: true }));
  prog = applyPointRound(prog, "temps-expr", ok(10), "focused", T0);
  prog = applyPointRound(prog, "temps-expr", ok(9), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(te, prog.gramTags, "te-depuis-present"), { n: 20, w: 0.5 });
  prog = applyPointRound(prog, "temps-expr", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(te, prog.gramTags, "te-depuis-present"), { n: 20, w: 0 });
  assert.deepEqual(prog.gramTags![tagKey("temps-expr", "r0")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("temps-expr", "t0")], { n: 10, w: 4 });

  // Canonical sprint write for Batch 8 tags
  const sprint = applySprintResult(
    emptyProgress("t"),
    [
      { point: "temps-expr", tag: "te-en-accomplish", ok: false },
      { point: "verbes-prep", tag: "vp-manquer-pairs", ok: true },
    ],
    T0,
  );
  assert.deepEqual(sprint.gramTags?.["temps-expr|te-en-accomplish"], { n: 1, w: 1 });
  assert.deepEqual(sprint.gramTags?.["verbes-prep|vp-manquer-pairs"], { n: 1, w: 0 });
});

test("clause batch (Batch 9) tiered points: all 94 tagAliases, sectionForTag, tagTier, tierForSection, traps anchor, and 66/66 all tiered", () => {
  assert.equal(grammar.points.length, 66);
  assert.equal(grammar.points.filter((p) => p.format === "tiered").length, 66, "all 66 shipped points are tiered");

  const cases: {
    id: string;
    level: "A2" | "B1" | "B2";
    checks: [string, string, string, "core" | "advanced" | "detail"][];
  }[] = [
    {
      id: "comparatif",
      level: "A2",
      checks: [
        ["r0", "comp-adj-adv", "comp-adj-adv", "core"],
        ["r1", "comp-noun-verb", "comp-noun-verb", "core"],
        ["r2", "comp-meilleur-mieux", "comp-meilleur-mieux", "core"],
        ["r3", "comp-superlatif-basic", "comp-superlatif-basic", "core"],
        ["t0", "comp-meilleur-mieux", "comp-meilleur-mieux", "core"],
        ["t1", "comp-meilleur-mieux", "comp-meilleur-mieux", "core"],
        ["t2", "comp-superlatif-basic", "comp-superlatif-basic", "core"],
        ["t3", "comp-noun-verb", "comp-noun-verb", "core"],
        ["t4", "comp-adj-adv", "comp-adj-adv", "core"],
        ["t5", "comp-vaut-mieux", "comp-vaut-mieux", "advanced"],
        ["t6", "comp-mauvais-pire-mal", "comp-mauvais-pire-mal", "advanced"],
        ["t7", "comp-plus-pron", "comp-plus-pron", "advanced"],
      ],
    },
    {
      id: "anteriorite",
      level: "B1",
      checks: [
        ["r0", "ant-avant", "ant-avant", "core"],
        ["r1", "ant-apres-inf-passe", "ant-apres-inf-passe", "core"],
        ["r2", "ant-simultaneite", "ant-simultaneite", "core"],
        ["r3", "ant-jusqua-depuis", "ant-jusqua-depuis", "core"],
        ["r4", "ant-tense-pairing", "ant-tense-pairing", "advanced"],
        ["r5", "ant-other-ind-conjs", "ant-other-ind-conjs", "advanced"],
        ["t0", "ant-apres-inf-passe", "ant-apres-inf-passe", "core"],
        ["t1", "ant-apres-inf-passe", "ant-apres-inf-passe", "core"],
        ["t2", "ant-apres-que-ind", "ant-apres-que-ind", "advanced"],
        ["t3", "ant-avant-ne-expletif", "ant-avant-ne-expletif", "advanced"],
        ["t4", "ant-tense-pairing", "ant-tense-pairing", "advanced"],
        ["t5", "ant-apres-pronominal", "ant-apres-pronominal", "advanced"],
      ],
    },
    {
      id: "cause-consequence",
      level: "B1",
      checks: [
        ["r0", "cc-cause-clause", "cc-cause-clause", "core"],
        ["r1", "cc-cause-prep", "cc-cause-prep", "core"],
        ["r2", "cc-conseq-basic", "cc-conseq-basic", "core"],
        ["r3", "cc-degree-result", "cc-degree-result", "core"],
        ["r4", "cc-cause-formal", "cc-cause-formal", "advanced"],
        ["t0", "cc-cause-prep", "cc-cause-prep", "core"],
        ["t1", "cc-cause-clause", "cc-cause-clause", "core"],
        ["t2", "cc-degree-result", "cc-degree-result", "core"],
        ["t3", "cc-en-effet-vs-fait", "cc-en-effet-vs-fait", "advanced"],
        ["t4", "cc-conseq-register", "cc-conseq-register", "advanced"],
        ["t5", "cc-coord-et-que", "cc-coord-et-que", "advanced"],
        ["t6", "cc-degree-avoir-state", "cc-degree-avoir-state", "advanced"],
      ],
    },
    {
      id: "opposition-concession",
      level: "B1",
      checks: [
        ["r0", "oc-opposition", "oc-opposition", "core"],
        ["r1", "oc-bien-que-meme-si", "oc-bien-que-meme-si", "core"],
        ["r2", "oc-malgre-adverbs", "oc-malgre-adverbs", "core"],
        ["r3", "oc-avoir-beau", "oc-avoir-beau", "advanced"],
        ["r4", "oc-il-nempeche-or", "oc-il-nempeche-or", "advanced"],
        ["t0", "oc-bien-que-meme-si", "oc-bien-que-meme-si", "core"],
        ["t1", "oc-malgre-adverbs", "oc-malgre-adverbs", "core"],
        ["t2", "oc-avoir-beau", "oc-avoir-beau", "advanced"],
        ["t3", "oc-quel-que-soit", "oc-quel-que-soit", "advanced"],
        ["t4", "oc-register-contrast", "oc-register-contrast", "advanced"],
        ["t5", "oc-quand-meme-reproach", "oc-quand-meme-reproach", "advanced"],
        ["t6", "oc-sans-que", "oc-sans-que", "core"],
      ],
    },
    {
      id: "but",
      level: "B1",
      checks: [
        ["r0", "but-same-subject-inf", "but-same-subject-inf", "core"],
        ["r1", "but-diff-subject-subj", "but-diff-subject-subj", "core"],
        ["r2", "but-de-peur-crainte", "but-de-peur-crainte", "advanced"],
        ["r3", "but-maniere-facon-sorte", "but-maniere-facon-sorte", "advanced"],
        ["r4", "but-verbs-viser-faire", "but-verbs-viser-faire", "advanced"],
        ["t0", "but-same-subject-inf", "but-same-subject-inf", "core"],
        ["t1", "but-de-sorte-mood", "but-de-sorte-mood", "advanced"],
        ["t2", "but-pour-noun", "but-pour-noun", "core"],
        ["t3", "but-diff-subject-subj", "but-diff-subject-subj", "core"],
      ],
    },
    {
      id: "discours-indirect",
      level: "B2",
      checks: [
        ["r0", "di-tense-shift", "di-tense-shift", "core"],
        ["r1", "di-questions-si-ce", "di-questions-si-ce", "core"],
        ["r2", "di-deixis-shift", "di-deixis-shift", "advanced"],
        ["t0", "di-present-intro", "di-present-intro", "core"],
        ["t1", "di-questions-si-ce", "di-questions-si-ce", "core"],
        ["t2", "di-si-elision", "di-si-elision", "advanced"],
        ["t3", "di-still-true-concord", "di-still-true-concord", "detail"],
        ["t4", "di-proche-shift", "di-proche-shift", "advanced"],
        ["t5", "di-coord-repeat", "di-coord-repeat", "advanced"],
        ["t6", "di-deixis-keep", "di-deixis-keep", "advanced"],
      ],
    },
    {
      id: "connecteurs",
      level: "B2",
      checks: [
        ["r0", "conn-cause-clause", "conn-cause-clause", "core"],
        ["r1", "conn-consequence", "conn-consequence", "core"],
        ["r2", "conn-concess-clause", "conn-concess-clause", "advanced"],
        ["r3", "conn-but-subject", "conn-but-subject", "core"],
        ["t0", "conn-concess-prep-adv", "conn-concess-prep-adv", "advanced"],
        ["t1", "conn-cause-clause", "conn-cause-clause", "core"],
        ["t2", "conn-cause-noun", "conn-cause-noun", "core"],
        ["t3", "conn-but-subject", "conn-but-subject", "core"],
      ],
    },
    {
      id: "comparaison-nuances",
      level: "B2",
      checks: [
        ["r0", "cn-de-plus-en-plus", "cn-de-plus-en-plus", "core"],
        ["r1", "cn-plus-plus", "cn-plus-plus", "core"],
        ["r2", "cn-gap-modifiers", "cn-gap-modifiers", "core"],
        ["r3", "cn-same-different", "cn-same-different", "advanced"],
        ["r4", "cn-ne-expletif-le", "cn-ne-expletif-le", "advanced"],
        ["r5", "cn-comme-tel-que", "cn-comme-tel-que", "advanced"],
        ["t0", "cn-plus-plus", "cn-plus-plus", "core"],
        ["t1", "cn-plus-de-num", "cn-plus-de-num", "advanced"],
        ["t2", "cn-comme-si", "cn-comme-si", "core"],
        ["t3", "cn-same-different", "cn-same-different", "advanced"],
        ["t4", "cn-idioms-similes", "cn-idioms-similes", "detail"],
      ],
    },
    {
      id: "hypothese-systeme",
      level: "B2",
      checks: [
        ["r0", "hyp-si-three", "hyp-si-three", "core"],
        ["r1", "hyp-mixed-tenses", "hyp-mixed-tenses", "core"],
        ["r2", "hyp-conjs-subj", "hyp-conjs-subj", "core"],
        ["r3", "hyp-no-clause-prep", "hyp-no-clause-prep", "advanced"],
        ["t0", "hyp-si-indirect-q", "hyp-si-indirect-q", "core"],
        ["t1", "hyp-conjs-cond", "hyp-conjs-cond", "advanced"],
        ["t2", "hyp-conjs-subj", "hyp-conjs-subj", "core"],
        ["t3", "hyp-si-et-que", "hyp-si-et-que", "detail"],
      ],
    },
  ];

  let totalAliases = 0;
  for (const { id, level, checks } of cases) {
    const pt = grammar.points.find((p) => p.id === id)!;
    assert.equal(pt.format, "tiered", id);
    assert.equal(pt.level, level, id);
    assert.equal(Object.keys(pt.tagAliases ?? {}).length, checks.length, `${id} alias count`);
    totalAliases += checks.length;
    for (const [oldTag, targetId, expectedSection, expectedTier] of checks) {
      assert.equal(resolveTag(pt, oldTag), targetId, `${id} resolveTag(${oldTag})`);
      assert.equal(sectionForTag(pt, oldTag), expectedSection, `${id} sectionForTag(${oldTag})`);
      assert.equal(tagTier(pt, oldTag), expectedTier, `${id} tagTier(${oldTag})`);
      assert.equal(tierForSection(pt, sectionForTag(pt, oldTag)), expectedTier, `${id} tierForSection(${oldTag})`);
      assert.equal(findRuleByTag(pt, oldTag)?.id, targetId, `${id} findRuleByTag(${oldTag})`);
    }
    assert.ok(pt.rules.some((r) => r.id === sectionForTag(pt, "traps")), `${id} sectionForTag(traps)`);
  }
  assert.equal(totalAliases, 94);
});

test("clause batch runtime: detail exclusion across Batch 9, 课堂补充 overlay mapping, dual-alias 20-answer fade window, and canonical sprint write", () => {
  const expectedDetail: Record<string, number> = {
    comparatif: 10,
    anteriorite: 14,
    "cause-consequence": 5,
    "opposition-concession": 11,
    but: 4,
    "discours-indirect": 5,
    connecteurs: 8,
    "comparaison-nuances": 13,
    "hypothese-systeme": 6,
  };
  for (const [id, wantDetail] of Object.entries(expectedDetail)) {
    const pt = grammar.points.find((p) => p.id === id)!;
    const det = pt.drills.filter((d) => drillTier(pt, d) === "detail");
    assert.equal(det.length, wantDetail, `${id}: expected ${wantDetail} detail drills, got ${det.length}`);
    assert.equal(countMatchingDrills(pt, {}, []), pt.drills.length - wantDetail, `${id}: default count excludes detail`);
    assert.equal(countMatchingDrills(pt, {}, [], { includeDetail: true }), pt.drills.length, `${id}: includeDetail restores all`);
    for (let seed = 1; seed <= 40; seed++) {
      for (const d of pickDrills(pt, { cards: {} }, 15, seed)) {
        assert.notEqual(drillTier(pt, d), "detail", `${id}: detail drill drawn by default: ${d.s}`);
      }
    }
  }

  // 课堂补充 overlay mapping on discours-indirect (t2 -> di-si-elision) and hypothese-systeme (t1 -> hyp-conjs-cond)
  const mk = (s: string, b: [number, number], ans: string, g: string): Drill => ({ k: "t", s, b, a: [ans], z: "", h: "", y: "", g });
  const overlayProg: Progress = {
    ...emptyProgress("t"),
    grammarOverlays: {
      "discours-indirect": {
        updatedAt: T0,
        drills: [
          { id: "od-di111111", drill: mk("Je lui ai demandé si elle venait.", [18, 25], "si elle", "t2"), created: T0, updatedAt: T0 },
        ],
      },
      "hypothese-systeme": {
        updatedAt: T0,
        drills: [
          { id: "od-hs111111", drill: mk("Au cas où il pleuvrait, reste ici.", [13, 22], "pleuvrait", "t1"), created: T0, updatedAt: T0 },
        ],
      },
    } as Progress["grammarOverlays"],
  };
  const overlaySnap = JSON.stringify(overlayProg.grammarOverlays);
  const fullWithOverlay = withUserGrammar(grammar, overlayProg);
  const mappedDi = fullWithOverlay.points.find((p) => p.id === "discours-indirect")!;
  const addedDi = mappedDi.drills.at(-1)!;
  assert.equal(addedDi.g, "di-si-elision");
  assert.equal(matchesFilter(mappedDi, addedDi, { tag: "t2" }), true);
  assert.equal(matchesFilter(mappedDi, addedDi, { tag: "di-si-elision" }), true);
  const mappedHs = fullWithOverlay.points.find((p) => p.id === "hypothese-systeme")!;
  assert.equal(mappedHs.drills.at(-1)?.g, "hyp-conjs-cond");
  assert.equal(JSON.stringify(overlayProg.grammarOverlays), overlaySnap, "overlay input is not mutated");

  // Dual-alias 20-answer fade window on opposition-concession (r2 + t1 -> oc-malgre-adverbs)
  const oc = grammar.points.find((p) => p.id === "opposition-concession")!;
  const legacy = {
    [tagKey("opposition-concession", "r2")]: { n: 10, w: 6 },
    [tagKey("opposition-concession", "t1")]: { n: 10, w: 4 },
  };
  assert.deepEqual(effectiveTagStat(oc, legacy, "oc-malgre-adverbs"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(oc, legacy, "r2"), { n: 20, w: 10 });
  assert.deepEqual(effectiveTagStat(oc, legacy, "t1"), { n: 20, w: 10 });
  let prog: Progress = { ...emptyProgress("t"), gramTags: legacy };
  const ok = (n: number) => Array.from({ length: n }, () => ({ g: "oc-malgre-adverbs", ok: true }));
  prog = applyPointRound(prog, "opposition-concession", ok(10), "focused", T0);
  prog = applyPointRound(prog, "opposition-concession", ok(9), "focused", T0 + 1);
  assert.deepEqual(effectiveTagStat(oc, prog.gramTags, "oc-malgre-adverbs"), { n: 20, w: 0.5 });
  prog = applyPointRound(prog, "opposition-concession", ok(1), "focused", T0 + 2);
  assert.deepEqual(effectiveTagStat(oc, prog.gramTags, "oc-malgre-adverbs"), { n: 20, w: 0 });
  assert.deepEqual(prog.gramTags![tagKey("opposition-concession", "r2")], { n: 10, w: 6 });
  assert.deepEqual(prog.gramTags![tagKey("opposition-concession", "t1")], { n: 10, w: 4 });

  // Canonical sprint write for Batch 9 tags
  const sprint = applySprintResult(
    emptyProgress("t"),
    [
      { point: "comparatif", tag: "comp-meilleur-mieux", ok: false },
      { point: "hypothese-systeme", tag: "hyp-conjs-cond", ok: true },
      { point: "connecteurs", tag: "conn-concess-idioms", ok: false },
    ],
    T0,
  );
  assert.deepEqual(sprint.gramTags?.["comparatif|comp-meilleur-mieux"], { n: 1, w: 1 });
  assert.deepEqual(sprint.gramTags?.["hypothese-systeme|hyp-conjs-cond"], { n: 1, w: 0 });
  assert.deepEqual(sprint.gramTags?.["connecteurs|conn-concess-idioms"], { n: 1, w: 1 });
});
