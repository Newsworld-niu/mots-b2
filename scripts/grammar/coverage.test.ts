import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { checkTyped } from "../../src/lib/grammar.ts";
import { conjugate } from "../conjugation/engine.ts";
import type { Tense } from "../conjugation/engine.ts";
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
  "mise-en-relief",
  "nominalisation",
  "impersonnel",
  "causatif",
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
  assert.deepEqual([...brittany[0].o].sort(), ["faire", "faisant", "fasse", "fassent"]);
  // General property, for every il arrive que choice drill of the rule whose blank is the verb of the que-clause
  // (the answer contains a subjunctive form): the indicative form that agrees with the same subject is the legal
  // variant in the simple and compound tenses checked below. A form of another person stays a fair distractor, because
  // it is wrong by agreement (like the reviewed « fassent »). No distractor may be rejected on the grounds of mood.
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
