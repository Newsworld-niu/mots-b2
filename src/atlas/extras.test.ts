import assert from "node:assert/strict";
import { test } from "node:test";

import { customEntry, editedEntry } from "./merge.ts";
import { sanitizeUserData } from "../store/store.ts";
import type { Entry } from "./types.ts";

test("own collocations and 注意点 show on the card, before the atlas ones", () => {
  const c = customEntry("u-abcd1", { w: "rendez-vous", pos: "n.m.", zh: "约会", note: "复数不变：des rendez-vous", col: ["prendre rendez-vous｜预约"], created: 0 });
  assert.deepEqual(c.col, ["prendre rendez-vous｜预约"]);
  assert.equal(c.tip, "复数不变：des rendez-vous");
  const base = { id: "x", w: "avocat", col: ["avocat général｜检察官"], tip: "atlas tip", senses: [], ex: [] } as unknown as Entry;
  const e = editedEntry(base, { col: ["un avocat bien mûr｜熟透的牛油果", "avocat général｜检察官"], tip: "我的提示" });
  assert.deepEqual(e.col, ["un avocat bien mûr｜熟透的牛油果", "avocat général｜检察官"], "no repeat");
  assert.equal(e.tip, "我的提示\n\natlas tip");
});

test("collocations and tips survive a backup, and bad ones are dropped", () => {
  const out = sanitizeUserData({
    custom: { "u-abcd1": { w: "chat", zh: "猫", pos: "n.m.", col: ["chat noir｜黑猫", "chat noir｜黑猫", "｜x", 5] } },
    edits: { avocat: { col: ["avocat général｜检察官"], tip: "注意" } },
  });
  assert.deepEqual(out.custom?.["u-abcd1"].col, ["chat noir｜黑猫"]);
  assert.deepEqual(out.edits?.avocat, { col: ["avocat général｜检察官"], tip: "注意" });
});

test("anything from AI 讲解 can be put on a card and taken off again; the edit form keeps it", async () => {
  // the store saves a moment after each change: no saving in this test
  (globalThis as any).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addToCard, removeFromCard, ownParts, setWordEdit, createCustomWord, updateCustomWord } = await import("../store/decks.ts");
  const { store, sanitizeUserData } = await import("../store/store.ts");
  const own = (id: string) => ownParts(store.get().progress, id);
  const base = { id: "inferieur", w: "inférieur", uk: "", us: "", senses: [{ pos: "adj.", zh: "较低的；下级的", en: "" }], ex: [{ en: "Un étage inférieur.", zh: "下面一层。" }], col: [], fam: [], syn: ["bas"], ant: [], tip: "词库的提示", cefr: "B1", topic: "", m: 0 };

  for (const id of ["inferieur", createCustomWord({ w: "de manière effective", pos: "loc.", zh: "有效地" })]) {
    assert.equal(addToCard(id, { sense: { pos: "adj.", zh: "下方的；下部的" } }), true);
    assert.equal(addToCard(id, { sense: { pos: "adj.", zh: "下方的；下部的" } }), false, "not twice");
    assert.equal(addToCard(id, { ex: { fr: "La température sera inférieure à zéro.", zh: "气温将低于零度。" } }), true);
    assert.equal(addToCard(id, { syn: "moindre (较小的)" }), true);
    assert.equal(addToCard(id, { ant: "supérieur (较高的)" }), true);
    assert.equal(addToCard(id, { fam: "infériorité (劣势)" }), true);
    assert.equal(addToCard(id, { col: "inférieur à｜低于" }), true);
    assert.equal(addToCard(id, { tip: "比较用 à，不用 que" }), true);
    assert.equal(addToCard(id, { tip: "第二条" }), true);
    assert.deepEqual(own(id).syn, ["moindre (较小的)"]);
    assert.equal(own(id).tip, "比较用 à，不用 que\n第二条");
  }

  // an atlas word shows them after its own text; the learner's 注意点 comes first
  const e = editedEntry(base, store.get().progress.edits!.inferieur);
  assert.deepEqual(e.senses.map((s) => s.zh), ["较低的；下级的", "下方的；下部的"]);
  assert.deepEqual(e.syn, ["bas", "moindre (较小的)"]);
  assert.deepEqual(e.ant, ["supérieur (较高的)"]);
  assert.deepEqual(e.fam, ["infériorité (劣势)"]);
  assert.equal(e.ex[0].en, "La température sera inférieure à zéro.");
  assert.ok(e.tip.startsWith("比较用 à，不用 que\n第二条"));

  // saving the edit form (which shows only gloss, examples, collocations and 注意点) keeps the rest
  setWordEdit("inferieur", { zh: "低的", ex: own("inferieur").ex, col: own("inferieur").col, tip: own("inferieur").tip });
  assert.deepEqual(own("inferieur").senses, [{ pos: "adj.", zh: "下方的；下部的" }]);
  const cid = Object.keys(store.get().progress.custom!)[0];
  updateCustomWord(cid, { w: "de manière effective", pos: "loc.", zh: "切实地", ex: own(cid).ex, col: own(cid).col, note: own(cid).tip });
  assert.deepEqual(own(cid).fam, ["infériorité (劣势)"]);
  assert.deepEqual(customEntry(cid, store.get().progress.custom![cid]).senses.map((s) => s.zh), ["切实地", "下方的；下部的"]);

  // and a backup keeps them
  const back = sanitizeUserData(JSON.parse(JSON.stringify(store.get().progress)));
  assert.deepEqual(back.edits!.inferieur.ant, ["supérieur (较高的)"]);
  assert.deepEqual(back.custom![cid].senses, [{ pos: "adj.", zh: "下方的；下部的" }]);

  // each can be taken off, by the French alone
  for (const id of ["inferieur", cid]) {
    removeFromCard(id, { sense: "下方的；下部的" });
    removeFromCard(id, { ex: "La température sera inférieure à zéro." });
    removeFromCard(id, { syn: "moindre" });
    removeFromCard(id, { ant: "supérieur (较高的)" });
    removeFromCard(id, { fam: "infériorité" });
    removeFromCard(id, { col: "inférieur à" });
    removeFromCard(id, { tip: "比较用 à，不用 que" });
    const o = own(id);
    assert.deepEqual([o.senses, o.ex, o.syn, o.ant, o.fam, o.col, o.tip], [undefined, undefined, undefined, undefined, [], undefined, "第二条"]);
  }
  removeFromCard("inferieur", { tip: "第二条" });
  assert.deepEqual(store.get().progress.edits?.inferieur, { zh: "低的", fam: [] });
});

