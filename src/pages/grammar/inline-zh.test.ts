import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { GrammarData, GrammarPoint, GrammarRuleSection } from "../../lib/grammar";
import { stripGrammarMarks, validateGrammarMarks } from "../../lib/grammar-marks";
import { hasChinese, inlineTokens, marksInRange, type InlineToken } from "./inline-zh";
import { ruleBodyParts, splitLeadLabel } from "./RichGrammar";

const data: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const pick = (s: string, kind: InlineToken["kind"]) => inlineTokens(s).filter((t) => t.kind === kind).map((t) => t.raw);

test("inlineTokens: joined back, the tokens give the text unchanged", () => {
  for (const s of ["", "纯中文", "parle 读 [l]，不说 *Peux-je）。", "{v:parle-t-elle}、parl{v:ais}", "常标 * 或 ʼ。"]) assert.equal(inlineTokens(s).map((t) => t.raw).join(""), s);
});

test("[IPA]: short brackets of IPA characters only", () => {
  assert.deepEqual(pick("读 [pʁɑ̃.tɛl]，以辅音 [l] 收尾；[le aʁiko] 与 [ɑ̃ o]", "ipa"), ["[pʁɑ̃.tɛl]", "[l]", "[le aʁiko]", "[ɑ̃ o]"]);
  // Chinese, digits only, capitals, too long, empty: never a pronunciation
  assert.deepEqual(pick("见 [规则 2]、[12]、[B2]、[abcdefghijklmnopqrstuvwxyz]、[]、[ ]", "ipa"), []);
});

test("*wrong form: left side free, a Latin letter or a mark at once on the right, up to Chinese or Chinese punctuation", () => {
  assert.deepEqual(pick("不说 *Je lui pense）、*nous partissons、*ils dormissent 都不存在。", "wrong"), ["*Je lui pense", "*nous partissons", "*ils dormissent"]);
  assert.deepEqual(pick("不说 *Il travaille aussi que moi；复合时态", "wrong"), ["*Il travaille aussi que moi"]);
  assert.deepEqual(pick("不写 *malgré que + 句子）", "wrong"), ["*malgré que"]);
  assert.deepEqual(pick("不说 *Quelle une belle journée !）", "wrong"), ["*Quelle une belle journée !"]);
  assert.deepEqual(pick("推出 *Peux-je → pouvoir", "wrong"), ["*Peux-je"]);
  assert.deepEqual(pick("（*{v:allons}-y）", "wrong"), ["*{v:allons}-y"]);
  assert.deepEqual(pick("写成 *Selon X, il paraît que… 再加条件式", "wrong"), ["*Selon X, il paraît que…"]);
  // a lone star, a star glued to a word, a star before a space or Chinese: none
  assert.deepEqual(pick("有些词典里常标 * 或 ʼ。", "wrong"), []);
  assert.deepEqual(pick("a*b、5*3、*中文、** 强调", "wrong"), []);
});

test("*wrong form boundaries: ASCII arrow, trailing slash or hyphen, dash or slash before, no-break spaces", () => {
  // « -> » ends the form; its « - » is never eaten
  assert.deepEqual(pick("推出 *Peux-je -> Puis-je", "wrong"), ["*Peux-je"]);
  assert.deepEqual(pick("推出 *Peux-je->Puis-je", "wrong"), ["*Peux-je"]);
  // a dash or a slash before the star; a slash between two forms is left out of the first
  assert.deepEqual(pick("不说——*Peux-je。", "wrong"), ["*Peux-je"]);
  assert.deepEqual(pick("不说 *Peux-je/*cours-je。", "wrong"), ["*Peux-je", "*cours-je"]);
  assert.deepEqual(pick("不说 *Peux-je/ 等", "wrong"), ["*Peux-je"]);
  // a dangling hyphen at the end is not part of the form
  assert.deepEqual(pick("不说 *Peux-je - 而说", "wrong"), ["*Peux-je"]);
  // no-break spaces (French typography) stay inside the form
  assert.deepEqual(pick("不说 *Quelle une belle journée\u00a0!）", "wrong"), ["*Quelle une belle journée\u00a0!"]);
  assert.deepEqual(pick("不说 *Que fait-il\u202f?）", "wrong"), ["*Que fait-il\u202f?"]);
  for (const t of ["推出 *Peux-je -> Puis-je", "不说——*Peux-je/*cours-je/ 等"]) assert.equal(inlineTokens(t).map((x) => x.raw).join(""), t);
});

