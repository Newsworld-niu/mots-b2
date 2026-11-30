import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { defaultAiConfig, setAiConfig } from "../../ai/config";
import type { aiJson, JsonRequest } from "../../ai/clients";
import type { GrammarData } from "../../lib/grammar";
import { flush, resetProgress, store } from "../../store/store";
import { applyCreateCustomExpr } from "../../store/expr";
import { createGrammarDeck } from "../../store/grammar-custom";
import { setConfirmTestHandler } from "../ConfirmSheet";
import { ExprForm } from "./ExprForm";
import { StudyCaptureSheet } from "./StudyCaptureSheet";
import { register } from "node:module";

const base: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const realFetch = globalThis.fetch;

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  globalThis.fetch = (async () => new Response(JSON.stringify(base), { status: 200 })) as typeof fetch;
  // fake (non-secret) keys so the services count as configured; every request below is answered by the test
  setAiConfig({
    ...defaultAiConfig(),
    keys: { ...defaultAiConfig().keys, gemini: "test-mock-key" },
    text: { provider: "gemini", model: "gemini-2.5-flash" },
    vision: { provider: "gemini", model: "gemini-2.5-flash" },
  });
});

afterEach(() => {
  cleanup();
  setConfirmTestHandler(null);
  setAiConfig(defaultAiConfig());
  resetProgress();
  flush();
  globalThis.fetch = realFetch;
  resetTestDom();
});

const block = (type: string, text: string, more: Partial<{ zh: string; wrong: string; right: string }> = {}) => ({ type, text, zh: "", wrong: "", right: "", rows: [], ...more });
const PAGES: Record<string, unknown> = {
  photo1: { title: "Le subjonctif", blocks: [block("rule", "Après il faut que, on emploie le subjonctif."), block("example", "Il faut que tu viennes.", { zh: "你必须来。" })], unsure: [] },
  photo2: { title: "Le ne explétif", blocks: [block("rule", "Après avant que, on peut ajouter un ne explétif.")], unsure: [] },
  photo3: { title: "Exprimer la cause", blocks: [block("expression", "en raison de", { zh: "由于" }), block("expression", "étant donné que", { zh: "鉴于" })], unsure: [] },
};
const drill = (sentence: string, options: string[]) => ({ kind: "c", sentence, zh: "", hint: "", why: "", options, answers: [], wrong: "", right: "", given: "", tag: "" });
const grammar = (title: string, fr: string, builtinId: string, drills: unknown[]) => ({
  title,
  fr,
  level: "B2",
  category: "clause",
  intro: `${title} 的讲义`,
  motto: "",
  rules: [{ h: `${title} 规则`, text: "说明", formula: [], examples: [{ fr: "Il faut que tu viennes.", zh: "你必须来。" }] }],
  traps: [],
  decide: [],
  tables: [],
  pitfalls: [],
  drills,
  note: "",
  builtinId,
});
const expr = (fr: string, zh: string, ex: string) => ({ group: "conn", fn: "原因", fr, zh, ex, exZh: "", note: "", alt: [], syn: [], frDef: "" });

function mockAi() {
  const calls: { name: string; page?: string; text: string }[] = [];
  let limitPhoto2 = true;
  const request = (async (_job: string, req: JsonRequest) => {
    const page = req.attachments?.[0]?.data;
    calls.push({ name: req.schemaName, page, text: req.text });
    req.onDelta?.("{");
    if (req.schemaName === "study_material_page") {
      assert.equal(req.attachments?.length, 1, "one page per request");
      if (page === "photo2" && limitPhoto2) {
        limitPhoto2 = false;
        throw new Error("Google Gemini 返回 429：请求太频繁");
      }
      return PAGES[page!];
    }
    if (req.schemaName === "grammar_extract") {
      if (/subjonctif/.test(req.text)) return { items: [grammar("虚拟式（课堂讲义）", "le subjonctif", "subjonctif", [drill("Il faut que tu [viennes] demain.", ["viens", "viendras"])])] };
      if (/explétif/.test(req.text)) return { items: [grammar("虚词 ne explétif", "le ne explétif", "", [drill("Pars avant qu'il ne [pleuve].", ["pleut", "pleuvra"])])] };
      return { items: [] };
    }
    if (req.schemaName === "expr_extract") {
      if (/en raison de/.test(req.text)) return { items: [expr("en raison de", "由于", "Le train est en retard [en raison de] la grève."), expr("quitte à", "哪怕要", "Je viendrai, quittant à rentrer tard.")] };
      return { items: [] };
    }
    throw new Error(`unexpected ${req.schemaName}`);
  }) as unknown as typeof aiJson;
  return { calls, request };
}

