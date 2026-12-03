import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { stripGrammarMarks, type GrammarData, type GrammarRuleSection } from "../../src/lib/grammar.ts";
import { ruleBodyParts } from "../../src/pages/grammar/RichGrammar.tsx";
import { frenchWords, inlineForms, type RuleFingerprint } from "./baseline.ts";
import { checkSections, projectBlock, projectRuleText, resolveStructuredRule, sectionTexts } from "./sections.ts";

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
  // a French sentence that ends with its own mark gets no « 。 » after it; a closing bracket still does
  assert.equal(projectBlock({ kind: "examples", items: ["Et {k:si} on {v:allait} au cinéma ?"] }), "Et {k:si} on {v:allait} au cinéma ?");
  assert.equal(projectBlock({ kind: "examples", items: ["Je vais {c:lui} parler", "Tu peux {c:les} aider ?"] }), "Je vais {c:lui} parler、Tu peux {c:les} aider ?");
  assert.equal(projectBlock({ kind: "examples", label: "例", items: ["Je {v:voulais} vous demander…"] }), "例：Je {v:voulais} vous demander…");
  // after a specimen ending with its own « ! » or « ? », a space and no « 、 »
  assert.equal(projectBlock({ kind: "examples", items: ["Sois sage !", "Soyez prudents !"] }), "Sois sage ! Soyez prudents !");
  assert.equal(projectBlock({ kind: "examples", items: ["Tu viens ?", "{v:Viens} !", "Allons-y"] }), "Tu viens ? {v:Viens} ! Allons-y。");
  assert.equal(projectBlock({ kind: "examples", items: [{ fr: "Sois sage !", note: "对一人" }, "Soyez sages"] }), "Sois sage !（对一人）、Soyez sages。");
  assert.equal(projectBlock({ kind: "examples", items: [{ fr: "J'ai trop mangé", note: "→ 现在肚子疼" }] }), "J'ai trop mangé（→ 现在肚子疼）。");
  assert.equal(projectBlock({ kind: "correction", wrong: "cours-je", right: "Est-ce que je cours ?" }), "*cours-je → Est-ce que je cours ?");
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
  // a French question ends a step by itself (no « ?。 »), a space before the next number or a following wrong form
  const q = projectRuleText(undefined, [
    { title: "甲", blocks: [{ kind: "examples", items: ["Tu peux {c:les} aider ?"] }, { kind: "correction", wrong: "Je lui vais parler", right: "Je vais {c:lui} parler" }] },
    { title: "乙", blocks: [{ kind: "examples", items: ["Et {k:si} on {v:allait} au cinéma ?"] }] },
    s("丙", "三"),
  ]);
  assert.equal(q, "① 甲：Tu peux {c:les} aider ? *Je lui vais parler → Je vais {c:lui} parler。② 乙：Et {k:si} on {v:allait} au cinéma ? ③ 丙：三。");
  assert.deepEqual(inlineForms(q).wrong, ["Je lui vais parler"]);
  const parts = ruleBodyParts(q);
  assert.equal(parts.length, 1);
  assert.equal(parts[0].kind === "steps" ? parts[0].steps.length : 0, 3);
});

