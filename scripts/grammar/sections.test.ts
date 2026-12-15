import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { stripGrammarMarks, type GrammarData, type GrammarPoint, type GrammarRuleSection } from "../../src/lib/grammar.ts";
import { ruleBodyParts } from "../../src/pages/grammar/RichGrammar.tsx";
import { sameJson } from "./reversibility.ts";
import { checkSections, projectBlock, projectRuleText, sectionTexts } from "./sections.ts";
import { ruleContract, structureRuleText } from "./structure-rules.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const read = (p: string) => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));

test("projectBlock: each block kind as one readable piece of text", () => {
  assert.equal(projectBlock({ kind: "rule", text: "名词留在动词前" }), "名词留在动词前。");
  assert.equal(projectBlock({ kind: "rule", text: "简单倒装：" }), "简单倒装：");
  assert.equal(projectBlock({ kind: "examples", items: ["{v:a-t-il}", { fr: "{v:prend-elle}", ipa: "pʁɑ̃.tɛl" }] }), "{v:a-t-il}、{v:prend-elle} [pʁɑ̃.tɛl]。");
  assert.equal(
    projectBlock({ kind: "examples", label: "相当于", items: [{ fr: "Puis-je entrer ?", alt: "Est-ce que je peux entrer ?", zh: "我能进来吗", note: "正式" }] }),
    "相当于：Puis-je entrer ? = Est-ce que je peux entrer ?（我能进来吗；正式）。",
  );
  assert.equal(projectBlock({ kind: "correction", wrong: ["cours-je", "mens-je"], right: "Est-ce que je… ?", note: "一律改用" }), "*cours-je、*mens-je → Est-ce que je… ?（一律改用）。");
  assert.equal(projectBlock({ kind: "correction", wrong: "Peux-je", right: "Puis-je" }), "*Peux-je → Puis-je。");
  assert.equal(
    projectBlock({ kind: "contrast", label: "不是省音撇", items: [{ fr: "va-t-il ?", tag: "疑问句", note: "补音" }, { fr: "va-t'en !", note: "t' = te" }] }),
    "不是省音撇：va-t-il ?（疑问句：补音）；va-t'en !（t' = te）。",
  );
  assert.equal(projectBlock({ kind: "note", tone: "reading", label: "阅读提示", text: "读 [ɛ]" }), "阅读提示：读 [ɛ]。");
  assert.equal(projectBlock({ kind: "note", text: "两种拼写都对。" }), "两种拼写都对。");
  // a warn or reading note without a label gets the label the page shows; a tip has none
  assert.equal(projectBlock({ kind: "note", tone: "warn", text: "不能只靠听" }), "注意：不能只靠听。");
  assert.equal(projectBlock({ kind: "note", tone: "reading", text: "读 [ɛ]" }), "阅读提示：读 [ɛ]。");
  assert.equal(projectBlock({ kind: "note", tone: "tip", text: "多练" }), "多练。");
});

test("projectRuleText: a title never doubles its colon", () => {
  const one = (title: string): GrammarRuleSection => ({ title, blocks: [{ kind: "rule", text: "一" }] });
  assert.equal(projectRuleText(undefined, [one("甲："), one("乙:")]), "① 甲：一。② 乙:一。");
  assert.equal(projectRuleText(undefined, [one("为什么？"), one("丙")]), "① 为什么？一。② 丙：一。");
});

test("projectRuleText → ruleBodyParts: a section ending with a bracket, a quote or dots still gives the next step", () => {
  const sec = (title: string, text: string): GrammarRuleSection => ({ title, blocks: [{ kind: "rule", text }] });
  for (const end of ["参见前例（口语）", "参见前例 (oral)", "引语「好」", "法语 « oui »", "等等…"]) {
    const text = projectRuleText("三点", [sec("甲", end), sec("乙", "二"), sec("丙", "三")]);
    const parts = ruleBodyParts(text);
    assert.deepEqual(
      parts.map((b) => b.kind),
      ["lead", "steps"],
      text,
    );
    const steps = parts[1].kind === "steps" ? parts[1].steps : [];
    assert.equal(steps.length, 3, text);
    assert.ok(steps[0].startsWith(`甲：${end}`), steps[0]);
  }
  // an untitled section ending with a bracket, then a group of its own
  const text = projectRuleText(undefined, [{ blocks: [{ kind: "rule", text: "无标题（口语）" }] }, sec("乙", "二")]);
  assert.equal(text, "① 无标题（口语）。② 乙：二。");
  assert.equal(ruleBodyParts(text)[0].kind, "steps");
});