test("one of the atlas's own meanings can be taken off a card and brought back; the last meaning stays", async () => {
  (globalThis as any).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addToCard, hideSense, restoreSenses, dropMainSense, createCustomWord } = await import("../store/decks.ts");
  const { store, sanitizeUserData } = await import("../store/store.ts");
  const { editedRef } = await import("./merge.ts");
  const base = { id: "aller", w: "aller", uk: "", us: "", senses: [{ pos: "v.", zh: "去", en: "" }, { pos: "v.", zh: "过得", en: "" }], ex: [], col: [], fam: [], syn: [], ant: [], tip: "", cefr: "A1", topic: "", m: 0 };
  const ref = { id: "aller", word: "aller", zh: "去", ipa: "", cefr: 0, topic: 0, media: 0, order: 0, more: ["过得"] };
  const edit = () => store.get().progress.edits!.aller;
  const zh = () => editedEntry(base, edit()).senses.map((s) => s.zh);

  addToCard("aller", { sense: { pos: "v.", zh: "前往" } });
  hideSense("aller", 0);
  assert.deepEqual(zh(), ["过得", "前往"]);
  // the word list and the questions show the same first meaning as the card
  assert.deepEqual([editedRef(ref, edit()).zh, editedRef(ref, edit()).more], ["过得", ["前往"]]);
  // the atlas position stays known after the first one is gone
  hideSense("aller", editedEntry(base, edit()).senses[0].n!);
  assert.deepEqual(zh(), ["前往"]);
  assert.deepEqual(sanitizeUserData(JSON.parse(JSON.stringify(store.get().progress))).edits!.aller.hide, [0, 1]);
  restoreSenses("aller");
  assert.deepEqual(zh(), ["去", "过得", "前往"]);
  // everything taken off: the atlas's own meanings stay rather than an empty card
  assert.deepEqual(editedEntry(base, { hide: [0, 1] }).senses.map((s) => s.zh), ["去", "过得"]);
  assert.equal(editedRef(ref, { hide: [0, 1] }).zh, "去");

  // an own word: the next meaning takes the place of the first
  const id = createCustomWord({ w: "turbulence", pos: "n.f.", zh: "气流颠簸", senses: [{ pos: "n.f.", zh: "动荡" }] });
  dropMainSense(id);
  const c = store.get().progress.custom![id];
  assert.deepEqual([c.zh, c.senses], ["动荡", undefined]);
  dropMainSense(id);
  assert.equal(store.get().progress.custom![id].zh, "动荡", "the only meaning is kept");
});

test("bundled content can be deleted completely and stays deleted after saving and backup", async () => {
  (globalThis as any).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { store, sanitizeUserData, emptyProgress } = await import("../store/store.ts");
  const { removeFromCard, setWordEdit, addToCard } = await import("../store/decks.ts");
  store.progress(()=>emptyProgress("t"));
  const base = { id:"etre",w:"être",m:0,senses:[{pos:"v.",zh:"是",en:""}],ex:[],col:["être en retard｜迟到"],syn:["exister"],ant:["disparaître"],fam:["étant"],tip:"原有提示" } as unknown as Entry;
  let shown=base;
  for (const key of ["col","syn","ant","fam","tip"] as const) {
    const value=key==="tip" ? shown.tip : shown[key][0];
    removeFromCard("etre",{[key]:value},shown);
    shown=editedEntry(base,store.get().progress.edits!.etre);
  }
  assert.deepEqual([shown.col,shown.syn,shown.ant,shown.fam,shown.tip],[[],[],[],[],""]);
  const backup=sanitizeUserData(JSON.parse(JSON.stringify(store.get().progress)));
  setWordEdit("etre",{...backup.edits!.etre,zh:"存在"});
  shown=editedEntry(base,store.get().progress.edits!.etre);
  assert.deepEqual([shown.col,shown.syn,shown.ant,shown.fam,shown.tip],[[],[],[],[],""]);
  addToCard("etre",{col:"être prêt｜准备好了"});
  shown=editedEntry(base,store.get().progress.edits!.etre);
  assert.deepEqual(shown.col,["être prêt｜准备好了"]);
  assert.equal(shown.senses[0].zh,"存在");
});

