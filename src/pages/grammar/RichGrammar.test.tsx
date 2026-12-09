import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, render } from "@testing-library/react";
import type { Drill, GrammarData, GrammarPoint, GrammarRuleSection } from "../../lib/grammar";
import { flush, resetProgress, store } from "../../store/store";
import { RuleGlance } from "./GrammarDrills";
import { PointView } from "./GrammarViews";
import { ExceptionItem, MixedGrammarText, PitfallList, RuleBody, ruleBodyParts, splitLeadLabel } from "./RichGrammar";
import { examplesLayout } from "./RuleSections";
import { inlineTokens } from "./inline-zh";
import { contentChars, verifyRenderedBijection, type Shown } from "../../../scripts/grammar/reversibility";

const data: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const frozenInterrogation: GrammarPoint = JSON.parse(
  readFileSync(new URL("../../../scripts/grammar/fixtures/interrogation-r1-58e4afeb.json", import.meta.url), "utf8"),
).point;
const frozenData: GrammarData = { ...data, points: data.points.map((p) => (p.id === "interrogation" ? frozenInterrogation : p)) };

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
});

afterEach(() => {
  cleanup();
  resetProgress();
  flush();
  resetTestDom();
});

/** No <ol>, <ul> or <div> inside a <p> (invalid DOM that browsers silently break apart). */
function assertNoBlockInParagraph(root: ParentNode) {
  for (const p of root.querySelectorAll("p")) assert.equal(p.querySelector("ol, ul, div, p"), null, `block inside <p>: ${p.outerHTML.slice(0, 120)}`);
}
/** Rendered text never shows a raw mark like {v:…}. */
function assertNoRawMarks(root: Element) {
  assert.doesNotMatch(root.textContent ?? "", /\{[vpcak]:|\{|\}/);
}

test("splitLeadLabel: a short lead-in before a full-width colon outside the marks", () => {
  assert.deepEqual(splitLeadLabel("补音 {k:-t-}：看词尾拼写", 24), { label: "补音 {k:-t-}", rest: "看词尾拼写" });
  // a colon inside a mark is never a sub-head
  assert.equal(splitLeadLabel("{v:a：b} 后面没有冒号", 24), null);
  // too long, or a whole sentence before the colon: no sub-head
  assert.equal(splitLeadLabel("这是一句很长很长很长很长很长很长很长很长很长很长很长的话：后文", 24), null);
  assert.equal(splitLeadLabel("先说一句。再说：后文", 24), null);
});

test("splitLeadLabel: a colon inside brackets or quotes is never a sub-head", () => {
  // the first top-level colon comes after the bracket
  assert.deepEqual(splitLeadLabel("阴性国家（以 -e 结尾：la France）：{p:en}", 40), { label: "阴性国家（以 -e 结尾：la France）", rest: "{p:en}" });
  assert.equal(splitLeadLabel("说明（见下文：规则 2）没有顶层冒号", 24), null);
  assert.equal(splitLeadLabel("引语「注意：不加冠词」后面没有冒号", 24), null);
  assert.equal(splitLeadLabel("引语 « a：b » 后面没有冒号", 24), null);
  assert.deepEqual(splitLeadLabel("(cf. A：B) 小标题：正文", 24), { label: "(cf. A：B) 小标题", rest: "正文" });
});

test("ruleBodyParts: a lead-in that keeps its colon, steps that all end the same way", () => {
  const parts = ruleBodyParts("倒装的细节：① 补音 -t-：parle-t-il；② 名词主语：{v:parle-t-il} ① 不在这里");
  assert.deepEqual(parts, [
    { kind: "lead", text: "倒装的细节：" },
    { kind: "steps", steps: ["补音 -t-：parle-t-il。", "名词主语：{v:parle-t-il} ① 不在这里。"] },
  ]);
  // a lead-in dash becomes a colon; a lead-in without end mark is kept as is
  assert.deepEqual(ruleBodyParts("对比链——① 甲。② 乙！")[0], { kind: "lead", text: "对比链：" });
  assert.deepEqual(ruleBodyParts("介词 à 后面跟定冠词时 ① 甲 ② 乙")[0], { kind: "para", text: "介词 à 后面跟定冠词时 ① 甲 ② 乙" });
  assert.deepEqual(ruleBodyParts("介词 à 后面跟定冠词时：① 甲；② 乙（丙）")[1], { kind: "steps", steps: ["甲。", "乙（丙）"] });
  // a circled number inside a mark does not split
  assert.deepEqual(ruleBodyParts("只有 {k:①} 一处"), [{ kind: "para", text: "只有 {k:①} 一处" }]);
  assert.deepEqual(ruleBodyParts("第一段\n\n第二段"), [
    { kind: "para", text: "第一段" },
    { kind: "para", text: "第二段" },
  ]);
  assert.deepEqual(ruleBodyParts("一段话"), [{ kind: "para", text: "一段话" }]);
});

test("ruleBodyParts: cross-references are never steps", () => {
  // inside brackets, after « 和 », after an arrow, or out of order
  const ref = ruleBodyParts("分三类：① 甲。② 乙（见 ③④）。③ 丙，不要和 ① 混为一谈。");
  assert.deepEqual(ref, [
    { kind: "lead", text: "分三类：" },
    { kind: "steps", steps: ["甲。", "乙（见 ③④）。", "丙，不要和 ① 混为一谈。"] },
  ]);
  assert.deepEqual(ruleBodyParts("顺序：① me → ② le → ③ lui → ④ y → ⑤ en。"), [{ kind: "para", text: "顺序：① me → ② le → ③ lui → ④ y → ⑤ en。" }]);
  assert.deepEqual(ruleBodyParts("只有一条：① 甲。"), [{ kind: "para", text: "只有一条：① 甲。" }]);
});

test("ruleBodyParts: a second ① starts its own list, with the group title as its lead-in", () => {
  assert.deepEqual(ruleBodyParts("两组用法。未完成过去时：① 甲；② 乙。复合过去时：① 丙；② 丁"), [
    { kind: "lead", text: "两组用法。未完成过去时：" },
    { kind: "steps", steps: ["甲。", "乙。"] },
    { kind: "lead", text: "复合过去时：" },
    { kind: "steps", steps: ["丙。", "丁。"] },
  ]);
});

const kinds = (blocks: ReturnType<typeof ruleBodyParts>) => blocks.map((b) => (b.kind === "steps" ? `steps:${b.steps.length}` : b.kind));

/** The old present r0 (before present became a tiered point): a ①–⑤ rule with a summary after the list. */
const OLD_PRESENT_R0 = "-er 结尾的动词是第一组，占法语动词的九成：① 基本变位：去掉不定式的 -er 得到词干，再加 -e、-es、-e、-ons、-ez、-ent。je、tu、il、ils 四个形式读音相同（-e、-es、-ent 都不发音），只有 nous、vous 听得出来。元音开头的动词前 je 省音：j'aime、j'habite。aller 虽以 -er 结尾，却是不规则动词。② -ger / -cer：为了保住 [ʒ]、[s] 的读音，nous 形式在 -ons 前写 -geons、-çons：nous mang{v:eons}、nous commen{v:çons}、nous voyageons。③ -yer：-oyer、-uyer 在不发音词尾前 y 变 i：j'envoie、il nettoie、tu essuies；-ayer 两种都可以：je paie / je paye。④ -eler / -eter：appeler、jeter（及派生词 rappeler、rejeter）双写辅音：j'appelle、je jette；acheter、geler、peler、modeler 改加重音：j'achète、il gèle。1990 年正字法允许除 appeler、jeter 家族外一律写 è（j'étiquète），两种写法都接受。⑤ é + 辅音 + er：espérer、préférer、répéter 在不发音词尾前 é 变 è：j'espère、ils préfèrent。\n②—⑤ 的规律相同：变化只发生在 je、tu、il、ils 四个「词尾不发音」的形式（③④⑤）或 nous 形式（②），另外两个人称保持不定式词干：nous appelons、vous espérez。";
/** The old pc-imparfait r4 (frozen verbatim from baseline c37776d9): two numbered step lists, each starting at 1. */
const OLD_PC_IMPARFAIT_R4 = "两个时态还有几种常考的特殊用法。未完成过去时：① Et {k:si} + 未完成过去时的问句，用来提建议（我们……怎么样？）；② 「一点点条件 + 未完成过去时」表示「差一点就……」（实际没有发生）；③ 礼貌：Je voulais vous demander…。\n复合过去时：① 动作已经结束、结果影响到现在（J'ai trop mangé → 现在肚子疼）；② {k:si} + 复合过去时表示一个已经完成的条件，主句用现在时、将来时或命令式。";
/** The old place-prep r0 (frozen verbatim from baseline eb7175ef): ①–⑤ steps with bracketed colons in step sub-heads. */
const OLD_PLACE_PREP_R0 = "「在 / 去」某地用哪个介词，先看是城市还是国家，再看国家名的阴阳性、单复数和首字母。① 城市（不带冠词）：{p:à}（à Lyon、à Tokyo）。② 阴性国家（大多以 -e 结尾：la France、la Chine）：{p:en}，不加冠词。③ 以元音开头的单数国家不论阴阳一律用 en：阳性的 l'Iran、l'Irak、Israël、l'Angola、l'Uruguay 也说 en Iran、en Irak、en Israël、en Angola、en Uruguay（en 和元音连诵）。④ 以辅音开头的阳性国家（le Canada、le Japon、le Brésil）：{p:au}。注意以 -e 结尾却是阳性的必背特例：le Mexique、le Cambodge、le Mozambique、le Zimbabwe、le Belize → au Mexique、au Cambodge 等。⑤ 复数国家（les États-Unis、les Pays-Bas、les Philippines）：{p:aux}。";
/** The old conditionnel r1 (frozen verbatim from baseline 3028acb2): cross-reference « ③ » inside a step. */
const OLD_CONDITIONNEL_R1 = "条件式现在时最常见的用法：① 礼貌与缓和：把 vouloir、pouvoir、aimer、avoir 放进条件式，请求显得委婉（Je {v:voudrais}…、Pourriez-vous… ?、Auriez-vous l'heure ?），比直陈式 Je veux…、Avez-vous… ? 客气得多。② 建议和劝告：tu devrais、vous pourriez。③ 假设的结果：{k:si} + 未完成过去时，主句用条件式现在时，表示现在不真实或不太可能的事；si 后面本身绝不用条件式。④ 过去中的将来：主句是过去时，从句里「将会发生」的事用条件式现在时（Il a dit qu'il viendrait）。这里没有任何假设，只是把将来时搬进过去的视角，不要和 ③ 混为一谈。";
/** The old partitif r1 (frozen verbatim from baseline 852004b6): Ⓐ step list followed by Ⓑ standalone paragraph. */
const OLD_PARTITIF_R1 = "两种情况下部分冠词和不定冠词（un、une、des）变成 {p:de}（元音前 d'）。Ⓐ 否定：先看否定「否掉了什么」，形成四句对比链——① 绝对否定，数量归零：ne … pas / plus / jamais + de（Je ne bois pas de café）；② 否定的是一个特指对象：定冠词本来就不表数量，保留不变（Je ne bois pas le café que tu as préparé）；③ 动词是 être，否定的是「归类」而不是数量：保留原冠词（Ce n'est pas du café, c'est du thé）；④ 形式上有 ne 却没有把数量归零——限制 {k:ne} … {k:que}（Je ne bois que du café）和对比否定 pas … mais（Je ne bois pas du thé, mais du café）——部分冠词保留。\nⒷ 数量词之后：beaucoup de、trop de、peu de、assez de、un peu de、un kilo de、une bouteille de。这个 de 只是「数量 / 否定标记」，名词前不再加冠词。例外：bien（= beaucoup）后接 du / de la / des，la plupart 后接 des（固定说法 la plupart du temps），都保留冠词：bien du courage、bien des gens、la plupart des étudiants。";
/** The old double-pronoms r0 (frozen verbatim from baseline c79c87e6): three plain paragraphs without a broken list. */
const OLD_DOUBLE_PRONOMS_R0 = "两个宾语代词同时放在动词前时，按固定的五栏顺序排列：第一栏 me / te / se / nous / vous → 第二栏 le / la / les → 第三栏 lui / leur → 第四栏 y → 第五栏 en。\n实际上常用的组合是：一二人称 + le / la / les（il me le donne）、le / la / les + lui / leur（je le lui donne）、任一代词 + en（je lui en parle、il m'en donne）。\n禁用组合：第一栏（me、te、se、nous、vous）不能和第三栏（lui、leur）同时放在动词前。这时保留直接宾语代词，把间接宾语改成「{p:à} + 重读代词」放到动词后：Il m'a présenté à elle，不说 *Il me lui a présenté。";

test("a ①–⑤ rule (the old present r0) keeps its summary out of the last step", () => {
  const b = ruleBodyParts(OLD_PRESENT_R0);
  assert.deepEqual(kinds(b), ["lead", "steps:5", "para"]);
  const steps = b[1].kind === "steps" ? b[1].steps : [];
  assert.doesNotMatch(steps[4], /②—⑤|规律相同/);
  assert.ok(b[2].kind === "para" && /^②—⑤ 的规律相同/.test(b[2].text));
});

test("a rule with cross-reference (the old conditionnel r1) does not split at « 不要和 ③ 混为一谈 »", () => {
  const b = ruleBodyParts(OLD_CONDITIONNEL_R1);
  assert.deepEqual(kinds(b), ["lead", "steps:4"]);
  assert.ok(b[1].kind === "steps" && /不要和 ③ 混为一谈。$/.test(b[1].steps[3]));
});

test("a two-group rule (the old pc-imparfait r4) has two lists, each counted from 1", () => {
  const b = ruleBodyParts(OLD_PC_IMPARFAIT_R4);
  assert.deepEqual(kinds(b), ["lead", "steps:3", "lead", "steps:2"]);
  assert.ok(b[0].kind === "lead" && /未完成过去时：$/.test(b[0].text));
  assert.ok(b[1].kind === "steps" && !/复合过去时/.test(b[1].steps[2]));
  assert.deepEqual(b[2], { kind: "lead", text: "复合过去时：" });
  const { container } = render(<RuleBody text={OLD_PC_IMPARFAIT_R4} />);
  const lists = container.querySelectorAll("ol.gram-rule-points");
  assert.equal(lists.length, 2);
  assert.deepEqual([...lists].map((ol) => [...ol.querySelectorAll(".gram-rule-step")].map((x) => x.textContent)), [["1", "2", "3"], ["1", "2"]]);
});

test("a rule with Ⓐ/Ⓑ sections (the old partitif r1) keeps « Ⓑ 数量词之后 » as its own paragraph", () => {
  const b = ruleBodyParts(OLD_PARTITIF_R1);
  assert.deepEqual(kinds(b), ["lead", "steps:4", "para"]);
  assert.ok(b[1].kind === "steps" && !/Ⓑ/.test(b[1].steps[3]));
  assert.ok(b[2].kind === "para" && /^Ⓑ 数量词之后/.test(b[2].text));
});

test("real rules: the old double-pronoms r0 is paragraphs, no broken list; the old place-prep r0 bold sub-heads never cut a bracket", () => {
  assert.ok(ruleBodyParts(OLD_DOUBLE_PRONOMS_R0).every((b) => b.kind === "para"));
  const b = ruleBodyParts(OLD_PLACE_PREP_R0);
  assert.deepEqual(kinds(b), ["lead", "steps:5"]);
  const steps = b[1].kind === "steps" ? b[1].steps : [];
  assert.equal(splitLeadLabel(steps[1], 24), null);
  for (const s of steps) {
    const head = splitLeadLabel(s, 24);
    if (head) assert.equal(head.label.split("（").length, head.label.split("）").length, head.label);
  }
});

test("RuleBody: numbered steps become a list with badges and bold sub-heads, never a list inside <p>", () => {
  const { container } = render(<RuleBody text={"有两个细节：① 补音 {k:-t-}：{v:parle-t-elle}；② 主语 je 的限制与 {v:Puis-je}：不说 *Peux-je。"} />);
  const ol = container.querySelector("ol.gram-rule-points");
  assert.ok(ol);
  // list-style: none drops the list semantics in Safari: the role is set again
  assert.equal(ol!.getAttribute("role"), "list");
  const items = ol!.querySelectorAll(":scope > li");
  assert.equal(items.length, 2);
  assert.equal(items[0].querySelector(".gram-rule-step")?.textContent, "1");
  assert.equal(items[0].querySelector(".gram-rule-step")?.getAttribute("aria-hidden"), "true");
  assert.equal(items[0].querySelector(".gram-rule-subhead")?.textContent, "补音 -t-：");
  assert.ok(items[0].querySelector(".gm-k"), "mark inside the sub-head is coloured");
  assert.ok(items[0].querySelector(".gm-v"));
  // the trailing ； of a step becomes 。, like the last step
  assert.match(items[0].textContent ?? "", /parle-t-elle。$/);
  assert.match(items[1].textContent ?? "", /Peux-je。$/);
  assert.equal(items[1].querySelector(".gram-rule-subhead")?.textContent, "主语 je 的限制与 Puis-je：");
  // the lead-in keeps its colon
  assert.equal(container.querySelector(".gram-rule-lead-p")?.textContent, "有两个细节：");
  assertNoBlockInParagraph(container);
  assertNoRawMarks(container);
});

test("RuleBody: paragraphs for line breaks, one <p> otherwise; compact keeps the same structure", () => {
  const two = render(<RuleBody text={"课上笔记第一行\n第二行 {v:est}"} />);
  assert.equal(two.container.querySelectorAll("p.gram-rule-text").length, 2);
  assert.equal(two.container.querySelector("ol"), null);
  two.unmount();
  const one = render(<RuleBody text="只有一句 {c:qui} 的讲解。" />);
  const ps = one.container.querySelectorAll("p.gram-rule-text");
  assert.equal(ps.length, 1);
  assert.equal(one.container.firstElementChild, ps[0]);
  one.unmount();
  const compact = render(<RuleBody compact text={"① 一：甲；② 二：乙"} />);
  assert.ok(compact.container.querySelector(".gram-rule-body.is-compact ol.gram-rule-points"));
  assertNoBlockInParagraph(compact.container);
});

test("ExceptionItem: the lead-in before « ： » is bold", () => {
  const { container } = render(<ExceptionItem text="Puis-je：pouvoir 的 je 倒装只用 {v:Puis-je} … ?" />);
  assert.equal(container.querySelector(".gram-exc-lead")?.textContent, "Puis-je：");
  assertNoRawMarks(container);
});

test("interrogation: r1 renders its 4 sections, with the Puis-je table and no raw marks", () => {
  const point = frozenInterrogation;
  assert.match(point.rules[1].formula?.join(" ") ?? "", /Puis-je/);
  assert.equal(point.rules[1].sections?.length, 4);
  const { container } = render(<PointView data={frozenData} point={point} onStart={() => {}} />);
  const r1 = document.getElementById("gram-sec-r1")!;
  assert.ok(r1);
  assert.ok(r1.querySelector(".gram-rule-body.is-structured"));
  assert.equal(r1.querySelector(".gram-rule-lead-p")?.textContent, "疑问倒装有四个必须分清的细节：");
  const steps = r1.querySelectorAll("ol.gram-rule-points > li");
  assert.equal(steps.length, 4);
  // number, title and subtitle on the top row; the blocks below at full width
  const head = steps[0].querySelector(":scope > .gram-rule-headrow")!;
  assert.equal(head.querySelector(".gram-rule-step")?.textContent, "1");
  assert.match(head.querySelector(".gram-rule-subhead")?.textContent ?? "", /补音 -t-/);
  assert.equal(head.querySelector(".gram-rule-subtitle")?.textContent, "看词尾拼写 + 后接代词");
  assert.ok(steps[0].querySelector(":scope > .gram-rule-blocks"));
  assert.match(steps[1].textContent ?? "", /Puis-je/);
  assert.deepEqual([...steps].map((li) => li.querySelector(".gram-rule-subhead")?.textContent), ["补音 -t-", "主语 je 的限制与 Puis-je", "名词主语的两种倒装", "复合时态、否定与宾语代词"]);
  // examples in the serif, lang="fr"; [pʁɑ̃.tɛl] in the soft IPA style
  const chips = steps[0].querySelector(".gram-blk-ex.is-chips");
  assert.ok(chips);
  assert.deepEqual([...chips!.querySelectorAll("li .gram-blk-fr")].map((x) => x.getAttribute("lang")), ["fr", "fr", "fr", "fr", "fr"]);
  assert.ok([...steps[0].querySelectorAll(".ipa.gram-ipa")].some((x) => x.textContent === "[pʁɑ̃.tɛl]"));
  assert.ok([...steps[0].querySelectorAll(".gram-blk-rule .gram-ipa, .gram-blk-note .gram-ipa")].some((x) => x.textContent === "[l]"));
  // the -t- / t' contrast: both right, never struck through
  const contrast = steps[0].querySelector(".gram-blk-contrast")!;
  assert.ok(contrast);
  assert.equal(contrast.querySelector("s"), null);
  assert.deepEqual([...contrast.querySelectorAll("li .gram-blk-fr[lang='fr']")].map((x) => x.textContent), ["va-t-il ?", "va-t'en !"]);
  // *Peux-je → Puis-je: ✗ struck through in terra, ✓ right form, both said for screen readers
  const fix = steps[1].querySelector(".gram-blk-fix")!;
  assert.equal(fix.querySelector(".gram-fix-wrong s[lang='fr']")?.textContent, "Peux-je");
  assert.equal(fix.querySelector(".gram-fix-right [lang='fr']")?.textContent, "Puis-je… ?");
  // ✗ / ✓ are icons with a name (role="img"), never hidden text that a copy or a word lookup would pick up
  assert.deepEqual([...fix.querySelectorAll(".gram-pf-mark")].map((x) => [x.getAttribute("role"), x.getAttribute("aria-label"), x.textContent]), [
    ["img", "误写", ""],
    ["img", "应写", ""],
  ]);
  assert.doesNotMatch(fix.textContent ?? "", /误写|应写/);
  const fixes = [...r1.querySelectorAll(".gram-blk-fix .gram-fix-wrong s")].map((x) => x.textContent);
  assert.deepEqual(fixes, ["Peux-je", "cours-je", "mens-je", "prends-je"]);
  // Puis-je entrer ? = Est-ce que je peux entrer ?
  const eqLine = [...steps[1].querySelectorAll(".gram-blk-ex.is-lines li")].find((li) => /Puis-je entrer \?\s*=\s*Est-ce que je peux entrer \?/.test(li.textContent ?? ""));
  assert.ok(eqLine, "Puis-je entrer ? = Est-ce que je peux entrer ?");
  const eq = eqLine!.querySelector(".gram-blk-eq")!;
  assert.deepEqual([eq.getAttribute("role"), eq.getAttribute("aria-label"), eq.textContent], ["img", "等于", "="]);
  // a copy of the rule never picks up hidden words
  assert.doesNotMatch(r1.textContent ?? "", /=\s*等于|误写：|应写：/);
  // the detail page shows the reading note in full (never folded)
  assert.equal(r1.querySelector("details"), null);
  assert.match(r1.querySelector(".gram-blk-note.is-reading")?.textContent ?? "", /^阅读提示：.*parlé-je.*parlè-je/);
  assert.ok([...r1.querySelectorAll(".gram-blk-note.is-reading .gram-fr-keep")].some((x) => x.textContent === "parlè-je"));
  assert.ok([...r1.querySelectorAll("figure.gram-table figcaption")].some((f) => /疑问倒装规则与特例速查表/.test(f.textContent ?? "")));
  assert.ok(r1.querySelectorAll(".gram-examples > li").length >= 5);
  assert.ok((point.pitfalls ?? []).some((x) => /Peux-je/.test(x.wrong) && /Puis-je/.test(x.right) && x.tag === "r1"), "the Puis-je pitfall card");
  const exc = document.getElementById("gram-sec-exceptions")!;
  assert.ok(exc.querySelector(".gram-exc-lead"));
  assertNoBlockInParagraph(container);
  assertNoRawMarks(document.querySelector(".gram-main") ?? container.ownerDocument.body);
});

test("interrogation r1: the projected text still reads as lead + 4 steps for clients without sections", () => {
  const rule = frozenInterrogation.rules[1];
  const b = ruleBodyParts(rule.text);
  assert.deepEqual(kinds(b), ["lead", "steps:4"]);
  const steps = b[1].kind === "steps" ? b[1].steps : [];
  assert.deepEqual(
    steps.map((x) => splitLeadLabel(x, 24)?.label),
    ["补音 {k:-t-}", "主语 je 的限制与 {v:Puis-je}", "名词主语的两种倒装", "复合时态、否定与宾语代词"],
  );
  // the same text without sections: the text layout, with the top-row sub-heads
  const { container } = render(<RuleBody text={rule.text} />);
  assert.equal(container.querySelector(".is-structured"), null);
  assert.equal(container.querySelectorAll("ol.gram-rule-points > li.has-head").length, 4);
  assertNoRawMarks(container);
});

const SECTIONS: GrammarRuleSection[] = [
  {
    title: "甲",
    blocks: [
      { kind: "rule", text: "规则文字" },
      { kind: "note", tone: "reading", text: "文学语体写 parlé-je，读 [ɛ]。" },
      { kind: "note", tone: "warn", label: "不能只靠听", text: "parle 读 [l]。" },
    ],
  },
  { title: "乙", numbered: false, blocks: [{ kind: "examples", items: [{ fr: "Votre frère {v:parle-t-il} espagnol ?", zh: "您兄弟会说西班牙语吗？" }] }] },
];

test("RuleBody: foldReadingNotes folds only the reading notes into <details>; without it every note is open", () => {
  const folded = render(<RuleBody text="投影文字" sections={SECTIONS} compact foldReadingNotes />);
  const details = folded.container.querySelectorAll("details.gram-blk-note.is-reading");
  assert.equal(details.length, 1);
  assert.equal(details[0].querySelector("summary")?.textContent, "阅读提示");
  assert.equal(details[0].hasAttribute("open"), false);
  assert.ok(folded.container.querySelector("div.gram-blk-note.is-warn"), "a warning stays open");
  assert.ok(folded.container.querySelector(".gram-rule-body.is-structured.is-compact"));
  folded.unmount();
  const open = render(<RuleBody text="投影文字" sections={SECTIONS} compact />);
  assert.equal(open.container.querySelector("details"), null);
  assert.match(open.container.querySelector(".gram-blk-note.is-reading")?.textContent ?? "", /^阅读提示：文学语体/);
  // an unnumbered section has no badge; a long sentence with a translation goes on its own line
  const plain = open.container.querySelector("section.gram-rule-sec.is-plain")!;
  assert.equal(plain.querySelector(".gram-rule-step"), null);
  assert.equal(plain.querySelector(".gram-rule-subhead")?.textContent, "乙");
  assert.ok(plain.querySelector(".gram-blk-ex.is-lines .gram-blk-zh"));
  assertNoBlockInParagraph(open.container);
  assertNoRawMarks(open.container);
  open.unmount();
  // no sections: the text itself
  const text = render(<RuleBody text="只有一句 {c:qui} 的讲解。" sections={[]} />);
  assert.equal(text.container.querySelector("p.gram-rule-text")?.textContent, "只有一句 qui 的讲解。");
});

test("RuleGlance: the after-answer glance of interrogation r1 folds the reading note", () => {
  const point = frozenInterrogation;
  const drill = point.drills.find((d) => d.g === "r1") ?? ({ ...point.drills[0], g: "r1" } as Drill);
  const { container } = render(<RuleGlance point={point as GrammarPoint} drill={drill} defaultOpen />);
  const body = container.querySelector(".gram-glance-body")!;
  assert.ok(body.querySelector(".gram-rule-body.is-structured.is-compact"));
  assert.equal(body.querySelectorAll("ol.gram-rule-points > li").length, 4);
  const details = body.querySelectorAll("details.gram-blk-note.is-reading");
  assert.equal(details.length, 1);
  assert.equal(details[0].querySelector("summary")?.textContent, "阅读提示");
  assertNoRawMarks(body);
});

test("RuleBody: a step with a sub-head puts it on the top row; a step without one keeps its text beside the number", () => {
  const { container } = render(<RuleBody text={"两类：① 补音 -t-：加在中间；② 只是一句没有小标题的话"} />);
  const [withHead, without] = container.querySelectorAll("ol.gram-rule-points > li");
  assert.ok(withHead.classList.contains("has-head"));
  assert.ok(withHead.querySelector(":scope > .gram-rule-headrow > .gram-rule-step"));
  assert.ok(withHead.querySelector(":scope > .gram-rule-headrow > .gram-rule-subhead"));
  assert.equal(withHead.querySelector(":scope > .gram-rule-point")?.textContent, "加在中间。");
  assert.ok(!without.classList.contains("has-head"));
  assert.ok(without.querySelector(":scope > .gram-rule-step"));
  assert.equal(without.querySelector(":scope > .gram-rule-point")?.textContent, "只是一句没有小标题的话。");
});

test("MixedGrammarText: [IPA] soft, *wrong struck through after ✗ and read as 误写, French set apart with lang=fr, hyphenated forms kept whole", () => {
  const { container } = render(
    <p>
      <MixedGrammarText text="parle 读 [l]，不说 *Je lui pense）；{v:convainc-t-il} 与 parl{v:ais}、常标 * 或 ʼ。" />
    </p>,
  );
  assert.equal(container.querySelector(".ipa.gram-ipa")?.textContent, "[l]");
  const s = container.querySelector("s.gram-wrong-inline")!;
  assert.equal(s.getAttribute("lang"), "fr");
  assert.equal(s.textContent, "Je lui pense");
  // described by attributes only: the French is the only text of the form, nothing glued before it
  assert.equal(s.getAttribute("title"), "误写");
  assert.equal(s.getAttribute("aria-description"), "误写");
  assert.doesNotMatch(container.textContent ?? "", /误写/);
  assert.match(container.textContent ?? "", /不说 Je lui pense）/);
  // the ✗ is a hidden icon beside the form (the form itself says 误写): no text, no second announcement
  const wrap = s.closest(".gram-wrong-wrap")!;
  const x = wrap.querySelector(".gram-inline-mark.is-wrong")!;
  assert.equal(x.getAttribute("aria-hidden"), "true");
  assert.equal(x.textContent, "");
  assert.ok(x.querySelector("svg"));
  const keep = container.querySelector(".gram-fr-keep")!;
  assert.equal(keep.textContent, "convainc-t-il");
  assert.ok(keep.querySelector(".gm-v"));
  assert.ok(keep.closest(".gram-fr-inline[lang='fr']"));
  // the word ending stays glued to its stem (an affix, no pill), inside one French run
  const affix = [...container.querySelectorAll(".gm-affix")].map((x) => x.textContent);
  assert.deepEqual(affix, ["ais"]);
  assert.deepEqual(
    [...container.querySelectorAll(".gram-fr-inline")].map((x) => [x.textContent, x.getAttribute("lang")]),
    [
      ["parle", "fr"],
      ["convainc-t-il", "fr"],
      ["parlais", "fr"],
    ],
  );
  // lang="fr" only on the outer run: never on the affix or pill inside it
  for (const m of container.querySelectorAll(".gm-affix, .gm-pill")) assert.equal(m.getAttribute("lang"), null);
  assert.match(container.textContent ?? "", /常标 \* 或 ʼ。$/);
  // a French text (no Chinese) is never cut up; only a wrong form is struck through
  const fr = render(<MixedGrammarText text="Je lui pense [l]" />);
  assert.equal(fr.container.querySelector("s, .gram-ipa, .gram-fr-inline"), null);
  const frWrong = render(<MixedGrammarText text="*Je lui pense [l]" />);
  assert.equal(frWrong.container.querySelector("s.gram-wrong-inline")?.textContent, "Je lui pense [l]".replace(" [l]", ""));
  assert.equal(frWrong.container.querySelector(".gram-ipa, .gram-fr-inline"), null);
  assert.equal(frWrong.container.textContent, "Je lui pense [l]");
});

test("MixedGrammarText: a lone mark is no second pill, codes get no lang, a hair of margin beside Chinese", () => {
  const { container } = render(
    <p>
      <MixedGrammarText text="介词{p:à}后面：A1 和 COD vs COI 用 J'aime les chats表示" />
    </p>,
  );
  const runs = [...container.querySelectorAll(".gram-fr-inline")];
  assert.deepEqual(
    runs.map((x) => [x.textContent, x.classList.contains("is-marked-only"), x.classList.contains("is-gap-l"), x.classList.contains("is-gap-r")]),
    [
      ["à", true, true, true],
      ["J'aime les chats", false, false, true],
    ],
  );
  assert.deepEqual([...container.querySelectorAll(".gram-code-inline")].map((x) => [x.textContent, x.getAttribute("lang")]), [
    ["A1", null],
    ["COD vs COI", null],
  ]);
  // no added space: the copy is the text without marks
  assert.equal(container.textContent, "介词à后面：A1 和 COD vs COI 用 J'aime les chats表示");
});

test("MixedGrammarText: ✓ only for a right form after « → » that ends there, never before a Chinese word", () => {
  const right = render(<MixedGrammarText text="不说 *Peux-je → Puis-je。" />);
  assert.equal(right.container.querySelector(".gram-right-inline")?.textContent, "Puis-je");
  assert.equal(right.container.querySelector(".gram-inline-mark.is-right")?.getAttribute("aria-hidden"), "true");
  cleanup();
  // interrogation *Peux-je pitfall still strikes through *Peux-je without marking a Chinese-headed sentence as ✓
  const pf = data.points.find((p) => p.id === "interrogation")!.pitfalls!.find((x) => x.wrong.includes("Peux-je"));
  assert.ok(pf, "interrogation *Peux-je pitfall missing");
  const trap = render(<MixedGrammarText text={pf!.why} />);
  assert.ok(trap.container.querySelector("s.gram-wrong-inline"));
  assert.equal(trap.container.querySelector(".gram-right-inline, .gram-inline-mark.is-right"), null);
  cleanup();
  // « pouvoir » after the arrow is the subject of a Chinese sentence, not the right form
  for (const t of [
    "按 tu peux → peux-tu 类推出 *Peux-je → pouvoir 的直陈式现在时第一人称单数倒装须改用特殊形式 puis-je。",
    "*Peux-je → pouvoir 的第一人称",
    "*A → 的",
    "*Peux-je，Puis-je。",
  ]) {
    const r = render(<MixedGrammarText text={t} />);
    assert.equal(r.container.querySelector(".gram-inline-mark.is-right"), null, t);
    cleanup();
  }
});

test("MixedGrammarText: a bracket after the arrow's word gets a ✓ only when it is an IPA token", () => {
  // a bracket that is no IPA token (a reference, a number, Chinese) never stands in for the end of a right form
  for (const t of [
    "*Peux-je → pouvoir [规则 2]：第一人称单数倒装用 Puis-je",
    "*Peux-je → pouvoir [2]：第一人称单数倒装用 Puis-je",
    "*Peux-je → pouvoir [见下]",
  ]) {
    const { container } = render(<MixedGrammarText text={t} />);
    assert.equal(container.querySelector(".gram-inline-mark.is-right, .gram-right-inline"), null, t);
    assert.equal(container.querySelector("s.gram-wrong-inline")?.textContent, "Peux-je", t);
    assert.equal(container.querySelector(".gram-inline-mark.is-wrong")?.getAttribute("aria-hidden"), "true", t);
    assert.equal(container.textContent, t.replace("*", ""), t);
    cleanup();
  }
  // its own [IPA] after it: the ✓ stays, with or without Chinese around, and the [IPA] stays an IPA
  for (const [t, zh] of [
    ["*Peux-je → Puis-je [pɥiʒ]", false],
    ["不说 *Peux-je → Puis-je [pɥiʒ]。", true],
  ] as const) {
    const { container } = render(<MixedGrammarText text={t} />);
    assert.equal(container.querySelector("s.gram-wrong-inline")?.textContent, "Peux-je", t);
    assert.equal(container.querySelectorAll(".gram-inline-mark.is-right").length, 1, t);
    const right = container.querySelectorAll(".gram-right-inline");
    assert.equal(right.length, 1, t);
    assert.equal(right[0].textContent, "Puis-je", t);
    // in a Chinese text the [IPA] is set as IPA; in a French text it is left as it is
    assert.equal(container.querySelector(".gram-ipa")?.textContent ?? null, zh ? "[pɥiʒ]" : null, t);
    assert.ok(!right[0].textContent!.includes("["), t);
    assert.equal(container.textContent, t.replace("*", ""), t);
    cleanup();
  }
});

test("MixedGrammarText: a French text without Chinese pairs its wrong and right forms as a Chinese text does", () => {
  for (const [t, marked] of [
    ["*Peux-je → Puis-je", false],
    ["*Peux-je -> Puis-je", false],
    ["*Peux-je → {v:Puis-je}", true],
    ["*Peux-je → Puis-je [pɥiʒ]", false],
  ] as const) {
    const { container } = render(<MixedGrammarText text={t} />);
    assert.equal(container.querySelector("s.gram-wrong-inline")?.textContent, "Peux-je", t);
    assert.equal(container.querySelector(".gram-inline-mark.is-wrong")?.getAttribute("aria-hidden"), "true", t);
    const ok = container.querySelectorAll(".gram-inline-mark.is-right");
    assert.equal(ok.length, 1, `${t}: one ✓`);
    assert.equal(ok[0].getAttribute("aria-hidden"), "true", t);
    const right = container.querySelectorAll(".gram-right-inline");
    assert.equal(right.length, 1, t);
    assert.equal(right[0].textContent, "Puis-je", t);
    assert.equal(right[0].getAttribute("lang"), "fr", t);
    assert.equal(right[0].classList.contains("gram-fr-inline"), true, t);
    // a lone mark stays a pill: no green ground under it
    assert.equal(right[0].classList.contains("is-marked-only"), marked, t);
    if (marked) assert.ok(right[0].querySelector(".gm-pill"), t);
    // short hyphenated right form kept whole
    assert.ok(right[0].querySelector(".gram-fr-keep"), `${t}: Puis-je kept on one line`);
    // nothing else is set apart: no other French run, no IPA wrapper, the [IPA] left as it is
    assert.equal(container.querySelectorAll(".gram-fr-inline").length, 1, t);
    assert.equal(container.querySelector(".gram-ipa, .gram-code-inline"), null, t);
    assert.equal(container.textContent, t.replace("*", "").replace("{v:Puis-je}", "Puis-je"), t);
    cleanup();
  }
  // a French text with a wrong form but no arrow: no ✓, the other words untouched
  const lone = render(<MixedGrammarText text="*Peux-je ; Puis-je [pɥiʒ]" />);
  assert.equal(lone.container.querySelector(".gram-inline-mark.is-right, .gram-right-inline, .gram-fr-inline, .gram-ipa"), null);
  assert.equal(lone.container.querySelector("s.gram-wrong-inline")?.textContent, "Peux-je");
  assert.equal(lone.container.textContent, "Peux-je ; Puis-je [pɥiʒ]");
});

test("the whole atlas: the Chinese slots render with layer 0 and never show a raw mark", () => {
  const texts = data.points.flatMap((p) => [
    p.intro,
    // every rule text (the plain-text path of a client without sections)
    ...p.rules.map((r) => r.text),
    ...(p.decide ?? []),
    ...p.traps,
    ...(p.exceptions ?? []),
    ...(p.pitfalls ?? []).map((x) => x.why),
  ]);
  const { container } = render(
    <div>
      {texts.map((t, i) => (
        <p key={i}>
          <MixedGrammarText text={t} />
        </p>
      ))}
    </div>,
  );
  assertNoRawMarks(container);
  assert.ok(container.querySelectorAll("s.gram-wrong-inline").length >= 60);
  assert.ok(container.querySelectorAll(".gram-ipa").length >= 55);
  // a struck-through form is never on a soft background (no verb-pill look): never inside a pill, and a pill inside
  // it is always under .gram-wrong-inline, where the stylesheet takes the pill off (see the *{v:Peux-je} test)
  for (const s of container.querySelectorAll("s.gram-wrong-inline")) assert.equal(s.closest(".gm-pill"), null);
  for (const pill of container.querySelectorAll("s .gm-pill")) assert.ok(pill.closest("s")!.classList.contains("gram-wrong-inline"));
});

test("PitfallList: the why gets layer 0; ✗ / ✓ are named icons", () => {
  const { container } = render(<PitfallList pitfalls={[{ wrong: "Va-t'il ?", right: "Va-t-il ?", why: "不写 *Va-t'il（t' 是 te 的省音）" }]} />);
  assert.equal(container.querySelector(".gram-pf-why s.gram-wrong-inline")?.textContent, "Va-t'il");
  assert.deepEqual([...container.querySelectorAll(".gram-pf-mark")].map((x) => [x.getAttribute("role"), x.getAttribute("aria-label")]), [
    ["img", "易错写法"],
    ["img", "地道法语"],
  ]);
});

test("MixedGrammarText: a short hyphenated wrong form stays whole, a marked word in it is struck through without a pill", () => {
  const { container } = render(
    <p>
      <MixedGrammarText text="不说 *{v:Peux-je}，也不说 *Je lui pense，而说 Puis-je。" />
    </p>,
  );
  const [marked, long] = container.querySelectorAll("s.gram-wrong-inline");
  assert.equal(marked.textContent, "Peux-je");
  // the pill sits inside the struck form, inside a kept word
  const pill = marked.querySelector(".gm-pill.gm-v")!;
  assert.ok(pill);
  assert.ok(pill.closest(".gram-fr-keep"));
  // its soft background is taken off inside a wrong form (inline or in a correction block)
  const css = readFileSync(new URL("../../styles/pages-grammar-read.css", import.meta.url), "utf8");
  const rule = /\.gram-wrong-inline \.gm-pill,\s*\.gram-fix-wrong s \.gm-pill\s*\{([^}]*)\}/.exec(css);
  assert.ok(rule, "no-pill rule for marks inside a wrong form");
  assert.match(rule![1], /background:\s*none/);
  assert.match(rule![1], /padding:\s*0/);
  assert.match(rule![1], /color:\s*inherit/);
  // a long wrong sentence still wraps at its spaces: no kept span around it
  assert.equal(long.textContent, "Je lui pense");
  assert.equal(long.querySelector(".gram-fr-keep"), null);
  assert.doesNotMatch(container.textContent ?? "", /误写/);
});