test("projectRuleText: lead and numbered steps, a new group counts from ① again, an unnumbered section on its own line", () => {
  const s = (title: string, text: string, extra: Partial<GrammarRuleSection> = {}): GrammarRuleSection => ({ title, blocks: [{ kind: "rule", text }], ...extra });
  assert.equal(projectRuleText("两个细节", [s("甲", "一"), s("乙", "二", { subtitle: "副标" })]), "两个细节：① 甲：一。② 乙：副标。二。");
  assert.equal(
    projectRuleText(undefined, [s("甲", "一", { group: "未完成过去时" }), s("乙", "二", { group: "未完成过去时" }), s("丙", "三", { group: "复合过去时" }), s("丁", "四", { group: "复合过去时" })]),
    "未完成过去时：① 甲：一。② 乙：二。复合过去时：① 丙：三。② 丁：四。",
  );
  assert.equal(projectRuleText(undefined, [s("甲", "一", { numbered: false }), s("乙", "二", { numbered: false })]), "甲：一。\n乙：二。");
  assert.equal(projectRuleText("导语。", [{ blocks: [{ kind: "rule", text: "无标题" }] }, s("乙", "二")]), "导语。① 无标题。② 乙：二。");
});

test("checkSections: string leaves, marks, kinds, no hand-written « * », IPA without brackets", () => {
  const ok: GrammarRuleSection[] = [{ title: "补音 {k:-t-}", blocks: [{ kind: "rule", text: "加 -t-" }] }];
  assert.equal(checkSections("导语", ok), null);
  assert.match(checkSections("", ok) ?? "", /lead/);
  assert.match(checkSections(undefined, []) ?? "", /non-empty list/);
  assert.match(checkSections(undefined, [{ title: "  ", blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /title/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "rule", text: "{v:未闭合" }] }]) ?? "", /bad mark/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "x", ipa: "x" }, "{q:bad}"] }] }]) ?? "", /bad mark/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "correction", wrong: "*Peux-je", right: "Puis-je" }] }]) ?? "", /leading « \* »/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "correction", wrong: ["cours-je", "*mens-je"], right: "x" }] }]) ?? "", /leading/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "prend-elle", ipa: "[pʁɑ̃.tɛl]" }] }] }]) ?? "", /without \[ \]/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "prend-elle", ipa: "pʁɑ̃.{v:tɛl}" }] }] }]) ?? "", /ipa never holds/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "prend-elle", ipa: "pʁɑ̃}" }] }] }]) ?? "", /ipa never holds/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "contrast", items: [{ fr: "a", note: "b" }] }] }]) ?? "", /two items/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "note", tone: "loud", text: "x" }] } as unknown as GrammarRuleSection]) ?? "", /tone/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "rule", text: "x", extra: 1 }] } as unknown as GrammarRuleSection]) ?? "", /unknown field extra/);
  assert.match(checkSections(undefined, [{ subtitle: "副标", blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /needs a title/);
  const nine = Array.from({ length: 9 }, () => ({ blocks: [{ kind: "rule" as const, text: "x" }] }));
  assert.match(checkSections(undefined, nine) ?? "", /more than 8/);
});

/* ---------- interrogation r1: the migration loses nothing ---------- */

/** What the published text of interrogation r1 held before it was structured (taken from it, not from the sections). */
const BASELINE = {
  words: ["t", "e", "a", "c", "il", "elle", "on", "parle-t-elle", "a-t-il", "ira-t-on", "convainc-t-il", "vainc-t-il", "parle", "l", "d", "vient-il", "prend-elle", "pʁɑ", "tɛl", "va-t-il", "va-t'en", "t'", "te", "je", "Puis-je", "pouvoir", "Peux-je", "Est-ce", "que", "peux", "entrer", "Ai-je", "Suis-je", "Dois-je", "Sais-je", "Fais-je", "Vais-je", "vais", "Vois-je", "Veux-je", "dis-je", "Attendez", "cours-je", "mens-je", "prends-je", "Que", "ferais-je", "Pourrais-je", "er", "parlé-je", "parlè-je", "ɛ", "pourquoi", "ils", "elles", "Votre", "frère", "parle-t-il", "espagnol", "Pourquoi", "Léa", "ce", "train", "où", "quand", "comment", "combien", "quel", "Où", "habite", "ton", "Quel", "prend", "dessert", "Lyon", "A-t-il", "téléphoné", "sœur", "est-elle", "arrivée", "ne", "pas", "jamais", "plus", "Ne", "lui", "en", "avez-vous", "parlé", "directeur", "n'a-t-il", "signé"],
  ipa: ["[l]", "[t]", "[pʁɑ̃.tɛl]", "[ɛ]"],
  wrong: ["Peux-je", "cours-je", "mens-je", "prends-je"],
  /** Whole French sentences and statements of the old text. */
  sentences: [
    "Puis-je entrer ? = Est-ce que je peux entrer ?",
    "« Attendez », dis-je",
    "Que ferais-je ?",
    "Pourrais-je… ?",
    "Votre frère parle-t-il espagnol ?",
    "Pourquoi Léa prend-elle ce train ?",
    "Où habite ton frère ?",
    "Quel train prend Léa ?",
    "Quel train dessert Lyon ?",
    "A-t-il téléphoné ?",
    "Votre sœur est-elle arrivée ?",
    "Ne lui en avez-vous pas parlé ?",
    "Votre directeur n'a-t-il pas signé ?",
    "Est-ce que je vais… ?",
    "1990 年正字法",
    "会话更常说",
    "罕用",
    "两种拼写都对",
    "保持正序",
    "过去分词留在后面",
  ],
};
const WORD = /[\p{Script=Latin}'’]+(?:-[\p{Script=Latin}'’]+)*/gu;