test("putting something on an atlas card keeps the atlas's own family; a family word is added to it", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addToCard, removeFromCard, setWordEdit } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const base = { id: "visite-f", w: "visite", uk: "", us: "", senses: [{ pos: "n.f.", zh: "参观；拜访", en: "" }], ex: [], col: [], fam: ["visiteur｜访客", "revisiter｜重访"], syn: [], ant: [], tip: "", cefr: "A2", topic: "", m: 0 } as unknown as Entry;
  const edit = () => store.get().progress.edits?.["visite-f"];
  const shown = () => (edit() ? editedEntry(base, edit()!) : base);

  assert.equal(addToCard("visite-f", { ex: { fr: "Je rends visite à ma tante.", zh: "我去看望姑妈。" } }, shown()), true);
  assert.equal(addToCard("visite-f", { sense: { pos: "n.f.", zh: "访问" } }, shown()), true);
  assert.equal(addToCard("visite-f", { col: "rendre visite à｜拜访" }), true);
  assert.equal(addToCard("visite-f", { tip: "注意：visiter 只接地点" }), true);
  assert.equal("fam" in edit()!, false, "no family stored: the atlas's own is not cleared");
  assert.deepEqual(shown().fam, ["visiteur｜访客", "revisiter｜重访"]);

  // taking another item off keeps it too
  removeFromCard("visite-f", { col: "rendre visite à" });
  assert.equal("fam" in edit()!, false);

  // a family word from AI 讲解 joins the atlas's own (the card shown is the base)
  assert.equal(addToCard("visite-f", { fam: "visiter (参观)" }, shown()), true);
  assert.deepEqual(edit()!.fam, ["visiteur｜访客", "revisiter｜重访", "visiter (参观)"]);
  assert.equal(addToCard("visite-f", { fam: "visiteur (访客)" }, shown()), false, "already in the family");
  assert.deepEqual(shown().fam, ["visiteur｜访客", "revisiter｜重访", "visiter (参观)"]);

  // an explicit empty family (the learner took the last one off in the form) stays empty
  setWordEdit("visite-f", { ...edit(), fam: [] });
  addToCard("visite-f", { tip: "第二条" });
  assert.deepEqual(edit()!.fam, []);
  assert.deepEqual(shown().fam, []);
  resetProgress();
});

test("adding to a full atlas family is refused (12 at most, the atlas's own counted)", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addToCard } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const fam = Array.from({ length: 12 }, (_, i) => `mot${i}｜词${i}`);
  const base = { id: "plein", w: "plein", senses: [{ pos: "adj.", zh: "满的", en: "" }], ex: [], col: [], fam, syn: [], ant: [], tip: "", cefr: "A1", topic: "", m: 0 } as unknown as Entry;
  assert.equal(addToCard("plein", { fam: "pleinement (完全地)" }, base), false);
  assert.equal(store.get().progress.edits?.plein, undefined, "nothing stored");
  resetProgress();
});

const EXPLAIN = {
  summary: "SUMMARY-MARK 指度假的人，常用复数 les vacanciers。",
  senses: [
    { pos: "n.m.", zh: "度假者", explain: "EXPLAIN-MARK 多用复数。", example: "Les vacanciers arrivent.", exampleZh: "度假的人来了。" },
    { pos: "adj.", zh: "度假的", explain: "", example: "", exampleZh: "" },
  ],
  synonyms: [{ fr: "touriste", zh: "游客", diff: "DIFF-MARK 强调观光。" }],
  antonyms: [{ fr: "travailleur", zh: "劳动者" }],
  collocations: [{ fr: "afflux de vacanciers", zh: "度假人群涌入" }],
  tips: ["阴性：vacancière。"],
  family: [{ fr: "vacances", zh: "假期" }],
};

test("一键 / 全部加到卡片: every part of the explanation goes on the card, prose as lead-labelled 注意点 lines", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { applyExplanationToCard, extractExplanationItems, ownParts, createCustomWord } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const items = extractExplanationItems(EXPLAIN);
  assert.deepEqual(items.filter((x) => x.tip).map((x) => x.tip), [
    "小结：SUMMARY-MARK 指度假的人，常用复数 les vacanciers。",
    "阴性：vacancière。",
    "用法：度假者 — EXPLAIN-MARK 多用复数。",
    "辨析：touriste — DIFF-MARK 强调观光。",
  ]);
  const base = { id: "vacancier", w: "vacancier", senses: [{ pos: "n.m.", zh: "度假的人", en: "" }], ex: [{ en: "Un vacancier.", zh: "一个度假者。" }], col: [], fam: ["vacances｜假期"], syn: [], ant: [], tip: "词库的提示", cefr: "B1", topic: "", m: 0 } as unknown as Entry;

  for (const id of ["vacancier", createCustomWord({ w: "vacancier", pos: "n.m.", zh: "度假的人" })]) {
    const shown = id === "vacancier" ? base : undefined;
    const plan = applyExplanationToCard(id, shown ?? ({ ...base, id, fam: [] } as Entry), EXPLAIN);
    const o = ownParts(store.get().progress, id);
    assert.deepEqual(o.senses?.map((s) => s.zh), ["度假者", "度假的"]);
    assert.deepEqual(o.ex, [{ fr: "Les vacanciers arrivent.", zh: "度假的人来了。" }]);
    assert.deepEqual(o.col, ["afflux de vacanciers｜度假人群涌入"]);
    assert.deepEqual(o.syn, ["touriste (游客)"]);
    assert.deepEqual(o.ant, ["travailleur (劳动者)"]);
    for (const mark of ["SUMMARY-MARK", "EXPLAIN-MARK", "DIFF-MARK", "阴性：vacancière。"]) assert.ok(o.tip?.includes(mark), mark);
    if (id === "vacancier") {
      assert.equal(o.fam, undefined, "vacances is the atlas's own family already: nothing stored, the family kept");
      assert.equal(plan.alreadyPresent, 1);
    } else assert.deepEqual(o.fam, ["vacances (假期)"]);
    assert.equal(plan.skippedFull, 0);
    assert.equal(plan.added, id === "vacancier" ? 10 : 11, "2 meanings, 1 example, 1 collocation, 1 near, 1 opposite, (1 family), 4 注意点 lines");
  }
  resetProgress();
});

test("全部加到卡片 twice: the second time stores nothing and tells no one (no emit, no save)", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { applyExplanationToCard } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const base = { id: "vacancier", w: "vacancier", senses: [{ pos: "n.m.", zh: "度假的人", en: "" }], ex: [], col: [], fam: [], syn: [], ant: [], tip: "", cefr: "B1", topic: "", m: 0 } as unknown as Entry;
  assert.ok(applyExplanationToCard("vacancier", base, EXPLAIN).added > 0);
  const before = store.get().progress;
  let calls = 0;
  const off = store.subscribe(() => calls++);
  const shown = editedEntry(base, before.edits!.vacancier);
  const again = applyExplanationToCard("vacancier", shown, EXPLAIN);
  off();
  assert.equal(again.added, 0);
  assert.equal(calls, 0, "nothing emitted, nothing scheduled to save");
  assert.equal(store.get().progress, before, "the same progress object");
  resetProgress();
});

