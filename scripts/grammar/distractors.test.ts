import assert from "node:assert/strict";
import test from "node:test";
import { parseWritten, type Problem } from "./written.ts";

test("written choices reject missing or malformed explanations", () => {
  for (const x of [["va"], [["va", " "]], [["va"]], [[" ", "主语是 je"]], [["va", "why", "extra"]]]) {
    const problems: Problem[] = [];
    parseWritten(
      "present",
      [{ s: "Je [vais].", x, z: "我去。", y: "主语是 je" }],
      { rules: 0, traps: 0 },
      problems,
    );
    assert.match(problems[0]?.msg ?? "", /each distractor must be/);
  }
});

import { readFileSync } from "node:fs";
import type { ChoiceDrill, GrammarData, Drill } from "../../src/lib/grammar.ts";
import { buildConjIndex, checkChangedClues, checkDistractors, hasVisibleClue, keywords } from "./distractors.ts";

const idx = buildConjIndex(JSON.parse(readFileSync("public/atlas/conj.json", "utf8")));
const atlas: GrammarData = JSON.parse(readFileSync("public/atlas/grammar.json", "utf8"));
const data = (...drills: Drill[]): GrammarData => ({ v: 1, points: [{ ...atlas.points[0], drills }] });
const choice: ChoiceDrill = {
  k: "c",
  s: "Je vais au parc.",
  b: [3, 7],
  o: ["va", "vais"],
  h: "aller",
  z: "中文",
  y: "答案",
  e: { va: "这是 il 的形式，主语是 je。" },
};

test("final option checks distinguish errors, alternate readings, and hints", () => {
  for (const [reason, code] of [
    [" ", "E1"],
    ["语法错误。", "E2"],
    ["VA", "E3"],
    ["按照译文来看", "E4"],
    ["这是 il / elle 的形式。", "E5"],
    ["未完成过去时或虚拟式形式", "E5"],
    ["这是 tu 的形式，主语是 je。", "E6"],
    ["这是简单将来时，主语是 je。", "E6"],
    ["也可以这样说", "H2"],
    ["无法判断", "H1"],
  ]) {
    assert.ok(
      checkDistractors(data({ ...choice, e: { va: reason } }), idx).some((i) => i.code === code),
      reason,
    );
  }
  assert.deepEqual(checkDistractors(data(choice), idx), []);
  assert.ok(idx.legal.get("protègerai")?.has("fut:0"));
  const fake = { ...choice, k: "t" as const, a: ["vais", "protégons"] };
  assert.ok(checkDistractors(data(fake), idx).some((i) => i.code === "A1"));
});

test("only visible whole words count, not the answer, option or post-answer fields", () => {
  const d = { ...choice, h: "l’école 复数名词", z: "samedi", y: "voiture" };
  for (const text of ["samedi voiture", "jeter parcs", "vais va", "条件式", "用va不对", "用vais不对", "配samedi使用", "配voiture使用"])
    assert.equal(hasVisibleClue(d, "va", text, keywords), false, text);
  for (const text of ["JE", "école", "主语不符", "本句配parc使用", "本句配PARC使用", "这里用l’école才对", "提示要求「复数名词」"])
    assert.equal(hasVisibleClue(d, "va", text, keywords), true, text);
});

test("new choices and any option or explanation change require clues across the question", () => {
  const old = { ...choice, o: ["va", "vas", "vais"], e: { va: "第三人称不能用", vas: "主语不符" } };
  const base = data(old);
  assert.equal(checkChangedClues(base, base, keywords).length, 0);
  const spaced: ChoiceDrill = { ...old, s: "  " + old.s, b: [old.b[0] + 2, old.b[1] + 2] };
  assert.deepEqual(checkChangedClues(base, data(spaced), keywords), []);
  assert.equal(checkChangedClues(base, data({ ...spaced, s: spaced.s.replace("parc", "cinéma") }), keywords).length, 1);
  assert.equal(checkChangedClues(base, data({ ...spaced, o: [...old.o].reverse() }), keywords).length, 1);
  for (const cur of [old, { ...old, o: [...old.o].reverse() }, { ...old, e: { ...old.e, vas: "主语是 je" } }]) {
    const issues = checkChangedClues(cur === old ? data() : base, data(cur), keywords);
    assert.deepEqual(
      issues.map((i) => [i.code, i.option]),
      [["C1", "va"]],
    );
  }
});

test("a known function word is not a fake conjugation in an article slot", () => {
  const article: ChoiceDrill = {
    ...choice,
    s: "Je bois du café.",
    b: [8, 10],
    o: ["du", "des"],
    e: { des: "café 是单数" },
  };
  assert.deepEqual(checkDistractors(data(article), idx), []);
  const participle: ChoiceDrill = {
    ...choice,
    s: "Il a du venir.",
    b: [5, 7],
    o: ["du", "dû"],
    e: { dû: "主语测试" },
  };
  assert.ok(checkDistractors(data(participle), idx).some((i) => i.code === "A1"));
});

