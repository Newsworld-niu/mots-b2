/**
 * Parameterized verification for batch 1 (tense-a): passe-compose, imparfait, pc-imparfait, futur, imperatif.
 * Checks tiered invariants, drill drop rate <= 10%, and every conjugation/verb table cell in public/atlas/grammar.json
 * directly against public/atlas/conj.json and imperatifForm().
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { agree, imperatifForm, type ConjVerb } from "../../src/lib/conjugation.ts";
import { GRAMMAR_TIERS, type GrammarData, type GrammarPoint } from "../../src/lib/grammar.ts";
import { checkTieredDrills, checkTieredPoint, type DrillPatch } from "./tiered.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const readJson = (p: string) => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));

const grammar: GrammarData = readJson("public/atlas/grammar.json");
const conj: Record<string, ConjVerb> = readJson("public/atlas/conj.json").verbs;
const baselinePoints: { id: string; rules: unknown[]; traps: unknown[] }[] = readJson("data/grammar/points.json").points;
const enrichA1A2: Record<string, { drillPatches?: DrillPatch[] }> = readJson("data/grammar/enrich/a1-a2.json").points;
const enrichB1: Record<string, { drillPatches?: DrillPatch[] }> = readJson("data/grammar/enrich/b1.json").points;

const BATCH = ["passe-compose", "imparfait", "pc-imparfait", "futur", "imperatif"] as const;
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
