import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { cleanup, render } from "@testing-library/react";
import type { Drill, GrammarData, GrammarPoint, GrammarRuleSection } from "../../lib/grammar";
import { flush, resetProgress, store } from "../../store/store";
import { RuleGlance } from "./GrammarDrills";
import { PointView } from "./GrammarViews";
import { hasChinese, inlineTokens } from "./inline-zh";
import { ExceptionItem, MixedGrammarText, PitfallList, RuleBody, ruleBodyParts, splitLeadLabel } from "./RichGrammar";

const data: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));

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

/** The blocks of a real rule of the atlas, as « lead / para / steps:n ». */
function shape(pointId: string, rule: number) {
  const point = data.points.find((p) => p.id === pointId)!;
  return ruleBodyParts(point.rules[rule].text);
}
const kinds = (blocks: ReturnType<typeof ruleBodyParts>) => blocks.map((b) => (b.kind === "steps" ? `steps:${b.steps.length}` : b.kind));

test("real rules: present r0 (structured) keeps its summary out of the last step", () => {
  const b = shape("present", 0);
  assert.deepEqual(kinds(b), ["lead", "steps:5", "para"]);
  const steps = b[1].kind === "steps" ? b[1].steps : [];
  assert.doesNotMatch(steps[4], /共同规律|规律相同/);
  assert.ok(b[2].kind === "para" && /^四类变化的共同规律：/.test(b[2].text));
});

test("real rules: conditionnel r1 does not split at « 不要和 ③ 混为一谈 »", () => {
  const b = shape("conditionnel", 1);
  assert.deepEqual(kinds(b), ["lead", "steps:4"]);
  assert.ok(b[1].kind === "steps" && /不要和 ③ 混为一谈。$/.test(b[1].steps[3]));
});

test("real rules: pc-imparfait r4 has two lists, each counted from 1", () => {
  const b = shape("pc-imparfait", 4);
  assert.deepEqual(kinds(b), ["lead", "steps:3", "lead", "steps:2"]);
  assert.ok(b[0].kind === "lead" && /未完成过去时：$/.test(b[0].text));
  assert.ok(b[1].kind === "steps" && !/复合过去时/.test(b[1].steps[2]));
  assert.deepEqual(b[2], { kind: "lead", text: "复合过去时：" });
  const { container } = render(<RuleBody text={data.points.find((p) => p.id === "pc-imparfait")!.rules[4].text} />);
  const lists = container.querySelectorAll("ol.gram-rule-points");
  assert.equal(lists.length, 2);
  assert.deepEqual([...lists].map((ol) => [...ol.querySelectorAll(".gram-rule-step")].map((x) => x.textContent)), [["1", "2", "3"], ["1", "2"]]);
});

test("real rules: partitif r1 (structured) keeps « 数量词之后 » as its own paragraph", () => {
  const b = shape("partitif", 1);
  assert.deepEqual(kinds(b), ["lead", "steps:4", "para"]);
  assert.ok(b[0].kind === "lead" && /否定：$/.test(b[0].text));
  assert.ok(b[1].kind === "steps" && !/数量词之后/.test(b[1].steps[3]));
  assert.ok(b[2].kind === "para" && /^数量词之后：/.test(b[2].text));
});

