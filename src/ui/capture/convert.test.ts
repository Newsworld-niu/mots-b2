import assert from "node:assert/strict";
import { test } from "node:test";
import { compileDrill } from "../../lib/drill-compiler";
import { additionSize, draftToOverlayAddition, lessonToOverlayTexts } from "./convert";

test("a lesson becomes notes, examples and pairs; drills lose their rule tag", () => {
  const d = compileDrill({ k: "c", marked: "Il faut que tu [viennes].", options: ["viens"], g: "r0" });
  assert.ok(d.ok);
  const add = draftToOverlayAddition({
    title: "虚拟式",
    fr: "le subjonctif",
    level: "B1",
    category: "tense",
    intro: "il faut que + 虚拟式",
    motto: "意愿情感用虚拟",
    rules: [{ h: "意愿", text: "vouloir que", formula: ["vouloir que + subj."], ex: [["Je veux que tu viennes.", "我要你来。"]] }],
    traps: ["espérer que 用直陈式"],
    pitfalls: [{ wrong: "J'espère qu'il vienne.", right: "J'espère qu'il viendra.", why: "espérer" }],
    drills: [d.value],
  });
  assert.deepEqual(add.notes, ["il faut que + 虚拟式", "口诀：意愿情感用虚拟", "意愿\nvouloir que\n公式：vouloir que + subj.", "易错：\n· espérer que 用直陈式"]);
  assert.deepEqual(add.examples, [{ fr: "Je veux que tu viennes.", zh: "我要你来。" }]);
  assert.equal(add.pitfalls?.length, 1);
  assert.equal(add.drills?.length, 1);
  assert.equal(add.drills![0].g, undefined);
  assert.equal(additionSize(add), 7);
  assert.deepEqual(lessonToOverlayTexts({ intro: "", rules: [], traps: [] }), { notes: [], examples: [], pitfalls: [] });
});
