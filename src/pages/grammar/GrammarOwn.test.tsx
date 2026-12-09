import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { GrammarData } from "../../lib/grammar";
import { compileDrill } from "../../lib/drill-compiler";
import { flush, resetProgress, store } from "../../store/store";
import { withUserGrammar } from "../../store/grammar-user";
import { applyAppendToGrammarOverlay, applyCreateCustomGrammar, applyCreateGrammarDeck, applyAddPointToGrammarDeck } from "../../store/grammar-custom";
import { setConfirmTestHandler } from "../../ui/ConfirmSheet";
import { GrammarForm } from "../../ui/capture/GrammarForm";
import { GrammarDeckDetail } from "./GrammarDecks";
import { Session } from "./GrammarDrills";
import { Overview, PointView } from "./GrammarViews";

const base: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const realFetch = globalThis.fetch;

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  // the forms read the catalogue themselves (atlas/grammar.ts): serve public/atlas/grammar.json
  globalThis.fetch = (async () => new Response(JSON.stringify(base), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
});

afterEach(() => {
  cleanup();
  setConfirmTestHandler(null);
  resetProgress();
  flush();
  globalThis.fetch = realFetch;
  resetTestDom();
});

const data = () => withUserGrammar(base, store.get().progress);
const custom = () => Object.values(store.get().progress.customGrammar ?? {});

test("新建自建语法点: 0 drills saves the lesson; a drill typed with [ ] is compiled with its exact span", async () => {
  let done: string | null | undefined;
  render(<GrammarForm mode="create" onDone={(id) => (done = id)} />);
  fireEvent.change(screen.getByLabelText("语法点标题"), { target: { value: "我的课：tant que 与 pendant que" } });
  fireEvent.change(screen.getByLabelText("讲义"), { target: { value: "tant que + {v:indicatif}：只要……就……" } });
  fireEvent.change(screen.getByLabelText("规则 1 标题"), { target: { value: "tant que 表示持续条件" } });
  fireEvent.change(screen.getByLabelText("规则 1 例句"), { target: { value: "Tant qu'il pleut, je reste. | 只要下雨我就待着。" } });
  fireEvent.click(screen.getByRole("button", { name: "添加语法点" }));
  await waitFor(() => assert.equal(custom().length, 1));
  const p = custom()[0];
  assert.equal(done, p.id);
  assert.match(p.id, /^ug-[a-z0-9]{4,24}$/);
  assert.equal(p.drills.length, 0);
  assert.deepEqual(p.rules[0].ex, [["Tant qu'il pleut, je reste.", "只要下雨我就待着。"]]);

  // a second point, with a choice drill tied to its first rule
  cleanup();
  render(<GrammarForm mode="create" onDone={() => {}} />);
  fireEvent.change(screen.getByLabelText("语法点标题"), { target: { value: "我的课：tant que 练习" } });
  fireEvent.change(screen.getByLabelText("规则 1 标题"), { target: { value: "持续条件" } });
  fireEvent.click(screen.getByRole("button", { name: /手动添加一道题/ }));
  fireEvent.change(screen.getByLabelText("第 1 题句子"), { target: { value: "Je resterai [tant que] tu voudras." } });
  fireEvent.change(screen.getByLabelText("第 1 题选项"), { target: { value: "pendant que | tandis que" } });
  const tag = screen.getByLabelText("第 1 题练的是哪一条") as HTMLSelectElement;
  fireEvent.change(tag, { target: { value: tag.options[1].value } });
  assert.match(screen.getByText(/Je resterai ［tant que］ tu voudras\./).textContent ?? "", /tant que/);
  fireEvent.click(screen.getByRole("button", { name: "添加语法点" }));
  await waitFor(() => assert.equal(custom().length, 2));
  const q = custom().find((x) => x.title.endsWith("练习"))!;
  assert.equal(q.drills.length, 1);
  const d = q.drills[0];
  assert.equal(d.k, "c");
  assert.equal(d.g, "r0");
  assert.equal(d.s.slice((d as { b: [number, number] }).b[0], (d as { b: [number, number] }).b[1]), "tant que");

  // editing q: add a second rule and tie a new drill to that newly added rule (keeps r1 on save)
  cleanup();
  render(<GrammarForm mode="edit" id={q.id} onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /再加一条规则/ }));
  fireEvent.change(screen.getByLabelText("规则 2 标题"), { target: { value: "将来时主从配合" } });
  fireEvent.click(screen.getByRole("button", { name: /手动添加一道题/ }));
  fireEvent.change(screen.getByLabelText("第 2 题句子"), { target: { value: "Tant qu'il [pleuvra], nous attendrons." } });
  fireEvent.change(screen.getByLabelText("第 2 题选项"), { target: { value: "pleut | pleuvait" } });
  const tag2 = screen.getByLabelText("第 2 题练的是哪一条") as HTMLSelectElement;
  fireEvent.change(tag2, { target: { value: tag2.options[2].value } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => assert.equal(store.get().progress.customGrammar?.[q.id]?.drills.length, 2));
  assert.equal(store.get().progress.customGrammar?.[q.id]?.drills[0].g, "r0");
  assert.equal(store.get().progress.customGrammar?.[q.id]?.drills[1].g, "r1");
});