test("RuleSections: a correction keeps « 、 » glued to the form before it; an untitled numbered section keeps its badge on the left", () => {
  const sections: GrammarRuleSection[] = [
    { title: "甲", blocks: [{ kind: "correction", wrong: ["cours-je", "mens-je", "prends-je"], right: "Est-ce que je… ?" }] },
    { blocks: [{ kind: "rule", text: "没有标题的一节" }] },
  ];
  const { container } = render(<RuleBody text="投影" sections={sections} compact foldReadingNotes />);
  const items = [...container.querySelectorAll(".gram-fix-w")];
  assert.deepEqual(items.map((x) => x.textContent), ["cours-je、", "mens-je、", "prends-je"]);
  assert.ok(items.slice(0, 2).every((x) => x.lastElementChild?.classList.contains("gram-fix-sep")));
  const [titled, untitled] = container.querySelectorAll("ol.gram-rule-points > li");
  assert.ok(titled.classList.contains("has-head"));
  assert.ok(!untitled.classList.contains("has-head"));
  assert.equal(untitled.querySelector(":scope > .gram-rule-step")?.textContent, "2");
  assert.equal(untitled.querySelector(":scope > .gram-rule-headrow"), null);
  assert.ok(untitled.querySelector(":scope > .gram-rule-blocks"));
});