test("checkSections: string leaves, marks, kinds, no hand-written « * », IPA without brackets", () => {
  const ok: GrammarRuleSection[] = [
    { title: "补音 {k:-t-}", blocks: [{ kind: "rule", text: "加 -t-" }] },
    { title: "主语 je", blocks: [{ kind: "rule", text: "Puis-je" }] },
  ];
  assert.equal(checkSections("导语", ok), null);
  assert.match(checkSections("", ok) ?? "", /lead/);
  assert.match(checkSections(undefined, []) ?? "", /non-empty list/);
  assert.match(checkSections(undefined, [{ title: "  ", blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /title/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "rule", text: "{v:未闭合" }] }]) ?? "", /bad mark/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "x", ipa: "x" }, "{q:bad}"] }] }]) ?? "", /bad mark/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "correction", wrong: "*Peux-je", right: "Puis-je" }] }]) ?? "", /leading « \* »/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "correction", wrong: ["cours-je", "*mens-je"], right: "x" }] }]) ?? "", /leading/);
  // a star hidden behind a mark is still a hand-written star
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "correction", wrong: "{v:*Peux-je}", right: "Puis-je" }] }]) ?? "", /leading « \* »/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "prend-elle", ipa: "[pʁɑ̃.tɛl]" }] }] }]) ?? "", /without \[ \]/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "prend-elle", ipa: "pʁɑ̃.{v:tɛl}" }] }] }]) ?? "", /ipa never holds/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "examples", items: [{ fr: "prend-elle", ipa: "pʁɑ̃}" }] }] }]) ?? "", /ipa never holds/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "contrast", items: [{ fr: "a", note: "b" }] }] }]) ?? "", /two items/);
  assert.match(
    checkSections(undefined, [{ numbered: false, blocks: [{ kind: "contrast", items: [{ fr: "a", tag: "甲", note: "b" }, { fr: "c", note: "d" }] }] }]) ?? "",
    /a tag to every contrast item or to none/,
  );
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "note", tone: "loud", text: "x" }] } as unknown as GrammarRuleSection]) ?? "", /tone/);
  assert.match(checkSections(undefined, [{ blocks: [{ kind: "rule", text: "x", extra: 1 }] } as unknown as GrammarRuleSection]) ?? "", /unknown field extra/);
  assert.match(checkSections(undefined, [{ subtitle: "副标", blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /needs a title/);
  // a colon inside a title would cut the sub-head of the text layout there
  assert.match(checkSections(undefined, [{ title: "例外：使役", numbered: false, blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /no « ： » inside/);
  assert.equal(checkSections(undefined, [{ title: "甲：", numbered: false, blocks: [{ kind: "rule", text: "x" }] }]), null);
  // a title is a head, not a question, an exclamation or an ASCII lead-in
  for (const title of ["为什么？", "注意！", "Pourquoi ?", "Attention !", "甲:"])
    assert.match(checkSections(undefined, [{ title, numbered: false, blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /title never ends/, title);
  // a group names a numbered list: an unnumbered section never has one
  assert.match(checkSections(undefined, [{ group: "甲", numbered: false, blocks: [{ kind: "rule", text: "x" }] }]) ?? "", /unnumbered section has no group/);
  const nine = Array.from({ length: 9 }, () => ({ blocks: [{ kind: "rule" as const, text: "x" }] }));
  assert.match(checkSections(undefined, nine) ?? "", /more than 8/);
});

test("checkSections: a numbered list has two sections at least and never goes on after an unnumbered section", () => {
  const n = (group?: string): GrammarRuleSection => ({ ...(group ? { group } : {}), blocks: [{ kind: "rule", text: "x" }] });
  const plain: GrammarRuleSection = { numbered: false, blocks: [{ kind: "rule", text: "x" }] };
  // one numbered section alone: the text layout would show a paragraph, the page a list of one
  assert.match(checkSections(undefined, [n()]) ?? "", /section 1: a numbered list needs two sections/);
  assert.match(checkSections(undefined, [n(), plain]) ?? "", /section 1: a numbered list needs two/);
  assert.match(checkSections(undefined, [n("甲"), n("乙"), n("乙")]) ?? "", /section 1: a numbered list needs two/);
  assert.match(checkSections(undefined, [n("甲"), n("甲"), n("乙")]) ?? "", /section 3: a numbered list needs two/);
  // ① ② · unnumbered · ③ would read « ③ » after a line break in the text: start a new group instead
  assert.match(checkSections(undefined, [n(), n(), plain, n(), n()]) ?? "", /section 4: numbered again after an unnumbered section/);
  assert.equal(checkSections(undefined, [n("甲"), n("甲"), plain, n("乙"), n("乙")]), null);
  // unnumbered only, unnumbered before a list, a list then a closing line, two groups: all fine
  assert.equal(checkSections(undefined, [plain, plain]), null);
  assert.equal(checkSections(undefined, [plain, n(), n()]), null);
  assert.equal(checkSections(undefined, [n(), n(), plain]), null);
  assert.equal(checkSections(undefined, [n("甲"), n("甲"), n("乙"), n("乙")]), null);
});

test("resolveStructuredRule: a rule written as lead + sections gets its text, right after h; text and sections never both", () => {
  const sections: GrammarRuleSection[] = [
    { title: "甲", blocks: [{ kind: "rule", text: "一" }] },
    { title: "乙", blocks: [{ kind: "rule", text: "二" }] },
  ];
  // as new-points.json writes it: no text at all
  const ok = resolveStructuredRule({ h: "标题", lead: "两点", sections, formula: ["f"], ex: [["Fr.", "中。"]] });
  assert.ok("rule" in ok);
  assert.deepEqual(Object.keys(ok.rule), ["h", "text", "lead", "sections", "formula", "ex"]);
  assert.equal(ok.rule.text, "两点：① 甲：一。② 乙：二。");
  assert.equal(ok.rule.text, projectRuleText("两点", sections));
  // without a lead
  const noLead = resolveStructuredRule({ h: "标题", sections, ex: [] });
  assert.ok("rule" in noLead && noLead.rule.lead === undefined && !("lead" in noLead.rule));
  // a hand-written rule is returned as it is
  const plain = { h: "标题", text: "讲解", ex: [] };
  assert.deepEqual(resolveStructuredRule(plain), { rule: plain });
  assert.match((resolveStructuredRule({ h: "x", text: "两点：① 甲：一。② 乙：二。", lead: "两点", sections, ex: [] }) as { error: string }).error, /either text or lead \+ sections/);
  assert.match((resolveStructuredRule({ h: "x", lead: "两点", ex: [] }) as { error: string }).error, /lead needs sections/);
  assert.match((resolveStructuredRule({ h: "x", sections: [{ title: "甲", blocks: [{ kind: "rule", text: "一" }] }], ex: [] }) as { error: string }).error, /two sections/);
  assert.match((resolveStructuredRule([]) as { error: string }).error, /object/);
  // a falsy sections (as build-grammar passes it on, text taken off) gets the exact reason
  for (const bad of [null, "", 0, false]) assert.match((resolveStructuredRule({ h: "x", sections: bad, ex: [] }) as { error: string }).error, /sections must be a non-empty list/);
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
  const b1 = read("data/grammar/enrich/b1.json").points.interrogation.rulesPatch.find((x: { index: number }) => x.index === 1);
  assert.equal(b1.text, undefined, "the patch has no hand-written text next to its sections");
  assert.equal(b1.sections.length, 4);
  const data: GrammarData = read("public/atlas/grammar.json");
  const rule = data.points.find((p) => p.id === "interrogation")!.rules[1];
  assert.deepEqual(rule.sections, b1.sections);
  assert.equal(rule.lead, b1.lead);
  assert.equal(rule.text, projectRuleText(rule.lead, rule.sections!));
  const plain = stripGrammarMarks(rule.text);
  const words = new Set([...plain.matchAll(WORD)].map((m) => m[0]));
  assert.deepEqual(BASELINE.words.filter((w) => !words.has(w)), [], "French forms missing from the text");
  assert.deepEqual(BASELINE.ipa.filter((x) => !plain.includes(x)), [], "IPA missing from the text");
  const textForms = inlineForms(rule.text);
  assert.deepEqual(BASELINE.wrong.filter((w) => !textForms.wrong.includes(w)), [], "wrong forms missing from the text");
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

test("every structured rule of the atlas is checked and its text is its projection", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  for (const p of data.points)
    p.rules.forEach((r, i) => {
      if (!r.sections) return assert.equal(r.lead, undefined, `${p.id} r${i}`);
      assert.equal(checkSections(r.lead, r.sections), null, `${p.id} r${i}`);
      assert.equal(r.text, projectRuleText(r.lead, r.sections), `${p.id} r${i}`);
    });
});

/* ---------- the origin baseline: no structured rule loses a form, an IPA or a wrong form ---------- */

interface Baseline {
  ref: string;
  points: number;
  rules: Record<string, RuleFingerprint>;
}
const baseline: Baseline = read("scripts/grammar/origin-rule-baseline.json");

test("origin baseline: every rule of the published atlas before structuring (66 points, 263 rules)", () => {
  assert.match(baseline.ref, /^[0-9a-f]{40}$/);
  assert.equal(baseline.points, 66);
  assert.equal(Object.keys(baseline.rules).length, 263);
  const data: GrammarData = read("public/atlas/grammar.json");
  // rules are never removed or reordered: every baseline key is still a rule of the atlas
  const ids = new Map(data.points.map((p) => [p.id, p.rules.length]));
  for (const key of Object.keys(baseline.rules)) {
    const [id, r] = key.split(":r");
    assert.ok(Number(r) < (ids.get(id) ?? 0), `${key} is gone`);
  }
  // the fingerprint finds what the page finds: art-gender r0 keeps its IPA and its lone « * » is no wrong form
  assert.deepEqual(baseline.rules["art-gender:r0"].ipa, ["[z]", "[lezotɛl]", "[le aʁiko]", "[ɑ̃ o]"]);
  assert.deepEqual(baseline.rules["art-gender:r0"].wrong, []);
  assert.deepEqual(baseline.rules["comparatif:r1"].wrong, ["aussi de", "Il travaille aussi que moi"]);
  assert.deepEqual(baseline.rules["registre-inversion:r1"].ipa, ["[t]"]);
  // an IPA is no French form; a free-standing affix is one (« -t- », « -eux », « -al »)
  assert.ok(!baseline.rules["art-gender:r0"].words.some((w) => ["z", "lezotɛl", "aʁiko", "ɑ", "o"].includes(w)));
  assert.ok(baseline.rules["registre-inversion:r1"].words.includes("-t-"));
  assert.ok(["-eux", "-al", "-aux"].every((w) => baseline.rules["adj-agree:r1"].words.includes(w)));
});

test("frenchWords: NFC, no IPA, combining accents kept, free-standing affixes", () => {
  // « é » written as e + U+0301 is the same form as « é »
  assert.deepEqual(frenchWords("parle\u0301 et parlé"), ["parlé", "et"]);
  assert.deepEqual(frenchWords("en haut [ɑ̃ o] 读 [ɡʁɑ̃d]"), ["en", "haut"]);
  // « -t- » is a form of its own: a « t » elsewhere does not stand for it
  assert.deepEqual(frenchWords("插入 {k:-t-}，-d 读 [t]"), ["t", "d", "-t-", "-d"]);
  assert.deepEqual(frenchWords("-eux → -euse；a-t-il"), ["eux", "euse", "a-t-il", "-eux", "-euse"]);
});

/**
 * The strings of a structured rule that the page draws with MixedGrammarText, so with layer 0 ([IPA], *wrong):
 * lead, group / title / subtitle, rule text, example label / zh / note, correction note, contrast label / tag / note,
 * note label / text. The French fields (fr, alt, right, wrong) go through RichGrammarText, which draws no layer 0:
 * a « [t] » or « *form » there is shown as it is and counts for nothing.
 */
function mixedSlots(lead: string | undefined, sections: readonly GrammarRuleSection[]): string[] {
  const out: string[] = lead ? [lead] : [];
  const add = (...xs: (string | undefined)[]) => out.push(...xs.filter((x): x is string => x !== undefined));
  for (const s of sections) {
    add(s.group, s.title, s.subtitle);
    for (const b of s.blocks) {
      switch (b.kind) {
        case "rule":
          add(b.text);
          break;
        case "examples":
          add(b.label);
          for (const x of b.items) if (typeof x === "object") add(x.zh, x.note);
          break;
        case "correction":
          add(b.note);
          break;
        case "contrast":
          add(b.label);
          for (const x of b.items) add(x.tag, x.note);
          break;
        case "note":
          add(b.label, b.text);
          break;
      }
    }
  }
  return out;
}

/** The wrong forms a structured rule shows: its corrections, and a « *form » written in a Chinese slot. */
function sectionWrongs(sections: readonly GrammarRuleSection[], slots: string[]): Set<string> {
  const out = new Set<string>();
  for (const s of sections)
    for (const b of s.blocks) if (b.kind === "correction") for (const w of Array.isArray(b.wrong) ? b.wrong : [b.wrong]) out.add(stripGrammarMarks(w));
  for (const t of slots) for (const w of inlineForms(t).wrong) out.add(w);
  return out;
}

test("mixedSlots: only the strings drawn with layer 0 count for [IPA] and *wrong forms", () => {
  const sections: GrammarRuleSection[] = [
    {
      title: "甲",
      blocks: [
        { kind: "examples", items: [{ fr: "va-t-il [t]", alt: "*faux", zh: "读 [t]" }] },
        { kind: "correction", wrong: "Peux-je", right: "*Puis-je", note: "不说 *Peux-tu" },
      ],
    },
  ];
  const slots = mixedSlots("导语 [ɛ]", sections);
  assert.deepEqual(slots, ["导语 [ɛ]", "甲", "读 [t]", "不说 *Peux-tu"]);
  assert.deepEqual([...sectionWrongs(sections, slots)].sort(), ["Peux-je", "Peux-tu"]);
});

test("every structured rule keeps every French form, [IPA] and *wrong form of its origin text, in its text and in its sections", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  let checked = 0;
  for (const p of data.points)
    p.rules.forEach((r, i) => {
      if (!r.sections) return;
      const key = `${p.id}:r${i}`;
      const base = baseline.rules[key];
      // a rule appended after the baseline has no origin text to lose
      if (!base) return;
      checked++;
      // the projected text, read as the page reads a Chinese text (exact forms, no substring of a longer one)
      const words = new Set(frenchWords(r.text));
      const textForms = inlineForms(r.text);
      assert.deepEqual(base.words.filter((w) => !words.has(w)), [], `${key}: French forms missing from the text`);
      assert.deepEqual(base.ipa.filter((x) => !textForms.ipa.includes(x)), [], `${key}: IPA missing from the text`);
      assert.deepEqual(base.wrong.filter((w) => !textForms.wrong.includes(w)), [], `${key}: wrong forms missing from the text`);
      // the sections themselves (what the page shows), not only their projection
      const leaves = sectionTexts(r.lead, r.sections);
      const leafWords = new Set(leaves.flatMap(frenchWords));
      assert.deepEqual(base.words.filter((w) => !leafWords.has(w)), [], `${key}: French forms missing from the sections`);
      const slots = mixedSlots(r.lead, r.sections);
      const ipas = new Set([
        ...r.sections.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "examples" ? b.items.flatMap((x) => (typeof x === "object" && x.ipa ? [`[${x.ipa}]`] : [])) : []))),
        ...slots.flatMap((t) => inlineForms(t).ipa),
      ]);
      assert.deepEqual(base.ipa.filter((x) => !ipas.has(x)), [], `${key}: IPA missing from the sections`);
      const wrongs = sectionWrongs(r.sections, slots);
      assert.deepEqual(base.wrong.filter((w) => !wrongs.has(w)), [], `${key}: wrong forms missing from the sections`);
    });
  assert.ok(checked >= 112, `${checked} structured rules checked`);
});

/* ---------- stage 2: twelve rules across levels, categories and data files ---------- */

const STAGE2 = [
  ["art-gender", 0, "enrich/a1-a2"],
  ["adj-agree", 1, "enrich/a1-a2"],
  ["passe-compose", 1, "enrich/a1-a2"],
  ["pronoms-objet", 2, "enrich/a1-a2"],
  ["toniques", 3, "enrich/a1-a2"],
  ["comparatif", 1, "enrich/a1-a2"],
  ["mots-confondus", 4, "enrich/a1-a2"],
  ["double-pronoms", 1, "enrich/b1"],
  ["pc-imparfait", 4, "enrich/b1"],
  ["subj-indicatif", 0, "enrich/b2"],
  ["accord-pp", 1, "enrich/b2"],
  ["registre-inversion", 1, "new-points"],
] as const;

test("stage 2: twelve structured rules from all four data files, all levels and categories; the source has no text", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const origin = new Map(Object.entries(baseline.rules));
  const levels = new Set<string>();
  const categories = new Set<string>();
  for (const [id, n, file] of STAGE2) {
    const point = data.points.find((p) => p.id === id)!;
    const rule = point.rules[n];
    levels.add(point.level);
    categories.add(point.category!);
    const src =
      file === "new-points"
        ? read("data/grammar/new-points.json").points.find((p: { id: string }) => p.id === id).rules[n]
        : read(`data/grammar/${file}.json`).points[id].rulesPatch.find((x: { index: number }) => x.index === n);
    assert.equal(src.text, undefined, `${id} r${n}: no hand-written text next to the sections`);
    assert.deepEqual(rule.sections, src.sections, `${id} r${n}`);
    assert.equal(rule.lead, src.lead);
    assert.equal(rule.text, projectRuleText(rule.lead, rule.sections!));
    assert.deepEqual(Object.keys(rule).slice(0, 4), ["h", "text", "lead", "sections"], `${id} r${n}: text right after h`);
    assert.ok(origin.has(`${id}:r${n}`));
  }
  assert.deepEqual([...levels].sort(), ["A1", "A2", "B1", "B2"]);
  assert.deepEqual([...categories].sort(), ["clause", "determiner", "preposition", "pronoun", "syntax", "tense"]);
  // the twelve points keep the number of rules they had (drill tags point at them)
  for (const [id] of STAGE2)
    assert.equal(data.points.find((p) => p.id === id)!.rules.length, Object.keys(baseline.rules).filter((k) => k.startsWith(`${id}:r`)).length, id);
});

test("stage 2: only real errors are corrections; usages that are all right are contrasts", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const rule = (id: string, n: number) => data.points.find((p) => p.id === id)!.rules[n];
  const blocks = (id: string, n: number) => rule(id, n).sections!.flatMap((s) => s.blocks);
  const wrongs = (id: string, n: number) => blocks(id, n).flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : []));
  const contrasts = (id: string, n: number) => blocks(id, n).filter((b) => b.kind === "contrast").length;
  // art-gender r0: the « * » of the dictionary is a note, never a wrong form; each homonym pair is one chip
  assert.deepEqual(wrongs("art-gender", 0), []);
  assert.ok(blocks("art-gender", 0).some((b) => b.kind === "note" && b.text.includes("常标 * 或 ʼ")));
  assert.ok(blocks("art-gender", 0).some((b) => b.kind === "examples" && b.layout === "chips" && b.items.some((x) => typeof x === "object" && /livre/.test(x.fr))));
  assert.ok(blocks("art-gender", 0).some((b) => b.kind === "examples" && b.items.some((x) => typeof x === "object" && x.ipa === "le aʁiko")));
  assert.deepEqual(wrongs("pronoms-objet", 2), ["Je lui vais parler"]);
  assert.deepEqual(wrongs("toniques", 3), ["Je lui pense"]);
  assert.deepEqual(wrongs("comparatif", 1), ["aussi de", "Il travaille aussi que moi"]);
  assert.deepEqual(wrongs("mots-confondus", 4), ["elle conduit rapide", "très beaucoup", "beaucoup intéressant"]);
  // être / avoir, the two imperatives, plus de / plus que, bon / bien, indicative / subjunctive: both sides right
  for (const [id, n] of [
    ["passe-compose", 1],
    ["pronoms-objet", 2],
    ["comparatif", 1],
    ["mots-confondus", 4],
    ["toniques", 3],
    ["double-pronoms", 1],
    ["accord-pp", 1],
  ] as const)
    assert.ok(contrasts(id, n) >= 1, `${id} r${n}`);
  assert.equal(contrasts("subj-indicatif", 0), 3);
  for (const [id, n] of STAGE2) assert.equal(wrongs(id, n).some((w) => w.startsWith("*")), false);
});