test("[IPA]: never across a line break, never punctuation only", () => {
  assert.deepEqual(pick("见 [le\nami] 与 [...] 与 [. .] 与 [ ' ]", "ipa"), []);
  assert.deepEqual(pick("读 [le ami]", "ipa"), ["[le ami]"]);
});

test("short hyphenated French is kept on one line, word endings stay inside their word", () => {
  assert.deepEqual(pick("convainc-t-il、parle-t-elle、{v:Vas}-{c:y}、quatre-vingt{a:s} 和 parl{v:ais}", "keep"), [
    "convainc-t-il",
    "parle-t-elle",
    "{v:Vas}-{c:y}",
    "quatre-vingt{a:s}",
  ]);
  // a suffix « -er », a mark with a space, a long compound: not kept
  assert.deepEqual(pick("-er 动词、{k:est-ce que}、anticonstitutionnellement-là", "keep"), []);
  // the affix of a word ending is read in the whole text
  assert.deepEqual(marksInRange("x quatre-vingt{a:s} y", 2, 19), [{ text: "quatre-vingt" }, { text: "s", mark: "a", affix: true }]);
});

test("hasChinese: only Chinese text gets layer 0", () => {
  assert.equal(hasChinese("Je lui pense *x [l]"), false);
  assert.equal(hasChinese("不说 *Je lui pense"), true);
});

/**
 * The six Chinese slots of a point that are not structured: unstructured rules, intro, decide, traps, exceptions, why.
 * A structured rule's text is the projection of its sections: moving a rule into sections takes its forms out of
 * the lists below, and scripts/grammar/sections.test.ts checks that none of them is lost (origin baseline).
 */
function slots(p: GrammarPoint): [string, string][] {
  const out: [string, string][] = [["intro", p.intro]];
  p.rules.forEach((r, i) => {
    if (!r.sections) out.push([`r${i}`, r.text]);
  });
  (p.decide ?? []).forEach((x, i) => out.push([`decide${i}`, x]));
  p.traps.forEach((x, i) => out.push([`t${i}`, x]));
  (p.exceptions ?? []).forEach((x, i) => out.push([`exc${i}`, x]));
  (p.pitfalls ?? []).forEach((x, i) => out.push([`pf${i}`, x.why]));
  return out;
}