test("全部加到卡片 keeps what is there: example order, source and span, hidden senses; full parts are said, short lines still fit", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addManyToCard, planAddItems, setWordEdit } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  setWordEdit("plein", { ex: [{ fr: "Le verre est plein.", zh: "杯子满了。", src: "tatoeba", hl: [12, 17] }], hide: [1], hideEx: [0], tip: "A".repeat(990) });
  const plan = addManyToCard("plein", [{ ex: { fr: "Il est plein.", zh: "他满了。" } }, { tip: "这一行太长了不会被截断" }, { tip: "短" }]);
  const e = store.get().progress.edits!.plein;
  assert.deepEqual(e.ex, [{ fr: "Le verre est plein.", zh: "杯子满了。", src: "tatoeba", hl: [12, 17] }, { fr: "Il est plein.", zh: "他满了。" }]);
  assert.deepEqual([e.hide, e.hideEx], [[1], [0]]);
  assert.equal(e.tip, `${"A".repeat(990)}\n短`, "the long line is left out whole, the short one fits");
  assert.deepEqual([plan.added, plan.skippedFull], [2, 1]);

  // whole lines only: a short point inside a longer line is not « already there »
  const p2 = planAddItems({ tip: "注意：不要和 vacant 混淆" }, undefined, [{ tip: "vacant" }], true);
  assert.equal(p2.added, 1);
  // full lists
  const full = planAddItems({ col: Array.from({ length: 8 }, (_, i) => `c${i}`) }, undefined, [{ col: "autre｜别的" }], true);
  assert.deepEqual([full.added, full.skippedFull], [0, 1]);
  // a deleted own word gets nothing
  assert.equal(addManyToCard("u-gone12", [{ tip: "x" }]).added, 0);
  assert.equal(store.get().progress.custom?.["u-gone12"], undefined);
  resetProgress();
});

test("an explanation read back or answered is cleaned: bad lines dropped, missing strings empty, nothing at all is null", async () => {
  const { normalizeExplanation } = await import("../ai/tasks/lexicon.ts");
  assert.equal(normalizeExplanation(null), null);
  assert.equal(normalizeExplanation("x"), null);
  assert.equal(normalizeExplanation({ summary: " ", senses: [{ zh: "" }], tips: [3, null] }), null);
  const d = normalizeExplanation({ summary: " 小结 ", senses: [{ zh: " 意思 ", pos: 5 }, null, "x"], synonyms: [{ fr: "a" }, { zh: "无法语" }], tips: ["  要点 ", 7], family: "nope" })!;
  assert.equal(d.summary, "小结");
  assert.deepEqual(d.senses, [{ pos: "", zh: "意思", explain: "", example: "", exampleZh: "" }]);
  assert.deepEqual(d.synonyms, [{ fr: "a", zh: "", diff: "" }]);
  assert.deepEqual(d.tips, ["要点"]);
  assert.deepEqual([d.antonyms, d.collocations, d.family], [[], [], []]);
  // summary only is an explanation too
  assert.deepEqual(normalizeExplanation({ summary: "只有小结" })?.summary, "只有小结");
});

test("one matching rule for a single item, the batch and removal: loose meanings, cut lengths, points on one line, « 小结: »", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addManyToCard, cardItemPresence, extractExplanationItems, ownParts, planAddItems, removeFromCard } = await import("../store/decks.ts");
  const { normalizeExplanation } = await import("../ai/tasks/lexicon.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const own = () => ownParts(store.get().progress, "plein");

  // a point over several lines is one point: joined when read, so single and batch write the same line
  const d = normalizeExplanation({ summary: "小结: 满的", tips: ["甲\n乙"] })!;
  assert.deepEqual(d.tips, ["甲 乙"]);
  assert.deepEqual(extractExplanationItems(d).map((x) => x.tip), ["小结：满的", "甲 乙"], "« 小结: » with a half-width colon is not labelled twice");
  assert.deepEqual(extractExplanationItems({ ...d, summary: "小结：满的" }).map((x) => x.tip)[0], "小结：满的");
  addManyToCard("plein", [{ tip: d.tips[0] }]);
  assert.equal(addManyToCard("plein", extractExplanationItems(d)).added, 1, "only the summary is new");
  assert.deepEqual(own().tip?.split("\n"), ["甲 乙", "小结：满的"]);
  assert.deepEqual(cardItemPresence(own(), undefined, { tip: "甲\n乙" }), { mine: true, card: false });
  removeFromCard("plein", { tip: "甲\n乙" });
  assert.deepEqual(own().tip?.split("\n"), ["小结：满的"]);
  // a raw point over several lines given to the store directly is the same one line, never split into two
  assert.equal(addManyToCard("plein", [{ tip: "甲\n乙" }]).added, 1);
  assert.deepEqual(own().tip?.split("\n"), ["小结：满的", "甲 乙"]);
  assert.equal(addManyToCard("plein", [{ tip: "甲 乙" }]).added, 0, "the same point either way");
  removeFromCard("plein", { tip: "甲 乙" });
  assert.deepEqual(own().tip?.split("\n"), ["小结：满的"]);

  // meanings: half- and full-width semicolons, spaces, case are one meaning, both ways
  addManyToCard("plein", [{ sense: { pos: "adj.", zh: "满的；充满的" } }]);
  assert.deepEqual(cardItemPresence(own(), undefined, { sense: { pos: "adj.", zh: "满的; 充满的" } }), { mine: true, card: false });
  assert.equal(planAddItems(own(), undefined, [{ sense: { pos: "adj.", zh: "满的;充满的" } }], true).alreadyPresent, 1);
  removeFromCard("plein", { sense: "满的;充满的" });
  assert.deepEqual(own().senses ?? [], []);

  // too long: stored cut, then found and removed by what was clicked
  const longEx = "Il est plein ".repeat(40);
  const longZh = "满".repeat(320);
  const longRel = `plein-${"x".repeat(110)} (很长的解释)`;
  const longCol = `${"y".repeat(120)}｜搭配`;
  addManyToCard("plein", [{ ex: { fr: longEx, zh: "" } }, { sense: { pos: "", zh: longZh } }, { syn: longRel }, { col: longCol }]);
  assert.equal(own().ex?.[0].fr.length, 400);
  assert.equal(own().senses?.[0].zh.length, 300);
  for (const item of [{ ex: { fr: longEx, zh: "" } }, { sense: { pos: "", zh: longZh } }, { syn: longRel }, { col: longCol }])
    assert.deepEqual(cardItemPresence(own(), undefined, item), { mine: true, card: false }, Object.keys(item)[0]);
  removeFromCard("plein", { ex: longEx, sense: longZh, syn: longRel, col: longCol });
  assert.deepEqual([own().ex ?? [], own().senses ?? [], own().syn ?? [], own().col ?? []], [[], [], [], []]);

  // shown on the card anyway (the atlas's own): card, not mine
  const shown = { id: "plein", w: "plein", senses: [{ pos: "adj.", zh: "满的", en: "" }], ex: [{ en: "C'est plein.", zh: "" }], col: ["à plein temps｜全职"], fam: [], syn: [], ant: [], tip: "注意\n第二点", cefr: "B1", topic: "", m: 0 } as unknown as Entry;
  assert.deepEqual(cardItemPresence({}, shown, { col: "à plein temps" }), { mine: false, card: true });
  assert.deepEqual(cardItemPresence({}, shown, { tip: "第二点" }), { mine: false, card: true });
  assert.deepEqual(cardItemPresence({}, shown, { tip: "第二" }), { mine: false, card: false }, "whole lines only");
  assert.deepEqual(cardItemPresence({}, shown, { ex: { fr: " c'est PLEIN. ", zh: "" } }), { mine: false, card: true });
  resetProgress();
});