test("stage 2: pc-imparfait r4 has two groups, each counted from ①; the text reads as two lists", () => {
  const rule = (read("public/atlas/grammar.json") as GrammarData).points.find((p) => p.id === "pc-imparfait")!.rules[4];
  assert.deepEqual(
    rule.sections!.map((s) => s.group),
    ["未完成过去时", "未完成过去时", "未完成过去时", "复合过去时", "复合过去时"],
  );
  assert.match(rule.text, /^两个时态还有几种常考的特殊用法。未完成过去时：① 提建议：.*② 差一点就……：.*③ 礼貌：.*复合过去时：① 结果影响到现在：.*② 已完成的条件：/s);
  const parts = ruleBodyParts(rule.text);
  assert.deepEqual(
    parts.map((b) => (b.kind === "steps" ? `steps:${b.steps.length}` : b.kind)),
    ["lead", "steps:3", "lead", "steps:2"],
  );
  assert.deepEqual(parts[2], { kind: "lead", text: "复合过去时：" });
});

test("stage 2: subj-indicatif r0 is unnumbered sections, one paragraph each in the text", () => {
  const rule = (read("public/atlas/grammar.json") as GrammarData).points.find((p) => p.id === "subj-indicatif")!.rules[0];
  assert.ok(rule.sections!.every((s) => s.numbered === false));
  assert.doesNotMatch(rule.text, /[①②③]/);
  const parts = ruleBodyParts(rule.text);
  assert.deepEqual(parts.map((b) => b.kind), ["para", "para", "para"]);
  assert.match(parts[0].kind === "para" ? parts[0].text : "", /^主句表示确定、看法、陈述或预期时，que 从句用直陈式：看法：penser que/);
  assert.match(parts[2].kind === "para" ? parts[2].text : "", /^几个最容易错的边界：/);
});