const LOCKED_WRONG = [
  "contraction r0 *aux déranger",
  "contraction r1 *du voir",
  "contraction r1 *des perdre",
  "adj-agree r2 *un bel héros",
  "present r1 *nous partissons",
  "present r1 *ils dormissent",
  "present r3 *voyent",
  "present exc5 *Peux-je",
  "place-prep r1 *du Iran",
  "poss-dem r0 *leure",
  "poss-dem r0 *leures",
  "poss-dem exc6 *leure",
  "poss-dem exc6 *leures",
  "y-en intro *J'y irai",
  "y-en r0 *J'y irai",
  "y-en exc3 *J'y irai",
  "comparatif r2 *plus bon",
  "comparatif r2 *plus bien",
  "comparatif r3 *ma la meilleure amie",
  "pronominaux r2 *mes mains",
  "pronominaux r2 *sa jambe",
  "imperatif r1 *aies",
  "imperatif r2 *Donne-moi-en",
  "mots-confondus r1 *Je connais nager",
  "mots-confondus r1 *Je connais qu'il est parti",
  "mots-confondus r3 *Je visite mes amis",
  "nombres-temps r1 *le deuxième mai",
  "nombres-temps r3 *dix-huit heures et demie",
  "nombres-temps r4 *trois fois dans une semaine",
  "nombres-temps r4 *chaque deux jours",
  "subjonctif r1 *soyions",
  "relatifs r2 *dont ses livres",
  "relatifs r2 *dont la fille je connais",
  "relatifs exc4 *qu'arrive",
  "double-pronoms r0 *Il me lui a présenté",
  "passif r1 *entouré des arbres",
  "passif exc3 *Je suis dit / répondu / téléphoné / permis",
  "passif exc3 *Vous êtes demandé de…",
  "interrogation r2 *Que ton père fait-il ?",
  "interrogation r4 *Quelle une belle journée !",
  "interrogation t1 *Qu'est-ce que se passe ?",
  "interrogation exc0 *Peux-je",
  "interrogation exc1 *prends-je",
  "interrogation exc1 *cours-je",
  "interrogation exc3 *Pourquoi part votre frère ?",
  "interrogation pf4 *Va-t'il",
  "interrogation pf5 *Peux-je",
  "adverbes r4 *très aimer",
  "opposition-concession decide1 *malgré que",
  "cond-incertain r2 *Selon X, il paraît que…",
  "proportion decide3 *augmenter à",
  "comparaison-nuances r3 *le même … comme",
  "comparaison-nuances r3 *comme s'il est",
  "comparaison-nuances r3 *comme s'il serait",
  "passif-autres r3 *J'ai été offert un livre",
  "passif-autres r3 *Je suis dit",
  "passif-autres r3 *Je suis permis",
  "passif-autres r3 *Vous êtes demandé de…",
];
const LOCKED_IPA = [
  "adj-agree r0 [pəti]",
  "adj-agree r0 [pətit]",
  "adj-agree r0 [ɡʁɑ̃]",
  "adj-agree r0 [ɡʁɑ̃d]",
  "adj-agree r0 [ɡʁiz]",
  "present r0 [ʒ]",
  "present r0 [s]",
  "present r2 [ilzɔ̃]",
  "present r2 [z]",
  "present r2 [ilsɔ̃]",
  "present r2 [s]",
  "present r2 [ə]",
  "present r2 [fəzɔ̃]",
  "present pf0 [ʒ]",
  "poss-dem r1 [o]",
  "poss-dem r1 [ɔ]",
  "pluriel r0 [z]",
  "pluriel t2 [lə]",
  "pluriel t2 [le]",
  "imparfait r0 [ɛ]",
  "imparfait pf1 [ʒ]",
  "futur intro [r]",
  "futur r0 [r]",
  "futur r1 [r]",
  "y-en pf2 [vazi]",
  "comparatif decide4 [ply]",
  "comparatif decide4 [plyz]",
  "comparatif decide4 [plys]",
  "comparatif t7 [ply]",
  "comparatif t7 [plyz]",
  "comparatif t7 [plys]",
  "imperatif pf1 [mɑ̃ʒzɑ̃]",
  "conditionnel pf1 [ɛ]",
  "interrogation r3 [kɛ.la.mi]",
  "interrogation r3 [z]",
  "interrogation r3 [kɛl.za.mi]",
  "interrogation exc2 [t]",
  "interrogation pf4 [l]",
  "indefinis r0 [tus]",
  "indefinis decide4 [tus]",
  "indefinis t2 [tus]",
  "adverbes r1 [amɑ̃]",
  "subj-passe exc0 [ɛ]",
  "passe-simple decide2 [y]",
  "passe-simple decide2 [yʁ]",
  "passe-simple t3 [y]",
  "negation-nuances decide5 [ply]",
  "negation-nuances decide5 [plyz]",
  "negation-nuances decide5 [plys]",
  "negation-nuances t2 [ply]",
];