test("× takes one item off, never two: meanings told apart by part of speech and punctuation, the rest by their exact text first", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { ownParts, removeFromCard, setWordEdit, createCustomWord, updateCustomWord } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const edit = () => store.get().progress.edits?.["travail"];

  // two meanings the edit form keeps apart (other part of speech, half- vs full-width semicolon): × on one leaves the other
  setWordEdit("travail", { senses: [{ pos: "n.", zh: "甲;乙" }, { pos: "v.", zh: "甲；乙" }] });
  removeFromCard("travail", { sense: "甲;乙" });
  assert.deepEqual(edit()?.senses, [{ pos: "v.", zh: "甲；乙" }]);
  removeFromCard("travail", { sense: "甲；乙" });
  assert.deepEqual(edit()?.senses ?? [], []);

  // the same Chinese under two parts of speech: named with its part of speech, that one goes
  setWordEdit("travail", { senses: [{ pos: "n.", zh: "工作" }, { pos: "v.", zh: "工作" }] });
  removeFromCard("travail", { sense: { pos: "v.", zh: "工作" } });
  assert.deepEqual(edit()?.senses, [{ pos: "n.", zh: "工作" }]);
  // named only by the Chinese: one of them, not both
  setWordEdit("travail", { senses: [{ pos: "n.", zh: "工作" }, { pos: "v.", zh: "工作" }] });
  removeFromCard("travail", { sense: "工作" });
  assert.equal(edit()?.senses?.length, 1);

  // the AI panel's loose match still works when only that one meaning is there
  setWordEdit("travail", { senses: [{ pos: "adj.", zh: "满的；充满的" }] });
  removeFromCard("travail", { sense: "满的;充满的" });
  assert.deepEqual(edit()?.senses ?? [], []);
  setWordEdit("travail", { senses: [{ pos: "adj.", zh: "满的；充满的" }] });
  removeFromCard("travail", { sense: { pos: "", zh: "满的; 充满的" } });
  assert.deepEqual(edit()?.senses ?? [], []);

  // related words and collocations: the exact one first, then the first with that French
  setWordEdit("travail", { syn: ["boulot (活儿)", "Boulot"], col: ["au travail｜在工作", "au travail"], tip: "甲\n乙", ex: [{ fr: "Au travail !", zh: "" }, { fr: "au travail !", zh: "" }] });
  removeFromCard("travail", { syn: "Boulot", col: "au travail", ex: "au travail !", tip: "乙" });
  assert.deepEqual([edit()?.syn, edit()?.col, edit()?.ex?.map((x) => x.fr), edit()?.tip], [["boulot (活儿)"], ["au travail｜在工作"], ["Au travail !"], "甲"]);
  removeFromCard("travail", { syn: "boulot" });
  assert.deepEqual(edit()?.syn ?? [], []);

  // nothing named is there: nothing stored at all
  const before = store.get().progress;
  removeFromCard("travail", { sense: "没有这个", syn: "rien" });
  assert.equal(store.get().progress, before);

  // an own word: the same, one meaning at a time
  const id = createCustomWord({ w: "boulot", pos: "n.m.", zh: "活儿" });
  updateCustomWord(id, { ...store.get().progress.custom![id], senses: [{ pos: "n.", zh: "工作" }, { pos: "v.", zh: "工作" }] });
  removeFromCard(id, { sense: { pos: "n.", zh: "工作" } });
  assert.deepEqual(ownParts(store.get().progress, id).senses, [{ pos: "v.", zh: "工作" }]);
  resetProgress();
});

