import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { cleanup, render } from "@testing-library/react";
import type { GrammarData } from "../../lib/grammar";
import { flush, resetProgress, store } from "../../store/store";
import { PointView } from "./GrammarViews";
import { ExceptionItem, RuleBody, ruleBodyParts, splitLeadLabel } from "./RichGrammar";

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

test("real rules: present r0 keeps its summary out of the last step", () => {
  const b = shape("present", 0);
  assert.deepEqual(kinds(b), ["lead", "steps:5", "para"]);
  const steps = b[1].kind === "steps" ? b[1].steps : [];
  assert.doesNotMatch(steps[4], /②—⑤|规律相同/);
  assert.ok(b[2].kind === "para" && /^②—⑤ 的规律相同/.test(b[2].text));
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

test("real rules: partitif r1 keeps « Ⓑ 数量词之后 » as its own paragraph", () => {
  const b = shape("partitif", 1);
  assert.deepEqual(kinds(b), ["lead", "steps:4", "para"]);
  assert.ok(b[1].kind === "steps" && !/Ⓑ/.test(b[1].steps[3]));
  assert.ok(b[2].kind === "para" && /^Ⓑ 数量词之后/.test(b[2].text));
});

test("real rules: double-pronoms r0 is paragraphs, no broken list; place-prep r0 bold sub-heads never cut a bracket", () => {
  assert.ok(shape("double-pronoms", 0).every((b) => b.kind === "para"));
  const b = shape("place-prep", 0);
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

test("interrogation: the rich explanation renders as steps, with the Puis-je table and no raw marks", () => {
  const point = data.points.find((p) => p.id === "interrogation")!;
  assert.match(point.rules[1].formula?.join(" ") ?? "", /Puis-je/);
  const { container } = render(<PointView data={data} point={point} onStart={() => {}} />);
  const r1 = document.getElementById("gram-sec-r1")!;
  assert.ok(r1);
  const steps = r1.querySelectorAll("ol.gram-rule-points > li");
  assert.equal(steps.length, 4);
  assert.match(steps[0].querySelector(".gram-rule-subhead")?.textContent ?? "", /补音 -t-/);
  assert.match(steps[1].textContent ?? "", /Puis-je/);
  assert.ok([...r1.querySelectorAll("figure.gram-table figcaption")].some((f) => /疑问倒装规则与特例速查表/.test(f.textContent ?? "")));
  assert.ok(r1.querySelectorAll(".gram-examples > li").length >= 5);
  assert.ok((point.pitfalls ?? []).some((x) => /Peux-je/.test(x.wrong) && /Puis-je/.test(x.right) && x.tag === "r1"), "the Puis-je pitfall card");
  const exc = document.getElementById("gram-sec-exceptions")!;
  assert.ok(exc.querySelector(".gram-exc-lead"));
  assertNoBlockInParagraph(container);
  assertNoRawMarks(document.querySelector(".gram-main") ?? container.ownerDocument.body);
});