// WordPopup imports its stylesheet: load .css as an empty module here (the build handles it for real)
register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));

test("WordPopup: a tap on the stem or on the marked ending of parl{v:ais} inside a Chinese sentence looks up « parlais »", async () => {
  const { WordPopup } = await import("../../ui/WordPopup");
  const { AtlasContext } = await import("../../atlas/context");
  const { evictingAtlas } = await import("../../test-atlas");
  const { container } = render(
    <AtlasContext.Provider value={evictingAtlas([]).atlas}>
      <WordPopup>
        <p>
          <MixedGrammarText text="未完成过去时：je parl{v:ais}，词尾 -ais 来自词干。" />
        </p>
      </WordPopup>
    </AtlasContext.Provider>,
  );
  const run = container.querySelector(".gram-fr-inline[lang='fr']")!;
  assert.equal(run.textContent, "je parlais");
  // the affix carries no lang of its own: closest("[lang]") from either text node is the outer French run
  const affix = run.querySelector(".gm-affix")!;
  assert.equal(affix.getAttribute("lang"), null);
  const stemNode = [...run.childNodes].flatMap((n) => (n.nodeType === Node.TEXT_NODE ? [n] : [...n.childNodes])).find((n) => n.textContent?.endsWith("parl"))!;
  const endingNode = affix.firstChild!;
  const doc = document as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null };
  // happy-dom keeps Range and NodeFilter on its window: lend them to the globals WordPopup reads
  const win = window as unknown as { Range: typeof Range; NodeFilter: typeof NodeFilter };
  const g = globalThis as unknown as { Range?: typeof Range; NodeFilter?: typeof NodeFilter };
  const lent = { Range: g.Range, NodeFilter: g.NodeFilter };
  g.Range = win.Range;
  g.NodeFilter = win.NodeFilter;
  const before = doc.caretRangeFromPoint;
  const rects = win.Range.prototype.getClientRects;
  win.Range.prototype.getClientRects = function () {
    return [{ left: 0, right: 200, top: 0, bottom: 40, width: 200, height: 40, x: 0, y: 0 }] as unknown as DOMRectList;
  };
  try {
    for (const [node, offset] of [
      [stemNode, stemNode.textContent!.length - 2],
      [endingNode, 1],
    ] as const) {
      doc.caretRangeFromPoint = () => {
        const r = document.createRange();
        r.setStart(node, offset);
        r.collapse(true);
        return r;
      };
      await act(async () => {
        (node.parentElement as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10 }));
        await new Promise((r) => setTimeout(r, 0));
      });
      const word = document.querySelector(".word-popup .word-popup-word");
      assert.ok(word, "popup opened");
      assert.equal(word!.textContent, "parlais");
      await act(async () => {
        (document.querySelector(".word-popup-close") as HTMLButtonElement).click();
        await new Promise((r) => setTimeout(r, 0));
      });
    }
  } finally {
    doc.caretRangeFromPoint = before;
    win.Range.prototype.getClientRects = rects;
    g.Range = lent.Range;
    g.NodeFilter = lent.NodeFilter;
  }
});