test("3 photos, 语法点 + 表达句型 together: each page read once, 429 → 继续识别 reads only the pages left; built-in hit is added as 课堂补充", async () => {
  const { calls, request } = mockAi();
  const readPhoto = async (f: File) => ({ mime: "image/jpeg", data: f.name.replace(/\.jpg$/, ""), name: f.name });
  let done = 0;
  const { container } = render(<StudyCaptureSheet defaultTargets={["grammar"]} onDone={() => done++} deps={{ request, readPhoto }} />);
  fireEvent.click(screen.getByRole("checkbox", { name: /表达句型/ }));
  assert.equal((screen.getByRole("checkbox", { name: /语法点/ }) as HTMLInputElement).checked, true);
  const input = container.querySelector('input[type="file"][multiple]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: ["photo1.jpg", "photo2.jpg", "photo3.jpg"].map((n) => new File(["x"], n, { type: "image/jpeg" })) } });
  await waitFor(() => assert.equal(container.querySelectorAll(".extract-photos figure").length, 3));
  fireEvent.click(screen.getByRole("button", { name: /识别 3 张讲义/ }));

  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /已识别 1 \/ 3 页/);
  assert.match(alert.textContent ?? "", /429/);
  // what page 1 gave is listed already, the built-in point recognised
  const select = await screen.findByLabelText("虚拟式（课堂讲义） 怎么加入");
  assert.equal((select as HTMLSelectElement).value, "overlay");
  assert.match(select.textContent ?? "", /追加到内置点「虚拟式现在时」（共用复习进度）/);
  assert.deepEqual(calls.filter((c) => c.name === "study_material_page").map((c) => c.page).sort(), ["photo1", "photo2"]);
  assert.equal(calls.filter((c) => c.name === "grammar_extract").length, 1);
  assert.equal(calls.filter((c) => c.name === "expr_extract").length, 1);

  calls.length = 0;
  fireEvent.click(screen.getByRole("button", { name: "继续识别（只读剩余未完成页）" }));
  await waitFor(() => assert.ok(screen.getByText("虚词 ne explétif")));
  assert.equal(screen.queryByRole("alert"), null);
  assert.deepEqual(calls.filter((c) => c.name === "study_material_page").map((c) => c.page).sort(), ["photo2", "photo3"]);
  assert.equal(calls.filter((c) => c.name === "grammar_extract").length, 2, "page 1 is not extracted again");
  assert.equal(calls.filter((c) => c.name === "expr_extract").length, 2);

  // an expression without its [ ] gap can be fixed in place, then ticked
  const groups = screen.getByLabelText("表达候选");
  assert.match(groups.textContent ?? "", /例句需要用 \[ \] 标出要填的表达/);
  const exInputs = within(groups).getAllByLabelText("候选例句") as HTMLInputElement[];
  assert.equal(exInputs.length, 1);
  fireEvent.change(exInputs[0], { target: { value: "Je viendrai, [quitte à] rentrer tard." } });
  fireEvent.click(within(groups).getByRole("button", { name: /加入 quitte à/ }));
  // the same French as a built-in card: flagged and left unticked
  assert.match(groups.textContent ?? "", /已有 · 内置：en raison de/);
  assert.equal(within(groups).getByRole("button", { name: /加入 en raison de/ }).getAttribute("aria-pressed"), "false");
  assert.equal(document.querySelector(".extract-foot .extract-count")?.textContent?.replace(/\s+/g, " ").trim(), "已选 2 个语法点 · 1 条表达");

  fireEvent.click(screen.getByRole("button", { name: "加入" }));
  await waitFor(() => assert.equal(done, 1));
  const p = store.get().progress;
  assert.equal(p.grammarOverlays?.subjonctif?.drills?.length, 1);
  assert.ok((p.grammarOverlays?.subjonctif?.notes?.length ?? 0) >= 1);
  assert.deepEqual(Object.values(p.customGrammar ?? {}).map((x) => x.title), ["虚词 ne explétif"]);
  assert.deepEqual(Object.values(p.customExpr ?? {}).map((x) => x.fr), ["quitte à"]);
});