test("stage 2: registre-inversion r1 is written in new-points.json as lead + sections only; build gives its text", () => {
  const src = read("data/grammar/new-points.json").points.find((p: { id: string }) => p.id === "registre-inversion").rules[1];
  assert.deepEqual(Object.keys(src), ["h", "lead", "sections", "formula", "ex"]);
  const built = resolveStructuredRule(src);
  assert.ok("rule" in built);
  const rule = (read("public/atlas/grammar.json") as GrammarData).points.find((p) => p.id === "registre-inversion")!.rules[1];
  assert.deepEqual(rule, built.rule);
  assert.ok(rule.text.includes("[t]"));
  assert.deepEqual(
    ruleBodyParts(rule.text).map((b) => (b.kind === "steps" ? `steps:${b.steps.length}` : b.kind)),
    ["lead", "steps:3", "para"],
  );
});

/* ---------- stage 2: the teaching pairs stay on their side ---------- */

/** The contrast items of a rule as « tag → fr → note » (marks taken off), section by section. */
function contrastRows(id: string, n: number) {
  const rule = (read("public/atlas/grammar.json") as GrammarData).points.find((p) => p.id === id)!.rules[n];
  return rule.sections!.flatMap((s) =>
    s.blocks.flatMap((b) => (b.kind === "contrast" ? [b.items.map((x) => ({ tag: x.tag, fr: stripGrammarMarks(x.fr), note: stripGrammarMarks(x.note) }))] : [])),
  );
}
/** The contrast holding an item whose French matches re, its items keyed by tag (or by French when untagged). */
function contrastWith(id: string, n: number, re: RegExp) {
  const items = contrastRows(id, n).find((c) => c.some((x) => re.test(x.fr)));
  assert.ok(items, `${id} r${n}: no contrast with ${re}`);
  return items;
}