test("命中内置 66 点: the form offers to add the lesson to the built-in point instead, keeping what was written", async () => {
  let done: string | null | undefined;
  render(<GrammarForm mode="create" onDone={(id) => (done = id)} />);
  fireEvent.change(screen.getByLabelText("法语名称"), { target: { value: "le subjonctif présent" } });
  fireEvent.change(screen.getByLabelText("语法点标题"), { target: { value: "虚拟式现在时" } });
  fireEvent.change(screen.getByLabelText("讲义"), { target: { value: "老师说：il faut que 后面一定用虚拟式。" } });
  fireEvent.click(screen.getByRole("button", { name: /手动添加一道题/ }));
  fireEvent.change(screen.getByLabelText("第 1 题句子"), { target: { value: "Il faut que tu [viennes] demain." } });
  fireEvent.change(screen.getByLabelText("第 1 题选项"), { target: { value: "viens | viendras" } });
  const offer = await screen.findByRole("button", { name: "改为追加到内置点「虚拟式现在时」（共用复习进度）" });
  fireEvent.click(offer);
  // the overlay form starts with the note and the drill already written
  assert.equal((screen.getByLabelText("第 1 条笔记") as HTMLTextAreaElement).value, "老师说：il faut que 后面一定用虚拟式。");
  assert.equal((screen.getByLabelText("第 1 题句子") as HTMLInputElement).value, "Il faut que tu [viennes] demain.");
  fireEvent.click(screen.getByRole("button", { name: "追加课堂补充" }));
  await waitFor(() => assert.ok(store.get().progress.grammarOverlays?.subjonctif));
  const o = store.get().progress.grammarOverlays!.subjonctif;
  assert.equal(done, "subjonctif");
  assert.equal(o.notes?.[0].text, "老师说：il faut que 后面一定用虚拟式。");
  assert.equal(o.drills?.length, 1);
  assert.equal(custom().length, 0, "no second point was made");
  // the built-in point now practises the added drill on its own card
  const point = data().points.find((p) => p.id === "subjonctif")!;
  assert.equal(point.drills.length, base.points.find((p) => p.id === "subjonctif")!.drills.length + 1);
  assert.ok(point.user?.overlay);
});