test("RuleSections: an example with a note goes one per line; a group title names its list", () => {
  assert.equal(examplesLayout({ kind: "examples", items: [{ fr: "le", note: "阳性" }] }), "lines");
  assert.equal(examplesLayout({ kind: "examples", items: ["le", "la"] }), "chips");
  const sec = (group: string, text: string): GrammarRuleSection => ({ group, blocks: [{ kind: "rule", text }] });
  const { container } = render(<RuleBody text="投影" sections={[sec("未完成过去时", "一"), sec("未完成过去时", "二"), sec("复合过去时", "三"), sec("复合过去时", "四")]} />);
  const lists = [...container.querySelectorAll("ol.gram-rule-points")];
  assert.equal(lists.length, 2);
  const names = lists.map((ol) => document.getElementById(ol.getAttribute("aria-labelledby") ?? "")?.textContent);
  assert.deepEqual(names, ["未完成过去时", "复合过去时"]);
  assert.notEqual(lists[0].getAttribute("aria-labelledby"), lists[1].getAttribute("aria-labelledby"));
});

/** The rules whose structure is derived from their text. */
const derivedRules = data.points.flatMap((p) => p.rules.flatMap((r, i) => (r.sections ? [{ id: `${p.id}#r${i}`, r }] : [])));

/** What a rendered structure shows: its visible text without the step badges, and the marks it draws, in order. */
function shown(root: Element): Shown {
  const clone = root.cloneNode(true) as Element;
  for (const n of clone.querySelectorAll(".gram-rule-step")) n.remove();
  const marks = [...clone.querySelectorAll(".gm-pill, .gm-affix")].map((el) => {
    const kind = /(?:^|\s)gm-([vpcak])(?:\s|$)/.exec(el.className)?.[1];
    assert.ok(kind, `a mark without its kind: ${el.className}`);
    return { kind: kind as Shown["marks"][number]["kind"], text: el.textContent ?? "" };
  });
  return { text: clone.textContent ?? "", marks };
}

