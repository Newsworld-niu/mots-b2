import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkTyped, drillId } from "../../src/lib/grammar.ts";
import { hasVisibleClue, keywords as clueKeywords } from "./distractors.ts";
import { conjugate } from "../conjugation/engine.ts";
import type { Tense } from "../conjugation/engine.ts";
import {
  COVERAGE_REQUIRED,
  checkCoverage,
  normCoverageText,
  readCoverageDir,
} from "./coverage.ts";
import { personLeak } from "./written.ts";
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
  "subj-indicatif",
  "subj-passe",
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
      expected.sort(),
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

test("reviewed corrections accept every valid answer in context", () => {
  const cases: [string, string[]][] = [
    ["Qui est-ce que tu parles avec ?",["Avec qui est-ce que tu parles","Tu parles avec qui","Avec qui parles-tu","Avec qui tu parles"]],
    ["Où a acheté Marie ce livre ?",["Marie a-t-elle acheté","est-ce que Marie a acheté"]],
    ["Pourquoi part votre frère ?",["votre frère part-il","est-ce que votre frère part"]],
    ["Où est Paul allé ?",["est allé Paul","Paul est-il allé","est-ce que Paul est allé"]],
    ["Vient Paul ?",["Paul vient-il","Est-ce que Paul vient","Paul vient"]],
    ["Que tu fais ce soir ?",["Que fais-tu","Qu'est-ce que tu fais","Tu fais quoi"]],
    ["« Je viendrai demain », il a dit.",["a-t-il dit","dit-il"]],
  ];
  const drills = data.points.flatMap((point) => point.drills);
  for (const [sentence, answers] of cases) {
    const drill = drills.find((d) => d.k === "f" && d.s === sentence);
    assert.ok(drill?.k === "f", sentence);
    const context = { before: sentence.slice(0, drill.b[0]), after: sentence.slice(drill.b[1]) };
    for (const answer of answers)
      assert.equal(checkTyped(answer, drill.r, context), "right", sentence + " / " + answer);
  }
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
    "pp-en-invariable": ["accord-pp#pp-en-invar", "passe-compose#avoir-cod-agree"],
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
            const why = built.e?.[opt];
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
  // General property, for every il arrive que choice drill of the rule whose blank is the verb of the que-clause
  // (the answer contains a subjunctive form): the indicative form that agrees with the same subject is the legal
  // variant in the simple and compound tenses checked below. No distractor may be rejected on the grounds of mood.
  // A form that differs from the answer only in person is not a fair distractor either (GEN-SPEC, drill format: it can be ruled
  // out at a glance); the person-leak assertion in the batch's contract test covers that.
  const INDICATIVE: Tense[] = ["pres", "imp", "fut"];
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
    ...PERSONS.flatMap((p) => [...v.at("subj", p), ...INDICATIVE.flatMap((t) => v.at(t, p))]),
  ]));
  const words = (form: string) => form.toLowerCase().split(/[\s'’-]+/u).filter(Boolean);
  const indicativeDistractors = (d: { s: string; b: [number, number]; ans: string; o: string[] }) => {
    const head = ARRIVE_QUE.exec(d.s);
    if (!head || d.b[0] < head.index + head[0].length) return { verbs: [] as string[], bad: [] as string[] };
    const answer = words(d.ans);
    // Persons the answer's subjunctive form stands for, then its verb(s): the conjugated one and, in a compound
    // form, the verb of the past participle (« ait oublié » → avoir and oublier).
    const persons = PERSONS.filter((p) => taught.some((v) => answer.some((w) => v.at("subj", p).includes(w))));
    const verbs = taught.filter(
      (v) => persons.length > 0 && answer.some((w) => v.pp.has(w) || persons.some((p) => v.at("subj", p).includes(w))),
    );
    const isIndicative = (v: (typeof taught)[number], w: string) =>
      persons.some((p) => !v.at("subj", p).includes(w) && INDICATIVE.some((t) => v.at(t, p).includes(w)));
    const legalIndicative = (opt: string) => {
      const tokens = words(opt);
      // In « ont été », avoir carries the person even though the answer « soient » only names être.
      // Check the pair together: « fait » in « ont fait » is not a third-person singular present.
      const aux = tokens.find((w, i) => auxiliaryForms.has(w) && verbs.some((v) => v.pp.has(tokens[i + 1])));
      if (aux) return auxiliaries.some((v) => isIndicative(v, aux));
      return tokens.some((w) => verbs.some((v) => isIndicative(v, w)));
    };
    return {
      verbs: verbs.map((v) => v.inf),
      bad: d.o.filter((opt) => opt !== d.ans && legalIndicative(opt)),
    };
  };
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
    for (const answer of ["C'est", "C'était"]) assert.ok(d.r.includes(answer), `${stem}: ${answer}`);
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
  const context = { before: d.s.slice(0, d.b[0]), after: d.s.slice(d.b[1]) };
  // Graded the way the page grades it: the built accepted answers, inside the sentence.
  for (const answer of [
    "à cause de l'orage",
    "en raison de l'orage",
    "du fait de l'orage",
    "pour cause d'orage",
    "à la suite de l'orage",
    "compte tenu de l'orage",
    "étant donné l'orage",
    "vu l'orage",
    "parce qu'il y avait un orage",
    "parce qu'il y a eu un orage",
  ])
    assert.equal(checkTyped(answer, d.r, context), "right", answer);
  // The error itself, and phrases that do not hold here: « pour cause de » takes a bare noun, « grâce à » is for a
  // welcome cause.
  for (const answer of ["parce que l'orage", "pour cause de l'orage", "grâce à l'orage"])
    assert.equal(checkTyped(answer, d.r, context), "wrong", answer);
  // The explanation gives examples instead of presenting two phrases as the only choices.
  assert.match(d.y, /如 à cause de l'orage、en raison de l'orage、du fait de l'orage/u);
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

  // 5. Rework regressions (R1/R2 valid alternatives accepted via checkTyped; R6 cp-et-que-no-cond is must on non-detail rule; R9 no PA+PC mix)
  const typedCases: [GrammarPoint, string, string[]][] = [
    [fa, "D'ici demain soir, l'équipe aura corrigé toutes les anomalies signalées.", ["aura corrigé", "corrigera"]],
    [cp, "Si seulement tu m'avais prévenu avant le départ du car hier !", ["avais prévenu", "avais prévenue"]],
    [ant, "Nous avons abordé ce sujet lors de la conférence de mardi dernier.", ["lors de", "au cours de", "pendant", "durant"]],
    [cp, "J'aurais préféré que le directeur viendrait lui-même annoncer la décision hier.", ["vienne", "soit venu", "vînt", "fût venu"]],
  ];
  for (const [pt, sentence, answers] of typedCases) {
    const drill = pt.drills.find((d) => (d.k === "t" || d.k === "f") && d.s === sentence);
    assert.ok(drill && (drill.k === "t" || drill.k === "f"), `${pt.id}: missing drill ${sentence}`);
    const acc = drill.k === "t" ? drill.a : drill.r;
    const ctx = { before: drill.s.slice(0, drill.b[0]), after: drill.s.slice(drill.b[1]) };
    for (const ans of answers) {
      assert.equal(checkTyped(ans, acc, ctx), "right", `${pt.id}: ${sentence} should accept « ${ans} »`);
    }
  }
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
            const substituted = m[1] + tuple[0] + m[3];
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

  // 7. Legal-variant typed/fix drills accept every listed legal variant via checkTyped
  for (const pt of [si, sp]) {
    for (const d of pt.drills) {
      if (d.k === "t" && d.a.length > 1) {
        const ctx = { before: d.s.slice(0, d.b[0]), after: d.s.slice(d.b[1]) };
        for (const ans of d.a) {
          assert.equal(checkTyped(ans, d.a, ctx), "right", `${pt.id}: typed variant « ${ans} » rejected in ${d.s}`);
        }
      }
      if (d.k === "f" && d.r.length > 1) {
        const ctx = { before: d.s.slice(0, d.b[0]), after: d.s.slice(d.b[1]) };
        for (const ans of d.r) {
          assert.equal(checkTyped(ans, d.r, ctx), "right", `${pt.id}: fix variant « ${ans} » rejected in ${d.s}`);
        }
      }
    }
  }
  const preservedMultiVariant: [GrammarPoint, string, string[]][] = [
    [si, "Rentre avant qu'il fasse nuit.", ["fasse", "ne fasse"]],
    [si, "Il fallait que nous partions avant l'aube.", ["partions", "partissions", "soyons partis"]],
    [si, "Ses parents avaient peur qu'elle rentrait seule la nuit.", ["rentre", "ne rentre", "rentrât"]],
    [si, "Elle regrettait que son fils ne lui écrive jamais.", ["écrive", "écrivît"]],
    [si, "Après que les invités soient partis, nous avons fait la vaisselle.", ["sont", "étaient"]],
    [sp, "Je suis content que vous soyez venus à la fête.", ["soyez venus", "soyez venues", "soyez venu", "soyez venue"]],
  ];
  for (const [pt, sentence, expectedAnswers] of preservedMultiVariant) {
    const d = pt.drills.find((x) => (x.k === "t" || x.k === "f") && x.s === sentence);
    assert.ok(d && (d.k === "t" || d.k === "f"), `${pt.id}: missing preserved multi-variant drill ${sentence}`);
    const acc = d.k === "t" ? d.a : d.r;
    const ctx = { before: d.s.slice(0, d.b[0]), after: d.s.slice(d.b[1]) };
    for (const ans of expectedAnswers) {
      assert.equal(checkTyped(ans, acc, ctx), "right", `${pt.id}: ${sentence} must accept « ${ans} »`);
    }
  }

  // 8. Round-1 rework regressions: R1 (heureux + on rejects feminine plural), R3 (avant l'ouverture + terminer accepts both)
  const onDrill = sp.drills.find(
    (x) => x.k === "t" && x.s === "Mes chers amis, je suis heureux qu'on soit arrivés ensemble avant la pluie hier soir.",
  );
  assert.ok(onDrill && onDrill.k === "t", "R1: missing on agreement typed drill");
  assert.deepEqual([...onDrill.a].sort(), ["soit arrivé", "soit arrivés"], "R1: accepted set must exclude feminine forms");
  const onCtx = { before: onDrill.s.slice(0, onDrill.b[0]), after: onDrill.s.slice(onDrill.b[1]) };
  for (const good of ["soit arrivés", "soit arrivé"]) {
    assert.equal(checkTyped(good, onDrill.a, onCtx), "right", `R1: must accept « ${good} »`);
  }
  for (const bad of ["soit arrivées", "soit arrivée"]) {
    assert.equal(checkTyped(bad, onDrill.a, onCtx), "wrong", `R1: must reject « ${bad} » when speaker is heureux`);
  }

  const deadlineDrill = sp.drills.find(
    (x) => x.k === "t" && x.s === "Avant l'ouverture des portes à neuf heures, il faut que l'équipe ait terminé tous les préparatifs.",
  );
  assert.ok(deadlineDrill && deadlineDrill.k === "t", "R3: missing avant l'ouverture deadline typed drill");
  assert.deepEqual([...deadlineDrill.a].sort(), ["ait terminé", "termine"], "R3: accepted set must include both ait terminé and termine");
  const deadlineCtx = { before: deadlineDrill.s.slice(0, deadlineDrill.b[0]), after: deadlineDrill.s.slice(deadlineDrill.b[1]) };
  for (const good of ["ait terminé", "termine"]) {
    assert.equal(checkTyped(good, deadlineDrill.a, deadlineCtx), "right", `R3: must accept « ${good} »`);
  }
  assert.equal(checkTyped("aura terminé", deadlineDrill.a, deadlineCtx), "wrong", "R3: must reject futur antérieur");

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