test("a related word too long is cut in its hint, never in its brackets: one French head when shown, added, matched and removed", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addManyToCard, cardItemPresence, cleanRelated, headOf, ownParts, planAddItems, removeFromCard, setWordEdit } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const own = () => ownParts(store.get().progress, "lieu");
  const long = `lieu (${"译".repeat(120)})`;

  // cleaning: at most 120, brackets closed, the French head unchanged, cleaning twice changes nothing
  const c = cleanRelated(long)!;
  assert.ok(c.length <= 120);
  assert.ok(c.endsWith(")") && c.startsWith("lieu ("));
  assert.equal(headOf(c), "lieu");
  assert.equal(cleanRelated(c), c);
  assert.equal(cleanRelated("  lieu (地方) "), "lieu (地方)", "short ones as they are");
  assert.equal(cleanRelated(`lieu（${"译".repeat(200)}）`)?.endsWith("）"), true, "full-width brackets too");
  // a French head too long for even one character of hint: the French alone, no unclosed bracket
  const longHead = `${"m".repeat(118)} (地方)`;
  assert.equal(cleanRelated(longHead), "m".repeat(118));
  assert.equal(cleanRelated(`${"m".repeat(130)} (地方)`), "m".repeat(120));
  assert.equal(headOf(cleanRelated(longHead)!), headOf(longHead));
  // « fr｜中文 »: the hint cut, no lone « ｜ »
  const bar = cleanRelated(`lieu｜${"译".repeat(200)}`)!;
  assert.ok(bar.length <= 120 && bar.startsWith("lieu｜") && headOf(bar) === "lieu");
  assert.equal(cleanRelated(`${"m".repeat(119)}｜地方`), "m".repeat(119));
  assert.equal(cleanRelated(`${"m".repeat(125)}｜地方`), "m".repeat(120));
  assert.equal(cleanRelated(bar), bar);
  assert.equal(cleanRelated("lieu｜"), "lieu");
  assert.equal(cleanRelated("   "), null);

  // already on the card as « lieu (地方) »: the long one is the same word, for the plan, the button and the batch
  setWordEdit("lieu", { syn: ["lieu (地方)"] });
  const plan = planAddItems(own(), undefined, [{ syn: long }], true);
  assert.deepEqual([plan.added, plan.alreadyPresent], [0, 1]);
  assert.deepEqual(cardItemPresence(own(), undefined, { syn: long }), { mine: true, card: false });
  assert.equal(addManyToCard("lieu", [{ syn: long }]).added, 0);
  assert.deepEqual(own().syn, ["lieu (地方)"]);

  // on an empty card: stored cut and closed, then « lieu (地方) » is not added twice, and either name takes it off
  for (const name of ["lieu", "lieu (地方)"]) {
    resetProgress();
    assert.equal(addManyToCard("lieu", [{ syn: long }]).added, 1);
    const kept = own().syn![0];
    assert.ok(kept.length <= 120 && kept.endsWith(")") && headOf(kept) === "lieu");
    assert.equal(addManyToCard("lieu", [{ syn: "lieu (地方)" }]).added, 0);
    removeFromCard("lieu", { syn: name });
    assert.deepEqual(own().syn ?? [], [], name);
  }

  // the edit form's save cleans the same way (a long one typed or kept from before)
  resetProgress();
  setWordEdit("lieu", { fam: [long, `lieu｜${"译".repeat(200)}`] });
  const fam = store.get().progress.edits?.["lieu"]?.fam ?? [];
  assert.ok(fam.every((x) => x.length <= 120 && headOf(x) === "lieu"));
  assert.ok(fam[0].endsWith(")"));
  resetProgress();
});

test("× on an atlas card takes one line off, never two; naming what is not on the card stores nothing", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { removeFromCard } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  resetProgress();
  const base = { id: "jia", w: "jia", m: 0, senses: [{ pos: "n.m.", zh: "甲", en: "" }], ex: [], col: ["a｜1", "b｜2"], syn: ["x"], ant: [], fam: [], tip: "甲\n甲\n乙" } as unknown as Entry;
  removeFromCard("jia", { tip: "甲" }, base);
  let shown = editedEntry(base, store.get().progress.edits!.jia);
  assert.equal(shown.tip, "甲\n乙");
  removeFromCard("jia", { col: "a｜1" }, shown);
  shown = editedEntry(base, store.get().progress.edits!.jia);
  assert.deepEqual(shown.col, ["b｜2"]);
  assert.equal(shown.tip, "甲\n乙", "the 注意点 left as it was");
  removeFromCard("jia", { tip: "  乙 " }, shown);
  shown = editedEntry(base, store.get().progress.edits!.jia);
  assert.equal(shown.tip, "甲", "a line named with spaces around it");

  resetProgress();
  const before = store.get().progress;
  for (const rm of [{ tip: "丙" }, { col: "c｜3" }, { syn: "y" }, { ant: "z" }, { fam: "w" }]) removeFromCard("jia", rm, base);
  assert.equal(store.get().progress, before, "nothing stored");
  assert.equal(store.get().progress.edits?.jia?.replaceContent, undefined);
  resetProgress();
});

test("two own examples with the same French: × on the second takes the second off; by its French alone (AI 讲解) the first", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { removeFromCard, setWordEdit, createCustomWord, updateCustomWord, ownParts } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  const two = [{ fr: "Bonjour !", zh: "您好！" }, { fr: "Bonjour !", zh: "早上好！" }];
  for (const kind of ["atlas", "own"] as const) {
    resetProgress();
    const id = kind === "atlas" ? "bonjour" : createCustomWord({ w: "bonjour", pos: "interj.", zh: "你好", ex: two });
    const reset = () => (kind === "atlas" ? setWordEdit(id, { ex: two }) : updateCustomWord(id, { w: "bonjour", pos: "interj.", zh: "你好", ex: two }));
    const ex = () => ownParts(store.get().progress, id).ex;
    reset();
    assert.deepEqual(ex(), two, kind);
    removeFromCard(id, { ex: { ...two[1], index: 1 } });
    assert.deepEqual(ex(), [two[0]], `${kind}: the second goes`);

    reset();
    removeFromCard(id, { ex: { ...two[1], index: 0 } });
    assert.deepEqual(ex(), [two[0]], `${kind}: found by its French and Chinese when the place holds another`);

    reset();
    removeFromCard(id, { ex: "Bonjour !" });
    assert.deepEqual(ex(), [two[1]], `${kind}: by the French alone, the first`);

    const before = store.get().progress;
    removeFromCard(id, { ex: { fr: "Salut !", zh: "嗨", index: 0 } });
    assert.equal(store.get().progress, before, `${kind}: an example not on the card stores nothing`);
  }
  resetProgress();
});