test("proof B: every derived rule shows each leaf verbatim and in order, and draws each of its marks, nothing added or dropped", () => {
  assert.ok(derivedRules.length >= 200, `${derivedRules.length} derived rules`);
  for (const { id, r } of derivedRules) {
    const { container } = render(<RuleBody text={r.text} lead={r.lead} sections={r.sections} />);
    assert.ok(container.querySelector(".gram-rule-body.is-structured"), id);
    // the ✗ / ✓ icons and the step badges never add text a reader copies
    for (const m of container.querySelectorAll(".gram-inline-mark, .gram-pf-mark")) assert.equal(m.textContent, "", id);
    const numbers = [...container.querySelectorAll(".gram-rule-step")].map((x) => x.textContent);
    // leaf by leaf with the spaces inside each, layout only between them; every mark with its kind and body
    assert.equal(verifyRenderedBijection(r.lead, r.sections!, shown(container)), null, id);
    for (const n of container.querySelectorAll(".gram-rule-step")) n.remove();
    assert.equal(contentChars(container.textContent ?? ""), contentChars(r.text), id);
    // the step numbers shown are the circled numbers of the text
    const circled = [...r.text].flatMap((ch) => {
      const n = "①②③④⑤⑥⑦⑧".indexOf(ch);
      return n >= 0 ? [String(n + 1)] : [];
    });
    assert.ok(circled.join(",").includes(numbers.join(",")), `${id}: ${numbers} of ${circled}`);
    // every wrong form of the text is struck through, every pronunciation set soft
    const wrong = inlineTokens(r.text).filter((t) => t.kind === "wrong").length;
    assert.equal(container.querySelectorAll("s.gram-wrong-inline").length, wrong, `${id}: wrong forms`);
    const ipa = inlineTokens(r.text).filter((t) => t.kind === "ipa").length;
    assert.equal(container.querySelectorAll(".gram-ipa").length, ipa, `${id}: IPA`);
    assertNoRawMarks(container);
    assertNoBlockInParagraph(container);
    cleanup();
  }
});

