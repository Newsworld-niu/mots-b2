import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkTyped } from "../../src/lib/grammar.ts";
import {
  COVERAGE_REQUIRED,
  checkCoverage,
  normCoverageText,
  readCoverageDir,
} from "./coverage.ts";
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