test("× on an atlas item of a card fuller than a part may be stored: nothing is lost, nothing changes, the full parts are named", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addManyToCard, removeFromCard } = await import("../store/decks.ts");
  const { store, resetProgress, MAX_TIP } = await import("../store/store.ts");
  const base = { id: "plein2", w: "plein", uk: "", us: "", m: 0, senses: [{ pos: "adj.", zh: "满的", en: "" }], ex: [], col: ["en plein air｜在户外"], syn: ["rempli"], ant: ["vide"], fam: ["plénitude"], tip: "词库提示", cefr: "A2", topic: "" } as unknown as Entry;
  const edit = () => store.get().progress.edits?.plein2;
  const shown = () => (edit() ? editedEntry(base, edit()!) : base);
  const own12 = Array.from({ length: 12 }, (_, i) => `syn${i + 1}`);

  // 1 atlas near word + 12 own: taking the atlas note off would store 13 near words
  resetProgress();
  assert.equal(addManyToCard("plein2", own12.map((syn) => ({ syn })), shown()).added, 12);
  assert.equal(shown().syn.length, 13);
  let before = store.get().progress;
  assert.deepEqual(removeFromCard("plein2", { tip: "词库提示" }, shown()), { removed: false, blockedBy: ["syn"] });
  assert.equal(store.get().progress, before, "nothing stored");
  assert.equal(edit()?.replaceContent, undefined);
  assert.equal(shown().syn.at(-1), "syn12", "the 12th own near word is kept");
  assert.equal(shown().tip, "词库提示");

  // an own near word comes off its own list: the card is not replaced, nothing else changes
  assert.deepEqual(removeFromCard("plein2", { syn: "syn12" }, shown()), { removed: true });
  assert.equal(edit()?.replaceContent, undefined);
  assert.deepEqual(shown().syn, ["rempli", ...own12.slice(0, 11)]);
  assert.equal(shown().tip, "词库提示");
  // 12 left in all: the atlas note can go now, everything else kept
  assert.deepEqual(removeFromCard("plein2", { tip: "词库提示" }, shown()), { removed: true });
  assert.equal(edit()?.replaceContent, true);
  assert.deepEqual(shown().syn, ["rempli", ...own12.slice(0, 11)]);
  assert.deepEqual(shown().col, ["en plein air｜在户外"]);
  assert.equal(shown().tip, "");
  assert.deepEqual(shown().fam, ["plénitude"], "the family left to the atlas");
  assert.equal("fam" in edit()!, false);

  // 8 own collocations + the atlas's, a full own note + the atlas's: taking the atlas near word off is refused
  resetProgress();
  const cols = Array.from({ length: 8 }, (_, i) => ({ col: `col ${i + 1}｜搭配${i + 1}` }));
  const full = "注".repeat(MAX_TIP);
  assert.equal(addManyToCard("plein2", [...cols, { tip: full }], shown()).added, 9);
  assert.equal(shown().col.length, 9);
  before = store.get().progress;
  assert.deepEqual(removeFromCard("plein2", { syn: "rempli" }, shown()), { removed: false, blockedBy: ["col", "tip"] });
  assert.equal(store.get().progress, before);
  assert.deepEqual([shown().syn, shown().col.at(-1), shown().tip.endsWith("词库提示")], [["rempli"], "en plein air｜在户外", true]);
  // the family is never part of the replaced card: taking a family word off works on a full card
  assert.deepEqual(removeFromCard("plein2", { fam: "plénitude" }, shown()), { removed: true });
  assert.deepEqual(edit()?.fam, []);
  assert.equal(edit()?.replaceContent, undefined);
  assert.equal(edit()?.col?.length, 8);
  assert.equal(edit()?.tip, full);
  // own collocation and own note line come off their own lists
  assert.deepEqual(removeFromCard("plein2", { col: "col 8｜搭配8" }, shown()), { removed: true });
  assert.deepEqual(removeFromCard("plein2", { tip: full }, shown()), { removed: true });
  assert.equal(edit()?.replaceContent, undefined);
  assert.deepEqual([edit()?.col?.length, edit()?.tip, shown().tip], [7, undefined, "词库提示"]);
  // within the limits again: the atlas near word goes, and nothing else does
  assert.deepEqual(removeFromCard("plein2", { syn: "rempli" }, shown()), { removed: true });
  assert.equal(edit()?.replaceContent, true);
  assert.deepEqual(shown().syn, []);
  assert.deepEqual(shown().col, [...cols.slice(0, 7).map((c) => c.col), "en plein air｜在户外"]);
  assert.equal(shown().tip, "词库提示");
  assert.deepEqual(shown().fam, [], "the family taken off stays off");
  resetProgress();
});