test("编辑自建点: all five drill kinds load back and save unchanged", async () => {
  const drills = [
    compileDrill({ k: "c", marked: "Il faut que tu [viennes].", options: ["viens", "viendras"] }),
    compileDrill({ k: "t", marked: "Je veux qu'il [fasse] ses devoirs.", alts: [] }),
    compileDrill({ k: "f", wrong: "Je pense qu'il vienne.", right: "Je pense qu'il viendra." }),
    compileDrill({ k: "o", sentence: "Je ne le lui ai pas dit." }),
    compileDrill({ k: "x", q: "On a construit ce pont.", answer: "Ce pont a été construit." }),
  ].map((r) => (r.ok ? r.value : assert.fail(r.error)));
  let id = "";
  act(() =>
    store.progress((p) => {
      const r = applyCreateCustomGrammar(p, { title: "五种题", rules: [{ h: "规则", text: "", ex: [] }], drills });
      id = r.result.ok ? r.result.value : "";
      return r.p;
    }),
  );
  const before = store.get().progress.customGrammar![id].drills;
  render(<GrammarForm mode="edit" id={id} onDone={() => {}} />);
  assert.ok((screen.getByLabelText("第 3 题错句") as HTMLInputElement).value.startsWith("Je pense qu'il [vienne"));
  assert.equal((screen.getByLabelText("第 5 题原句") as HTMLInputElement).value, "On a construit ce pont.");
  fireEvent.change(screen.getByLabelText("语法点标题"), { target: { value: "五种题（改）" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => assert.equal(store.get().progress.customGrammar![id].title, "五种题（改）"));
  assert.deepEqual(store.get().progress.customGrammar![id].drills, before);
});

test("语法集: the catalogue's 语法集 view creates sets and moves them up and down", async () => {
  render(<Overview data={data()} tabs={<div />} onStart={() => {}} onDiscourse={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "语法集", pressed: false }));
  for (const name of ["Edito B2 第 3 课", "Edito B2 第 4 课"]) {
    fireEvent.change(screen.getByLabelText("新语法集名称"), { target: { value: name } });
    fireEvent.click(screen.getByRole("button", { name: /新建$/ }));
  }
  const names = () => [...document.querySelectorAll(".gram-deck-card .deck-name")].map((x) => x.textContent);
  await waitFor(() => assert.deepEqual(names(), ["Edito B2 第 3 课", "Edito B2 第 4 课"]));
  fireEvent.click(screen.getByRole("button", { name: "下移「Edito B2 第 3 课」" }));
  await waitFor(() => assert.deepEqual(names(), ["Edito B2 第 4 课", "Edito B2 第 3 课"]));
  assert.equal(screen.getByRole("button", { name: "上移「Edito B2 第 4 课」" }).hasAttribute("disabled"), true);
  const first = store.get().progress.grammarDecks!.find((d) => d.name === "Edito B2 第 4 课")!;
  assert.match((document.querySelector(".gram-deck-card") as HTMLAnchorElement).getAttribute("href")!, new RegExp(`#/grammar\\?d=${first.id}$`));
  // the view is remembered for coming back from a set
  assert.equal(sessionStorage.getItem("fb2.gram.view"), "decks");
});

test("我添加的 chip and 自建 / 已补充 badges in the catalogue", async () => {
  act(() =>
    store.progress((p) => {
      const a = applyCreateCustomGrammar(p, { title: "自建点 Alpha", level: "B2" }).p;
      return applyAppendToGrammarOverlay(a, "passif", { notes: ["被动：注意 par / de"] }).p;
    }),
  );
  render(<Overview data={data()} tabs={<div />} onStart={() => {}} onDiscourse={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /我添加的/ }));
  const cards = [...document.querySelectorAll(".gram-card")];
  assert.equal(cards.length, 2);
  assert.ok(cards.some((c) => /自建点 Alpha/.test(c.textContent ?? "") && /自建/.test(c.querySelector(".gram-own-badge")?.textContent ?? "")));
  assert.ok(cards.some((c) => /被动语态/.test(c.textContent ?? "") && c.querySelector(".gram-own-badge")?.textContent === "已补充"));
  // search reaches the 课堂补充 notes
  fireEvent.click(screen.getByRole("button", { name: /我添加的/ }));
  fireEvent.change(screen.getByLabelText("搜索语法点"), { target: { value: "par / de" } });
  assert.deepEqual([...document.querySelectorAll(".gram-card .gram-card-title")].map((x) => x.textContent), ["被动语态"]);
});

