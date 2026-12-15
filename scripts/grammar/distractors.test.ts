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
  assert.deepEqual(checkDistractors(data(typeDrill("Je bois du café.", "de + le 缩合")), idx), []);
  assert.deepEqual(checkDistractors(data(typeDrill("Il a du pain.", "不可数名词")), idx), []);
  assert.deepEqual(checkDistractors(data(typeDrill("Il a du pain.", "")), idx), []);
  assert.deepEqual(checkDistractors(data(typeDrill("Il a du courage.", "")), idx), []);
  assert.deepEqual(checkDistractors(data(typeDrill("La réunion du 15 mai.", "")), idx), []);

  // Fake conjugation (devoir pp) or missing nominal complement after du (must report A1)
  for (const d of [
    typeDrill("Il a du venir.", "devoir"),
    typeDrill("Il a du venir.", ""),
    typeDrill("Il a du.", ""),
    typeDrill("Il l'a du.", ""),
    typeDrill("Il a du, selon moi, partir.", ""),
    typeDrill("Il a du le faire.", ""),
    typeDrill("Il a du se lever.", ""),
    typeDrill("Il a du 50 euros.", ""),
    typeDrill("Il a du pain.", "devoir"),
  ]) {
    assert.ok(
      checkDistractors(data(d), idx).some((i) => i.code === "A1"),
      `expected A1 for «${d.s}» (h=${d.h})`,
    );
  }
});