test("stage 2: each side of a pair keeps its own meaning (a swap of the two notes fails here)", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const rule = (id: string, n: number) => data.points.find((p) => p.id === id)!.rules[n];

  // art-gender r0: every homonym chip pairs « un X / une-la X » with « masculine meaning / feminine meaning »
  const homonyms = rule("art-gender", 0)
    .sections!.flatMap((s) => s.blocks)
    .find((b) => b.kind === "examples" && b.items.some((x) => typeof x === "object" && /livre/.test(x.fr)));
  assert.ok(homonyms && homonyms.kind === "examples");
  const pairs = Object.fromEntries(
    homonyms.items.flatMap((x) => {
      if (typeof x === "string") return [];
      const fr = stripGrammarMarks(x.fr).split(" / ");
      const zh = x.note!.split(" / ");
      assert.equal(fr.length, 2, x.fr);
      assert.equal(zh.length, 2, x.note);
      assert.match(fr[0], /^un /, x.fr);
      assert.match(fr[1], /^(une|la) /, x.fr);
      return fr.map((f, i) => [f, zh[i]]);
    }),
  );
  assert.deepEqual(pairs, {
    "un livre": "书",
    "une livre": "磅",
    "un tour": "一圈",
    "une tour": "塔",
    "un poste": "职位",
    "la poste": "邮局",
    "un mode": "方式",
    "la mode": "时尚",
    "un critique": "评论家",
    "une critique": "批评",
    "un mémoire": "学位论文",
    "la mémoire": "记忆",
  });
  // indefinite vs definite, plural included
  const [indef, def] = contrastWith("art-gender", 0, /un \/ une/);
  assert.deepEqual([indef.tag, indef.fr], ["不定冠词", "un / une / des"]);
  assert.deepEqual([def.tag, def.fr], ["定冠词", "le / la / les"]);
  assert.match(indef.note, /第一次提到/);
  assert.match(def.note, /双方都知道|泛指/);

  // passe-compose r1: convenir à → avoir (suit), convenir de → être (agree on)
  const [à, de] = contrastWith("passe-compose", 1, /convenu/);
  assert.equal(à.tag, "convenir à qqn");
  assert.match(à.fr, /m'a convenu/);
  assert.match(à.note, /合适/);
  assert.match(à.note, /avoir/);
  assert.doesNotMatch(à.note, /être/);
  assert.equal(de.tag, "convenir de qqch");
  assert.match(de.fr, /sommes convenus/);
  assert.match(de.note, /商定/);
  assert.match(de.note, /用 être/);
  // sortir / passer: être without a direct object (agreement), avoir with one (no agreement)
  const moves = contrastWith("passe-compose", 1, /est sortie/);
  assert.deepEqual(
    moves.map((x) => [x.tag, x.fr]),
    [
      ["être", "Elle est sortie"],
      ["avoir", "Elle a sorti son vélo"],
      ["être", "Nous sommes passés chez lui"],
      ["avoir", "Nous avons passé un examen"],
    ],
  );
  for (const x of moves) assert.match(x.note, x.tag === "être" ? /^不带直宾/ : /^带直宾/, x.fr);
  assert.match(moves[0].note, /分词配合/);
  assert.match(moves[1].note, /分词不配合/);

  // pronoms-objet r2: affirmative imperative after the verb, negative before it
  const [yes, no] = contrastWith("pronoms-objet", 2, /Aide-moi/);
  assert.deepEqual([yes.tag, yes.fr], ["肯定命令式", "Aide-moi !"]);
  assert.match(yes.note, /后置/);
  assert.deepEqual([no.tag, no.fr], ["否定命令式", "Ne me regarde pas !"]);
  assert.match(no.note, /动词前/);
  // the semi-auxiliary: the pronoun before the infinitive, never before vais
  const fix = rule("pronoms-objet", 2)
    .sections!.flatMap((s) => s.blocks)
    .find((b) => b.kind === "correction");
  assert.ok(fix && fix.kind === "correction");
  assert.deepEqual([fix.wrong, stripGrammarMarks(fix.right)], ["Je lui vais parler", "Je vais lui parler"]);
  // faire / laisser and the senses: the pronoun before the conjugated verb, the agent of the infinitive
  const causative = rule("pronoms-objet", 2).sections!.find((s) => s.title === "使役与感官动词（例外）")!;
  const causEx = causative.blocks.find((b) => b.kind === "examples");
  assert.ok(causEx && causEx.kind === "examples");
  const entends = causEx.items.find((x) => typeof x === "object" && /entends/.test(x.fr));
  assert.ok(entends && typeof entends === "object");
  assert.match(entends.note!, /les 是「唱歌」的施事/);
  assert.match(entends.note!, /entends 前/);
  assert.ok(causative.blocks.some((b) => b.kind === "rule" && /entendre/.test(b.text) && /voir/.test(b.text) && /感官动词前/.test(b.text)));

  // double-pronoms r1: me → moi at the end, moi → m' before en
  const [end, beforeEn] = contrastWith("double-pronoms", 1, /Donne-le-moi/);
  assert.deepEqual([end.tag, end.fr, end.note], ["在末尾", "Donne-le-moi !", "me → moi"]);
  assert.deepEqual([beforeEn.tag, beforeEn.fr, beforeEn.note], ["en 前", "Donne-m'en !", "moi → m'"]);

  // adj-agree r1: marron stays, rose agrees
  const [stays, agrees] = contrastWith("adj-agree", 1, /marron/);
  assert.deepEqual([stays.tag, stays.fr], ["不变", "des chaussures marron"]);
  assert.deepEqual([agrees.tag, agrees.fr], ["配合", "des robes roses"]);

  // accord-pp r1: object after → no agreement, before → agreement; literal vs figurative coûter
  const [after, before] = contrastWith("accord-pp", 1, /J'ai écrit des lettres/);
  assert.deepEqual([after.tag, after.note], ["直宾在后", "不变"]);
  assert.equal(before.tag, "直宾在前");
  assert.match(before.fr, /écrites$/);
  assert.match(before.note, /配合$/);
  const [literal, figurative] = contrastWith("accord-pp", 1, /coûté$/);
  assert.deepEqual([literal.tag, literal.fr], ["本义", "les cent euros que ce livre a coûté"]);
  assert.match(literal.note, /不配合/);
  assert.deepEqual([figurative.tag, figurative.fr], ["转义", "les efforts que cela m'a coûtés"]);
  assert.match(figurative.note, /要配合/);

  // toniques r3: parler à → lui before the verb; penser à → à + stressed pronoun after it
  const [lui, elle] = contrastWith("toniques", 3, /Je lui parle/);
  assert.equal(lui.tag, "parler à 等");
  assert.match(lui.note, /lui \/ leur，放动词前/);
  assert.equal(elle.tag, "penser à");
  assert.equal(elle.fr, "Je pense à elle");
  assert.match(elle.note, /重读代词，放动词后/);

  // comparatif r1: plus de + number vs plus que
  const [plusDe, plusQue] = contrastWith("comparatif", 1, /plus de cent/);
  assert.equal(plusDe.tag, "plus de + 数字");
  assert.match(plusDe.note, /数量超过/);
  assert.equal(plusQue.tag, "plus que");
  assert.match(plusQue.note, /比较/);

  // mots-confondus r4: adjective agrees, adverb does not; bon for taste, bien for judgement
  const [adj, adv] = contrastWith("mots-confondus", 4, /rapide/);
  assert.deepEqual([adj.tag, adv.tag], ["形容词", "副词"]);
  assert.match(adj.note, /要配合/);
  assert.match(adv.note, /不变/);
  const [bon, bien] = contrastWith("mots-confondus", 4, /gâteau/);
  assert.deepEqual([bon.tag, bien.tag], ["c'est bon", "c'est bien"]);
  assert.match(bon.note, /味道/);
  assert.match(bien.note, /评价/);

  // subj-indicatif r0: the side that takes the indicative comes first, the subjunctive second
  for (const [a, b] of contrastRows("subj-indicatif", 0)) {
    assert.match(a.note, /直陈式/, a.fr);
    assert.match(b.note, /虚拟式/, b.fr);
  }
});

test("stage 2: pc-imparfait r4 keeps each use under its own tense, three then two", () => {
  const rule = (read("public/atlas/grammar.json") as GrammarData).points.find((p) => p.id === "pc-imparfait")!.rules[4];
  const byGroup = new Map<string, string[]>();
  for (const s of rule.sections!) byGroup.set(s.group!, [...(byGroup.get(s.group!) ?? []), s.title!]);
  assert.deepEqual(Object.fromEntries(byGroup), {
    未完成过去时: ["提建议", "差一点就……", "礼貌"],
    复合过去时: ["结果影响到现在", "已完成的条件"],
  });
  // the verb of each example is in the tense of its group
  const verbs = rule.sections!.map((s) => {
    const ex = s.blocks.find((b) => b.kind === "examples");
    assert.ok(ex && ex.kind === "examples" && ex.layout === "lines", s.title);
    const x = ex.items[0];
    return [...(typeof x === "string" ? x : x.fr).matchAll(/\{v:([^}]+)\}/g)].map((m) => m[1]).join(" ");
  });
  assert.deepEqual(verbs, ["allait", "ratais", "voulais", "ai mangé", "as fini"]);
  // no « ?。 » in the text: a question keeps its own end mark
  assert.doesNotMatch(rule.text, /[?!]。/);
});