test("in a grammar set, a built-in hit can be only linked into the set", async () => {
  const { request } = mockAi();
  let deckId = "";
  act(() => {
    const r = createGrammarDeck("第 3 课");
    deckId = r.ok ? r.value : "";
  });
  render(<StudyCaptureSheet defaultTargets={["grammar"]} deckId={deckId} onDone={() => {}} deps={{ request }} />);
  fireEvent.click(screen.getByRole("tab", { name: /粘贴文字/ }));
  fireEvent.change(screen.getByLabelText("讲义文字"), { target: { value: "Le subjonctif après il faut que." } });
  fireEvent.click(screen.getByRole("button", { name: /提取/ }));
  const select = (await screen.findByLabelText("虚拟式（课堂讲义） 怎么加入")) as HTMLSelectElement;
  fireEvent.change(select, { target: { value: "link" } });
  fireEvent.click(screen.getByRole("button", { name: /加入「第 3 课」/ }));
  await waitFor(() => assert.deepEqual(store.get().progress.grammarDecks?.[0].points, ["subjonctif"]));
  assert.equal(store.get().progress.grammarOverlays, undefined);
  assert.equal(store.get().progress.customGrammar, undefined);
});

test("ExprForm: gap check and [ ] helper, duplicate warning, edit (new group moves the card) and delete", async () => {
  let id: string | null = null;
  render(<ExprForm mode="create" group="conn" onDone={(x) => (id = x)} />);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "cependant" } });
  assert.match(screen.getByRole("status").textContent ?? "", /内置/);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "faute de mieux" } });
  fireEvent.change(screen.getByLabelText("中文意思"), { target: { value: "没有更好的办法" } });
  fireEvent.change(screen.getByLabelText("例句"), { target: { value: "Faute de mieux, on a pris le bus." } });
  assert.ok(screen.getByText("例句需要用 [ ] 标出要填的表达"));
  fireEvent.click(screen.getByRole("button", { name: /括成 \[ \]/ }));
  assert.equal((screen.getByLabelText("例句") as HTMLInputElement).value, "[Faute de mieux], on a pris le bus.");
  fireEvent.click(screen.getByRole("button", { name: "添加" }));
  await waitFor(() => assert.ok(id));
  assert.match(id!, /^conn-u-/);
  cleanup();

  act(() => store.progress((p) => ({ ...p, expr: { [id!]: { due: 1, s: 1, d: 5, el: 0, sd: 0, ls: 0, reps: 1, lapses: 0, st: 1, seen: 1 } } })));
  let edited: string | null = null;
  render(<ExprForm mode="edit" id={id!} onDone={(x) => (edited = x)} />);
  fireEvent.click(screen.getByRole("button", { name: "论证句型" }));
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => assert.ok(edited));
  assert.match(edited!, /^arg-u-/);
  assert.ok(store.get().progress.expr?.[edited!], "the review card moved with the new id");
  assert.equal(store.get().progress.customExpr?.[id!], undefined);
  cleanup();

  setConfirmTestHandler(() => true);
  render(<ExprForm mode="edit" id={edited!} onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /删除这条/ }));
  await waitFor(() => assert.equal(store.get().progress.customExpr, undefined));
});