test("proof B fails on a lost space, a mark shown as plain text, or a mark of the wrong kind", () => {
  const sections: GrammarRuleSection[] = [
    {
      numbered: false,
      blocks: [
        { kind: "rule", text: "复数：les {a:amis} {v:sont} là，不说 *les ami。" },
        { kind: "examples", items: ["les {a:amis}", { fr: "il {v:est}", ipa: "ilɛ", zh: "他是" }] },
      ],
    },
  ];
  const fresh = () => {
    cleanup();
    return render(<RuleBody text="投影" sections={sections} />).container;
  };
  assert.equal(verifyRenderedBijection(undefined, sections, shown(fresh())), null);
  // a real rule, too
  const art = derivedRules.find((x) => x.id === "contraction#r3")!.r;
  cleanup();
  assert.equal(verifyRenderedBijection(art.lead, art.sections!, shown(render(<RuleBody text={art.text} lead={art.lead} sections={art.sections} />).container)), null);
  // 1. « les amis » read as « lesamis »: the space before the mark dropped
  let c = fresh();
  const space = [...c.querySelectorAll(".gram-blk-rule *, .gram-blk-rule")]
    .flatMap((el) => [...el.childNodes])
    .find((n) => n.nodeType === 3 && n.textContent!.endsWith("les "))!;
  assert.ok(space, "the text before « amis »");
  space.textContent = space.textContent!.replace(/les $/u, "les");
  assert.match(verifyRenderedBijection(undefined, sections, shown(c)) ?? "", /not shown as written/);
  // 2. a mark shown as plain text: same words, one mark fewer
  c = fresh();
  const pill = c.querySelector(".gram-blk-rule .gm-v")!;
  pill.replaceWith(document.createTextNode(pill.textContent ?? ""));
  assert.equal(contentChars(shown(c).text), contentChars(shown(fresh()).text));
  c = fresh();
  c.querySelector(".gram-blk-rule .gm-v")!.replaceWith(document.createTextNode("sont"));
  assert.match(verifyRenderedBijection(undefined, sections, shown(c)) ?? "", /marks drawn/);
  // 3. a mark of the wrong kind: a verb drawn as a preposition
  c = fresh();
  const verb = c.querySelector(".gram-blk-ex .gm-v")!;
  verb.className = verb.className.replace("gm-v", "gm-p");
  assert.match(verifyRenderedBijection(undefined, sections, shown(c)) ?? "", /drawn as p « est », written as v « est »/);
  // and a word added between two leaves
  c = fresh();
  c.querySelector(".gram-blk-zh")!.before(document.createTextNode("多"));
  assert.match(verifyRenderedBijection(undefined, sections, shown(c)) ?? "", /which no leaf holds/);
});