test("语法集详情: rename, add from search, order inside the set, a note, take out, delete with its only-here custom point", async () => {
  let deckId = "";
  let ug = "";
  act(() =>
    store.progress((p) => {
      const d = applyCreateGrammarDeck(p, "第 3 课");
      deckId = d.result.ok ? d.result.value : "";
      const c = applyCreateCustomGrammar(d.p, { title: "本课自建点" }, { deckId });
      ug = c.result.ok ? c.result.value : "";
      return applyAddPointToGrammarDeck(c.p, deckId, "subjonctif").p;
    }),
  );
  const ui = render(<GrammarDeckDetail data={data()} deckId={deckId} onStart={() => {}} />);
  const deck = () => store.get().progress.grammarDecks!.find((d) => d.id === deckId)!;
  fireEvent.click(screen.getByRole("button", { name: "重命名语法集" }));
  fireEvent.change(screen.getByLabelText("语法集名称"), { target: { value: "Edito B2 第 3 课" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  assert.equal(deck().name, "Edito B2 第 3 课");
  fireEvent.change(screen.getByLabelText("搜索语法点加入本集"), { target: { value: "passive" } });
  fireEvent.click(screen.getByRole("button", { name: "把 被动语态 加入本集" }));
  assert.deepEqual(deck().points, [ug, "subjonctif", "passif"]);
  fireEvent.change(screen.getByLabelText("搜索语法点加入本集"), { target: { value: "" } });
  ui.rerender(<GrammarDeckDetail data={data()} deckId={deckId} onStart={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "上移 被动语态" }));
  assert.deepEqual(deck().points, [ug, "passif", "subjonctif"]);
  fireEvent.click(screen.getByRole("button", { name: "给 被动语态 写本课备注" }));
  fireEvent.change(screen.getByLabelText("被动语态 在本集的备注"), { target: { value: "p. 42 练习 3" } });
  fireEvent.click(screen.getByRole("button", { name: "好" }));
  assert.equal(deck().note?.passif, "p. 42 练习 3");
  assert.ok(screen.getByRole("button", { name: "编辑 被动语态 的本课备注" }));
  // a point opened from the set goes back to it
  const link = within(document.querySelector(".gram-deck-points") as HTMLElement).getAllByRole("link")[1];
  assert.equal(link.getAttribute("href"), `#/grammar?p=passif&d=${deckId}`);
  fireEvent.click(screen.getByRole("button", { name: "从语法集移出 虚拟式现在时" }));
  assert.deepEqual(deck().points, [ug, "passif"]);
  // delete: asked twice because one custom point is only in this set
  const asked: string[] = [];
  setConfirmTestHandler((o) => (asked.push(o.title ?? ""), true));
  fireEvent.click(screen.getByRole("button", { name: /删除语法集/ }));
  await waitFor(() => assert.equal(store.get().progress.grammarDecks?.length ?? 0, 0));
  assert.equal(asked.length, 2);
  assert.match(asked[1], /一起删除这 1 个自建语法点/);
  assert.equal(store.get().progress.customGrammar?.[ug], undefined);
});

test("语法集添加框: 搜索内置易错点（错句、正句、弯撇号）与课堂补充易错点并加入本集", () => {
  let deckId = "";
  act(() =>
    store.progress((p) => {
      const d = applyCreateGrammarDeck(p, "易错点检索测试集");
      deckId = d.result.ok ? d.result.value : "";
      return applyAppendToGrammarOverlay(d.p, "passif", {
        pitfalls: [{ wrong: "Le pont a été construis.", right: "Le pont a été construit.", why: "过去分词拼写" }],
      }).p;
    }),
  );
  const ui = render(<GrammarDeckDetail data={data()} deckId={deckId} onStart={() => {}} />);
  const deck = () => store.get().progress.grammarDecks!.find((d) => d.id === deckId)!;
  const box = screen.getByLabelText("搜索语法点加入本集");

  // built-in wrong pitfall
  fireEvent.change(box, { target: { value: "ils voyent" } });
  fireEvent.click(screen.getByRole("button", { name: "把 直陈式现在时 加入本集" }));
  assert.deepEqual(deck().points, ["present"]);

  // built-in right pitfall + curly apostrophe
  ui.rerender(<GrammarDeckDetail data={data()} deckId={deckId} onStart={() => {}} />);
  fireEvent.change(box, { target: { value: "Ce vin est meilleur que l’autre" } });
  fireEvent.click(screen.getByRole("button", { name: "把 比较级和最高级 加入本集" }));
  assert.deepEqual(deck().points, ["present", "comparatif"]);

  // overlay pitfall
  ui.rerender(<GrammarDeckDetail data={data()} deckId={deckId} onStart={() => {}} />);
  fireEvent.change(box, { target: { value: "a ete construis" } });
  fireEvent.click(screen.getByRole("button", { name: "把 被动语态 加入本集" }));
  assert.deepEqual(deck().points, ["present", "comparatif", "passif"]);
});

test("PointView: 我的课堂补充 section with its TOC entry, items edited and removed one by one; a set's back button", async () => {
  let deckId = "";
  act(() =>
    store.progress((p) => {
      const d = applyCreateGrammarDeck(p, "Edito 3");
      deckId = d.result.ok ? d.result.value : "";
      return applyAppendToGrammarOverlay(applyAddPointToGrammarDeck(d.p, deckId, "passif").p, "passif", {
        notes: ["课上：être 要配合"],
        examples: [{ fr: "La lettre a été écrite par Paul.", zh: "信是保罗写的。" }],
        pitfalls: [{ wrong: "Il a été aimé de par tous.", right: "Il a été aimé de tous.", why: "de / par 二选一" }],
      }).p;
    }),
  );
  const point = data().points.find((p) => p.id === "passif")!;
  render(<PointView data={data()} point={point} deckId={deckId} onStart={() => {}} />);
  assert.ok(screen.getByRole("button", { name: "返回「Edito 3」" }));
  const sec = document.getElementById("gram-sec-overlay")!;
  assert.ok(sec);
  assert.match(sec.textContent ?? "", /课上：être 要配合/);
  assert.match(sec.textContent ?? "", /La lettre a été écrite par Paul\./);
  assert.ok(within(document.querySelector(".gram-toc-card") as HTMLElement).getByRole("button", { name: "我的课堂补充" }));
  assert.ok(screen.getByRole("button", { name: /补充笔记 \/ 加题/ }));
  setConfirmTestHandler(() => true);
  fireEvent.click(within(sec).getByRole("button", { name: "删除这条例句" }));
  await waitFor(() => assert.equal(store.get().progress.grammarOverlays?.passif?.examples, undefined));
  assert.equal(store.get().progress.grammarOverlays?.passif?.notes?.length, 1);
  assert.ok(store.get().progress.tombstones && Object.keys(store.get().progress.tombstones!).some((k) => k.startsWith("gramOverlayItem:passif:oe-")));
});

test("PointView of a custom point without drills: practice is off and the guide card offers drills", () => {
  act(() => store.progress((p) => applyCreateCustomGrammar(p, { title: "只有讲义的点", intro: "先存讲义", note: "第 3 课老师补充" }).p));
  const point = data().points.find((p) => p.title === "只有讲义的点")!;
  render(<PointView data={data()} point={point} onStart={() => {}} />);
  assert.ok(screen.getByText("这个语法点还没有可以练的题"));
  assert.ok(screen.getByRole("button", { name: /手动添加题目/ }));
  assert.equal(screen.getByRole("button", { name: /立即练本点/ }).hasAttribute("disabled"), true);
  assert.match(document.querySelector(".gram-user-note")?.textContent ?? "", /第 3 课老师补充/);
  for (const name of ["编辑", "加入语法集", "删除"]) assert.ok(screen.getByRole("button", { name: new RegExp(name) }));
});

test("练习结算: a custom point deleted during the round still shows its title (snapshot) and is not written back", async () => {
  const drill = compileDrill({ k: "c", marked: "Il faut que tu [viennes].", options: ["viens", "viendras"] });
  assert.ok(drill.ok);
  let id = "";
  act(() =>
    store.progress((p) => {
      const r = applyCreateCustomGrammar(p, { title: "会被删的点", drills: [drill.value] });
      id = r.result.ok ? r.result.value : "";
      return r.p;
    }),
  );
  const ui = render(<Session data={data()} run={{ steps: [{ point: id, drill: drill.value }], mode: "round" }} onRestart={() => {}} onExit={() => {}} />);
  // deleted in another tab: gone from the catalogue the page now reads
  act(() => store.progress((p) => ({ ...p, customGrammar: undefined })));
  ui.rerender(<Session data={data()} run={{ steps: [{ point: id, drill: drill.value }], mode: "round" }} onRestart={() => {}} onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /viennes/ }));
  fireEvent.click(screen.getByRole("button", { name: /继续/ }));
  await waitFor(() => assert.ok(document.querySelector(".gram-summary")));
  assert.match(document.querySelector(".gram-result")?.textContent ?? "", /会被删的点/);
  assert.equal(store.get().progress.gram?.[id], undefined);
});