/** pages/Expressions.tsx imports its stylesheet: load .css as an empty module here (the build handles it for real). */
async function loadExprStudio() {
  register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));
  return (await import("../../pages/Expressions")).ExprStudio;
}

test("#/expr: the learner's expressions are listed, come first in a new round and are checked against the merged pool", async () => {
  act(() => store.progress((p) => applyCreateCustomExpr(p, { group: "conn", fn: "原因", fr: "faute de mieux", zh: "没有更好的办法", ex: "[Faute de mieux], on a pris le bus.", exZh: "没别的办法，我们坐了公交。" }).p));
  const ExprStudio = await loadExprStudio();
  render(<ExprStudio onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /我添加的表达 · 1/ }));
  assert.match(document.querySelector(".expr-own-list")?.textContent ?? "", /faute de mieux/);
  assert.ok(screen.getByRole("button", { name: /添加表达/ }));
  assert.ok(screen.getByRole("button", { name: /批量导入/ }));
  fireEvent.click(screen.getByRole("button", { name: /学新表达|开始复习/ }));
  await waitFor(() => assert.ok(document.querySelector(".writing-stage")));
  assert.match(document.querySelector(".writing-cue")?.textContent ?? "", /原因/);
  fireEvent.change(screen.getByLabelText("空里的法语表达"), { target: { value: "Faute de mieux" } });
  fireEvent.click(screen.getByRole("button", { name: /检查/ }));
  assert.match(document.querySelector(".writing-verdict")?.textContent ?? "", /写对了/);
});