test("plain-text fallback: a point without sections (an older grammar.json) reads every rule text as before", async () => {
  // the examples' word lookup may already be loaded by an earlier test: give it an atlas
  const { AtlasContext } = await import("../../atlas/context");
  const { evictingAtlas } = await import("../../test-atlas");
  const atlas = evictingAtlas([]).atlas;
  // All 66 shipped points are now tiered; exercise the legacy old-format rendering & plain-text fallback
  // via the frozen pre-tiered interrogation fixture (user-created points also render through this legacy path).
  const point = frozenInterrogation;
  assert.notEqual(point.format, "tiered");
  assert.ok(point.rules.filter((r) => r.sections).length >= 3);
  const bare: GrammarPoint = { ...point, rules: point.rules.map(({ lead: _lead, sections: _sections, ...r }) => r) };
  const { container } = render(
    <AtlasContext.Provider value={atlas}>
      <PointView data={frozenData} point={bare} onStart={() => {}} />
    </AtlasContext.Provider>,
  );
  assert.equal(container.querySelector(".gram-rule-body.is-structured"), null);
  bare.rules.forEach((r, i) => {
    const card = document.getElementById(`gram-sec-r${i}`)!;
    const body = card.querySelector(".gram-rule-body, .gram-rule-text")!;
    assert.ok(body, `r${i}`);
    const clone = body.cloneNode(true) as Element;
    for (const n of clone.querySelectorAll(".gram-rule-step")) n.remove();
    assert.equal(contentChars(clone.textContent ?? ""), contentChars(r.text), `r${i}`);
  });
  cleanup();
  // the same point with its derived/hand-written sections: blocks, and the same content
  const { container: structured } = render(
    <AtlasContext.Provider value={atlas}>
      <PointView data={frozenData} point={point} onStart={() => {}} />
    </AtlasContext.Provider>,
  );
  assert.ok(structured.querySelectorAll(".gram-rule-body.is-structured").length >= 3);
  assert.ok(structured.querySelector(".gram-blk-ex .gram-blk-fr[lang='fr']"));
  cleanup();
  // verify tip-note rendering on a tiered point with a derived tip note (contraction#pronoun-no-contract)
  const contraction = data.points.find((p) => p.id === "contraction")!;
  const { container: withTip } = render(
    <AtlasContext.Provider value={atlas}>
      <PointView data={data} point={contraction} section="pronoun-no-contract" onStart={() => {}} />
    </AtlasContext.Provider>,
  );
  assert.ok(withTip.querySelector(".gram-blk-note.is-tip"));
});