test("× on an atlas item: one more than a part holds is refused, exactly as many is fine; real atlas repeats and spaces are no reason to refuse", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addManyToCard, removeFromCard } = await import("../store/decks.ts");
  const { store, resetProgress } = await import("../store/store.ts");
  const own12 = Array.from({ length: 12 }, (_, i) => ({ syn: `mien${i + 1}` }));
  for (const [atlasSyn, ok] of [[["a1", "a2"], false], [["a1"], true]] as const) {
    resetProgress();
    const base = { id: "w2", w: "w", m: 0, senses: [{ pos: "n.", zh: "词", en: "" }], ex: [], col: [], syn: [...atlasSyn], ant: [], fam: [], tip: "" } as unknown as Entry;
    const shown = () => (store.get().progress.edits?.w2 ? editedEntry(base, store.get().progress.edits!.w2) : base);
    addManyToCard("w2", own12, shown());
    const before = store.get().progress;
    const res = removeFromCard("w2", { syn: "a1" }, shown());
    if (ok) {
      assert.deepEqual(res, { removed: true });
      assert.deepEqual(shown().syn, own12.map((x) => x.syn), "12 own near words left, all kept");
    } else {
      assert.deepEqual(res, { removed: false, blockedBy: ["syn"] });
      assert.equal(store.get().progress, before);
    }
  }

  // like bulletin (a near word twice) and the families with a trailing space: removing still works, nothing cut
  resetProgress();
  const base = { id: "bull", w: "bulletin", m: 0, senses: [{ pos: "n.m.", zh: "公报", en: "" }], ex: [], col: ["bulletin météo｜天气预报"], syn: ["rapport", "communiqué", "rapport"], ant: [], fam: ["bulle ", "bulletiner"], tip: "提示" } as unknown as Entry;
  assert.deepEqual(removeFromCard("bull", { col: "bulletin météo｜天气预报" }, base), { removed: true });
  let shown = editedEntry(base, store.get().progress.edits!.bull);
  assert.deepEqual([shown.col, shown.syn, shown.tip], [[], ["rapport", "communiqué"], "提示"]);
  assert.deepEqual(removeFromCard("bull", { fam: "bulletiner" }, shown), { removed: true });
  shown = editedEntry(base, store.get().progress.edits!.bull);
  assert.deepEqual(shown.fam, ["bulle"]);
  resetProgress();
});

test("a card read before the latest change (a copy kept while the word loads again): adding and × go by the card as it is now", async () => {
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const { addToCard, addManyToCard, removeFromCard } = await import("../store/decks.ts");
  const { store, resetProgress, MAX_RELATED } = await import("../store/store.ts");
  resetProgress();
  const base = { id: "site", w: "site", m: 0, senses: [{ pos: "n.m.", zh: "网站", en: "" }], ex: [], col: ["faire un site｜建网站"], syn: ["endroit"], ant: [], fam: ["situer｜位于"], tip: "词库提示" } as unknown as Entry;
  const edit = () => store.get().progress.edits?.site;
  const now = () => editedEntry(base, edit() ?? {});

  // × on an atlas line with the card from before an addition: the addition is kept
  const stale = base;
  assert.equal(addToCard("site", { col: "site web｜网站" }), true);
  assert.equal(addToCard("site", { tip: "我的提示" }), true);
  assert.deepEqual(removeFromCard("site", { tip: "词库提示" }, stale), { removed: true });
  assert.equal(edit()?.replaceContent, true);
  assert.deepEqual(now().col, ["site web｜网站", "faire un site｜建网站"], "the collocation added after the copy was read is kept");
  assert.equal(now().tip, "我的提示", "the own line added after the copy was read is kept, the atlas line gone");
  assert.deepEqual(now().syn, ["endroit"]);

  // the copy from before still shows the atlas collocation: × on it goes by the card as it is now
  assert.deepEqual(removeFromCard("site", { col: "faire un site｜建网站" }, stale), { removed: true });
  assert.deepEqual(now().col, ["site web｜网站"]);
  // and adding it back (the copy still has it) is not « already there »
  assert.equal(addManyToCard("site", [{ col: "faire un site｜建网站" }], stale).added, 1, "taken off since: added again");
  assert.deepEqual(now().col, ["site web｜网站", "faire un site｜建网站"]);
  // the family: the learner's list now (cleared), not the copy's atlas list
  resetProgress();
  assert.deepEqual(removeFromCard("site", { fam: "situer｜位于" }, stale), { removed: true });
  assert.deepEqual(edit()?.fam, []);
  assert.deepEqual(removeFromCard("site", { fam: "situer｜位于" }, stale), { removed: false }, "not on the card any more: nothing stored");
  const plan = addManyToCard("site", [{ fam: "situation (情况)" }], stale);
  assert.equal(plan.added, 1);
  assert.deepEqual(edit()?.fam, ["situation (情况)"], "added to the cleared family, the atlas's not brought back");

  // filled after the copy was read: × on an atlas line is refused, nothing is cut
  resetProgress();
  const own = Array.from({ length: MAX_RELATED }, (_, i) => ({ syn: `mien${i + 1}` }));
  assert.equal(addManyToCard("site", own, stale).added, MAX_RELATED);
  const before = store.get().progress;
  assert.deepEqual(removeFromCard("site", { tip: "词库提示" }, stale), { removed: false, blockedBy: ["syn"] });
  assert.equal(store.get().progress, before, "nothing stored");
  assert.equal(now().syn.length, MAX_RELATED + 1);
  // an own near word, named on the old copy (which does not show it): off the learner's list
  assert.deepEqual(removeFromCard("site", { syn: "mien3" }, stale), { removed: true });
  assert.equal(edit()?.syn?.length, MAX_RELATED - 1);
  assert.equal(edit()?.replaceContent, undefined);
  resetProgress();
});

test("an entry changed by the learner keeps the atlas's own family in orig (in memory, for working out the card again)", () => {
  const base = { id: "x", w: "visite", m: 0, senses: [{ pos: "n.f.", zh: "参观", en: "" }], ex: [], col: [], syn: [], ant: [], fam: ["visiter｜参观"], tip: "" } as unknown as Entry;
  const e = editedEntry(base, { fam: [] });
  assert.deepEqual(e.fam, []);
  assert.deepEqual(e.orig?.fam, ["visiter｜参观"]);
});