test("the whole atlas: every [IPA] and *wrong form found in the Chinese slots, exactly", () => {
  assert.equal(data.points.length, 66);
  const wrong: string[] = [];
  const ipa: string[] = [];
  for (const p of data.points)
    for (const [k, text] of slots(p)) {
      if (!hasChinese(text)) continue;
      for (const t of inlineTokens(text)) {
        if (t.kind === "wrong") wrong.push(`${p.id} ${k} ${t.raw}`);
        if (t.kind === "ipa") ipa.push(`${p.id} ${k} ${t.raw}`);
        // a token never cuts a mark: each one is well formed on its own
        assert.equal(validateGrammarMarks(t.raw), null, `${p.id} ${k}: ${t.raw}`);
      }
    }
  assert.deepEqual(wrong, LOCKED_WRONG);
  assert.deepEqual(ipa, LOCKED_IPA);
});

test("art-gender r0: the lone « * » of « 常标 * 或 ʼ » is never a wrong form", () => {
  const r0 = data.points.find((p) => p.id === "art-gender")!.rules[0].text;
  assert.ok(r0.includes("常标 * 或 ʼ"));
  assert.deepEqual(pick(r0, "wrong"), []);
});

/**
 * The text layout (ruleBodyParts) a structured rule's projection must give: a lead before the first list (the lead
 * of the rule) and before each group, a list per run of numbered sections, a paragraph per unnumbered section.
 */
function expectedParts(lead: string | undefined, sections: readonly GrammarRuleSection[]): string[] {
  const out: string[] = [];
  let steps = 0;
  const flush = () => {
    if (steps) out.push(`steps:${steps}`);
    steps = 0;
  };
  sections.forEach((s, i) => {
    const prev = sections[i - 1];
    const newGroup = i === 0 || s.group !== prev.group;
    if (s.numbered === false) {
      flush();
      out.push("para");
      return;
    }
    if (i === 0 || newGroup || prev.numbered === false) {
      flush();
      if ((i === 0 && lead) || (newGroup && s.group)) out.push("lead");
    }
    steps++;
  });
  flush();
  return out;
}

test("structured rules: the projected text still reads as their sections for clients without sections", () => {
  let n = 0;
  for (const p of data.points)
    p.rules.forEach((r, i) => {
      if (!r.sections) return;
      n++;
      const at = `${p.id} r${i}`;
      const parts = ruleBodyParts(r.text);
      assert.deepEqual(
        parts.map((b) => (b.kind === "steps" ? `steps:${b.steps.length}` : b.kind)),
        expectedParts(r.lead, r.sections),
        at,
      );
      // each numbered section with a short title gives a step with the same bold sub-head
      const titles = r.sections.filter((s) => s.numbered !== false).map((s) => s.title);
      const heads = parts.flatMap((b) => (b.kind === "steps" ? b.steps.map((x) => splitLeadLabel(x, 24)?.label) : []));
      titles.forEach((t, k) => {
        if (t && stripGrammarMarks(t).length <= 24) assert.equal(heads[k], t.replace(/[：:]$/u, ""), `${at} step ${k + 1}`);
      });
      // every group title is the lead-in of its list
      const groups = [...new Set(r.sections.flatMap((s) => (s.group ? [s.group] : [])))];
      for (const g of groups) assert.ok(parts.some((b) => b.kind === "lead" && b.text.endsWith(`${g}：`)), `${at} group ${g}`);
    });
  assert.ok(n >= 13, `${n} structured rules`);
});

test("expectedParts: lists, groups and unnumbered sections", () => {
  const s = (extra: Partial<GrammarRuleSection> = {}): GrammarRuleSection => ({ blocks: [{ kind: "rule", text: "x" }], ...extra });
  assert.deepEqual(expectedParts("导语", [s(), s()]), ["lead", "steps:2"]);
  assert.deepEqual(expectedParts("导语", [s({ numbered: false }), s({ numbered: false })]), ["para", "para"]);
  assert.deepEqual(expectedParts(undefined, [s({ group: "甲" }), s({ group: "甲" }), s({ group: "乙" }), s({ group: "乙" })]), ["lead", "steps:2", "lead", "steps:2"]);
  assert.deepEqual(expectedParts("导语", [s(), s(), s({ numbered: false })]), ["lead", "steps:2", "para"]);
});