test("stage 2: no projected text doubles an end mark; a contrast label holds no colon of its own", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  for (const [id, n] of STAGE2) {
    const rule = data.points.find((p) => p.id === id)!.rules[n];
    const text = stripGrammarMarks(rule.text);
    assert.doesNotMatch(text, /[?!？！]\s*。/, `${id} r${n}`);
    // a label is followed by the lead-in « ： »: one inside it would read « 甲：乙：… »
    for (const s of rule.sections!)
      for (const b of s.blocks) if ((b.kind === "contrast" || b.kind === "examples") && b.label) assert.doesNotMatch(b.label, /[：:]/, `${id} r${n}: ${b.label}`);
  }
  assert.ok(
    stripGrammarMarks(data.points.find((p) => p.id === "accord-pp")!.rules[1].text).includes("coûter、valoir、peser、durer、courir、vivre 的本义与转义：les cent euros"),
  );
});

/* ---------- stage 3, batch A1: thirty long A1 rules moved into lead + sections ---------- */

const STAGE3_A1 = [
  ["art-gender", 1], ["contraction", 0], ["contraction", 1], ["contraction", 2], ["adj-agree", 0], ["adj-agree", 2],
  ["present", 0], ["present", 1], ["present", 2], ["present", 3], ["negation", 0], ["negation", 1], ["negation", 2],
  ["negation", 3], ["place-prep", 0], ["place-prep", 1], ["place-prep", 2], ["partitif", 1], ["partitif", 3],
  ["poss-dem", 0], ["poss-dem", 1], ["poss-dem", 2], ["poss-dem", 3], ["toniques", 0], ["toniques", 1],
  ["cest-ilest", 1], ["cest-ilest", 2], ["cest-ilest", 4], ["pluriel", 2], ["pluriel", 3],
] as const;

test("stage 3 A1: thirty rules are lead + sections in a1-a2.json, no hand-written text; every *wrong form of the origin is a correction", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const patch = read("data/grammar/enrich/a1-a2.json").points;
  assert.equal(new Set(STAGE3_A1.map(([id, n]) => `${id}:r${n}`)).size, 30);
  for (const [id, n] of STAGE3_A1) {
    const src = patch[id].rulesPatch.find((x: { index: number }) => x.index === n);
    assert.equal(src.text, undefined, `${id} r${n}: no hand-written text next to the sections`);
    const rule = data.points.find((p) => p.id === id)!.rules[n];
    assert.deepEqual(rule.sections, src.sections, `${id} r${n}`);
    assert.equal(rule.lead, src.lead, `${id} r${n}`);
    assert.deepEqual(Object.keys(rule).slice(0, 4), ["h", "text", "lead", "sections"], `${id} r${n}`);
    const wrongs = rule.sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])));
    assert.deepEqual(wrongs.map(stripGrammarMarks).sort(), [...baseline.rules[`${id}:r${n}`].wrong].sort(), `${id} r${n}: corrections are the origin's wrong forms`);
    const text = stripGrammarMarks(rule.text);
    assert.doesNotMatch(text, /[?!？！]\s*。/, `${id} r${n}`);
    for (const s of rule.sections!)
      for (const b of s.blocks) {
        if ((b.kind === "contrast" || b.kind === "examples") && b.label) assert.doesNotMatch(b.label, /[：:]/, `${id} r${n}: ${b.label}`);
        if (b.kind === "note") assert.doesNotMatch(b.text, /[：:]$/, `${id} r${n}: a note never opens onto what follows it`);
      }
    for (const s of rule.sections!)
      s.blocks.forEach((b, i) => {
        const prev = s.blocks[i - 1];
        if (b.kind === "contrast" && prev?.kind === "rule") assert.doesNotMatch(prev.text, /[：:]$/, `${id} r${n}: the rule before a contrast ends with « 。 »`);
      });
  }
  // the drill tags still point at the same rules
  for (const [id] of STAGE3_A1)
    assert.equal(data.points.find((p) => p.id === id)!.rules.length, Object.keys(baseline.rules).filter((k) => k.startsWith(`${id}:r`)).length, id);
});

/* ---------- stage 3, batch A2: thirty long A1–A2 rules (tenses, pronouns, comparison, confusables, numbers) ---------- */

const STAGE3_A2 = [
  ["passe-compose", 0], ["passe-compose", 2], ["imparfait", 0], ["imparfait", 1], ["futur", 0], ["futur", 1],
  ["pronoms-objet", 0], ["pronoms-objet", 1], ["y-en", 0], ["y-en", 1], ["y-en", 2], ["comparatif", 0], ["comparatif", 2],
  ["comparatif", 3], ["pronominaux", 0], ["pronominaux", 1], ["pronominaux", 2], ["imperatif", 0], ["imperatif", 1],
  ["imperatif", 2], ["imperatif", 3], ["mots-confondus", 0], ["mots-confondus", 1], ["mots-confondus", 2],
  ["mots-confondus", 3], ["mots-confondus", 5], ["nombres-temps", 0], ["nombres-temps", 1], ["nombres-temps", 3],
  ["nombres-temps", 4],
] as const;