test("PipeListInput keeps spaces & trailing pipes, ExprForm clears optional fields, clip preserves grammar marks, and partial submit keeps failed candidates", async () => {
  const { DrillEditor, emptyDrillDraft } = await import("./DrillEditor");
  const { lessonToOverlayTexts } = await import("./convert");
  const { MAX_CUSTOM_EXPR } = await import("../../lib/study-items-schema");

  // 1. PipeListInput allows typing multi-word options and trailing `|` step by step without eating characters
  let draft = emptyDrillDraft("c");
  const Harness = () => {
    const [, bump] = (globalThis as unknown as { React?: never }, [0, () => {}]);
    void bump;
    return <DrillEditor index={0} draft={draft} onChange={(d) => (draft = d)} />;
  };
  const { rerender } = render(<Harness />);
  const optInput = screen.getByLabelText("第 1 题选项") as HTMLInputElement;
  for (const step of ["ne", "ne ", "ne pas", "ne pas ", "ne pas |", "ne pas | ", "ne pas | plus"]) {
    fireEvent.change(optInput, { target: { value: step } });
    rerender(<Harness />);
    assert.equal(optInput.value, step);
  }
  assert.deepEqual(draft.k === "c" ? draft.options : [], ["ne pas", "plus"]);
  cleanup();

  // 2. ExprForm edit clears optional note/alt/syn/frDef cleanly
  let id = "";
  act(() =>
    store.progress((p) => {
      const r = applyCreateCustomExpr(p, {
        group: "arg",
        fn: "观点",
        fr: "quant à moi",
        zh: "至于我",
        ex: "[Quant à moi], je préfère rester.",
        exZh: "至于我，我宁愿留下。",
        note: "句首常用",
        alt: ["pour ma part"],
        syn: ["en ce qui me concerne"],
        frDef: "pour ce qui me regarde",
      });
      id = r.result.ok ? r.result.value : "";
      return r.p;
    }),
  );
  let saved: string | null = null;
  render(<ExprForm mode="edit" id={id} onDone={(x) => (saved = x)} />);
  fireEvent.change(screen.getByLabelText("用法备注"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("可接受变体"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("近义表达"), { target: { value: "" } });
  fireEvent.change(screen.getByLabelText("纯法语线索"), { target: { value: "" } });
  fireEvent.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => assert.equal(saved, id));
  const updated = store.get().progress.customExpr?.[id];
  assert.equal(updated?.note, undefined);
  assert.equal(updated?.alt, undefined);
  assert.equal(updated?.syn, undefined);
  assert.equal(updated?.frDef, undefined);
  cleanup();

  // 3. clip() in lessonToOverlayTexts never leaves broken `{v:...` prefixes at 800-char boundary
  const longIntro = "a".repeat(796) + "{v:viennes}";
  const clipped = lessonToOverlayTexts({ intro: longIntro, rules: [], traps: [] });
  assert.equal(clipped.notes[0].includes("{v:"), false);

  // 4. Bulk submit at 499/500 custom expressions keeps the unsaved candidate (and its edits) open instead of closing
  act(() =>
    store.progress((p) => {
      const customExpr: NonNullable<typeof p.customExpr> = {};
      for (let i = 0; i < MAX_CUSTOM_EXPR - 1; i++) {
        const eid = `conn-u-fill${String(i).padStart(4, "0")}`;
        customExpr[eid] = { id: eid, group: "conn", fn: "自建", fr: `expr-${i}`, zh: "译", ex: `[expr-${i}] ici.`, exZh: "", created: 1, updatedAt: 1 };
      }
      return { ...p, customExpr };
    }),
  );
  let closed = false;
  const req2 = (async () => ({
    items: [
      expr("au demeurant", "此外", "[Au demeurant], tout va bien."),
      expr("du reste", "再说", "[Du reste], il est tard."),
    ],
  })) as unknown as typeof aiJson;
  render(<StudyCaptureSheet defaultTargets={["expr"]} onDone={() => (closed = true)} deps={{ request: req2 }} />);
  fireEvent.click(screen.getByRole("tab", { name: /粘贴文字/ }));
  fireEvent.change(screen.getByLabelText("讲义文字"), { target: { value: "Au demeurant. Du reste." } });
  fireEvent.click(screen.getByRole("button", { name: /提取/ }));
  await screen.findByText("au demeurant");
  fireEvent.click(screen.getByRole("button", { name: "加入" }));
  assert.equal(closed, false, "sheet stays open because the 2nd candidate hit the 500 cap");
  assert.equal(screen.queryByText("au demeurant"), null, "saved candidate removed from list");
  assert.ok(screen.getByText("du reste"), "unsaved candidate kept in list");
});

test("StudyCaptureSheet accepts camera JPEGs with empty file.type and auto-recovers from a single-page Gemini 120s timeout", async () => {
  let pageTries = 0;
  const reqTimeoutOnce = (async (_job: string, req: JsonRequest) => {
    if (req.schemaName === "study_material_page") {
      pageTries++;
      if (pageTries === 1) {
        throw new Error("Google Gemini 请求超时（超过 120 秒未完成），请检查网络或切换接口");
      }
      return PAGES.photo1;
    }
    if (req.schemaName === "grammar_extract") {
      return { items: [grammar("虚拟式（课堂讲义）", "le subjonctif", "subjonctif", [drill("Il faut que tu [viennes] demain.", ["viens", "viendras"])])] };
    }
    return { items: [] };
  }) as unknown as typeof aiJson;

  render(
    <StudyCaptureSheet
      defaultTargets={["grammar"]}
      onDone={() => {}}
      deps={{
        request: reqTimeoutOnce,
        readPhoto: async (f) => ({ mime: "image/jpeg", data: "photo1", name: f.name, width: 1200, height: 1600 }),
      }}
    />,
  );
  const input = document.querySelector('input[type="file"][accept="image/*"]') as HTMLInputElement;
  // Android / WebView camera roll file often arrives with empty MIME type ""
  const camFile = new File(["raw"], "IMG_20261130_140851.jpg", { type: "" });
  await act(async () => {
    fireEvent.change(input, { target: { files: [camFile] } });
  });
  fireEvent.click(screen.getByRole("button", { name: /识别 1 张讲义/ }));
  await screen.findByText("虚拟式（课堂讲义）");
  assert.equal(pageTries, 2, "retried automatically after the first timeout without showing 0 / 1 failure");
});