test("interrogation r1: lead + 4 sections; text is their projection and keeps every form, IPA and wrong form of the old text", () => {
  const fixture = read("scripts/grammar/fixtures/interrogation-r1-58e4afeb.json") as {
    enrichPatch: { text?: string; lead?: string; sections: GrammarRuleSection[] };
    point: GrammarPoint;
  };
  const b1 = fixture.enrichPatch;
  assert.equal(b1.text, undefined, "the patch has no hand-written text next to its sections");
  assert.equal(b1.sections.length, 4);
  const rule = fixture.point.rules[1];
  assert.deepEqual(rule.sections, b1.sections);
  assert.equal(rule.lead, b1.lead);
  assert.equal(rule.text, projectRuleText(rule.lead, rule.sections!));
  const plain = stripGrammarMarks(rule.text);
  const words = new Set([...plain.matchAll(WORD)].map((m) => m[0]));
  assert.deepEqual(BASELINE.words.filter((w) => !words.has(w)), [], "French forms missing from the text");
  assert.deepEqual(BASELINE.ipa.filter((x) => !plain.includes(x)), [], "IPA missing from the text");
  assert.deepEqual(BASELINE.wrong.filter((w) => !plain.includes(`*${w}`)), [], "wrong forms missing from the text");
  assert.deepEqual(BASELINE.sentences.filter((s) => !plain.includes(s)), [], "sentences missing from the text");
  // the same content in the sections themselves (not only in the projection)
  const leaves = sectionTexts(rule.lead, rule.sections!).map(stripGrammarMarks);
  const all = leaves.join(" ");
  const leafWords = new Set([...all.matchAll(WORD)].map((m) => m[0]));
  assert.deepEqual(BASELINE.words.filter((w) => !leafWords.has(w)), []);
  const wrongs = rule.sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])));
  assert.deepEqual([...wrongs].sort(), [...BASELINE.wrong].sort());
  const ipas = rule.sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "examples" ? b.items.flatMap((x) => (typeof x === "object" && x.ipa ? [`[${x.ipa}]`] : [])) : [])));
  assert.deepEqual(BASELINE.ipa.filter((x) => !ipas.includes(x) && !all.includes(x)), []);
  // still four steps with their sub-heads for clients that only read text
  assert.match(rule.text, /^疑问倒装有四个必须分清的细节：① 补音 \{k:-t-\}：/);
  assert.deepEqual([...rule.text.matchAll(/[①②③④⑤]/g)].map((m) => m[0]), ["①", "②", "③", "④"]);
  // every block kind is used once at least
  const kinds = new Set(rule.sections!.flatMap((s) => s.blocks.map((b) => b.kind)));
  assert.deepEqual([...kinds].sort(), ["contrast", "correction", "examples", "note", "rule"]);
});

test("every structured rule of the atlas is checked and meets one contract: hand-written (text is its projection) or derived (cut out of its text)", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const handWritten: string[] = [];
  for (const p of data.points)
    p.rules.forEach((r, i) => {
      if (!r.sections) return assert.equal(r.lead, undefined, `${p.id} r${i}`);
      assert.equal(checkSections(r.lead, r.sections), null, `${p.id} r${i}`);
      const projected = r.text === projectRuleText(r.lead, r.sections);
      const derived = sameJson({ lead: r.lead, sections: r.sections }, structureRuleText(r.text));
      assert.ok(projected || derived, `${p.id} r${i}: neither the projection nor the derived structure`);
      assert.equal(ruleContract(r, projected && !derived, projectRuleText, sameJson), null, `${p.id} r${i}`);
      if (!derived) handWritten.push(`${p.id} r${i}`);
    });
  // interrogation r1 moved to tiered format in Batch 6; its frozen hand-written structure is still checked above
  assert.deepEqual(handWritten, []);
});

test("checkSections: a star hidden in a mark is refused", () => {
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: ["{v:*Peux-je}"] }] }]) ?? "", /inside a mark/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "rule", text: "不说 {v:*Peux-je}" }] }]) ?? "", /inside a mark/);
  assert.equal(checkSections(undefined, [{ blocks: [{ kind: "rule", text: "不说 *{v:Peux-je}" }] }]), null);
});