test("stage 3 A2: thirty rules are lead + sections in a1-a2.json, no hand-written text; every *wrong form of the origin is a correction", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const patch = read("data/grammar/enrich/a1-a2.json").points;
  assert.equal(new Set(STAGE3_A2.map(([id, n]) => `${id}:r${n}`)).size, 30);
  for (const [id, n] of STAGE3_A2) {
    const src = patch[id].rulesPatch.find((x: { index: number }) => x.index === n);
    assert.equal(src.text, undefined, `${id} r${n}: no hand-written text next to the sections`);
    const rule = data.points.find((p) => p.id === id)!.rules[n];
    assert.deepEqual(rule.sections, src.sections, `${id} r${n}`);
    assert.equal(rule.lead, src.lead, `${id} r${n}`);
    assert.deepEqual(Object.keys(rule).slice(0, 4), ["h", "text", "lead", "sections"], `${id} r${n}`);
    const wrongs = rule.sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])));
    assert.deepEqual(wrongs.map(stripGrammarMarks).sort(), [...baseline.rules[`${id}:r${n}`].wrong].sort(), `${id} r${n}: corrections are the origin's wrong forms`);
    const text = stripGrammarMarks(rule.text);
    assert.doesNotMatch(text, /[?!？！]\s*。/, `${id} r${n}`);
    for (const s of rule.sections!) {
      if (s.title) assert.doesNotMatch(s.title, /[：:]/, `${id} r${n}: ${s.title}`);
      for (const b of s.blocks) {
        if ((b.kind === "contrast" || b.kind === "examples") && b.label) assert.doesNotMatch(b.label, /[：:]/, `${id} r${n}: ${b.label}`);
        if (b.kind === "note") assert.doesNotMatch(b.text, /[：:]$/, `${id} r${n}: a note never opens onto what follows it`);
      }
      s.blocks.forEach((b, i) => {
        const prev = s.blocks[i - 1];
        if (b.kind === "contrast" && prev?.kind === "rule") assert.doesNotMatch(prev.text, /[：:]$/, `${id} r${n}: the rule before a contrast ends with « 。 »`);
      });
    }
  }
  // the drill tags still point at the same rules
  for (const [id] of STAGE3_A2)
    assert.equal(data.points.find((p) => p.id === id)!.rules.length, Object.keys(baseline.rules).filter((k) => k.startsWith(`${id}:r`)).length, id);
});

/* ---------- stage 3, batch B1: fourteen long B1 rules (moods, pronouns, passive, time, questions, adverbs) ---------- */

const STAGE3_B1 = [
  ["conditionnel", 1], ["subjonctif", 1], ["subjonctif", 2], ["relatifs", 2], ["double-pronoms", 0], ["passif", 1],
  ["temps-expr", 1], ["anteriorite", 1], ["interrogation", 0], ["interrogation", 2], ["interrogation", 3],
  ["interrogation", 4], ["adverbes", 4], ["adj-place", 2],
] as const;

test("stage 3 B1: fourteen rules are lead + sections in b1.json, no hand-written text; every *wrong form of the origin is a correction", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const patch = read("data/grammar/enrich/b1.json").points;
  assert.equal(new Set(STAGE3_B1.map(([id, n]) => `${id}:r${n}`)).size, 14);
  for (const [id, n] of STAGE3_B1) {
    const src = patch[id].rulesPatch.find((x: { index: number }) => x.index === n);
    assert.equal(src.text, undefined, `${id} r${n}: no hand-written text next to the sections`);
    const rule = data.points.find((p) => p.id === id)!.rules[n];
    assert.deepEqual(rule.sections, src.sections, `${id} r${n}`);
    assert.equal(rule.lead, src.lead, `${id} r${n}`);
    const head = src.lead === undefined ? ["h", "text", "sections"] : ["h", "text", "lead", "sections"];
    assert.deepEqual(Object.keys(rule).slice(0, head.length), head, `${id} r${n}`);
    const wrongs = rule.sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])));
    assert.deepEqual(wrongs.map(stripGrammarMarks).sort(), [...baseline.rules[`${id}:r${n}`].wrong].sort(), `${id} r${n}: corrections are the origin's wrong forms`);
    const text = stripGrammarMarks(rule.text);
    assert.doesNotMatch(text, /[?!？！]\s*。/, `${id} r${n}`);
    for (const s of rule.sections!) {
      if (s.title) assert.doesNotMatch(stripGrammarMarks(s.title), /[：:]/, `${id} r${n}: ${s.title}`);
      for (const b of s.blocks) {
        if ((b.kind === "contrast" || b.kind === "examples") && b.label) assert.doesNotMatch(stripGrammarMarks(b.label), /[：:]/, `${id} r${n}: ${b.label}`);
        if (b.kind === "note") assert.doesNotMatch(stripGrammarMarks(b.text), /[：:]$/, `${id} r${n}: a note never opens onto what follows it`);
        if (b.kind === "contrast") assert.ok(b.items.every((x) => x.tag !== undefined) || b.items.every((x) => x.tag === undefined), `${id} r${n}`);
      }
      s.blocks.forEach((b, i) => {
        const prev = s.blocks[i - 1];
        if (b.kind === "contrast" && prev?.kind === "rule") assert.doesNotMatch(stripGrammarMarks(prev.text), /[：:]$/, `${id} r${n}: the rule before a contrast ends with « 。 »`);
      });
    }
  }
  // the drill tags still point at the same rules
  for (const [id] of STAGE3_B1)
    assert.equal(data.points.find((p) => p.id === id)!.rules.length, Object.keys(baseline.rules).filter((k) => k.startsWith(`${id}:r`)).length, id);
});

/* ---------- stage 3, batch B2: twenty-five long B2 rules (moods, agreement, connectors, causative, hypothesis, register) ---------- */

const STAGE3_B2 = [
  ["discours-indirect", 1, "b2"], ["subj-indicatif", 1, "b2"], ["subj-indicatif", 3, "b2"], ["relatifs-composes", 1, "b2"],
  ["accord-pp", 2, "b2"], ["connecteurs", 2, "b2"], ["participe-present", 1, "b2"], ["nominalisation", 1, "b2"],
  ["nominalisation", 2, "b2"], ["verbes-prep", 3, "b2"], ["verbes-prep", 4, "b2"], ["passe-simple", 4, "b2"],
  ["impersonnel", 0, "b2"], ["passif-autres", 3, "b2"], ["articles-nuances", 0, "b2"], ["negation-nuances", 4, "b2"],
  ["causatif", 0, "new-points"], ["causatif", 1, "new-points"], ["causatif", 2, "new-points"], ["causatif", 3, "new-points"],
  ["hypothese-systeme", 1, "new-points"], ["hypothese-systeme", 2, "new-points"], ["hypothese-systeme", 3, "new-points"],
  ["registre-inversion", 0, "new-points"], ["registre-inversion", 3, "new-points"],
] as const;

