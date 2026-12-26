import { indicativeDistractors } from "./compounds.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { drillId, drillTier, normAnswer, orderRight } from "../../src/lib/grammar.ts";
import { gradeSlot, gradeWritten, slotContextsFor } from "../../src/lib/grammar-scoring.ts";
import { DISCOURSE_EXERCISES } from "../../src/lib/grammar-discourse.ts";
import { countMatchingDrills, pickDrills } from "../../src/store/grammar.ts";
import { skipped } from "../../src/store/grammar-skip.ts";
import { GRAMMAR_SPRINT_BANK } from "../../src/lib/grammar-sprint.ts";
import { hasVisibleClue, keywords as clueKeywords } from "./distractors.ts";
import { conjugate } from "../conjugation/engine.ts";
import type { Tense } from "../conjugation/engine.ts";
import {
  COVERAGE_REQUIRED,
  checkCoverage,
  normCoverageText,
  readCoverageDir,
} from "./coverage.ts";
import { PERSON_IS_THE_POINT, personLeak } from "./written.ts";
import { checkChoices } from "./declarations.ts";
import { atlasQuestion } from "./questions.ts";
import type { GrammarData } from "../../src/lib/grammar.ts";
import type { GrammarPoint } from "../../src/lib/grammar.ts";

const data: GrammarData = JSON.parse(
  readFileSync("public/atlas/grammar.json", "utf8"),
);

const REQUIRED_ALL = [
  "interrogation",
  "registre-inversion",
  "present",
  "passe-compose",
  "imparfait",
  "pc-imparfait",
  "futur",
  "imperatif",
  "conditionnel",
  "cond-incertain",
  "subjonctif",
  "plus-que-parfait",
  "gerondif",
  "modaux",
  "art-gender",
  "contraction",
  "adj-agree",
  "partitif",
  "pluriel",
  "adj-place",
  "accord-pp",
  "proportion",
  "articles-nuances",
  "mise-en-relief",
  "nominalisation",
  "impersonnel",
  "causatif",
  "cond-passe",
  "futur-anterieur",
  "anteriorite",
  "pronoms-objet",
  "y-en",
  "double-pronoms",
  "adverbes",
  "mots-confondus",
  "subj-indicatif",
  "subj-passe",
  "relatifs",
  "relatifs-composes",
  "pronominaux",
  "passif-autres",
  "lieu",
  "place-prep",
  "toniques",
  "poss-dem",
  "indefinis",
  "participe-present",
  "infinitif",
  "passe-simple",
  "comparatif",
  "comparaison-nuances",
  "temps-expr",
  "nombres-temps",
  "negation",
  "negation-nuances",
  "restriction",
  "cest-ilest",
  "passif",
  "opposition-concession",
  "connecteurs",
  "prepositions",
  "verbes-prep",
  "cause-consequence",
  "but",
];

test("normalization preserves full sentences", () => {
  assert.equal(normCoverageText("  {k:Qu’}a-t-il\u202f? "), "Qu'a-t-il ?");
});

test("each pilot has a complete coverage contract", () => {
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);
  // Keep the independently reviewed nomination pool even if an item and its candidate are deleted together.
  const ids = (prefix: string, start: number, end: number) =>
    Array.from(
      { length: end - start + 1 },
      (_, i) => prefix + String(start + i).padStart(2, "0"),
    );
  for (const [name, expected] of [
    [
      "interrogation",
      [...ids("F-I", 1, 78), ...ids("A-", 1, 64), ...ids("O-", 1, 8), ...ids("O-", 13, 15)],
    ],
    [
      "registre-inversion",
      [...ids("F-R", 1, 50), ...ids("A-", 65, 99), ...ids("O-", 9, 12)],
    ],
  ] as const) {
    const contract = JSON.parse(
      readFileSync(`data/grammar/coverage/${name}.json`, "utf8"),
    ) as { candidates: { id: string }[] };
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...expected].sort(),
    );
  }
});

function fixture() {
  const [french, gloss] = ["Où va Léa ?", "莱娅去哪儿？"];
  const point: GrammarPoint = {
    id: "demo",
    title: "示例",
    fr: "Questions",
    level: "B1",
    intro: "问句",
    format: "tiered",
    traps: [],
    rules: [
      {
        id: "where",
        tier: "advanced",
        h: "地点",
        text: "推荐用此句询问地点。读到能认。",
        ex: [[french, gloss]],
      },
    ],
    drills: [
      {
        k: "c",
        s: french,
        z: gloss,
        h: "",
        y: "询问地点",
        g: "where",
        b: [0, 2],
        o: ["Où", "Qui"],
      },
    ],
  };
  const candidates = ["fable", "astra", "opus"].map((by, n) => ({
    by,
    id: ["F-01", "A-01", "O-01"][n],
    text: "询问地点",
  }));
  const item: Record<string, unknown> = {
    id: "ask-where",
    kind: "condition",
    strength: "must",
    rule: "where",
    claim: "询问地点用 où。",
    cue: "询问地点",
    examples: [french],
    drills: [{ s: french, b: [0, 2] }],
    refs: [
      {
        source: "riegel",
        title: "Grammaire méthodique du français",
        topic: "句类",
        status: "unchecked",
      },
    ],
    from: candidates.map((c) => c.id),
  };
  const contract = {
    point: point.id,
    v: 1,
    listers: candidates.map((c, i) => ({
      model: c.by,
      mode: i === 0 ? "draft-author" : "saw-draft",
    })),
    items: [item],
    candidates,
    decisions: [],
  };
  const points = [point];
  const sources = [{ file: "demo.json", data: contract }];
  return {
    point,
    points,
    item,
    contract,
    sources,
    check: () => checkCoverage({ points }, sources, ["demo"]),
  };
}

type Fixture = ReturnType<typeof fixture>;
const badCases: [string, (f: Fixture) => void, string][] = [
  [
    "C1 empty items",
    (f) => {
      f.contract.items = [];
    },
    "items: expected nonempty",
  ],
  [
    "C1 unknown key",
    (f) => {
      f.item.exempt = true;
    },
    "item.exempt: unknown key",
  ],
  [
    "C2 missing rule",
    (f) => {
      f.item.rule = "elsewhere";
    },
    "rule: unknown local rule",
  ],
  [
    "C3 substring",
    (f) => {
      f.item.examples = ["va Léa"];
    },
    "expected complete rule example",
  ],
  [
    "C4 wrong rule",
    (f) => {
      Object.assign(f.item, { kind: "error", wrong: ["Autre phrase."] });
    },
    "wrong form not in this rule",
  ],
  [
    "C4 preferred error",
    (f) => {
      Object.assign(f.item, { kind: "error", strength: "preferred" });
    },
    "error requires must",
  ],
  [
    "C5 must in detail",
    (f) => {
      f.point.rules[0].tier = "detail";
    },
    "must requires non-detail",
  ],
  [
    "C5 wrong blank",
    (f) => {
      const first = f.point.drills[0];
      assert.equal(first.k, "c");
      f.point.drills.push({ ...first, b: [3, 5], g: "other" });
      f.item.drills = [{ s: first.s, b: [3, 5] }];
    },
    "expected one retained drill on rule",
  ],
  [
    "C5 dropped exercise",
    (f) => {
      f.point.drills = [];
    },
    "expected one retained drill",
  ],
  [
    "C5 preference marked incorrect",
    (f) => {
      f.item.strength = "preferred";
      f.point.drills[0] = {
        ...f.point.drills[0],
        k: "f",
        b: [0, 2],
        r: ["Quand"],
      };
    },
    "preference marked incorrect",
  ],
  [
    "C5 preference offered as distractor",
    (f) => {
      f.item.strength = "preferred";
      const first = f.point.drills[0];
      assert.equal(first.k, "c");
      f.point.drills[0] = { ...first, e: { Qui: "这里推荐用另一种写法" } };
    },
    "preference marked incorrect",
  ],
  [
    "C5 production for recognition",
    (f) => {
      f.item.strength = "recognize";
      f.point.drills[0] = {
        ...f.point.drills[0],
        k: "t",
        b: [0, 2],
        a: ["Où"],
      };
    },
    "requires recognition drill",
  ],
  [
    "C6 unclaimed pitfall",
    (f) => {
      f.point.pitfalls = [
        {
          tag: "where",
          wrong: "Où va elle ?",
          right: "Où va-t-elle ?",
          why: "补音",
        },
      ];
    },
    "unclaimed pitfall",
  ],
  [
    "C6 unclaimed inline error",
    (f) => {
      f.point.rules[0].text += "不说 *Où va elle ?。";
    },
    "unclaimed inline wrong form",
  ],
  [
    "C7 unchecked locator",
    (f) => {
      f.item.refs = [
        {
          source: "riegel",
          title: "GMF",
          topic: "句类",
          status: "unchecked",
          locator: "§2",
        },
      ];
    },
    "unchecked reference with locator",
  ],
  [
    "C8 unclaimed nomination",
    (f) => {
      f.contract.candidates.push({ id: "A-02", by: "astra", text: "新增条件" });
    },
    "unclaimed candidate",
  ],
  [
    "C10 missing file",
    (f) => {
      f.sources.length = 0;
    },
    "demo.json is missing",
  ],
  [
    "C11 missing preference wording",
    (f) => {
      f.item.strength = "preferred";
      f.point.rules[0].text = "询问地点。";
    },
    "lacks preference wording",
  ],
  [
    "C12 recognition-only advanced rule",
    (f) => {
      f.item.strength = "recognize";
    },
    "recognition-only rule requires detail",
  ],
  [
    "C13 absent cue",
    (f) => {
      f.item.cue = "时间范围";
    },
    "cue missing or absent",
  ],
];
for (const [name, change, expected] of badCases)
  test(name, () => {
    const f = fixture();
    assert.deepEqual(f.check(), []);
    change(f);
    assert.ok(
      f.check().some((s) => s.includes(expected)),
      f.check().join("\n"),
    );
  });

test("C9 shared owner rule, external owner, reciprocal topic and related links", () => {
  const f = fixture();
  const peer = { ...f.point, id: "peer", related: ["demo"] };
  f.points.push(peer);
  f.point.related = ["peer"];
  const here = { point: "demo", rule: "where" };
  const there = { point: "peer", rule: "where" };
  const cross = { topic: "location", owner: there, peers: [here] };
  f.item.cross = cross;
  assert.deepEqual(f.check(), []); // external owner has no checklist yet
  f.sources.push({
    file: "peer.json",
    data: {
      ...f.contract,
      point: "peer",
      items: [
        { ...f.item, id: "peer-one" },
        { ...f.item, id: "peer-two" },
      ],
    },
  });
  assert.deepEqual(f.check(), []);
  f.sources[1].data.items[0].cross = {
    topic: "location",
    owner: here,
    peers: [there],
  };
  assert.ok(f.check().some((e) => e.includes("inconsistent owner")));
  f.sources[1].data.items.forEach((i) => {
    delete i.cross;
  });
  assert.ok(f.check().some((e) => e.includes("missing reciprocal")));
  f.point.related = [];
  assert.ok(f.check().some((e) => e.includes("unrelated point")));
});

test("pilot tiers, grouping and learner-facing evidence", () => {
  const pilots = data.points.filter((p) =>
    ["interrogation", "registre-inversion"].includes(p.id),
  );
  const tiers = {
    core: ["int-neg-question-si", "int-identity-questions", "int-wh-adverbs"],
    advanced: [
      "int-inv-noun-simple",
      "int-que-vs-qui-noun-inv",
      "int-wh-subject-order",
      "int-inv-other-subjects",
      "int-infinitive-q",
      "int-indirect-noun-inv",
      "ri-inv-neg-clitics",
      "ri-incise-inversion",
      "ri-comme-inversion",
      "ri-on-nous-impersonal",
      "ri-lexical-register",
    ],
    detail: [
      "int-literary-fixed-questions",
      "ri-attribut-fronting",
      "ri-fronted-adverbial-inversion",
      "ri-concessive-hypothetical-inv",
      "ri-more-adverbs",
    ],
  };
  const rules = pilots.flatMap((p) => p.rules);
  const rule = (id: string) => rules.find((r) => r.id === id)!;
  for (const [tier, ids] of Object.entries(tiers))
    for (const id of ids) {
      assert.equal(rule(id).tier, tier, id);
      assert.ok([...rule(id).h].length <= 30, id);
    }
  for (const p of pilots) {
    const groups = p.rules
      .map((r) => r.group)
      .filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length);
    for (const r of p.rules) {
      assert.ok(r.ex.length <= 8, r.id);
      for (const f of r.formula ?? [])
        assert.doesNotMatch(normCoverageText(f), /l'expression de mes salutations/i, r.id);
      for (const [fr] of r.ex)
        assert.doesNotMatch(
          normCoverageText(fr),
          /l'expression de mes salutations/i,
        );
    }
    for (const d of p.drills)
      assert.doesNotMatch(
        normCoverageText(d.s),
        /l'expression de mes salutations/i,
      );
  }
  assert.match(rule("int-inv-noun-complex").text, /表语/);
  assert.match((rule("ri-register-upgrade").formula ?? []).join(" "), /指「我们」/);
  assert.match(rule("int-qui-que-quoi").text, /第三人称单数/);
  assert.match(rule("int-three-registers").text, /ou non/);
  assert.match(rule("ri-formal-letter-formulas").text, /ci-jointes/);
  assert.match(rule("ri-register-upgrade").text, /guère/);
  assert.match(rule("int-inv-noun-complex").text, /直接宾语/);
  assert.match(rule("int-inv-noun-simple").text, /歧义/);
  assert.match(rule("int-inv-noun-simple").text, /整个动词组之后/);
  assert.match(rule("int-indirect-q").text, /où se trouve/);
  assert.doesNotMatch(rule("ri-register-upgrade").text, /泛指 on 升级为/);
  const changed = structuredClone(pilots);
  const int = changed.find((p) => p.id === "interrogation")!;
  int.rules.find((r) => r.id === "int-que-vs-qui-noun-inv")!.tier = "detail";
  const complex = int.rules.find((r) => r.id === "int-inv-noun-complex")!;
  complex.text = complex.text.replaceAll("表语", "");
  const simple = int.rules.find((r) => r.id === "int-inv-noun-simple")!;
  simple.text = simple.text.replaceAll("combien", "");
  const problems = checkCoverage(
    { points: data.points.map((p) => changed.find((c) => c.id === p.id) ?? p) },
    readCoverageDir("data/grammar/coverage"),
  );
  assert.ok(
    problems.some((s) =>
      s.includes("que-object-simple-only strength: must requires non-detail"),
    ),
  );
  assert.ok(problems.some((s) => s.includes("noun-inv-attribute cue:")));
  assert.ok(problems.some((s) => s.includes("noun-simple-combien cue:")));
});

function assertPaired(text: string, open: string, close: string) {
  let depth = 0;
  for (const char of text) {
    if (char === open) depth++;
    if (char === close) depth--;
    assert.ok(depth >= 0, text);
  }
  assert.equal(depth, 0, text);
}

test("tense-a batch: complete contracts, locked nomination pools, a drill for every item", () => {
  const { drills } = JSON.parse(readFileSync("data/grammar/new-drills/coverage-tense-a.json", "utf8")) as {
    drills: Record<string, { s?: string; x?: unknown[] }[]>;
  };
  const pools = {
    present: [95, 8, 9],
    "passe-compose": [72, 10, 6],
    imparfait: [46, 7, 4],
    "pc-imparfait": [46, 8, 4],
    futur: [49, 8, 6],
    imperatif: [47, 9, 6],
  };
  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  for (const [id, [f, a, o]] of Object.entries(pools)) {
    const contract = JSON.parse(readFileSync("data/grammar/coverage/" + id + ".json", "utf8")) as {
      candidates: { id: string; text: string }[];
      items: { id: string; drills?: unknown[] }[];
    };
    assert.deepEqual(contract.candidates.map(c => c.id).sort(), [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)]);
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    for (const drill of drills[id]) {
      if (drill.x) assert.ok(drill.x.length >= 2 && drill.x.length <= 3, drill.s);
    }
    for (const item of contract.items)
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, id + "/" + item.id);
  }
});

test("tense-a batch: tiers, grouping and titles", () => {
  const tiers = {
    "present": {
      "core": [
        "subj-pronouns",
        "on-singular",
        "er-basic",
        "etre-avoir-aller-faire",
        "finir",
        "partir",
        "impersonal-present"
      ],
      "advanced": [
        "subject-agreement",
        "ger-cer",
        "eler-eter",
        "e-accent-er",
        "oyer-uyer",
        "ouvrir",
        "three-stems",
        "puis-je",
        "dre-mettre",
        "indre-soudre",
        "voir-croire",
        "other-irreg-re",
        "dire-compounds",
        "savoir",
        "asseoir",
        "depuis",
        "uses",
        "periphrases-present"
      ],
      "detail": [
        "yer",
        "ortho-1990",
        "present-narration",
        "rare-third-group"
      ]
    },
    "passe-compose": {
      "core": [
        "avoir-basic",
        "pc-uses",
        "etre-verbs",
        "etre-agree",
        "pc-word-order",
        "pp-core-single",
        "pp-u"
      ],
      "advanced": [
        "pp-is-it",
        "pp-i-re",
        "pp-ert-int",
        "du-circumflex",
        "trans-avoir",
        "manner-avoir",
        "venir-compounds",
        "avoir-cod-agree",
        "agree-on-vous",
        "pron-pp-agree"
      ],
      "detail": [
        "plu-homonym",
        "convenir-aux",
        "aux-variable-rare",
        "passe-surcompose"
      ]
    },
    "imparfait": {
      "core": [
        "imp-stem-endings",
        "etre-stem",
        "impersonal-imp",
        "uses-past",
        "imp-vs-pc"
      ],
      "advanced": [
        "ger-cer",
        "ier-yer",
        "past-periphrases",
        "imp-indirect",
        "polite-suggest",
        "et-si-imparfait",
        "si-hypothese",
        "comme-si"
      ],
      "detail": [
        "imp-stylistic-uses"
      ]
    },
    "pc-imparfait": {
      "core": [
        "pc-events",
        "imp-background",
        "bg-interrupted",
        "bounded-duration"
      ],
      "advanced": [
        "sequence-vs-parallel",
        "signal-words",
        "state-verb-shift",
        "depuis-imparfait",
        "anterior-pqp",
        "pc-present-result",
        "si-pc-condition",
        "et-si-suggest"
      ],
      "detail": [
        "imp-almost",
        "imp-polite",
        "imp-periphrases",
        "imp-narratif",
        "recit-passe-simple"
      ]
    },
    "futur": {
      "core": [
        "futur-regular",
        "irreg-stems-core",
        "futur-vs-proche",
        "si-no-futur"
      ],
      "advanced": [
        "double-rr",
        "er-stems",
        "other-irreg-stems",
        "cueillir-er-stem",
        "quand-futur",
        "esperer-futur",
        "futur-vs-cond"
      ],
      "detail": [
        "prevoir-single-r",
        "ortho-1990-futur",
        "futur-imperative",
        "futur-modal-uses"
      ]
    },
    "imperatif": {
      "core": [
        "imp-basic",
        "imp-negative-basic",
        "tu-drop-s",
        "imp-irreg",
        "aff-pronoun"
      ],
      "advanced": [
        "imp-spelling",
        "tu-keep-s-y-en",
        "no-s-before-prep-inf",
        "aff-double-pronouns",
        "neg-pronoun",
        "reflexive-imp",
        "moi-toi-en"
      ],
      "detail": [
        "vouloir-formal-en-vouloir",
        "imp-alternatives",
        "imp-third-person-que",
        "imp-passe",
        "imp-interjections"
      ]
    }
  };
  for (const [id, expected] of Object.entries(tiers)) {
    const point = data.points.find(p => p.id === id)!;
    for (const [tier, rules] of Object.entries(expected)) {
      assert.deepEqual(point.rules.filter(r => r.tier === tier).map(r => r.id), rules, id + "/" + tier);
    }
    const groups = point.rules.map(r => r.group).filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, id);
    for (const rule of point.rules) {
      assert.ok([...rule.h].length <= 30, id + "/" + rule.id);
      assertPaired(rule.h, "「", "」");
      assert.ok(rule.ex.length <= 8, id + "/" + rule.id);
    }
  }
});

test("tense-b1 batch: complete contracts, locked nomination pools, a drill for every item", () => {
  const { drills } = JSON.parse(readFileSync("data/grammar/new-drills/coverage-tense-b1.json", "utf8")) as {
    drills: Record<string, { k?: string; s?: string; g?: string; x?: unknown[]; r?: unknown[] }[]>;
  };
  const pools = {
    conditionnel: [62, 5, 5],
    "cond-incertain": [46, 5, 4],
    subjonctif: [85, 6, 5],
    "plus-que-parfait": [53, 5, 3],
    gerondif: [51, 5, 3],
    modaux: [80, 8, 5],
  };
  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  for (const [id, [f, a, o]] of Object.entries(pools)) {
    const contract = JSON.parse(readFileSync("data/grammar/coverage/" + id + ".json", "utf8")) as {
      candidates: { id: string; text: string }[];
      items: { id: string; drills?: unknown[] }[];
    };
    assert.deepEqual(contract.candidates.map(c => c.id).sort(), [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)]);
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    const point = data.points.find(p => p.id === id);
    assert.ok(point, id);
    const pointDrills = drills[id];
    for (const drill of pointDrills) {
      if (drill.x) assert.ok(drill.x.length >= 2 && drill.x.length <= 3, drill.s);
      if ((drill.k ?? "c") === "c") {
        const m = /^([^[\]]*)\[([^[\]]+)\]([^[\]]*)$/.exec(drill.s ?? "");
        assert.ok(m, `${id}: bad choice drill s: ${drill.s}`);
        const plainS = m[1] + m[2] + m[3];
        const b0 = m[1].length;
        const b1 = b0 + m[2].length;
        const built = point.drills.find(
          (d) =>
            d.k === "c" &&
            d.s === plainS &&
            d.b[0] === b0 &&
            d.b[1] === b1 &&
            (!drill.g || d.g === drill.g),
        );
        assert.ok(built && built.k === "c", `${id}: missing built choice drill: ${plainS}`);
        for (const opt of built.o.slice(1)) {
          assert.ok(
            typeof built.e?.[opt] === "string" && built.e[opt].trim().length > 0,
            `${id}: missing distractor explanation for « ${opt} » in « ${plainS} »`,
          );
        }
      }
    }
    const fixDrills = pointDrills.filter(d => d.k === "f");
    const okRatio = fixDrills.filter(d => Array.isArray(d.r) && d.r.length === 0).length / fixDrills.length;
    assert.ok(okRatio >= 0.4, `${id}: empty-r fix ratio ${okRatio.toFixed(3)} < 0.4`);
    for (const item of contract.items)
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, id + "/" + item.id);
  }
});

test("tense-b1 batch: tiers, grouping and titles", () => {
  const tiers = {
    conditionnel: {
      core: [
        "cond-regular",
        "cond-irreg-stems",
        "cond-polite-wish",
        "si-hypothese",
      ],
      advanced: [
        "cond-stem-ortho",
        "cond-advice-expect",
        "cond-bien",
        "cond-without-si",
        "cond-au-cas-ou",
        "cond-vs-futur",
        "si-suggest",
        "cond-future-in-past",
      ],
      detail: [
        "cond-on-dirait",
        "cond-reading-uses",
      ],
    },
    "cond-incertain": {
      core: [
        "incertain-pres",
        "incertain-passe",
        "incertain-vs-ind",
      ],
      advanced: [
        "incertain-etre-agree",
        "incertain-passive",
        "incertain-serait-pp",
        "incertain-il-parait",
        "incertain-vs-other-cond",
      ],
      detail: [
        "incertain-sources",
        "incertain-hedging",
        "incertain-questions-titles",
      ],
    },
    subjonctif: {
      core: [
        "subj-regular",
        "subj-etre-avoir",
        "subj-core-irreg",
        "subj-triggers-verbs",
        "subj-triggers-emotion",
        "subj-same-subject",
      ],
      advanced: [
        "subj-two-stems",
        "subj-ier-yer",
        "subj-impersonal-irreg",
        "subj-triggers-doubt",
        "subj-conjs",
        "subj-vs-esperer-penser",
        "subj-apres-que",
        "subj-main-past",
      ],
      detail: [
        "subj-b2-conjs",
        "subj-relative-superlative",
        "subj-independent",
      ],
    },
    "plus-que-parfait": {
      core: [
        "pqp-formation",
        "pqp-before-past",
        "pqp-etre-pronom",
        "si-pqp",
      ],
      advanced: [
        "pqp-indirect",
        "pqp-avoir-agree",
        "pqp-adverbs",
        "pqp-mixed-regret",
        "pqp-si-seulement",
        "pqp-comme-si",
      ],
      detail: [
        "pqp-habit-before",
        "pqp-polite",
        "pqp-vs-passe-ant",
      ],
    },
    gerondif: {
      core: [
        "ger-formation",
        "ger-irreg-three",
        "ger-meanings",
        "ger-same-subject",
      ],
      advanced: [
        "ger-tout-en",
        "ger-cer-spell",
        "ger-pronouns",
        "ger-negation",
        "ger-vs-ppres",
      ],
      detail: [
        "ger-compound-form",
        "ger-idioms",
        "ger-absolute-clause",
      ],
    },
    modaux: {
      core: [
        "devoir-obligation-guess",
        "devoir-cond-past",
        "pouvoir-vs-savoir",
        "prohibition-vs-unnecessary",
        "periphrases-stages",
      ],
      advanced: [
        "devoir-pc-ambiguous",
        "devoir-imparfait",
        "pouvoir-cond",
        "pouvoir-pc-imparfait",
        "il-se-peut-que",
        "puis-je-detail",
        "permission-ability-phrases",
        "periphrases-syntax",
        "venir-de-no-time",
        "en-train-de-no-state",
        "periphrases-more",
      ],
      detail: [
        "devoir-du-ortho",
        "faillir-tenses",
      ],
    },
  };
  for (const [id, expected] of Object.entries(tiers)) {
    const point = data.points.find(p => p.id === id)!;
    for (const [tier, rules] of Object.entries(expected)) {
      assert.deepEqual(point.rules.filter(r => r.tier === tier).map(r => r.id), rules, id + "/" + tier);
    }
    const groups = point.rules.map(r => r.group).filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, id);
    for (const rule of point.rules) {
      assert.ok([...rule.h].length <= 30, id + "/" + rule.id);
      assertPaired(rule.h, "「", "」");
      assert.ok(rule.ex.length <= 8, id + "/" + rule.id);
      for (const [fr] of rule.ex) assert.ok(!/[\p{Script=Han}↔（）]/u.test(fr), id + "/" + rule.id + ": " + fr);
    }
  }
});

test("determiner batch: complete contracts, locked nomination pools, a drill for every item, every distractor explained", () => {
  const pools: Record<string, readonly [number, number, number]> = {
    "accord-pp": [56, 4, 6],
    partitif: [58, 4, 7],
    contraction: [45, 4, 8],
    "articles-nuances": [70, 4, 9],
    "art-gender": [54, 4, 9],
    "adj-agree": [62, 4, 8],
    pluriel: [60, 4, 7],
    "adj-place": [51, 4, 6],
    proportion: [59, 4, 6],
  };
  const files = readCoverageDir("data/grammar/coverage");
  const allProblems = checkCoverage(data, files);
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  for (const [id, [f, a, o]] of Object.entries(pools)) {
    const filePrefix = `data/grammar/coverage/${id}.json`;
    const ptProblems = allProblems.filter((msg) => msg.startsWith(filePrefix));
    assert.deepEqual(ptProblems, [], id);
    assert.ok(COVERAGE_REQUIRED.includes(id), `COVERAGE_REQUIRED missing ${id}`);
    const contract = JSON.parse(readFileSync(filePrefix, "utf8")) as {
      candidates: { id: string; text: string }[];
      items: { id: string; drills?: unknown[] }[];
    };
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      id,
    );
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    for (const item of contract.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, id + "/" + item.id);
    }
  }

  function validateSourceChoices(
    drillMap: Record<string, Record<string, unknown>[]>,
  ): { count: number; problems: string[] } {
    const problems: string[] = [];
    let count = 0;
    for (const [ptId, list] of Object.entries(drillMap)) {
      for (const drill of list) {
        if ((drill.k ?? "c") !== "c") continue;
        count++;
        const ctx = `${ptId}: ${String(drill.s ?? "")}`;
        if ("e" in drill) problems.push(`${ctx}: unexpected standalone e field`);
        const s = typeof drill.s === "string" ? drill.s : "";
        const brackets = [...s.matchAll(/\[[^\[\]]+\]/g)];
        if (brackets.length !== 1) problems.push(`${ctx}: expected exactly one [answer] bracket`);
        if (!Array.isArray(drill.x) || drill.x.length < 2 || drill.x.length > 3) {
          problems.push(`${ctx}: x must be an array of 2-3 distractors`);
        } else {
          for (const entry of drill.x) {
            if (
              !Array.isArray(entry) ||
              entry.length !== 2 ||
              typeof entry[0] !== "string" ||
              !entry[0].trim() ||
              typeof entry[1] !== "string" ||
              !entry[1].trim()
            ) {
              problems.push(`${ctx}: each x entry must be [nonempty form, nonempty why]`);
            }
          }
        }
      }
    }
    return { count, problems };
  }

  // Canary: ensure bare-string x + standalone e fails validation
  const canary = validateSourceChoices({
    canary: [
      {
        s: "Il a [pris] le train.",
        x: ["prise", "prit"],
        e: { prise: "阴性", prit: "简单过去时" },
        z: "他乘了火车。",
        y: "test",
        g: "pp-audible-fem",
      },
    ],
  });
  assert.ok(canary.problems.length > 0, "canary check must reject bare-string x + standalone e");

  const { drills: newDrills } = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-determiner.json", "utf8"),
  ) as { drills: Record<string, Record<string, unknown>[]> };
  const srcCheck = validateSourceChoices(newDrills);
  assert.ok(srcCheck.count > 0, "expected choice drills in coverage-determiner.json");
  assert.deepEqual(srcCheck.problems, []);

  // Artifact regression guard: every choice distractor in all determiner points has nonempty explanation
  let totalChoice = 0;
  for (const id of Object.keys(pools)) {
    const point = data.points.find((p) => p.id === id);
    assert.ok(point, `missing point ${id}`);
    for (const d of point.drills) {
      if (d.k !== "c") continue;
      totalChoice++;
      const answer = d.s.slice(d.b[0], d.b[1]);
      assert.ok(d.o.includes(answer), `${id}: options missing answer « ${answer} » in « ${d.s} »`);
      for (const opt of d.o) {
        if (opt === answer) continue;
        const why = d.e?.[opt];
        assert.ok(
          typeof why === "string" && why.trim().length > 0,
          `${id}: missing distractor explanation for « ${opt} » in « ${d.s} »`,
        );
      }
    }
  }
  assert.ok(totalChoice > 0);
});

test("determiner batch: tiers, grouping, titles and cross topics", () => {
  const tiers: Record<string, { core: string[]; advanced: string[]; detail: string[] }> = {
    "accord-pp": {
      core: ["pp-etre-passive", "pp-avoir-cod", "pp-coi-no-agree", "pp-pronominal-cod-coi"],
      advanced: ["pp-en-invar", "pp-fait-inf-invar", "pp-pronominal-essential", "pp-audible-fem", "pp-impersonal-invar"],
      detail: ["pp-measure-literal-fig", "pp-laisse-perception", "pp-elliptic-prep", "pp-antecedent-edge-cases"],
    },
    partitif: {
      core: ["partitif-forms", "negation-de", "quantity-de", "preference-def", "count-vs-mass"],
      advanced: ["etre-neg-keep", "faire-jouer-partitif", "zero-article-fixed", "besoin-envie-de", "adj-before-plural-de", "partitif-en"],
      detail: ["bien-plupart-keep", "avec-abstract-noun", "h-aspire-partitif"],
    },
    contraction: {
      core: ["a-contract", "de-contract", "partitif-vs-contract"],
      advanced: ["pronoun-no-contract", "h-aspire-and-adj", "negation-de-vs-contract", "de-absorbs-indef", "contract-fixed-frames", "a-composition-idiom", "place-names-contract"],
      detail: ["surnames-no-contract"],
    },
    "articles-nuances": {
      core: ["art-de-bare-vs-def", "art-noun-de-noun", "art-zero-structures", "art-generic-choice"],
      advanced: ["art-avec-abstract", "art-neg-keep", "art-besoin-envie-de", "art-adj-plural-de", "art-des-two-origins", "art-body-and-price", "art-weather-and-works", "art-noun-de-inf-definite", "art-titles-names", "art-partitive-modified", "art-body-possessive-adj", "art-ni-definite-keep", "art-sans-modified"],
      detail: ["art-apposition-pairs-zero"],
    },
    "art-gender": {
      core: ["articles-basic", "def-vs-indef", "elision-liaison", "suffix-tendencies"],
      advanced: ["h-aspire", "exc-age-fem", "exc-e-masc", "exc-other-suffixes", "homonym-gender", "hidden-gender-l", "gender-by-meaning", "clipped-word-gender", "person-noun-feminine", "epicene-fixed-gender"],
      detail: ["profession-feminisation", "double-gender-special"],
    },
    "adj-agree": {
      core: ["adj-regular", "adj-mixed-gender", "adj-suffix-families", "adj-bel-nouvel-vieil"],
      advanced: ["adj-et-c-irreg", "adj-plural-al-eau", "adj-color-invar", "adj-demi-nu", "adj-as-adverb", "adj-invariable-words", "adj-attribut-agree"],
      detail: ["adj-agree-edge-cases", "adj-fol-mol-literary", "adj-chic-super-invar", "adj-compound-agree"],
    },
    pluriel: {
      core: ["pl-regular-sxz", "pl-article-sound", "pl-eau-au-eu", "pl-al-aux"],
      advanced: ["pl-fem-adj-regular", "pl-ail-exceptions", "pl-ou-seven-x", "pl-irreg-core", "pl-surnames", "pl-agreement-chain", "pl-count-mismatch", "pl-plural-only", "pl-compound-core"],
      detail: ["pl-ciel-aieul", "pl-compound-nouns", "pl-loanwords"],
    },
    "adj-place": {
      core: ["adj-after-default", "adj-before-bags", "adj-two-around", "adj-meaning-shift"],
      advanced: ["adj-dernier-prochain", "adj-before-elision", "adj-before-des-to-de", "adj-subjective-front", "adj-differents-divers", "adj-nouveau-neuf-nuances", "adj-long-complement-post"],
      detail: ["adj-meaning-shift-more", "adj-front-liaison"],
    },
    proportion: {
      core: ["prop-fractions-pct", "prop-approx-words", "prop-verb-agree", "prop-change-de-a"],
      advanced: ["prop-plupart-det", "prop-million-vs-mille", "prop-decimals-format", "prop-value-verbs", "prop-multiples", "prop-points-vs-pct"],
      detail: ["prop-vingt-cent-s"],
    },
  };
  const checkContiguousGroups = (rules: { group?: string }[], ctx: string) => {
    const groups = rules.map((r) => r.group).filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, ctx);
  };
  for (const [id, expected] of Object.entries(tiers)) {
    const point = data.points.find((p) => p.id === id)!;
    for (const [tier, ruleIds] of Object.entries(expected)) {
      const tierRules = point.rules.filter((r) => r.tier === tier);
      assert.deepEqual(tierRules.map((r) => r.id), ruleIds, id + "/" + tier);
      checkContiguousGroups(tierRules, id + "/" + tier + " groups");
    }
    checkContiguousGroups(point.rules, id + " groups");
    for (const rule of point.rules) {
      assert.ok([...rule.h].length <= 30, id + "/" + rule.id);
      assertPaired(rule.h, "「", "」");
      assert.ok(rule.ex.length <= 8, id + "/" + rule.id);
      for (const [fr] of rule.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}/u, `${id}/${rule.id} ex has Han: ${fr}`);
        assert.ok(!fr.includes("↔"), `${id}/${rule.id} ex has ↔: ${fr}`);
        assert.doesNotMatch(fr, /[（）]/, `${id}/${rule.id} ex has fullwidth parens: ${fr}`);
      }
    }
  }

  const expectedCross: Record<string, [string, ...string[]]> = {
    "pp-agreement-fronted-cod": ["accord-pp#pp-avoir-cod", "interrogation#int-quel-lequel", "passe-compose#avoir-cod-agree"],
    "pp-audible-feminine": ["accord-pp#pp-audible-fem", "passe-compose#pp-is-it"],
    "pp-en-invariable": ["accord-pp#pp-en-invar", "passe-compose#avoir-cod-agree", "y-en#en-no-pp-agree"],
    "neg-article-de": ["partitif#negation-de", "contraction#negation-de-vs-contract"],
    "etre-neg-keeps-article": ["partitif#etre-neg-keep", "articles-nuances#art-neg-keep", "contraction#negation-de-vs-contract"],
    "neg-contrast-keeps-article": ["articles-nuances#art-neg-keep", "partitif#negation-de"],
    "neg-emphatic-un": ["articles-nuances#art-neg-keep", "partitif#negation-de"],
    "besoin-envie-de": ["articles-nuances#art-besoin-envie-de", "contraction#de-absorbs-indef", "partitif#besoin-envie-de"],
    "des-de-before-adjective": ["articles-nuances#art-adj-plural-de", "partitif#adj-before-plural-de"],
    "des-kept-fixed-compounds": ["articles-nuances#art-adj-plural-de", "adj-place#adj-before-des-to-de"],
    "du-des-identity": ["contraction#partitif-vs-contract", "articles-nuances#art-des-two-origins"],
    "zero-article-structures": ["articles-nuances#art-zero-structures", "partitif#zero-article-fixed"],
    "avec-abstract-noun": ["articles-nuances#art-avec-abstract", "partitif#avec-abstract-noun"],
    "plupart-de-det": ["proportion#prop-plupart-det", "partitif#bien-plupart-keep"],
    "bel-nouvel-vieil": ["adj-agree#adj-bel-nouvel-vieil", "adj-place#adj-before-elision"],
    "al-aux-plural": ["pluriel#pl-al-aux", "adj-agree#adj-plural-al-eau"],
    "fem-plural-regular": ["pluriel#pl-fem-adj-regular", "adj-agree#adj-plural-al-eau"],
    "invariable-colour-adjectives": ["adj-agree#adj-color-invar", "pluriel#pl-fem-adj-regular"],
    "h-aspire-article": ["art-gender#h-aspire", "contraction#h-aspire-and-adj"],
    "h-aspire-du-de-la": ["contraction#h-aspire-and-adj", "partitif#h-aspire-partitif"],
    "h-aspire-no-liaison": ["art-gender#h-aspire", "pluriel#pl-article-sound"],
    "article-marks-number": ["pluriel#pl-article-sound", "art-gender#articles-basic"],
    "eur-euse-trice-feminine": ["adj-agree#adj-suffix-families", "art-gender#person-noun-feminine"],
    "fixed-gender-person-nouns": ["art-gender#epicene-fixed-gender", "adj-agree#adj-regular"],
    "jouer-a-jouer-de": ["partitif#faire-jouer-partitif", "contraction#contract-fixed-frames"],
    "mal-a-body-part": ["articles-nuances#art-body-and-price", "contraction#contract-fixed-frames"],
    "en-replaces-partitive": ["y-en#en-de-partitif-place", "partitif#partitif-en"],
    "cest-masc-sg-adjective": ["cest-ilest#ci-cest-comment", "adj-agree#adj-attribut-agree"],
    "cod-coi-agreement-bridge": ["accord-pp#pp-coi-no-agree", "pronoms-objet#obj-cod-agree-bridge"],
    "passive-ete-invariable": ["passif#passif-pc-a-ete", "accord-pp#pp-etre-passive"],
    "neg-article-de-negation": ["partitif#negation-de", "negation#neg-article-de"],
    "country-prepositions": ["place-prep#pp-country-masc", "contraction#place-names-contract"],
    "ni-ni-article": ["restriction#rest-ni-ni-article", "articles-nuances#art-zero-structures"],
    "ne-que-keeps-article": ["restriction#rest-ne-que-article", "articles-nuances#art-neg-keep"],
    "million-milliard-de": ["nombres-temps#nt-million-milliard", "proportion#prop-million-vs-mille"],
    "vingt-cent-plural-s": ["nombres-temps#nt-vingt-cent-mille", "proportion#prop-vingt-cent-s"],
    "pronoun-no-contract-inf": ["contraction#pronoun-no-contract", "pronoms-objet#obj-place-inf"],
    "quantity-de-beaucoup": ["partitif#quantity-de", "mots-confondus#mc-tres-beaucoup"],
    "adj-as-adverb-invariable": ["adverbes#adv-adj-invariable", "adj-agree#adj-as-adverb"],
    "tout-adverb-agreement": ["adverbes#adv-tout-agree", "adj-agree#adj-agree-edge-cases", "indefinis#indef-tout-adverb"],
    "nouveau-vs-neuf": ["adj-place#adj-nouveau-neuf-nuances", "mots-confondus#mc-neuf-nouveau"],
    "que-relative-pp-agreement": ["accord-pp#pp-avoir-cod", "relatifs#rel-que-pp-agree"],
    "pronominal-pp-agreement": ["pronominaux#pron-pp-cod-agree", "accord-pp#pp-pronominal-cod-coi", "passe-compose#pron-pp-agree"],
    "pronominal-pp-essential": ["pronominaux#pron-pp-essential", "accord-pp#pp-pronominal-essential"],
    "pronominal-body-part-article": ["pronominaux#pron-body-def", "articles-nuances#art-body-and-price", "poss-dem#poss-body-def"],
    "se-laisser-inf-dual": ["accord-pp#pp-laisse-perception", "passif-autres#pa-se-voir-agree"],
    "se-voir-inf-invariable": ["accord-pp#pp-laisse-perception", "passif-autres#pa-se-voir"],
    "article-city-contraction": ["contraction#place-names-contract", "place-prep#pp-article-cities"],
    "compound-prep-a-contraction": ["contraction#a-contract", "lieu#lieu-route-direction"],
    "compound-prep-de-contraction": ["contraction#de-contract", "lieu#lieu-locutions-de"],
    "country-gender-prep": [
      "place-prep#pp-country-fem-vowel",
      "art-gender#gender-by-meaning",
      "articles-nuances#art-titles-names",
      "contraction#place-names-contract",
    ],
    "demi-agreement": ["nombres-temps#nt-demi-agree", "adj-agree#adj-demi-nu"],
    "freq-par-zero-article": ["nombres-temps#nt-frequency-tous-par", "articles-nuances#art-zero-structures", "prepositions#prep-par-core"],
    "number-forms-invariable": ["nombres-temps#nt-vingt-cent-mille", "pluriel#pl-regular-sxz"],
    "ordinal-vingt-cent-no-s": ["nombres-temps#nt-num-as-ordinal-invar", "proportion#prop-vingt-cent-s"],
    "mon-amie-hidden-gender": ["poss-dem#poss-adj-vowel-mon", "art-gender#hidden-gender-l"],
    "certain-position-meaning": ["adj-place#adj-meaning-shift", "indefinis#indef-certains"],
    "meme-position-meaning": ["adj-place#adj-meaning-shift", "indefinis#indef-meme-quelconque"],
    "indef-de-adj-vs-personne-fem": ["indefinis#indef-quelquun-de-adj", "adj-agree#adj-regular"],
    "quelque-approx-number": ["proportion#prop-approx-words", "indefinis#indef-literary-variants"],
    "avoir-lair-agreement": ["adj-agree#adj-agree-edge-cases", "comparaison-nuances#cn-appear-on-dirait"],
    "comparatif-multiples": ["proportion#prop-multiples", "comparaison-nuances#cn-multiples"],
    "plus-de-number": [
      "comparatif#comp-plus-de-num",
      "comparaison-nuances#cn-plus-de-num",
      "proportion#prop-approx-words",
    ],
    "superlatif-adj-position": ["adj-place#adj-before-bags", "comparatif#comp-superlatif-basic"],
    "superlatif-possible-des-plus": ["adj-agree#adj-agree-edge-cases", "comparatif#comp-superlatif-ext"],
    "ni-ni-definite-keep": ["restriction#rest-ni-ni-article", "articles-nuances#art-ni-definite-keep"],
    "sans-article-exceptions": ["articles-nuances#art-sans-modified", "negation-nuances#nn-sans-neg", "prepositions#prep-sans-compound"],
    "zero-article-profession-identity": ["cest-ilest#ci-ilest-adj-job", "partitif#zero-article-fixed"],
    "job-modified-cest-article": ["cest-ilest#ci-job-modified", "articles-nuances#art-titles-names"],
    "unit-price-definite-article": ["articles-nuances#art-body-and-price", "prepositions#prep-unit-price-le"],
  };
  const actualCross: Record<string, [string, ...string[]]> = {};
  for (const id of Object.keys(tiers)) {
    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      items: { cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] } }[];
    };
    for (const item of contract.items) {
      if (!item.cross) continue;
      const sig: [string, ...string[]] = [
        `${item.cross.owner.point}#${item.cross.owner.rule}`,
        ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
      ];
      if (actualCross[item.cross.topic]) {
        assert.deepEqual(actualCross[item.cross.topic], sig, `inconsistent cross ${item.cross.topic}`);
      } else {
        actualCross[item.cross.topic] = sig;
      }
    }
  }
  assert.deepEqual(actualCross, expectedCross);
});

test("syntax-2 coverage batch: complete contracts, locked nomination pools, a drill for every item", () => {
  assert.deepEqual(
    checkCoverage(data, readCoverageDir("data/grammar/coverage")),
    [],
  );
  const { drills } = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-syntax-2.json", "utf8"),
  ) as {
    drills: Record<
      string,
      {
        k?: string;
        s?: string;
        q?: string;
        x?: unknown[];
        e?: unknown;
        r?: string[];
        g?: string;
      }[]
    >;
  };
  const pools = {
    "mise-en-relief": [43, 8, 7],
    nominalisation: [47, 8, 4],
    impersonnel: [47, 8, 6],
    causatif: [39, 8, 4],
  } as const;
  const ids = (prefix: string, count: number) =>
    Array.from(
      { length: count },
      (_, i) => prefix + String(i + 1).padStart(2, "0"),
    );
  let personChecked = 0;
  const subjectInBlank: string[] = [];
  const SUBJECTS = new Set(["je", "j'", "tu", "il", "elle", "on", "nous", "vous", "ils", "elles"]);
  for (const [id, [f, a, o]] of Object.entries(pools)) {
    const contract = JSON.parse(
      readFileSync(`data/grammar/coverage/${id}.json`, "utf8"),
    ) as {
      candidates: { id: string; text: string }[];
      items: { id: string; drills?: unknown[] }[];
    };
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      id,
    );
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    for (const item of contract.items) {
      assert.ok(
        Array.isArray(item.drills) && item.drills.length > 0,
        `${id}/${item.id}`,
      );
    }
    const point = data.points.find((p) => p.id === id)!;
    assert.ok(point, id);
    const srcList = drills[id] ?? [];
    for (const raw of srcList) {
      const kind = raw.k ?? "c";
      if (kind === "c") {
        assert.ok(
          Array.isArray(raw.x) && raw.x.length >= 2 && raw.x.length <= 3,
          `${id}: choice x length: ${raw.s}`,
        );
        assert.equal("e" in raw, false, `${id}: choice must not have top-level e: ${raw.s}`);
        for (const entry of raw.x) {
          assert.ok(
            Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              entry[0].trim().length > 0 &&
              typeof entry[1] === "string" &&
              entry[1].trim().length > 0,
            `${id}: choice distractor must be [form, why]: ${raw.s}`,
          );
        }
      }
      if (kind === "x") {
        const matches = point.drills.filter(
          (d) => d.k === "x" && d.q === raw.q && d.g === raw.g,
        );
        assert.equal(matches.length, 1, `${id}: transform match for ${raw.q}`);
      } else {
        const re = kind === "f" ? /^([^{}]*)\{([^{}]+)\}([^{}]*)$/ : /^([^[\]]*)\[([^[\]]+)\]([^[\]]*)$/;
        const m = typeof raw.s === "string" ? re.exec(raw.s) : null;
        assert.ok(m, `${id}: invalid source brackets: ${raw.s}`);
        const s = m[1] + m[2] + m[3];
        const b: [number, number] = [m[1].length, m[1].length + m[2].length];
        const matches = point.drills.filter(
          (d) =>
            d.k === kind &&
            d.s === s &&
            "b" in d &&
            d.b[0] === b[0] &&
            d.b[1] === b[1] &&
            d.g === raw.g,
        );
        assert.equal(matches.length, 1, `${id}: drill match for ${s}`);
        if (kind === "c") {
          const built = matches[0];
          assert.equal(built.k, "c");
          const ans = built.s.slice(built.b[0], built.b[1]);
          const srcWhy = new Map(
            (raw.x as [string, string][]).map(([form, why]) => [form, why.trim()]),
          );
          for (const opt of built.o) {
            if (opt === ans) continue;
            const why: string | undefined = built.e?.[opt];
            assert.ok(
              typeof why === "string" && why.trim().length > 0,
              `${id}: missing distractor why for ${opt} in ${built.s}`,
            );
            assert.equal(why, srcWhy.get(opt), `${id}: mismatched why for ${opt} in ${built.s}`);
            // GEN-SPEC, drill format: a distractor that differs from the answer only in person can be ruled out at a glance.
            // When the blank itself holds the subject pronoun and the distractor changes it (« [il est] » / « ils sont »),
            // the stem gives no person away: the drill tests the subject, so it is listed below instead.
            const subj = (form: string) => form.toLowerCase().split(/\s+/u)[0];
            const leak = personLeak(ans, opt);
            if (leak && SUBJECTS.has(subj(ans)) && SUBJECTS.has(subj(opt)) && subj(ans) !== subj(opt)) {
              subjectInBlank.push(`${built.s} | ${opt}`);
              continue;
            }
            assert.equal(leak, null, `${id}: person-only distractor ${opt} in ${built.s}`);
            personChecked++;
          }
        }
      }
    }
    for (const d of point.drills) {
      if (d.k !== "c") continue;
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        const why = d.e?.[opt];
        assert.ok(
          typeof why === "string" && why.trim().length > 0,
          `${id}: built choice missing e[${opt}] in ${d.s}`,
        );
      }
    }
    for (const rule of point.rules) {
      const count = point.drills.filter((d) => d.g === rule.id).length;
      assert.ok(count >= 3, `${id}/${rule.id}: expected >= 3 drills, got ${count}`);
    }
    const newFix = srcList.filter((d) => d.k === "f");
    assert.ok(newFix.length > 0, `${id}: expected new fix drills`);
    const emptyFix = newFix.filter((d) => Array.isArray(d.r) && d.r.length === 0).length;
    assert.ok(
      emptyFix / newFix.length >= 0.4,
      `${id}: new fix drills with empty r = ${emptyFix}/${newFix.length} < 0.4`,
    );
    if (id === "causatif") {
      assert.equal(
        srcList.filter((d) => (d.k ?? "c") === "c").length,
        0,
        "causatif must not add new choice drills",
      );
      const byOptionSet = new Map<string, Set<string>>();
      for (const d of point.drills) {
        if (d.k !== "c") continue;
        const key = JSON.stringify([...d.o].sort());
        const ans = d.s.slice(d.b[0], d.b[1]);
        const set = byOptionSet.get(key) ?? new Set<string>();
        set.add(ans);
        byOptionSet.set(key, set);
      }
      for (const [key, answers] of byOptionSet) {
        assert.equal(
          answers.size,
          1,
          `causatif choice drills with same option set ${key} have conflicting answers: ${[...answers].join(", ")}`,
        );
      }
    }
  }
  // Every distractor of the batch's new choice drills went through the person-leak check above.
  assert.ok(personChecked >= 150, `person-leak check ran on ${personChecked} distractors`);
  // The impersonal il of clock time stays singular before a plural « huit heures »: here il vs ils is what is tested.
  assert.deepEqual(subjectInBlank, ["Regarde ta montre : il est déjà huit heures. | ils sont"]);
});

test("syntax-2 coverage batch: tiers, grouping and titles", () => {
  const tiers = {
    "mise-en-relief": {
      core: ["mr-cest-qui", "mr-cest-que", "mr-prep-fronted", "mr-ce-qui-que"],
      advanced: [
        "mr-ce-dont-a-quoi",
        "mr-dislocation",
        "mr-voila-duree",
        "mr-topic-cest-ce",
        "mr-cest-parce-que",
        "mr-label-cest",
      ],
      detail: ["mr-ce-sont-register", "mr-cest-clause-adv", "mr-other-focus"],
    },
    nominalisation: {
      core: [
        "nom-verb-suffixes",
        "nom-verb-irregular",
        "nom-adj-suffixes",
        "nom-sentence-restructure",
      ],
      advanced: [
        "nom-verb-suffixes-more",
        "nom-gender-agreement",
        "nom-same-verb-diff-sense",
        "nom-negation-connectors",
        "nom-negation-lack",
        "nom-que-clause",
        "nom-indirect-question",
        "nom-headline-style",
      ],
      detail: [
        "nom-suffix-gender-bounds",
        "nom-fine-paronyms",
        "nom-support-verbs",
      ],
    },
    impersonnel: {
      core: [
        "imp-il-est-adj-de",
        "imp-faut-vaut-suffit",
        "imp-sagir-de",
        "imp-postposed-singular",
      ],
      advanced: [
        "imp-adj-mood",
        "imp-probable-vs-possible",
        "imp-semble-vs-me-semble",
        "imp-parait-que",
        "imp-passive",
        "imp-il-y-a-forms",
        "imp-il-arrive",
        "imp-weather-time-ilya",
      ],
      detail: [
        "imp-rel-pp-invar",
        "imp-formal-essays",
        "imp-written-fixed",
      ],
    },
    causatif: {
      core: [
        "caus-faire-basic",
        "caus-agent-a-par",
        "caus-pronoun-pos",
        "caus-fait-invar",
      ],
      advanced: [
        "caus-se-faire-laisser",
        "caus-perception-pp",
        "caus-laisse-pp",
        "caus-laisser-percep-order",
        "caus-rendre-adj",
      ],
      detail: ["caus-pronominal-drop-se", "caus-faire-faire-idioms"],
    },
  } as const;
  for (const [id, expected] of Object.entries(tiers)) {
    const point = data.points.find((p) => p.id === id)!;
    assert.ok(point, id);
    assert.deepEqual(
      point.rules.map((r) => r.id),
      [...expected.core, ...expected.advanced, ...expected.detail],
      `${id}/order`,
    );
    for (const [tier, rules] of Object.entries(expected)) {
      assert.deepEqual(
        point.rules.filter((r) => r.tier === tier).map((r) => r.id),
        rules,
        `${id}/${tier}`,
      );
    }
    const groups = point.rules
      .map((r) => r.group)
      .filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, id);
    for (const rule of point.rules) {
      assert.ok([...rule.h].length <= 30, `${id}/${rule.id}`);
      assertPaired(rule.h, "「", "」");
      assert.ok(
        rule.ex.length >= 2 && rule.ex.length <= 10,
        `${id}/${rule.id}: ex.length=${rule.ex.length}`,
      );
      for (const [fr] of rule.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}|↔|[（）]/u, `${id}/${rule.id}: ${fr}`);
      }
    }
  }
});

test("syntax-2 coverage batch: legal variants are never distractors, suffix-gender items own a gender-dependent drill", () => {
  const pointOf = (id: string) => {
    const point = data.points.find((p) => p.id === id);
    assert.ok(point, id);
    return point;
  };
  const contractOf = (id: string) =>
    JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      items: { id: string; strength: string; rule: string; claim: string; drills: { s: string }[] }[];
    };
  const choices = (id: string) =>
    pointOf(id).drills.flatMap((d) =>
      d.k === "c" ? [{ ...d, ans: d.s.slice(d.b[0], d.b[1]) }] : [],
    );

  // il arrive que: the indicative is a legal (dated, very formal) variant, so no indicative form may be a distractor.
  const ARRIVE_QUE = /\bil arriv\p{L}* qu(?:e |')/iu;
  const arrive = choices("impersonnel").filter((d) => ARRIVE_QUE.test(d.s) && d.g === "imp-il-arrive");
  assert.ok(arrive.length > 0, "il arrive que choice drill");
  // The reviewed Brittany drill keeps its answer and option set; the lock is tied to its exact stem.
  const brittany = arrive.filter((d) => d.s === "En Bretagne, même en juillet, il arrive qu'il fasse frais le soir.");
  assert.equal(brittany.length, 1, "reviewed il arrive que drill");
  assert.equal(brittany[0].ans, "fasse");
  assert.deepEqual([...brittany[0].o].sort(), ["faire", "faisant", "fasse"]);
  assert.deepEqual(indicativeDistractors(brittany[0]).verbs, ["faire"], "the reviewed drill is covered by the general check");
  for (const d of arrive) {
    assert.deepEqual(indicativeDistractors(d).bad, [], `indicative form used as a distractor: ${d.s}`);
    for (const opt of d.o) {
      if (opt === d.ans) continue;
      assert.doesNotMatch(d.e?.[opt] ?? "", /直陈式|indicatif|[须应]\p{Script=Han}{0,3}虚拟式/u, `${d.s}: ${opt}`);
    }
  }
  const imp = contractOf("impersonnel");
  const indicative = imp.items.find((i) => i.id === "il-arrive-que-ind-recognize");
  assert.equal(indicative?.strength, "recognize");
  assert.equal(indicative?.rule, "imp-il-arrive");
  const kept = pointOf("impersonnel").drills.find((d) => d.s === indicative?.drills[0].s);
  assert.ok(kept && kept.k === "f", "indicative variant is drilled as a correct sentence");
  assert.deepEqual(kept.r, []);
  assert.doesNotMatch(imp.items.find((i) => i.id === "il-arrive-que-subj")!.claim, /须|必须/);

  // L'important, c'est (de) + infinitive: the bare infinitive is heard in speech, so it may not be a distractor.
  const label = choices("mise-en-relief").filter((d) => d.g === "mr-label-cest" && d.ans === "de garder");
  assert.equal(label.length, 1);
  assert.deepEqual([...label[0].o].sort(), ["de garder", "de gardé", "que garder", "à garder"].sort());
  const labelRule = pointOf("mise-en-relief").rules.find((r) => r.id === "mr-label-cest")!;
  const labelDrills = pointOf("mise-en-relief").drills.filter((d) => d.g === "mr-label-cest");
  const labelClaim = contractOf("mise-en-relief").items.find((i) => i.id === "label-cest-de-inf")!.claim;
  for (const txt of [
    labelRule.text,
    ...(labelRule.formula ?? []),
    ...labelRule.ex.flat(),
    labelClaim,
    ...labelDrills.flatMap((d) => [d.y, ...(d.k === "c" ? Object.values(d.e ?? {}) : [])]),
  ]) {
    assert.doesNotMatch(txt, /不能省略|不省|须保留/, txt);
  }

  // A must item that teaches a suffix's gender needs a drill whose answer depends on that gender:
  // the determiner hides the gender and the four options are the agreement forms of one word.
  const nom = contractOf("nominalisation");
  for (const [itemId, rule, s, ans, options] of [
    ["age-masc", "nom-verb-suffixes", "Notre chauffage est tombé en panne en plein mois de janvier.", "tombé", ["tombé", "tombée", "tombés", "tombées"]],
    ["aison-at", "nom-verb-suffixes-more", "Depuis qu'elle révise en groupe, ses résultats sont excellents.", "excellents", ["excellent", "excellente", "excellents", "excellentes"]],
    ["ance-ence-verbal", "nom-verb-suffixes-more", "Les voyageurs ont été interrogés : leur préférence pour les trajets directs est évidente.", "évidente", ["évident", "évidente", "évidents", "évidentes"]],
    ["ance-ence-adj", "nom-adj-suffixes", "Notre tolérance envers ces comportements est très limitée.", "limitée", ["limité", "limitée", "limités", "limitées"]],
    ["itude-ie-ise", "nom-adj-suffixes", "Votre franchise est appréciée de tous vos collègues.", "appréciée", ["apprécié", "appréciée", "appréciés", "appréciées"]],
  ] as const) {
    const item = nom.items.find((i) => i.id === itemId);
    assert.ok(item && item.strength === "must" && item.rule === rule, itemId);
    assert.ok(item.drills.some((d) => d.s === s), `${itemId}: contract cites the gender drill`);
    const built = choices("nominalisation").filter((d) => d.s === s);
    assert.equal(built.length, 1, itemId);
    assert.equal(built[0].g, rule, itemId);
    assert.equal(built[0].ans, ans, itemId);
    assert.deepEqual([...built[0].o].sort(), [...options].sort(), itemId);
    assert.doesNotMatch(s, /\b(le|la|un|une|ce|cet|cette|son|sa|ma|mon|ta|ton)\s+(chauffage|résultats|préférence|tolérance|franchise)\b/i, itemId);
  }

  // A claim that lists several word pairs needs a choice drill for each word it tells apart.
  const citedChoices = (itemId: string, rule = "nom-same-verb-diff-sense") => {
    const item = nom.items.find((i) => i.id === itemId);
    assert.ok(item && item.rule === rule, itemId);
    return item.drills.flatMap((cited) => choices("nominalisation").filter((d) => d.s === cited.s && d.g === item.rule));
  };
  const leverPaie = citedChoices("lever-levee-paie");
  for (const [ans, rival] of [["la levée", "le lever"], ["le lever", "la levée"], ["paie", "paiement"]] as const) {
    assert.ok(
      leverPaie.some((d) => d.ans === ans && d.o.includes(rival)),
      `lever-levee-paie: no choice drill answers ${ans} against ${rival}`,
    );
  }
  // Process vs result is read off the context: at least two cited choice drills gloss the same word with the same
  // options and a different answer, so nothing but the rest of the sentence can decide.
  const senses = citedChoices("process-vs-result");
  const optionSet = (d: { o: string[] }) => [...d.o].sort().join(" | ");
  assert.ok(
    senses.some((x) => senses.some((y) => optionSet(x) === optionSet(y) && x.ans !== y.ans)),
    "process-vs-result: no pair of choice drills with one option set and two answers",
  );
  // The reviewed pair keeps its answers; the lock is tied to the exact stems.
  for (const [s, ans] of [
    ["Cette traduction est épuisée en librairie : le mot « traduction » désigne ici le livre traduit.", "le livre traduit"],
    ["La traduction de ce roman a duré deux ans : le mot « traduction » désigne ici l'acte de traduire.", "l'acte de traduire"],
  ] as const) {
    assert.deepEqual(senses.filter((d) => d.s === s).map((d) => d.ans), [ans], s);
  }
  // The self-referring sentence that named its own answer is gone.
  assert.ok(!pointOf("nominalisation").drills.some((d) => d.s.startsWith("Dans cette phrase, la traduction")));
  const roles = citedChoices("de-possessive-ambiguity", "nom-sentence-restructure");
  assert.ok(
    roles.some((x) => roles.some((y) =>
      optionSet(x) === optionSet(y) && x.ans === "l'auteur de la critique" && y.ans === "la personne critiquée",
    )),
    "de-possessive-ambiguity: same options must distinguish the author from the target",
  );
  const possessiveRoles = roles.filter((d) => d.s.includes("Son évaluation"));
  assert.ok(
    possessiveRoles.some((x) => possessiveRoles.some((y) =>
      optionSet(x) === optionSet(y) && x.ans === "la personne qui évalue" && y.ans === "la personne évaluée",
    )),
    "de-possessive-ambiguity: the same possessive must refer to both roles in different contexts",
  );
});

test("syntax-2 coverage batch: past events allow both singular cleft tenses", () => {
  const point = data.points.find((p) => p.id === "mise-en-relief")!;
  for (const stem of [
    "Ce sont nous qui avons rédigé le compte rendu.",
    "Ce sont de ces archives que l'historienne a parlé durant sa conférence.",
  ]) {
    const d = point.drills.find((drill) => drill.s === stem);
    assert.ok(d && d.k === "f", stem);
  }
});

test("syntax-2 coverage batch: the parce que + noun correction accepts every causal phrase that fits the sentence", () => {
  const point = data.points.find((p) => p.id === "nominalisation")!;
  const stem = "Le concert en plein air a été reporté parce que l'orage.";
  const drills = point.drills.filter((d) => d.s === stem);
  assert.equal(drills.length, 1, stem);
  const d = drills[0];
  assert.ok(d.k === "f" && d.g === "nom-negation-connectors", stem);
  assert.equal(d.s.slice(d.b[0], d.b[1]), "parce que l'orage");
  // The explanation gives examples instead of presenting two phrases as the only choices.
  assert.match(d.y, /如 à cause de l'orage、en raison de l'orage、du fait de l'orage/u);
});

test("pronoun-5a coverage batch: complete contracts, locked nomination pools, drills, distractors, tiers, cross, legal variants, ABS_RE and pitfall guards", () => {
  const BATCH_5A = ["pronoms-objet", "y-en", "double-pronoms"] as const;
  const files = readCoverageDir("data/grammar/coverage");
  for (const id of BATCH_5A) {
    assert.ok(files.some((f) => f.file.endsWith(`${id}.json`)), `missing coverage file for ${id}`);
  }
  assert.deepEqual(checkCoverage(data, files), []);

  // 1. Locked three-party candidate pools & every item cites at least one retained drill
  const pools: Record<(typeof BATCH_5A)[number], [number, number, number]> = {
    "pronoms-objet": [44, 12, 8],
    "y-en": [45, 12, 6],
    "double-pronoms": [33, 12, 6],
  };
  const ids = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  const minItems: Record<(typeof BATCH_5A)[number], number> = {
    "pronoms-objet": 40,
    "y-en": 40,
    "double-pronoms": 32,
  };
  const contracts = new Map<string, {
    candidates: { id: string; by: string; text: string }[];
    decisions: { id: string }[];
    items: {
      id: string;
      kind: string;
      strength: string;
      rule: string;
      drills?: { s: string }[];
      cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
    }[];
  }>();
  for (const id of BATCH_5A) {
    const c = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8"));
    contracts.set(id, c);
    const [fn, an, on] = pools[id];
    assert.deepEqual(
      c.candidates.map((x: { id: string }) => x.id),
      [...ids("F-", fn), ...ids("A-", an), ...ids("O-", on)],
      `${id}: candidate pool ids drifted`,
    );
    assert.ok(c.items.length >= minItems[id], `${id}: items ${c.items.length} < ${minItems[id]}`);
    const kinds = new Set(c.items.map((it: { kind: string }) => it.kind));
    for (const k of ["condition", "blocker", "exception", "register", "boundary", "error"]) {
      assert.ok(kinds.has(k), `${id}: missing kind ${k}`);
    }
    const byStr = { must: 0, preferred: 0, recognize: 0 };
    for (const it of c.items) {
      byStr[it.strength as keyof typeof byStr]++;
      assert.ok((it.drills?.length ?? 0) >= 1, `${id}/${it.id}: every item (including recognize) must cite >= 1 drill`);
    }
    assert.ok(byStr.must > c.items.length / 2, `${id}: must should be majority (${byStr.must}/${c.items.length})`);
    assert.ok(byStr.preferred >= 2, `${id}: preferred ${byStr.preferred} < 2`);
    assert.ok(byStr.recognize >= 6, `${id}: recognize ${byStr.recognize} < 6`);
  }

  // 2. Source new drills use [form, reason] tuples; built distractors all explained; personLeak check; ABS_RE check
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  const rawNew = JSON.parse(readFileSync("data/grammar/new-drills/coverage-pronoun-5a.json", "utf8")).drills as Record<
    string,
    { k?: string; s: string; x?: unknown[]; y?: string; h?: string; z?: string }[]
  >;
  const newCount = BATCH_5A.reduce((n, id) => n + (rawNew[id]?.length ?? 0), 0);
  // Expanded from 150 to 183 (<= 200) across R3/R4 reworks so every enumerated form and discrimination claim has a dedicated drill.
  assert.equal(newCount, 183, `batch 5a new drills count drifted: ${newCount}`);
  assert.ok(newCount >= 100 && newCount <= 200, `batch 5a new drills ${newCount} not in 100..200`);
  assert.ok((rawNew["pronoms-objet"]?.length ?? 0) >= 35);
  assert.ok((rawNew["y-en"]?.length ?? 0) >= 35);
  assert.ok((rawNew["double-pronoms"]?.length ?? 0) >= 30);
  const allRawNew = BATCH_5A.flatMap((id) => rawNew[id] ?? []);
  const byKind = { c: 0, t: 0, f: 0, fOk: 0, o: 0, x: 0 };
  for (const d of allRawNew) {
    const k = (d.k ?? "c") as "c" | "t" | "f" | "o" | "x";
    byKind[k]++;
    const fixReplacements = (d as { r?: string[] }).r;
    if (k === "f" && Array.isArray(fixReplacements) && fixReplacements.length === 0) byKind.fOk++;
  }
  assert.ok(byKind.c / newCount >= 0.35, `choice ratio ${byKind.c}/${newCount} < 35%`);
  assert.ok(byKind.t / newCount >= 0.15, `type ratio ${byKind.t}/${newCount} < 15%`);
  assert.ok(byKind.f / newCount >= 0.20, `fix ratio ${byKind.f}/${newCount} < 20%`);
  assert.ok(byKind.fOk * 3 >= byKind.f, `correct fix drills ${byKind.fOk}/${byKind.f} < 1/3`);
  assert.ok(byKind.o / newCount >= 0.10 && byKind.o / newCount <= 0.15, `order ratio ${byKind.o}/${newCount} not in 10–15%`);
  // Imperative tu -s boundary drills intentionally contrast va / vas without any subject pronoun giving away person.
  const IMPERATIVE_VA_VAS = new Set([
    "Cette ruelle est mal éclairée la nuit : n'y va pas seul !",
    "Tu veux découvrir l'Alsace tranquillement ? Va en train jusqu'à Strasbourg !",
    "Il n'y a plus de lait au frais : va en acheter à l'épicerie du coin !",
  ]);
  let personChecked = 0;
  for (const id of BATCH_5A) {
    const pt = data.points.find((p) => p.id === id)!;
    for (const r of pt.rules) {
      const ruleDrills = pt.drills.filter((d) => d.g === r.id);
      assert.ok(ruleDrills.length >= 3, `${id}/${r.id}: only ${ruleDrills.length} drills (< 3)`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}/${r.id}: ex length ${r.ex.length}`);
      for (const [fr] of r.ex) assert.doesNotMatch(fr, /[（）]/, `${id}/${r.id}: fullwidth parens in ${fr}`);
    }
    for (const d of rawNew[id] ?? []) {
      for (const f of ["y", "h", "z"] as const) {
        if (d[f]) assert.doesNotMatch(d[f]!, ABS_RE, `${id} new drill ${f} contains ABS_RE: ${d[f]}`);
      }
      if (d.x) {
        assert.ok(d.x.length >= 2, `${id}: choice drill needs >= 2 distractors: ${d.s}`);
        for (const pair of d.x) {
          assert.ok(
            Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string" && pair[1].trim().length > 0,
            `${id}: distractor must be [form, reason] tuple in ${d.s}`,
          );
          assert.doesNotMatch(pair[1], ABS_RE, `${id}: distractor reason contains ABS_RE: ${pair[1]}`);
        }
        const plain = d.s.replace(/[[\]{}]/g, "");
        const built = pt.drills.find((x) => x.k === "c" && x.s === plain);
        assert.ok(built && built.k === "c", `${id}: missing built choice drill for ${plain}`);
        const ans = built.s.slice(built.b[0], built.b[1]);
        for (const opt of built.o) {
          if (opt === ans) continue;
          assert.ok(built.e?.[opt]?.trim(), `${id}: built distractor ${opt} missing explanation in ${built.s}`);
          if (!IMPERATIVE_VA_VAS.has(built.s)) {
            assert.equal(personLeak(ans, opt), null, `${id}: person-only distractor ${opt} in ${built.s}`);
            personChecked++;
          }
        }
      }
    }
  }
  assert.ok(personChecked >= 150, `batch 5a person-leak check ran on ${personChecked} distractors`);

  // Also check ABS_RE on all modified old drills (drillPatches carrying y/e/h/z)
  const a12 = JSON.parse(readFileSync("data/grammar/enrich/a1-a2.json", "utf8")).points;
  const b1 = JSON.parse(readFileSync("data/grammar/enrich/b1.json", "utf8")).points;
  for (const [id, rawPt] of [["pronoms-objet", a12["pronoms-objet"]], ["y-en", a12["y-en"]], ["double-pronoms", b1["double-pronoms"]]] as const) {
    for (const pa of rawPt.drillPatches ?? []) {
      for (const f of ["y", "h", "z"] as const) {
        if (pa[f]) assert.doesNotMatch(pa[f], ABS_RE, `${id} drillPatch ${f} contains ABS_RE: ${pa[f]}`);
      }
      for (const v of Object.values((pa.e ?? {}) as Record<string, string>)) {
        assert.doesNotMatch(v, ABS_RE, `${id} drillPatch e contains ABS_RE: ${v}`);
      }
    }
  }

  // 3. Exact tiers, groups & headings (locked tuple [id, tier, group, h] + contiguous groups + paired brackets)
  const expectedRules5a: Record<(typeof BATCH_5A)[number], [string, "core" | "advanced" | "detail", string, string][]> = {
    "pronoms-objet": [
      ["obj-cod-basic", "core", "直接宾语与间接宾语", "直接宾语代词 COD 与省音、定指边界"],
      ["obj-coi-basic", "core", "直接宾语与间接宾语", "间接宾语代词 COI：lui / leur 代替 à + 人"],
      ["obj-place-simple-compound", "core", "宾语代词的位置", "简单时态、复合时态、否定与倒装的位置"],
      ["obj-place-inf", "core", "宾语代词的位置", "半助动词、介词、否定与过去不定式中的位置"],
      ["obj-place-imp", "core", "宾语代词的位置", "命令式中的代词位置、moi / toi 与不定式"],
      ["obj-cod-traps", "advanced", "容易搞混的动词搭配", "及物性错位与同动词不同义项的搭配"],
      ["obj-coi-special-verbs", "advanced", "容易搞混的动词搭配", "常用间宾动词与主宾颠倒的 manquer à"],
      ["obj-penser-a-tonic", "advanced", "容易搞混的动词搭配", "penser à 与代词式动词接人用 à + 重读代词"],
      ["obj-generic-ca", "advanced", "特殊指代与配合", "泛指答句用 ça / cela 与左移位话题复指"],
      ["obj-cod-agree-bridge", "advanced", "特殊指代与配合", "复合时态：前置直宾配合，前置间宾不配合"],
      ["obj-neutral-le-preview", "advanced", "特殊指代与配合", "中性不变 le 代替整句、表语与 le faire"],
      ["obj-special-constructions", "advanced", "特殊指代与配合", "答句不省宾语、voici / voilà、与格与重读代词"],
      ["obj-place-multi-verb", "advanced", "进阶结构与语序", "多重不定式、分属两动词与并列动词的代词"],
      ["obj-faire-laisser-place", "advanced", "进阶结构与语序", "使役 faire、laisser 与感官动词的代词位置"],
      ["obj-literary-classical", "detail", "细节与书面辨认", "古典代词前移、非人与格 lui 与伦理与格"],
      ["obj-ellipsis-and-predicates", "detail", "细节与书面辨认", "绝对用法、定指表语 la / les 与中性 le 省略"],
    ],
    "y-en": [
      ["y-place-and-a-thing", "core", "核心替代", "y：代替地点、chez + 人与 à + 事物 / 不定式"],
      ["en-de-partitif-place", "core", "核心替代", "en：代替 de + 事物 / 地点与部分、不定名词"],
      ["en-quantity-un", "core", "核心替代", "en + 数量词、量词与 un / une：肯定留否定去"],
      ["yen-position-neg", "core", "核心替代", "y 和 en 的句中、否定与倒装语序"],
      ["y-no-person", "advanced", "人的边界", "à + 人不用 y（lui / leur 或 à + 重读代词）"],
      ["en-person-boundary", "advanced", "人的边界", "de + 具体的人用重读代词 vs 数量与泛指人群用 en"],
      ["en-quantity-adj-nuances", "advanced", "数量进阶", "对比否定、aucun、en + 形容词与不定数量代词"],
      ["yen-imperatif-s", "advanced", "命令式与连用", "肯定命令式补 -s、联诵读音与否定不补 -s"],
      ["yen-imp-no-s-boundary", "advanced", "命令式与连用", "肯定命令式不补 -s 的三种边界"],
      ["yen-il-y-en-a", "advanced", "命令式与连用", "y 与 en 连用：il y en a 与普通动词避免连用"],
      ["yen-clause-neutral", "advanced", "整句、惯用语与配合", "le / en / y 代替整句话、不定式或表语"],
      ["yen-idioms", "advanced", "整句、惯用语与配合", "y 和 en 的高频固化惯用语"],
      ["en-no-pp-agree", "advanced", "整句、惯用语与配合", "现代标准法语：前置代词 en 不引起过去分词配合"],
      ["y-aller-fut-cond", "advanced", "整句、惯用语与配合", "aller 将来 / 条件式省 y 与下层不定式的 y"],
      ["yen-register-variants", "detail", "细节与语体辨认", "语体变体：j'y irai、口语指人、罕用 y + en 与惯用语语体"],
      ["en-literary-and-boundaries", "detail", "细节与语体辨认", "文学 en 配合、名词补语 en 与中性 le 边界"],
    ],
    "double-pronoms": [
      ["dp-before-12-and-3", "core", "动词前五栏顺位", "动词前五栏顺位：一二人称在前与省音槽位"],
      ["dp-before-3-and-3", "core", "动词前五栏顺位", "双第三人称直宾在前、lui / leur + en 与 le leur 辨析"],
      ["dp-imperatif-aff", "core", "命令式与复合结构", "肯定命令式：直宾在前、连字符、补 -s 与分属两动词"],
      ["dp-imperatif-neg", "core", "命令式与复合结构", "否定命令式：代词回动词前，恢复弱式与五栏顺位"],
      ["dp-compound-inf", "core", "命令式与复合结构", "复合时态、倒装、否定 / 过去不定式与副动词中的位置"],
      ["dp-imp-men-ten", "advanced", "特殊连用与限制", "肯定命令式：moi / toi 遇 en 省音成 m'en / t'en"],
      ["dp-y-en-order", "advanced", "特殊连用与限制", "y 在 en 前：il y en a 的各时态与否定"],
      ["dp-forbidden-combo", "advanced", "特殊连用与限制", "禁用组合与改述：第一栏不能配第三栏或另一第一栏"],
      ["dp-reflexive-y-en", "advanced", "特殊连用与限制", "代词式动词 + y / en、中性 le 与身体部位直宾配合"],
      ["dp-spoken-drop-cod", "advanced", "语体、改述与使役", "书面规范须写全第三人称双代词"],
      ["dp-imp-my-ty-rare", "advanced", "语体、改述与使役", "罕用组合与多重代词的可读性改述（m'y / t'y、lui y）"],
      ["dp-causatif-faire", "advanced", "语体、改述与使役", "使役 faire、se faire 与 laisser 的双代词与改述"],
      ["dp-spoken-variants", "detail", "细节与语体辨认", "口语变体辨认：moi-le、moi-z-en、省直宾与绝对用法"],
      ["dp-rare-and-ambiguous", "detail", "细节与语体辨认", "书面罕用组合、laisser 前置与使役双代词歧义"],
    ],
  };
  for (const id of BATCH_5A) {
    const pt = data.points.find((p) => p.id === id)!;
    assert.deepEqual(
      pt.rules.map((r) => [r.id, r.tier, r.group, r.h]),
      expectedRules5a[id],
      `${id} rules (id / tier / group / h) drifted`,
    );
    const groups = pt.rules
      .map((r) => r.group)
      .filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, `${id}: non-contiguous rule groups`);
    for (const rule of pt.rules) {
      assertPaired(rule.h, "「", "」");
      assertPaired(rule.h, "（", "）");
    }
  }

  // 4. Exact cross-topic signatures across all 3 points
  const expectedCross5a: Record<string, [string, ...string[]]> = {
    "a-person-no-y-tonic": ["pronoms-objet#obj-penser-a-tonic", "y-en#y-no-person"],
    "a-thing-y-vs-coi": ["y-en#y-place-and-a-thing", "pronoms-objet#obj-coi-basic"],
    "causative-clitic-placement": ["causatif#caus-pronoun-pos", "double-pronoms#dp-causatif-faire", "pronoms-objet#obj-faire-laisser-place"],
    "chez-person-as-place": ["lieu#lieu-maison-chez", "toniques#ton-after-prep", "y-en#y-place-and-a-thing"],
    "clitic-cod-pp-agree": ["pronoms-objet#obj-cod-agree-bridge", "double-pronoms#dp-compound-inf"],
    "clitic-compound-neg-order": ["pronoms-objet#obj-place-simple-compound", "double-pronoms#dp-compound-inf", "y-en#yen-position-neg"],
    "clitic-infinitive-placement": ["pronoms-objet#obj-place-inf", "double-pronoms#dp-compound-inf", "y-en#yen-position-neg"],
    "cod-coi-agreement-bridge": ["accord-pp#pp-coi-no-agree", "pronoms-objet#obj-cod-agree-bridge"],
    "cod-transitivity-traps": [
      "pronoms-objet#obj-cod-traps",
      "mots-confondus#mc-partir-sortir-quitter",
      "mots-confondus#mc-voir-entendre-sens",
      "verbes-prep#vp-direct-noun-traps",
    ],
    "de-person-tonic-vs-en": ["y-en#en-person-boundary", "toniques#ton-after-prep"],
    "definite-le-vs-partitive-en": ["y-en#en-de-partitif-place", "pronoms-objet#obj-cod-basic"],
    "en-indefinite-pronouns-retain": ["y-en#en-quantity-adj-nuances", "indefinis#indef-quelques-plusieurs"],
    "en-replaces-partitive": ["y-en#en-de-partitif-place", "partitif#partitif-en"],
    "forbidden-double-pron-tonic-a": ["double-pronoms#dp-forbidden-combo", "toniques#ton-after-prep"],
    "il-y-en-a-order": ["double-pronoms#dp-y-en-order", "y-en#yen-il-y-en-a"],
    "imperatif-double-pronoun-order": ["double-pronoms#dp-imperatif-aff", "imperatif#aff-double-pronouns"],
    "imperatif-men-ten": ["double-pronoms#dp-imp-men-ten", "imperatif#moi-toi-en"],
    "imperatif-neg-pronouns": ["imperatif#neg-pronoun", "double-pronoms#dp-imperatif-neg", "negation#neg-imperative"],
    "imperatif-no-s-boundary": ["imperatif#no-s-before-prep-inf", "y-en#yen-imp-no-s-boundary"],
    "imperatif-single-pronoun": ["imperatif#aff-pronoun", "pronoms-objet#obj-place-imp"],
    "imperatif-y-en-s": ["imperatif#tu-keep-s-y-en", "y-en#yen-imperatif-s"],
    "inf-negation-clitics": ["infinitif#inf-negation", "double-pronoms#dp-compound-inf"],
    "le-leur-double-pron-vs-possessive": ["poss-dem#poss-pron-basic", "double-pronoms#dp-before-3-and-3"],
    "manquer-a-inversion": ["pronoms-objet#obj-coi-special-verbs", "verbes-prep#vp-manquer-pairs"],
    "ne-que-coord-tonic-blocker": ["pronoms-objet#obj-special-constructions", "toniques#ton-comparative"],
    "negation-clitic-order": ["negation#neg-pronoun-order", "pronoms-objet#obj-place-simple-compound", "y-en#yen-position-neg"],
    "neutral-le-en-y": ["y-en#yen-clause-neutral", "pronoms-objet#obj-neutral-le-preview"],
    "penser-a-tonic-person": ["pronoms-objet#obj-penser-a-tonic", "toniques#ton-penser-a", "verbes-prep#vp-coi-person-pronoun"],
    "pp-en-invariable": ["accord-pp#pp-en-invar", "passe-compose#avoir-cod-agree", "y-en#en-no-pp-agree"],
    "pronominal-body-part-double-pron": ["pronominaux#pron-body-def", "double-pronoms#dp-reflexive-y-en"],
    "pronominal-se-faire-double-pron": ["pronominaux#pron-se-faire-invar", "double-pronoms#dp-causatif-faire"],
    "pronominal-sen-aller-imp": ["double-pronoms#dp-imp-men-ten", "pronominaux#pron-sen-aller-imp"],
    "pronoun-leur-vs-possessive-leurs": ["pronoms-objet#obj-coi-basic", "poss-dem#poss-adj-leur"],
    "pronoun-no-contract-inf": ["contraction#pronoun-no-contract", "pronoms-objet#obj-place-inf"],
    "y-aller-futur": ["y-en#y-aller-fut-cond", "futur#irreg-stems-core"],
  };
  const actualCross5a: Record<string, [string, ...string[]]> = {};
  for (const id of BATCH_5A) {
    for (const item of contracts.get(id)!.items) {
      if (!item.cross) continue;
      const sig: [string, ...string[]] = [
        `${item.cross.owner.point}#${item.cross.owner.rule}`,
        ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
      ];
      if (actualCross5a[item.cross.topic]) {
        assert.deepEqual(actualCross5a[item.cross.topic], sig, `inconsistent cross ${item.cross.topic}`);
      } else {
        actualCross5a[item.cross.topic] = sig;
      }
    }
  }
  assert.deepEqual(actualCross5a, expectedCross5a);

  // 5. Legal variants (preferred / recognize) are never distractors or penalized as grammatical errors
  const poPt = data.points.find((p) => p.id === "pronoms-objet")!;
  const yenPt = data.points.find((p) => p.id === "y-en")!;
  const dpPt = data.points.find((p) => p.id === "double-pronoms")!;
  for (const d of yenPt.drills) {
    if (d.k === "c") {
      if (d.o.includes("j'y en achète")) {
        assert.ok(
          d.s.slice(d.b[1]).includes("là-bas") && (d.e?.["j'y en achète"] ?? "").includes("là-bas"),
          `j'y en achète distractor must rely on visible sentence-internal redundancy (là-bas) in ${d.s}`,
        );
      }
    }
    if (d.k === "f" && d.r.length > 0) {
      assert.doesNotMatch(d.s.slice(d.b[0], d.b[1]), /j'y irai/i, `j'y irai must not be a fix-drill error: ${d.s}`);
    }
  }
  for (const d of dpPt.drills) {
    if (d.g === "dp-spoken-variants") {
      assert.ok(d.k === "c" || (d.k === "f" && d.r.length === 0), `dp-spoken-variants drill must be recognition-only: ${d.s}`);
    }
  }

  // 6. Pitfall triad guard: lock exact [wrong, right, tag] triples (3 intentional removals per Rulings 1/3/5:
  //    « Oui, je l'aime », « Oui, j'y irai », « j'en ai rêvé »; all remaining vetted pitfalls retained verbatim)
  const expectedPitfalls: Record<(typeof BATCH_5A)[number], [string, string, string][]> = {
    "pronoms-objet": [
      ["Je leurs ai envoyé un message.", "Je {c:leur} ai envoyé un message.", "obj-coi-basic"],
      ["Je lui vais téléphoner ce soir.", "Je vais {c:lui} téléphoner ce soir.", "obj-place-inf"],
      ["Je lui aide à faire ses devoirs.", "Je {c:l'}aide à faire ses devoirs.", "obj-cod-traps"],
      ["J'attends pour toi depuis une heure.", "Je {c:t'}attends depuis une heure.", "obj-cod-traps"],
      ["Je manque toi beaucoup.", "Tu {c:me} manques beaucoup.", "obj-coi-special-verbs"],
      ["Je lui pense souvent.", "Je pense souvent {p:à} {c:lui}.", "obj-penser-a-tonic"],
    ],
    "y-en": [
      ["Tu as parlé à Paul ? — Oui, j'y ai parlé.", "Tu as parlé à Paul ? — Oui, je {c:lui} ai parlé.", "y-no-person"],
      ["Va-y, tu vas y arriver !", "{v:Vas}-{c:y}, tu vas y arriver !", "yen-imperatif-s"],
      ["Tu as une voiture ? — Oui, j'en ai.", "Tu as une voiture ? — Oui, j'{c:en} ai une.", "en-quantity-un"],
      ["Il en y a encore deux dans la boîte.", "Il {c:y en} a encore deux dans la boîte.", "yen-il-y-en-a"],
      ["Il va pleuvoir ? Je le doutais.", "Il va pleuvoir ? Je m'{c:en} doutais.", "yen-clause-neutral"],
    ],
    "double-pronoms": [
      ["Ce livre ? Je lui le prête demain.", "Ce livre ? Je {c:le lui} prête demain.", "dp-before-3-and-3"],
      ["Apporte-moi-les avant de partir !", "{v:Apporte}-{c:les-moi} avant de partir !", "dp-imperatif-aff"],
      ["Donne-moi-en un peu, s'il te plaît.", "{v:Donne}-{c:m'en} un peu, s'il te plaît.", "dp-imp-men-ten"],
      ["Le professeur nous a les rendues tout à l'heure.", "Le professeur {c:nous les} a rendues tout à l'heure.", "dp-compound-inf"],
      ["Il en y a encore dans le frigo.", "Il {c:y en} a encore dans le frigo.", "dp-y-en-order"],
      ["Il me lui a présenté hier.", "Il {c:m'}a présenté {p:à} lui hier.", "dp-forbidden-combo"],
    ],
  };
  for (const id of BATCH_5A) {
    const pt = data.points.find((p) => p.id === id)!;
    assert.deepEqual(
      (pt.pitfalls ?? []).map(({ wrong, right, tag }) => [wrong, right, tag]),
      expectedPitfalls[id],
      `${id}: pitfall [wrong, right, tag] triples drifted`,
    );
  }
  assert.equal(poPt.pitfalls!.some((pf) => pf.wrong.includes("je l'aime")), false);
  assert.equal(yenPt.pitfalls!.some((pf) => pf.wrong.includes("j'y irai") || pf.wrong.includes("rêvé")), false);

  // 8. Choice drill elision guard (R16) & R14/R15 regression guards
  const PRE_APOS_RE = /(?:^|\s|—\s*|[«(])(?:j|n|l|m|t|s|d|c|qu)['’]$/iu;
  const VOWEL_OR_H_RE = /^[aeéèêëiîïoôuùûüyh]/iu;
  const PRE_ELIDABLE_RE = /(?:^|\s)(?:je|ne|me|te|se|le|la|de|que|ce)\s+$/iu;
  const VOWEL_RE = /^[aeéèêëiîïoôuùûüy]/iu;
  for (const id of BATCH_5A) {
    const pt = data.points.find((p) => p.id === id)!;
    for (const d of pt.drills) {
      if (d.k !== "c") continue;
      const before = d.s.slice(0, d.b[0]);
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        if (PRE_APOS_RE.test(before)) {
          assert.match(opt, VOWEL_OR_H_RE, `${id}: elision apostrophe outside blank clashes with consonant option ${opt} in ${d.s}`);
        }
      }
    }
    for (const raw of rawNew[id] ?? []) {
      if ((raw.k ?? "c") !== "c") continue;
      const m = /^([^[\]]*)\[([^[\]]+)\]([^[\]]*)$/.exec(raw.s);
      assert.ok(m, `${id}: invalid choice brackets in ${raw.s}`);
      const before = m[1];
      for (const [opt] of (raw.x ?? []) as [string, string][]) {
        if (PRE_ELIDABLE_RE.test(before)) {
          assert.doesNotMatch(opt, VOWEL_RE, `${id}: un-elided word before blank clashes with vowel option ${opt} in ${raw.s}`);
        }
      }
    }
  }
  const r14 = yenPt.drills.find(
    (d) =>
      d.k === "c" &&
      d.s === "Lyon est une ville superbe : Marc est déjà de retour parmi nous après son séjour ; il en revient à l'instant, tandis que nous y retournons dès vendredi.",
  );
  assert.ok(r14 && r14.k === "c", "R14 drill with visible origin anchor must exist");
  assert.ok((r14.e?.["y"] ?? "").includes("déjà de retour parmi nous"), "R14 y distractor must cite visible origin anchor");
  const r15 = poPt.drills.find(
    (d) => d.k === "c" && d.s === "Cet atelier de photographie a lieu samedi : nous y participons dès le matin.",
  );
  assert.ok(r15 && r15.k === "c", "R15 inanimate à-thing drill must exist");
  assert.equal(r15.o.includes("lui"), false, "R15 drill must not use lui as distractor");
});

test("3a coverage batch (cond-passe, futur-anterieur, anteriorite): contracts, pools, new drills, and semantic regressions", () => {
  const batch = ["cond-passe", "futur-anterieur", "anteriorite"] as const;
  const pools: Record<(typeof batch)[number], [number, number, number]> = {
    "cond-passe": [52, 20, 25],
    "futur-anterieur": [40, 17, 22],
    anteriorite: [50, 21, 26],
  };
  const itemFloors: Record<(typeof batch)[number], number> = {
    "cond-passe": 45,
    "futur-anterieur": 32,
    anteriorite: 40,
  };
  const newDrillRanges: Record<(typeof batch)[number], [number, number]> = {
    "cond-passe": [40, 60],
    "futur-anterieur": [25, 40],
    anteriorite: [35, 50],
  };

  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  const newDrillsFile = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-3a.json", "utf8"),
  ) as {
    drills: Record<
      string,
      {
        k?: string;
        s?: string;
        q?: string;
        x?: [string, string][];
        e?: unknown;
        r?: string[];
        g?: string;
      }[]
    >;
  };
  const enrichB1 = JSON.parse(readFileSync("data/grammar/enrich/b1.json", "utf8")) as {
    points: Record<string, { drillPatches?: { match?: string; b?: [number, number]; drop?: true }[] }>;
  };
  const enrichB2 = JSON.parse(readFileSync("data/grammar/enrich/b2.json", "utf8")) as {
    points: Record<string, { drillPatches?: { match?: string; b?: [number, number]; drop?: true }[] }>;
  };

  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  let totalNewDrills = 0;
  let totalChoice = 0;
  let totalTyped = 0;
  let totalFix = 0;

  for (const id of batch) {
    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      candidates: { id: string; text: string }[];
      items: { id: string; rule: string; strength: string; drills?: unknown[] }[];
    };
    const [f, a, o] = pools[id];
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      `${id}: locked candidate nomination pool`,
    );
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    assert.ok(
      contract.items.length >= itemFloors[id],
      `${id}: expected >= ${itemFloors[id]} items, got ${contract.items.length}`,
    );
    for (const item of contract.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, `${id}/${item.id}: missing drills`);
    }

    const point = data.points.find((p) => p.id === id);
    assert.ok(point, id);
    const groups = point.rules
      .map((r) => r.group)
      .filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, `${id}: non-contiguous rule groups`);
    for (const rule of point.rules) {
      assert.ok([...rule.h].length <= 30, `${id}/${rule.id}: title length > 30`);
      assertPaired(rule.h, "「", "」");
      assert.ok(rule.ex.length >= 2 && rule.ex.length <= 8, `${id}/${rule.id}: ex.length=${rule.ex.length}`);
      for (const [fr] of rule.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}|↔|[（）]/u, `${id}/${rule.id}: non-French in ex[0]: ${fr}`);
      }
      const ruleDrills = point.drills.filter((d) => d.g === rule.id);
      assert.ok(ruleDrills.length >= 3, `${id}/${rule.id}: expected >= 3 drills, got ${ruleDrills.length}`);
      const ruleItems = contract.items.filter((it) => it.rule === rule.id);
      assert.ok(ruleItems.length >= 2, `${id}/${rule.id}: expected >= 2 items, got ${ruleItems.length}`);
    }

    const pointNewDrills = newDrillsFile.drills[id] ?? [];
    const [minNew, maxNew] = newDrillRanges[id];
    assert.ok(
      pointNewDrills.length >= minNew && pointNewDrills.length <= maxNew,
      `${id}: expected ${minNew}-${maxNew} new drills, got ${pointNewDrills.length}`,
    );
    totalNewDrills += pointNewDrills.length;

    const patches = (enrichB2.points[id] ?? enrichB1.points[id])?.drillPatches ?? [];
    for (const drill of pointNewDrills) {
      const kind = drill.k ?? "c";
      if (kind === "c") totalChoice++;
      if (kind === "t") totalTyped++;
      if (kind === "f") totalFix++;

      let plainS = "";
      let blank: [number, number] | undefined;
      if (kind === "c" || kind === "t") {
        const m = /^([^[\]]*)\[([^[\]]+)\]([^[\]]*)$/.exec(drill.s ?? "");
        assert.ok(m, `${id}: bad bracketed s: ${drill.s}`);
        plainS = m[1] + m[2] + m[3];
        blank = [m[1].length, m[1].length + m[2].length];
        if (kind === "c") {
          assert.equal("e" in drill, false, `${id}: new choice drill must not have top-level e: ${plainS}`);
          assert.ok(
            Array.isArray(drill.x) && drill.x.length >= 2 && drill.x.length <= 3,
            `${id}: expected 2-3 distractors in x: ${plainS}`,
          );
          for (const tuple of drill.x) {
            assert.ok(
              Array.isArray(tuple) &&
                tuple.length === 2 &&
                typeof tuple[0] === "string" &&
                tuple[0].trim().length > 0 &&
                typeof tuple[1] === "string" &&
                tuple[1].trim().length > 0,
              `${id}: bad distractor tuple in ${plainS}`,
            );
            assert.equal(personLeak(m[2], tuple[0]), null, `${id}: person leak in ${plainS}: ${tuple[0]}`);
          }
          const built = point.drills.find(
            (d) =>
              d.k === "c" &&
              d.s === plainS &&
              d.b[0] === blank![0] &&
              d.b[1] === blank![1] &&
              (!drill.g || d.g === drill.g),
          );
          assert.ok(built && built.k === "c", `${id}: missing built choice drill: ${plainS}`);
          for (const opt of built.o.slice(1)) {
            assert.ok(
              typeof built.e?.[opt] === "string" && built.e[opt].trim().length > 0,
              `${id}: missing built e[${opt}] for ${plainS}`,
            );
          }
        }
      } else if (kind === "f") {
        const m = /^([^{}]*)\{([^{}]+)\}([^{}]*)$/.exec(drill.s ?? "");
        assert.ok(m, `${id}: bad braced s: ${drill.s}`);
        plainS = m[1] + m[2] + m[3];
        blank = [m[1].length, m[1].length + m[2].length];
      } else if (kind === "x") {
        plainS = drill.q ?? "";
        assert.ok(plainS.length > 0, `${id}: empty q on transform drill`);
      }

      const matchedPatches = patches.filter(
        (p) =>
          p.match === plainS &&
          !p.drop &&
          (!p.b || (blank && p.b[0] === blank[0] && p.b[1] === blank[1])),
      );
      assert.equal(
        matchedPatches.length,
        1,
        `${id}: new drill must hit exactly 1 non-drop drillPatch, got ${matchedPatches.length}: ${plainS}`,
      );
    }

    const fixDrills = pointNewDrills.filter((d) => d.k === "f");
    const okFix = fixDrills.filter((d) => Array.isArray(d.r) && d.r.length === 0).length;
    assert.ok(okFix >= 2, `${id}: expected >= 2 right-sentence fix drills, got ${okFix}`);
  }

  assert.ok(totalNewDrills >= 100 && totalNewDrills <= 150, `3a total new drills=${totalNewDrills} not in 100..150`);
  assert.ok(totalChoice / totalNewDrills >= 0.4, `3a choice ratio ${(totalChoice / totalNewDrills).toFixed(3)} < 0.4`);
  assert.ok(totalTyped / totalNewDrills >= 0.15, `3a typed ratio ${(totalTyped / totalNewDrills).toFixed(3)} < 0.15`);
  assert.ok(totalFix / totalNewDrills >= 0.15, `3a fix ratio ${(totalFix / totalNewDrills).toFixed(3)} < 0.15`);

  // Regression assertions (fail on 306760b0 baseline, pass after root fix):
  const pointOf = (id: string) => data.points.find((p) => p.id === id)!;

  // 1. cp-et-que retained drills must not mark indicative wrong or require subjunctive-only production
  const cp = pointOf("cond-passe");
  const etQueDrills = cp.drills.filter((d) => d.g === "cp-et-que");
  assert.ok(etQueDrills.length >= 3, "cp-et-que has >= 3 retained drills");
  for (const d of etQueDrills) {
    assert.ok(
      d.k === "c" || (d.k === "f" && d.r.length === 0),
      `cp-et-que recognize-only rule must keep only choice or right-sentence fix drills: ${d.s}`,
    );
    if (d.k === "c") {
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        assert.doesNotMatch(
          d.e?.[opt] ?? "",
          /直陈式|须用虚拟式|必须用虚拟式/u,
          `cp-et-que choice drill must not reject indicative: ${d.s} / ${opt}`,
        );
      }
    }
  }

  // 2. fa-time-clause and ant-tense-pairing choice hints must not leak target tense/mood names
  const TENSE_LEAK = /先将来时|简单将来时|将来时|条件式|愈过去时|复合过去时|虚拟式|直陈式/u;
  for (const [pid, rid] of [
    ["futur-anterieur", "fa-time-clause"],
    ["anteriorite", "ant-tense-pairing"],
  ] as const) {
    for (const d of pointOf(pid).drills) {
      if (d.k === "c" && d.g === rid) {
        assert.doesNotMatch(d.h ?? "", TENSE_LEAK, `${pid}#${rid} choice hint leaks tense/mood: ${d.s} (h=${d.h})`);
      }
    }
  }

  // 3. No unanchored simple-future distractors or fix penalties in fa-time-clause / fa-apres-tant-que
  const fa = pointOf("futur-anterieur");
  for (const droppedStem of [
    "Une fois que vous aurez déposé votre candidature en ligne, vous recevrez un numéro de dossier par courriel.",
    "Après que le jury aura délibéré, la présidente annoncera les résultats en direct.",
    "Une fois que le conservatoire publiera la liste des admis, les candidats retenus pourront s'inscrire aux cours.",
  ]) {
    const found = fa.drills.find((d) => d.s === droppedStem);
    assert.equal(found, undefined, `futur-anterieur: unanchored simple-future penalty drill must be dropped: ${droppedStem}`);
  }
  for (const d of fa.drills) {
    if (d.k === "c" && (d.g === "fa-time-clause" || d.g === "fa-apres-tant-que")) {
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        assert.doesNotMatch(
          d.e?.[opt] ?? "",
          /不能用简单将来时|不用简单将来时/u,
          `futur-anterieur must not reject valid simple future in time clause: ${d.s} / ${opt}`,
        );
      }
    }
  }

  // 4. Three register-variant pitfalls must carry normative/written/exam wording + spoken acknowledgment
  const ant = pointOf("anteriorite");
  for (const [pt, prefix] of [
    [fa, "Quand tu as fini"],
    [ant, "Quand tu finis"],
    [cp, "Au cas où tu as besoin"],
  ] as const) {
    const pf = (pt.pitfalls ?? []).find((x) => x.wrong.startsWith(prefix));
    assert.ok(pf, `${pt.id}: missing pitfall starting with « ${prefix} »`);
    assert.match(pf.why, /规范|书面|考试/u, `${pt.id} pitfall why must state normative/written/exam scope: ${pf.why}`);
    assert.match(pf.why, /口语/u, `${pt.id} pitfall why must acknowledge spoken usage: ${pf.why}`);
  }

  // 5. Rework regressions (R1/R2 in checks/samples.json; R6 cp-et-que-no-cond is must on non-detail rule; R9 no PA+PC mix)
  const cpContract = JSON.parse(readFileSync("data/grammar/coverage/cond-passe.json", "utf8")) as {
    items: { id: string; rule: string; strength: string }[];
  };
  const noCondItem = cpContract.items.find((it) => it.id === "cp-et-que-no-cond");
  assert.ok(noCondItem, "cond-passe: missing cp-et-que-no-cond");
  assert.equal(noCondItem.strength, "must", "cp-et-que-no-cond must be strength=must");
  const noCondRule = cp.rules.find((r) => r.id === noCondItem.rule);
  assert.ok(noCondRule && noCondRule.tier !== "detail", "cp-et-que-no-cond must live on a non-detail rule");
  const antUneFois = ant.rules.find((r) => r.id === "ant-une-fois-dici");
  assert.ok(antUneFois, "anteriorite: missing ant-une-fois-dici");
  assert.ok(
    !antUneFois.ex.some(([fr]) => /eut-il.*a éclaté/.test(normCoverageText(fr))),
    "ant-une-fois-dici must not mix passé antérieur with passé composé",
  );
  // 6. Round-2 rework regressions (R20 selon + PC reservation clue without mood leak; R21 no se s'étaient)
  const selonDrill = fa.drills.find(
    (d) =>
      d.k === "c" &&
      d.s === "Selon des sources non confirmées, le voyageur aurait oublié sa valise dans le hall hier soir.",
  );
  assert.ok(selonDrill && selonDrill.k === "c", "futur-anterieur: missing selon unconfirmed rumor drill");
  assert.match(selonDrill.h ?? "", /保留态度/u, "R20: hint must state visible reservation requirement");
  assert.doesNotMatch(selonDrill.h ?? "", TENSE_LEAK, "R20: hint must not leak tense or mood name");
  assert.match(
    selonDrill.e?.["a oublié"] ?? "",
    /保留|中性转述/u,
    "R20: a oublié reason must cite the visible reservation clue rather than calling selon+PC ungrammatical",
  );
  assert.doesNotMatch(
    selonDrill.e?.["a oublié"] ?? "",
    /直接陈述已证实/u,
    "R20: a oublié reason must not claim passé composé asserts verified fact after selon",
  );
  const seParlerDrill = fa.drills.find(
    (d) => d.k === "c" && d.s === "D'ici demain soir, les deux directrices se seront parlé pour régler ce différend.",
  );
  assert.ok(seParlerDrill && seParlerDrill.k === "c", "futur-anterieur: missing se seront parlé drill");
  assert.ok(
    !seParlerDrill.o.some((opt) => /^s['’]|^se\s/iu.test(opt)),
    "R21: distractor after outside « se » must not repeat reflexive pronoun",
  );
});

test("preposition-8d coverage batch (adverbes, mots-confondus): contracts, locked pools, drills, distractors, legal variants, and related whitelist", () => {
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);
  assert.ok(COVERAGE_REQUIRED.includes("adverbes"));
  assert.ok(COVERAGE_REQUIRED.includes("mots-confondus"));

  const { drills } = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-preposition-8d.json", "utf8"),
  ) as {
    drills: Record<
      string,
      {
        k?: string;
        s?: string;
        q?: string;
        x?: unknown[];
        e?: unknown;
        r?: string[];
        g?: string;
      }[]
    >;
  };
  const pools = {
    adverbes: [41, 36, 52],
    "mots-confondus": [51, 38, 59],
  } as const;
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  const allCrossEndpoints = new Set<string>();
  const pointById = (id: string): GrammarPoint => {
    const pt = data.points.find((p) => p.id === id);
    assert.ok(pt, `missing point ${id}`);
    return pt;
  };

  for (const [id, [f, a, o]] of Object.entries(pools)) {
    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      candidates: { id: string; text: string }[];
      items: {
        id: string;
        strength: string;
        drills?: unknown[];
        cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
      }[];
    };
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      id,
    );
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    const mustCount = contract.items.filter((i) => i.strength === "must").length;
    const prefCount = contract.items.filter((i) => i.strength === "preferred").length;
    const recCount = contract.items.filter((i) => i.strength === "recognize").length;
    assert.ok(mustCount > prefCount + recCount, `${id}: must should be majority`);
    assert.ok(prefCount >= 4, `${id}: preferred >= 4`);
    assert.ok(recCount >= 3, `${id}: recognize >= 3`);

    for (const item of contract.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, `${id}/${item.id} needs >= 1 drill`);
      if (item.cross) {
        for (const ep of [item.cross.owner, ...item.cross.peers]) {
          allCrossEndpoints.add(`${id}->${ep.point}`);
          allCrossEndpoints.add(`${ep.point}->${id}`);
        }
      }
    }

    const point = pointById(id);
    const srcList = drills[id] ?? [];
    for (const raw of srcList) {
      const kind = raw.k ?? "c";
      if (kind === "c") {
        assert.ok(Array.isArray(raw.x) && raw.x.length >= 2 && raw.x.length <= 3, `${id}: choice x length: ${raw.s}`);
        assert.equal("e" in raw, false, `${id}: choice must not have top-level e: ${raw.s}`);
        for (const entry of raw.x) {
          assert.ok(
            Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              entry[0].trim().length > 0 &&
              typeof entry[1] === "string" &&
              entry[1].trim().length > 0,
            `${id}: choice distractor must be [form, why]: ${raw.s}`,
          );
        }
      }
    }

    // Every distractor of every choice drill in the built artifact has a non-empty explanation.
    for (const d of point.drills) {
      if (d.k !== "c") continue;
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        assert.ok(typeof d.e?.[opt] === "string" && d.e[opt].trim().length > 0, `${id}: missing distractor explanation for ${d.s} / ${opt}`);
      }
    }
  }

  // Related whitelist: exact tail-appends and every appended partner is actually used by a cross topic.
  const appended: Record<string, readonly string[]> = {
    adverbes: ["registre-inversion", "cause-consequence", "modaux", "plus-que-parfait"],
    "mots-confondus": ["partitif", "pronoms-objet"],
    "adj-agree": ["adverbes"],
    "passe-compose": ["adverbes"],
    "plus-que-parfait": ["adverbes"],
    modaux: ["adverbes"],
    partitif: ["mots-confondus"],
  };
  for (const [pid, extras] of Object.entries(appended)) {
    const rel = pointById(pid).related ?? [];
    assert.deepEqual(rel.slice(rel.length - extras.length), extras, `${pid}: related tail-append mismatch`);
    for (const target of extras) {
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: unused related append ${target}`);
    }
  }
});

test("3b coverage batch (subj-indicatif, subj-passe): contracts, pools, new drills, and structural regressions", () => {
  const batch = ["subj-indicatif", "subj-passe"] as const;
  const pools: Record<(typeof batch)[number], [number, number, number]> = {
    "subj-indicatif": [75, 20, 10],
    "subj-passe": [52, 20, 5],
  };
  const itemFloors: Record<(typeof batch)[number], { total: number; preferred: number; recognize: number }> = {
    "subj-indicatif": { total: 50, preferred: 5, recognize: 6 },
    "subj-passe": { total: 34, preferred: 2, recognize: 4 },
  };
  // Round-1 rework R7 expanded SI to cover every parallel branch and two-sided contrast; stays <= 200 (explained in PR draft).
  const newDrillRanges: Record<(typeof batch)[number], [number, number]> = {
    "subj-indicatif": [60, 120],
    "subj-passe": [40, 65],
  };
  const origRules: Record<(typeof batch)[number], readonly string[]> = {
    "subj-indicatif": [
      "mood-ind-certain",
      "mood-ind-conjs",
      "mood-subj-triggers",
      "mood-subj-conjs",
      "mood-same-subject",
      "mood-neg-inv-opinion",
      "mood-esperer-souhaiter",
      "mood-probable-possible",
      "mood-apres-avant-que",
      "mood-trouver-eval",
      "mood-dual-meaning",
      "mood-past-main",
      "mood-relative-subj",
      "mood-de-sorte-que",
      "mood-literary-imp-subj",
      "mood-ne-expletif",
    ],
    "subj-passe": [
      "sp-formation",
      "sp-anteriority",
      "sp-triggers",
      "sp-aie-spelling",
      "sp-future-deadline",
      "sp-aux-switch",
      "sp-agreement",
      "sp-passive",
      "sp-same-subject-inf",
      "sp-literary-tenses",
    ],
  };
  const expectedAliases: Record<(typeof batch)[number], Record<string, string>> = {
    "subj-indicatif": {
      r0: "mood-ind-certain",
      r1: "mood-subj-triggers",
      r2: "mood-neg-inv-opinion",
      r3: "mood-dual-meaning",
      t0: "mood-esperer-souhaiter",
      t1: "mood-apres-avant-que",
      t2: "mood-probable-possible",
      t3: "mood-same-subject",
      t4: "mood-trouver-eval",
      t5: "mood-past-main",
    },
    "subj-passe": {
      r0: "sp-formation",
      r1: "sp-triggers",
      t0: "sp-anteriority",
      t1: "sp-agreement",
      t2: "sp-aie-spelling",
    },
  };

  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  const newDrillsFile = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-3b.json", "utf8"),
  ) as {
    drills: Record<
      string,
      {
        k?: string;
        s?: string;
        q?: string;
        x?: [string, string][];
        e?: unknown;
        r?: string[];
        a?: string[];
        h?: string;
        g?: string;
      }[]
    >;
  };
  const enrichB2 = JSON.parse(readFileSync("data/grammar/enrich/b2.json", "utf8")) as {
    points: Record<string, { drillPatches?: { match?: string; b?: [number, number]; drop?: true }[] }>;
  };

  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  const MOOD_TENSE_LEAK =
    /虚拟|直陈|条件式|先将来|简单将来|将来时|复合过去|未完成过去|未完成时|愈过去|简单过去|现在时|过去时|subjonctif|indicatif|conditionnel|imparfait|futur|passé/iu;
  const FIX_ANSWER_LEAK = /读到能认|能认即可|原句正确/u;
  const FIX_QUESTION_RE = /(?:对吗|正确吗|可接受吗)？.*有错就改正/u;

  let totalNewDrills = 0;
  let totalChoice = 0;
  let totalTyped = 0;
  let totalFix = 0;
  const seenDecisions = new Set<string>();

  for (const id of batch) {
    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      candidates: { id: string; text: string }[];
      items: { id: string; rule: string; strength: string; drills?: unknown[] }[];
      decisions: { id: string }[];
    };
    const [f, a, o] = pools[id];
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      `${id}: locked candidate nomination pool`,
    );
    for (const candidate of contract.candidates) {
      assertPaired(candidate.text, "（", "）");
      assertPaired(candidate.text, "「", "」");
    }
    for (const dec of contract.decisions) seenDecisions.add(dec.id);

    const floor = itemFloors[id];
    assert.ok(contract.items.length >= floor.total, `${id}: expected >= ${floor.total} items, got ${contract.items.length}`);
    const mustCnt = contract.items.filter((it) => it.strength === "must").length;
    const prefCnt = contract.items.filter((it) => it.strength === "preferred").length;
    const recCnt = contract.items.filter((it) => it.strength === "recognize").length;
    const mustRatio = mustCnt / contract.items.length;
    assert.ok(mustRatio >= 0.5 && mustRatio <= 0.65, `${id}: must ratio ${(mustRatio * 100).toFixed(1)}% not in 50–65%`);
    assert.ok(prefCnt >= floor.preferred, `${id}: preferred count ${prefCnt} < ${floor.preferred}`);
    assert.ok(recCnt >= floor.recognize, `${id}: recognize count ${recCnt} < ${floor.recognize}`);
    for (const item of contract.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, `${id}/${item.id}: missing drills`);
    }

    const point = data.points.find((p) => p.id === id)!;
    assert.ok(point, id);
    assert.deepEqual(point.tagAliases, expectedAliases[id], `${id}: tagAliases must remain unchanged`);
    for (const origId of origRules[id]) {
      assert.ok(point.rules.some((r) => r.id === origId), `${id}: missing preserved rule id ${origId}`);
    }
    const groups = point.rules
      .map((r) => r.group)
      .filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, `${id}: non-contiguous rule groups`);
    for (const rule of point.rules) {
      assert.ok([...rule.h].length <= 30, `${id}/${rule.id}: title length > 30 (${rule.h})`);
      assertPaired(rule.h, "「", "」");
      assert.ok(rule.ex.length >= 2 && rule.ex.length <= 8, `${id}/${rule.id}: ex.length=${rule.ex.length}`);
      for (const [fr] of rule.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}|↔|[（）]/u, `${id}/${rule.id}: non-French in ex[0]: ${fr}`);
      }
      const ruleDrills = point.drills.filter((d) => d.g === rule.id);
      assert.ok(ruleDrills.length >= 3, `${id}/${rule.id}: expected >= 3 drills, got ${ruleDrills.length}`);
      const ruleItems = contract.items.filter((it) => it.rule === rule.id);
      assert.ok(ruleItems.length >= 2, `${id}/${rule.id}: expected >= 2 items, got ${ruleItems.length}`);
    }

    // No duplicate drillIds across retained drills; check hint leaks & fix judgment questions across all retained drills
    const seenDrillIds = new Set<string>();
    for (const d of point.drills) {
      const did = drillId(id, d);
      assert.ok(!seenDrillIds.has(did), `${id}: duplicate drillId ${did} (${d.s})`);
      seenDrillIds.add(did);
      assert.doesNotMatch(d.h ?? "", MOOD_TENSE_LEAK, `${id}: retained drill h leaks mood/tense: ${d.k === "x" ? d.q : d.s} (h=${d.h})`);
      if (d.k === "f" && d.h) {
        assert.doesNotMatch(d.h, FIX_ANSWER_LEAK, `${id}: fix drill h leaks answer: ${d.s} (h=${d.h})`);
        assert.match(d.h, FIX_QUESTION_RE, `${id}: custom fix drill h must ask a judgment question: ${d.s} (h=${d.h})`);
      }
    }

    // Every retained choice drill passes visible-clue check
    for (const d of point.drills) {
      if (d.k !== "c") continue;
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        const why = d.e?.[opt] ?? "";
        assert.ok(why.trim().length > 0, `${id}: missing e[${opt}] in ${d.s}`);
        assert.ok(hasVisibleClue(d, opt, why, clueKeywords), `${id}: missing visible clue for ${opt} in ${d.s} (why=${why})`);
      }
    }

    const pointNewDrills = newDrillsFile.drills[id] ?? [];
    const [minNew, maxNew] = newDrillRanges[id];
    assert.ok(
      pointNewDrills.length >= minNew && pointNewDrills.length <= maxNew,
      `${id}: expected ${minNew}-${maxNew} new drills, got ${pointNewDrills.length}`,
    );
    totalNewDrills += pointNewDrills.length;

    const patches = enrichB2.points[id]?.drillPatches ?? [];
    const seenNewKeys = new Set<string>();
    for (const drill of pointNewDrills) {
      const kind = drill.k ?? "c";
      if (kind === "c") totalChoice++;
      if (kind === "t") totalTyped++;
      if (kind === "f") totalFix++;
      assert.doesNotMatch(drill.h ?? "", MOOD_TENSE_LEAK, `${id}: new drill h leaks mood/tense: ${drill.s ?? drill.q} (h=${drill.h})`);

      let plainS = "";
      let blank: [number, number] | undefined;
      if (kind === "c" || kind === "t") {
        const m = /^([^[\]]*)\[([^[\]]+)\]([^[\]]*)$/.exec(drill.s ?? "");
        assert.ok(m, `${id}: bad bracketed s: ${drill.s}`);
        plainS = m[1] + m[2] + m[3];
        blank = [m[1].length, m[1].length + m[2].length];
        if (kind === "c") {
          assert.equal("e" in drill, false, `${id}: new choice drill must not have top-level e: ${plainS}`);
          assert.ok(
            Array.isArray(drill.x) && drill.x.length >= 2 && drill.x.length <= 3,
            `${id}: expected 2-3 distractors in x: ${plainS}`,
          );
          for (const tuple of drill.x) {
            assert.ok(
              Array.isArray(tuple) &&
                tuple.length === 2 &&
                typeof tuple[0] === "string" &&
                tuple[0].trim().length > 0 &&
                typeof tuple[1] === "string" &&
                tuple[1].trim().length > 0,
              `${id}: bad distractor tuple in ${plainS}`,
            );
            assert.equal(personLeak(m[2], tuple[0]), null, `${id}: person leak in ${plainS}: ${tuple[0]}`);
            // Check clean word boundaries and French elision when substituting every distractor into the stem (R4)
            const substituted: string = m[1] + tuple[0] + m[3];
            assert.doesNotMatch(substituted, /\s{2,}/u, `${id}: double space after substituting ${tuple[0]} in ${plainS}`);
            assert.doesNotMatch(substituted, /['’]\s/u, `${id}: space after apostrophe in ${substituted}`);
            if (m[3].length > 0 && !/^(?:\s|[,.;:!?»])/u.test(m[3])) {
              assert.doesNotMatch(
                (tuple[0].slice(-1) || "") + m[3].slice(0, 1),
                /[\p{L}][\p{L}]/u,
                `${id}: glued word boundary after blank for ${tuple[0]} → ${substituted}`,
              );
            }
            if (m[1].length > 0 && /[\p{L}]$/u.test(m[1])) {
              assert.doesNotMatch(
                tuple[0].slice(0, 1),
                /^[\p{L}]/u,
                `${id}: glued word boundary before blank for ${tuple[0]} → ${substituted}`,
              );
            }
            const joinBefore = m[1].slice(-2) + tuple[0].slice(0, 2);
            if (/['’][bcdfgjklmnpqrstvwxzç]/iu.test(joinBefore)) {
              assert.fail(`${id}: invalid elision before consonant for ${tuple[0]} → ${substituted}`);
            }
          }
          const built = point.drills.find(
            (d) =>
              d.k === "c" &&
              d.s === plainS &&
              d.b[0] === blank![0] &&
              d.b[1] === blank![1] &&
              (!drill.g || d.g === drill.g),
          );
          assert.ok(built && built.k === "c", `${id}: missing built choice drill: ${plainS}`);
          for (const opt of built.o.slice(1)) {
            assert.ok(
              typeof built.e?.[opt] === "string" && built.e[opt].trim().length > 0,
              `${id}: missing built e[${opt}] for ${plainS}`,
            );
          }
        }
      } else if (kind === "f") {
        const m = /^([^{}]*)\{([^{}]+)\}([^{}]*)$/.exec(drill.s ?? "");
        assert.ok(m, `${id}: bad braced s: ${drill.s}`);
        plainS = m[1] + m[2] + m[3];
        blank = [m[1].length, m[1].length + m[2].length];
      } else if (kind === "x") {
        plainS = drill.q ?? "";
        assert.ok(plainS.length > 0, `${id}: empty q on transform drill`);
      }

      const dedupKey = `${kind}\0${plainS}`;
      assert.ok(!seenNewKeys.has(dedupKey), `${id}: duplicate new drill (kind+surface): ${dedupKey}`);
      seenNewKeys.add(dedupKey);

      const matchedPatches = patches.filter(
        (p) =>
          p.match === plainS &&
          !p.drop &&
          (!p.b || (blank && p.b[0] === blank[0] && p.b[1] === blank[1])),
      );
      assert.equal(
        matchedPatches.length,
        1,
        `${id}: new drill must hit exactly 1 non-drop drillPatch, got ${matchedPatches.length}: ${plainS}`,
      );
    }

    const fixDrills = pointNewDrills.filter((d) => d.k === "f");
    const okFix = fixDrills.filter((d) => Array.isArray(d.r) && d.r.length === 0).length;
    assert.ok(okFix >= 2, `${id}: expected >= 2 right-sentence fix drills, got ${okFix}`);
  }

  for (let i = 1; i <= 12; i++) {
    assert.ok(seenDecisions.has(`D${i}`), `3b decisions must cover D${i}`);
  }
  assert.ok(totalNewDrills >= 100 && totalNewDrills <= 200, `3b total new drills=${totalNewDrills} not in 100..200`);
  assert.ok(totalChoice / totalNewDrills >= 0.4, `3b choice ratio ${(totalChoice / totalNewDrills).toFixed(3)} < 0.4`);
  assert.ok(totalTyped / totalNewDrills >= 0.15, `3b typed ratio ${(totalTyped / totalNewDrills).toFixed(3)} < 0.15`);
  assert.ok(totalFix / totalNewDrills >= 0.15, `3b fix ratio ${(totalFix / totalNewDrills).toFixed(3)} < 0.15`);

  // ---- Structural regressions ----
  const pointOf = (id: string) => data.points.find((p) => p.id === id)!;
  const si = pointOf("subj-indicatif");
  const sp = pointOf("subj-passe");

  // 1. Promoted rules must not live in detail
  for (const [pt, rid] of [
    [si, "mood-relative-subj"],
    [si, "mood-de-sorte-que"],
    [sp, "sp-same-subject-inf"],
  ] as const) {
    const r = pt.rules.find((x) => x.id === rid);
    assert.ok(r && r.tier !== "detail", `${pt.id}#${rid} must not be in detail tier`);
  }

  // 2. src-referenced tags keep their key structural words in rule.text
  for (const [pt, rid, pattern] of [
    [si, "mood-probable-possible", /il semble[\s\S]*il me semble|il me semble[\s\S]*il semble/i],
    [si, "mood-probable-possible", /il est probable/i],
    [si, "mood-relative-subj", /le seul/i],
    [si, "mood-neg-inv-opinion", /ne pas douter que/i],
    [si, "mood-esperer-souhaiter", /espérer/i],
    [si, "mood-apres-avant-que", /après que/i],
  ] as const) {
    const r = pt.rules.find((x) => x.id === rid);
    assert.ok(r && pattern.test(r.text), `${pt.id}#${rid} text must retain key structural wording (${pattern})`);
  }

  // Build verb mood classifier (same approach as syntax-2)
  const INDICATIVE_TENSES: Tense[] = ["pres", "imp", "fut"];
  const PERSONS = [0, 1, 2, 3, 4, 5];
  const taught = Object.values(
    (JSON.parse(readFileSync("data/conjugations.json", "utf8")) as { entries: Record<string, { inf: string }> }).entries,
  ).flatMap((entry) => {
    const c = conjugate(entry.inf);
    if (!c) return [];
    const at = (t: Tense, p: number) => [c.forms[t][p], ...(c.alt?.[`${t}:${p}`] ?? [])].filter(Boolean);
    return [{ inf: c.inf, pp: new Set(["", "e", "s", "es"].map((end) => c.pp + end)), at }];
  });
  const auxiliaries = taught.filter((v) => v.inf === "avoir" || v.inf === "être");
  const auxiliaryForms = new Set(auxiliaries.flatMap((v) => [
    v.inf,
    ...PERSONS.flatMap((p) => [...v.at("subj", p), ...INDICATIVE_TENSES.flatMap((t) => v.at(t, p))]),
  ]));
  const splitWords = (form: string) => form.toLowerCase().split(/[\s'’-]+/u).filter(Boolean);
  const sameVerbIndicative = (subjForm: string, candForm: string): boolean => {
    const answer = splitWords(subjForm);
    const persons = PERSONS.filter((p) => taught.some((v) => answer.some((w) => v.at("subj", p).includes(w))));
    const verbs = taught.filter(
      (v) => persons.length > 0 && answer.some((w) => v.pp.has(w) || persons.some((p) => v.at("subj", p).includes(w))),
    );
    const isIndicative = (v: (typeof taught)[number], w: string) =>
      persons.some((p) => !v.at("subj", p).includes(w) && INDICATIVE_TENSES.some((t) => v.at(t, p).includes(w)));
    const tokens = splitWords(candForm);
    const aux = tokens.find((w, i) => auxiliaryForms.has(w) && verbs.some((v) => v.pp.has(tokens[i + 1])));
    if (aux) return auxiliaries.some((v) => isIndicative(v, aux));
    return tokens.some((w) => verbs.some((v) => isIndicative(v, w)));
  };
  const isPureSubjunctive = (form: string): boolean => {
    const tokens = splitWords(form);
    return tokens.some((w) =>
      taught.some((v) =>
        PERSONS.some((p) => v.at("subj", p).includes(w) && !INDICATIVE_TENSES.some((t) => v.at(t, p).includes(w))),
      ),
    );
  };

  // 3. Negative/inverted opinion verbs & bare il semble que: never use same-verb indicative as distractor or penalize it in fix
  const NEG_INV_OPINION_RE =
    /\b(?:ne\s+(?:pense|pensons|pensez|pensent|crois|croyons|croyez|croient|trouve|trouvons|trouvez|trouvent|doute|doutons|doutez|doutent|suis|es|est|sommes|êtes|sont)\s+pas(?:\s+(?:sûr|sûre|sûrs|sûres|certain|certaine|certains|certaines|convaincu|convaincue))?|penses-tu|pensez-vous|crois-tu|croyez-vous|trouvez-vous|trouves-tu|es-tu\s+sûr|êtes-vous\s+sûr|il\s+n'est\s+pas\s+(?:certain|sûr))\s+qu(?:e\b|')/iu;
  const BARE_IL_SEMBLE_RE = /\bil\s+semble(?:\s+bien)?\s+qu(?:e\b|')/iu;
  for (const pt of [si, sp]) {
    for (const d of pt.drills) {
      if (d.k !== "c" && d.k !== "f") continue;
      const head = NEG_INV_OPINION_RE.exec(d.s) ?? BARE_IL_SEMBLE_RE.exec(d.s);
      if (!head || d.b[0] < head.index + head[0].length) continue;
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        if (isPureSubjunctive(ans)) {
          for (const opt of d.o) {
            if (opt === ans) continue;
            assert.equal(
              sameVerbIndicative(ans, opt),
              false,
              `${pt.id}: legal indicative distractor « ${opt} » under negative/inverted opinion or bare il semble que: ${d.s}`,
            );
          }
        }
      } else if (d.k === "f" && d.r.length > 0) {
        const seg = d.s.slice(d.b[0], d.b[1]);
        const target = d.r[0];
        if (isPureSubjunctive(target)) {
          assert.equal(
            sameVerbIndicative(target, seg),
            false,
            `${pt.id}: fix drill must not penalize legal indicative « ${seg} » under negative/inverted opinion or bare il semble que: ${d.s}`,
          );
        }
      }
    }
  }

  // 4. après que penalizing subjunctive must have visible normative clue in stem or h
  const APRES_QUE_RE = /\baprès\s+qu(?:e\b|')/iu;
  const NORMATIVE_CLUE_RE = /规范|书面|考试/u;
  for (const pt of [si, sp]) {
    for (const d of pt.drills) {
      if ((d.k !== "c" && d.k !== "f") || !APRES_QUE_RE.test(d.s)) continue;
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        const hasSubjDistractor = d.o.some((opt) => opt !== ans && isPureSubjunctive(opt));
        if (hasSubjDistractor) {
          assert.match(
            `${d.s} ${d.h ?? ""}`,
            NORMATIVE_CLUE_RE,
            `${pt.id}: après que choice drill rejecting subjunctive lacks visible normative clue: ${d.s} (h=${d.h})`,
          );
        }
      } else if (d.k === "f" && d.r.length > 0) {
        const seg = d.s.slice(d.b[0], d.b[1]);
        if (isPureSubjunctive(seg)) {
          assert.match(
            `${d.s} ${d.h ?? ""}`,
            NORMATIVE_CLUE_RE,
            `${pt.id}: après que fix drill rejecting subjunctive lacks visible normative clue: ${d.s} (h=${d.h})`,
          );
        }
      }
    }
  }

  // 5. sans que ... ne: fix drills have r=[], choice drills do not treat expletive-ne form as wrong
  const SANS_QUE_NE_RE = /\bsans\s+qu(?:e\b|')[^.,;:!?]*(?:\bne\b|\bn')/iu;
  for (const pt of [si, sp]) {
    for (const d of pt.drills) {
      if (d.k === "f" && SANS_QUE_NE_RE.test(d.s)) {
        assert.deepEqual(d.r, [], `${pt.id}: sans que ... ne fix drill must have r=[]: ${d.s}`);
      }
      if (d.k === "c" && /\bsans\s+qu(?:e\b|')/iu.test(d.s)) {
        const ans = d.s.slice(d.b[0], d.b[1]);
        for (const opt of d.o) {
          if (opt === ans) continue;
          if (/^(?:ne\s+|n')/i.test(opt) && !/\b(?:pas|plus|jamais|rien|personne|aucun)\b/i.test(opt)) {
            assert.fail(`${pt.id}: sans que choice drill must not treat expletive-ne form « ${opt} » as distractor: ${d.s}`);
          }
        }
      }
    }
  }

  // 6. Literary & expletive-ne rules only have choice or right-sentence fix drills
  for (const [pt, rid] of [
    [si, "mood-literary-imp-subj"],
    [si, "mood-ne-expletif"],
    [sp, "sp-literary-tenses"],
  ] as const) {
    const rDrills = pt.drills.filter((d) => d.g === rid);
    assert.ok(rDrills.length >= 3, `${pt.id}#${rid}: expected >= 3 drills`);
    for (const d of rDrills) {
      assert.ok(
        d.k === "c" || (d.k === "f" && d.r.length === 0),
        `${pt.id}#${rid}: literary/expletive-ne rule must only use choice or right-sentence fix drills: ${d.s}`,
      );
    }
  }

  // 9. Round-2 rework regressions: R5 (aucun precedes noun, placed after past participle) & R7 (a–l coverage branches)
  const aucunDrill = sp.drills.find(
    (x) => x.k === "c" && x.s === "Il est étonnant qu'il n'ait lu aucun chapitre de ce roman avant l'examen.",
  );
  assert.ok(aucunDrill && aucunDrill.k === "c", "R5: missing aucun word-order drill");
  assert.doesNotMatch(aucunDrill.y ?? "", /aucun\s*紧跟/u, "R5: y must not say aucun follows the noun");
  assert.match(aucunDrill.y ?? "", /位于所限定的名词.*前.*放在过去分词.*之后/u, "R5: y must state aucun precedes noun after past participle");
  assert.doesNotMatch(aucunDrill.e?.["ait aucun lu"] ?? "", /aucun\s*紧跟/u, "R5: e must not say aucun follows the noun");

  const r7RequiredDrills: [GrammarPoint, string][] = [
    [si, "Du fait que le dossier est complet dès aujourd'hui, le service peut traiter votre demande sans délai."],
    [si, "Dans son courriel de ce matin, mon collègue m'écrit qu'il est actuellement retenu à Marseille pour une mission."],
    [si, "Hier matin, le technicien a mal réglé le micro, de manière que le public du fond n'a rien entendu pendant tout le discours."],
    [si, "Comparez « Je ne suis pas sûr qu'elle vienne » et « Je ne suis pas sûr qu'elle viendra » : dans la seconde phrase, le locuteur envisage davantage sa venue comme une possibilité réelle."],
    [si, "Luc ne trouve pas que cette erreur est grave : pour lui, elle n'a aucune conséquence réelle."],
    [si, "Il n'est pas certain que le concert sera annulé : la météo annonce déjà une éclaircie pour ce soir."],
    [si, "Dans un récit soigné : « J'ai peur que cette erreur ne retarde la publication du rapport. »"],
    [si, "Dans un roman classique : « La réunion s'est terminée sans que rien ne soit tranché. »"],
    [si, "Dans un compte rendu soutenu : « Le projet a été voté sans qu'aucun détail ne soit modifié. »"],
    [si, "Quoique surpris par cette annonce soudaine, le directeur a répondu avec calme."],
    [si, "Il a traversé toute la salle sans saluer ses anciens collègues."],
    [si, "Dans la formule littéraire « Malgré que j'en aie, je reconnais son mérite », la tournure signifie « bien que cela me déplaise »."],
    [sp, "Il est regrettable que nous n'ayons pas reçu votre dossier avant la clôture d'hier."],
  ];
  for (const [pt, sentence] of r7RequiredDrills) {
    assert.ok(pt.drills.some((d) => d.s === sentence), `R7: missing required drill in ${pt.id}: ${sentence}`);
  }
});

test("pronoun-5b coverage batch (relatifs, relatifs-composes): contracts, pools, drills, tiers, cross, legal variants, ABS_RE and LT baseline", () => {
  const BATCH_5B = ["relatifs", "relatifs-composes"] as const;
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/u;
  const ALL_KINDS = ["condition", "blocker", "exception", "register", "boundary", "error"] as const;

  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  // 1. Candidate pools, item counts, kinds, strength floors, and per-item retained drills
  const pools: Record<(typeof BATCH_5B)[number], [number, number, number]> = {
    relatifs: [52, 10, 10],
    "relatifs-composes": [47, 10, 11],
  };
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  type Contract5b = {
    listers: { model: string; mode: string }[];
    candidates: { id: string; by: string; text: string }[];
    decisions: { id: string; topic: string; items: string[]; candidates: string[] }[];
    items: {
      id: string;
      kind: string;
      strength: "must" | "preferred" | "recognize";
      rule: string;
      drills?: { s: string; answer?: string; b?: [number, number] }[];
      cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
    }[];
  };
  const contracts = new Map<string, Contract5b>();
  for (const id of BATCH_5B) {
    const c = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as Contract5b;
    contracts.set(id, c);
    assert.deepEqual(c.listers, [
      { model: "fable", mode: "draft-author" },
      { model: "astra", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ]);
    const [f, a, o] = pools[id];
    assert.deepEqual(
      c.candidates.map((x) => x.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      `${id}: locked candidate nomination pool`,
    );
    for (const cand of c.candidates) {
      assert.ok([...cand.text].length <= 40, `${id} candidate ${cand.id} > 40 chars: ${cand.text}`);
      assertPaired(cand.text, "（", "）");
      assertPaired(cand.text, "「", "」");
    }
    assert.ok(c.items.length >= 40, `${id}: expected >= 40 items, got ${c.items.length}`);
    const kinds = new Set(c.items.map((i) => i.kind));
    for (const k of ALL_KINDS) assert.ok(kinds.has(k), `${id}: missing kind ${k}`);
    const mustCount = c.items.filter((i) => i.strength === "must").length;
    const prefCount = c.items.filter((i) => i.strength === "preferred").length;
    const recCount = c.items.filter((i) => i.strength === "recognize").length;
    assert.ok(mustCount > c.items.length / 2, `${id}: must ${mustCount}/${c.items.length} not majority`);
    assert.ok(prefCount >= 3, `${id}: preferred ${prefCount} < 3`);
    assert.ok(recCount >= 6, `${id}: recognize ${recCount} < 6`);
    for (const item of c.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, `${id}/${item.id}: missing drills`);
    }
  }

  // 2. New drills count, per-point kind ratios, [form, reason] tuples, personLeak, elision, per-rule drill floor
  const rawFile = JSON.parse(readFileSync("data/grammar/new-drills/coverage-pronoun-5b.json", "utf8")) as {
    drills: Record<
      string,
      { k?: string; s?: string; q?: string; x?: [string, string][]; r?: string[]; a?: string[]; y?: string; h?: string; z?: string; g?: string }[]
    >;
  };
  let totalNew = 0;
  let personChecked = 0;
  for (const id of BATCH_5B) {
    const pt = data.points.find((p) => p.id === id)!;
    const rawList = rawFile.drills[id] ?? [];
    assert.ok(rawList.length >= 50 && rawList.length <= 100, `${id}: expected 50-100 new drills, got ${rawList.length}`);
    totalNew += rawList.length;

    const byKind = { c: 0, t: 0, f: 0, x: 0, o: 0 };
    let okFix = 0;
    for (const d of rawList) {
      const k = (d.k ?? "c") as keyof typeof byKind;
      byKind[k]++;
      if (k === "f" && Array.isArray(d.r) && d.r.length === 0) okFix++;
      for (const f of ["y", "h", "z"] as const) {
        if (d[f]) assert.doesNotMatch(d[f]!, ABS_RE, `${id} new drill ${f} has ABS_RE: ${d[f]}`);
      }
      if (k === "c") {
        assert.ok(Array.isArray(d.x) && d.x.length >= 2, `${id}: choice needs >= 2 x tuples: ${d.s}`);
        for (const pair of d.x) {
          assert.ok(
            Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string" && pair[1].trim().length > 0,
            `${id}: bad distractor tuple in ${d.s}`,
          );
          assert.doesNotMatch(pair[1], ABS_RE, `${id}: distractor reason has ABS_RE: ${pair[1]}`);
        }
        const plain = (d.s ?? "").replace(/[[\]{}]/g, "");
        const built = pt.drills.find((x) => x.k === "c" && x.s === plain);
        assert.ok(built && built.k === "c", `${id}: missing built choice drill ${plain}`);
        const ans = built.s.slice(built.b[0], built.b[1]);
        for (const opt of built.o) {
          if (opt === ans) continue;
          assert.ok(built.e?.[opt]?.trim(), `${id}: built distractor ${opt} missing e in ${built.s}`);
          assert.equal(personLeak(ans, opt), null, `${id}: person-only distractor ${opt} in ${built.s}`);
          personChecked++;
        }
      }
    }
    assert.ok(byKind.c / rawList.length >= 0.4, `${id}: choice ratio ${(byKind.c / rawList.length).toFixed(3)} < 0.4`);
    assert.ok(byKind.t / rawList.length >= 0.15, `${id}: typed ratio ${(byKind.t / rawList.length).toFixed(3)} < 0.15`);
    assert.ok(byKind.f / rawList.length >= 0.2, `${id}: fix ratio ${(byKind.f / rawList.length).toFixed(3)} < 0.2`);
    assert.ok(okFix * 3 >= byKind.f, `${id}: right-sentence fix ${okFix}/${byKind.f} < 1/3`);
    assert.ok(byKind.x >= 1 && byKind.o >= 1, `${id}: expected both x and o drills`);

    for (const r of pt.rules) {
      const ruleDrills = pt.drills.filter((d) => d.g === r.id);
      assert.ok(ruleDrills.length >= 3, `${id}/${r.id}: only ${ruleDrills.length} drills (< 3)`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}/${r.id}: ex length ${r.ex.length}`);
      for (const [fr] of r.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}|↔|[（）]/u, `${id}/${r.id}: non-French in ex: ${fr}`);
      }
    }
  }
  // Rework seq 1: R5 split 4 multi-topic rules (each >= 3 drills) + R6 filled 18 parallel-form / discrimination gaps -> 91 + 87 = 178 (<= 200 cap, documented in PR draft)
  assert.equal(totalNew, 178, `batch 5b total new drills=${totalNew}`);
  assert.ok(personChecked >= 240, `batch 5b person-leak checked ${personChecked} distractors`);

  // 3. Exact [id, tier, group, h] locks, contiguous groups, headings <= 30, paired brackets
  const expectedRules5b: Record<(typeof BATCH_5B)[number], [string, "core" | "advanced" | "detail", string, string][]> = {
    relatifs: [
      ["rel-qui-subject", "core", "四大简单关系代词", "qui：主语、配合与不省音"],
      ["rel-que-cod", "core", "四大简单关系代词", "que：直接宾语、省音与常见误区"],
      ["rel-dont-de", "core", "四大简单关系代词", "dont：简单 de 补语、配价与边界"],
      ["rel-ou-place", "core", "四大简单关系代词", "où：地点状语、抽象情境与 ou 辨析"],
      ["rel-ou-time", "core", "四大简单关系代词", "où：时间名词后作状语（不用 quand）"],
      ["rel-que-pp-agree", "advanced", "配合、所属与语序", "que 前置直宾与 avoir 分词配合边界"],
      ["rel-dont-poss", "advanced", "配合、所属与语序", "dont 表所属、限定词与从句正序"],
      ["rel-facon-dont", "advanced", "配合、所属与语序", "la façon dont 与方式名词的边界"],
      ["rel-dont-among", "advanced", "配合、所属与语序", "dont 表「其中」、无动词列举与分工"],
      ["rel-inversion", "advanced", "配合、所属与语序", "que / dont / où 后名词主语倒装"],
      ["rel-fois-que-and-ce-preview", "advanced", "边界与结构辨析", "la première fois que 与时间连词边界"],
      ["rel-restrictive-position", "advanced", "边界与结构辨析", "限定/解释性从句与先行词紧邻定位"],
      ["rel-coordinated-clauses", "advanced", "边界与结构辨析", "并列关系从句依成分切换关系词"],
      ["rel-celui-antecedent", "advanced", "边界与结构辨析", "指示代词 celui / ceux 作先行词"],
      ["rel-dont-prep-phrase", "detail", "细节与衔接", "含 de 的介词短语衔接：duquel 系列"],
      ["rel-ou-compound-preview", "detail", "细节与衔接", "地点来源与路径衔接：d'où 与 par où"],
      ["rel-ce-preview", "detail", "细节与衔接", "无先行词衔接：ce qui / que / dont"],
      ["rel-literary-time-que", "detail", "细节与衔接", "文学与旧式叙述中的时间名词 + que"],
      ["rel-oral-variants", "detail", "细节与衔接", "非正式口语中的关系词简化辨认"],
      ["rel-que-non-cod", "detail", "细节与衔接", "que 的非直宾功能：表语与度量时长"],
      ["rel-proverbial-qui", "detail", "细节与衔接", "格言与谚语中无先行词的主语 qui"],
      ["rel-mood-boundary", "detail", "细节与衔接", "关系从句的语式边界（虚拟式辨认）"],
    ],
    "relatifs-composes": [
      ["rc-prep-lequel", "core", "介词与缩合", "介词 + lequel 四形、前置与性数配合"],
      ["rc-contract-a-de", "core", "介词与缩合", "à / de + lequel 缩合与动词配价"],
      ["rc-prep-phrase-duquel", "core", "介词与缩合", "复合介词短语与介词+名词+de 用 duquel"],
      ["rc-ce-qui-que-dont", "core", "无先行词与中性结构", "无先行词：ce qui / que / dont"],
      ["rc-person-vs-thing", "advanced", "人物分工与进阶用法", "介词后人物分工、指人变体与动物边界"],
      ["rc-parmi-entre-lesquels", "advanced", "人物分工与进阶用法", "parmi 与 entre 后的人物与集合先行词"],
      ["rc-clause-antecedent", "advanced", "人物分工与进阶用法", "逗号后复指整句话：ce qui 与介词 + quoi"],
      ["rc-rien-quoi", "advanced", "人物分工与进阶用法", "quelque chose / rien 与 quoi"],
      ["rc-ou-ext", "advanced", "人物分工与进阶用法", "d'où、par où、jusqu'où 与 là où"],
      ["rc-ou-vs-dans-lequel", "advanced", "人物分工与进阶用法", "où 与介词 + lequel 的方位及固定搭配"],
      ["rc-indirect-q-quoi", "detail", "细节", "间接疑问介词 + quoi 与 ce qui 边界"],
      ["rc-chez-lequel", "detail", "细节", "chez qui 与书面语 chez lequel"],
      ["rc-lequel-subject-literary", "detail", "细节", "书面公文 lequel 作主语与 auquel cas"],
      ["rc-noun-inversion", "detail", "细节", "复合关系从句中的名词主语倒装"],
      ["rc-mood-boundary", "detail", "细节", "复合关系从句的语式边界（虚拟式辨认）"],
    ],
  };
  for (const id of BATCH_5B) {
    const pt = data.points.find((p) => p.id === id)!;
    assert.deepEqual(
      pt.rules.map((r) => [r.id, r.tier, r.group, r.h]),
      expectedRules5b[id],
      `${id} rules (id / tier / group / h) drifted`,
    );
    const groups = pt.rules.map((r) => r.group).filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, `${id}: non-contiguous rule groups`);
    assert.ok(groups.length <= 6, `${id}: > 6 groups`);
    for (const rule of pt.rules) {
      assert.ok([...rule.h].length <= 30, `${id}/${rule.id}: h > 30`);
      assertPaired(rule.h, "「", "」");
      assertPaired(rule.h, "（", "）");
    }
  }

  // 4. Exact cross-topic signatures across all 11 topics
  const expectedCross5b: Record<string, [string, ...string[]]> = {
    "among-dont-vs-parmi-lesquels": ["relatifs-composes#rc-parmi-entre-lesquels", "relatifs#rel-dont-among"],
    "celui-relative-antecedent": ["relatifs#rel-celui-antecedent", "poss-dem#dem-pron-celui"],
    "cleft-vs-relative-dont": ["mise-en-relief#mr-prep-fronted", "relatifs#rel-dont-de"],
    "cleft-vs-relative-ou": ["mise-en-relief#mr-cest-que", "relatifs#rel-ou-time"],
    "dou-noun-result": ["cause-consequence#cc-dou-aussi-inv", "relatifs-composes#rc-ou-ext"],
    "indefinite-prep-quoi": ["relatifs-composes#rc-rien-quoi", "indefinis#indef-quelquun-de-adj"],
    "indefinite-relative-qui": ["relatifs#rel-qui-subject", "indefinis#indef-quelquun-de-adj"],
    "indirect-question-ce-qui-que": ["interrogation#int-indirect-q", "relatifs-composes#rc-indirect-q-quoi"],
    "lequel-a-de-contraction": ["relatifs-composes#rc-contract-a-de", "interrogation#int-lequel-contract"],
    "neutral-ce-relatives": ["relatifs-composes#rc-ce-qui-que-dont", "mise-en-relief#mr-ce-dont-a-quoi", "relatifs#rel-ce-preview"],
    "ou-source-path": ["relatifs-composes#rc-ou-ext", "relatifs#rel-ou-compound-preview"],
    "prep-phrase-duquel": ["relatifs-composes#rc-prep-phrase-duquel", "relatifs#rel-dont-prep-phrase"],
    "que-relative-pp-agreement": ["accord-pp#pp-avoir-cod", "relatifs#rel-que-pp-agree"],
    "relative-infinitive": ["infinitif#inf-relative", "relatifs#rel-ou-place", "relatifs-composes#rc-rien-quoi"],
    "relative-noun-subject-postposition": ["relatifs#rel-inversion", "mise-en-relief#mr-cest-clause-adv", "registre-inversion#ri-comme-inversion"],
    "relative-qui-no-elision": ["relatifs#rel-qui-subject", "mise-en-relief#mr-cest-qui"],
    "restrictive-relative-mood": ["restriction#rest-il-ny-a-que-mood", "relatifs#rel-mood-boundary", "subj-indicatif#mood-relative-subj"],
    "spatial-prep-lequel": ["relatifs-composes#rc-ou-vs-dans-lequel", "lieu#lieu-locutions-de", "relatifs-composes#rc-prep-lequel"],
    "verb-valence-relatives": ["verbes-prep#vp-verb-a-de-noun", "relatifs#rel-dont-de", "relatifs-composes#rc-contract-a-de"],
  };
  const actualCross5b: Record<string, [string, ...string[]]> = {};
  for (const id of BATCH_5B) {
    for (const item of contracts.get(id)!.items) {
      if (!item.cross) continue;
      const sig: [string, ...string[]] = [
        `${item.cross.owner.point}#${item.cross.owner.rule}`,
        ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
      ];
      if (actualCross5b[item.cross.topic]) {
        assert.deepEqual(actualCross5b[item.cross.topic], sig, `inconsistent cross ${item.cross.topic}`);
      } else {
        actualCross5b[item.cross.topic] = sig;
      }
    }
  }
  assert.deepEqual(actualCross5b, expectedCross5b);

  // 5. Data-driven legal-variant guard + ABS_RE scan across ALL drills of both points
  const relPt = data.points.find((p) => p.id === "relatifs")!;
  const rcPt = data.points.find((p) => p.id === "relatifs-composes")!;
  assert.equal(relPt.drills.length, 182, "relatifs total retained drills = 97 + 91 - 6");
  assert.equal(rcPt.drills.length, 174, "relatifs-composes total retained drills = 90 + 87 - 3");

  for (const pt of [relPt, rcPt]) {
    for (const d of pt.drills) {
      assert.doesNotMatch(d.y ?? "", ABS_RE, `${pt.id} drill y has ABS_RE: ${d.s}`);
      if (d.k === "c") {
        for (const [opt, why] of Object.entries(d.e ?? {})) {
          assert.doesNotMatch(why, ABS_RE, `${pt.id} drill e[${opt}] has ABS_RE: ${d.s}`);
        }
      }
    }
  }

  // Dropped defective old drills stay dropped
  for (const dropped of [
    "C'était l'année où nous avons déménagé à Bordeaux.",
    "Le jour où nous nous sommes rencontrés, il pleuvait.",
    "Au moment où le train partait, elle est arrivée sur le quai.",
    "Je me souviens très bien du jour où nous nous sommes rencontrés.",
    "Le soir que nous sommes arrivés à Nice, un orage a éclaté.",
    "C'est l'époque que tout a changé.",
  ]) {
    assert.equal(relPt.drills.some((d) => d.s === dropped), false, `relatifs dropped drill returned: ${dropped}`);
  }
  for (const dropped of [
    "Il y avait beaucoup d'invités, parmi lesquels plusieurs ministres.",
    "Je ne sais pas à quoi il pense.",
    "Il a invité une vingtaine d'amis, parmi qui figuraient plusieurs anciens camarades de lycée.",
  ]) {
    assert.equal(rcPt.drills.some((d) => d.s === dropped), false, `rc dropped drill returned: ${dropped}`);
  }

  // Legal variants never appear as distractors or fix-drill errors
  for (const d of relPt.drills) {
    if (d.g === "rel-ou-time") {
      if (d.k === "f" && d.r.length > 0) {
        assert.notEqual(d.s.slice(d.b[0], d.b[1]), "que", `time noun que must not be fix error: ${d.s}`);
      }
      assert.doesNotMatch(d.y ?? "", /不用[^。]*que|不说[^。]*que/u, `time noun y must not ban literary que: ${d.s}`);
    }
    if (d.g === "rel-fois-que-and-ce-preview" && /première fois|dernière fois/i.test(d.s)) {
      if (d.k === "f" && d.r.length > 0) assert.notEqual(d.s.slice(d.b[0], d.b[1]), "où");
    }
  }
  for (const d of rcPt.drills) {
    if (d.g === "rc-parmi-entre-lesquels") {
      if (d.k === "f" && d.r.length > 0) {
        assert.notEqual(d.s.slice(d.b[0], d.b[1]), "entre qui", `entre qui must not be fix error: ${d.s}`);
      }
    }
  }

  // R1 regressions: valid alternative readings must not appear as distractors (or are visibly anchored)
  {
    const d1 = relPt.drills.find((d) => d.k === "c" && d.s === "C'est un quartier dont plusieurs rues sont réservées aux piétons.");
    assert.ok(d1 && d1.k === "c");
    assert.equal(d1.o.includes("où"), false, "R1: quartier où must not be a distractor");

    const d2 = relPt.drills.find((d) => d.k === "c" && d.s === "C'est le pont par où passe le cortège chaque été.");
    assert.ok(d2 && d2.k === "c");
    assert.equal(d2.o.includes("que"), false, "R1: le pont que passe le cortège must not be a distractor");

    const d3 = rcPt.drills.find((d) => d.k === "c" && d.s === "Voici la carte et la clé sans lesquelles vous ne pourrez pas entrer.");
    assert.ok(d3 && d3.k === "c");
    assert.equal(d3.o.includes("laquelle"), false, "R1: sans laquelle modifying la clé must not be a distractor");

    const d4 = rcPt.drills.find((d) => d.k === "c" && d.s === "La présidente a signé le procès-verbal, après quoi les membres ont quitté la salle.");
    assert.ok(d4 && d4.k === "c");
    assert.equal(d4.o.includes("après que"), false, "R1: après que + indicatif must not be a distractor");

    assert.equal(
      rcPt.drills.some((d) => d.s === "Regarde sur la carte le refuge jusqu'où ce sentier monte."),
      false,
      "R1: unanchored refuge jusqu'où drill must be replaced",
    );
    const d5 = rcPt.drills.find(
      (d) => d.k === "c" && d.s === "Le sentier s'arrête à deux mille mètres : regarde sur la carte le point final jusqu'où il monte.",
    );
    assert.ok(d5 && d5.k === "c", "R1: anchored point final jusqu'où drill present");
    assert.match(d5.e?.["d'où"] ?? "", /s'arrête|point final/, "R1: d'où reason must cite visible endpoint anchor");
    assert.match(d5.e?.["par où"] ?? "", /s'arrête|point final/, "R1: par où reason must cite visible endpoint anchor");

    const d6 = rcPt.drills.find((d) => d.k === "c" && d.s === "Personne ne sait encore ce qui provoque ces coupures répétées.");
    assert.ok(d6 && d6.k === "c");
    assert.equal(d6.o.includes("qui"), false, "R1: human-question qui must not be a distractor");
    assert.match(d6.e?.["ce que"] ?? "", /provoque.*ces coupures|单数.*复数/, "R1: ce que blocked by singular verb vs plural noun");
  }

  // R2 regressions: scope locks (graded independently in checks/samples.json)
  {
    const fSouvenir = rcPt.drills.find((d) => d.k === "f" && d.s === "Dis-moi ce que tu te souviens après cette visite guidée.");
    assert.ok(fSouvenir && fSouvenir.k === "f");

    const tMoment = relPt.drills.find((d) => d.k === "t" && d.s === "Au moment où le rideau s'est levé, la salle s'est tue.");
    assert.ok(tMoment && tMoment.k === "t");
    assert.match(tMoment.h, /现代标准/, "R2: Au moment typed drill must scope to 现代标准");

    const tEpoque = relPt.drills.find((d) => d.k === "t" && d.s === "Je me souviens encore de l'époque où personne n'avait de téléphone portable.");
    assert.ok(tEpoque && tEpoque.k === "t");
    assert.match(tEpoque.h, /现代标准/, "R2: l'époque typed drill must scope to 现代标准");

    const fJour = relPt.drills.find((d) => d.k === "f" && d.s === "Je n'oublierai jamais le jour quand j'ai obtenu mon permis de conduire.");
    assert.ok(fJour && fJour.k === "f");
    assert.match(fJour.h, /现代标准/, "R2: le jour quand fix drill must scope to 现代标准");

    const xMatin = relPt.drills.find(
      (d) => d.k === "x" && d.q === "Je me rappelle très bien le matin. Il a neigé pour la première fois ce matin-là.",
    );
    assert.ok(xMatin && xMatin.k === "x");
    assert.match(xMatin.h, /现代标准/, "R2: le matin combine drill must scope to 现代标准");

    const tRegion = relPt.drills.find((d) => d.k === "t" && d.s === "La région où vivent mes cousins est très montagneuse.");
    assert.ok(tRegion && tRegion.k === "t");
    assert.match(tRegion.h, /单个简单关系代词/, "R2: La région typed drill must scope to 单个简单关系代词");
  }

  // R3 regressions: literary noun + quoi must not be a distractor or mandatory fix error, and voilà is not an antecedent
  {
    const cBanc = rcPt.drills.find((d) => d.k === "c" && d.s === "Voici le banc sur lequel nous attendons l'autobus.");
    assert.ok(cBanc && cBanc.k === "c");
    assert.equal(cBanc.o.includes("quoi"), false, "R3: literary noun + quoi must not be a distractor in le banc drill");

    const tDecision = rcPt.drills.find((d) => d.k === "t" && d.s === "C'est une décision sur laquelle le comité ne reviendra pas.");
    assert.ok(tDecision && tDecision.k === "t", "R3: une décision drill must be a modern-usage typed drill, not mandatory fix of quoi");
    assert.match(tDecision.h, /现代通用/, "R3: une décision drill h must scope to 现代通用");

    for (const d of rcPt.drills) {
      if (d.g === "rc-rien-quoi" && d.k === "f" && d.r.length > 0) {
        assert.notEqual(d.s.slice(d.b[0], d.b[1]), "quoi", `R3: noun + quoi must not be mandatory fix error: ${d.s}`);
      }
    }

    const rRienQuoi = rcPt.rules.find((r) => r.id === "rc-rien-quoi")!;
    assert.match(rRienQuoi.text, /voilà 本身是呈现词而非先行词/, "R3: rc-rien-quoi must clarify voilà is not an antecedent");
  }

  // R4 regressions: penser pair, naître drill e.dont, and livre drill e.lequel
  {
    const penserPair = rcPt.pairs?.find((p) => p.a === "Je sais ce à quoi il pense.");
    assert.ok(penserPair);
    assert.doesNotMatch(penserPair.d, /（或 ce dont）/, "R4: penser pair must not endorse *ce dont il pense*");
    assert.match(penserPair.d, /parler de|avoir besoin de/, "R4: de structure uses de-taking verbs");

    const cVille = relPt.drills.find((d) => d.k === "c" && d.s === "Voici la ville où mes grands-parents sont nés.");
    assert.ok(cVille && cVille.k === "c");
    assert.doesNotMatch(cVille.e?.dont ?? "", /naître 不带 de 补语/, "R4: naître de parents is grammatical");
    assert.match(cVille.e?.dont ?? "", /出生地点/, "R4: explain la ville as birthplace location");

    const cLivre = relPt.drills.find((d) => d.k === "c" && d.s === "C'est un livre qui m'a profondément marqué.");
    assert.ok(cLivre && cLivre.k === "c");
    assert.doesNotMatch(cLivre.e?.lequel ?? "", /无介词时不用 lequel/, "R4: must not conflict with rc-lequel-subject-literary");
    assert.match(cLivre.e?.lequel ?? "", /无逗号.*限定/, "R4: explain restrictive relative clause without comma");
  }

  // 6. lt-baseline.json must contain zero relatifs / relatifs-composes entries
  const ltBaseline = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as { entries: { point: string }[] };
  assert.equal(
    ltBaseline.entries.some((entry) => entry.point === "relatifs" || entry.point === "relatifs-composes"),
    false,
    "lt-baseline.json must not contain any relatifs or relatifs-composes entries",
  );
});

test("5d coverage batch (pronominaux, passif-autres): contracts, locked pools, drills, distractors, tiers, rules, cross, legal variants, ABS_RE and related whitelist", () => {
  const BATCH_5D = ["pronominaux", "passif-autres"] as const;
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);
  for (const id of BATCH_5D) {
    assert.ok(COVERAGE_REQUIRED.includes(id), `COVERAGE_REQUIRED missing ${id}`);
  }

  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  const { drills } = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-pronominaux-passif-5d.json", "utf8"),
  ) as {
    drills: Record<
      string,
      {
        k?: string;
        s?: string;
        q?: string;
        h?: string;
        y?: string;
        z?: string;
        x?: unknown[];
        e?: unknown;
        r?: string[];
        a?: string[];
        g?: string;
        tier?: string;
      }[]
    >;
  };

  const pools: Record<(typeof BATCH_5D)[number], readonly [number, number, number]> = {
    pronominaux: [44, 18, 34],
    "passif-autres": [43, 18, 32],
  };
  const minItems: Record<(typeof BATCH_5D)[number], number> = {
    pronominaux: 40,
    "passif-autres": 35,
  };
  const minNewDrills: Record<(typeof BATCH_5D)[number], number> = {
    pronominaux: 55,
    "passif-autres": 45,
  };
  const expectedRules5d: Record<
    (typeof BATCH_5D)[number],
    readonly [string, "core" | "advanced" | "detail", string][]
  > = {
    pronominaux: [
      ["pron-forms-meanings", "core", "基本构成与位置"],
      ["pron-meaning-types", "core", "基本构成与位置"],
      ["pron-pc-etre-neg", "core", "基本构成与位置"],
      ["pron-infinitive-match", "core", "基本构成与位置"],
      ["pron-imperatif", "core", "基本构成与位置"],
      ["pron-pp-cod-agree", "advanced", "过去分词配合"],
      ["pron-pp-coi-no-agree", "advanced", "过去分词配合"],
      ["pron-pp-post-cod", "advanced", "过去分词配合"],
      ["pron-pp-essential", "advanced", "过去分词配合"],
      ["pron-body-def", "advanced", "用法、搭配与边界"],
      ["pron-neutral-vs-passive", "advanced", "用法、搭配与边界"],
      ["pron-passive-sense", "advanced", "用法、搭配与边界"],
      ["pron-sen-aller-imp", "advanced", "用法、搭配与边界"],
      ["pron-prepositions-impersonal", "advanced", "用法、搭配与边界"],
      ["pron-se-faire-invar", "advanced", "用法、搭配与边界"],
      ["pron-pp-rare-exceptions", "detail", "细节"],
      ["pron-se-faire-adj-detail", "detail", "细节"],
    ],
    "passif-autres": [
      ["pa-on-active", "core", "四大替代路径"],
      ["pa-pronominal-passive", "core", "四大替代路径"],
      ["pa-se-faire-laisser", "core", "四大替代路径"],
      ["pa-coi-no-passive", "core", "四大替代路径"],
      ["pa-se-faire-invar", "advanced", "配合、情态与书面替代"],
      ["pa-pronominal-modal", "advanced", "配合、情态与书面替代"],
      ["pa-se-voir", "advanced", "配合、情态与书面替代"],
      ["pa-impersonal-passive", "advanced", "配合、情态与书面替代"],
      ["pa-agent-de", "advanced", "配合、情态与书面替代"],
      ["pa-se-voir-agree", "detail", "书面配合与习语细节"],
      ["pa-se-faire-idioms", "detail", "书面配合与习语细节"],
      ["pa-literary-passive-variants", "detail", "书面配合与习语细节"],
    ],
  };

  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));
  const pointById = (id: string): GrammarPoint => {
    const pt = data.points.find((p) => p.id === id);
    assert.ok(pt, `missing point ${id}`);
    return pt;
  };

  let totalNew = 0;
  const allCrossEndpoints = new Set<string>();
  const actualCross5d: Record<string, [string, ...string[]]> = {};

  for (const id of BATCH_5D) {
    const [f, a, o] = pools[id];
    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      candidates: { id: string; text: string }[];
      items: {
        id: string;
        kind: string;
        strength: string;
        rule: string;
        drills?: { s: string; b?: [number, number]; answer?: string }[];
        cross?: {
          topic: string;
          owner: { point: string; rule: string };
          peers: { point: string; rule: string }[];
        };
      }[];
    };

    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...ids("A-", a), ...ids("F-", f), ...ids("O-", o)],
      `${id}: candidate pool mismatch`,
    );
    for (const c of contract.candidates) {
      assertPaired(c.text, "（", "）");
      assertPaired(c.text, "「", "」");
    }

    assert.ok(contract.items.length >= minItems[id], `${id}: items ${contract.items.length} < ${minItems[id]}`);
    const kinds = new Set(contract.items.map((i) => i.kind));
    for (const k of ["condition", "blocker", "exception", "register", "boundary", "error"]) {
      assert.ok(kinds.has(k), `${id}: missing kind ${k}`);
    }
    const mustCount = contract.items.filter((i) => i.strength === "must").length;
    const prefCount = contract.items.filter((i) => i.strength === "preferred").length;
    const recCount = contract.items.filter((i) => i.strength === "recognize").length;
    assert.ok(mustCount > prefCount + recCount, `${id}: must (${mustCount}) <= pref (${prefCount}) + rec (${recCount})`);
    assert.ok(prefCount >= 3, `${id}: preferred ${prefCount} < 3`);
    assert.ok(recCount >= 4, `${id}: recognize ${recCount} < 4`);

    const point = pointById(id);

    // Rules lock (id, tier, group) and contiguous groups per tier
    assert.deepEqual(
      point.rules.map((r) => [r.id, r.tier, r.group]),
      expectedRules5d[id],
      `${id}: rules (id, tier, group) drifted`,
    );
    for (const tier of ["core", "advanced", "detail"] as const) {
      const tierRules = point.rules.filter((r) => r.tier === tier);
      assert.ok(tierRules.length >= 1, `${id}: tier ${tier} empty`);
      const seen = new Set<string>();
      let prev: string | undefined;
      for (const r of tierRules) {
        if (r.group !== prev && r.group && seen.has(r.group)) {
          assert.fail(`${id}: non-contiguous group ${r.group} in tier ${tier}`);
        }
        if (r.group) seen.add(r.group);
        prev = r.group;
      }
    }

    // Every rule >= 3 drills; every item >= 1 drill; must items have non-detail rule & drill
    for (const r of point.rules) {
      const count = point.drills.filter((d) => d.g === r.id).length;
      assert.ok(count >= 3, `${id}/${r.id}: only ${count} drills (need >= 3)`);
    }
    for (const item of contract.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length >= 1, `${id}/${item.id}: needs >= 1 drill`);
      if (item.strength === "must") {
        const rule = point.rules.find((r) => r.id === item.rule)!;
        assert.notEqual(rule.tier, "detail", `${id}/${item.id}: must item on detail rule ${item.rule}`);
        const hasDefault = item.drills.some((ref) => {
          const d = point.drills.find(
            (x) =>
              (x.k === "x" ? x.q : x.s) === ref.s &&
              (!ref.b || ("b" in x && JSON.stringify(x.b) === JSON.stringify(ref.b))) &&
              (!ref.answer || (x.k === "x" && x.s === ref.answer)),
          );
          return d && (d.tier ?? rule.tier) !== "detail";
        });
        assert.ok(hasDefault, `${id}/${item.id}: must item lacks default-layer drill`);
      }
      if (item.cross) {
        const sig: [string, ...string[]] = [
          `${item.cross.owner.point}#${item.cross.owner.rule}`,
          ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross5d[item.cross.topic]) {
          assert.deepEqual(actualCross5d[item.cross.topic], sig, `inconsistent 5d cross ${item.cross.topic}`);
        } else {
          actualCross5d[item.cross.topic] = sig;
        }
        for (const ep of [item.cross.owner, ...item.cross.peers]) {
          allCrossEndpoints.add(`${id}->${ep.point}`);
          allCrossEndpoints.add(`${ep.point}->${id}`);
        }
      }
    }

    // New drills checks: count, tuple format, ABS_RE, personLeak (R6 escalation: 118 + 81 = 199 <= 200; +1 = nourrisson drill)
    const expectedNewDrills: Record<string, number> = { pronominaux: 118, "passif-autres": 81 };
    const srcList = drills[id] ?? [];
    assert.ok(srcList.length >= minNewDrills[id], `${id}: new drills ${srcList.length} < ${minNewDrills[id]}`);
    assert.equal(srcList.length, expectedNewDrills[id], `${id}: expected ${expectedNewDrills[id]} new drills, got ${srcList.length}`);
    totalNew += srcList.length;
    for (const raw of srcList) {
      const kind = raw.k ?? "c";
      if (raw.y) assert.doesNotMatch(raw.y, ABS_RE, `${id}: new drill y has ABS_RE: ${raw.y}`);
      if (raw.h) assert.doesNotMatch(raw.h, ABS_RE, `${id}: new drill h has ABS_RE: ${raw.h}`);
      if (id === "pronominaux" && raw.z) {
        assert.doesNotMatch(raw.z, ABS_RE, `${id}: new drill z has ABS_RE: ${raw.z}`);
      }
      assert.ok(!JSON.stringify(raw).toLowerCase().includes("subjonctif"), `${id}: literal subjonctif in new drill`);
      if (kind === "c") {
        assert.ok(Array.isArray(raw.x) && raw.x.length >= 2 && raw.x.length <= 3, `${id}: choice x length: ${raw.s}`);
        assert.equal("e" in raw, false, `${id}: choice must not have top-level e: ${raw.s}`);
        const ansMatch = raw.s?.match(/\[([^\]]+)\]/);
        const ans = ansMatch?.[1] ?? "";
        for (const entry of raw.x) {
          assert.ok(
            Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              entry[0].trim().length > 0 &&
              typeof entry[1] === "string" &&
              entry[1].trim().length > 0,
            `${id}: choice distractor must be [form, why]: ${raw.s}`,
          );
          assert.doesNotMatch(entry[1], ABS_RE, `${id}: distractor why has ABS_RE: ${entry[1]}`);
          if (ans) {
            const leak = personLeak(ans, entry[0]);
            assert.equal(leak, null, `${id}: person leak in « ${raw.s} » (${ans} vs ${entry[0]}: ${leak})`);
          }
        }
      }
    }

    // Built artifact: every choice distractor has non-empty explanation; pronominaux has zero ABS_RE anywhere
    for (const d of point.drills) {
      if (id === "pronominaux") {
        assert.doesNotMatch(JSON.stringify(d), ABS_RE, `pronominaux drill has ABS_RE: ${JSON.stringify(d)}`);
      } else {
        assert.doesNotMatch(d.y, ABS_RE, `passif-autres drill y has ABS_RE: ${d.y}`);
        if (d.k === "c") {
          for (const why of Object.values(d.e ?? {})) {
            assert.doesNotMatch(why, ABS_RE, `passif-autres drill e has ABS_RE: ${why}`);
          }
        }
      }
      if (d.k !== "c") continue;
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        assert.ok(
          typeof d.e?.[opt] === "string" && d.e[opt].trim().length > 0,
          `${id}: missing distractor explanation for ${d.s} / ${opt}`,
        );
      }
    }
  }

  assert.ok(totalNew >= 100 && totalNew <= 200, `5d total new drills ${totalNew} not in 100..200`);

  // Rework R1–R5 regression guards
  {
    const pron = pointById("pronominaux");
    const pa = pointById("passif-autres");
    // R1: ne t'en va pas keeps pas outside the blank; no il s'interdit distractor
    const negVa = pron.drills.find((d) => d.k === "c" && d.s === "La pluie redouble dehors : ne t'en va pas sans ton imperméable !");
    assert.ok(negVa && negVa.k === "c", "R1: missing ne t'en va pas drill");
    assert.ok(negVa.s.slice(negVa.b[1]).trimStart().startsWith("pas"), "R1: pas must remain visible outside blank");
    // R2: prévenus drill does not reject legal se sont vu prévenir; pa-se-voir has direct-patient vu invariable drill
    const prevDrill = pa.drills.find((d) => d.k === "c" && d.s.includes("les randonneurs ont été prévenus"));
    assert.ok(prevDrill && prevDrill.k === "c" && !prevDrill.o.includes("se sont vu prévenir"), "R2: se sont vu prévenir must not be distractor");
    assert.ok(
      pa.drills.some((d) => d.g === "pa-se-voir" && d.s.includes("citer en justice")),
      "R2: pa-se-voir must drill direct-patient vu invariable",
    );
    // R4: vous vous appelez annotation explains single l on nous/vous
    const appEx = pron.rules.find((r) => r.id === "pron-forms-meanings")?.ex.find(([fr]) => fr.includes("appelez"));
    assert.ok(appEx && /单\s*l/.test(appEx[2] ?? ""), "R4: vous vous appelez note must clarify single l for nous/vous");
    // R5: on lui a demandé scopes restriction to active agent on; human-subject item is boundary not blocker
    const hotelDrill = pa.drills.find((d) => d.k === "c" && d.s.includes("on lui a demandé sa carte d'identité"));
    assert.ok(hotelDrill && hotelDrill.k === "c" && /主动施事/.test(hotelDrill.e?.["on lui a été demandé"] ?? ""), "R5: hotel drill must scope on restriction to active agent");
    const paContract = JSON.parse(readFileSync("data/grammar/coverage/passif-autres.json", "utf8")) as {
      items: { id: string; kind: string }[];
    };
    const humanItem = paContract.items.find((i) => i.id === "pa-human-subject-prefers-refl-recip");
    assert.ok(humanItem && humanItem.kind === "boundary", "R5: human-subject preference must be kind=boundary");
    // R15: fait s'évanouir is a correct-sentence fix drill (never penalizing literary faire évanouir as distractor)
    const evanDrill = pron.drills.find((d) => d.s.includes("a fait s'évanouir deux spectatrices"));
    assert.ok(evanDrill && evanDrill.k === "f" && evanDrill.r.length === 0, "R15: faire s'évanouir must be r=[] fix drill");
    // R17: douter drill distractors stay within douter / se douter forms (no unrelated verbs)
    const douteDrill = pron.drills.find((d) => d.k === "c" && d.s.includes("la journaliste doute sérieusement"));
    assert.ok(
      douteDrill && douteDrill.k === "c" && douteDrill.o.every((opt) => /dout/i.test(opt)),
      "R17: douter drill distractors must stay within douter/se douter forms",
    );
    const leveMainDrill = pron.drills.find((d) => d.k === "c" && d.s.includes("l'étudiant lève la main"));
    assert.ok(
      leveMainDrill && leveMainDrill.k === "c" && !leveMainDrill.o.includes("s'élève"),
      "R17: lève la main drill must not use unrelated verb s'élève",
    );
  }

  assert.equal(
    pointById("passif-autres").drills.some(
      (d) => d.s === "La projection du documentaire sera suivie par un débat avec la réalisatrice.",
    ),
    false,
    "D7: old drill penalizing legal « suivie par un débat » must stay dropped",
  );
  // Batch 5d cross-link signatures lock
  const expectedCross5d: Record<string, [string, ...string[]]> = {
    "a-infinitive-passive": ["infinitif#inf-a-passive", "passif-autres#pa-literary-passive-variants"],
    "causative-pronominal-drop-se": ["causatif#caus-pronominal-drop-se", "pronominaux#pron-se-faire-invar"],
    "dynamic-pronominal-vs-static-etre": ["passif-autres#pa-pronominal-modal", "passif#passif-alternatives"],
    "generic-on-soi": ["toniques#ton-soi-generic", "indefinis#indef-on-readings", "passif-autres#pa-on-active"],
    "historical-coi-passive-exceptions": ["passif#passif-exceptions", "passif-autres#pa-literary-passive-variants"],
    "imperatif-reflexive": ["imperatif#reflexive-imp", "pronominaux#pron-imperatif"],
    "impersonal-passive-structure": [
      "impersonnel#imp-passive",
      "passif#passif-literary-impersonal",
      "passif-autres#pa-impersonal-passive",
    ],
    "impersonal-sagir-subject-il": ["impersonnel#imp-sagir-de", "pronominaux#pron-prepositions-impersonal"],
    "indefinite-on-readings": ["indefinis#indef-on-readings", "passif-autres#pa-on-active"],
    "literary-lon-euphonic": ["passif-autres#pa-literary-passive-variants", "indefinis#indef-literary-variants"],
    "on-agreement": ["passe-compose#agree-on-vous", "present#on-singular", "pronominaux#pron-pc-etre-neg"],
    "passive-agent-par-concrete-action-shift": ["passif#passif-agent-par", "passif-autres#pa-agent-de"],
    "pc-pronominal-etre": ["pronominaux#pron-pc-etre-neg", "passe-compose#etre-verbs"],
    "pronominal-body-part-article": ["pronominaux#pron-body-def", "articles-nuances#art-body-and-price", "poss-dem#poss-body-def"],
    "pronominal-body-part-double-pron": ["pronominaux#pron-body-def", "double-pronoms#dp-reflexive-y-en"],
    "pronominal-infinitive": ["pronominaux#pron-infinitive-match", "infinitif#inf-pronominal"],
    "pronominal-passive-no-par-agent": ["passif-autres#pa-pronominal-passive", "passif#passif-alternatives"],
    "pronominal-passive-sense": ["passif-autres#pa-pronominal-passive", "pronominaux#pron-passive-sense"],
    "pronominal-pp-agreement": [
      "pronominaux#pron-pp-cod-agree",
      "accord-pp#pp-pronominal-cod-coi",
      "passe-compose#pron-pp-agree",
    ],
    "pronominal-pp-essential": ["pronominaux#pron-pp-essential", "accord-pp#pp-pronominal-essential"],
    "pronominal-prep-person-tonic": [
      "toniques#ton-after-prep",
      "pronominaux#pron-imperatif",
      "pronominaux#pron-prepositions-impersonal",
      "verbes-prep#vp-coi-person-pronoun",
    ],
    "pronominal-se-faire-double-pron": ["pronominaux#pron-se-faire-invar", "double-pronoms#dp-causatif-faire"],
    "pronominal-sen-aller-imp": ["double-pronoms#dp-imp-men-ten", "pronominaux#pron-sen-aller-imp"],
    "pronominal-y-en-idioms": ["pronominaux#pron-sen-aller-imp", "verbes-prep#vp-pronominal-idioms"],
    "se-faire-fait-invariable": [
      "causatif#caus-fait-invar",
      "passif-autres#pa-se-faire-invar",
      "pronominaux#pron-se-faire-invar",
    ],
    "se-faire-laisser-passive": ["causatif#caus-se-faire-laisser", "passif-autres#pa-se-faire-laisser"],
    "se-laisser-inf-dual": ["accord-pp#pp-laisse-perception", "passif-autres#pa-se-voir-agree"],
    "se-voir-inf-invariable": ["accord-pp#pp-laisse-perception", "passif-autres#pa-se-voir"],
  };
  assert.deepEqual(actualCross5d, expectedCross5d);

  // Related tail-append whitelist & every appended partner actually used by a cross topic
  const appended5d: Record<string, readonly string[]> = {
    pronominaux: ["double-pronoms", "articles-nuances", "causatif", "impersonnel", "verbes-prep"],
    "passif-autres": ["causatif"],
    causatif: ["pronominaux"],
    "articles-nuances": ["pronominaux", "place-prep"],
    impersonnel: ["pronominaux"],
    "accord-pp": ["passif-autres"],
  };
  const appended5dOwned: Record<string, readonly string[]> = {
    pronominaux: ["double-pronoms", "articles-nuances", "causatif", "impersonnel"],
    "articles-nuances": ["pronominaux"],
  };
  for (const [pid, extras] of Object.entries(appended5d)) {
    const rel = pointById(pid).related ?? [];
    assert.deepEqual(rel.slice(rel.length - extras.length), extras, `${pid}: 5d related tail-append mismatch`);
    for (const target of appended5dOwned[pid] ?? extras) {
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: unused 5d related append ${target}`);
    }
  }
});

test("preposition-8b coverage batch (lieu, place-prep): contracts, locked pools, cross-links, legal-variant guards, and drill ledger", () => {
  const BATCH_8B = ["lieu", "place-prep"] as const;
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/u;
  const pointById = (id: string) => {
    const p = data.points.find((pt) => pt.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const assertPaired = (text: string, open: string, close: string, label: string) => {
    let depth = 0;
    for (const ch of text) {
      if (ch === open) depth++;
      else if (ch === close) depth--;
      assert.ok(depth >= 0, `${label}: unmatched ${close} in ${text}`);
    }
    assert.equal(depth, 0, `${label}: unclosed ${open} in ${text}`);
  };

  // 1. Both points are required and pass full coverage contract validation.
  assert.ok(COVERAGE_REQUIRED.includes("lieu"));
  assert.ok(COVERAGE_REQUIRED.includes("place-prep"));
  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  // 2. Hardcoded three-party candidate nomination pools (not derived from current data).
  const expectedCandidates8b: Record<(typeof BATCH_8B)[number], readonly string[]> = {
    lieu: [
      "A-L01", "A-L02", "A-L03", "A-L04", "A-L05", "A-L06",
      "F-L01", "F-L02", "F-L03", "F-L04", "F-L05", "F-L06", "F-L07", "F-L08", "F-L09",
      "F-L10", "F-L11", "F-L12", "F-L13", "F-L14", "F-L15", "F-L16", "F-L17",
      "O-L01", "O-L02", "O-L03", "O-L04", "O-L05", "O-L06", "O-L07", "O-L08", "O-L09", "O-L10", "O-L11",
    ],
    "place-prep": [
      "A-P01", "A-P02", "A-P03", "A-P04", "A-P05", "A-P06",
      "F-P01", "F-P02", "F-P03", "F-P04", "F-P05", "F-P06", "F-P07", "F-P08",
      "F-P09", "F-P10", "F-P11", "F-P12", "F-P13", "F-P14", "F-P15", "F-P16",
      "O-P01", "O-P02", "O-P03", "O-P04", "O-P05", "O-P06", "O-P07",
    ],
  };

  type CrossDef = {
    topic: string;
    owner: { point: string; rule: string };
    peers: { point: string; rule: string }[];
  };
  type Contract8b = {
    candidates: { id: string; by: string; text: string }[];
    items: { id: string; rule: string; strength: string; drills?: unknown[]; from: string[]; cross?: CrossDef }[];
    decisions: { id: string }[];
  };

  const contracts = new Map<string, Contract8b>();
  const allCrossEndpoints = new Set<string>();
  const actualCross8b: Record<string, [string, ...string[]]> = {};

  const newDrillsFile = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-preposition-8b.json", "utf8"),
  ) as {
    drills: Record<string, { k?: string; s?: string; x?: unknown[]; e?: unknown; r?: string[] }[]>;
  };
  const totalNew = (newDrillsFile.drills.lieu?.length ?? 0) + (newDrillsFile.drills["place-prep"]?.length ?? 0);
  assert.ok(totalNew >= 80 && totalNew <= 150, `8b new drills ${totalNew} outside 80-150`);

  for (const id of BATCH_8B) {
    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as Contract8b;
    contracts.set(id, contract);
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...expectedCandidates8b[id]].sort(),
      `${id}: locked candidate nomination pool`,
    );
    const cited = new Set(contract.items.flatMap((it) => it.from));
    for (const cid of expectedCandidates8b[id]) {
      assert.ok(cited.has(cid), `${id}: candidate ${cid} not claimed in any item.from`);
    }
    for (const item of contract.items) {
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, `${id}/${item.id}: missing drills`);
      if (item.cross) {
        const sig: [string, ...string[]] = [
          `${item.cross.owner.point}#${item.cross.owner.rule}`,
          ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross8b[item.cross.topic]) {
          assert.deepEqual(actualCross8b[item.cross.topic], sig, `inconsistent cross ${item.cross.topic}`);
        } else {
          actualCross8b[item.cross.topic] = sig;
        }
        const eps = [item.cross.owner, ...item.cross.peers];
        for (const a of eps) {
          for (const b of eps) {
            if (a.point !== b.point) allCrossEndpoints.add(`${a.point}->${b.point}`);
          }
        }
      }
    }

    const pt = pointById(id);
    // Rule groups contiguous, rule.h <= 30, every rule >= 3 retained drills
    const groups = pt.rules.map((r) => r.group).filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, `${id}: non-contiguous rule groups`);
    for (const rule of pt.rules) {
      assert.ok([...rule.h].length <= 30, `${id}/${rule.id}: h > 30`);
      assertPaired(rule.h, "「", "」", `${id}/${rule.id}`);
      assertPaired(rule.h, "（", "）", `${id}/${rule.id}`);
      const count = pt.drills.filter((d) => d.g === rule.id).length;
      assert.ok(count >= 3, `${id}/${rule.id}: expected >= 3 retained drills, got ${count}`);
      assert.doesNotMatch(rule.text, ABS_RE, `${id}/${rule.id}: ABS_RE in rule.text`);
    }
    // Every choice distractor has non-empty explanation and no ABS_RE
    for (const d of pt.drills) {
      assert.doesNotMatch(d.y ?? "", ABS_RE, `${id} drill y has ABS_RE: ${d.s}`);
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        for (const opt of d.o) {
          if (opt === ans) continue;
          const why = d.e?.[opt];
          assert.ok(typeof why === "string" && why.trim().length > 0, `${id}: empty distractor why for ${d.s} / ${opt}`);
          assert.doesNotMatch(why, ABS_RE, `${id}: ABS_RE in distractor why for ${d.s} / ${opt}`);
        }
      }
    }
  }

  // place-prep core tier stays compact (~5 rules) and excludes départements/states/islands
  const ppPt = pointById("place-prep");
  const ppCoreIds = ppPt.rules.filter((r) => r.tier === "core").map((r) => r.id);
  assert.equal(ppCoreIds.length, 5, "place-prep core rule count");
  for (const advId of ["pp-departements", "pp-states-provinces", "pp-islands"]) {
    assert.ok(!ppCoreIds.includes(advId), `place-prep: ${advId} must not be in core`);
  }

  // 3. Exact cross-topic signatures across all 9 topics (entre-parmi-tonic was linked when 5c added toniques)
  const expectedCross8b: Record<string, [string, ...string[]]> = {
    "article-city-contraction": ["contraction#place-names-contract", "place-prep#pp-article-cities"],
    "chez-person-as-place": ["lieu#lieu-maison-chez", "toniques#ton-after-prep", "y-en#y-place-and-a-thing"],
    "compound-prep-a-contraction": ["contraction#a-contract", "lieu#lieu-route-direction"],
    "compound-prep-de-contraction": ["contraction#de-contract", "lieu#lieu-locutions-de"],
    "country-gender-prep": [
      "place-prep#pp-country-fem-vowel",
      "art-gender#gender-by-meaning",
      "articles-nuances#art-titles-names",
      "contraction#place-names-contract",
    ],
    "country-prepositions": ["place-prep#pp-country-masc", "contraction#place-names-contract"],
    "en-vs-dans-enclosed-determiner": ["lieu#lieu-dans-sur-a", "prepositions#prep-en-vs-dans"],
    "entre-parmi-tonic": ["toniques#ton-after-prep", "lieu#lieu-entre-parmi"],
    "nulle-part-compound-order": ["lieu#lieu-nulle-part", "negation-nuances#nn-chain-position"],
    "nulle-part-negation": ["negation#neg-personne-aucun-pos", "lieu#lieu-nulle-part"],
    "place-adverb-vs-preposition": ["lieu#lieu-adv-vs-prep", "adverbes#adv-position-long-place-time"],
    "spatial-prep-lequel": ["relatifs-composes#rc-ou-vs-dans-lequel", "lieu#lieu-locutions-de", "relatifs-composes#rc-prep-lequel"],
    "start-end-space-time": ["temps-expr#te-a-partir-durant", "lieu#lieu-route-direction"],
    "transport-en-vs-dans": ["prepositions#prep-transport", "lieu#lieu-transport-dans"],
    "verb-gov-vs-place-prep": ["verbes-prep#vp-verb-a-de-noun", "place-prep#pp-from-places"],
  };
  assert.deepEqual(actualCross8b, expectedCross8b);

  // 4. Related tail-append whitelist & every appended partner used by 8b cross topics
  const appended8b: Record<string, readonly string[]> = {
    "art-gender": ["place-prep", "articles-nuances"],
    "articles-nuances": ["place-prep"],
    contraction: ["lieu"],
    lieu: ["relatifs-composes"],
  };
  for (const [pid, extras] of Object.entries(appended8b)) {
    const rel = pointById(pid).related ?? [];
    assert.deepEqual(rel.slice(rel.length - extras.length), extras, `${pid}: 8b related tail-append mismatch`);
    for (const target of extras) {
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: unused 8b related append ${target}`);
    }
  }

  // 5. Context-aware scan across ALL drills of lieu & place-prep for Section 4 legal variants
  // Full-sentence + blank-boundary joint matcher: catches both full-phrase (`{à la Martinique}`)
  // and split-blank (`{à la} Martinique`, `{sur} la rue`, `{dans le} Texas`, `{de la} Provence`) marks
  // without false-matching when the error blank is elsewhere in the sentence.
  const errorTargetsPhrase = (s: string, b: [number, number], phraseRe: RegExp): boolean => {
    const span = s.slice(b[0], b[1]).trim();
    if (!span) return false;
    const m = phraseRe.exec(s.slice(b[0]));
    if (!m) return false;
    const normSpan = span.toLowerCase();
    const normHit = m[0].toLowerCase();
    return normHit.startsWith(normSpan) || normSpan.startsWith(normHit);
  };
  const roadSurRe = /^sur\s+(?:la\s+rue|l'avenue|cette\s+rue|cette\s+avenue)\b/iu;
  const nullePartMidRe =
    /^(?:(?:n['’]|ne\s+)(?:(?!pas(?![\p{L}\p{M}]))\S+\s+){1,4})?nulle\s+part\s+(?:vus?|vues?|allés?|allées?|trouvés?|trouvées?|revus?|revues?|constatés?|constatées?|mentionnés?|mentionnées?|croisés?|croisées?)(?![\p{L}\p{M}])/iu;
  const islandDualRe = /^(?:à\s+la|en)\s+(?:Martinique|Guadeloupe|Réunion|Jamaïque)\b/iu;
  const haitiDualRe = /^(?:en|à)\s+Haïti\b/iu;
  const stateMascDualRe = /^(?:dans\s+le|au)\s+(?:Texas|Colorado|Montana|Vermont)\b/iu;
  const stateVowelDualRe = /^(?:dans\s+l'|en\s+)(?:Arizona|Alabama|Ontario)\b/iu;
  const statePluralDualRe = /^(?:dans\s+les|aux)\s+Territoires du Nord-Ouest\b/iu;
  const femOriginDefRe =
    /^de\s+(?:la\s+(?:Belgique|Provence|France|Chine|Suède|Suisse|Bretagne)|l'(?:Autriche|Alsace|Espagne|Italie))\b/iu;

  // Split-blank positive & negative regression samples for errorTargetsPhrase
  const spanOf = (marked: string): [string, [number, number]] => {
    const start = marked.indexOf("{");
    const end = marked.indexOf("}");
    assert.ok(start >= 0 && end > start, `bad fixture: ${marked}`);
    return [marked.slice(0, start) + marked.slice(start + 1, end) + marked.slice(end + 1), [start, end - 1]];
  };
  assert.equal(errorTargetsPhrase(...spanOf("Il habite {sur} la rue Saint-Denis."), roadSurRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il habite {sur la rue} Saint-Denis."), roadSurRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il habite sur la rue {de} Lyon."), roadSurRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Il habite {au} rue Saint-Denis."), roadSurRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Ils séjournent {à la} Martinique."), islandDualRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Ils séjournent {à la Martinique}."), islandDualRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Ils séjournent à la Martinique {en} été."), islandDualRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Ils séjournent {au} Martinique."), islandDualRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Il travaille {dans le} Texas."), stateMascDualRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il travaille {au} Texas."), stateMascDualRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il travaille {en} Texas."), stateMascDualRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Il travaille {dans l'}Arizona."), stateVowelDualRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il travaille {au} Arizona."), stateVowelDualRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Il travaille {dans les} Territoires du Nord-Ouest."), statePluralDualRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Du miel {de la} Provence."), femOriginDefRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Du vin {de} Chili."), femOriginDefRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Je ne l'ai {nulle part} vu."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il n'est {nulle part} allé."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Je ne l'ai {nulle part trouvé}."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Il {n'est nulle part allé}."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Elle {n'en a nulle part trouvé}."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Je {ne l'y ai nulle part trouvé}."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Je ne l'ai {nulle part} croisé."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("La cour {n'a nulle part constaté} d'infraction."), nullePartMidRe), true);
  assert.equal(errorTargetsPhrase(...spanOf("Je ne l'ai {pas} vu nulle part."), nullePartMidRe), false);
  assert.equal(errorTargetsPhrase(...spanOf("Il n'est {pas} allé nulle part."), nullePartMidRe), false);

  const lieuPt = pointById("lieu");
  for (const d of lieuPt.drills) {
    // 5a. Roads (rue / avenue): sur must not be rejected as distractor or error-correction target
    if (/\b(?:rue|avenue)\b/iu.test(d.s)) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        if (/^dans\b/iu.test(ans)) {
          const dist = d.o.filter((o) => o !== ans);
          assert.ok(!dist.some((o) => /^sur\b/iu.test(o)), `lieu road drill rejects sur: ${d.s}`);
        }
      }
      if (d.k === "f" && d.r.length > 0) {
        assert.equal(errorTargetsPhrase(d.s, d.b, roadSurRe), false, `lieu road fix marks sur wrong: ${d.s}`);
      }
    }
    // 5b. sur non-contact: au-dessus de drills must not reject sur by claiming strict contact; pend/vole sur not error target
    if (d.k === "c") {
      const ans = d.s.slice(d.b[0], d.b[1]);
      if (/^au-dessus\b/iu.test(ans)) {
        for (const [opt, why] of Object.entries(d.e ?? {})) {
          if (/^sur\b/iu.test(opt)) {
            assert.doesNotMatch(why, /紧贴表面|必须接触|贴着表面/u, `lieu sur non-contact distractor: ${d.s}`);
          }
        }
      }
    }
    if (d.k === "f" && d.r.length > 0) {
      assert.doesNotMatch(d.s, /\b(?:pend|vole|planent?|tournent?)\s+sur\b/iu, `lieu non-contact sur fix: ${d.s}`);
    }
    // 5c. nulle part: inserted nulle part before past participle never distractor or error target
    if (/nulle\s+part/iu.test(d.s) || (d.k === "c" && d.o.some((o) => /nulle\s+part/iu.test(o)))) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        for (const opt of d.o) {
          if (opt === ans) continue;
          assert.doesNotMatch(opt, /nulle\s+part\s+(?:vu|allés?|allées?|trouvés?|trouvées?|revus?|constatés?|mentionnés?|croisés?)/iu, `lieu nulle part inserted distractor: ${d.s} / ${opt}`);
        }
      }
      if (d.k === "f" && d.r.length > 0) {
        assert.equal(errorTargetsPhrase(d.s, d.b, nullePartMidRe), false, `lieu nulle part inserted error target: ${d.s}`);
      }
    }
    // 5d. Internet: dans not rejected as distractor or error target
    if (/\bInternet\b/u.test(d.s)) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        if (ans === "sur") {
          assert.ok(!d.o.includes("dans"), `lieu Internet rejects dans: ${d.s}`);
        }
      }
      if (d.k === "f" && d.r.length > 0) {
        assert.equal(errorTargetsPhrase(d.s, d.b, /^dans\s+Internet\b/iu), false, `lieu Internet fix rejects dans: ${d.s}`);
      }
    }
    // 5e. sur + vehicle error-correction must not allow "about the train" topic reading
    if (d.k === "f" && d.r.length > 0 && /\bsur\s+le\s+train\b/iu.test(d.s)) {
      assert.doesNotMatch(d.s, /\b(?:discuté|parlé|roman|livre|article|documentaire)\b/iu, `lieu sur le train topic ambiguity: ${d.s}`);
    }
  }

  for (const d of ppPt.drills) {
    assert.doesNotMatch(d.y ?? "", /旧式/u, `place-prep obsolete wording in y: ${d.s}`);
    // 5f. Islands: Martinique / Guadeloupe / Réunion / Haïti / Jamaïque valid alternatives never rejected
    if (/\b(?:Martinique|Guadeloupe|Réunion|Jamaïque)\b/u.test(d.s)) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        const dist = d.o.filter((o) => o !== ans);
        if (/^en\b/iu.test(ans)) assert.ok(!dist.some((o) => /^à\s+la\b/iu.test(o)), `place-prep island rejects à la: ${d.s}`);
        if (/^à\s+la\b/iu.test(ans)) assert.ok(!dist.some((o) => /^en\b/iu.test(o)), `place-prep island rejects en: ${d.s}`);
      }
      if (d.k === "f" && d.r.length > 0) {
        assert.equal(errorTargetsPhrase(d.s, d.b, islandDualRe), false, `place-prep island fix rejects legal form: ${d.s}`);
      }
    }
    if (/\bHaïti\b/u.test(d.s)) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        const dist = d.o.filter((o) => o !== ans);
        if (ans === "en") assert.ok(!dist.includes("à"), `place-prep Haïti rejects à: ${d.s}`);
        if (ans === "à") assert.ok(!dist.includes("en"), `place-prep Haïti rejects en: ${d.s}`);
      }
      if (d.k === "f" && d.r.length > 0) {
        assert.equal(errorTargetsPhrase(d.s, d.b, haitiDualRe), false, `place-prep Haïti fix rejects legal form: ${d.s}`);
      }
    }
    // 5g. Dual North American states/provinces: au/dans le, en/dans l', aux/dans les not mutually rejected
    if (/\b(?:Texas|Colorado|Montana|Vermont|Arizona|Alabama|Ontario|Territoires du Nord-Ouest)\b/u.test(d.s)) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        const dist = d.o.filter((o) => o !== ans);
        if (ans === "au") assert.ok(!dist.includes("dans le"), `place-prep US state rejects dans le: ${d.s}`);
        if (ans === "dans le") assert.ok(!dist.includes("au"), `place-prep US state rejects au: ${d.s}`);
        if (ans === "en") assert.ok(!dist.includes("dans l'"), `place-prep vowel state rejects dans l': ${d.s}`);
        if (ans === "dans l'") assert.ok(!dist.includes("en"), `place-prep vowel state rejects en: ${d.s}`);
        if (ans === "aux") assert.ok(!dist.includes("dans les"), `place-prep plural territory rejects dans les: ${d.s}`);
        if (ans === "dans les") assert.ok(!dist.includes("aux"), `place-prep plural territory rejects aux: ${d.s}`);
      }
      if (d.k === "f" && d.r.length > 0) {
        assert.equal(errorTargetsPhrase(d.s, d.b, stateMascDualRe), false, `place-prep masc state fix rejects dual form: ${d.s}`);
        assert.equal(errorTargetsPhrase(d.s, d.b, stateVowelDualRe), false, `place-prep vowel state fix rejects dual form: ${d.s}`);
        assert.equal(errorTargetsPhrase(d.s, d.b, statePluralDualRe), false, `place-prep plural territory fix rejects dual form: ${d.s}`);
      }
    }
    // 5h. de la / de l' + feminine country/region not rejected as distractor or error-correction target (cities like Avignon still reject de l')
    const femGeoRe = /\b(?:Belgique|Provence|France|Chine|Suède|Suisse|Bretagne|Autriche|Alsace|Espagne|Italie|Grèce|Allemagne|Russie|Australie|Corée|Argentine|Savoie|Bourgogne|Normandie)\b/u;
    if (d.k === "c" && femGeoRe.test(d.s)) {
      const ans = d.s.slice(d.b[0], d.b[1]);
      const dist = d.o.filter((o) => o !== ans);
      if (/^(?:de|d'\w+)$/iu.test(ans)) {
        assert.ok(
          !dist.some((o) => /^(?:de\s+la|de\s+l')(?:\s|\w|$)/iu.test(o)),
          `place-prep rejects de la / de l' on fem origin/product: ${d.s}`,
        );
      }
    }
    if (d.k === "f" && d.r.length > 0) {
      assert.equal(errorTargetsPhrase(d.s, d.b, femOriginDefRe), false, `place-prep fix rejects de la / de l' + fem place: ${d.s}`);
    }
  }
  for (const r of ppPt.rules) {
    assert.doesNotMatch(r.text, /旧式/u, `place-prep rule ${r.id} still mentions 旧式`);
  }

  // 6. Real grading function check on lieu:1viobwf & R1/R3-R8 representative counterexample locks
  const drillById = (pt: GrammarPoint, did: string) => {
    const hit = pt.drills.find((d) => d.id === did);
    assert.ok(hit, `missing drill ${did}`);
    return hit;
  };
  const internetDrill = drillById(lieuPt, "lieu:1viobwf");
  assert.equal(internetDrill.k, "t");
  assert.equal(gradeWritten(internetDrill, "sur").result, "right");
  assert.equal(gradeWritten(internetDrill, "dans").result, "right");
  assert.equal(gradeWritten(internetDrill, "à").result, "wrong");
  assert.equal(gradeWritten(internetDrill, "en").result, "wrong");

  // R1 locks: origin/product/attribution MC drills never use valid location preps (en/au/aux) or sur la maison as distractors
  for (const [did, banned] of [
    ["place-prep:199eoka", ["en"]],
    ["place-prep:ym80ae", ["en"]],
    ["place-prep:1al5zxk", ["en Alsace"]],
    ["place-prep:3tvutc", ["en"]],
    ["place-prep:8ztzpm", ["au"]],
    ["place-prep:13r2pbz", ["aux"]],
    ["place-prep:1vbd4fd", ["de la"]],
    ["place-prep:1ipwckk", ["en Iran"]],
  ] as const) {
    const d = drillById(ppPt, did);
    assert.equal(d.k, "c");
    const ans = d.s.slice(d.b[0], d.b[1]);
    const dist = d.o.filter((o) => o !== ans);
    for (const bad of banned) assert.ok(!dist.includes(bad), `R1 regression: ${did} still has distractor ${bad}`);
  }
  const maisonDrill = drillById(lieuPt, "lieu:12fv13k");
  assert.equal(maisonDrill.k, "c");
  assert.ok(!maisonDrill.o.some((o) => /^sur\b/iu.test(o)), "R1 regression: maison drill still rejects sur");

  // R3 locks: homonym city drills enforce mutually exclusive city vs country/province anchors
  const luxCity = drillById(ppPt, "place-prep:136yq0v");
  assert.match(luxCity.s, /Au Luxembourg.*à Luxembourg.*que dans le reste du pays/u);
  const qcCity = drillById(ppPt, "place-prep:13vp3pw");
  assert.match(qcCity.s, /Au Québec.*à Québec.*et non à Montréal/u);

  // R4 lock: par chez drill does not reject valid bare par
  const parChezDrill = drillById(lieuPt, "lieu:kdnbaj");
  assert.equal(parChezDrill.k, "c");
  assert.ok(!parChezDrill.o.includes("par"), "R4 regression: kdnbaj still rejects bare par");

  // R5 locks: valid French collocations never rejected as distractors
  for (const [did, banned] of [
    ["lieu:1epvs70", "à"],
    ["lieu:1vu1qg1", "sur"],
    ["lieu:g6tpdm", "dans l'"],
    ["lieu:1ro1m4k", "à"],
  ] as const) {
    const d = drillById(lieuPt, did);
    assert.equal(d.k, "c");
    const ans = d.s.slice(d.b[0], d.b[1]);
    const dist = d.o.filter((o) => o !== ans);
    assert.ok(!dist.includes(banned), `R5 regression: ${did} still rejects ${banned}`);
  }

  // R6 locks: spatial-prep relative drills provide visible spatial retention cues and truly test où vs prep + lequel
  const relChoice = drillById(lieuPt, "lieu:lq90kt");
  assert.equal(relChoice.k, "c");
  assert.ok(relChoice.o.includes("où"), "R6: spatial relative choice drill must test où vs sous lequel");
  assert.match(relChoice.s, /\bsous\b/u);
  assert.match(relChoice.h ?? "", /保留前句的具体方位/u);
  const relType = drillById(lieuPt, "lieu:1tx4lxy");
  assert.equal(relType.k, "t");
  assert.match(relType.s, /\bdevant\b/u);
  assert.doesNotMatch(relType.h ?? "", /\bdevant\b/iu, "R6: typing hint must not leak devant directly");
  assert.equal(gradeWritten(relType, "devant laquelle").result, "right");
  assert.equal(gradeWritten(relType, "où").result, "wrong");

  // R7 locks: written / fix / rewrite drills accept all legal French variants via real gradeWritten
  const califFix = drillById(ppPt, "place-prep:d6ac97");
  assert.equal(califFix.k, "f");
  assert.match(califFix.s, /partir travailler un an/u);
  assert.equal(gradeWritten(califFix, "en").result, "right");
  assert.equal(gradeWritten(califFix, "de").result, "wrong");

  const ipeFix = drillById(ppPt, "place-prep:1vh2rvz");
  assert.equal(ipeFix.k, "f");
  assert.equal(gradeWritten(ipeFix, "à").result, "right");
  assert.equal(gradeWritten(ipeFix, "sur").result, "right");
  assert.equal(gradeWritten(ipeFix, "dans").result, "right");
  assert.equal(gradeWritten(ipeFix, "en").result, "wrong");

  const soleilFix = drillById(lieuPt, "lieu:1c799t");
  assert.equal(soleilFix.k, "f");
  assert.equal(gradeWritten(soleilFix, "au").result, "right");
  assert.equal(gradeWritten(soleilFix, "sous le").result, "right");
  assert.equal(gradeWritten(soleilFix, "en plein").result, "right");
  assert.equal(gradeWritten(soleilFix, "dans le").result, "wrong");
  assert.equal(gradeWritten(soleilFix, "en").result, "wrong");

  const dedansType = drillById(lieuPt, "lieu:1p19hfy");
  assert.equal(dedansType.k, "t");
  for (const ok of ["dedans", "à l'intérieur", "là-dedans"]) assert.equal(gradeWritten(dedansType, ok).result, "right");
  assert.equal(gradeWritten(dedansType, "dans").result, "wrong");

  const valiseX = drillById(lieuPt, "lieu:119az1z");
  assert.equal(valiseX.k, "x");
  assert.equal(gradeWritten(valiseX, "Ouvre cette valise et mets ton manteau là-dedans.").result, "right");

  const cahierX = drillById(lieuPt, "lieu:1o65r34");
  assert.equal(cahierX.k, "x");
  assert.equal(gradeWritten(cahierX, "Prends ce cahier et écris ton nom là-dessus.").result, "right");

  const fenetreFix = drillById(lieuPt, "lieu:3wjs8t");
  assert.equal(fenetreFix.k, "f");
  for (const ok of ["à travers", "au travers de", "par"]) assert.equal(gradeWritten(fenetreFix, ok).result, "right");
  assert.equal(gradeWritten(fenetreFix, "à travers de").result, "wrong");

  const museeFix = drillById(lieuPt, "lieu:ilhrlj");
  assert.equal(museeFix.k, "f");
  for (const ok of ["à l'intérieur du", "dans le", "au"]) assert.equal(gradeWritten(museeFix, ok).result, "right");

  const voitureFix = drillById(lieuPt, "lieu:1280z87");
  assert.equal(voitureFix.k, "f");
  for (const ok of ["sous", "en dessous de", "au-dessous de", "par-dessous"]) {
    assert.equal(gradeWritten(voitureFix, ok).result, "right");
  }
  assert.equal(gradeWritten(voitureFix, "dessous").result, "wrong");

  // R8 locks: nulle part open drills carry explicit word-order/aspect constraints and accept comma variant
  const npType = drillById(lieuPt, "lieu:nqjcd8");
  assert.equal(npType.k, "t");
  assert.match(npType.h ?? "", /助动词 \+ 过去分词.*放在分词后/u);
  assert.equal(gradeWritten(npType, "n'est allé nulle part").result, "right");
  assert.equal(gradeWritten(npType, "n'est pas allé nulle part").result, "wrong");

  const npHierX = drillById(lieuPt, "lieu:1c2r9zw");
  assert.equal(npHierX.k, "x");
  assert.match(npHierX.h ?? "", /放在分词后/u);
  assert.equal(gradeWritten(npHierX, "Hier, il n'est allé nulle part.").result, "right");
  assert.equal(gradeWritten(npHierX, "Il n'est allé nulle part, hier.").result, "right");

  const npCroiseX = drillById(lieuPt, "lieu:6oli26");
  assert.equal(npCroiseX.k, "x");
  assert.match(npCroiseX.h ?? "", /放在分词后.*其余词序不变/u);
  assert.equal(gradeWritten(npCroiseX, "Je ne l'ai croisé nulle part.").result, "right");

  // 7. Rewritten old drill IDs resolve to live successors via drill-changes.json & drillAliases
  const changes = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as (
    | { from: string; to: string }
    | { from: string; retired: string }
  )[];
  const liveIds = new Set(data.points.flatMap((p) => p.drills.map((d) => d.id)));
  const rewrittenOldIds = [
    "lieu:ycn6jf",
    "lieu:13cnbwn",
    "lieu:1xjskn9",
    "lieu:1xg665x",
    "place-prep:ess3dy",
    "place-prep:1aquz0c",
  ];
  for (const oldId of rewrittenOldIds) {
    const rec = changes.find((c) => c.from === oldId);
    assert.ok(rec, `missing drill-changes.json entry for ${oldId}`);
    if ("to" in rec) {
      assert.ok(liveIds.has(rec.to), `${oldId} -> ${rec.to} is not live in atlas`);
      const pt = pointById(oldId.split(":")[0]);
      assert.ok(pt.drillAliases?.[rec.to]?.includes(oldId), `${oldId} missing from drillAliases[${rec.to}]`);
    } else {
      assert.ok(rec.retired.trim().length > 0, `${oldId}: empty retirement reason`);
    }
  }
});

test("5c coverage batch (toniques, poss-dem, indefinis): contracts, locked pools, drills, distractors, tiers, pitfalls, cross, regressions, ABS_RE and related edges", () => {
  const BATCH_5C = ["toniques", "poss-dem", "indefinis"] as const;
  const pools: Record<(typeof BATCH_5C)[number], readonly [number, number, number]> = {
    toniques: [37, 15, 9],
    "poss-dem": [40, 15, 10],
    indefinis: [44, 17, 14],
  };
  const expectedNewCounts: Record<(typeof BATCH_5C)[number], number> = {
    toniques: 64,
    "poss-dem": 54,
    indefinis: 79,
  };
  const expectedRetained: Record<(typeof BATCH_5C)[number], number> = {
    toniques: 133,
    "poss-dem": 124,
    indefinis: 148,
  };
  const expectedRuleCounts: Record<(typeof BATCH_5C)[number], number> = {
    toniques: 15,
    "poss-dem": 16,
    indefinis: 19,
  };

  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  const pointById = (id: string) => {
    const p = data.points.find((x) => x.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const ids = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  const newDrillsFile = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-pronoun-5c.json", "utf8"),
  ) as {
    drills: Record<string, { k?: string; s: string; x?: unknown[]; r?: string[]; g: string }[]>;
  };

  // Narrow ABS_RE for 5c (does not ban 所有/全部 which are core glosses of tout)
  const ABS_5C = /(一律|永远|永不|绝不|总是)/;
  const CIRCLED_RE = /[①-⑩]/;

  const actualCross5c: Record<string, [string, ...string[]]> = {};
  const allCrossEndpoints = new Set<string>();
  for (const f of files) {
    const raw = f.data as {
      point?: string;
      items?: {
        cross?: {
          owner: { point: string; rule: string };
          peers: { point: string; rule: string }[];
        };
      }[];
    };
    if (!raw.point || !Array.isArray(raw.items)) continue;
    for (const it of raw.items) {
      if (!it.cross) continue;
      const pts = [it.cross.owner.point, ...it.cross.peers.map((p) => p.point)];
      for (const a of pts) for (const b of pts) if (a !== b) allCrossEndpoints.add(`${a}->${b}`);
    }
  }

  for (const id of BATCH_5C) {
    const pt = pointById(id);
    const cov = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      point: string;
      listers: { id: string; role: string }[];
      candidates: { id: string; by: string; text: string }[];
      items: {
        id: string;
        kind: string;
        strength: "must" | "preferred" | "recognize";
        rule: string;
        drills?: { s: string }[];
        cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
      }[];
      decisions: { id: string }[];
    };

    // 1. Candidate pool lock & concise notes
    const [fCnt, aCnt, oCnt] = pools[id];
    assert.deepEqual(
      cov.candidates.map((c) => c.id).sort(),
      [...ids("A-", aCnt), ...ids("F-", fCnt), ...ids("O-", oCnt)],
      `${id}: candidate pool mismatch`,
    );
    for (const c of cov.candidates) {
      assert.ok([...c.text].length <= 40, `${id} candidate ${c.id} text > 40 chars`);
    }

    // 2. All 6 kinds & strength balance
    const kinds = new Set(cov.items.map((it) => it.kind));
    assert.equal(kinds.size, 6, `${id}: expected all 6 kinds`);
    const counts = { must: 0, preferred: 0, recognize: 0 };
    for (const it of cov.items) {
      counts[it.strength]++;
      assert.ok((it.drills?.length ?? 0) >= 1, `${id}: item ${it.id} needs >= 1 drill`);
      if (it.cross) {
        const sig: [string, ...string[]] = [
          `${it.cross.owner.point}#${it.cross.owner.rule}`,
          ...it.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross5c[it.cross.topic]) {
          assert.deepEqual(actualCross5c[it.cross.topic], sig, `inconsistent 5c cross ${it.cross.topic}`);
        } else {
          actualCross5c[it.cross.topic] = sig;
        }
      }
    }
    assert.ok(counts.must > counts.preferred + counts.recognize, `${id}: must must exceed preferred + recognize`);
    assert.ok(counts.preferred >= 3, `${id}: preferred >= 3`);
    assert.ok(counts.recognize >= 4, `${id}: recognize >= 4`);
    assert.ok(cov.decisions.length >= 6, `${id}: decisions >= 6`);

    // 3. Rules & drills counts, non-empty tiers, example bounds, no circled digits, narrow ABS_RE
    assert.equal(pt.rules.length, expectedRuleCounts[id], `${id}: rule count`);
    assert.equal(pt.drills.length, expectedRetained[id], `${id}: retained drill count`);
    const tiersPresent = new Set(pt.rules.map((r) => r.tier));
    assert.deepEqual([...tiersPresent].sort(), ["advanced", "core", "detail"], `${id}: all 3 tiers non-empty`);
    const seenEx = new Set<string>();
    for (const r of pt.rules) {
      const rDrills = pt.drills.filter((d) => d.g === r.id);
      assert.ok(rDrills.length >= 3, `${id}.${r.id}: expected >= 3 drills, got ${rDrills.length}`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}.${r.id}: ex count ${r.ex.length} out of [2,8]`);
      assert.equal(CIRCLED_RE.test(r.text), false, `${id}.${r.id}: circled digit in rule.text`);
      assert.equal(ABS_5C.test(r.text), false, `${id}.${r.id}: absolute wording in rule.text`);
      for (const f of r.formula ?? []) {
        assert.equal(ABS_5C.test(f), false, `${id}.${r.id}: absolute wording in formula`);
      }
      for (const ex of r.ex) {
        const key = normCoverageText(ex[0]);
        assert.ok(!seenEx.has(key), `${id}: duplicate example ${ex[0]}`);
        seenEx.add(key);
      }
    }
    for (const d of pt.drills) {
      assert.equal(ABS_5C.test(d.y ?? ""), false, `${id} drill ${d.id}: absolute wording in y`);
      assert.equal(ABS_5C.test(d.h ?? ""), false, `${id} drill ${d.id}: absolute wording in h`);
      if (d.k === "c" && d.e) {
        for (const [opt, why] of Object.entries(d.e)) {
          assert.equal(ABS_5C.test(why), false, `${id} drill ${d.id} opt ${opt}: absolute wording in e`);
        }
      }
    }

    // 4. New drills file: exact count, tuple distractors, zero personLeak, visible clues
    const added = newDrillsFile.drills[id] ?? [];
    assert.equal(added.length, expectedNewCounts[id], `${id}: new drill count`);
    for (const nd of added) {
      if (!nd.k || nd.k === "c") {
        assert.ok(Array.isArray(nd.x) && nd.x.length >= 2 && nd.x.length <= 3, `${id}: bad x on ${nd.s}`);
        for (const pair of nd.x) {
          assert.ok(Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string" && pair[1].trim().length > 0, `${id}: distractor tuple required on ${nd.s}`);
        }
        const m = nd.s.match(/\[([^\]]+)\]/);
        // Verb person-agreement rules (c'est moi qui suis / on part) intentionally contrast persons.
        if (m && !["ton-cest-qui-coord", "indef-on-readings"].includes(nd.g)) {
          const ans = m[1];
          for (const [opt] of nd.x as [string, string][]) {
            assert.equal(personLeak(ans, opt), null, `${id}: personLeak on ${nd.s} (${opt})`);
          }
        }
      }
    }
    assert.ok((pt.related ?? []).length <= 12, `${id}: related length <= 12`);
  }

  // 5. Old pitfall tuples preserved verbatim
  const ton = pointById("toniques");
  const pd = pointById("poss-dem");
  const ind = pointById("indefinis");
  assert.deepEqual(
    (ton.pitfalls ?? []).map((p) => [p.wrong, p.right, p.tag]),
    [
      ["Ce cadeau est pour il.", "Ce cadeau est pour {c:lui}.", "ton-after-prep"],
      ["Paul et Marie ? Je dîne chez elles ce soir.", "Paul et Marie ? Je dîne chez {c:eux} ce soir.", "ton-eux-elles"],
      ["— Je ne fume pas. — Moi aussi.", "— Je ne fume pas. — {c:Moi} non plus.", "ton-aussi-non-plus"],
      ["Je lui pense souvent.", "Je pense souvent {p:à} {c:lui}.", "ton-penser-a"],
      ["C'est moi qui est responsable.", "{c:C'est} {c:moi} {c:qui} {v:suis} responsable.", "ton-cest-qui-coord"],
      ["Il faut avoir confiance en lui-même.", "Il faut avoir confiance en {c:soi}.", "ton-soi-generic"],
    ],
  );
  assert.deepEqual(
    (pd.pitfalls ?? []).map((p) => [p.wrong, p.right, p.tag]),
    [
      ["Marie adore sa père.", "Marie adore {a:son} père.", "poss-adj-basic"],
      ["Ma amie arrive demain.", "{a:Mon} amie arrive demain.", "poss-adj-vowel-mon"],
      ["Les voisins ont vendu leurs maison.", "Les voisins ont vendu {a:leur} maison.", "poss-adj-leur"],
      ["Ce hôtel est très calme.", "{a:Cet} hôtel est très calme.", "dem-adj-forms"],
      ["Cet église est très ancienne.", "{a:Cette} église est très ancienne.", "dem-adj-forms"],
      ["Ta voiture est rouge, celle est bleue.", "Ta voiture est rouge, {c:celle-ci} est bleue.", "dem-pron-celui"],
      ["Votre jardin est plus grand que le notre.", "Votre jardin est plus grand que {c:le nôtre}.", "poss-pron-basic"],
      ["Tu parles de ton projet, et je parle de le mien.", "Tu parles de ton projet, et je parle {p:du} mien.", "poss-pron-contract"],
      ["J'ai mal à ma tête.", "J'ai mal {p:à la} tête.", "poss-body-def"],
    ],
  );
  assert.deepEqual(
    (ind.pitfalls ?? []).map((p) => [p.wrong, p.right, p.tag]),
    [
      ["Il va à la salle de sport chaque jours.", "Il va à la salle de sport {a:chaque} jour.", "indef-chaque-chacun"],
      ["Je n'ai pas aucune idée.", "Je {k:n'}ai {k:aucune} idée.", "indef-aucun-personne-rien"],
      ["C'est quelque chose de sérieuse.", "C'est quelque chose {p:de} sérieux.", "indef-quelquun-de-adj"],
      ["J'ai plusieurs d'amis à Paris.", "J'ai {a:plusieurs} amis à Paris.", "indef-quelques-plusieurs"],
      ["Tu as des autres questions ?", "Tu as {p:d'}autres questions ?", "indef-autre-dautres"],
      ["Ne t'en fais pas, tous va s'arranger.", "Ne t'en fais pas, {c:tout} va s'arranger.", "indef-tout-pron"],
    ],
  );

  // 6. Section 4 old-content regressions & multi-answer guards
  const d1rop = ton.drills.find((d) => d.id === "toniques:1rop7b6");
  assert.ok(d1rop && d1rop.k === "t" && d1rop.a.includes("soi") && d1rop.a.includes("lui"), "1rop7b6 accepts soi and lui");
  const d1rz = ton.drills.find((d) => d.id === "toniques:1rzsjxa");
  assert.ok(d1rz && d1rz.k === "c" && !d1rz.o.includes("lui"), "1rzsjxa must not offer lui as distractor");
  const d12p = ton.drills.find((d) => d.id === "toniques:12pkogj");
  assert.ok(d12p && d12p.k === "c" && !d12p.o.includes("nous"), "12pkogj must not offer nous as distractor");
  const d7n0 = ton.drills.find((d) => d.id === "toniques:7n0pxs");
  assert.ok(d7n0 && d7n0.k === "f" && d7n0.r.includes("C'est") && d7n0.r.includes("C'était"), "7n0pxs accepts C'est and C'était");
  const dgns = pd.drills.find((d) => d.id === "poss-dem:gnsu6f");
  assert.ok(dgns && dgns.k === "c" && !dgns.o.includes("notre"), "gnsu6f must not offer notre as distractor");
  const d1cb = pd.drills.find((d) => d.id === "poss-dem:1cb2rar");
  assert.ok(d1cb && d1cb.k === "c" && !d1cb.o.includes("ce jour"), "1cb2rar must not offer ce jour as distractor");
  const d16j = pd.drills.find((d) => d.id === "poss-dem:16j8emj");
  assert.ok(d16j && d16j.k === "c" && !d16j.o.includes("cette semaine"), "16j8emj must not offer cette semaine as distractor");
  const d1dv = pd.drills.find((d) => d.id === "poss-dem:1dv0q0k");
  assert.ok(d1dv && d1dv.k === "f" && d1dv.r.includes("Ça") && d1dv.r.includes("Cela"), "1dv0q0k accepts Ça and Cela");
  const d174 = ton.drills.find((d) => d.id === "toniques:174k2mn");
  assert.ok(d174 && d174.k === "f" && d174.r.includes("soi") && d174.r.includes("soi-même"), "174k2mn accepts soi and soi-même");
  const d1wh = ind.drills.find((d) => d.id === "indefinis:1whw3nv");
  assert.ok(d1wh && d1wh.k === "t" && d1wh.a.includes("chacun") && d1wh.a.includes("chacun d'eux") && d1wh.a.includes("chacun d'entre eux"), "1whw3nv accepts chacun and chacun d'(entre) eux");
  const d1xb = pd.drills.find((d) => d.id === "poss-dem:1xbrj16");
  assert.ok(d1xb && d1xb.k === "t" && d1xb.a.includes("cette année-là") && d1xb.a.includes("cette année"), "1xbrj16 accepts cette année-là and cette année");
  const d1ar = pd.drills.find((d) => d.id === "poss-dem:1arnout");
  assert.ok(d1ar && d1ar.k === "c" && !d1ar.o.includes("celles des"), "1arnout must not offer celles des as distractor");
  assert.equal(
    ind.drills.some((d) => d.s.includes("supérieur à deux ou trois")),
    false,
    "indefinis must not contain old numeric-threshold plusieurs answer",
  );
  assert.ok(
    ind.drills.some((d) => d.k === "c" && d.s.slice(...d.b) === "tous deux" && !d.o.includes("tous les deux")),
    "indefinis must drill tous deux without tous les deux as distractor",
  );

  // 7. Frozen & LT-baseline cleared for batch 5c
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  assert.equal(frozen.filter((x) => /^(toniques|poss-dem|indefinis):/.test(x.id)).length, 0, "5c frozen items must be cleared");
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as { entries: { point: string }[] };
  assert.equal(ltBase.entries.filter((x) => (BATCH_5C as readonly string[]).includes(x.point)).length, 0, "5c lt-baseline items must be cleared");

  // 8. Exact cross-link signatures across all 31 topics (29 from 5c plus 2 shared with 8b lieu)
  const expectedCross5c: Record<string, [string, ...string[]]> = {
    "celui-relative-antecedent": ["relatifs#rel-celui-antecedent", "poss-dem#dem-pron-celui"],
    "ce-sont-eux-elles-register": ["cest-ilest#ci-cest-det-noun", "toniques#ton-cest"],
    "certain-position-meaning": ["adj-place#adj-meaning-shift", "indefinis#indef-certains"],
    "cest-a-tonic-de-inf": ["toniques#ton-etre-a", "mise-en-relief#mr-prep-fronted"],
    "cest-qui-coordinated-subject": ["mise-en-relief#mr-cest-qui", "toniques#ton-cest-qui-coord"],
    "cest-tonic-pronoun": ["toniques#ton-cest", "cest-ilest#ci-cest-det-noun"],
    "chacun-possessive-agreement": ["poss-dem#poss-on-chacun", "indefinis#indef-chaque-chacun"],
    "chez-person-as-place": ["lieu#lieu-maison-chez", "toniques#ton-after-prep", "y-en#y-place-and-a-thing"],
    "comparative-que-tonic": ["toniques#ton-comparative", "comparatif#comp-adj-adv"],
    "de-person-tonic-vs-en": ["y-en#en-person-boundary", "toniques#ton-after-prep"],
    "aucun-indef-neg-det": ["indefinis#indef-aucun-personne-rien", "negation#neg-personne-aucun-pos"],
    "en-indefinite-pronouns-retain": ["y-en#en-quantity-adj-nuances", "indefinis#indef-quelques-plusieurs"],
    "entre-parmi-tonic": ["toniques#ton-after-prep", "lieu#lieu-entre-parmi"],
    "etre-a-possession": ["toniques#ton-etre-a", "poss-dem#poss-emphatic-a-moi"],
    "forbidden-double-pron-tonic-a": ["double-pronoms#dp-forbidden-combo", "toniques#ton-after-prep"],
    "generic-on-soi": ["toniques#ton-soi-generic", "indefinis#indef-on-readings", "passif-autres#pa-on-active"],
    "indef-de-adj-vs-personne-fem": ["indefinis#indef-quelquun-de-adj", "adj-agree#adj-regular"],
    "indefinite-on-readings": ["indefinis#indef-on-readings", "passif-autres#pa-on-active"],
    "indefinite-prep-quoi": ["relatifs-composes#rc-rien-quoi", "indefinis#indef-quelquun-de-adj"],
    "indefinite-relative-qui": ["relatifs#rel-qui-subject", "indefinis#indef-quelquun-de-adj"],
    "le-leur-double-pron-vs-possessive": ["poss-dem#poss-pron-basic", "double-pronoms#dp-before-3-and-3"],
    "literary-lon-euphonic": ["passif-autres#pa-literary-passive-variants", "indefinis#indef-literary-variants"],
    "meme-emphatic-tonic": ["toniques#ton-meme-emphatic", "indefinis#indef-meme-quelconque"],
    "meme-position-meaning": ["adj-place#adj-meaning-shift", "indefinis#indef-meme-quelconque"],
    "mon-amie-hidden-gender": ["poss-dem#poss-adj-vowel-mon", "art-gender#hidden-gender-l"],
    "ne-que-coord-tonic-blocker": ["pronoms-objet#obj-special-constructions", "toniques#ton-comparative"],
    "neg-combos-sans-elliptic": ["negation-nuances#nn-chain-position", "indefinis#indef-neg-position-combos"],
    "neutral-ce-vs-ca-subject": ["poss-dem#dem-neutral-ceci-cela-ca", "cest-ilest#ci-tense-neg-neutral"],
    "penser-a-tonic-person": ["pronoms-objet#obj-penser-a-tonic", "toniques#ton-penser-a", "verbes-prep#vp-coi-person-pronoun"],
    "personne-rien-subject-neg": ["negation#neg-subject-neg", "indefinis#indef-aucun-personne-rien"],
    "pronominal-body-part-article": ["pronominaux#pron-body-def", "articles-nuances#art-body-and-price", "poss-dem#poss-body-def"],
    "pronominal-prep-person-tonic": [
      "toniques#ton-after-prep",
      "pronominaux#pron-imperatif",
      "pronominaux#pron-prepositions-impersonal",
      "verbes-prep#vp-coi-person-pronoun",
    ],
    "pronoun-leur-vs-possessive-leurs": ["pronoms-objet#obj-coi-basic", "poss-dem#poss-adj-leur"],
    "quelque-approx-number": ["proportion#prop-approx-words", "indefinis#indef-literary-variants"],
    "rien-personne-compound-pos": ["negation#neg-personne-aucun-pos", "indefinis#indef-neg-position-combos"],
    "tonic-left-dislocation": ["mise-en-relief#mr-dislocation", "toniques#ton-emphasis-standalone"],
    "tout-adv-vs-tous-pron": ["indefinis#indef-tous-pronunciation", "adverbes#adv-tout-agree"],
    "tout-adverb-agreement": ["adverbes#adv-tout-agree", "adj-agree#adj-agree-edge-cases", "indefinis#indef-tout-adverb"],
    "tout-autre-vs-toute-autre": ["adverbes#adv-tout-agree", "indefinis#indef-tout-rare"],
  };
  assert.deepEqual(actualCross5c, expectedCross5c);

  // 9. Every newly added related edge is actually used by a cross topic
  const addedRelated5c: Record<string, readonly string[]> = {
    toniques: ["y-en", "double-pronoms", "pronominaux", "poss-dem", "indefinis", "passif-autres", "verbes-prep", "lieu"],
    lieu: ["toniques"],
    "poss-dem": ["pronoms-objet", "double-pronoms", "articles-nuances"],
    indefinis: ["toniques", "adverbes", "adj-place", "y-en", "relatifs", "relatifs-composes", "passif-autres"],
    "y-en": ["indefinis"],
    "double-pronoms": ["poss-dem"],
    pronominaux: ["toniques"],
    "articles-nuances": ["poss-dem"],
    relatifs: ["poss-dem", "indefinis"],
    "relatifs-composes": ["indefinis"],
    "adj-agree": ["indefinis"],
    "passif-autres": ["toniques"],
  };
  for (const [pid, extras] of Object.entries(addedRelated5c)) {
    const rel = pointById(pid).related ?? [];
    assert.ok(rel.length <= 12, `${pid}: related length ${rel.length} > 12`);
    for (const target of extras) {
      assert.ok(rel.includes(target), `${pid}: missing 5c related edge ${target}`);
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: unused 5c related edge ${target}`);
    }
  }
});

test("3c coverage batch (participe-present, infinitif, passe-simple): contracts, drills, tiers, cross, semantic regressions and skip migration", () => {
  const BATCH_3C = ["participe-present", "infinitif", "passe-simple"] as const;
  const pointById = (id: string) => {
    const p = data.points.find((x) => x.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const files = readCoverageDir("data/grammar/coverage");
  const allErrors = checkCoverage(data, files, [...COVERAGE_REQUIRED, ...BATCH_3C]);
  const missingBatch = BATCH_3C.filter((id) => !COVERAGE_REQUIRED.includes(id));

  // Diagnostic check: collect root-cause symptoms cleanly so pre-fix red run shows every gap
  const preCheckFailures: string[] = [];
  if (missingBatch.length) preCheckFailures.push(`COVERAGE_REQUIRED missing: ${missingBatch.join(", ")}`);
  if (allErrors.length) preCheckFailures.push(`checkCoverage errors (${allErrors.length}): ${allErrors.slice(0, 6).join(" | ")}`);
  for (const id of BATCH_3C) {
    const p = pointById(id);
    for (const r of p.rules) {
      const cnt = p.drills.filter((d) => d.g === r.id).length;
      if (cnt < 3) preCheckFailures.push(`${id}#${r.id} has only ${cnt} drills (<3)`);
    }
  }
  const psPt = pointById("passe-simple");
  if ((psPt.pitfalls ?? []).some((pf) => normCoverageText(pf.wrong) === "Il plut quand il arriva au village.")) {
    preCheckFailures.push("passe-simple pitfall still faults bare 'Il plut quand il arriva au village.' without exclusive context");
  }
  assert.deepEqual(preCheckFailures, [], "3c reproduction gaps:\n" + preCheckFailures.join("\n"));

  // 1. COVERAGE_REQUIRED & contract structure (6 kinds, strengths, per-item drills, non-detail must, recognize drill types)
  const byFile = new Map(files.map((f) => [f.file, f.data]));
  const ALL_KINDS = ["condition", "blocker", "exception", "register", "boundary", "error"] as const;
  for (const id of BATCH_3C) {
    const p = pointById(id);
    const raw = byFile.get(`data/grammar/coverage/${id}.json`) as {
      point: string;
      listers: { model: string; mode: string }[];
      candidates: { id: string; by: string; text: string }[];
      items: {
        id: string;
        kind: string;
        strength: string;
        rule: string;
        claim: string;
        cue: string;
        examples: string[];
        drills?: { s: string; b?: [number, number]; answer?: string }[];
        from: string[];
        cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
      }[];
      decisions: { id: string; topic: string; items: string[]; candidates: string[] }[];
    };
    assert.ok(raw, `missing coverage file for ${id}`);
    assert.deepEqual(raw.listers, [
      { model: "fable", mode: "draft-author" },
      { model: "astra", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ]);
    assert.ok(raw.decisions.length >= 2, `${id}: expected recorded decisions`);

    const kinds = new Set(raw.items.map((it) => it.kind));
    for (const k of ALL_KINDS) assert.ok(kinds.has(k), `${id}: missing kind ${k}`);
    const byStr = {
      must: raw.items.filter((i) => i.strength === "must").length,
      preferred: raw.items.filter((i) => i.strength === "preferred").length,
      recognize: raw.items.filter((i) => i.strength === "recognize").length,
    };
    assert.ok(byStr.must > raw.items.length / 2, `${id}: must ${byStr.must}/${raw.items.length} should be majority`);
    if (id === "passe-simple") {
      assert.ok(byStr.preferred >= 1, `${id}: preferred ${byStr.preferred} < 1`);
      const decs = (raw as { decisions?: { topic?: string; ruling?: string }[] }).decisions ?? [];
      assert.ok(
        decs.some((d) => /preferred/i.test(d.topic ?? "") || /preferred/i.test(d.ruling ?? "")),
        `${id}: preferred < 3 must be explained in decisions`,
      );
    } else {
      assert.ok(byStr.preferred >= 3, `${id}: preferred ${byStr.preferred} < 3`);
    }
    assert.ok(byStr.recognize >= 4, `${id}: recognize ${byStr.recognize} < 4`);

    for (const it of raw.items) {
      assert.ok(Array.isArray(it.drills) && it.drills.length >= 1, `${id}#${it.id}: every item must cite >= 1 drill`);
      const r = p.rules.find((x) => x.id === it.rule)!;
      assert.ok(r, `${id}#${it.id}: unknown rule ${it.rule}`);
      if (r.tier === "detail") {
        assert.notEqual(it.strength, "must", `${id}#${it.id}: detail rule cannot hold must`);
        assert.notEqual(it.kind, "error", `${id}#${it.id}: detail rule cannot hold error`);
      }
      if (it.strength === "must") {
        const hasDefault = it.drills.some((ref) => {
          const m = p.drills.find(
            (d) =>
              d.g === it.rule &&
              (d.k === "x" ? d.q : d.s) === ref.s &&
              (!ref.b || ("b" in d && JSON.stringify(d.b) === JSON.stringify(ref.b))) &&
              (!ref.answer || (d.k === "x" && d.s === ref.answer)),
          );
          return m && drillTier(p, m) !== "detail";
        });
        assert.ok(hasDefault, `${id}#${it.id}: must item needs a default-tier drill`);
      }
    }

    // Rule invariants: contiguous groups per tier, 2-8 unique examples, >= 3 drills, no ①-⑩, detail toggle changes count
    const seenEx = new Set<string>();
    const tierGroups = new Map<string, string[]>();
    for (const r of p.rules) {
      assert.ok(!/[①-⑩]/.test(r.text + r.h), `${id}#${r.id}: circled digits forbidden`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}#${r.id}: ex count ${r.ex.length} out of [2,8]`);
      for (const [fr] of r.ex) {
        const norm = normCoverageText(fr);
        assert.ok(!/[\p{Script=Han}↔（）]/u.test(fr), `${id}#${r.id}: Chinese or annotation in French example: ${fr}`);
        assert.ok(!seenEx.has(norm), `${id}#${r.id}: duplicate example in point: ${fr}`);
        seenEx.add(norm);
      }
      const list = tierGroups.get(r.tier ?? "") ?? [];
      list.push(r.group ?? "");
      tierGroups.set(r.tier ?? "", list);
    }
    for (const [tier, groups] of tierGroups) {
      const closed = new Set<string>();
      let prev = "";
      for (const g of groups) {
        if (g !== prev) {
          assert.ok(!closed.has(g), `${id} tier ${tier}: non-contiguous group "${g}"`);
          if (prev) closed.add(prev);
          prev = g;
        }
      }
    }
    const defaultCount = countMatchingDrills(p, {}, []);
    const fullCount = countMatchingDrills(p, {}, [], { includeDetail: true });
    assert.ok(fullCount > defaultCount, `${id}: includeDetail toggle must increase drill count (${defaultCount} vs ${fullCount})`);
  }

  // 2. New drills file volume (120-150 retained), fix ratio [1/3, 2/3], distractor clues (new & modified) & no personLeak
  const newDrillsRaw = JSON.parse(readFileSync("data/grammar/new-drills/coverage-3c.json", "utf8")) as {
    drills: Record<string, { k?: string; s?: string; q?: string; r?: string[] }[]>;
  };
  const modifiedChoiceIds = new Set<string>([
    "participe-present:y7mz6n",
    "infinitif:1avks1u",
    "infinitif:1nnzdsj",
    "infinitif:b8rbdg",
    "passe-simple:1hdhz6z",
  ]);
  const b2Enrich = JSON.parse(readFileSync("data/grammar/enrich/b2.json", "utf8")) as {
    points: Record<string, { drillPatches?: { match: string; e?: Record<string, string> }[] }>;
  };
  let retainedNew = 0;
  for (const id of BATCH_3C) {
    const p = pointById(id);
    const rows = newDrillsRaw.drills[id] ?? [];
    const fix = rows.filter((d) => d.k === "f");
    assert.ok(fix.length >= 3, `${id}: expected >= 3 new fix drills`);
    const okRatio = fix.filter((d) => d.r?.length === 0).length / fix.length;
    assert.ok(okRatio >= 1 / 3 && okRatio <= 2 / 3, `${id}: new fix r=[] ratio ${okRatio} outside [1/3, 2/3]`);
    const newSurfaces = new Set<string>();
    for (const row of rows) {
      const rawText = row.k === "x" ? row.q : row.s;
      assert.ok(typeof rawText === "string" && rawText.length > 0, `${id}: missing source text in coverage-3c.json`);
      const targetText = rawText.replace(/[\[\]{}]/g, "");
      if (p.drills.some((d) => (d.k === "x" ? d.q : d.s) === targetText)) {
        retainedNew++;
        newSurfaces.add(targetText);
      }
    }
    const patchedChoiceSurfaces = new Set(
      (b2Enrich.points[id]?.drillPatches ?? []).filter((patch) => patch.e).map((patch) => patch.match),
    );
    for (const d of p.drills) {
      if (d.k !== "c") continue;
      assert.ok(typeof d.id === "string" && d.id.length > 0, `${id}: published choice drill missing id (${d.s})`);
      const ans = d.s.slice(...d.b);
      const checkClue = newSurfaces.has(d.s) || modifiedChoiceIds.has(d.id) || patchedChoiceSurfaces.has(d.s);
      for (const opt of d.o) {
        if (opt === ans) continue;
        const why = d.e?.[opt]?.trim() ?? "";
        assert.ok(why.length > 0, `${id}: missing distractor reason on ${d.id} (${opt})`);
        if (checkClue) {
          assert.ok(hasVisibleClue(d, opt, why, clueKeywords), `${id}: missing visible clue on ${d.id} (${opt}): ${why}`);
        }
        if (!PERSON_IS_THE_POINT.has(id)) {
          assert.equal(personLeak(ans, opt), null, `${id}: person leak on ${d.id} (${ans} vs ${opt})`);
        }
      }
    }
  }
  assert.ok(retainedNew >= 120 && retainedNew <= 150, `3c retained new drills ${retainedNew} outside [120, 150]`);

  // 3. Exact bidirectional cross-topic signatures across all 3c topics
  const expectedCross3c: Record<string, [string, ...string[]]> = {
    "a-infinitive-passive": ["infinitif#inf-a-passive", "passif-autres#pa-literary-passive-variants"],
    "a-peine-passe-anterieur": ["passe-simple#ps-passe-anterieur", "registre-inversion#ri-literary-tense-a-peine"],
    "apres-inf-passe": ["infinitif#inf-passe", "anteriorite#ant-apres-inf-passe"],
    "conj-vs-prep-infinitive": ["infinitif#inf-conj-pairs", "but#but-diff-subject-subj", "but#but-same-subject-inf"],
    "faire-laisser-infinitive": ["causatif#caus-faire-basic", "infinitif#inf-faire-laisser"],
    "gerondif-vs-participe-present": ["gerondif#ger-vs-ppres", "participe-present#ppres-vs-gerondif"],
    "il-est-adj-de-vs-a": ["impersonnel#imp-il-est-adj-de", "infinitif#inf-a-passive"],
    "il-faut-inf-vs-que": ["infinitif#inf-il-faut", "impersonnel#imp-faut-vaut-suffit"],
    "imparfait-narratif": ["pc-imparfait#imp-narratif", "imparfait#imp-stylistic-uses", "passe-simple#ps-vs-imparfait"],
    "incise-inversion-passe-simple": ["registre-inversion#ri-incise-inversion", "passe-simple#ps-register-incise"],
    "inf-negation-clitics": ["infinitif#inf-negation", "double-pronoms#dp-compound-inf"],
    "interrogative-infinitive": ["interrogation#int-infinitive-q", "infinitif#inf-subject-notice"],
    "participe-compose": ["participe-present#ppres-comp-form", "gerondif#ger-compound-form"],
    "participiale-clause": ["participe-present#ppres-clause", "gerondif#ger-absolute-clause"],
    "passe-anterieur-literary": ["plus-que-parfait#pqp-vs-passe-ant", "anteriorite#ant-passe-anterieur-idioms", "passe-simple#ps-passe-anterieur"],
    "perception-inf-vs-ppres": ["infinitif#inf-perception-motion", "participe-present#ppres-subject-percep"],
    "perception-infinitive-syntax": ["causatif#caus-laisser-percep-order", "infinitif#inf-perception-motion"],
    "ppres-spell-pairs": ["participe-present#ppres-spell-pairs", "gerondif#ger-vs-ppres"],
    "literary-ne-without-pas": ["negation-nuances#nn-ne-alone", "participe-present#ppres-neg-pronouns"],
    "ppres-vs-adj": ["participe-present#ppres-vs-adj", "gerondif#ger-vs-ppres"],
    "pronominal-infinitive": ["pronominaux#pron-infinitive-match", "infinitif#inf-pronominal"],
    "recit-passe-simple": ["passe-simple#ps-vs-imparfait", "pc-imparfait#recit-passe-simple"],
    "relative-infinitive": ["infinitif#inf-relative", "relatifs#rel-ou-place", "relatifs-composes#rc-rien-quoi"],
    "same-subject-inf-passe": ["infinitif#inf-passe", "subj-passe#sp-same-subject-inf"],
    "same-subject-infinitive": ["subjonctif#subj-same-subject", "infinitif#inf-same-subject", "subj-indicatif#mood-same-subject"],
    "state-verb-bounded-shift": ["pc-imparfait#state-verb-shift", "passe-simple#ps-vs-imparfait"],
    "venir-vs-venir-de-infinitive": ["modaux#periphrases-syntax", "infinitif#inf-perception-motion"],
    "verb-prep-object-control": ["verbes-prep#vp-verb-de-inf", "infinitif#inf-object-control"],
  };
  const actualCross3c: Record<string, [string, ...string[]]> = {};
  for (const id of BATCH_3C) {
    const c = byFile.get(`data/grammar/coverage/${id}.json`) as {
      items: { cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] } }[];
    };
    for (const item of c.items) {
      if (!item.cross) continue;
      const sig: [string, ...string[]] = [
        `${item.cross.owner.point}#${item.cross.owner.rule}`,
        ...item.cross.peers.map((ep) => `${ep.point}#${ep.rule}`).sort(),
      ];
      if (actualCross3c[item.cross.topic]) {
        assert.deepEqual(actualCross3c[item.cross.topic], sig, `inconsistent 3c cross ${item.cross.topic}`);
      } else {
        actualCross3c[item.cross.topic] = sig;
      }
    }
  }
  assert.deepEqual(actualCross3c, expectedCross3c);

  // 4. Semantic regressions with independent positive/negative cases (never self-proofing)
  const ppresPt = pointById("participe-present");
  const infPt = pointById("infinitif");

  // 4a. No absolute wording (永不/永远/绝不/一律) across all 3 points' explanations, pitfalls, and drills
  const ABS_RE = /永不|永远|绝不|一律/;
  for (const p of [ppresPt, infPt, psPt]) {
    assert.doesNotMatch(p.intro + p.motto + (p.decide ?? []).join(" "), ABS_RE, `${p.id}: absolute wording in header`);
    for (const r of p.rules) assert.doesNotMatch(r.text + r.h + (r.formula ?? []).join(" "), ABS_RE, `${p.id}#${r.id}: absolute wording`);
    for (const pf of p.pitfalls ?? []) assert.doesNotMatch(pf.why, ABS_RE, `${p.id} pitfall: absolute wording`);
    for (const d of p.drills) {
      const extra = d.k === "c" ? Object.values(d.e ?? {}).join(" ") : "";
      assert.doesNotMatch(d.y + " " + d.h + " " + extra, ABS_RE, `${p.id} ${d.id}: absolute wording`);
    }
  }

  // 4b. Flagged old drills no longer penalize legal forms
  const y7 = ppresPt.drills.find((d) => d.id === "participe-present:y7mz6n");
  assert.ok(y7 && y7.k === "c" && !y7.o.includes("donnant"), "y7mz6n must not use bare 'donnant' as distractor");
  for (const [did, forbidden] of [
    ["infinitif:1avks1u", "avant que tu envoies"],
    ["infinitif:1nnzdsj", "de peur que je rate"],
    ["infinitif:b8rbdg", "que nous soyons informés"],
  ] as const) {
    const d = infPt.drills.find((x) => x.id === did);
    assert.ok(d && d.k === "c" && !d.o.includes(forbidden), `${did} must not penalize legal '${forbidden}'`);
  }

  // 4c. Independent positive & negative behavioral checks on all 6 targeted oversimplifications
  // (1) Bounded passé simple duration / state shift & unambiguous background fix
  const psBounded = psPt.drills.find((d) => d.g === "ps-vs-imparfait" && d.k === "f" && /pendant deux heures|dura quatre ans/i.test(d.s));
  assert.ok(psBounded && psBounded.k === "f", "ps-vs-imparfait needs a bounded-duration passé simple positive fix drill");
  assert.equal(gradeWritten(psBounded, "plut").result, "right");
  assert.equal(gradeWritten(psBounded, "pleuvait").result, "wrong");

  // (2) après exceptions (après boire / après manger) & avant de + past infinitive legal
  const infPasseRule = infPt.rules.find((r) => r.id === "inf-passe")!;
  assert.match(infPasseRule.text, /après boire|après manger/);
  assert.match(infPasseRule.text, /avant de/);
  const apresExcDrill = infPt.drills.find((d) => d.g === "inf-passe" && d.k === "f" && /après manger/i.test(d.s));
  assert.ok(apresExcDrill && apresExcDrill.k === "f", "inf-passe needs an 'après manger' fixed-exception positive fix drill");
  assert.equal(gradeWritten(apresExcDrill, "après manger").result, "right");
  assert.equal(gradeWritten(apresExcDrill, "après mangé").result, "wrong");
  const avantPastDrill = infPt.drills.find((d) => d.g === "inf-passe" && d.k === "f" && /avant d'avoir/i.test(d.s));
  assert.ok(avantPastDrill && avantPastDrill.k === "f", "inf-passe needs an 'avant de + past infinitive' positive fix drill");
  assert.equal(gradeWritten(avantPastDrill, "avant d'avoir fini").result, "right");
  assert.equal(gradeWritten(avantPastDrill, "avant finissant").result, "wrong");

  // (3) il faut context-determined agent & il me faut + infinitif
  const ilFautRule = infPt.rules.find((r) => r.id === "inf-il-faut")!;
  assert.match(ilFautRule.text, /语境/);
  assert.match(ilFautRule.text, /il me faut/i);
  const ilFautCtxDrill = infPt.drills.find((d) => d.g === "inf-il-faut" && d.k === "f" && /Notre train quitte le quai/.test(d.s));
  assert.ok(ilFautCtxDrill && ilFautCtxDrill.k === "f", "inf-il-faut needs a contextual-agent infinitive positive fix drill");
  assert.equal(gradeWritten(ilFautCtxDrill, "presser").result, "right");
  assert.equal(gradeWritten(ilFautCtxDrill, "de presser").result, "wrong");

  // (4) participe-present solidified exceptions (ci-joint / ayants droit / soi-disant) + independent past participle active completion
  const prepsRule = ppresPt.rules.find((r) => r.id === "ppres-preps-nouns")!;
  assert.match(prepsRule.text, /ayants droit/);
  assert.match(prepsRule.text, /soi-disant/);
  const ciJointPostDrill = ppresPt.drills.find((d) => d.g === "ppres-preps-nouns" && d.k === "f" && /la facture ci-jointe/.test(d.s));
  assert.ok(ciJointPostDrill && ciJointPostDrill.k === "f", "ppres-preps-nouns needs postposed agreeing ci-jointe drill");
  assert.equal(gradeWritten(ciJointPostDrill, "ci-jointe").result, "right");
  assert.equal(gradeWritten(ciJointPostDrill, "ci-joints").result, "wrong");
  const ciJointPreDrill = ppresPt.drills.find((d) => d.g === "ppres-preps-nouns" && d.k === "f" && /pièces justificatives concernant/.test(d.s));
  assert.ok(ciJointPreDrill && ciJointPreDrill.k === "f", "ppres-preps-nouns needs invariant preposition concernant drill");
  assert.equal(gradeWritten(ciJointPreDrill, "concernant").result, "right");
  assert.equal(gradeWritten(ciJointPreDrill, "concernantes").result, "wrong");
  const clauseRule = ppresPt.rules.find((r) => r.id === "ppres-clause")!;
  assert.match(clauseRule.text, /主动完成/);
  const activeParticipleDrill = ppresPt.drills.find((d) => d.g === "ppres-clause" && d.k === "f" && /Une fois les spectateurs/.test(d.s));
  assert.ok(activeParticipleDrill && activeParticipleDrill.k === "f");
  assert.equal(gradeWritten(activeParticipleDrill, "sortis").result, "right");
  assert.equal(gradeWritten(activeParticipleDrill, "sorti").result, "wrong");

  // (5) Same-subject wording matches 3b standard + behavioral positive/negative checks
  const sameSubjRule = infPt.rules.find((r) => r.id === "inf-same-subject")!;
  assert.match(sameSubjRule.text, /常规同主语/);
  const sameSubjFixDrill = infPt.drills.find((d) => d.id === "infinitif:cf90qi");
  assert.ok(sameSubjFixDrill && sameSubjFixDrill.k === "f", "inf-same-subject needs migrated cf90qi fix drill");
  assert.equal(gradeWritten(sameSubjFixDrill, "de ne pas pouvoir").result, "right");
  assert.equal(gradeWritten(sameSubjFixDrill, "ne pas pouvoir").result, "wrong");
  const diffSubjDrill = infPt.drills.find((d) => d.g === "inf-same-subject" && d.k === "f" && /Nous sommes ravis que votre projet/.test(d.s));
  assert.ok(diffSubjDrill && diffSubjDrill.k === "f", "inf-same-subject needs different-subject positive fix drill");
  assert.equal(gradeWritten(diffSubjDrill, "ait").result, "right");
  assert.equal(gradeWritten(diffSubjDrill, "avoir").result, "wrong");

  // 5. Real old skip-record migration for every 3c drill-changes entry
  const changes = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as ({ from: string; to: string } | { from: string; retired: string })[];
  const migrated3c = changes.filter(
    (c): c is { from: string; to: string } =>
      "to" in c && BATCH_3C.some((pid) => c.from.startsWith(pid + ":")),
  );
  assert.ok(migrated3c.length >= 5, `expected >= 5 migrated 3c drills in drill-changes.json, got ${migrated3c.length}`);
  for (const { from, to } of migrated3c) {
    const pid = from.split(":")[0];
    const p = pointById(pid);
    const total = countMatchingDrills(p, {}, [], { includeDetail: true });
    const afterSkip = countMatchingDrills(p, { gramSkip: [from] }, [], { includeDetail: true });
    assert.equal(afterSkip, total - 1, `old skip ${from} must skip migrated ${to}`);
    const picked = pickDrills(p, { gramSkip: [from], cards: {} }, total, 1, [], { includeDetail: true });
    assert.ok(!picked.some((d) => drillId(pid, d) === to), `pickDrills must exclude ${to} when ${from} is skipped`);
  }

  // 6. Rework round-1 behavioral grading & order regressions (R8-R13, R15-R17; independent hardcoded inputs)
  const reworkGaps: string[] = [];
  const expectWritten = (pt: GrammarPoint, idOrPred: string | ((d: GrammarPoint["drills"][number]) => boolean), label: string, right: string[], wrong: string[]) => {
    const d = typeof idOrPred === "string" ? pt.drills.find((x) => x.id === idOrPred) : pt.drills.find(idOrPred);
    if (!d || (d.k !== "t" && d.k !== "f" && d.k !== "x")) {
      reworkGaps.push(`${label}: missing written drill`);
      return;
    }
    for (const inp of right) {
      const got = gradeWritten(d, inp).result;
      if (got !== "right") reworkGaps.push(`${label}: expected right for "${inp}", got ${got}`);
    }
    for (const inp of wrong) {
      const got = gradeWritten(d, inp).result;
      if (got !== "wrong") reworkGaps.push(`${label}: expected wrong for "${inp}", got ${got}`);
    }
  };
  const expectOrder = (pt: GrammarPoint, id: string, label: string, right: string[][], wrong: string[][]) => {
    const d = pt.drills.find((x) => x.id === id);
    if (!d || d.k !== "o") {
      reworkGaps.push(`${label}: missing order drill`);
      return;
    }
    for (const seq of right) {
      if (!orderRight(d, seq)) reworkGaps.push(`${label}: expected orderRight=true for "${seq.join(" ")}"`);
    }
    for (const seq of wrong) {
      if (orderRight(d, seq)) reworkGaps.push(`${label}: expected orderRight=false for "${seq.join(" ")}"`);
    }
  };

  // R8: narrowed hints on transform drills specify connector/verb scope & fixed word order
  const checkHintScope = (pt: GrammarPoint, id: string, label: string, patterns: RegExp[], excludedByHint: string[]) => {
    const d = pt.drills.find((x) => x.id === id);
    if (!d || (d.k !== "t" && d.k !== "f" && d.k !== "x")) {
      reworkGaps.push(`${label}: missing written drill`);
      return;
    }
    for (const pat of patterns) {
      if (!pat.test(d.h)) reworkGaps.push(`${label}: hint missing scope ${pat} (got: "${d.h}")`);
    }
    for (const inp of excludedByHint) {
      const got = gradeWritten(d, inp).result;
      if (got !== "wrong") reworkGaps.push(`${label}: hint-excluded input unexpectedly graded ${got}: "${inp}"`);
    }
  };

  expectWritten(
    infPt,
    "infinitif:1fo9m13",
    "R8 1fo9m13",
    [
      "J'ai laissé un double des clés à ma voisine pour qu'elle puisse arroser les plantes.",
      "J'ai laissé un double des clés à ma voisine afin qu'elle puisse arroser les plantes.",
    ],
    ["J'ai laissé un double des clés à ma voisine pour qu'elle peut arroser les plantes."],
  );
  checkHintScope(
    infPt,
    "infinitif:1fo9m13",
    "R8 1fo9m13 hint",
    [/含\s*pour/, /afin/, /不定式还是从句/, /其余词序不变/],
    [
      // Excluded by narrowed hint restricting purpose connectors to pour/afin
      "J'ai laissé un double des clés à ma voisine de façon à ce qu'elle puisse arroser les plantes.",
      "J'ai laissé un double des clés à ma voisine de sorte qu'elle puisse arroser les plantes.",
      "J'ai laissé un double des clés à ma voisine de façon qu'elle puisse arroser les plantes.",
    ],
  );
  expectWritten(
    infPt,
    "infinitif:pcb6n9",
    "R8 pcb6n9",
    [
      "J'ai fermé la fenêtre pour ne pas entendre le bruit de la rue.",
      "J'ai fermé la fenêtre afin de ne pas entendre le bruit de la rue.",
    ],
    ["J'ai fermé la fenêtre pour ne entendre pas le bruit de la rue."],
  );
  checkHintScope(
    infPt,
    "infinitif:pcb6n9",
    "R8 pcb6n9 hint",
    [/含\s*pour/, /afin/, /不定式还是从句/, /其余词序不变/],
    [
      // Excluded by narrowed hint restricting purpose connectors to pour/afin
      "J'ai fermé la fenêtre de façon à ne pas entendre le bruit de la rue.",
      "J'ai fermé la fenêtre de manière à ne pas entendre le bruit de la rue.",
      "J'ai fermé la fenêtre dans le but de ne pas entendre le bruit de la rue.",
    ],
  );
  expectWritten(
    infPt,
    "infinitif:1loclfi",
    "R8 1loclfi",
    ["Après avoir vérifié les chiffres, Hélène a transmis le bilan au comptable."],
    ["Après vérifier les chiffres, Hélène a transmis le bilan au comptable."],
  );
  checkHintScope(
    infPt,
    "infinitif:1loclfi",
    "R8 1loclfi hint",
    [/保留动词\s*vérifier/, /不改成名词/, /不用\s*que\s*从句/, /其余词序不变/],
    [
      // Excluded by narrowed hint requiring verb vérifier (no nominalization)
      "Après la vérification des chiffres, Hélène a transmis le bilan au comptable.",
      "Après vérification des chiffres, Hélène a transmis le bilan au comptable.",
    ],
  );

  // R9: cf90qi accepts literary omitted pas (de ne pouvoir)
  expectWritten(infPt, "infinitif:cf90qi", "R9 cf90qi", ["de ne pas pouvoir", "de ne pouvoir"], ["ne pas pouvoir"]);

  // R10: 12aipv5 fixes afin + infinitive réussir in hint, excluding other purpose prepositions
  expectWritten(infPt, "infinitif:12aipv5", "R10 12aipv5", ["afin de réussir"], ["afin réussir"]);
  checkHintScope(
    infPt,
    "infinitif:12aipv5",
    "R10 12aipv5 hint",
    [/保留\s*afin/, /不定式\s*réussir/],
    [
      // Excluded by narrowed hint fixing afin + infinitive réussir
      "en vue de réussir",
      "dans le but de réussir",
      "pour réussir",
    ],
  );

  // R11: job-ad fix drills accept qui + conjugated verb
  expectWritten(ppresPt, "participe-present:1qqlfug", "R11 1qqlfug", ["maîtrisant", "qui maîtrisent"], ["maîtrisantes"]);
  expectWritten(ppresPt, "participe-present:pndy8h", "R11 pndy8h", ["possédant", "qui possèdent"], ["possédantes"]);

  // R12: concrete-noun relative infinitive accepts lequel alongside quoi
  expectWritten(infPt, "infinitif:2wkrft", "R12 2wkrft", ["lequel", "quoi"], ["qui"]);

  // R13: qmxvo8 accepts past infinitive forms and does not leak ordered answer in hint
  expectWritten(
    infPt,
    "infinitif:qmxvo8",
    "R13 qmxvo8",
    ["rien dire", "rien avoir dit", "avoir rien dit"],
    ["ne rien dire", "dire rien"],
  );
  const qmx = infPt.drills.find((x) => x.id === "infinitif:qmxvo8");
  if (qmx && /rien\s*\+\s*dire/i.test(qmx.h)) reworkGaps.push(`R13 qmxvo8 hint leaks answer: ${qmx.h}`);

  // R15: preposed COD postées drill has visible past anchor + accurate levée translation, rejecting present les poster
  const leveeDrill = infPt.drills.find((x) => x.g === "inf-preposed-cod" && x.k === "t" && /avant la levée/.test(x.s));
  if (!leveeDrill || leveeDrill.k !== "t") {
    reworkGaps.push("R15 levee drill missing");
  } else {
    if (!/déjà|ce matin|hier/i.test(leveeDrill.s)) reworkGaps.push(`R15 missing visible completed anchor: ${leveeDrill.s}`);
    if (/在收信前/.test(leveeDrill.z)) reworkGaps.push(`R15 z still mistranslates levée: ${leveeDrill.z}`);
    if (gradeWritten(leveeDrill, "les avoir postées").result !== "right") reworkGaps.push("R15 expected right for les avoir postées");
    if (gradeWritten(leveeDrill, "les poster").result !== "wrong") reworkGaps.push("R15 expected wrong for les poster");
  }

  // R16: negative infinitive typing drills fix ne … pas in hint while still accepting ne plus / ne jamais
  expectWritten(
    infPt,
    "infinitif:1o4bs84",
    "R16 1o4bs84",
    ["ne pas la leur transmettre", "ne plus la leur transmettre", "ne jamais la leur transmettre"],
    ["ne pas leur la transmettre", "ne la leur pas transmettre"],
  );
  checkHintScope(
    infPt,
    "infinitif:1o4bs84",
    "R16 1o4bs84 hint",
    [/用\s*ne\s*…\s*pas\s*否定/],
    [
      // Excluded by narrowed hint requiring ne … pas negation
      "ne plus jamais la leur transmettre",
    ],
  );
  expectWritten(
    infPt,
    "infinitif:13c4j22",
    "R16 13c4j22",
    ["ne pas vous inquiéter", "ne plus vous inquiéter"],
    ["ne pas se inquiéter", "ne vous pas inquiéter"],
  );
  checkHintScope(
    infPt,
    "infinitif:13c4j22",
    "R16 13c4j22 hint",
    [/用\s*ne\s*…\s*pas\s*否定/],
    ["ne plus jamais vous inquiéter"],
  );

  // R37: infinitif transform drills with time adverbials restrict word order in hint
  expectWritten(
    infPt,
    "infinitif:1wggbmo",
    "R37 1wggbmo",
    ["Pauline est ravie que son frère aille mieux aujourd'hui."],
    ["Pauline est ravie que son frère va mieux aujourd'hui."],
  );
  checkHintScope(
    infPt,
    "infinitif:1wggbmo",
    "R37 1wggbmo hint",
    [/其余词序不变/],
    ["Pauline est ravie qu'aujourd'hui son frère aille mieux."],
  );
  expectWritten(
    infPt,
    "infinitif:1f7dcb5",
    "R37 1f7dcb5",
    ["Je préfère ne pas lui envoyer ce message tout de suite."],
    ["Je préfère ne lui envoyer pas ce message tout de suite."],
  );
  checkHintScope(
    infPt,
    "infinitif:1f7dcb5",
    "R37 1f7dcb5 hint",
    [/其余词序不变/],
    ["Je préfère ne pas lui envoyer tout de suite ce message."],
  );
  expectWritten(
    infPt,
    "infinitif:1qo4jid",
    "R37 1qo4jid",
    ["Je suis ravi de collaborer avec votre équipe cette année."],
    ["Je suis ravi collaborer avec votre équipe cette année."],
  );
  checkHintScope(
    infPt,
    "infinitif:1qo4jid",
    "R37 1qo4jid hint",
    [/其余词序不变/],
    ["Je suis ravi de collaborer cette année avec votre équipe."],
  );
  checkHintScope(infPt, "infinitif:1amly3l", "R37 1amly3l hint", [/其余词序不变/], [
    "J'espère décrocher la semaine prochaine un entretien.",
  ]);
  checkHintScope(infPt, "infinitif:8hmdwq", "R37 8hmdwq hint", [/其余词序不变/], [
    "Il faut que vous renouveliez avant le quinze mai cette autorisation.",
  ]);

  // R36: ppres-neg-pronoun-order-error must not say pas / personne both flank auxiliary in compound participle
  const ppresCov = byFile.get("data/grammar/coverage/participe-present.json") as {
    items: { id: string; claim: string }[];
  };
  const negItem = ppresCov.items.find((x) => x.id === "ppres-neg-pronoun-order-error")!;
  if (/pas\s*\/\s*personne[^。]*夹在分词或助动词两侧/.test(negItem.claim)) {
    reworkGaps.push(`R36 ppres-neg-pronoun-order-error still puts personne around auxiliary: ${negItem.claim}`);
  }
  const ppresNegRule = ppresPt.rules.find((r) => r.id === "ppres-neg-pronouns")!;
  if (!/personne.*过去分词后/.test((ppresNegRule.formula ?? []).join(" "))) {
    reworkGaps.push("R36 ppres-neg-pronouns formula must note personne follows past participle in compound participle");
  }

  // R26: explicit-agent clitic-placement drill in inf-percep-agent-patient & missing examples across 3c points
  const infCov = byFile.get("data/grammar/coverage/infinitif.json") as {
    items: { id: string; drills?: { s: string }[] }[];
  };
  const percepItem = infCov.items.find((x) => x.id === "inf-percep-agent-patient")!;
  const hasExplicitAgentCliticDrill = (percepItem.drills ?? []).some((dr) =>
    infPt.drills.some(
      (d) =>
        d.k === "c" &&
        d.g === "inf-perception-motion" &&
        d.s === dr.s &&
        /le directeur la signer/i.test(d.s) &&
        d.o.some((o) => /l'ai vu le directeur signer/i.test(o)),
    ),
  );
  if (!hasExplicitAgentCliticDrill) {
    reworkGaps.push("R26.5 inf-percep-agent-patient missing drill with explicit agent judging infinitive clitic placement");
  }
  const infExText = infPt.rules.flatMap((r) => r.ex.map(([fr]) => normCoverageText(fr))).join("\n");
  for (const [label, pat] of [
    ["R26.2 croire example", /\bcroit\b/i],
    ["R26.3 quoique example", /\bquoiqu/i],
    ["R26.4 interdire example", /\binterdit\b/i],
    ["R26.7 triste example", /\btriste\b/i],
    ["R26.7 déçu example", /\bdéçus?\b/i],
  ] as const) {
    if (!pat.test(infExText)) reworkGaps.push(`R26 infinitif missing ${label}`);
  }
  const psExText = psPt.rules.flatMap((r) => r.ex.map(([fr]) => normCoverageText(fr))).join("\n");
  for (const [label, pat] of [
    ["R26.7 mettre example", /\bmit\b|\bmirent\b/i],
    ["R26.7 recevoir example", /\breçut\b|\breçurent\b/i],
    ["R26.7 descendre example", /\bdescendit\b|\bdescendirent\b/i],
    ["R26.7 tenir example", /\btint\b|\btinrent\b/i],
    ["R26.7 partir example", /\bpartit\b|\bpartirent\b/i],
    ["R26.7 lire example", /\blut\b|\blurent\b/i],
  ] as const) {
    if (!pat.test(psExText)) reworkGaps.push(`R26 passe-simple missing ${label}`);
  }

  // R17: order drills accept alternate natural/literary word orders while rejecting invalid orders
  expectOrder(
    infPt,
    "infinitif:1yyr9ax",
    "R17 1yyr9ax",
    [
      ["il", "faut", "partir", "tout", "de", "suite"],
      ["il", "faut", "tout", "de", "suite", "partir"],
    ],
    [["il", "faut", "de", "tout", "suite", "partir"]],
  );
  expectOrder(
    infPt,
    "infinitif:1mr4azk",
    "R17 1mr4azk",
    [
      ["après", "avoir", "mangé", ",", "il", "est", "sorti"],
      ["il", "est", "sorti", ",", "après", "avoir", "mangé"],
    ],
    [["après", "mangé", "avoir", ",", "il", "est", "sorti"]],
  );
  expectOrder(
    infPt,
    "infinitif:1mi8ah0",
    "R17 1mi8ah0",
    [
      ["je", "regrette", "de", "ne", "pas", "lui", "avoir", "répondu"],
      ["je", "regrette", "de", "ne", "lui", "avoir", "pas", "répondu"],
    ],
    [["je", "regrette", "de", "ne", "pas", "avoir", "lui", "répondu"]],
  );

  // R41: ps-u-type example showing voulut / put / sut uses sut for a bounded learning event (得知), not ongoing state
  const psUTypeRule = psPt.rules.find((r) => r.id === "ps-u-type")!;
  const psUExamples = psUTypeRule.ex.map(([fr, zh]) => ({ fr: normCoverageText(fr), zh }));
  if (psUExamples.some((e) => /ne sut pas le nom/i.test(e.fr) || /不知道/.test(e.zh))) {
    reworkGaps.push("R41 ps-u-type still contains ongoing-state 'ne sut pas' example");
  }
  if (!psUExamples.some((e) => /\bsut\b/.test(e.fr) && /\bvoulut\b/.test(e.fr) && /\bput\b/.test(e.fr) && /得知/.test(e.zh))) {
    reworkGaps.push("R41 ps-u-type must show voulut / put / sut with bounded '得知' sense");
  }

  // R42: infinitif:8hmdwq directly graded with gradeWritten accepts both numeral date (15 mai) and spelled-out date (quinze mai)
  const inf8hmdwq = infPt.drills.find((x) => x.id === "infinitif:8hmdwq");
  assert.ok(inf8hmdwq && inf8hmdwq.k === "x", "R42 infinitif:8hmdwq missing transform drill");
  assert.equal(gradeWritten(inf8hmdwq, "Il faut que vous renouveliez cette autorisation avant le 15 mai.").result, "right");
  assert.equal(gradeWritten(inf8hmdwq, "Il faut que vous ayez renouvelé cette autorisation avant le 15 mai.").result, "right");
  assert.equal(gradeWritten(inf8hmdwq, "Il faut que vous renouveliez cette autorisation avant le quinze mai.").result, "right");
  assert.equal(gradeWritten(inf8hmdwq, "Il faut que vous ayez renouvelé cette autorisation avant le quinze mai.").result, "right");
  assert.equal(gradeWritten(inf8hmdwq, "Il faut que vous renouvelez cette autorisation avant le 15 mai.").result, "wrong");
  assert.equal(gradeWritten(inf8hmdwq, "Il faut que vous renouvelliez cette autorisation avant le 15 mai.").result, "wrong");
  assert.match(inf8hmdwq.y, /15 mai/, "R42 infinitif:8hmdwq explanation should note 15 mai is accepted");

  assert.deepEqual(reworkGaps, [], "3c rework R8-R42 regressions:\n" + reworkGaps.join("\n"));
});

// R26: every form a 3c claim names must be shown by that item's own examples and practised by its own drills.
// The fixture lists one row per form; a claim word without a row fails, so new wording cannot skip the check.
test("3c coverage claims: each named form is backed by the item's own example and drill", () => {
  type Row = { form: string; example: string; drill: string; shows: string };
  type Item = { id: string; claim: string; examples: string[]; drills?: { s: string }[] };
  const table = JSON.parse(
    readFileSync("scripts/grammar/fixtures/coverage-3c-claims.json", "utf8"),
  ) as Record<string, Record<string, Row[]>>;
  const words = (s: string): string[] => normCoverageText(s).toLowerCase().match(/\p{Script=Latin}+/gu) ?? [];
  const gaps: string[] = [];
  for (const id of ["participe-present", "infinitif", "passe-simple"]) {
    const point = data.points.find((p) => p.id === id);
    assert.ok(point, `missing point ${id}`);
    const items = (
      JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as { items: Item[] }
    ).items;
    assert.deepEqual(Object.keys(table[id]).sort(), items.map((i) => i.id).sort(), `${id}: one entry per item`);
    for (const item of items) {
      const rows = table[id][item.id];
      const listed = new Set(rows.flatMap((r) => words(r.form)));
      const unlisted = [...new Set(words(item.claim))].filter((w) => !listed.has(w));
      if (unlisted.length) gaps.push(`${item.id}: claim names ${unlisted.join(", ")} without evidence`);
      if (!rows.length) gaps.push(`${item.id}: no evidence rows`);
      for (const row of rows) {
        if (!item.examples.some((e) => normCoverageText(e).includes(normCoverageText(row.example))))
          gaps.push(`${item.id} [${row.form}]: no example with "${row.example}"`);
        const drill = point.drills.find((d) => d.id === row.drill);
        const cited = drill && (item.drills ?? []).some((d) => d.s === (drill.k === "x" ? drill.q : drill.s));
        if (!drill || !cited) {
          gaps.push(`${item.id} [${row.form}]: drill ${row.drill} is not cited`);
          continue;
        }
        const shown = [
          drill.s,
          ...("q" in drill ? [drill.q] : []),
          ...("o" in drill ? drill.o : []),
          ...("r" in drill ? drill.r : []),
          ...("a" in drill ? drill.a : []),
        ];
        if (!shown.some((t) => normCoverageText(t).includes(normCoverageText(row.shows))))
          gaps.push(`${item.id} [${row.form}]: drill ${row.drill} does not show "${row.shows}"`);
        // A row headed by one exact form (« fit（faire）+ 宾语 ») needs that form in its example too, not a sibling such as « firent ».
        const head = normCoverageText(row.form).match(/^(\p{Script=Latin}+)\s*[（+]/u)?.[1].toLowerCase();
        if (head && words(row.shows).includes(head) && !words(row.example).includes(head))
          gaps.push(`${item.id} [${row.form}]: example "${row.example}" shows another form than "${head}"`);
      }
    }
  }
  assert.deepEqual(gaps, [], "3c claim forms without example or drill:\n" + gaps.join("\n"));
});

test("clause-9c coverage batch (comparatif, comparaison-nuances): contracts, locked pools, cross-links, legal-variant guards, sprint sync, and drill ledger", () => {
  const BATCH_9C = ["comparatif", "comparaison-nuances"] as const;
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是|严禁)/u;
  const pointById = (id: string) => {
    const p = data.points.find((pt) => pt.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const assertPaired = (text: string, open: string, close: string, label: string) => {
    let depth = 0;
    for (const ch of text) {
      if (ch === open) depth++;
      else if (ch === close) depth--;
      assert.ok(depth >= 0, `${label}: unmatched ${close} in ${text}`);
    }
    assert.equal(depth, 0, `${label}: unclosed ${open} in ${text}`);
  };
  const idSeq = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  // 1. Both points are required and pass full coverage contract validation.
  assert.ok(COVERAGE_REQUIRED.includes("comparatif"), "comparatif must be in COVERAGE_REQUIRED");
  assert.ok(COVERAGE_REQUIRED.includes("comparaison-nuances"), "comparaison-nuances must be in COVERAGE_REQUIRED");
  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  // 2. Hardcoded three-party candidate nomination pools from Section 8.
  const expectedCandidates9c: Record<(typeof BATCH_9C)[number], readonly string[]> = {
    comparatif: [...idSeq("F-C", 18), ...idSeq("A-C", 16), ...idSeq("O-C", 30)],
    "comparaison-nuances": [...idSeq("F-N", 17), ...idSeq("A-N", 15), ...idSeq("O-N", 34)],
  };

  type CrossDef = {
    topic: string;
    owner: { point: string; rule: string };
    peers: { point: string; rule: string }[];
  };
  type Contract9c = {
    candidates: { id: string; by: string; text: string }[];
    items: {
      id: string;
      kind: string;
      rule: string;
      strength: string;
      examples: string[];
      drills?: unknown[];
      from: string[];
      cross?: CrossDef;
    }[];
    decisions: { id: string }[];
  };

  const actualCross9c: Record<string, [string, ...string[]]> = {};
  const allCrossEndpoints = new Set<string>();

  const newDrillsFile = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-clause-9c.json", "utf8"),
  ) as {
    drills: Record<string, { k?: string; s?: string; q?: string; x?: unknown[]; e?: unknown; r?: string[] }[]>;
  };
  const totalNew =
    (newDrillsFile.drills.comparatif?.length ?? 0) +
    (newDrillsFile.drills["comparaison-nuances"]?.length ?? 0);
  assert.ok(totalNew >= 100 && totalNew <= 150, `9c new drills ${totalNew} outside 100-150`);

  for (const id of BATCH_9C) {
    const srcList = newDrillsFile.drills[id] ?? [];
    for (const raw of srcList) {
      const kind = raw.k ?? "c";
      if (kind === "c") {
        assert.ok(Array.isArray(raw.x) && raw.x.length >= 2 && raw.x.length <= 3, `${id}: choice x length`);
        assert.equal("e" in raw, false, `${id}: choice must not have top-level e`);
        for (const entry of raw.x) {
          assert.ok(
            Array.isArray(entry) &&
              entry.length === 2 &&
              typeof entry[0] === "string" &&
              entry[0].trim().length > 0 &&
              typeof entry[1] === "string" &&
              entry[1].trim().length > 0,
            `${id}: choice distractor must be [form, why]`,
          );
        }
      }
    }
    const newFixes = srcList.filter((d) => d.k === "f");
    if (newFixes.length > 0) {
      const okRatio = newFixes.filter((d) => (d.r?.length ?? 0) === 0).length / newFixes.length;
      assert.ok(okRatio >= 1 / 3 && okRatio <= 2 / 3, `${id}: fix r=[] ratio ${okRatio} outside [1/3, 2/3]`);
    }

    const contract = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as Contract9c;
    assert.deepEqual(
      contract.candidates.map((c) => c.id).sort(),
      [...expectedCandidates9c[id]].sort(),
      `${id}: locked candidate nomination pool`,
    );
    const cited = new Set(contract.items.flatMap((it) => it.from));
    for (const cid of expectedCandidates9c[id]) {
      assert.ok(cited.has(cid), `${id}: candidate ${cid} not claimed in any item.from`);
    }
    const mustCount = contract.items.filter((i) => i.strength === "must").length;
    assert.ok(mustCount > contract.items.length / 2, `${id}: must ${mustCount}/${contract.items.length} must be majority`);
    const kinds = new Set(contract.items.map((i) => i.kind));
    for (const k of ["condition", "blocker", "exception", "register", "boundary", "error"]) {
      assert.ok(kinds.has(k), `${id}: missing item kind ${k}`);
    }
    for (const item of contract.items) {
      assert.ok(Array.isArray(item.examples) && item.examples.length > 0, `${id}/${item.id}: missing examples`);
      assert.ok(Array.isArray(item.drills) && item.drills.length > 0, `${id}/${item.id}: missing drills (including recognize)`);
      if (item.cross) {
        const sig: [string, ...string[]] = [
          `${item.cross.owner.point}#${item.cross.owner.rule}`,
          ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross9c[item.cross.topic]) {
          assert.deepEqual(actualCross9c[item.cross.topic], sig, `inconsistent cross ${item.cross.topic}`);
        } else {
          actualCross9c[item.cross.topic] = sig;
        }
        const eps = [item.cross.owner, ...item.cross.peers];
        for (const a of eps) {
          for (const b of eps) {
            if (a.point !== b.point) allCrossEndpoints.add(`${a.point}->${b.point}`);
          }
        }
      }
    }

    const pt = pointById(id);
    assert.ok((pt.related?.length ?? 0) <= 12, `${id}: related exceeds 12`);
    for (const tier of ["core", "advanced", "detail"] as const) {
      assert.ok(pt.rules.some((r) => r.tier === tier), `${id}: empty tier ${tier}`);
    }
    const groups = pt.rules.map((r) => r.group).filter((g, i, all) => i === 0 || g !== all[i - 1]);
    assert.equal(new Set(groups).size, groups.length, `${id}: non-contiguous rule groups`);
    for (const rule of pt.rules) {
      assert.ok([...rule.h].length <= 30, `${id}/${rule.id}: h > 30 (${rule.h})`);
      assertPaired(rule.h, "「", "」", `${id}/${rule.id}`);
      assertPaired(rule.h, "（", "）", `${id}/${rule.id}`);
      assert.ok(rule.ex.length >= 2 && rule.ex.length <= 8, `${id}/${rule.id}: ex count ${rule.ex.length} out of [2, 8]`);
      for (const [fr] of rule.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}/u, `${id}/${rule.id}: Han in fr example ${fr}`);
        assert.ok(!fr.includes("↔"), `${id}/${rule.id}: ↔ in fr example ${fr}`);
        assert.doesNotMatch(fr, /[（）]/u, `${id}/${rule.id}: fullwidth parens in fr example ${fr}`);
      }
      const count = pt.drills.filter((d) => d.g === rule.id).length;
      assert.ok(count >= 3, `${id}/${rule.id}: expected >= 3 retained drills, got ${count}`);
      assert.doesNotMatch(rule.text, ABS_RE, `${id}/${rule.id}: ABS_RE in rule.text`);
    }
    for (const d of pt.drills) {
      assert.doesNotMatch(d.y ?? "", ABS_RE, `${id} drill y has ABS_RE: ${d.s}`);
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        for (const opt of d.o) {
          if (opt === ans) continue;
          const why = d.e?.[opt];
          assert.ok(typeof why === "string" && why.trim().length > 0, `${id}: empty distractor why for ${d.s} / ${opt}`);
          assert.doesNotMatch(why, ABS_RE, `${id}: ABS_RE in distractor why for ${d.s} / ${opt}`);
          assert.equal(personLeak(ans, opt), null, `${id}: personLeak for ${d.s}: ${ans} vs ${opt}`);
        }
      }
    }
  }

  // 3. comp-poss-superlatif promoted from detail to advanced with its pitfall & ex[0] preserved.
  const compPt = pointById("comparatif");
  const cnPt = pointById("comparaison-nuances");
  const possRule = compPt.rules.find((r) => r.id === "comp-poss-superlatif");
  assert.ok(possRule, "missing comp-poss-superlatif");
  assert.equal(possRule.tier, "advanced", "comp-poss-superlatif must be in advanced tier");
  assert.equal(possRule.ex[0][0], "C'est mon {k:plus} beau souvenir d'enfance.");
  assert.equal(possRule.ex[0][1], "这是我童年最美好的回忆。");
  assert.ok((compPt.pitfalls ?? []).some((pf) => pf.tag === "comp-poss-superlatif"));

  // 4. Exact cross-topic signatures across all 16 topics (3 reciprocated + 1 merged + 12 new; toniques link added once 5c was on main).
  const expectedCross9c: Record<string, [string, ...string[]]> = {
    "avoir-lair-agreement": ["adj-agree#adj-agree-edge-cases", "comparaison-nuances#cn-appear-on-dirait"],
    "bon-bien-meilleur-mieux": [
      "comparatif#comp-meilleur-mieux",
      "adverbes#adv-irregular-common",
      "mots-confondus#mc-bon-bien-adj-adv",
    ],
    "comme-si-anterior": ["comparaison-nuances#cn-comme-si", "imparfait#comme-si", "plus-que-parfait#pqp-comme-si"],
    "comme-si-imparfait": ["comparaison-nuances#cn-comme-si", "imparfait#comme-si"],
    "comme-si-no-conditionnel": ["comparaison-nuances#cn-comme-si", "cond-passe#cp-concessive-comme-si"],
    "comparatif-gap-modifiers": [
      "comparaison-nuances#cn-gap-modifiers",
      "adverbes#adv-degree-intensifiers",
      "comparatif#comp-meilleur-mieux",
      "mots-confondus#mc-tres-beaucoup",
    ],
    "comparatif-multiples": ["proportion#prop-multiples", "comparaison-nuances#cn-multiples"],
    "comparative-que-tonic": ["toniques#ton-comparative", "comparatif#comp-adj-adv"],
    "compare-par-rapport-a": ["comparaison-nuances#cn-compare-choice", "prepositions#prep-sans-compound"],
    "davantage-comparatif": ["adverbes#adv-plutot-quelquefois", "comparatif#comp-lexical-davantage"],
    "dautant-plus-cause": ["comparaison-nuances#cn-dautant-plus", "cause-consequence#cc-dautant-cause"],
    "dautant-que-cause": ["cause-consequence#cc-dautant-cause", "comparaison-nuances#cn-dautant-plus"],
    "ne-expletif-comparatif": [
      "comparaison-nuances#cn-ne-expletif-le",
      "negation-nuances#nn-ne-expletif-comp-bound",
      "subj-indicatif#mood-ne-expletif",
    ],
    "ne-plus-que-restrictive": ["restriction#rest-sans-ni-and-combos", "comparatif#comp-plus-de-num"],
    "on-dirait": ["comparaison-nuances#cn-appear-on-dirait", "conditionnel#cond-on-dirait"],
    "plus-de-number": ["comparatif#comp-plus-de-num", "comparaison-nuances#cn-plus-de-num", "proportion#prop-approx-words"],
    "plus-pronunciation": ["negation-nuances#nn-plus-pronunciation", "comparatif#comp-plus-pron"],
    "relative-subjonctif": [
      "subj-indicatif#mood-relative-subj",
      "comparatif#comp-superlatif-nuances",
      "subjonctif#subj-relative-superlative",
    ],
    "superlatif-adj-position": ["adj-place#adj-before-bags", "comparatif#comp-superlatif-basic"],
    "superlatif-possible-des-plus": ["adj-agree#adj-agree-edge-cases", "comparatif#comp-superlatif-ext"],
    "vaut-mieux-advice": ["comparatif#comp-vaut-mieux", "conditionnel#cond-advice-expect"],
  };
  assert.deepEqual(actualCross9c, expectedCross9c);
  for (const [pid, added] of [
    ["comparatif", ["proportion", "conditionnel", "subj-indicatif", "subjonctif"]],
    ["comparaison-nuances", ["adverbes", "mots-confondus", "subj-indicatif", "cond-passe"]],
    ["adverbes", ["comparaison-nuances"]],
    ["mots-confondus", ["comparaison-nuances"]],
    ["adj-agree", ["comparatif", "comparaison-nuances"]],
    ["subj-indicatif", ["comparatif", "comparaison-nuances"]],
    ["subjonctif", ["comparatif"]],
    ["conditionnel", ["comparatif"]],
    ["cond-passe", ["comparaison-nuances"]],
  ] as const) {
    const rel = pointById(pid).related ?? [];
    assert.ok(rel.length <= 12, `${pid}: related exceeds 12`);
    for (const target of added) {
      assert.ok(rel.includes(target), `${pid}: missing related ${target}`);
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: unused related ${target}`);
    }
  }

  // 5. Frozen hits & LT baseline entries for both points reduced to 0.
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  const batchFrozen = frozen.filter(
    (f) => f.id.startsWith("comparatif:") || f.id.startsWith("comparaison-nuances:"),
  );
  assert.equal(batchFrozen.length, 0, `expected 0 frozen hits for 9c, got ${batchFrozen.length}`);
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as {
    entries: { point: string }[];
  };
  assert.ok(Array.isArray(ltBase.entries), "lt-baseline.json must contain an entries array");
  const batchLt = ltBase.entries.filter((e) => e.point === "comparatif" || e.point === "comparaison-nuances");
  assert.equal(batchLt.length, 0, `expected 0 lt-baseline hits for 9c, got ${batchLt.length}`);

  // 6. Sprint sync: gs-70 aligns with cn-plus-plus (does not mark et plus wrong); gs-28 & gs-77 avoid absolute wording.
  const gs70 = GRAMMAR_SPRINT_BANK.find((it) => it.id === "gs-70")!;
  assert.equal(gs70.point, "comparaison-nuances");
  assert.equal(gs70.tag, "cn-plus-plus");
  assert.equal(gs70.category, "error");
  assert.equal(gs70.difficulty, 5);
  assert.doesNotMatch(gs70.prompt, /\bet plus\b/iu, "gs-70 must not penalize legal et plus");
  assert.doesNotMatch(gs70.why, ABS_RE);
  const gs28 = GRAMMAR_SPRINT_BANK.find((it) => it.id === "gs-28")!;
  assert.doesNotMatch(gs28.why, /严禁|绝不/u);
  const gs77 = GRAMMAR_SPRINT_BANK.find((it) => it.id === "gs-77")!;
  assert.doesNotMatch(gs77.why, /铁律|绝不/u);

  // 7. Section 4.4 legal variants never rejected & independent accept/reject checks via real gradeWritten.
  const drillById = (pt: GrammarPoint, did: string) => {
    const hit = pt.drills.find((d) => d.id === did);
    assert.ok(hit, `missing drill ${did}`);
    return hit;
  };
  const writtenDrillById = (pt: GrammarPoint, did: string) => {
    const hit = drillById(pt, did);
    if (hit.k !== "t" && hit.k !== "f" && hit.k !== "x") {
      assert.fail(`expected written drill (t/f/x) for ${did}, got ${hit.k}`);
    }
    return hit;
  };
  // bz6g0h retired in drill-changes.json
  assert.equal(compPt.drills.some((d) => d.id === "comparatif:bz6g0h"), false, "bz6g0h must be removed");
  const changes = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as (
    | { from: string; to: string }
    | { from: string; retired: string }
  )[];
  const bzRec = changes.find((c) => c.from === "comparatif:bz6g0h");
  assert.ok(bzRec && "retired" in bzRec && bzRec.retired.trim().length > 0, "bz6g0h must be retired in drill-changes.json");

  // No drill rejects beaucoup meilleur, et plus, plutôt que + inf, pas aussi vs pas si, plus mauvais vs pire, plus petit vs moindre
  for (const pt of [compPt, cnPt]) {
    for (const d of pt.drills) {
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        const dist = d.o.filter((o) => o !== ans);
        if (/\bmeilleur/iu.test(d.s) && /\bbien\b/iu.test(ans)) {
          assert.ok(!dist.some((o) => /\bbeaucoup\b/iu.test(o)), `${pt.id} rejects beaucoup before meilleur: ${d.s}`);
        }
        if (/,\s*plus\b/iu.test(d.s) && /^plus$/iu.test(ans)) {
          assert.ok(!dist.some((o) => /^et\s+plus$/iu.test(o)), `${pt.id} rejects et plus: ${d.s}`);
        }
        if (/plutôt\s+que\s+de\b/iu.test(ans)) {
          assert.ok(!dist.some((o) => /^plutôt\s+que$/iu.test(o)), `${pt.id} rejects plutôt que + inf: ${d.s}`);
        }
        if (/^pas\s+si$/iu.test(ans)) {
          assert.ok(!dist.includes("pas aussi"), `${pt.id} rejects pas aussi: ${d.s}`);
        }
        if (/^pas\s+aussi$/iu.test(ans)) {
          assert.ok(!dist.includes("pas si"), `${pt.id} rejects pas si: ${d.s}`);
        }
        if (/\bles\s+(?:plus|moins|meilleurs?|pires?|moindres?)\b/iu.test(d.s) && /^possible$/iu.test(ans)) {
          assert.ok(!dist.includes("possibles"), `${pt.id} rejects possibles after plural superlative adj: ${d.s}`);
        }
        if (/\bles\s+(?:plus|moins|meilleurs?|pires?|moindres?)\b/iu.test(d.s) && /^possibles$/iu.test(ans)) {
          assert.ok(!dist.includes("possible"), `${pt.id} rejects possible after plural superlative adj: ${d.s}`);
        }
        if (/\ble\s+(?:plus|moins)\s+de\s+\S+/iu.test(d.s) && /^possible$/iu.test(ans)) {
          assert.ok(!dist.includes("possibles"), `${pt.id} rejects possibles after le plus de + noun: ${d.s}`);
        }
      }
      if (d.k === "f" && d.r.length > 0) {
        const span = d.s.slice(d.b[0], d.b[1]);
        assert.doesNotMatch(span, /\bbeaucoup\s+meilleur/iu, `${pt.id} fix marks beaucoup meilleur wrong: ${d.s}`);
        assert.doesNotMatch(span, /^et\s+plus$/iu, `${pt.id} fix marks et plus wrong: ${d.s}`);
        if (/\bles\s+(?:plus|moins|meilleurs?|pires?|moindres?)\b/iu.test(d.s)) {
          assert.doesNotMatch(span, /^possibles?$/iu, `${pt.id} fix requires changing possible(s) after plural superlative adj: ${d.s}`);
        }
      }
    }
  }

  // Specific Section 4.4 drill fixes & independent grading samples (positive + negative)
  const namylh = writtenDrillById(cnPt, "comparaison-nuances:namylh");
  assert.equal(gradeWritten(namylh, "Plus on avance dans l'enquête, plus on découvre de nouvelles pistes.").result, "right");
  assert.equal(gradeWritten(namylh, "Plus on avance dans l'enquête, et plus on découvre de nouvelles pistes.").result, "right");
  assert.equal(gradeWritten(namylh, "Plus on avance dans l'enquête et plus on découvre de nouvelles pistes.").result, "right");
  assert.equal(gradeWritten(namylh, "Le plus on avance dans l'enquête, le plus on découvre de nouvelles pistes.").result, "wrong");

  const qu84 = writtenDrillById(cnPt, "comparaison-nuances:1qu84xg");
  assert.equal(gradeWritten(qu84, "Plus il travaille, plus il gagne d'argent.").result, "right");
  assert.equal(gradeWritten(qu84, "Plus il travaille, et plus il gagne d'argent.").result, "right");
  assert.equal(gradeWritten(qu84, "Plus il travaille et plus il gagne d'argent.").result, "right");
  assert.equal(gradeWritten(qu84, "Le plus il travaille, le plus il gagne d'argent.").result, "wrong");

  const kgln = writtenDrillById(cnPt, "comparaison-nuances:162kgln");
  assert.equal(gradeWritten(kgln, "Nous restons à la maison plutôt que de sortir sous la pluie.").result, "right");
  assert.equal(gradeWritten(kgln, "Nous restons à la maison plutôt que sortir sous la pluie.").result, "right");
  assert.equal(gradeWritten(kgln, "Nous restons à la maison, plutôt que de sortir sous la pluie.").result, "right");
  assert.equal(gradeWritten(kgln, "Nous restons à la maison, plutôt que sortir sous la pluie.").result, "right");
  assert.equal(gradeWritten(kgln, "Nous restons à la maison plutôt comme de sortir sous la pluie.").result, "wrong");

  const p072 = writtenDrillById(compPt, "comparatif:19p072a");
  assert.equal(gradeWritten(p072, "possibles").result, "right");

  const uyov = writtenDrillById(compPt, "comparatif:uyovx6");
  for (const ok of ["il vaut mieux", "il vaudrait mieux", "mieux vaut", "mieux vaudrait"]) {
    assert.equal(gradeWritten(uyov, ok).result, "right", `uyovx6 must accept ${ok}`);
  }
  assert.equal(gradeWritten(uyov, "il faut mieux").result, "wrong");

  const osl = writtenDrillById(compPt, "comparatif:1osl8o4");
  assert.match(
    osl.h ?? "",
    /valoir.*直接接不定式.*avant de partir.*句末.*不加逗号/u,
    "1osl8o4 hint must require direct infinitive and trailing avant de partir without comma",
  );
  assert.doesNotMatch(osl.h ?? "", /il vaut mieux/iu, "1osl8o4 hint must not spell out il vaut mieux");
  for (const ok of [
    "Il vaut mieux vérifier l'horaire du train avant de partir.",
    "Il vaudrait mieux vérifier l'horaire du train avant de partir.",
    "Mieux vaut vérifier l'horaire du train avant de partir.",
    "Mieux vaudrait vérifier l'horaire du train avant de partir.",
    "Il vaut mieux vérifier l'horaire du train, avant de partir.",
    "Il vaudrait mieux vérifier l'horaire du train, avant de partir.",
    "Mieux vaut vérifier l'horaire du train, avant de partir.",
    "Mieux vaudrait vérifier l'horaire du train, avant de partir.",
    "Avant de partir, il vaut mieux vérifier l'horaire du train.",
    "Avant de partir, il vaudrait mieux vérifier l'horaire du train.",
    "Avant de partir, mieux vaut vérifier l'horaire du train.",
    "Avant de partir, mieux vaudrait vérifier l'horaire du train.",
    "Il vaut mieux, avant de partir, vérifier l'horaire du train.",
    "Il vaudrait mieux, avant de partir, vérifier l'horaire du train.",
    "Mieux vaut, avant de partir, vérifier l'horaire du train.",
    "Mieux vaudrait, avant de partir, vérifier l'horaire du train.",
    "Il vaut mieux vérifier, avant de partir, l'horaire du train.",
    "Il vaudrait mieux vérifier, avant de partir, l'horaire du train.",
    "Mieux vaut vérifier, avant de partir, l'horaire du train.",
    "Mieux vaudrait vérifier, avant de partir, l'horaire du train.",
  ]) {
    assert.equal(gradeWritten(osl, ok).result, "right", `1osl8o4 must accept ${ok}`);
  }
  for (const bad of [
    "Il faut mieux vérifier l'horaire du train avant de partir.",
    "Il vaut mieux de vérifier l'horaire du train avant de partir.",
    "Il vaut mieux qu'on vérifie l'horaire du train avant de partir.",
    "Avant de partir il vaut mieux vérifier l'horaire du train.",
    "Il vaut mieux vérifier avant de partir l'horaire du train.",
  ]) {
    assert.equal(gradeWritten(osl, bad).result, "wrong", `1osl8o4 must reject ${bad}`);
  }

  const bci = writtenDrillById(compPt, "comparatif:6bci70");
  assert.match(bci.h ?? "", /只写\s*Marc.*不补从句动词/u, "6bci70 hint must exclude full comparison clauses");
  for (const ok of [
    "Paul est plus grand de cinq centimètres que Marc.",
    "Paul est plus grand que Marc de cinq centimètres.",
    "Paul est de cinq centimètres plus grand que Marc.",
    "Paul est cinq centimètres plus grand que Marc.",
  ]) {
    assert.equal(gradeWritten(bci, ok).result, "right", `6bci70 must accept ${ok}`);
  }
  for (const bad of [
    "Paul est plus grand par cinq centimètres que Marc.",
    "Paul est de cinq centimètres plus grand que Marc ne l'est.",
    "Paul est plus grand de cinq centimètres que ne l'est Marc.",
    "Paul est plus grand de cinq centimètres que Marc ne l'est.",
  ]) {
    assert.equal(gradeWritten(bci, bad).result, "wrong", `6bci70 must reject ${bad}`);
  }

  // R24: comme fix drill uses non-gradable predicate + single-conjunction hint, excluding comparative/multi-word substitutes
  assert.equal(compPt.drills.some((d) => d.id === "comparatif:br1y9f"), false, "ambiguous br1y9f must be replaced");
  const commeFix = writtenDrillById(compPt, "comparatif:fublkk");
  assert.match(commeFix.h ?? "", /单个连词/u, "fublkk hint must require a single conjunction");
  assert.equal(gradeWritten(commeFix, "comme").result, "right");
  for (const bad of [
    "que",
    "mieux que",
    "autant que",
    "plus vite que",
    "aussi bien que",
    "moins bien que",
    "tout comme",
    "exactement comme",
  ]) {
    assert.equal(gradeWritten(commeFix, bad).result, "wrong", `fublkk must reject ${bad}`);
  }

  // R25: Arabic numerals accepted in multiples fill-in drills
  const sesh = writtenDrillById(cnPt, "comparaison-nuances:seshov");
  assert.equal(gradeWritten(sesh, "trois fois plus de").result, "right");
  assert.equal(gradeWritten(sesh, "3 fois plus de").result, "right");
  assert.equal(gradeWritten(sesh, "trois fois plus des").result, "wrong");
  const mult2 = writtenDrillById(cnPt, "comparaison-nuances:17xkq8b");
  assert.equal(gradeWritten(mult2, "deux fois plus").result, "right");
  assert.equal(gradeWritten(mult2, "2 fois plus").result, "right");
  assert.equal(gradeWritten(mult2, "deux fois plus de").result, "wrong");

  // R26: gradual progression drills constrain structure in visible hints while preserving toujours + comparative
  const gradualHintRe = /de … en ….*比较副词重复式.*toujours \+ 比较级/u;
  const tpl = writtenDrillById(cnPt, "comparaison-nuances:1tpl84d");
  assert.match(tpl.h ?? "", gradualHintRe, "1tpl84d hint must constrain gradual progression structure");
  assert.equal(gradeWritten(tpl, "Ce secteur innovant recrute de plus en plus de jeunes ingénieurs.").result, "right");
  assert.equal(gradeWritten(tpl, "Ce secteur innovant recrute toujours plus de jeunes ingénieurs.").result, "right");
  assert.equal(gradeWritten(tpl, "Ce secteur innovant recrute toujours davantage de jeunes ingénieurs.").result, "right");
  for (const bad of [
    "Ce secteur innovant recrute de plus en plus des jeunes ingénieurs.",
    "Ce secteur innovant recrute un nombre croissant de jeunes ingénieurs.",
    "Ce secteur innovant recrute chaque jour plus de jeunes ingénieurs.",
    "Ce secteur innovant recrute sans cesse plus de jeunes ingénieurs.",
    "Ce secteur innovant recrute plus de jeunes ingénieurs de jour en jour.",
  ]) {
    assert.equal(gradeWritten(tpl, bad).result, "wrong", `1tpl84d must reject ${bad}`);
  }

  const dil = writtenDrillById(cnPt, "comparaison-nuances:14dilmd");
  assert.match(dil.h ?? "", gradualHintRe, "14dilmd hint must constrain gradual progression structure");
  assert.equal(gradeWritten(dil, "de mieux en mieux").result, "right");
  assert.equal(gradeWritten(dil, "toujours mieux").result, "right");
  for (const bad of [
    "de plus en plus bien",
    "mieux de jour en jour",
    "mieux chaque jour",
    "mieux sans cesse",
  ]) {
    assert.equal(gradeWritten(dil, bad).result, "wrong", `14dilmd must reject ${bad}`);
  }

  const rsy = writtenDrillById(cnPt, "comparaison-nuances:1rsy1bj");
  assert.match(rsy.h ?? "", gradualHintRe, "1rsy1bj hint must constrain gradual progression structure");
  assert.equal(gradeWritten(rsy, "de plus en plus mal").result, "right");
  assert.equal(gradeWritten(rsy, "toujours plus mal").result, "right");
  for (const bad of [
    "de plus en plus mauvais",
    "plus mal de jour en jour",
    "plus mal chaque jour",
    "plus mal sans cesse",
  ]) {
    assert.equal(gradeWritten(rsy, bad).result, "wrong", `1rsy1bj must reject ${bad}`);
  }

  const g53 = writtenDrillById(cnPt, "comparaison-nuances:53gh7m");
  assert.match(g53.h ?? "", /有错则改/u, "53gh7m hint must stay neutral for a fix drill");
  assert.match(g53.h ?? "", gradualHintRe, "53gh7m hint must constrain gradual progression structure");
  assert.doesNotMatch(g53.h ?? "", /\b(?:mieux|bien)\b/iu, "53gh7m hint must not leak bien/mieux");
  assert.equal(gradeWritten(g53, "de mieux en mieux").result, "right");
  assert.equal(gradeWritten(g53, "toujours mieux").result, "right");
  for (const bad of [
    "de plus en plus bien",
    "mieux de jour en jour",
    "mieux chaque jour",
    "mieux sans cesse",
  ]) {
    assert.equal(gradeWritten(g53, bad).result, "wrong", `53gh7m must reject ${bad}`);
  }

  const nm8 = writtenDrillById(cnPt, "comparaison-nuances:nm8du9");
  assert.match(nm8.h ?? "", /有错则改/u, "nm8du9 hint must stay neutral for a fix drill");
  assert.match(nm8.h ?? "", gradualHintRe, "nm8du9 hint must constrain gradual progression structure");
  assert.doesNotMatch(nm8.h ?? "", /\b(?:moins|des)\b/iu, "nm8du9 hint must not leak moins/des");
  assert.equal(gradeWritten(nm8, "de moins en moins de").result, "right");
  assert.equal(gradeWritten(nm8, "toujours moins de").result, "right");
  for (const bad of [
    "de moins en moins des",
    "un nombre décroissant de",
    "chaque jour moins de",
    "sans cesse moins de",
    "de jour en jour moins de",
  ]) {
    assert.equal(gradeWritten(nm8, bad).result, "wrong", `nm8du9 must reject ${bad}`);
  }

  // R27: every sub-form in comp-superlatif-possible-des-plus, comp-vaut-mieux-inf-cond, and comp-diff-amount-de has examples & drills
  const supExtRule = compPt.rules.find((r) => r.id === "comp-superlatif-ext")!;
  assert.ok(supExtRule.ex.length <= 8, "comp-superlatif-ext must not exceed 8 examples");
  assert.ok(supExtRule.ex.some(([fr]) => /le plus de\}?\s+\S+\s+\{?a?:?possible/iu.test(fr)), "comp-superlatif-ext must show intervening-noun possible example");
  const possTight = drillById(compPt, "comparatif:1n5b8on");
  assert.equal(possTight.k, "c");
  assert.equal(possTight.s.slice(possTight.b[0], possTight.b[1]), "possible");
  assert.ok(possTight.o.includes("possibles"), "tight le plus possible must contrast invariable possible vs possibles");
  const possNoun = drillById(compPt, "comparatif:1ocnxls");
  assert.equal(possNoun.k, "c");
  assert.equal(possNoun.s.slice(possNoun.b[0], possNoun.b[1]), "possible");
  assert.ok(!possNoun.o.includes("possibles"), "intervening-noun possible must not reject possibles");

  const vautRule = compPt.rules.find((r) => r.id === "comp-vaut-mieux")!;
  assert.ok(vautRule.ex.length <= 8, "comp-vaut-mieux must not exceed 8 examples");
  assert.ok(vautRule.ex.some(([fr]) => /mieux vaut/iu.test(fr)), "comp-vaut-mieux must include mieux vaut example");
  assert.ok(vautRule.ex.some(([fr]) => /mieux vaudrait/iu.test(fr)), "comp-vaut-mieux must include mieux vaudrait example");
  const mv1 = drillById(compPt, "comparatif:x73xc0");
  assert.equal(mv1.k, "c");
  assert.equal(mv1.s.slice(mv1.b[0], mv1.b[1]), "mieux vaut");
  const mv2 = drillById(compPt, "comparatif:siika3");
  assert.equal(mv2.k, "c");
  assert.equal(mv2.s.slice(mv2.b[0], mv2.b[1]), "mieux vaudrait");

  const diffRule = compPt.rules.find((r) => r.id === "comp-diff-amount")!;
  assert.ok(diffRule.ex.some(([fr]) => /trois mètres\s+\{k:plus\}\s+large/iu.test(fr)), "comp-diff-amount must include bare preposed difference example");

  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:1uvx8gj"), "tout aussi").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:1uhqj7e"), "tout autant de").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:zjrl9p"), "Léa a tout autant de frères que Tom.").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:zjrl9p"), "Léa a autant de frères que Tom en a.").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:1kzosfr"), "La robe est tout aussi chère que le manteau.").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:u0azuh"), "Ta voiture est plus rapide que ne l'est mon vélo.").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:7868t6"), "Ce gâteau est meilleur que ne l'est cette tarte.").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:1uejtgb"), "Ce film n'est pas aussi long que le roman l'est.").result, "right");
  assert.equal(gradeWritten(writtenDrillById(compPt, "comparatif:1uejtgb"), "Ce film n'est pas si long que le roman l'est.").result, "right");

  const izq = writtenDrillById(cnPt, "comparaison-nuances:izqlku");
  assert.equal(gradeWritten(izq, "tout aussi").result, "right");
  assert.equal(gradeWritten(izq, "aussi").result, "right");
  assert.equal(gradeWritten(izq, "tout autant").result, "wrong");

  const parRap = writtenDrillById(cnPt, "comparaison-nuances:10y81i0");
  assert.equal(gradeWritten(parRap, "à").result, "right");
  assert.equal(gradeWritten(parRap, "de").result, "wrong");

  const wte9 = writtenDrillById(cnPt, "comparaison-nuances:46wte9");
  assert.equal(gradeWritten(wte9, "Il commente ce rapport comme s'il l'avait écrit.").result, "right");
  assert.equal(gradeWritten(wte9, "Il commente ce rapport comme s'il l'eût écrit.").result, "right");
  assert.equal(gradeWritten(wte9, "Il commente ce rapport comme s'il l'aurait écrit.").result, "wrong");

  const v9uq = writtenDrillById(cnPt, "comparaison-nuances:v9uqmm");
  assert.equal(gradeWritten(v9uq, "avait oublié").result, "right");
  assert.equal(gradeWritten(v9uq, "eût oublié").result, "right");
  assert.equal(gradeWritten(v9uq, "aurait oublié").result, "wrong");

  const ond = writtenDrillById(cnPt, "comparaison-nuances:1ond22s");
  assert.doesNotMatch(ond.h ?? "", /以\s*n\s*开头/u, "1ond22s hint must not leave notablement ambiguous");
  assert.equal(gradeWritten(ond, "nettement").result, "right");
  assert.equal(gradeWritten(ond, "très").result, "wrong");

  const a03 = writtenDrillById(cnPt, "comparaison-nuances:1a0320v");
  assert.equal(gradeWritten(a03, "identique").result, "right");
  assert.equal(gradeWritten(a03, "pareille").result, "right");
  assert.equal(gradeWritten(a03, "semblable").result, "wrong");
  assert.equal(gradeWritten(a03, "pareil").result, "wrong");

  const muk = drillById(cnPt, "comparaison-nuances:1mukl7s");
  assert.doesNotMatch(muk.h ?? "", /\bne\b/iu, "1mukl7s hint must not leak answer ne");

  const ow82 = drillById(cnPt, "comparaison-nuances:ow82gj");
  assert.equal(ow82.k, "c");
  assert.ok(!ow82.o.includes("en comparaison à"), "ow82gj must not use disputed en comparaison à as distractor");

  const xg = drillById(compPt, "comparatif:1xgghn5");
  assert.equal(xg.k, "c");
  assert.ok(!xg.o.includes("dans"), "1xgghn5 must not use locative-ambiguous dans as distractor");

  const jnp = drillById(compPt, "comparatif:jnphec");
  assert.equal(jnp.k, "c");
  assert.ok(!jnp.o.includes("dans le"), "jnphec must not use locative-ambiguous dans le as distractor");

  const bgm = writtenDrillById(compPt, "comparatif:bgmsx");
  assert.equal(gradeWritten(bgm, "du").result, "right");
  assert.equal(gradeWritten(bgm, "au").result, "right");
  assert.equal(gradeWritten(bgm, "dans le").result, "wrong");
  assert.equal(gradeWritten(bgm, "de le").result, "wrong");

  const ou0 = writtenDrillById(cnPt, "comparaison-nuances:ou0e97");
  for (const ok of ["ne le prévoyais", "le prévoyais", "ne prévoyais", "prévoyais"]) {
    assert.equal(gradeWritten(ou0, ok).result, "right", `ou0e97 must accept ${ok}`);
  }
  assert.equal(gradeWritten(ou0, "ne le prévoyais pas").result, "wrong");
  assert.equal(gradeWritten(ou0, "ne la prévoyais").result, "wrong");
});

test("preposition-8c coverage batch (temps-expr, nombres-temps): contracts, locked pools, cross-links, 1990 dual spelling, legal-variant guards, and drill ledger", () => {
  const BATCH_8C = ["temps-expr", "nombres-temps"] as const;
  const pointById = (id: string) => {
    const p = data.points.find((pt) => pt.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const drillById = (pt: GrammarPoint, did: string) => {
    const hit = pt.drills.find((d) => d.id === did);
    assert.ok(hit, `missing drill ${did}`);
    return hit;
  };

  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const sources = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, sources), []);

  // 1. Locked nomination pools (55 temps-expr + 59 nombres-temps) & per-item drill non-empty
  const range = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => `${prefix}${String(i + 1).padStart(2, "0")}`);
  const lockedPools: Record<(typeof BATCH_8C)[number], string[]> = {
    "temps-expr": [...range("F-T", 24), ...range("A-T", 24), ...range("O-T", 7)],
    "nombres-temps": [...range("F-N", 28), ...range("A-N", 24), ...range("O-N", 7)],
  };

  type CrossDef = {
    topic: string;
    owner: { point: string; rule: string };
    peers: { point: string; rule: string }[];
  };
  type CovFile = {
    point: string;
    candidates: { id: string; by: string; text: string }[];
    items: { id: string; rule: string; strength: string; drills?: unknown[]; from: string[]; cross?: CrossDef }[];
    decisions: { id: string; topic: string }[];
  };

  const ABS_RE = /(?:一律|永远|只有|绝不|总是|所有|唯一|全部)/u;
  const CIRCLE_RE = /[①②③④⑤⑥⑦⑧⑨⑩]/u;
  const allCrossEndpoints = new Set<string>();
  const actualCross8c: Record<string, [string, ...string[]]> = {};

  for (const id of BATCH_8C) {
    const cov = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as CovFile;
    assert.deepEqual(
      cov.candidates.map((c) => c.id),
      lockedPools[id],
      `${id}: locked nomination pool mismatch`,
    );
    const claimed = new Set(cov.items.flatMap((it) => it.from));
    for (const cid of lockedPools[id]) {
      assert.ok(claimed.has(cid), `${id}: unclaimed candidate ${cid}`);
    }
    assert.ok(cov.decisions.length >= 4, `${id}: expected >= 4 decisions`);

    const pt = pointById(id);
    assert.equal(pt.format, "tiered");
    assert.ok(pt.motto && [...pt.motto].length <= 60, `${id}: motto missing or > 60 chars`);
    assert.ok(pt.decide && pt.decide.length >= 2 && pt.decide.length <= 6, `${id}: decide missing or out of 2..6`);
    const qrefs = (pt.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(qrefs.length, 1, `${id}: expected exactly 1 quickref table`);
    assert.ok(qrefs[0].rows.length <= 10, `${id}: quickref > 10 rows`);
    assert.ok(qrefs[0].headers.length <= 4, `${id}: quickref > 4 cols`);

    // Contiguous rule groups, title <= 30, 2..8 examples, >= 3 retained drills per rule, no ABS_RE or circled nums
    const seenGroups = new Set<string>();
    let prevGroup: string | undefined;
    for (const r of pt.rules) {
      if (r.group !== prevGroup) {
        assert.ok(!seenGroups.has(r.group ?? ""), `${id}: non-contiguous rule group ${r.group}`);
        seenGroups.add(r.group ?? "");
        prevGroup = r.group;
      }
      assert.ok([...r.h].length <= 30, `${id}/${r.id}: title > 30 chars`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}/${r.id}: ex count out of 2..8`);
      for (const [fr] of r.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}/u, `${id}/${r.id}: Han in ex fr`);
        assert.ok(!fr.includes("↔"), `${id}/${r.id}: ↔ in ex fr`);
        assert.doesNotMatch(fr, /[（）]/u, `${id}/${r.id}: fullwidth parens in ex fr`);
      }
      assert.doesNotMatch(r.text, ABS_RE, `${id}/${r.id}: ABS_RE in rule text`);
      assert.doesNotMatch(r.text, CIRCLE_RE, `${id}/${r.id}: circled number in rule text`);
      const count = pt.drills.filter((d) => d.g === r.id).length;
      assert.ok(count >= 3, `${id}/${r.id}: expected >= 3 retained drills, got ${count}`);
    }
    for (const pf of pt.pitfalls ?? []) {
      assert.doesNotMatch(pf.why, ABS_RE, `${id}: ABS_RE in pitfall why: ${pf.why}`);
    }
    for (const t of pt.tables ?? []) {
      for (const cell of [t.title, t.caption ?? "", t.note ?? "", ...t.headers, ...t.rows.flat()]) {
        assert.doesNotMatch(cell, ABS_RE, `${id}: ABS_RE in table ${t.title}: ${cell}`);
      }
    }
    for (const step of pt.decide ?? []) assert.doesNotMatch(step, ABS_RE, `${id}: ABS_RE in decide: ${step}`);
    for (const d of pt.drills) {
      assert.doesNotMatch(d.z, ABS_RE, `${id}/${d.id}: ABS_RE in z: ${d.z}`);
      assert.doesNotMatch(d.y, ABS_RE, `${id}/${d.id}: ABS_RE in y: ${d.y}`);
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        for (const opt of d.o) {
          if (opt === ans) continue;
          const why = d.e?.[opt] ?? "";
          assert.ok(why.trim().length > 0, `${id}/${d.id}: missing distractor reason for ${opt}`);
          assert.doesNotMatch(why, ABS_RE, `${id}/${d.id}: ABS_RE in distractor reason for ${opt}: ${why}`);
          assert.equal(personLeak(ans, opt), null, `${id}/${d.id}: personLeak on ${ans} vs ${opt}`);
        }
      }
    }

    for (const it of cov.items) {
      assert.ok(Array.isArray(it.drills) && it.drills.length >= 1, `${id}/${it.id}: expected >= 1 drill`);
      if (it.cross) {
        const sig: [string, ...string[]] = [
          `${it.cross.owner.point}#${it.cross.owner.rule}`,
          ...it.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross8c[it.cross.topic]) {
          assert.deepEqual(actualCross8c[it.cross.topic], sig, `inconsistent 8c cross ${it.cross.topic}`);
        } else {
          actualCross8c[it.cross.topic] = sig;
        }
        const eps = [it.cross.owner, ...it.cross.peers];
        for (const a of eps) {
          for (const b of eps) {
            if (a.point !== b.point) allCrossEndpoints.add(`${a.point}->${b.point}`);
          }
        }
      }
    }
  }

  // 2. Rule counts, core counts, and tier promotions
  const te = pointById("temps-expr");
  const nt = pointById("nombres-temps");
  assert.equal(te.rules.length, 16, "temps-expr rule count");
  assert.equal(nt.rules.length, 17, "nombres-temps rule count");
  assert.equal(te.rules.filter((r) => r.tier === "core").length, 5, "temps-expr core count");
  assert.equal(nt.rules.filter((r) => r.tier === "core").length, 5, "nombres-temps core count");
  for (const rid of ["te-depuis-imparfait", "te-a-partir-durant", "te-deadline-dici-sous"]) {
    assert.equal(te.rules.find((r) => r.id === rid)?.tier, "advanced", `temps-expr/${rid} must be advanced`);
  }
  for (const rid of ["nt-ordinal-and-num-order", "nt-num-as-ordinal-invar", "nt-century-roman", "nt-punctual-approx-time"]) {
    assert.equal(nt.rules.find((r) => r.id === rid)?.tier, "advanced", `nombres-temps/${rid} must be advanced`);
  }

  // 3. New drill volume & kind mix in data/grammar/new-drills/coverage-preposition-8c.json
  type RawNewDrill = { k?: string; s?: string; q?: string; r?: string[]; x?: [string, string][] };
  const raw8c = JSON.parse(readFileSync("data/grammar/new-drills/coverage-preposition-8c.json", "utf8")) as {
    drills: Record<(typeof BATCH_8C)[number], RawNewDrill[]>;
  };
  const teNew = raw8c.drills["temps-expr"];
  const ntNew = raw8c.drills["nombres-temps"];
  const totalNew = teNew.length + ntNew.length;
  assert.ok(totalNew >= 80 && totalNew <= 150, `8c total new drills ${totalNew} outside 80..150`);
  assert.equal(teNew.length, 70, "temps-expr new drills count");
  assert.equal(ntNew.length, 70, "nombres-temps new drills count");
  for (const [pid, arr] of [
    ["temps-expr", teNew],
    ["nombres-temps", ntNew],
  ] as const) {
    assert.ok(arr.length >= 40 && arr.length <= 70, `${pid}: new drills ${arr.length} outside 40..70`);
    const tCount = arr.filter((d) => d.k === "t").length;
    const fArr = arr.filter((d) => d.k === "f");
    const fCorrect = fArr.filter((d) => Array.isArray(d.r) && d.r.length === 0).length;
    assert.ok(tCount >= 5, `${pid}: typing drills ${tCount} < 5`);
    assert.ok(fArr.length >= 5, `${pid}: fix drills ${fArr.length} < 5`);
    const ratio = fCorrect / fArr.length;
    assert.ok(ratio >= 1 / 3 && ratio <= 2 / 3, `${pid}: fix correct ratio ${ratio} outside [1/3, 2/3]`);
  }

  // 4. Complete 16 cross-topic signatures & newly added related edges actually used
  const expectedCross8c: Record<string, [string, ...string[]]> = {
    "an-annee-duration": ["mots-confondus#mc-an-jour-duree", "temps-expr#te-pendant-duree"],
    "an-jour-frequency": ["mots-confondus#mc-an-jour-duree", "nombres-temps#nt-frequency-tous-par"],
    "bounded-duration-pc": ["pc-imparfait#bounded-duration", "passe-compose#pc-uses", "temps-expr#te-pendant-duree"],
    "clock-il-est": ["nombres-temps#nt-clock-basic", "cest-ilest#ci-time-date", "impersonnel#imp-weather-time-ilya"],
    "demi-agreement": ["nombres-temps#nt-demi-agree", "adj-agree#adj-demi-nu"],
    "depuis-imparfait": ["pc-imparfait#depuis-imparfait", "temps-expr#te-depuis-imparfait"],
    "depuis-negative-pc": ["temps-expr#te-depuis-neg-pc", "present#depuis"],
    "depuis-noun-vs-clause": ["temps-expr#te-depuis-que", "anteriorite#ant-jusqua-depuis"],
    "depuis-present": ["temps-expr#te-depuis-present", "present#depuis"],
    "duree-que": ["temps-expr#te-ca-fait-voila-que", "impersonnel#imp-il-y-a-forms", "mise-en-relief#mr-voila-duree"],
    "duree-que-past-frame": ["mise-en-relief#mr-voila-duree", "pc-imparfait#depuis-imparfait", "temps-expr#te-depuis-imparfait"],
    "freq-par-zero-article": ["nombres-temps#nt-frequency-tous-par", "articles-nuances#art-zero-structures", "prepositions#prep-par-core"],
    "il-y-a-time-ago": ["temps-expr#te-ilya-dans", "impersonnel#imp-il-y-a-forms", "passe-compose#pc-uses"],
    "jusqua-noun-vs-clause": ["anteriorite#ant-jusqua-depuis", "temps-expr#te-a-partir-durant"],
    "million-milliard-de": ["nombres-temps#nt-million-milliard", "proportion#prop-million-vs-mille"],
    "negative-duration-past": ["plus-que-parfait#pqp-before-past", "temps-expr#te-depuis-imparfait"],
    "number-forms-invariable": ["nombres-temps#nt-vingt-cent-mille", "pluriel#pl-regular-sxz"],
    "ordinal-vingt-cent-no-s": ["nombres-temps#nt-num-as-ordinal-invar", "proportion#prop-vingt-cent-s"],
    "pour-planned-duration": ["temps-expr#te-pour-prevu", "prepositions#prep-pour-core"],
    "start-end-space-time": ["temps-expr#te-a-partir-durant", "lieu#lieu-route-direction"],
    "vingt-cent-plural-s": ["nombres-temps#nt-vingt-cent-mille", "proportion#prop-vingt-cent-s"],
  };
  assert.deepEqual(actualCross8c, expectedCross8c);

  const addedRelated8c: Record<string, readonly string[]> = {
    "temps-expr": ["mise-en-relief", "impersonnel", "mots-confondus", "lieu", "plus-que-parfait"],
    "nombres-temps": ["adj-agree", "mots-confondus", "impersonnel", "articles-nuances", "pluriel"],
    "plus-que-parfait": ["temps-expr"],
    pluriel: ["nombres-temps"],
    "passe-compose": ["temps-expr"],
    lieu: ["temps-expr"],
    "adj-agree": ["nombres-temps"],
    "mots-confondus": ["nombres-temps"],
    impersonnel: ["nombres-temps"],
    "articles-nuances": ["nombres-temps"],
  };
  for (const [pid, targets] of Object.entries(addedRelated8c)) {
    const rel = pointById(pid).related ?? [];
    for (const target of targets) {
      assert.ok(rel.includes(target), `${pid}: missing added related edge ${target}`);
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: added related edge ${target} unused by 8c cross`);
    }
  }

  // 5. Six defective old drills, preserved locks, drill-changes & skip compatibility
  const d1hxf7h4 = drillById(te, "temps-expr:1hxf7h4");
  assert.equal(d1hxf7h4.k, "c");
  assert.ok(!d1hxf7h4.o.includes("depuis") && !d1hxf7h4.o.includes("pendant"), "1hxf7h4 must not fault depuis/pendant");

  assert.equal(te.drills.some((d) => d.s === "Je reviens après une heure, attends-moi ici."), false, "1wce40i rewritten");
  const dZqa97c = drillById(te, "temps-expr:zqa97c");
  assert.equal(dZqa97c.k, "f");
  assert.equal(gradeWritten(dZqa97c, "dans").result, "right");

  const d5owv78 = drillById(te, "temps-expr:5owv78");
  assert.equal(d5owv78.k, "c");
  assert.doesNotMatch(d5owv78.h ?? "", /复合过去时|未完成过去时|现在时/u, "5owv78 hint must not leak tense");
  assert.match(d5owv78.s, /j'espère enfin le retrouver cette semaine/u);

  const dCrclad = drillById(te, "temps-expr:crclad");
  assert.equal(dCrclad.k, "c");
  assert.doesNotMatch(dCrclad.e?.Depuis ?? "", /不能单用|不能单独使用/u, "crclad must allow standalone depuis");

  const d9l617o = drillById(te, "temps-expr:9l617o");
  assert.equal(d9l617o.k, "f");
  for (const ans of ["trois semaines plus tard", "trois semaines après", "après trois semaines", "au bout de trois semaines"]) {
    assert.equal(gradeWritten(d9l617o, ans).result, "right", `9l617o must accept ${ans}`);
  }
  const refRule = te.rules.find((r) => r.id === "te-ref-plus-tard")!;
  assert.match(refRule.text, /通常不用 dans/u);
  const matTemps = (data.matrices ?? []).find((m) => m.id === "mat-temps-prep");
  assert.ok(matTemps, "missing mat-temps-prep");
  assert.doesNotMatch(JSON.stringify(matTemps), /只能从现在/u, "mat-temps-prep must not conflict with te-ref-plus-tard");

  const dLr0n7r = drillById(nt, "nombres-temps:lr0n7r");
  assert.equal(dLr0n7r.k, "c");
  assert.ok(!dLr0n7r.o.includes("demie"), "lr0n7r must not penalize legal midi et demie");

  const dIapaa7 = drillById(nt, "nombres-temps:iapaa7");
  assert.equal(dIapaa7.k, "c");
  assert.ok(!dIapaa7.o.includes("un"), "iapaa7 must not penalize legal moins un quart");

  const d186p80p = drillById(nt, "nombres-temps:186p80p");
  assert.equal(d186p80p.k, "c");
  assert.ok(!d186p80p.o.includes("C'est"), "186p80p must not penalize spoken C'est + clock");

  const d12v9bbx = drillById(nt, "nombres-temps:12v9bbx");
  assert.equal(d12v9bbx.k, "f");
  assert.match(d12v9bbx.h ?? "", /规范书面写法/u);
  assert.equal(gradeWritten(d12v9bbx, "un jour sur deux").result, "right");
  assert.equal(gradeWritten(d12v9bbx, "chaque deux jours").result, "wrong");

  const dA4zsto = drillById(nt, "nombres-temps:a4zsto");
  assert.equal(dA4zsto.k, "f");
  assert.equal(gradeWritten(dA4zsto, "par mois").result, "right");
  assert.equal(gradeWritten(dA4zsto, "le mois").result, "right");

  const dWp4c0 = drillById(nt, "nombres-temps:wp4c0");
  assert.equal(dWp4c0.k, "f");
  assert.equal(gradeWritten(dWp4c0, "le soir").result, "right");
  assert.equal(gradeWritten(dWp4c0, "en soirée").result, "right");

  // Rewritten drills in drill-changes.json + old skip records match successors
  const changes = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as (
    | { from: string; to: string }
    | { from: string; retired: string }
  )[];
  for (const [oldId, newId] of [
    ["temps-expr:l67wt0", "temps-expr:5owv78"],
    ["temps-expr:1wce40i", "temps-expr:zqa97c"],
  ] as const) {
    const rec = changes.find((c) => c.from === oldId);
    assert.ok(rec && "to" in rec && rec.to === newId, `expected drill-changes ${oldId} -> ${newId}`);
    const successor = drillById(te, newId);
    assert.ok(te.drillAliases?.[newId]?.includes(oldId), `${oldId} missing from drillAliases[${newId}]`);
    assert.equal(skipped(te, successor, new Set([oldId])), true, `old skip ${oldId} must skip ${newId}`);
  }

  // 6. 1990 dual spelling acceptance & cross-point clock telling consistency
  const r1990 = nt.rules.find((r) => r.id === "nt-1990-hyphens")!;
  assert.doesNotMatch(r1990.text, /million.*仍不连字符/u, "nt-1990-hyphens must not falsely claim million never hyphenates");
  assert.match(r1990.text, /OQLF/u);
  for (const [did, trad, rect] of [
    ["nombres-temps:73cg9c", "vingt et un", "vingt-et-un"],
    ["nombres-temps:sv1u4z", "trente et un", "trente-et-un"],
    ["nombres-temps:1mji4yu", "trente et une", "trente-et-une"],
    ["nombres-temps:49fe5z", "trois cent cinquante", "trois-cent-cinquante"],
    ["nombres-temps:1wiy05v", "quatre mille", "quatre-mille"],
    ["nombres-temps:ktusse", "deux cent", "deux-cent"],
    ["nombres-temps:1kg54od", "deux cent", "deux-cent"],
  ] as const) {
    const dr = drillById(nt, did);
    assert.equal(dr.k === "t" || dr.k === "f", true);
    if (dr.k === "t" || dr.k === "f") {
      assert.equal(gradeWritten(dr, trad).result, "right", `${did} must accept traditional ${trad}`);
      assert.equal(gradeWritten(dr, rect).result, "right", `${did} must accept 1990 ${rect}`);
    }
  }
  const clockRule = nt.rules.find((r) => r.id === "nt-clock-basic")!;
  const impClockRule = pointById("impersonnel").rules.find((r) => r.id === "imp-weather-time-ilya")!;
  assert.match(clockRule.text, /c'est.*读到能认/u, "nt-clock-basic must match impersonnel spoken c'est stance");
  assert.match(impClockRule.text, /c'est.*读到能认/u, "impersonnel must keep spoken c'est stance");

  // 7. Context-aware legal-variant guard across ALL drills of temps-expr & nombres-temps (with positive & negative fixtures)
  type MinimalDrill =
    | { k: "c"; id?: string; s: string; b: [number, number]; o: string[]; h?: string }
    | { k: "f"; id?: string; s: string; b: [number, number]; r: string[]; h?: string }
    | { k: "t" | "x" | "o"; id?: string; s: string; h?: string };

  const scanLegalVariants8c = (drills: readonly MinimalDrill[]): string[] => {
    const violations: string[] = [];
    const substitute = (s: string, b: [number, number], fill: string) => s.slice(0, b[0]) + fill + s.slice(b[1]);
    for (const d of drills) {
      const label = d.id ?? d.s;
      if (d.k === "c") {
        const ans = d.s.slice(d.b[0], d.b[1]);
        for (const opt of d.o) {
          if (opt === ans) continue;
          const sent = substitute(d.s, d.b, opt);
          if (/(?:^|[\s«(])à l'(?:automne|été|hiver)\b/iu.test(sent)) violations.push(`${label}: penalized à l'automne/été/hiver (${opt})`);
          if (/\b(?:midi|minuit)\s+et\s+demie\b/iu.test(sent)) violations.push(`${label}: penalized midi/minuit et demie (${opt})`);
          if (/\bmoins\s+un\s+quart\b/iu.test(sent)) violations.push(`${label}: penalized moins un quart (${opt})`);
          if (/\bc'est\s+(?:midi|minuit|(?:une|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze)\s+heures?)\b/iu.test(sent))
            violations.push(`${label}: penalized spoken c'est + clock (${opt})`);
          if (/\bfois\s+(?:la\s+semaine|le\s+mois|l'an)\b/iu.test(sent))
            violations.push(`${label}: penalized literary fois la semaine/l'an (${opt})`);
          if (/\bdepuis\s+(?:une|deux|trois|quatre|cinq|six|dix|le\s+temps)\b[^.?!]*\bqu(?:e|')/iu.test(sent))
            violations.push(`${label}: penalized Depuis + durée + que (${opt})`);
          if (/\bdix-huit\s+heures\s+et\s+demie\b/iu.test(sent))
            violations.push(`${label}: penalized dix-huit heures et demie (${opt})`);
          if (/\bchaque\s+(?:deux|trois|quatre|cinq|six|dix|\d+)\s+\p{L}+s\b/iu.test(sent) && !/规范书面写法/u.test(d.h ?? ""))
            violations.push(`${label}: penalized chaque + plural without 规范书面写法 prompt (${opt})`);
        }
      } else if (d.k === "f" && d.r.length > 0) {
        const span = d.s.slice(d.b[0], d.b[1]);
        if (/(?:^|[\s«(])à l'(?:automne|été|hiver)\b/iu.test(d.s) && /automne|été|hiver|à/iu.test(span))
          violations.push(`${label}: fix faults à l'automne/été/hiver`);
        if (/\b(?:midi|minuit)\s+et\s+demie\b/iu.test(d.s) && /demie/iu.test(span))
          violations.push(`${label}: fix faults midi/minuit et demie`);
        if (/\bmoins\s+un\s+quart\b/iu.test(d.s) && /un|quart/iu.test(span))
          violations.push(`${label}: fix faults moins un quart`);
        if (/\bdix-huit\s+heures\s+et\s+demie\b/iu.test(d.s) && /demie/iu.test(span))
          violations.push(`${label}: fix faults dix-huit heures et demie`);
        if (/\bchaque\s+(?:deux|trois|quatre|cinq|six|dix|\d+)\s+\p{L}+s\b/iu.test(d.s) && /chaque/iu.test(span) && !/规范书面写法/u.test(d.h ?? ""))
          violations.push(`${label}: fix faults chaque + plural without 规范书面写法 prompt`);
      }
    }
    return violations;
  };

  // Positive fixtures: bad drills MUST be caught by scanLegalVariants8c
  assert.ok(
    scanLegalVariants8c([
      { k: "c", id: "bad-midi", s: "Le service commence à midi et demi.", b: [30, 34], o: ["demi", "demie"] },
      { k: "c", id: "bad-quart", s: "Rendez-vous à huit heures moins le quart.", b: [32, 34], o: ["le", "un"] },
      { k: "c", id: "bad-cest", s: "Il est neuf heures.", b: [0, 6], o: ["Il est", "C'est"] },
      { k: "c", id: "bad-chaque", s: "Le bus passe toutes les deux heures.", b: [13, 23], o: ["toutes les", "chaque"] },
      { k: "f", id: "bad-automne", s: "La saison démarre à l'automne prochain.", b: [18, 29], r: ["en automne"] },
    ]).length === 5,
    "positive fixtures must all be caught",
  );
  // Negative fixtures: legitimate drills (e.g., original-correct fix or explicit 规范书面写法 prompt) MUST pass
  assert.deepEqual(
    scanLegalVariants8c([
      { k: "c", id: "ok-chaque", s: "Le bus passe toutes les deux heures.", b: [13, 23], o: ["toutes les", "chaque"], h: "请按规范书面写法选择" },
      { k: "f", id: "ok-automne", s: "La saison démarre à l'automne prochain.", b: [18, 29], r: [] },
    ]),
    [],
    "negative fixtures must pass cleanly",
  );
  // Real atlas scan across ALL retained drills of 8c
  assert.deepEqual(scanLegalVariants8c([...te.drills, ...nt.drills]), []);

  // 8. Rework R1–R4 positive/negative regression assertions
  // R1: mettre + duration + pour + inf. is valid; mettre is not restricted to human subjects
  const d1p1ybao = drillById(te, "temps-expr:1p1ybao");
  assert.equal(d1p1ybao.k, "f");
  assert.deepEqual(d1p1ybao.r, []);
  assert.equal(gradeWritten(d1p1ybao, "pour").result, "right");
  assert.equal(gradeWritten(d1p1ybao, "de").result, "wrong");
  const dU0c1g5 = drillById(te, "temps-expr:u0c1g5");
  assert.equal(dU0c1g5.k, "c");
  assert.ok(!dU0c1g5.o.includes("pour"), "u0c1g5 must not list pour as a distractor");
  const d14dbux3 = drillById(te, "temps-expr:14dbux3");
  assert.equal(d14dbux3.k, "c");
  assert.ok(d14dbux3.o.includes("met"), "14dbux3 keeps met distractor");
  assert.match(d14dbux3.e?.met ?? "", /\bme\b/u, "14dbux3 met reason must point to indirect object me");
  assert.doesNotMatch(d14dbux3.e?.met ?? "", /人作主语|须为人/u);
  const enAccRule = te.rules.find((r) => r.id === "te-en-accomplish")!;
  assert.match(enAccRule.text, /\{p:à\}\s*\/\s*\{p:pour\}/u, "te-en-accomplish must allow à / pour");
  assert.doesNotMatch(enAccRule.text, /主语须为人|人作主语/u);

  // R2: duration + auparavant accepted; rule no longer restricts auparavant to duration-less use
  const d1ul1flb = drillById(te, "temps-expr:1ul1flb");
  assert.equal(d1ul1flb.k, "t");
  for (const ok of ["plus tôt", "avant", "auparavant"]) assert.equal(gradeWritten(d1ul1flb, ok).result, "right", `1ul1flb ${ok}`);
  assert.equal(gradeWritten(d1ul1flb, "il y a").result, "wrong");
  const dTjpymo = drillById(te, "temps-expr:tjpymo");
  assert.equal(dTjpymo.k, "f");
  for (const ok of ["six mois plus tôt", "six mois avant", "six mois auparavant"])
    assert.equal(gradeWritten(dTjpymo, ok).result, "right", `tjpymo ${ok}`);
  assert.equal(gradeWritten(dTjpymo, "plus tôt six mois").result, "wrong");
  assert.doesNotMatch(refRule.text, /不接具体时长|无时长副词用 auparavant/u);
  const refFormulaText = Array.isArray(refRule.formula) ? refRule.formula.join("\n") : (refRule.formula ?? "");
  assert.doesNotMatch(refFormulaText, /无时长副词用 auparavant/u);

  // R3 & R9: all named written/fix/transform drills accept legal forms and reject real errors
  const r3Cases: readonly [typeof te, string, readonly string[], readonly string[]][] = [
    [te, "temps-expr:x09kf3", ["depuis", "après"], ["pendant", "avant"]],
    [nt, "nombres-temps:15qfit3", ["au", "du"], ["en"]],
    [
      nt,
      "nombres-temps:nv27vi",
      ["dans les années", "pendant les années", "durant les années", "lors des années"],
      [
        "en les années",
        "dès les années",
        "à partir des années",
        "à l'époque des années",
        // Legal French, but longer than the 3 words the hint allows
        "au cours des années",
        "dans le courant des années",
        "dans le cours des années",
        "en cours des années",
      ],
    ],
    [nt, "nombres-temps:hr9y3o", ["le matin", "en matinée", "au matin"], ["dans le matin", "ce matin", "avant midi", "tôt le matin", "les matins"]],
    [
      nt,
      "nombres-temps:wp4c0",
      ["le soir", "en soirée", "au soir"],
      [
        "dans le soir",
        "chaque soir",
        "ce soir",
        "le soir venu",
        "à la nuit tombée",
        "tard le soir",
        // Legal French, but longer than the 2 words the hint allows
        "dans la soirée",
        "au cours de la soirée",
        "en cours de soirée",
        "dans le courant de la soirée",
        "pendant la soirée",
        "durant la soirée",
      ],
    ],
    [nt, "nombres-temps:a4zsto", ["par mois", "le mois", "chaque mois", "tous les mois"], ["par le mois", "dans le mois", "chaque début de mois", "tous les mois de l'année"]],
    [te, "temps-expr:1t5wpfd", ["Désormais", "Dorénavant", "Maintenant"], ["Depuis maintenant"]],
    [
      te,
      "temps-expr:k5p9tg",
      [
        "Désormais",
        "Dorénavant",
        "À compter d'aujourd'hui",
        "À compter de maintenant",
        "À dater d'aujourd'hui",
        "Maintenant",
        "À présent",
      ],
      [
        "Depuis maintenant",
        "Depuis peu",
        "Depuis aujourd'hui",
        "À partir de cet instant",
        "À compter de cet instant",
        "Dès cet instant",
        // Legal or attested, but excluded by the hint (no noun but « jour », at most 3 words with « présent »)
        "À compter de la date de ce jour",
        "À partir du jour présent",
        "À partir d'à présent",
      ],
    ],
    [nt, "nombres-temps:xh2d79", ["midi et demi", "midi et demie", "midi trente"], ["midi et demis", "douze heures trente", "midi 30"]],
    [
      te,
      "temps-expr:14xtnt5",
      [
        "L'année dernière, nous sommes restés deux semaines en Corse.",
        "L'année dernière, nous sommes restés en Corse deux semaines.",
        "L'année dernière nous sommes restés deux semaines en Corse.",
        "L'année dernière nous sommes restés en Corse deux semaines.",
      ],
      // Legal French, but the hint now fixes the opening « L'année dernière, nous sommes restés »
      [
        "En Corse nous sommes restés deux semaines l'année dernière.",
        "En Corse, nous sommes restés deux semaines l'année dernière.",
        "Nous sommes restés deux semaines en Corse l'année dernière.",
        "Nous sommes restés, l'année dernière, deux semaines en Corse.",
        "Nous sommes restés deux semaines, l'année dernière, en Corse.",
        "Nous sommes restés deux semaines l'année dernière en Corse.",
        // Legal emphatic commas (OQLF 23405), but the hint only allows one after the opening phrase
        "L'année dernière, nous sommes restés en Corse, deux semaines.",
        "L'année dernière nous sommes restés en Corse, deux semaines.",
        "L'année dernière, nous sommes restés deux semaines, en Corse.",
        "L'année dernière nous sommes restés deux semaines, en Corse.",
        "L'année dernière, nous sommes restés, deux semaines, en Corse.",
        "L'année dernière, nous sommes restés depuis deux semaines en Corse.",
      ],
    ],
    [
      te,
      "temps-expr:yoxptn",
      [
        "Je travaille dans cette entreprise depuis cinq ans.",
        "Je travaille depuis cinq ans dans cette entreprise.",
        "Depuis cinq ans, je travaille dans cette entreprise.",
        "Depuis cinq ans je travaille dans cette entreprise.",
        "Dans cette entreprise, je travaille depuis cinq ans.",
        "Dans cette entreprise je travaille depuis cinq ans.",
      ],
      [
        "Je travaille dans cette entreprise il y a cinq ans.",
        "Depuis cinq ans, dans cette entreprise, je travaille.",
        // Legal French (OQLF 23405), but the hint only allows a comma after an opening phrase
        "Je travaille, depuis cinq ans, dans cette entreprise.",
        "Je travaille, dans cette entreprise, depuis cinq ans.",
        "Je travaille dans cette entreprise, depuis cinq ans.",
        "Je travaille depuis cinq ans, dans cette entreprise.",
        "Depuis cinq ans, je travaille, dans cette entreprise.",
        "Dans cette entreprise, je travaille, depuis cinq ans.",
      ],
    ],
    [te, "temps-expr:190asz7", ["il y a", "voilà", "voici"], ["dans", "depuis", "cela fait"]],
    [te, "temps-expr:12wwj93", ["il y a", "voilà", "voici"], ["depuis", "avant", "cela fait"]],
    [nt, "nombres-temps:nlq670", ["à midi", "à douze heures"], ["à midi heures", "midi heures", "le midi", "vers midi", "à midi précis"]],
    [
      te,
      "temps-expr:9l617o",
      [
        "trois semaines plus tard",
        "trois semaines après",
        "après trois semaines",
        "au bout de trois semaines",
      ],
      [
        "dans trois semaines",
        "trois semaines après les épreuves",
        "trois semaines après cela",
        // Legal French, but excluded by the hint (no « passé », a prepositional phrase must use « bout »)
        "passé trois semaines",
        "au terme de trois semaines",
        "à l'issue de trois semaines",
        "à la fin de trois semaines",
      ],
    ],
    [te, "temps-expr:1w3ckq8", ["Depuis que"], ["Depuis", "Depuis le moment où", "Depuis le jour où", "Maintenant que"]],
    [te, "temps-expr:1wqdwqm", ["Depuis que"], ["Depuis", "Depuis le moment où", "Depuis le jour où", "Maintenant que"]],
    [te, "temps-expr:1713xfe", ["plus tard", "après"], ["après sa parution", "après 2020", "ultérieurement"]],
    [te, "temps-expr:1ul1flb", ["plus tôt", "avant", "auparavant"], ["avant sa réouverture", "avant cela", "antérieurement"]],
    [
      te,
      "temps-expr:tjpymo",
      ["six mois plus tôt", "six mois avant", "six mois auparavant"],
      ["six mois à l'avance", "six mois avant la réouverture", "six mois antérieurement"],
    ],
    [te, "temps-expr:8nzthq", ["Depuis combien de temps", "Depuis combien d'années"], ["Depuis combien de mois", "Depuis combien de trimestres", "Depuis quand"]],
    [
      te,
      "temps-expr:1158w50",
      ["J'en ai pour dix minutes environ.", "J'en ai pour environ dix minutes.", "J'en ai environ pour dix minutes."],
      ["J'en ai pour dix minutes environ avec ce réglage.", "J'en ai pour dix minutes, environ."],
    ],
    [
      te,
      "temps-expr:1ltsnwz",
      [
        "Depuis que j'ai arrêté le café le soir, je dors beaucoup mieux.",
        "Depuis que j'ai arrêté le café le soir je dors beaucoup mieux.",
        "Je dors beaucoup mieux depuis que j'ai arrêté le café le soir.",
        "Je dors beaucoup mieux, depuis que j'ai arrêté le café le soir.",
      ],
      [
        "Depuis j'ai arrêté le café le soir, je dors beaucoup mieux.",
        // Legal French, but the hint keeps each clause in one piece with a comma only between them
        "Je dors, depuis que j'ai arrêté le café le soir, beaucoup mieux.",
        "Depuis que j'ai arrêté le café, le soir, je dors beaucoup mieux.",
      ],
    ],
    [
      nt,
      "nombres-temps:12v9bbx",
      ["tous les deux jours", "tous les 2 jours", "un jour sur deux", "1 jour sur 2"],
      [
        "chaque deux jours",
        "une fois tous les deux jours",
        "de deux jours l'un",
        // Legal French, but excluded by the hint (keep « deux » and « jour(s) », no « intervalle »)
        "une journée sur deux",
        "un jour oui, un jour non",
        "à deux jours d'intervalle",
      ],
    ],
    // Round 4: legal emphatic commas or added words that the visible hint now rules out
    [
      te,
      "temps-expr:1gsvg6u",
      ["Ça fait cinq ans que j'habite dans ce quartier.", "Cela fait cinq ans que j'habite dans ce quartier."],
      ["Ça fait cinq ans que j'habite, dans ce quartier.", "Dans ce quartier, ça fait cinq ans que j'habite."],
    ],
    [
      te,
      "temps-expr:193r2qh",
      [
        "Ça faisait vingt minutes que nous attendions le bus quand l'averse a commencé.",
        "Cela faisait vingt minutes que nous attendions le bus, quand l'averse a commencé.",
      ],
      ["Quand l'averse a commencé, ça faisait vingt minutes que nous attendions le bus."],
    ],
    [te, "temps-expr:195t0il", ["Voilà deux ans qu'il a quitté Marseille."], ["Voilà 2 ans qu'il a quitté Marseille."]],
    [
      te,
      "temps-expr:rccdv2",
      [
        "À partir de maintenant, la médiathèque ouvre aussi le dimanche matin.",
        "À partir de maintenant la médiathèque ouvre aussi le dimanche matin.",
      ],
      ["À partir de maintenant, la médiathèque ouvre aussi, le dimanche matin."],
    ],
    [
      nt,
      "nombres-temps:19tg2ct",
      ["Ce festival de musique a lieu au mois de juillet."],
      ["Ce festival de musique a lieu, au mois de juillet.", "Ce festival de musique a lieu au cours du mois de juillet."],
    ],
    [
      nt,
      "nombres-temps:1xrcd60",
      ["Je nage à la piscine tous les deux jours.", "Je nage à la piscine tous les 2 jours."],
      ["Je nage à la piscine, tous les deux jours."],
    ],
    [
      nt,
      "nombres-temps:yns2ec",
      ["Prenez la ligne quatre-vingt pour aller au port."],
      ["Prenez la ligne quatre-vingt, pour aller au port."],
    ],
    [
      nt,
      "nombres-temps:fhk06a",
      ["Le dernier métro passe à minuit et demi.", "Le dernier métro passe à minuit et demie."],
      ["Le dernier métro passe, à minuit et demi.", "À minuit et demi passe le dernier métro."],
    ],
    [
      nt,
      "nombres-temps:10q5f3z",
      ["Le dernier bus passe à minuit moins le quart."],
      ["Le dernier bus passe, à minuit moins le quart."],
    ],
    [nt, "nombres-temps:8cvoot", ["en retard"], ["plus tard", "trop tard", "avec retard"]],
  ];
  for (const [pt, id, rights, wrongs] of r3Cases) {
    const dr = drillById(pt, id);
    assert.equal(dr.k === "t" || dr.k === "f" || dr.k === "x", true, `${id} must be written`);
    if (dr.k === "t" || dr.k === "f" || dr.k === "x") {
      for (const ans of rights) assert.equal(gradeWritten(dr, ans).result, "right", `${id} must accept "${ans}"`);
      for (const bad of wrongs) assert.equal(gradeWritten(dr, bad).result, "wrong", `${id} must reject "${bad}"`);
    }
  }
  assert.match(drillById(te, "temps-expr:x09kf3").h ?? "", /动身之后至今/u);
  assert.match(
    drillById(te, "temps-expr:k5p9tg").h ?? "",
    /从今以后.*单个副词.*现在\s*\/\s*今天.*收尾.*除 jour 外不用名词，带 présent 的不超过 3 个词.*不再用 depuis，也不说「从此刻、这一刻起」/u,
  );
  assert.match(drillById(nt, "nombres-temps:nv27vi").h ?? "", /八十年代期间/u);
  assert.match(drillById(te, "temps-expr:1qwece3").h ?? "", /vivre/u);
  assert.match(drillById(te, "temps-expr:1w3ckq8").h ?? "", /自从……以来.*2 个词的连词/u);
  assert.match(drillById(nt, "nombres-temps:1vxm7e1").h ?? "", /不加表持续的介词/u);
  assert.doesNotMatch(drillById(nt, "nombres-temps:1vxm7e1").h ?? "", /2 个词/u);
  assert.match(drillById(nt, "nombres-temps:cawygr").h ?? "", /介词搭配/u);
  // R9 (round 2): legal readings that the visible hint, not the hidden translation, must rule out
  assert.match(drillById(nt, "nombres-temps:wp4c0").h ?? "", /不是「每晚」/u);
  assert.match(drillById(nt, "nombres-temps:hr9y3o").h ?? "", /不是「今早」或「每天早上」/u);
  assert.match(drillById(nt, "nombres-temps:c52y5p").h ?? "", /定冠词 le/u);
  assert.match(drillById(nt, "nombres-temps:19tg2ct").h ?? "", /à 的缩合形式/u);
  assert.match(drillById(nt, "nombres-temps:13jz88v").h ?? "", /名词 bouteille/u);
  assert.match(drillById(nt, "nombres-temps:8cvoot").h ?? "", /不用 avec/u);
  assert.match(drillById(nt, "nombres-temps:12v9bbx").h ?? "", /不另加 une fois/u);
  assert.doesNotMatch(drillById(nt, "nombres-temps:12v9bbx").h ?? "", /4 个词/u);
  assert.match(drillById(te, "temps-expr:8sy96n").h ?? "", /从现在算起/u);
  for (const id of ["temps-expr:10l0imd", "temps-expr:1qwece3", "temps-expr:punmz0", "temps-expr:8khyhg"]) {
    assert.match(drillById(te, id).h ?? "", /不用进行体短语/u, `${id} must rule out être en train de`);
    assert.doesNotMatch(drillById(te, id).h ?? "", /1 个词/u, `${id} must not spoil simple vs compound tense`);
  }

  // R3 & R9 (round 3): the visible hint closes the answer form, so open synonyms no longer need to be enumerated
  for (const [pt, id, closed] of [
    [te, "temps-expr:14xtnt5", /以 L'année dernière 开头，紧接 nous sommes restés；时长与地点先后不限，其余照抄；只有句首的 L'année dernière 后可以加逗号/u],
    [te, "temps-expr:9l617o", /保留原时长.*副词、介词或介词短语；不重复考试，不加其他词.*不用 passé.*须含 bout/u],
    [te, "temps-expr:1wqdwqm", /2 个词/u],
    [te, "temps-expr:1ltsnwz", /其余词语照抄，两部分各自词序不变、不拆开.*只有两部分之间可以加逗号/u],
    [te, "temps-expr:yoxptn", /其余词语不变.*句首、动词后或句末，动词不放句末；只有句首的时间或地点短语后可以加逗号/u],
    [te, "temps-expr:1713xfe", /1–2 个词的副词性说法，不加名词、代词或年份/u],
    [te, "temps-expr:1ul1flb", /1–2 个词的副词性说法，不加名词或代词/u],
    [te, "temps-expr:tjpymo", /保留原时长.*不用 avance，不加其他名词或代词/u],
    [te, "temps-expr:12wwj93", /不用 faire，不另加词/u],
    [te, "temps-expr:190asz7", /不用 faire，不另加词/u],
    [te, "temps-expr:8nzthq", /不用月、周、天作单位/u],
    [te, "temps-expr:1158w50", /不再提 ce réglage/u],
    [te, "temps-expr:x09kf3", /1 个介词/u],
    [nt, "nombres-temps:wp4c0", /共 2 个词，以原句名词 soir 或它的同根名词收尾；不是「每晚」「今晚」/u],
    [nt, "nombres-temps:nv27vi", /共 3 个词，保留 les années.*不用 courant.*不用「时代、时期」义的名词/u],
    [nt, "nombres-temps:hr9y3o", /2 个词，含表示「早上」的名词/u],
    [nt, "nombres-temps:a4zsto", /不是「当月之内一次」；保留名词 mois，以它收尾，不超过 3 个词/u],
    [nt, "nombres-temps:nlq670", /介词 à 不变.*不加副词/u],
    [nt, "nombres-temps:12v9bbx", /现代通行说法，保留数字「二」和名词 jour\(s\)，不用 intervalle/u],
    [nt, "nombres-temps:xh2d79", /全部用字母拼写/u],
  ] as const) {
    assert.match(drillById(pt, id).h ?? "", closed, `${id} hint must close the answer form`);
  }
  assert.doesNotMatch(drillById(te, "temps-expr:1w3ckq8").y, /必须改为/u);

  // R3 (round 4): a comma before or around a late adverbial is legal (OQLF 23405), so every transform drill must
  // state its comma rule, unless only a numeral inside the sentence is respelled.
  const numeralOnly = new Set(["nombres-temps:1n0cj1g", "nombres-temps:1k0fcj1"]);
  const transforms8c = [...te.drills, ...nt.drills].flatMap((d) => (d.k === "x" ? [d] : []));
  assert.equal(transforms8c.length, 15);
  for (const d of transforms8c) {
    const id = d.id ?? "";
    if (numeralOnly.has(id)) {
      assert.match(d.h ?? "", /把数字 \d+ 改写成法语拼写/u, `${id} must only respell the numeral`);
      continue;
    }
    assert.match(d.h ?? "", /逗号/u, `${id} hint must state its comma rule`);
    if (/不加逗号/u.test(d.h ?? "")) assert.ok(d.a.every((a) => !a.includes(",")), `${id} answers must follow the comma rule`);
  }
  // Explanations call the longer or comma-marked forms legal, only outside the hint
  for (const [pt, id] of [
    [nt, "nombres-temps:wp4c0"],
    [nt, "nombres-temps:nv27vi"],
    [te, "temps-expr:14xtnt5"],
    [te, "temps-expr:yoxptn"],
    [te, "temps-expr:1ltsnwz"],
    [te, "temps-expr:9l617o"],
  ] as const) {
    assert.match(drillById(pt, id).y, /合法，只是(?:超出本题限定|不合本题提示)/u, id);
  }

  // R4: no over-strong syntactic assertions in 1088f7a or te-pendant-duree
  const d1088f7a = drillById(nt, "nombres-temps:1088f7a");
  assert.equal(d1088f7a.k, "c");
  for (const reason of Object.values(d1088f7a.e ?? {})) {
    assert.doesNotMatch(reason, /不能再直接接|不接 chaque semaine/u, `1088f7a over-strong reason: ${reason}`);
  }
  const pendRule = te.rules.find((r) => r.id === "te-pendant-duree")!;
  assert.match(pendRule.text, /dernier\s*\/\s*prochain/u, "te-pendant-duree must note dernier/prochain exception");
  assert.match(pendRule.text, /tout le jour/u, "te-pendant-duree must note literary tout le jour");

  // R7 (round 2): te-pendant-an-annee-link genuinely judges counting an & jour + retains long form
  const teCov = JSON.parse(readFileSync("data/grammar/coverage/temps-expr.json", "utf8")) as {
    items: { id: string; claim: string; drills: { s: string }[] }[];
  };
  const anLink = teCov.items.find((it) => it.id === "te-pendant-an-annee-link")!;
  const anLinkStems = anLink.drills.map((d) => d.s);
  assert.ok(!anLinkStems.includes("J'ai fait mes études à Lyon pendant trois ans."), "1jukgk8 only tests pendant, must not be mapped");
  assert.ok(
    !anLinkStems.includes("L'hiver dernier, il a neigé sans interruption pendant trois jours."),
    "i603ov only tests pendant, must not be mapped",
  );
  const dCx1gdv = drillById(te, "temps-expr:cx1gdv");
  assert.equal(dCx1gdv.k, "f");
  assert.deepEqual(dCx1gdv.r, []);
  assert.equal(dCx1gdv.s.slice(...dCx1gdv.b), "deux ans et dix jours");
  assert.equal(gradeWritten(dCx1gdv, "deux ans et dix jours").result, "right");
  assert.equal(gradeWritten(dCx1gdv, "deux an et dix jour").result, "wrong");
  assert.ok(anLinkStems.includes(dCx1gdv.s));
  assert.ok(anLinkStems.includes(drillById(te, "temps-expr:1kvk9oh").s));

  // R25: te-depuis-neg-pc distinguishes cumulative record (PC) vs continuing habit (present)
  const negRule = te.rules.find((r) => r.id === "te-depuis-neg-pc")!;
  assert.match(negRule.text, /习惯/u);
  assert.match(teCov.items.find((it) => it.id === "te-depuis-neg-pas-pc")!.claim, /习惯/u);
  const dCv0ak6 = drillById(te, "temps-expr:cv0ak6");
  assert.equal(dCv0ak6.k, "c");
  assert.ok(!dCv0ak6.o.includes("n'annule jamais"), "R25: habitual present must not be listed as distractor");
  assert.match(dCv0ak6.h ?? "", /累计记录/u);

  // R26: no fabricated year words in à l'été prochain / à l'hiver suivant / à l'automne prochain translations
  const seasonRule = nt.rules.find((r) => r.id === "nt-month-year-season")!;
  for (const [fr, zh] of seasonRule.ex) {
    if (/prochain|suivant/u.test(fr)) assert.doesNotMatch(zh, /今年|明年|次年/u, `R26 fabricated year in ${fr} => ${zh}`);
  }
  assert.doesNotMatch(drillById(nt, "nombres-temps:1vie6tq").z, /明年|次年/u);
  assert.doesNotMatch(drillById(nt, "nombres-temps:1x4uv3a").z, /今年|明年/u);

  // R27: nt-clock-basic example uses logical minuit context with exact translation
  const clockEx2 = clockRule.ex[1];
  assert.match(clockEx2[0], /moins le quart.*à\} midi.*onze heures.*et demie.*avant minuit/u);
  assert.doesNotMatch(clockEx2[1], /到达/u);
});

test("C7 provenance: accepts only legacy and T1-new closed rosters with strict candidate & decision coupling", () => {
  const withDecision = (
    f: Fixture,
    positions: Record<string, string>,
    cands: string[] = f.contract.candidates.map((c) => c.id),
  ) => {
    (f.contract.decisions as unknown[]).push({
      id: "D1",
      topic: "示例裁决",
      positions,
      ruling: "采纳条件仲裁结论，保留现行规则",
      reason: "Fable 条件裁决只记入裁决与理由，不新增字段或名册条目。",
      items: ["ask-where"],
      candidates: cands,
    });
  };

  const newFixture = () => {
    const f = fixture();
    const candidates = [
      { by: "astra", id: "A-01", text: "询问地点" },
      { by: "neon", id: "N-01", text: "询问地点" },
      { by: "opus", id: "O-01", text: "询问地点" },
    ];
    f.contract.listers = [
      { model: "astra", mode: "draft-author" },
      { model: "neon", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ];
    f.contract.candidates = candidates;
    f.item.from = candidates.map((c) => c.id);
    return f;
  };

  // Positive: legacy roster (fable/astra/opus) with decision
  {
    const f = fixture();
    withDecision(f, { fable: "主讲规则", astra: "同意主讲" });
    assert.deepEqual(f.check(), []);
  }

  // Positive: new roster (astra/neon/opus) with Fable arbitration recorded only in ruling/reason
  {
    const f = newFixture();
    withDecision(f, { astra: "归入常规层", neon: "改为辨认层", opus: "同意常规层" });
    assert.deepEqual(f.check(), []);
  }

  const expectError = (label: string, build: () => Fixture, pattern: RegExp) => {
    const f = build();
    const errs = f.check();
    assert.ok(
      errs.some((e) => pattern.test(e)),
      `${label}: expected ${pattern}, got:\n${errs.join("\n")}`,
    );
  };

  // Wrong order (legacy & new)
  expectError(
    "legacy wrong order",
    () => {
      const f = fixture();
      f.contract.listers = [
        { model: "astra", mode: "saw-draft" },
        { model: "fable", mode: "draft-author" },
        { model: "opus", mode: "saw-draft" },
      ];
      return f;
    },
    /listers: unexpected provenance/,
  );
  expectError(
    "new wrong order",
    () => {
      const f = newFixture();
      f.contract.listers = [
        { model: "neon", mode: "saw-draft" },
        { model: "astra", mode: "draft-author" },
        { model: "opus", mode: "saw-draft" },
      ];
      return f;
    },
    /listers: unexpected provenance/,
  );

  // Wrong mode (legacy & new)
  expectError(
    "legacy wrong mode",
    () => {
      const f = fixture();
      f.contract.listers[0].mode = "saw-draft";
      return f;
    },
    /listers: unexpected provenance/,
  );
  expectError(
    "new wrong mode",
    () => {
      const f = newFixture();
      f.contract.listers[1].mode = "draft-author";
      return f;
    },
    /listers: unexpected provenance/,
  );

  // Missing lister in listers (no fallback to legacy)
  expectError(
    "listers missing third member",
    () => {
      const f = newFixture();
      f.contract.listers = f.contract.listers.slice(0, 2);
      return f;
    },
    /listers: expected three listers/,
  );

  // Mixed rosters & unknown model (no fallback, no free strings)
  expectError(
    "mixed fable + neon + opus",
    () => {
      const f = newFixture();
      f.contract.listers = [
        { model: "fable", mode: "draft-author" },
        { model: "neon", mode: "saw-draft" },
        { model: "opus", mode: "saw-draft" },
      ];
      return f;
    },
    /listers: unexpected provenance/,
  );
  expectError(
    "mixed astra + fable + opus",
    () => {
      const f = fixture();
      f.contract.listers = [
        { model: "astra", mode: "draft-author" },
        { model: "fable", mode: "saw-draft" },
        { model: "opus", mode: "saw-draft" },
      ];
      return f;
    },
    /listers: unexpected provenance/,
  );
  expectError(
    "free string unknown model",
    () => {
      const f = newFixture();
      f.contract.listers[1].model = "gemini";
      return f;
    },
    /listers: unexpected provenance/,
  );

  // Missing lister in candidates (legacy & new)
  expectError(
    "legacy missing opus candidate",
    () => {
      const f = fixture();
      f.contract.candidates = f.contract.candidates.filter((c) => c.by !== "opus");
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidates: missing lister \(got "opus"\)/,
  );
  expectError(
    "new missing neon candidate",
    () => {
      const f = newFixture();
      f.contract.candidates = f.contract.candidates.filter((c) => c.by !== "neon");
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidates: missing lister \(got "neon"\)/,
  );

  // Wrong prefix (legacy & new)
  expectError(
    "legacy wrong prefix",
    () => {
      const f = fixture();
      f.contract.candidates.push({ by: "astra", id: "F-02", text: "错误前缀" });
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidate: invalid nomination/,
  );
  expectError(
    "new wrong prefix",
    () => {
      const f = newFixture();
      f.contract.candidates.push({ by: "neon", id: "A-02", text: "错误前缀" });
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidate: invalid nomination/,
  );

  // Cross-roster contamination: F-/fable in new roster, N-/neon in legacy roster
  expectError(
    "new roster rejects fable candidate",
    () => {
      const f = newFixture();
      f.contract.candidates.push({ by: "fable", id: "F-01", text: "跨名册" });
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidate: invalid nomination/,
  );
  expectError(
    "new roster rejects F- prefix on astra",
    () => {
      const f = newFixture();
      f.contract.candidates.push({ by: "astra", id: "F-02", text: "旧前缀" });
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidate: invalid nomination/,
  );
  expectError(
    "legacy roster rejects neon candidate",
    () => {
      const f = fixture();
      f.contract.candidates.push({ by: "neon", id: "N-01", text: "跨名册" });
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidate: invalid nomination/,
  );
  expectError(
    "legacy roster rejects N- prefix on astra",
    () => {
      const f = fixture();
      f.contract.candidates.push({ by: "astra", id: "N-02", text: "新前缀" });
      f.item.from = f.contract.candidates.map((c) => c.id);
      return f;
    },
    /candidate: invalid nomination/,
  );

  // Decision positions: non-roster keys (legacy & new)
  expectError(
    "new roster rejects fable in decision.positions",
    () => {
      const f = newFixture();
      withDecision(f, { astra: "立场一", neon: "立场二", fable: "裁决方不能进 positions" });
      return f;
    },
    /decision\.positions\.fable: unknown key/,
  );
  expectError(
    "legacy roster rejects neon in decision.positions",
    () => {
      const f = fixture();
      withDecision(f, { fable: "立场一", astra: "立场二", neon: "新名册成员不能进旧清单" });
      return f;
    },
    /decision\.positions\.neon: unknown key/,
  );
  expectError(
    "new roster rejects unknown decision.positions key",
    () => {
      const f = newFixture();
      withDecision(f, { astra: "立场一", claude: "自由字符串" });
      return f;
    },
    /decision\.positions\.claude: unknown key/,
  );

  // Decision positions: fewer than 2 non-empty positions (legacy & new)
  expectError(
    "legacy roster rejects single decision position",
    () => {
      const f = fixture();
      withDecision(f, { fable: "仅一方立场" });
      return f;
    },
    /decision\.positions: expected two positions/,
  );
  expectError(
    "new roster rejects single decision position",
    () => {
      const f = newFixture();
      withDecision(f, { astra: "仅一方立场" });
      return f;
    },
    /decision\.positions: expected two positions/,
  );
  expectError(
    "new roster rejects empty decision position value",
    () => {
      const f = newFixture();
      withDecision(f, { astra: "立场一", neon: "   " });
      return f;
    },
    /decision\.positions: expected two positions/,
  );
});

test("syntax-6a coverage batch (negation, negation-nuances, restriction): T1-new roster, pools, drills, cross, R10, R17, register & variant regressions", () => {
  const BATCH_6A = ["negation", "negation-nuances", "restriction"] as const;
  const ALL_KINDS = ["condition", "blocker", "exception", "register", "boundary", "error"] as const;
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/u;
  const pointById = (id: string) => {
    const p = data.points.find((x) => x.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const drillById = (pt: GrammarPoint, id: string) => {
    const d = pt.drills.find((x) => x.id === id);
    assert.ok(d, `missing drill ${id}`);
    return d;
  };
  const writtenDrillById = (pt: GrammarPoint, id: string) => {
    const d = drillById(pt, id);
    assert.ok(d.k === "t" || d.k === "f" || d.k === "x", `expected written drill ${id}, got ${d.k}`);
    return d;
  };

  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  // 1. New T1 roster (astra/neon/opus), locked nomination pools, kinds, strengths, pitfalls, per-item mapping
  const pools6a: Record<(typeof BATCH_6A)[number], { a: number; n: number; o: number; items: number; must: number; pref: number; rec: number; decisions: number }> = {
    negation: { a: 15, n: 15, o: 10, items: 37, must: 28, pref: 2, rec: 7, decisions: 3 },
    "negation-nuances": { a: 13, n: 13, o: 9, items: 34, must: 17, pref: 4, rec: 13, decisions: 4 },
    restriction: { a: 10, n: 10, o: 6, items: 26, must: 16, pref: 2, rec: 8, decisions: 3 },
  };
  const ids = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  type Contract6a = {
    listers: { model: string; mode: string }[];
    candidates: { id: string; by: string; text: string }[];
    decisions: { id: string; topic: string; positions: Record<string, string>; ruling: string; items: string[]; candidates: string[] }[];
    items: {
      id: string;
      kind: string;
      strength: "must" | "preferred" | "recognize";
      rule: string;
      claim: string;
      from: string[];
      wrong?: string[];
      examples: string[];
      drills: { s: string; answer?: string; b?: [number, number] }[];
      cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
    }[];
  };

  const actualCross6a: Record<string, [string, ...string[]]> = {};
  const allCrossEndpoints = new Set<string>();
  for (const src of files) {
    const c = src.data as { items?: { cross?: { owner: { point: string }; peers: { point: string }[] } }[] } | undefined;
    for (const item of c?.items ?? []) {
      if (!item.cross) continue;
      const pts = [item.cross.owner.point, ...item.cross.peers.map((p) => p.point)];
      for (const a of pts) for (const b of pts) if (a !== b) allCrossEndpoints.add(`${a}->${b}`);
    }
  }

  for (const id of BATCH_6A) {
    const spec = pools6a[id];
    const c = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as Contract6a;
    assert.deepEqual(c.listers, [
      { model: "astra", mode: "draft-author" },
      { model: "neon", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ], `${id}: must use new T1 provenance roster`);
    assert.deepEqual(
      c.candidates.map((x) => x.id).sort(),
      [...ids("A-", spec.a), ...ids("N-", spec.n), ...ids("O-", spec.o)],
      `${id}: locked candidate pool`,
    );
    for (const cand of c.candidates) {
      assert.ok([...cand.text].length <= 40, `${id} candidate ${cand.id} > 40 chars: ${cand.text}`);
      assertPaired(cand.text, "（", "）");
      assertPaired(cand.text, "「", "」");
    }
    const usedCands = new Set(c.items.flatMap((i) => i.from));
    for (const cand of c.candidates) {
      assert.ok(usedCands.has(cand.id), `${id}: unclaimed candidate ${cand.id}`);
    }
    assert.equal(c.items.length, spec.items, `${id}: item count`);
    assert.equal(c.decisions.length, spec.decisions, `${id}: decision count`);
    for (const dec of c.decisions) {
      for (const k of Object.keys(dec.positions)) {
        assert.ok(["astra", "neon", "opus"].includes(k), `${id} ${dec.id}: non-roster key ${k}`);
      }
      assert.ok(Object.values(dec.positions).filter((v) => v.trim().length > 0).length >= 2, `${id} ${dec.id}: < 2 positions`);
    }
    const kinds = new Set(c.items.map((i) => i.kind));
    for (const k of ALL_KINDS) assert.ok(kinds.has(k), `${id}: missing kind ${k}`);
    assert.equal(c.items.filter((i) => i.strength === "must").length, spec.must, `${id}: must count`);
    assert.equal(c.items.filter((i) => i.strength === "preferred").length, spec.pref, `${id}: preferred count`);
    assert.equal(c.items.filter((i) => i.strength === "recognize").length, spec.rec, `${id}: recognize count`);

    for (const item of c.items) {
      assert.ok(item.examples.length >= 1, `${id}/${item.id}: missing examples`);
      assert.ok(item.drills.length >= 1, `${id}/${item.id}: missing drills`);
      if (item.kind === "error") {
        assert.equal(item.strength, "must", `${id}/${item.id}: error item must be must`);
        assert.ok(Array.isArray(item.wrong) && item.wrong.length >= 1, `${id}/${item.id}: error item missing wrong`);
      } else {
        assert.equal(item.wrong, undefined, `${id}/${item.id}: non-error item must not set wrong`);
      }
      if (item.cross) {
        const sig: [string, ...string[]] = [
          `${item.cross.owner.point}#${item.cross.owner.rule}`,
          ...item.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross6a[item.cross.topic]) {
          assert.deepEqual(actualCross6a[item.cross.topic], sig, `inconsistent 6a cross ${item.cross.topic}`);
        } else {
          actualCross6a[item.cross.topic] = sig;
        }
      }
    }
  }

  // 2. Exact cross-topic signatures (all 35 topics) & related <= 12
  const expectedCross6a: Record<string, [string, ...string[]]> = {
    "adv-neg-inf-order": ["adverbes#adv-position-inf-neg", "negation#neg-infinitive"],
    "adv-neg-simple-scope": ["adverbes#adv-position-inf-neg", "negation#neg-simple-tense"],
    "aucun-indef-neg-det": ["indefinis#indef-aucun-personne-rien", "negation#neg-personne-aucun-pos"],
    "il-ny-a-que-qui-focus": ["restriction#rest-subject-seul", "mise-en-relief#mr-other-focus"],
    "imperatif-neg-pronouns": ["imperatif#neg-pronoun", "double-pronoms#dp-imperatif-neg", "negation#neg-imperative"],
    "literary-ne-without-pas": ["negation-nuances#nn-ne-alone", "participe-present#ppres-neg-pronouns"],
    "ne-expletif-bridge-link": ["negation-nuances#nn-ne-expletif-subj", "negation#neg-expletif-bridge"],
    "ne-expletif-comparatif": [
      "comparaison-nuances#cn-ne-expletif-le",
      "negation-nuances#nn-ne-expletif-comp-bound",
      "subj-indicatif#mood-ne-expletif",
    ],
    "ne-expletif-subj": [
      "subj-indicatif#mood-ne-expletif",
      "anteriorite#ant-avant-ne-expletif",
      "but#but-de-peur-crainte",
      "negation-nuances#nn-ne-expletif-subj",
      "subjonctif#subj-b2-conjs",
    ],
    "ne-pas-que-not-only": ["negation-nuances#nn-pas-que", "restriction#rest-sans-ni-and-combos"],
    "ne-plus-que-restrictive": ["restriction#rest-sans-ni-and-combos", "comparatif#comp-plus-de-num"],
    "ne-que-keeps-article": ["restriction#rest-ne-que-article", "articles-nuances#art-neg-keep"],
    "ne-que-restriction-bridge": ["restriction#rest-ne-que-pos", "negation#neg-que-ni-bridge"],
    "neg-article-de-negation": ["partitif#negation-de", "negation#neg-article-de"],
    "neg-combos-sans-elliptic": ["negation-nuances#nn-chain-position", "indefinis#indef-neg-position-combos"],
    "neg-compound-tense": ["negation#neg-compound-tense", "passe-compose#pc-word-order"],
    "neg-question-si": ["negation#neg-replies-si-nonplus", "interrogation#int-neg-question-si"],
    "negation-chain-combos": ["negation-nuances#nn-chain-position", "negation#neg-chain-and-encore"],
    "negation-clitic-order": ["negation#neg-pronoun-order", "pronoms-objet#obj-place-simple-compound", "y-en#yen-position-neg"],
    "ni-ni-article": ["restriction#rest-ni-ni-article", "articles-nuances#art-zero-structures"],
    "ni-ni-definite-keep": ["restriction#rest-ni-ni-article", "articles-nuances#art-ni-definite-keep"],
    "ni-ni-double-negation-bridge": ["restriction#rest-ni-ni-basic", "negation#neg-que-ni-bridge"],
    "nulle-part-compound-order": ["lieu#lieu-nulle-part", "negation-nuances#nn-chain-position"],
    "nulle-part-negation": ["negation#neg-personne-aucun-pos", "lieu#lieu-nulle-part"],
    "pas-de-ni-de-vs-ni-ni": ["negation-nuances#nn-pas-de-ni-de", "restriction#rest-ni-ni-article"],
    "personne-rien-subject-neg": ["negation#neg-subject-neg", "indefinis#indef-aucun-personne-rien"],
    "plus-pronunciation": ["negation-nuances#nn-plus-pronunciation", "comparatif#comp-plus-pron"],
    "register-keep-ne": ["negation-nuances#nn-register-ne", "registre-inversion#ri-register-upgrade"],
    "restrictive-relative-mood": ["restriction#rest-il-ny-a-que-mood", "relatifs#rel-mood-boundary", "subj-indicatif#mood-relative-subj"],
    "rien-personne-compound-pos": ["negation#neg-personne-aucun-pos", "indefinis#indef-neg-position-combos"],
    "sans-article-exceptions": ["articles-nuances#art-sans-modified", "negation-nuances#nn-sans-neg", "prepositions#prep-sans-compound"],
    "sans-plus-infinitive": ["negation#neg-infinitive", "negation-nuances#nn-sans-neg"],
    "sans-que-expletive-ne": [
      "subj-indicatif#mood-ne-expletif",
      "negation-nuances#nn-sans-neg",
      "opposition-concession#oc-sans-que",
    ],
    "seul-focus-emphasis": ["restriction#rest-subject-seul", "mise-en-relief#mr-other-focus"],
    "spoken-ne-omission-bridge": ["negation-nuances#nn-register-ne", "negation#neg-register-ne"],
  };
  assert.deepEqual(actualCross6a, expectedCross6a);

  for (const [pid, added] of [
    ["negation", ["interrogation", "y-en", "imperatif", "double-pronoms", "adverbes", "lieu", "indefinis"]],
    ["negation-nuances", ["registre-inversion", "articles-nuances", "lieu", "participe-present", "comparatif"]],
    ["restriction", ["comparatif", "subj-indicatif"]],
    ["comparatif", ["negation-nuances", "restriction"]],
    ["subjonctif", ["negation-nuances"]],
    ["subj-indicatif", ["negation-nuances", "restriction", "relatifs"]],
    ["adverbes", ["negation"]],
    ["relatifs", ["restriction", "subj-indicatif"]],
    ["participe-present", ["negation-nuances"]],
    ["mise-en-relief", ["restriction"]],
  ] as const) {
    const rel = pointById(pid).related ?? [];
    assert.ok(rel.length <= 12, `${pid}: related length ${rel.length} > 12`);
    for (const target of added) {
      assert.ok(rel.includes(target), `${pid}: missing 6a related edge ${target}`);
      assert.ok(allCrossEndpoints.has(`${pid}->${target}`), `${pid}: unused 6a related edge ${target}`);
    }
  }
  // adverbes tail-append order preserved (negation inserted before registre-inversion)
  const advRel = pointById("adverbes").related ?? [];
  assert.ok(advRel.indexOf("negation") >= 0 && advRel.indexOf("negation") < advRel.indexOf("registre-inversion"));

  // 3. New drills file: 100..150 retained, kind ratios, [form, reason], personLeak, per-rule >= 3, pure French ex
  const raw6a = JSON.parse(readFileSync("data/grammar/new-drills/coverage-syntax-6a.json", "utf8")) as {
    drills: Record<
      string,
      { k?: string; s?: string; q?: string; x?: [string, string][]; r?: string[]; a?: string[]; y?: string; h?: string; z?: string; g?: string }[]
    >;
  };
  let totalNew = 0;
  let personChecked = 0;
  for (const id of BATCH_6A) {
    const pt = pointById(id);
    const list = raw6a.drills[id] ?? [];
    totalNew += list.length;
    const byKind = { c: 0, t: 0, f: 0, x: 0, o: 0 };
    let okFix = 0;
    for (const d of list) {
      const k = (d.k ?? "c") as keyof typeof byKind;
      byKind[k]++;
      if (k === "f" && Array.isArray(d.r) && d.r.length === 0) okFix++;
      for (const f of ["y", "h", "z"] as const) {
        if (d[f]) assert.doesNotMatch(d[f]!, ABS_RE, `${id} new drill ${f} has ABS_RE: ${d[f]}`);
      }
      if (k === "c") {
        assert.ok(Array.isArray(d.x) && d.x.length >= 2, `${id}: choice needs >= 2 x tuples: ${d.s}`);
        for (const pair of d.x) {
          assert.ok(Array.isArray(pair) && pair.length === 2 && pair[1].trim().length > 0, `${id}: bad x tuple in ${d.s}`);
          assert.doesNotMatch(pair[1], ABS_RE, `${id}: distractor reason has ABS_RE: ${pair[1]}`);
        }
        const plain = (d.s ?? "").replace(/[[\]{}]/g, "");
        const built = pt.drills.find((x) => x.k === "c" && x.s === plain);
        assert.ok(built && built.k === "c", `${id}: missing built choice drill ${plain}`);
        const ans = built.s.slice(built.b[0], built.b[1]);
        for (const opt of built.o) {
          if (opt === ans) continue;
          assert.ok(built.e?.[opt]?.trim(), `${id}: built distractor ${opt} missing e in ${built.s}`);
          if (built.g !== "rest-ni-subject-agree" && !/il n'y a que (?:moi|toi|nous|vous) qui/i.test(built.s)) {
            assert.equal(personLeak(ans, opt), null, `${id}: person-only distractor ${opt} in ${built.s}`);
            personChecked++;
          }
        }
      }
    }
    assert.ok(byKind.c >= 20, `${id}: new choice ${byKind.c} < 20`);
    assert.ok(byKind.t >= 2, `${id}: new typed ${byKind.t} < 2`);
    assert.ok(byKind.f >= 10, `${id}: new fix ${byKind.f} < 10`);
    assert.ok(okFix * 3 >= byKind.f && okFix * 3 <= byKind.f * 2, `${id}: new okFix ${okFix}/${byKind.f} out of [1/3, 2/3]`);
    const ptC = pt.drills.filter((d) => d.k === "c").length;
    const ptT = pt.drills.filter((d) => d.k === "t").length;
    const ptF = pt.drills.filter((d) => d.k === "f");
    const ptFOk = ptF.filter((d) => d.k === "f" && d.r.length === 0).length;
    const ptFErr = ptF.length - ptFOk;
    assert.ok(ptC >= 10, `${id}: total choice ${ptC} < 10`);
    assert.ok(ptT >= 4, `${id}: total typed ${ptT} < 4`);
    assert.ok(ptF.length >= 5 && ptFOk >= 2 && ptFErr >= 2, `${id}: total fix ${ptF.length} (ok ${ptFOk}, err ${ptFErr})`);
    assert.ok(pt.drills.length >= 30 && pt.drills.length >= 3 * (pt.rules.length + pt.traps.length), `${id}: total drills floor`);
    for (const r of pt.rules) {
      const ruleDrills = pt.drills.filter((d) => d.g === r.id);
      assert.ok(ruleDrills.length >= 3, `${id}/${r.id}: only ${ruleDrills.length} drills (< 3)`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}/${r.id}: ex length ${r.ex.length}`);
      for (const [fr] of r.ex) {
        assert.doesNotMatch(fr, /\p{Script=Han}|↔|[（）]/u, `${id}/${r.id}: non-French in ex: ${fr}`);
      }
    }
  }
  assert.equal(totalNew, 150, `6a total new drills=${totalNew}`);
  assert.ok(totalNew >= 100 && totalNew <= 150, `6a total new drills ${totalNew} out of [100, 150]`);
  assert.ok(personChecked >= 150, `6a person-leak checked ${personChecked} distractors`);

  // 4. R10: negation:15osj2i & negation:l05pwj keep original IDs, space before '!', entries/2.json synced
  const negPt = pointById("negation");
  const nnPt = pointById("negation-nuances");
  const restPt = pointById("restriction");

  const dGasp = drillById(negPt, "negation:15osj2i");
  assert.equal(dGasp.k, "o");
  assert.equal(dGasp.s, "Ne gaspille pas l'eau !");
  assert.equal(dGasp.g, "neg-imperative");
  const dChance = drillById(negPt, "negation:l05pwj");
  assert.equal(dChance.k, "o");
  assert.equal(dChance.s, "Tu n'as pas de chance !");
  assert.equal(dChance.g, "neg-article-de");
  const shard2 = readFileSync("public/atlas/entries/2.json", "utf8");
  assert.ok(shard2.includes("Tu n'as pas de chance !"), "entries/2.json must contain spaced chance example");
  assert.ok(!shard2.includes("Tu n'as pas de chance!"), "entries/2.json must not contain unspaced chance!");

  // 5. R17: negation-nuances:5a93wx aligned with lieu D-L01 + sprint gs-72/gs-73 why calibrated
  const dR17 = drillById(nnPt, "negation-nuances:5a93wx");
  assert.equal(dR17.k, "c");
  assert.equal(dR17.s, "Pendant toute la grève des transports, nous ne sommes allés nulle part.");
  assert.equal(dR17.s.slice(dR17.b[0], dR17.b[1]), "allés nulle part");
  assert.ok(!dR17.o.includes("nulle part allés"), "5a93wx must not penalize literary mid-position nulle part allés");
  assert.ok(dR17.o.includes("allés nul part"), "5a93wx must use ungrammatical distractor allés nul part");
  const gs72 = GRAMMAR_SPRINT_BANK.find((x) => x.id === "gs-72");
  const gs73 = GRAMMAR_SPRINT_BANK.find((x) => x.id === "gs-73");
  assert.ok(gs72 && /可选/u.test(gs72.why), "gs-72 why must mark expletive ne as optional");
  assert.ok(gs73 && /能力|无法|不能/u.test(gs73.why), "gs-73 why must note conditional ne saurait ability meaning");

  // 6. Six register drills no longer penalize spoken ne-omission without explicit written-register anchor
  for (const [pt, id, forbidden] of [
    [negPt, "negation:2laurl", "ai trouvé personne"],
    [negPt, "negation:3g78nr", "personne a répondu"],
    [negPt, "negation:1n1wnsz", "rien marche"],
    [restPt, "restriction:1wy8soz", "parlent"],
    [restPt, "restriction:lybr2a", "avons vu"],
    [restPt, "restriction:spf2z4", "veut"],
  ] as const) {
    const d = drillById(pt, id);
    assert.equal(d.k, "c");
    assert.ok(!d.o.includes(forbidden), `${id} must not use unanchored spoken ne-omission distractor '${forbidden}'`);
  }
  for (const id of ["restriction:1wy8soz", "restriction:lybr2a", "restriction:spf2z4"]) {
    const d = drillById(restPt, id);
    assert.match(d.h ?? "", /规范书面语/u, `${id} hint must anchor formal written register`);
  }

  // 7. restriction:cigty8 real gradeWritten: accepts all 4 order x number combinations & rejects invalid forms
  const cig = writtenDrillById(restPt, "restriction:cigty8");
  for (const ok of [
    "Ni Paul ni Marie ne viendront.",
    "Ni Paul ni Marie ne viendra.",
    "Ni Marie ni Paul ne viendront.",
    "Ni Marie ni Paul ne viendra.",
  ]) {
    assert.equal(gradeWritten(cig, ok).result, "right", `cigty8 must accept '${ok}'`);
  }
  for (const bad of ["Ni Paul ni Marie viendront.", "Pas Paul ni Marie ne viendront.", "Ni Paul ni Marie ne viendront pas."]) {
    assert.equal(gradeWritten(cig, bad).result, "wrong", `cigty8 must reject '${bad}'`);
  }

  // 8. negation-nuances:1xq1nxj migrated & aligned with OQLF/TLFi and comparatif#comp-plus-pron (en plus / de plus allow /plys/ and /ply/)
  const changes6a = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as (
    | { from: string; to: string }
    | { from: string; retired: string }
  )[];
  const plusChange = changes6a.find((c) => c.from === "negation-nuances:1xq1nxj");
  assert.ok(plusChange && "to" in plusChange, "1xq1nxj must be migrated in drill-changes.json");
  const dPlus = drillById(nnPt, plusChange.to);
  assert.equal(dPlus.k, "c");
  assert.equal(dPlus.s.slice(dPlus.b[0], dPlus.b[1]), "/plys/ ou /ply/");
  assert.ok(nnPt.drillAliases?.[plusChange.to]?.includes("negation-nuances:1xq1nxj"), "1xq1nxj must be in drillAliases");
  assert.equal(skipped(nnPt, dPlus, new Set(["negation-nuances:1xq1nxj"])), true, "old gramSkip for 1xq1nxj must skip migrated drill");
  assert.doesNotMatch(dPlus.y ?? "", /读\s*s\s*就是肯定|不读\s*s\s*就是否定/u);

  // 9. Frozen hits & LT baseline entries for all 3 6a points reduced to 0
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  const batchFrozen = frozen.filter(
    (f) => f.id.startsWith("negation:") || f.id.startsWith("negation-nuances:") || f.id.startsWith("restriction:"),
  );
  assert.equal(batchFrozen.length, 0, `expected 0 frozen hits for 6a, got ${batchFrozen.length}`);
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as {
    entries: { point: string }[];
  };
  const batchLt = ltBase.entries.filter(
    (e) => e.point === "negation" || e.point === "negation-nuances" || e.point === "restriction",
  );
  assert.equal(batchLt.length, 0, `expected 0 lt-baseline hits for 6a, got ${batchLt.length}`);

  // 10. Rework seq 1 regressions (R1-R13): legal answers right, counterexample distractors fixed, per-form ex+drills complete
  const findDrill = (pt: GrammarPoint, substr: string) => {
    const d = pt.drills.find((x) => x.s.includes(substr));
    assert.ok(d, `missing drill containing '${substr}' in ${pt.id}`);
    return d;
  };
  const covNeg = JSON.parse(readFileSync("data/grammar/coverage/negation.json", "utf8")) as Contract6a;
  const covNn = JSON.parse(readFileSync("data/grammar/coverage/negation-nuances.json", "utf8")) as Contract6a;
  const covRest = JSON.parse(readFileSync("data/grammar/coverage/restriction.json", "utf8")) as Contract6a;
  const itemOf = (c: Contract6a, id: string) => {
    const it = c.items.find((x) => x.id === id);
    assert.ok(it, `missing coverage item ${id}`);
    return it;
  };
  const hasExAndDrill = (c: Contract6a, itemId: string, re: RegExp, label: string) => {
    const it = itemOf(c, itemId);
    assert.ok(it.examples.some((ex) => re.test(ex)), `${itemId}: missing example for ${label}`);
    assert.ok(it.drills.some((d) => re.test(d.s)), `${itemId}: missing drill for ${label}`);
  };

  // R1: je ne puis pas is legal (Académie), never taught as forbidden or used as distractor
  const nnFixedRule = nnPt.rules.find((r) => r.id === "nn-ne-alone-fixed")!;
  assert.doesNotMatch(nnFixedRule.text, /固定单用\s*ne\s*不加\s*pas/u);
  assert.match(nnFixedRule.text, /加\s*pas\s*也合法/u);
  const dPuis = findDrill(nnPt, "Je ne puis accéder à votre demande.");
  assert.equal(dPuis.k, "c");
  assert.ok(!dPuis.o.includes("ne puis pas"), "11p3lgj must not penalize legal 'ne puis pas'");

  // R2: negation decide step 2 must not lump ni...ni into 3rd person singular
  assert.ok(negPt.decide && negPt.decide.length >= 2);
  assert.doesNotMatch(negPt.decide[1], /aucun[^？]*ni\s*…\s*ni[^？]*作主语/u);
  assert.match(negPt.decide[1], /ni\s*…\s*ni.*数与人称配合/u);

  // R3: nn-register-ne & neg-register-ne homophony only for on + vowel verb, paired accurately
  const nnRegRule = nnPt.rules.find((r) => r.id === "nn-register-ne")!;
  const negRegRule = negPt.rules.find((r) => r.id === "neg-register-ne")!;
  for (const r of [nnRegRule, negRegRule]) {
    assert.doesNotMatch(r.text, /il n'y a pas.*同音|ce n'est pas.*同音/u);
    assert.doesNotMatch(r.text, /on n'entend rien[^。；]*on a pas\s*(?:同音|相同)/u, `${r.id}: must not equate on n'entend rien with on a pas`);
    assert.match(r.text, /on n'a pas[^。；]*on a pas[^。；]*同音/u, `${r.id}: must pair on n'a pas with on a pas`);
    assert.match(r.text, /on n'entend rien[^。；]*on entend rien[^。；]*同音/u, `${r.id}: must pair on n'entend rien with on entend rien`);
  }

  // R4: five choice drills have visible cues excluding distractors
  const dPasTout = findDrill(nnPt, "n'a pas tout retenu");
  assert.equal(dPasTout.k, "c");
  assert.match(dPasTout.s, /se souvient des règles principales/u);
  const dDoute = findDrill(nnPt, "je ne doute pas que ce candidat ne réussisse");
  assert.equal(dDoute.k, "c");
  assert.match(dDoute.s, /remarquable/u);
  const dBus = findDrill(restPt, "ne dessert que le centre-ville");
  assert.equal(dBus.k, "c");
  assert.match(dBus.s, /cœur de la ville|sans arrêt en banlieue/u);
  const dColis = findDrill(restPt, "n'arrivera qu'en fin de semaine");
  assert.equal(dColis.k, "c");
  assert.match(dColis.s, /samedi/u);
  const dManuel = findDrill(restPt, "n'a consulté ni ce manuel ni cet article");
  assert.equal(dManuel.k, "c");
  assert.match(dManuel.s, /deux documents précis/u);

  // R5: negation contrast drill does not penalize un thé / de thé; nn-register-ne Il n'y a plus has full-room cue
  const dThe = findDrill(negPt, "Je ne prends pas du thé, mais du café le matin.");
  if (dThe.k === "c") {
    assert.ok(!dThe.o.includes("un thé") && !dThe.o.includes("de thé"));
  } else {
    assert.equal(dThe.k, "f");
    assert.deepEqual(dThe.r, []);
  }
  const dPlace = findDrill(nnPt, "Il n'y a plus de place");
  assert.equal(dPlace.k, "c");
  assert.match(dPlace.s, /complète/u);

  // R6: ne...plus seulement is grammatical with different meaning; 1u5uu9k & 190yib3 fixed
  const restCombosRule = restPt.rules.find((r) => r.id === "rest-sans-ni-and-combos")!;
  assert.match(restCombosRule.text, /ne\s*…\s*plus seulement/u);
  assert.ok(!restPt.drills.some((d) => d.s.includes("il ne reste plus seulement deux semaines")), "must not penalize valid ne...plus seulement");
  const dPleonasm = writtenDrillById(restPt, findDrill(restPt, "deux semaines avant la clôture").id!);
  assert.equal(gradeWritten(dPleonasm, "plus que").result, "right");
  assert.equal(gradeWritten(dPleonasm, "que").result, "right");
  const dStock = findDrill(restPt, "il ne reste plus que trois exemplaires en stock");
  assert.equal(dStock.k, "c");
  assert.match(dStock.s, /Presque tout a été vendu/u);
  assert.doesNotMatch(dStock.e?.["plus seulement"] ?? "", /已有\s*ne，不能与\s*seulement\s*叠用/u);

  // R7: written-register hints explicit for all ne-requiring drills (seq 1 + seq 2)
  for (const [pt, did] of [
    [nnPt, "negation-nuances:a2ofwj"],
    [restPt, "restriction:14pc7kv"],
    [restPt, "restriction:18s6jzl"],
    [restPt, "restriction:cigty8"],
    [restPt, "restriction:o0h81c"],
    [negPt, "negation:f8ffvy"],
    [nnPt, "negation-nuances:kqk4yu"],
    [restPt, "restriction:1x1nidn"],
    [restPt, "restriction:3arxre"],
    [negPt, "negation:lf5ejk"],
    [negPt, "negation:1r6nxl5"],
    [negPt, "negation:1te34b3"],
    [nnPt, "negation-nuances:m2b7ty"],
  ] as const) {
    assert.match(drillById(pt, did).h ?? "", /规范书面语/u, `${did} must anchor 规范书面语 in h`);
  }
  // Every new t/f/x drill in coverage-syntax-6a.json whose accepted answer contains ne/n' must explicitly require formal written register or ne in h or s
  const neTokenRe = /(?:^|[\s«"'(])(?:ne\s|n['’])/i;
  const regOrNeCueRe = /规范书面语|正式书面|书面语|保留\s*ne|写出\s*ne|补上\s*ne|用\s*ne|含\s*ne/u;
  for (const id of BATCH_6A) {
    const pt = pointById(id);
    for (const rawD of raw6a.drills[id] ?? []) {
      const k = rawD.k ?? "c";
      if (!["t", "f", "x"].includes(k)) continue;
      const plain = (rawD.s ?? "").replace(/[[\]{}]/g, "");
      const built = pt.drills.find((x) => (x.k === "x" ? k === "x" && x.q === rawD.q : x.k === k && x.s === plain));
      assert.ok(built, `${id}: missing built ${k} drill for ${plain || rawD.q}`);
      const answers = built.k === "f" ? built.r : built.k === "t" || built.k === "x" ? built.a : [];
      if (answers.some((ans) => neTokenRe.test(ans))) {
        assert.match(built.h ?? "", regOrNeCueRe, `${built.id}: new ${k} drill with ne/n' answer must explicitly anchor register or ne in h`);
      }
    }
  }
  const d130 = drillById(restPt, "restriction:130yzmi");
  assert.equal(d130.k, "c");
  assert.match(d130.e?.que ?? "", /省音/u);
  const d74 = drillById(restPt, "restriction:74zzko");
  assert.equal(d74.k, "c");
  assert.ok(!d74.o.includes("fait que d'arriver"), "74zzko must not penalize unanchored spoken ne-omission");

  // R8: written/transform drills accept legal variants & 1o8aqu9 registered in instructions.json
  const d70 = writtenDrillById(nnPt, "negation-nuances:70ivll");
  for (const ok of ["pas que", "pas seulement", "pas uniquement"]) {
    assert.equal(gradeWritten(d70, ok).result, "right", `70ivll must accept '${ok}'`);
  }
  const d1o8 = writtenDrillById(negPt, "negation:1o8aqu9");
  for (const ok of [
    "Non, je n'ai pas encore lu cet article.",
    "Non, je ne l'ai pas encore lu.",
    "Non, je n'ai toujours pas lu cet article.",
    "Non, je ne l'ai toujours pas lu.",
  ]) {
    assert.equal(gradeWritten(d1o8, ok).result, "right", `1o8aqu9 must accept '${ok}'`);
  }
  const instr = JSON.parse(readFileSync("data/grammar/checks/instructions.json", "utf8")) as Record<
    string,
    { cue: string; starts?: string; tense?: string; compound?: boolean; source?: string }
  >;
  assert.ok(instr["negation:1o8aqu9"]?.starts === "Non, je", "1o8aqu9 must be registered in instructions.json");
  assert.equal(gradeWritten(writtenDrillById(negPt, "negation:1m7u4r3"), "n'ouvraient pas").result, "right");
  assert.equal(gradeWritten(writtenDrillById(negPt, "negation:1aencvb"), "n'avait pas").result, "right");
  assert.equal(gradeWritten(writtenDrillById(restPt, "restriction:1wcm73m"), "n'ont fait que").result, "right");
  // R8 seq 2: 1xfxpag restricts to direct present indicative (excludes future/cond/imp) via h + instructions.json
  const d1xf = writtenDrillById(restPt, "restriction:1xfxpag");
  assert.equal(gradeWritten(d1xf, "n'avez qu'à").result, "right");
  for (const excluded of ["n'aurez qu'à", "n'auriez qu'à", "n'aviez qu'à"]) {
    assert.equal(gradeWritten(d1xf, excluded).result, "wrong", `1xfxpag must exclude '${excluded}' under present instruction`);
  }
  const i1xf = instr["restriction:1xfxpag"];
  assert.ok(i1xf && i1xf.tense === "pres" && i1xf.compound === false, "1xfxpag must register present tense in instructions.json");
  assert.ok((d1xf.h ?? "").includes(i1xf.cue), "1xfxpag h must contain registered instruction cue");
  assert.match(d1xf.h ?? "", /非委婉设想|不用设想/u, "1xfxpag h must exclude conditional suggestion");
  assert.match(d1xf.h ?? "", /往事/u, "1xfxpag h must exclude imperfect past");
  assert.match(d1xf.h ?? "", /后续安排/u, "1xfxpag h must exclude future");
  // R8 seq 2: transform drills with movable adverbials lock order via h + instructions.json starts (excluding concrete fronted forms)
  for (const [pt, did, fronted] of [
    [negPt, "negation:19bp1lp", "Devant la gare, je n'ai rencontré personne."],
    [negPt, "negation:76logu", "Ce matin, elle n'a rien mangé."],
    [negPt, "negation:p7jejk", "À la bibliothèque, je ne l'ai pas vu."],
    [negPt, "negation:1aqv1wm", "Ce soir, je préfère ne pas rester à la maison."],
    [nnPt, "negation-nuances:1gczmig", "Dans cette agence, elle ne travaille plus."],
    [nnPt, "negation-nuances:z4pc6c", "Ce week-end, nous n'allons nulle part."],
    [restPt, "restriction:3ivikr", "À Dijon, ce train ne s'arrête que."],
    [restPt, "restriction:176e6g8", "À Lyon, il n'y a que mon frère qui habite encore."],
  ] as const) {
    const wd = writtenDrillById(pt, did);
    assert.equal(wd.k, "x");
    const rule = instr[did];
    assert.ok(rule?.starts, `${did} must register starts in instructions.json`);
    assert.match(wd.h ?? "", /其余成分保持原位/u, `${did} h must lock element order`);
    assert.ok((wd.h ?? "").includes(rule.cue), `${did} h must include registered instruction cue`);
    assert.equal(gradeWritten(wd, fronted).result, "wrong", `${did} must reject fronted variant '${fronted}'`);
    assert.ok(
      !normAnswer(fronted).startsWith(normAnswer(rule.starts) + " "),
      `${did} instruction starts '${rule.starts}' must exclude '${fronted}'`,
    );
    assert.ok(
      normAnswer(wd.a[0]).startsWith(normAnswer(rule.starts) + " "),
      `${did} primary answer must satisfy instruction starts '${rule.starts}'`,
    );
  }
  // R8 seq 2: 1umoct6 accepts swapped order & registers pas de...ni de instruction
  const d1um = writtenDrillById(nnPt, "negation-nuances:1umoct6");
  assert.equal(d1um.k, "x");
  assert.equal(gradeWritten(d1um, "L'entreprise ne verse pas de prime ni d'indemnité de transport.").result, "right");
  assert.equal(gradeWritten(d1um, "L'entreprise ne verse pas d'indemnité de transport ni de prime.").result, "right");
  assert.ok(instr["negation-nuances:1umoct6"]?.starts === "L'entreprise ne verse pas", "1umoct6 must register instruction in instructions.json");

  // R9: comma before second ni accepted on all ni...ni written/transform/fix drills
  for (const [pt, did, accepted] of [
    [restPt, "restriction:cigty8", [
      "Ni Paul, ni Marie ne viendront.",
      "Ni Paul, ni Marie ne viendra.",
      "Ni Marie, ni Paul ne viendront.",
      "Ni Marie, ni Paul ne viendra.",
    ]],
    [restPt, "restriction:1lbsnve", ["Il n'a ni temps, ni argent.", "Il n'a ni argent, ni temps."]],
    [restPt, "restriction:uwkp4j", ["ni sa voix, ni son écriture", "ni son écriture, ni sa voix"]],
    [restPt, "restriction:12t0n8s", ["Lucas n'aime ni le bruit, ni la foule.", "Lucas n'aime ni la foule, ni le bruit."]],
    [restPt, "restriction:13sfcz9", ["ni sucre, ni lait", "ni lait, ni sucre"]],
    [restPt, "restriction:193fzxj", ["ni de son projet, ni de ses résultats", "pas de son projet ni de ses résultats"]],
    [nnPt, "negation-nuances:1adzedv", ["ni gare, ni bureau de poste"]],
    [nnPt, "negation-nuances:gew641", ["ni repas, ni boisson"]],
    [nnPt, "negation-nuances:110dmgs", ["Ce restaurant ne sert ni viande, ni poisson.", "Ce restaurant ne sert ni poisson, ni viande."]],
  ] as const) {
    const wd = writtenDrillById(pt, did);
    for (const ans of accepted) {
      assert.equal(gradeWritten(wd, ans).result, "right", `${did} must accept comma variant '${ans}'`);
    }
  }

  // R10 seq 2: r3atii, 1qbpj01 (migrated) & ykf03o use delete-only h + instructions.json starts so legal repairs are unique
  const dGuereNew = writtenDrillById(nnPt, findDrill(nnPt, "Je ne prends pas guère de café après seize heures.").id!);
  assert.equal(dGuereNew.k, "f");
  assert.equal(gradeWritten(dGuereNew, "guère de").result, "right");
  for (const excluded of ["presque pas de", "pratiquement pas de", "quasiment pas de", "pas de"]) {
    assert.equal(gradeWritten(dGuereNew, excluded).result, "wrong", `r3atii successor must reject '${excluded}' under delete-only h`);
  }
  const iGuereNew = instr[dGuereNew.id!];
  assert.ok(iGuereNew?.starts === "guère", `${dGuereNew.id} must register starts='guère' in instructions.json`);
  assert.match(dGuereNew.h ?? "", /只删不换/u);
  assert.match(dGuereNew.h ?? "", /几乎不/u);
  assert.ok((dGuereNew.h ?? "").includes(iGuereNew.cue));
  assert.doesNotMatch(dGuereNew.y ?? "", /presque pas/u, "r3atii successor y must match r");
  for (const excluded of ["presque pas de", "pratiquement pas de", "quasiment pas de", "pas de"]) {
    assert.ok(!normAnswer(excluded).startsWith(normAnswer(iGuereNew.starts) + " "), `instruction starts must exclude '${excluded}'`);
  }

  const guerePubChange = changes6a.find((c) => c.from === "negation-nuances:1qbpj01");
  assert.ok(guerePubChange && "to" in guerePubChange, "1qbpj01 must be migrated in drill-changes.json");
  const dGuerePub = writtenDrillById(nnPt, guerePubChange.to);
  assert.equal(dGuerePub.k, "f");
  assert.ok(nnPt.drillAliases?.[guerePubChange.to]?.includes("negation-nuances:1qbpj01"), "1qbpj01 must be in drillAliases");
  assert.equal(skipped(nnPt, dGuerePub, new Set(["negation-nuances:1qbpj01"])), true, "old gramSkip for 1qbpj01 must skip migrated drill");
  assert.equal(gradeWritten(dGuerePub, "guère avancé").result, "right");
  for (const excluded of ["presque pas avancé", "pratiquement pas avancé", "quasiment pas avancé", "pas avancé"]) {
    assert.equal(gradeWritten(dGuerePub, excluded).result, "wrong", `1qbpj01 successor must reject '${excluded}' under delete-only h`);
  }
  const iGuerePub = instr[dGuerePub.id!];
  assert.ok(iGuerePub?.starts === "guère", `${dGuerePub.id} must register starts='guère' in instructions.json`);
  assert.match(dGuerePub.h ?? "", /只删不换/u);
  assert.match(dGuerePub.h ?? "", /几乎不/u);
  assert.ok((dGuerePub.h ?? "").includes(iGuerePub.cue));
  assert.doesNotMatch(dGuerePub.y ?? "", /presque pas/u, "1qbpj01 successor y must match r");

  const dYkf = writtenDrillById(nnPt, "negation-nuances:ykf03o");
  assert.equal(dYkf.k, "f");
  assert.equal(gradeWritten(dYkf, "trouvé aucun").result, "right");
  for (const excluded of ["pas trouvé de", "pas trouvé un seul", "pas trouvé le moindre", "pas trouvé"]) {
    assert.equal(gradeWritten(dYkf, excluded).result, "wrong", `ykf03o must reject '${excluded}' under delete-only h`);
  }
  const iYkf = instr["negation-nuances:ykf03o"];
  assert.ok(iYkf?.starts === "trouvé", "ykf03o must register starts='trouvé' in instructions.json");
  assert.match(dYkf.h ?? "", /只删不换/u);
  assert.ok((dYkf.h ?? "").includes(iYkf.cue));
  assert.doesNotMatch(dYkf.y ?? "", /pas trouvé de/u, "ykf03o y must match r");
  for (const excluded of ["pas trouvé de", "pas trouvé un seul", "pas trouvé le moindre", "pas trouvé"]) {
    assert.ok(!normAnswer(excluded).startsWith(normAnswer(iYkf.starts) + " "), `ykf03o instruction starts must exclude '${excluded}'`);
  }

  assert.equal(gradeWritten(writtenDrillById(restPt, "restriction:t7hlci"), "ne connaît").result, "right");
  assert.equal(gradeWritten(writtenDrillById(restPt, "restriction:3arxre"), "ouvre uniquement").result, "right");
  const d12f = writtenDrillById(restPt, "restriction:12f24ee");
  assert.equal(gradeWritten(d12f, "pas seulement des").result, "right");
  assert.equal(gradeWritten(d12f, "pas uniquement des").result, "right");

  // R8/R10: use independent learner answers, including punctuation combined with word order.
  const gaps6a: string[] = [];
  for (const [pt, id, answers] of [
    [nnPt, "negation-nuances:1umoct6", [
      "L'entreprise ne verse pas de prime, ni d'indemnité de transport.",
      "L’entreprise ne verse pas d’indemnité de transport, ni de prime.",
    ]],
    [nnPt, "negation-nuances:z4pc6c", [
      "Nous n'allons nulle part ce weekend.",
      "Nous n’allons nulle part, ce weekend.",
      "Nous n'allons nulle part, ce week-end.",
    ]],
    [nnPt, "negation-nuances:1adzedv", ["pas de gare, ni de bureau de poste"]],
    [nnPt, "negation-nuances:gew641", ["pas de repas, ni de boisson"]],
    [restPt, "restriction:193fzxj", ["pas de son projet, ni de ses résultats"]],
    [restPt, "restriction:3arxre", ["ouvre exclusivement", "ouvre simplement"]],
    [restPt, "restriction:12f24ee", ["pas exclusivement des", "pas simplement des", "pas juste des"]],
    [nnPt, "negation-nuances:70ivll", ["pas exclusivement", "pas simplement", "pas juste"]],
  ] as const) {
    const d = writtenDrillById(pt, id);
    for (const answer of answers) {
      if (gradeWritten(d, answer).result !== "right") gaps6a.push(`${id} should accept ${answer}`);
    }
  }
  // A correct French sentence can answer a different question. Check the visible constraint too.
  for (const [pt, id, cue, correct, excluded] of [
    [restPt, "restriction:3arxre", "只在周末", "n'ouvre que", ["n'ouvre pas seulement", "n'ouvre pas uniquement"]],
    [negPt, "negation:f8ffvy", "否定变位动词 veux", "ne veux pas le", ["veux ne pas le"]],
    [nnPt, "negation-nuances:kqk4yu", "不带时间变化", "ne sais pas", ["ne sais plus", "ne sais jamais"]],
    [restPt, "restriction:1x1nidn", "保留 as", "n'as qu'à", ["n'auras qu'à", "n'aurais qu'à"]],
    [restPt, "restriction:t7hlci", "保留原时态", "ne connaissent", ["ne connaissaient", "ne connaissent plus"]],
    [nnPt, "negation-nuances:m2b7ty", "只补", "on n'a pas", ["on n'avait pas", "on n'a jamais"]],
    [nnPt, "negation-nuances:pp0gxi", "只删一个词", "sans rien", ["sans"]],
    [nnPt, "negation-nuances:1gczmig", "不再", "Elle ne travaille plus dans cette agence.", ["Elle ne travaille pas encore dans cette agence."]],
    [nnPt, "negation-nuances:1a3cqe9", "两词", "ne rien", ["ne rien du tout"]],
    [nnPt, "negation-nuances:ibeqni", "不用情态动词", "ne finisse pas", ["ne puisse pas finir"]],
    [negPt, "negation:1o8aqu9", "保留宾语", "Non, je ne l'ai pas encore lu.", ["Non, je n'ai pas encore lu."]],
  ] as const) {
    const d = writtenDrillById(pt, id);
    if (!d.h?.includes(cue) || !instr[id]?.cue.includes(cue) || !d.h.includes(instr[id].cue)) {
      gaps6a.push(`${id} missing visible and registered constraint: ${cue}`);
    }
    assert.equal(gradeWritten(d, correct).result, "right", id);
    for (const answer of excluded) assert.equal(gradeWritten(d, answer).result, "wrong", `${id}: ${answer}`);
  }
  assert.deepEqual(gaps6a, []);
  assert.match(writtenDrillById(negPt, "negation:f8ffvy").y ?? "", /veux ne pas le/u);
  assert.doesNotMatch(writtenDrillById(nnPt, "negation-nuances:kqk4yu").h ?? "", /\bpas\b/iu);

  // R11: every form listed in claims has both example and drill; mis-cited error drills fixed
  hasExAndDrill(covNeg, "neg-inf-preposed-core", /\bne jamais\b/i, "ne jamais");
  hasExAndDrill(covNeg, "neg-inf-preposed-core", /\bne plus\b/i, "ne plus");
  hasExAndDrill(covNeg, "neg-replies-verbless-elliptic", /\bRien\b/, "Rien short reply");
  hasExAndDrill(covNeg, "neg-replies-verbless-elliptic", /\bJamais\b/, "Jamais short reply");
  hasExAndDrill(covNeg, "neg-pronoun-clitic-frame", /\bn'y\b/i, "correct n'y");
  hasExAndDrill(covNeg, "neg-pos-rien-vs-personne", /\bne voir personne\b/i, "infinitive + personne");
  assert.ok(!itemOf(covNeg, "neg-pronoun-semiaux-error").drills.some((d) => d.s.includes("nous y n'allons jamais")));
  assert.ok(!itemOf(covNeg, "neg-pos-personne-before-pp-error").drills.some((d) => d.s.includes("pas parlé à personne")));
  hasExAndDrill(covNn, "nn-corr-temporal-indef", /\bquelque chose\b/i, "quelque chose / rien");
  hasExAndDrill(covNn, "nn-corr-temporal-indef", /\bpas toujours\b/i, "pas toujours");
  for (const [re, lbl] of [
    [/\bplus du tout\b/i, "plus du tout"],
    [/\babsolument pas\b/i, "absolument pas"],
    [/\bpas un seul\b/i, "pas un seul"],
    [/\bpresque pas\b/i, "presque pas"],
    [/\bpresque jamais\b/i, "presque jamais"],
  ] as const) {
    hasExAndDrill(covNn, "nn-str-intensifiers-weakeners", re, lbl);
  }
  hasExAndDrill(covNn, "nn-str-toujours-pas-order", /\bpas toujours\b/i, "pas toujours contrast");
  hasExAndDrill(covNn, "nn-chain-meaningful-reversal", /\bpas sans\b/i, "pas sans");
  hasExAndDrill(covNn, "nn-sans-neg-words-inf-order", /\bsans jamais\b/i, "sans jamais");
  // R11 seq 2 (1): arithmetic + stays in stable [plys]; de plus / en plus move to variable [plys]/[ply]; NO drill penalizes /ply/ on de plus / en plus
  hasExAndDrill(covNn, "nn-plus-pron-stable", /\bQuatre plus deux font six\b/i, "arithmetic plus");
  assert.doesNotMatch(itemOf(covNn, "nn-plus-pron-stable").claim, /en plus|de plus/i, "stable plus claim must not include en plus / de plus");
  assert.match(itemOf(covNn, "nn-plus-pron-variable").claim, /en plus.*de plus|de plus.*en plus/i, "variable plus claim must include en plus / de plus");
  hasExAndDrill(covNn, "nn-plus-pron-variable", /\bde plus\b/i, "de plus variable");
  hasExAndDrill(covNn, "nn-plus-pron-variable", /\ben plus\b/i, "en plus variable");
  for (const d of nnPt.drills) {
    if (d.k === "c" && /\b(?:de|en)\s+plus\b/i.test(d.s) && /prononce|prononciation/i.test(d.s)) {
      const ans = d.s.slice(d.b[0], d.b[1]);
      assert.notEqual(ans, "/plys/", `${d.id}: de plus / en plus must not require /plys/ only`);
      assert.ok(!d.o.includes("/ply/"), `${d.id}: de plus / en plus must not use /ply/ as distractor`);
    }
  }
  const nnPlusRule = nnPt.rules.find((r) => r.id === "nn-plus-pronunciation")!;
  assert.doesNotMatch(nnPlusRule.text, /稳定读\s*\[plys\][^；。]*(?:en plus|de plus)/u);
  assert.match(nnPlusRule.text, /可变浮动语境[^。]*(?:en plus|de plus)/u);
  const basePts = JSON.parse(readFileSync("data/grammar/points.json", "utf8")) as { points: { id: string; decide?: string[] }[] };
  const baseNn = basePts.points.find((p) => p.id === "negation-nuances")!;
  assert.doesNotMatch((baseNn.decide ?? []).join(" "), /en plus、de plus[^。]*发清音\s*\[plys\]/u);
  assert.doesNotMatch(covNn.decisions.find((d) => d.id === "D-NN-04")!.ruling, /en\/de plus\s*\[plys\]/u);
  // R11 seq 2 (2): neg-simple-cest-ilya-semiaux covers non-aller semi-auxiliary (devoir) with example and drill
  hasExAndDrill(covNeg, "neg-simple-cest-ilya-semiaux", /\bdevrait\b/i, "non-aller semi-auxiliary devoir");
  // R11 seq 2 (3): rest-ni-ni-coord-basic has both example & drill for predicate (表语) and object (宾语)
  hasExAndDrill(covRest, "rest-ni-ni-coord-basic", /n'est ni trop grand ni trop cher/i, "ni...ni predicate");
  hasExAndDrill(covRest, "rest-ni-ni-coord-basic", /n'aime ni le thé ni le café/i, "ni...ni object");
  // R11 seq 2 (4): ne...plus seulement has positive example in rest-sans-ni-and-plus-que; blocker does not make unbacked sub-claim
  assert.ok(
    itemOf(covRest, "rest-sans-ni-and-plus-que").examples.some((ex) => /\bne\b[^.]*\bplus seulement\b/i.test(ex)),
    "rest-sans-ni-and-plus-que must have a positive example for ne...plus seulement",
  );
  assert.doesNotMatch(itemOf(covRest, "rest-ne-que-no-seulement-blocker").claim, /plus seulement/i);
  hasExAndDrill(covNn, "nn-plus-pron-variable", /\bplus de dix\b/i, "plus de + digit");
  hasExAndDrill(covNn, "nn-plus-pron-variable", /\bplus tu lis,\s*plus tu\b/i, "plus...plus before consonant");
  hasExAndDrill(covNn, "nn-plus-pron-variable", /\bplus aucun\b/i, "negative plus before vowel");
  hasExAndDrill(covNn, "nn-expletif-comp-optional", /\bmeilleur\b/i, "meilleur");
  hasExAndDrill(covNn, "nn-expletif-comp-neg-eq-boundary", /\bautant\b/i, "autant...que");
  hasExAndDrill(covNn, "nn-ne-alone-fixed-expressions", /\bdepuis que\b/i, "depuis que");
  hasExAndDrill(covNn, "nn-literary-point-nullement-jamais", /\bjamais plus\b/i, "jamais plus");

  // R12: discrimination drills require making the target distinction + vous & singular inversion covered
  const dSeule = findDrill(restPt, "une femme seule");
  assert.equal(dSeule.k, "c");
  assert.ok(dSeule.o.includes("une seule femme") && dSeule.o.includes("une femme seule"), "seul drill must contrast preposed vs postposed");
  const dMoiQui = findDrill(restPt, "il n'y a que moi qui sais");
  assert.equal(dMoiQui.k, "c");
  assert.ok(dMoiQui.o.filter((o) => o.startsWith("qui ")).length >= 3, "moi qui drill must test person agreement across qui options");
  // R12 seq 2: il n'y a que + moi / toi / nous / vous + qui all have both example and drill
  for (const pron of ["moi", "toi", "nous", "vous"] as const) {
    hasExAndDrill(covRest, "rest-subject-il-ny-a-que-person", new RegExp(`il n'y a que ${pron} qui`, "i"), `il n'y a que ${pron} qui`);
  }
  const dVousQui = findDrill(restPt, "il n'y a que vous qui");
  assert.equal(dVousQui.k, "c");
  assert.ok(dVousQui.o.filter((o) => o.startsWith("qui ")).length >= 3, "vous qui drill must test person agreement across qui options");
  const dCumul = writtenDrillById(restPt, findDrill(restPt, "Actuellement, ni Claire ni Julien ne souhaitent").id!);
  assert.equal(gradeWritten(dCumul, "ne souhaitent").result, "right");
  assert.equal(gradeWritten(dCumul, "ne souhaite").result, "right");
  const dExcl = findDrill(restPt, "ni l'un ni l'autre ne sera élu président");
  assert.equal(dExcl.k, "f");
  assert.deepEqual(dExcl.r, []);
  hasExAndDrill(covRest, "rest-inv-subject-literary", /\bne reste que quelques\b/i, "singular verb with plural inverted subject");

  // R13: D-NEG-03 accurately records Neon=must and Opus=recognize for verbless/elliptic replies
  const dNeg03 = covNeg.decisions.find((d) => d.id === "D-NEG-03")!;
  assert.match(dNeg03.positions.neon, /省略.*must/u);
  assert.match(dNeg03.positions.opus, /pas.*recognize/u);
});

test("syntax-6b R1: past dates alone cannot disqualify the narrative present", () => {
  const past = /\b(?:hier|autrefois|ce matin|derni[eè]res?|derniers?|en \d{4})\b/iu;
  const passive = /(?<![\p{L}'’])((?:a|ont|avait|avaient) (?:déjà )?été|fut|furent|était|étaient) (\p{L}+)/giu;
  const conflicts: string[] = [];
  for (const point of data.points.filter((p) => ["cest-ilest", "passif"].includes(p.id))) {
    for (const d of point.drills) {
      if (d.k !== "c" || !past.test(d.s)) continue;
      const [start, end] = d.b;
      const answer = d.s.slice(start, end);
      const clauses = (option: string) => (d.s.slice(0, start) + option + d.s.slice(end)).split(/[;,.!?]|\b(?:et|mais|tandis que)\b/iu);
      // Compare the same clause: "les invités sont sortis" is an active past
      // alongside "les cartons ont été sortis" in the very same answer.
      for (const [i, clause] of clauses(answer).entries()) {
        for (const [, aux, participle] of clause.matchAll(passive)) {
          const present = /^(ont |furent|avaient |étaient)/iu.test(aux) ? "sont" : "est";
          const form = new RegExp("(?<!\\p{L})" + present + " " + participle + "(?!\\p{L})", "iu");
          if (d.o.some((o) => o !== answer && form.test(clauses(o)[i])) && !/与 « .+ (?:a|ont) .+ » 保持同一时态/u.test(d.h ?? "")) {
            conflicts.push(d.id + " " + present + " " + participle);
          }
        }
      }
    }
  }
  assert.deepEqual(conflicts, []);
});

test("syntax-6b R3: time restrictions must be visible before answering", () => {
  const instructions = JSON.parse(readFileSync("data/grammar/checks/instructions.json", "utf8")) as Record<
    string, { cue: string; tense?: string; compound?: boolean }
  >;
  const points = data.points.filter((p) => ["cest-ilest", "passif"].includes(p.id));
  for (const d of points.flatMap((p) => p.drills)) {
    if (!d.id || !instructions[d.id]) continue;
    const rule = instructions[d.id];
    assert.ok(d.h?.includes(rule.cue), d.id + " needs its registered cue in the hint");
    if (d.k === "t" && rule.tense === "pres" && rule.compound === false) {
      assert.match(rule.cue, /现行|当前|目前|现在|当下|与 .+ 同时态/u, d.id);
    }
  }
  const meeting = points.flatMap((p) => p.drills).find((d) => d.id === "cest-ilest:8hbiy1");
  assert.ok(meeting && meeting.k === "t" && meeting.id);
  assert.match(instructions[meeting.id].cue, /现行.*与 « La réunion commence » 同时态/u);
  assert.equal(gradeWritten(meeting, "C’est à").result, "right");
  for (const alternative of ["ce sera à", "ça sera à", "cela sera à", "c'était à"]) {
    assert.equal(gradeWritten(meeting, alternative).result, "wrong", alternative);
  }
});

test("syntax-6b R10: the motion item maps both voices for each verb to actual answers", () => {
  const coverage = JSON.parse(readFileSync("data/grammar/coverage/passif.json", "utf8")) as {
    items: { id: string; rule: string; examples: string[]; drills: { s: string }[] }[];
  };
  const item = coverage.items.find((it) => it.id === "passif-motion-verbs-dual-valency");
  assert.ok(item);
  const point = data.points.find((p) => p.id === "passif");
  assert.ok(point);
  const examples = item.examples.map((fr) => fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"));
  const answers = item.drills.map(({ s }) => {
    const d = point.drills.find((x) => x.g === item.rule && x.s === s);
    assert.ok(d && (d.k === "c" || (d.k === "f" && !d.r.length)), s);
    return d.s.slice(...d.b);
  });
  const missing: string[] = [];
  for (const form of [
    "sont montés", "ont été montées", "sont descendus", "ont été descendues",
    "sont sortis", "ont été sortis", "est rentrée", "ont été rentrées", "est passée", "a été passé",
  ]) {
    const pattern = new RegExp("(?<!\\p{L})" + form + "(?!\\p{L})", "iu");
    if (!examples.some((s) => pattern.test(s))) missing.push("example " + form);
    if (!answers.some((s) => pattern.test(s))) missing.push("answer " + form);
  }
  assert.deepEqual(missing, []);
});

test("syntax-6b coverage batch (cest-ilest, passif + pilot gaps): contracts, T1-new provenance, drills, tiers, cross, and ledgers", () => {
  const BATCH_6B = ["cest-ilest", "passif"] as const;
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是|\*\*|[①-⑩]|subjonctif)/u;
  const pointById = (id: string) => {
    const p = data.points.find((pt) => pt.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  assert.deepEqual([...COVERAGE_REQUIRED], REQUIRED_ALL);
  for (const id of BATCH_6B) {
    assert.ok(COVERAGE_REQUIRED.includes(id), `COVERAGE_REQUIRED missing ${id}`);
  }
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  // 1. Corrupt fixture detection (missing file, missing reciprocal cross, missing example/drill, detail error)
  {
    const withoutPassif = files.filter((f) => !f.file.endsWith("passif.json"));
    const missErrs = checkCoverage(data, withoutPassif);
    assert.ok(missErrs.some((e) => e.includes("data/grammar/coverage/passif.json is missing")), "missing file must fail");

    const f = fixture();
    f.item.examples = ["Où vas-tu jamais ?"];
    assert.ok(f.check().some((e) => e.includes("expected complete rule example")), "bad example must fail");

    const f2 = fixture();
    f2.item.drills = [{ s: "Nonexistent drill sentence." }];
    assert.ok(f2.check().some((e) => e.includes("expected one retained drill on rule")), "missing drill must fail");

    const f3 = fixture();
    f3.point.rules[0].tier = "detail";
    f3.item.kind = "error";
    f3.item.strength = "must";
    f3.item.wrong = ["Où tu vas ?"];
    f3.point.pitfalls = [{ tag: f3.point.rules[0].id, wrong: "Où tu vas ?", right: "Où vas-tu ?", why: "语序" }];
    assert.ok(f3.check().some((e) => e.includes("must requires non-detail rule and drill")), "detail holding error must fail");

    const cloned = structuredClone(files);
    const partitifFile = cloned.find((x) => x.file.endsWith("partitif.json"))!;
    const pData = partitifFile.data as { items: { id: string; cross?: unknown }[] };
    delete pData.items.find((it) => it.id === "zero-article-profession")!.cross;
    assert.ok(checkCoverage(data, cloned).some((e) => e.includes("missing reciprocal item")), "missing reciprocal cross must fail");
  }

  // 2. Main batch contracts, T1-new provenance, strength & kind coverage, drill budgets, ABS_RE
  const newDrillsRaw = JSON.parse(readFileSync("data/grammar/new-drills/coverage-syntax-6b.json", "utf8")) as {
    drills: Record<string, { k?: string; s?: string; q?: string; g?: string }[]>;
  };
  const totalNew6b = Object.values(newDrillsRaw.drills).reduce((n, arr) => n + arr.length, 0);
  assert.ok(totalNew6b >= 80 && totalNew6b <= 150, `6b total new drills ${totalNew6b} out of [80, 150]`);
  const pilotNew6b = (newDrillsRaw.drills.interrogation?.length ?? 0) + (newDrillsRaw.drills["registre-inversion"]?.length ?? 0);
  assert.ok(pilotNew6b <= 15, `pilot added drills ${pilotNew6b} > 15`);

  for (const id of BATCH_6B) {
    const src = files.find((f) => f.file.endsWith(`${id}.json`));
    assert.ok(src, `missing coverage file for ${id}`);
    const contract = src.data as {
      listers: { model: string; mode: string }[];
      items: { id: string; rule: string; strength: string; kind: string; drills?: { s: string }[]; cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] } }[];
      decisions: { id: string; positions: Record<string, string> }[];
    };
    assert.deepEqual(contract.listers, [
      { model: "astra", mode: "draft-author" },
      { model: "neon", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ]);
    assert.ok(contract.decisions.length >= 3, `${id} should record multi-party decisions`);
    for (const kind of ["condition", "blocker", "exception", "register", "boundary", "error"]) {
      assert.ok(contract.items.some((it) => it.kind === kind), `${id} missing kind ${kind}`);
    }
    for (const strength of ["must", "preferred", "recognize"]) {
      assert.ok(contract.items.some((it) => it.strength === strength), `${id} missing strength ${strength}`);
    }
    for (const it of contract.items) {
      assert.ok((it.drills?.length ?? 0) >= 1, `${id}#${it.id} (including recognize) must cite >= 1 drill`);
    }

    const pt = pointById(id);
    assert.ok((pt.related?.length ?? 0) <= 12, `${id} related exceeds 12`);
    assert.ok(pt.drills.length >= 30 && pt.drills.length >= pt.rules.length * 3, `${id} total drills too low`);
    assert.ok(pt.drills.filter((d) => d.k === "c").length >= 10, `${id} needs >= 10 choice drills`);
    assert.ok(pt.drills.filter((d) => d.k === "t").length >= 4, `${id} needs >= 4 typed drills`);
    const fixes = pt.drills.filter((d) => d.k === "f");
    assert.ok(fixes.length >= 5, `${id} needs >= 5 fix drills`);
    assert.ok(fixes.filter((d) => d.r.length === 0).length >= 2, `${id} needs >= 2 original-correct fix drills`);
    assert.ok(fixes.filter((d) => d.r.length > 0).length >= 2, `${id} needs >= 2 error fix drills`);

    for (const r of pt.rules) {
      const count = pt.drills.filter((d) => d.g === r.id).length;
      assert.ok(count >= 3, `${id}#${r.id} has only ${count} drills (< 3)`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}#${r.id} ex count ${r.ex.length} out of [2, 8]`);
      assert.doesNotMatch(r.text, ABS_RE, `${id}#${r.id} text has forbidden word`);
    }
    for (const pf of pt.pitfalls ?? []) {
      assert.doesNotMatch(pf.why, ABS_RE, `${id} pitfall why has forbidden word`);
    }
    for (const d of pt.drills) {
      assert.doesNotMatch(d.y, ABS_RE, `${id}:${d.id} y has forbidden word`);
      if (d.k === "c") {
        for (const why of Object.values(d.e ?? {})) {
          assert.doesNotMatch(why, ABS_RE, `${id}:${d.id} distractor why has forbidden word`);
        }
      }
    }
  }

  // Check new choice drills for visible clues & zero personLeak
  for (const [ptId, list] of Object.entries(newDrillsRaw.drills)) {
    const pt = pointById(ptId);
    for (const raw of list) {
      if ((raw.k ?? "c") !== "c") continue;
      const stem = (raw.s ?? "").replace(/\[([^\]]+)\]/, "$1");
      const built = pt.drills.find((d) => d.k === "c" && d.s === stem);
      assert.ok(built && built.k === "c", `${ptId} missing built choice drill: ${stem}`);
      const ans = built.s.slice(built.b[0], built.b[1]);
      for (const opt of built.o) {
        if (opt === ans) continue;
        const why = built.e?.[opt] ?? "";
        assert.ok(hasVisibleClue(built, opt, why, clueKeywords), `${ptId} C1 fail on ${stem} [${opt}]: ${why}`);
        if (!PERSON_IS_THE_POINT.has(ptId)) {
          assert.equal(personLeak(ans, opt), null, `${ptId} personLeak on ${stem}: ${ans} vs ${opt}`);
        }
      }
    }
  }

  // 3. Default-tier promotion & related tail checks
  const ci = pointById("cest-ilest");
  const ps = pointById("passif");
  for (const rid of ["ci-adj-de-vs-a", "ci-cest-adv-prep", "ci-nationality-cap"]) {
    assert.notEqual(ci.rules.find((r) => r.id === rid)?.tier, "detail", `cest-ilest#${rid} must leave detail`);
  }
  for (const rid of ["passif-pqp-recent", "passif-exceptions"]) {
    assert.notEqual(ps.rules.find((r) => r.id === rid)?.tier, "detail", `passif#${rid} must leave detail`);
  }
  assert.equal(ci.rules.find((r) => r.id === "ci-literary-register-variants")?.tier, "detail");
  assert.equal(ps.rules.find((r) => r.id === "passif-literary-impersonal")?.tier, "detail");
  assert.ok((pointById("articles-nuances").related ?? []).includes("cest-ilest"));
  assert.ok((pointById("articles-nuances").related?.length ?? 0) <= 12);
  assert.ok((pointById("poss-dem").related ?? []).includes("cest-ilest"));
  assert.ok((pointById("poss-dem").related?.length ?? 0) <= 12);

  // 4. Exact 18 cross-link signatures for batch 6b
  const expectedCross6b: Record<string, [string, ...string[]]> = {
    "cest-masc-sg-adjective": ["cest-ilest#ci-cest-comment", "adj-agree#adj-attribut-agree"],
    "cest-ce-sont-plural": ["cest-ilest#ci-cest-det-noun", "mise-en-relief#mr-ce-sont-register"],
    "dative-person-no-passive": ["passif#passif-no-coi", "verbes-prep#vp-coi-person-pronoun"],
    "demander-person-no-passive": ["passif#passif-no-coi", "verbes-prep#vp-demander-obliger-switch"],
    "identity-questions": ["interrogation#int-identity-questions", "cest-ilest#ci-questions-singular"],
    "zero-article-profession-identity": ["cest-ilest#ci-ilest-adj-job", "partitif#zero-article-fixed"],
    "job-modified-cest-article": ["cest-ilest#ci-job-modified", "articles-nuances#art-titles-names"],
    "cest-bon-vs-bien": ["mots-confondus#mc-cest-bon-bien", "cest-ilest#ci-cest-comment"],
    "weather-feeling-object-contrast": ["cest-ilest#ci-weather-il-fait", "mots-confondus#mc-avoir-etats"],
    "cest-tonic-pronoun": ["toniques#ton-cest", "cest-ilest#ci-cest-det-noun"],
    "clock-il-est": ["nombres-temps#nt-clock-basic", "cest-ilest#ci-time-date", "impersonnel#imp-weather-time-ilya"],
    "ce-sont-eux-elles-register": ["cest-ilest#ci-cest-det-noun", "toniques#ton-cest"],
    "neutral-ce-vs-ca-subject": ["poss-dem#dem-neutral-ceci-cela-ca", "cest-ilest#ci-tense-neg-neutral"],
    "passive-ete-invariable": ["passif#passif-pc-a-ete", "accord-pp#pp-etre-passive"],
    "nominal-agent-par": ["nominalisation#nom-sentence-restructure", "passif#passif-agent-par"],
    "impersonal-passive-structure": ["impersonnel#imp-passive", "passif#passif-literary-impersonal", "passif-autres#pa-impersonal-passive"],
    "pronominal-passive-no-par-agent": ["passif-autres#pa-pronominal-passive", "passif#passif-alternatives"],
    "dynamic-pronominal-vs-static-etre": ["passif-autres#pa-pronominal-modal", "passif#passif-alternatives"],
    "historical-coi-passive-exceptions": ["passif#passif-exceptions", "passif-autres#pa-literary-passive-variants"],
    "passive-agent-par-concrete-action-shift": ["passif#passif-agent-par", "passif-autres#pa-agent-de"],
  };
  const actualCross6b: Record<string, [string, ...string[]]> = {};
  for (const id of BATCH_6B) {
    const c = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      items: { cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] } }[];
    };
    for (const it of c.items) {
      if (!it.cross) continue;
      actualCross6b[it.cross.topic] = [
        `${it.cross.owner.point}#${it.cross.owner.rule}`,
        ...it.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
      ];
    }
  }
  assert.deepEqual(actualCross6b, expectedCross6b);

  // 5. Pilot gap items & D26 authenticity (only astra/opus positions; se passer already deduplicated)
  const iqCov = JSON.parse(readFileSync("data/grammar/coverage/interrogation.json", "utf8")) as {
    items: { id: string; cross?: { topic: string } }[];
    decisions: { id: string; positions: Record<string, string> }[];
  };
  assert.ok(iqCov.items.some((it) => it.cross?.topic === "se-passer-impersonal-question"), "se passer already covered");
  for (const itemId of [
    "quest-ce-que-cest-que-noun",
    "je-ne-sais-que-infinitive",
    "long-distance-cross-clause-q",
    "coordinated-indirect-si-repeat",
    "pourquoi-noun-elliptical",
  ]) {
    assert.ok(iqCov.items.some((it) => it.id === itemId), `interrogation missing 6b item ${itemId}`);
  }
  const iqD26 = iqCov.decisions.find((d) => d.id === "D26");
  assert.ok(iqD26, "interrogation missing D26");
  assert.deepEqual(Object.keys(iqD26.positions).sort(), ["astra", "opus"]);

  const riCov = JSON.parse(readFileSync("data/grammar/coverage/registre-inversion.json", "utf8")) as {
    items: { id: string }[];
    decisions: { id: string; positions: Record<string, string> }[];
  };
  assert.ok(riCov.items.some((it) => it.id === "ne-fut-ce-que-recognize"), "registre-inversion missing ne-fut-ce-que-recognize");
  const riD26 = riCov.decisions.find((d) => d.id === "D26");
  assert.ok(riD26, "registre-inversion missing D26");
  assert.deepEqual(Object.keys(riD26.positions).sort(), ["astra", "opus"]);

  // 6. Independent gradeWritten verification on written/fix/transform drills
  const expectGrade = (pt: GrammarPoint, id: string, accept: string[], reject: string[]) => {
    const d = pt.drills.find((x) => x.id === id);
    assert.ok(d && (d.k === "t" || d.k === "f" || d.k === "x"), `missing written drill ${id}`);
    for (const inp of accept) assert.equal(gradeWritten(d, inp).result, "right", `${id} should accept "${inp}"`);
    for (const inp of reject) assert.equal(gradeWritten(d, inp).result, "wrong", `${id} should reject "${inp}"`);
  };
  expectGrade(ci, "cest-ilest:1k6aj2p", ["c'est", "on est", "nous sommes"], ["il est", "il fait"]);
  expectGrade(ci, "cest-ilest:6dcael", ["ce sont", "c'est"], ["ils sont", "il est"]);
  expectGrade(ci, "cest-ilest:8hbiy1", ["c'est à"], ["elle est à", "ça va être à", "ce sera à", "ça est à"]);
  expectGrade(ci, "cest-ilest:zj1ero", ["La poste, c'est", "La poste, elle est"], ["La poste, il est", "La poste, ça est"]);
  expectGrade(ci, "cest-ilest:w1wxs6", ["Ça dépend", "Cela dépend"], ["Ce dépend", "Elle dépend"]);
  expectGrade(
    ps,
    "passif:8535hj",
    [
      "Votre proposition sera examinée par le comité mardi prochain.",
      "Votre proposition sera examinée mardi prochain par le comité.",
    ],
    ["Votre proposition sera examiné par le comité mardi prochain."],
  );
  expectGrade(ps, "passif:v7ngys", ["est fabriqué par les bergers"], ["se fabrique par les bergers", "est fabriquée par les bergers", "se fabrique"]);
  expectGrade(ps, "passif:1hb8bx6", ["soient signés", "aient été signés"], ["sont signés", "soient signé"]);
  expectGrade(
    ps,
    "passif:sgx0rx",
    ["comporte trois chambres"],
    ["est comporté de trois chambres", "comporte de trois chambres", "se compose de trois chambres"],
  );
  expectGrade(ps, "passif:1qb4yr3", ["Nous avons dessiné cette maquette."], ["Nous sommes dessiné cette maquette."]);

  // 7. gramSkip migration for passif:1b3myjx -> passif:aikhp2
  assert.ok(ps.drillAliases?.["passif:aikhp2"]?.includes("passif:1b3myjx"), "passif:1b3myjx alias missing on passif:aikhp2");
  const totalPassif = countMatchingDrills(ps, {}, [], { includeDetail: true });
  const afterSkip = countMatchingDrills(ps, { gramSkip: ["passif:1b3myjx"] }, [], { includeDetail: true });
  assert.equal(afterSkip, totalPassif - 1, "skipping legacy passif:1b3myjx must exclude passif:aikhp2");
  const picked = pickDrills(ps, { gramSkip: ["passif:1b3myjx"], cards: {} }, totalPassif, 1, [], { includeDetail: true });
  assert.ok(!picked.some((d) => drillId("passif", d) === "passif:aikhp2"), "pickDrills must skip migrated passif:aikhp2");

  // 8. Frozen & LT baseline cleared for batch 6b points
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  assert.equal(
    frozen.filter((x) => x.id.startsWith("cest-ilest:") || x.id.startsWith("passif:")).length,
    0,
    "cest-ilest & passif frozen hits should be cleared",
  );
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as {
    entries: { point: string }[];
  };
  assert.equal(
    ltBase.entries.filter((x) => x.point === "cest-ilest" || x.point === "passif").length,
    0,
    "cest-ilest & passif lt-baseline entries must be 0",
  );

  // 9. Rework seq 1 regression locks (R1–R10): counterexamples, tense/register anchors, gradeWritten, concepts, and per-form coverage
  const drillAnswerText = (d: GrammarPoint["drills"][number]): string[] => {
    if (d.k === "c") return [d.s.slice(d.b[0], d.b[1])];
    if (d.k === "t") return [d.s.slice(d.b[0], d.b[1]), ...d.a];
    if (d.k === "f") return d.r.length ? d.r : [d.s.slice(d.b[0], d.b[1])];
    if (d.k === "x") return [d.s, ...d.a];
    return [d.s];
  };
  const assertRuleFormEvidence = (pt: GrammarPoint, ruleId: string, forms: [string, RegExp][]) => {
    const rule = pt.rules.find((r) => r.id === ruleId);
    assert.ok(rule, `missing rule ${pt.id}#${ruleId}`);
    const exTexts = rule.ex.map(([fr]) => fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"));
    const ansTexts = pt.drills.filter((d) => d.g === ruleId).flatMap(drillAnswerText);
    for (const [label, re] of forms) {
      assert.ok(exTexts.some((t) => re.test(t)), `${pt.id}#${ruleId} missing example evidence for form: ${label}`);
      assert.ok(ansTexts.some((t) => re.test(t)), `${pt.id}#${ruleId} missing drill-answer evidence for form: ${label}`);
    }
  };

  // R1: No valid French distractors on the 8 flagged choice drills
  {
    const cByStem = (pt: GrammarPoint, needle: string) => {
      const d = pt.drills.find((x) => x.k === "c" && x.s.includes(needle));
      assert.ok(d && d.k === "c", `${pt.id} missing choice drill matching ${needle}`);
      return d;
    };
    assert.ok(!cByStem(ci, "quatre-vingts euros").o.includes("Il fait"), "R1: 47vu9l must not fault Il fait");
    assert.ok(!cByStem(ci, "trois années décisives").o.includes("il y a"), "R1: 1xgg8gx must not fault il y a");
    assert.ok(!cByStem(ci, "c'est le mien").o.includes("il est le mien"), "R1: 1uauoj1 must not fault il est le mien");
    const dConv = cByStem(ci, "convaincre");
    assert.ok(dConv.s.includes("elle est facile à"), "R1: t7uwsl must lock subject to concrete feminine elle");
    assert.ok(!dConv.o.includes("il est facile de") && !dConv.o.includes("c'est facile de"), "R1: t7uwsl must not fault impersonal de");
    assert.ok(!cByStem(ps, "en 1783").o.includes("est signé"), "R1: 1hv2me8 must not fault historical present est signé");
    assert.ok(!cByStem(ps, "peint par Monet en 1872").o.includes("est peint"), "R1: 1ed1vcb must not fault historical present est peint");
    const dValises = cByStem(ps, "nos valises ont été montées");
    assert.match(dValises.s, /hier soir/i, "R1: f34hlx must carry a past time anchor");
    assert.ok(!cByStem(ps, "n'a pas encore été examinée").o.includes("n'a pas été encore"), "R1: ry8az7 must not fault attested n'a pas été encore");
  }

  // R2: Passif tense anchors & non-absolute past passive wording
  {
    for (const id of ["passif:u0m6gj", "passif:1af32kj", "passif:aikhp2", "passif:9gpb8t"]) {
      const d = ps.drills.find((x) => x.id === id);
      assert.ok(d && d.k === "t", `R2: missing ${id}`);
      assert.match(d.h ?? "", /日常口语/, `R2: ${id} hint must anchor spoken register`);
    }
    expectGrade(ps, "passif:1nry175", ["doit être validé", "doit avoir été validé"], ["doit valider", "doit être validée"]);
    const dGrilles = ps.drills.find((x) => x.k === "f" && x.s.includes("les grilles du musée sont ouvertes"));
    assert.ok(dGrilles && dGrilles.k === "f", "R2: missing grilles fix drill");
    assert.match(dGrilles.s, /Tu as pu/, "R2: grilles fix drill must anchor spoken dialogue");
    assert.match(dGrilles.h ?? "", /日常对话/, "R2: grilles fix drill hint must anchor spoken register");
    const rVs = ps.rules.find((r) => r.id === "passif-vs-etre-pc")!;
    assert.doesNotMatch(rVs.text, /须用\s*\{v:a été\}|不能只用\s*est/);
    assert.match(rVs.text, /日常叙述常用复合过去时.*简单过去时.*历史现在时/);
    const psCov = JSON.parse(readFileSync("data/grammar/coverage/passif.json", "utf8")) as { items: { id: string; claim: string }[] };
    const vsClaim = psCov.items.find((it) => it.id === "passif-vs-etre-pc-event-state-err")!.claim;
    assert.doesNotMatch(vsClaim, /须用\s*a été|不能只用\s*est/);
  }

  // R3: cest-ilest written/fix exhaustive grading & hints
  {
    const dPoste = ci.drills.find((x) => x.k === "f" && x.s.includes("La poste, il est"));
    assert.ok(dPoste && dPoste.k === "f" && dPoste.id);
    assert.match(dPoste.h ?? "", /保留话题 La poste,/);
    expectGrade(ci, dPoste.id, ["La poste, c'est", "La poste, elle est"], ["La poste, il est", "La poste, ça est", "C'est"]);

    const dRoman = ci.drills.find((x) => x.k === "f" && x.s.includes("passionnant à le lire"));
    assert.ok(dRoman && dRoman.k === "f" && dRoman.id);
    assert.match(dRoman.h ?? "", /保留介词 à/);
    expectGrade(ci, dRoman.id, ["à lire"], ["à le lire", "de le lire"]);

    expectGrade(ci, "cest-ilest:8hbiy1", ["c'est à"], ["elle est à", "ça va être à", "ce sera à", "ça est à"]);

    const dFroid = ci.drills.find((x) => x.k === "f" && x.s.includes("je suis froid"));
    assert.ok(dFroid && dFroid.k === "f" && dFroid.id);
    assert.match(dFroid.s, /maintenant/);
    assert.match(dFroid.h ?? "", /保留原词 froid/);
    expectGrade(ci, dFroid.id, ["j'ai froid"], ["je suis froid", "je suis gelé"]);

    const dLib = ci.drills.find((x) => x.k === "t" && x.s.includes("deux petites librairies"));
    assert.ok(dLib && dLib.k === "t" && dLib.id);
    assert.match(dLib.h ?? "", /avoir/);
    expectGrade(ci, dLib.id, ["il y a"], ["il existe", "il se trouve"]);

    const dNous = ci.drills.find((x) => x.k === "f" && x.s.includes("Ce sont nous"));
    assert.ok(dNous && dNous.k === "f" && dNous.id);
    assert.match(dNous.h ?? "", /只调整原句主谓结构/);
    expectGrade(ci, dNous.id, ["C'est nous"], ["Ce sont nous", "Nous", "C'est nous qui sonnons"]);

    const dDep = ci.drills.find((x) => x.k === "f" && x.s.includes("de la taille du groupe"));
    assert.ok(dDep && dDep.k === "f" && dDep.id);
    assert.ok(!dDep.s.includes("nouvelle méthode"), "R3: mdkpb5 must not leave a feminine noun antecedent");
    assert.match(dDep.h ?? "", /中性指示代词/);
    expectGrade(ci, dDep.id, ["Ça dépend", "Cela dépend"], ["Ce dépend", "Elle dépend"]);

    const dQui = ci.drills.find((x) => x.id === "cest-ilest:kazgse");
    assert.ok(dQui && dQui.k === "t" && dQui.id);
    assert.match(dQui.h ?? "", /标准单数倒装/);
    expectGrade(ci, dQui.id, ["Qui est-ce"], ["Qui c'est", "C'est qui"]);
  }

  // R4: passif written/fix/rewrite exhaustive grading & adverb position softening
  {
    const dVisa = ps.drills.find((x) => x.k === "t" && x.s.includes("a déjà été validée"));
    assert.ok(dVisa && dVisa.k === "t" && dVisa.id);
    expectGrade(ps, dVisa.id, ["a déjà été", "a été déjà"], ["est déjà été", "a déjà étée"]);

    const dFuite = ps.drills.find((x) => x.k === "t" && x.s.includes("avait déjà été réparée"));
    assert.ok(dFuite && dFuite.k === "t" && dFuite.id);
    expectGrade(ps, dFuite.id, ["avait déjà été", "avait été déjà"], ["avait déjà étée", "était déjà été"]);

    const dProp = ps.drills.find((x) => x.id === "passif:8535hj");
    assert.ok(dProp && dProp.k === "x");
    assert.match(dProp.h ?? "", /不加逗号/);
    expectGrade(
      ps,
      "passif:8535hj",
      [
        "Votre proposition sera examinée par le comité mardi prochain.",
        "Votre proposition sera examinée mardi prochain par le comité.",
      ],
      [
        "Votre proposition sera examiné par le comité mardi prochain.",
        "Votre proposition, mardi prochain, sera examinée par le comité.",
      ],
    );

    const dFromage = ps.drills.find((x) => x.id === "passif:v7ngys");
    assert.ok(dFromage && dFromage.k === "f");
    assert.match(dFromage.h ?? "", /保留动词 fabriquer.*原施动者/);
    expectGrade(ps, "passif:v7ngys", ["est fabriqué par les bergers"], ["est produit par les bergers", "se fabrique par les bergers", "se fabrique", "est fabriqué"]);

    const dComporte = ps.drills.find((x) => x.id === "passif:sgx0rx");
    assert.ok(dComporte && dComporte.k === "f");
    assert.match(dComporte.h ?? "", /保留动词 comporter/);
    expectGrade(ps, "passif:sgx0rx", ["comporte trois chambres"], ["est comporté de trois chambres", "comporte de trois chambres", "se compose de trois chambres"]);

    assert.match(ps.rules.find((r) => r.id === "passif-pc-a-ete")!.text, /更常见/);
  }

  // R5: de/des definite anchor & par/de dual-use
  {
    const dChenes = ps.drills.find((x) => x.k === "c" && x.s.includes("mêmes arbres centenaires"));
    assert.ok(dChenes && dChenes.k === "c", "R5: 1k3vxz9 must carry an explicit definite anchor");
    const dSuivi = ps.drills.find((x) => x.k === "c" && x.s.includes("suivi par un inconnu"));
    assert.ok(dSuivi && dSuivi.k === "c", "R5: missing suivi par drill");
    assert.ok(!dSuivi.o.includes("de"), "R5: 1xwqivo must not fault de");
    const rDe = ps.rules.find((r) => r.id === "passif-agent-de")!;
    assert.match(rDe.text, /泛指即使带有后置修饰也可用 de/);
    const rPar = ps.rules.find((r) => r.id === "passif-agent-par")!;
    assert.doesNotMatch(rPar.text, /阻断静态 de|须用 par/);
  }

  // R6: No absolute ban on il est un + job; reviewed triples preserved
  {
    const ciCovText = readFileSync("data/grammar/coverage/cest-ilest.json", "utf8");
    assert.doesNotMatch(ciCovText, /任何语体下禁止|任何语体下都不能|不能说 il est un/);
    for (const rid of ["ci-ilest-adj-job", "ci-job-modified"]) {
      assert.doesNotMatch(ci.rules.find((r) => r.id === rid)!.text, /任何语体下都不能|禁止 il est un/);
    }
    const matCi = (data.matrices ?? []).find((m) => m.id === "mat-cest-ilest");
    assert.ok(matCi, "R6: missing mat-cest-ilest");
    assert.ok(matCi.pitfalls?.some((p) => p.wrong === "Il est un bon médecin." && p.right === "{c:C'est} un bon médecin."));
    assert.ok(ci.pitfalls?.some((p) => p.wrong === "Il est un médecin." && p.right === "{c:C'est} un médecin. / {c:Il} est médecin."));
    for (const id of ["cest-ilest:xo5dus", "cest-ilest:kua4xw", "cest-ilest:6l1mpl", "cest-ilest:1qn0909", "cest-ilest:1c9bzj1"]) {
      const d = ci.drills.find((x) => x.id === id);
      assert.ok(d, `R6: missing ${id}`);
      assert.doesNotMatch(d.y, /不能说 il est un|不能说 elle est une|任何语体下/);
    }
    assert.match(ci.drills.find((x) => x.id === "cest-ilest:1qn0909")!.h ?? "", /中性指认句式/);
    assert.match(ci.drills.find((x) => x.id === "cest-ilest:1c9bzj1")!.h ?? "", /中性指认句式/);
  }

  // R7: ci-nationality-cap uses case-sensitive choice drills only; v0uak1 distractors are capitalization errors
  {
    const natDrills = ci.drills.filter((d) => d.g === "ci-nationality-cap");
    assert.ok(natDrills.length >= 4 && natDrills.every((d) => d.k === "c"), "R7: ci-nationality-cap drills must be case-sensitive choice drills");
    const dBelge = natDrills.find((d) => d.k === "c" && d.s.includes("Il est belge"));
    assert.ok(dBelge && dBelge.k === "c");
    assert.ok(!dBelge.o.some((o) => o.startsWith("Il est un Belge")), "R7: v0uak1 must not fault grammatical capitalization with il est un");
    assert.ok(dBelge.o.some((o) => o.includes("un belge")), "R7: v0uak1 must test lowercase nationality noun");
  }

  // R8: pardonner human subject, detached vs absolute participle, formula Cela n'a pas été commis
  {
    const rExc = ps.rules.find((r) => r.id === "passif-exceptions")!;
    assert.match(rExc.text, /仅指以「人」作被动主语/);
    assert.ok(!ps.drills.some((d) => d.g === "passif-exceptions" && d.s.includes("votre erreur a été pardonnée")));
    assert.ok(ps.drills.some((d) => d.g === "passif-exceptions" && d.s.includes("elle a été pardonnée")));
    const rLit = ps.rules.find((r) => r.id === "passif-literary-impersonal")!;
    assert.match(rLit.text, /分离过去分词.*独立分词从句/);
    assert.ok(ps.drills.some((d) => d.g === "passif-literary-impersonal" && d.s.includes("Les travaux terminés, le pont a rouvert")));
    const rPron = ps.rules.find((r) => r.id === "passif-agent-pronoun")!;
    assert.ok(!rPron.formula?.some((f) => f.includes("Ce n'a pas été commis")), "R8: formula must not use Ce n'a pas été commis");
  }

  // R9: interrogation coordinated indirect si + same-clause coordinated predicates
  {
    const iq = pointById("interrogation");
    const rInd = iq.rules.find((r) => r.id === "int-indirect-noun-inv")!;
    assert.match(rInd.text, /并列谓语/);
    assert.doesNotMatch(rInd.text, /仅并列同一动词后/);
    const dSiFix = iq.drills.find((d) => d.k === "f" && d.s.includes("si Paul viendra avec nous et que Marie"));
    assert.ok(dSiFix && dSiFix.k === "f" && dSiFix.id, "R9: coordinated indirect si fix drill must use two subjects");
    expectGrade(iq, dSiFix.id, ["et si Marie"], ["et que Marie", "et"]);
    assert.ok(
      iq.drills.some((d) => d.k === "f" && d.r.length === 0 && d.s.includes("s'il viendra avec nous et apportera les dossiers")),
      "R9: must include valid same-clause coordinated predicates drill",
    );
  }

  // R10: Per-form evidence assertions & two broken examples fixed
  {
    assert.ok(
      !ci.rules.some((r) => r.ex.some(([fr]) => fr.includes("Qui sont-ce ?") && fr.includes("Ç'a été"))),
      "R10: broken Q&A example Qui sont-ce ? — Ç'a été must be split",
    );
    assert.ok(
      !ps.rules.some((r) => r.ex.some(([fr]) => fr.includes("Elle {k:n'}{v:a} {k:pas} encore {v:été} examin{a:ée}"))),
      "R10: broken example with missing candidature/y antecedent must be fixed",
    );

    const uw = (pat: string) => new RegExp(`(?<!\\p{L})(?:${pat})(?!\\p{L})`, "iu");
    assertRuleFormEvidence(ci, "ci-cest-det-noun", [
      ["C'est nous", uw("c'est nous")],
      ["C'est vous", uw("c'est vous")],
      ["Ce sont eux", uw("ce sont eux")],
      ["Ce sont elles", uw("ce sont elles")],
      ["spoken C'est eux", uw("c'est eux")],
      ["spoken C'est elles", uw("c'est elles")],
      ["spoken c'est + plural noun", uw("c'est (?:mes|les|des)")],
      ["celui de", uw("celui de")],
      ["celle de", uw("celle de")],
      ["des centaines de", uw("des centaines de")],
    ]);
    assertRuleFormEvidence(ci, "ci-ilest-adj-job", [
      ["devenir", uw("est devenue?")],
      ["rester", uw("est restée?")],
    ]);
    assertRuleFormEvidence(ci, "ci-cest-comment", [
      ["C'est bon bodily/food", uw("c'est vraiment bon")],
      ["C'est bien", uw("c'est très bien")],
    ]);
    assertRuleFormEvidence(ci, "ci-time-date", [
      ["il est temps de", uw("il est temps de")],
      ["il est temps que", uw("il est temps que")],
    ]);
    // midi & minuit: examples and drills where the blank tests il est for midi / minuit
    const timeEx = ci.rules.find((r) => r.id === "ci-time-date")!.ex.map(([fr]) => fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"));
    assert.ok(timeEx.some((t) => uw("midi").test(t)) && timeEx.some((t) => uw("minuit").test(t)), "R10: ci-time-date ex must include midi and minuit");
    assert.ok(ci.drills.some((d) => d.g === "ci-time-date" && uw("midi").test(d.s)), "R10: ci-time-date drill must test midi");
    assert.ok(ci.drills.some((d) => d.g === "ci-time-date" && uw("minuit").test(d.s)), "R10: ci-time-date drill must test minuit");
    assertRuleFormEvidence(ci, "ci-il-y-a-voila", [
      ["voici", uw("voici")],
      ["voilà", uw("voilà")],
    ]);
    assertRuleFormEvidence(ci, "ci-weather-il-fait", [
      ["il fait du vent", uw("du vent")],
      ["du soleil", uw("du soleil")],
      ["weather il y a", uw("il y a")],
      ["il pleut", uw("il pleut")],
      ["il neige", uw("il neige")],
      ["il gèle", uw("il gèle")],
      ["object il est froid", uw("il est froid")],
    ]);
    assertRuleFormEvidence(ci, "ci-questions-singular", [
      ["Qui est-ce", uw("qui est-ce")],
      ["Qu'est-ce que c'est", uw("qu'est-ce que c'est")],
      ["C'est qui", uw("c'est qui")],
      ["C'est quoi", uw("c'est quoi")],
    ]);
    assertRuleFormEvidence(ci, "ci-tense-neg-neutral", [
      ["ce ne sont pas des", uw("ce ne sont pas des")],
      ["ce n'est pas du", uw("ce n'est pas du")],
      ["c'était", uw("c'était")],
      ["ce sera", uw("ce sera")],
      ["ce serait", uw("ce serait")],
      ["ça a été", uw("ça a été")],
    ]);
    assertRuleFormEvidence(ci, "ci-literary-register-variants", [
      ["ce fut", uw("ce fut")],
      ["ce furent", uw("ce furent")],
      ["il est existential", uw("il est des moments")],
      ["ce doit être", uw("ce doit être")],
      ["ce peut être", uw("ce peut être")],
      ["ce me semble", uw("ce me semble")],
      ["Qui sont-ce", uw("qui sont-ce")],
      ["ç'a été", uw("ç'a été")],
    ]);

    assertRuleFormEvidence(ps, "passif-formation", [
      ["clitic y", uw("y ont été")],
      ["clitic en", uw("en ont été")],
      ["clitic lui", uw("lui a été")],
    ]);
    assertRuleFormEvidence(ps, "passif-agent-par", [
      ["dynamic entourer", uw("entourée par")],
      ["dynamic suivre", uw("suivi par")],
      ["dynamic accompagner", uw("accompagnés par")],
    ]);
    assertRuleFormEvidence(ps, "passif-alternatives", [
      ["se faire", uw("s'est fait")],
      ["se voir", uw("s'est vu")],
    ]);
    // passif-agent-de: suivi d', précédé d', accompagné de (examples & drills where blank tests preposition/participle)
    const deEx = ps.rules.find((r) => r.id === "passif-agent-de")!.ex.map(([fr]) => fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"));
    assert.ok(deEx.some((t) => /suivie d'/iu.test(t)), "R10: passif-agent-de ex must include suivie d'");
    assert.ok(deEx.some((t) => /précédé d'/iu.test(t)), "R10: passif-agent-de ex must include précédé d'");
    assert.ok(deEx.some((t) => uw("accompagné de").test(t)), "R10: passif-agent-de ex must include accompagné de");
    assert.ok(ps.drills.some((d) => d.g === "passif-agent-de" && /suivie d'/iu.test(d.s) && drillAnswerText(d).some((a) => /^d'/.test(a))), "R10: passif-agent-de drill must test suivie d'");
    assert.ok(ps.drills.some((d) => d.g === "passif-agent-de" && drillAnswerText(d).some((a) => /précédé d'/iu.test(a))), "R10: passif-agent-de drill must test précédé d'");
    assert.ok(ps.drills.some((d) => d.g === "passif-agent-de" && uw("accompagné de").test(d.s) && drillAnswerText(d).includes("de")), "R10: passif-agent-de drill must test accompagné de");
    assertRuleFormEvidence(ps, "passif-modal-inf", [
      ["sembler", uw("semble être")],
      ["paraître", uw("paraît être")],
    ]);
    assertRuleFormEvidence(ps, "passif-vs-etre-pc", [
      ["monter transitive passive", uw("ont été montées")],
      ["sortir transitive passive", uw("ont été sortis?|ont été sorties")],
      ["rentrer transitive passive", uw("ont été rentrées?")],
      ["passer transitive passive", uw("a été passé")],
    ]);
    assertRuleFormEvidence(ps, "passif-exceptions", [
      ["obéir", uw("obéis?")],
      ["désobéir", uw("désobéie?")],
      ["pardonner", uw("pardonnée?")],
      ["peser", uw("pesés?")],
      ["mesurer", uw("mesurés?|mesurée")],
      ["coûter", uw("coûte(?:r)?")],
      ["valoir", uw("vaut|valoir")],
      ["pouvoir", uw("pouvoir|peut")],
    ]);
    assertRuleFormEvidence(ps, "passif-literary-impersonal", [
      ["fut", uw("fut signé")],
      ["furent", uw("furent ratifiées|furent")],
      ["aura été", uw("aura été")],
      ["auront été", uw("auront été")],
      ["eut été", uw("eut été")],
      ["eurent été", uw("eurent été")],
      ["detached participle", uw("terminés avant midi")],
      ["absolute participle", uw("terminés")],
      ["impersonal que clause", uw("il a été décidé que")],
    ]);

    const iq = pointById("interrogation");
    assert.ok(
      iq.rules.find((r) => r.id === "int-identity-questions")!.ex.some(([fr]) => fr.includes("photosynthèse")),
      "R10: interrogation int-identity-questions must include neutral definition example",
    );
    assert.ok(
      iq.drills.some((d) => d.g === "int-identity-questions" && d.s.includes("photosynthèse")),
      "R10: interrogation int-identity-questions must include neutral definition drill",
    );
  }

  // 10. Rework seq 2 regression locks (R1, R2, R3, R4, R6, R10)
  {
    const instrMap = JSON.parse(readFileSync("data/grammar/checks/instructions.json", "utf8")) as Record<
      string,
      { cue: string; starts?: string; tense?: string; compound?: boolean; structure?: string; source: string }
    >;

    // R1: counterexample-free choice drills, including the paired motion clauses.
    const dCaAEte = ci.drills.find((d) => d.k === "c" && d.g === "ci-tense-neg-neutral" && d.s.includes("plus facile que prévu"));
    assert.ok(dCaAEte && dCaAEte.k === "c", "R1: missing ça a été choice drill");
    assert.ok(!dCaAEte.s.includes("examen oral"), "R1: ça a été drill must not have masculine singular antecedent examen oral");

    const dTables = ps.drills.find((d) => d.k === "c" && d.s.includes("les tables du jardin ont été rentrées"));
    assert.ok(dTables && dTables.k === "c");
    assert.ok(!dTables.o.some((o) => /tables du jardin sont rentrées|cartons sont sortis|sont rentrées et les cartons sont sortis/u.test(o)));

    const dScanner = ps.drills.find((d) => d.k === "c" && d.s.includes("au scanner par l'agent"));
    assert.ok(dScanner && dScanner.k === "c");
    assert.ok(!dScanner.o.some((o) => /(?:^|son sac )est passé$/u.test(o)));

    const dValises2 = ps.drills.find((d) => d.k === "c" && d.s.includes("nos valises ont été montées"));
    assert.ok(dValises2 && dValises2.k === "c");
    assert.ok(!dValises2.o.some((o) => o.includes("sont montées")));

    const dDescendre = ps.drills.find((d) => d.k === "c" && d.g === "passif-vs-etre-pc" && d.s.includes("sont descendus"));
    assert.ok(dDescendre && dDescendre.k === "c");
    assert.ok(!dDescendre.o.includes("ont été descendus"), "R1: 5mnsp6 must not fault valid passive ont été descendus");
    assert.match(dDescendre.s.slice(dDescendre.b[0], dDescendre.b[1]), /sont descendus.*ont été descendues/i);

    const dEntree = ci.drills.find((d) => d.k === "c" && d.g === "ci-cest-adv-prep" && d.s.includes("c'est ici"));
    assert.ok(dEntree && dEntree.k === "c");
    assert.ok(!dEntree.s.includes("du musée"), "R1: gm6ntv must not leave masculine antecedent musée before c'est ici");

    const dFr = ci.drills.find((d) => d.k === "c" && d.g === "ci-nationality-cap" && d.s.includes("c'est une Française"));
    assert.ok(dFr && dFr.k === "c");
    assert.ok(!dFr.o.includes("elle est une Française"), "R1: hnw7zv must not fault elle est une Française");

    // R2: passif:1fhpri5, passif:k2a2fu, and ALL passif-vs-etre-pc drills unified (no absolute PC wording)
    const dRecomp = ps.drills.find((d) => d.id === "passif:1fhpri5");
    assert.ok(dRecomp && dRecomp.k === "f", "R2: missing passif:1fhpri5");
    assert.match(dRecomp.h ?? "", /日常口语叙述/, "R2: 1fhpri5 must carry spoken narrative register hint");
    assert.match(dRecomp.y, /日常叙述常用/, "R2: 1fhpri5 y must align with pitfall wording");
    expectGrade(ps, "passif:1fhpri5", ["a été récompensée"], ["fut récompensée", "est récompensée"]);
    assert.ok(instrMap["passif:1fhpri5"], "R2: passif:1fhpri5 must be registered in instructions.json");

    const dSophie = ps.drills.find((d) => d.id === "passif:k2a2fu");
    assert.ok(dSophie && dSophie.k === "c", "R2: missing passif:k2a2fu");
    assert.match(dSophie.h ?? "", /与 « On a invité Sophie » 保持同一时态/);
    assert.equal(instrMap["passif:k2a2fu"].compound, true);
    assert.match(dSophie.e?.["est invitée"] ?? "", /与提示中 On a invité Sophie 的时态不同/);
    const letter = ps.drills.find((d) => d.id === "passif:1smgj23");
    assert.ok(letter && letter.k === "c" && !letter.o.includes("est envoyée"));
    assert.match(dSophie.y, /日常叙述.*常用复合过去时被动/);
    assert.match(dSophie.e?.["est invitée"] ?? "", /日常叙述.*常用复合过去时被动/);

    for (const d of ps.drills.filter((x) => x.g === "passif-vs-etre-pc")) {
      const texts = [d.y, ...(d.k === "c" ? Object.values(d.e ?? {}) : [])];
      for (const txt of texts) {
        assert.doesNotMatch(
          txt,
          /必须用复合过去时|要用复合过去时|过去被动须用|不能只用\s*est/,
          `R2: passif-vs-etre-pc ${d.id} has conflicting absolute PC wording: ${txt}`,
        );
      }
    }

    // R3 & R4: instructions.json registrations and tightened hints + gradeWritten checks
    const dNous2 = ci.drills.find((d) => d.id === "cest-ilest:eodr1r");
    assert.ok(dNous2 && dNous2.k === "f");
    assert.match(dNous2.h ?? "", /只调整原句主谓结构.*不扩写/);
    expectGrade(ci, "cest-ilest:eodr1r", ["C'est nous"], ["Ce sont nous", "Nous", "C'est nous qui sonnons"]);
    assert.ok(instrMap["cest-ilest:eodr1r"]?.starts === "C'est", "R3: eodr1r must be registered in instructions.json");

    assert.ok(instrMap["cest-ilest:1syxig3"]?.starts === "j'ai", "R3: 1syxig3 must be registered in instructions.json");

    const dReunion = ci.drills.find((d) => d.k === "t" && d.g === "ci-cest-adv-prep" && d.s.includes("réunion"));
    assert.ok(dReunion && dReunion.k === "t" && dReunion.id, "R3: missing ci-cest-adv-prep time drill");
    assert.ok(instrMap[dReunion.id]?.starts === "c'est", `R3: ${dReunion.id} must be registered in instructions.json`);
    expectGrade(ci, dReunion.id, ["c'est à"], ["elle est à", "ça va être à", "ce sera à", "ça est à"]);

    const dFromage2 = ps.drills.find((d) => d.id === "passif:v7ngys");
    assert.ok(dFromage2 && dFromage2.k === "f");
    assert.match(dFromage2.h ?? "", /保留动词 fabriquer/);
    assert.ok(instrMap["passif:v7ngys"]?.starts === "est fabriqué", "R4: v7ngys must be registered in instructions.json");
    expectGrade(
      ps,
      "passif:v7ngys",
      ["est fabriqué par les bergers"],
      ["est produit par les bergers", "se fabrique par les bergers", "se fabrique", "est fabriqué"],
    );

    const dMaquette = ps.drills.find((d) => d.id === "passif:1qb4yr3");
    assert.ok(dMaquette && dMaquette.k === "x");
    assert.match(dMaquette.h ?? "", /Nous 直接作主语.*宾语名词组紧跟分词后/);
    assert.ok(instrMap["passif:1qb4yr3"]?.tense === "pres" && instrMap["passif:1qb4yr3"]?.compound === true);
    expectGrade(
      ps,
      "passif:1qb4yr3",
      ["Nous avons dessiné cette maquette."],
      [
        "Nous, on a dessiné cette maquette.",
        "Nous l'avons dessinée, cette maquette.",
        "Nous sommes dessiné cette maquette.",
      ],
    );

    const dComporte2 = ps.drills.find((d) => d.k === "f" && d.g === "passif-exceptions" && d.s.includes("est comporté de"));
    assert.ok(dComporte2 && dComporte2.k === "f" && dComporte2.id);
    assert.ok(instrMap[dComporte2.id]?.starts === "comporte", `R4: ${dComporte2.id} must be registered with starts: comporte`);
    expectGrade(
      ps,
      dComporte2.id,
      ["comporte trois chambres"],
      ["est comporté de trois chambres", "comporte de trois chambres", "se compose de trois chambres"],
    );

    for (const id of [
      "passif:u0m6gj",
      "passif:1af32kj",
      "passif:9gpb8t",
      "passif:aikhp2",
      "passif:vqmi2r",
      "passif:1fhpri5",
      "passif:142maiw",
      "cest-ilest:17dvtm7",
      "cest-ilest:6wencb",
      "cest-ilest:1rny08f",
      "cest-ilest:8r07v5",
      "cest-ilest:1sejtmr",
    ]) {
      assert.ok(instrMap[id], `R3/R4/R6: ${id} must be registered in instructions.json`);
    }

    // R6: ALL cest-ilest drills unified (no absolute ban on il est un / elle est une + job) + 3 transform hints
    for (const d of ci.drills) {
      const texts = [d.y, ...(d.k === "c" ? Object.values(d.e ?? {}) : [])];
      for (const txt of texts) {
        assert.doesNotMatch(
          txt,
          /不能说\s*(?:il est un|elle est une)|一旦有冠词.{0,8}必须用\s*c'est|必须改用\s*c'est|职业加上形容词.{0,16}必须带冠词|任何语体下/,
          `R6: cest-ilest ${d.id} conflicts with tiered job wording: ${txt}`,
        );
      }
    }
    for (const [id, right, wrong] of [
      ["cest-ilest:17dvtm7", "C'est un photographe très connu.", "Il est un photographe très connu."],
      ["cest-ilest:6wencb", "C'est une chanteuse très populaire.", "Elle est une chanteuse très populaire."],
      ["cest-ilest:1rny08f", "C'est une journaliste.", "Elle est une journaliste."],
    ] as const) {
      const d = ci.drills.find((x) => x.id === id);
      assert.ok(d && d.k === "x");
      assert.match(d.h ?? "", /中性指认句式/, `R6: ${id} must specify neutral identification structure`);
      expectGrade(ci, id, [right], [wrong]);
    }

    // R10: Complete per-form and dual-sided discrimination evidence
    const uw2 = (pat: string) => new RegExp(`(?<!\\p{L})(?:${pat})(?!\\p{L})`, "iu");
    assertRuleFormEvidence(ci, "ci-cest-det-noun", [
      ["whole duration singular c'est", uw2("c'est deux heures")],
      ["whole amount singular c'est", uw2("c'est quatre-vingts euros")],
    ]);
    assert.ok(
      ci.rules.find((r) => r.id === "ci-cest-det-noun")!.ex.some(([fr]) => uw2("ce sont trois années").test(fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"))),
      "R10: ci-cest-det-noun ex must include ce sont trois années",
    );
    assert.ok(
      ci.drills.some((d) => d.g === "ci-cest-det-noun" && uw2("ce sont trois années").test(d.s) && drillAnswerText(d).includes("ce sont")),
      "R10: ci-cest-det-noun drill must test ce sont on trois années",
    );
    assert.ok(
      ci.rules.find((r) => r.id === "ci-ilest-adj-job")!.ex.some(([fr]) => uw2("elle est française").test(fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"))),
      "R10: ci-ilest-adj-job ex must include nationality predicate",
    );
    assert.ok(
      ci.drills.some((d) => d.g === "ci-ilest-adj-job" && uw2("elle est française").test(d.s) && drillAnswerText(d).includes("elle est")),
      "R10: ci-ilest-adj-job drill must test elle est on française",
    );
    // ci-cest-comment: concrete elle est + agreed adj (example + drill testing chère)
    const commentEx = ci.rules.find((r) => r.id === "ci-cest-comment")!.ex.map(([fr]) => fr.replace(/\{[a-z]:([^}]+)\}/g, "$1"));
    assert.ok(commentEx.some((t) => uw2("elle est chère").test(t)), "R10: ci-cest-comment ex must include concrete elle est chère");
    assert.ok(
      ci.drills.some((d) => d.g === "ci-cest-comment" && uw2("elle est chère").test(d.s) && drillAnswerText(d).includes("chère")),
      "R10: ci-cest-comment drill must test concrete elle est chère",
    );
    assertRuleFormEvidence(ci, "ci-time-date", [
      ["clock lateness il est déjà tard", uw2("il est déjà tard")],
      ["evaluative timing c'est trop tard", uw2("c'est trop tard")],
    ]);
    assertRuleFormEvidence(ps, "passif-vs-etre-pc", [
      ["descendre intransitive active", uw2("sont descendus")],
      ["descendre transitive passive", uw2("ont été descendues")],
    ]);
    assertRuleFormEvidence(ps, "passif-no-coi", [
      ["dire à qqn", uw2("on m'a dit")],
      ["donner à qqn", uw2("on nous a donné")],
      ["offrir à qqn", uw2("on lui a offert")],
      ["promettre à qqn", uw2("on ne leur a rien promis")],
      ["accorder qqch à qqn", uw2("a été accordé aux employés")],
      ["répondre à qqn", uw2("on ne lui a pas encore répondu")],
      ["demander à qqn", uw2("on m'a demandé")],
    ]);
    // Dual-sided discrimination evidence for peser/mesurer (action passive + measure active) & possessive avoir
    assertRuleFormEvidence(ps, "passif-exceptions", [
      ["peser action passive", uw2("(?:est pesé|sont pesés)")],
      ["peser measure active", uw2("(?:est pesé et pèse|pèse trois kilos)")],
      ["mesurer action passive", uw2("est mesurée")],
      ["mesurer measure active", uw2("mesure(?:nt)? deux mètres")],
      ["possessive avoir active", uw2("ce studio a (?:une grande terrasse|deux grandes fenêtres)")],
    ]);
    assert.ok(
      ps.drills.some(
        (d) =>
          d.g === "passif-exceptions" &&
          uw2("est pesé et pèse trois kilos").test(d.s) &&
          drillAnswerText(d).some((a) => uw2("est mesurée.*mesure deux mètres.*est pesé et pèse").test(a)),
      ),
      "R10: passif-exceptions must have a drill forcing discrimination on both action and measure senses of peser & mesurer",
    );
  }
});

test("9b coverage batch (opposition-concession, connecteurs): contracts, pools, drills, distractors, tiers, malgre que, grading, cross, choice-guards, frozen & LT baseline", () => {
  const BATCH_9B = ["opposition-concession", "connecteurs"] as const;
  const pools: Record<(typeof BATCH_9B)[number], readonly [number, number, number]> = {
    "opposition-concession": [40, 20, 18],
    connecteurs: [41, 20, 22],
  };
  const newRanges: Record<(typeof BATCH_9B)[number], readonly [number, number]> = {
    "opposition-concession": [45, 58],
    connecteurs: [55, 72],
  };
  const oldSparseRules = [
    ["opposition-concession", "oc-encore-que"],
    ["opposition-concession", "oc-que-ou-que"],
    ["opposition-concession", "oc-si-aussi-tout-que"],
    ["opposition-concession", "oc-il-nempeche-or"],
    ["connecteurs", "conn-discourse-markers"],
    ["connecteurs", "conn-concess-idioms"],
    ["connecteurs", "conn-donc-position"],
    ["connecteurs", "conn-en-effet-en-fait"],
  ] as const;

  for (const id of BATCH_9B) {
    assert.ok(COVERAGE_REQUIRED.includes(id), `COVERAGE_REQUIRED missing ${id}`);
  }
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  const pointById = (id: string) => {
    const p = data.points.find((x) => x.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const drillById = (pt: GrammarPoint, id: string) => {
    const d = pt.drills.find((x) => x.id === id);
    assert.ok(d, `missing drill ${id}`);
    return d;
  };
  const ids = (prefix: string, n: number) =>
    Array.from({ length: n }, (_, i) => prefix + String(i + 1).padStart(2, "0"));

  const newDrillsFile = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-clause-9b.json", "utf8"),
  ) as {
    drills: Record<string, { k?: string; s?: string; q?: string; x?: unknown[]; r?: string[]; g: string }[]>;
  };

  const ABS_9B = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/u;
  const CIRCLED_RE = /[①-⑩]/u;

  const actualCross9b: Record<string, [string, ...string[]]> = {};
  const allCrossEndpoints = new Set<string>();
  for (const f of files) {
    const raw = f.data as {
      point?: string;
      items?: {
        cross?: {
          owner: { point: string; rule: string };
          peers: { point: string; rule: string }[];
        };
      }[];
    };
    if (!raw.point || !Array.isArray(raw.items)) continue;
    for (const it of raw.items) {
      if (!it.cross) continue;
      const pts = [it.cross.owner.point, ...it.cross.peers.map((p) => p.point)];
      for (const a of pts) for (const b of pts) if (a !== b) allCrossEndpoints.add(`${a}->${b}`);
    }
  }

  let totalNew = 0;
  for (const id of BATCH_9B) {
    const pt = pointById(id);
    const cov = JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as {
      point: string;
      candidates: { id: string; by: string; text: string }[];
      items: {
        id: string;
        kind: string;
        strength: "must" | "preferred" | "recognize";
        rule: string;
        drills?: { s: string }[];
        cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
      }[];
      decisions: { id: string }[];
    };

    // 1. Candidate pool & concise texts
    const [fCnt, aCnt, oCnt] = pools[id];
    assert.deepEqual(
      cov.candidates.map((c) => c.id).sort(),
      [...ids("A-", aCnt), ...ids("F-", fCnt), ...ids("O-", oCnt)],
      `${id}: candidate pool mismatch`,
    );
    for (const c of cov.candidates) {
      assert.ok([...c.text].length <= 40, `${id} candidate ${c.id} text > 40 chars`);
    }

    // 2. All 6 kinds, strength bounds, every item (including recognize) has >= 1 drill
    const kinds = new Set(cov.items.map((it) => it.kind));
    assert.equal(kinds.size, 6, `${id}: expected all 6 kinds`);
    const counts = { must: 0, preferred: 0, recognize: 0 };
    for (const it of cov.items) {
      counts[it.strength]++;
      assert.ok((it.drills?.length ?? 0) >= 1, `${id}: item ${it.id} (${it.strength}) needs >= 1 drill`);
      if (it.cross) {
        const sig: [string, ...string[]] = [
          `${it.cross.owner.point}#${it.cross.owner.rule}`,
          ...it.cross.peers.map((p) => `${p.point}#${p.rule}`).sort(),
        ];
        if (actualCross9b[it.cross.topic]) {
          assert.deepEqual(actualCross9b[it.cross.topic], sig, `inconsistent 9b cross ${it.cross.topic}`);
        } else {
          actualCross9b[it.cross.topic] = sig;
        }
      }
    }
    assert.ok(counts.preferred >= 3, `${id}: preferred >= 3`);
    assert.ok(counts.recognize >= 4, `${id}: recognize >= 4`);
    assert.ok(cov.decisions.length >= 6, `${id}: decisions >= 6`);

    // 3. Per-rule drill count >= 3, examples 2..8, no circled digits, no absolutes, no literal subjonctif
    const tiersPresent = new Set(pt.rules.map((r) => r.tier));
    assert.deepEqual([...tiersPresent].sort(), ["advanced", "core", "detail"], `${id}: all 3 tiers non-empty`);
    const seenEx = new Set<string>();
    for (const r of pt.rules) {
      const rDrills = pt.drills.filter((d) => d.g === r.id);
      assert.ok(rDrills.length >= 3, `${id}.${r.id}: expected >= 3 drills, got ${rDrills.length}`);
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}.${r.id}: ex count ${r.ex.length} out of [2, 8]`);
      assert.equal(CIRCLED_RE.test(r.text), false, `${id}.${r.id}: circled digit`);
      assert.equal(ABS_9B.test(r.text), false, `${id}.${r.id}: absolute wording in text`);
      assert.equal(r.text.toLowerCase().includes("subjonctif"), false, `${id}.${r.id}: literal subjonctif`);
      for (const ex of r.ex) {
        const key = normCoverageText(ex[0]);
        assert.ok(!seenEx.has(key), `${id}: duplicate example ${ex[0]}`);
        seenEx.add(key);
      }
    }
    for (const d of pt.drills) {
      if (d.k === "c") {
        const ans = d.s.slice(...d.b);
        for (const opt of d.o) {
          if (opt === ans) continue;
          const why = d.e?.[opt];
          assert.ok(typeof why === "string" && why.trim().length > 0, `${id} drill ${d.id}: empty distractor why for ${opt}`);
        }
      }
    }

    // 4. New drills file counts, all 4 kinds, fix ratio in [1/3, 2/3], tuple distractors, real-signature personLeak
    const added = newDrillsFile.drills[id] ?? [];
    totalNew += added.length;
    const [minNew, maxNew] = newRanges[id];
    assert.ok(added.length >= minNew && added.length <= maxNew, `${id}: new drill count ${added.length} not in [${minNew}, ${maxNew}]`);
    const addedKinds = new Set(added.map((d) => d.k ?? "c"));
    for (const k of ["c", "t", "f", "x"]) {
      assert.ok(addedKinds.has(k), `${id}: missing drill kind ${k} in new drills`);
    }
    const addedFix = added.filter((d) => d.k === "f");
    const okRatio = addedFix.filter((d) => (d.r?.length ?? 0) === 0).length / addedFix.length;
    assert.ok(okRatio >= 1 / 3 && okRatio <= 2 / 3, `${id}: fix r=[] ratio ${okRatio} outside [1/3, 2/3]`);
    for (const nd of added) {
      if (!nd.k || nd.k === "c") {
        assert.ok(Array.isArray(nd.x) && nd.x.length >= 2 && nd.x.length <= 3, `${id}: bad x on ${nd.s}`);
        for (const pair of nd.x) {
          assert.ok(
            Array.isArray(pair) && pair.length === 2 && typeof pair[0] === "string" && typeof pair[1] === "string" && pair[1].trim().length > 0,
            `${id}: distractor tuple required on ${nd.s}`,
          );
        }
        const m = nd.s?.match(/\[([^\]]+)\]/);
        if (m) {
          const ans = m[1];
          for (const [opt] of nd.x as [string, string][]) {
            assert.equal(personLeak(ans, opt), null, `${id}: personLeak on ${nd.s} (${ans} vs ${opt})`);
          }
        }
      }
    }
    assert.ok((pt.related ?? []).length <= 12, `${id}: related length <= 12`);
  }
  assert.ok(totalNew >= 100 && totalNew <= 130, `9b total new drills ${totalNew} outside [100, 130]`);

  // 5. Old sparse rules (0-3 drills) each reach >= 5; CONN cause/conseq/but new <= 12; discourse new >= 10
  for (const [pid, rid] of oldSparseRules) {
    const cnt = pointById(pid).drills.filter((d) => d.g === rid).length;
    assert.ok(cnt >= 5, `${pid}#${rid}: expected >= 5 drills, got ${cnt}`);
  }
  const connAdded = newDrillsFile.drills.connecteurs ?? [];
  const causeConseqButNew = connAdded.filter((d) =>
    ["conn-cause-clause", "conn-cause-noun", "conn-consequence", "conn-but-subject"].includes(d.g),
  ).length;
  assert.ok(causeConseqButNew <= 12, `CONN cause/consequence/but new drills ${causeConseqButNew} > 12`);
  const discourseNew = connAdded.filter((d) =>
    ["conn-discourse-markers", "conn-discourse-addition", "conn-discourse-reformulate"].includes(d.g),
  ).length;
  assert.ok(discourseNew >= 10, `CONN discourse new drills ${discourseNew} < 10`);

  // 6. Promoted rules are NOT in detail tier
  const oc = pointById("opposition-concession");
  const conn = pointById("connecteurs");
  for (const rid of ["oc-si-aussi-tout-que", "oc-que-ou-que"]) {
    const r = oc.rules.find((x) => x.id === rid);
    assert.ok(r && r.tier !== "detail", `OC ${rid} must not be in detail tier`);
  }
  for (const rid of ["conn-en-effet-en-fait", "conn-donc-position", "conn-or-reasoning"]) {
    const r = conn.rules.find((x) => x.id === rid);
    assert.ok(r && r.tier !== "detail", `CONN ${rid} must not be in detail tier`);
  }

  // 7. All 10 malgré que drills follow Ruling 5
  for (const [pt, id, keepOrig] of [
    [oc, "opposition-concession:gp4ppe", "Malgré qu'"],
    [oc, "opposition-concession:1s3wra5", "Malgré qu'il soit"],
    [conn, "connecteurs:1y4yxvb", "Malgré qu'"],
    [conn, "connecteurs:1n671wl", "Malgré qu'il"],
  ] as const) {
    const d = drillById(pt, id);
    assert.equal(d.k, "f");
    assert.deepEqual(d.r, [], `${id}: malgré que fix drill must set r=[]`);
    assert.equal(d.tier, "detail", `${id}: must keep detail tier`);
    assert.ok(d.h.includes("日常口语") && d.h.includes("可能"), `${id}: must carry symmetric non-leaking hint`);
    assert.equal(gradeWritten(d, keepOrig).result, "right", `${id}: keeping original must grade right`);
  }
  for (const [pt, id] of [
    [oc, "opposition-concession:1s8l5im"],
    [conn, "connecteurs:181bkpu"],
  ] as const) {
    const d = drillById(pt, id);
    assert.equal(d.k, "c");
    assert.equal(d.tier, "detail", `${id}: must keep detail tier`);
    assert.ok(!d.o.some((opt) => /malgré\s+qu/iu.test(opt)), `${id}: must replace malgré que distractor`);
  }
  for (const [pt, id] of [
    [oc, "opposition-concession:1g9hvam"],
    [oc, "opposition-concession:158c8t7"],
    [oc, "opposition-concession:dihvqj"],
    [oc, "opposition-concession:1nm0pgv"],
  ] as const) {
    const d = drillById(pt, id);
    assert.equal(d.k, "c");
    const mqWhy = Object.entries(d.e ?? {}).find(([k]) => /malgré\s+qu/iu.test(k))?.[1] ?? "";
    assert.ok(mqWhy.length > 0, `${id}: expected malgré que option explanation`);
    assert.doesNotMatch(mqWhy, /不规范|不接\s*que/u, `${id}: malgré que why must cite indicative/syntax clue`);
  }

  // 8. Other Ruling 3 & 6 & 5 regressions and written grading positive/negative checks
  const dE6 = drillById(oc, "opposition-concession:e6xjtm");
  assert.equal(dE6.k, "c");
  assert.ok(!dE6.o.includes("seraient"), "e6xjtm must drop seraient");
  const d16l = drillById(oc, "opposition-concession:16l1tto");
  assert.equal(d16l.k, "c");
  assert.ok(!d16l.o.includes("quand même"), "16l1tto must drop quand même");
  const d1k6 = drillById(oc, "opposition-concession:1k6q8bk");
  assert.equal(d1k6.k, "f");
  assert.deepEqual(d1k6.r, [], "1k6q8bk par contre must not be marked grammatically wrong");
  assert.equal(gradeWritten(d1k6, "par contre").result, "right");
  const d1pl = drillById(oc, "opposition-concession:1plllhe");
  assert.equal(d1pl.k, "c");
  assert.ok(!d1pl.o.includes("pourtant il"), "1plllhe must drop pourtant il");
  const dX1q = drillById(conn, "connecteurs:x1qgfr");
  assert.equal(dX1q.k, "c");
  assert.ok(!dX1q.o.includes("À cause de"), "x1qgfr must drop À cause de");
  const dYmg = drillById(conn, "connecteurs:ymg3c4");
  assert.equal(dYmg.k, "c");
  assert.ok(!dYmg.o.includes("grâce à"), "ymg3c4 must drop grâce à");

  // Positive/negative written grading checks (literal inputs only, no self-proof)
  const dIsex = drillById(conn, "connecteurs:isexos");
  assert.equal(dIsex.k, "t");
  assert.equal(gradeWritten(dIsex, "Puisque").result, "right");
  assert.equal(gradeWritten(dIsex, "Étant donné que").result, "right");
  assert.equal(gradeWritten(dIsex, "Comme").result, "right");
  assert.equal(gradeWritten(dIsex, "Vu que").result, "right");
  assert.equal(gradeWritten(dIsex, "Du fait que").result, "right");
  assert.equal(gradeWritten(dIsex, "Car").result, "wrong");
  const dCsh = drillById(oc, "opposition-concession:cshrgq");
  assert.equal(dCsh.k, "t");
  assert.equal(gradeWritten(dCsh, "Cependant").result, "right");
  assert.equal(gradeWritten(dCsh, "Toutefois").result, "right");
  assert.equal(gradeWritten(dCsh, "Néanmoins").result, "right");
  assert.equal(gradeWritten(dCsh, "Pourtant").result, "right");
  assert.equal(gradeWritten(dCsh, "Bien que").result, "wrong");
  const d1ur = drillById(oc, "opposition-concession:1urtd8d");
  assert.equal(d1ur.k, "t");
  assert.equal(gradeWritten(d1ur, "quand même").result, "right");
  assert.equal(gradeWritten(d1ur, "tout de même").result, "right");
  assert.equal(gradeWritten(d1ur, "malgré").result, "wrong");
  const dBww = drillById(conn, "connecteurs:bwwmns");
  assert.equal(dBww.k, "t");
  assert.equal(gradeWritten(dBww, "Bien que").result, "right");
  assert.equal(gradeWritten(dBww, "Malgré que").result, "wrong");
  assert.equal(gradeWritten(dBww, "Même si").result, "wrong");
  assert.ok(dBww.h.includes("规范书面语") && dBww.h.includes("两词") && dBww.h.includes("以 B 开头"));

  // 8b. R2 distractor regressions (all formerly valid distractors removed, incl. 183g5rs Quel que & 6tzbdt d'abord)
  for (const [pt, id, forbidden] of [
    [oc, "opposition-concession:1oa29h6", "Pourtant"],
    [oc, "opposition-concession:nz8jhv", "Quand même"],
    [oc, "opposition-concession:183g5rs", "Où que"],
    [oc, "opposition-concession:183g5rs", "Quel que"],
    [oc, "opposition-concession:1qyu9dp", "pourtant"],
    [conn, "connecteurs:hi0g4z", "En fait"],
    [conn, "connecteurs:6tzbdt", "notamment"],
    [conn, "connecteurs:6tzbdt", "d'abord"],
    [conn, "connecteurs:1a9kj0z", "finalement"],
    [conn, "connecteurs:1m8yz6e", "si bien"],
  ] as const) {
    const d = drillById(pt, id);
    assert.equal(d.k, "c");
    assert.ok(!d.o.includes(forbidden), `${id} must not use valid distractor ${forbidden}`);
  }
  const d183 = drillById(oc, "opposition-concession:183g5rs");
  assert.equal(d183.k, "c");
  assert.doesNotMatch(Object.values(d183.e ?? {}).join("\n"), /不能直接接代词主语/u);

  // 8c. R3 written/fix/transform regressions (literal inputs, positive & negative, plus narrowed-hint & replaced-drill checks)
  for (const [pt, id, accepts, rejects] of [
    [
      oc,
      "opposition-concession:1624o0y",
      [
        "Le festival a été un succès, malgré les retards.",
        "Le festival, malgré les retards, a été un succès.",
      ],
      ["Malgré de les retards, le festival a été un succès."],
    ],
    [
      oc,
      "opposition-concession:2omopt",
      ["Plutôt que", "Plutôt que de"],
      ["Malgré"],
    ],
    [
      oc,
      "opposition-concession:1hj8p56",
      ["Quelque", "Si", "Aussi", "Pour", "Toutes"],
      ["Quelques"],
    ],
    [
      oc,
      "opposition-concession:1rua6ef",
      ["Qu'il vienne ou qu'il parte tôt, la réunion aura lieu comme prévu."],
      ["La réunion, qu'il vienne ou qu'il parte tôt, aura lieu comme prévu."],
    ],
    [
      oc,
      "opposition-concession:wasjhp",
      ["Quelle que soit la difficulté de cette épreuve, nous irons jusqu'au bout."],
      ["Nous irons jusqu'au bout, quelle que soit la difficulté de cette épreuve."],
    ],
    [
      oc,
      "opposition-concession:kb5df4",
      ["Bien qu'il pleuve, nous allons nous promener."],
      ["Nous allons nous promener bien qu'il pleuve."],
    ],
    [
      conn,
      "connecteurs:kztgj9",
      [
        "Ce quartier, bien qu'il soit excentré, attire de nombreuses familles.",
        "Bien qu'excentré, ce quartier attire de nombreuses familles.",
      ],
      ["Bien que ce quartier est excentré, il attire de nombreuses familles."],
    ],
    [
      conn,
      "connecteurs:1xposqo",
      [
        "Ce musée, bien qu'il soit petit, attire des milliers de visiteurs.",
        "Bien que petit, ce musée attire des milliers de visiteurs.",
      ],
      ["Bien que ce musée est petit, il attire des milliers de visiteurs."],
    ],
    [
      conn,
      "connecteurs:j4bycr",
      ["Ce médicament est si efficace que les symptômes disparaissent en une heure."],
      [
        "Ce médicament est très efficace que les symptômes disparaissent en une heure.",
        "Ce médicament est efficace à un point tel que les symptômes disparaissent en une heure.",
        "Ce médicament est si efficace qu'en une heure les symptômes disparaissent.",
      ],
    ],
    [
      conn,
      "connecteurs:1vi1t4a",
      [
        "La médiathèque élargit ses horaires pour que les salariés puissent venir après le travail.",
        "La médiathèque élargit ses horaires, pour que les salariés puissent venir après le travail.",
      ],
      [
        "La médiathèque, pour que les salariés puissent venir après le travail, élargit ses horaires.",
        "Pour que les salariés puissent venir après le travail, la médiathèque élargit ses horaires.",
      ],
    ],
    [
      conn,
      "connecteurs:qqd6e9",
      ["Malgré le loyer élevé, nous gardons cet appartement."],
      ["Nous gardons cet appartement malgré le loyer élevé."],
    ],
    [
      conn,
      "connecteurs:145fm2a",
      ["à la suite de", "par suite de", "suite à"],
      ["grâce à"],
    ],
    [
      conn,
      "connecteurs:1l7hyzw",
      ["à la suite du", "par suite du", "suite au"],
      ["grâce au"],
    ],
    [
      conn,
      "connecteurs:1cfoe1g",
      ["c'est pour cette raison que", "c'est la raison pour laquelle"],
      ["c'est pourquoi que"],
    ],
    [
      conn,
      "connecteurs:n5eqdk",
      ["Par voie de conséquence", "De fait", "Partant"],
      ["Car"],
    ],
    [conn, "connecteurs:1s7i3lx", ["si", "tellement", "à tel point", "à ce point"], ["très"]],
    [conn, "connecteurs:nuzb8w", ["pour payer"], ["pour que je paie", "à seule fin de payer"]],
    [
      conn,
      "connecteurs:1qb4ri5",
      ["pour faire"],
      [
        "pour que nous fassions",
        "afin de faire",
        "histoire de faire",
        "avec pour objectif de faire",
        "à seule fin de faire",
        "de sorte à faire",
      ],
    ],
    [
      conn,
      "connecteurs:ljgp3e",
      ["afin de corriger"],
      [
        "afin que tu corriges",
        "pour corriger",
        "histoire de corriger",
        "avec pour objectif de corriger",
        "à seule fin de corriger",
        "de sorte à corriger",
      ],
    ],
    [conn, "connecteurs:1w4v2jz", ["de fait"], ["au fait"]],
    [conn, "connecteurs:1gch7ar", ["ou"], ["or", "en pratique", "dans les faits"]],
    [conn, "connecteurs:1i9tbrd", ["quant"], ["quand", "Pour ce qui concerne le"]],
    [conn, "connecteurs:234nfz", ["grâce à"], ["à cause de", "en raison de", "du fait de", "de par"]],
    [conn, "connecteurs:1xwd993", ["à cause de", "à la suite de"], ["grâce à", "en raison de", "suite à", "compte tenu de"]],
    [conn, "connecteurs:25mybp", ["Parce que"], ["Car", "Comme", "Puisque", "Dans la mesure où"]],
    [conn, "connecteurs:124ahkb", ["Parce qu'il"], ["Car il", "Comme il", "Puisqu'il", "Dans la mesure où il"]],
    [conn, "connecteurs:11gze8n", ["parce que"], ["comme", "car", "puisque", "dans la mesure où"]],
    [conn, "connecteurs:11cr8p3", ["à tel point", "à ce point"], ["très", "si", "tellement", "à un tel point"]],
    [
      conn,
      "connecteurs:scgr6k",
      ["Non seulement cette réforme allège-t-elle les démarches, mais elle accélère aussi le traitement des dossiers."],
      ["Seulement cette réforme allège les démarches, mais elle accélère aussi le traitement des dossiers."],
    ],
  ] as const) {
    const d = drillById(pt, id);
    assert.ok(d.k === "t" || d.k === "f" || d.k === "x");
    for (const ok of accepts) assert.equal(gradeWritten(d, ok).result, "right", `${id}: expected right for ${ok}`);
    for (const bad of rejects) assert.equal(gradeWritten(d, bad).result, "wrong", `${id}: expected wrong for ${bad}`);
  }
  // R3 open-synonym new fix drills converted to closed choice drills (1ntfjhj -> 1311lwo, 1ppw8xk -> lhrf22)
  const d1311 = drillById(conn, "connecteurs:1311lwo");
  assert.equal(d1311.k, "c");
  assert.equal(d1311.s.slice(...d1311.b), "En réalité");
  assert.ok(d1311.o.includes("En effet"));
  const dLhrf = drillById(conn, "connecteurs:lhrf22");
  assert.equal(dLhrf.k, "c");
  assert.equal(dLhrf.s.slice(...dLhrf.b), "Ensuite");
  assert.ok(dLhrf.o.includes("Puis ensuite"));

  // 8d. R9 & R3 instruction-constrained drills registered in instructions.json
  const inst = JSON.parse(readFileSync("data/grammar/checks/instructions.json", "utf8")) as Record<
    string,
    { cue: string; starts?: string }
  >;
  for (const [pt, id, mustContain] of [
    [oc, "opposition-concession:1qz6pkz", "Elle modifie"],
    [oc, "opposition-concession:wru41a", "Il a beau"],
    [oc, "opposition-concession:mt3fu3", "Elle a beau"],
    [oc, "opposition-concession:dbz8ap", "Bien qu"],
    [oc, "opposition-concession:1rua6ef", "置于句首"],
    [oc, "opposition-concession:wasjhp", "置于句首"],
    [oc, "opposition-concession:kb5df4", "置于句首"],
    [conn, "connecteurs:scgr6k", "Non seulement 置句首"],
    [conn, "connecteurs:1vudx5q", "把原因放在句首"],
    [conn, "connecteurs:1sexdte", "改写开头"],
    [conn, "connecteurs:1vi1t4a", "目的从句置于句末"],
    [conn, "connecteurs:qqd6e9", "置于句首"],
    [conn, "connecteurs:j4bycr", "用 si … que"],
    [conn, "connecteurs:nuzb8w", "单音节目的介词"],
    [conn, "connecteurs:bwwmns", "规范书面语"],
    [conn, "connecteurs:1qb4ri5", "沿用划线部分的第一个词"],
    [conn, "connecteurs:ljgp3e", "沿用划线部分的第一个词"],
    [conn, "connecteurs:124ahkb", "以 p 开头、由两个词组成的原因连词"],
    [conn, "connecteurs:25mybp", "以 p 开头、由两个词组成的原因连词"],
    [conn, "connecteurs:11gze8n", "以 p 开头、由两个词组成的原因连词"],
    [conn, "connecteurs:11cr8p3", "以 à 开头、以 point 结尾、共三个词的短语"],
    [conn, "connecteurs:1xwd993", "以 à 开头"],
    [conn, "connecteurs:234nfz", "以 g 开头"],
    [oc, "opposition-concession:183o6h6", "三个词"],
    [oc, "opposition-concession:4ccque", "两个词"],
    [oc, "opposition-concession:i0r48h", "四词固定表达"],
    [oc, "opposition-concession:15ey0pi", "两个词"],
    [conn, "connecteurs:1cfoe1g", "c'est …"],
    [conn, "connecteurs:1j1htoc", "两词短语（en …）"],
    [conn, "connecteurs:hdt8k0", "两词短语"],
    [conn, "connecteurs:jawssu", "把 donc 移到助动词 avons 后面"],
  ] as const) {
    const entry = inst[id];
    assert.ok(entry, `instructions.json missing ${id}`);
    const d = drillById(pt, id);
    assert.ok((d.h ?? "").includes(entry.cue), `${id}: hint does not contain declared cue "${entry.cue}"`);
    assert.ok((d.h ?? "").includes(mustContain), `${id}: hint missing narrowing phrase "${mustContain}"`);
  }

  // R3: narrowed correction hints never tell whether the sentence is wrong. The purpose and the causal
  // conjunction drills share one hint verbatim; the others carry the same frame on correct sentences too.
  const fixHint = (id: string) => {
    const d = drillById(conn, "connecteurs:" + id);
    assert.equal(d.k, "f");
    assert.ok(
      d.h.startsWith("划线部分是否成立？（可能无误，也可能需要修改；如需修改，"),
      `${id}: hint must leave open whether the sentence is correct`,
    );
    assert.doesNotMatch(d.h, /不定式|原句(?:正确|有误)|同主语/u, `${id}: hint gives the diagnosis away`);
    return { hint: d.h, correct: d.r.length === 0 };
  };
  for (const ids of [
    ["1qb4ri5", "ljgp3e", "18jzcl7", "sa73qp", "1mx6155"],
    ["25mybp", "124ahkb", "11gze8n", "1kjcukq"],
    ["1xwd993", "1789lgl"],
    ["234nfz", "1reoxm8"],
  ]) {
    const group = ids.map(fixHint);
    assert.equal(new Set(group.map((x) => x.hint)).size, 1, `${ids.join(", ")} must share one hint`);
    assert.ok(group.some((x) => x.correct) && group.some((x) => !x.correct), `${ids.join(", ")}: hint gives the answer away`);
  }
  const h11cr8p3 = fixHint("11cr8p3");
  const hn3t58b = fixHint("n3t58b");
  assert.ok(!h11cr8p3.correct && hn3t58b.correct);
  for (const h of [h11cr8p3.hint, hn3t58b.hint]) {
    assert.ok(h.includes("共三个词的短语"), `degree/consequence pair hint must share neutral 3-word phrase frame: ${h}`);
    assert.doesNotMatch(h, /程度/u, `degree/consequence pair hint must stay neutral: ${h}`);
  }
  for (const id of ["connecteurs:25mybp", "connecteurs:124ahkb", "connecteurs:11gze8n", "connecteurs:11cr8p3"]) {
    assert.ok(inst[id]?.starts, `${id} must declare starts in instructions.json`);
  }

  // 8e. R4, R5 & R19 form-demonstration and discourse context assertions on coverage items
  type CovItem = { id: string; claim?: string; cue?: string; examples?: string[]; drills?: { s: string }[] };
  const covItems = (id: string) =>
    new Map(
      (JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as { items: CovItem[] }).items.map((it) => [
        it.id,
        it,
      ]),
    );
  const connCov = covItems("connecteurs");
  const ocCov = covItems("opposition-concession");
  const checkForms = (
    map: Map<string, CovItem>,
    itemId: string,
    exPatterns: RegExp[],
    drillPatterns: RegExp[],
  ) => {
    const it = map.get(itemId);
    assert.ok(it, `missing coverage item ${itemId}`);
    const exText = (it.examples ?? []).join("\n");
    const drillText = (it.drills ?? []).map((x) => x.s).join("\n");
    for (const re of exPatterns) assert.match(exText, re, `${itemId} examples missing ${re}`);
    for (const re of drillPatterns) assert.match(drillText, re, `${itemId} drills missing ${re}`);
  };
  checkForms(connCov, "conn-conseq-ainsi-inv", [/ainsi faut-il/i], [/ainsi faut-il/i]);
  checkForms(connCov, "conn-disc-enfin-finalement", [/finalement/i, /\benfin\b/i], [/finalement/i, /\benfin\b/i]);
  const dFinal = drillById(conn, "connecteurs:6tzbdt");
  assert.equal(dFinal.k, "c");
  assert.equal(dFinal.s.slice(...dFinal.b), "finalement");
  assert.ok(dFinal.o.includes("enfin"), "6tzbdt must contrast finalement (answer) against enfin (distractor)");
  // The speakers hoped for the opposite outcome and regret this one, and the verb names a state that goes on:
  // the sentence itself excludes the awaited, relieved and impatient readings of enfin, and lists nothing.
  for (const clue of ["Nous rêvions de nous installer à Marseille", "restés à Lille", "à notre grand regret"])
    assert.ok(dFinal.s.includes(clue), `6tzbdt must keep the clue "${clue}" that rules out enfin`);
  for (const clue of ["rêvions", "à notre grand regret"])
    assert.ok(dFinal.e?.enfin?.includes(clue), `6tzbdt: the reason against enfin must cite "${clue}"`);
  assert.ok(dFinal.y.includes("à notre grand regret"));
  assert.doesNotMatch(
    connCov.get("conn-disc-enfin-finalement")?.claim ?? "",
    /而非\s*finalement|不能收束列举/u,
  );
  checkForms(
    connCov,
    "conn-conseq-clause-mood",
    [/si bien que .* est\b/i, /de sorte que la ligne est\b/i, /de sorte que chacun t'entende\b/i],
    [/si bien que .* n'a rouvert\b/i, /de sorte que la ligne est\b/i, /de sorte que les habitants puissent\b/i],
  );
  checkForms(
    connCov,
    "conn-but-de-peur",
    [/de peur d['’]/i, /de peur qu['’]/i],
    [/de peur d['’]/i, /de peur qu['’]/i],
  );
  assert.doesNotMatch(
    `${connCov.get("conn-but-de-peur")?.claim ?? ""}\n${connCov.get("conn-but-de-peur")?.cue ?? ""}`,
    /de crainte/i,
    "conn-but-de-peur claim/cue must not list unpracticed de crainte",
  );
  checkForms(
    connCov,
    "conn-conseq-degree-err",
    [
      ...["si", "tellement", "à tel point", "à ce point"].map(
        (form) => new RegExp(`(?:^| )${form} \\S+ qu(?:e\\b|['’])`, "im"),
      ),
      /\btellement que\b/i,
      /\btant\b/i,
      /\btant (?!de )\S+ que\b/i,
      /\btant de\b/i,
    ],
    [/\bsi \S+ que\b/i, /\btellement que\b/i, /\btant\b/i, /\btant de\b/i],
  );
  checkForms(
    connCov,
    "conn-cause-err-car-front",
    ["Parce que", "Comme", "Puisque", "Étant donné que"].map(
      (form) => new RegExp(`(?:^| / )${form} [^,./]+, `, "m"),
    ),
    [/^Comme .+, /m, /^Puisque .+, /m],
  );
  // The alternatives above are accepted in these drills but do not appear in their sentence text.
  for (const [itemId, drill] of [
    ["conn-cause-err-car-front", dIsex],
    ["conn-conseq-degree-err", drillById(conn, "connecteurs:1s7i3lx")],
  ] as const) {
    assert.ok(connCov.get(itemId)?.drills?.some(({ s }) => s === drill.s), `${itemId} must cite ${drill.id}`);
  }
  checkForms(
    connCov,
    "conn-or-vs-ou-err",
    [/\bor\b/i, /\bmais\b/i, /\bdonc\b/i, /\bou\b/i],
    [/\bor\b/i, /\bmais\b/i, /\bdonc\b/i, /\bou\b/i],
  );
  checkForms(connCov, "conn-concess-malgre-que-rec", [/malgré qu['’]/i], [/malgré qu['’]/i]);
  checkForms(connCov, "conn-en-effet-no-redundancy", [/en effet/i], [/redondance.*en effet/i]);
  checkForms(
    connCov,
    "conn-en-effet-err-misuse",
    [/en fait/i, /en réalité/i],
    [/En fait/i, /En réalité/i],
  );
  checkForms(
    connCov,
    "conn-cause-car-comme-puisque",
    [/\.\s*Car\b/, /\bvu que\b/i, /\bcomme\b/i],
    [/\.\s*Car\b/, /\bvu que\b/i, /\bcomme\b/i],
  );
  checkForms(
    connCov,
    "conn-cause-non-que-pretexte-et-que",
    [/sous prétexte d['’]/i, /sous prétexte qu['’]/i],
    [/sous prétexte d['’]/i, /sous prétexte qu['’]/i],
  );
  checkForms(connCov, "conn-disc-reformulate", [/en d['’]autres termes/i], [/en d['’]autres termes/i]);
  checkForms(
    connCov,
    "conn-disc-conclusion-register",
    [/En conclusion/i, /En somme/i, /\bbref\b/i],
    [/En conclusion/i, /En somme/i],
  );
  assert.doesNotMatch(
    `${connCov.get("conn-disc-conclusion-register")?.claim ?? ""}\n${connCov.get("conn-disc-conclusion-register")?.cue ?? ""}`,
    /Pour conclure/i,
    "conn-disc-conclusion-register claim/cue must not list unpracticed Pour conclure",
  );
  for (const cid of ["connecteurs:3rvn6p", "connecteurs:6d0lud"] as const) {
    const dc = drillById(conn, cid);
    assert.equal(dc.k, "c");
    assert.ok(dc.o.includes("Bref"), `${cid} must keep Bref register contrast`);
  }
  checkForms(connCov, "conn-disc-add-nuances", [/de plus/i], [/de plus/i]);
  checkForms(connCov, "conn-disc-err-puis-ensuite", [/\bpuis\b/i, /\bensuite\b/i], [/\bEnsuite\b/]);
  // R19: Every new conn-discourse-* choice drill must provide >= 2 sentences of context
  const discourseChoices = connAdded.filter((d) => d.g.startsWith("conn-discourse-") && (!d.k || d.k === "c"));
  assert.ok(discourseChoices.length >= 16, `expected >= 16 discourse choice drills, got ${discourseChoices.length}`);
  for (const nd of discourseChoices) {
    const sentEnds = (nd.s ?? "").match(/[.!?]/g) ?? [];
    assert.ok(sentEnds.length >= 2, `R19 discourse choice drill needs >= 2 sentences: ${nd.s}`);
  }
  checkForms(
    ocCov,
    "oc-bien-que-quoique-ind-rec",
    [/bien qu['’]il a\b/i, /quoique.*\best\b/i],
    [/bien qu['’]il a\b/i, /quoique.*\best\b/i],
  );
  checkForms(
    ocCov,
    "oc-opp-au-lieu-plutot-loin",
    [/au lieu de la voiture/i, /plutôt que céder/i],
    [/au lieu de la voiture/i, /plutôt que perdre/i],
  );
  checkForms(ocCov, "oc-opp-au-contraire-boundary", [/n'est pas.*au contraire/i, /préfère.*au contraire/i], [/au contraire/i]);
  checkForms(ocCov, "oc-opp-tandis-time", [/tandis qu['’]il pleut/i, /tandis que le public/i], [/tandis qu['’]il pleut/i, /tandis que le public/i]);
  checkForms(
    ocCov,
    "oc-meme-si-cond-rec",
    [/même s['’]il faudrait/i, /même si .* sera/i],
    [/même s['’]il faudrait/i, /même si cette réforme sera\b/i],
  );
  checkForms(
    ocCov,
    "oc-encore-que-cond-rec",
    [/encore qu['’]il faudrait/i, /encore que .* est/i],
    [/encore qu['’]il faudrait/i, /encore qu['’]elle ne peut\b/i],
  );
  checkForms(ocCov, "oc-malgre-que-register", [/Malgré qu['’]il soit/i, /malgré qu['’]il en ait/i], [/Malgré qu['’]il soit/i, /malgré qu['’]il en ait/i]);
  checkForms(
    ocCov,
    "oc-adverbs-certes",
    [/pourtant/i, /cependant/i, /néanmoins/i, /toutefois/i, /Certes.*pourtant/i],
    [/pourtant/i, /cependant/i, /néanmoins/i, /toutefois/i, /Certes.*pourtant/i],
  );
  checkForms(ocCov, "oc-sans-que-neg-scope", [/sans qu['’]aucun/i], [/sans qu['’]aucun/i]);

  // 9. Frozen & LT-baseline cleared to 0 for both 9b points
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  assert.equal(
    frozen.filter((x) => /^(opposition-concession|connecteurs):/.test(x.id)).length,
    0,
    "9b frozen entries must be cleared",
  );
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as {
    entries: { point: string }[];
  };
  assert.equal(
    ltBase.entries.filter((x) => (BATCH_9B as readonly string[]).includes(x.point)).length,
    0,
    "9b lt-baseline entries must be cleared",
  );

  // 10. Cross-link signatures (all 24 topics involving OC or CONN)
  const expectedCross9b: Record<string, [string, ...string[]]> = {
    "ainsi-fronted-inversion": [
      "registre-inversion#ri-optional-inv-adverbs",
      "adverbes#adv-sense-shifts",
      "connecteurs#conn-consequence",
    ],
    "aussi-therefore": [
      "registre-inversion#ri-aussi-therefore",
      "adverbes#adv-front-inversion",
      "cause-consequence#cc-dou-aussi-inv",
      "connecteurs#conn-consequence",
    ],
    "bien-que-same-subject-no-inf": [
      "subj-indicatif#mood-same-subject",
      "opposition-concession#oc-bien-que-meme-si",
      "subj-passe#sp-same-subject-inf",
      "subjonctif#subj-same-subject",
    ],
    "cause-prep-noun": [
      "cause-consequence#cc-cause-prep",
      "connecteurs#conn-cause-noun",
      "nominalisation#nom-negation-connectors",
    ],
    "cest-pourquoi-connector": [
      "cause-consequence#cc-conseq-basic",
      "connecteurs#conn-consequence",
      "mise-en-relief#mr-cest-parce-que",
    ],
    "concession-advanced-idioms": [
      "opposition-concession#oc-il-nempeche-or",
      "connecteurs#conn-concess-idioms",
    ],
    "concession-clause-mood-syntax": [
      "opposition-concession#oc-bien-que-meme-si",
      "connecteurs#conn-concess-clause",
    ],
    "concession-clause-to-prep": [
      "nominalisation#nom-negation-connectors",
      "connecteurs#conn-concess-prep-adv",
    ],
    "concession-prep-and-adverbs": [
      "opposition-concession#oc-malgre-adverbs",
      "connecteurs#conn-concess-prep-adv",
      "prepositions#prep-sans-compound",
    ],
    "concession-register-en-revanche": [
      "opposition-concession#oc-register-contrast",
      "connecteurs#conn-concess-prep-adv",
    ],
    "concessive-subjonctif-passe": [
      "subj-passe#sp-triggers",
      "opposition-concession#oc-bien-que-meme-si",
    ],
    "connector-or-reasoning": [
      "connecteurs#conn-or-reasoning",
      "opposition-concession#oc-il-nempeche-or",
    ],
    "en-effet-vs-en-fait": ["connecteurs#conn-en-effet-en-fait", "cause-consequence#cc-en-effet-vs-fait"],
    "formal-connector-register": [
      "registre-inversion#ri-register-upgrade",
      "connecteurs#conn-consequence",
    ],
    "malgre-que-register": [
      "opposition-concession#oc-malgre-adverbs",
      "subj-indicatif#mood-fixed-register",
      "subjonctif#subj-conjs",
    ],
    "meme-si-future-present": [
      "opposition-concession#oc-meme-si",
      "futur#si-no-futur",
    ],
    "meme-si-hypothetical-concession": [
      "opposition-concession#oc-meme-si",
      "cond-passe#cp-si-past",
      "conditionnel#si-hypothese",
      "plus-que-parfait#si-pqp",
    ],
    "meme-si-indicatif-vs-bien-que": [
      "opposition-concession#oc-meme-si",
      "subj-indicatif#mood-ind-conjs",
    ],
    "quand-bien-meme-concession": [
      "cond-passe#cp-concessive-comme-si",
      "opposition-concession#oc-meme-si",
    ],
    "quoique-and-indef-concessive": [
      "opposition-concession#oc-quoi-qui-ou-que",
      "subj-indicatif#mood-clause-syntax",
      "subjonctif#subj-b2-conjs",
      "subjonctif#subj-conjs",
    ],
    "sans-que-expletive-ne": [
      "subj-indicatif#mood-ne-expletif",
      "negation-nuances#nn-sans-neg",
      "opposition-concession#oc-sans-que",
    ],
    "sans-que-subjonctif": [
      "opposition-concession#oc-sans-que",
      "subjonctif#subj-conjs",
    ],
    "subjonctif-conjunctions": [
      "subjonctif#subj-conjs",
      "but#but-diff-subject-subj",
      "opposition-concession#oc-bien-que-meme-si",
      "subj-indicatif#mood-subj-conjs",
    ],
    "tandis-que-contrast-vs-time": [
      "opposition-concession#oc-opposition",
      "anteriorite#ant-simultaneite",
    ],
    "tout-en-concession": [
      "gerondif#ger-tout-en",
      "opposition-concession#oc-tout-en-gerondif",
    ],
  };
  assert.deepEqual(actualCross9b, expectedCross9b);

  // 11. drill-changes.json legacy gramSkip skips successor drill (mz2gp7 -> qc5tww)
  const successor = drillById(oc, "opposition-concession:qc5tww");
  assert.ok(
    oc.drillAliases?.["opposition-concession:qc5tww"]?.includes("opposition-concession:mz2gp7"),
    "drillAliases must map mz2gp7 -> qc5tww",
  );
  const skipProg = { cards: {}, gramSkip: ["opposition-concession:mz2gp7"] };
  assert.equal(countMatchingDrills(oc, skipProg, [], { includeDetail: true }), oc.drills.length - 1);
  assert.ok(!pickDrills(oc, skipProg, oc.drills.length, 1, [], { includeDetail: true }).includes(successor));

  // 12. choice-guards positive (must reject same-slot interchangeables) and negative (must allow valid register/boundary cases)
  // Covers all 17 9b guards (choice-guards.json:58-74) with >=1 reject + >=1 allow each, including R8 regression sentences.
  const mkChoice = (point: string, s: string, ans: string, distractors: string[]) => {
    const start = s.indexOf(ans);
    assert.ok(start >= 0, `missing ${ans} in ${s}`);
    return atlasQuestion(point, {
      id: `${point}:guard-test`,
      k: "c",
      s,
      b: [start, start + ans.length],
      o: [ans, ...distractors],
      e: Object.fromEntries(distractors.map((o) => [o, "test"])),
      h: "",
      z: "",
      y: "",
      g: point === "connecteurs" ? "conn-concess-clause" : "oc-malgre-adverbs",
    });
  };
  const guardCases: readonly [
    string,
    [string, string, string, string[]],
    [string, string, string, string[]],
  ][] = [
    [
      "1. OC pourtant/cependant",
      ["opposition-concession", "Il pleut ; pourtant, nous sortons.", "pourtant", ["cependant"]],
      ["opposition-concession", "Il pleut ; pourtant, nous sortons.", "pourtant", ["parce que"]],
    ],
    [
      "2. CONN pourtant/cependant",
      ["connecteurs", "Il pleut ; néanmoins, nous sortons.", "néanmoins", ["toutefois"]],
      ["connecteurs", "Il pleut ; néanmoins, nous sortons.", "néanmoins", ["donc"]],
    ],
    [
      "3. OC bien que/quoique (incl. curly apostrophe R8)",
      ["opposition-concession", "Bien qu’il pleuve, elle sort.", "Bien qu’", ["Quoiqu’"]],
      ["opposition-concession", "Bien qu’il pleuve, elle sort.", "Bien qu’", ["Malgré"]],
    ],
    [
      "4. CONN bien que/quoique",
      ["connecteurs", "Bien qu'il pleuve, nous sortons.", "Bien qu'", ["Quoiqu'"]],
      ["connecteurs", "Bien qu'il pleuve, nous sortons.", "Bien qu'", ["Parce qu'"]],
    ],
    [
      "5. OC bien que vs malgré que",
      ["opposition-concession", "Bien qu'il pleuve, nous sortons.", "Bien qu'", ["malgré qu'"]],
      ["opposition-concession", "Bien qu'il pleuve, nous sortons.", "Bien qu'", ["Même s'"]],
    ],
    [
      "6. CONN bien que vs malgré que (curly apostrophe)",
      ["connecteurs", "Quoiqu’il pleuve, nous sortons.", "Quoiqu’", ["malgré qu’"]],
      ["connecteurs", "Quoiqu’il pleuve, nous sortons.", "Quoiqu’", ["Malgré"]],
    ],
    [
      "7. OC alors que/tandis que",
      ["opposition-concession", "Paul lit, alors qu’elle court.", "alors qu’", ["tandis qu’"]],
      ["opposition-concession", "Paul lit, alors qu’elle court.", "alors qu’", ["pourtant"]],
    ],
    [
      "8. CONN alors que/tandis que",
      ["connecteurs", "Paul aime le sport, alors que son frère lit.", "alors que", ["tandis que"]],
      ["connecteurs", "Paul aime le sport, alors que son frère lit.", "alors que", ["pourtant"]],
    ],
    [
      "9. OC par contre/en revanche (R8 courant + formel regressions)",
      ["opposition-concession", "Le courant est coupé ; par contre, la lampe reste allumée.", "par contre", ["en revanche"]],
      [
        "opposition-concession",
        "Dans un rapport officiel, de façon soutenue : « Les ventes reculent ; en revanche, le trafic monte. »",
        "en revanche",
        ["par contre"],
      ],
    ],
    [
      "10. CONN par contre/en revanche (R8 formel regression)",
      ["connecteurs", "Un accord formel manque ; par contre, le dialogue continue.", "par contre", ["en revanche"]],
      [
        "connecteurs",
        "Dans un rapport officiel, en style soutenu : « Les ventes reculent ; en revanche, la boutique en ligne progresse. »",
        "en revanche",
        ["par contre"],
      ],
    ],
    [
      "11. OC quand même/tout de même",
      ["opposition-concession", "Il pleut ; il sort quand même.", "quand même", ["tout de même"]],
      [
        "opposition-concession",
        "Dans un courrier formel, on écrit : « Ce délai est court ; je livrerai tout de même vendredi. »",
        "tout de même",
        ["quand même"],
      ],
    ],
    [
      "12. CONN quand même/tout de même",
      ["connecteurs", "Ce travail est long ; il continue tout de même.", "tout de même", ["quand même"]],
      [
        "connecteurs",
        "Dans une lettre administrative soutenue : « Le délai est court ; nous répondrons tout de même. »",
        "tout de même",
        ["quand même"],
      ],
    ],
    [
      "13. OC malgré/en dépit de",
      ["opposition-concession", "Malgré la pluie, nous sortons.", "Malgré", ["En dépit de"]],
      [
        "opposition-concession",
        "Dans un rapport officiel, en style soutenu : « En dépit de la pluie, le chantier avance. »",
        "En dépit de",
        ["Malgré"],
      ],
    ],
    [
      "14. CONN malgré/en dépit de",
      ["connecteurs", "En dépit de la fatigue, il termine son texte.", "En dépit de", ["Malgré"]],
      [
        "connecteurs",
        "Dans une dissertation universitaire, de façon soutenue : « En dépit de ces limites, la thèse tient. »",
        "En dépit de",
        ["Malgré"],
      ],
    ],
    [
      "15. CONN donc/alors/du coup/par conséquent (R8 exclamation regression)",
      ["connecteurs", "Il pleut ; donc, elle ouvre son parapluie !", "donc", ["alors"]],
      [
        "connecteurs",
        "Dans un rapport officiel, de façon soutenue : « La nappe baisse ; par conséquent, on limite les prélèvements. »",
        "par conséquent",
        ["du coup"],
      ],
    ],
    [
      "16. CONN car vs parce que",
      ["connecteurs", "Nous restons, car il pleut.", "car", ["parce que"]],
      ["connecteurs", "Nous restons, car il pleut.", "car", ["pourtant"]],
    ],
    [
      "17. CONN parce que vs car",
      ["connecteurs", "Nous restons parce qu’il pleut.", "parce qu’", ["car"]],
      ["connecteurs", "C'est parce que la demande monte qu'on recrute.", "parce que", ["car"]],
    ],
  ];
  for (const [label, rejectCase, allowCase] of guardCases) {
    assert.throws(() => checkChoices([mkChoice(...rejectCase)]), `guard ${label} must reject`);
    assert.doesNotThrow(() => checkChoices([mkChoice(...allowCase)]), `guard ${label} must allow`);
  }
  // Extra R8 checks: bare "formel" in OC and emphatic interrogative/imperative donc allowed in CONN
  assert.throws(() =>
    checkChoices([
      mkChoice("opposition-concession", "Un accord formel manque ; par contre, le dialogue continue.", "par contre", [
        "en revanche",
      ]),
    ]),
  );
  assert.doesNotThrow(() =>
    checkChoices([
      mkChoice("connecteurs", "Mais où es-tu donc passé depuis ce matin ?", "donc", ["alors"]),
      mkChoice("connecteurs", "Entre donc te réchauffer, il gèle dehors !", "donc", ["alors"]),
    ]),
  );
});

test("preposition-8a coverage batch (prepositions, verbes-prep): contracts, provenance, drills, cross-links, semantic guards, skip migration, and frozen cleanup", () => {
  const BATCH_8A = ["prepositions", "verbes-prep"] as const;
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/u;
  const pointById = (id: string) => {
    const p = data.points.find((pt) => pt.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);
  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);

  // 1. Provenance (T1-new closed roster), item/candidate/decision/kind/strength/rule/pitfall/drill coverage.
  const expectedCounts = {
    prepositions: { items: 39, must: 30, preferred: 4, recognize: 5, rules: 14, pitfalls: 10, drills: 178, detail: 5, newDrills: 93 },
    "verbes-prep": { items: 33, must: 27, preferred: 3, recognize: 3, rules: 14, pitfalls: 13, drills: 188, detail: 8, newDrills: 104 },
  } as const;
  const newDrillsRaw = JSON.parse(
    readFileSync("data/grammar/new-drills/coverage-preposition-8a.json", "utf8"),
  ) as { drills: Record<string, { k?: string; s?: string; q?: string; x?: unknown[]; r?: string[] }[]> };
  assert.equal(
    (newDrillsRaw.drills.prepositions?.length ?? 0) + (newDrillsRaw.drills["verbes-prep"]?.length ?? 0),
    197,
    "batch 8a total new drills must match budgeted 197 (<= 200 ceiling)",
  );

  const allCrossEndpoints = new Set<string>();
  const actualCross8a: Record<string, [string, ...string[]]> = {};
  for (const id of BATCH_8A) {
    const exp = expectedCounts[id];
    const pt = pointById(id);
    assert.equal(pt.rules.length, exp.rules, `${id} rule count`);
    assert.equal((pt.pitfalls ?? []).length, exp.pitfalls, `${id} pitfall count`);
    assert.equal(pt.drills.length, exp.drills, `${id} retained drill count`);
    assert.equal(pt.drills.filter((d) => drillTier(pt, d) === "detail").length, exp.detail, `${id} detail drill count`);
    assert.equal(newDrillsRaw.drills[id]?.length ?? 0, exp.newDrills, `${id} new drills count`);

    // Every rule has 2..8 examples and >= 3 retained drills.
    for (const r of pt.rules) {
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}#${r.id} example count ${r.ex.length}`);
      assert.ok(pt.drills.filter((d) => d.g === r.id).length >= 3, `${id}#${r.id} needs >= 3 drills`);
      assert.doesNotMatch(r.text + " " + r.h + " " + (r.formula ?? []).join(" "), ABS_RE, `${id}#${r.id} ABS_RE`);
    }
    assert.doesNotMatch(pt.intro + " " + pt.motto + " " + (pt.decide ?? []).join(" "), ABS_RE, `${id} header ABS_RE`);

    // Drill kind floors: c >= 10, t >= 4, f >= 5 (both error and correct >= 2).
    const cDrills = pt.drills.filter((d) => d.k === "c");
    const tDrills = pt.drills.filter((d) => d.k === "t");
    const fDrills = pt.drills.filter((d) => d.k === "f");
    assert.ok(cDrills.length >= 10, `${id} choice >= 10`);
    assert.ok(tDrills.length >= 4, `${id} type >= 4`);
    assert.ok(fDrills.length >= 5, `${id} fix >= 5`);
    assert.ok(fDrills.filter((d) => d.r.length === 0).length >= 2, `${id} fix-correct >= 2`);
    assert.ok(fDrills.filter((d) => d.r.length > 0).length >= 2, `${id} fix-error >= 2`);

    // Every retained choice drill explains every distractor without ABS_RE.
    for (const d of cDrills) {
      const ans = d.s.slice(d.b[0], d.b[1]);
      for (const opt of d.o) {
        if (opt === ans) continue;
        const why = d.e?.[opt];
        assert.ok(typeof why === "string" && why.trim().length > 0, `${id}: empty distractor why on ${d.id}/${opt}`);
        assert.doesNotMatch(why, ABS_RE, `${id}: ABS_RE in distractor why on ${d.id}/${opt}`);
      }
    }

    const file = files.find((f) => f.file.endsWith(`/${id}.json`));
    assert.ok(file?.data, `missing coverage file for ${id}`);
    const contract = file!.data as {
      listers: { model: string; mode: string }[];
      candidates: { by: string; id: string; text: string }[];
      decisions: { id: string; positions: Record<string, string> }[];
      items: {
        id: string;
        kind: string;
        strength: string;
        cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
      }[];
    };
    assert.deepEqual(contract.listers, [
      { model: "astra", mode: "draft-author" },
      { model: "neon", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ]);
    assert.equal(contract.items.length, exp.items, `${id} item count`);
    assert.equal(contract.items.filter((i) => i.strength === "must").length, exp.must, `${id} must count`);
    assert.equal(contract.items.filter((i) => i.strength === "preferred").length, exp.preferred, `${id} preferred count`);
    assert.equal(contract.items.filter((i) => i.strength === "recognize").length, exp.recognize, `${id} recognize count`);
    const kinds = new Set(contract.items.map((i) => i.kind));
    for (const k of ["condition", "blocker", "exception", "register", "boundary", "error"]) {
      assert.ok(kinds.has(k), `${id} missing coverage kind ${k}`);
    }
    for (const by of ["astra", "neon", "opus"]) {
      assert.ok(contract.candidates.some((c) => c.by === by), `${id} missing candidate by ${by}`);
    }
    assert.ok(contract.decisions.length >= 5, `${id} needs >= 5 decisions`);

    for (const item of contract.items) {
      if (!item.cross) continue;
      const sig: [string, ...string[]] = [
        `${item.cross.owner.point}#${item.cross.owner.rule}`,
        ...item.cross.peers.map((ep) => `${ep.point}#${ep.rule}`).sort(),
      ];
      if (actualCross8a[item.cross.topic]) {
        assert.deepEqual(actualCross8a[item.cross.topic], sig, `inconsistent 8a cross ${item.cross.topic}`);
      } else {
        actualCross8a[item.cross.topic] = sig;
      }
      for (const ep of [item.cross.owner, ...item.cross.peers]) {
        allCrossEndpoints.add(`${id}->${ep.point}`);
        allCrossEndpoints.add(`${ep.point}->${id}`);
      }
    }
  }

  // 2. Previously 0/1/2-drill rules now have >= 5 drills and non-detail deterministic-error/active placement.
  const prepPt = pointById("prepositions");
  const vpPt = pointById("verbes-prep");
  for (const [pt, tags] of [
    [prepPt, ["prep-unit-price-le", "prep-en-confiance-croire"]],
    [vpPt, ["vp-demander-obliger-switch", "vp-prep-ce-que-clause"]],
  ] as const) {
    for (const g of tags) {
      const rule = pt.rules.find((r) => r.id === g)!;
      assert.equal(rule.tier, "advanced", `${pt.id}#${g} must be promoted to advanced`);
      assert.ok(pt.drills.filter((d) => d.g === g).length >= 5, `${pt.id}#${g} must have >= 5 drills`);
    }
  }

  // 3. Pitfall triad locks (exact [wrong, right, tag] triples).
  const expectedPitfalls8a: Record<(typeof BATCH_8A)[number], [string, string, string][]> = {
    prepositions: [
      ["Ce matin, j'ai bu une tasse à café.", "Ce matin, j'ai bu une tasse {p:de} café.", "prep-de-content-cat"],
      ["Je vais au bureau en pied.", "Je vais au bureau {p:à} pied.", "prep-transport"],
      ["Je suis venu au lycée à bus.", "Je suis venu au lycée {p:en} bus.", "prep-transport"],
      ["Je t'attends en ma voiture.", "Je t'attends {p:dans} ma voiture.", "prep-en-vs-dans"],
      ["J'ai emprunté ce livre de Julien.", "J'ai emprunté ce livre {p:à} Julien.", "prep-a-from-person-adj"],
      ["J'ai confié la clé à lui et elle.", "J'ai confié la clé {p:à} lui et {p:à} elle.", "prep-repeat-coord"],
      ["La responsable a annoncé la nouvelle à ses clients et de ses fournisseurs.", "La responsable a annoncé la nouvelle {p:à} ses clients et {p:à} ses fournisseurs.", "prep-repeat-coord"],
      ["J'ai entièrement confiance dans toi.", "J'ai entièrement confiance {p:en} toi.", "prep-en-confiance-croire"],
      ["Ces tomates coûtent trois euros par le kilo.", "Ces tomates coûtent trois euros {a:le} kilo.", "prep-unit-price-le"],
      ["Il est sorti sans de manteau.", "Il est sorti {p:sans} manteau.", "prep-sans-compound"],
    ],
    "verbes-prep": [
      ["J'espère de te revoir bientôt.", "J'{v:espère} te revoir bientôt.", "vp-direct-inf"],
      ["J'attends pour le bus depuis vingt minutes.", "J'{v:attends} le bus depuis vingt minutes.", "vp-direct-noun-traps"],
      ["Plusieurs économistes doutent sur ces prévisions.", "Plusieurs économistes doutent {p:de} ces prévisions.", "vp-verb-a-de-noun"],
      ["Les signataires s'opposent contre cette réduction d'offre.", "Les signataires s'opposent {p:à} cette réduction d'offre.", "vp-verb-a-de-noun"],
      ["Je le téléphone ce soir.", "Je {c:lui} téléphone ce soir.", "vp-coi-person-pronoun"],
      ["L'équipe n'a pas encore fini à rédiger le rapport.", "L'équipe n'a pas encore fini {p:de} rédiger le rapport.", "vp-commencer-finir-decider"],
      ["Nous nous sommes décidés de partir dès l'aube.", "Nous nous sommes décidés {p:à} partir dès l'aube.", "vp-commencer-finir-decider"],
      ["Je manque à toi beaucoup.", "Tu {c:me} {v:manques} beaucoup.", "vp-manquer-pairs"],
      ["Je lui pense souvent.", "Je pense souvent {p:à} {c:lui}.", "vp-meaning-shift-prep"],
      ["J'ai vraiment du mal de suivre cette conférence.", "J'ai vraiment du mal {p:à} suivre cette conférence.", "vp-adj-noun-phrases"],
      ["Ce texte est facile de comprendre.", "Ce texte est facile {p:à} comprendre.", "vp-adj-noun-phrases"],
      ["Son chef lui a demandé à rédiger le bilan qu'elle doit rendre lundi.", "Son chef lui a demandé {p:de} rédiger le bilan qu'elle doit rendre lundi.", "vp-demander-obliger-switch"],
      ["Je tiens à que vous soyez informé à temps.", "Je tiens {k:à ce que} vous {v:soyez} informé à temps.", "vp-prep-ce-que-clause"],
    ],
  };
  for (const id of BATCH_8A) {
    assert.deepEqual(
      (pointById(id).pitfalls ?? []).map((pf) => [pf.wrong, pf.right, pf.tag]),
      expectedPitfalls8a[id],
      `${id} pitfall triad mismatch`,
    );
  }

  // 4. Semantic & legal-variant guards: false-error drills replaced; legal variants never penalized.
  for (const retiredId of [
    "prepositions:1pgaq17",
    "prepositions:1sfthem",
    "prepositions:almly6",
    "prepositions:y2cc91",
    "prepositions:15paroj",
    "prepositions:5f7o5z",
    "prepositions:vgqiaq",
    "prepositions:12i712o",
    "prepositions:1p0f8ox",
    "prepositions:8drlzw",
    "prepositions:1j8dn41",
  ]) {
    assert.equal(prepPt.drills.some((d) => d.id === retiredId), false, `${retiredId} must not remain`);
  }
  for (const retiredId of ["verbes-prep:1m0fbn9", "verbes-prep:e3of76", "verbes-prep:4mzji5", "verbes-prep:1kg5z9l"]) {
    assert.equal(vpPt.drills.some((d) => d.id === retiredId), false, `${retiredId} must not remain`);
  }
  const cxebzn = prepPt.drills.find((d) => d.id === "prepositions:cxebzn");
  assert.ok(cxebzn && cxebzn.k === "f" && cxebzn.r.length === 0, "cxebzn must be fix-correct replacement for 1sfthem");
  assert.equal(cxebzn.s, "Dans son roman, l'autrice parle de son enfance et de ses voyages.");
  assert.equal(cxebzn.z, "女作家在小说里讲述她的童年和她的旅行。");
  const gavxex = prepPt.drills.find((d) => d.id === "prepositions:gavxex");
  assert.ok(gavxex && (gavxex.h ?? "").includes("从某人那里买"), "gavxex must carry visible direction hint");
  const p1p0m52f = prepPt.drills.find((d) => d.id === "prepositions:1p0m52f");
  assert.ok(p1p0m52f && p1p0m52f.k === "c" && !/自行车|骑在上面|vélo|moto|才用 en|封闭交通工具/.test(p1p0m52f.e?.en ?? ""), "R12: 1p0m52f must not generalize en exclusively");
  const ptws2pk = prepPt.drills.find((d) => d.id === "prepositions:tws2pk");
  assert.ok(ptws2pk && ptws2pk.k === "c" && !/自行车|骑在上面|vélo|moto|才用 en|封闭交通工具/.test(ptws2pk.e?.en ?? ""), "R12: tws2pk must not generalize en exclusively");
  for (const d of vpPt.drills.filter((x) => x.g === "vp-commencer-finir-decider")) {
    const joined = [d.y, ...(d.k === "c" ? Object.values(d.e ?? {}) : [])].join(" ");
    assert.doesNotMatch(joined, /finir\s*(?:后)?接不定式(?:固定用|必须用)\s*de/u, `R13: exclusive finir de wording in ${d.id}`);
  }
  const vpj2xsgq = vpPt.drills.find((d) => d.id === "verbes-prep:j2xsgq");
  assert.ok(vpj2xsgq && vpj2xsgq.k === "c" && vpj2xsgq.y.includes("finir par") && (vpj2xsgq.e?.["à"] ?? "").includes("finir par"), "R13: j2xsgq must distinguish finir de vs finir par");
  const vp1tlk07h = vpPt.drills.find((d) => d.id === "verbes-prep:1tlk07h");
  assert.ok(vp1tlk07h && vp1tlk07h.y.includes("finir par"), "R13: 1tlk07h must distinguish finir de vs finir par");
  const vponiaoj = vpPt.drills.find((d) => d.id === "verbes-prep:oniaoj");
  assert.ok(
    vponiaoj &&
      vponiaoj.k === "c" &&
      vponiaoj.s.includes("Julien") &&
      (vponiaoj.h ?? "").includes("Julien") &&
      vponiaoj.o.includes("lui pensent souvent") &&
      !vponiaoj.o.includes("y pensent souvent"),
    "R24: penser à lui drill must have person-only antecedent, visible hint, and no ambiguous y distractor",
  );
  const vpnrb22k = vpPt.drills.find((d) => d.id === "verbes-prep:nrb22k");
  assert.ok(vpnrb22k && vpnrb22k.k === "c" && !vpnrb22k.o.includes("en") && vpnrb22k.o.includes("en les") && !/只用于人或价值|用于对人或价值的深层信赖/.test(JSON.stringify(vpnrb22k)), "R25: croire à drill must not reject overlapping croire en");
  // R32: croire à / en must be delineated semantically (existence/truth vs deep trust), never "croire en required for all persons".
  const vpCovItems = (files.find((f) => f.file.endsWith("/verbes-prep.json"))?.data as { items: { id: string; claim: string }[] }).items;
  const prepCovItems = (files.find((f) => f.file.endsWith("/prepositions.json"))?.data as { items: { id: string; claim: string }[] }).items;
  const croireOwner = vpCovItems.find((it) => it.id === "vp-meaning-shift-croire-owner");
  assert.ok(
    croireOwner &&
      !/接人(?:称代词|名)?(?:或人名)?(?:则)?(?:必用|须用)/u.test(croireOwner.claim) &&
      croireOwner.claim.includes("相信存在或属实用 croire à") &&
      croireOwner.claim.includes("深层信赖") &&
      croireOwner.claim.includes("重叠"),
    "R32: vp-meaning-shift-croire-owner claim must delineate croire à / en semantically without blanket person-requires-en",
  );
  const croirePeer = prepCovItems.find((it) => it.id === "prep-croire-a-en-boundary");
  assert.ok(
    croirePeer && !/接人(?:称代词|名)?(?:或人名)?(?:则)?(?:必用|须用)/u.test(croirePeer.claim),
    "R32: prep-croire-a-en-boundary claim must not use blanket person-requires-en",
  );
  const vpShiftRule = vpPt.rules.find((r) => r.id === "vp-meaning-shift-prep")!;
  const prepCroireRule = prepPt.rules.find((r) => r.id === "prep-en-confiance-croire")!;
  const vpCroireText = vpShiftRule.text.slice(vpShiftRule.text.indexOf("croire"));
  const prepCroireText = prepCroireRule.text.slice(prepCroireRule.text.indexOf("croire"));
  for (const [label, txt] of [
    ["vp-meaning-shift-prep", vpCroireText],
    ["prep-en-confiance-croire", prepCroireText],
  ] as const) {
    assert.doesNotMatch(
      txt,
      /接人(?:称代词|名)?(?:或人名)?(?:表深层信赖)?(?:时|则)?(?:必用|须用)\s*(?:croire\s+)?en/u,
      `R32: ${label} text must not state blanket person-requires-en for croire`,
    );
  }
  assert.ok(
    vpnrb22k.y.includes("深层信赖") && !/接人称代词(?:则)?(?:必用|须用)/u.test(vpnrb22k.y),
    "R32: nrb22k y must qualify croire en by deep trust semantics",
  );
  for (const d of [
    ...vpPt.drills.filter((x) => x.g === "vp-meaning-shift-prep"),
    ...prepPt.drills.filter((x) => x.g === "prep-en-confiance-croire"),
  ]) {
    if (!/\bcroi/iu.test(d.s)) continue;
    const joined = [d.h ?? "", d.y, ...(d.k === "c" ? Object.values(d.e ?? {}) : [])].join(" ");
    assert.doesNotMatch(
      joined,
      /接人(?:称代词)?(?:则)?(?:必用|须用)\s*(?:croire\s+)?en|相信某物存在固定用|不能说\s*\*croire à elle/u,
      `R32: croire drill ${d.id} must not overgeneralize croire à / en`,
    );
  }
  const p14wksy5 = prepPt.drills.find((d) => d.id === "prepositions:14wksy5");
  assert.ok(p14wksy5 && p14wksy5.k === "c" && p14wksy5.o.includes("sans") && p14wksy5.o.includes("sans de"), "R5: 3osjsh replaced with unambiguous choice drill 14wksy5");
  const vp1r31kgf = vpPt.drills.find((d) => d.id === "verbes-prep:1r31kgf");
  assert.ok(vp1r31kgf && vp1r31kgf.k === "c" && !vp1r31kgf.o.includes("pour récupérer"), "R2: venir pour must not be a distractor");
  const vp1h1xa6 = vpPt.drills.find((d) => d.id === "verbes-prep:1h1xa6");
  assert.ok(vp1h1xa6 && vp1h1xa6.k === "c" && !vp1h1xa6.o.includes("de recevoir"), "R11: espérer de must not be a distractor");
  const vp1jibjft = vpPt.drills.find((d) => d.id === "verbes-prep:1jibjft");
  assert.ok(vp1jibjft && vp1jibjft.k === "c" && !vp1jibjft.o.includes("de tomber") && !vp1jibjft.o.includes("à tomber"), "R11: faillir de/à must not be distractors");
  const vp1yk7pee = vpPt.drills.find((d) => d.id === "verbes-prep:1yk7pee");
  assert.ok(vp1yk7pee && (vp1yk7pee.h ?? "").includes("现代标准法语") && vp1yk7pee.y.includes("旧式文学语"), "R11: 1yk7pee must note contemporary standard vs archaic literary");
  const vp1uldfjd = vpPt.drills.find((d) => d.id === "verbes-prep:1uldfjd");
  assert.ok(vp1uldfjd && !(vp1uldfjd.h ?? "").includes("s'y"), "R14: 1uldfjd hint must not leak s'y");
  const vpyli6a8 = vpPt.drills.find((d) => d.id === "verbes-prep:yli6a8");
  assert.ok(vpyli6a8 && vpyli6a8.z.includes("想到法国"), "R18: yli6a8 translation must say 想到法国");
  const vpswq20h = vpPt.drills.find((d) => d.id === "verbes-prep:swq20h");
  assert.ok(vpswq20h && vpswq20h.k === "c" && !vpswq20h.o.includes("de ce que"), "R18: swq20h must not use contradictory de ce que distractor");

  for (const d of prepPt.drills) {
    if (d.k === "c") {
      const ans = d.s.slice(d.b[0], d.b[1]);
      const dist = d.o.filter((o) => o !== ans);
      if (/\b(?:vélo|moto)\b/iu.test(d.s) && ans === "à") {
        assert.ok(!dist.includes("en"), `prepositions must not penalize spoken en vélo/moto: ${d.s}`);
      }
      if (/\bpart\s+$/iu.test(d.s.slice(0, d.b[0])) && ans === "pour") {
        assert.ok(!dist.includes("à"), `prepositions must not penalize partir à + city: ${d.s}`);
      }
      if (/\bbois\b/iu.test(d.s) && ans === "en") {
        assert.ok(!dist.includes("de"), `prepositions must not penalize literary de bois: ${d.s}`);
      }
    }
    if (d.k === "f" && d.r.length > 0 && /\b(?:vélo|moto)\b/iu.test(d.s)) {
      assert.notEqual(d.s.slice(d.b[0], d.b[1]).trim(), "en", `prepositions fix must not mark en vélo/moto wrong: ${d.s}`);
    }
  }
  for (const d of vpPt.drills) {
    if (d.k === "c") {
      const ans = d.s.slice(d.b[0], d.b[1]);
      const dist = d.o.filter((o) => o !== ans);
      if (/\bprêts?\b/iu.test(d.s) && ans === "à") {
        assert.ok(!dist.includes("pour"), `verbes-prep must not penalize prêt pour + inf: ${d.s}`);
      }
      if (!/\bà\s+force\s+d/iu.test(d.s) && /\b(?:commenc|continu|oblig|contrain|forcer|forcé)/iu.test(d.s) && (ans === "à" || ans === "par")) {
        assert.ok(!dist.includes("de"), `verbes-prep must not penalize commencer/continuer/obliger de: ${d.s}`);
      }
    }
  }

  // 5. Real gradeWritten positive & negative verification across multi-variant and replaced written drills.
  const expectWritten8a = (pt: GrammarPoint, id: string, right: string[], wrong: string[]) => {
    const d = pt.drills.find((x) => x.id === id);
    assert.ok(d && (d.k === "t" || d.k === "f" || d.k === "x"), `missing written drill ${id}`);
    for (const inp of right) assert.equal(gradeWritten(d, inp).result, "right", `${id} should accept "${inp}"`);
    for (const inp of wrong) assert.equal(gradeWritten(d, inp).result, "wrong", `${id} should reject "${inp}"`);
  };
  expectWritten8a(
    prepPt,
    "prepositions:darbia",
    [
      "Nous avons écrit à Lucas et à Nadia.",
      "Nous avons écrit à Nadia et à Lucas.",
      "Nous avons écrit à Lucas et Nadia.",
      "Nous avons écrit à Nadia et Lucas.",
    ],
    ["Nous avons écrit à Lucas et de Nadia.", "Nous avons écrit de Lucas et de Nadia."],
  );
  expectWritten8a(
    prepPt,
    "prepositions:lle88z",
    [
      "Ce reportage traite de la forêt et de la rivière.",
      "Ce reportage traite de la rivière et de la forêt.",
      "Ce reportage traite de la forêt et la rivière.",
      "Ce reportage traite de la rivière et la forêt.",
    ],
    ["Ce reportage traite de la forêt et à la rivière."],
  );
  expectWritten8a(prepPt, "prepositions:nvchdy", ["dans", "à bord de"], ["en", "sur"]);
  expectWritten8a(prepPt, "prepositions:10m6fc4", ["le", "au", "par"], ["par le", "du"]);
  expectWritten8a(prepPt, "prepositions:1eijo5e", ["le", "au", "par"], ["par le", "du"]);
  expectWritten8a(prepPt, "prepositions:1tgeh8q", ["pour", "à"], ["en", "de"]);
  expectWritten8a(prepPt, "prepositions:11fxae9", ["et à", "et"], ["et de", "et en"]);
  expectWritten8a(prepPt, "prepositions:7zfxq2", ["et de", "et"], ["et à", "et en"]);
  // R5 (escalated): the slots below admit an open family of legitimate fillers (avec / via la poste, la personne,
  // en raison de, après avoir, qui ont, ou bien à …), so they are closed choice drills. The answer is the only
  // right option, no hint narrows the task, and no legitimate filler may be offered as a distractor.
  const expectClosedChoice8a = (id: string, stem: string, answer: string, legitimate: string[]) => {
    const d = prepPt.drills.find((x) => x.id === id);
    assert.ok(d && d.k === "c", `R5: ${id} must be a closed choice drill`);
    assert.equal(d.s, stem, `R5: ${id} stem`);
    assert.equal(d.s.slice(d.b[0], d.b[1]), answer, `R5: ${id} answer`);
    assert.equal((d.h ?? "").trim(), "", `R5: ${id} must not narrow the task with a hint`);
    assert.ok(d.o.length >= 3 && new Set(d.o).size === d.o.length && d.o.includes(answer), `R5: ${id} options`);
    for (const form of legitimate)
      assert.ok(!d.o.includes(form), `R5: ${id} must not offer the legitimate "${form}" as a distractor`);
  };
  expectClosedChoice8a(
    "prepositions:1bn508j",
    "Comme la signature originale est exigée, nous envoyons le contrat au client par la poste dès aujourd'hui.",
    "par",
    ["via", "avec", "depuis", "de", "à", "par l'intermédiaire de"],
  );
  expectClosedChoice8a(
    "prepositions:1suvmy2",
    "Ce gîte se loue quatre-vingts euros la nuit, plus dix euros par personne supplémentaire.",
    "par",
    ["la", "chaque", "pour une", "pour chaque"],
  );
  expectClosedChoice8a(
    "prepositions:svt7c1",
    "L'exposition est temporairement fermée pour rénovation jusqu'au 20 juin.",
    "pour",
    ["pour cause de", "en raison de", "en"],
  );
  expectClosedChoice8a("prepositions:106qd11", "Cet élève a été puni pour avoir menti sur la date du devoir.", "pour", [
    "de",
    "d'",
    "après",
  ]);
  expectClosedChoice8a("prepositions:4vef02", "À la maison, Hugo a été puni d'avoir caché le cahier de sa sœur.", "d'avoir", [
    "pour avoir",
    "après avoir",
  ]);
  expectClosedChoice8a(
    "prepositions:1q3k9nh",
    "Après le concert, la mairie a remercié les techniciens pour avoir installé la scène sous la pluie.",
    "pour",
    ["de", "d'", "après"],
  );
  expectClosedChoice8a(
    "prepositions:18gitf9",
    "Dans son discours, la directrice a remercié les bénévoles d'avoir distribué les repas tout l'hiver.",
    "d'avoir",
    ["pour avoir", "après avoir", "qui ont"],
  );
  expectClosedChoice8a(
    "prepositions:1f7qwyz",
    "En cas de litige, les consommateurs peuvent s'adresser au médiateur ou à l'association locale.",
    "ou à",
    ["ou", "ou bien à", "ou bien"],
  );
  // R5 (second escalation): the slot after avoir / garder confiance also takes quant à and literary à besides
  // dans / en, and a marked "à le" can be rewritten as "à celui du …", so neither can be typed or corrected
  // against a finite accept set. Each of dans and en is the answer of its own closed choice drill.
  expectClosedChoice8a(
    "prepositions:ehkjz0",
    "Malgré la crise, les artisans gardent confiance dans l'avenir de leur métier.",
    "dans",
    ["en", "quant à", "à", "pour"],
  );
  expectClosedChoice8a(
    "prepositions:qwfsiq",
    "Malgré deux saisons décevantes, les vignerons de la région gardent confiance en l'avenir.",
    "en",
    ["dans", "quant à", "à", "pour"],
  );
  expectClosedChoice8a(
    "prepositions:175pxa3",
    "Après cet audit indépendant, les actionnaires ont confiance dans la solidité de cette banque.",
    "dans",
    ["en", "quant à", "à"],
  );
  expectClosedChoice8a(
    "prepositions:1nixld1",
    "Depuis la réussite du premier chantier, les élus ont confiance en la compétence de cet architecte.",
    "en",
    ["dans", "quant à", "à"],
  );
  expectClosedChoice8a(
    "prepositions:iu7wrt",
    "Au premier trimestre, le trafic ferroviaire a augmenté de 6 % par rapport au trimestre précédent.",
    "au",
    ["à celui du"],
  );
  // With that contraction drill out of the fix drills, two sentence-is-correct fix drills became choice drills
  // so the r=[] share stays inside the unchanged budget (12 of 18).
  expectClosedChoice8a(
    "prepositions:vap4bz",
    "Pendant le mois d'août, la plupart des artisans de la rue sont en vacances.",
    "en",
    [],
  );
  expectClosedChoice8a(
    "prepositions:1sc56j8",
    "Les randonneurs ont atteint le refuge avant la nuit malgré la fatigue et le brouillard.",
    "malgré",
    ["en dépit de", "malgré de"],
  );
  const fix8a = newDrillsRaw.drills.prepositions.filter((d) => d.k === "f");
  assert.deepEqual(
    [fix8a.filter((d) => d.r?.length === 0).length, fix8a.length],
    [12, 18],
    "R5: sentence-is-correct share of the new prepositions fix drills",
  );
  // The remaining wrong-sentence fix drills correct a fixed phrase: the marked word sits between two words that
  // admit one preposition only, so nothing is excluded by instruction.
  expectWritten8a(prepPt, "prepositions:f9bcjj", ["en"], ["à", "par", "pour", "après", "sur"]);
  expectWritten8a(prepPt, "prepositions:oji8ln", ["de"], ["par", "à", "pour", "en"]);
  expectWritten8a(prepPt, "prepositions:1py8d4y", ["en"], ["à", "dans", "sur"]);
  // A written prepositions drill whose hint rules answers out by instruction must be declared in instructions.json.
  const declared8a = JSON.parse(readFileSync("data/grammar/checks/instructions.json", "utf8")) as Record<string, unknown>;
  for (const d of prepPt.drills) {
    if (d.k !== "t" && d.k !== "f" && d.k !== "x") continue;
    if (/不写|不加|不改作|不改换|只写一个词|单个简单介词|现代标准法语/u.test(d.h ?? ""))
      assert.ok(Object.hasOwn(declared8a, d.id!), `R5: ${d.id} excludes answers by hint without a declared instruction`);
  }
  expectWritten8a(vpPt, "verbes-prep:1yamct5", ["partir de"], ["partir", "partir pour", "partir à", "quitter", "sortir de", "m'en aller de", "m’en aller de"]);
  assert.ok((vpPt.drills.find((d) => d.id === "verbes-prep:1yamct5")?.h ?? "").includes("保留动词 partir"), "R6: 1yamct5 must bound verb scope visibly");
  expectWritten8a(vpPt, "verbes-prep:sdstth", ["fient à lui", "fient en lui"], ["lui fient", "le fient"]);
  expectWritten8a(vpPt, "verbes-prep:avpkvq", ["à", "de"], ["pour", "en"]);
  expectWritten8a(vpPt, "verbes-prep:ex157q", ["de tomber", "tomber"], ["à tomber", "pour tomber"]);
  expectWritten8a(vpPt, "verbes-prep:rzcv7k", ["ils me manquent"], ["je les manque", "je manque d'eux", "elles me manquent", "nos soirées me manquent", "Lucas et Manon me manquent", "tous les deux me manquent"]);
  assert.ok((vpPt.drills.find((d) => d.id === "verbes-prep:rzcv7k")?.h ?? "").includes("主语仅用单个人称主语代词"), "R8: rzcv7k must bound subject form visibly");
  expectWritten8a(vpPt, "verbes-prep:1efcpin", ["à", "pour"], ["de", "en"]);
  expectWritten8a(vpPt, "verbes-prep:1pyd6xq", ["d'accueillir", "d’accueillir"], ["à accueillir", "de accueillir"]);
  expectWritten8a(vpPt, "verbes-prep:1ajlbhq", ["à", "de"], ["pour", "en"]);

  // 6. Real old skip-record migration for all 15 batch-8a drill-changes entries.
  const changes = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as (
    | { from: string; to: string }
    | { from: string; retired: string }
  )[];
  const migrated8a = changes.filter(
    (c): c is { from: string; to: string } =>
      "to" in c && (c.from.startsWith("prepositions:") || c.from.startsWith("verbes-prep:")),
  );
  assert.equal(migrated8a.length, 15, `expected 15 migrated batch 8a drills, got ${migrated8a.length}`);
  for (const { from, to } of migrated8a) {
    const pid = from.split(":")[0];
    const p = pointById(pid);
    const total = countMatchingDrills(p, {}, [], { includeDetail: true });
    assert.equal(countMatchingDrills(p, { gramSkip: [from] }, [], { includeDetail: true }), total - 1, `old skip ${from} -> ${to}`);
    const picked = pickDrills(p, { gramSkip: [from], cards: {} }, total, 1, [], { includeDetail: true });
    assert.ok(!picked.some((d) => drillId(pid, d) === to), `pickDrills must exclude ${to} when ${from} is skipped`);
  }

  // 7. Exact cross-topic signatures and approved related additions (all <= 12 and backed by cross topics); 6 topics were joined at closeout once 6a/6b/8c/9b were on main.
  const expectedCross8a: Record<string, [string, ...string[]]> = {
    "adj-prep-a-boundary": ["prepositions#prep-a-from-person-adj", "verbes-prep#vp-adj-noun-phrases"],
    "adj-prep-de-boundary": ["prepositions#prep-de-cause-diff-adj", "verbes-prep#vp-adj-noun-phrases"],
    "cod-transitivity-traps": [
      "pronoms-objet#obj-cod-traps",
      "mots-confondus#mc-partir-sortir-quitter",
      "mots-confondus#mc-voir-entendre-sens",
      "verbes-prep#vp-direct-noun-traps",
    ],
    "commencer-finir-par-sequence": ["verbes-prep#vp-commencer-finir-decider", "prepositions#prep-par-core"],
    "commencer-finir-prepositions": ["verbes-prep#vp-commencer-finir-decider", "modaux#periphrases-more"],
    "compare-par-rapport-a": ["comparaison-nuances#cn-compare-choice", "prepositions#prep-sans-compound"],
    "concession-prep-and-adverbs": [
      "opposition-concession#oc-malgre-adverbs",
      "connecteurs#conn-concess-prep-adv",
      "prepositions#prep-sans-compound",
    ],
    "croire-a-en-nuance": ["verbes-prep#vp-meaning-shift-prep", "prepositions#prep-en-confiance-croire"],
    "dative-person-no-passive": ["passif#passif-no-coi", "verbes-prep#vp-coi-person-pronoun"],
    "demander-person-no-passive": ["passif#passif-no-coi", "verbes-prep#vp-demander-obliger-switch"],
    "en-vs-dans-enclosed-determiner": ["lieu#lieu-dans-sur-a", "prepositions#prep-en-vs-dans"],
    "etre-oblige-de-agree": ["verbes-prep#vp-demander-obliger-switch", "modaux#permission-ability-phrases"],
    "freq-par-zero-article": ["nombres-temps#nt-frequency-tous-par", "articles-nuances#art-zero-structures", "prepositions#prep-par-core"],
    "manquer-a-inversion": ["pronoms-objet#obj-coi-special-verbs", "verbes-prep#vp-manquer-pairs"],
    "penser-a-tonic-person": ["pronoms-objet#obj-penser-a-tonic", "toniques#ton-penser-a", "verbes-prep#vp-coi-person-pronoun"],
    "pour-planned-duration": ["temps-expr#te-pour-prevu", "prepositions#prep-pour-core"],
    "pronominal-prep-person-tonic": [
      "toniques#ton-after-prep",
      "pronominaux#pron-imperatif",
      "pronominaux#pron-prepositions-impersonal",
      "verbes-prep#vp-coi-person-pronoun",
    ],
    "pronominal-y-en-idioms": ["pronominaux#pron-sen-aller-imp", "verbes-prep#vp-pronominal-idioms"],
    "sans-article-exceptions": ["articles-nuances#art-sans-modified", "negation-nuances#nn-sans-neg", "prepositions#prep-sans-compound"],
    "transport-en-vs-dans": ["prepositions#prep-transport", "lieu#lieu-transport-dans"],
    "unit-price-definite-article": ["articles-nuances#art-body-and-price", "prepositions#prep-unit-price-le"],
    "verb-a-infinitive": ["verbes-prep#vp-verb-a-inf", "modaux#permission-ability-phrases"],
    "verb-gov-vs-place-prep": ["verbes-prep#vp-verb-a-de-noun", "place-prep#pp-from-places"],
    "verb-prep-object-control": ["verbes-prep#vp-verb-de-inf", "infinitif#inf-object-control"],
    "verb-valence-relatives": ["verbes-prep#vp-verb-a-de-noun", "relatifs#rel-dont-de", "relatifs-composes#rc-contract-a-de"],
  };
  assert.deepEqual(actualCross8a, expectedCross8a);

  for (const [pid, added] of [
    ["prepositions", ["comparaison-nuances", "negation-nuances", "opposition-concession", "connecteurs", "nombres-temps"]],
    ["verbes-prep", ["toniques", "mots-confondus", "place-prep", "passif"]],
    ["negation-nuances", ["prepositions"]],
    ["opposition-concession", ["prepositions"]],
    ["connecteurs", ["prepositions"]],
    ["passif", ["verbes-prep"]],
    ["pronoms-objet", ["mots-confondus"]],
    ["mots-confondus", ["pronoms-objet"]],
    ["pronominaux", ["verbes-prep"]],
    ["place-prep", ["verbes-prep"]],
  ] as const) {
    const rel = pointById(pid).related ?? [];
    assert.ok(rel.length <= 12, `${pid}: related exceeds 12`);
    for (const target of added) {
      assert.ok(rel.includes(target), `${pid}: missing approved related ${target}`);
    }
  }
  for (const target of ["comparaison-nuances", "negation-nuances", "opposition-concession", "connecteurs", "nombres-temps"]) {
    assert.ok(allCrossEndpoints.has(`prepositions->${target}`), `unused prepositions related ${target}`);
  }
  for (const target of ["toniques", "mots-confondus", "place-prep", "passif"]) {
    assert.ok(allCrossEndpoints.has(`verbes-prep->${target}`), `unused verbes-prep related ${target}`);
  }

  // 8. All 6 frozen hits and all LT baseline hits for batch 8a are 0.
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  assert.equal(
    frozen.filter((x) => x.id.startsWith("prepositions:") || x.id.startsWith("verbes-prep:")).length,
    0,
    "all 6 batch 8a frozen items must be cleared",
  );
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as {
    entries: { point: string }[];
  };
  assert.equal(
    ltBase.entries.filter((e) => e.point === "prepositions" || e.point === "verbes-prep").length,
    0,
    "expected 0 lt-baseline hits for batch 8a",
  );
});

// R15/R16: every form an 8a claim names must be shown by that item's own examples and practised in the tested span of its own drills.
test("8a coverage claims: each named form is backed by the item's own example and tested drill span", () => {
  type Row = { form: string; example: string; drill: string; shows: string };
  type Item = { id: string; claim: string; examples: string[]; drills?: { s: string }[] };
  const table = JSON.parse(
    readFileSync("scripts/grammar/fixtures/coverage-8a-claims.json", "utf8"),
  ) as Record<string, Record<string, Row[]>>;
  const normKeep = (s: string): string => s.replace(/’/g, "'").replace(/[\u00a0\u202f]/g, " ").toLowerCase();
  const words = (s: string): string[] => normCoverageText(s).toLowerCase().match(/\p{Script=Latin}+/gu) ?? [];
  const verbCache = new Map<string, Set<string> | null>();
  const verbForms = (lemma: string): Set<string> | null => {
    if (verbCache.has(lemma)) return verbCache.get(lemma)!;
    const c = conjugate(lemma);
    if (!c) {
      verbCache.set(lemma, null);
      return null;
    }
    const set = new Set<string>(
      [c.inf, c.pp, c.pp + "e", c.pp + "s", c.pp + "es"].map((x) => normKeep(x)).filter(Boolean),
    );
    for (const forms of Object.values(c.forms)) for (const f of forms) if (f) set.add(normKeep(f));
    for (const alts of Object.values(c.alt ?? {})) for (const f of alts) if (f) set.add(normKeep(f));
    verbCache.set(lemma, set);
    return set;
  };
  const matchesToken = (token: string, wordSet: Set<string>): boolean => {
    if (wordSet.has(token)) return true;
    const vf = verbForms(token);
    if (vf && [...wordSet].some((w) => vf.has(w))) return true;
    if (token === "à" && (wordSet.has("au") || wordSet.has("aux"))) return true;
    if (token === "de" && (wordSet.has("du") || wordSet.has("des") || wordSet.has("d"))) return true;
    if (
      [...wordSet].some(
        (w) =>
          w === token + "e" ||
          w === token + "s" ||
          w === token + "es" ||
          (token.endsWith("er") && (w === token.slice(0, -2) + "ère" || w === token.slice(0, -2) + "ères")),
      )
    )
      return true;
    return false;
  };
  const SKIP_HEADS = new Set(["qqn", "qqch", "se", "s", "un", "une", "le", "la", "les", "ce", "il", "est", "être", "a", "b", "vs"]);
  const gaps: string[] = [];
  for (const id of ["prepositions", "verbes-prep"]) {
    const point = data.points.find((p) => p.id === id);
    assert.ok(point, `missing point ${id}`);
    const items = (
      JSON.parse(readFileSync(`data/grammar/coverage/${id}.json`, "utf8")) as { items: Item[] }
    ).items;
    assert.deepEqual(Object.keys(table[id]).sort(), items.map((i) => i.id).sort(), `${id}: one entry per item`);
    for (const item of items) {
      const rows = table[id][item.id];
      const listed = new Set(rows.flatMap((r) => words(r.form)));
      const unlisted = [...new Set(words(item.claim))].filter((w) => !listed.has(w));
      if (unlisted.length) gaps.push(`${item.id}: claim names ${unlisted.join(", ")} without evidence`);
      if (!rows.length) gaps.push(`${item.id}: no evidence rows`);
      const requiresPersonCoi = /接人用.*lui\s*\/\s*leur/u.test(item.claim);
      // Catch unbacked secondary verb+prep forms named in claim clauses (e.g. "旧式文学语可见 espérer de / faillir de", "remercier / punir 等亦可配 de")
      for (const m of item.claim.matchAll(/可见\s*([a-zàâçéèêëîïôùûüÿœæ'’\s/]+)/giu)) {
        for (const phrase of m[1].split(/\s*\/\s*/)) {
          const pw = words(phrase);
          if (pw.length < 2) continue;
          const ok = rows.some((r) => {
            const ex = item.examples.find((e) => normCoverageText(e).includes(normCoverageText(r.example))) ?? "";
            const exSet = new Set(words(ex));
            const shSet = new Set(words(r.shows));
            return pw.every((t) => matchesToken(t, exSet) && matchesToken(t, shSet));
          });
          if (!ok) gaps.push(`${item.id}: secondary claim form "${phrase.trim()}" lacks example + drill evidence`);
        }
      }
      for (const m of item.claim.matchAll(/([a-zàâçéèêëîïôùûüÿœæ'’]+(?:\s*\/\s*[a-zàâçéèêëîïôùûüÿœæ'’]+)*)\s*等?亦可配\s*([a-zàâçéèêëîïôùûüÿœæ]+)/giu)) {
        const prep = words(m[2])[0];
        for (const verb of words(m[1])) {
          const ok = rows.some((r) => {
            const ex = item.examples.find((e) => normCoverageText(e).includes(normCoverageText(r.example))) ?? "";
            const exSet = new Set(words(ex));
            const shSet = new Set(words(r.shows));
            return matchesToken(verb, exSet) && matchesToken(prep, exSet) && matchesToken(verb, shSet) && matchesToken(prep, shSet);
          });
          if (!ok) gaps.push(`${item.id}: secondary claim form "${verb} + ${prep}" lacks example + drill evidence`);
        }
      }
      for (const row of rows) {
        const matchingEx = item.examples.find((e) => normCoverageText(e).includes(normCoverageText(row.example)));
        if (!matchingEx) gaps.push(`${item.id} [${row.form}]: no example with "${row.example}"`);
        const drill = point.drills.find((d) => d.id === row.drill);
        const cited = drill && (item.drills ?? []).some((d) => d.s === (drill.k === "x" ? drill.q : drill.s));
        if (!drill || !cited) {
          gaps.push(`${item.id} [${row.form}]: drill ${row.drill} is not cited`);
          continue;
        }
        // Tested-span check: row.shows must touch the blank / options / answers / fix span, not only printed stem text.
        const nShows = normKeep(row.shows);
        let touchesTested = false;
        if (drill.k === "x") {
          touchesTested = drill.a.some((a) => normKeep(a).includes(nShows));
        } else if (drill.k === "o") {
          touchesTested = normKeep(drill.s).includes(nShows);
        } else {
          const [b0, b1] = drill.b;
          const nBefore = normKeep(drill.s.slice(0, b0));
          const blank = drill.s.slice(b0, b1);
          const nAfter = normKeep(drill.s.slice(b1));
          const variants = [
            blank,
            ...(drill.k === "c" ? drill.o : drill.k === "t" ? drill.a : drill.r),
          ];
          for (const v of variants) {
            const nV = normKeep(v);
            const nFull = nBefore + nV + nAfter;
            let pos = 0;
            while ((pos = nFull.indexOf(nShows, pos)) !== -1) {
              const end = pos + nShows.length;
              if (pos < nBefore.length + nV.length && end > nBefore.length) {
                touchesTested = true;
                break;
              }
              pos++;
            }
            if (touchesTested) break;
          }
        }
        if (!touchesTested)
          gaps.push(`${item.id} [${row.form}]: drill ${row.drill} does not test "${row.shows}" in answer span`);
        // Example & shows keyword check: every head verb/keyword (including "verb + qqch" and slash alternatives) must appear in the matched example.
        if (matchingEx) {
          const exWords = new Set(words(matchingEx));
          const stripped = row.form
            .replace(/（[^）]*）/g, "")
            .replace(/\([^)]*\)/g, "")
            .replace(/\*[^/，、）)]+/g, "")
            .trim();
          const branches = stripped.split(/\s*\/\s*/).filter(Boolean);
          for (const branch of branches) {
            const bWords = words(branch);
            const head = bWords.find((w) => !SKIP_HEADS.has(w));
            if (head && !matchesToken(head, exWords)) {
              gaps.push(`${item.id} [${row.form}]: example "${matchingEx}" does not contain "${head}"`);
            }
          }
          if (requiresPersonCoi) {
            const shWords = new Set(words(row.shows));
            if (!exWords.has("lui") && !exWords.has("leur"))
              gaps.push(`${item.id} [${row.form}]: example "${matchingEx}" does not show person pronoun lui/leur`);
            if (!shWords.has("lui") && !shWords.has("leur") && !shWords.has("la") && !shWords.has("le"))
              gaps.push(`${item.id} [${row.form}]: drill ${row.drill} shows "${row.shows}" without person pronoun`);
          }
        }
      }
    }
  }
  assert.deepEqual(gaps, [], "8a claim forms without example or tested drill span:\n" + gaps.join("\n"));
});

test("coverage provenance supports both legacy (fable/astra/opus) and current (astra/neon/opus) rosters with strict rejection of invalid mixes", () => {
  interface RosterDecision {
    id: string;
    topic: string;
    positions: Record<string, string>;
    ruling: string;
    reason: string;
    items: string[];
    candidates: string[];
  }
  const makeRosterFixture = () => {
    const f = fixture();
    const candidates = [
      { id: "A-01", by: "astra", text: "询问地点" },
      { id: "N-01", by: "neon", text: "询问地点" },
      { id: "O-01", by: "opus", text: "询问地点" },
    ];
    f.item.from = ["A-01", "N-01", "O-01"];
    const decisions: RosterDecision[] = [
      {
        id: "D-01",
        topic: "示例裁决",
        positions: { astra: "主张甲", neon: "主张乙" },
        ruling: "采纳并分层",
        reason: "依据规范语法核对",
        items: ["ask-where"],
        candidates: ["A-01", "N-01"],
      },
    ];
    const contract = {
      ...f.contract,
      listers: [
        { model: "astra", mode: "draft-author" },
        { model: "neon", mode: "saw-draft" },
        { model: "opus", mode: "saw-draft" },
      ],
      candidates,
      decisions,
    };
    return {
      item: f.item,
      contract,
      check: () => checkCoverage({ points: f.points }, [{ file: "demo.json", data: contract }], ["demo"]),
    };
  };

  // Positive: legacy roster still passes
  assert.deepEqual(fixture().check(), []);
  // Positive: current astra/neon/opus roster passes
  assert.deepEqual(makeRosterFixture().check(), []);

  // Negative 1: wrong lister order
  const badOrder = makeRosterFixture();
  badOrder.contract.listers = [
    { model: "neon", mode: "draft-author" },
    { model: "astra", mode: "saw-draft" },
    { model: "opus", mode: "saw-draft" },
  ];
  assert.ok(badOrder.check().some((e) => e.includes("unexpected provenance")), badOrder.check().join("\n"));

  // Negative 2: mixed roster (fable + neon + opus)
  const mixed = makeRosterFixture();
  mixed.contract.listers = [
    { model: "fable", mode: "draft-author" },
    { model: "neon", mode: "saw-draft" },
    { model: "opus", mode: "saw-draft" },
  ];
  assert.ok(mixed.check().some((e) => e.includes("unexpected provenance")), mixed.check().join("\n"));

  // Negative 3: wrong mode
  const badMode = makeRosterFixture();
  badMode.contract.listers[0] = { model: "astra", mode: "saw-draft" };
  assert.ok(badMode.check().some((e) => e.includes("unexpected provenance")), badMode.check().join("\n"));

  // Negative 4: wrong prefix for current roster (F-01 under neon)
  const badPrefix = makeRosterFixture();
  badPrefix.contract.candidates[1] = { id: "F-01", by: "neon", text: "询问地点" };
  badPrefix.item.from = ["A-01", "F-01", "O-01"];
  badPrefix.contract.decisions[0] = {
    ...badPrefix.contract.decisions[0],
    candidates: ["A-01", "F-01"],
  };
  assert.ok(badPrefix.check().some((e) => e.includes("invalid nomination")), badPrefix.check().join("\n"));

  // Negative 5: missing lister in candidates
  const missingLister = makeRosterFixture();
  missingLister.contract.candidates = missingLister.contract.candidates.filter((c) => c.by !== "neon");
  missingLister.item.from = ["A-01", "O-01"];
  missingLister.contract.decisions = [];
  assert.ok(missingLister.check().some((e) => e.includes("missing lister")), missingLister.check().join("\n"));

  // Negative 6: cross-roster position key in decisions (fable key inside astra/neon/opus roster)
  const crossPos = makeRosterFixture();
  crossPos.contract.decisions[0].positions = {
    fable: "越组立场",
    astra: "本组立场",
  };
  assert.ok(crossPos.check().some((e) => e.includes("decision.positions.fable: unknown key")), crossPos.check().join("\n"));
});

test("clause-9a coverage batch (cause-consequence, but): required checklists, current roster, cross signatures, frozen cleanup, and semantic guards", () => {
  const BATCH_9A = ["cause-consequence", "but"] as const;
  assert.deepEqual(COVERAGE_REQUIRED, REQUIRED_ALL);
  for (const id of BATCH_9A) {
    assert.ok(COVERAGE_REQUIRED.includes(id), `COVERAGE_REQUIRED must include ${id}`);
  }
  const files = readCoverageDir("data/grammar/coverage");
  assert.deepEqual(checkCoverage(data, files), []);

  const byFile = new Map(files.map((f) => [f.file, f.data]));
  const pointById = (id: string) => {
    const p = data.points.find((x) => x.id === id);
    assert.ok(p, `missing point ${id}`);
    return p;
  };
  const ccPt = pointById("cause-consequence");
  const butPt = pointById("but");

  // 1. Current roster (astra/neon/opus), locked candidate pools, all kinds & strengths, must > 50%
  const expectedPools: Record<(typeof BATCH_9A)[number], { a: number; n: number; o: number; rules: number; retained: number; newCount: number }> = {
    // Escalated rework added one cc-conseq-register drill keyed on a lone donc: 173 -> 174, 89 -> 90.
    "cause-consequence": { a: 15, n: 12, o: 8, rules: 19, retained: 174, newCount: 90 },
    but: { a: 12, n: 10, o: 8, rules: 12, retained: 141, newCount: 59 },
  };
  const newDrills9a = JSON.parse(readFileSync("data/grammar/new-drills/coverage-clause-9a.json", "utf8")) as {
    drills: Record<string, { k?: string; s?: string; q?: string; r?: string[] }[]>;
  };
  assert.ok(newDrills9a.drills["cause-consequence"].length + newDrills9a.drills.but.length <= 150, "9a new drills total must stay <= 150");
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/u;

  for (const id of BATCH_9A) {
    const cfg = expectedPools[id];
    const pt = pointById(id);
    assert.equal(pt.rules.length, cfg.rules, `${id}: rule count`);
    assert.equal(pt.drills.length, cfg.retained, `${id}: retained drill count`);
    assert.equal(newDrills9a.drills[id].length, cfg.newCount, `${id}: new-drills count`);

    // Check k:f r:[] ratio in [1/3, 2/3]
    const fDrills = newDrills9a.drills[id].filter((d) => d.k === "f");
    const fEmpty = fDrills.filter((d) => !d.r || d.r.length === 0).length;
    assert.ok(fEmpty / fDrills.length >= 1 / 3 && fEmpty / fDrills.length <= 2 / 3, `${id}: k=f r=[] ratio ${fEmpty}/${fDrills.length}`);

    const c = byFile.get(`data/grammar/coverage/${id}.json`) as {
      listers: { model: string; mode: string }[];
      candidates: { id: string; by: string; text: string }[];
      items: {
        id: string;
        kind: string;
        strength: string;
        rule: string;
        from: string[];
        examples: string[];
        drills?: { s: string }[];
        cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] };
      }[];
      decisions: { id: string; positions: Record<string, string>; items: string[]; candidates: string[] }[];
    };
    assert.deepEqual(c.listers, [
      { model: "astra", mode: "draft-author" },
      { model: "neon", mode: "saw-draft" },
      { model: "opus", mode: "saw-draft" },
    ]);
    assert.equal(c.candidates.filter((x) => x.by === "astra").length, cfg.a, `${id}: astra candidates`);
    assert.equal(c.candidates.filter((x) => x.by === "neon").length, cfg.n, `${id}: neon candidates`);
    assert.equal(c.candidates.filter((x) => x.by === "opus").length, cfg.o, `${id}: opus candidates`);
    assert.ok(c.decisions.length >= 4, `${id}: decisions count`);
    for (const dec of c.decisions) {
      assert.ok(Object.keys(dec.positions).length >= 2, `${id} ${dec.id}: at least 2 positions`);
      for (const k of Object.keys(dec.positions)) {
        assert.ok(["astra", "neon", "opus"].includes(k), `${id} ${dec.id}: invalid position key ${k}`);
      }
    }
    const kinds = new Set(c.items.map((i) => i.kind));
    assert.equal(kinds.size, 6, `${id}: all 6 kinds required`);
    const strengths = new Set(c.items.map((i) => i.strength));
    assert.equal(strengths.size, 3, `${id}: all 3 strengths required`);
    const mustCount = c.items.filter((i) => i.strength === "must").length;
    assert.ok(mustCount > c.items.length / 2, `${id}: must ${mustCount}/${c.items.length} must exceed 50%`);

    // Every rule has 2..8 unique examples and >=3 drills
    const seenEx = new Set<string>();
    for (const r of pt.rules) {
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}#${r.id}: example count ${r.ex.length}`);
      for (const [fr] of r.ex) {
        const key = normCoverageText(fr).toLowerCase();
        assert.ok(!seenEx.has(key), `${id}#${r.id}: duplicate example ${fr}`);
        seenEx.add(key);
      }
      const rDrills = pt.drills.filter((d) => d.g === r.id);
      assert.ok(rDrills.length >= 3, `${id}#${r.id}: drill count ${rDrills.length} < 3`);
    }
    // Every MC drill in the built atlas has non-empty distractor explanations for every distractor
    for (const d of pt.drills) {
      if (d.k !== "c") continue;
      assert.ok(d.e, `${id} ${d.id}: missing e map`);
      const distractors = d.o.slice(1);
      assert.equal(Object.keys(d.e).length, distractors.length, `${id} ${d.id}: distractor explanation count mismatch`);
      for (const opt of distractors) {
        assert.ok((d.e[opt] ?? "").trim().length > 0, `${id} ${d.id}: empty distractor explanation for ${opt}`);
      }
    }
    // No ABS_RE anywhere in rule text, pitfalls, tables, or drill hints/explanations
    const blob = JSON.stringify({
      rules: pt.rules,
      pitfalls: pt.pitfalls,
      tables: pt.tables,
      drills: pt.drills.map((d) => ({ h: d.h, y: d.y, e: d.k === "c" ? d.e : undefined })),
    });
    assert.doesNotMatch(blob, ABS_RE, `${id}: must not contain ABS_RE`);
  }

  // 1b. Source deduplication & drillPatches conservation (retained = patches - drops, drops <= 10% of base)
  const rawDrills = JSON.parse(readFileSync("data/grammar/drills.json", "utf8")) as {
    drills: Record<string, { k?: string; s?: string; q?: string }[]>;
  };
  const rawBoost = JSON.parse(readFileSync("data/grammar/new-drills/boost-drills.json", "utf8")) as {
    drills: Record<string, { k?: string; s?: string; q?: string }[]>;
  };
  const rawB1 = JSON.parse(readFileSync("data/grammar/enrich/b1.json", "utf8")) as {
    points: Record<string, { drillPatches: { match: string; drop?: boolean }[] }>;
  };
  const stripMarks = (s: string) => s.replace(/[\[\]{}]/g, "").trim();
  for (const id of BATCH_9A) {
    const baseCount = rawDrills.drills[id].length + rawBoost.drills[id].length;
    const allSources = [...rawDrills.drills[id], ...rawBoost.drills[id], ...newDrills9a.drills[id]];
    const seen = new Set<string>();
    for (const src of allSources) {
      const kind = src.k ?? "c";
      const key = `${kind}|${stripMarks(kind === "x" ? (src.q ?? "") : (src.s ?? ""))}`;
      assert.ok(!seen.has(key), `${id}: duplicate source drill key ${key}`);
      seen.add(key);
    }
    const patches = rawB1.points[id].drillPatches;
    const drops = patches.filter((p) => p.drop).length;
    assert.equal(patches.length, allSources.length, `${id}: every source drill must match a drillPatch`);
    assert.equal(pointById(id).drills.length, patches.length - drops, `${id}: retained must equal patches - drops`);
    assert.ok(drops <= Math.floor(baseCount * 0.1), `${id}: drops ${drops} exceeds 10% of base ${baseCount}`);
  }

  // 1c. Independent per-form example + drill coverage checklist (written independently of claim / accepted sets)
  const formChecklist: { point: (typeof BATCH_9A)[number]; rule: string; label: string; pattern: RegExp }[] = [
    { point: "cause-consequence", rule: "cc-cause-clause", label: "parce que", pattern: /\bparce qu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-cause-clause", label: "puisque", pattern: /\bpuisqu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-cause-clause", label: "comme", pattern: /\bcomme\b/i },
    { point: "cause-consequence", rule: "cc-cause-clause", label: "car", pattern: /\bcar\b/i },
    { point: "cause-consequence", rule: "cc-cause-prep", label: "grâce à/au", pattern: /\bgrâce (?:à(?=$|[^\p{L}])|au\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-prep", label: "grâce aux", pattern: /\bgrâce aux\b/i },
    { point: "cause-consequence", rule: "cc-cause-prep", label: "à cause de", pattern: /(?:^|[^\p{L}])à cause d(?:'|e\b|u\b|es\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-prep", label: "en raison de", pattern: /\ben raison d(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-prep", label: "faute de", pattern: /\bfaute d(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "étant donné", pattern: /(?:^|[^\p{L}])étant donné(?:e|es|s)?(?=$|[^\p{L}])/iu },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "du fait de", pattern: /\bdu fait d(?:'|e\b|u\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "du fait que", pattern: /\bdu fait qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "compte tenu de", pattern: /\bcompte tenu d(?:'|e\b|u\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "à la suite de", pattern: /(?:^|[^\p{L}])à la suite d(?:'|e\b|u\b)/iu },
    { point: "cause-consequence", rule: "cc-dautant-cause", label: "d'autant plus que", pattern: /\bd'autant plus qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-dautant-cause", label: "d'autant moins", pattern: /\bd'autant moins\b/iu },
    { point: "cause-consequence", rule: "cc-dautant-cause", label: "d'autant mieux", pattern: /\bd'autant mieux\b/iu },
    { point: "cause-consequence", rule: "cc-dautant-cause", label: "d'autant plus de", pattern: /\bd'autant plus de\b/iu },
    { point: "cause-consequence", rule: "cc-dautant-cause", label: "d'autant que", pattern: /\bd'autant qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "à force de", pattern: /(?:^|[^\p{L}])à force d(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "faute d'un", pattern: /\bfaute d'un\b/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "à force d'un", pattern: /(?:^|[^\p{L}])à force d'un\b/iu },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "si bien que + ind", pattern: /\bsi bien que\b/i },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "si bien que + cond", pattern: /\bsi bien que\b.*(?:rait|raient)\b/i },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "voilà pourquoi", pattern: /\bvoilà pourquoi\b/iu },
    { point: "cause-consequence", rule: "cc-cause-attitude", label: "vu / vu que", pattern: /\bvu(?:e?s)?\b/iu },
    { point: "cause-consequence", rule: "cc-cause-attitude", label: "sous prétexte", pattern: /\bsous prétexte\b/iu },
    { point: "cause-consequence", rule: "cc-cause-attitude", label: "dès lors que", pattern: /\bdès lors qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-attitude", label: "c'est que", pattern: /\bc'est qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "par cause", pattern: /\bpar\s+prudence\b/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "de cause", pattern: /\bde\s+froid\b/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "pour avoir + pp", pattern: /\bpour\s+avoir\b/iu },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "pour cause de", pattern: /\bpour cause de\b/iu },
    { point: "cause-consequence", rule: "cc-degree-tel", label: "un tel", pattern: /\bun tel\b/i },
    { point: "cause-consequence", rule: "cc-degree-tel", label: "une telle", pattern: /\bune telle\b/i },
    { point: "cause-consequence", rule: "cc-degree-tel", label: "de tels/telles", pattern: /\bde tels?\b|\bde telles\b/i },
    { point: "cause-consequence", rule: "cc-degree-avoir-state", label: "faim", pattern: /\bfaim\b/i },
    { point: "cause-consequence", rule: "cc-degree-avoir-state", label: "soif + que", pattern: /\bsoif qu/i },
    { point: "cause-consequence", rule: "cc-degree-avoir-state", label: "froid", pattern: /\bfroid\b/i },
    { point: "cause-consequence", rule: "cc-degree-avoir-state", label: "sommeil", pattern: /\bsommeil\b/i },
    { point: "cause-consequence", rule: "cc-degree-avoir-state", label: "peur", pattern: /\bpeur\b/i },
    { point: "cause-consequence", rule: "cc-au-point-mood", label: "au point de", pattern: /\bau point d(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-au-point-mood", label: "au point que", pattern: /\bau point qu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-au-point-mood", label: "interrogative si...que subj", pattern: /\?$/ },
    { point: "cause-consequence", rule: "cc-au-point-mood", label: "tellement...que subj", pattern: /\btellement\b.*\bpuisse\b/i },
    { point: "cause-consequence", rule: "cc-cest-pourquoi-family", label: "c'est pourquoi", pattern: /\bc'est pourquoi\b/i },
    { point: "cause-consequence", rule: "cc-cest-pourquoi-family", label: "c'est pour cela que", pattern: /\bc'est pour cela que\b/i },
    { point: "cause-consequence", rule: "cc-cest-pourquoi-family", label: "c'est pour ça que", pattern: /\bc'est pour ça que\b/i },
    { point: "cause-consequence", rule: "cc-cest-pourquoi-family", label: "c'est pour cette raison que", pattern: /\bc'est pour cette raison que\b/i },
    { point: "cause-consequence", rule: "cc-cest-pourquoi-family", label: "c'est la raison pour laquelle", pattern: /\bc'est la raison pour laquelle\b/i },
    { point: "cause-consequence", rule: "cc-conseq-register", label: "du coup", pattern: /\bdu coup\b/i },
    { point: "cause-consequence", rule: "cc-conseq-register", label: "alors", pattern: /\balors\b/i },
    { point: "cause-consequence", rule: "cc-conseq-register", label: "par conséquent", pattern: /\bpar conséquent\b/iu },
    { point: "cause-consequence", rule: "cc-conseq-register", label: "en conséquence", pattern: /\ben conséquence\b/iu },
    { point: "cause-consequence", rule: "cc-conseq-register", label: "de ce fait", pattern: /\bde ce fait\b/i },
    { point: "cause-consequence", rule: "cc-conseq-register", label: "dès lors", pattern: /\bdès lors\b/iu },
    { point: "cause-consequence", rule: "cc-en-effet-vs-fait", label: "en effet", pattern: /\ben effet\b/i },
    { point: "cause-consequence", rule: "cc-en-effet-vs-fait", label: "en fait", pattern: /\ben fait\b/i },
    { point: "cause-consequence", rule: "cc-en-effet-vs-fait", label: "en réalité", pattern: /\ben réalité(?=$|[^\p{L}])/iu },
    { point: "cause-consequence", rule: "cc-en-effet-vs-fait", label: "de fait", pattern: /\bde fait\b/i },
    { point: "cause-consequence", rule: "cc-en-effet-vs-fait", label: "au fait", pattern: /\bau fait\b/i },
    { point: "cause-consequence", rule: "cc-non-que-subj", label: "non que", pattern: /\bnon qu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-non-que-subj", label: "non pas que", pattern: /\bnon pas qu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-cause-admin-recog", label: "ce n'est pas que", pattern: /\bce n'est pas qu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-cause-admin-recog", label: "attendu que", pattern: /\battendu qu(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-cause-admin-recog", label: "considérant que", pattern: /\bconsidérant qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-cause-admin-recog", label: "suite à", pattern: /\bsuite à(?=$|[^\p{L}])/iu },
    { point: "cause-consequence", rule: "cc-conseq-literary-recog", label: "par suite de", pattern: /\bpar suite d(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-conseq-literary-recog", label: "tant et si bien que", pattern: /\btant et si bien que\b/i },
    { point: "but", rule: "but-subject-control", label: "object control", pattern: /\b(?:envoyé|engagé)(?=$|[^\p{L}])/iu },
    { point: "but", rule: "but-de-peur-crainte", label: "de peur de", pattern: /\bde peur d(?:'|e\b)/iu },
    { point: "but", rule: "but-de-peur-crainte", label: "de crainte de", pattern: /\bde crainte d(?:'|e\b)/iu },
    { point: "but", rule: "but-de-peur-crainte", label: "de peur que", pattern: /\bde peur qu(?:'|e\b)/iu },
    { point: "but", rule: "but-de-peur-crainte", label: "de crainte que", pattern: /\bde crainte qu(?:'|e\b)/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de manière à", pattern: /\bde manière à(?=$|[^\p{L}])/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de façon à", pattern: /\bde façon à(?=$|[^\p{L}])/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de sorte à", pattern: /\bde sorte à(?=$|[^\p{L}])/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de manière que", pattern: /\bde manière qu(?:'|e\b)/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de façon que", pattern: /\bde façon qu(?:'|e\b)/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de manière à ce que", pattern: /\bde manière à ce qu(?:'|e\b)/iu },
    { point: "but", rule: "but-maniere-facon-sorte", label: "de façon à ce que", pattern: /\bde façon à ce qu(?:'|e\b)/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "faire en sorte de", pattern: /\ben sorte de\b/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "faire en sorte que", pattern: /\ben sorte qu(?:'|e\b)/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "viser à + inf", pattern: /\bvise\s+à(?=$|[^\p{L}])/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "viser + noun", pattern: /\bvise\s+un\b/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "chercher à + inf", pattern: /\bcherche\s+à(?=$|[^\p{L}])/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "chercher + noun", pattern: /\bcherche\s+une\b/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "tâcher de", pattern: /\btâch\p{L}*\s+de\b/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "s'efforcer de", pattern: /\befforc\p{L}*\s+de\b/iu },
    { point: "but", rule: "but-verbs-viser-faire", label: "veiller à ce que", pattern: /\bveill\p{L}*\s+à ce qu/iu },
    { point: "but", rule: "but-motion-degree", label: "trop...pour + inf", pattern: /\btrop\b.*\bpour\b(?!\s+qu)/i },
    { point: "but", rule: "but-motion-degree", label: "trop...pour que", pattern: /\btrop\b.*\bpour qu/i },
    { point: "but", rule: "but-motion-degree", label: "assez...pour + inf", pattern: /\bassez\b.*\bpour\b(?!\s+qu)/i },
    { point: "but", rule: "but-motion-degree", label: "assez...pour que", pattern: /\bassez\b.*\bpour qu/i },
    { point: "but", rule: "but-register-histoire", label: "histoire de", pattern: /\bhistoire d(?:'|e\b)/i },
    { point: "but", rule: "but-register-histoire", label: "en vue de", pattern: /\ben vue d(?:'|e\b)/i },
    { point: "but", rule: "but-register-histoire", label: "dans le but de", pattern: /\bdans le but d(?:'|e\b)/i },
    { point: "but", rule: "but-register-histoire", label: "afin de", pattern: /\bafin d(?:'|e\b)/i },
    { point: "but", rule: "but-literary-admin-recog", label: "histoire que", pattern: /\bhistoire que\b/i },
    { point: "but", rule: "but-literary-admin-recog", label: "dans le but que", pattern: /\bdans le but que\b/i },
    { point: "but", rule: "but-literary-admin-recog", label: "de sorte à ce que", pattern: /\bde sorte à ce que\b/iu },
    { point: "but", rule: "but-literary-admin-recog", label: "à l'effet de", pattern: /(?:^|[^\p{L}])à l'effet de\b/iu },
    { point: "but", rule: "but-literary-admin-recog", label: "aux fins de", pattern: /\baux fins d(?:'|e\b)/i },
    { point: "but", rule: "but-literary-admin-recog", label: "pour concessive", pattern: /\bpour\b.*\bn'en\b/i },
  ];
  for (const row of formChecklist) {
    const pt = pointById(row.point);
    const rule = pt.rules.find((r) => r.id === row.rule);
    assert.ok(rule, `missing rule ${row.point}#${row.rule}`);
    const hasEx = rule.ex.some(([fr]) => row.pattern.test(normCoverageText(fr)));
    assert.ok(hasEx, `missing example for ${row.point}#${row.rule} [${row.label}]`);
    const hasDrill = pt.drills.some((d) => {
      if (d.g !== row.rule) return false;
      const text = d.k === "x" ? `${d.q} ${d.a.join(" ")}` : d.k === "f" ? `${d.s} ${d.r.join(" ")}` : d.k === "t" ? `${d.s} ${d.a.join(" ")}` : d.s;
      return row.pattern.test(text);
    });
    assert.ok(hasDrill, `missing drill for ${row.point}#${row.rule} [${row.label}]`);
  }

  // 1d. Forms of the claims rewritten after the first 9a commit (26c43087). Stricter than 1c: the form
  // must stand in a sentence the drill keys as correct (the mistake a fix drill shows does not count,
  // nor does a distractor or an explanation), and a form with `answer` must be the keyed answer itself.
  const correctSentences = (d: GrammarPoint["drills"][number]): string[] => {
    if (d.k === "x") return d.a;
    if (d.k === "o") return [d.t.join(" ") + d.p];
    if (d.k === "c") return [d.s];
    const fill = (v: string) => d.s.slice(0, d.b[0]) + v + d.s.slice(d.b[1]);
    if (d.k === "t") return [d.s, ...d.a.map(fill)];
    return d.r.length ? d.r.map(fill) : [d.s];
  };
  const keyedAnswers = (d: GrammarPoint["drills"][number]): string[] => {
    if (d.k === "x") return d.a;
    if (d.k === "o") return [];
    const shown = d.s.slice(d.b[0], d.b[1]);
    if (d.k === "c") return [shown];
    if (d.k === "t") return [shown, ...d.a];
    return d.r.length ? d.r : [shown];
  };
  const reworkedClaimForms: { point: (typeof BATCH_9A)[number]; rule: string; label: string; pattern: RegExp; answer?: RegExp }[] = [
    { point: "cause-consequence", rule: "cc-conseq-register", label: "donc alone", pattern: /\bdonc\b/i, answer: /^donc$/i },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "donc between clauses", pattern: /[,;] donc\b/i },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "donc after the auxiliary", pattern: /\b(?:a|ont|est|sont) donc\b/i },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "c'est pourquoi + subject", pattern: /\bc'est pourquoi (?!que\b)/i },
    { point: "cause-consequence", rule: "cc-conseq-basic", label: "de sorte que + indicative", pattern: /\bde sorte que\b/i },
    { point: "cause-consequence", rule: "cc-degree-result", label: "si + adjective/adverb", pattern: /\bsi \p{L}+ qu/iu },
    { point: "cause-consequence", rule: "cc-degree-result", label: "tellement", pattern: /\btellement\b(?! d(?:'|e\b))/i },
    { point: "cause-consequence", rule: "cc-degree-result", label: "tant", pattern: /\btant\b(?! d(?:'|e\b))/i },
    { point: "cause-consequence", rule: "cc-degree-result", label: "tant de", pattern: /\btant d(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-degree-result", label: "tellement de", pattern: /\btellement d(?:'|e\b)/i },
    { point: "cause-consequence", rule: "cc-degree-tel", label: "de tels", pattern: /\bde tels\b/i },
    { point: "cause-consequence", rule: "cc-degree-tel", label: "de telles", pattern: /\bde telles\b/i },
    { point: "cause-consequence", rule: "cc-cause-formal", label: "étant donné que", pattern: /(?:^|[^\p{L}])étant donné qu(?:'|e\b)/iu },
    { point: "cause-consequence", rule: "cc-degree-avoir-state", label: "avoir envie", pattern: /\benvie\b/i },
    { point: "cause-consequence", rule: "cc-cause-prep", label: "faute de + infinitive", pattern: /\bfaute d(?:'|e )\p{L}+(?:er|ir|re)\b/iu },
    { point: "cause-consequence", rule: "cc-cause-other-preps", label: "pour + noun", pattern: /\bpour (?:son|sa|ses|leur|leurs)\b/i },
    { point: "but", rule: "but-de-sorte-mood", label: "de sorte que", pattern: /\bde sorte qu(?:'|e\b)/i },
    { point: "but", rule: "but-de-sorte-mood", label: "de façon que", pattern: /\bde façon qu(?:'|e\b)/i },
    { point: "but", rule: "but-de-sorte-mood", label: "de manière que", pattern: /\bde manière qu(?:'|e\b)/i },
    { point: "but", rule: "but-subject-control", label: "il faut", pattern: /\bil faut\b/i },
    { point: "but", rule: "but-subject-control", label: "agentless passive", pattern: /\ba été \p{L}+ pour\b/iu },
    { point: "but", rule: "but-literary-admin-recog", label: "imparfait du subjonctif", pattern: /\p{L}(?:ât|ît|ût)\b/u },
  ];
  for (const row of reworkedClaimForms) {
    const pt = pointById(row.point);
    const rule = pt.rules.find((r) => r.id === row.rule);
    assert.ok(rule, `missing rule ${row.point}#${row.rule}`);
    assert.ok(
      rule.ex.some(([fr]) => row.pattern.test(normCoverageText(fr))),
      `missing example for ${row.point}#${row.rule} [${row.label}]`,
    );
    const inRule = pt.drills.filter((d) => d.g === row.rule);
    assert.ok(
      inRule.some((d) => correctSentences(d).some((s) => row.pattern.test(s))),
      `no drill of ${row.point}#${row.rule} keys a correct sentence with [${row.label}]`,
    );
    const { answer } = row;
    if (answer)
      assert.ok(
        inRule.some((d) => keyedAnswers(d).some((a) => answer.test(a.trim()))),
        `no drill of ${row.point}#${row.rule} is answered by [${row.label}]`,
      );
  }
  // The stacked form is practised as a rejected option; it is never a keyed answer.
  const registerDrills = ccPt.drills.filter((d) => d.g === "cc-conseq-register");
  assert.ok(registerDrills.some((d) => d.k === "c" && d.o.includes("donc par conséquent")));
  assert.ok(registerDrills.every((d) => !keyedAnswers(d).some((a) => /\bdonc par conséquent\b/i.test(a))));

  // 2. Exact cross-topic signatures across all 13 9a topics + related limits (non-que-cause-subj and the de-sorte-que-mood end wait: subj-indicatif.related is full at 12)
  const expectedCross9a: Record<string, [string, ...string[]]> = {
    "aussi-therefore": ["registre-inversion#ri-aussi-therefore", "adverbes#adv-front-inversion", "cause-consequence#cc-dou-aussi-inv", "connecteurs#conn-consequence"],
    "avoir-state-intensifiers": ["mots-confondus#mc-avoir-tres-etats", "cause-consequence#cc-degree-avoir-state"],
    "cause-prep-noun": ["cause-consequence#cc-cause-prep", "connecteurs#conn-cause-noun", "nominalisation#nom-negation-connectors"],
    "cest-pourquoi-connector": ["cause-consequence#cc-conseq-basic", "connecteurs#conn-consequence", "mise-en-relief#mr-cest-parce-que"],
    "conj-vs-prep-infinitive": ["infinitif#inf-conj-pairs", "but#but-diff-subject-subj", "but#but-same-subject-inf"],
    "dautant-plus-cause": ["comparaison-nuances#cn-dautant-plus", "cause-consequence#cc-dautant-cause"],
    "dautant-que-cause": ["cause-consequence#cc-dautant-cause", "comparaison-nuances#cn-dautant-plus"],
    "de-sorte-que-mood": ["but#but-de-sorte-mood", "subj-indicatif#mood-de-sorte-que"],
    "dou-noun-result": ["cause-consequence#cc-dou-aussi-inv", "relatifs-composes#rc-ou-ext"],
    "en-effet-vs-en-fait": ["connecteurs#conn-en-effet-en-fait", "cause-consequence#cc-en-effet-vs-fait"],
    "ne-expletif-subj": ["subj-indicatif#mood-ne-expletif", "anteriorite#ant-avant-ne-expletif", "but#but-de-peur-crainte", "negation-nuances#nn-ne-expletif-subj", "subjonctif#subj-b2-conjs"],
    "parce-que-vs-pour-que": ["but#but-diff-subject-subj", "cause-consequence#cc-cause-clause"],
    "subjonctif-conjunctions": ["subjonctif#subj-conjs", "but#but-diff-subject-subj", "opposition-concession#oc-bien-que-meme-si", "subj-indicatif#mood-subj-conjs"],
  };
  const actualCross9a: Record<string, [string, ...string[]]> = {};
  for (const id of BATCH_9A) {
    const c = byFile.get(`data/grammar/coverage/${id}.json`) as {
      items: { cross?: { topic: string; owner: { point: string; rule: string }; peers: { point: string; rule: string }[] } }[];
    };
    for (const item of c.items) {
      if (!item.cross) continue;
      const sig: [string, ...string[]] = [
        `${item.cross.owner.point}#${item.cross.owner.rule}`,
        ...item.cross.peers.map((ep) => `${ep.point}#${ep.rule}`).sort(),
      ];
      if (actualCross9a[item.cross.topic]) {
        assert.deepEqual(actualCross9a[item.cross.topic], sig, `inconsistent 9a cross ${item.cross.topic}`);
      } else {
        actualCross9a[item.cross.topic] = sig;
      }
    }
  }
  assert.deepEqual(actualCross9a, expectedCross9a);

  assert.equal((ccPt.related ?? []).length, 12, "cause-consequence related must be exactly 12");
  assert.deepEqual(butPt.related, ["cause-consequence", "opposition-concession", "subj-indicatif", "infinitif", "connecteurs", "negation-nuances", "anteriorite"], "but related adds only anteriorite (ne-expletif-subj)");
  const mcRel = pointById("mots-confondus").related ?? [];
  assert.ok(mcRel.length <= 12 && mcRel.includes("cause-consequence"), "mots-confondus related must include cause-consequence");
  assert.deepEqual(mcRel.slice(-2), ["partitif", "pronoms-objet"], "mots-confondus related must preserve its tail");
  assert.ok((pointById("relatifs-composes").related ?? []).includes("cause-consequence"));
  assert.equal((pointById("subj-indicatif").related ?? []).length, 12, "subj-indicatif related is full, so 9a adds no edge there");

  // 3. Frozen hits & LT baseline reduced to 0 for both points + 4 discourse slots + pv3/ft4 wording
  const frozen = JSON.parse(readFileSync("data/grammar/checks/frozen.json", "utf8")) as { id: string }[];
  const batchFrozen = frozen.filter(
    (f) =>
      f.id.startsWith("cause-consequence:") ||
      f.id.startsWith("but:") ||
      ["discourse:disc-passif:pv3", "discourse:disc-futur:ft4", "discourse:disc-lexical-nominalisation:nm2", "discourse:disc-lexical-nominalisation:nm4"].includes(f.id),
  );
  assert.equal(batchFrozen.length, 0, `expected 0 frozen hits for 9a + discourse slots, got ${batchFrozen.length}`);
  const ltBase = JSON.parse(readFileSync("data/grammar/checks/lt-baseline.json", "utf8")) as { entries: { point: string }[] };
  assert.equal(ltBase.entries.filter((e) => e.point === "cause-consequence" || e.point === "but").length, 0);
  const discourseSrc = readFileSync("src/lib/grammar-discourse.ts", "utf8");
  assert.doesNotMatch(discourseSrc, /grâce à 只用于积极原因/u, "pv3 must not claim grâce à is only for positive causes");

  // 4. Preserve but.drills[42] lock, R13 restored BASE drills & all 9 BASE drill-changes.json migrations
  assert.equal(butPt.drills[42].id, "but:1lf9vsq");
  assert.equal(butPt.drills[42].s, "Nous sommes partis une heure plus tôt de peur de rater notre correspondance.");
  assert.equal(butPt.drills[42].g, "but-de-peur-crainte");

  const writtenById = (pt: GrammarPoint, did: string) => {
    const hit = pt.drills.find((d) => d.id === did);
    assert.ok(hit && (hit.k === "t" || hit.k === "f" || hit.k === "x"), `expected written drill ${did}`);
    return hit;
  };
  const choiceById = (pt: GrammarPoint, did: string) => {
    const hit = pt.drills.find((d) => d.id === did);
    assert.ok(hit && hit.k === "c", `expected choice drill ${did}`);
    return hit;
  };
  const changes = JSON.parse(readFileSync("data/grammar/drill-changes.json", "utf8")) as { from: string; to?: string }[];
  const expectedMoves: [string, string, GrammarPoint][] = [
    ["cause-consequence:zehs42", "cause-consequence:jt35o3", ccPt],
    ["cause-consequence:134xcwm", "cause-consequence:107vubo", ccPt],
    ["cause-consequence:1xj4deu", "cause-consequence:1b84dc1", ccPt],
    ["cause-consequence:1w9ikca", "cause-consequence:4r4ypp", ccPt],
    ["cause-consequence:1vbysi7", "cause-consequence:17qj3fi", ccPt],
    ["cause-consequence:1gd13b", "cause-consequence:2bpuwl", ccPt],
    ["but:10loxns", "but:nga901", butPt],
    ["but:1ghrl8j", "but:1tyw3ki", butPt],
    ["but:19p8ktx", "but:9zti40", butPt],
  ];
  for (const [from, to, pt] of expectedMoves) {
    assert.equal(pt.drills.some((d) => d.id === from), false, `${from} must be replaced`);
    assert.equal(pt.drills.some((d) => d.id === to), true, `replacement ${to} must exist`);
    assert.ok(changes.some((c) => c.from === from && c.to === to), `drill-changes.json missing ${from} -> ${to}`);
    const total = countMatchingDrills(pt, {}, [], { includeDetail: true });
    const afterSkip = countMatchingDrills(pt, { gramSkip: [from] }, [], { includeDetail: true });
    assert.equal(afterSkip, total - 1, `old skip ${from} must skip migrated ${to}`);
    const picked = pickDrills(pt, { gramSkip: [from], cards: {} }, total, 1, [], { includeDetail: true });
    assert.ok(!picked.some((d) => drillId(pt.id, d) === to), `pickDrills must exclude ${to} when ${from} is skipped`);
  }

  // R13 restored BASE drills keep original IDs and patched context/explanations
  const di766 = choiceById(ccPt, "cause-consequence:i766kp");
  assert.ok(di766.h.includes("原因") && di766.h.includes("结果"), "i766kp must disambiguate direction in h");
  const dOnpuuq = choiceById(ccPt, "cause-consequence:onpuuq");
  assert.ok(dOnpuuq.h.includes("证实") && dOnpuuq.h.includes("非补充细节"), "onpuuq must disambiguate en effet vs en fait précision in h");
  const d1av6 = writtenById(ccPt, "cause-consequence:1av6hp");
  assert.ok(d1av6.h.includes("证实") && d1av6.h.includes("非补充细节"), "1av6hp must disambiguate in h");
  const dNkm = choiceById(butPt, "but:nkmzvh");
  assert.ok(dNkm.y.includes("直陈、虚拟同形"), "nkmzvh.y must explain homophony and scope");
  const d196 = writtenById(butPt, "but:196mnmh");
  assert.ok(d196.h.includes("从 pour、pour que、parce que 中选"), "196mnmh must use word-bank hint");

  // Non-homophonous mood check in but-de-peur-crainte (48avxu fasse, 90gh9h vienne)
  const venir = conjugate("venir");
  assert.ok(venir && venir.forms.pres[2] !== venir.forms.subj[2]);
  assert.equal(gradeWritten(writtenById(butPt, "but:90gh9h"), "ne vienne").result, "right");
  assert.equal(gradeWritten(writtenById(butPt, "but:90gh9h"), "vienne").result, "right");

  // ozuji4 non-absolutist
  const ozuji4 = choiceById(ccPt, "cause-consequence:ozuji4");
  assert.doesNotMatch(Object.values(ozuji4.e ?? {}).join(" "), /绝对|只能/u);

  // R14, R15, R16 regressions
  const d8gy = choiceById(ccPt, "cause-consequence:8gyss7");
  assert.ok(d8gy.s.includes("un tel enthousiasme") && !d8gy.s.includes("succès"), "R14: must not use sg/pl invariant succès");
  assert.ok(d8gy.e?.["de tels"]?.includes("enthousiasme"), "R14: de tels explanation must cite visible singular noun");
  const d1bp = choiceById(ccPt, "cause-consequence:1bphgma");
  assert.ok(d1bp.e?.donc?.includes("est") && d1bp.e?.donc?.includes("silencieux") && !d1bp.e?.donc?.includes("silencieux 与比较连词 que 之间"), "R15: donc must cite actual blank between est and silencieux");
  assert.ok(!d1bp.e?.["d'où"]?.includes("仅用于"), "R15: d'où explanation must not use 仅用于");
  const d6qa = choiceById(butPt, "but:6qakqh");
  assert.ok(!d6qa.h.includes("pour"), "R16: 6qakqh hint must not name answer pour");

  // R6 claim alignment: removed unexemplified forms stay out of claims while preserved in prose
  const ccCov = byFile.get("data/grammar/coverage/cause-consequence.json") as { items: { id: string; claim: string }[] };
  const butCov = byFile.get("data/grammar/coverage/but.json") as { items: { id: string; claim: string }[] };
  assert.ok(!ccCov.items.find((i) => i.id === "cc-en-effet-de-fait-au-fait")?.claim.includes("en vérité"));
  const butVerbClaim = butCov.items.find((i) => i.id === "but-verbs-viser-tacher-sefforcer-veiller")?.claim ?? "";
  assert.ok(!butVerbClaim.includes("viser à + 名词") && !butVerbClaim.includes("接 à"));

  // 5. R1 + R7 closure regressions (word-bank hints, closed MC conversions, registered instructions, order locks)
  const wordBankChecks: [GrammarPoint, string, string, string, string, string][] = [
    [ccPt, "cause-consequence:hstq09", "从 Car、Puisque、À cause de 中选", "Puisque", "Car", "Dans la mesure où"],
    [ccPt, "cause-consequence:ne1izo", "从 À cause de、Comme、Pour que 中选", "Comme", "Car", "Dans la mesure où"],
    [ccPt, "cause-consequence:f9pbh3", "从 car、donc、à cause de 中选", "car", "comme", "dans la mesure où"],
    [ccPt, "cause-consequence:pa7vgu", "从 Pour qu'il、Comme il、Bien qu'il 中选", "Comme il", "Car il", "Dans la mesure où il"],
    [ccPt, "cause-consequence:14tui0", "从 à cause de、parce que、car 中选", "à cause de", "parce que", "en conséquence de"],
    [ccPt, "cause-consequence:1fukajh", "从 tellement、tant de、très 中选", "tellement", "tant de", "une si grande"],
    [ccPt, "cause-consequence:doa39e", "从 en fait、au fait、donc 中选", "en fait", "en effet", "en vérité"],
    [butPt, "but:glc68p", "从 parce que、afin que、à cause de 中选", "parce que", "pour que", "dans la mesure où"],
    [butPt, "but:lb9j7r", "从 pour que、afin de、car 中选", "pour que", "parce que", "de telle sorte que"],
    [butPt, "but:1fzz9sg", "从 pour réussir、pour que réussir、parce que réussir 中选", "pour réussir", "pour que je réussisse", "avec l'intention de réussir"],
    [butPt, "but:1rf2uks", "从 afin d'arriver、afin qu'arriver、de manière d'arriver 中选", "afin d'arriver", "afin que vous arriviez", "avec l'intention d'arriver"],
    [butPt, "but:196mnmh", "从 pour、pour que、parce que 中选", "pour", "afin de", "en vue de"],
  ];
  for (const [pt, did, bankCue, ok, bad, excluded] of wordBankChecks) {
    const d = writtenById(pt, did);
    assert.ok(d.h.includes(bankCue), `${did} must carry word-bank closure cue: ${bankCue}`);
    assert.equal(gradeWritten(d, ok).result, "right", `${did} must accept ${ok}`);
    assert.equal(gradeWritten(d, bad).result, "wrong", `${did} must reject ${bad}`);
    assert.equal(gradeWritten(d, excluded).result, "wrong", `${did} excludes unlisted ${excluded} via word bank`);
  }

  // Escalated R1: every word a reworked bank prints is graded. The legal ones are right; each other
  // one is wrong and cannot be joined to the fixed text (a noun-only preposition before a finite
  // clause, a subjunctive-only conjunction before an indicative, car inside a fronted clause). A
  // connector that only needs a preceding sentence to be right (donc, si bien que) is not a wrong item.
  const reworkedBanks: [string, string[], string[]][] = [
    ["cause-consequence:hstq09", ["Puisque"], ["Car", "À cause de"]],
    ["cause-consequence:ne1izo", ["Comme"], ["À cause de", "Pour que"]],
    ["cause-consequence:pa7vgu", ["Comme il"], ["Pour qu'il", "Bien qu'il"]],
    ["cause-consequence:16xgw20", ["et que", "et comme"], ["et car", "et à cause de"]],
  ];
  for (const [did, legal, clashing] of reworkedBanks) {
    const d = writtenById(ccPt, did);
    const listed = d.h.match(/从 (.+?) 中选/u)?.[1].split("、") ?? [];
    assert.deepEqual([...listed].sort(), [...legal, ...clashing].sort(), `${did} word bank`);
    assert.ok(!legal.includes(listed[0]), `${did} word bank must not open with a right answer`);
    for (const word of listed)
      assert.equal(gradeWritten(d, word).result, legal.includes(word) ? "right" : "wrong", `${did} grades listed ${word}`);
    assert.doesNotMatch(d.h, /donc|si bien qu/i, `${did} word bank must not list a connector that fits after a prior sentence`);
  }
  for (const did of ["cause-consequence:hstq09", "cause-consequence:ne1izo", "cause-consequence:pa7vgu"])
    assert.ok(writtenById(ccPt, did).h.startsWith("句首分句引出后半句的原因"), `${did} must state that the fronted clause gives the cause`);
  // The subjunctive-only items clash by form: the verbs after the blank are indicatives that differ from the subjunctive.
  const connaitre = conjugate("connaître");
  const etre = conjugate("être");
  const faire = conjugate("faire");
  assert.ok(connaitre && etre && faire);
  assert.ok(writtenById(ccPt, "cause-consequence:ne1izo").s.includes(` ${etre.forms.imp[2]} `) && etre.forms.subj[2] !== etre.forms.imp[2]);
  assert.ok(writtenById(ccPt, "cause-consequence:pa7vgu").s.includes(` ${faire.forms.imp[2]} `) && faire.forms.subj[2] !== faire.forms.imp[2]);
  assert.ok(writtenById(ccPt, "cause-consequence:hstq09").s.includes(` ${connaitre.forms.pres[1]} `));

  // Escalated R1: the Académie gives « sous prétexte que ou sous le prétexte que »; the hint rules out the article.
  const e7b = writtenById(ccPt, "cause-consequence:e7bbc1");
  assert.ok(e7b.h.includes("prétexte 前不带冠词"), "e7bbc1 hint must rule out the article before prétexte");
  assert.ok(e7b.y.includes("sous le prétexte que"), "e7bbc1 explanation must say the form with the article is correct too");
  assert.equal(gradeWritten(e7b, "sous prétexte qu'").result, "right");
  assert.equal(gradeWritten(e7b, "sous le prétexte qu'").result, "wrong");

  // R1(2) closed MC conversions preserve target concepts without open synonyms
  const d2bp = choiceById(ccPt, "cause-consequence:2bpuwl");
  assert.ok(d2bp.o.includes("à cause qu'"), "2bpuwl must test non-standard à cause que");
  const d4r4 = choiceById(ccPt, "cause-consequence:4r4ypp");
  assert.ok(d4r4.o.includes("parce que"), "4r4ypp must test parce que + noun blocker");
  const d10k = choiceById(ccPt, "cause-consequence:10krvj3");
  assert.ok(d10k.o.includes("donc par conséquent"), "10krvj3 must test redundant donc par conséquent");
  const dtjg = choiceById(butPt, "but:tjg07b");
  assert.ok(dtjg.o.includes("à déposer"), "tjg07b must test passer + bare infinitive");
  assert.ok(choiceById(ccPt, "cause-consequence:17qj3fi").o.includes("Grâce de"), "17qj3fi replaces 1vbysi7 without à cause de");

  // R1(3) & R7 registered instructions in data/grammar/checks/instructions.json
  const registeredInst = JSON.parse(readFileSync("data/grammar/checks/instructions.json", "utf8")) as Record<
    string,
    { cue: string; starts?: string; structure?: string }
  >;
  for (const [pt, did] of [
    [ccPt, "cause-consequence:11l942h"],
    [ccPt, "cause-consequence:aogcgh"],
    [ccPt, "cause-consequence:n0gg2o"],
    [ccPt, "cause-consequence:jt35o3"],
    [ccPt, "cause-consequence:e7bbc1"],
    [butPt, "but:1vnbyvm"],
    [butPt, "but:7yy9y9"],
    [butPt, "but:1qfl1h8"],
  ] as [GrammarPoint, string][]) {
    const inst = registeredInst[did];
    assert.ok(inst, `instructions.json missing ${did}`);
    const d = writtenById(pt, did);
    assert.ok(d.h.includes(inst.cue), `${did}.h must contain registered cue ${inst.cue}`);
  }
  assert.equal(registeredInst["cause-consequence:e7bbc1"].starts, "sous prétexte", "e7bbc1 instruction must exclude sous le prétexte");
  assert.ok(registeredInst["cause-consequence:e7bbc1"].cue.includes("prétexte 前不带冠词"));
  const d1qf = writtenById(butPt, "but:1qfl1h8");
  assert.equal(gradeWritten(d1qf, "pour rester").result, "right");
  assert.equal(gradeWritten(d1qf, "avec l'intention de rester").result, "wrong");
  assert.equal(gradeWritten(d1qf, "afin de rester").result, "wrong");
  const d7yy = writtenById(butPt, "but:7yy9y9");
  for (const ok of ["de manière à", "de façon à", "de sorte à"]) {
    assert.equal(gradeWritten(d7yy, ok).result, "right", `7yy9y9 must accept ${ok}`);
  }
  assert.equal(gradeWritten(d7yy, "pour").result, "wrong");
  assert.equal(gradeWritten(d7yy, "de manière de").result, "wrong");

  // R1(4) word-order restrictions on rewrites
  const d11l = writtenById(ccPt, "cause-consequence:11l942h");
  assert.ok(
    d11l.h.includes("tant de … que 或 tellement de … que") && d11l.h.includes("sur la côte 紧跟在 brouillard 后"),
    "11l942h must lock structure and sur la côte position",
  );
  for (const ok of [
    "Il y a tant de brouillard sur la côte qu'on ne distingue même plus le phare.",
    "Il y a tellement de brouillard sur la côte qu'on ne distingue même plus le phare.",
    "Il y a tant de brouillard sur la côte que l'on ne distingue même plus le phare.",
    "Il y a tellement de brouillard sur la côte que l'on ne distingue même plus le phare.",
  ]) {
    assert.equal(gradeWritten(d11l, ok).result, "right", `11l942h must accept ${ok}`);
  }
  assert.equal(gradeWritten(d11l, "Il y a sur la côte un tel brouillard qu'on ne distingue même plus le phare.").result, "wrong");
  assert.equal(gradeWritten(d11l, "Il y a sur la côte tant de brouillard que l'on ne distingue même plus le phare.").result, "wrong");

  const d1x9 = writtenById(butPt, "but:1x98eb");
  assert.ok(
    d1x9.h.includes("pour 或 pour que") && d1x9.h.includes("pendant un an 紧跟在 économisé 后"),
    "1x98eb must lock pour/pour que and pendant un an position",
  );
  assert.equal(gradeWritten(d1x9, "J'ai économisé pendant un an pour financer mon voyage au Canada.").result, "right");
  assert.equal(gradeWritten(d1x9, "Pour financer mon voyage au Canada, j'ai économisé pendant un an.").result, "right");
  assert.equal(gradeWritten(d1x9, "J'ai, pendant un an, économisé pour financer mon voyage au Canada.").result, "wrong");

  const dwp = writtenById(butPt, "but:wp091l");
  assert.ok(dwp.h.includes("两个分句按原顺序"), "wp091l must lock clause order");
  assert.equal(
    gradeWritten(dwp, "Le musée propose des audioguides pour que chacun comprenne les œuvres et que la visite devienne plus vivante.").result,
    "right",
  );
  const drbc = writtenById(ccPt, "cause-consequence:rbcnrs");
  assert.ok(drbc.h.includes("两个分句按原顺序"), "rbcnrs must lock clause order");
  assert.equal(
    gradeWritten(drbc, "Comme il faisait déjà nuit et que nous ne connaissions pas la route, nous avons dormi à l'hôtel.").result,
    "right",
  );
  const dzzb = writtenById(ccPt, "cause-consequence:zzbh0j");
  assert.ok(dzzb.h.includes("介词短语放句末"), "zzbh0j must lock PP placement");
  assert.equal(gradeWritten(dzzb, "Le projet a réussi grâce à la mobilisation de tous les bénévoles.").result, "right");
  const d1uo = writtenById(ccPt, "cause-consequence:1uo0wi5");
  assert.ok(d1uo.h.includes("介词短语放句末"), "1uo0wi5 must lock PP placement");
  assert.equal(gradeWritten(d1uo, "Le pique-nique a été annulé à cause de l'orage.").result, "right");

  // Narrowed single-token error fixes
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:107vubo"), "je").result, "right");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:107vubo"), "que je").result, "wrong");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:1b84dc1"), "cela").result, "right");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:1b84dc1"), "ça").result, "wrong");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:1yw3ate"), "de").result, "right");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:1yw3ate"), "des").result, "wrong");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:jt35o3"), "a-t-il été").result, "right");
  assert.equal(gradeWritten(writtenById(ccPt, "cause-consequence:jt35o3"), "a-il été").result, "wrong");
  assert.equal(gradeWritten(writtenById(butPt, "but:1tyw3ki"), "compreniez").result, "right");
  assert.equal(gradeWritten(writtenById(butPt, "but:1tyw3ki"), "comprenez").result, "wrong");
  assert.equal(gradeWritten(writtenById(butPt, "but:9zti40"), "de").result, "right");
  assert.equal(gradeWritten(writtenById(butPt, "but:9zti40"), "à").result, "wrong");
  assert.equal(gradeWritten(writtenById(butPt, "but:1e6bs2z"), "perde").result, "right");
  assert.equal(gradeWritten(writtenById(butPt, "but:1e6bs2z"), "perd").result, "wrong");

  const qw3 = writtenById(butPt, "but:qw3z3k");
  for (const ok of [
    "Le professeur répète la consigne pour que les élèves comprennent.",
    "Le professeur répète la consigne pour que les élèves la comprennent.",
    "Pour que les élèves la comprennent, le professeur répète la consigne.",
    "Pour que les élèves comprennent la consigne, le professeur la répète.",
  ]) {
    assert.equal(gradeWritten(qw3, ok).result, "right", `qw3z3k must accept ${ok}`);
  }
  assert.equal(gradeWritten(qw3, "Le professeur répète la consigne pour que les élèves comprend.").result, "wrong");

  const y87 = writtenById(butPt, "but:y87mn2");
  assert.equal(gradeWritten(y87, "ne soit").result, "right");
  assert.equal(gradeWritten(y87, "ne soit pas").result, "wrong");

  // 6. Real slotContextsFor + gradeSlot R2 discourse regressions (pv3, ft4, nm2, nm4)
  const checkDiscourseSlot = (exId: string, slotId: string, hintCue: string, oks: string[], bads: string[]) => {
    const ex = DISCOURSE_EXERCISES.find((e) => e.id === exId);
    if (!ex) assert.fail(`missing discourse exercise ${exId}`);
    const slot = ex.slots.find((s) => s.id === slotId);
    if (!slot) assert.fail(`missing slot ${exId}:${slotId}`);
    assert.ok(slot.hint.includes(hintCue), `${exId}:${slotId} hint must contain ${hintCue}`);
    const inst = registeredInst[`discourse:${exId}:${slotId}`];
    assert.ok(inst && slot.hint.includes(inst.cue), `instructions.json missing cue for discourse:${exId}:${slotId}`);
    // The typing mode shows the hint only as the placeholder of the 150px .disc-input (15px type,
    // 132px left after padding and border), so the restriction has to come first and the whole hint
    // has to fit: a CJK or full-width character takes 15px, any other at most half of that.
    assert.ok(slot.hint.startsWith(inst.cue) && inst.cue === hintCue, `${exId}:${slotId} hint must open with the registered restriction`);
    assert.ok(inst.starts && hintCue.startsWith(`${inst.starts} 开头`), `${exId}:${slotId} cue must name the registered first word`);
    const placeholderWidth = [...slot.hint].reduce((w, ch) => w + (/[\u2E80-\uFFEF]/u.test(ch) ? 15 : 7.5), 0);
    assert.ok(placeholderWidth <= 132, `${exId}:${slotId} hint does not fit the input placeholder (${placeholderWidth}px): ${slot.hint}`);
    assert.ok(slot.answer.every((a) => a.startsWith(`${inst.starts} `)), `${exId}:${slotId} answers must follow the restriction`);
    // In choice mode the first word alone must not single out the answer.
    const sameHead = slot.options.filter((o) => o.startsWith(`${inst.starts} `) && !slot.answer.includes(o));
    assert.ok(sameHead.length >= 1, `${exId}:${slotId} needs a distractor that opens with ${inst.starts}`);
    assert.ok(slot.options.includes(slot.answer[0]), `${exId}:${slotId} options must contain primary answer`);
    const parts = ex.text.split(/(\{\{\d+\}\})/g);
    for (const ok of oks) {
      const slotCtx: { before: string; after: string } = slotContextsFor(parts, ex.slots, { [slotId]: ok })[slotId];
      assert.equal(gradeSlot(slot, ok, slotCtx), "right", `${exId}:${slotId} must accept ${ok}`);
    }
    for (const bad of bads) {
      const slotCtx: { before: string; after: string } = slotContextsFor(parts, ex.slots, { [slotId]: bad })[slotId];
      assert.equal(gradeSlot(slot, bad, slotCtx), "wrong", `${exId}:${slotId} must reject ${bad}`);
    }
    return slot;
  };
  const pv3Slot = checkDiscourseSlot(
    "disc-passif",
    "pv3",
    "du 开头三词",
    ["du fait de"],
    ["du seul fait de", "du fait que", "en conséquence de", "en raison de", "grâce à", "parce que"],
  );
  assert.ok(pv3Slot.options.includes("du fait que") && pv3Slot.why.includes("du fait que"), "pv3 must offer and explain du fait que");
  const ft4Slot = checkDiscourseSlot("disc-futur", "ft4", "afin 开头",["afin que"], ["en sorte que", "pour que", "afin de", "parce que"]);
  assert.ok(ft4Slot.why.includes("afin que") && ft4Slot.why.includes("pour que"), "ft4.why must cover afin que and mention pour que");
  const nm2Slot = checkDiscourseSlot(
    "disc-lexical-nominalisation",
    "nm2",
    "étant 开头",
    ["étant donné", "étant donnés"],
    ["étant donné que", "attendu", "considérant", "vu", "compte tenu de", "grâce à"],
  );
  assert.ok(nm2Slot.options.includes("étant donné que") && nm2Slot.why.includes("étant donné que"), "nm2 must offer and explain étant donné que");
  const nm4Slot = checkDiscourseSlot(
    "disc-lexical-nominalisation",
    "nm4",
    "du 开头三词",
    ["du fait de"],
    ["du seul fait de", "du fait que", "en conséquence de", "en raison de", "faute de", "en vue de"],
  );
  assert.ok(nm4Slot.options.includes("du fait que") && nm4Slot.why.includes("du fait que"), "nm4 must offer and explain du fait que");
  // The three-word limit is what rules out « du seul fait de » where the first word alone would not.
  for (const slot of [pv3Slot, nm4Slot]) assert.ok(slot.answer.every((a) => a.split(" ").length === 3));
});