test("real rules: double-pronoms r0 is paragraphs, no broken list; place-prep r0 bold sub-heads never cut a bracket", () => {
  assert.ok(shape("double-pronoms", 0).every((b) => b.kind === "para"));
  const b = shape("place-prep", 0);
  assert.deepEqual(kinds(b), ["lead", "steps:5"]);
  const steps = b[1].kind === "steps" ? b[1].steps : [];
  assert.equal(splitLeadLabel(steps[1], 24)?.label, "阴性国家");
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
  const point = data.points.find((p) => p.id === "interrogation")!;
  assert.match(point.rules[1].formula?.join(" ") ?? "", /Puis-je/);
  assert.equal(point.rules[1].sections?.length, 4);
  const { container } = render(<PointView data={data} point={point} onStart={() => {}} />);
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
  assert.deepEqual([...contrast.querySelectorAll("li [lang='fr']")].map((x) => x.textContent), ["va-t-il ?", "va-t'en !"]);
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
  const rule = data.points.find((p) => p.id === "interrogation")!.rules[1];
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
  const point = data.points.find((p) => p.id === "interrogation")!;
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

test("MixedGrammarText: [IPA] soft, *wrong struck through and read as 误写, hyphenated forms kept whole, French keeps the body font", () => {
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
  const keep = container.querySelector(".gram-fr-keep")!;
  assert.equal(keep.textContent, "convainc-t-il");
  assert.ok(keep.querySelector(".gm-v"));
  // the word ending stays glued to its stem (an affix, no pill), and nothing French switches to lang="fr" inline
  const affix = [...container.querySelectorAll(".gm-affix")].map((x) => x.textContent);
  assert.deepEqual(affix, ["ais"]);
  assert.equal(container.querySelectorAll("[lang='fr']").length, 1);
  assert.match(container.textContent ?? "", /常标 \* 或 ʼ。$/);
  // a French text (no Chinese) is never touched
  const fr = render(<MixedGrammarText text="*Je lui pense [l]" />);
  assert.equal(fr.container.querySelector("s, .gram-ipa"), null);
});

test("the whole atlas: the Chinese slots render with layer 0 and never show a raw mark", () => {
  const texts = data.points.flatMap((p) => [
    p.intro,
    ...p.rules.filter((r) => !r.sections).map((r) => r.text),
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
  // every *wrong form and [IPA] found in these texts is drawn, one element each (structured rules are drawn by
  // RuleSections and are not among these texts)
  const found = (kind: "wrong" | "ipa") => texts.filter(hasChinese).flatMap((t) => inlineTokens(t).filter((x) => x.kind === kind)).length;
  assert.equal(found("wrong"), 21);
  assert.equal(found("ipa"), 29);
  assert.equal(container.querySelectorAll("s.gram-wrong-inline").length, found("wrong"));
  assert.equal(container.querySelectorAll(".gram-ipa").length, found("ipa"));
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

/* ---------- stage 2: twelve structured rules across levels and categories ---------- */

const STAGE2: [string, number][] = [
  ["art-gender", 0],
  ["adj-agree", 1],
  ["passe-compose", 1],
  ["pronoms-objet", 2],
  ["double-pronoms", 1],
  ["toniques", 3],
  ["comparatif", 1],
  ["mots-confondus", 4],
  ["pc-imparfait", 4],
  ["subj-indicatif", 0],
  ["accord-pp", 1],
  ["registre-inversion", 1],
];

/** Every structured rule of the atlas (stage 2, the four stage 3 batches and whatever comes after them). */
const STRUCTURED: [string, number][] = data.points.flatMap((p) => p.rules.flatMap((r, n): [string, number][] => (r.sections ? [[p.id, n]] : [])));

// (RuleBody, not the whole PointView: the lazy word popup of its example list cannot load its stylesheet here)
test("every structured rule (112) renders its sections, no raw mark, French in lang=fr, no block in a <p>", () => {
  assert.equal(STRUCTURED.length, 112);
  for (const [id, n] of STAGE2) assert.ok(STRUCTURED.some(([i, k]) => i === id && k === n), `${id} r${n}`);
  for (const [id, n] of STRUCTURED) {
    const point = data.points.find((p) => p.id === id)!;
    const r = point.rules[n];
    assert.ok(r.sections, `${id} r${n}`);
    const { container, unmount } = render(<RuleBody text={r.text} lead={r.lead} sections={r.sections} />);
    const sec = container;
    assert.ok(sec.querySelector(".gram-rule-body.is-structured"), `${id} r${n}`);
    // corrections are struck through; contrasts never are, and never show ✗ / ✓
    for (const c of sec.querySelectorAll(".gram-blk-contrast")) assert.equal(c.querySelector("s, .gram-pf-mark"), null, `${id} r${n}`);
    const struck = [...sec.querySelectorAll(".gram-rule-body .gram-fix-wrong s")].map((x) => x.textContent);
    const wrongs = point.rules[n].sections!.flatMap((s) => s.blocks.flatMap((b) => (b.kind === "correction" ? (Array.isArray(b.wrong) ? b.wrong : [b.wrong]) : [])));
    assert.deepEqual(struck, wrongs, `${id} r${n}`);
    // every French block is set in French
    for (const fr of sec.querySelectorAll(".gram-blk-ex li > .gram-blk-fr, .gram-blk-contrast .gram-blk-fr, .gram-fix-wrong s"))
      assert.equal(fr.getAttribute("lang"), "fr", `${id} r${n}`);
    assertNoBlockInParagraph(container);
    assertNoRawMarks(sec);
    unmount();
  }
});

test("stage 2: art-gender r0 keeps the dictionary « * » as plain text, its IPA soft, the homonyms as chips", () => {
  const point = data.points.find((p) => p.id === "art-gender")!;
  const r = point.rules[0];
  const { container: sec } = render(<RuleBody text={r.text} lead={r.lead} sections={r.sections} />);
  assert.equal(sec.querySelector("s"), null, "no struck-through form in art-gender r0");
  assert.ok([...sec.querySelectorAll(".gram-blk-note")].some((x) => /常标 \* 或 ʼ/.test(x.textContent ?? "")));
  const ipa = [...sec.querySelectorAll(".gram-rule-body .gram-ipa")].map((x) => x.textContent);
  for (const x of ["[z]", "[lezotɛl]", "[le aʁiko]", "[ɑ̃ o]"]) assert.ok(ipa.includes(x), x);
  // homonyms: six chips, each one pair with both genders and both meanings (never two pairs read as one row)
  const homonyms = [...sec.querySelectorAll(".gram-blk-ex")].find((c) => /un livre \/ une livre/.test(c.textContent ?? ""))!;
  assert.ok(homonyms.classList.contains("is-chips"));
  const chips = [...homonyms.querySelectorAll(":scope > ul > li")];
  assert.equal(chips.length, 6);
  assert.deepEqual(
    chips.map((li) => [li.querySelector(".gram-blk-fr")?.textContent, li.querySelector(".gram-blk-sub")?.textContent]),
    [
      ["un livre / une livre", "书 / 磅"],
      ["un tour / une tour", "一圈 / 塔"],
      ["un poste / la poste", "职位 / 邮局"],
      ["un mode / la mode", "方式 / 时尚"],
      ["un critique / une critique", "评论家 / 批评"],
      ["un mémoire / la mémoire", "学位论文 / 记忆"],
    ],
  );
  assert.equal(sec.querySelector(".gram-blk-contrast li:nth-child(3)"), null, "no contrast of six pairs left");
  // the two tables of r0 (shown after the sections) go on from the chips: un manche / la manche is only there
  const tables = (point.tables ?? []).filter((t) => t.tag === "r0");
  assert.deepEqual(tables.map((t) => t.title), ["同形异义：阴阳一换，意思全变", "哑音 h 与嘘音 h"]);
  assert.match(tables[0].rows.flat().join(" "), /manche/);
});

test("stage 2: pc-imparfait r4 renders two groups, each list counted from 1 under its title", () => {
  const rule = data.points.find((p) => p.id === "pc-imparfait")!.rules[4];
  const { container } = render(<RuleBody text={rule.text} lead={rule.lead} sections={rule.sections} />);
  assert.equal(container.querySelector(".gram-rule-lead-p:not(.gram-rule-group)")?.textContent, "两个时态还有几种常考的特殊用法。");
  assert.deepEqual([...container.querySelectorAll(".gram-rule-group")].map((x) => x.textContent), ["未完成过去时", "复合过去时"]);
  const lists = [...container.querySelectorAll("ol.gram-rule-points")];
  assert.deepEqual(lists.map((ol) => [...ol.querySelectorAll(":scope > li > .gram-rule-headrow .gram-rule-step")].map((x) => x.textContent)), [["1", "2", "3"], ["1", "2"]]);
  assert.ok(lists.every((ol) => !ol.hasAttribute("start")));
  // each group title comes right before its own list and names it for a screen reader
  for (const [k, ol] of lists.entries()) {
    const title = ol.previousElementSibling!;
    assert.equal(title.textContent, ["未完成过去时", "复合过去时"][k]);
    assert.ok(title.id, "the group title has an id");
    assert.equal(ol.getAttribute("aria-labelledby"), title.id);
    assert.equal(container.ownerDocument.getElementById(ol.getAttribute("aria-labelledby")!)?.textContent, title.textContent);
  }
  assert.notEqual(lists[0].getAttribute("aria-labelledby"), lists[1].getAttribute("aria-labelledby"));
  assertNoRawMarks(container);
});

test("stage 2: subj-indicatif r0 renders unnumbered sections (no list, no badge), contrasts for the boundaries", () => {
  const rule = data.points.find((p) => p.id === "subj-indicatif")!.rules[0];
  const { container } = render(<RuleBody text={rule.text} lead={rule.lead} sections={rule.sections} />);
  assert.equal(container.querySelector("ol, .gram-rule-step"), null);
  const secs = container.querySelectorAll("section.gram-rule-sec.is-plain");
  assert.equal(secs.length, 3);
  assert.equal(secs[0].querySelector(".gram-rule-headrow"), null);
  assert.deepEqual([...secs[0].querySelectorAll(".gram-blk-label")].map((x) => x.textContent), ["看法", "确定", "陈述、得知", "预期（多接将来时）"]);
  assert.deepEqual([...secs].slice(1).map((x) => x.querySelector(".gram-rule-subhead")?.textContent), ["也接直陈式的连词", "几个最容易错的边界"]);
  assert.equal(secs[2].querySelectorAll(".gram-blk-contrast").length, 3);
  // the « 确定 » forms stay chips like the other trigger groups, though one of them is long
  assert.ok([...secs[0].querySelectorAll(".gram-blk-ex")].every((x) => x.classList.contains("is-chips")));
  // unnumbered sections in a row are parted by a hairline
  const css = readFileSync(new URL("../../styles/pages-grammar-read.css", import.meta.url), "utf8");
  assert.match(css, /\.gram-rule-sec\.is-plain \+ \.gram-rule-sec\.is-plain\s*\{[^}]*border-top:\s*1px solid var\(--line\)/);
  assertNoRawMarks(container);
});

test("stage 2: a closing unnumbered line after a list (passe-compose r1, toniques r3, registre-inversion r1)", () => {
  for (const [id, n, list] of [
    ["passe-compose", 1, 4],
    ["toniques", 3, 2],
    ["registre-inversion", 1, 3],
  ] as const) {
    const rule = data.points.find((p) => p.id === id)!.rules[n];
    const { container, unmount } = render(<RuleBody text={rule.text} lead={rule.lead} sections={rule.sections} />);
    const body = container.querySelector(".gram-rule-body.is-structured")!;
    assert.equal(body.querySelectorAll("ol.gram-rule-points > li").length, list, id);
    const plain = body.querySelectorAll(":scope > section.gram-rule-sec.is-plain");
    assert.equal(plain.length, 1, id);
    assert.equal(plain[0].previousElementSibling?.tagName, "OL", id);
    // a list without a group title is not labelled by anything
    assert.equal(body.querySelector("ol[aria-labelledby]"), null, id);
    unmount();
  }
  // a little room between the list and the closing line
  const css = readFileSync(new URL("../../styles/pages-grammar-read.css", import.meta.url), "utf8");
  assert.match(css, /\.gram-rule-points \+ \.gram-rule-sec\.is-plain\s*\{[^}]*margin-top:\s*6px/);
});

test("RuleGlance (compact): a group title keeps its room above; the compact lead rule sets no margin", () => {
  const css = readFileSync(new URL("../../styles/pages-grammar-read.css", import.meta.url), "utf8");
  const compact = /\.gram-rule-body\.is-compact \.gram-rule-text,\s*\.gram-rule-body\.is-compact \.gram-rule-lead-p\s*\{([^}]*)\}/.exec(css);
  assert.ok(compact);
  assert.doesNotMatch(compact![1], /margin/);
  assert.match(css, /\.gram-rule-group\s*\{[^}]*margin-top:\s*4px/);
  const rule = data.points.find((p) => p.id === "pc-imparfait")!.rules[4];
  const { container } = render(<RuleBody text={rule.text} lead={rule.lead} sections={rule.sections} compact />);
  const lists = [...container.querySelectorAll(".gram-rule-body.is-compact ol.gram-rule-points")];
  assert.equal(lists.length, 2);
  for (const ol of lists) assert.equal(ol.getAttribute("aria-labelledby"), ol.previousElementSibling?.id);
});
