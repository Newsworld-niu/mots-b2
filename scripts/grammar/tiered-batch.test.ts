/**
 * Parameterized verification for batch 1 (tense-a: passe-compose, imparfait, pc-imparfait, futur, imperatif),
 * batch 2 (tense-b1: conditionnel, cond-incertain, subjonctif, plus-que-parfait, gerondif, modaux),
 * batch 3 (tense-b2: cond-passe, futur-anterieur, subj-indicatif, subj-passe, participe-present, infinitif, passe-simple),
 * batch 4 (determiner: art-gender, contraction, adj-agree, partitif, pluriel, adj-place, accord-pp, proportion, articles-nuances),
 * batch 5 (pronoun: poss-dem, toniques, pronoms-objet, y-en, pronominaux, relatifs, double-pronoms, indefinis, relatifs-composes),
 * batch 6 (syntax-1: negation, cest-ilest, passif, interrogation, restriction, passif-autres, negation-nuances),
 * batch 7 (syntax-2: mise-en-relief, nominalisation, impersonnel, causatif, registre-inversion),
 * batch 8 (preposition: place-prep, mots-confondus, nombres-temps, temps-expr, adverbes, prepositions, lieu, verbes-prep),
 * and batch 9 (clause: comparatif, anteriorite, cause-consequence, opposition-concession, but, discours-indirect, connecteurs, comparaison-nuances, hypothese-systeme).
 * Checks tiered invariants, strict attachment, drill drop rate <= 10%, absolute-word whitelist, cross-point consistency,
 * and every conjugation/morphological table cell in public/atlas/grammar.json directly against public/atlas/conj.json,
 * conjugation helpers (agree, imperatifForm, participePresentForm, isAspiratedH, startsWithFrenchVowel),
 * deterministic Bescherelle passé simple generation, data/nouns.json, data/forms.json, and references/lexique/Lexique383.tsv.gz.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { agree, imperatifForm, isAspiratedH, participePresentForm, startsWithFrenchVowel, type ConjVerb } from "../../src/lib/conjugation.ts";
import { GRAMMAR_TIERS, type GrammarData, type GrammarPoint } from "../../src/lib/grammar.ts";
import { DISCOURSE_EXERCISES } from "../../src/lib/grammar-discourse.ts";
import { GRAMMAR_SPRINT_BANK } from "../../src/lib/grammar-sprint.ts";
import { checkTieredDrills, checkTieredPoint, type DrillPatch } from "./tiered.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const readJson = (p: string) => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));

const grammar: GrammarData = readJson("public/atlas/grammar.json");
const conj: Record<string, ConjVerb> = readJson("public/atlas/conj.json").verbs;
const baselinePoints: { id: string; rules: unknown[]; traps: unknown[] }[] = [
  ...readJson("data/grammar/points.json").points,
  ...readJson("data/grammar/new-points.json").points,
];
const enrichA1A2: Record<string, { drillPatches?: DrillPatch[] }> = readJson("data/grammar/enrich/a1-a2.json").points;
const enrichB1: Record<string, { drillPatches?: DrillPatch[] }> = readJson("data/grammar/enrich/b1.json").points;
const enrichB2: Record<string, { drillPatches?: DrillPatch[] }> = readJson("data/grammar/enrich/b2.json").points;
const nounsEntries: Record<string, { art: string; check: string; g: string }> = readJson("data/nouns.json").entries;
const formsEntries: Record<string, { fem?: string; pl?: string; mpl?: string; place?: string }> = readJson("data/forms.json").entries;

const BATCH = ["present", "passe-compose", "imparfait", "pc-imparfait", "futur", "imperatif"] as const;
const stripMarks = (s: string) => s.replace(/\{[vpcak]:([^{}]+)\}/g, "$1");

function pointOf(id: string): GrammarPoint {
  const p = grammar.points.find((x) => x.id === id);
  assert.ok(p, `missing point ${id}`);
  return p;
}

function conjByInf(inf: string): ConjVerb {
  const hits = Object.values(conj).filter((v) => v.i === inf && !v.p);
  assert.equal(hits.length, 1, `conj.json: expected 1 non-pronominal entry for « ${inf} », got ${hits.length}`);
  return hits[0];
}

function stripPronoun(expr: string): { subj: string; form: string } {
  const clean = stripMarks(expr).replace(/（[^）]*）/g, "").trim();
  const elided = /^(?:(j')|(ils|elles|elle|nous|vous|je|tu|il|on)\s+)(.+)$/i.exec(clean);
  assert.ok(elided, `cannot parse subject + form from « ${expr} »`);
  return { subj: (elided[1] ?? elided[2]).toLowerCase(), form: elided[3].trim() };
}

const SUBJ_AGREEMENTS: Record<string, readonly (readonly [boolean, boolean])[]> = {
  je: [
    [false, false],
    [true, false],
  ],
  "j'": [
    [false, false],
    [true, false],
  ],
  tu: [
    [false, false],
    [true, false],
  ],
  il: [[false, false]],
  elle: [[true, false]],
  on: [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ],
  nous: [
    [false, true],
    [true, true],
  ],
  vous: [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ],
  ils: [[false, true]],
  elles: [[true, true]],
};

function parseMarkedCompound(cell: string): { subj: string; person: number; compound: string } {
  const m = /^(J'|(?:Je|Tu|Il|Elle|On|Nous|Vous|Ils|Elles)\s+)\{v:([^{}]+)\}/.exec(cell.trim());
  assert.ok(m, `cannot parse subject + {v:...} compound verb from « ${cell} »`);
  const subj = m[1].trim().toLowerCase();
  const person = PERSON_BY_SUBJ[subj];
  assert.notEqual(person, undefined, `unknown subject « ${subj} » in « ${cell} »`);
  return { subj, person, compound: m[2].trim() };
}

const PERSON_BY_SUBJ: Record<string, number> = {
  je: 0,
  "j'": 0,
  tu: 1,
  il: 2,
  elle: 2,
  on: 2,
  nous: 3,
  vous: 4,
  ils: 5,
  elles: 5,
};

for (const id of BATCH) {
  test(`tense-a (${id}): tiered structure, 1 quickref, all 3 tiers non-empty, unique examples, drop <= 10%`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.equal(p.format, "tiered");
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // all 3 tiers non-empty, no ①-⑧ in rule text, examples deduplicated by stripped French
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich drillPatches
    const patches = (enrichA1A2[id] ?? enrichB1[id])?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("tense-a tables vs conj.json: passe-compose être verbs, irregular participles and dual-auxiliary verbs", () => {
  const p = pointOf("passe-compose");
  const etreTbl = p.tables!.find((t) => t.title === "用 être 的动词（成对记忆）")!;
  assert.ok(etreTbl);
  for (const row of etreTbl.rows) {
    if (row[0] === "所有代词式动词") {
      const stripRefl = (s: string) => {
        const m = /^(?:se\s+|s'en\s+|s')(.+)$/i.exec(s.trim());
        assert.ok(m, `expected pronominal infinitive, got « ${s} »`);
        return m[1].trim();
      };
      const leftMatch = /^(.+?)\s*→\s*(.+)$/.exec(stripMarks(row[1]).trim());
      assert.ok(leftMatch, `bad reflexive cell in être table row[1]: ${row[1]}`);
      const leftInf = stripRefl(leftMatch[1]);
      assert.equal(leftMatch[2].trim(), conjByInf(leftInf).pp, `${leftMatch[1]} pp mismatch`);

      const rightInf = stripRefl(stripMarks(row[2]));
      const rightPp = stripMarks(row[3]).trim();
      assert.equal(rightPp, conjByInf(rightInf).pp, `${row[2]} pp mismatch`);
      continue;
    }
    for (const [verbCol, ppCol] of [
      [0, 1],
      [2, 3],
    ] as const) {
      const raw = stripMarks(row[verbCol]);
      const m = /^([^（]+)(?:（([^）]+)）)?$/.exec(raw);
      assert.ok(m, `bad verb cell: ${raw}`);
      const mainInf = m[1].trim();
      const derivs = m[2] ? m[2].split("、").map((s) => s.trim()) : [];
      const mainVerb = conjByInf(mainInf);
      assert.ok(mainVerb.a.includes("e"), `${mainInf}: expected auxiliary containing être in conj.json, got ${mainVerb.a}`);
      assert.equal(stripMarks(row[ppCol]).trim(), mainVerb.pp, `${mainInf} pp mismatch`);
      for (const dInf of derivs) {
        const dv = conjByInf(dInf);
        assert.ok(dv.a.includes("e"), `${dInf}: expected auxiliary containing être in conj.json, got ${dv.a}`);
      }
    }
  }

  const irregTbl = p.tables!.find((t) => t.title === "常用不规则过去分词")!;
  assert.ok(irregTbl);
  for (const row of irregTbl.rows) {
    for (const rawCell of row) {
      const cell = stripMarks(rawCell);
      // Handle both "pouvoir → pu / vouloir → voulu" and "pleuvoir / plaire → plu"
      if (cell.includes("→") && cell.split("→").length === 2 && cell.split("→")[0].includes("/")) {
        const [lhs, rhs] = cell.split("→").map((s) => s.trim());
        for (const inf of lhs.split("/").map((s) => s.trim())) {
          assert.equal(conjByInf(inf).pp, rhs, `${inf} pp mismatch`);
        }
      } else {
        for (const part of cell.split(" / ")) {
          const [inf, pp] = part.split("→").map((s) => s.trim());
          assert.ok(inf && pp, `bad irregular pp cell: ${part}`);
          assert.equal(conjByInf(inf).pp, pp, `${inf} pp mismatch`);
        }
      }
    }
  }

  const dualTbl = p.tables!.find((t) => t.title === "同一个动词，两个助动词")!;
  assert.ok(dualTbl);
  const etrePres = conjByInf("être").f.pres;
  const avoirPres = conjByInf("avoir").f.pres;
  for (const row of dualTbl.rows) {
    const inf = stripMarks(row[0]).trim();
    const v = conjByInf(inf);
    assert.equal(v.a, "ae", `${inf}: expected dual auxiliary "ae" in conj.json`);

    const etreParsed = parseMarkedCompound(row[1]);
    const allowedEtre = SUBJ_AGREEMENTS[etreParsed.subj].map(([fem, plur]) => `${etrePres[etreParsed.person]} ${agree(v.pp, fem, plur)}`);
    if (allowedEtre.length === 1) {
      assert.equal(etreParsed.compound, allowedEtre[0], `${inf}: être cell « ${row[1]} » mismatch`);
    } else {
      assert.ok(
        allowedEtre.includes(etreParsed.compound),
        `${inf}: être cell « ${row[1]} » got « ${etreParsed.compound} », expected one of [${allowedEtre.join(", ")}]`,
      );
    }

    const avoirParsed = parseMarkedCompound(row[2]);
    const expectedAvoir = `${avoirPres[avoirParsed.person]} ${v.pp}`;
    assert.equal(avoirParsed.compound, expectedAvoir, `${inf}: avoir cell « ${row[2]} » mismatch`);
  }
});

test("tense-a tables vs conj.json: imparfait conjugation table and spelling table", () => {
  const p = pointOf("imparfait");
  const conjTbl = p.tables!.find((t) => t.title === "未完成过去时变位")!;
  assert.ok(conjTbl);
  const infs = conjTbl.headers.slice(1).map((h) => stripMarks(h).trim());
  assert.equal(conjTbl.rows.length, 6);
  conjTbl.rows.forEach((row, person) => {
    infs.forEach((inf, idx) => {
      const expected = conjByInf(inf).f.imp[person];
      assert.equal(stripMarks(row[idx + 1]).trim(), expected, `imparfait ${inf}[${person}] mismatch`);
    });
  });

  const spellTbl = p.tables!.find((t) => t.title === "拼写死角：哪些人称会变")!;
  assert.ok(spellTbl);
  for (const row of spellTbl.rows) {
    const m = /（([^）]+)）/.exec(row[0]);
    assert.ok(m, `expected verbs in parentheses in ${row[0]}`);
    const rowVerbs = m[1].split("、").map((inf) => conjByInf(inf.trim()));
    for (const col of [1, 2] as const) {
      const items = stripMarks(row[col])
        .replace(/（[^）]*）/g, "")
        .split("、")
        .map((s) => s.trim())
        .filter(Boolean);
      for (const item of items) {
        const { subj, form } = stripPronoun(item);
        const person = PERSON_BY_SUBJ[subj];
        assert.notEqual(person, undefined, `unknown subject ${subj} in ${item}`);
        assert.ok(
          rowVerbs.some((v) => v.f.imp[person] === form),
          `imparfait spelling cell « ${item} » does not match any verb in [${rowVerbs.map((v) => v.i).join(", ")}]`,
        );
      }
    }
  }
});

test("tense-a tables vs conj.json: futur irregular stems table and 1990 orthography variants", () => {
  const p = pointOf("futur");
  const tbl = p.tables!.find((t) => t.title === "将来时不规则词干速查表")!;
  assert.ok(tbl);
  for (const row of tbl.rows) {
    const infs = stripMarks(row[0])
      .replace(/（[^）]*）/g, "")
      .split("/")
      .map((s) => s.trim());
    const stems = stripMarks(row[1])
      .split("/")
      .map((s) => s.trim().replace(/-$/, ""));
    assert.equal(stems.length, infs.length, `stem count mismatch for ${row[0]}`);
    const rowVerbs = infs.map((inf) => conjByInf(inf));
    rowVerbs.forEach((v, i) => {
      const expectedStem = v.imp ? v.f.fut[2].replace(/a$/, "") : v.f.fut[0].replace(/ai$/, "");
      assert.equal(stems[i], expectedStem, `futur stem mismatch for ${v.i}`);
    });
    for (const col of [2, 3] as const) {
      const raw = stripMarks(row[col]).trim();
      if (raw === "—") {
        assert.equal(col, 3, `futur table « — » is only allowed in nous column (col 3), got col ${col} for ${row[0]}`);
        assert.ok(
          rowVerbs.every((v) => v.imp && !v.f.fut[3]),
          `futur table « — » in ${row[0]} requires all verbs to be impersonal without fut[3]`,
        );
        continue;
      }
      const allImpersonal = rowVerbs.every((v) => v.imp);
      for (const item of raw.split("/").map((s) => s.trim())) {
        const { subj, form } = stripPronoun(item);
        let person: number;
        if (col === 2) {
          // header « je（或 il） »: je / j' (person 0) or il (person 2); il is required when the whole row is impersonal
          assert.ok(
            subj === "je" || subj === "j'" || subj === "il",
            `futur table je（或 il） column only allows je / j' / il, got « ${subj} » in « ${item} » (${row[0]})`,
          );
          if (allImpersonal) {
            assert.equal(subj, "il", `futur table row ${row[0]} is impersonal: je（或 il） column must use il, got « ${item} »`);
          }
          person = subj === "il" ? 2 : 0;
        } else {
          // header « nous »
          assert.equal(subj, "nous", `futur table nous column only allows nous, got « ${subj} » in « ${item} » (${row[0]})`);
          person = 3;
        }
        assert.ok(
          rowVerbs.some((v) => v.f.fut[person] === form),
          `futur table cell « ${item} » does not match fut[${person}] of any verb in [${infs.join(", ")}]`,
        );
      }
    }
  }

  // Verify traditional & 1990 orthography pairs actually cited in ortho-1990-futur text and formula
  const orthoRule = p.rules.find((r) => r.id === "ortho-1990-futur");
  assert.ok(orthoRule, "missing rule ortho-1990-futur");

  const checkOrthoPairs = (tradRaw: string, reformRaw: string, label: string) => {
    const tradItems = tradRaw
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean);
    const reformItems = reformRaw
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean);
    assert.ok(tradItems.length > 0, `${label}: no traditional forms extracted`);
    assert.equal(tradItems.length, reformItems.length, `${label}: traditional/1990 count mismatch`);
    tradItems.forEach((tItem, i) => {
      const trad = stripPronoun(tItem);
      const reform = stripPronoun(reformItems[i]);
      const person = PERSON_BY_SUBJ[trad.subj];
      assert.notEqual(person, undefined, `${label}: unknown subject ${trad.subj}`);
      assert.equal(
        PERSON_BY_SUBJ[reform.subj],
        person,
        `${label}: person mismatch between « ${tItem} » and « ${reformItems[i]} »`,
      );
      const matches = Object.values(conj).filter((v) => !v.p && v.f.fut[person] === trad.form);
      assert.equal(
        matches.length,
        1,
        `${label}: traditional form « ${trad.form} » (fut[${person}]) not uniquely matched in conj.json`,
      );
      const v = matches[0];
      assert.equal(v.f.fut[person], trad.form);
      assert.ok(
        v.alt?.[`fut:${person}`]?.includes(reform.form),
        `${label}: 1990 form « ${reform.form} » missing from ${v.i} conj.json alt["fut:${person}"]`,
      );
    });
  };

  const textClean = stripMarks(orthoRule.text);
  const textTrad = /传统拼法[^（]*（([^）]+)）/.exec(textClean);
  const textReform = /1990\s*年正字法[^（]*（([^）]+)）/.exec(textClean);
  assert.ok(textTrad, `cannot extract traditional forms from ortho-1990-futur.text: ${textClean}`);
  assert.ok(textReform, `cannot extract 1990 forms from ortho-1990-futur.text: ${textClean}`);
  checkOrthoPairs(textTrad[1], textReform[1], "ortho-1990-futur.text");

  assert.ok(orthoRule.formula && orthoRule.formula.length > 0, "ortho-1990-futur missing formula");
  const formulaClean = stripMarks(orthoRule.formula.join("；"));
  const formulaMatch = /传统：([^=]+?)\s*=\s*1990\s*正字法：(.+)$/.exec(formulaClean);
  assert.ok(formulaMatch, `cannot extract forms from ortho-1990-futur.formula: ${formulaClean}`);
  checkOrthoPairs(formulaMatch[1], formulaMatch[2], "ortho-1990-futur.formula");
});

test("tense-a tables vs conj.json: imperatif conjugation and tu -s tables match imperatifForm()", () => {
  const p = pointOf("imperatif");
  const tbl = p.tables!.find((t) => t.title === "命令式变位")!;
  assert.ok(tbl);
  for (const row of tbl.rows) {
    const inf = stripMarks(row[0]).trim();
    const v = conjByInf(inf);
    assert.equal(stripMarks(row[1]).trim(), imperatifForm(v, 1), `imperatif tu mismatch for ${inf}`);
    assert.equal(stripMarks(row[2]).trim(), imperatifForm(v, 3), `imperatif nous mismatch for ${inf}`);
    assert.equal(stripMarks(row[3]).trim(), imperatifForm(v, 4), `imperatif vous mismatch for ${inf}`);
  }

  const tuSTbl = p.tables!.find((t) => t.title === "tu 式的 -s：去掉、保留、补回")!;
  assert.ok(tuSTbl);
  const expectedRows: {
    kind: "base" | "restore-s" | "no-restore";
    verbs: readonly string[];
  }[] = [
    { kind: "base", verbs: ["parler", "aller", "ouvrir", "offrir"] },
    { kind: "base", verbs: ["avoir", "savoir", "vouloir"] },
    { kind: "base", verbs: ["choisir", "prendre", "faire"] },
    { kind: "restore-s", verbs: ["aller", "parler", "manger"] },
    { kind: "no-restore", verbs: ["aller", "aller", "oser"] },
  ];
  assert.equal(tuSTbl.rows.length, expectedRows.length, "unexpected row count in tu -s table");

  tuSTbl.rows.forEach((row, idx) => {
    const spec = expectedRows[idx];
    const items = row[2]
      .split("、")
      .map((s) => s.trim())
      .filter(Boolean);
    assert.equal(items.length, spec.verbs.length, `tu -s row ${idx} example count mismatch: ${row[2]}`);

    items.forEach((item, j) => {
      const inf = spec.verbs[j];
      const v = conjByInf(inf);
      const base = imperatifForm(v, 1);
      assert.ok(base, `missing imperatifForm(${inf}, 1)`);

      if (spec.kind === "restore-s") {
        const clean = stripMarks(item).replace(/\s*!$/, "").trim().toLowerCase();
        const m = /^([a-zà-ÿœæ]+)-(y|en)$/.exec(clean);
        assert.ok(m, `tu -s restore row: expected « verb-y/en » in « ${item} »`);
        assert.ok(!base.endsWith("s"), `${inf}: restore-s base « ${base} » should not end with -s`);
        assert.equal(clean, `${base}s-${m[2]}`, `tu -s restore row mismatch for ${inf} in « ${item} »`);
      } else {
        const vm = /\{v:([^{}]+)\}/.exec(item);
        assert.ok(vm, `tu -s row ${idx}: missing {v:...} in « ${item} »`);
        assert.equal(vm[1].trim().toLowerCase(), base, `tu -s row ${idx} mismatch for ${inf} in « ${item} »`);
        if (spec.kind === "no-restore") {
          assert.ok(!stripMarks(item).includes("-"), `tu -s no-restore row should not contain hyphen: « ${item} »`);
        }
      }
    });
  });
});

// ---------------- Batch 2 (tense-b1) ----------------

const BATCH_B1 = ["conditionnel", "cond-incertain", "subjonctif", "plus-que-parfait", "gerondif", "modaux"] as const;

function stripSubjPronoun(expr: string): { subj: string; person: number; form: string } {
  const clean = stripMarks(expr).trim();
  const m = /^(?:que\s+|qu')(?:(j')|(ils|elles|elle|nous|vous|je|tu|il|on)\s+)(.+)$/i.exec(clean);
  assert.ok(m, `cannot parse que + subject + form from « ${expr} »`);
  const subj = (m[1] ?? m[2]).toLowerCase();
  const person = PERSON_BY_SUBJ[subj];
  assert.notEqual(person, undefined, `unknown subjunctive subject « ${subj} » in « ${expr} »`);
  return { subj, person, form: m[3].trim() };
}

function extractMarkedVerbs(cell: string): string[] {
  return [...cell.matchAll(/\{v:([^{}]+)\}/g)].map((m) => m[1].trim());
}

function reflPrefix(person: number, nextWord: string): string {
  const base = ["me", "te", "se", "nous", "vous", "se"][person];
  assert.ok(base, `invalid reflexive person ${person}`);
  if ((base === "me" || base === "te" || base === "se") && startsWithFrenchVowel(nextWord) && !isAspiratedH(nextWord)) {
    return `${base[0]}'`;
  }
  return `${base} `;
}

for (const id of BATCH_B1) {
  test(`tense-b1 (${id}): tiered structure, B1 level, 1 quickref, all 3 tiers non-empty, unique examples, drop <= 10%`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.equal(p.format, "tiered");
    assert.equal(p.level, "B1");
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // all 3 tiers non-empty, no ①-⑧ in rule text, examples deduplicated by stripped French
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich drillPatches
    const patches = enrichB1[id]?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("tense-b1 tables vs conj.json: conditionnel regular table, irregular stems table, and quickref", () => {
  const p = pointOf("conditionnel");

  // 1. Regular conjugation table
  const regTbl = p.tables!.find((t) => t.title === "条件式现在时规则变位")!;
  assert.ok(regTbl);
  assert.equal(regTbl.headers.length, 4);
  assert.equal(regTbl.rows.length, 6);
  const regInfs = regTbl.headers.slice(1).map((h) => stripMarks(h).trim());
  assert.deepEqual(regInfs, ["parler", "choisir", "prendre"]);
  regTbl.rows.forEach((row, person) => {
    assert.equal(row.length, 4);
    regInfs.forEach((inf, idx) => {
      assert.equal(stripMarks(row[idx + 1]).trim(), conjByInf(inf).f.cond[person], `conditionnel ${inf}[${person}] mismatch`);
    });
  });

  // 2. Irregular stems table
  const irregTbl = p.tables!.find((t) => t.title === "条件式常用不规则词干速查表")!;
  assert.ok(irregTbl);
  assert.equal(irregTbl.headers.length, 4);
  assert.equal(irregTbl.rows.length, 14);
  const seenInfs: string[] = [];
  for (const row of irregTbl.rows) {
    assert.equal(row.length, 4);
    const infs = stripMarks(row[0])
      .replace(/（[^）]*）/g, "")
      .split("/")
      .map((s) => s.trim());
    seenInfs.push(...infs);
    const stems = stripMarks(row[1])
      .split("/")
      .map((s) => s.trim().replace(/-$/, ""));
    assert.equal(stems.length, infs.length, `cond stem count mismatch for ${row[0]}`);
    const rowVerbs = infs.map((inf) => conjByInf(inf));
    rowVerbs.forEach((v, i) => {
      const expectedStem = v.imp ? v.f.cond[2].replace(/ait$/, "") : v.f.cond[0].replace(/ais$/, "");
      assert.equal(stems[i], expectedStem, `conditionnel stem mismatch for ${v.i}`);
    });
    for (const col of [2, 3] as const) {
      const raw = stripMarks(row[col]).trim();
      if (raw === "—") {
        assert.equal(col, 3, `cond table « — » only allowed in nous col, got col ${col} for ${row[0]}`);
        assert.ok(
          rowVerbs.every((v) => v.imp && !v.f.cond[3]),
          `cond table « — » in ${row[0]} requires impersonal verbs without cond[3]`,
        );
        continue;
      }
      const allImpersonal = rowVerbs.every((v) => v.imp);
      const items = raw.split("/").map((s) => s.trim());
      assert.equal(items.length, rowVerbs.length, `cond table cell count mismatch in col ${col} for ${row[0]}`);
      items.forEach((item, i) => {
        const { subj, form } = stripPronoun(item);
        const v = rowVerbs[i];
        let person: number;
        if (col === 2) {
          assert.ok(subj === "je" || subj === "j'" || subj === "il", `unexpected subject « ${subj} » in « ${item} »`);
          if (allImpersonal) assert.equal(subj, "il");
          person = subj === "il" ? 2 : 0;
        } else {
          assert.equal(subj, "nous", `expected nous in col 3, got « ${subj} » in « ${item} »`);
          person = 3;
        }
        assert.equal(form, v.f.cond[person], `conditionnel ${v.i}[${person}] mismatch in « ${item} »`);
      });
    }
  }
  assert.deepEqual(seenInfs, [
    "être", "avoir", "aller", "faire", "pouvoir", "vouloir", "devoir", "savoir",
    "venir", "tenir", "voir", "envoyer", "recevoir", "courir", "mourir", "valoir", "falloir", "pleuvoir",
  ]);

  // 3. Quickref key conjugated examples
  const qr = p.tables!.find((t) => t.title === "条件式现在时速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  const qrRow0 = stripMarks(qr.rows[0][2]).split("、").map((s) => stripPronoun(s));
  assert.deepEqual(qrRow0.map((x) => x.form), [conjByInf("parler").f.cond[0], conjByInf("choisir").f.cond[3], conjByInf("prendre").f.cond[5]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]).map((s) => s.toLowerCase()), [conjByInf("vouloir").f.cond[0], conjByInf("pouvoir").f.cond[4]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [conjByInf("devoir").f.cond[1], conjByInf("devoir").f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [conjByInf("avoir").f.imp[0], conjByInf("voyager").f.cond[0]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [conjByInf("venir").f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][2]), [conjByInf("pouvoir").f.fut[0], conjByInf("pouvoir").f.cond[0]]);
});

test("tense-b1 tables vs conj.json: cond-incertain quickref and past conditional auxiliary table", () => {
  const p = pointOf("cond-incertain");
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");

  // 1. Quickref indicative vs conditional
  const qr = p.tables!.find((t) => t.title === "新闻条件式速查表")!;
  assert.ok(qr);
  assert.equal(qr.headers.length, 4);
  assert.equal(qr.rows.length, 4);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][1]), [etre.f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [etre.f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][1]), [avoir.f.fut[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [avoir.f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][1]), [
    `${avoir.f.pres[2]} ${conjByInf("détruire").pp}`,
    `${etre.f.pres[2]} ${conjByInf("entrer").pp}`,
  ]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [
    `${avoir.f.cond[2]} ${conjByInf("détruire").pp}`,
    `${etre.f.cond[2]} ${conjByInf("entrer").pp}`,
  ]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][1]), [`${avoir.f.pres[5]} ${etre.pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [`${avoir.f.cond[5]} ${etre.pp}`]);
  assert.ok(stripMarks(qr.rows[3][1]).includes(agree(conjByInf("arrêter").pp, true, true)));
  assert.ok(stripMarks(qr.rows[3][2]).includes(agree(conjByInf("arrêter").pp, true, true)));

  // 2. Past conditional auxiliary & agreement table
  const auxTbl = p.tables!.find((t) => t.title === "条件式过去时助动词与配合举例")!;
  assert.ok(auxTbl);
  assert.equal(auxTbl.headers.length, 4);
  assert.equal(auxTbl.rows.length, 3);
  const auxSpecs: readonly { inf: string; aux: "avoir" | "être"; pronominal?: boolean }[] = [
    { inf: "annoncer", aux: "avoir" },
    { inf: "entrer", aux: "être" },
    { inf: "effondrer", aux: "être", pronominal: true },
  ];
  auxTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const spec = auxSpecs[i];
    const v = conjByInf(spec.inf);
    assert.ok(row[0].includes(spec.inf), `unexpected verb in cond-incertain aux row ${i}: ${row[0]}`);
    assert.ok(row[1].includes(spec.aux), `unexpected auxiliary in cond-incertain aux row ${i}: ${row[1]}`);

    const parsed = parseMarkedCompound(row[3]);
    assert.deepEqual(extractMarkedVerbs(row[3]), [parsed.compound], `cond-incertain aux row ${i} extra {v:...} marks`);
    if (spec.aux === "avoir") {
      const expected = `${avoir.f.cond[parsed.person]} ${v.pp}`;
      assert.equal(parsed.compound, expected, `cond-incertain aux row ${i} mismatch for subject « ${parsed.subj} »`);
    } else {
      const auxForm = etre.f.cond[parsed.person];
      const prefix = spec.pronominal ? reflPrefix(parsed.person, auxForm) : "";
      const allowed = SUBJ_AGREEMENTS[parsed.subj].map(([fem, plur]) => `${prefix}${auxForm} ${agree(v.pp, fem, plur)}`);
      if (allowed.length === 1) {
        assert.equal(parsed.compound, allowed[0], `cond-incertain aux row ${i} mismatch for subject « ${parsed.subj} »`);
      } else {
        assert.ok(
          allowed.includes(parsed.compound),
          `cond-incertain aux row ${i} got « ${parsed.compound} », expected one of [${allowed.join(", ")}]`,
        );
      }
    }
  });
  // Row 0 col 2 cites preposed-COD feminine plural agreement: les décisions qu'il {v:aurait annoncées}
  const codMatch = /les décisions qu'([a-z]+)\s+\{v:([^{}]+)\}/i.exec(auxTbl.rows[0][2]);
  assert.ok(codMatch, `expected preposed-COD example in cond-incertain aux row 0 col 2: ${auxTbl.rows[0][2]}`);
  const codSubj = codMatch[1].toLowerCase();
  const codPerson = PERSON_BY_SUBJ[codSubj];
  assert.notEqual(codPerson, undefined, `unknown subject « ${codSubj} » in cond-incertain aux row 0 col 2`);
  const codExpected = `${avoir.f.cond[codPerson]} ${agree(conjByInf("annoncer").pp, true, true)}`;
  assert.equal(codMatch[2], codExpected, `cond-incertain aux row 0 col 2 preposed-COD mismatch`);
  assert.deepEqual(extractMarkedVerbs(auxTbl.rows[0][2]), [codExpected]);
});

test("tense-b1 tables vs conj.json: subjonctif regular/two-stem, irregular full table, and quickref", () => {
  const p = pointOf("subjonctif");

  // 1. Regular & two-stem table (persons 0, 2, 3, 4, 5)
  const regTbl = p.tables!.find((t) => t.title === "规则与双词干虚拟式变位")!;
  assert.ok(regTbl);
  assert.equal(regTbl.headers.length, 6);
  assert.equal(regTbl.rows.length, 6);
  const regPersons = [0, 2, 3, 4, 5] as const;
  assert.deepEqual(regTbl.rows.map((r) => stripMarks(r[0]).trim()), ["parler", "choisir", "dormir", "prendre", "venir", "boire"]);
  for (const row of regTbl.rows) {
    assert.equal(row.length, 6);
    const v = conjByInf(stripMarks(row[0]).trim());
    regPersons.forEach((person, idx) => {
      const parsed = stripSubjPronoun(row[idx + 1]);
      assert.equal(parsed.person, person, `subjonctif reg ${v.i} col ${idx + 1} person mismatch`);
      assert.equal(parsed.form, v.f.subj[person], `subjonctif ${v.i}[${person}] mismatch`);
    });
  }

  // 2. Irregular full table (persons 0..5)
  const irregTbl = p.tables!.find((t) => t.title === "高频不规则虚拟式全表")!;
  assert.ok(irregTbl);
  assert.equal(irregTbl.headers.length, 7);
  assert.equal(irregTbl.rows.length, 8);
  assert.deepEqual(irregTbl.rows.map((r) => stripMarks(r[0]).trim()), ["être", "avoir", "aller", "faire", "pouvoir", "savoir", "vouloir", "valoir"]);
  for (const row of irregTbl.rows) {
    assert.equal(row.length, 7);
    const v = conjByInf(stripMarks(row[0]).trim());
    for (let person = 0; person < 6; person++) {
      const parsed = stripSubjPronoun(row[person + 1]);
      assert.equal(parsed.person, person, `subjonctif irreg ${v.i} col ${person + 1} person mismatch`);
      assert.equal(parsed.form, v.f.subj[person], `subjonctif ${v.i}[${person}] mismatch`);
    }
  }

  // 3. Quickref key forms
  const qr = p.tables!.find((t) => t.title === "虚拟式现在时速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  const qrRow0Parts = stripMarks(qr.rows[0][2]).split("→").map((s) => s.trim());
  assert.equal(stripPronoun(qrRow0Parts[0]).form, conjByInf("choisir").f.pres[5]);
  assert.equal(stripSubjPronoun(qrRow0Parts[1]).form, conjByInf("choisir").f.subj[2]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [conjByInf("prendre").f.subj[2], conjByInf("prendre").f.subj[3]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [
    conjByInf("être").f.subj[2],
    conjByInf("avoir").f.subj[2],
    conjByInf("faire").f.subj[2],
    conjByInf("aller").f.subj[3],
  ]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [conjByInf("venir").f.subj[1], conjByInf("être").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][2]), [conjByInf("venir").f.fut[2], conjByInf("être").f.pres[2]]);
});

test("tense-b1 tables vs conj.json: plus-que-parfait auxiliaries, pc-vs-pqp comparison, and quickref", () => {
  const p = pointOf("plus-que-parfait");
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");

  // 1. Auxiliaries table
  const auxTbl = p.tables!.find((t) => t.title === "avoir 与 être 的未完成过去时助动词")!;
  assert.ok(auxTbl);
  assert.equal(auxTbl.headers.length, 3);
  assert.equal(auxTbl.rows.length, 6);
  auxTbl.rows.forEach((row, person) => {
    assert.equal(row.length, 3);
    const av = stripPronoun(row[1]);
    const et = stripPronoun(row[2]);
    assert.equal(PERSON_BY_SUBJ[av.subj], person, `pqp avoir row ${person} subject mismatch`);
    assert.equal(PERSON_BY_SUBJ[et.subj], person, `pqp être row ${person} subject mismatch`);
    assert.equal(av.form, avoir.f.imp[person], `pqp avoir imp[${person}] mismatch`);
    assert.equal(et.form, etre.f.imp[person], `pqp être imp[${person}] mismatch`);
  });

  // 2. PC vs PQP comparison table
  const cmpTbl = p.tables!.find((t) => t.title === "复合过去时与愈过去时对照")!;
  assert.ok(cmpTbl);
  assert.equal(cmpTbl.headers.length, 3);
  assert.equal(cmpTbl.rows.length, 5);
  const choisir = conjByInf("choisir");
  const venir = conjByInf("venir");
  const lever = conjByInf("lever");
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[0][1]), [`${avoir.f.pres[0]} ${choisir.pp}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[0][2]), [`${avoir.f.imp[0]} ${choisir.pp}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[1][1]), [`${etre.f.pres[2]} ${agree(venir.pp, true, false)}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[1][2]), [`${etre.f.imp[2]} ${agree(venir.pp, true, false)}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[2][1]), [`${etre.f.pres[3]} ${agree(lever.pp, false, true)}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[2][2]), [`${etre.f.imp[3]} ${agree(lever.pp, false, true)}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[4][1]), [`${avoir.f.pres[0]} ${choisir.pp}`]);
  assert.deepEqual(extractMarkedVerbs(cmpTbl.rows[4][2]), [`${avoir.f.imp[2]} ${choisir.pp}`]);

  // 3. Quickref table (5 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "愈过去时速查表")!;
  assert.ok(qr);
  assert.equal(qr.headers.length, 3);
  assert.equal(qr.rows.length, 5);
  for (const row of qr.rows) assert.equal(row.length, 3);

  // Row 0: J'{v:avais} déjà {v:mangé}.
  const r0 = stripPronoun(qr.rows[0][2]);
  const r0Person = PERSON_BY_SUBJ[r0.subj];
  assert.equal(r0Person, 0, `pqp quickref row 0 subject mismatch: ${r0.subj}`);
  assert.equal(r0.form, `${avoir.f.imp[r0Person]} déjà ${conjByInf("manger").pp}.`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [avoir.f.imp[r0Person], conjByInf("manger").pp]);

  // Row 1: Elle {v:était} parti{a:e} avant midi.
  const r1 = stripPronoun(qr.rows[1][2]);
  const r1Person = PERSON_BY_SUBJ[r1.subj];
  assert.equal(r1Person, 2, `pqp quickref row 1 subject mismatch: ${r1.subj}`);
  const r1Agr = SUBJ_AGREEMENTS[r1.subj];
  assert.equal(r1Agr.length, 1);
  const r1ExpectedPp = agree(conjByInf("partir").pp, r1Agr[0][0], r1Agr[0][1]);
  assert.ok(
    r1.form.startsWith(`${etre.f.imp[r1Person]} ${r1ExpectedPp} `),
    `pqp quickref row 1 expected « ${etre.f.imp[r1Person]} ${r1ExpectedPp} ... », got « ${r1.form} »`,
  );
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [etre.f.imp[r1Person]]);

  // Row 2: Ils s'{v:étaient} lev{a:és} tôt.
  const r2 = stripPronoun(qr.rows[2][2]);
  const r2Person = PERSON_BY_SUBJ[r2.subj];
  assert.equal(r2Person, 5, `pqp quickref row 2 subject mismatch: ${r2.subj}`);
  const r2Agr = SUBJ_AGREEMENTS[r2.subj];
  assert.equal(r2Agr.length, 1);
  const r2ExpectedPp = agree(lever.pp, r2Agr[0][0], r2Agr[0][1]);
  assert.ok(
    r2.form.startsWith(`s'${etre.f.imp[r2Person]} ${r2ExpectedPp} `),
    `pqp quickref row 2 expected « s'${etre.f.imp[r2Person]} ${r2ExpectedPp} ... », got « ${r2.form} »`,
  );
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [etre.f.imp[r2Person]]);

  // Row 3: Quand je suis arrivé, le film {v:avait} déjà {v:commencé}.
  const r3Parts = stripMarks(qr.rows[3][2]).split(",").map((s) => s.trim());
  assert.equal(r3Parts.length, 2);
  const r3First = stripPronoun(r3Parts[0].replace(/^Quand\s+/i, ""));
  const r3FirstPerson = PERSON_BY_SUBJ[r3First.subj];
  assert.equal(r3FirstPerson, 0);
  const r3FirstAllowed = SUBJ_AGREEMENTS[r3First.subj].map(([fem, plur]) => `${etre.f.pres[r3FirstPerson]} ${agree(conjByInf("arriver").pp, fem, plur)}`);
  assert.ok(r3FirstAllowed.includes(r3First.form), `pqp quickref row 3 first clause mismatch: « ${r3First.form} »`);
  assert.equal(r3Parts[1], `le film ${avoir.f.imp[2]} déjà ${conjByInf("commencer").pp}.`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [avoir.f.imp[2], conjByInf("commencer").pp]);

  // Row 4: {k:Si} j'{v:avais su}, je {v:serais venu}.
  const r4Parts = stripMarks(qr.rows[4][2]).split(",").map((s) => s.trim());
  assert.equal(r4Parts.length, 2);
  const r4Si = stripPronoun(r4Parts[0].replace(/^Si\s+/i, ""));
  const r4SiPerson = PERSON_BY_SUBJ[r4Si.subj];
  assert.equal(r4SiPerson, 0);
  const r4SiExpected = `${avoir.f.imp[r4SiPerson]} ${conjByInf("savoir").pp}`;
  assert.equal(r4Si.form, r4SiExpected);
  const r4Main = stripPronoun(r4Parts[1].replace(/\.$/, ""));
  const r4MainPerson = PERSON_BY_SUBJ[r4Main.subj];
  assert.equal(r4MainPerson, 0);
  const r4MainAllowed = SUBJ_AGREEMENTS[r4Main.subj].map(([fem, plur]) => `${etre.f.cond[r4MainPerson]} ${agree(venir.pp, fem, plur)}`);
  assert.ok(r4MainAllowed.includes(r4Main.form), `pqp quickref row 4 main clause mismatch: « ${r4Main.form} »`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [r4SiExpected, r4Main.form]);
});

test("tense-b1 tables vs conj.json: gerondif formation table and quickref match nous-présent and participePresentForm()", () => {
  const p = pointOf("gerondif");

  // 1. Formation table
  const tbl = p.tables!.find((t) => t.title === "副动词构成与常见变位对照")!;
  assert.ok(tbl);
  assert.equal(tbl.headers.length, 4);
  assert.equal(tbl.rows.length, 12);
  const expectedVerbs = [
    "parler", "choisir", "prendre", "boire", "faire", "lire",
    "écrire", "manger", "commencer", "être", "avoir", "savoir",
  ];
  assert.deepEqual(tbl.rows.map((r) => stripMarks(r[0]).trim()), expectedVerbs);
  for (const row of tbl.rows) {
    assert.equal(row.length, 4);
    const inf = stripMarks(row[0]).trim();
    const v = conjByInf(inf);
    assert.equal(stripMarks(row[1]).trim(), `nous ${v.f.pres[3]}`, `gerondif nous-présent mismatch for ${inf}`);
    const ppres = participePresentForm(v);
    assert.ok(ppres, `missing participePresentForm for ${inf}`);
    assert.equal(stripMarks(row[2]).trim(), `en ${ppres}`, `gerondif form mismatch for ${inf}`);
  }
  // Also confirm edge cases cited in ger-irreg-three
  assert.equal(participePresentForm(conjByInf("pleuvoir")), "pleuvant");
  assert.equal(participePresentForm(conjByInf("falloir")), null);

  // 2. Quickref table (5 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "副动词速查表")!;
  assert.ok(qr);
  assert.equal(qr.headers.length, 3);
  assert.equal(qr.rows.length, 5);
  for (const row of qr.rows) assert.equal(row.length, 3);

  const avoir = conjByInf("avoir");
  const ppresOf = (inf: string) => {
    const form = participePresentForm(conjByInf(inf));
    assert.ok(form, `missing participePresentForm for ${inf}`);
    return form;
  };

  // Row 0: irregular forms in col 1 + nous parlons → en parlant; en sachant in col 2
  const irregPairs = [...stripMarks(qr.rows[0][1]).matchAll(/(être|avoir|savoir)\s*→\s*([a-zà-ÿ]+)/gi)].map((m) => [m[1].toLowerCase(), m[2]]);
  assert.deepEqual(irregPairs, [
    ["être", ppresOf("être")],
    ["avoir", ppresOf("avoir")],
    ["savoir", ppresOf("savoir")],
  ]);
  const qr0ExParts = stripMarks(qr.rows[0][2]).split("；").map((s) => s.trim());
  assert.equal(qr0ExParts.length, 2);
  const qr0Arrow = qr0ExParts[0].split("→").map((s) => s.trim());
  assert.deepEqual(qr0Arrow, [`nous ${conjByInf("parler").f.pres[3]}`, `en ${ppresOf("parler")}`]);
  assert.equal(qr0ExParts[1], `en ${ppresOf("savoir")}`);

  // Row 1: {k:En} {v:arrivant}, j'ai vu Paul.
  const qr1Parts = stripMarks(qr.rows[1][2]).split(",").map((s) => s.trim());
  assert.equal(qr1Parts.length, 2);
  assert.equal(qr1Parts[0], `En ${ppresOf("arriver")}`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [ppresOf("arriver")]);
  const qr1Main = stripPronoun(qr1Parts[1]);
  const qr1Person = PERSON_BY_SUBJ[qr1Main.subj];
  assert.equal(qr1Person, 0);
  assert.ok(qr1Main.form.startsWith(`${avoir.f.pres[qr1Person]} ${conjByInf("voir").pp} `), `gerondif quickref row 1 main mismatch: ${qr1Main.form}`);

  // Row 2: {k:Tout en} {v:étant} fatigué, il continue.
  const qr2Parts = stripMarks(qr.rows[2][2]).split(",").map((s) => s.trim());
  assert.equal(qr2Parts.length, 2);
  assert.ok(qr2Parts[0].startsWith(`Tout en ${ppresOf("être")} `), `gerondif quickref row 2 ger mismatch: ${qr2Parts[0]}`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [ppresOf("être")]);
  const qr2Main = stripPronoun(qr2Parts[1].replace(/\.$/, ""));
  const qr2Person = PERSON_BY_SUBJ[qr2Main.subj];
  assert.equal(qr2Person, 2);
  assert.equal(qr2Main.form, conjByInf("continuer").f.pres[qr2Person]);

  // Row 3: {k:en} mange{v:ant}、{k:en} commenç{v:ant}、{k:en} {c:se} {v:levant}
  const qr3Items = stripMarks(qr.rows[3][2]).split("、").map((s) => s.trim());
  assert.deepEqual(qr3Items, [
    `en ${ppresOf("manger")}`,
    `en ${ppresOf("commencer")}`,
    `en se ${ppresOf("lever")}`,
  ]);

  // Row 4: J'ai vu Paul {k:en} sortant ↔ Paul sortant
  const qr4Sides = stripMarks(qr.rows[4][2]).split("↔").map((s) => s.trim());
  assert.equal(qr4Sides.length, 2);
  const qr4Left = stripPronoun(qr4Sides[0]);
  const qr4Person = PERSON_BY_SUBJ[qr4Left.subj];
  assert.equal(qr4Person, 0);
  assert.equal(qr4Left.form, `${avoir.f.pres[qr4Person]} ${conjByInf("voir").pp} Paul en ${ppresOf("sortir")}`);
  assert.equal(qr4Sides[1], `Paul ${ppresOf("sortir")}`);

  // 3. Five meanings & paraphrase table (5 rows × 3 cols)
  const meanTbl = p.tables!.find((t) => t.title === "副动词的五种语义与改写对照")!;
  assert.ok(meanTbl);
  assert.equal(meanTbl.headers.length, 3);
  assert.equal(meanTbl.rows.length, 5);
  for (const row of meanTbl.rows) assert.equal(row.length, 3);
  assert.deepEqual(
    meanTbl.rows.map((r) => stripMarks(r[0]).trim()),
    ["同时", "方式 / 手段", "条件", "原因", "让步（tout en）"],
  );
  const etre = conjByInf("être");

  // Row 0: Elle chante {k:en} {v:cuisinant}. | pendant qu'elle cuisine
  assert.deepEqual(extractMarkedVerbs(meanTbl.rows[0][1]), [ppresOf("cuisiner")]);
  const m0Main = stripPronoun(meanTbl.rows[0][1].replace(/\.$/, ""));
  const m0Person = PERSON_BY_SUBJ[m0Main.subj];
  assert.notEqual(m0Person, undefined);
  assert.equal(m0Main.form, `${conjByInf("chanter").f.pres[m0Person]} en ${ppresOf("cuisiner")}`);
  const m0Rewrite = stripSubjPronoun(stripMarks(meanTbl.rows[0][2]).replace(/^pendant\s+/i, ""));
  assert.equal(m0Rewrite.subj, m0Main.subj);
  assert.equal(m0Rewrite.form, conjByInf("cuisiner").f.pres[m0Rewrite.person]);

  // Row 1: Il a maigri {k:en} {v:faisant} du sport. | grâce au sport
  assert.deepEqual(extractMarkedVerbs(meanTbl.rows[1][1]), [ppresOf("faire")]);
  const m1Main = stripPronoun(meanTbl.rows[1][1].replace(/\.$/, ""));
  const m1Person = PERSON_BY_SUBJ[m1Main.subj];
  assert.notEqual(m1Person, undefined);
  assert.equal(m1Main.form, `${avoir.f.pres[m1Person]} ${conjByInf("maigrir").pp} en ${ppresOf("faire")} du sport`);
  assert.equal(stripMarks(meanTbl.rows[1][2]).trim(), "grâce au sport");

  // Row 2: {k:En} {v:cherchant} bien, tu trouveras. | si tu cherches bien
  assert.deepEqual(extractMarkedVerbs(meanTbl.rows[2][1]), [ppresOf("chercher")]);
  const m2Parts = stripMarks(meanTbl.rows[2][1]).split(",").map((s) => s.trim());
  assert.equal(m2Parts.length, 2);
  assert.equal(m2Parts[0], `En ${ppresOf("chercher")} bien`);
  const m2Main = stripPronoun(m2Parts[1].replace(/\.$/, ""));
  const m2Person = PERSON_BY_SUBJ[m2Main.subj];
  assert.notEqual(m2Person, undefined);
  assert.equal(m2Main.form, conjByInf("trouver").f.fut[m2Person]);
  const m2Rewrite = stripPronoun(stripMarks(meanTbl.rows[2][2]).replace(/^si\s+/i, ""));
  const m2RewritePerson = PERSON_BY_SUBJ[m2Rewrite.subj];
  assert.equal(m2Rewrite.subj, m2Main.subj);
  assert.equal(m2Rewrite.form, `${conjByInf("chercher").f.pres[m2RewritePerson]} bien`);

  // Row 3: {k:En} {v:voyant} la police, il s'est enfui. | comme il a vu la police
  assert.deepEqual(extractMarkedVerbs(meanTbl.rows[3][1]), [ppresOf("voir")]);
  const m3Parts = stripMarks(meanTbl.rows[3][1]).split(",").map((s) => s.trim());
  assert.equal(m3Parts.length, 2);
  assert.equal(m3Parts[0], `En ${ppresOf("voir")} la police`);
  const m3Main = stripPronoun(m3Parts[1].replace(/\.$/, ""));
  const m3Person = PERSON_BY_SUBJ[m3Main.subj];
  assert.notEqual(m3Person, undefined);
  const m3Aux = etre.f.pres[m3Person];
  const m3Refl = reflPrefix(m3Person, m3Aux);
  const m3Allowed = SUBJ_AGREEMENTS[m3Main.subj].map(([fem, plur]) => `${m3Refl}${m3Aux} ${agree(conjByInf("enfuir").pp, fem, plur)}`);
  assert.ok(m3Allowed.includes(m3Main.form), `gerondif meanings row 3 main mismatch: « ${m3Main.form} », expected one of [${m3Allowed.join(", ")}]`);
  const m3Rewrite = stripPronoun(stripMarks(meanTbl.rows[3][2]).replace(/^comme\s+/i, ""));
  const m3RewritePerson = PERSON_BY_SUBJ[m3Rewrite.subj];
  assert.equal(m3Rewrite.subj, m3Main.subj);
  assert.equal(m3Rewrite.form, `${avoir.f.pres[m3RewritePerson]} ${conjByInf("voir").pp} la police`);

  // Row 4: {k:Tout en} {v:étant} riche, il vit simplement. | bien qu'il soit riche
  assert.deepEqual(extractMarkedVerbs(meanTbl.rows[4][1]), [ppresOf("être")]);
  const m4Parts = stripMarks(meanTbl.rows[4][1]).split(",").map((s) => s.trim());
  assert.equal(m4Parts.length, 2);
  assert.equal(m4Parts[0], `Tout en ${ppresOf("être")} riche`);
  const m4Main = stripPronoun(m4Parts[1].replace(/\.$/, ""));
  const m4Person = PERSON_BY_SUBJ[m4Main.subj];
  assert.notEqual(m4Person, undefined);
  assert.equal(m4Main.form, `${conjByInf("vivre").f.pres[m4Person]} simplement`);
  const m4Rewrite = stripSubjPronoun(stripMarks(meanTbl.rows[4][2]).replace(/^bien\s+/i, ""));
  assert.equal(m4Rewrite.subj, m4Main.subj);
  assert.equal(m4Rewrite.form, `${etre.f.subj[m4Rewrite.person]} riche`);
});

test("tense-b1 tables vs conj.json: modaux key forms, verbal periphrases stages, and quickref tables", () => {
  const p = pointOf("modaux");

  // 1. devoir / pouvoir / savoir key forms table
  const keyTbl = p.tables!.find((t) => t.title === "devoir / pouvoir / savoir 关键形式速查表")!;
  assert.ok(keyTbl);
  assert.equal(keyTbl.headers.length, 5);
  assert.equal(keyTbl.rows.length, 3);
  assert.deepEqual(keyTbl.rows.map((r) => stripMarks(r[0]).trim()), ["devoir", "pouvoir", "savoir"]);
  for (const row of keyTbl.rows) {
    assert.equal(row.length, 5);
    const v = conjByInf(stripMarks(row[0]).trim());
    assert.equal(stripMarks(row[1]).trim(), [0, 2, 3, 5].map((i) => v.f.pres[i]).join(" / "), `modaux pres mismatch for ${v.i}`);
    assert.equal(stripMarks(row[2]).trim(), v.f.imp[2], `modaux imp mismatch for ${v.i}`);
    assert.equal(stripMarks(row[3]).trim(), [0, 2].map((i) => v.f.cond[i]).join(" / "), `modaux cond mismatch for ${v.i}`);
    assert.equal(stripMarks(row[4]).trim(), v.pp, `modaux pp mismatch for ${v.i}`);
  }

  // 2. Stages periphrases table
  const stageTbl = p.tables!.find((t) => t.title === "动作的阶段对照表")!;
  assert.ok(stageTbl);
  assert.equal(stageTbl.headers.length, 4);
  assert.equal(stageTbl.rows.length, 5);
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");
  const devoir = conjByInf("devoir");
  const pouvoir = conjByInf("pouvoir");
  const savoir = conjByInf("savoir");
  const venir = conjByInf("venir");
  const faillir = conjByInf("faillir");
  const stageChecks: [pres: string | null, past: string][] = [
    [venir.f.pres[2], venir.f.imp[2]],
    [etre.f.pres[0], etre.f.imp[0]],
    [etre.f.pres[2], etre.f.imp[2]],
    [conjByInf("aller").f.pres[2], conjByInf("aller").f.imp[2]],
    [null, `${avoir.f.pres[0]} ${faillir.pp}`],
  ];
  stageTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const [expPres, expPast] = stageChecks[i];
    if (expPres === null) {
      assert.equal(stripMarks(row[2]).trim(), "—");
    } else {
      assert.deepEqual(extractMarkedVerbs(row[2]), [expPres], `modaux stages pres row ${i} mismatch`);
    }
    assert.deepEqual(extractMarkedVerbs(row[3]), [expPast], `modaux stages past row ${i} mismatch`);
  });

  // 3. Quickref table (6 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "情态动词与动作阶段速查表")!;
  assert.ok(qr);
  assert.equal(qr.headers.length, 3);
  assert.equal(qr.rows.length, 6);
  for (const row of qr.rows) assert.equal(row.length, 3);

  // Row 0 col 1: doit / a dû / devait / devrait / aurait dû
  const r0GlossForms = stripMarks(qr.rows[0][1])
    .split("·")
    .map((part) => {
      const m = /^([a-zà-ÿ]+(?:\s+[a-zà-ÿ]+)?)\s+[\u4e00-\u9fff]/i.exec(part.trim());
      assert.ok(m, `cannot parse devoir form from « ${part} »`);
      return m[1].trim();
    });
  assert.deepEqual(r0GlossForms, [
    devoir.f.pres[2],
    `${avoir.f.pres[2]} ${devoir.pp}`,
    devoir.f.imp[2],
    devoir.f.cond[2],
    `${avoir.f.cond[2]} ${devoir.pp}`,
  ]);

  // Row 0 col 2: Il {v:doit} être malade. / Tu {v:aurais dû} venir.
  const r0Sents = qr.rows[0][2].split("/").map((s) => s.trim());
  assert.equal(r0Sents.length, 2);
  const r0S1 = stripPronoun(r0Sents[0]);
  const r0S1Person = PERSON_BY_SUBJ[r0S1.subj];
  assert.equal(r0S1Person, 2);
  assert.ok(r0S1.form.startsWith(`${devoir.f.pres[r0S1Person]} `), `modaux quickref row 0 sent 1 mismatch: ${r0S1.form}`);
  assert.deepEqual(extractMarkedVerbs(r0Sents[0]), [devoir.f.pres[r0S1Person]]);

  const r0S2 = stripPronoun(r0Sents[1]);
  const r0S2Person = PERSON_BY_SUBJ[r0S2.subj];
  assert.equal(r0S2Person, 1);
  const r0S2Expected = `${avoir.f.cond[r0S2Person]} ${devoir.pp}`;
  assert.ok(r0S2.form.startsWith(`${r0S2Expected} `), `modaux quickref row 0 sent 2 mismatch: ${r0S2.form}`);
  assert.deepEqual(extractMarkedVerbs(r0Sents[1]), [r0S2Expected]);

  // Row 1: Je {v:sais} nager, mais je ne {v:peux} pas aujourd'hui.
  const r1Clauses = qr.rows[1][2].split(/,\s*mais\s+/);
  assert.equal(r1Clauses.length, 2);
  const r1C1 = stripPronoun(r1Clauses[0]);
  const r1C1Person = PERSON_BY_SUBJ[r1C1.subj];
  assert.equal(r1C1Person, 0);
  assert.ok(r1C1.form.startsWith(`${savoir.f.pres[r1C1Person]} `), `modaux quickref row 1 clause 1 mismatch: ${r1C1.form}`);
  assert.deepEqual(extractMarkedVerbs(r1Clauses[0]), [savoir.f.pres[r1C1Person]]);

  const r1C2 = stripPronoun(r1Clauses[1]);
  const r1C2Person = PERSON_BY_SUBJ[r1C2.subj];
  assert.equal(r1C2Person, 0);
  assert.ok(r1C2.form.startsWith(`ne ${pouvoir.f.pres[r1C2Person]} pas `), `modaux quickref row 1 clause 2 mismatch: ${r1C2.form}`);
  assert.deepEqual(extractMarkedVerbs(r1Clauses[1]), [pouvoir.f.pres[r1C2Person]]);

  // Row 2: Ce n'est pas la peine {p:de} venir demain.
  assert.ok(
    stripMarks(qr.rows[2][2]).startsWith(`Ce n'${etre.f.pres[2]} pas `),
    `modaux quickref row 2 mismatch: ${qr.rows[2][2]}`,
  );

  // Row 3: Il {v:vient de} sortir.
  const r3 = stripPronoun(qr.rows[3][2]);
  const r3Person = PERSON_BY_SUBJ[r3.subj];
  assert.equal(r3Person, 2);
  assert.ok(r3.form.startsWith(`${venir.f.pres[r3Person]} de `), `modaux quickref row 3 mismatch: ${r3.form}`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [`${venir.f.pres[r3Person]} de`]);

  // Row 4: Je {v:suis en train de} lire.
  const r4 = stripPronoun(qr.rows[4][2]);
  const r4Person = PERSON_BY_SUBJ[r4.subj];
  assert.equal(r4Person, 0);
  assert.ok(r4.form.startsWith(`${etre.f.pres[r4Person]} en train de `), `modaux quickref row 4 mismatch: ${r4.form}`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [`${etre.f.pres[r4Person]} en train de`]);

  // Row 5: J'{v:ai failli} tomber.
  const r5 = stripPronoun(qr.rows[5][2]);
  const r5Person = PERSON_BY_SUBJ[r5.subj];
  assert.equal(r5Person, 0);
  const r5Expected = `${avoir.f.pres[r5Person]} ${faillir.pp}`;
  assert.ok(r5.form.startsWith(`${r5Expected} `), `modaux quickref row 5 mismatch: ${r5.form}`);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][2]), [r5Expected]);
});

// ---------------- Batch 3 (tense-b2) ----------------

const BATCH_B2 = [
  "cond-passe",
  "futur-anterieur",
  "subj-indicatif",
  "subj-passe",
  "participe-present",
  "infinitif",
  "passe-simple",
] as const;

interface LexMorph {
  g: Set<string>;
  n: Set<string>;
  lemmas: Set<string>;
}

interface LexiqueIndex {
  pas: Map<string, Set<string>>;
  verForms: Map<string, Set<string>>;
  ppre: Map<string, Set<string>>;
  ppas: Map<string, Set<string>>;
  verInf: Set<string>;
  adjs: Set<string>;
  noms: Map<string, LexMorph>;
  adjMeta: Map<string, LexMorph>;
  pros: Map<string, Map<string, LexMorph>>;
  adjSub: Map<string, Map<string, LexMorph>>;
}

const normLex = (s: string) => s.toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae");

const LEXIQUE: LexiqueIndex = (() => {
  const text = gunzipSync(readFileSync(resolve(ROOT, "references/lexique/Lexique383.tsv.gz"))).toString("latin1");
  const lines = text.split(/\r?\n/);
  const pas = new Map<string, Set<string>>();
  const verForms = new Map<string, Set<string>>();
  const ppre = new Map<string, Set<string>>();
  const ppas = new Map<string, Set<string>>();
  const verInf = new Set<string>();
  const adjs = new Set<string>();
  const noms = new Map<string, LexMorph>();
  const adjMeta = new Map<string, LexMorph>();
  const pros = new Map<string, Map<string, LexMorph>>();
  const adjSub = new Map<string, Map<string, LexMorph>>();
  const addMorph = (map: Map<string, LexMorph>, key: string, genre: string, nombre: string, lemme: string) => {
    let entry = map.get(key);
    if (!entry) {
      entry = { g: new Set(), n: new Set(), lemmas: new Set() };
      map.set(key, entry);
    }
    entry.g.add(genre);
    entry.n.add(nombre);
    entry.lemmas.add(lemme);
  };
  const addNestedMorph = (outer: Map<string, Map<string, LexMorph>>, cg: string, key: string, genre: string, nombre: string, lemme: string) => {
    let inner = outer.get(cg);
    if (!inner) {
      inner = new Map();
      outer.set(cg, inner);
    }
    addMorph(inner, key, genre, nombre, lemme);
  };
  for (let i = 1; i < lines.length; i++) {
    const row = lines[i].split("\t");
    if (row.length < 11) continue;
    const ortho = row[0];
    const lemme = row[2];
    const cg = row[3];
    const genre = row[4];
    const nombre = row[5];
    const iv = row[10].replace(/^"|"$/g, "");
    if (cg === "NOM") addMorph(noms, ortho, genre, nombre, lemme);
    if (cg === "ADJ") {
      adjs.add(ortho);
      addMorph(adjMeta, ortho, genre, nombre, lemme);
    }
    if (cg.startsWith("PRO:")) addNestedMorph(pros, cg, ortho, genre, nombre, lemme);
    if (cg.startsWith("ADJ:")) addNestedMorph(adjSub, cg, ortho, genre, nombre, lemme);
    if (cg !== "VER" && cg !== "AUX") continue;
    if (iv.split(";").includes("inf")) verInf.add(ortho);
    for (const tag of iv.split(";")) {
      if (tag.startsWith("ind:pas:")) {
        const key = `${lemme}|${tag}`;
        let set = pas.get(key);
        if (!set) {
          set = new Set();
          pas.set(key, set);
        }
        set.add(ortho);
      } else if (tag.startsWith("ind:pre:") || tag.startsWith("imp:pre:")) {
        const key = `${lemme}|${tag}`;
        let set = verForms.get(key);
        if (!set) {
          set = new Set();
          verForms.set(key, set);
        }
        set.add(ortho);
      } else if (tag === "par:pre") {
        let set = ppre.get(lemme);
        if (!set) {
          set = new Set();
          ppre.set(lemme, set);
        }
        set.add(ortho);
      } else if (tag === "par:pas") {
        let set = ppas.get(lemme);
        if (!set) {
          set = new Set();
          ppas.set(lemme, set);
        }
        set.add(ortho);
      }
    }
  }
  return { pas, verForms, ppre, ppas, verInf, adjs, noms, adjMeta, pros, adjSub };
})();

const PS_PERSON_SLOTS = ["ind:pas:1s", "ind:pas:2s", "ind:pas:3s", "ind:pas:1p", "ind:pas:2p", "ind:pas:3p"] as const;

/** Deterministic Bescherelle 6-person passé simple generator (null for missing impersonal persons). */
function bescherellePasseSimple(inf: string): readonly (string | null)[] {
  const mkA = (stem: string, eStem = stem): readonly string[] => [
    `${stem}ai`,
    `${stem}as`,
    `${stem}a`,
    `${stem}âmes`,
    `${stem}âtes`,
    `${eStem}èrent`,
  ];
  const mkI = (stem: string): readonly string[] => [`${stem}is`, `${stem}is`, `${stem}it`, `${stem}îmes`, `${stem}îtes`, `${stem}irent`];
  const mkU = (stem: string): readonly string[] => [`${stem}us`, `${stem}us`, `${stem}ut`, `${stem}ûmes`, `${stem}ûtes`, `${stem}urent`];
  const mkIn = (stem: string): readonly string[] => [`${stem}ins`, `${stem}ins`, `${stem}int`, `${stem}înmes`, `${stem}întes`, `${stem}inrent`];
  const imp3 = (form: string): readonly (string | null)[] => [null, null, form, null, null, null];

  switch (inf) {
    case "être":
      return mkU("f");
    case "avoir":
      return mkU("e");
    case "faire":
      return mkI("f");
    case "aller":
      return mkA("all");
    case "venir":
      return mkIn("v");
    case "tenir":
      return mkIn("t");
    case "voir":
      return mkI("v");
    case "prendre":
      return mkI("pr");
    case "mettre":
      return mkI("m");
    case "naître":
      return mkI("naqu");
    case "mourir":
      return mkU("mour");
    case "vouloir":
      return mkU("voul");
    case "vivre":
      return mkU("véc");
    case "lire":
      return mkU("l");
    case "falloir":
      return imp3("fallut");
    case "pleuvoir":
      return imp3("plut");
    case "peindre":
      return mkI("peign");
    case "craindre":
      return mkI("craign");
    case "conduire":
      return mkI("conduis");
    case "ouvrir":
      return mkI("ouvr");
    case "offrir":
      return mkI("offr");
    case "écrire":
      return mkI("écriv");
    case "choisir":
      return mkI("chois");
    case "sortir":
      return mkI("sort");
    case "rendre":
      return mkI("rend");
    case "répondre":
      return mkI("répond");
    case "perdre":
      return mkI("perd");
    default:
      if (inf.endsWith("cer")) return mkA(`${inf.slice(0, -3)}ç`, inf.slice(0, -2));
      if (inf.endsWith("ger")) return mkA(`${inf.slice(0, -2)}e`, inf.slice(0, -2));
      if (inf.endsWith("er")) return mkA(inf.slice(0, -2));
      throw new Error(`bescherellePasseSimple: unsupported verb « ${inf} »`);
  }
}

/** Audited Lexique383 ind:pas gaps/homograph misses (every form still checked against Bescherelle). */
const LEXIQUE_PASSE_SIMPLE_GAPS = new Set([
  "parler|ind:pas:2p", // parlâtes omitted in Lexique383
  "choisir|ind:pas:2s", // choisis 2s omitted in Lexique383
  "choisir|ind:pas:2p", // choisîtes omitted in Lexique383
  "vouloir|ind:pas:2s", // voulus 2s omitted in Lexique383
  "vouloir|ind:pas:2p", // voulûtes omitted in Lexique383
  "venir|ind:pas:1p", // vînmes omitted in Lexique383
  "venir|ind:pas:2p", // vîntes omitted in Lexique383
  "voir|ind:pas:3p", // virent only tagged under virer in Lexique383
  "pleuvoir|ind:pas:3s", // plut only tagged under plaire in Lexique383
  "peindre|ind:pas:3p", // peignirent omitted in Lexique383
]);

/** Audited Lexique383 ADJ gaps: masc. sg. communicant is tagged NOM only; finals (plural of final) is omitted in Lexique383. */
const LEXIQUE_ADJ_GAPS = new Set(["communicant", "finals"]);

function assertPasseSimpleCell(inf: string, person: number, actual: string, context: string): void {
  const expected = bescherellePasseSimple(inf)[person];
  assert.ok(expected, `${context}: ${inf}[${person}] has no Bescherelle passé simple form`);
  assert.equal(actual, expected, `${context}: ${inf}[${person}] Bescherelle mismatch`);
  const key = `${inf}|${PS_PERSON_SLOTS[person]}`;
  const lexForms = LEXIQUE.pas.get(key);
  if (LEXIQUE_PASSE_SIMPLE_GAPS.has(key)) {
    assert.ok(!lexForms?.has(actual), `${context}: remove stale whitelist entry ${key}`);
  } else {
    assert.ok(lexForms?.has(actual), `${context}: ${key} = « ${actual} » not attested in Lexique383`);
  }
}

for (const id of BATCH_B2) {
  test(`tense-b2 (${id}): tiered structure, B2 level, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.equal(p.format, "tiered");
    assert.equal(p.level, "B2");
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // all 3 tiers non-empty, no ①-⑧ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from b2.json drillPatches
    const patches = enrichB2[id]?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("tense-b2 tables vs conj.json: cond-passe auxiliaries, agreement, non-si conditions, and quickref", () => {
  const p = pointOf("cond-passe");
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");

  // 1. 6-person conditional auxiliaries table
  const auxTbl = p.tables!.find((t) => t.title === "avoir 与 être 的条件式现在时助动词")!;
  assert.ok(auxTbl);
  assert.equal(auxTbl.headers.length, 3);
  assert.equal(auxTbl.rows.length, 6);
  auxTbl.rows.forEach((row, person) => {
    assert.equal(row.length, 3);
    const av = stripPronoun(row[1]);
    const et = stripPronoun(row[2]);
    assert.equal(PERSON_BY_SUBJ[av.subj], person, `cond-passe avoir row ${person} subject mismatch`);
    assert.equal(PERSON_BY_SUBJ[et.subj], person, `cond-passe être row ${person} subject mismatch`);
    assert.equal(av.form, avoir.f.cond[person], `cond-passe avoir cond[${person}] mismatch`);
    assert.equal(et.form, etre.f.cond[person], `cond-passe être cond[${person}] mismatch`);
  });

  // 2. Auxiliary & agreement table (4 rows)
  const agrTbl = p.tables!.find((t) => t.title === "条件式过去时助动词与配合举例")!;
  assert.ok(agrTbl);
  assert.equal(agrTbl.headers.length, 4);
  assert.equal(agrTbl.rows.length, 4);
  const agrSpecs: readonly { inf: string; aux: "avoir" | "être"; pronominal?: boolean }[] = [
    { inf: "parler", aux: "avoir" },
    { inf: "être", aux: "avoir" },
    { inf: "venir", aux: "être" },
    { inf: "lever", aux: "être", pronominal: true },
  ];
  agrTbl.rows.forEach((row, i) => {
    const spec = agrSpecs[i];
    const v = conjByInf(spec.inf);
    const parsed = parseMarkedCompound(row[3]);
    assert.deepEqual(extractMarkedVerbs(row[3]), [parsed.compound]);
    if (spec.aux === "avoir") {
      assert.equal(parsed.compound, `${avoir.f.cond[parsed.person]} ${v.pp}`, `cond-passe agr row ${i} mismatch`);
    } else {
      const auxForm = etre.f.cond[parsed.person];
      const prefix = spec.pronominal ? reflPrefix(parsed.person, auxForm) : "";
      const allowed = SUBJ_AGREEMENTS[parsed.subj].map(([fem, plur]) => `${prefix}${auxForm} ${agree(v.pp, fem, plur)}`);
      assert.ok(allowed.includes(parsed.compound), `cond-passe agr row ${i} got « ${parsed.compound} », expected one of [${allowed.join(", ")}]`);
    }
  });

  // 3. Non-si conditions table (5 rows)
  const nonSiTbl = p.tables!.find((t) => t.title === "si 以外常见条件结构的语式与搭配")!;
  assert.ok(nonSiTbl);
  assert.equal(nonSiTbl.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(nonSiTbl.rows[0][2]), [avoir.f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(nonSiTbl.rows[1][2]), [conjByInf("venir").f.subj[1]]);
  assert.deepEqual(extractMarkedVerbs(nonSiTbl.rows[2][2]), [conjByInf("pleuvoir").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(nonSiTbl.rows[3][2]), [avoir.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(nonSiTbl.rows[4][2]), [avoir.f.cond[0], conjByInf("réussir").pp]);

  // 4. Quickref table (6 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "条件式过去时速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [`${etre.f.imp[1]} ${conjByInf("venir").pp}`, `${avoir.f.cond[1]} ${conjByInf("voir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [`${avoir.f.cond[0]} ${conjByInf("vouloir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [`${avoir.f.cond[4]} ${conjByInf("pouvoir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [`${avoir.f.cond[2]} ${conjByInf("avouer").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [avoir.f.cond[1]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][2]), [`${avoir.f.cond[2]} ${conjByInf("terminer").pp}`]);
});

test("tense-b2 tables vs conj.json: futur-anterieur auxiliaries, timeline, and quickref", () => {
  const p = pointOf("futur-anterieur");
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");

  // 1. 6-person future auxiliaries table
  const auxTbl = p.tables!.find((t) => t.title === "avoir 与 être 的简单将来时助动词")!;
  assert.ok(auxTbl);
  assert.equal(auxTbl.headers.length, 3);
  assert.equal(auxTbl.rows.length, 6);
  auxTbl.rows.forEach((row, person) => {
    assert.equal(row.length, 3);
    const av = stripPronoun(row[1]);
    const et = stripPronoun(row[2]);
    assert.equal(PERSON_BY_SUBJ[av.subj], person, `futur-anterieur avoir row ${person} subject mismatch`);
    assert.equal(PERSON_BY_SUBJ[et.subj], person, `futur-anterieur être row ${person} subject mismatch`);
    assert.equal(av.form, avoir.f.fut[person], `futur-anterieur avoir fut[${person}] mismatch`);
    assert.equal(et.form, etre.f.fut[person], `futur-anterieur être fut[${person}] mismatch`);
  });

  // 2. Timeline comparison table (4 rows)
  const tlTbl = p.tables!.find((t) => t.title === "将来时间轴：简单将来时与先将来时对照")!;
  assert.ok(tlTbl);
  assert.equal(tlTbl.rows.length, 4);
  assert.deepEqual(extractMarkedVerbs(tlTbl.rows[0][3]), [conjByInf("partir").f.fut[3]]);
  assert.deepEqual(extractMarkedVerbs(tlTbl.rows[1][3]), [`${avoir.f.fut[0]} ${conjByInf("déjeuner").pp}`, conjByInf("partir").f.fut[3]]);
  assert.deepEqual(extractMarkedVerbs(tlTbl.rows[2][3]), [`${avoir.f.fut[0]} ${conjByInf("terminer").pp}`]);
  assert.deepEqual(extractMarkedVerbs(tlTbl.rows[3][3]), [`${avoir.f.fut[2]} ${conjByInf("rater").pp}`]);

  // 3. Quickref table (5 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "先将来时速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [`${avoir.f.fut[0]} ${conjByInf("terminer").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [
    `${etre.f.fut[2]} ${agree(conjByInf("partir").pp, true, false)}`,
    `${reflPrefix(5, etre.f.fut[5])}${etre.f.fut[5]} ${agree(conjByInf("lever").pp, false, true)}`,
  ]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [`${etre.f.fut[2]} ${conjByInf("arriver").pp}`, conjByInf("partir").f.fut[3]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [`${avoir.f.fut[0]} ${conjByInf("terminer").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [`${avoir.f.fut[2]} ${conjByInf("rater").pp}`]);
});

test("tense-b2 tables vs conj.json: subj-indicatif quickref and dual-meaning table", () => {
  const p = pointOf("subj-indicatif");
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");

  // 1. Quickref table (6 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "虚拟式 vs 直陈式速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][1]), [avoir.f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [avoir.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][1]), [conjByInf("venir").f.fut[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [conjByInf("venir").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][1]), [conjByInf("pleuvoir").f.fut[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [conjByInf("pleuvoir").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][1]), [`${etre.f.pres[2]} ${conjByInf("partir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [conjByInf("partir").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][1]), [etre.f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [etre.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][1]), ["partir", conjByInf("partir").f.fut[0]]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][2]), ["partir"]);

  // 2. Dual-meaning table (5 rows)
  const dualTbl = p.tables!.find((t) => t.title === "同一个词，两种语式，两种意思")!;
  assert.ok(dualTbl);
  assert.equal(dualTbl.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[0][1]), [conjByInf("venir").f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[0][2]), [conjByInf("venir").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[1][1]), [`${etre.f.pres[2]} ${conjByInf("partir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[1][2]), [etre.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[2][1]), [`${avoir.f.pres[0]} ${avoir.pp}`]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[2][2]), [avoir.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[3][1]), [conjByInf("venir").f.fut[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[3][2]), [conjByInf("venir").f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[4][1]), [conjByInf("pleuvoir").f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(dualTbl.rows[4][2]), [conjByInf("faire").f.subj[2]]);
});

test("tense-b2 tables vs conj.json: subj-passe auxiliaries, anteriority, and quickref", () => {
  const p = pointOf("subj-passe");
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");

  // 1. 6-person subjunctive auxiliaries table
  const auxTbl = p.tables!.find((t) => t.title === "avoir 与 être 的虚拟式现在时助动词")!;
  assert.ok(auxTbl);
  assert.equal(auxTbl.headers.length, 3);
  assert.equal(auxTbl.rows.length, 6);
  auxTbl.rows.forEach((row, person) => {
    assert.equal(row.length, 3);
    const av = stripSubjPronoun(row[1]);
    const et = stripSubjPronoun(row[2]);
    assert.equal(av.person, person, `subj-passe avoir row ${person} person mismatch`);
    assert.equal(et.person, person, `subj-passe être row ${person} person mismatch`);
    assert.equal(av.form, avoir.f.subj[person], `subj-passe avoir subj[${person}] mismatch`);
    assert.equal(et.form, etre.f.subj[person], `subj-passe être subj[${person}] mismatch`);
  });

  // 2. Anteriority table (5 rows)
  const antTbl = p.tables!.find((t) => t.title === "虚拟式现在时还是过去时")!;
  assert.ok(antTbl);
  assert.equal(antTbl.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(antTbl.rows[0][3]), [conjByInf("venir").f.subj[1]]);
  assert.deepEqual(extractMarkedVerbs(antTbl.rows[1][3]), [`${etre.f.subj[1]} ${conjByInf("venir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(antTbl.rows[2][3]), [conjByInf("venir").f.subj[1]]);
  assert.deepEqual(extractMarkedVerbs(antTbl.rows[3][3]), [`${etre.f.subj[1]} ${conjByInf("venir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(antTbl.rows[4][3]), [`${avoir.f.subj[1]} ${conjByInf("terminer").pp}`]);

  // 3. Quickref table (5 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "虚拟式过去时速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [`${avoir.f.subj[0]} ${conjByInf("terminer").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [
    `${etre.f.subj[2]} ${agree(conjByInf("partir").pp, true, false)}`,
    `${reflPrefix(5, etre.f.subj[5])}${etre.f.subj[5]} ${agree(conjByInf("lever").pp, false, true)}`,
  ]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [`${etre.f.subj[1]} ${conjByInf("venir").pp}`]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [`${avoir.f.subj[2]} ${etre.pp}`]);
  assert.ok(stripMarks(qr.rows[3][2]).includes(agree(conjByInf("annuler").pp, true, false)));
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [avoir.f.subj[2], avoir.f.subj[5]]);
  const qrHomophoneClean = stripMarks(qr.rows[4][2]);
  assert.ok(qrHomophoneClean.includes(`${avoir.f.subj[2]} ${avoir.pp}`));
  assert.ok(qrHomophoneClean.includes(`${avoir.f.subj[5]} ${conjByInf("comprendre").pp}`));
});

test("tense-b2 tables vs conj.json & Lexique383: participe-present quickref and 12 spelling pairs", () => {
  const p = pointOf("participe-present");
  const ppresOf = (inf: string) => {
    const form = participePresentForm(conjByInf(inf));
    assert.ok(form, `missing participePresentForm for ${inf}`);
    return form;
  };

  // 1. Quickref table (5 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "现在分词、形容词性分词与复合分词速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][1]), ["ant", ppresOf("être"), ppresOf("avoir"), ppresOf("savoir")]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [ppresOf("choisir"), ppresOf("savoir")]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [ppresOf("parler")]);
  const qrAdjs = [...qr.rows[2][2].matchAll(/\p{L}*\{a:[^{}]+\}\p{L}*/gu)].map((m) => stripMarks(m[0]));
  assert.deepEqual(qrAdjs, ["fatigant", "amusantes"]);
  for (const adj of qrAdjs) {
    assert.ok(LEXIQUE.adjs.has(adj), `Lexique383 ADJ missing quickref adj « ${adj} »`);
  }
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][1]), [ppresOf("avoir"), ppresOf("être"), ppresOf("être")]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]).map((s) => s.toLowerCase()), [
    `${ppresOf("avoir")} ${conjByInf("terminer").pp}`,
    ppresOf("être"),
  ]);
  assert.ok(stripMarks(qr.rows[3][2]).includes(agree(conjByInf("arriver").pp, true, false)));
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [ppresOf("sortir"), ppresOf("sortir")]);

  // 2. 12-row spelling-difference table (participe présent vs adjectif verbal)
  const spellTbl = p.tables!.find((t) => t.title === "现在分词与形容词性分词拼写不同的高频词")!;
  assert.ok(spellTbl);
  assert.equal(spellTbl.headers.length, 4);
  assert.equal(spellTbl.rows.length, 12);
  for (const row of spellTbl.rows) {
    assert.equal(row.length, 4);
    const inf = stripMarks(row[0]).trim();
    const ppresCell = stripMarks(row[1]).trim();
    const adjCell = stripMarks(row[2]).trim();
    const adjUse = [...row[3].matchAll(/\{a:([^{}]+)\}/g)].map((m) => m[1].trim());
    assert.equal(adjUse.length, 1, `ppres-spell-pairs col 3 must highlight exactly 1 adjective in « ${row[3]} »`);

    // Verify participe présent against Lexique383 par:pre (and conj.json when verb exists in conj.json)
    assert.ok(LEXIQUE.ppre.get(inf)?.has(ppresCell), `Lexique383 par:pre mismatch for ${inf}: got « ${ppresCell} »`);
    const conjHits = Object.values(conj).filter((v) => v.i === inf && !v.p);
    if (conjHits.length === 1) {
      assert.equal(ppresCell, participePresentForm(conjHits[0]), `conj.json participePresentForm mismatch for ${inf}`);
    }

    // Verify bare adjective & inflected example against Lexique383 ADJ
    if (LEXIQUE_ADJ_GAPS.has(adjCell)) {
      assert.ok(!LEXIQUE.adjs.has(adjCell), `remove stale LEXIQUE_ADJ_GAPS entry « ${adjCell} »`);
    } else {
      assert.ok(LEXIQUE.adjs.has(adjCell), `Lexique383 ADJ missing « ${adjCell} » (${inf})`);
    }
    assert.ok(LEXIQUE.adjs.has(adjUse[0]), `Lexique383 ADJ missing inflected « ${adjUse[0]} » (${inf})`);
    assert.notEqual(ppresCell, adjCell, `ppres-spell-pairs row ${inf}: participe présent and adjectif verbal must differ`);
  }
});

test("tense-b2 tables vs conj.json: infinitif quickref and conjunction-pairs table", () => {
  const p = pointOf("infinitif");
  const etre = conjByInf("être");

  // 1. Quickref table (6 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "不定式 vs 从句与不定式过去时速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  assert.deepEqual(extractMarkedVerbs(qr.rows[0][2]), [conjByInf("partir").i]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[1][2]), [etre.i]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[2][2]), [conjByInf("dire").i]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[3][2]), [etre.i, etre.i]);
  assert.ok(stripMarks(qr.rows[3][2]).includes(agree(conjByInf("venir").pp, false, true)));
  assert.ok(stripMarks(qr.rows[3][2]).includes(agree(conjByInf("rentrer").pp, true, false)));
  assert.deepEqual(extractMarkedVerbs(qr.rows[4][2]), [conjByInf("sortir").i, conjByInf("voir").i]);
  assert.deepEqual(extractMarkedVerbs(qr.rows[5][2]), [conjByInf("rire").i, conjByInf("acheter").i]);

  // 2. Conjunction pairs table (7 rows)
  const conjTbl = p.tables!.find((t) => t.title === "连词与对应的不定式结构")!;
  assert.ok(conjTbl);
  assert.equal(conjTbl.rows.length, 7);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[0][2]), [conjByInf("répondre").i]);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[1][2]), [conjByInf("partir").i]);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[2][2]), [conjByInf("dire").i]);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[3][2]), [conjByInf("travailler").i]);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[4][2]), [`se ${conjByInf("tromper").i}`]);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[5][2]), [etre.i, conjByInf("venir").f.fut[2]]);
  assert.deepEqual(extractMarkedVerbs(conjTbl.rows[6][2]), [etre.f.subj[2], conjByInf("continuer").f.pres[2]]);
});

test("tense-b2 tables vs Bescherelle, Lexique383 & conj.json: passe-simple all 4 tables cell by cell", () => {
  const p = pointOf("passe-simple");

  // 1. High-frequency irregulars table (12 rows, 3s + 3p)
  const irregTbl = p.tables!.find((t) => t.title === "高频不规则简单过去时速查表（第三人称）")!;
  assert.ok(irregTbl);
  assert.equal(irregTbl.headers.length, 4);
  assert.equal(irregTbl.rows.length, 12);
  for (const row of irregTbl.rows) {
    assert.equal(row.length, 4);
    const inf = stripMarks(row[0]).trim();
    const s3 = stripPronoun(row[1]);
    assert.equal(PERSON_BY_SUBJ[s3.subj], 2, `ps irregulars ${inf} col 1 subject mismatch`);
    assertPasseSimpleCell(inf, 2, s3.form, `ps irregulars ${inf} 3s`);

    const raw3p = stripMarks(row[2]).trim();
    if (raw3p === "—") {
      assert.equal(bescherellePasseSimple(inf)[5], null, `ps irregulars ${inf}: « — » only allowed for impersonal verbs`);
    } else {
      const p3 = stripPronoun(row[2]);
      assert.equal(PERSON_BY_SUBJ[p3.subj], 5, `ps irregulars ${inf} col 2 subject mismatch`);
      assertPasseSimpleCell(inf, 5, p3.form, `ps irregulars ${inf} 3p`);
    }
  }

  // 2. Stem-different-from-pp table (12 rows: pp vs conj.json + 3s & 3p vs Bescherelle & Lexique383)
  const diffTbl = p.tables!.find((t) => t.title === "与过去分词词干不同的常见简单过去时")!;
  assert.ok(diffTbl);
  assert.equal(diffTbl.headers.length, 4);
  assert.equal(diffTbl.rows.length, 12);
  for (const row of diffTbl.rows) {
    assert.equal(row.length, 4);
    const inf = stripMarks(row[0]).trim();
    const ppCell = stripMarks(row[1]).trim();
    assert.equal(ppCell, conjByInf(inf).pp, `ps stem-diff-pp ${inf} pp mismatch vs conj.json`);
    const s3 = stripPronoun(row[2]);
    const p3 = stripPronoun(row[3]);
    assert.equal(PERSON_BY_SUBJ[s3.subj], 2, `ps stem-diff-pp ${inf} col 2 subject mismatch`);
    assert.equal(PERSON_BY_SUBJ[p3.subj], 5, `ps stem-diff-pp ${inf} col 3 subject mismatch`);
    assertPasseSimpleCell(inf, 2, s3.form, `ps stem-diff-pp ${inf} 3s`);
    assertPasseSimpleCell(inf, 5, p3.form, `ps stem-diff-pp ${inf} 3p`);
  }

  // 3. Full 6-person table across all 4 ending classes (6 rows × 4 verbs)
  const fullTbl = p.tables!.find((t) => t.title === "简单过去时四大词尾六人称全表")!;
  assert.ok(fullTbl);
  assert.equal(fullTbl.headers.length, 5);
  assert.equal(fullTbl.rows.length, 6);
  const fullVerbs = fullTbl.headers.slice(1).map((h) => stripMarks(h).replace(/\s*\([^)]*\)/g, "").trim());
  assert.deepEqual(fullVerbs, ["parler", "choisir", "vouloir", "venir"]);
  fullTbl.rows.forEach((row, person) => {
    assert.equal(row.length, 5);
    fullVerbs.forEach((inf, idx) => {
      assertPasseSimpleCell(inf, person, stripMarks(row[idx + 1]).trim(), `ps 6-person ${inf}[${person}]`);
    });
  });

  // 4. Quickref table (6 rows)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "简单过去时阅读速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  const qrSpecs: readonly (readonly [string, number])[][] = [
    [
      ["parler", 2],
      ["parler", 5],
      ["aller", 2],
    ],
    [
      ["choisir", 2],
      ["sortir", 2],
      ["répondre", 5],
    ],
    [
      ["vouloir", 2],
      ["vivre", 5],
      ["lire", 2],
      ["falloir", 2],
    ],
    [
      ["venir", 2],
      ["venir", 5],
      ["tenir", 2],
    ],
    [
      ["être", 2],
      ["avoir", 2],
      ["faire", 2],
      ["voir", 2],
      ["prendre", 2],
      ["naître", 2],
    ],
  ];
  qrSpecs.forEach((specs, rowIdx) => {
    const items = stripMarks(qr.rows[rowIdx][2]).split("、").map((s) => s.trim());
    assert.equal(items.length, specs.length, `ps quickref row ${rowIdx} item count mismatch`);
    items.forEach((item, j) => {
      const { subj, form } = stripPronoun(item);
      const [inf, person] = specs[j];
      assert.equal(PERSON_BY_SUBJ[subj], person, `ps quickref row ${rowIdx} item ${j} person mismatch`);
      assertPasseSimpleCell(inf, person, form, `ps quickref row ${rowIdx} ${inf}[${person}]`);
    });
  });

  // Quickref row 5: passé antérieur examples (il eut terminé, elle fut partie)
  const paItems = stripMarks(qr.rows[5][2]).split("、").map((s) => s.trim());
  assert.equal(paItems.length, 2);
  const pa0 = stripPronoun(paItems[0]);
  assert.equal(pa0.form, `${bescherellePasseSimple("avoir")[2]} ${conjByInf("terminer").pp}`);
  const pa1 = stripPronoun(paItems[1]);
  assert.equal(pa1.form, `${bescherellePasseSimple("être")[2]} ${agree(conjByInf("partir").pp, true, false)}`);
});

// ---------------- Batch 4 (determiner) ----------------

const BATCH_4 = [
  "art-gender",
  "contraction",
  "adj-agree",
  "partitif",
  "pluriel",
  "adj-place",
  "accord-pp",
  "proportion",
  "articles-nuances",
] as const;

const BATCH_4_LEVELS: Record<(typeof BATCH_4)[number], "A1" | "B1" | "B2"> = {
  "art-gender": "A1",
  contraction: "A1",
  "adj-agree": "A1",
  partitif: "A1",
  pluriel: "A1",
  "adj-place": "B1",
  "accord-pp": "B2",
  proportion: "B2",
  "articles-nuances": "B2",
};

const asciiSlug = (w: string) =>
  w
    .toLowerCase()
    .replace(/œ/g, "oe")
    .replace(/æ/g, "ae")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-|-$/g, "");

function assertNom(word: string, expectedGender: "m" | "f" | "mf" | undefined, expectedNumber: "s" | "p" | undefined, ctx: string): void {
  const key = normLex(word);
  const entry = LEXIQUE.noms.get(key);
  assert.ok(entry, `${ctx}: noun « ${word} » not found in Lexique383 NOM`);
  if (expectedGender === "mf") {
    assert.ok(
      entry.g.has("") || (entry.g.has("m") && entry.g.has("f")),
      `${ctx}: noun « ${word} » expected dual gender in Lexique383, got [${[...entry.g].join(",")}]`,
    );
  } else if (expectedGender) {
    assert.ok(
      entry.g.has(expectedGender) || entry.g.has(""),
      `${ctx}: noun « ${word} » gender mismatch (expected ${expectedGender}, Lexique383 has [${[...entry.g].join(",")}])`,
    );
  }
  if (expectedNumber) {
    assert.ok(
      entry.n.has(expectedNumber) || entry.n.has(""),
      `${ctx}: noun « ${word} » number mismatch (expected ${expectedNumber}, Lexique383 has [${[...entry.n].join(",")}])`,
    );
  }
  if (expectedGender && expectedGender !== "mf" && expectedNumber === "s") {
    const slug = asciiSlug(word);
    // Only cross-check data/nouns.json when ASCII slug has no accent-stripping homograph collision (e.g. côté vs côte).
    if (slug === key) {
      const repoNoun = nounsEntries[slug];
      if (repoNoun && repoNoun.check === "lexique" && repoNoun.g !== "mf") {
        assert.equal(repoNoun.g, expectedGender, `${ctx}: data/nouns.json gender mismatch for « ${word} » (${slug})`);
      }
    }
  }
}

function assertAdj(word: string, expectedGender: "m" | "f" | undefined, expectedNumber: "s" | "p" | undefined, ctx: string): void {
  const key = normLex(word);
  const entry = LEXIQUE.adjMeta.get(key);
  if (LEXIQUE_ADJ_GAPS.has(key)) {
    assert.ok(!entry, `${ctx}: remove stale LEXIQUE_ADJ_GAPS entry « ${key} »`);
    return;
  }
  assert.ok(entry, `${ctx}: adjective « ${word} » not found in Lexique383 ADJ`);
  if (expectedGender) {
    assert.ok(
      entry.g.has(expectedGender) || entry.g.has(""),
      `${ctx}: adj « ${word} » gender mismatch (expected ${expectedGender}, Lexique383 has [${[...entry.g].join(",")}])`,
    );
  }
  if (expectedNumber) {
    assert.ok(
      entry.n.has(expectedNumber) || entry.n.has(""),
      `${ctx}: adj « ${word} » number mismatch (expected ${expectedNumber}, Lexique383 has [${[...entry.n].join(",")}])`,
    );
  }
}

function assertDetNoun(det: string, noun: string, ctx: string, genderHint?: "m" | "f"): void {
  const d = det.trim().toLowerCase();
  const elides = startsWithFrenchVowel(noun) && !isAspiratedH(noun);
  switch (d) {
    case "un":
      assertNom(noun, "m", "s", ctx);
      break;
    case "ce":
      assert.equal(elides, false, `${ctx}: « ce ${noun} » should use cet before vowel/mute-h`);
      assertNom(noun, "m", "s", ctx);
      break;
    case "cet":
      assert.equal(elides, true, `${ctx}: « cet ${noun} » must only appear before vowel or mute h`);
      assertNom(noun, "m", "s", ctx);
      break;
    case "une":
    case "cette":
      assertNom(noun, "f", "s", ctx);
      break;
    case "le":
    case "au":
    case "du":
      assert.equal(elides, false, `${ctx}: « ${det} ${noun} » should elide before vowel/mute-h`);
      assertNom(noun, "m", "s", ctx);
      break;
    case "la":
    case "à la":
    case "de la":
      assert.equal(elides, false, `${ctx}: « ${det} ${noun} » should elide before vowel/mute-h`);
      assertNom(noun, "f", "s", ctx);
      break;
    case "l'":
    case "à l'":
    case "de l'":
      assert.equal(elides, true, `${ctx}: « ${det}${noun} » must only elide before vowel or mute h`);
      assertNom(noun, genderHint, "s", ctx);
      break;
    case "d'":
      assert.equal(elides, true, `${ctx}: « d'${noun} » must only elide before vowel or mute h`);
      assertNom(noun, genderHint, undefined, ctx);
      break;
    case "de":
      assert.equal(elides, false, `${ctx}: « de ${noun} » should elide to d'`);
      assertNom(noun, genderHint, undefined, ctx);
      break;
    case "les":
    case "des":
    case "aux":
    case "ces":
    case "mes":
    case "tes":
    case "ses":
    case "nos":
    case "vos":
    case "leurs":
      assertNom(noun, genderHint, "p", ctx);
      break;
    case "notre":
    case "votre":
    case "leur":
      assertNom(noun, genderHint, "s", ctx);
      break;
    case "ma":
    case "ta":
    case "sa":
      assert.equal(elides, false, `${ctx}: « ${det} ${noun} » should use mon/ton/son before vowel/mute-h`);
      assertNom(noun, "f", "s", ctx);
      break;
    case "mon":
    case "ton":
    case "son":
      if (elides) assertNom(noun, genderHint, "s", ctx);
      else assertNom(noun, "m", "s", ctx);
      break;
    default:
      throw new Error(`${ctx}: unsupported determiner « ${det} » before « ${noun} »`);
  }
}

function assertPpForm(inf: string, actual: string, fem: boolean, plural: boolean, ctx: string): void {
  const conjHits = Object.values(conj).filter((v) => v.i === inf && !v.p);
  if (conjHits.length === 1) {
    assert.equal(actual, agree(conjHits[0].pp, fem, plural), `${ctx}: ${inf} pp mismatch vs conj.json`);
    return;
  }
  const lexSet = LEXIQUE.ppas.get(normLex(inf));
  assert.ok(lexSet && lexSet.size > 0, `${ctx}: verb « ${inf} » missing from both conj.json and Lexique383 par:pas`);
  assert.ok(
    [...lexSet].some((basePp) => agree(basePp, fem, plural) === normLex(actual)),
    `${ctx}: ${inf} pp « ${actual} » does not match Lexique383 par:pas [${[...lexSet].join(", ")}]`,
  );
}

for (const id of BATCH_4) {
  test(`determiner (${id}): tiered structure, exact level, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.equal(p.format, "tiered");
    assert.equal(p.category, "determiner");
    assert.equal(p.level, BATCH_4_LEVELS[id]);
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // motto <= 60 chars, decide 2..6 steps, no {} in walk.s or pairs[].a/b
    assert.ok(p.motto && p.motto.length <= 60 && stripMarks(p.motto).length <= 60, `${id}: motto length > 60`);
    assert.ok(p.decide && p.decide.length >= 2 && p.decide.length <= 6, `${id}: decide step count out of [2, 6]`);
    if (p.walk?.s) assert.doesNotMatch(p.walk.s, /[{}]/, `${id}: walk.s contains brace marks`);
    for (const pr of p.pairs ?? []) {
      assert.doesNotMatch(pr.a, /[{}]/, `${id}: pair.a contains brace marks`);
      assert.doesNotMatch(pr.b, /[{}]/, `${id}: pair.b contains brace marks`);
    }

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // all 3 tiers non-empty, no ①-⑧ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich drillPatches
    const patches = (enrichA1A2[id] ?? enrichB1[id] ?? enrichB2[id])?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("determiner tables vs Lexique383, nouns.json & H_ASPIRE: art-gender all 4 tables cell by cell", () => {
  const p = pointOf("art-gender");

  // 1. Quickref (5x5)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "冠词与阴阳性速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 5);
  assert.equal(qr.headers.length, 5);
  const checkPhrasesInCell = (cell: string, ctx: string) => {
    const clean = stripMarks(cell);
    for (const m of clean.matchAll(/\b(un|une|le|la|les|des)\s+([a-zà-ÿœæ'-]+)|\b(l')([a-zà-ÿœæ'-]+)(?:\s*\((m|f)\.\))?/gi)) {
      const det = m[1] ?? m[3];
      const noun = m[2] ?? m[4];
      const hint = m[5] as "m" | "f" | undefined;
      assertDetNoun(det, noun, `${ctx} (${det} ${noun})`, hint);
    }
  };
  for (let r = 0; r < qr.rows.length; r++) {
    for (let c = 1; c < qr.rows[r].length; c++) {
      checkPhrasesInCell(qr.rows[r][c], `art-gender quickref R${r}C${c}`);
    }
  }
  for (const w of ["héros", "hasard", "hausse", "honte"]) {
    assert.equal(isAspiratedH(w), true, `art-gender quickref R2: ${w} must be h aspiré`);
  }

  // 2. Suffix table (12x4)
  const sufTbl = p.tables!.find((t) => t.title === "词尾猜阴阳性速查")!;
  assert.ok(sufTbl);
  assert.equal(sufTbl.rows.length, 12);
  assert.equal(sufTbl.headers.length, 4);
  sufTbl.rows.forEach((row, i) => {
    const expectedMainGender = row[1] === "阴性" ? "f" : "m";
    const exClean = stripMarks(row[2]);
    let exCount = 0;
    for (const m of exClean.matchAll(/\b(un|une|le|la)\s+([a-zà-ÿœæ'-]+)|\b(l')([a-zà-ÿœæ'-]+)/gi)) {
      const det = m[1] ?? m[3];
      const noun = m[2] ?? m[4];
      assertDetNoun(det, noun, `art-gender suffix R${i} ex`, expectedMainGender);
      exCount++;
    }
    assert.ok(exCount >= 2, `art-gender suffix R${i}: expected >= 2 examples`);
    // Exceptions column
    const excClean = stripMarks(row[3]);
    if (excClean !== "—" && !excClean.includes("un / une")) {
      for (const m of excClean.matchAll(/\b(un|une|le|la)\s+([a-zà-ÿœæ'-]+)|\b(l')([a-zà-ÿœæ'-]+)(?:\s*\((m|f)\.\))?/gi)) {
        const det = m[1] ?? m[3];
        const noun = m[2] ?? m[4];
        const hint = (m[5] as "m" | "f" | undefined) ?? (expectedMainGender === "m" ? "f" : "m");
        assertDetNoun(det, noun, `art-gender suffix R${i} exc`, hint);
      }
    }
  });

  // 3. h muet vs h aspiré table (4x3)
  const hTbl = p.tables!.find((t) => t.title === "哑音 h 与嘘音 h")!;
  assert.ok(hTbl);
  assert.equal(hTbl.rows.length, 4);
  checkPhrasesInCell(hTbl.rows[0][1], "h-table R0 muet");
  checkPhrasesInCell(hTbl.rows[0][2], "h-table R0 aspire");
  // R1: plural liaison vs non-liaison (strip IPA brackets before phrase matching)
  const hR1Muet = /\b(les)\s+(h[a-zà-ÿœæ]+)/i.exec(stripMarks(hTbl.rows[1][1]).replace(/\[[^\]]*\]/g, ""));
  assert.ok(hR1Muet, `h-table R1 muet parse failed: ${hTbl.rows[1][1]}`);
  assertDetNoun(hR1Muet[1], hR1Muet[2], "h-table R1 muet");
  assert.equal(isAspiratedH(hR1Muet[2]), false);
  assert.equal(startsWithFrenchVowel(hR1Muet[2]), true);
  const hR1Asp = /\b(les)\s+(h[a-zà-ÿœæ]+)/i.exec(stripMarks(hTbl.rows[1][2]).replace(/\[[^\]]*\]/g, ""));
  assert.ok(hR1Asp, `h-table R1 aspire parse failed: ${hTbl.rows[1][2]}`);
  assertDetNoun(hR1Asp[1], hR1Asp[2], "h-table R1 aspire");
  assert.equal(isAspiratedH(hR1Asp[2]), true);
  assert.equal(startsWithFrenchVowel(hR1Asp[2]), false);
  // R2: de / ne / que elision vs non-elision
  const hR2Muet = stripMarks(hTbl.rows[2][1]);
  const hR2MuetD = /\b(d')(h[a-zà-ÿœæ]+)/i.exec(hR2Muet);
  assert.ok(hR2MuetD, `h-table R2 muet d' parse failed: ${hR2Muet}`);
  assertDetNoun(hR2MuetD[1], hR2MuetD[2], "h-table R2 muet d'");
  assert.equal(isAspiratedH(hR2MuetD[2]), false);
  const hR2MuetQ = /qu'il\s+(h[a-zà-ÿœæ]+)/i.exec(hR2Muet);
  assert.ok(hR2MuetQ, `h-table R2 muet qu'il parse failed: ${hR2Muet}`);
  assert.equal(hR2MuetQ[1], conjByInf("habiter").f.pres[2]);
  assert.equal(isAspiratedH(hR2MuetQ[1]), false);
  assert.equal(startsWithFrenchVowel(hR2MuetQ[1]), true);
  const hR2Asp = stripMarks(hTbl.rows[2][2]);
  const hR2AspHaut = /\bde\s+(h[a-zà-ÿœæ]+)\s+en\s+bas/i.exec(hR2Asp);
  assert.ok(hR2AspHaut, `h-table R2 aspire de haut parse failed: ${hR2Asp}`);
  assert.equal(isAspiratedH(hR2AspHaut[1]), true);
  assert.equal(startsWithFrenchVowel(hR2AspHaut[1]), false);
  assertAdj(hR2AspHaut[1], "m", "s", "h-table R2 aspire haut");
  const hR2AspHonte = /\b(un)\s+([a-zà-ÿœæ]+)\s+(de)\s+(h[a-zà-ÿœæ]+)/i.exec(hR2Asp);
  assert.ok(hR2AspHonte, `h-table R2 aspire de honte parse failed: ${hR2Asp}`);
  assertDetNoun(hR2AspHonte[1], hR2AspHonte[2], "h-table R2 aspire cri");
  assertDetNoun(hR2AspHonte[3], hR2AspHonte[4], "h-table R2 aspire honte");
  assert.equal(isAspiratedH(hR2AspHonte[4]), true);
  const muetWords = hTbl.rows[3][1].split("、").map((s) => s.trim());
  assert.equal(muetWords.length, 8);
  for (const w of muetWords) {
    assert.equal(isAspiratedH(w), false, `h muet word « ${w} » must not be aspirated`);
    assert.equal(startsWithFrenchVowel(w), true, `h muet word « ${w} » must allow elision`);
  }
  const aspWords = hTbl.rows[3][2].split("、").map((s) => s.trim());
  assert.equal(aspWords.length, 9);
  for (const w of aspWords) {
    assert.equal(isAspiratedH(w), true, `h aspiré word « ${w} » must be in H_ASPIRE`);
    assert.equal(startsWithFrenchVowel(w), false, `h aspiré word « ${w} » must block elision`);
  }

  // 4. Homonym gender table (7x4)
  const homTbl = p.tables!.find((t) => t.title === "同形异义：阴阳一换，意思全变")!;
  assert.ok(homTbl);
  assert.equal(homTbl.rows.length, 7);
  for (const row of homTbl.rows) {
    const mMatch = /^(un|le)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(row[0]).trim());
    const fMatch = /^(une|la)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(row[2]).trim());
    assert.ok(mMatch && fMatch, `homonym row parse failed: ${row[0]} / ${row[2]}`);
    assert.equal(mMatch[2], fMatch[2], `homonym pair noun mismatch: ${mMatch[2]} vs ${fMatch[2]}`);
    assertNom(mMatch[2], "mf", "s", `art-gender homonym ${mMatch[2]}`);
  }
});

test("determiner tables vs Lexique383 & conj.json: contraction all 3 tables cell by cell", () => {
  const p = pointOf("contraction");

  // 1. Quickref 2x5 contraction matrix
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "介词 à / de 与定冠词缩合速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 2);
  assert.deepEqual(qr.headers, ["介词", "+ le", "+ la", "+ l'", "+ les"]);
  const expectedMatrix = [
    ["à", "au", "à la", "à l'", "aux"],
    ["de", "du", "de la", "de l'", "des"],
  ];
  qr.rows.forEach((row, r) => {
    assert.equal(stripMarks(row[0]).trim(), expectedMatrix[r][0]);
    for (let c = 1; c < 5; c++) {
      const m = /^([^（]+)（([^）]+)）$/.exec(stripMarks(row[c]).trim());
      assert.ok(m, `contraction quickref R${r}C${c} parse failed: ${row[c]}`);
      assert.equal(m[1].trim(), expectedMatrix[r][c], `contraction quickref R${r}C${c} form mismatch`);
      const ex = m[2].trim();
      const pm = /^(au|à la|à l'|aux|du|de la|de l'|des)\s*([a-zà-ÿœæ]+)$/i.exec(ex);
      assert.ok(pm, `contraction quickref R${r}C${c} example parse failed: ${ex}`);
      assertDetNoun(pm[1], pm[2], `contraction quickref R${r}C${c}`);
    }
  });

  // 2. du / des table (4x5)
  const duTbl = p.tables!.find((t) => t.title === "du / des 的三种身份")!;
  assert.ok(duTbl);
  assert.equal(duTbl.rows.length, 4);
  assertDetNoun("du", "pain", "contraction du/des R0");
  assertDetNoun("du", "film", "contraction du/des R1");
  assertDetNoun("des", "amis", "contraction du/des R2");
  assertDetNoun("des", "étudiants", "contraction du/des R3");
  assert.ok(stripMarks(duTbl.rows[0][4]).includes("du pain"));
  assert.ok(stripMarks(duTbl.rows[1][4]).includes("du film"));
  assert.ok(stripMarks(duTbl.rows[2][4]).includes("des amis"));
  assert.ok(stripMarks(duTbl.rows[3][4]).includes("des étudiants"));

  // 3. Article vs pronoun table (4x4)
  const prTbl = p.tables!.find((t) => t.title === "冠词 le / les 还是代词 le / les？")!;
  assert.ok(prTbl);
  assert.equal(prTbl.rows.length, 4);
  const r0Col0Matches = [...stripMarks(prTbl.rows[0][0]).matchAll(/\b(le|la|les)\s+([a-zà-ÿœæ'-]+)/gi)];
  assert.equal(r0Col0Matches.length, 2, `contraction pron R0C0 expected 2 det+noun phrases: ${prTbl.rows[0][0]}`);
  for (const m of r0Col0Matches) assertDetNoun(m[1], m[2], `contraction pron R0C0 (${m[0]})`);
  const r0Col3Matches = [...stripMarks(prTbl.rows[0][3]).matchAll(/\b(au|aux|du|des)\s+([a-zà-ÿœæ'-]+)/gi)];
  assert.equal(r0Col3Matches.length, 2, `contraction pron R0C3 expected 2 contracted phrases: ${prTbl.rows[0][3]}`);
  for (const m of r0Col3Matches) assertDetNoun(m[1], m[2], `contraction pron R0C3 (${m[0]})`);
  const r1Col0Clean = stripMarks(prTbl.rows[1][0]);
  assert.ok(r1Col0Clean.includes("le voir") && r1Col0Clean.includes("les aider"));
  assert.ok(stripMarks(prTbl.rows[1][3]).includes("de le voir") && conjByInf("voir").i === "voir");
  assert.ok(stripMarks(prTbl.rows[1][3]).includes("à les aider") && LEXIQUE.verInf.has("aider"));
  assert.ok(stripMarks(prTbl.rows[2][3]).includes("de Le Clézio") && stripMarks(prTbl.rows[2][3]).includes("de La Fontaine"));
  assert.ok(stripMarks(prTbl.rows[3][3]).includes("au Caire") && stripMarks(prTbl.rows[3][3]).includes("du Havre") && stripMarks(prTbl.rows[3][3]).includes("du Titien"));
});

test("determiner tables vs Lexique383 & forms.json: adj-agree all 3 tables cell by cell", () => {
  const p = pointOf("adj-agree");

  // 1. Quickref (6x3) — parsed directly from qr.rows[r][2]
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "形容词性数配合速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  // R0: petit / petite；fatigué / fatiguée；gris / gris
  const qrR0Parts = stripMarks(qr.rows[0][2]).split("；").map((s) => s.trim());
  assert.equal(qrR0Parts.length, 3);
  const r0Specs: readonly [g1: "m" | "f", n1: "s" | "p", g2: "m" | "f", n2: "s" | "p"][] = [
    ["m", "s", "f", "s"],
    ["m", "s", "f", "s"],
    ["m", "s", "m", "p"],
  ];
  qrR0Parts.forEach((part, idx) => {
    const m = /^([a-zà-ÿœæ]+)\s*\/\s*([a-zà-ÿœæ]+)$/i.exec(part);
    assert.ok(m, `adj-agree quickref R0 part ${idx} parse failed: ${part}`);
    const [g1, n1, g2, n2] = r0Specs[idx];
    assertAdj(m[1], g1, n1, `adj-agree quickref R0 ${m[1]}`);
    assertAdj(m[2], g2, n2, `adj-agree quickref R0 ${m[2]}`);
  });
  // R1: heureuse、sportive、légère、ancienne
  const qrR1Words = stripMarks(qr.rows[1][2]).split("、").map((s) => s.trim());
  assert.equal(qrR1Words.length, 4);
  for (const w of qrR1Words) assertAdj(w, "f", "s", `adj-agree quickref R1 ${w}`);
  // R2: un bel arbre、un nouvel hôpital、un vieil ami
  const qrR2Items = stripMarks(qr.rows[2][2]).split("、").map((s) => s.trim());
  assert.equal(qrR2Items.length, 3);
  for (const item of qrR2Items) {
    const m = /^un\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `adj-agree quickref R2 parse failed: ${item}`);
    assertAdj(m[1], "m", "s", `adj-agree quickref R2 adj ${m[1]}`);
    assertNom(m[2], "m", "s", `adj-agree quickref R2 noun ${m[2]}`);
    assert.equal(startsWithFrenchVowel(m[2]) && !isAspiratedH(m[2]), true, `adj-agree quickref R2 elision noun ${m[2]}`);
  }
  // R3: Paul et Marie sont gentils.
  const qrR3Match = /sont\s+([a-zà-ÿœæ]+)/i.exec(stripMarks(qr.rows[3][2]));
  assert.ok(qrR3Match, `adj-agree quickref R3 parse failed: ${qr.rows[3][2]}`);
  assertAdj(qrR3Match[1], "m", "p", `adj-agree quickref R3 ${qrR3Match[1]}`);
  // R4: des robes roses；des chaussures marron；vert clair
  const qrR4Parts = stripMarks(qr.rows[4][2]).split("；").map((s) => s.trim());
  assert.equal(qrR4Parts.length, 3);
  const r4p0 = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR4Parts[0]);
  assert.ok(r4p0, `adj-agree quickref R4[0] parse failed: ${qrR4Parts[0]}`);
  assertDetNoun(r4p0[1], r4p0[2], "adj-agree quickref R4[0]", "f");
  assertAdj(r4p0[3], "f", "p", `adj-agree quickref R4[0] ${r4p0[3]}`);
  const r4p1 = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR4Parts[1]);
  assert.ok(r4p1, `adj-agree quickref R4[1] parse failed: ${qrR4Parts[1]}`);
  assertDetNoun(r4p1[1], r4p1[2], "adj-agree quickref R4[1]", "f");
  assert.ok(LEXIQUE.adjMeta.has(normLex(r4p1[3])) || LEXIQUE.noms.has(normLex(r4p1[3])), `adj-agree quickref R4[1] ${r4p1[3]}`);
  const r4p2 = /^([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR4Parts[2]);
  assert.ok(r4p2, `adj-agree quickref R4[2] parse failed: ${qrR4Parts[2]}`);
  assertAdj(r4p2[1], "m", "s", `adj-agree quickref R4[2] ${r4p2[1]}`);
  assertAdj(r4p2[2], "m", "s", `adj-agree quickref R4[2] ${r4p2[2]}`);
  // R5: une demi-heure、deux heures et demie；coûter cher
  const qrR5 = stripMarks(qr.rows[5][2]);
  const r5DemiPre = /\b(une)\s+(demi-heure)\b/i.exec(qrR5);
  assert.ok(r5DemiPre, `adj-agree quickref R5 demi-heure parse failed: ${qrR5}`);
  assertDetNoun(r5DemiPre[1], r5DemiPre[2], "adj-agree quickref R5", "f");
  const r5DemiPost = /deux\s+([a-zà-ÿœæ]+)\s+et\s+([a-zà-ÿœæ]+)/i.exec(qrR5);
  assert.ok(r5DemiPost, `adj-agree quickref R5 demie parse failed: ${qrR5}`);
  assertNom(r5DemiPost[1], "f", "p", `adj-agree quickref R5 ${r5DemiPost[1]}`);
  assertAdj(r5DemiPost[2], "f", "s", `adj-agree quickref R5 ${r5DemiPost[2]}`);
  const r5Adv = /；\s*([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR5);
  assert.ok(r5Adv, `adj-agree quickref R5 adv parse failed: ${qrR5}`);
  assert.ok(LEXIQUE.verInf.has(normLex(r5Adv[1])), `adj-agree quickref R5 verb ${r5Adv[1]}`);
  assertAdj(r5Adv[2], "m", "s", `adj-agree quickref R5 adv-adj ${r5Adv[2]}`);

  // 2. 12-row feminine/plural suffix table
  const sufTbl = p.tables!.find((t) => t.title === "形容词阴性 / 复数变化表")!;
  assert.ok(sufTbl);
  assert.equal(sufTbl.rows.length, 12);
  for (const row of sufTbl.rows) {
    const cleanPairs = stripMarks(row[2]);
    let pairCount = 0;
    for (const m of cleanPairs.matchAll(/([a-zà-ÿœæ]+)\s*→\s*([a-zà-ÿœæ]+)/gi)) {
      const masc = m[1].toLowerCase();
      const fem = m[2].toLowerCase();
      assertAdj(masc, "m", "s", `adj-agree table masc ${masc}`);
      assertAdj(fem, "f", "s", `adj-agree table fem ${fem}`);
      const fEntry = formsEntries[asciiSlug(masc)] ?? formsEntries[`${asciiSlug(masc)}-adj`];
      if (fEntry?.fem) assert.equal(fEntry.fem, fem, `data/forms.json fem mismatch for ${masc}`);
      pairCount++;
    }
    assert.ok(pairCount >= 1, `adj-agree table row missing masc → fem pair: ${row[2]}`);

    const plClean = stripMarks(row[3]);
    const mainPl = /^([a-zà-ÿœæ]+)/i.exec(plClean.trim());
    assert.ok(mainPl, `adj-agree table row missing masc pl: ${row[3]}`);
    assertAdj(mainPl[1].toLowerCase(), "m", "p", `adj-agree table pl ${mainPl[1]}`);
    // Also verify every cited -al exception adjective in row 10
    if (row[0] === "-al") {
      for (const exc of ["banals", "fatals", "natals", "navals"]) {
        assert.ok(plClean.includes(exc), `adj-agree -al row should cite ${exc}`);
        assertAdj(exc, "m", "p", `adj-agree -al exc ${exc}`);
      }
      for (const dual of ["final", "idéal", "glacial"]) {
        assert.ok(plClean.includes(dual), `adj-agree -al row should cite ${dual}`);
        assertAdj(dual, "m", "s", `adj-agree -al dual ${dual}`);
      }
      assertAdj("finals", "m", "p", "adj-agree finals gap check");
    }
  }

  // 3. Color table (5x3) — all 5 rows parsed directly from colTbl.rows[r][2]
  const colTbl = p.tables!.find((t) => t.title === "颜色形容词：配合还是不变？")!;
  assert.ok(colTbl);
  assert.equal(colTbl.rows.length, 5);
  // R0: des robes vertes、des yeux bleus
  const colR0 = stripMarks(colTbl.rows[0][2]).split("、").map((s) => s.trim());
  assert.equal(colR0.length, 2);
  const colR0Genders: readonly ("m" | "f")[] = ["f", "m"];
  colR0.forEach((item, idx) => {
    const m = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `adj-agree color R0[${idx}] parse failed: ${item}`);
    assertDetNoun(m[1], m[2], `adj-agree color R0[${idx}]`, colR0Genders[idx]);
    assertAdj(m[3], colR0Genders[idx], "p", `adj-agree color R0[${idx}] ${m[3]}`);
  });
  // R1: des chaussures marron、des pulls orange、des pantalons kaki、des murs crème、des rideaux turquoise
  const colR1 = stripMarks(colTbl.rows[1][2]).split("、").map((s) => s.trim());
  assert.equal(colR1.length, 5);
  for (const item of colR1) {
    const m = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `adj-agree color R1 parse failed: ${item}`);
    assertDetNoun(m[1], m[2], `adj-agree color R1 ${m[2]}`);
    assert.ok(LEXIQUE.adjMeta.has(normLex(m[3])) || LEXIQUE.noms.has(normLex(m[3])), `color word ${m[3]} missing from Lexique383`);
  }
  // R2: des joues roses、des fleurs mauves、des tissus pourpres、des lèvres écarlates
  const colR2 = stripMarks(colTbl.rows[2][2]).split("、").map((s) => s.trim());
  assert.equal(colR2.length, 4);
  const colR2Genders: readonly ("m" | "f")[] = ["f", "f", "m", "f"];
  colR2.forEach((item, idx) => {
    const m = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `adj-agree color R2[${idx}] parse failed: ${item}`);
    assertDetNoun(m[1], m[2], `adj-agree color R2[${idx}]`, colR2Genders[idx]);
    assertAdj(m[3], colR2Genders[idx], "p", `adj-agree color R2[${idx}] ${m[3]}`);
  });
  // R3: des chemises bleu marine、des yeux vert clair、une robe vert foncé
  const colR3 = stripMarks(colTbl.rows[3][2]).split("、").map((s) => s.trim());
  assert.equal(colR3.length, 3);
  for (const item of colR3) {
    const m = /^(des|une)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `adj-agree color R3 parse failed: ${item}`);
    assertDetNoun(m[1], m[2], `adj-agree color R3 ${m[2]}`);
    assertAdj(m[3], "m", "s", `adj-agree color R3 ${m[3]}`);
    assert.ok(LEXIQUE.adjMeta.has(normLex(m[4])) || LEXIQUE.noms.has(normLex(m[4])), `adj-agree color R3 mod ${m[4]}`);
  }
  // R4: des drapeaux bleu et blanc
  const colR4 = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)\s+et\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(colTbl.rows[4][2]).trim());
  assert.ok(colR4, `adj-agree color R4 parse failed: ${colTbl.rows[4][2]}`);
  assertDetNoun(colR4[1], colR4[2], "adj-agree color R4", "m");
  assertAdj(colR4[3], "m", "s", `adj-agree color R4 ${colR4[3]}`);
  assertAdj(colR4[4], "m", "s", `adj-agree color R4 ${colR4[4]}`);
});

test("determiner tables vs Lexique383 & forms.json: pluriel all 5 tables cell by cell", () => {
  const p = pointOf("pluriel");
  assert.equal(p.tables!.length, 5);

  // 1. Quickref (8x4)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "名词与形容词复数速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 8);
  const checkSgPlPairs = (cell: string, ctx: string) => {
    const clean = stripMarks(cell);
    for (const m of clean.matchAll(/(?:(?:un|une|le|la)\s+)?([a-zà-ÿœæ'-]+)\s*→\s*(?:(?:des|les)\s+)?([a-zà-ÿœæ'-]+)/gi)) {
      const sg = m[1].toLowerCase();
      const pl = m[2].toLowerCase();
      assertNom(sg, undefined, "s", `${ctx} sg ${sg}`);
      assertNom(pl, undefined, "p", `${ctx} pl ${pl}`);
      const fEntry = formsEntries[asciiSlug(sg)];
      if (fEntry?.pl) assert.equal(fEntry.pl, pl, `data/forms.json pl mismatch for ${sg}`);
    }
  };
  qr.rows.forEach((row, i) => checkSgPlPairs(row[2], `pluriel quickref R${i}`));
  // Parse and verify every exception word directly from quickref col 3
  const r2Exc = /^(des)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(qr.rows[2][3]).trim());
  assert.ok(r2Exc, `pluriel quickref R2C3 parse failed: ${qr.rows[2][3]}`);
  assertDetNoun(r2Exc[1], r2Exc[2], "pluriel quickref R2C3");
  const r3Items = stripMarks(qr.rows[3][3]).split("、").map((s) => s.trim());
  assert.equal(r3Items.length, 2);
  const r3p0 = /^(des)\s+([a-zà-ÿœæ]+)$/i.exec(r3Items[0]);
  const r3p1 = /^(des)\s+([a-zà-ÿœæ]+)$/i.exec(r3Items[1]);
  assert.ok(r3p0 && r3p1, `pluriel quickref R3C3 parse failed: ${qr.rows[3][3]}`);
  assertDetNoun(r3p0[1], r3p0[2], "pluriel quickref R3C3");
  assertAdj(r3p1[2], "m", "p", `pluriel quickref R3C3 adj ${r3p1[2]}`);
  const r4Segs = stripMarks(qr.rows[4][3]).split("；").map((s) => s.trim());
  assert.equal(r4Segs.length, 2);
  const r4Noms = r4Segs[0].split("、").map((s) => s.trim());
  const r4Adjs = r4Segs[1].split("、").map((s) => s.trim());
  assert.equal(r4Noms.length, 3);
  assert.equal(r4Adjs.length, 4);
  for (const w of r4Noms) assertNom(w, undefined, "p", `pluriel quickref R4C3 nom ${w}`);
  for (const w of r4Adjs) assertAdj(w, "m", "p", `pluriel quickref R4C3 adj ${w}`);
  const r5Noms = stripMarks(qr.rows[5][3]).split("、").map((s) => s.trim());
  assert.equal(r5Noms.length, 5);
  for (const w of r5Noms) assertNom(w, undefined, "p", `pluriel quickref R5C3 nom ${w}`);
  const r6Noms = stripMarks(qr.rows[6][3]).split("、").map((s) => s.trim());
  assert.equal(r6Noms.length, 7);
  for (const w of r6Noms) assertNom(w, undefined, "p", `pluriel quickref R6C3 nom ${w}`);

  // 2. Exceptions table (4x3) — parsed directly from excTbl.rows[r][1..2]
  const excTbl = p.tables!.find((t) => t.title === "-eu / -au / -al / -ail 例外速查")!;
  assert.ok(excTbl);
  assert.equal(excTbl.rows.length, 4);
  const parseColonTokens = (cell: string) => {
    const clean = stripMarks(cell);
    const afterColon = clean.split("：")[1] ?? "";
    const mainPart = afterColon.split("（")[0].trim();
    const paren = /（([^）]+)）/.exec(afterColon)?.[1] ?? "";
    return {
      main: mainPart ? mainPart.split("、").map((s) => s.trim()).filter(Boolean) : [],
      parenWords: [...paren.matchAll(/\b([a-zà-ÿœæ]+)\b/gi)].map((m) => m[1]),
    };
  };
  // R0: -eu / -au
  const excR0C1 = parseColonTokens(excTbl.rows[0][1]).main;
  assert.equal(excR0C1.length, 2);
  for (const w of excR0C1) assertNom(w, undefined, "p", `pluriel excTbl R0C1 ${w}`);
  const excR0C2 = parseColonTokens(excTbl.rows[0][2]).main;
  assert.equal(excR0C2.length, 3);
  for (const w of excR0C2) {
    if (w === "bleus") assertAdj(w, "m", "p", `pluriel excTbl R0C2 ${w}`);
    else assertNom(w, undefined, "p", `pluriel excTbl R0C2 ${w}`);
  }
  // R1: -al (nouns)
  const excR1C1 = parseColonTokens(excTbl.rows[1][1]).main;
  const excR1C2 = parseColonTokens(excTbl.rows[1][2]).main;
  assert.equal(excR1C1.length, 2);
  assert.equal(excR1C2.length, 6);
  for (const w of [...excR1C1, ...excR1C2]) assertNom(w, undefined, "p", `pluriel excTbl R1 ${w}`);
  // R2: -al (adjectives)
  const excR2C1 = parseColonTokens(excTbl.rows[2][1]).main;
  const excR2C2 = parseColonTokens(excTbl.rows[2][2]);
  assert.equal(excR2C1.length, 2);
  assert.equal(excR2C2.main.length, 4);
  assert.equal(excR2C2.parenWords.length, 3);
  for (const w of [...excR2C1, ...excR2C2.main]) assertAdj(w, "m", "p", `pluriel excTbl R2 ${w}`);
  for (const w of excR2C2.parenWords) assertAdj(w, "m", "s", `pluriel excTbl R2 dual ${w}`);
  // R3: -ail
  const excR3C1 = parseColonTokens(excTbl.rows[3][1]).main;
  const excR3C2 = parseColonTokens(excTbl.rows[3][2]).main;
  assert.equal(excR3C1.length, 2);
  assert.equal(excR3C2.length, 5);
  for (const w of [...excR3C1, ...excR3C2]) assertNom(w, undefined, "p", `pluriel excTbl R3 ${w}`);

  // 3. Advanced irregulars & surnames table (3x3, attached to pl-irreg-core)
  const irrTbl = p.tables!.find((t) => t.title === "高频不规则复数与姓氏")!;
  assert.ok(irrTbl);
  assert.equal(irrTbl.tag, "pl-irreg-core");
  assert.equal(irrTbl.rows.length, 3);
  const irrR0Sg = /^(un)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(irrTbl.rows[0][0]).trim());
  const irrR0Pl = /^(des)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(irrTbl.rows[0][1]).trim());
  assert.ok(irrR0Sg && irrR0Pl, `pluriel irrTbl R0 parse failed`);
  assertDetNoun(irrR0Sg[1], irrR0Sg[2], "pluriel irrTbl R0 sg");
  assertDetNoun(irrR0Pl[1], irrR0Pl[2], "pluriel irrTbl R0 pl");
  const irrR1Sgs = stripMarks(irrTbl.rows[1][0]).split("/").map((s) => s.trim());
  const irrR1Pls = stripMarks(irrTbl.rows[1][1]).split("/").map((s) => s.trim());
  assert.equal(irrR1Sgs.length, 3);
  assert.equal(irrR1Pls.length, 3);
  for (const sg of irrR1Sgs) assertNom(sg, undefined, "s", `pluriel irrTbl R1 sg ${sg}`);
  for (const pl of irrR1Pls) assertNom(pl, undefined, "p", `pluriel irrTbl R1 pl ${pl}`);
  assert.equal(stripMarks(irrTbl.rows[2][1]).trim(), "les Martin");

  // 4. Detail dual-plurals table (2x3, attached to pl-ciel-aieul)
  const dualTbl = p.tables!.find((t) => t.title === "双复数名词（ciel、aïeul）")!;
  assert.ok(dualTbl);
  assert.equal(dualTbl.tag, "pl-ciel-aieul");
  assert.equal(dualTbl.rows.length, 2);
  for (const rIdx of [0, 1]) {
    const sgM = /^(le|un)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(dualTbl.rows[rIdx][0]).trim());
    assert.ok(sgM, `pluriel dualTbl R${rIdx} sg parse failed`);
    assertDetNoun(sgM[1], sgM[2], `pluriel dualTbl R${rIdx} sg`);
    const plParts = stripMarks(dualTbl.rows[rIdx][1]).split("/").map((s) => s.trim());
    assert.equal(plParts.length, 2);
    for (const part of plParts) {
      const plM = /^(les|des)\s+([a-zà-ÿœæ]+)$/i.exec(part);
      assert.ok(plM, `pluriel dualTbl R${rIdx} pl parse failed: ${part}`);
      assertDetNoun(plM[1], plM[2], `pluriel dualTbl R${rIdx} pl ${part}`);
    }
  }
  // 5. Detail compound nouns table (3x3, attached to pl-compound-nouns)
  const compTbl = p.tables!.find((t) => t.title === "复合名词复数")!;
  assert.ok(compTbl);
  assert.equal(compTbl.tag, "pl-compound-nouns");
  assert.equal(compTbl.rows.length, 3);
  for (const rIdx of [0, 1, 2]) {
    const sgM = /^(un)\s+([a-zà-ÿœæ'-]+)$/i.exec(stripMarks(compTbl.rows[rIdx][0]).trim());
    const plM = /^(des)\s+([a-zà-ÿœæ'-]+)$/i.exec(stripMarks(compTbl.rows[rIdx][1]).trim());
    assert.ok(sgM && plM, `pluriel compTbl R${rIdx} parse failed`);
    assertDetNoun(sgM[1], sgM[2], `pluriel compTbl R${rIdx} sg`);
    assertDetNoun(plM[1], plM[2], `pluriel compTbl R${rIdx} pl`);
  }
});

test("determiner tables vs Lexique383 & forms.json: adj-place both tables cell by cell", () => {
  const p = pointOf("adj-place");

  // 1. Quickref (6x3) — parsed directly from qr.rows[r][2]
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "形容词位置速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  // R0: une robe rouge、un film japonais、une porte ouverte
  const qrR0 = stripMarks(qr.rows[0][2]).split("、").map((s) => s.trim());
  assert.equal(qrR0.length, 3);
  for (const item of qrR0) {
    const m = /^(un|une)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `adj-place qr R0 parse failed: ${item}`);
    const g = m[1].toLowerCase() === "une" ? "f" : "m";
    assertDetNoun(m[1], m[2], `adj-place qr R0 ${item}`, g);
    assertAdj(m[3], g, "s", `adj-place qr R0 ${item}`);
  }
  // R1: une jolie librairie、les deux premières semaines
  const qrR1 = stripMarks(qr.rows[1][2]).split("、").map((s) => s.trim());
  assert.equal(qrR1.length, 2);
  const r1p0 = /^(une)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR1[0]);
  assert.ok(r1p0, `adj-place qr R1[0] parse failed: ${qrR1[0]}`);
  assertAdj(r1p0[2], "f", "s", `adj-place qr R1[0] ${r1p0[2]}`);
  assertDetNoun(r1p0[1], r1p0[3], `adj-place qr R1[0] ${r1p0[3]}`, "f");
  const r1p1 = /^les\s+deux\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR1[1]);
  assert.ok(r1p1, `adj-place qr R1[1] parse failed: ${qrR1[1]}`);
  assertAdj(r1p1[1], "f", "p", `adj-place qr R1[1] ${r1p1[1]}`);
  assertNom(r1p1[2], "f", "p", `adj-place qr R1[1] ${r1p1[2]}`);
  // R2: un grand homme（伟人）↔ un homme grand（高个子）
  const qrR2 = stripMarks(qr.rows[2][2]).split("↔").map((s) => s.trim());
  assert.equal(qrR2.length, 2);
  const r2Pre = /^(un)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)/i.exec(qrR2[0]);
  const r2Post = /^(un)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)/i.exec(qrR2[1]);
  assert.ok(r2Pre && r2Post, `adj-place qr R2 parse failed: ${qr.rows[2][2]}`);
  assertAdj(r2Pre[2], "m", "s", "adj-place qr R2 pre adj");
  assertDetNoun(r2Pre[1], r2Pre[3], "adj-place qr R2 pre noun", "m");
  assertDetNoun(r2Post[1], r2Post[2], "adj-place qr R2 post noun", "m");
  assertAdj(r2Post[3], "m", "s", "adj-place qr R2 post adj");
  // R3: la semaine dernière ↔ le dernier métro
  const qrR3 = stripMarks(qr.rows[3][2]).split("↔").map((s) => s.trim());
  assert.equal(qrR3.length, 2);
  const r3Post = /^(la)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR3[0]);
  const r3Pre = /^(le)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR3[1]);
  assert.ok(r3Post && r3Pre, `adj-place qr R3 parse failed: ${qr.rows[3][2]}`);
  assertDetNoun(r3Post[1], r3Post[2], "adj-place qr R3 post noun", "f");
  assertAdj(r3Post[3], "f", "s", "adj-place qr R3 post adj");
  assertAdj(r3Pre[2], "m", "s", "adj-place qr R3 pre adj");
  assertDetNoun(r3Pre[1], r3Pre[3], "adj-place qr R3 pre noun", "m");
  // R4: un bel appartement、de beaux villages
  const qrR4 = stripMarks(qr.rows[4][2]).split("、").map((s) => s.trim());
  assert.equal(qrR4.length, 2);
  const r4p0 = /^un\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR4[0]);
  assert.ok(r4p0, `adj-place qr R4[0] parse failed: ${qrR4[0]}`);
  assertAdj(r4p0[1], "m", "s", `adj-place qr R4[0] ${r4p0[1]}`);
  assertNom(r4p0[2], "m", "s", `adj-place qr R4[0] ${r4p0[2]}`);
  assert.equal(startsWithFrenchVowel(r4p0[2]) && !isAspiratedH(r4p0[2]), true);
  const r4p1 = /^de\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR4[1]);
  assert.ok(r4p1, `adj-place qr R4[1] parse failed: ${qrR4[1]}`);
  assertAdj(r4p1[1], "m", "p", `adj-place qr R4[1] ${r4p1[1]}`);
  assertNom(r4p1[2], "m", "p", `adj-place qr R4[1] ${r4p1[2]}`);
  // R5: une excellente idée；différentes options ↔ des caractères différents
  const qrR5 = stripMarks(qr.rows[5][2]).split("；").map((s) => s.trim());
  assert.equal(qrR5.length, 2);
  const r5p0 = /^(une)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(qrR5[0]);
  assert.ok(r5p0, `adj-place qr R5[0] parse failed: ${qrR5[0]}`);
  assertAdj(r5p0[2], "f", "s", `adj-place qr R5[0] ${r5p0[2]}`);
  assertDetNoun(r5p0[1], r5p0[3], `adj-place qr R5[0] ${r5p0[3]}`, "f");
  const r5Pair = qrR5[1].split("↔").map((s) => s.trim());
  assert.equal(r5Pair.length, 2);
  const r5Pre = /^([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(r5Pair[0]);
  const r5Post = /^(des)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(r5Pair[1]);
  assert.ok(r5Pre && r5Post, `adj-place qr R5[1] parse failed: ${qrR5[1]}`);
  assertAdj(r5Pre[1], "f", "p", `adj-place qr R5 pre ${r5Pre[1]}`);
  assertNom(r5Pre[2], "f", "p", `adj-place qr R5 pre ${r5Pre[2]}`);
  assertDetNoun(r5Post[1], r5Post[2], `adj-place qr R5 post ${r5Post[2]}`, "m");
  assertAdj(r5Post[3], "m", "p", `adj-place qr R5 post ${r5Post[3]}`);

  // 2. 8-row meaning-shift table — parse det, adj, and noun directly from row[1] and row[2]
  const shiftTbl = p.tables!.find((t) => t.title === "位置不同，意思不同")!;
  assert.ok(shiftTbl);
  assert.equal(shiftTbl.rows.length, 8);
  const expectedAdjs = ["grand", "ancien", "propre", "pauvre", "seul", "cher", "certain", "même"];
  assert.deepEqual(shiftTbl.rows.map((r) => stripMarks(r[0]).trim()), expectedAdjs);
  shiftTbl.rows.forEach((row, i) => {
    const preM = /^(un|une|le|la|ma|mon)\s+\{a:([^{}]+)\}\s+([a-zà-ÿœæ'-]+)/i.exec(row[1].trim());
    const postM = /^(un|une|le|la|ma|mon)\s+([a-zà-ÿœæ'-]+)\s+\{a:([^{}]+)\}/i.exec(row[2].trim());
    assert.ok(preM, `adj-place shift R${i} pre parse failed: ${row[1]}`);
    assert.ok(postM, `adj-place shift R${i} post parse failed: ${row[2]}`);
    const [, d1, adj1, n1] = preM;
    const [, d2, n2, adj2] = postM;
    const g1 = /^(une|la|ma)$/i.test(d1) ? "f" : "m";
    const g2 = /^(une|la|ma)$/i.test(d2) ? "f" : "m";
    assertDetNoun(d1, n1, `adj-place shift R${i} pre (${d1} ${n1})`, g1);
    assertAdj(adj1, g1, "s", `adj-place shift R${i} pre adj ${adj1}`);
    assertDetNoun(d2, n2, `adj-place shift R${i} post (${d2} ${n2})`, g2);
    assertAdj(adj2, g2, "s", `adj-place shift R${i} post adj ${adj2}`);
  });
});

test("determiner tables vs conj.json & Lexique383: accord-pp both tables cell by cell", () => {
  const p = pointOf("accord-pp");

  // 1. Quickref (10x3)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "过去分词配合三条判定链速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 10);
  const qrChecks: readonly (readonly [inf: string, expected: string, fem: boolean, plural: boolean])[][] = [
    [
      ["partir", "parties", true, true],
      ["être", "été", false, false],
      ["inviter", "invitée", true, false],
    ],
    [["écrire", "écrit", false, false]],
    [["écrire", "écrites", true, true]],
    [["téléphoner", "téléphoné", false, false]],
    [["manger", "mangé", false, false]],
    [
      ["faire", "fait", false, false],
      ["falloir", "fallu", false, false],
    ],
    [
      ["coûter", "coûté", false, false],
      ["coûter", "coûtés", false, true],
    ],
    [
      ["laver", "lavée", true, false],
      ["souvenir", "souvenues", true, true],
    ],
    [
      ["laver", "lavé", false, false],
      ["parler", "parlé", false, false],
    ],
    [["faire", "fait", false, false]],
  ];
  const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const hasFrenchWord = (clean: string, word: string) => new RegExp(`(?<!\\p{L})${escapeRe(word)}(?!\\p{L})`, "u").test(clean);
  qr.rows.forEach((row, i) => {
    const clean = stripMarks(row[2]);
    for (const [inf, actual, fem, plural] of qrChecks[i]) {
      assert.ok(hasFrenchWord(clean, actual), `accord-pp quickref R${i} should contain standalone word « ${actual} »: ${clean}`);
      assertPpForm(inf, actual, fem, plural, `accord-pp quickref R${i} ${inf}`);
    }
  });

  // 2. Pronominal table (6x4)
  const prTbl = p.tables!.find((t) => t.title === "代词式动词的配合分类")!;
  assert.ok(prTbl);
  assert.equal(prTbl.rows.length, 6);
  const prChecks: readonly [inf: string, actual: string, fem: boolean, plural: boolean][] = [
    ["laver", "lavée", true, false],
    ["laver", "lavé", false, false],
    ["voir", "vus", false, true],
    ["écrire", "écrit", false, false],
    ["souvenir", "souvenues", true, true],
    ["laver", "lavées", true, true],
  ];
  prTbl.rows.forEach((row, i) => {
    const [inf, actual, fem, plural] = prChecks[i];
    const clean = stripMarks(row[2]);
    assert.ok(hasFrenchWord(clean, actual), `accord-pp pronominal R${i} should contain standalone word « ${actual} »: ${clean}`);
    assertPpForm(inf, actual, fem, plural, `accord-pp pronominal R${i} ${inf}`);
  });
  // Verify fallback-verified verbs cited in accord-pp rules exist in Lexique383 par:pas
  for (const inf of ["succéder", "durer", "évanouir", "arroger", "déplaire", "nuire"]) {
    assert.ok(LEXIQUE.ppas.get(normLex(inf))?.size, `accord-pp cited verb « ${inf} » missing from Lexique383 par:pas`);
  }
});

test("determiner tables vs conj.json & Lexique383: proportion, partitif, and articles-nuances tables", () => {
  // 1. proportion quickref & chart expressions table
  const prop = pointOf("proportion");
  const propQr = prop.tables!.find((t) => t.role === "quickref" && t.title === "比例、约数与数据变化速查表")!;
  assert.ok(propQr);
  assert.equal(propQr.rows.length, 6);
  assert.deepEqual(extractMarkedVerbs(propQr.rows[2][2]), [conjByInf("partir").f.pres[2], conjByInf("penser").f.pres[5]]);
  assert.ok(stripMarks(propQr.rows[3][2]).includes(`a ${conjByInf("augmenter").pp} de 10 %`));
  assert.ok(stripMarks(propQr.rows[3][2]).includes(`est ${conjByInf("passer").pp} de 8 % à 10 %`));
  const propR0M = /\b(du)\s+([a-zà-ÿœæ]+)/i.exec(stripMarks(propQr.rows[0][2]));
  assert.ok(propR0M, `proportion qr R0 parse failed: ${propQr.rows[0][2]}`);
  assertDetNoun(propR0M[1], propR0M[2], "proportion qr R0");
  const propR1M = /\b(une)\s+([a-zà-ÿœæ]+)\s+(de)\s+([a-zà-ÿœæ]+)/i.exec(stripMarks(propQr.rows[1][2]));
  assert.ok(propR1M, `proportion qr R1 parse failed: ${propQr.rows[1][2]}`);
  assertDetNoun(propR1M[1], propR1M[2], "proportion qr R1");
  assertDetNoun(propR1M[3], propR1M[4], "proportion qr R1");
  const propR2M = /\b(des)\s+([a-zà-ÿœæ]+)/i.exec(stripMarks(propQr.rows[2][2]));
  assert.ok(propR2M, `proportion qr R2 parse failed: ${propQr.rows[2][2]}`);
  assertDetNoun(propR2M[1], propR2M[2], "proportion qr R2");
  const propR4 = stripMarks(propQr.rows[4][2]);
  const propR4Des = /\b(des)\s+([a-zà-ÿœæ]+)/i.exec(propR4);
  const propR4Mil = /deux\s+([a-zà-ÿœæ]+)\s+(d')([a-zà-ÿœæ]+)/i.exec(propR4);
  const propR4Mille = /deux\s+mille\s+([a-zà-ÿœæ]+)/i.exec(propR4);
  assert.ok(propR4Des && propR4Mil && propR4Mille, `proportion qr R4 parse failed: ${propR4}`);
  assertDetNoun(propR4Des[1], propR4Des[2], "proportion qr R4 des");
  assertNom(propR4Mil[1], "m", "p", "proportion qr R4 millions");
  assertDetNoun(propR4Mil[2], propR4Mil[3], "proportion qr R4 d'");
  assertNom(propR4Mille[1], "m", "p", "proportion qr R4 mille");
  const propR5 = stripMarks(propQr.rows[5][2]);
  const propR5Mil = /1,5\s+([a-zà-ÿœæ]+)\s+(d')([a-zà-ÿœæ]+)/i.exec(propR5);
  const propR5Eur = /1,90\s+([a-zà-ÿœæ]+)/i.exec(propR5);
  assert.ok(propR5Mil && propR5Eur, `proportion qr R5 parse failed: ${propR5}`);
  assertNom(propR5Mil[1], "m", "s", "proportion qr R5 million");
  assertDetNoun(propR5Mil[2], propR5Mil[3], "proportion qr R5 d'");
  assertNom(propR5Eur[1], "m", "s", "proportion qr R5 euro");

  const chartTbl = prop.tables!.find((t) => t.title === "图表描述常用表达")!;
  assert.ok(chartTbl);
  assert.equal(chartTbl.rows.length, 6);
  for (const row of chartTbl.rows) {
    for (const rawV of stripMarks(row[1]).split("、").map((s) => s.trim())) {
      const inf = rawV.replace(/^se\s+/, "");
      assert.ok(LEXIQUE.verInf.has(normLex(inf)), `proportion chart verb « ${rawV} » missing from Lexique383 VER inf`);
    }
    if (row[2] !== "—") {
      for (const rawN of stripMarks(row[2]).split("、").map((s) => s.trim())) {
        const m = /^(un|une)\s+([a-zà-ÿœæ]+)$/i.exec(rawN);
        assert.ok(m, `proportion chart noun parse failed: ${rawN}`);
        assertDetNoun(m[1], m[2], `proportion chart noun ${rawN}`);
      }
    }
  }
  assert.deepEqual(extractMarkedVerbs(chartTbl.rows[0][3]), [conjByInf("augmenter").pp]);
  assert.deepEqual(extractMarkedVerbs(chartTbl.rows[1][3]), [agree(conjByInf("enregistrer").pp, true, false)]);
  assert.deepEqual(extractMarkedVerbs(chartTbl.rows[2][3]), [conjByInf("rester").f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(chartTbl.rows[3][3]), [conjByInf("atteindre").f.pres[2]]);
  assert.deepEqual(extractMarkedVerbs(chartTbl.rows[4][3]), [conjByInf("représenter").f.pres[5]]);
  assert.deepEqual(extractMarkedVerbs(chartTbl.rows[5][3]), [conjByInf("doubler").pp]);

  // 2. partitif all 4 tables — parse and verify determiner/de + noun phrases directly from every row cell
  const part = pointOf("partitif");
  assert.equal(part.tables!.length, 4);
  const checkDetPhrasesInCell = (cell: string, minCount: number, ctx: string) => {
    const clean = stripMarks(cell);
    let count = 0;
    const re = /(?<![a-zà-ÿœæ])(de la|de l'|à la|à l'|du|des|les|le|la|un|une|de)\s+([a-zà-ÿœæ'-]+)|(?<![a-zà-ÿœæ])(l'|d')([a-zà-ÿœæ'-]+)/gi;
    for (const m of clean.matchAll(re)) {
      const det = (m[1] ?? m[3]).trim();
      const noun = (m[2] ?? m[4]).trim();
      // Skip adverbial "un peu" (followed by "de <noun>") and "la plupart" (already checked via following "des/du/de la <noun>")
      if (det.toLowerCase() === "un" && noun.toLowerCase() === "peu") continue;
      if (det.toLowerCase() === "la" && noun.toLowerCase() === "plupart") continue;
      assertDetNoun(det, noun, `${ctx} (${det} ${noun})`);
      count++;
    }
    assert.ok(count >= minCount, `${ctx}: expected >= ${minCount} det+noun phrases, got ${count} in « ${clean} »`);
  };
  const partExpectedCounts: readonly (readonly number[])[] = [
    [1, 1, 1, 1, 1, 1, 1], // quickref (7 rows)
    [1, 1, 1, 1], // negation 4 outcomes (4 rows)
    [2, 2, 3, 3], // quantity expressions (4 rows)
    [1, 1, 1, 1], // preference vs action verbs (4 rows)
  ];
  part.tables!.forEach((tbl, ti) => {
    assert.equal(tbl.rows.length, partExpectedCounts[ti].length, `partitif table[${ti}] row count mismatch`);
    tbl.rows.forEach((row, ri) => {
      checkDetPhrasesInCell(row[row.length - 1], partExpectedCounts[ti][ri], `partitif T${ti}R${ri}`);
    });
  });

  // 3. articles-nuances both tables — parse and verify every row cell directly
  const artN = pointOf("articles-nuances");
  assert.equal(artN.tables!.length, 2);
  const [anQr, anFlow] = artN.tables!;
  assert.equal(anQr.rows.length, 6);
  // T0 R0: plein de fruits ↔ couverte d'une nappe
  const anR0 = stripMarks(anQr.rows[0][2]);
  const anR0F = /\b(de)\s+([a-zà-ÿœæ]+)/i.exec(anR0);
  const anR0N = /\bd'(une)\s+([a-zà-ÿœæ]+)/i.exec(anR0);
  assert.ok(anR0F && anR0N, `articles-nuances T0R0 parse failed: ${anR0}`);
  assertDetNoun(anR0F[1], anR0F[2], "articles-nuances T0R0");
  assertDetNoun(anR0N[1], anR0N[2], "articles-nuances T0R0");
  // T0 R1: un billet de train ↔ le radiateur du salon
  checkDetPhrasesInCell(anQr.rows[1][2], 4, "articles-nuances T0R1");
  // T0 R2: sans hésitation、avec patience、en détail (zero-article nouns)
  const anR2Items = stripMarks(anQr.rows[2][2]).split("、").map((s) => s.trim());
  assert.equal(anR2Items.length, 3);
  for (const item of anR2Items) {
    const m = /^(sans|avec|en)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `articles-nuances T0R2 parse failed: ${item}`);
    assertNom(m[2], undefined, "s", `articles-nuances T0R2 ${item}`);
  }
  // T0 R3: Les baleines… / Un journaliste…
  const anR3Matches = [...stripMarks(anQr.rows[3][2]).matchAll(/\b(Les|Un)\s+([a-zà-ÿœæ]+)/g)];
  assert.equal(anR3Matches.length, 2, `articles-nuances T0R3 parse failed: ${anQr.rows[3][2]}`);
  for (const m of anR3Matches) assertDetNoun(m[1], m[2], `articles-nuances T0R3 (${m[0]})`);
  // T0 R4: ce n'est pas un défaut；de solides arguments（但 des petits pois）
  const anR4 = stripMarks(anQr.rows[4][2]);
  const anR4Def = /\b(un)\s+([a-zà-ÿœæ]+)/i.exec(anR4);
  const anR4Adj = /\bde\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)/i.exec(anR4);
  const anR4Comp = /\bdes\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)/i.exec(anR4);
  assert.ok(anR4Def && anR4Adj && anR4Comp, `articles-nuances T0R4 parse failed: ${anR4}`);
  assertDetNoun(anR4Def[1], anR4Def[2], "articles-nuances T0R4");
  assertAdj(anR4Adj[1], "m", "p", "articles-nuances T0R4 adj");
  assertNom(anR4Adj[2], "m", "p", "articles-nuances T0R4 noun");
  assertAdj(anR4Comp[1], "m", "p", "articles-nuances T0R4 comp adj");
  assertNom(anR4Comp[2], "m", "p", "articles-nuances T0R4 comp noun");
  // T0 R5: mal à la tête、4 € le kilo、un vent glacial、du Chopin
  const anR5 = stripMarks(anQr.rows[5][2]);
  const anR5Tete = /(?<![a-zà-ÿœæ])(à la)\s+([a-zà-ÿœæ]+)/i.exec(anR5);
  const anR5Kilo = /\b(le)\s+([a-zà-ÿœæ]+)/i.exec(anR5);
  const anR5Vent = /\b(un)\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)/i.exec(anR5);
  assert.ok(anR5Tete && anR5Kilo && anR5Vent && anR5.includes("du Chopin"), `articles-nuances T0R5 parse failed: ${anR5}`);
  assertDetNoun(anR5Tete[1], anR5Tete[2], "articles-nuances T0R5");
  assertDetNoun(anR5Kilo[1], anR5Kilo[2], "articles-nuances T0R5");
  assertDetNoun(anR5Vent[1], anR5Vent[2], "articles-nuances T0R5", "m");
  assertAdj(anR5Vent[3], "m", "s", "articles-nuances T0R5 adj");

  // T1: 冠词选择流程 (9x3)
  assert.equal(anFlow.rows.length, 9);
  checkDetPhrasesInCell(anFlow.rows[0][2], 2, "articles-nuances T1R0");
  checkDetPhrasesInCell(anFlow.rows[1][2], 1, "articles-nuances T1R1");
  checkDetPhrasesInCell(anFlow.rows[2][2], 1, "articles-nuances T1R2");
  checkDetPhrasesInCell(anFlow.rows[3][2], 2, "articles-nuances T1R3");
  const anT1R4 = /^de\s+([a-zà-ÿœæ]+)\s+([a-zà-ÿœæ]+)$/i.exec(stripMarks(anFlow.rows[4][2]).trim());
  assert.ok(anT1R4, `articles-nuances T1R4 parse failed: ${anFlow.rows[4][2]}`);
  assertAdj(anT1R4[1], "m", "p", "articles-nuances T1R4 adj");
  assertNom(anT1R4[2], "m", "p", "articles-nuances T1R4 noun");
  checkDetPhrasesInCell(anFlow.rows[5][2], 2, "articles-nuances T1R5");
  const anT1R6 = stripMarks(anFlow.rows[6][2]).split("、").map((s) => s.trim());
  assert.equal(anT1R6.length, 3);
  for (const item of anT1R6) {
    const m = /^(sans|avec|en)\s+([a-zà-ÿœæ]+)$/i.exec(item);
    assert.ok(m, `articles-nuances T1R6 parse failed: ${item}`);
    assertNom(m[2], undefined, "s", `articles-nuances T1R6 ${item}`);
  }
  checkDetPhrasesInCell(anFlow.rows[7][2], 2, "articles-nuances T1R7");
  checkDetPhrasesInCell(anFlow.rows[8][2], 2, "articles-nuances T1R8");
});

test("determiner batch quality guards: absolute-word whitelist & cross-point consistency", () => {
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  // Every occurrence of an absolute word in Batch 4 must be explicitly audited as factually exhaustive (or Chinese gloss of seul).
  const ALLOWED_ABS_PATTERNS: readonly [label: string, re: RegExp][] = [
    ["contraction: only definite le/les contract", /^contraction:(rule\.pronoun-no-contract\.text|pitfall\[3\]\.why)$/],
    ["adj-agree: national -al only masc pl -> -aux", /^adj-agree:pair\[1\]$/],
    ["pluriel: liaison [z] only before vowel/mute h", /^pluriel:rule\.pl-article-sound\.text$/],
    ["adj-place: lexical gloss of seul (唯一)", /^adj-place:(decide\[0\]|table\[1\]\.r\[4\]\[1\])$/],
    ["accord-pp: été invariable", /^accord-pp:(decide\[0\]|walk\.steps\[1\]|rule\.pp-etre-passive\.(text|formula\[1\]|ex\[1\])|table\[0\]\.r\[0\]\[1\])$/],
    ["accord-pp: se rendre compte invariable", /^accord-pp:walk\.steps\[2\]$/],
    ["accord-pp: fait + inf invariable", /^accord-pp:(walk\.steps\[4\]|rule\.pp-fait-inf-invar\.(h|text|formula\[0\]|ex\[0\]|ex\[1\])|table\[0\]\.r\[9\]\[1\]|pitfall\[4\]\.why|pair\[2\])$/],
    ["accord-pp: essential pronominals & se rire de invariable", /^accord-pp:rule\.pp-pronominal-essential\.(text|formula\[1\]|ex\[1\])$/],
    ["accord-pp: impersonal verbs invariable", /^accord-pp:(rule\.pp-impersonal-invar\.(h|text|formula\[0\]|ex\[0\]|ex\[1\])|table\[0\]\.r\[5\]\[1\])$/],
    ["proportion: pour cent never takes -s", /^proportion:(decide\[4\]|rule\.prop-fractions-pct\.(text|formula\[1\]))$/],
  ];
  const usedWhitelist = new Set<string>();

  for (const id of BATCH_4) {
    const p = pointOf(id);
    const fields: [string, string][] = [
      ["intro", p.intro],
      ["motto", p.motto ?? ""],
      ...(p.decide ?? []).map((d, i): [string, string] => [`decide[${i}]`, d]),
      ["walk.s", p.walk?.s ?? ""],
      ["walk.z", p.walk?.z ?? ""],
      ...(p.walk?.steps ?? []).map((s, i): [string, string] => [`walk.steps[${i}]`, s.join(" ")]),
      ...p.rules.flatMap((r): [string, string][] => [
        [`rule.${r.id}.h`, r.h],
        [`rule.${r.id}.text`, r.text],
        ...(r.formula ?? []).map((f, i): [string, string] => [`rule.${r.id}.formula[${i}]`, f]),
        ...r.ex.map((e, i): [string, string] => [`rule.${r.id}.ex[${i}]`, e.join(" | ")]),
      ]),
      ...(p.tables ?? []).flatMap((t, ti): [string, string][] => [
        [`table[${ti}].title`, t.title],
        [`table[${ti}].note`, t.note ?? ""],
        ...t.rows.flatMap((row, ri) => row.map((c, ci): [string, string] => [`table[${ti}].r[${ri}][${ci}]`, c])),
      ]),
      ...(p.pitfalls ?? []).map((pf, i): [string, string] => [`pitfall[${i}].why`, pf.why]),
      ...(p.pairs ?? []).map((pr, i): [string, string] => [`pair[${i}]`, pr.d]),
    ];

    for (const [loc, txt] of fields) {
      if (ABS_RE.test(txt)) {
        const key = `${id}:${loc}`;
        const hit = ALLOWED_ABS_PATTERNS.find(([, re]) => re.test(key));
        assert.ok(hit, `Unwhitelisted absolute wording at ${key}: ${txt}`);
        usedWhitelist.add(hit[0]);
      }
      // Cross-point redlines
      assert.doesNotMatch(txt, /(?<!\*)augmenter\s+à/i, `Positive « augmenter à » forbidden at ${id}:${loc}`);
      assert.doesNotMatch(txt, /只有\s*la plupart du temps/i, `Overly narrow « 只有 la plupart du temps » at ${id}:${loc}`);
    }
  }
  for (const [label] of ALLOWED_ABS_PATTERNS) {
    assert.ok(usedWhitelist.has(label), `Stale ALLOWED_ABS_PATTERNS entry: ${label}`);
  }

  // art-gender must never contain "subjonctif" (protects GrammarViews.test.tsx due-search test)
  assert.ok(!JSON.stringify(pointOf("art-gender")).toLowerCase().includes("subjonctif"));

  // accord-pp cross-point coverage consistency with Batch 1-3 compound tense points
  const appJson = JSON.stringify(pointOf("accord-pp"));
  for (const needle of ["pp-en-invar", "pp-fait-inf-invar", "se parler"]) {
    assert.ok(appJson.includes(needle), `accord-pp must cover « ${needle} » for cross-point consistency`);
  }
});

// ---------------- Batch 5 (pronoun) ----------------

const BATCH_5 = [
  "poss-dem",
  "toniques",
  "pronoms-objet",
  "y-en",
  "pronominaux",
  "relatifs",
  "double-pronoms",
  "indefinis",
  "relatifs-composes",
] as const;

const BATCH_5_LEVELS: Record<(typeof BATCH_5)[number], "A1" | "A2" | "B1" | "B2"> = {
  "poss-dem": "A1",
  toniques: "A1",
  "pronoms-objet": "A2",
  "y-en": "A2",
  pronominaux: "A2",
  relatifs: "B1",
  "double-pronoms": "B1",
  indefinis: "B1",
  "relatifs-composes": "B2",
};

function assertLexCgram(
  word: string,
  cgrams: readonly string[],
  expectedGender: "m" | "f" | undefined,
  expectedNumber: "s" | "p" | undefined,
  ctx: string,
): void {
  const key = normLex(word);
  const hits: LexMorph[] = [];
  for (const cg of cgrams) {
    const entry = cg.startsWith("PRO:")
      ? LEXIQUE.pros.get(cg)?.get(key)
      : cg.startsWith("ADJ:")
        ? LEXIQUE.adjSub.get(cg)?.get(key)
        : cg === "ADJ"
          ? LEXIQUE.adjMeta.get(key)
          : LEXIQUE.noms.get(key);
    if (entry) hits.push(entry);
  }
  assert.ok(hits.length > 0, `${ctx}: « ${word} » not found in Lexique383 [${cgrams.join(", ")}]`);
  if (expectedGender) {
    assert.ok(
      hits.some((e) => e.g.has(expectedGender) || e.g.has("")),
      `${ctx}: « ${word} » gender mismatch (expected ${expectedGender})`,
    );
  }
  if (expectedNumber) {
    assert.ok(
      hits.some((e) => e.n.has(expectedNumber) || e.n.has("")),
      `${ctx}: « ${word} » number mismatch (expected ${expectedNumber})`,
    );
  }
}

function assertVerbInf(inf: string, ctx: string): void {
  const key = normLex(inf);
  const inConj = Object.values(conj).some((v) => !v.p && normLex(v.i) === key);
  assert.ok(inConj || LEXIQUE.verInf.has(key), `${ctx}: verb infinitive « ${inf} » missing from conj.json and Lexique383`);
}

function assertPresentForm(inf: string, person: number, actual: string, ctx: string): void {
  const hits = Object.values(conj).filter((v) => v.i === inf && !v.p);
  if (hits.length === 1) {
    assert.equal(actual, hits[0].f.pres[person], `${ctx}: ${inf} pres[${person}] mismatch vs conj.json`);
    return;
  }
  const slot = (["ind:pre:1s", "ind:pre:2s", "ind:pre:3s", "ind:pre:1p", "ind:pre:2p", "ind:pre:3p"] as const)[person];
  const forms = LEXIQUE.verForms.get(`${normLex(inf)}|${slot}`);
  assert.ok(forms?.has(normLex(actual)), `${ctx}: ${inf} ${slot} = « ${actual} » not attested in Lexique383`);
}

function assertImp2sForm(inf: string, actual: string, ctx: string): void {
  const hits = Object.values(conj).filter((v) => v.i === inf && !v.p);
  if (hits.length === 1) {
    assert.equal(actual.toLowerCase(), imperatifForm(hits[0], 1), `${ctx}: ${inf} imperatif tu mismatch vs conj.json`);
    return;
  }
  const forms = LEXIQUE.verForms.get(`${normLex(inf)}|imp:pre:2s`);
  assert.ok(forms?.has(normLex(actual)), `${ctx}: ${inf} imp:pre:2s = « ${actual} » not attested in Lexique383`);
}

const PRE_VERBAL_RANK: Record<string, number> = {
  me: 1,
  "m'": 1,
  te: 1,
  "t'": 1,
  se: 1,
  "s'": 1,
  nous: 1,
  vous: 1,
  le: 2,
  la: 2,
  les: 2,
  "l'": 2,
  lui: 3,
  leur: 3,
  y: 4,
  en: 5,
};

const IMP_AFF_RANK: Record<string, number> = {
  le: 1,
  la: 1,
  les: 1,
  moi: 2,
  toi: 2,
  "m'": 2,
  "t'": 2,
  lui: 2,
  nous: 2,
  vous: 2,
  leur: 2,
  y: 3,
  en: 4,
};

function tokenizeCliticPair(seq: string, ctx: string): [string, string] {
  const clean = seq.trim().toLowerCase();
  const tokens: string[] = [];
  for (const part of clean.split(/[\s-]+/).filter(Boolean)) {
    const elided = /^([mtsl]')([a-zà-ÿ]+)$/.exec(part);
    if (elided) {
      tokens.push(elided[1], elided[2]);
    } else {
      tokens.push(part);
    }
  }
  assert.equal(tokens.length, 2, `${ctx}: expected 2 clitic tokens in « ${seq} », got [${tokens.join(", ")}]`);
  return [tokens[0], tokens[1]];
}

function assertCliticOrder(seq: string, mode: "pre" | "imp-aff", ctx: string): void {
  const [a, b] = tokenizeCliticPair(seq, ctx);
  const rankMap = mode === "pre" ? PRE_VERBAL_RANK : IMP_AFF_RANK;
  const ra = rankMap[a];
  const rb = rankMap[b];
  assert.notEqual(ra, undefined, `${ctx}: unknown ${mode} clitic « ${a} » in « ${seq} »`);
  assert.notEqual(rb, undefined, `${ctx}: unknown ${mode} clitic « ${b} » in « ${seq} »`);
  assert.ok(ra < rb, `${ctx}: clitic order violation (${a}[${ra}] before ${b}[${rb}]) in « ${seq} »`);
  if (mode === "pre") {
    assert.ok(!(ra === 1 && rb === 3), `${ctx}: forbidden pre-verbal combo (col 1 + col 3) in « ${seq} »`);
  } else {
    assert.ok(!((a === "moi" || a === "toi") && b === "en"), `${ctx}: affirmative imperative must elide moi/toi before en in « ${seq} »`);
  }
}

for (const id of BATCH_5) {
  test(`pronoun (${id}): tiered structure, exact level, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%, pitfall/alias drill guards`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.equal(p.format, "tiered");
    assert.equal(p.category, "pronoun");
    assert.equal(p.level, BATCH_5_LEVELS[id]);
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // motto <= 60 chars, decide 2..6 steps, no {} in walk.s or pairs[].a/b
    assert.ok(p.motto && p.motto.length <= 60 && stripMarks(p.motto).length <= 60, `${id}: motto length > 60`);
    assert.ok(p.decide && p.decide.length >= 2 && p.decide.length <= 6, `${id}: decide step count out of [2, 6]`);
    if (p.walk?.s) assert.doesNotMatch(p.walk.s, /[{}]/, `${id}: walk.s contains brace marks`);
    for (const pr of p.pairs ?? []) {
      assert.doesNotMatch(pr.a, /[{}]/, `${id}: pair.a contains brace marks`);
      assert.doesNotMatch(pr.b, /[{}]/, `${id}: pair.b contains brace marks`);
    }

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
      if (pf.id) {
        assert.ok(pf.label && pf.label.trim().length > 0 && pf.label.length <= 24, `${id}: pitfall.id « ${pf.id} » needs short label (<= 24 chars)`);
        const dedicated = p.drills.filter((d) => d.g === pf.id).length;
        assert.ok(dedicated >= 3, `${id}: pitfall.id « ${pf.id} » has only ${dedicated} dedicated drills (expected >= 3)`);
      }
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // every tagAliases target must carry >= 1 drill (no 0-drill zombie target)
    for (const [alias, target] of Object.entries(p.tagAliases ?? {})) {
      const count = p.drills.filter((d) => d.g === target).length;
      assert.ok(count >= 1, `${id}: tagAlias ${alias} -> ${target} has 0 drills`);
    }

    // all 3 tiers non-empty, no ①-⑧ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich drillPatches
    const patches = (enrichA1A2[id] ?? enrichB1[id] ?? enrichB2[id])?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("pronoun tables vs Lexique383, conj.json & H_ASPIRE: poss-dem all 8 tables cell by cell", () => {
  const p = pointOf("poss-dem");
  assert.equal(p.tables!.length, 8);

  // T0: Quickref (4x3)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "主有与指示速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 4);
  for (const item of stripMarks(qr.rows[0][2]).split("、")) {
    const m = /^([a-zà-ÿ]+)\s+([a-zà-ÿœæ]+)$/i.exec(item.trim());
    assert.ok(m, `poss-dem qr R0 parse failed: ${item}`);
    assertDetNoun(m[1], m[2], `poss-dem qr R0 (${item})`, "f");
  }
  for (const item of stripMarks(qr.rows[1][2]).split("、")) {
    const m = /^(le|la|les)\s+([a-zà-ÿô]+)$/i.exec(item.trim());
    assert.ok(m, `poss-dem qr R1 parse failed: ${item}`);
    assertLexCgram(m[2], ["PRO:pos"], m[1] === "le" ? "m" : "f", "s", `poss-dem qr R1 (${item})`);
  }
  for (const item of stripMarks(qr.rows[2][2]).split("、")) {
    const m = /^(cet|ces)\s+([a-zà-ÿœæ]+)$/i.exec(item.trim());
    assert.ok(m, `poss-dem qr R2 parse failed: ${item}`);
    assertDetNoun(m[1], m[2], `poss-dem qr R2 (${item})`);
  }
  assert.match(stripMarks(qr.rows[3][2]), /^celle de /);
  assertLexCgram("celle", ["PRO:dem"], "f", "s", "poss-dem qr R3");

  // T1: Possessive adjectives (6x4)
  const possAdjTbl = p.tables!.find((t) => t.title === "主有形容词")!;
  assert.ok(possAdjTbl);
  assert.equal(possAdjTbl.rows.length, 6);
  const sgStems = ["m", "t", "s"] as const;
  const plStems = ["notre", "votre", "leur"] as const;
  possAdjTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const cells = row.slice(1).map((c) => stripMarks(c).trim());
    const expected = i < 3 ? [`${sgStems[i]}on`, `${sgStems[i]}a`, `${sgStems[i]}es`] : [plStems[i - 3], plStems[i - 3], i < 5 ? `${plStems[i - 3][0]}os` : "leurs"];
    assert.deepEqual(cells, expected, `poss-dem possAdj row ${i}`);
    for (const form of cells) {
      assertLexCgram(form, ["ADJ:pos", "PRO:pos"], undefined, undefined, `poss-dem possAdj R${i} (${form})`);
    }
  });

  // T2: ma/ta/sa -> mon/ton/son (5x3)
  const vowelTbl = p.tables!.find((t) => t.title === "ma / ta / sa 什么时候换成 mon / ton / son")!;
  assert.ok(vowelTbl);
  assert.equal(vowelTbl.rows.length, 5);
  for (const rIdx of [0, 1, 2] as const) {
    for (const item of stripMarks(vowelTbl.rows[rIdx][1]).split("、")) {
      const m = /^([a-z]+)\s+([a-zà-ÿœæ]+)$/i.exec(item.trim());
      assert.ok(m, `poss-dem vowelTbl R${rIdx} parse failed: ${item}`);
      assertDetNoun(m[1], m[2], `poss-dem vowelTbl R${rIdx} (${item})`, "f");
      if (rIdx === 1) assert.equal(startsWithFrenchVowel(m[2]) && !m[2].startsWith("h"), true);
      if (rIdx === 2) assert.equal(m[2].startsWith("h") && !isAspiratedH(m[2]) && startsWithFrenchVowel(m[2]), true);
    }
  }
  const r3m = /^(mon)\s+([a-zà-ÿ]+)\s+([a-zà-ÿ]+)$/.exec(stripMarks(vowelTbl.rows[3][1]).trim());
  assert.ok(r3m);
  assert.equal(startsWithFrenchVowel(r3m[2]) && !isAspiratedH(r3m[2]), true);
  assertAdj(r3m[2], "f", "s", "poss-dem vowelTbl R3 adj");
  assertNom(r3m[3], "f", "s", "poss-dem vowelTbl R3 noun");
  const r4m = /^(ma)\s+([a-zà-ÿ]+)\s+([a-zà-ÿ]+)$/.exec(stripMarks(vowelTbl.rows[4][1]).trim());
  assert.ok(r4m);
  assert.equal(startsWithFrenchVowel(r4m[2]), false);
  assertAdj(r4m[2], "f", "s", "poss-dem vowelTbl R4 adj");
  assertNom(r4m[3], "f", "s", "poss-dem vowelTbl R4 noun");

  // T3: Demonstrative adjectives (4x3)
  const demAdjTbl = p.tables!.find((t) => t.title === "指示形容词")!;
  assert.ok(demAdjTbl);
  assert.equal(demAdjTbl.rows.length, 4);
  const demAdjMeta: readonly [string, "m" | "f" | undefined, "s" | "p"][] = [
    ["ce", "m", "s"],
    ["cet", "m", "s"],
    ["cette", "f", "s"],
    ["ces", undefined, "p"],
  ];
  demAdjTbl.rows.forEach((row, i) => {
    const form = stripMarks(row[0]).trim();
    assert.equal(form, demAdjMeta[i][0]);
    assertLexCgram(form, ["ADJ:dem"], demAdjMeta[i][1], demAdjMeta[i][2], `poss-dem demAdj R${i}`);
    const items = stripMarks(row[2]).split("、").map((s) => s.trim());
    assert.equal(items.length, 2);
    for (const item of items) {
      const m = /^([a-z]+)\s+([a-zà-ÿœæ]+)$/i.exec(item);
      assert.ok(m, `poss-dem demAdj R${i} parse failed: ${item}`);
      assert.equal(m[1], form);
      assertDetNoun(m[1], m[2], `poss-dem demAdj R${i} (${item})`);
    }
  });

  // T4: Demonstrative pronouns (4x3)
  const demPronTbl = p.tables!.find((t) => t.title === "指示代词")!;
  assert.ok(demPronTbl);
  assert.equal(demPronTbl.rows.length, 4);
  const demPronMeta: readonly [string, "m" | "f", "s" | "p"][] = [
    ["celui", "m", "s"],
    ["celle", "f", "s"],
    ["ceux", "m", "p"],
    ["celles", "f", "p"],
  ];
  demPronTbl.rows.forEach((row, i) => {
    const form = stripMarks(row[0]).trim();
    assert.equal(form, demPronMeta[i][0]);
    assertLexCgram(form, ["PRO:dem"], demPronMeta[i][1], demPronMeta[i][2], `poss-dem demPron R${i}`);
    const ex = stripMarks(row[2]).trim();
    assert.ok(ex.startsWith(form), `poss-dem demPron R${i} example should start with ${form}: ${ex}`);
  });
  assert.equal(stripMarks(demPronTbl.rows[1][2]).trim(), `celle qui ${conjByInf("arriver").f.pres[2]}`);
  assert.equal(stripMarks(demPronTbl.rows[3][2]).trim(), `celles que tu ${conjByInf("aimer").f.pres[1]}`);

  // T5: Possessive pronouns (6x5)
  const possPronTbl = p.tables!.find((t) => t.title === "主有代词")!;
  assert.ok(possPronTbl);
  assert.equal(possPronTbl.rows.length, 6);
  const sgBases = ["mien", "tien", "sien"] as const;
  const plBases = ["nôtre", "vôtre", "leur"] as const;
  possPronTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 5);
    const cells = row.slice(1).map((c) => stripMarks(c).trim());
    const expected =
      i < 3
        ? [`le ${sgBases[i]}`, `la ${sgBases[i]}ne`, `les ${sgBases[i]}s`, `les ${sgBases[i]}nes`]
        : [`le ${plBases[i - 3]}`, `la ${plBases[i - 3]}`, `les ${plBases[i - 3]}s`, `les ${plBases[i - 3]}s`];
    assert.deepEqual(cells, expected, `poss-dem possPron row ${i}`);
    const colMeta: readonly ["m" | "f", "s" | "p"][] = [
      ["m", "s"],
      ["f", "s"],
      ["m", "p"],
      ["f", "p"],
    ];
    cells.forEach((cell, ci) => {
      const bare = cell.split(" ")[1];
      if (i === 3 || i === 4) assert.ok(bare.includes("ô"), `poss-dem possPron R${i}C${ci} must keep circumflex ô: ${cell}`);
      assertLexCgram(bare, ["PRO:pos", "ADJ:pos"], colMeta[ci][0], colMeta[ci][1], `poss-dem possPron R${i}C${ci} (${cell})`);
    });
  });

  // T6: Neutral demonstrative pronouns (3x4)
  const neutTbl = p.tables!.find((t) => t.title === "中性指示代词")!;
  assert.ok(neutTbl);
  assert.equal(neutTbl.rows.length, 3);
  for (const row of neutTbl.rows) {
    assertLexCgram(stripMarks(row[0]).trim(), ["PRO:dem"], undefined, undefined, `poss-dem neut (${row[0]})`);
  }
  assert.ok(stripMarks(neutTbl.rows[0][3]).toLowerCase().startsWith(`${imperatifForm(conjByInf("retenir"), 4)} ceci`));
  const r1v = /Cela m'([a-zà-ÿ]+)\./i.exec(stripMarks(neutTbl.rows[1][3]));
  assert.ok(r1v);
  assertPresentForm("étonner", 2, r1v[1], "poss-dem neut R1");
  const r2v = /Ça me ([a-zà-ÿî]+)\./i.exec(stripMarks(neutTbl.rows[2][3]));
  assert.ok(r2v);
  assertPresentForm("plaire", 2, r2v[1], "poss-dem neut R2");

  // T7: h muet vs h aspiré (2x3)
  const hTbl = p.tables!.find((t) => t.title === "哑音 h 与嘘音 h")!;
  assert.ok(hTbl);
  assert.equal(hTbl.rows.length, 2);
  hTbl.rows.forEach((row, rIdx) => {
    const expectAsp = rIdx === 1;
    for (const col of [1, 2] as const) {
      const items = stripMarks(row[col]).split("、").map((s) => s.trim());
      assert.equal(items.length, 2);
      for (const item of items) {
        const m = /^([a-z]+)\s+(h[a-zà-ÿœæ]+)$/i.exec(item);
        assert.ok(m, `poss-dem hTbl R${rIdx}C${col} parse failed: ${item}`);
        assertDetNoun(m[1], m[2], `poss-dem hTbl R${rIdx}C${col} (${item})`, col === 1 ? "f" : "m");
        assert.equal(isAspiratedH(m[2]), expectAsp, `poss-dem hTbl R${rIdx}C${col} h-aspiré check: ${m[2]}`);
        assert.equal(startsWithFrenchVowel(m[2]), !expectAsp, `poss-dem hTbl R${rIdx}C${col} vowel check: ${m[2]}`);
      }
    }
  });
});

test("pronoun tables vs Lexique383 & conj.json: toniques all 4 tables cell by cell", () => {
  const p = pointOf("toniques");
  assert.equal(p.tables!.length, 4);

  // T0: Quickref (9x3) — direct cell-by-cell check of subject -> tonic mapping + Lexique383
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "主语代词与重读代词速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 9);
  const expectedToniques: readonly [string, string, "m" | "f" | undefined, "s" | "p" | undefined][] = [
    ["je", "moi", undefined, "s"],
    ["tu", "toi", undefined, "s"],
    ["il", "lui", undefined, "s"],
    ["elle", "elle", "f", "s"],
    ["nous", "nous", undefined, "p"],
    ["vous", "vous", undefined, "p"],
    ["ils", "eux", "m", "p"],
    ["elles", "elles", "f", "p"],
    ["on / chacun", "soi", undefined, "s"],
  ];
  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 3);
    const subjCell = stripMarks(row[0]).trim();
    const tonic = stripMarks(row[1]).trim();
    const [expSubj, expTonic, expG, expN] = expectedToniques[i];
    assert.equal(subjCell, expSubj, `toniques qr R${i}C0 subject mismatch`);
    assert.equal(tonic, expTonic, `toniques qr R${i}C1 tonic mismatch for ${subjCell}`);
    for (const subjTok of subjCell.split("/").map((s) => s.trim())) {
      assertLexCgram(subjTok, subjTok === "chacun" ? ["PRO:ind"] : ["PRO:per"], undefined, undefined, `toniques qr R${i}C0 (${subjTok})`);
    }
    assertLexCgram(tonic, ["PRO:per"], expG, expN, `toniques qr R${i}C1 (${tonic})`);
    assert.ok(row[2].toLowerCase().includes(`{c:${tonic}}`), `toniques qr example must mark {c:${tonic}}: ${row[2]}`);
  });

  // T1: 附和与反驳四分法 (2x3)
  const respTbl = p.tables!.find((t) => t.title === "附和与反驳四分法")!;
  assert.ok(respTbl);
  assert.equal(respTbl.rows.length, 2);
  assert.ok(stripMarks(respTbl.rows[0][0]).includes(`J'${conjByInf("aimer").f.pres[0]}`));
  assert.ok(stripMarks(respTbl.rows[1][0]).includes(`n'${conjByInf("aimer").f.pres[0]} pas`));
  assert.equal(stripMarks(respTbl.rows[0][1]), "Moi aussi.");
  assert.equal(stripMarks(respTbl.rows[0][2]), "Pas moi.");
  assert.equal(stripMarks(respTbl.rows[1][1]), "Moi non plus.");
  assert.equal(stripMarks(respTbl.rows[1][2]), "Moi si.");

  // T2: à + 人 verbs (4x3)
  const aTbl = p.tables!.find((t) => t.title === "à + 人：lui / leur 还是 à + 重读代词")!;
  assert.ok(aTbl);
  assert.equal(aTbl.rows.length, 4);
  for (const rIdx of [0, 1, 2] as const) {
    const listStr = stripMarks(aTbl.rows[rIdx][0]).replace(/\s+à$/, "");
    for (const rawVerb of listStr.split("、").map((s) => s.trim())) {
      const bare = rawVerb.replace(/^(?:s'|se\s+)/i, "").split(" ")[0];
      assertVerbInf(bare, `toniques aTbl R${rIdx} (${rawVerb})`);
    }
  }
  assert.equal(stripMarks(aTbl.rows[0][2]), `Je lui ${conjByInf("téléphoner").f.pres[0]}.`);
  assert.equal(stripMarks(aTbl.rows[1][2]), `Je ${conjByInf("penser").f.pres[0]} à elle.`);
  const habM = /^Je m'([a-zà-ÿ]+) à eux\.$/.exec(stripMarks(aTbl.rows[2][2]));
  assert.ok(habM);
  assertPresentForm("habituer", 0, habM[1], "toniques aTbl R2");
  assert.equal(stripMarks(aTbl.rows[3][2]), `C'${conjByInf("être").f.pres[2]} à moi.`);

  // T3: c'est … qui (6x3) directly vs être & avoir conj.json
  const cestTbl = p.tables!.find((t) => t.title === "c'est … qui 从句的动词配合")!;
  assert.ok(cestTbl);
  assert.equal(cestTbl.rows.length, 6);
  const etrePres = conjByInf("être").f.pres;
  const avoirPres = conjByInf("avoir").f.pres;
  cestTbl.rows.forEach((row, person) => {
    for (const pr of stripMarks(row[0]).split("/").map((s) => s.trim())) {
      assertLexCgram(pr, ["PRO:per"], undefined, undefined, `toniques cestTbl R${person}`);
    }
    const lead = stripMarks(row[1]).trim();
    assert.ok(lead.startsWith(person === 5 ? "Ce sont " : "C'est "), `toniques cestTbl R${person} lead: ${lead}`);
    assert.deepEqual(extractMarkedVerbs(row[2]), [etrePres[person], avoirPres[person]], `toniques cestTbl R${person} verbs`);
  });
});

test("pronoun tables vs Lexique383 & conj.json: pronoms-objet all 3 tables cell by cell", () => {
  const p = pointOf("pronoms-objet");
  assert.equal(p.tables!.length, 3);

  // T0: Quickref (7x4) — direct cell-by-cell verification of all 7 person rows + Lexique383
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "宾语代词速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 7);
  const expectedObjQr: readonly [string, string, string, string][] = [
    ["je", "me / m'", "me / m'", "à moi"],
    ["tu", "te / t'", "te / t'", "à toi"],
    ["il", "le / l'", "lui", "à lui"],
    ["elle", "la / l'", "lui", "à elle"],
    ["nous", "nous", "nous", "à nous"],
    ["vous", "vous", "vous", "à vous"],
    ["ils / elles", "les", "leur", "à eux / à elles"],
  ];
  const checkPronTokens = (cell: string, ctx: string) => {
    for (const part of stripMarks(cell).split("/").map((s) => s.trim())) {
      const bare = part.replace(/^à\s+/, "");
      if (bare.endsWith("'")) {
        assert.ok(["m'", "t'", "l'"].includes(bare), `${ctx}: unexpected elided pronoun « ${bare} »`);
      } else {
        assertLexCgram(bare, ["PRO:per"], undefined, undefined, `${ctx} (${bare})`);
      }
    }
  };
  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const actual = row.map((cell) => stripMarks(cell).trim());
    assert.deepEqual(actual, expectedObjQr[i], `pronoms-objet qr R${i} row mismatch`);
    for (const c of [0, 1, 2, 3] as const) checkPronTokens(row[c], `pronoms-objet qr R${i}C${c}`);
  });

  // T1: Placement table (6x3)
  const placeTbl = p.tables!.find((t) => t.title === "宾语代词放在哪里？")!;
  assert.ok(placeTbl);
  assert.equal(placeTbl.rows.length, 6);
  const parler = conjByInf("parler");
  const avoir = conjByInf("avoir");
  assert.equal(stripMarks(placeTbl.rows[0][2]), `Je lui ${parler.f.pres[0]}.`);
  assert.equal(stripMarks(placeTbl.rows[1][2]), `Je lui ${avoir.f.pres[0]} ${parler.pp}.`);
  assert.equal(
    stripMarks(placeTbl.rows[2][2]),
    `Je ${conjByInf("aller").f.pres[0]} lui parler. / Je ${conjByInf("devoir").f.pres[0]} le voir.`,
  );
  assert.equal(
    stripMarks(placeTbl.rows[3][2]),
    `Je le ${conjByInf("faire").f.pres[0]} réparer. / Je les ${conjByInf("entendre").f.pres[0]} chanter.`,
  );
  const impVerbs = extractMarkedVerbs(placeTbl.rows[4][2]);
  assert.equal(impVerbs.length, 2);
  assertImp2sForm("parler", impVerbs[0], "pronoms-objet placeTbl R4 parler");
  assertImp2sForm("aider", impVerbs[1], "pronoms-objet placeTbl R4 aider");
  assert.equal(stripMarks(placeTbl.rows[5][2]), `Ne lui ${imperatifForm(parler, 1)} pas !`);

  // T2: Transitivity traps (4x4)
  const trapTbl = p.tables!.find((t) => t.title === "中文 / 英语 vs 法语：及物性错位")!;
  assert.ok(trapTbl);
  assert.equal(trapTbl.rows.length, 4);
  for (const rIdx of [0, 1, 3] as const) {
    const items = stripMarks(trapTbl.rows[rIdx][2]).split("、").map((s) => s.trim());
    assert.ok(items.length >= 9, `pronoms-objet trapTbl R${rIdx} verb list too short`);
    for (const rawVerb of items) {
      const bare = rawVerb.replace(/^(?:s'|se\s+)/i, "").split(" ")[0];
      assertVerbInf(bare, `pronoms-objet trapTbl R${rIdx} (${rawVerb})`);
    }
  }
  assert.ok(stripMarks(trapTbl.rows[2][2]).startsWith(`Tu me ${conjByInf("manquer").f.pres[1]}.`));
});

test("pronoun tables vs Lexique383 & conj.json: y-en all 3 tables cell by cell", () => {
  const p = pointOf("y-en");
  assert.equal(p.tables!.length, 3);

  // T0: Quickref (6x4)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "y 和 en 代替什么")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  const qrVerbs: readonly [string, string][] = [
    ["y", "aller"],
    ["y", "penser"],
    ["en", "parler"],
    ["en", "vouloir"],
    ["en", "avoir"],
    ["en", "venir"],
  ];
  qr.rows.forEach((row, i) => {
    const [pron, inf] = qrVerbs[i];
    assertLexCgram(pron, ["PRO:per"], undefined, undefined, `y-en qr R${i}`);
    assert.ok(row[1].includes(`{c:${pron}}`), `y-en qr R${i} col 1 missing {c:${pron}}`);
    const form = conjByInf(inf).f.pres[0];
    assert.ok(stripMarks(row[2]).includes(`J'${pron} ${form}`), `y-en qr R${i} expected J'${pron} ${form}, got ${row[2]}`);
  });
  assert.ok(stripMarks(qr.rows[0][3]).includes(`j'${conjByInf("aller").f.fut[0]}`));

  // T1: en + quantity (4x3)
  const qtyTbl = p.tables!.find((t) => t.title === "en + 数量：肯定与否定")!;
  assert.ok(qtyTbl);
  assert.equal(qtyTbl.rows.length, 4);
  const avoir = conjByInf("avoir");
  const vouloir = conjByInf("vouloir");
  assert.equal(stripMarks(qtyTbl.rows[0][1]), `Oui, j'en ${avoir.f.pres[0]} un.`);
  assert.equal(stripMarks(qtyTbl.rows[0][2]), `Non, je n'en ${avoir.f.pres[0]} pas.`);
  assert.equal(stripMarks(qtyTbl.rows[1][1]), `Oui, j'en ${avoir.f.pres[0]} deux.`);
  assert.equal(stripMarks(qtyTbl.rows[1][2]), `Non, je n'en ${avoir.f.pres[0]} pas.`);
  assert.equal(stripMarks(qtyTbl.rows[2][1]), `Oui, j'en ${vouloir.f.pres[0]} un kilo.`);
  assert.equal(stripMarks(qtyTbl.rows[2][2]), `Non, je n'en ${vouloir.f.pres[0]} aucune.`);
  assert.equal(stripMarks(qtyTbl.rows[3][1]), `Oui, il y en ${avoir.f.pres[2]} beaucoup.`);
  assert.equal(stripMarks(qtyTbl.rows[3][2]), `Non, il n'y en ${avoir.f.pres[2]} plus.`);

  // T2: le / en / y clauses (4x3)
  const clTbl = p.tables!.find((t) => t.title === "le / en / y 代替整句话与表语")!;
  assert.ok(clTbl);
  assert.equal(clTbl.rows.length, 4);
  assert.equal(stripMarks(clTbl.rows[0][1]), "le");
  assert.equal(
    stripMarks(clTbl.rows[0][2]),
    `Il ${conjByInf("partir").f.pres[2]} ? Je le ${conjByInf("savoir").f.pres[0]}. / Je le ${conjByInf("croire").f.pres[0]}.`,
  );
  assert.equal(stripMarks(clTbl.rows[1][1]), "le");
  assert.equal(stripMarks(clTbl.rows[1][2]), `Fatigués, nous le ${conjByInf("être").f.pres[3]}.`);
  assert.equal(stripMarks(clTbl.rows[2][1]), "en");
  assert.equal(
    stripMarks(clTbl.rows[2][2]),
    `Je m'en ${conjByInf("douter").f.pres[0]}. / J'en ${avoir.f.pres[0]} envie. / J'en ${conjByInf("être").f.pres[0]} sûr.`,
  );
  assert.equal(stripMarks(clTbl.rows[3][1]), "y");
  assert.equal(
    stripMarks(clTbl.rows[3][2]),
    `J'y ${conjByInf("penser").f.pres[0]}. / J'y ${conjByInf("tenir").f.pres[0]}. / Je m'y ${conjByInf("attendre").f.pres[0]}.`,
  );
});

test("pronoun tables vs conj.json & Lexique383: pronominaux both tables cell by cell (h-aspiré aware reflPrefix)", () => {
  // Confirm reflPrefix respects h aspiré vs h muet
  assert.equal(reflPrefix(2, "hâter"), "se ");
  assert.equal(reflPrefix(2, "habiller"), "s'");

  const p = pointOf("pronominaux");
  assert.equal(p.tables!.length, 2);

  // T0: se lever quickref (6x4) directly vs conj["se-lever"] + conjByInf("être")
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "se lever 的现在时与复合过去时")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  const seLever = conj["se-lever"];
  assert.ok(seLever && seLever.p === 1 && seLever.i === "lever", "conj.json must have pronominal se-lever");
  const etrePres = conjByInf("être").f.pres;
  const subjPres = ["je", "tu", "il", "nous", "vous", "ils"] as const;
  const subjPc: readonly [string, string][] = [
    ["je", `${seLever.pp}(e)`],
    ["tu", `${seLever.pp}(e)`],
    ["elle", agree(seLever.pp, true, false)],
    ["nous", agree(seLever.pp, false, true)],
    ["vous", `${seLever.pp}(e)(s)`],
    ["elles", agree(seLever.pp, true, true)],
  ];
  qr.rows.forEach((row, person) => {
    assert.equal(row.length, 4);
    const presForm = seLever.f.pres[person];
    assert.equal(stripMarks(row[1]), `${subjPres[person]} ${reflPrefix(person, presForm)}${presForm}`, `pronominaux qr pres[${person}]`);
    const [pcSubj, pcPp] = subjPc[person];
    const aux = etrePres[person];
    const reflAux = reflPrefix(person, aux);
    assert.equal(stripMarks(row[2]), `${pcSubj} ${reflAux}${aux} ${pcPp}`, `pronominaux qr pc[${person}]`);
    assert.equal(stripMarks(row[3]), `${pcSubj} ne ${reflAux}${aux} pas ${pcPp}`, `pronominaux qr neg[${person}]`);
  });

  // T1: Past participle agreement classification (6x3)
  const agrTbl = p.tables!.find((t) => t.title === "代动词过去分词配合分类")!;
  assert.ok(agrTbl);
  assert.equal(agrTbl.rows.length, 6);
  const ppChecks: readonly (readonly [string, boolean, boolean, RegExp])[] = [
    ["blesser", true, false, /Elle s'est ([a-zà-ÿ]+)\./],
    ["voir", false, true, /Ils se sont ([a-zà-ÿ]+)\./],
    ["parler", false, false, /Elles se sont ([a-zà-ÿ]+)\./],
    ["sourire", false, false, /Ils se sont ([a-zà-ÿ]+)\./],
    ["laver", false, false, /Elle s'est ([a-zà-ÿ]+) les mains\./],
    ["offrir", false, false, /Ils se sont ([a-zà-ÿ]+) des cadeaux\./],
    ["laver", true, true, /qu'elle s'est ([a-zà-ÿ]+)/],
    ["évanouir", true, false, /Elle s'est ([a-zà-ÿ]+)\./],
    ["enfuir", false, true, /Ils se sont ([a-zà-ÿ]+)\./],
    ["rendre", false, false, /Elle s'est ([a-zà-ÿ]+) compte\./],
    ["faire", false, false, /Elle s'est ([a-zà-ÿ]+) opérer\./],
  ];
  const rowIndices = [0, 0, 1, 1, 2, 2, 3, 4, 4, 5, 5] as const;
  ppChecks.forEach(([inf, fem, plur, re], k) => {
    const cell = stripMarks(agrTbl.rows[rowIndices[k]][2]);
    const m = re.exec(cell);
    assert.ok(m, `pronominaux agrTbl R${rowIndices[k]} failed to extract pp for ${inf} from « ${cell} »`);
    assertPpForm(inf, m[1], fem, plur, `pronominaux agrTbl R${rowIndices[k]} (${inf})`);
  });
});

test("pronoun tables vs Lexique383 & conj.json: relatifs quickref cell by cell", () => {
  const p = pointOf("relatifs");
  assert.equal(p.tables!.length, 1);
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "简单关系代词还原速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  const etre = conjByInf("être");
  const expectedVerbs = [
    conjByInf("habiter").f.pres[2],
    conjByInf("lire").f.pres[0],
    conjByInf("parler").f.pres[0],
    `${etre.f.pres[5]} ${agree(conjByInf("connaître").pp, false, true)}`,
    `${etre.f.pres[0]} ${conjByInf("naître").pp}`,
    `${etre.f.pres[2]} ${conjByInf("partir").pp}`,
  ];
  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const rel = stripMarks(row[2]).trim();
    assertLexCgram(rel, ["PRO:rel"], undefined, undefined, `relatifs qr R${i}`);
    assert.ok(row[3].includes(`{c:${rel}}`), `relatifs qr R${i} merged cell must highlight {c:${rel}}`);
    assert.ok(stripMarks(row[0]).includes(expectedVerbs[i]), `relatifs qr R${i} col 0 missing « ${expectedVerbs[i]} »`);
    assert.ok(stripMarks(row[3]).includes(expectedVerbs[i]), `relatifs qr R${i} col 3 missing « ${expectedVerbs[i]} »`);
  });
});

test("pronoun tables vs conj.json & clitic rank rules: double-pronoms both tables cell by cell", () => {
  const p = pointOf("double-pronoms");
  assert.equal(p.tables!.length, 2);

  // T0: Quickref (6x3)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "双宾语代词顺位速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  for (const rIdx of [0, 1, 2, 4] as const) {
    const clusters = [...qr.rows[rIdx][2].matchAll(/\{c:([^{}]+)\}/g)].map((m) => m[1]);
    assert.ok(clusters.length >= 1, `double-pronoms qr R${rIdx} missing {c:...}`);
    for (const seq of clusters) assertCliticOrder(seq, "pre", `double-pronoms qr R${rIdx}`);
  }
  // R3: affirmative imperative
  const r3Verbs = extractMarkedVerbs(qr.rows[3][2]);
  assert.deepEqual(r3Verbs.map((v) => v.toLowerCase()), [imperatifForm(conjByInf("donner"), 1), imperatifForm(conjByInf("donner"), 1)]);
  const r3Clusters = [...qr.rows[3][2].matchAll(/\{c:([^{}]+)\}/g)].map((m) => m[1]);
  assert.equal(r3Clusters.length, 2);
  for (const seq of r3Clusters) assertCliticOrder(seq, "imp-aff", "double-pronoms qr R3");
  // R5: forbidden combo rewritten with à + tonic
  assert.equal(stripMarks(qr.rows[5][2]), `Il m'${conjByInf("avoir").f.pres[2]} ${conjByInf("présenter").pp} à elle.`);

  // T1: High-frequency combo table (7x4)
  const comboTbl = p.tables!.find((t) => t.title === "高频双代词组合对照")!;
  assert.ok(comboTbl);
  assert.equal(comboTbl.rows.length, 7);
  const comboSpecs: readonly [string, number, boolean][] = [
    ["prêter", 2, true],
    ["dire", 0, true],
    ["montrer", 0, true],
    ["donner", 2, true],
    ["parler", 0, true],
    ["avoir", 2, false],
    ["aller", 2, true],
  ];
  comboTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const [inf, declPerson, hasImp] = comboSpecs[i];
    // Declarative cell (col 1)
    const declClitics = [...row[1].matchAll(/\{c:([^{}]+)\}/g)].map((m) => m[1]);
    assert.equal(declClitics.length, 1, `double-pronoms combo R${i} decl clitic count`);
    assertCliticOrder(declClitics[0], "pre", `double-pronoms combo R${i} decl`);
    const declVerbMatch = /([a-zà-ÿ]+)\.$/i.exec(stripMarks(row[1]).trim());
    assert.ok(declVerbMatch, `double-pronoms combo R${i} decl verb parse failed: ${row[1]}`);
    assertPresentForm(inf, declPerson, declVerbMatch[1], `double-pronoms combo R${i} decl verb`);

    // Affirmative imperative cell (col 2)
    if (!hasImp) {
      assert.equal(stripMarks(row[2]).trim(), "—");
    } else {
      const impVerbs = extractMarkedVerbs(row[2]);
      assert.equal(impVerbs.length, 1, `double-pronoms combo R${i} imp verb count`);
      assertImp2sForm(inf, impVerbs[0], `double-pronoms combo R${i} imp verb`);
      const impClitics = [...row[2].matchAll(/\{c:([^{}]+)\}/g)].map((m) => m[1]);
      assert.equal(impClitics.length, 1, `double-pronoms combo R${i} imp clitic count`);
      assertCliticOrder(impClitics[0], "imp-aff", `double-pronoms combo R${i} imp clitic`);
    }
  });
});

test("pronoun tables vs Lexique383 & conj.json: indefinis quickref cell by cell", () => {
  const p = pointOf("indefinis");
  assert.equal(p.tables!.length, 1);
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "不定形容词与不定代词速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 8);

  const expandParen = (tok: string): string[] => {
    const m = /^([a-zà-ÿ-]+)\(([a-zà-ÿ]+)\)([a-zà-ÿ]*)$/i.exec(tok);
    return m ? [`${m[1]}${m[3]}`, `${m[1]}${m[2]}${m[3]}`] : [tok];
  };
  const extractIndefForms = (cell: string, ctx: string): string[] => {
    let clean = stripMarks(cell).replace(/\s*\+\s*(?:单数|复数)$/, "").trim();
    if (clean.startsWith("n'importe ")) {
      assert.equal(conjByInf("importer").f.pres[2], "importe", `${ctx}: importer pres[2]`);
      clean = clean.slice("n'importe ".length).trim();
    }
    const out: string[] = [];
    for (const rawPart of clean.split("/").map((s) => s.trim())) {
      let part = rawPart;
      const artTrail = /^([a-zà-ÿ-]+)\s+(le|la|les)$/i.exec(part);
      if (artTrail) {
        part = artTrail[1];
      } else if (/^un\(e\)\s+/i.test(part)) {
        const rest = part.replace(/^un\(e\)\s+/i, "").trim();
        assert.deepEqual(expandParen("un(e)"), ["un", "une"], `${ctx}: un(e) expansion`);
        part = rest;
      } else if (/^d'/i.test(part)) {
        const rest = part.slice(2);
        assert.ok(startsWithFrenchVowel(rest), `${ctx}: d' must precede vowel-initial word « ${rest} »`);
        part = rest;
      }
      const expanded = expandParen(part);
      assert.ok(expanded.length >= 1, `${ctx}: failed to parse « ${rawPart} »`);
      for (const w of expanded) {
        assert.match(w, /^[a-zà-ÿ-]+$/i, `${ctx}: non-French token « ${w} » from « ${cell} »`);
        out.push(w);
      }
    }
    return out;
  };

  // Directly read qr.rows[r][1] (adjective col) & qr.rows[r][2] (pronoun col), expand parenthesized forms, and verify each cell in Lexique383
  const expectedIndefRows: readonly [readonly string[], readonly string[], readonly string[], readonly string[]][] = [
    [["tout", "toute", "tous", "toutes"], ["ADJ:ind", "ADJ"], ["tout", "tous", "toutes"], ["PRO:ind"]],
    [["chaque"], ["ADJ:ind"], ["chacun", "chacune"], ["PRO:ind"]],
    [["quelques"], ["ADJ:ind"], ["quelques-uns", "quelques-unes"], ["PRO:ind"]],
    [["plusieurs"], ["ADJ:ind"], ["plusieurs"], ["PRO:ind"]],
    [["certains", "certaines"], ["ADJ:ind"], ["certains", "certaines"], ["PRO:ind"]],
    [["autre", "autres"], ["ADJ"], ["autre", "autres"], ["PRO:ind"]],
    [["aucun", "aucune"], ["ADJ:ind"], ["aucun", "aucune"], ["PRO:ind"]],
    [["quel", "quelle"], ["ADJ:int"], ["qui", "quoi"], ["PRO:int"]],
  ];
  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const [expAdj, adjCgs, expPron, pronCgs] = expectedIndefRows[i];
    const actualAdj = extractIndefForms(row[1], `indefinis qr R${i}C1`);
    const actualPron = extractIndefForms(row[2], `indefinis qr R${i}C2`);
    assert.deepEqual(actualAdj, expAdj, `indefinis qr R${i}C1 forms mismatch`);
    assert.deepEqual(actualPron, expPron, `indefinis qr R${i}C2 forms mismatch`);
    for (const w of actualAdj) assertLexCgram(w, adjCgs, undefined, undefined, `indefinis qr R${i}C1 (${w})`);
    for (const w of actualPron) assertLexCgram(w, pronCgs, undefined, undefined, `indefinis qr R${i}C2 (${w})`);
  });

  const etre = conjByInf("être");
  const avoir = conjByInf("avoir");
  assert.equal(stripMarks(qr.rows[0][3]), `Ils ${etre.f.pres[5]} tous là.`);
  assert.equal(stripMarks(qr.rows[1][3]), `Chacun ${avoir.f.pres[2]} son avis.`);
  assert.equal(stripMarks(qr.rows[2][3]), `J'en ${avoir.f.pres[0]} ${conjByInf("lire").pp} quelques-uns.`);
  assert.equal(stripMarks(qr.rows[3][3]), `Plusieurs ${etre.f.pres[5]} ${agree(conjByInf("partir").pp, false, true)}.`);
  assert.equal(stripMarks(qr.rows[4][3]), `Certains ${conjByInf("refuser").f.pres[5]}.`);
  assert.equal(stripMarks(qr.rows[5][3]), `J'en ${conjByInf("vouloir").f.pres[0]} d'autres.`);
  assert.equal(stripMarks(qr.rows[6][3]), `Aucun n'${etre.f.pres[2]} ${conjByInf("venir").pp}.`);
  const choisirImp = imperatifForm(conjByInf("choisir"), 1);
  assert.ok(choisirImp);
  assert.equal(stripMarks(qr.rows[7][3]), `${choisirImp[0].toUpperCase()}${choisirImp.slice(1)} n'importe lequel.`);
  const r7Pron = /n'importe ([a-zà-ÿ]+)\.$/.exec(stripMarks(qr.rows[7][3]));
  assert.ok(r7Pron, `indefinis qr R7C3 failed to parse pronoun: ${qr.rows[7][3]}`);
  assertLexCgram(r7Pron[1], ["PRO:rel"], "m", "s", `indefinis qr R7C3 (${r7Pron[1]})`);
});

test("pronoun tables vs contraction quickref, Lexique383 & conj.json: relatifs-composes both tables cell by cell", () => {
  const p = pointOf("relatifs-composes");
  assert.equal(p.tables!.length, 2);

  // T0: 4x3 contraction matrix cross-checked directly against pointOf("contraction") quickref AND Lexique383 PRO:rel
  const contractionQr = pointOf("contraction").tables!.find((t) => t.role === "quickref")!;
  assert.ok(contractionQr);
  const cleanContr = (s: string) => stripMarks(s).replace(/（[^）]*）/g, "").trim();
  const aLe = cleanContr(contractionQr.rows[0][1]); // au
  const aLa = cleanContr(contractionQr.rows[0][2]); // à la
  const aLes = cleanContr(contractionQr.rows[0][4]); // aux
  const deLe = cleanContr(contractionQr.rows[1][1]); // du
  const deLa = cleanContr(contractionQr.rows[1][2]); // de la
  const deLes = cleanContr(contractionQr.rows[1][4]); // des

  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "复合关系代词与缩合速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 4);
  const matrixSpec: readonly [string, "m" | "f", "s" | "p", string, string, string][] = [
    ["阳单", "m", "s", "lequel", `${aLe}quel`, `${deLe}quel`],
    ["阴单", "f", "s", "laquelle", `${aLa}quelle`, `${deLa}quelle`],
    ["阳复", "m", "p", "lesquels", `${aLes}quels`, `${deLes}quels`],
    ["阴复", "f", "p", "lesquelles", `${aLes}quelles`, `${deLes}quelles`],
  ];
  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const [label, g, n, bare, aForm, deForm] = matrixSpec[i];
    assert.equal(row[0], label);
    assert.equal(stripMarks(row[1]).trim(), bare, `relatifs-composes qr R${i}C1`);
    assert.equal(stripMarks(row[2]).trim(), aForm, `relatifs-composes qr R${i}C2`);
    assert.equal(stripMarks(row[3]).trim(), deForm, `relatifs-composes qr R${i}C3`);
    assertLexCgram(bare, ["PRO:rel"], g, n, `relatifs-composes qr R${i}C1`);
    if (!aForm.includes(" ")) assertLexCgram(aForm, ["PRO:rel"], g, n, `relatifs-composes qr R${i}C2`);
    if (!deForm.includes(" ")) assertLexCgram(deForm, ["PRO:rel"], g, n, `relatifs-composes qr R${i}C3`);
  });

  // Also cross-check all 12 cells against mat-relatifs's "lequel 与 à / de 的缩合" matrix (transposed 3x4)
  const matRel = (grammar.matrices ?? []).find((m) => m.id === "mat-relatifs");
  assert.ok(matRel, "missing mat-relatifs");
  const matTbl = matRel.tables.find((t) => t.title === "lequel 与 à / de 的缩合")!;
  assert.ok(matTbl);
  qr.rows.forEach((row, i) => {
    assert.equal(stripMarks(row[1]).trim(), stripMarks(matTbl.rows[0][i + 1]).trim(), `relatifs-composes vs mat-relatifs bare col ${i}`);
    assert.equal(stripMarks(row[2]).trim(), stripMarks(matTbl.rows[1][i + 1]).trim(), `relatifs-composes vs mat-relatifs à col ${i}`);
    assert.equal(stripMarks(row[3]).trim(), stripMarks(matTbl.rows[2][i + 1]).trim(), `relatifs-composes vs mat-relatifs de col ${i}`);
  });

  // T1: ce + relative pronouns (6x4)
  const ceTbl = p.tables!.find((t) => t.title === "ce + 关系代词")!;
  assert.ok(ceTbl);
  assert.equal(ceTbl.rows.length, 6);
  const avoir = conjByInf("avoir");
  const ceRowVerbs = [
    conjByInf("inquiéter").f.pres[2],
    conjByInf("comprendre").f.pres[0],
    conjByInf("parler").f.pres[2],
    conjByInf("penser").f.imp[0],
    conjByInf("travailler").f.pres[3],
    `${avoir.f.pres[2]} ${conjByInf("démissionner").pp}`,
  ];
  ceTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    assert.ok(stripMarks(row[3]).includes(ceRowVerbs[i]), `relatifs-composes ceTbl R${i} missing « ${ceRowVerbs[i]} »`);
  });
  // Row 5 also has "a surpris" (verified against Lexique383 par:pas)
  const r5m = /a ([a-zà-ÿ]+)\.$/.exec(stripMarks(ceTbl.rows[5][3]));
  assert.ok(r5m);
  assertPpForm("surprendre", r5m[1], false, false, "relatifs-composes ceTbl R5 surpris");
});

test("pronoun batch quality guards: zero absolute wording across all fields, E2E binding, and cross-point/matrix consistency", () => {
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  // Batch 5 must have ZERO absolute wording across all fields (including pitfall.wrong/right and pairs.a/b).
  const ALLOWED_ABS_PATTERNS: readonly [label: string, re: RegExp][] = [];
  const usedWhitelist = new Set<string>();

  for (const id of BATCH_5) {
    const p = pointOf(id);
    const fields: [string, string][] = [
      ["intro", p.intro],
      ["motto", p.motto ?? ""],
      ...(p.decide ?? []).map((d, i): [string, string] => [`decide[${i}]`, d]),
      ["walk.s", p.walk?.s ?? ""],
      ["walk.z", p.walk?.z ?? ""],
      ...(p.walk?.steps ?? []).map((s, i): [string, string] => [`walk.steps[${i}]`, s.join(" ")]),
      ...p.rules.flatMap((r): [string, string][] => [
        [`rule.${r.id}.h`, r.h],
        [`rule.${r.id}.text`, r.text],
        ...(r.formula ?? []).map((f, i): [string, string] => [`rule.${r.id}.formula[${i}]`, f]),
        ...r.ex.map((e, i): [string, string] => [`rule.${r.id}.ex[${i}]`, e.join(" | ")]),
      ]),
      ...(p.tables ?? []).flatMap((t, ti): [string, string][] => [
        [`table[${ti}].title`, t.title],
        [`table[${ti}].note`, t.note ?? ""],
        ...t.rows.flatMap((row, ri) => row.map((c, ci): [string, string] => [`table[${ti}].r[${ri}][${ci}]`, c])),
      ]),
      ...(p.pitfalls ?? []).flatMap((pf, i): [string, string][] => [
        [`pitfall[${i}].wrong`, pf.wrong],
        [`pitfall[${i}].right`, pf.right],
        [`pitfall[${i}].why`, pf.why],
      ]),
      ...(p.pairs ?? []).flatMap((pr, i): [string, string][] => [
        [`pair[${i}].a`, pr.a],
        [`pair[${i}].b`, pr.b],
        [`pair[${i}].d`, pr.d],
      ]),
    ];

    for (const [loc, txt] of fields) {
      if (ABS_RE.test(txt)) {
        const key = `${id}:${loc}`;
        const hit = ALLOWED_ABS_PATTERNS.find(([, re]) => re.test(key));
        assert.ok(hit, `Unwhitelisted absolute wording at ${key}: ${txt}`);
        usedWhitelist.add(hit[0]);
      }
    }

    // Protect due-search tests: none of the 9 pronoun points should mention literal "subjonctif"
    assert.ok(!JSON.stringify(p).toLowerCase().includes("subjonctif"), `${id}: unexpected literal "subjonctif"`);

    // Forbid raw Markdown bold (**) and circled digits (①-⑩) across every text field of batch 5 points
    const scanForbiddenSyntax = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        assert.doesNotMatch(node, /\*\*/, `${path}: raw Markdown bold ** is not rendered by MixedGrammarText`);
        assert.doesNotMatch(node, /[①-⑩]/, `${path}: circled digit ①-⑩ must not appear in batch 5`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => scanForbiddenSyntax(v, `${path}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) scanForbiddenSyntax(v, `${path}.${k}`);
      }
    };
    scanForbiddenSyntax(p, id);
  }
  for (const [label] of ALLOWED_ABS_PATTERNS) {
    assert.ok(usedWhitelist.has(label), `Stale ALLOWED_ABS_PATTERNS entry: ${label}`);
  }

  // E2E CI gate deep-link & title binding for double-pronoms
  const dp = pointOf("double-pronoms");
  assert.equal(dp.tagAliases?.r1, "dp-imperatif-aff");
  assert.ok(dp.title.includes("两个宾语代词"), `double-pronoms title must keep « 两个宾语代词 »: ${dp.title}`);

  // Cross-point & matrix consistency checks
  const impJson = JSON.stringify(pointOf("imperatif"));
  const appJson = JSON.stringify(pointOf("accord-pp"));
  const yEnJson = JSON.stringify(pointOf("y-en"));
  const pronJson = JSON.stringify(pointOf("pronominaux"));
  const rcJson = JSON.stringify(pointOf("relatifs-composes"));
  const dpJson = JSON.stringify(dp);
  const artNuancesJson = JSON.stringify(pointOf("articles-nuances"));

  assert.ok(impJson.includes("moi-toi-en") && dpJson.includes("dp-imp-men-ten"), "imperatif ↔ double-pronoms m'en/t'en alignment");
  assert.ok(impJson.includes("tu-keep-s-y-en") && yEnJson.includes("yen-imperatif-s"), "imperatif ↔ y-en tu -s alignment");
  assert.ok(appJson.includes("pp-en-invar") && yEnJson.includes("en-no-pp-agree"), "accord-pp ↔ y-en en invariable alignment");
  assert.ok(appJson.includes("pp-fait-inf-invar") && pronJson.includes("pron-se-faire-invar"), "accord-pp ↔ pronominaux se faire + inf alignment");
  assert.ok(artNuancesJson.includes("art-body-and-price") && pronJson.includes("pron-body-def") && JSON.stringify(pointOf("poss-dem")).includes("poss-body-def"), "articles-nuances ↔ poss-dem ↔ pronominaux body-part alignment");

  const matMap = new Map((grammar.matrices ?? []).map((m) => [m.id, JSON.stringify(m)]));
  for (const matId of ["mat-pronoms-ordre", "mat-relatifs", "mat-accord-pp", "mat-passif-causatif"]) {
    assert.ok(matMap.has(matId), `missing reference matrix ${matId}`);
  }
  assert.ok(matMap.get("mat-relatifs")!.includes("duquel") && rcJson.includes("rc-prep-phrase-duquel"), "mat-relatifs ↔ relatifs-composes prep+de alignment");
  assert.ok(matMap.get("mat-pronoms-ordre")!.includes("m'y") && dpJson.includes("dp-imp-my-ty-rare"), "mat-pronoms-ordre ↔ double-pronoms m'y/t'y alignment");
});

// ---------------- Batch 6 (syntax-1) ----------------

const BATCH_6 = [
  "negation",
  "cest-ilest",
  "passif",
  "interrogation",
  "restriction",
  "passif-autres",
  "negation-nuances",
] as const;

const BATCH_6_LEVELS: Record<(typeof BATCH_6)[number], "A1" | "B1" | "B2"> = {
  negation: "A1",
  "cest-ilest": "A1",
  passif: "B1",
  interrogation: "B1",
  restriction: "B1",
  "passif-autres": "B2",
  "negation-nuances": "B2",
};

function assertNeElision(neTok: string, nextWord: string, ctx: string): void {
  const shouldElide = startsWithFrenchVowel(nextWord) && !isAspiratedH(nextWord);
  assert.equal(
    neTok.toLowerCase(),
    shouldElide ? "n'" : "ne",
    `${ctx}: expected « ${shouldElide ? "n'" : "ne"} » before « ${nextWord} », got « ${neTok} »`,
  );
}

function assertInversionT(verb: string, pron: string, actualToken: string, ctx: string): void {
  const p = pron.toLowerCase();
  const isThirdSg = p === "il" || p === "elle" || p === "on";
  const needsT = isThirdSg && /[eac]$/i.test(verb);
  const expected = needsT ? `${verb}-t-${pron}` : `${verb}-${pron}`;
  assert.equal(actualToken.toLowerCase(), expected.toLowerCase(), `${ctx}: inversion spelling mismatch`);
  if (isThirdSg && /[td]$/i.test(verb)) {
    assert.ok(!actualToken.toLowerCase().includes("-t-"), `${ctx}: verb ending in -t/-d must not insert -t-: ${actualToken}`);
  }
}

for (const id of BATCH_6) {
  test(`syntax-1 (${id}): tiered structure, exact level, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%, alias drill guard`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.equal(p.format, "tiered");
    assert.equal(p.category, "syntax");
    assert.equal(p.level, BATCH_6_LEVELS[id]);
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // motto <= 60 chars, decide 2..6 steps, no {} in walk.s or pairs[].a/b
    assert.ok(p.motto && p.motto.length <= 60 && stripMarks(p.motto).length <= 60, `${id}: motto length > 60`);
    assert.ok(p.decide && p.decide.length >= 2 && p.decide.length <= 6, `${id}: decide step count out of [2, 6]`);
    if (p.walk?.s) assert.doesNotMatch(p.walk.s, /[{}]/, `${id}: walk.s contains brace marks`);
    for (const pr of p.pairs ?? []) {
      assert.doesNotMatch(pr.a, /[{}]/, `${id}: pair.a contains brace marks`);
      assert.doesNotMatch(pr.b, /[{}]/, `${id}: pair.b contains brace marks`);
    }

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // every tagAliases target must carry >= 1 drill (no 0-drill zombie target)
    for (const [alias, target] of Object.entries(p.tagAliases ?? {})) {
      const count = p.drills.filter((d) => d.g === target).length;
      assert.ok(count >= 1, `${id}: tagAlias ${alias} -> ${target} has 0 drills`);
    }

    // all 3 tiers non-empty, no ①-⑧ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich drillPatches
    const patches = (enrichA1A2[id] ?? enrichB1[id] ?? enrichB2[id])?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("syntax-1 tables vs conj.json & Lexique383: negation both tables cell by cell", () => {
  const p = pointOf("negation");
  assert.equal(p.tables!.length, 2);

  // T0: Quickref (7x5) — verify simple tense, compound tense (pre-pp vs post-pp), infinitive (pre-inf vs post-inf), elision, and conj.json forms
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "否定词位置速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 7);
  const etre = conjByInf("être");
  const avoir = conjByInf("avoir");

  const qrSpecs: readonly {
    neg2: string;
    pos: "pre" | "post";
    person: number;
    inf: string;
    aux: "avoir" | "être";
    tailSimple?: string;
    tailComp?: string;
    tailInf?: string;
  }[] = [
    { neg2: "pas", pos: "pre", person: 0, inf: "sortir", aux: "être" },
    { neg2: "jamais", pos: "pre", person: 2, inf: "mentir", aux: "avoir" },
    { neg2: "plus", pos: "pre", person: 2, inf: "travailler", aux: "avoir" },
    { neg2: "rien", pos: "pre", person: 0, inf: "voir", aux: "avoir" },
    { neg2: "personne", pos: "post", person: 0, inf: "voir", aux: "avoir" },
    { neg2: "aucune", pos: "post", person: 0, inf: "avoir", aux: "avoir", tailSimple: " idée", tailComp: " réponse", tailInf: " idée" },
    { neg2: "nulle part", pos: "post", person: 0, inf: "aller", aux: "être" },
  ];

  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 5);
    const sp = qrSpecs[i];
    const v = conjByInf(sp.inf);
    const auxForm = (sp.aux === "être" ? etre : avoir).f.pres[sp.person];

    // Col 2: simple tense
    const simpleClean = stripMarks(row[2]).trim();
    const sm = /^(Je|Il|Elle)\s+(ne\s+|n')([a-zà-ÿ]+)\s+(.+)\.$/.exec(simpleClean);
    assert.ok(sm, `negation qr R${i}C2 parse failed: ${simpleClean}`);
    assert.equal(PERSON_BY_SUBJ[sm[1].toLowerCase()], sp.person);
    assertNeElision(sm[2].trim(), sm[3], `negation qr R${i}C2`);
    assert.equal(sm[3], v.f.pres[sp.person], `negation qr R${i}C2 verb mismatch`);
    assert.equal(sm[4], `${sp.neg2}${sp.tailSimple ?? ""}`, `negation qr R${i}C2 neg2 mismatch`);

    // Col 3: compound tense (pre-pp vs post-pp ordering directly checked on actual cell)
    const compClean = stripMarks(row[3]).trim();
    const cm = /^(Je|Il|Elle)\s+(ne\s+|n')([a-zà-ÿ]+)\s+(.+)\.$/.exec(compClean);
    assert.ok(cm, `negation qr R${i}C3 parse failed: ${compClean}`);
    assertNeElision(cm[2].trim(), cm[3], `negation qr R${i}C3`);
    assert.equal(cm[3], auxForm, `negation qr R${i}C3 aux mismatch`);
    const expectedCompRest =
      sp.pos === "pre" ? `${sp.neg2} ${v.pp}` : `${v.pp} ${sp.neg2}${sp.tailComp ?? ""}`;
    assert.equal(cm[4], expectedCompRest, `negation qr R${i}C3 order mismatch`);

    // Col 4: infinitive (pre-inf vs post-inf ordering directly checked on actual cell)
    const infClean = stripMarks(row[4]).trim();
    if (sp.pos === "pre") {
      assert.equal(infClean, `ne ${sp.neg2} ${sp.inf}`, `negation qr R${i}C4 pre-inf order`);
    } else {
      const im = /^(ne\s+|n')([a-zà-ÿ]+)\s+(.+)$/.exec(infClean);
      assert.ok(im, `negation qr R${i}C4 parse failed: ${infClean}`);
      assertNeElision(im[1].trim(), im[2], `negation qr R${i}C4`);
      assert.equal(im[2], sp.inf, `negation qr R${i}C4 inf mismatch`);
      assert.equal(im[3], `${sp.neg2}${sp.tailInf ?? ""}`, `negation qr R${i}C4 post-inf order`);
    }
    assertVerbInf(sp.inf, `negation qr R${i} inf`);
  });

  // T1: Pronoun + negation order table (5x3)
  const pronTbl = p.tables!.find((t) => t.title === "代词与否定的语序")!;
  assert.ok(pronTbl);
  assert.equal(pronTbl.rows.length, 5);
  const voir = conjByInf("voir");
  assert.equal(stripMarks(pronTbl.rows[0][2]), `Je ne le ${voir.f.pres[0]} pas.`);
  assert.equal(stripMarks(pronTbl.rows[1][2]), `Je ne l'${avoir.f.pres[0]} pas ${voir.pp}.`);
  assert.equal(stripMarks(pronTbl.rows[2][2]), `Je ${conjByInf("préférer").f.pres[0]} ne pas le ${voir.i}.`);
  assert.equal(stripMarks(pronTbl.rows[3][2]), `Je ne ${conjByInf("aller").f.pres[0]} pas le ${voir.i}.`);
  assert.equal(stripMarks(pronTbl.rows[4][2]), `Ne le ${imperatifForm(conjByInf("regarder"), 1)} pas !`);
});

test("syntax-1 tables vs conj.json & Lexique383: cest-ilest all 3 tables cell by cell", () => {
  const p = pointOf("cest-ilest");
  assert.equal(p.tables!.length, 3);
  const etre = conjByInf("être");
  const avoir = conjByInf("avoir");
  const faire = conjByInf("faire");

  // T0: Quickref (6x4)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "c'est / il est / il y a / il fait 速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 6);
  assert.equal(stripMarks(qr.rows[0][3]), `Il y ${avoir.f.pres[2]} un chat dans le jardin.`);
  assertDetNoun("un", "chat", "cest-ilest qr R0");
  assert.equal(stripMarks(qr.rows[1][3]), `C'${etre.f.pres[2]} le chat de Marie.`);
  assert.equal(stripMarks(qr.rows[2][3]), `Il ${etre.f.pres[2]} noir et blanc.`);
  assertAdj("noir", "m", "s", "cest-ilest qr R2 noir");
  assertAdj("blanc", "m", "s", "cest-ilest qr R2 blanc");
  const r3m = /^(Les)\s+([a-zà-ÿ]+),\s+c'est\s+([a-zà-ÿ]+)\.$/.exec(stripMarks(qr.rows[3][3]));
  assert.ok(r3m, `cest-ilest qr R3 parse failed: ${qr.rows[3][3]}`);
  assertDetNoun(r3m[1], r3m[2], "cest-ilest qr R3");
  assertAdj(r3m[3], "m", "s", "cest-ilest qr R3 masc sg comment adj");
  assert.equal(stripMarks(qr.rows[4][3]), `Il ${etre.f.pres[2]} midi.`);
  assert.equal(stripMarks(qr.rows[5][3]), `Il ${faire.f.pres[2]} beau.`);

  // T1: Job & nationality (6x3)
  const jobTbl = p.tables!.find((t) => t.title === "职业和国籍：加不加冠词")!;
  assert.ok(jobTbl);
  assert.equal(jobTbl.rows.length, 6);
  assert.equal(stripMarks(jobTbl.rows[0][1]), `Il ${etre.f.pres[2]} médecin.`);
  assert.equal(stripMarks(jobTbl.rows[1][1]), `C'${etre.f.pres[2]} un médecin.`);
  assert.equal(stripMarks(jobTbl.rows[2][1]), `C'${etre.f.pres[2]} un excellent médecin.`);
  assertAdj("excellent", "m", "s", "cest-ilest jobTbl R2");
  assert.equal(stripMarks(jobTbl.rows[3][1]), `C'${etre.f.pres[2]} le médecin de ma mère.`);
  assert.equal(stripMarks(jobTbl.rows[4][1]), `Il ${etre.f.pres[2]} professeur de maths.`);
  const r5 = stripMarks(jobTbl.rows[5][1]);
  assert.equal(r5, `Elle ${etre.f.pres[2]} française. / C'${etre.f.pres[2]} une Française.`);
  assertAdj("française", "f", "s", "cest-ilest jobTbl R5 adj");
  assertNom("française", "f", "s", "cest-ilest jobTbl R5 noun");

  // T2: Adj + infinitive de vs à (3x4)
  const infTbl = p.tables!.find((t) => t.title === "形容词 + 不定式：de 还是 à")!;
  assert.ok(infTbl);
  assert.equal(infTbl.rows.length, 3);
  assertVerbInf("traduire", "cest-ilest infTbl traduire");
  assert.equal(stripMarks(infTbl.rows[0][3]), `Il ${etre.f.pres[2]} difficile de traduire ce texte.`);
  assert.equal(stripMarks(infTbl.rows[1][3]), `Ce texte ? C'${etre.f.pres[2]} difficile à traduire.`);
  assert.equal(stripMarks(infTbl.rows[2][3]), `C'${etre.f.pres[2]} difficile de traduire ce texte.`);
});

test("syntax-1 tables vs conj.json: passif 7-row tense quickref cell by cell", () => {
  const p = pointOf("passif");
  assert.equal(p.tables!.length, 1);
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "被动语态各时态速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 7);

  const publier = conjByInf("publier");
  const etre = conjByInf("être");
  const avoir = conjByInf("avoir");
  const aller = conjByInf("aller");

  const expectedRows: readonly [string, string][] = [
    [`On ${publier.f.pres[2]} le rapport.`, `Le rapport ${etre.f.pres[2]} ${publier.pp}.`],
    [`On ${avoir.f.pres[2]} ${publier.pp} le rapport.`, `Le rapport ${avoir.f.pres[2]} ${etre.pp} ${publier.pp}.`],
    [`On ${publier.f.imp[2]} le rapport.`, `Le rapport ${etre.f.imp[2]} ${publier.pp}.`],
    [`On ${publier.f.fut[2]} le rapport.`, `Le rapport ${etre.f.fut[2]} ${publier.pp}.`],
    [`On ${publier.f.cond[2]} le rapport.`, `Le rapport ${etre.f.cond[2]} ${publier.pp}.`],
    [`Il faut qu'on ${publier.f.subj[2]} le rapport.`, `Il faut que le rapport ${etre.f.subj[2]} ${publier.pp}.`],
    [`On ${aller.f.pres[2]} ${publier.i} le rapport.`, `Le rapport ${aller.f.pres[2]} ${etre.i} ${publier.pp}.`],
  ];
  qr.rows.forEach((row, i) => {
    assert.equal(row.length, 3);
    assert.equal(stripMarks(row[1]).trim(), expectedRows[i][0], `passif qr R${i} active mismatch`);
    assert.equal(stripMarks(row[2]).trim(), expectedRows[i][1], `passif qr R${i} passive mismatch`);
  });
});

test("syntax-1 tables vs conj.json & Lexique383: passif-autres both tables cell by cell", () => {
  const p = pointOf("passif-autres");
  assert.equal(p.tables!.length, 2);
  const etre = conjByInf("être");
  const avoir = conjByInf("avoir");

  // T0: Quickref (5x4)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "被动替代结构速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 5);
  assert.equal(stripMarks(qr.rows[0][3]), `On ${avoir.f.pres[2]} ${conjByInf("voler").pp} ma voiture.`);
  assert.equal(qr.rows[1][2], "不能带 par + 施事");
  assert.equal(stripMarks(qr.rows[1][3]), `Ce vin se ${conjByInf("boire").f.pres[2]} frais.`);
  assert.equal(stripMarks(qr.rows[2][3]), `Elle s'${etre.f.pres[2]} ${conjByInf("faire").pp} couper les cheveux.`);
  assert.equal(stripMarks(qr.rows[3][3]), `Il s'${etre.f.pres[2]} ${conjByInf("laisser").pp} convaincre.`);
  assert.equal(stripMarks(qr.rows[4][3]), `Elle s'${etre.f.pres[2]} ${conjByInf("voir").pp} refuser un visa.`);

  // T1: High-frequency pronominal passives (7x3)
  const prTbl = p.tables!.find((t) => t.title === "代动式被动的高频说法")!;
  assert.ok(prTbl);
  assert.equal(prTbl.rows.length, 7);
  const expectedVerbs: readonly [readonly string[], string][] = [
    [["vendre"], `Ce livre se ${conjByInf("vendre").f.pres[2]} bien.`],
    [["dire"], `Ça ne se ${conjByInf("dire").f.pres[2]} pas en français.`],
    [["manger", "boire"], `Ce vin se ${conjByInf("boire").f.pres[2]} frais.`],
    [
      ["prononcer", "écrire"],
      `Ce nom se ${conjByInf("prononcer").f.pres[2]} facilement. / Ce mot s'${conjByInf("écrire").f.pres[2]} avec deux l.`,
    ],
    [["voir"], `Ça se ${conjByInf("voir").f.pres[2]} tout de suite.`],
    [["faire"], `Ça ne se ${conjByInf("faire").f.pres[2]} pas !`],
    [["trouver"], `La gare se ${conjByInf("trouver").f.pres[2]} au centre.`],
  ];
  prTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 3);
    const [infs, expectedEx] = expectedVerbs[i];
    const parts = stripMarks(row[0]).split("/").map((s) => s.trim());
    assert.equal(parts.length, infs.length, `passif-autres prTbl R${i}C0 count`);
    parts.forEach((part, j) => {
      const m = /^(se\s+|s')([a-zà-ÿ]+)$/i.exec(part);
      assert.ok(m, `passif-autres prTbl R${i}C0 parse failed: ${part}`);
      assert.equal(m[2], infs[j]);
      assert.equal(m[1], reflPrefix(2, m[2]), `passif-autres prTbl R${i}C0 refl elision for ${m[2]}`);
      assertVerbInf(m[2], `passif-autres prTbl R${i}C0`);
    });
    assert.equal(stripMarks(row[2]).trim(), expectedEx, `passif-autres prTbl R${i}C2 mismatch`);
  });
});

test("syntax-1 tables vs conj.json, contraction, relatifs-composes & Lexique383: interrogation all 4 tables cell by cell", () => {
  const p = pointOf("interrogation");
  assert.equal(p.tables!.length, 4);
  const noun = p.tables!.find(t => t.title === "名词主语倒装：复合还是简单")!;
  assert.equal(noun.tag, "int-inv-noun-complex");
  assert.deepEqual(noun.headers, ["情形", "强度", "例句", "说明"]);
  assert.deepEqual(noun.rows, [
    ["是非问、原因问、动词后带直宾名词","必须复合倒装","Paul {v:vient-il} ? · Pourquoi Léa {v:part-elle} ? · Où Marie {v:a-t-elle} acheté ce livre ?","用代词复指前面的名词"],
    ["系词后仍有描述成分，或动词带间宾、状语","推荐复合倒装","Quand le musée {v:sera-t-il} ouvert ?","复指有助于避免修饰关系不清"],
    ["où 等后不带补足语","两者皆可（简单倒装更自然）","Où {v:habite} ton frère ?","名词也可留在动词前再用代词复指"],
    ["que 作宾语或疑问词表示身份、性质","只能简单倒装","Que {v:fait} Paul ? · Qui {v:sont} ces gens ?","动词随真正的主语变化"],
    ["疑问成分作主语","不倒装","Quel train {v:dessert} Lyon ?","车次是 dessert 的主语"],
    ["把握不准","改用 est-ce que","Où {k:est-ce que} ton frère habite ?","名词留在动词前即可"],
  ]);
  const verbs = extractMarkedVerbs(noun.rows[0][2]);
  assert.equal(verbs.length, 3);
  assertInversionT(conjByInf("venir").f.pres[2], "il", verbs[0], "Paul vient-il");
  assertInversionT(conjByInf("partir").f.pres[2], "elle", verbs[1], "Léa part-elle");
  assertInversionT(conjByInf("avoir").f.pres[2], "elle", verbs[2], "Marie a-t-elle");

  // T0: Quickref (5x3)
  const qr = p.tables!.find((t) => t.role === "quickref" && t.title === "问人、问物的疑问代词速查表")!;
  assert.ok(qr);
  assert.equal(qr.rows.length, 5);
  assert.equal(stripMarks(qr.rows[0][1]), `Qui / Qui est-ce qui ${conjByInf("venir").f.pres[2]} ?`);
  assert.equal(
    stripMarks(qr.rows[0][2]),
    `Qu'est-ce qui se ${conjByInf("passer").f.pres[2]} ? / Que se ${conjByInf("passer").f.pres[2]}-t-il ?（正式）`,
  );
  assert.equal(stripMarks(qr.rows[1][1]), `Qui ${conjByInf("voir").f.pres[1]}-tu ? / Qui est-ce que tu ${conjByInf("voir").f.pres[1]} ?`);
  assert.equal(stripMarks(qr.rows[1][2]), `Que ${conjByInf("faire").f.pres[1]}-tu ? / Qu'est-ce que tu ${conjByInf("faire").f.pres[1]} ?`);
  assert.equal(stripMarks(qr.rows[2][1]), `À qui ${conjByInf("parler").f.pres[1]}-tu ?`);
  assert.equal(stripMarks(qr.rows[2][2]), `De quoi ${conjByInf("parler").f.pres[4]}-vous ?`);
  assert.equal(stripMarks(qr.rows[3][1]), `Tu ${conjByInf("voir").f.pres[1]} qui ?`);
  assert.equal(stripMarks(qr.rows[3][2]), `Tu ${conjByInf("faire").f.pres[1]} quoi ?`);
  assert.equal(stripMarks(qr.rows[4][1]), `Je me ${conjByInf("demander").f.pres[0]} qui ${conjByInf("venir").f.pres[2]}.`);
  assert.equal(
    stripMarks(qr.rows[4][2]),
    `Je me ${conjByInf("demander").f.pres[0]} ce qui se ${conjByInf("passer").f.pres[2]} / ce que tu ${conjByInf("faire").f.pres[1]}.`,
  );

  // T1: 9-row inversion table — direct cell-by-cell check with algorithmic -t- verification
  const invTbl = p.tables!.find((t) => t.title === "疑问倒装规则与特例速查表")!;
  assert.ok(invTbl);
  assert.equal(invTbl.rows.length, 9);

  // R0: -e / -a / -c + il/elle/on -> -t-
  const r0Verbs = extractMarkedVerbs(invTbl.rows[0][2]);
  assert.equal(r0Verbs.length, 3, `interrogation invTbl R0 expected 3 marked inversions: ${invTbl.rows[0][2]}`);
  assertInversionT(conjByInf("parler").f.pres[2], "elle", r0Verbs[0], "interrogation invTbl R0 parler");
  assertInversionT(conjByInf("avoir").f.pres[2], "il", r0Verbs[1], "interrogation invTbl R0 avoir");
  assertInversionT(conjByInf("convaincre").f.pres[2], "il", r0Verbs[2], "interrogation invTbl R0 convaincre");
  assert.ok(stripMarks(invTbl.rows[0][2]).includes(`A-t-il ${conjByInf("répondre").pp}`), "interrogation invTbl R0 répondu");

  // R1: -t / -d + il/elle/on -> no -t-
  const r1Verbs = extractMarkedVerbs(invTbl.rows[1][2]);
  assert.equal(r1Verbs.length, 2);
  assertInversionT(conjByInf("venir").f.pres[2], "il", r1Verbs[0], "interrogation invTbl R1 venir");
  assertInversionT(conjByInf("prendre").f.pres[2], "elle", r1Verbs[1], "interrogation invTbl R1 prendre");

  // R2: Puis-je (pouvoir 1s special form)
  const r2Verbs = extractMarkedVerbs(invTbl.rows[2][2]);
  assert.deepEqual(r2Verbs, ["Puis-je"]);
  assert.ok(LEXIQUE.verForms.get("pouvoir|ind:pre:1s")?.has("puis"), "Lexique383 must attest pouvoir ind:pre:1s = puis");
  assertVerbInf("entrer", "interrogation invTbl R2 entrer");

  // R3: je + monosyllabic present
  const r3Verbs = extractMarkedVerbs(invTbl.rows[3][2]);
  assert.equal(r3Verbs.length, 2);
  assertInversionT(conjByInf("avoir").f.pres[0], "je", r3Verbs[0], "interrogation invTbl R3 avoir");
  assertInversionT(conjByInf("devoir").f.pres[0], "je", r3Verbs[1], "interrogation invTbl R3 devoir");

  // R4: je + conditionnel
  const r4Verbs = extractMarkedVerbs(invTbl.rows[4][2]);
  assert.equal(r4Verbs.length, 2);
  assertInversionT(conjByInf("pouvoir").f.cond[0], "je", r4Verbs[0], "interrogation invTbl R4 pouvoir cond");
  assertInversionT(conjByInf("faire").f.cond[0], "je", r4Verbs[1], "interrogation invTbl R4 faire cond");
  assertVerbInf("aider", "interrogation invTbl R4 aider");

  // R5: Noun subject complex inversion
  const r5Verbs = extractMarkedVerbs(invTbl.rows[5][2]);
  assert.equal(r5Verbs.length, 1);
  assertInversionT(conjByInf("prendre").f.pres[2], "elle", r5Verbs[0], "interrogation invTbl R5 prendre");

  // R6: Noun subject simple inversion
  const r6Verbs = extractMarkedVerbs(invTbl.rows[6][2]);
  assert.deepEqual(r6Verbs, [conjByInf("habiter").f.pres[2], conjByInf("faire").f.pres[2]]);

  // R7: Compound tense inversion
  const r7Verbs = extractMarkedVerbs(invTbl.rows[7][2]);
  assert.equal(r7Verbs.length, 1);
  assertInversionT(conjByInf("être").f.pres[2], "elle", r7Verbs[0], "interrogation invTbl R7 être");
  assert.ok(
    stripMarks(invTbl.rows[7][2]).endsWith(`${agree(conjByInf("arriver").pp, true, false)} ?`),
    `interrogation invTbl R7 pp agreement: ${invTbl.rows[7][2]}`,
  );

  // R8: Negation + object pronouns + inversion
  const r8Verbs = extractMarkedVerbs(invTbl.rows[8][2]);
  assert.equal(r8Verbs.length, 1);
  assertInversionT(conjByInf("avoir").f.pres[4], "vous", r8Verbs[0], "interrogation invTbl R8 avoir");
  assert.equal(stripMarks(invTbl.rows[8][2]), `Ne lui en ${conjByInf("avoir").f.pres[4]}-vous pas ${conjByInf("parler").pp} ?`);
  assertCliticOrder("lui en", "pre", "interrogation invTbl R8 clitic order");

  // T2: lequel contraction matrix (4x4) cross-checked against contraction quickref, relatifs-composes quickref, and Lexique383
  const leqTbl = p.tables!.find((t) => t.title === "lequel 与 à / de 的缩合")!;
  const rcQr = pointOf("relatifs-composes").tables!.find((t) => t.role === "quickref")!;
  assert.ok(leqTbl && rcQr);
  assert.equal(leqTbl.rows.length, 4);
  const gMeta: readonly ["m" | "f", "s" | "p"][] = [
    ["m", "s"],
    ["f", "s"],
    ["m", "p"],
    ["f", "p"],
  ];
  leqTbl.rows.forEach((row, i) => {
    assert.equal(row.length, 4);
    const [g, n] = gMeta[i];
    for (let c = 0; c < 4; c++) {
      assert.equal(
        stripMarks(row[c]).trim(),
        stripMarks(rcQr.rows[i][c]).trim(),
        `interrogation lequel R${i}C${c} must match relatifs-composes quickref`,
      );
    }
    const bare = stripMarks(row[1]).trim();
    const aForm = stripMarks(row[2]).trim();
    const deForm = stripMarks(row[3]).trim();
    assertLexCgram(bare, ["PRO:rel", "PRO:int"], g, n, `interrogation lequel R${i}C1`);
    if (!aForm.includes(" ")) assertLexCgram(aForm, ["PRO:rel", "PRO:int"], g, n, `interrogation lequel R${i}C2`);
    if (!deForm.includes(" ")) assertLexCgram(deForm, ["PRO:rel", "PRO:int"], g, n, `interrogation lequel R${i}C3`);
  });
});

test("syntax-1 tables vs conj.json & Lexique383: restriction & negation-nuances tables cell by cell", () => {
  // 1. restriction quickref (4x4)
  const rest = pointOf("restriction");
  assert.equal(rest.tables!.length, 1);
  const rQr = rest.tables!.find((t) => t.role === "quickref" && t.title === "ne … que、ne … pas、ni … ni 速查表")!;
  assert.ok(rQr);
  assert.equal(rQr.rows.length, 4);
  const boire3 = conjByInf("boire").f.pres[2];
  const aimer3 = conjByInf("aimer").f.pres[2];
  assert.equal(stripMarks(rQr.rows[0][3]), `Il ne ${boire3} pas de vin.`);
  assert.equal(stripMarks(rQr.rows[1][3]), `Il ne ${boire3} que du vin.`);
  assert.equal(stripMarks(rQr.rows[2][3]), `Il ne ${boire3} ni vin ni bière.`);
  assert.equal(stripMarks(rQr.rows[3][3]), `Il n'${aimer3} ni le vin ni la bière.`);
  assertNom("vin", "m", "s", "restriction qr vin");
  assertNom("bière", "f", "s", "restriction qr bière");
  assertNeElision("n'", aimer3, "restriction qr R3");

  // 2. negation-nuances (2 tables)
  const nn = pointOf("negation-nuances");
  assert.equal(nn.tables!.length, 2);
  const nnQr = nn.tables!.find((t) => t.role === "quickref" && t.title === "肯定词与否定词对应速查表")!;
  assert.ok(nnQr);
  assert.equal(nnQr.rows.length, 7);
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");
  assert.equal(stripMarks(nnQr.rows[0][2]), `Je n'${avoir.f.pres[0]} pas encore ${conjByInf("manger").pp}.`);
  assert.equal(stripMarks(nnQr.rows[1][2]), `Il n'y en ${avoir.f.pres[2]} plus.`);
  assert.equal(stripMarks(nnQr.rows[2][2]), `Il n'y ${conjByInf("habiter").f.pres[2]} plus.`);
  assert.equal(stripMarks(nnQr.rows[3][2]), `Il n'${etre.f.pres[2]} jamais en retard.`);
  assert.equal(stripMarks(nnQr.rows[4][2]), `Je n'${avoir.f.pres[0]} ${conjByInf("voir").pp} personne.`);
  assert.equal(stripMarks(nnQr.rows[5][2]), `Il n'${avoir.f.pres[2]} rien ${conjByInf("dire").pp}.`);
  assert.equal(stripMarks(nnQr.rows[6][2]), `Nous ne ${conjByInf("partir").f.pres[3]} nulle part.`);

  const nnStr = nn.tables!.find((t) => t.title === "否定的加强、减弱与连用")!;
  assert.ok(nnStr);
  assert.equal(nnStr.rows.length, 7);
  assert.equal(stripMarks(nnStr.rows[0][2]), `Je ne ${etre.f.pres[0]} pas du tout d'accord.`);
  assert.equal(stripMarks(nnStr.rows[1][2]), `Pas un seul élève n'${avoir.f.pres[2]} ${conjByInf("répondre").pp}.`);
  assert.equal(stripMarks(nnStr.rows[2][2]), `Il ne ${conjByInf("manger").f.pres[2]} presque pas.`);
  assert.equal(stripMarks(nnStr.rows[3][2]), `Il n'${etre.f.pres[2]} guère prudent.`);
  assert.equal(stripMarks(nnStr.rows[4][2]), `Il n'${avoir.f.pres[2]} toujours pas ${conjByInf("répondre").pp}.`);
  assert.equal(stripMarks(nnStr.rows[5][2]), `On ne ${conjByInf("voir").f.pres[2]} plus personne ici.`);
  assert.equal(stripMarks(nnStr.rows[6][2]), `Il n'y ${avoir.f.pres[2]} pas que l'argent.`);
});

test("syntax-1 quality guards: absolute wording whitelist, no raw ** or ①-⑩, no literal subjonctif in user text, no over-flagged spoken pitfalls, dropped drills, discourse/sprint & cross-point consistency", () => {
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  const ALLOWED_ABS_PATTERNS: readonly [label: string, re: RegExp][] = [
    ["negation-nuances:walk.steps[0]", /^negation-nuances:walk\.steps\[0\]$/],
    ["negation-nuances:table[0].r[3][0]", /^negation-nuances:table\[0\]\.r\[3\]\[0\]$/],
    ["negation-nuances:pair[2].d", /^negation-nuances:pair\[2\]\.d$/],
    ["restriction:walk.z", /^restriction:walk\.z$/],
    ["restriction:rule.rest-subject-seul.ex", /^restriction:rule\.rest-subject-seul\.ex\[[0-2]\]$/],
    ["restriction:rule.rest-il-ny-a-que-mood.ex", /^restriction:rule\.rest-il-ny-a-que-mood\.ex\[[01]\]$/],
  ];
  const usedWhitelist = new Set<string>();

  for (const id of BATCH_6) {
    const p = pointOf(id);
    const fields: [string, string][] = [
      ["intro", p.intro],
      ["motto", p.motto ?? ""],
      ...(p.decide ?? []).map((d, i): [string, string] => [`decide[${i}]`, d]),
      ["walk.s", p.walk?.s ?? ""],
      ["walk.z", p.walk?.z ?? ""],
      ...(p.walk?.steps ?? []).map((s, i): [string, string] => [`walk.steps[${i}]`, s.join(" ")]),
      ...p.rules.flatMap((r): [string, string][] => [
        [`rule.${r.id}.h`, r.h],
        [`rule.${r.id}.text`, r.text],
        ...(r.formula ?? []).map((f, i): [string, string] => [`rule.${r.id}.formula[${i}]`, f]),
        ...r.ex.map((e, i): [string, string] => [`rule.${r.id}.ex[${i}]`, e.join(" | ")]),
      ]),
      ...(p.tables ?? []).flatMap((t, ti): [string, string][] => [
        [`table[${ti}].title`, t.title],
        [`table[${ti}].caption`, t.caption ?? ""],
        [`table[${ti}].note`, t.note ?? ""],
        ...t.rows.flatMap((row, ri) => row.map((c, ci): [string, string] => [`table[${ti}].r[${ri}][${ci}]`, c])),
      ]),
      ...(p.pitfalls ?? []).flatMap((pf, i): [string, string][] => [
        [`pitfall[${i}].wrong`, pf.wrong],
        [`pitfall[${i}].right`, pf.right],
        [`pitfall[${i}].why`, pf.why],
      ]),
      ...(p.pairs ?? []).flatMap((pr, i): [string, string][] => [
        [`pair[${i}].a`, pr.a],
        [`pair[${i}].b`, pr.b],
        [`pair[${i}].d`, pr.d],
      ]),
    ];

    for (const [loc, txt] of fields) {
      if (ABS_RE.test(txt)) {
        const key = `${id}:${loc}`;
        const hit = ALLOWED_ABS_PATTERNS.find(([, re]) => re.test(key));
        assert.ok(hit, `Unwhitelisted absolute wording at ${key}: ${txt}`);
        usedWhitelist.add(hit[0]);
      }
      // Scan user-facing text fields (NOT prereq metadata, since negation-nuances.prereq legitimately includes "subjonctif")
      assert.ok(!txt.toLowerCase().includes("subjonctif"), `${id}:${loc}: unexpected literal "subjonctif" in user-facing text`);
    }

    // Forbid raw Markdown bold (**) and circled digits (①-⑩) across every string of Batch 6 points
    const scanForbiddenSyntax = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        assert.doesNotMatch(node, /\*\*/, `${path}: raw Markdown bold ** is not rendered by MixedGrammarText`);
        assert.doesNotMatch(node, /[①-⑩]/, `${path}: circled digit ①-⑩ must not appear in batch 6`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => scanForbiddenSyntax(v, `${path}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) scanForbiddenSyntax(v, `${path}.${k}`);
      }
    };
    scanForbiddenSyntax(p, id);
  }
  for (const [label] of ALLOWED_ABS_PATTERNS) {
    assert.ok(usedWhitelist.has(label), `Stale ALLOWED_ABS_PATTERNS entry: ${label}`);
  }
  // Confirm negation-nuances.prereq metadata was preserved intact
  assert.ok(pointOf("negation-nuances").prereq?.includes("subjonctif"), "negation-nuances.prereq must retain subjonctif");

  // Register guard: do NOT over-flag spoken/natural forms in pitfalls[].wrong
  const hasSpokenNeOmission = (wrong: string): boolean =>
    /\b(pas|plus|jamais|rien)\b/i.test(wrong) && !/\bne\b|\bn['’]/i.test(wrong);
  assert.ok(
    !(pointOf("negation").pitfalls ?? []).some((pf) => hasSpokenNeOmission(pf.wrong)),
    "negation must not put spoken ne-omission in pitfalls[].wrong",
  );
  assert.ok(
    !(pointOf("negation-nuances").pitfalls ?? []).some((pf) => hasSpokenNeOmission(pf.wrong)),
    "negation-nuances must not put spoken ne-omission in pitfalls[].wrong",
  );
  assert.ok(
    !(pointOf("cest-ilest").pitfalls ?? []).some((pf) =>
      /\bc'est\s+(des|les|mes|tes|ses|nos|vos|leurs|ces|eux|elles)\b/i.test(pf.wrong),
    ),
    "cest-ilest must not put spoken c'est + plural in pitfalls[].wrong",
  );
  assert.ok(
    !(pointOf("passif").pitfalls ?? []).some((pf) => /\bpar\s+(moi|toi|lui|elle|nous|vous|eux|elles)\b/i.test(pf.wrong)),
    "passif must not put grammatical par + tonic pronoun in pitfalls[].wrong",
  );
  const INT_QUESTION_ERROR_MARKER = /-(?:je|tu|il|elle|on|nous|vous|ils|elles)\b|\bqu'est-ce que\s+(?:se\b|s['’])|\bque\s*\?$/i;
  const INT_REVIEWED_NOUN_ERRORS = [
    ["Vient Paul ?", "Paul {v:vient-il} ?", "int-inv-noun-complex"],
    ["Où a acheté Marie ce livre ?", "Où Marie {v:a-t-elle} acheté ce livre ?", "int-inv-noun-complex"],
    ["Où est Paul allé ?", "Où {v:est} allé Paul ? / Où Paul {v:est-il} allé ?", "int-inv-noun-simple"],
    ["Qui est ces gens ?", "{c:Qui} {v:sont} ces gens ?", "int-que-vs-qui-noun-inv"],
    ["Qui est-ce que tu parles avec ?", "{p:Avec} {c:qui} est-ce que tu parles ? / Tu parles {p:avec} {c:qui} ?", "int-prep-and-quoi"],
    ["Est-ce que il vient ce soir ?", "{k:Est-ce qu'}il vient ce soir ?", "int-three-registers"],
    ["Que tu fais ce soir ?", "{c:Que} {v:fais-tu} ce soir ? / {c:Qu'est-ce que} tu fais ce soir ?", "int-qui-que-quoi"],
  ] as const;
  const reviewed = (pf: {wrong: string; right: string; tag?: string}, [wrong,right,tag]: typeof INT_REVIEWED_NOUN_ERRORS[number]) =>
    pf.wrong === wrong && pf.right === right && pf.tag === tag;
  for (const entry of INT_REVIEWED_NOUN_ERRORS) {
    assert.ok(!INT_QUESTION_ERROR_MARKER.test(entry[0]), `redundant exception: ${entry[0]}`);
    assert.ok(pointOf("interrogation").pitfalls?.some(pf => reviewed(pf,entry)), `stale reviewed triple: ${entry[0]}`);
  }
  for (const pf of pointOf("interrogation").pitfalls ?? []) {
    assert.ok(
      !/升调|语调问句|口语问句/.test(pf.why),
      `interrogation must not fault rising-intonation questions in pitfalls[].why: ${pf.why}`,
    );
    if (pf.wrong.trim().endsWith("?")) {
      assert.ok(
        INT_QUESTION_ERROR_MARKER.test(pf.wrong) || INT_REVIEWED_NOUN_ERRORS.some(entry => reviewed(pf, entry)),
        `interrogation pitfall question must carry an actual syntax error marker, not a valid rising-intonation question: ${pf.wrong}`,
      );
    }
  }
  assert.ok(
    !(pointOf("restriction").pitfalls ?? []).some((pf) => /^Ne\s+\S+\s+que\b/i.test(pf.wrong)),
    "restriction must not put grammatical inverted Ne + verb + que in pitfalls[].wrong",
  );

  // Dropped drills must stay absent from public/atlas/grammar.json
  const droppedExpectations: Record<string, readonly string[]> = {
    negation: [
      "En hiver, il y a pas beaucoup de lumière dans cette pièce.",
      "Selon les experts, c'est pas une solution durable.",
    ],
    "negation-nuances": ["Veuillez m'excuser, mais je connais pas encore la date exacte de l'examen."],
    "cest-ilest": [
      "Voici Lucas et Maxime : ils sont mes meilleurs amis.",
      "— Qui est-ce ? — Ce sont les nouveaux stagiaires.",
    ],
    passif: [
      "Ce gâteau te plaît ? C'est moi qui l'ai préparé ce matin.",
      "Ne cherche plus qui a préparé la fête : c'est nous qui avons tout organisé.",
      "Ce bouquet te plaît ? Il a été composé par moi.",
      "Ce gâteau a été fait par moi.",
      "Cet ordinateur a été réparé par mon frère.",
    ],
    interrogation: ["Qu'est-ce qui se passe ici ?"],
    restriction: [
      "Pour cette recette, on n'utilise ni de beurre ni de crème.",
      "Je n'ai pas ni le temps ni l'argent pour ce voyage.",
    ],
  };
  const drillKey = (d: GrammarPoint["drills"][number]) => ("q" in d ? d.q : d.s);
  for (const [id, droppedSentences] of Object.entries(droppedExpectations)) {
    const pt = pointOf(id);
    for (const s of droppedSentences) {
      assert.equal(pt.drills.some((d) => drillKey(d) === s), false, `${id}: dropped drill must be absent: ${s}`);
    }
  }

  // Verify interrogation drillPatches.z present-tense Chinese fixes landed in grammar.json
  const intPt = pointOf("interrogation");
  assert.equal(
    intPt.drills.find((d) => d.s === "Personne ne comprend ce qui retarde la livraison.")?.z,
    "没人明白是什么在耽误交货。",
  );
  assert.equal(
    intPt.drills.find((d) => d.s === "Auquel de ces projets participes-tu ?")?.z,
    "你参与这些项目中的哪一个？",
  );

  // Verify restriction retains both indicative & subjunctive il n'y a que ... qui drills
  const restPt = pointOf("restriction");
  assert.equal(restPt.drills.find((d) => d.s === "Il n'y a que toi qui me comprends.")?.g, "rest-subject-seul");
  assert.equal(restPt.drills.find((d) => d.s === "Il n'y a que toi qui puisses m'aider.")?.g, "rest-il-ny-a-que-mood");

  // Verify ALL 21 Batch 6 tag references in grammar-discourse.ts (12) and grammar-sprint.ts (9) point to real rule IDs
  const batch6Set = new Set<string>(BATCH_6);
  const discourseSlots = DISCOURSE_EXERCISES.flatMap((ex) => ex.slots).filter((s) => batch6Set.has(s.point));
  assert.equal(discourseSlots.length, 12, `expected 12 Batch 6 discourse slots, got ${discourseSlots.length}`);
  for (const slot of discourseSlots) {
    const pt = pointOf(slot.point);
    assert.ok(slot.tag && !/^[rt]\d+$/.test(slot.tag), `discourse ${slot.id}: legacy tag ${slot.tag}`);
    assert.ok(pt.rules.some((r) => r.id === slot.tag), `discourse ${slot.id}: unknown rule ${slot.point}#${slot.tag}`);
  }
  const sprintItems = GRAMMAR_SPRINT_BANK.filter((it) => batch6Set.has(it.point));
  assert.equal(sprintItems.length, 9, `expected 9 Batch 6 sprint items, got ${sprintItems.length}`);
  for (const item of sprintItems) {
    const pt = pointOf(item.point);
    assert.ok(item.tag && !/^[rt]\d+$/.test(item.tag), `sprint ${item.id}: legacy tag ${item.tag}`);
    assert.ok(pt.rules.some((r) => r.id === item.tag), `sprint ${item.id}: unknown rule ${item.point}#${item.tag}`);
  }

  // Specific Tier 1 cross-file rule ownership contracts
  assert.equal(
    pointOf("negation-nuances").drills.find((d) => d.s === "Je ne saurais vous dire à quelle heure il arrivera.")?.g,
    "nn-ne-alone",
  );
  assert.equal(sprintItems.find((i) => i.id === "gs-73")?.tag, "nn-ne-alone");
  const paSeVoirDrills = [
    "Elle s'est vu refuser l'entrée du club.",
    "Après cet excès de vitesse, la conductrice s'est vu retirer son permis pour six mois.",
    "Grâce à la qualité de ses travaux, la chercheuse s'est vu attribuer une bourse européenne.",
    "Après dix ans d'ancienneté, elle s'est vu proposer la direction du service.",
    "Le jury a décerné le premier prix à cette jeune violoniste.",
  ];
  for (const s of paSeVoirDrills) {
    assert.equal(pointOf("passif-autres").drills.find((d) => drillKey(d) === s)?.g, "pa-se-voir", `passif-autres drill ${s}`);
  }
  assert.equal(discourseSlots.find((s) => s.id === "pv2")?.tag, "pa-se-voir");
  assert.equal(sprintItems.find((i) => i.id === "gs-63")?.tag, "pa-se-voir");
  assert.equal(sprintItems.find((i) => i.id === "gs-42")?.tag, "int-indirect-q");
  assert.ok(
    intPt.rules.find((r) => r.id === "int-indirect-q")!.text.includes("où se trouve"),
    "int-indirect-q must explicitly document noun simple inversion in indirect questions",
  );

  // Cross-point & matrix consistency with previously tiered batches
  assert.ok(pointOf("partitif").rules.some((r) => r.id === "negation-de") && pointOf("negation").rules.some((r) => r.id === "neg-article-de"));
  assert.ok(pointOf("articles-nuances").rules.some((r) => r.id === "art-neg-keep") && pointOf("restriction").rules.some((r) => r.id === "rest-ne-que-article"));
  assert.ok(pointOf("accord-pp").rules.some((r) => r.id === "pp-etre-passive") && pointOf("passif").rules.some((r) => r.id === "passif-pc-a-ete"));
  assert.ok(pointOf("accord-pp").rules.some((r) => r.id === "pp-fait-inf-invar") && pointOf("passif-autres").rules.some((r) => r.id === "pa-se-faire-invar"));
  assert.ok(pointOf("pronominaux").rules.some((r) => r.id === "pron-passive-sense") && pointOf("passif-autres").rules.some((r) => r.id === "pa-pronominal-passive"));
  assert.ok(pointOf("imperatif").rules.some((r) => r.id === "neg-pronoun") && pointOf("negation").rules.some((r) => r.id === "neg-imperative"));
  assert.ok(pointOf("subj-indicatif").rules.some((r) => r.id === "mood-neg-inv-opinion") && pointOf("negation-nuances").rules.some((r) => r.id === "nn-ne-expletif-subj"));
  const matIds = new Set((grammar.matrices ?? []).map((m) => m.id));
  assert.ok(matIds.has("mat-passif-causatif") && matIds.has("mat-cest-ilest"), "reference matrices mat-passif-causatif & mat-cest-ilest must exist");
});

// ---------------- Batch 7 (syntax-2) ----------------

const BATCH_7 = [
  "mise-en-relief",
  "nominalisation",
  "impersonnel",
  "causatif",
  "registre-inversion",
] as const;

for (const id of BATCH_7) {
  test(`syntax-2 (${id}): tiered structure, B2 syntax, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%, alias drill guard`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.ok(base, `${id}: missing baseline point`);
    assert.equal(p.format, "tiered");
    assert.equal(p.category, "syntax");
    assert.equal(p.level, "B2");
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // motto <= 60 chars, decide 2..6 steps, no {} in walk.s or pairs[].a/b
    assert.ok(p.motto && p.motto.length <= 60 && stripMarks(p.motto).length <= 60, `${id}: motto length > 60`);
    assert.ok(p.decide && p.decide.length >= 2 && p.decide.length <= 6, `${id}: decide step count out of [2, 6]`);
    if (p.walk?.s) assert.doesNotMatch(p.walk.s, /[{}]/, `${id}: walk.s contains brace marks`);
    for (const pr of p.pairs ?? []) {
      assert.doesNotMatch(pr.a, /[{}]/, `${id}: pair.a contains brace marks`);
      assert.doesNotMatch(pr.b, /[{}]/, `${id}: pair.b contains brace marks`);
    }

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // every tagAliases target must carry >= 1 drill (no 0-drill zombie target)
    for (const [alias, target] of Object.entries(p.tagAliases ?? {})) {
      const count = p.drills.filter((d) => d.g === target).length;
      assert.ok(count >= 1, `${id}: tagAlias ${alias} -> ${target} has 0 drills`);
    }

    // all 3 tiers non-empty, no ①-⑩ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①-⑩]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich/b2.json drillPatches
    const patches = enrichB2[id]?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("syntax-2 tables vs conj.json & Lexique383: mise-en-relief, nominalisation, impersonnel, causatif, registre-inversion", () => {
  const avoir = conjByInf("avoir");
  const etre = conjByInf("être");
  const faire = conjByInf("faire");
  const falloir = conjByInf("falloir");
  const valoir = conjByInf("valoir");
  const suffire = conjByInf("suffire");
  const agir = conjByInf("agir");

  // 1. mise-en-relief (2 tables)
  const mr = pointOf("mise-en-relief");
  assert.equal(mr.tables!.length, 2);
  const mrQr = mr.tables!.find((t) => t.role === "quickref" && t.title === "强调句型速查表")!;
  assert.ok(mrQr);
  assert.equal(mrQr.rows.length, 7);
  assert.equal(stripMarks(mrQr.rows[0][2]), `C'est lui qui ${avoir.f.pres[2]} ${conjByInf("gagner").pp}.`);
  assert.equal(stripMarks(mrQr.rows[1][2]), `C'est en 2010 que je ${etre.f.pres[0]} ${conjByInf("arriver").pp}.`);
  assert.equal(stripMarks(mrQr.rows[2][2]), `C'est de lui que je ${conjByInf("parler").f.pres[0]}.`);
  assert.equal(stripMarks(mrQr.rows[3][2]), `Ce que je ${conjByInf("vouloir").f.pres[0]}, c'est la vérité.`);
  assert.equal(stripMarks(mrQr.rows[4][2]), `Ce dont j'${avoir.f.pres[0]} besoin, c'est de repos.`);
  assert.equal(stripMarks(mrQr.rows[5][2]), `Ce film, je l'${avoir.f.pres[0]} déjà ${conjByInf("voir").pp}.`);
  assert.equal(stripMarks(mrQr.rows[6][2]), `Voilà une heure que j'${conjByInf("attendre").f.pres[0]}.`);

  const mrCe = mr.tables!.find((t) => t.title === "ce qui / ce que / ce dont / ce à quoi 揭晓对照表")!;
  assert.ok(mrCe);
  assert.equal(mrCe.rows.length, 4);
  assert.equal(stripMarks(mrCe.rows[0][3]), `Ce qui ${conjByInf("compter").f.pres[2]}, c'est la clarté.`);
  assert.equal(stripMarks(mrCe.rows[1][3]), `Ce qu'il ${conjByInf("chercher").f.pres[2]}, c'est un emploi stable.`);
  assert.equal(stripMarks(mrCe.rows[2][3]), `Ce dont nous ${conjByInf("manquer").f.pres[3]}, c'est de temps.`);
  assert.equal(stripMarks(mrCe.rows[3][3]), `Ce à quoi je ${conjByInf("penser").f.pres[0]}, c'est (à) mes vacances.`);

  // 2. nominalisation (4 tables) — verify every cited noun gender & verb infinitive against Lexique383
  const nom = pointOf("nominalisation");
  assert.equal(nom.tables!.length, 4);
  const nomPairs: readonly [string, "m" | "f"][] = [
    ["construction", "f"],
    ["décision", "f"],
    ["ouverture", "f"],
    ["promenade", "f"],
    ["changement", "m"],
    ["nettoyage", "m"],
    ["départ", "m"],
    ["découverte", "f"],
    ["baisse", "f"],
    ["beauté", "f"],
    ["lenteur", "f"],
    ["solitude", "f"],
    ["optimisme", "m"],
    ["réalisme", "m"],
    ["rénovation", "f"],
    ["suppression", "f"],
    ["développement", "m"],
    ["ralentissement", "m"],
    ["chauffage", "m"],
    ["éclairage", "m"],
    ["signature", "f"],
    ["fermeture", "f"],
    ["glissade", "f"],
    ["rareté", "f"],
    ["originalité", "f"],
    ["simplicité", "f"],
    ["faiblesse", "f"],
    ["richesse", "f"],
    ["sécheresse", "f"],
    ["tolérance", "f"],
    ["absence", "f"],
    ["patience", "f"],
    ["douceur", "f"],
    ["inquiétude", "f"],
    ["jalousie", "f"],
    ["individualisme", "m"],
    ["change", "m"],
    ["essai", "m"],
    ["essayage", "m"],
    ["arrêt", "m"],
    ["arrestation", "f"],
    ["arrivée", "f"],
    ["arrivage", "m"],
    ["exposé", "m"],
    ["exposition", "f"],
    ["montée", "f"],
    ["montage", "m"],
  ];
  for (const [noun, g] of nomPairs) assertNom(noun, g, "s", `nominalisation table noun ${noun}`);
  const nomTblText = nom.tables!.map((t) => t.rows.flat().map(stripMarks).join(" ")).join(" ");
  for (const [noun] of nomPairs) assert.ok(nomTblText.includes(noun), `nominalisation tables should cite ${noun}`);

  // 3. impersonnel (2 tables) — verify quickref & 3-verb conjugation table against conj.json
  const imp = pointOf("impersonnel");
  assert.equal(imp.tables!.length, 2);
  const impQr = imp.tables!.find((t) => t.role === "quickref" && t.title === "无人称结构速查表")!;
  assert.ok(impQr);
  assert.equal(impQr.rows.length, 10);
  assert.equal(stripMarks(impQr.rows[1][3]), `Il ${falloir.f.pres[2]} du temps.`);
  assert.equal(stripMarks(impQr.rows[2][3]), `Il ${valoir.f.pres[2]} mieux attendre.`);
  assert.equal(stripMarks(impQr.rows[3][3]), `Il ${suffire.f.pres[2]} d'un clic.`);
  assert.equal(stripMarks(impQr.rows[4][3]), `Il s'${agir.f.pres[2]} d'être prudent.`);
  assert.equal(stripMarks(impQr.rows[5][3]), `Il ${conjByInf("rester").f.pres[2]} deux places.`);
  assert.equal(stripMarks(impQr.rows[6][3]), `Il est probable qu'il ${conjByInf("venir").f.fut[2]}.`);
  assert.equal(stripMarks(impQr.rows[7][3]), `Il ${conjByInf("sembler").f.pres[2]} qu'il ${avoir.f.subj[2]} raison.`);
  assert.equal(stripMarks(impQr.rows[8][3]), `Il ${conjByInf("paraître").f.pres[2]} qu'il ${etre.f.pres[2]} malade.`);
  assert.equal(stripMarks(impQr.rows[9][3]), `Il ${etre.f.pres[2]} interdit de fumer.`);

  const imp3 = imp.tables!.find((t) => t.title === "falloir / valoir mieux / suffire 时态与搭配表")!;
  assert.ok(imp3);
  assert.equal(imp3.tag, "imp-faut-vaut-suffit");
  assert.equal(imp3.rows.length, 3, "imp-faut-vaut-suffit table must contain only falloir / valoir mieux / suffire");
  assert.equal(
    stripMarks(imp3.rows[0][1]),
    `il ${falloir.f.imp[2]} / ${falloir.f.fut[2]} / ${falloir.f.cond[2]} / ${avoir.f.pres[2]} ${falloir.pp} / qu'il ${falloir.f.subj[2]}`,
  );
  assert.equal(stripMarks(imp3.rows[0][3]), "il faut que + 虚拟式");
  assert.equal(
    stripMarks(imp3.rows[1][1]),
    `il ${valoir.f.imp[2]} / ${valoir.f.fut[2]} / ${valoir.f.cond[2]} mieux / ${avoir.f.pres[2]} mieux ${valoir.pp} / qu'il ${valoir.f.subj[2]} mieux`,
  );
  assert.equal(stripMarks(imp3.rows[1][3]), "il vaut mieux que + 虚拟式");
  assert.equal(
    stripMarks(imp3.rows[2][1]),
    `il ${suffire.f.imp[2]} / ${suffire.f.fut[2]} / ${suffire.f.cond[2]} / ${avoir.f.pres[2]} ${suffire.pp} / qu'il ${suffire.f.subj[2]}`,
  );
  assert.equal(stripMarks(imp3.rows[2][3]), "il suffit que + 虚拟式");

  // 4. causatif (3 tables) — verify conj.json verbs, clitic order, and pp agreements
  const caus = pointOf("causatif");
  assert.equal(caus.tables!.length, 3);
  const causQr = caus.tables!.find((t) => t.role === "quickref" && t.title === "使役与感官结构速查表")!;
  assert.ok(causQr);
  assert.equal(causQr.rows.length, 6);
  assert.equal(stripMarks(causQr.rows[0][3]), `Le prof ${faire.f.pres[2]} travailler ses élèves.`);
  assert.equal(stripMarks(causQr.rows[1][3]), `Je le lui ${faire.f.pres[0]} lire.`);
  assertCliticOrder("le lui", "pre", "causatif qr R1");
  assert.equal(stripMarks(causQr.rows[2][3]), `Je l'${avoir.f.pres[0]} ${faire.pp} réparer.`);
  assert.equal(stripMarks(causQr.rows[3][3]), `Elle s'${etre.f.pres[2]} ${faire.pp} couper les cheveux.`);
  assert.equal(stripMarks(causQr.rows[4][3]), `Je les ${avoir.f.pres[0]} ${conjByInf("laisser").pp} partir.`);
  assert.equal(stripMarks(causQr.rows[5][3]), `Les chanteuses que j'${avoir.f.pres[0]} ${agree(conjByInf("entendre").pp, true, true)} chanter.`);

  const causAgent = caus.tables!.find((t) => t.title === "faire + 不定式：施事者与代词对照表")!;
  assert.ok(causAgent);
  assert.equal(causAgent.rows.length, 5);
  assert.equal(stripMarks(causAgent.rows[1][2]), `Je le lui ${faire.f.pres[0]} lire.`);
  const faireImp = imperatifForm(faire, 1);
  assert.ok(faireImp);
  assert.equal(stripMarks(causAgent.rows[4][2]), `${faireImp.replace(/^./, (c) => c.toUpperCase())}-le-lui lire.`);
  assertCliticOrder("le-lui", "imp-aff", "causatif agent R4");

  const causPp = caus.tables!.find((t) => t.title === "使役与感官结构过去分词配合总表")!;
  assert.ok(causPp);
  assert.equal(causPp.rows.length, 6);
  assert.equal(stripMarks(causPp.rows[0][1]), `la maison qu'ils ${avoir.f.pres[5]} ${faire.pp} construire`);
  assert.equal(stripMarks(causPp.rows[1][1]), `Elle s'${etre.f.pres[2]} ${faire.pp} opérer.`);
  assert.equal(stripMarks(causPp.rows[3][1]), `les chaises que nous ${avoir.f.pres[3]} ${agree(conjByInf("laisser").pp, true, true)} dehors`);
  assert.equal(stripMarks(causPp.rows[4][1]), `les chanteuses que j'${avoir.f.pres[0]} ${agree(conjByInf("entendre").pp, true, true)} chanter`);
  assert.equal(stripMarks(causPp.rows[5][1]), `les chansons que j'${avoir.f.pres[0]} ${conjByInf("entendre").pp} chanter`);

  // 5. registre-inversion (3 tables) — verify conj.json verbs & algorithmic -t- inversion
  const ri = pointOf("registre-inversion");
  assert.equal(ri.tables!.length, 3);
  const riQr = ri.tables!.find((t) => t.role === "quickref" && t.title === "句首副词倒装速查表")!;
  assert.ok(riQr);
  assert.equal(riQr.rows.length, 9);
  assertInversionT(avoir.f.pres[2], "il", extractMarkedVerbs(riQr.rows[0][3])[0], "ri qr R0");
  assertInversionT(etre.f.pres[2], "il", extractMarkedVerbs(riQr.rows[2][3])[0], "ri qr R2");
  assertInversionT(falloir.f.pres[2], "il", extractMarkedVerbs(riQr.rows[3][3])[0], "ri qr R3");
  assertInversionT(avoir.f.pres[2], "on", extractMarkedVerbs(riQr.rows[4][3])[0], "ri qr R4");
  assertInversionT(falloir.f.pres[2], "il", extractMarkedVerbs(riQr.rows[6][3])[0], "ri qr R6");
  assertInversionT(etre.f.imp[2], "il", extractMarkedVerbs(riQr.rows[7][3])[0], "ri qr R7");

  const riT = ri.tables!.find((t) => t.title === "倒装连字符与补音 -t- 速查表")!;
  assert.ok(riT);
  assert.equal(riT.rows.length, 5);
  const r0v = extractMarkedVerbs(riT.rows[0][3]);
  assertInversionT(conjByInf("arriver").f.pres[2], "il", r0v[0], "ri t R0 arriver");
  assertInversionT(conjByInf("sembler").f.pres[2], "elle", r0v[1], "ri t R0 sembler");
  const r1v = extractMarkedVerbs(riT.rows[1][3]);
  assertInversionT(etre.f.fut[2], "elle", r1v[0], "ri t R1 sera");
  assertInversionT(avoir.f.pres[2], "on", r1v[1], "ri t R1 avoir");
  assertInversionT(conjByInf("venir").f.fut[2], "il", r1v[2], "ri t R1 viendra");
  const r2v = extractMarkedVerbs(riT.rows[2][3]);
  assertInversionT(conjByInf("convaincre").f.pres[2], "il", r2v[0], "ri t R2 convaincre");
  const r3v = extractMarkedVerbs(riT.rows[3][3]);
  assertInversionT(conjByInf("venir").f.pres[2], "il", r3v[0], "ri t R3 venir");
  assertInversionT(falloir.f.cond[2], "il", r3v[1], "ri t R3 faudrait");
  assertInversionT(conjByInf("prendre").f.pres[2], "il", r3v[2], "ri t R3 prendre");
  assertInversionT(conjByInf("attendre").f.pres[2], "il", r3v[3], "ri t R3 attendre");
  const r4v = extractMarkedVerbs(riT.rows[4][3]);
  assertInversionT(conjByInf("vivre").f.pres[5], "ils", r4v[0], "ri t R4 vivre");
  assertInversionT(avoir.f.pres[5], "ils", r4v[1], "ri t R4 avoir");
  assertInversionT(etre.f.imp[5], "ils", r4v[2], "ri t R4 etre imp");

  const riReg = ri.tables!.find((t) => t.title === "三种语体对照表")!;
  assert.ok(riReg);
  assert.equal(riReg.rows.length, 7);
  assertInversionT(avoir.f.pres[3], "nous", extractMarkedVerbs(riReg.rows[3][2])[0], "ri reg R3");
  assertInversionT(conjByInf("venir").f.fut[2], "il", extractMarkedVerbs(riReg.rows[4][2])[0], "ri reg R4");
  assert.equal(stripMarks(riReg.rows[4][0]), "Peut-être il viendra.");
  assert.equal(stripMarks(riReg.rows[4][1]), "Peut-être qu'il viendra. / Il viendra peut-être.");
  assert.ok(stripMarks(riReg.rows[5][2]).includes(`Nous vous ${etre.f.cond[3]} reconnaissants`));
});

test("syntax-2 quality guards: zero absolute wording, no ** or ①-⑩ or literal subjonctif, register/French fixes, exact drill contracts, 34 discourse/sprint refs & cross-point consistency", () => {
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;

  for (const id of BATCH_7) {
    const p = pointOf(id);
    const fields: [string, string][] = [
      ["intro", p.intro],
      ["motto", p.motto ?? ""],
      ...(p.decide ?? []).map((d, i): [string, string] => [`decide[${i}]`, d]),
      ["walk.s", p.walk?.s ?? ""],
      ["walk.z", p.walk?.z ?? ""],
      ...(p.walk?.steps ?? []).map((s, i): [string, string] => [`walk.steps[${i}]`, s.join(" ")]),
      ...p.rules.flatMap((r): [string, string][] => [
        [`rule.${r.id}.h`, r.h],
        [`rule.${r.id}.text`, r.text],
        ...(r.formula ?? []).map((f, i): [string, string] => [`rule.${r.id}.formula[${i}]`, f]),
        ...r.ex.map((e, i): [string, string] => [`rule.${r.id}.ex[${i}]`, e.join(" | ")]),
      ]),
      ...(p.tables ?? []).flatMap((t, ti): [string, string][] => [
        [`table[${ti}].title`, t.title],
        [`table[${ti}].caption`, t.caption ?? ""],
        [`table[${ti}].note`, t.note ?? ""],
        ...t.rows.flatMap((row, ri) => row.map((c, ci): [string, string] => [`table[${ti}].r[${ri}][${ci}]`, c])),
      ]),
      ...(p.pitfalls ?? []).flatMap((pf, i): [string, string][] => [
        [`pitfall[${i}].wrong`, pf.wrong],
        [`pitfall[${i}].right`, pf.right],
        [`pitfall[${i}].why`, pf.why],
      ]),
      ...(p.pairs ?? []).flatMap((pr, i): [string, string][] => [
        [`pair[${i}].a`, pr.a],
        [`pair[${i}].b`, pr.b],
        [`pair[${i}].d`, pr.d],
      ]),
    ];

    for (const [loc, txt] of fields) {
      assert.doesNotMatch(txt, ABS_RE, `Absolute wording at ${id}:${loc}: ${txt}`);
      assert.ok(!txt.toLowerCase().includes("subjonctif"), `${id}:${loc}: unexpected literal "subjonctif" in user-facing text`);
    }

    // Forbid raw Markdown bold (**) and circled digits (①-⑩) across every string of Batch 7 points
    const scanForbiddenSyntax = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        assert.doesNotMatch(node, /\*\*/, `${path}: raw Markdown bold ** is not rendered by MixedGrammarText`);
        assert.doesNotMatch(node, /[①-⑩]/, `${path}: circled digit ①-⑩ must not appear in batch 7`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => scanForbiddenSyntax(v, `${path}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) scanForbiddenSyntax(v, `${path}.${k}`);
      }
    };
    scanForbiddenSyntax(p, id);

    // Present-tense 了 guard across all Batch 7 rules.ex and walk (auxiliaries must take a past participle; no bare c'est / il est / il a)
    const INV_SUFFIX = "(?:-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles))?";
    const MID_ADV =
      "(?:\\s+(?:ne|n'|pas|plus|jamais|rien|déjà|encore|toujours|bien|mal|mieux|beaucoup|peu|trop|tout|tous|fortement|nettement|définitivement|brusquement|brutalement|entièrement|complètement|récemment|finalement|vraiment|souvent|vite|à\\s+peine))*";
    const PP =
      "(?:été|eu|vu|su|pu|dû|lu|cru|bu|plu|nu|tû|[\\p{L}-]+ée?s?|[\\p{L}-]{2,}[bcdfghjklmnpqrstvwxzç]ue?s?|(?:fini|parti|sorti|choisi|réussi|suivi|servi|dormi|senti|agi|fourni|saisi|ralenti|accompli|réuni|cueilli|accueilli|suffi|ri|souri)e?s?|(?:fait|dit|écrit|décrit|inscrit|construit|détruit|produit|réduit|conduit|traduit|introduit|ouvert|couvert|découvert|offert|souffert|mort|atteint|craint|peint|plaint|joint|rejoint|éteint|pris|appris|compris|repris|surpris|mis|admis|commis|permis|promis|remis|soumis|transmis|assis|acquis|inclus|exclus)e?s?)";
    const ETRE_MOTION_PP =
      "(?:allé|venu|revenu|devenu|parvenu|intervenu|survenu|arrivé|parti|reparti|entré|rentré|sorti|ressorti|monté|remonté|descendu|redescendu|tombé|retombé|resté|né|mort|passé|retourné)e?s?";
    const PAST_OR_DUR = new RegExp(
      [
        // avoir auxiliary (+ optional inversion + optional adverb) + past participle
        `(?:(?:^|[^\\p{L}])(?:ai|as|a|avons|avez|ont)|[jlmnst]['’](?:ai|as|a|avons|avez|ont))${INV_SUFFIX}${MID_ADV}\\s+${PP}(?=$|[^\\p{L}])`,
        // pronominal être passé composé (+ optional adverb) + past participle
        `(?:(?:^|[^\\p{L}])(?:me|te|se|nous|vous)\\s+|[mts]['’])(?:suis|es|est|sommes|êtes|sont)${INV_SUFFIX}${MID_ADV}\\s+${PP}(?=$|[^\\p{L}])`,
        // motion/state-change être passé composé (excluding c'est / ce sont)
        `(?<![cC]['’])(?:^|[^\\p{L}])(?:suis|es|est|sommes|êtes|sont)${INV_SUFFIX}${MID_ADV}\\s+${ETRE_MOTION_PP}(?=$|[^\\p{L}])`,
        // explicit past tense forms (imparfait / passé simple / passé antérieur)
        `(?:^|[^\\p{L}])(?:avais|avait|avions|aviez|avaient|étais|était|étions|étiez|étaient|eut|eurent|fut|furent|leva|éteignirent)${INV_SUFFIX}(?=$|[^\\p{L}])`,
        // duration-to-now structures
        `(?:^|[^\\p{L}])(?:voilà|ça fait|il y a)\\s+[^.?!]+?\\bqu(?:e|['’])|(?:^|[^\\p{L}])depuis(?=$|[^\\p{L}])`,
      ].join("|"),
      "iu",
    );
    // Sanity-check the tightened guard itself against bare present-tense forms
    for (const barePresent of [
      "C'est un succès.",
      "Il est évident que l'inflation ralentit.",
      "Il a besoin de temps.",
      "Il y a un problème.",
      "La suspension brutale et la lenteur expliquent l'impatience.",
    ]) {
      assert.equal(PAST_OR_DUR.test(barePresent), false, `PAST_OR_DUR must not match bare present: ${barePresent}`);
    }
    const checkPresentLe = (loc: string, fr: string, zh: string): void => {
      const cleanFr = stripMarks(fr);
      if (zh.includes("了")) {
        assert.ok(PAST_OR_DUR.test(cleanFr), `${loc}: suspicious present-tense 了 in « ${cleanFr} » => « ${zh} »`);
      }
    };
    if (p.walk) checkPresentLe(`${id}.walk`, p.walk.s, p.walk.z);
    for (const r of p.rules) {
      for (const [fr, zh] of r.ex) checkPresentLe(`${id}.${r.id}`, fr, zh);
    }
  }
  assert.ok(pointOf("impersonnel").prereq?.includes("subjonctif"), "impersonnel.prereq must retain subjonctif");

  const drillKey = (d: GrammarPoint["drills"][number]) => ("q" in d ? d.q : d.s);

  // mise-en-relief: no bogus Depuis + duration + que in pitfalls, 2 dropped drills absent, 1 zh fix landed
  const mr = pointOf("mise-en-relief");
  assert.ok(!(mr.pitfalls ?? []).some((pf) => /\bdepuis\b.+\bque\b/i.test(pf.wrong)), "mise-en-relief must not fault grammatical Depuis + duration + que in pitfalls");
  for (const dropped of [
    "Voilà trois heures que je t'attends !",
    "Depuis deux semaines que je n'ai aucune nouvelle de ce fournisseur.",
  ]) {
    assert.equal(mr.drills.some((d) => drillKey(d) === dropped), false, `mise-en-relief dropped drill still present: ${dropped}`);
  }
  assert.equal(
    mr.drills.find((d) => d.s === "Travailler à distance trois jours par semaine, ça change complètement l'équilibre de vie.")?.z,
    "每周远程办公三天，这会彻底改变生活的平衡。",
  );
  assert.equal(
    mr.drills.find((d) => d.s === "Ce sont les bénévoles du quartier qui ont nettoyé toute la berge après la crue.")?.g,
    "mr-cest-qui",
  );

  // nominalisation: 4 zh fixes landed, glissade stays core, 6 fine-paronyms detail drills, suffix bounds align with art-gender
  const nom = pointOf("nominalisation");
  assert.equal(
    nom.drills.find((d) => d.s === "Les archéologues ont découvert une villa romaine. → La découverte d'une villa romaine attire les chercheurs.")?.z,
    "考古学家发现了一座罗马别墅。→ 一座罗马别墅的发现吸引着众多研究者。",
  );
  assert.equal(
    nom.drills.find((d) => d.s === "L'approbation unanime du plan climat par le conseil régional ouvre une nouvelle étape.")?.z,
    "大区议会对气候计划的一致批准开启新阶段。",
  );
  assert.equal(
    nom.drills.find((d) => d.s === "L'optimisme de la nouvelle direction semble partagé par l'ensemble du personnel.")?.z,
    "新管理层的乐观态度似乎获得全体员工的认同。",
  );
  assert.equal(
    nom.drills.find((d) => d.s === "La justice poursuit plusieurs dirigeants pour blanchiment d'argent.")?.z,
    "司法部门正以洗钱罪起诉多名高管。",
  );
  assert.equal(nom.drills.find((d) => d.s === "Sa glissade sur le trottoir gelé lui a valu une entorse à la cheville.")?.g, "nom-verb-suffixes");
  assert.equal(nom.drills.filter((d) => d.g === "nom-fine-paronyms").length, 6);
  const nomBounds = nom.rules.find((r) => r.id === "nom-suffix-gender-bounds")!.text;
  for (const w of ["plage", "page", "cage", "image", "rage", "nage", "été", "côté", "comité", "pâté", "murmure", "bastion", "jument"]) {
    assert.ok(nomBounds.includes(w), `nom-suffix-gender-bounds missing « ${w} »`);
  }

  // impersonnel: Ravel sonata & températures stay non-detail; joigniez & anomalies are explicit detail; 2 present-tense zh fixes landed
  const imp = pointOf("impersonnel");
  assert.equal(imp.drills.find((d) => d.s === "Cette sonate de Ravel est particulièrement délicate à interpréter au piano.")?.g, "imp-il-est-adj-de");
  assert.equal(imp.drills.find((d) => d.s === "Selon des données encore provisoires, il semble que les températures aient atteint un record ce mois-ci.")?.g, "imp-semble-vs-me-semble");
  assert.equal(imp.drills.find((d) => d.s === "Pour finaliser votre inscription, il faut que vous joigniez un justificatif de domicile.")?.tier, "detail");
  assert.equal(imp.drills.find((d) => d.s === "Lors de l'inspection sanitaire, il a été constaté plusieurs anomalies dans les cuisines.")?.tier, "detail");
  assert.equal(
    imp.drills.find((d) => d.s === "Au vu des chiffres publiés ce matin, il est évident que l'inflation ralentit enfin.")?.z,
    "从今早公布的数据来看，通胀显然终于放缓。",
  );
  assert.equal(
    imp.drills.find((d) => d.s === "Il manque deux pages à ce document.")?.z,
    "这份文件缺两页。",
  );

  // causatif: all 23 choice drills non-detail; fait-invar & laisse-pp ownership contracts
  const caus = pointOf("causatif");
  const causTier = new Map(caus.rules.map((r) => [r.id, r.tier]));
  const causChoices = caus.drills.filter((d) => d.k === "c");
  assert.equal(causChoices.length, 23);
  for (const d of causChoices) {
    assert.notEqual(d.tier ?? causTier.get(d.g), "detail", `causatif choice drill must not be detail: ${d.s}`);
  }
  for (const s of [
    "Après la panne, elle s'est faite dépanner par un collègue.",
    "Les étudiantes que le jury a fait patienter pendant deux heures étaient épuisées.",
    "Ces lettres, envoyez-les-moi dès que vous les aurez fait traduire.",
    "Les témoins que le juge a fait comparaître ont tous confirmé la version de l'accusé.",
  ]) {
    assert.equal(caus.drills.find((d) => d.s === s)?.g, "caus-fait-invar", `caus-fait-invar ownership: ${s}`);
  }
  assert.equal(caus.drills.find((d) => d.s === "Ces lettres, envoyez-les-moi dès que vous les aurez fait traduire.")?.tier, "detail");
  assert.equal(caus.drills.find((d) => d.s === "Les témoins que le juge a fait comparaître ont tous confirmé la version de l'accusé.")?.tier, undefined);
  assert.equal(caus.drills.find((d) => d.s === "Ces vieilles chaises, nous les avons laissées dehors tout l'hiver.")?.g, "caus-laisse-pp");
  assert.equal(caus.drills.find((d) => d.s === "Les enfants que tu as laissé jouer dans le jardin sont rentrés tout sales.")?.g, "caus-laisse-pp");
  assert.equal(caus.drills.find((d) => d.s === "La robe qu'elle s'est fait faire pour le mariage était superbe.")?.g, "caus-faire-faire-idioms");

  // registre-inversion: no spoken Peut-être il in pitfalls, Sans doute zh fix landed, ci-joint in detail
  const ri = pointOf("registre-inversion");
  assert.ok(!(ri.pitfalls ?? []).some((pf) => /^Peut-être\s+il\b/i.test(pf.wrong)), "registre-inversion must not put spoken Peut-être il in pitfalls");
  const riSansDoute = ri.drills.find((d) => d.s === "Sans doute cette mesure permettra-t-elle de réduire les délais.")!;
  assert.equal(riSansDoute.z, "这项措施大概将有助于缩短办理期限。");
  assert.equal(
    ri.drills.find((d) => d.s === "Madame, je vous prie de bien vouloir trouver ci-joint mon curriculum vitae.")?.g,
    "ri-formal-letter-formulas",
  );
  assert.equal(ri.drills.filter((d) => d.g === "ri-formal-letter-formulas").length, 6);
  assert.equal(ri.drills.filter((d) => d.g === "ri-literary-tense-a-peine").length, 1);

  // Verify ALL 34 Batch 7 tag references in grammar-discourse.ts (25) and grammar-sprint.ts (9)
  const batch7Set = new Set<string>(BATCH_7);
  const discourseSlots = DISCOURSE_EXERCISES.flatMap((ex) => ex.slots).filter((s) => batch7Set.has(s.point));
  assert.equal(discourseSlots.length, 25, `expected 25 Batch 7 discourse slots, got ${discourseSlots.length}`);
  for (const slot of discourseSlots) {
    const pt = pointOf(slot.point);
    assert.ok(slot.tag && !/^[rt]\d+$/.test(slot.tag), `discourse ${slot.id}: legacy tag ${slot.tag}`);
    assert.ok(pt.rules.some((r) => r.id === slot.tag), `discourse ${slot.id}: unknown rule ${slot.point}#${slot.tag}`);
  }
  const sprintItems = GRAMMAR_SPRINT_BANK.filter((it) => batch7Set.has(it.point));
  assert.equal(sprintItems.length, 9, `expected 9 Batch 7 sprint items, got ${sprintItems.length}`);
  for (const item of sprintItems) {
    const pt = pointOf(item.point);
    assert.ok(item.tag && !/^[rt]\d+$/.test(item.tag), `sprint ${item.id}: legacy tag ${item.tag}`);
    assert.ok(pt.rules.some((r) => r.id === item.tag), `sprint ${item.id}: unknown rule ${item.point}#${item.tag}`);
  }

  // Cross-point consistency with previously tiered batches
  assert.ok(pointOf("art-gender").rules.some((r) => r.id === "exc-age-fem") && nom.rules.some((r) => r.id === "nom-suffix-gender-bounds"));
  assert.ok(pointOf("cest-ilest").rules.some((r) => r.id === "ci-cest-det-noun") && mr.rules.some((r) => r.id === "mr-ce-sont-register"));
  assert.ok(pointOf("subj-indicatif").rules.some((r) => r.id === "mood-probable-possible") && imp.rules.some((r) => r.id === "imp-probable-vs-possible"));
  assert.ok(pointOf("cond-incertain").rules.some((r) => r.id === "incertain-il-parait") && imp.rules.some((r) => r.id === "imp-parait-que"));
  assert.ok(pointOf("accord-pp").rules.some((r) => r.id === "pp-fait-inf-invar") && caus.rules.some((r) => r.id === "caus-fait-invar"));
  assert.ok(pointOf("passif-autres").rules.some((r) => r.id === "pa-se-faire-invar") && caus.rules.some((r) => r.id === "caus-se-faire-laisser"));
  assert.ok(pointOf("interrogation").rules.some((r) => r.id === "int-inv-t-euphonique") && ri.rules.some((r) => r.id === "ri-t-euphonique"));
  assert.ok(pointOf("negation-nuances").rules.some((r) => r.id === "nn-register-ne") && ri.rules.some((r) => r.id === "ri-register-upgrade"));
  assert.ok(pointOf("passe-simple").rules.some((r) => r.id === "ps-passe-anterieur") && ri.rules.some((r) => r.id === "ri-literary-tense-a-peine"));
  // Verify passé simple forms cited in ri-literary-tense-a-peine against Bescherelle
  const riLit = ri.rules.find((r) => r.id === "ri-literary-tense-a-peine")!;
  assert.equal(bescherellePasseSimple("avoir")[2], "eut");
  assert.equal(bescherellePasseSimple("être")[5], "furent");
  assert.equal(bescherellePasseSimple("lever")[2], "leva");
  assert.ok(stripMarks(riLit.ex[0][0]).includes("eut-elle") && stripMarks(riLit.ex[0][0]).includes("se leva"));
  assert.ok(stripMarks(riLit.ex[1][0]).includes("furent-ils"));
});

// ---------------- Batch 8 (preposition) ----------------

const BATCH_8 = [
  "place-prep",
  "mots-confondus",
  "nombres-temps",
  "temps-expr",
  "adverbes",
  "prepositions",
  "lieu",
  "verbes-prep",
] as const;

const BATCH_8_LEVEL: Record<(typeof BATCH_8)[number], "A1" | "A2" | "B1" | "B2"> = {
  "place-prep": "A1",
  "mots-confondus": "A2",
  "nombres-temps": "A2",
  "temps-expr": "B1",
  adverbes: "B1",
  prepositions: "B1",
  lieu: "B1",
  "verbes-prep": "B2",
};

const BATCH_8_ENRICH = { ...enrichA1A2, ...enrichB1, ...enrichB2 };

for (const id of BATCH_8) {
  test(`preposition (${id}): tiered structure, level, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%, alias drill guard`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.ok(base, `${id}: missing baseline point`);
    assert.equal(p.format, "tiered");
    assert.equal(p.category, "preposition");
    assert.equal(p.level, BATCH_8_LEVEL[id]);
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // motto <= 60 chars, decide 2..6 steps, no {} in walk.s or pairs[].a/b
    assert.ok(p.motto && p.motto.length <= 60 && stripMarks(p.motto).length <= 60, `${id}: motto length > 60`);
    assert.ok(p.decide && p.decide.length >= 2 && p.decide.length <= 6, `${id}: decide step count out of [2, 6]`);
    if (p.walk?.s) assert.doesNotMatch(p.walk.s, /[{}]/, `${id}: walk.s contains brace marks`);
    for (const pr of p.pairs ?? []) {
      assert.doesNotMatch(pr.a, /[{}]/, `${id}: pair.a contains brace marks`);
      assert.doesNotMatch(pr.b, /[{}]/, `${id}: pair.b contains brace marks`);
    }

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // every tagAliases target must carry >= 1 drill (no 0-drill zombie target)
    for (const [alias, target] of Object.entries(p.tagAliases ?? {})) {
      const count = p.drills.filter((d) => d.g === target).length;
      assert.ok(count >= 1, `${id}: tagAlias ${alias} -> ${target} has 0 drills`);
    }

    // all 3 tiers non-empty, no ①-⑩ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①-⑩]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich/*.json drillPatches
    const patches = BATCH_8_ENRICH[id]?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("preposition (Batch 8) conjugation tables vs conj.json: mots-confondus & verbes-prep", () => {
  // 1. mots-confondus: 5-verb present conjugation table built via fromConjVerbs
  const mc = pointOf("mots-confondus");
  const mcConj = mc.tables!.find((t) => t.title === "高频易混动词现在时变位（对照变位词典）")!;
  assert.ok(mcConj);
  assert.equal(mcConj.tag, "mc-savoir-connaitre");
  const mcVerbs = ["savoir", "connaître", "pouvoir", "aller", "venir"] as const;
  assert.equal(mcConj.rows.length, mcVerbs.length);
  mcVerbs.forEach((inf, idx) => {
    const v = conjByInf(inf);
    const row = mcConj.rows[idx];
    assert.equal(stripMarks(row[0]), inf);
    assert.deepEqual(row.slice(1).map(stripMarks), v.f.pres, `mots-confondus conj row ${inf} mismatch`);
  });

  // 2. verbes-prep: 4-verb present conjugation table built via fromConjVerbs
  const vp = pointOf("verbes-prep");
  const vpConj = vp.tables!.find((t) => t.title === "部分不规则动词现在时变位（对照变位词典）")!;
  assert.ok(vpConj);
  assert.equal(vpConj.tag, "vp-coi-person-pronoun");
  const vpVerbs = ["plaire", "obéir", "répondre", "sourire"] as const;
  assert.equal(vpConj.rows.length, vpVerbs.length);
  vpVerbs.forEach((inf, idx) => {
    const v = conjByInf(inf);
    const row = vpConj.rows[idx];
    assert.equal(stripMarks(row[0]), inf);
    assert.deepEqual(row.slice(1).map(stripMarks), v.f.pres, `verbes-prep conj row ${inf} mismatch`);
  });

  // Also verify every Batch 8 point's tables have consistent column counts
  for (const id of BATCH_8) {
    const p = pointOf(id);
    for (const t of p.tables ?? []) {
      assert.ok(t.rows.length >= 2, `${id} table « ${t.title} » needs >= 2 rows`);
      for (const row of t.rows) {
        assert.equal(row.length, t.headers.length, `${id} table « ${t.title} » column mismatch`);
      }
    }
  }
});

test("preposition (Batch 8) quality guards: zero absolute wording, no ** / ①-⑩ / subjonctif, present-tense 了 guard, temps-expr depuis...que lock, 13 z fixes, 20 discourse/sprint refs & cross-point consistency", () => {
  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;

  const INV_SUFFIX = "(?:-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles))?";
  const MID_ADV =
    "(?:\\s+(?:ne|n'|pas|plus|jamais|rien|déjà|encore|toujours|bien|mal|mieux|beaucoup|peu|trop|tout|tous|fortement|nettement|définitivement|brusquement|brutalement|entièrement|complètement|récemment|finalement|vraiment|souvent|vite|profondément|longtemps|enfin|tout\\s+de\\s+suite|à\\s+peine))*";
  const PP =
    "(?:été|eu|vu|su|pu|dû|lu|cru|bu|plu|nu|tû|[\\p{L}-]+ée?s?|[\\p{L}-]{2,}[bcdfghjklmnpqrstvwxzç]ue?s?|(?:fini|parti|sorti|choisi|réussi|suivi|servi|dormi|senti|agi|fourni|saisi|ralenti|accompli|réuni|cueilli|accueilli|suffi|ri|souri)e?s?|(?:fait|dit|écrit|décrit|inscrit|construit|détruit|produit|réduit|conduit|traduit|introduit|ouvert|couvert|découvert|offert|souffert|mort|atteint|craint|peint|plaint|joint|rejoint|éteint|pris|appris|compris|repris|surpris|mis|admis|commis|permis|promis|remis|soumis|transmis|assis|acquis|inclus|exclus)e?s?)";
  const ETRE_MOTION_PP =
    "(?:allé|venu|revenu|devenu|parvenu|intervenu|survenu|arrivé|parti|reparti|entré|rentré|sorti|ressorti|monté|remonté|descendu|redescendu|tombé|retombé|resté|né|mort|passé|retourné)e?s?";
  const PAST_OR_DUR = new RegExp(
    [
      `(?:(?:^|[^\\p{L}])(?:ai|as|a|avons|avez|ont)|[jlmnst]['’](?:ai|as|a|avons|avez|ont))${INV_SUFFIX}${MID_ADV}\\s+${PP}(?=$|[^\\p{L}])`,
      `(?:(?:^|[^\\p{L}])(?:me|te|se|nous|vous)\\s+|[mts]['’])(?:suis|es|est|sommes|êtes|sont)${INV_SUFFIX}${MID_ADV}\\s+${PP}(?=$|[^\\p{L}])`,
      `(?<![cC]['’])(?:^|[^\\p{L}])(?:suis|es|est|sommes|êtes|sont)${INV_SUFFIX}${MID_ADV}\\s+${ETRE_MOTION_PP}(?=$|[^\\p{L}])`,
      `(?:^|[^\\p{L}])(?:avais|avait|avions|aviez|avaient|étais|était|étions|étiez|étaient|eut|eurent|fut|furent|leva|éteignirent)${INV_SUFFIX}(?=$|[^\\p{L}])`,
      `(?:^|[^\\p{L}])(?:voilà|ça fait|cela fait|il y a)\\s+[^.?!]+?\\bqu(?:e|['’])|(?:^|[^\\p{L}])depuis(?=$|[^\\p{L}])`,
    ].join("|"),
    "iu",
  );

  for (const id of BATCH_8) {
    const p = pointOf(id);
    const fields: [string, string][] = [
      ["intro", p.intro],
      ["motto", p.motto ?? ""],
      ...(p.decide ?? []).map((d, i): [string, string] => [`decide[${i}]`, d]),
      ["walk.s", p.walk?.s ?? ""],
      ["walk.z", p.walk?.z ?? ""],
      ...(p.walk?.steps ?? []).map((s, i): [string, string] => [`walk.steps[${i}]`, s.join(" ")]),
      ...p.rules.flatMap((r): [string, string][] => [
        [`rule.${r.id}.h`, r.h],
        [`rule.${r.id}.text`, r.text],
        ...(r.formula ?? []).map((f, i): [string, string] => [`rule.${r.id}.formula[${i}]`, f]),
        ...r.ex.map((e, i): [string, string] => [`rule.${r.id}.ex[${i}]`, e.join(" | ")]),
      ]),
      ...(p.tables ?? []).flatMap((t, ti): [string, string][] => [
        [`table[${ti}].title`, t.title],
        [`table[${ti}].caption`, t.caption ?? ""],
        [`table[${ti}].note`, t.note ?? ""],
        ...t.rows.flatMap((row, ri) => row.map((c, ci): [string, string] => [`table[${ti}].r[${ri}][${ci}]`, c])),
      ]),
      ...(p.pitfalls ?? []).flatMap((pf, i): [string, string][] => [
        [`pitfall[${i}].wrong`, pf.wrong],
        [`pitfall[${i}].right`, pf.right],
        [`pitfall[${i}].why`, pf.why],
      ]),
      ...(p.pairs ?? []).flatMap((pr, i): [string, string][] => [
        [`pair[${i}].a`, pr.a],
        [`pair[${i}].b`, pr.b],
        [`pair[${i}].d`, pr.d],
      ]),
    ];

    for (const [loc, txt] of fields) {
      assert.doesNotMatch(txt, ABS_RE, `Absolute wording at ${id}:${loc}: ${txt}`);
      assert.ok(!txt.toLowerCase().includes("subjonctif"), `${id}:${loc}: unexpected literal "subjonctif" in user-facing text`);
    }

    const scanForbiddenSyntax = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        assert.doesNotMatch(node, /\*\*/, `${path}: raw Markdown bold ** is not rendered by MixedGrammarText`);
        assert.doesNotMatch(node, /[①-⑩]/, `${path}: circled digit ①-⑩ must not appear in batch 8`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => scanForbiddenSyntax(v, `${path}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) scanForbiddenSyntax(v, `${path}.${k}`);
      }
    };
    scanForbiddenSyntax(p, id);

    const checkPresentLe = (loc: string, fr: string, zh: string): void => {
      const cleanFr = stripMarks(fr);
      if (zh.includes("了")) {
        assert.ok(PAST_OR_DUR.test(cleanFr), `${loc}: suspicious present-tense 了 in « ${cleanFr} » => « ${zh} »`);
      }
    };
    if (p.walk) checkPresentLe(`${id}.walk`, p.walk.s, p.walk.z);
    for (const r of p.rules) {
      for (const [fr, zh] of r.ex) checkPresentLe(`${id}.${r.id}`, fr, zh);
    }
  }

  const drillKey = (d: GrammarPoint["drills"][number]) => ("q" in d ? d.q : d.s);

  // Register & French accuracy locks across Batch 8
  const nt = pointOf("nombres-temps");
  assert.ok(!(nt.pitfalls ?? []).some((pf) => /dix-huit heures et demie/i.test(pf.wrong)), "nombres-temps must not fault dix-huit heures et demie in pitfalls");
  const adv = pointOf("adverbes");
  assert.ok(!(adv.pitfalls ?? []).some((pf) => /^Peut-être\s+il\b/i.test(pf.wrong)), "adverbes must not fault spoken Peut-être il in pitfalls");
  const prep = pointOf("prepositions");
  assert.ok(!(prep.pitfalls ?? []).some((pf) => /\ben vélo\b/i.test(pf.wrong)), "prepositions must not fault attested en vélo in pitfalls");
  assert.ok(!(prep.pitfalls ?? []).some((pf) => /\bpar kilo\b/i.test(pf.wrong)), "prepositions must not fault attested par kilo in pitfalls");

  // Legacy Batch 7 requirement (#8): temps-expr must NEVER fault grammatical « depuis + duration + que »
  const te = pointOf("temps-expr");
  const badDepuisQueRe = /depuis[^。；\n]{0,30}que[^。；\n]{0,25}(?:错|不能|不对|不接|不可|不说|绝不|\*depuis)|\*depuis[^。；\n]{0,30}que/i;
  const scanTempsExpr = (node: unknown, path: string): void => {
    if (typeof node === "string") {
      assert.doesNotMatch(node, badDepuisQueRe, `temps-expr false depuis...que error at ${path}: ${node}`);
    } else if (Array.isArray(node)) {
      node.forEach((v, i) => scanTempsExpr(v, `${path}[${i}]`));
    } else if (node && typeof node === "object") {
      for (const [k, v] of Object.entries(node)) scanTempsExpr(v, `${path}.${k}`);
    }
  };
  scanTempsExpr(te, "temps-expr");
  assert.ok(!(te.pitfalls ?? []).some((pf) => /\bdepuis\b.+\bque\b/i.test(pf.wrong)), "temps-expr pitfalls must not fault Depuis + duration + que");
  for (const dropped of [
    "Ça fait une heure que je t'attends !",
    "Il y a longtemps que je ne l'ai pas vu.",
    "Depuis deux heures que j'essaie de joindre le service client !",
  ]) {
    assert.equal(te.drills.some((d) => drillKey(d) === dropped), false, `temps-expr dropped drill still present: ${dropped}`);
  }
  for (const kept of [
    "J'habite dans ce quartier depuis cinq ans.",
    "Cela fait déjà trois quarts d'heure que j'ai attendu devant le cinéma, où es-tu ?",
    "Ça fait déjà vingt minutes que nous attendons le serveur.",
    "Il y a cinq ans que je travaille dans cette entreprise.",
  ]) {
    assert.equal(te.drills.find((d) => drillKey(d) === kept)?.g, "te-ca-fait-voila-que", `temps-expr kept drill missing/mis-tagged: ${kept}`);
  }

  // Verify all 13 present-tense Chinese (z) fixes landed in public/atlas/grammar.json
  const zFixes: readonly [pointId: string, match: string, expectedZ: string][] = [
    ["place-prep", "Ma collègue revient d'Argentine après deux semaines de mission.", "我同事出差两周后从阿根廷回来。"],
    ["place-prep", "Nous louons une petite maison dans le Périgord cet été.", "今年夏天我们在佩里戈尔地区租一栋小房子。"],
    ["place-prep", "Le train qui vient du Mans a dix minutes de retard.", "从勒芒开来的火车晚点十分钟。"],
    ["mots-confondus", "Notre chat a peur de l'aspirateur et file sous le canapé.", "我们的猫害怕吸尘器，一下子就钻到沙发底下。"],
    ["mots-confondus", "Après trois ans au Québec, Nadia rentre enfin en France chez ses parents.", "在魁北克待了三年后，纳迪娅终于回法国父母家。"],
    ["nombres-temps", "Le train de Marseille a un problème technique ; il va arriver en retard.", "马赛来的火车有技术故障，将会晚点到达。"],
    ["adverbes", "La marque lance de tout nouveaux modèles de vélos cet automne.", "这个品牌今年秋天推出全新款式的自行车。"],
    ["prepositions", "Après deux semaines de repos, Marc est de nouveau en forme.", "经过两周休息，马克又恢复好状态。"],
    ["prepositions", "Dans son roman, l'autrice parle de son enfance et de ses voyages.", "女作家在小说里讲述她的童年和她的旅行。"],
    ["lieu", "La zone protégée s'étend bien au-delà de la rivière.", "保护区的范围远远超出这条河。"],
    ["verbes-prep", "Cette méthode pédagogique semble porter ses fruits dès le premier trimestre.", "这种教学方法从第一学期起似乎就初见成效。"],
    ["verbes-prep", "Avec le retour du soleil, les terrasses commencent à se remplir dès midi.", "天气转晴后，露天座从中午起就开始坐满。"],
    ["verbes-prep", "Inès quitte l'agence vendredi : l'ambiance du bureau lui manque déjà.", "伊内斯周五就要离开事务所：她已经开始想念办公室的氛围。"],
  ];
  for (const [pid, match, expectedZ] of zFixes) {
    const found = pointOf(pid).drills.find((d) => drillKey(d) === match);
    assert.ok(found, `${pid}: missing drill for z-fix « ${match} »`);
    assert.equal(found.z, expectedZ, `${pid}: z-fix mismatch for « ${match} »`);
  }

  // Verify ALL 20 Batch 8 tag references in grammar-discourse.ts (7) and grammar-sprint.ts (13)
  const batch8Set = new Set<string>(BATCH_8);
  const discourseSlots = DISCOURSE_EXERCISES.flatMap((ex) => ex.slots).filter((s) => batch8Set.has(s.point));
  assert.equal(discourseSlots.length, 7, `expected 7 Batch 8 discourse slots, got ${discourseSlots.length}`);
  for (const slot of discourseSlots) {
    const pt = pointOf(slot.point);
    assert.ok(slot.tag && !/^[rt]\d+$/.test(slot.tag), `discourse ${slot.id}: legacy tag ${slot.tag}`);
    assert.ok(pt.rules.some((r) => r.id === slot.tag), `discourse ${slot.id}: unknown rule ${slot.point}#${slot.tag}`);
  }
  const sprintItems = GRAMMAR_SPRINT_BANK.filter((it) => batch8Set.has(it.point));
  assert.equal(sprintItems.length, 13, `expected 13 Batch 8 sprint items, got ${sprintItems.length}`);
  for (const item of sprintItems) {
    const pt = pointOf(item.point);
    assert.ok(item.tag && !/^[rt]\d+$/.test(item.tag), `sprint ${item.id}: legacy tag ${item.tag}`);
    assert.ok(pt.rules.some((r) => r.id === item.tag), `sprint ${item.id}: unknown rule ${item.point}#${item.tag}`);
  }
  assert.equal(discourseSlots.find((s) => s.id === "ct2")?.tag, "vp-verb-de-inf");
  assert.equal(discourseSlots.find((s) => s.id === "pu3")?.tag, "vp-verb-a-de-noun");
  assert.equal(sprintItems.find((i) => i.id === "gs-24")?.tag, "mc-amener-apporter");
  assert.equal(sprintItems.find((i) => i.id === "gs-67")?.tag, "vp-manquer-pairs");

  // Cross-point consistency with batches 1-7
  assert.ok(pointOf("mise-en-relief").rules.some((r) => r.id === "mr-voila-duree") && te.rules.some((r) => r.id === "te-ca-fait-voila-que"));
  assert.ok(pointOf("contraction").rules.some((r) => r.id === "place-names-contract") && pointOf("place-prep").rules.some((r) => r.id === "pp-article-cities"));
  assert.ok(pointOf("contraction").rules.some((r) => r.id === "a-composition-idiom") && prep.rules.some((r) => r.id === "prep-a-use-feature"));
  assert.ok(pointOf("modaux").rules.some((r) => r.id === "pouvoir-vs-savoir") && pointOf("mots-confondus").rules.some((r) => r.id === "mc-savoir-vs-pouvoir"));
  assert.ok(pointOf("adj-place").rules.some((r) => r.id === "adj-nouveau-neuf-nuances") && pointOf("mots-confondus").rules.some((r) => r.id === "mc-neuf-nouveau"));
  assert.ok(pointOf("proportion").rules.some((r) => r.id === "prop-million-vs-mille") && nt.rules.some((r) => r.id === "nt-vingt-cent-mille"));
  assert.ok(pointOf("indefinis").rules.some((r) => r.id === "indef-chaque-chacun") && nt.rules.some((r) => r.id === "nt-frequency-tous-par"));
  assert.ok(pointOf("indefinis").rules.some((r) => r.id === "indef-tout-adverb") && adv.rules.some((r) => r.id === "adv-tout-agree"));
  assert.ok(pointOf("indefinis").rules.some((r) => r.id === "indef-nimporte-nulle-part") && pointOf("lieu").rules.some((r) => r.id === "lieu-nulle-part"));
  assert.ok(pointOf("articles-nuances").rules.some((r) => r.id === "art-body-and-price") && prep.rules.some((r) => r.id === "prep-unit-price-le"));
  assert.ok(pointOf("infinitif").rules.some((r) => r.id === "inf-opinion-both") && pointOf("verbes-prep").rules.some((r) => r.id === "vp-direct-inf"));
  assert.ok(pointOf("pronoms-objet").rules.some((r) => r.id === "obj-cod-traps") && pointOf("verbes-prep").rules.some((r) => r.id === "vp-direct-noun-traps"));
  assert.ok(pointOf("pronoms-objet").rules.some((r) => r.id === "obj-coi-special-verbs") && pointOf("verbes-prep").rules.some((r) => r.id === "vp-coi-person-pronoun"));
  assert.ok(pointOf("pronoms-objet").rules.some((r) => r.id === "obj-penser-a-tonic") && pointOf("verbes-prep").rules.some((r) => r.id === "vp-coi-person-pronoun"));
  assert.ok(pointOf("registre-inversion").rules.some((r) => r.id === "ri-adverb-inv-basic") && adv.rules.some((r) => r.id === "adv-front-inversion"));
  assert.ok(pointOf("negation-nuances").rules.some((r) => r.id === "nn-chain-position") && pointOf("lieu").rules.some((r) => r.id === "lieu-nulle-part"));
});

test("preposition (Batch 8) final-review follow-ups: tier follows rule for typical sentences, dans drills on te-ilya-dans, single owner for tasse à / de café, lieu detail rule de-duplicated, translations add no information", () => {
  const drillBy = (pid: string, prefix: string) => {
    const hits = pointOf(pid).drills.filter((d) => d.s.startsWith(prefix));
    assert.equal(hits.length, 1, `${pid}: expected exactly 1 drill starting with « ${prefix} », got ${hits.length}`);
    return hits[0];
  };
  const ruleOf = (pid: string, rid: string) => {
    const r = pointOf(pid).rules.find((x) => x.id === rid);
    assert.ok(r, `${pid}: missing rule ${rid}`);
    return r;
  };

  // 1. Typical sentences of advanced rules carry no explicit detail tier; their tier follows the rule.
  for (const [pid, prefix, rid] of [
    ["mots-confondus", "C'est ma nouvelle voiture, mais je l'ai achetée d'occasion.", "mc-neuf-nouveau"],
    ["temps-expr", "Dorénavant, toutes les demandes de congé", "te-desormais-dorenavant"],
    ["temps-expr", "Le magasin a changé d'horaires : il ferme dorénavant", "te-desormais-dorenavant"],
  ] as const) {
    const d = drillBy(pid, prefix);
    assert.equal(d.g, rid);
    assert.equal(d.tier, undefined, `${pid}: « ${prefix} » must not carry an explicit tier`);
    assert.equal(ruleOf(pid, rid).tier, "advanced");
  }

  // 2. Drills testing « dans + durée » hang on te-ilya-dans.
  assert.equal(drillBy("temps-expr", "Installez-vous vite : le spectacle commence dans dix minutes.").g, "te-ilya-dans");
  assert.equal(drillBy("temps-expr", "Mon vol atterrira à Nice dans deux heures.").g, "te-ilya-dans");

  // 3a. tasse à café / tasse de café: pitfall, comparison table and pair share one owner rule.
  const prep = pointOf("prepositions");
  const owners = new Set<string | undefined>([
    ...(prep.pitfalls ?? []).filter((x) => x.wrong.includes("tasse à café")).map((x) => x.tag),
    ...(prep.tables ?? []).filter((t) => t.role !== "quickref" && t.rows.some((row) => row.join(" ").includes("tasse {p:de} café"))).map((t) => t.tag),
    ...(prep.pairs ?? []).filter((x) => x.a.includes("tasse à café") && x.b.includes("tasse de café")).map((x) => x.tag),
  ]);
  assert.deepEqual([...owners], ["prep-de-content-cat"]);

  // 3b. lieu detail rule only adds what the core rule lieu-dans-sur-a does not already teach.
  const nuance = ruleOf("lieu", "lieu-street-media-nuances");
  assert.equal(nuance.tier, "detail");
  assert.ok(nuance.ex.length >= 2);
  const nuanceText = [nuance.h, nuance.text, ...(nuance.formula ?? []), ...nuance.ex.flat()].map(stripMarks).join(" ");
  for (const dup of ["dans la rue", "dans cette petite rue", "sur la place", "dans le journal", "dans le livre"]) {
    assert.ok(!nuanceText.includes(dup), `lieu-street-media-nuances repeats core content « ${dup} »`);
  }

  // 4. Translations do not add information absent from the French.
  const exZh = (pid: string, rid: string, frPrefix: string) => {
    const ex = ruleOf(pid, rid).ex.find((e) => stripMarks(e[0]).startsWith(frPrefix));
    assert.ok(ex, `${pid} ${rid}: missing example « ${frPrefix} »`);
    return ex[1];
  };
  const adv = exZh("adverbes", "adv-adj-invariable", "Parle plus fort");
  assert.match(adv, /这些女生/);
  assert.doesNotMatch(adv, /两名/);
  const verres = exZh("lieu", "lieu-sur-vs-au-dessus", "Le serveur a posé deux verres");
  assert.match(verres, /两只杯子/);
  assert.doesNotMatch(verres, /水/);
  const plu = exZh("verbes-prep", "vp-coi-person-pronoun", "Je lui téléphone");
  assert.match(plu, /他们非常喜欢/);
  assert.doesNotMatch(plu, /客户/);
});

// ---------------- Batch 9 (clause) — Final batch (66/66 tiered) ----------------

const BATCH_9 = [
  "comparatif",
  "anteriorite",
  "cause-consequence",
  "opposition-concession",
  "but",
  "discours-indirect",
  "connecteurs",
  "comparaison-nuances",
  "hypothese-systeme",
] as const;

const BATCH_9_LEVEL: Record<(typeof BATCH_9)[number], "A2" | "B1" | "B2"> = {
  comparatif: "A2",
  anteriorite: "B1",
  "cause-consequence": "B1",
  "opposition-concession": "B1",
  but: "B1",
  "discours-indirect": "B2",
  connecteurs: "B2",
  "comparaison-nuances": "B2",
  "hypothese-systeme": "B2",
};

const BATCH_9_ENRICH = { ...enrichA1A2, ...enrichB1, ...enrichB2 };

for (const id of BATCH_9) {
  test(`clause (${id}): tiered structure, level, strict attachment, 1 quickref, 3 tiers, unique examples, drop <= 10%, alias drill guard`, () => {
    const p = pointOf(id);
    const base = baselinePoints.find((x) => x.id === id)!;
    assert.ok(base, `${id}: missing baseline point`);
    assert.equal(p.format, "tiered");
    assert.equal(p.category, "clause");
    assert.equal(p.level, BATCH_9_LEVEL[id]);
    assert.deepEqual(checkTieredPoint(p, { rules: base.rules.length, traps: base.traps.length }), []);
    assert.deepEqual(checkTieredDrills(p, p.drills), []);

    // motto <= 60 chars, decide 2..6 steps, no {} in walk.s or pairs[].a/b
    assert.ok(p.motto && p.motto.length <= 60 && stripMarks(p.motto).length <= 60, `${id}: motto length > 60`);
    assert.ok(p.decide && p.decide.length >= 2 && p.decide.length <= 6, `${id}: decide step count out of [2, 6]`);
    if (p.walk?.s) assert.doesNotMatch(p.walk.s, /[{}]/, `${id}: walk.s contains brace marks`);
    for (const pr of p.pairs ?? []) {
      assert.doesNotMatch(pr.a, /[{}]/, `${id}: pair.a contains brace marks`);
      assert.doesNotMatch(pr.b, /[{}]/, `${id}: pair.b contains brace marks`);
    }

    // exactly 1 quickref table
    const quickrefs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(quickrefs.length, 1, `${id}: expected 1 quickref table, got ${quickrefs.length}`);

    // strict attachment: every non-quickref table, pitfall, and pair hangs under a concrete rule id
    const ruleIds = new Set(p.rules.map((r) => r.id));
    for (const t of p.tables ?? []) {
      if (t.role !== "quickref") {
        assert.ok(t.tag && ruleIds.has(t.tag), `${id}: table « ${t.title} » must attach to a rule id via tag`);
      }
      assert.ok(t.rows.length >= 2, `${id} table « ${t.title} » needs >= 2 rows`);
      for (const row of t.rows) {
        assert.equal(row.length, t.headers.length, `${id} table « ${t.title} » column mismatch`);
      }
    }
    for (const pf of p.pitfalls ?? []) {
      assert.ok(pf.tag && ruleIds.has(pf.tag), `${id}: pitfall « ${pf.wrong} » must attach to a rule id via tag`);
    }
    for (const pr of p.pairs ?? []) {
      assert.ok(pr.tag && ruleIds.has(pr.tag), `${id}: pair « ${pr.a} » must attach to a rule id via tag`);
    }

    // every tagAliases target must carry >= 1 drill (no 0-drill zombie target)
    for (const [alias, target] of Object.entries(p.tagAliases ?? {})) {
      const count = p.drills.filter((d) => d.g === target).length;
      assert.ok(count >= 1, `${id}: tagAlias ${alias} -> ${target} has 0 drills`);
    }

    // all 3 tiers non-empty, no ①-⑩ in rule text, >= 2 unique examples per rule
    for (const tier of GRAMMAR_TIERS) {
      assert.ok(p.rules.some((r) => r.tier === tier), `${id}: tier ${tier} is empty`);
    }
    const seenEx = new Set<string>();
    for (const r of p.rules) {
      assert.doesNotMatch(r.text, /[①-⑩]/, `${id} ${r.id}: circled number in rule text`);
      assert.ok(r.ex.length >= 2, `${id} ${r.id}: needs >= 2 examples`);
      for (const ex of r.ex) {
        const plain = stripMarks(ex[0]).trim();
        assert.ok(!seenEx.has(plain), `${id}: duplicate example « ${plain} »`);
        seenEx.add(plain);
      }
    }

    // drop rate <= 10% computed from enrich/*.json drillPatches
    const patches = BATCH_9_ENRICH[id]?.drillPatches ?? [];
    assert.ok(patches.length > 0, `${id}: missing drillPatches`);
    const dropped = patches.filter((x) => x.drop === true).length;
    const origCount = patches.length;
    assert.equal(p.drills.length, origCount - dropped, `${id}: kept drills should equal patches - dropped`);
    assert.ok(dropped <= Math.floor(origCount * 0.1), `${id}: dropped ${dropped}/${origCount} exceeds 10%`);
  });
}

test("clause (Batch 9) verb forms vs conj.json: discours-indirect quickref, hypothese-systeme tables, valoir / être / pleuvoir", () => {
  const etre = conjByInf("être");
  const avoir = conjByInf("avoir");
  const valoir = conjByInf("valoir");
  const pleuvoir = conjByInf("pleuvoir");
  const venir = conjByInf("venir");
  const aller = conjByInf("aller");
  const vouloir = conjByInf("vouloir");
  const faire = conjByInf("faire");
  const partir = conjByInf("partir");
  const acheter = conjByInf("acheter");

  // 1. comparatif il vaut mieux uses conj.json valoir pres[2]
  const comp = pointOf("comparatif");
  const vautPf = (comp.pitfalls ?? []).find((pf) => pf.wrong === "Il faut mieux partir tôt.")!;
  assert.ok(vautPf);
  assert.equal(extractMarkedVerbs(vautPf.right)[0], valoir.f.pres[2]);

  // 2. discours-indirect quickref backshift forms match conj.json
  const di = pointOf("discours-indirect");
  const diQr = di.tables!.find((t) => t.role === "quickref")!;
  assert.equal(diQr.rows.length, 8);
  assert.deepEqual(extractMarkedVerbs(diQr.rows[0][2]), [etre.f.imp[2]]);
  assert.deepEqual(extractMarkedVerbs(diQr.rows[1][2]), [avoir.f.imp[2]]);
  assertPpForm("finir", "fini", false, false, "discours-indirect quickref");
  assert.ok(stripMarks(diQr.rows[1][2]).includes(`${avoir.f.imp[2]} fini`));
  assert.deepEqual(extractMarkedVerbs(diQr.rows[2][2]), [venir.f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(diQr.rows[3][2]), [avoir.f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(diQr.rows[4][2]), [aller.f.imp[2]]);
  assert.deepEqual(extractMarkedVerbs(diQr.rows[5][2]), [venir.f.imp[2]]);
  assert.deepEqual(extractMarkedVerbs(diQr.rows[6][2]), [vouloir.f.cond[2]]);

  // 3. opposition-concession & hypothese-systeme subjunctive / conditional forms match conj.json
  const oc = pointOf("opposition-concession");
  const ocMoodTbl = oc.tables!.find((t) => t.title === "对比与让步语式速分表")!;
  assert.ok(ocMoodTbl);
  assert.deepEqual(extractMarkedVerbs(ocMoodTbl.rows[2][3]), [etre.f.subj[2]]);
  const ocQuelEx = oc.rules.find((r) => r.id === "oc-quel-que-soit")!.ex;
  assert.ok(stripMarks(ocQuelEx[0][0]).includes(etre.f.subj[2]));
  assert.ok(stripMarks(ocQuelEx[1][0]).includes(etre.f.subj[5]));
  const ocBienEx = oc.rules.find((r) => r.id === "oc-bien-que-meme-si")!.ex;
  assert.ok(stripMarks(ocBienEx[0][0]).includes(pleuvoir.f.subj[2]));

  const hyp = pointOf("hypothese-systeme");
  const hypQr = hyp.tables!.find((t) => t.role === "quickref")!;
  assert.equal(hypQr.rows.length, 5);
  assert.deepEqual(extractMarkedVerbs(hypQr.rows[0][3]), [vouloir.f.pres[1], partir.f.fut[2]]);
  assert.deepEqual(extractMarkedVerbs(hypQr.rows[1][3]), [etre.f.imp[0], acheter.f.cond[0]]);
  assert.deepEqual(extractMarkedVerbs(hypQr.rows[2][3]), [
    `${avoir.f.imp[1]} ${conjByInf("travailler").pp}`,
    `${avoir.f.cond[1]} ${conjByInf("réussir").pp}`,
  ]);
  assert.deepEqual(extractMarkedVerbs(hypQr.rows[3][3]), [`${avoir.f.imp[0]} ${conjByInf("étudier").pp}`, etre.f.cond[0]]);
  assertPpForm("oublier", "oublié", false, false, "hypothese-systeme quickref");
  assert.deepEqual(extractMarkedVerbs(hypQr.rows[4][3]), [etre.f.imp[0], avoir.f.cond[0], "oublié"]);

  const hypConjTbl = hyp.tables!.find((t) => t.title === "条件与假设连词语式分工表")!;
  assert.ok(hypConjTbl);
  assert.deepEqual(extractMarkedVerbs(hypConjTbl.rows[0][3]), [partir.f.pres[1]]);
  assert.deepEqual(extractMarkedVerbs(hypConjTbl.rows[2][3]), [faire.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(hypConjTbl.rows[3][3]), [etre.f.subj[1]]);
  assert.deepEqual(extractMarkedVerbs(hypConjTbl.rows[4][3]), [etre.f.subj[2]]);
  assert.deepEqual(extractMarkedVerbs(hypConjTbl.rows[6][3]), [pleuvoir.f.cond[2]]);
  assert.deepEqual(extractMarkedVerbs(hypConjTbl.rows[8][3]), [venir.f.cond[2]]);
});

test("clause (Batch 9) quality guards: 66/66 all tiered, zero absolute wording, no ** / ①-⑩ / subjonctif, present-tense 了 guard, register/malgré que locks, 6 explicit detail drills, 19 z fixes, 65 discourse/sprint refs & cross-point consistency", () => {
  // Final series milestone: ALL 66 shipped grammar points are tiered
  assert.equal(grammar.points.length, 66);
  assert.equal(grammar.points.filter((p) => p.format === "tiered").length, 66, "all 66 points must be tiered");

  const ABS_RE = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  const INV_SUFFIX = "(?:-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles))?";
  const MID_ADV =
    "(?:\\s+(?:ne|n'|pas|plus|jamais|rien|déjà|encore|toujours|bien|mal|mieux|beaucoup|peu|trop|tout|tous|fortement|nettement|définitivement|brusquement|brutalement|entièrement|complètement|récemment|finalement|vraiment|souvent|vite|profondément|longtemps|enfin|quand\\s+même|tout\\s+de\\s+suite|à\\s+peine))*";
  const PP =
    "(?:été|eu|vu|su|pu|dû|lu|cru|bu|plu|nu|tû|[\\p{L}-]+ée?s?|[\\p{L}-]{2,}[bcdfghjklmnpqrstvwxzç]ue?s?|(?:fini|parti|sorti|choisi|réussi|suivi|servi|dormi|senti|agi|fourni|saisi|ralenti|accompli|réuni|cueilli|accueilli|suffi|ri|souri)e?s?|(?:fait|dit|écrit|décrit|inscrit|construit|détruit|produit|réduit|conduit|traduit|introduit|ouvert|couvert|découvert|offert|souffert|mort|atteint|craint|peint|plaint|joint|rejoint|éteint|pris|appris|compris|repris|surpris|mis|admis|commis|permis|promis|remis|soumis|transmis|assis|acquis|inclus|exclus)e?s?)";
  const ETRE_MOTION_PP =
    "(?:allé|venu|revenu|devenu|parvenu|intervenu|survenu|arrivé|parti|reparti|entré|rentré|sorti|ressorti|monté|remonté|descendu|redescendu|tombé|retombé|resté|né|mort|passé|retourné)e?s?";
  const PAST_OR_DUR = new RegExp(
    [
      `(?:(?:^|[^\\p{L}])(?:ai|as|a|avons|avez|ont)|[jlmnst]['’](?:ai|as|a|avons|avez|ont))${INV_SUFFIX}${MID_ADV}\\s+${PP}(?=$|[^\\p{L}])`,
      `(?:(?:^|[^\\p{L}])(?:me|te|se|nous|vous)\\s+|[mts]['’])(?:suis|es|est|sommes|êtes|sont)${INV_SUFFIX}${MID_ADV}\\s+${PP}(?=$|[^\\p{L}])`,
      `(?<![cC]['’])(?:^|[^\\p{L}])(?:suis|es|est|sommes|êtes|sont)${INV_SUFFIX}${MID_ADV}\\s+${ETRE_MOTION_PP}(?=$|[^\\p{L}])`,
      `(?:^|[^\\p{L}])(?:avais|avait|avions|aviez|avaient|étais|était|étions|étiez|étaient|eut|eurent|fut|furent|leva|éteignirent)${INV_SUFFIX}(?=$|[^\\p{L}])`,
      `(?:^|[^\\p{L}])(?:voilà|ça fait|cela fait|il y a)\\s+[^.?!]+?\\bqu(?:e|['’])|(?:^|[^\\p{L}])depuis(?=$|[^\\p{L}])`,
    ].join("|"),
    "iu",
  );

  for (const id of BATCH_9) {
    const p = pointOf(id);
    const fields: [string, string][] = [
      ["intro", p.intro],
      ["motto", p.motto ?? ""],
      ...(p.decide ?? []).map((d, i): [string, string] => [`decide[${i}]`, d]),
      ["walk.s", p.walk?.s ?? ""],
      ["walk.z", p.walk?.z ?? ""],
      ...(p.walk?.steps ?? []).map((s, i): [string, string] => [`walk.steps[${i}]`, s.join(" ")]),
      ...p.rules.flatMap((r): [string, string][] => [
        [`rule.${r.id}.h`, r.h],
        [`rule.${r.id}.text`, r.text],
        ...(r.formula ?? []).map((f, i): [string, string] => [`rule.${r.id}.formula[${i}]`, f]),
        ...r.ex.map((e, i): [string, string] => [`rule.${r.id}.ex[${i}]`, e.join(" | ")]),
      ]),
      ...(p.tables ?? []).flatMap((t, ti): [string, string][] => [
        [`table[${ti}].title`, t.title],
        [`table[${ti}].caption`, t.caption ?? ""],
        [`table[${ti}].note`, t.note ?? ""],
        ...t.rows.flatMap((row, ri) => row.map((c, ci): [string, string] => [`table[${ti}].r[${ri}][${ci}]`, c])),
      ]),
      ...(p.pitfalls ?? []).flatMap((pf, i): [string, string][] => [
        [`pitfall[${i}].wrong`, pf.wrong],
        [`pitfall[${i}].right`, pf.right],
        [`pitfall[${i}].why`, pf.why],
      ]),
      ...(p.pairs ?? []).flatMap((pr, i): [string, string][] => [
        [`pair[${i}].a`, pr.a],
        [`pair[${i}].b`, pr.b],
        [`pair[${i}].d`, pr.d],
      ]),
    ];

    for (const [loc, txt] of fields) {
      assert.doesNotMatch(txt, ABS_RE, `Absolute wording at ${id}:${loc}: ${txt}`);
      assert.ok(!txt.toLowerCase().includes("subjonctif"), `${id}:${loc}: unexpected literal "subjonctif" in user-facing text`);
    }

    const scanForbiddenSyntax = (node: unknown, path: string): void => {
      if (typeof node === "string") {
        assert.doesNotMatch(node, /\*\*/, `${path}: raw Markdown bold ** is not rendered by MixedGrammarText`);
        assert.doesNotMatch(node, /[①-⑩]/, `${path}: circled digit ①-⑩ must not appear in batch 9`);
      } else if (Array.isArray(node)) {
        node.forEach((v, i) => scanForbiddenSyntax(v, `${path}[${i}]`));
      } else if (node && typeof node === "object") {
        for (const [k, v] of Object.entries(node)) scanForbiddenSyntax(v, `${path}.${k}`);
      }
    };
    scanForbiddenSyntax(p, id);

    const checkPresentLe = (loc: string, fr: string, zh: string): void => {
      const cleanFr = stripMarks(fr);
      const cleanZh = zh.replace(/为了|了解/g, "");
      if (cleanZh.includes("了")) {
        assert.ok(PAST_OR_DUR.test(cleanFr), `${loc}: suspicious present-tense 了 in « ${cleanFr} » => « ${zh} »`);
      }
    };
    if (p.walk) checkPresentLe(`${id}.walk`, p.walk.s, p.walk.z);
    for (const r of p.rules) {
      for (const [fr, zh] of r.ex) checkPresentLe(`${id}.${r.id}`, fr, zh);
    }
  }

  const drillKey = (d: GrammarPoint["drills"][number]) => ("q" in d ? d.q : d.s);

  // Register & malgré que / après que / comparatif search locks
  const comp = pointOf("comparatif");
  assert.ok(
    (comp.pitfalls ?? []).some((pf) => pf.wrong === "Ce vin est plus bon que l'autre." && pf.right === "Ce vin est {a:meilleur} que l'autre."),
    "comparatif must preserve the Ce vin est plus bon pitfall",
  );
  const ant = pointOf("anteriorite");
  assert.ok(!(ant.pitfalls ?? []).some((pf) => /\baprès qu/i.test(pf.wrong)), "anteriorite must not put spoken après que + subj in pitfalls");
  const antApres55 = ant.drills.find((d) => drillKey(d) === "Le quartier redevient calme après que les touristes soient partis.")!;
  assert.equal(antApres55.g, "ant-apres-que-ind");
  assert.equal(antApres55.tier, undefined, "anteriorite #55 follows ant-apres-que-ind (advanced), no explicit detail");

  const cc = pointOf("cause-consequence");
  assert.ok(!(cc.pitfalls ?? []).some((pf) => /\b(du coup|c'est pour ça que)\b/i.test(pf.wrong)), "cause-consequence must not put spoken consequence registers in pitfalls");

  const oc = pointOf("opposition-concession");
  const conn = pointOf("connecteurs");
  assert.ok(!(oc.decide ?? []).some((s) => s.includes("*malgré que")), "opposition-concession decide must not contain *malgré que");
  for (const [pt, rid] of [
    [oc, "oc-malgre-adverbs"],
    [conn, "conn-concess-prep-adv"],
  ] as const) {
    const ruleText = pt.rules.find((r) => r.id === rid)!.text;
    assert.match(ruleText, /malgré qu'il en ait/, `${pt.id}#${rid} must keep literary malgré qu'il en ait`);
    const dump = JSON.stringify(pt);
    assert.ok(!dump.includes("规范语法不接受") && !dump.includes("传统规范语法不认可"), `${pt.id}: forbidden absolute ban wording`);
    assert.ok(!(pt.pitfalls ?? []).some((pf) => /\b(malgré qu|par contre|quand même)\b/i.test(pf.wrong)), `${pt.id}: register difference must not be in pitfalls`);
  }

  // Exact 6 explicit tier:"detail" drills (Malgré que + subj error-fix & MC drills without formal register prompt)
  const explicitDetailDrills = BATCH_9.flatMap((id) =>
    pointOf(id)
      .drills.filter((d) => d.tier === "detail")
      .map((d) => `${id}::${drillKey(d)}`),
  );
  assert.deepEqual(explicitDetailDrills, [
    "opposition-concession::Nous avons décidé de maintenir la sortie, bien qu'il fasse très froid.",
    "opposition-concession::Malgré qu'elle ait beaucoup travaillé, elle n'a pas obtenu le poste.",
    "opposition-concession::Malgré qu'il soit fatigué, il continue à travailler.",
    "connecteurs::Bien que les tarifs aient augmenté, le train reste très fréquenté.",
    "connecteurs::Malgré qu'elle soit très expérimentée, elle prépare toujours chaque entretien avec soin.",
    "connecteurs::Malgré qu'il pleuve, nous sortirons.",
  ]);

  // Batch 9 targeted rework regression locks:
  // 1. opposition-concession #15 (« quand même ») attaches to oc-quand-meme-reproach
  const ocQuandMeme15 = oc.drills.find((d) => drillKey(d) === "Je n'ai pas faim, mais je vais manger quand même.");
  assert.ok(ocQuandMeme15, "opposition-concession: missing quand même drill #15");
  assert.equal(ocQuandMeme15.g, "oc-quand-meme-reproach");
  // 2. comparatif#comp-poss-superlatif ex[0] is single-clause natural French matching Chinese 1-to-1
  const compPossEx0 = comp.rules.find((r) => r.id === "comp-poss-superlatif")!.ex[0];
  assert.equal(compPossEx0[0], "C'est mon {k:plus} beau souvenir d'enfance.");
  assert.equal(compPossEx0[1], "这是我童年最美好的回忆。");
  assert.doesNotMatch(compPossEx0[1], /她是我/);
  // 3. anteriorite#ant-tense-pairing ex[0] & discours-indirect#di-proche-shift ex[1] do not add unstated info
  const antPairEx0 = ant.rules.find((r) => r.id === "ant-tense-pairing")!.ex[0];
  assert.equal(antPairEx0[1], "她送完孩子后就去办公室。");
  assert.doesNotMatch(antPairEx0[1], /每天/);
  const diProcheEx1 = pointOf("discours-indirect").rules.find((r) => r.id === "di-proche-shift")!.ex[1];
  assert.equal(diProcheEx1[1], "「航班刚降落。」→ 有人通知航班刚降落。");
  assert.doesNotMatch(diProcheEx1[1], /广播/);
  // 4. cause-consequence étant donné wording consistency & anteriorite quickref header accuracy
  assert.match(cc.decide![1], /通常不变形的 étant donné/);
  assert.match(cc.rules.find((r) => r.id === "cc-cause-formal")!.ex[0][2] ?? "", /通常不变形/);
  assert.equal(ant.tables!.find((t) => t.role === "quickref")!.headers[2], "同主语（不定式 / 副动词）");
  // 5. Tier 3 rework regression locks: comparaison-nuances#cn-comme-si 1st-person avais commis, cause-consequence#cc-cause-prep translation & table title
  const cnCommeSiEx1 = pointOf("comparaison-nuances").rules.find((r) => r.id === "cn-comme-si")!.ex[1];
  assert.match(cnCommeSiEx1[2] ?? "", /avais commis/);
  assert.doesNotMatch(cnCommeSiEx1[2] ?? "", /avait commis/);
  const ccCausePrepEx1 = cc.rules.find((r) => r.id === "cc-cause-prep")!.ex[1];
  assert.doesNotMatch(ccCausePrepEx1[1], /很大/);
  assert.ok(
    cc.tables!.some((t) => t.tag === "cc-cause-prep" && t.title === "原因连词与介词色彩分工表"),
    "cause-consequence cc-cause-prep table title must say 原因连词与介词色彩分工表",
  );
  // 6. Final-review (Opus) follow-ups: oc-sans-que drops the loose bien que … ne … pas analogy; di-coord-repeat ex[1] adds no meaning; but #43 hangs on but-de-peur-crainte
  const ocSansQueText = oc.rules.find((r) => r.id === "oc-sans-que")!.text;
  assert.doesNotMatch(ocSansQueText, /bien que/, "oc-sans-que must not equate sans que with bien que … ne … pas");
  assert.match(ocSansQueText, /在……没有……的情况下/);
  const diCoordEx1 = pointOf("discours-indirect").rules.find((r) => r.id === "di-coord-repeat")!.ex[1];
  assert.equal(diCoordEx1[1], "她问我是来还是留在家里。");
  assert.doesNotMatch(diCoordEx1[1], /跟去/);
  const butDePeur43 = pointOf("but").drills[42];
  assert.equal(drillKey(butDePeur43), "Nous sommes partis une heure plus tôt de peur de rater notre correspondance.");
  assert.equal(butDePeur43.g, "but-de-peur-crainte", "but #43 (de peur de rater) attaches to but-de-peur-crainte");
  assert.equal(butDePeur43.tier, undefined, "but #43 inherits the advanced tier of but-de-peur-crainte");

  // Verify all 19 present-tense Chinese (z) fixes landed in public/atlas/grammar.json
  const zFixes: readonly [pointId: string, match: string, expectedZ: string][] = [
    ["anteriorite", "Maintenant que vous savez toute la vérité, quelle décision allez-vous prendre ?", "既然您现在知道整个真相，您打算做什么决定？"],
    ["anteriorite", "Le quartier redevient calme après que les touristes soient partis.", "游客离开以后，这个街区又恢复宁静。"],
    ["cause-consequence", "Nous pensions que le concert commençait à vingt heures ; en effet, il débute à dix-neuf heures trente.", "我们以为音乐会八点开始；其实，它七点半就开始。"],
    ["cause-consequence", "Cette ville attire de nombreux cyclistes : en effet, la mairie a créé de nouvelles pistes sécurisées.", "这座城市吸引着众多骑行者：确实，市政府新建了许多安全的自行车道。"],
    ["opposition-concession", "Le budget a été réduit de moitié ; néanmoins, l'équipe maintient l'ensemble du programme.", "预算被削减了一半；尽管如此，团队仍然保留整个项目。"],
    ["opposition-concession", "Aussi surprenant que cela puisse paraître, ce petit village attire des visiteurs du monde entier.", "不管这听起来多么令人惊讶，这个小村庄吸引着来自世界各地的游客。"],
    ["opposition-concession", "Il arrive avec une heure de retard sans s'excuser : il exagère quand même !", "他迟到一个小时还不道歉：他也太过分了吧！"],
    ["opposition-concession", "Elle modifie le calendrier, bien que son équipe ne le sache pas.", "她在团队不知情的情况下修改日程表。"],
    ["but", "Nadia vérifie deux fois l'adresse. Elle ne veut pas se tromper de rue.", "纳迪亚把地址核对两遍，生怕走错街。"],
    ["discours-indirect", "Elle veut savoir ce qui se passe.", "她想知道正在发生什么。"],
    ["connecteurs", "La procédure est si complexe que de nombreux candidats abandonnent en cours de route.", "这项程序如此复杂，以至于许多申请者中途放弃。"],
    ["connecteurs", "Ce médicament est très efficace. Les symptômes disparaissent en une heure.", "这种药如此有效，以至于症状一小时内就会消失。"],
    ["connecteurs", "Ce quartier est excentré. Il attire de nombreuses familles.", "尽管这个街区位置偏远，它还是吸引着许多家庭。"],
    ["connecteurs", "Le ministère lance une campagne de prévention afin que les jeunes conducteurs soient plus prudents.", "主管部门发起一项预防宣传活动，以便年轻驾驶者更加谨慎。"],
    ["connecteurs", "La médiathèque élargit ses horaires. Les salariés peuvent venir après le travail.", "多媒体图书馆延长开放时间，好让上班族下班后也能来。"],
    ["connecteurs", "Comme le nombre de candidats a doublé cette année, le jury prolonge les entretiens.", "由于今年候选人数翻了一番，评审团延长面试时间。"],
    ["connecteurs", "Le musée restera ouvert jusqu'à vingt-deux heures, car la nocturne attire beaucoup de visiteurs.", "博物馆将开放到晚上十点，因为夜场吸引着许多参观者。"],
    ["connecteurs", "Le journaliste interroge plusieurs témoins pour que son article soit plus équilibré.", "记者采访多位目击者，好让他的文章更客观平衡。"],
    ["comparaison-nuances", "Nos deux propositions aboutissent aux mêmes conclusions que le rapport officiel.", "我们的两项提议得出与官方报告相同的结论。"],
  ];
  for (const [pid, match, expectedZ] of zFixes) {
    const found = pointOf(pid).drills.find((d) => drillKey(d) === match);
    assert.ok(found, `${pid}: missing drill for z-fix « ${match} »`);
    assert.equal(found.z, expectedZ, `${pid}: z-fix mismatch for « ${match} »`);
  }

  // Verify ALL 65 Batch 9 tag references in grammar-discourse.ts (43) and grammar-sprint.ts (22) — and 0 legacy tags across entire app
  const batch9Set = new Set<string>(BATCH_9);
  const allDiscourseSlots = DISCOURSE_EXERCISES.flatMap((ex) => ex.slots);
  for (const slot of allDiscourseSlots) {
    assert.ok(slot.tag && !/^[rt]\d+$/.test(slot.tag), `discourse ${slot.id}: legacy tag ${slot.tag}`);
  }
  const discourseSlots = allDiscourseSlots.filter((s) => batch9Set.has(s.point));
  assert.equal(discourseSlots.length, 43, `expected 43 Batch 9 discourse slots, got ${discourseSlots.length}`);
  for (const slot of discourseSlots) {
    const pt = pointOf(slot.point);
    assert.ok(pt.rules.some((r) => r.id === slot.tag), `discourse ${slot.id}: unknown rule ${slot.point}#${slot.tag}`);
  }
  for (const item of GRAMMAR_SPRINT_BANK) {
    assert.ok(item.tag && !/^[rt]\d+$/.test(item.tag), `sprint ${item.id}: legacy tag ${item.tag}`);
  }
  const sprintItems = GRAMMAR_SPRINT_BANK.filter((it) => batch9Set.has(it.point));
  assert.equal(sprintItems.length, 22, `expected 22 Batch 9 sprint items, got ${sprintItems.length}`);
  for (const item of sprintItems) {
    const pt = pointOf(item.point);
    assert.ok(pt.rules.some((r) => r.id === item.tag), `sprint ${item.id}: unknown rule ${item.point}#${item.tag}`);
  }
  // Lock key non-alias / legacy-misalignment fixes
  assert.equal(discourseSlots.find((s) => s.id === "cm2")?.tag, "cn-dautant-plus");
  assert.equal(discourseSlots.find((s) => s.id === "cm4")?.tag, "cn-tout-aussi-autant");
  assert.equal(discourseSlots.find((s) => s.id === "cr1")?.tag, "oc-encore-que");
  assert.equal(discourseSlots.find((s) => s.id === "dif4")?.tag, "di-imperatif-de-inf");
  assert.equal(discourseSlots.find((s) => s.id === "fa3")?.tag, "ant-other-ind-conjs");
  assert.equal(discourseSlots.find((s) => s.id === "tq2")?.tag, "oc-si-aussi-tout-que");
  assert.equal(sprintItems.find((i) => i.id === "gs-19")?.tag, "comp-meilleur-mieux");
  assert.equal(sprintItems.find((i) => i.id === "gs-28")?.tag, "comp-meilleur-mieux");
  assert.equal(sprintItems.find((i) => i.id === "gs-53")?.tag, "conn-cause-noun");
  assert.equal(sprintItems.find((i) => i.id === "gs-65")?.tag, "cn-dautant-plus");
  assert.equal(sprintItems.find((i) => i.id === "gs-66")?.tag, "cc-cause-prep");
  assert.equal(sprintItems.find((i) => i.id === "gs-82")?.tag, "conn-concess-idioms");
  assert.equal(sprintItems.find((i) => i.id === "gs-84")?.tag, "ant-apres-pronominal");

  // Cross-point consistency with batches 1-8
  const butPt = pointOf("but");
  const di = pointOf("discours-indirect");
  const cn = pointOf("comparaison-nuances");
  const hyp = pointOf("hypothese-systeme");
  assert.ok(pointOf("negation-nuances").rules.some((r) => r.id === "nn-plus-pronunciation") && comp.rules.some((r) => r.id === "comp-plus-pron"));
  assert.ok(pointOf("proportion").rules.some((r) => r.id === "prop-approx-words") && comp.rules.some((r) => r.id === "comp-plus-de-num") && cn.rules.some((r) => r.id === "cn-plus-de-num"));
  assert.ok(pointOf("infinitif").rules.some((r) => r.id === "inf-passe") && ant.rules.some((r) => r.id === "ant-apres-inf-passe"));
  assert.ok(pointOf("subjonctif").rules.some((r) => r.id === "subj-apres-que") && pointOf("subj-indicatif").rules.some((r) => r.id === "mood-apres-avant-que") && pointOf("futur-anterieur").rules.some((r) => r.id === "fa-apres-tant-que") && ant.rules.some((r) => r.id === "ant-apres-que-ind"));
  assert.ok(pointOf("subj-indicatif").rules.some((r) => r.id === "mood-same-subject") && pointOf("temps-expr").rules.some((r) => r.id === "te-depuis-que") && ant.rules.some((r) => r.id === "ant-jusqua-depuis"));
  assert.ok(pointOf("negation-nuances").rules.some((r) => r.id === "nn-ne-expletif-subj") && ant.rules.some((r) => r.id === "ant-avant-ne-expletif") && butPt.rules.some((r) => r.id === "but-de-peur-crainte"));
  assert.ok(pointOf("passe-simple").rules.some((r) => r.id === "ps-passe-anterieur") && ant.rules.some((r) => r.id === "ant-passe-anterieur-idioms"));
  assert.ok(pointOf("mots-confondus").rules.some((r) => r.id === "mc-avoir-tres-etats") && cc.rules.some((r) => r.id === "cc-degree-avoir-state"));
  assert.ok(pointOf("registre-inversion").rules.some((r) => r.id === "ri-aussi-therefore") && cc.rules.some((r) => r.id === "cc-dou-aussi-inv"));
  assert.ok(cc.rules.some((r) => r.id === "cc-en-effet-vs-fait") && conn.rules.some((r) => r.id === "conn-en-effet-en-fait"));
  assert.ok(pointOf("infinitif").rules.some((r) => r.id === "inf-conj-pairs") && oc.rules.some((r) => r.id === "oc-sans-que") && butPt.rules.some((r) => r.id === "but-same-subject-inf"));
  assert.ok(pointOf("subj-indicatif").rules.some((r) => r.id === "mood-de-sorte-que") && butPt.rules.some((r) => r.id === "but-de-sorte-mood"));
  assert.ok(pointOf("infinitif").rules.some((r) => r.id === "inf-perception-motion") && butPt.rules.some((r) => r.id === "but-coord-et-que"));
  assert.ok(pointOf("conditionnel").rules.some((r) => r.id === "cond-future-in-past") && pointOf("cond-passe").rules.some((r) => r.id === "cp-future-in-past") && pointOf("plus-que-parfait").rules.some((r) => r.id === "pqp-indirect") && pointOf("futur-anterieur").rules.some((r) => r.id === "fa-indirect-shift") && di.rules.some((r) => r.id === "di-tense-shift"));
  assert.ok(pointOf("interrogation").rules.some((r) => r.id === "int-indirect-q") && di.rules.some((r) => r.id === "di-questions-si-ce"));
  assert.ok(pointOf("subjonctif").rules.some((r) => r.id === "subj-b2-conjs") && pointOf("subj-indicatif").rules.some((r) => r.id === "mood-ind-conjs") && pointOf("subj-indicatif").rules.some((r) => r.id === "mood-subj-conjs") && conn.rules.some((r) => r.id === "conn-concess-clause"));
  assert.ok(pointOf("conditionnel").rules.some((r) => r.id === "cond-on-dirait") && cn.rules.some((r) => r.id === "cn-appear-on-dirait"));
  assert.ok(pointOf("negation-nuances").rules.some((r) => r.id === "nn-ne-expletif-comp-bound") && cn.rules.some((r) => r.id === "cn-ne-expletif-le"));
  assert.ok(pointOf("conditionnel").rules.some((r) => r.id === "si-hypothese") && pointOf("cond-passe").rules.some((r) => r.id === "cp-si-three") && pointOf("plus-que-parfait").rules.some((r) => r.id === "si-pqp") && hyp.rules.some((r) => r.id === "hyp-si-three"));
  assert.ok(pointOf("futur-anterieur").rules.some((r) => r.id === "fa-si-boundary") && hyp.rules.some((r) => r.id === "hyp-si-indirect-q"));
  assert.ok(pointOf("cond-passe").rules.some((r) => r.id === "cp-mixed-hypothese") && pointOf("plus-que-parfait").rules.some((r) => r.id === "pqp-mixed-regret") && hyp.rules.some((r) => r.id === "hyp-mixed-tenses"));
  assert.ok(pointOf("cond-passe").rules.some((r) => r.id === "cp-cond-subjonctif") && pointOf("cond-passe").rules.some((r) => r.id === "cp-suppose-admet") && hyp.rules.some((r) => r.id === "hyp-conjs-subj"));
  assert.ok(pointOf("conditionnel").rules.some((r) => r.id === "cond-au-cas-ou") && pointOf("cond-passe").rules.some((r) => r.id === "cp-au-cas-ou") && hyp.rules.some((r) => r.id === "hyp-conjs-cond"));
  assert.ok(pointOf("conditionnel").rules.some((r) => r.id === "cond-without-si") && pointOf("cond-passe").rules.some((r) => r.id === "cp-without-clause") && hyp.rules.some((r) => r.id === "hyp-no-clause-prep"));
  assert.ok(pointOf("gerondif").rules.some((r) => r.id === "ger-meanings") && hyp.rules.some((r) => r.id === "hyp-no-clause-participle"));
  assert.ok(pointOf("conditionnel").rules.some((r) => r.id === "si-suggest") && hyp.rules.some((r) => r.id === "hyp-si-variants"));
  assert.ok(pointOf("cond-passe").rules.some((r) => r.id === "cp-et-que") && hyp.rules.some((r) => r.id === "hyp-si-et-que"));
  // Verify si...et que wording alignment with cond-passe#cp-et-que
  const cpEtQue = pointOf("cond-passe").rules.find((r) => r.id === "cp-et-que")!.text;
  const hypEtQue = hyp.rules.find((r) => r.id === "hyp-si-et-que")!.text;
  assert.ok(cpEtQue.includes("虚拟式") && cpEtQue.includes("直陈式") && cpEtQue.includes("条件式"));
  assert.ok(hypEtQue.includes("虚拟式") && hypEtQue.includes("直陈式") && hypEtQue.includes("条件式"));
});

test("drillPatches explanation & hint fixes: 8 grammar points align with softened tiered rules", () => {
  const findDrill = (pid: string, match: string) => {
    const found = pointOf(pid).drills.find((d) => d.s === match || (d.k === "x" && d.q === match));
    assert.ok(found, `${pid}: missing drill « ${match} »`);
    return found;
  };
  const choiceE = (pid: string, match: string, key: string): string => {
    const d = findDrill(pid, match);
    assert.equal(d.k, "c", `${pid}: expected choice drill for « ${match} »`);
    assert.ok(d.e && Object.hasOwn(d.e, key), `${pid}: missing e[${key}] on « ${match} »`);
    return d.e[key];
  };

  // 1. temps-expr (te-ref-plus-tard): explicit 2 + 5 sibling drills
  {
    const d52 = findDrill("temps-expr", "Les épreuves du concours auront lieu dans quatre mois et les résultats seront publiés dans trois semaines.");
    assert.match(d52.y, /通常从说话此刻算起/);
    assert.match(d52.y, /通常不用 dans/);
    assert.doesNotMatch(d52.y, /只从「?现在」?/);

    const s50 = "Elle a passé l'entretien le 10 mars et a reçu la réponse positive deux jours après.";
    assert.match(findDrill("temps-expr", s50).y, /通常不用 dans/);
    assert.match(choiceE("temps-expr", s50, "dans deux jours"), /通常从说话此刻往后推/);
    assert.match(choiceE("temps-expr", s50, "dans deux jours"), /通常不用 dans/);

    const s48 = "Il est arrivé à midi et il est reparti deux heures plus tard.";
    assert.match(findDrill("temps-expr", s48).y, /通常不用 dans/);
    assert.match(choiceE("temps-expr", s48, "dans deux heures"), /通常从说话此刻往后推/);

    const s49 = "Le chantier débutera dans six mois et le musée rouvrira trois mois plus tard.";
    assert.match(findDrill("temps-expr", s49).y, /通常不用 dans/);
    assert.match(choiceE("temps-expr", s49, "dans trois mois"), /通常从说话此刻往后推/);

    const d51 = findDrill("temps-expr", "Le roman a été publié en 2020 et son adaptation au cinéma est sortie deux ans plus tard.");
    assert.match(d51.h, /通常不用 dans/);
    assert.doesNotMatch(d51.h, /不能用 dans/);
    assert.match(d51.y, /通常不用 dans/);

    const d53 = findDrill("temps-expr", "Nous nous sommes rencontrés en juillet et nous avons emménagé ensemble un an plus tard.");
    assert.match(d53.y, /通常不用 dans/);

    const s74 = "Elle a déposé son dossier lundi et elle a reçu la réponse trois jours plus tard.";
    assert.match(findDrill("temps-expr", s74).y, /通常不用 dans/);
    assert.match(choiceE("temps-expr", s74, "dans"), /通常从说话此刻算起/);
  }

  // 2. registre-inversion: explicit #32 + 2 ri-aussi-therefore siblings (no whole-point "要求倒装" scan)
  {
    const d32 = findDrill("registre-inversion", "À peine il était sorti qu'il se mit à pleuvoir.");
    assert.ok(d32.y.includes("书面语与考试规范"), `registre-inversion #32 y missing register scope: ${d32.y}`);
    assert.ok(d32.y.includes("口语里可不倒装"), `registre-inversion #32 y missing spoken allowance: ${d32.y}`);

    const d34 = findDrill("registre-inversion", "La salle était trop petite ; aussi nous avons déplacé la conférence.");
    assert.ok(d34.y.includes("正式书面语与考试规范"), `registre-inversion #34 y missing register scope: ${d34.y}`);

    const s12 = "Le train était annulé ; aussi avons-nous pris un taxi.";
    assert.ok(findDrill("registre-inversion", s12).y.includes("正式书面语与考试规范"));
    assert.ok(choiceE("registre-inversion", s12, "aussi nous avons").includes("正式书面语与考试规范"));

    // À peine c / o siblings: y scoped to written / exam norm (same 口径 as #32); answers untouched
    const cPeine = findDrill("registre-inversion", "À peine était-il arrivé que le téléphone a sonné.");
    assert.equal(cPeine.k, "c");
    assert.equal(cPeine.y, "书面语与考试规范中，句首 À peine 要求主谓倒装：À peine était-il arrivé que…（arriver 用 être；口语里可不倒装）");
    const oPeine = findDrill("registre-inversion", "À peine était-il sorti qu'il se mit à pleuvoir.");
    assert.equal(oPeine.k, "o");
    assert.equal(oPeine.y, "书面语与考试规范中，句首 À peine 后主谓倒装（était-il sorti），que 引出紧接着发生的事（口语里可不倒装）");
  }

  // 3. opposition-concession: explicit 3 drills only (never whole-point scan, preserving Quoiqu'il soit déjà minuit)
  {
    const e63 = choiceE("opposition-concession", "Elle a réglé le problème sans que son collègue s'en rende compte.", "ne s'en rende pas compte");
    assert.doesNotMatch(e63, /相当于 bien que/);
    assert.ok(e63.includes("本身已含否定意义"));

    const d65 = findDrill("opposition-concession", "La mise à jour s'installe en arrière-plan sans que l'utilisateur ne perde pas ses fichiers.");
    assert.doesNotMatch(d65.y, /相当于 bien que/);
    assert.ok(d65.y.includes("本身已含否定意义"));

    const d66 = findDrill("opposition-concession", "Elle modifie le calendrier, bien que son équipe ne le sache pas.");
    assert.doesNotMatch(d66.y, /相当于 bien que/);
    assert.ok(d66.y.includes("本身已含否定意义"));
  }

  // 4. passif: explicit #53, #55, #89 (both h and y)
  {
    const d53 = findDrill("passif", "Non, cette brochure n'a pas été réalisée par une agence : c'est nous qui avons conçu toute la mise en page.");
    assert.ok(d53.y.includes("合语法但偏生硬"));
    assert.doesNotMatch(d53.y, /不用 par nous/);

    const d55 = findDrill("passif", "Tu aimes ce pull ? C'est moi qui l'ai tricoté l'hiver dernier.");
    assert.ok(d55.y.includes("合语法但偏生硬"));
    assert.doesNotMatch(d55.y, /不用 par moi/);

    const d89 = findDrill("passif", "C'est moi qui ai fait ce dessin.");
    assert.ok(d89.h.includes("优先用强调句"));
    assert.doesNotMatch(d89.h, /不用被动/);
    assert.ok(d89.y.includes("合语法但偏生硬"));
    assert.doesNotMatch(d89.y, /不说 Ce dessin a été fait par moi/);
  }

  // 5. interrogation: explicit #45 + 6 siblings
  {
    const s45 = "Qu'est-ce qui fait ce bruit étrange dans le moteur ?";
    const d45 = findDrill("interrogation", s45);
    assert.doesNotMatch(d45.y, /只有一种说法/);
    assert.ok(d45.y.includes("日常用"));
    const e45Que = choiceE("interrogation", s45, "Que");
    assert.ok(e45Que.includes("ce bruit") && e45Que.includes("直接宾语") && e45Que.includes("日常用"));

    assert.ok(choiceE("interrogation", "Qui est-ce qui s'occupe de l'accueil des invités ?", "Que").includes("普通动词主语"));

    const s44 = "Qu'est-ce qui vous a fait changer d'avis ?";
    assert.ok(findDrill("interrogation", s44).y.includes("日常用"));
    assert.ok(choiceE("interrogation", s44, "Qu'est-ce que").includes("日常用"));
    assert.ok(choiceE("interrogation", s44, "Que").includes("日常用"));

    assert.ok(findDrill("interrogation", "Qu'est-ce qui t'empêche de dormir cette nuit ?").y.includes("日常用"));
    assert.ok(findDrill("interrogation", "Qu'est-ce que te dérange dans cette proposition ?").y.includes("日常用"));
    assert.ok(findDrill("interrogation", "Qu'est-ce qui explique la hausse rapide des loyers dans ce quartier ?").y.includes("日常用"));
    assert.ok(findDrill("interrogation", "Qu'est-ce qui t'inquiète autant ?").y.includes("日常用"));
  }

  // 6. y-en: rule yen-il-y-en-a (preferred: avoid y+en with ordinary verbs) + old #63 dropped & replaced + 5 siblings
  {
    const yenPt = pointOf("y-en");
    const r7 = yenPt.rules.find((r) => r.id === "yen-il-y-en-a");
    assert.ok(r7, "y-en: missing rule yen-il-y-en-a");
    assert.ok(r7.text.includes("罕用拗口") && r7.text.includes("一般不说"));
    assert.doesNotMatch(r7.text, /\*J'y en achète/);
    assert.ok(r7.formula?.[1]?.includes("推荐不连用"));
    assert.ok(r7.ex[1]?.[2]?.includes("罕用拗口") && r7.ex[1]?.[2]?.includes("一般不说"));
    assert.doesNotMatch(r7.ex[1]?.[2] ?? "", /\*j'y en achète/);
    assert.equal(r7.sections?.length, 2, "yen-il-y-en-a should still derive 2 unnumbered sections");

    // Batch 5a Ruling 9: old #63 rejected j'y en achète merely as rare; dropped and replaced by a drill with visible sentence-internal redundancy (là-bas).
    const oldS63 = "— Tu achètes souvent des légumes au marché ? — Oui, j'en achète là-bas tous les samedis.";
    assert.equal(yenPt.drills.some((d) => d.s === oldS63), false, "old y-en #63 must be dropped");
    const newS63 = "— Tu achètes souvent des fruits dans cette boutique ? — Oui, j'en achète là-bas chaque samedi.";
    const dNew63 = findDrill("y-en", newS63);
    assert.ok(dNew63.k === "c" && dNew63.s.slice(dNew63.b[1]).includes("là-bas"));
    assert.ok(choiceE("y-en", newS63, "j'y en achète").includes("后文已有地点副词 là-bas"));
    assert.ok(!choiceE("y-en", newS63, "j'y en achète").includes("罕用拗口"));
    assert.ok(dNew63.y.includes("避免普通动词前连用 y + en"));

    assert.ok(findDrill("y-en", "— Il y a des boulangeries dans cette rue ? — Oui, il y en a deux.").y.includes("日常最常见"));
    assert.ok(findDrill("y-en", "— Il y a des places libres dans cette salle ? — Oui, il y en a encore quatre.").y.includes("日常最常见"));
    assert.ok(findDrill("y-en", "— Il y a encore des œufs dans la boîte ? — Oui, il y en a six.").y.includes("日常最常见"));
    assert.ok(findDrill("y-en", "Il y a trois cafés sur cette place.").y.includes("日常常见"));
    assert.ok(findDrill("y-en", "Il y en a beaucoup dans cette région.").y.includes("日常最常见"));
  }

  // 7. pronoms-objet: Batch 5a Ruling 5 (generic ça = preferred; old drills penalizing legal je l'aime / les détestent / l'adorons dropped; kept drills carry objective visible hints)
  {
    const poPt = pointOf("pronoms-objet");
    for (const droppedStem of [
      "— Tu aimes la cuisine épicée ? — Oui, je l'aime.",
      "— Tu aimes le fromage ? — Oui, j'aime ça.",
      "— Tes enfants mangent des épinards ? — Non, ils détestent ça.",
      "— Vous écoutez souvent de la musique classique ? — Oui, nous adorons ça.",
    ]) {
      assert.equal(poPt.drills.some((d) => d.s === droppedStem), false, `pronoms-objet legal-variant drill must be dropped: ${droppedStem}`);
    }

    const d57 = findDrill("pronoms-objet", "— Tu veux du café ? — Non, merci, je n'aime pas ça.");
    assert.ok(d57.h?.includes("中性指示代词") && d57.y.includes("更自然") && !d57.y.includes("合语法但不地道"));
    const d59 = findDrill("pronoms-objet", "— Tu regardes parfois des films d'horreur ? — Non, je n'aime pas ça.");
    assert.ok(d59.y.includes("更自然") && !d59.y.includes("合语法但不地道"));
    const d60 = findDrill("pronoms-objet", "— Vous aimez la randonnée ? — Oui, j'aime la randonnée.");
    assert.ok(d60.h?.includes("中性指示代词") && d60.y.includes("更自然") && !d60.y.includes("合语法但不地道"));
    const dNewCa = findDrill("pronoms-objet", "— Tu aimes le fromage de chèvre ? — Oui, j'aime ça depuis l'enfance.");
    assert.ok(dNewCa.k === "c" && !dNewCa.o.includes("je l'aime") && dNewCa.y.includes("更自然"));
  }

  // 8. proportion: #25 keeps a=["vivent"]. Its y used to be softened to « vit 或 vivent 都可以，复数更常用 »;
  // the determiner coverage review (Tier 3, round 3) ruled that wrong: with « 60 % des jeunes » both the
  // percentage and the complement are plural, so « vit » does not hold. The lock now pins the corrected
  // wording exactly (agreement with the complement) instead of the withdrawn « 都可以 » wording.
  {
    const d25 = findDrill("proportion", "Près de 60 % des jeunes vivent encore chez leurs parents.");
    assert.equal(d25.k, "t");
    assert.deepEqual(d25.a, ["vivent"]);
    assert.doesNotMatch(d25.y, /百分比大于等于 2/);
    assert.equal(d25.h, "vivre（现在时）");
    assert.equal(
      d25.y,
      "百分比作主语时动词通常与补语配合：补语 jeunes 为复数，60 % 本身也是复数数值 → 动词用第三人称复数 vivent",
    );
    assert.doesNotMatch(d25.y, /都可以|皆可|vit/);
  }

  // Exact zero-false-positive phrase scans across drills (h / y / e) of the affected points
  const scanDrills = (pid: string, re: RegExp, onlyG?: string) => {
    for (const d of pointOf(pid).drills) {
      if (onlyG && d.g !== onlyG) continue;
      const fields: [string, string][] = [["h", d.h], ["y", d.y]];
      if (d.k === "c" && d.e) {
        for (const [k, v] of Object.entries(d.e)) fields.push([`e[${k}]`, v]);
      }
      for (const [fname, val] of fields) {
        assert.doesNotMatch(val, re, `${pid} (${d.g ?? "?"}) « ${d.s.slice(0, 48)} » ${fname} matched forbidden absolute phrase: ${val}`);
      }
    }
  };
  scanDrills("temps-expr", /只(能)?从「?现在」?|只从现在算起/);
  scanDrills("temps-expr", /(?<!通常)不用 dans|不能用 dans/, "te-ref-plus-tard");
  scanDrills("interrogation", /只有一种说法|问物作主语只(能)?用/);
  scanDrills("y-en", /唯一(允许|常见)|固定例外|例外连用/);
  assert.doesNotMatch(JSON.stringify(pointOf("y-en")), /\*[Jj]'y en achète/, "y-en must not mark J'y en achète with *");
  scanDrills("passif", /不用 par (nous|moi)|人称代词时不用被动|不说 Ce dessin a été fait par moi/);
  scanDrills("pronoms-objet", /不(能)?用 je l'aime|不用 (?:le|la|les|l')\b/);
});

test("Task B (Batch 1-9 residual fixes #2-#21): semantic regression locks across all 20 affected points", () => {
  const ruleOf = (pid: string, rid: string) => {
    const r = pointOf(pid).rules.find((x) => x.id === rid);
    assert.ok(r, `${pid}: missing rule ${rid}`);
    return r;
  };

  // #2 futur-anterieur decide[1]
  {
    const d1 = pointOf("futur-anterieur").decide![1];
    assert.ok(d1.includes("tant que（多用于否定句）"));
    assert.doesNotMatch(d1, /仅限否定句/);
  }

  // #3 passe-simple ps-stem-diff-pp
  {
    const r = ruleOf("passe-simple", "ps-stem-diff-pp");
    assert.ok(r.text.includes("-erdre") && r.text.includes("perdu → perdit"));
    assert.ok(r.formula![0].includes("-erdre"));
  }

  // #4 partitif negation-de split into natural sentences
  {
    const r = ruleOf("partitif", "negation-de");
    assert.ok(r.ex.length >= 4);
    assert.doesNotMatch(r.ex[2][0], /pas\s+\{p:du\}\s+thé\s+mais/);
    assert.ok(r.ex[2][0].includes("{k:que}"));
    assert.ok(r.ex[3][0].includes("pas") && r.ex[3][0].includes("mais"));
  }

  // #5 contraction a-contract ex[2] zh removes extraneous "带"
  {
    const zh = ruleOf("contraction", "a-contract").ex[2][1];
    assert.ok(!zh.includes("带"), `contraction a-contract ex[2] zh still contains 带: ${zh}`);
    assert.ok(zh.includes("想到了"));
  }

  // #6 adj-agree adj-as-adverb ex[1] removes subject ambiguity
  {
    const r = ruleOf("adj-agree", "adj-as-adverb");
    assert.ok(r.ex[1][0].includes("ces étudiantes"));
    assert.doesNotMatch(r.ex[1][0], /mais elles travaillent/);
  }

  // #7 accord-pp pp-measure-literal-fig: peser is 及物用法, not 转义
  {
    const r = ruleOf("accord-pp", "pp-measure-literal-fig");
    assert.ok(r.h.includes("及物用法"));
    assert.ok(r.text.includes("及物用法") && !r.text.includes("及物转义"));
    assert.ok(r.formula![1].includes("转义或及物用法"));
  }

  // #9 contraction tables[1] & partitif-vs-contract formula[0] mark indefinite plural des as {a:des}
  {
    const tbl = pointOf("contraction").tables!.find((t) => t.title === "du / des 的三种身份")!;
    assert.ok(tbl);
    assert.equal(tbl.rows[2][0], "{a:des}");
    assert.ok(tbl.rows[2][4].includes("{a:des}") && !tbl.rows[2][4].includes("{p:des}"));
    const r = ruleOf("contraction", "partitif-vs-contract");
    assert.ok(r.formula![0].includes("不定复数：{a:des}"));
  }

  // #12 relatifs-composes rc-ce-qui-que-dont body includes tout ce dont
  {
    const r = ruleOf("relatifs-composes", "rc-ce-qui-que-dont");
    assert.ok(r.text.includes("{c:tout ce dont}"));
  }

  // #13 toniques ton-aussi-non-plus removes absolute *moi oui and keeps no derived sections
  {
    const r = ruleOf("toniques", "ton-aussi-non-plus");
    assert.doesNotMatch(r.text, /\*moi oui/);
    assert.ok(r.text.includes("口语"));
    assert.equal(r.sections, undefined, "ton-aussi-non-plus must not accidentally derive sections");
  }

  // #14 poss-dem poss-emphatic-a-moi unifies to {p:à} {c:...}
  {
    const r = ruleOf("poss-dem", "poss-emphatic-a-moi");
    const serialized = JSON.stringify({ formula: r.formula, ex: r.ex });
    assert.doesNotMatch(serialized, /\{c:à /);
    assert.ok(serialized.includes("{p:à} {c:moi}"));
    assert.ok(serialized.includes("{p:à} {c:elle}"));
  }

  // #15 y-en order drill re-tagged to en-de-partitif-place (index shifted 78 → 137 in Batch 5a: -6 drops +65 new drills inserted before order-drills.json)
  {
    const d = pointOf("y-en").drills[137];
    assert.equal(d.s, "Je m'en souviens très bien.");
    assert.equal(d.g, "en-de-partitif-place");
  }

  // #16 translations & examples
  {
    const yEx = ruleOf("y-en", "y-aller-fut-cond").ex[1];
    assert.ok(yEx[0].includes("concert") && !yEx[1].includes("去那里"));

    const indZh = ruleOf("indefinis", "indef-tout-pron").ex[2][1];
    assert.ok(!indZh.includes("你们做的"), `indef-tout-pron ex[2] zh over-explicit: ${indZh}`);

    const dpEx = ruleOf("double-pronoms", "dp-causatif-faire").ex[1];
    assert.ok(dpEx[0].includes("signer") && !dpEx[0].includes("par un spécialiste"));

    const walkZ = pointOf("toniques").walk!.z;
    assert.equal(walkZ, "我姐姐和我常常想起他们，而且在我们家办的晚饭是由我来组织的。");
  }

  // #17 negation-nuances deduplication between nn-ne-alone and nn-ne-alone-fixed
  {
    const adv = ruleOf("negation-nuances", "nn-ne-alone");
    const det = ruleOf("negation-nuances", "nn-ne-alone-fixed");
    assert.ok(adv.ex.length >= 2 && det.ex.length >= 2);
    assert.ok(!adv.ex.some((e) => e[0].includes("sait que penser")));
    assert.ok(adv.ex.some((e) => e[0].includes("l'agence {k:ne} peut conclure la vente")));
    assert.ok(det.ex.some((e) => e[0] === "Je {k:ne} sais que faire."));
  }

  // #18 negation neg-imperative removes extraneous "再"
  {
    const zh = ruleOf("negation", "neg-imperative").ex[2][1];
    assert.ok(!zh.includes("再"), `neg-imperative ex[2] zh still contains 再: ${zh}`);
  }

  // #19 passif-autres pa-se-voir ex[2] uses human subject
  {
    const r = ruleOf("passif-autres", "pa-se-voir");
    assert.ok(r.ex[2][0].startsWith("Elle {c:s'}est {v:vu} refuser"));
    assert.ok(!r.ex.some((e) => e[0].includes("rames de tramway")));
  }

  // #20 interrogation *Peux-je pitfall why smoothed
  {
    const pf = pointOf("interrogation").pitfalls!.find((x) => x.wrong.includes("Peux-je"))!;
    assert.ok(pf);
    assert.ok(pf.why.includes("*Peux-je"));
    assert.doesNotMatch(pf.why, /\*Peux-je → pouvoir/);
  }

  // #21 opposition-concession #40 & connecteurs #43 re-tagged to bien que rules, keeping detail tier;
  // connecteurs #41 (answer "Bien qu'il" + subjunctive pleuve, malgré only one distractor) also tests the bien que clause → re-tagged too
  {
    const oc40 = pointOf("opposition-concession").drills[39];
    assert.equal(oc40.s, "Nous avons décidé de maintenir la sortie, bien qu'il fasse très froid.");
    assert.equal(oc40.g, "oc-bien-que-meme-si");
    assert.equal(oc40.tier, "detail");

    const conn43 = pointOf("connecteurs").drills[42];
    assert.equal(conn43.s, "Bien que les tarifs aient augmenté, le train reste très fréquenté.");
    assert.equal(conn43.g, "conn-concess-clause");
    assert.equal(conn43.tier, "detail");

    const conn41 = pointOf("connecteurs").drills[40];
    assert.equal(conn41.s, "Bien qu'il pleuve, ils sortent se promener.");
    assert.equal(conn41.g, "conn-concess-clause");
    assert.equal(conn41.tier, undefined);
  }
});

test("tense-a coverage batch: new pitfall triples appended after the reviewed ones", () => {
  assert.deepEqual(pointOf("present").pitfalls!.slice(17).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Je habite à Lyon.","{c:J'}habite à Lyon.","subj-pronouns"],
    ["J'étudis le français.","J'étudi{v:e} le français.","er-basic"],
    ["Nous commencons à neuf heures.","Nous commen{v:çons} à neuf heures.","ger-cer"],
    ["Nous appellons le médecin.","Nous appe{v:lons} le médecin.","eler-eter"],
    ["Je me leve à sept heures.","Je me l{v:ève} à sept heures.","eler-eter"],
    ["Nous préfèrons le café.","Nous préf{v:érons} le café.","e-accent-er"],
    ["J'envoye un message à Paul.","J'envo{v:ie} un message à Paul.","oyer-uyer"],
    ["Je peut venir demain.","Je {v:peux} venir demain.","three-stems"],
    ["Je recois beaucoup de messages.","Je re{v:çois} beaucoup de messages.","three-stems"],
    ["Elle attent le bus.","Elle atten{v:d} le bus.","dre-mettre"],
    ["Il éteind la lumière.","Il étein{v:t} la lumière.","indre-soudre"],
    ["Vous disez toujours la même chose.","Vous {v:dites} toujours la même chose.","other-irreg-re"],
    ["Je m'asseois ici.","Je m'ass{v:ois} ici.","asseoir"],
    ["Je vais mange au restaurant ce soir.","Je vais {v:manger} au restaurant ce soir.","periphrases-present"],
    ["C'est moi qui est responsable du projet.","C'est moi qui {v:suis} responsable du projet.","subject-agreement"],
  ]);
  assert.deepEqual(pointOf("passe-compose").pitfalls!.slice(6).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Elles ont mangées au restaurant.","Elles ont mang{v:é} au restaurant.","avoir-basic"],
    ["Hier, je regardé un film.","Hier, j'{v:ai} regardé un film.","avoir-basic"],
    ["J'ai allé au cinéma hier.","Je {v:suis} allé au cinéma hier.","etre-verbs"],
    ["Je m'ai levé à six heures.","Je me {v:suis} levé à six heures.","etre-verbs"],
    ["Marie est allé à Lyon.","Marie est all{a:ée} à Lyon.","etre-agree"],
    ["Elle s'est lavée les mains.","Elle s'est lav{v:é} les mains.","pron-pp-agree"],
    ["Elles ont étées malades.","Elles ont {v:été} malades.","pp-core-single"],
    ["J'ai lit ce roman en deux jours.","J'ai {v:lu} ce roman en deux jours.","pp-u"],
    ["Il a prendu le bus.","Il a {v:pris} le bus.","pp-is-it"],
    ["J'ai ouvri la fenêtre.","J'ai ouv{v:ert} la fenêtre.","pp-ert-int"],
    ["Je n'ai mangé pas ce matin.","Je n'ai {k:pas} mangé ce matin.","pc-word-order"],
    ["J'ai le vu hier.","Je {c:l'}ai vu hier.","pc-word-order"],
    ["Je leur ai téléphonés hier.","Je leur ai téléphon{v:é} hier.","avoir-cod-agree"],
    ["Madame, vous êtes arrivés en avance.","Madame, vous êtes arriv{a:ée} en avance.","agree-on-vous"],
  ]);
  assert.deepEqual(pointOf("imparfait").pitfalls!.slice(6).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Il finait ses devoirs à huit heures.","Il fin{v:issait} ses devoirs à huit heures.","imp-stem-endings"],
    ["Je prendais le bus tous les jours.","Je pren{v:ais} le bus tous les jours.","imp-stem-endings"],
    ["Les enfants jouait dans le jardin.","Les enfants jou{v:aient} dans le jardin.","imp-stem-endings"],
    ["Quand j'ai été petit, j'habitais à Lyon.","Quand j'{v:étais} petit, j'habitais à Lyon.","uses-past"],
    ["Et si on irait au cinéma ce soir ?","Et {k:si} on {v:allait} au cinéma ce soir ?","et-si-imparfait"],
    ["Il fait comme s'il ne me connaît pas.","Il fait comme s'il ne me {v:connaissait} pas.","comme-si"],
    ["Il est venu de sortir quand tu as appelé.","Il {v:venait} de sortir quand tu as appelé.","past-periphrases"],
  ]);
  assert.deepEqual(pointOf("pc-imparfait").pitfalls!.slice(4).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Samedi dernier, nous visitions le Louvre, puis nous avons déjeuné au bord de la Seine.","Samedi dernier, nous {v:avons visité} le Louvre, puis nous avons déjeuné au bord de la Seine.","pc-events"],
    ["Avant, je suis allé à l'école à pied tous les jours.","Avant, j'{v:allais} à l'école à pied tous les jours.","imp-background"],
    ["Soudain, il y avait un grand bruit dans la rue.","Soudain, il y {v:a eu} un grand bruit dans la rue.","state-verb-shift"],
    ["J'ai attendu le bus depuis vingt minutes quand il est arrivé.","J'{v:attendais} le bus depuis vingt minutes quand il est arrivé.","depuis-imparfait"],
    ["Quand je suis arrivé à la gare, le train est déjà parti.","Quand je suis arrivé à la gare, le train {v:était déjà parti}.","anterior-pqp"],
  ]);
  assert.deepEqual(pointOf("futur").pitfalls!.slice(6).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Je prenderai le train de huit heures.","Je prend{v:rai} le train de huit heures.","futur-regular"],
    ["J'étudirai le chinois l'année prochaine.","J'étudi{v:erai} le chinois l'année prochaine.","futur-regular"],
    ["Demain, j'allerai chez le médecin.","Demain, j'{v:irai} chez le médecin.","irreg-stems-core"],
    ["Je fairai mes devoirs ce soir.","Je {v:ferai} mes devoirs ce soir.","irreg-stems-core"],
    ["Je vais à partir demain.","Je {v:vais partir} demain.","futur-vs-proche"],
    ["Je t'appelerai demain.","Je t'appe{v:llerai} demain.","er-stems"],
    ["Nous acheterons les billets.","Nous ach{v:èterons} les billets.","er-stems"],
    ["Il fallera partir tôt.","Il {v:faudra} partir tôt.","other-irreg-stems"],
    ["Nous vous accueillirons à la gare.","Nous vous accueill{v:erons} à la gare.","cueillir-er-stem"],
    ["J'espère que tu viennes demain.","J'espère que tu {v:viendras} demain.","esperer-futur"],
  ]);
  assert.deepEqual(pointOf("imperatif").pitfalls!.slice(7).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Ne pas parle si fort !","{k:Ne} parle {k:pas} si fort !","imp-negative-basic"],
    ["Es prudent sur la route !","{v:Sois} prudent sur la route !","imp-irreg"],
    ["Mangons vite !","Mang{v:eons} vite !","imp-spelling"],
    ["Écoute-me bien !","Écoute-{c:moi} bien !","aff-pronoun"],
    ["Me donne ce livre !","Donne-{c:moi} ce livre !","aff-pronoun"],
    ["Ne regarde-moi pas !","Ne {c:me} regarde pas !","neg-pronoun"],
    ["Va-le chercher tout de suite !","Va {c:le} chercher tout de suite !","no-s-before-prep-inf"],
  ]);
});

test("syntax-2 coverage batch: reviewed pitfall triples kept, new triples appended", () => {
  assert.deepEqual(pointOf("mise-en-relief").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["C'est moi qui a raison.", "{c:C'est} moi {c:qui} {v:ai} raison.", "mr-cest-qui"],
    ["C'est il qui dirige le service.", "{c:C'est} {c:lui} {c:qui} {v:dirige} le service.", "mr-cest-qui"],
    ["C'est à Lyon où nous nous sommes rencontrés.", "{c:C'est} {p:à} Lyon {c:que} nous nous {v:sommes rencontrés}.", "mr-cest-que"],
    ["C'est de ce problème dont je voulais parler.", "{c:C'est} {p:de} ce problème {c:que} je {v:voulais} parler.", "mr-prep-fronted"],
    ["Ce dont nous manquons le plus, c'est temps.", "{c:Ce dont} nous manquons le plus, {c:c'est} {p:de} temps.", "mr-ce-dont-a-quoi"],
    ["Ce rapport, j'ai déjà lu avec attention.", "Ce rapport, je {c:l'}{v:ai} déjà {v:lu} avec attention.", "mr-dislocation"],
    ["Pendant trois heures que je t'attends !", "{k:Voilà} trois heures {k:que} je t'{v:attends} !", "mr-voila-duree"],
    ["C'est Marie qu'a téléphoné.", "{c:C'est} Marie {c:qui} a téléphoné.", "mr-cest-qui"],
    ["C'est moi qui s'est trompé.", "{c:C'est} moi {c:qui} {v:me suis} trompé.", "mr-cest-qui"],
    ["C'est toi que je parle.", "{c:C'est} {p:à} toi {c:que} je parle.", "mr-prep-fronted"],
    ["Ce sont à eux que je pense.", "{c:C'est} {p:à} eux {c:que} je pense.", "mr-prep-fronted"],
    ["Ce que j'ai besoin, c'est de calme.", "{c:Ce dont} j'ai besoin, {c:c'est} {p:de} calme.", "mr-ce-dont-a-quoi"],
    ["C'est pourquoi que j'ai refusé.", "{k:C'est pourquoi} j'ai refusé.", "mr-cest-parce-que"],
  ]);
  assert.deepEqual(pointOf("nominalisation").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Le partement précipité du directeur a surpris l'équipe.", "{a:Le} départ précipité {p:du} directeur a surpris l'équipe.", "nom-verb-irregular"],
    ["Les voyageurs apprécient la doucesse du climat en automne.", "Les voyageurs apprécient {a:la} douceur {p:du} climat en automne.", "nom-adj-suffixes"],
    ["L'augmentation rapidement des prix inquiète les ménages.", "L'augmentation {a:rapide} {p:des} prix inquiète les ménages.", "nom-sentence-restructure"],
    ["Le construction du stade a pris trois ans.", "{a:La} construction {p:du} stade a pris trois ans.", "nom-gender-agreement"],
    ["Le financement de cette crèche a été assurée par le département.", "{a:Le} financement de cette crèche a été assur{a:é} par le département.", "nom-gender-agreement"],
    ["Après plusieurs essayages, les chercheurs ont trouvé la solution.", "Après plusieurs essais, les chercheurs ont trouvé la solution.", "nom-same-verb-diff-sense"],
    ["L'expliquation du professeur était claire.", "L'expli{a:cation} du professeur était claire.", "nom-verb-suffixes"],
    ["Le payment se fait en ligne.", "Le pa{a:iement} se fait en ligne.", "nom-verb-suffixes"],
    ["L'arrivée de lui a surpris tout le monde.", "{c:Son} arrivée a surpris tout le monde.", "nom-sentence-restructure"],
    ["Sa arrivée a été retardée.", "{c:Son} arrivée a été retard{a:ée}.", "nom-gender-agreement"],
    ["Le match est annulé parce que la pluie.", "Le match est annulé {p:à cause de} la pluie.", "nom-negation-connectors"],
  ]);
  assert.deepEqual(pointOf("impersonnel").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Ce problème est difficile de résoudre.", "Ce problème est difficile {p:à} résoudre.", "imp-il-est-adj-de"],
    ["Dans ce climat tendu, il est difficile à trouver un compromis.", "Dans ce climat tendu, {k:il est} difficile {p:de} trouver un compromis.", "imp-il-est-adj-de"],
    ["Dans cette négociation, il faut de garder son sang-froid.", "Dans cette négociation, {k:il faut} garder son sang-froid.", "imp-faut-vaut-suffit"],
    ["Ce film s'agit d'un voyage en Afrique.", "{p:Dans} ce film, {k:il s'agit d'}un voyage en Afrique.", "imp-sagir-de"],
    ["Il restent encore trois billets.", "{k:Il} {v:reste} encore trois billets.", "imp-postposed-singular"],
    ["Il est probable qu'il pleuve demain.", "{k:Il est probable qu'}il {v:pleuvra} demain.", "imp-probable-vs-possible"],
    ["Il paraît que les négociations soient en cours.", "{k:Il paraît que} les négociations {v:sont} en cours.", "imp-parait-que"],
    ["Il suffit appuyer sur ce bouton.", "{k:Il suffit} {p:d'}appuyer sur ce bouton.", "imp-faut-vaut-suffit"],
    ["Il est important que tu viens à l'heure.", "{k:Il est important que} tu {v:viennes} à l'heure.", "imp-adj-mood"],
    ["Il est arrivés deux accidents hier.", "{k:Il} {v:est arrivé} deux accidents hier.", "imp-postposed-singular"],
    ["Il y avaient beaucoup de candidats.", "{k:Il y} {v:avait} beaucoup de candidats.", "imp-il-y-a-forms"],
  ]);
  assert.deepEqual(pointOf("causatif").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["J'ai fait mon fils ranger sa chambre.", "J'ai {v:fait ranger} sa chambre {p:à} mon fils.", "caus-agent-a-par"],
    ["Mon ordinateur est en panne, je vais faire le réparer.", "Mon ordinateur est en panne, je vais {c:le} {v:faire réparer}.", "caus-pronoun-pos"],
    ["La maison qu'ils ont faite construire est magnifique.", "La maison qu'ils ont {v:fait} construire est magnifique.", "caus-fait-invar"],
    ["Après la panne, elle s'est faite dépanner par un collègue.", "Après la panne, elle {c:s'}est {v:fait} dépanner par un collègue.", "caus-fait-invar"],
    ["Il s'est fait volé son sac dans le métro.", "Il {c:s'}est {v:fait voler} son sac dans le métro.", "caus-se-faire-laisser"],
    ["Les chansons que j'ai entendues chanter hier soir étaient magnifiques.", "Les chansons que j'ai {v:entendu} chanter hier soir étaient magnifiques.", "caus-perception-pp"],
    ["Cette nouvelle l'a fait triste.", "Cette nouvelle {c:l'}a {v:rendu} triste.", "caus-rendre-adj"],
  ]);
});

test("tense-b1 coverage batch: new pitfall triples appended after the reviewed ones", () => {
  assert.deepEqual(pointOf("conditionnel").pitfalls!.slice(5).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Nous prenderions le train de nuit.", "Nous prend{v:rions} le train de nuit.", "cond-regular"],
    ["J'allerais volontiers avec vous.", "J'{v:irais} volontiers avec vous.", "cond-irreg-stems"],
    ["J'aimerais de visiter ce musée.", "J'{v:aimerais} visiter ce musée.", "cond-polite-wish"],
    ["Si il faisait beau, nous irions à la plage.", "{k:S'il} faisait beau, nous irions à la plage.", "si-hypothese"],
    ["Et si tu viendrais avec nous samedi ?", "{k:Et si} tu {v:venais} avec nous samedi ?", "si-suggest"],
    ["J'étudirais la médecine si j'avais de meilleures notes.", "J'étudi{v:erais} la médecine si j'avais de meilleures notes.", "cond-stem-ortho"],
    ["Prends ton manteau au cas où il fera froid.", "Prends ton manteau {k:au cas où} il {v:ferait} froid.", "cond-au-cas-ou"],
  ]);
  assert.deepEqual(pointOf("cond-incertain").pitfalls!.slice(4).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Selon la police, le voleur entrerait par la fenêtre hier soir.", "Selon la police, le voleur {v:serait entré} par la fenêtre hier soir.", "incertain-passe"],
    ["Selon les enquêteurs, les voleurs auraient emportés les bijoux.", "Selon les enquêteurs, les voleurs auraient emport{v:é} les bijoux.", "incertain-etre-agree"],
    ["D'après les médias, deux otages auraient libérés ce matin.", "D'après les médias, deux otages {v:auraient été} libérés ce matin.", "incertain-passive"],
  ]);
  assert.deepEqual(pointOf("subjonctif").pitfalls!.slice(5).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Il faut que tu finis ton travail.", "Il faut que tu fin{v:isses} ton travail.", "subj-regular"],
    ["Il faut que j'ai plus de patience.", "Il faut que j'{v:aie} plus de patience.", "subj-etre-avoir"],
    ["Je doute qu'il aie raison.", "Je doute qu'il {v:ait} raison.", "subj-etre-avoir"],
    ["Il faut que nous aillions à la mairie.", "Il faut que nous {v:allions} à la mairie.", "subj-core-irreg"],
    ["Je veux que tu viens.", "Je veux que tu {v:viennes}.", "subj-triggers-verbs"],
    ["Il faut tu sois à l'heure demain.", "Il faut {k:que} tu sois à l'heure demain.", "subj-triggers-verbs"],
    ["Je suis content que tu es là.", "Je suis content que tu {v:sois} là.", "subj-triggers-emotion"],
    ["Il faut que nous prennions une décision.", "Il faut que nous {v:prenions} une décision.", "subj-two-stems"],
    ["Il faut que nous étudions ce dossier ensemble.", "Il faut que nous étud{v:iions} ce dossier ensemble.", "subj-ier-yer"],
    ["Bien qu'il est malade, il travaille.", "{k:Bien qu'}il {v:soit} malade, il travaille.", "subj-conjs"],
    ["Je voulais qu'il venait avec nous.", "Je voulais qu'il {v:vienne} avec nous.", "subj-main-past"],
    ["Je doute qu'il viendra demain.", "Je doute qu'il {v:vienne} demain.", "subj-main-past"],
  ]);
  assert.deepEqual(pointOf("plus-que-parfait").pitfalls!.slice(3).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Quand tu as appelé, j'avais déjà sorti.", "Quand tu as appelé, j'{v:étais} déjà sorti.", "pqp-etre-pronom"],
    ["Marie était déjà parti quand nous sommes arrivés.", "Marie était déjà part{a:ie} quand nous sommes arrivés.", "pqp-etre-pronom"],
    ["Si tu m'as prévenu hier, je serais venu t'aider.", "{k:Si} tu m'{v:avais} prévenu hier, je serais venu t'aider.", "si-pqp"],
    ["Elle m'a dit qu'elle a perdu ses clés la veille.", "Elle m'a dit qu'elle {v:avait} perdu ses clés la veille.", "pqp-indirect"],
    ["Les filles avaient mangées avant notre arrivée.", "Les filles avaient mang{v:é} avant notre arrivée.", "pqp-avoir-agree"],
    ["Il a publié les photos qu'il avait pris en Bretagne.", "Il a publié les photos qu'il avait pris{a:es} en Bretagne.", "pqp-avoir-agree"],
    ["Avant ce voyage, je n'avais vu jamais la mer.", "Avant ce voyage, je n'avais {k:jamais} vu la mer.", "pqp-adverbs"],
    ["Si seulement j'ai écouté tes conseils !", "{k:Si seulement} j'{v:avais} écouté tes conseils !", "pqp-si-seulement"],
    ["Il me regardait comme s'il a vu un fantôme.", "Il me regardait {k:comme s'}il {v:avait} vu un fantôme.", "pqp-comme-si"],
  ]);
  assert.deepEqual(pointOf("gerondif").pitfalls!.slice(4).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Elles sont rentrées en chantants.", "Elles sont rentrées {k:en} chant{v:ant}.", "ger-formation"],
    ["Il s'est brûlé en boivant son thé.", "Il s'est brûlé {k:en} {v:buvant} son thé.", "ger-formation"],
    ["Elle a perdu du poids par faire du sport tous les jours.", "Elle a perdu du poids {k:en} {v:faisant} du sport tous les jours.", "ger-meanings"],
    ["Elle s'est trompée en commencant l'exercice.", "Elle s'est trompée {k:en} commen{v:çant} l'exercice.", "ger-cer-spell"],
    ["Je me suis coupé en se rasant.", "Je me suis coupé {k:en} {c:me} rasant.", "ger-pronouns"],
    ["Elle est sortie sans disant au revoir.", "Elle est sortie {p:sans} {v:dire} au revoir.", "ger-negation"],
  ]);
  assert.deepEqual(pointOf("modaux").pitfalls!.slice(3).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Les élèves devent rendre leur copie avant midi.", "Les élèves {v:doivent} rendre leur copie avant midi.", "devoir-obligation-guess"],
    ["Je dois de partir avant midi.", "Je {v:dois partir} avant midi.", "devoir-obligation-guess"],
    ["J'aurais dû parti plus tôt.", "J'aurais dû {v:partir} plus tôt.", "devoir-cond-past"],
    ["Le train vient partir : nous l'avons raté.", "Le train vient {p:de} partir : nous l'avons raté.", "periphrases-stages"],
    ["Je le dois faire avant ce soir.", "Je dois {c:le} faire avant ce soir.", "periphrases-syntax"],
    ["Il se peut qu'il vient ce soir.", "{k:Il se peut qu'}il {v:vienne} ce soir.", "il-se-peut-que"],
    ["Il peut-être malade.", "Il {v:est} peut-être malade.", "il-se-peut-que"],
    ["Je n'arrive pas de dormir avec ce bruit.", "Je n'arrive pas {p:à} dormir avec ce bruit.", "permission-ability-phrases"],
    ["Je ne suis pas permis de sortir ce soir.", "Je n'ai pas {k:le droit de} sortir ce soir.", "permission-ability-phrases"],
  ]);
});

test("determiner coverage batch: new pitfall triples appended after the reviewed ones", () => {
  assert.deepEqual(pointOf("accord-pp").pitfalls!.slice(5).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Mes sœurs sont déjà rentré de voyage.", "Mes sœurs sont déjà rentr{a:ées} de voyage.", "pp-etre-passive"],
    ["Les lois ont étées votées par l'Assemblée.", "Les lois ont {v:été} vot{a:ées} par l'Assemblée.", "pp-etre-passive"],
    ["Nous avons visités trois musées ce week-end.", "Nous avons {v:visité} trois musées ce week-end.", "pp-avoir-cod"],
    ["La lettre que j'ai reçu hier vient de Nantes.", "La lettre {c:que} j'ai reç{a:ue} hier vient de Nantes.", "pp-avoir-cod"],
    ["Elles se sont téléphonées après le spectacle.", "Elles se sont {v:téléphoné} après le spectacle.", "pp-pronominal-cod-coi"],
    ["Elles se sont souvenu de notre rendez-vous.", "Elles se sont souven{a:ues} de notre rendez-vous.", "pp-pronominal-essential"],
    ["La décision qu'il a pris a surpris l'équipe.", "La décision {c:qu'}il a pris{a:e} a surpris l'équipe.", "pp-audible-fem"],
    ["Les orages qu'il y a eus cette nuit ont inondé la rue.", "Les orages qu'il y a {v:eu} cette nuit ont inondé la rue.", "pp-impersonal-invar"],
  ]);
  assert.deepEqual(pointOf("partitif").pitfalls!.slice(6).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Je bois de la eau fraîche.", "Je bois {p:de l'}eau fraîche.", "partitif-forms"],
    ["Le matin, je bois café.", "Le matin, je bois {p:du} café.", "partitif-forms"],
    ["Je ne bois pas du lait.", "Je ne bois pas {p:de} lait.", "negation-de"],
    ["Il n'a pas des frères.", "Il n'a pas {p:de} frères.", "negation-de"],
    ["J'ai quelques de questions à poser.", "J'ai {a:quelques} questions à poser.", "quantity-de"],
    ["Je n'aime pas de café.", "Je n'aime pas {a:le} café.", "preference-def"],
    ["Mon père est un ingénieur.", "Mon père est ingénieur.", "zero-article-fixed"],
  ]);
  const contractionPf = pointOf("contraction").pitfalls!;
  assert.deepEqual(contractionPf.slice(0, 5).map((p) => p.wrong), [
    "Je parle à les étudiants.",
    "Je commence au comprendre.",
    "Je viens du voir à la gare.",
    "J'hésite aux déranger.",
    "Je ne bois pas du café.",
  ]);
  assert.ok(!contractionPf.some((p) => p.wrong.includes("Clézio")), "contraction should no longer have a Clézio pitfall");
  assert.deepEqual(contractionPf.slice(5).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Il va au hôpital pour sa visite.", "Il va {p:à} l'hôpital pour sa visite.", "a-contract"],
    ["Voici le bureau de le directeur.", "Voici le bureau {p:du} directeur.", "de-contract"],
    ["Le restaurant est en face du hôtel.", "Le restaurant est en face {p:de} l'hôtel.", "de-contract"],
    ["J'ai trouvé cette rue à l'hasard.", "J'ai trouvé cette rue {p:au} hasard.", "h-aspire-and-adj"],
    ["Il parle du ancien directeur.", "Il parle {p:de} l'ancien directeur.", "h-aspire-and-adj"],
    ["Tout le monde a besoin de l'argent pour vivre.", "Tout le monde a besoin {p:d'}argent pour vivre.", "de-absorbs-indef"],
    ["J'ai très mal à dos depuis hier.", "J'ai très mal {p:au} dos depuis hier.", "contract-fixed-frames"],
    ["J'ai préparé un gâteau à chocolat.", "J'ai préparé un gâteau {p:au} chocolat.", "a-composition-idiom"],
    ["Cet automne, nous partons à Japon.", "Cet automne, nous partons {p:au} Japon.", "place-names-contract"],
  ]);
  assert.deepEqual(pointOf("articles-nuances").pitfalls!.slice(4).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["La rue est pleine des voitures.", "La rue est pleine {p:de} voitures.", "art-de-bare-vs-def"],
    ["Je voudrais un billet du train pour Lyon.", "Je voudrais un billet {p:de} train pour Lyon.", "art-noun-de-noun"],
    ["Liberté est un droit fondamental.", "{a:La} liberté est un droit fondamental.", "art-generic-choice"],
    ["Elle a répondu avec une patience.", "Elle a répondu {p:avec} patience.", "art-avec-abstract"],
    ["J'ai mal à ma tête depuis ce matin.", "J'ai mal {p:à la} tête depuis ce matin.", "art-body-and-price"],
    ["Docteur Martin est arrivé ce matin.", "{a:Le} docteur Martin est arrivé ce matin.", "art-titles-names"],
    ["Je n'aime ni thé ni café.", "Je n'aime {k:ni} {a:le} thé {k:ni} {a:le} café.", "art-ni-definite-keep"],
  ]);
  assert.deepEqual(pointOf("art-gender").pitfalls!.slice(6).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Ma voiture est neuve : il roule très bien.", "Ma voiture est neuve : {c:elle} roule très bien.", "articles-basic"],
    ["J'ai un chien. Un chien s'appelle Max.", "J'ai un chien. {a:Le} chien s'appelle Max.", "def-vs-indef"],
    ["Le arbre du jardin est très vieux.", "{a:L'}arbre du jardin est très vieux.", "elision-liaison"],
    ["Quelle bonheur de te revoir !", "{a:Quel} bonheur de te revoir !", "exc-other-suffixes"],
    ["J'attends le bus depuis un heure.", "J'attends le bus depuis {a:une} heure.", "hidden-gender-l"],
    ["La français est une belle langue.", "{a:Le} français est une belle langue.", "gender-by-meaning"],
    ["J'ai pris un photo devant le musée.", "J'ai pris {a:une} photo devant le musée.", "clipped-word-gender"],
    ["Sa mère est vendeur dans cette librairie.", "Sa mère est {a:vendeuse} dans cette librairie.", "person-noun-feminine"],
    ["Paul est un personne très sérieux.", "Paul est {a:une} personne très sérieus{a:e}.", "epicene-fixed-gender"],
  ]);
  assert.deepEqual(pointOf("adj-agree").pitfalls!.slice(7).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Ma voisine est très content de son voyage.", "Ma voisine est très content{a:e} de son voyage.", "adj-regular"],
    ["Elle porte une chemise blance aujourd'hui.", "Elle porte une chemise blan{a:che} aujourd'hui.", "adj-et-c-irreg"],
    ["Ce rapport évoque des problèmes sociales.", "Ce rapport évoque des problèmes soci{a:aux}.", "adj-plural-al-eau"],
    ["Ces chaussures coûtent chères.", "Ces chaussures coûtent cher.", "adj-as-adverb"],
    ["Nous sommes restés ensembles toute la soirée.", "Nous sommes restés ensemble toute la soirée.", "adj-invariable-words"],
    ["Les spectateurs sont restés debouts jusqu'à la fin.", "Les spectateurs sont restés debout jusqu'à la fin.", "adj-invariable-words"],
    ["Je trouve ces exercices très difficile.", "Je trouve ces exercices très difficile{a:s}.", "adj-attribut-agree"],
    ["La mer, c'est belle en été.", "La mer, c'est {a:beau} en été.", "adj-attribut-agree"],
  ]);
  assert.deepEqual(pointOf("pluriel").pitfalls!.slice(6).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["J'ai deux frère qui habitent à Lyon.", "J'ai deux frère{a:s} qui habitent à Lyon.", "pl-regular-sxz"],
    ["Les prixs ont augmenté cette année.", "Les prix ont augmenté cette année.", "pl-regular-sxz"],
    ["Il s'est fait couper les cheveus.", "Il s'est fait couper les cheveu{a:x}.", "pl-eau-au-eu"],
    ["Elle a acheté deux journals ce matin.", "Elle a acheté deux journ{a:aux} ce matin.", "pl-al-aux"],
    ["Il y a des travails dans notre rue.", "Il y a des trav{a:aux} dans notre rue.", "pl-ail-exceptions"],
    ["Il y a deux troux dans ce pull.", "Il y a deux trou{a:s} dans ce pull.", "pl-ou-seven-x"],
    ["Il fait du sport chaque jours.", "Il fait du sport chaque jour.", "pl-agreement-chain"],
    ["C'est une des meilleure solution du rapport.", "C'est une des meilleur{a:es} solution{a:s} du rapport.", "pl-agreement-chain"],
    ["Elle m'a donné beaucoup de conseil utiles.", "Elle m'a donné beaucoup de conseil{a:s} utiles.", "pl-count-mismatch"],
    ["Nous partons en vacance demain matin.", "Nous partons en vacance{a:s} demain matin.", "pl-plural-only"],
    ["Mes grand-parents habitent en Bretagne.", "Mes grand{a:s}-parents habitent en Bretagne.", "pl-compound-core"],
  ]);
  assert.deepEqual(pointOf("adj-place").pitfalls!.slice(4).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Nous avons regardé un américain film hier soir.", "Nous avons regardé un film {a:américain} hier soir.", "adj-after-default"],
    ["Les premiers deux jours ont été très calmes.", "Les {a:deux premiers} jours ont été très calmes.", "adj-before-bags"],
    ["J'ai déjà lu les autres deux romans de cet auteur.", "J'ai déjà lu les {a:deux autres} romans de cet auteur.", "adj-before-bags"],
    ["Je l'ai vu la dernière semaine au marché.", "Je l'ai vu la semaine {a:dernière} au marché.", "adj-dernier-prochain"],
    ["Il vient d'acheter un neuf téléphone.", "Il vient d'acheter un {a:nouveau} téléphone.", "adj-nouveau-neuf-nuances"],
    ["C'est un difficile à comprendre texte.", "C'est un texte {a:difficile à comprendre}.", "adj-long-complement-post"],
  ]);
  assert.deepEqual(pointOf("proportion").pitfalls!.slice(4).map(({ wrong, right, tag }) => [wrong, right, tag]), [
    ["Dix pour cents des répondants ont refusé de répondre.", "Dix {a:pour cent} des répondants ont refusé de répondre.", "prop-fractions-pct"],
    ["Environ de trente personnes assistent à la conférence.", "{a:Environ} trente personnes assistent à la conférence.", "prop-approx-words"],
    ["Plus que cent personnes ont signé cette pétition.", "{a:Plus de} cent personnes ont signé cette pétition.", "prop-approx-words"],
    ["La plupart des étudiants travaille pendant l'été.", "La plupart des étudiants {v:travaillent} pendant l'été.", "prop-verb-agree"],
    ["Le nombre de chômeurs augmentent depuis trois mois.", "Le nombre de chômeurs {v:augmente} depuis trois mois.", "prop-verb-agree"],
    ["La plupart d'eux ont déjà confirmé leur présence.", "La plupart {p:d'entre} eux ont déjà confirmé leur présence.", "prop-plupart-det"],
    ["Cette réparation coûte deux milles euros.", "Cette réparation coûte {a:deux mille} euros.", "prop-million-vs-mille"],
    ["La hausse des tarifs est 5 % cette année.", "La hausse des tarifs est {p:de} 5 % cette année.", "prop-value-verbs"],
  ]);
});

test("preposition-8d coverage batch (adverbes, mots-confondus): locked pitfalls, <=8 examples, no absolutes, contiguous groups, quickref/walk/decide accuracy", () => {
  const FORBIDDEN_ABS = /(绝不|永远|一律)/;
  const newDrills8d = JSON.parse(
    readFileSync(resolve(ROOT, "data/grammar/new-drills/coverage-preposition-8d.json"), "utf8"),
  ).drills as Record<string, { y?: string; x?: [string, string][] }[]>;

  assert.deepEqual(
    pointOf("adverbes").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]),
    [
      ["Parle plus lentemment, s'il te plaît.", "Parle plus lent{a:ement}, s'il te plaît.", "adv-ant-ent"],
      ["Il souvent vient me voir le dimanche.", "Il {v:vient} souvent me voir le dimanche.", "adv-position-basic"],
      ["Il a hier appelé ses parents.", "Il a {v:appelé} ses parents hier.", "adv-position-long-place-time"],
      ["Ces chaussures coûtent chères.", "Ces chaussures coûtent {a:cher}.", "adv-adj-invariable"],
      ["Elles étaient tout honteuses.", "Elles étaient {a:toutes} honteuses.", "adv-tout-agree"],
      ["Il a répondu aiséement à la question.", "Il a répondu ais{a:ément} à la question.", "adv-ment-basic"],
      ["Je le bien connais depuis le lycée.", "Je {c:le} {v:connais} bien depuis le lycée.", "adv-position-basic"],
      ["Il essaie de ne bien pas comprendre.", "Il essaie de {k:ne pas} bien comprendre.", "adv-position-inf-neg"],
      ["Ce nouveau trajet est très plus court.", "Ce nouveau trajet est {k:beaucoup} plus court.", "adv-degree-intensifiers"],
      ["Cette erreur peut-être évitée facilement.", "Cette erreur {v:peut être} évitée facilement.", "adv-peut-etre-spelling"],
      ["Le train est arrivé plutôt que prévu ce matin.", "Le train est arrivé {a:plus tôt} que prévu ce matin.", "adv-plutot-quelquefois"],
      ["Il faut travailler d'avantage pour réussir.", "Il faut travailler {a:davantage} pour réussir.", "adv-plutot-quelquefois"],
    ],
  );

  assert.deepEqual(
    pointOf("mots-confondus").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]),
    [
      ["Je suis faim et je suis vingt ans.", "J'{v:ai} faim et j'{v:ai} vingt ans.", "mc-avoir-etats"],
      ["Je connais qu'il habite à Lyon.", "Je {v:sais} qu'il habite à Lyon.", "mc-savoir-connaitre"],
      ["À Lyon, ce week-end, je visite mes grands-parents pour dîner.", "À Lyon, ce week-end, je {v:rends visite} {p:à} mes grands-parents pour dîner.", "mc-visiter-aller-voir"],
      ["J'ai beaucoup faim.", "J'ai {k:très} faim.", "mc-avoir-tres-etats"],
      ["Il fait chaud, je suis chaud.", "Il fait chaud, j'{v:ai} chaud.", "mc-avoir-tres-etats"],
      ["Ce chocolat, c'est très bien !", "Ce chocolat, c'est très {a:bon} !", "mc-cest-bon-bien"],
      ["J'ai passé toute la jour à la bibliothèque.", "J'ai passé toute la {a:journée} à la bibliothèque.", "mc-an-jour-duree"],
      ["J'apporte mes enfants à l'école.", "J'{v:emmène} mes enfants à l'école.", "mc-amener-apporter"],
      ["Dimanche, je vais rendre visite mes parents.", "Dimanche, je vais {v:rendre visite} {p:à} mes parents.", "mc-visiter-aller-voir"],
      ["Elle conduit rapide sur l'autoroute.", "Elle conduit {a:vite} sur l'autoroute.", "mc-bon-bien-adj-adv"],
      ["Ce film est très plus long que le premier.", "Ce film est {k:beaucoup} plus long que le premier.", "mc-tres-beaucoup"],
      ["Mon frère a vingt années.", "Mon frère a vingt {a:ans}.", "mc-an-jour-duree"],
      ["Je pars la maison à huit heures.", "Je {v:quitte} la maison à huit heures.", "mc-partir-sortir-quitter"],
      ["Je peux vous demander une question ?", "Je peux vous {v:poser} une question ?", "mc-poser-question"],
      ["Nous avons dépensé deux heures au musée.", "Nous avons {v:passé} deux heures au musée.", "mc-passer-depenser"],
      ["J'écoute à la radio tous les matins.", "J'{v:écoute} la radio tous les matins.", "mc-voir-entendre-sens"],
    ],
  );

  for (const id of ["adverbes", "mots-confondus"] as const) {
    const p = pointOf(id);
    // All 3 tiers non-empty & contiguous groups within each tier
    for (const tier of GRAMMAR_TIERS) {
      const tierRules = p.rules.filter((r) => r.tier === tier);
      assert.ok(tierRules.length > 0, `${id}: tier ${tier} empty`);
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
    // Single quickref <= 10 rows x <= 4 cols
    const qrs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(qrs.length, 1, `${id}: expected 1 quickref`);
    assert.ok(qrs[0].rows.length <= 10, `${id}: quickref rows > 10`);
    assert.ok(qrs[0].headers.length <= 4, `${id}: quickref cols > 4`);

    // 2..8 examples per rule, no forbidden absolutes in lessons, pitfalls, or new drills
    for (const r of p.rules) {
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}/${r.id}: ex count ${r.ex.length} out of [2, 8]`);
      assert.doesNotMatch(r.text, FORBIDDEN_ABS, `${id}/${r.id}: forbidden absolute in text`);
    }
    for (const pf of p.pitfalls ?? []) {
      assert.doesNotMatch(pf.why, FORBIDDEN_ABS, `${id}: forbidden absolute in pitfall why`);
    }
    for (const raw of newDrills8d[id] ?? []) {
      if (raw.y) assert.doesNotMatch(raw.y, FORBIDDEN_ABS, `${id}: forbidden absolute in new drill y`);
      for (const [, why] of raw.x ?? []) {
        assert.doesNotMatch(why, FORBIDDEN_ABS, `${id}: forbidden absolute in new drill distractor why`);
      }
    }
  }

  // Overruled unconditional wordings must not persist in quickref / walk / decide
  const mc = pointOf("mots-confondus");
  const mcQr = mc.tables!.find((t) => t.role === "quickref")!;
  const mcSurface = [
    ...(mc.decide ?? []),
    ...(mc.walk?.steps ?? []).flat(),
    ...mcQr.rows.flat(),
  ].join("\n");
  assert.doesNotMatch(mcSurface, /aimer bien\s*<\s*aimer beaucoup\s*<\s*aimer/);
  assert.doesNotMatch(mcSurface, /固定用\s*très|固定加\s*très/);
  assert.match(mcQr.rows.find((row) => row[0].includes("参观"))?.[3] ?? "", /法国当代日常/);
});

test("5d coverage batch (pronominaux, passif-autres): locked pitfalls, <=8 examples, no absolutes, contiguous groups, quickref", () => {
  const FORBIDDEN_ABS = /(一律|永远|永不|所有|只有|唯一|全部|绝不|总是)/;
  const newDrills5d = JSON.parse(
    readFileSync(resolve(ROOT, "data/grammar/new-drills/coverage-pronominaux-passif-5d.json"), "utf8"),
  ).drills as Record<string, { y?: string; x?: [string, string][] }[]>;

  assert.deepEqual(
    pointOf("pronominaux").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]),
    [
      ["Je dois se lever tôt demain.", "Je dois {c:me} lever tôt demain.", "pron-infinitive-match"],
      ["Nous allons se reposer ce week-end.", "Nous allons {c:nous} reposer ce week-end.", "pron-infinitive-match"],
      ["Paul et Marc s'ont perdus dans la ville.", "Paul et Marc {c:se} {v:sont} perdus dans la ville.", "pron-pc-etre-neg"],
      ["Elles se sont téléphonées hier soir.", "Elles se sont téléphon{v:é} hier soir.", "pron-pp-coi-no-agree"],
      ["Elle s'est lavée les mains.", "Elle s'est lav{v:é} les mains.", "pron-pp-post-cod"],
      ["Elle s'est rendue compte de son erreur.", "Elle s'est rend{v:u} compte de son erreur.", "pron-pp-essential"],
      ["Je me lave mes mains avant de manger.", "Je me lave {a:les} mains avant de manger.", "pron-body-def"],
      ["Je souviens de ce film.", "Je {c:me} souviens de ce film.", "pron-forms-meanings"],
      ["Chaque soir, je me dors vers vingt-deux heures.", "Chaque soir, je {v:dors} vers vingt-deux heures.", "pron-meaning-types"],
      ["Pour poser une question, l'élève se lève la main.", "Pour poser une question, l'élève {v:lève} la main.", "pron-meaning-types"],
      ["Ce livre s'agit d'une enquête historique.", "Dans ce livre, {c:il} s'agit d'une enquête historique.", "pron-prepositions-impersonal"],
    ],
  );

  assert.deepEqual(
    pointOf("passif-autres").pitfalls!.map(({ wrong, right, tag }) => [wrong, right, tag]),
    [
      ["En France, on mangent beaucoup de pain.", "En France, {c:on} {v:mange} beaucoup de pain.", "pa-on-active"],
      ["Ce roman se lit par tous les lycéens.", "Ce roman est lu {p:par} tous les lycéens. / Tous les lycéens lisent ce roman.", "pa-pronominal-passive"],
      ["Elle s'est faite opérer la semaine dernière.", "Elle {c:s'}est {v:fait} opérer la semaine dernière.", "pa-se-faire-invar"],
      ["Ce vin doit boire frais.", "Ce vin doit {c:se} boire frais.", "pa-pronominal-modal"],
      ["La conductrice s'est vue retirer son permis.", "La conductrice {c:s'}est {v:vu} retirer son permis.", "pa-se-voir"],
      ["Il s'est fait volé son téléphone dans le métro.", "Il {c:s'}est {v:fait} voler son téléphone dans le métro.", "pa-se-faire-laisser"],
      ["En hiver, la route est couverte par neige.", "En hiver, la route est couverte {p:de} neige.", "pa-agent-de"],
    ],
  );

  for (const id of ["pronominaux", "passif-autres"] as const) {
    const p = pointOf(id);
    for (const tier of GRAMMAR_TIERS) {
      const tierRules = p.rules.filter((r) => r.tier === tier);
      assert.ok(tierRules.length > 0, `${id}: tier ${tier} empty`);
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
    const qrs = (p.tables ?? []).filter((t) => t.role === "quickref");
    assert.equal(qrs.length, 1, `${id}: expected 1 quickref`);
    assert.ok(qrs[0].rows.length <= 10, `${id}: quickref rows > 10`);
    assert.ok(qrs[0].headers.length <= 4, `${id}: quickref cols > 4`);

    for (const r of p.rules) {
      assert.ok(r.ex.length >= 2 && r.ex.length <= 8, `${id}/${r.id}: ex count ${r.ex.length} out of [2, 8]`);
      assert.doesNotMatch(r.text, FORBIDDEN_ABS, `${id}/${r.id}: forbidden absolute in text`);
      assert.doesNotMatch(r.text, /[①②③④⑤⑥⑦⑧⑨⑩]|\*\*/, `${id}/${r.id}: circled digits or ** in text`);
    }
    for (const pf of p.pitfalls ?? []) {
      assert.doesNotMatch(pf.why, FORBIDDEN_ABS, `${id}: forbidden absolute in pitfall why`);
    }
    for (const raw of newDrills5d[id] ?? []) {
      if (raw.y) assert.doesNotMatch(raw.y, FORBIDDEN_ABS, `${id}: forbidden absolute in new drill y`);
      for (const [, why] of raw.x ?? []) {
        assert.doesNotMatch(why, FORBIDDEN_ABS, `${id}: forbidden absolute in new drill distractor why`);
      }
    }
  }
});