test("stage 3 B2: twenty-five rules are lead + sections in b2.json or new-points.json, no hand-written text; every *wrong form of the origin is a correction", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const patch = read("data/grammar/enrich/b2.json").points;
  const points = read("data/grammar/new-points.json").points as { id: string; rules: Record<string, unknown>[] }[];
  assert.equal(new Set(STAGE3_B2.map(([id, n]) => `${id}:r${n}`)).size, 25);
  for (const [id, n, file] of STAGE3_B2) {
    const src =
      file === "new-points"
        ? (points.find((p) => p.id === id)!.rules[n] as { text?: string; lead?: string; sections: GrammarRuleSection[] })
        : patch[id].rulesPatch.find((x: { index: number }) => x.index === n);
    assert.equal(src.text, undefined, `${id} r${n}: no hand-written text next to the sections`);
    const rule = data.points.find((p) => p.id === id)!.rules[n];
    assert.deepEqual(rule.sections, src.sections, `${id} r${n}`);
    assert.equal(rule.lead, src.lead, `${id} r${n}`);
    assert.equal(rule.text, projectRuleText(rule.lead, rule.sections!), `${id} r${n}`);
    const head = src.lead === undefined ? ["h", "text", "sections"] : ["h", "text", "lead", "sections"];
    assert.deepEqual(Object.keys(rule).slice(0, head.length), head, `${id} r${n}`);
    const wrongs = rule.sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])));
    assert.deepEqual(wrongs.map(stripGrammarMarks).sort(), [...baseline.rules[`${id}:r${n}`].wrong].sort(), `${id} r${n}: corrections are the origin's wrong forms`);
    const text = stripGrammarMarks(rule.text);
    assert.doesNotMatch(text, /[?!？！]\s*。/, `${id} r${n}`);
    for (const s of rule.sections!) {
      if (s.title) assert.doesNotMatch(stripGrammarMarks(s.title), /[：:]/, `${id} r${n}: ${s.title}`);
      for (const b of s.blocks) {
        if ((b.kind === "contrast" || b.kind === "examples") && b.label) assert.doesNotMatch(stripGrammarMarks(b.label), /[：:]/, `${id} r${n}: ${b.label}`);
        if (b.kind === "note") assert.doesNotMatch(stripGrammarMarks(b.text), /[：:]$/, `${id} r${n}: a note never opens onto what follows it`);
        if (b.kind === "contrast") assert.ok(b.items.every((x) => x.tag !== undefined) || b.items.every((x) => x.tag === undefined), `${id} r${n}`);
      }
      s.blocks.forEach((b, i) => {
        const prev = s.blocks[i - 1];
        if (b.kind === "contrast" && prev?.kind === "rule") assert.doesNotMatch(stripGrammarMarks(prev.text), /[：:]$/, `${id} r${n}: the rule before a contrast ends with « 。 »`);
      });
    }
  }
  // the drill tags still point at the same rules
  for (const [id] of STAGE3_B2)
    assert.equal(data.points.find((p) => p.id === id)!.rules.length, Object.keys(baseline.rules).filter((k) => k.startsWith(`${id}:r`)).length, id);
});

test("stage 3 B2: passif-autres r3 keeps its four *wrong forms as corrections; usages that are all right are contrasts", () => {
  const data: GrammarData = read("public/atlas/grammar.json");
  const blocks = (id: string, n: number) => data.points.find((p) => p.id === id)!.rules[n].sections!.flatMap((s) => s.blocks);
  const corrections = blocks("passif-autres", 3).filter((b) => b.kind === "correction");
  // « *Je suis dit » and « *Je suis permis » each get their own full right sentence
  assert.equal(corrections.length, 4);
  assert.deepEqual(
    corrections.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])).sort(),
    ["J'ai été offert un livre", "Je suis dit", "Je suis permis", "Vous êtes demandé de…"],
  );
  for (const b of corrections) if (b.kind === "correction") assert.doesNotMatch(b.right, / \/ /, b.right);
  // both sides right: moods, spellings, word orders, verb + preposition meanings
  for (const [id, n, k] of [
    ["subj-indicatif", 3, 5],
    ["verbes-prep", 4, 7],
    ["causatif", 3, 2],
    ["registre-inversion", 0, 2],
    ["impersonnel", 0, 1],
    ["discours-indirect", 1, 1],
    ["accord-pp", 2, 1],
  ] as const)
    assert.equal(blocks(id, n).filter((b) => b.kind === "contrast").length, k, `${id} r${n}`);
});

/* ---------- every structured rule: one set of hygiene checks ---------- */

/** Every structured rule of the atlas with its key. */
function structuredRules(data: GrammarData) {
  return data.points.flatMap((p) => p.rules.flatMap((r, n) => (r.sections ? [{ key: `${p.id} r${n}`, rule: r }] : [])));
}

/** The French fields of a structured rule (set in French by the page): example fr / alt, correction wrong / right, contrast fr. */
function frenchFields(sections: readonly GrammarRuleSection[]): string[] {
  return sections.flatMap((s) =>
    s.blocks.flatMap((b) => {
      switch (b.kind) {
        case "examples":
          return b.items.flatMap((x) => (typeof x === "string" ? [x] : [x.fr, ...(x.alt !== undefined ? [x.alt] : [])]));
        case "correction":
          return [...(Array.isArray(b.wrong) ? b.wrong : [b.wrong]), b.right];
        case "contrast":
          return b.items.map((x) => x.fr);
        default:
          return [];
      }
    }),
  );
}

test("all 112 structured rules: titles, labels, notes and contrasts follow the same layout rules", () => {
  const rules = structuredRules(read("public/atlas/grammar.json"));
  assert.equal(rules.length, 112);
  for (const { key, rule } of rules) {
    assert.doesNotMatch(stripGrammarMarks(rule.text), /[?!？！]\s*。/, key);
    // the bold sub-head of the text layout (splitLeadLabel(step, 24)) holds the whole title
    for (const s of rule.sections!) {
      if (s.title) {
        assert.doesNotMatch(stripGrammarMarks(s.title), /[：:]/, `${key}: ${s.title}`);
        assert.ok(stripGrammarMarks(s.title).length <= 24, `${key}: title « ${s.title} » longer than 24`);
      }
      for (const b of s.blocks) {
        if ((b.kind === "contrast" || b.kind === "examples") && b.label) assert.doesNotMatch(stripGrammarMarks(b.label), /[：:]/, `${key}: ${b.label}`);
        if (b.kind === "note") assert.doesNotMatch(stripGrammarMarks(b.text), /[：:]$/, `${key}: a note never opens onto what follows it`);
        if (b.kind === "contrast") assert.ok(b.items.every((x) => x.tag !== undefined) || b.items.every((x) => x.tag === undefined), key);
      }
      s.blocks.forEach((b, i) => {
        const prev = s.blocks[i - 1];
        if (b.kind === "contrast" && prev?.kind === "rule") assert.doesNotMatch(stripGrammarMarks(prev.text), /[：:]$/, `${key}: the rule before a contrast ends with « 。 »`);
      });
    }
    // a projected list of examples never glues « 、 » to a French « ! » or « ? »
    assert.doesNotMatch(stripGrammarMarks(rule.text), /[!?]、/u, key);
  }
});

test("all 112 structured rules: French fields hold no Chinese, no full-width brackets, no « 、 »", () => {
  for (const { key, rule } of structuredRules(read("public/atlas/grammar.json")))
    for (const fr of frenchFields(rule.sections!)) assert.doesNotMatch(stripGrammarMarks(fr), /[\p{Script=Han}（）、]/u, `${key}: « ${fr} »`);
});

test("all 112 structured rules: a definite or indefinite article is marked {a:…}, never as a preposition {p:…}", () => {
  for (const { key, rule } of structuredRules(read("public/atlas/grammar.json")))
    for (const t of sectionTexts(rule.lead, rule.sections!)) assert.doesNotMatch(t, /\{p:(?:le|la|les|l'|un|une)\}/iu, `${key}: « ${t} »`);
});