test("typing drills distinguish function word du from fake devoir participle via sentence and hint evidence", () => {
  const typeDrill = (s: string, h: string, a = ["du"]): Drill => {
    const start = s.indexOf("du");
    assert.ok(start >= 0, s);
    return { k: "t", s, b: [start, start + 2], a, h, z: "中文", y: "解析" };
  };
  // Legitimate determiner / contracted article cases (must not report A1)
  for (const d of [
    typeDrill("Je bois du café.", "de + le 缩合"),
    typeDrill("Il a du pain.", "不可数名词"),
    typeDrill("Il a du pain.", ""),
    typeDrill("Il a du courage.", ""),
    typeDrill("La réunion du 15 mai.", ""),
    // Homonymous noun/infinitive (pouvoir, savoir, dîner): resolved by NP structure, modal/nominal slot, or hint
    typeDrill("Il a du pouvoir.", "部分冠词"),
    typeDrill("Il a du pouvoir.", ""),
    typeDrill("Il a du pouvoir.", "注意拼写"),
    typeDrill("Elle a du pouvoir politique.", "后接阳性单数名词，表示不确定的量"),
    typeDrill("Elle a du pouvoir politique.", ""),
    typeDrill("Elle a du pouvoir politique.", "注意拼写"),
    typeDrill("Il a du pouvoir sur ses employés.", "注意拼写"),
    typeDrill("Il a du pouvoir d'achat.", "注意拼写"),
    typeDrill("Il a du pouvoir d'agir.", "注意拼写"),
    typeDrill("Il a du pouvoir très réel.", "注意拼写"),
    typeDrill("Il a du savoir-faire.", ""),
    typeDrill("Elle a du savoir scientifique.", "注意拼写"),
    typeDrill("Il a du savoir en droit.", "注意拼写"),
    typeDrill("Il a du dîner copieux.", "注意拼写"),
    typeDrill("Il a du sourire chaleureux.", ""),
    typeDrill("Il a du manger.", "后接阳性单数名词，表示不确定的量"),
    typeDrill("L'abus du pouvoir.", ""),
    typeDrill("Il a du pouvoir.", "", ["du", "de"]),
    // Degree adverb + masculine singular adjective + masculine singular noun
    typeDrill("Il a du très bon pain.", "部分冠词"),
    typeDrill("Il a du très bon pain.", ""),
    typeDrill("Il a du vraiment grand courage.", ""),
    typeDrill("Il a du très grand pouvoir.", "部分冠词"),
    typeDrill("Il a du tout petit matériel.", ""),
    // Non-infinitive adverb-homonym noun phrase
    typeDrill("Il a du mal à comprendre.", ""),
    typeDrill("Ça fait du bien.", ""),
    // Capitalized proper nouns
    typeDrill("Ces étudiants sont originaires du Cambodge.", "介词"),
    typeDrill("Les vins du Beaujolais.", ""),
  ]) {
    assert.deepEqual(
      checkDistractors(data(d), idx),
      [],
      `expected no A1 for «${d.s}» (h=${d.h})`,
    );
  }

  // Fake conjugation (devoir pp), verb structure, or missing/unknown nominal complement after du (must report A1)
  for (const d of [
    typeDrill("Il a du venir.", "devoir"),
    typeDrill("Il a du venir.", ""),
    typeDrill("Il a du venir.", "部分冠词"),
    typeDrill("Il a du.", ""),
    typeDrill("Il l'a du.", ""),
    typeDrill("Il ne l'a pas du.", ""),
    typeDrill("Il a du, selon moi, partir.", ""),
    typeDrill("Il a du le faire.", ""),
    typeDrill("Il a du se lever.", ""),
    typeDrill("Il a du 50 euros.", ""),
    typeDrill("Il a du pain.", "devoir"),
    typeDrill("Il a du pouvoir.", "devoir"),
    typeDrill("Il a du pouvoir.", "复合过去时"),
    typeDrill("Elle a du pouvoir politique.", "devoir"),
    // Homonymous infinitive/noun after avoir with verbal structure or without nominal evidence
    typeDrill("Il a du manger.", "注意拼写"),
    typeDrill("Il a du manger.", ""),
    typeDrill("Il a du manger une pomme.", "部分冠词"),
    typeDrill("Il a du dîner.", "注意拼写"),
    typeDrill("Il a du pouvoir partir.", "部分冠词"),
    typeDrill("Il a du pouvoir partir.", "注意拼写"),
    typeDrill("Il a du pouvoir le faire.", "注意拼写"),
    typeDrill("Il a du pouvoir bien dormir.", ""),
    typeDrill("Il a du savoir nager.", "部分冠词"),
    typeDrill("Il a du savoir la vérité.", "注意拼写"),
    typeDrill("Il a du savoir que Marie est partie.", "注意拼写"),
    typeDrill("Il a du devenir fou.", "注意拼写"),
    typeDrill("Il a du être malade.", "注意拼写"),
    typeDrill("Il a du parler français.", "注意拼写"),
    // Adverb(s) + infinitive after avoir
    typeDrill("Il a du rapidement partir.", "注意拼写"),
    typeDrill("Il a du rapidement partir.", ""),
    typeDrill("Il a du rapidement partir.", "部分冠词"),
    typeDrill("Il a du très rapidement partir.", "注意拼写"),
    typeDrill("Il a du bien travailler.", ""),
    typeDrill("Il a du vite se lever.", "注意拼写"),
    typeDrill("Il a du mal comprendre.", "注意拼写"),
    typeDrill("Il a du tout faire.", ""),
    typeDrill("Il a du rapidement manger.", "注意拼写"),
    typeDrill("Il a du son succès à son travail.", ""),
    // Known non-masculine-singular or non-nominal words
    typeDrill("Il a du rapidement.", "部分冠词"),
    typeDrill("Il a du très.", "部分冠词"),
    typeDrill("Il a du table.", ""),
    typeDrill("Il a du pains.", ""),
    // Unknown lowercase word must never default to noun without independent function-word evidence
    typeDrill("Il a du zblorg.", ""),
    typeDrill("Il a du zblorg.", "注意拼写"),
    typeDrill("Je bois du zblorg.", ""),
    typeDrill("Il a du zblorg partir.", "部分冠词"),
    typeDrill("Il a du très bon zblorg.", ""),
  ]) {
    assert.ok(
      checkDistractors(data(d), idx).some((i) => i.code === "A1"),
      `expected A1 for «${d.s}» (h=${d.h})`,
    );
  }
});
