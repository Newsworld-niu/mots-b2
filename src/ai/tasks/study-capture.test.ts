import assert from "node:assert/strict";
import { test } from "node:test";

import type { JsonRequest } from "../clients";
import {
  captureStudyItems,
  compileAiDrills,
  createStudyCaptureCache,
  expandAttachmentItems,
  extractExprDrafts,
  extractGrammarDrafts,
  fillExprDraft,
  generateDrillsForPoint,
  generateGrammarDraft,
  isRetryableVisionError,
  mergeStudyPages,
  recognizeStudyMaterial,
  studyPageText,
  type AiDrill,
  type StudyPage,
} from "./study-capture";
import { countPdfPages } from "../../lib/files";

const photo = (n: number) => ({ id: `p${n}`, name: `page${n}.jpg`, attachment: { mime: "image/jpeg", data: `photo${n}` } });
const page = (n: number): StudyPage => ({
  title: `Leçon ${n}`,
  blocks: [
    { type: "rule", text: `Règle ${n} : il faut que + subjonctif`, zh: "il faut que 后接虚拟式", wrong: "", right: "", rows: [] },
    { type: "pair", text: "", zh: "", wrong: "Il faut que tu viens.", right: "Il faut que tu viennes.", rows: [] },
    { type: "expression", text: "en dépit de", zh: "尽管", wrong: "", right: "", rows: [] },
  ],
  unsure: [],
});
const drill = (over: Partial<AiDrill>): AiDrill => ({ kind: "t", sentence: "", zh: "", hint: "", why: "", options: [], answers: [], wrong: "", right: "", given: "", tag: "", ...over });
const grammarItem = (over: Record<string, unknown> = {}) => ({
  title: "虚拟式：il faut que",
  fr: "Le subjonctif après il faut que",
  level: "B1",
  category: "tense",
  intro: "il faut que 后面用{v:虚拟式}",
  motto: "",
  rules: [{ h: "il faut que + 虚拟式", text: "表示必要", formula: ["il faut que + sujet + subjonctif"], examples: [{ fr: "Il faut que tu viennes.", zh: "你得来。" }] }],
  traps: ["不要用直陈式"],
  decide: [],
  tables: [{ title: "venir", headers: ["人称", "虚拟式"], rows: [["que je", "vienne"], ["que nous", "venions"]] }],
  pitfalls: [{ wrong: "Il faut que tu viens.", right: "Il faut que tu viennes.", why: "虚拟式" }],
  drills: [drill({ sentence: "Il faut que tu [viennes].", tag: "r0" })],
  note: "",
  builtinId: "",
  ...over,
});

test("recognizeStudyMaterial: one request per page, at most two at once, layout schema, thinking off", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const seen: JsonRequest[] = [];
  const request = (async (job: string, req: JsonRequest) => {
    assert.equal(job, "vision");
    seen.push(req);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    req.onDelta?.("xxxx");
    inFlight--;
    return page(Number(req.attachments![0].data.slice(5)));
  }) as never;
  const progress: number[] = [];
  const out = await recognizeStudyMaterial([1, 2, 3, 4].map(photo), { request, onProgress: (p) => progress.push(p.streamedChars) });
  assert.equal(seen.length, 4);
  assert.equal(maxInFlight, 2);
  assert.ok(seen.every((r) => r.schemaName === "study_material_page" && r.thinking === "off" && r.maxTokens === 8192 && r.attachments?.length === 1));
  assert.deepEqual([...out.results.keys()].sort(), ["p1", "p2", "p3", "p4"]);
  assert.equal(out.results.get("p3")?.title, "Leçon 3");
  assert.equal(Math.max(...progress), 16, "streamed characters of all pages");
  const text = studyPageText(out.results.get("p1")!);
  assert.match(text, /✗ Il faut que tu viens\. → ✓ Il faut que tu viennes\./);
  assert.match(text, /表达：en dépit de — 尽管/);
});

test("a 429 stops new pages; the next pass with the cache only reads what is missing", async () => {
  const cache = createStudyCaptureCache();
  const asked: string[] = [];
  let limited = true;
  const request = (async (_job: string, req: JsonRequest) => {
    const data = req.attachments![0].data;
    asked.push(data);
    if (data === "photo2" && limited) throw new Error("Gemini 429: quota");
    return page(Number(data.slice(5)));
  }) as never;
  const items = [1, 2, 3, 4, 5].map(photo);
  const first = await recognizeStudyMaterial(items, { request, concurrency: 1, cached: cache.pages, onItemDone: (id, r) => cache.pages.set(id, r) });
  assert.deepEqual(asked, ["photo1", "photo2"]);
  assert.deepEqual([...first.results.keys()], ["p1"]);
  assert.deepEqual(first.failures.map((f) => f.id), ["p2", "p3", "p4", "p5"]);
  assert.ok(first.failures.every((f) => /429/.test(f.error.message)));
  limited = false;
  asked.length = 0;
  const second = await recognizeStudyMaterial(items, { request, cached: cache.pages, onItemDone: (id, r) => cache.pages.set(id, r) });
  assert.deepEqual(asked.sort(), ["photo2", "photo3", "photo4", "photo5"]);
  assert.equal(second.results.size, 5);
  assert.equal(second.failures.length, 0);
});

test("grammar + expressions together: each page is read once, both extractions share the transcripts and are cached", async () => {
  const calls: { job: string; schema: string }[] = [];
  const request = (async (job: string, req: JsonRequest) => {
    calls.push({ job, schema: req.schemaName });
    if (req.schemaName === "study_material_page") return page(Number(req.attachments![0].data.slice(5)));
    if (req.schemaName === "grammar_extract") {
      assert.match(req.text, /Il faut que tu viennes/);
      return { items: [grammarItem({ builtinId: "subjonctif" })] };
    }
    if (req.schemaName === "expr_extract") {
      return { items: [{ group: "conn", fn: "让步", fr: "en dépit de", zh: "尽管", ex: "Il est sorti en dépit de la pluie.", exZh: "", note: "", alt: [], syn: [], frDef: "" }] };
    }
    throw new Error(`unexpected ${req.schemaName}`);
  }) as never;
  const cache = createStudyCaptureCache();
  const items = [1, 2, 3].map(photo);
  const out = await captureStudyItems(items, { protocols: ["grammar", "expr"], cache, request });
  const count = (s: string) => calls.filter((c) => c.schema === s).length;
  assert.equal(count("study_material_page"), 3, "the vision model reads each page once");
  assert.equal(count("grammar_extract"), 3);
  assert.equal(count("expr_extract"), 3);
  // the same point and the same expression on three pages are kept once
  assert.equal(out.grammar.length, 1);
  assert.equal(out.grammar[0].builtinId, "subjonctif");
  assert.equal(out.grammar[0].source, "p1");
  assert.equal(out.expr.length, 1);
  assert.equal(out.expr[0].expr?.ex, "Il est sorti [en dépit de] la pluie.", "the gap is put around the expression");
  // a second pass (say the learner unticks nothing and presses 继续) asks nothing again
  calls.length = 0;
  const again = await captureStudyItems(items, { protocols: ["grammar", "expr"], cache, request });
  assert.equal(calls.length, 0);
  assert.equal(again.grammar.length, 1);
  // only grammar ticked, on a cache that has the pages: no vision call either
  const onlyGrammar = await captureStudyItems(items, { protocols: ["grammar"], cache: { pages: cache.pages, drafts: new Map() }, request });
  assert.equal(calls.filter((c) => c.job === "vision").length, 0);
  assert.equal(onlyGrammar.grammar.length, 1);
});

test("a complex handout (as stitched from a continued Gemini answer) compiles; drills that cannot be placed are reported", async () => {
  const stitched = JSON.parse(
    JSON.stringify({
      items: [
        grammarItem({
          builtinId: "gd-notapoint",
          intro: "Je {c:lui {v:parle}",
          drills: [
            drill({ kind: "c", sentence: "Je pense [qu']il viendra.", options: ["que", "qu'", "quoi"], tag: "r0" }),
            drill({ kind: "t", sentence: "[L’]homme que tu vois est mon père.", tag: "t0" }),
            drill({ kind: "f", wrong: "Il faut que tu viens demain.", right: "Il faut que tu viennes demain." }),
            drill({ kind: "o", sentence: "Il faut que tu viennes." }),
            drill({ kind: "x", given: "Tu dois venir.", sentence: "Il faut que tu viennes." }),
            drill({ kind: "t", sentence: "Il [faut] que tu [viennes]." }),
            drill({ kind: "t", sentence: "Pas de trou ici." }),
            drill({ kind: "t", sentence: "Il faut que tu [viennes].", tag: "r9" }),
          ],
        }),
      ],
    }),
  );
  const request = (async (_job: string, req: JsonRequest) => {
    assert.equal(req.schemaName, "grammar_extract");
    return stitched;
  }) as never;
  const [d] = await extractGrammarDrafts("Leçon : le subjonctif …", { request });
  assert.equal(d.builtinId, "", "not a real built-in id");
  assert.equal(d.point.drills.length, 6);
  assert.deepEqual(
    d.point.drills.map((x) => x.k),
    ["c", "t", "f", "o", "x", "t"],
  );
  const [choice, typed] = d.point.drills;
  assert.ok(choice.k === "c" && choice.s.slice(choice.b[0], choice.b[1]) === "qu'" && choice.g === "r0");
  assert.ok(typed.k === "t" && typed.s.startsWith("L'homme") && typed.g === "t0");
  assert.equal(d.point.drills[5].g, undefined, "a tag past the point's rules is dropped");
  assert.deepEqual(d.drillErrors.map((e) => e.index), [5, 6]);
  assert.ok(!/\{c:lui \{/.test(d.point.intro), "broken marks repaired");
  assert.equal(d.point.tables?.[0].rows.length, 2);
});

test("generateGrammarDraft, generateDrillsForPoint, fillExprDraft, extractExprDrafts use their own schemas", async () => {
  const names: string[] = [];
  const request = (async (_job: string, req: JsonRequest) => {
    names.push(req.schemaName);
    if (req.schemaName === "grammar_draft") return grammarItem();
    if (req.schemaName === "grammar_drills") return { drills: [drill({ sentence: "Il faut qu'elle [parte]." }), drill({ kind: "f", wrong: "Il part.", right: "Il part." })] };
    if (req.schemaName === "expr_draft") return { group: "arg", fn: "观点", fr: "il me semble que", zh: "我觉得", ex: "[Il me semble que] tu as raison.", exZh: "", note: "", alt: [], syn: [], frDef: "" };
    return { items: [{ group: "zzz", fn: "", fr: "", zh: "x", ex: "y", exZh: "", note: "", alt: [], syn: [], frDef: "" }] };
  }) as never;
  const g = await generateGrammarDraft("il faut que", { request });
  assert.equal(g?.point.title, "虚拟式：il faut que");
  const more = await generateDrillsForPoint({ title: "t", rules: [{ h: "r" }], traps: [] }, { request, count: 2 });
  assert.equal(more.drills.length, 1);
  assert.equal(more.errors.length, 1);
  const e = await fillExprDraft({ fr: "il me semble que" }, { request });
  assert.equal(e.error, "");
  assert.equal(e.expr?.group, "arg");
  const bad = await extractExprDrafts("texte", { request });
  assert.equal(bad[0].expr, null);
  assert.ok(bad[0].error);
  assert.deepEqual(names, ["grammar_draft", "grammar_drills", "expr_draft", "expr_extract"]);
  assert.deepEqual(compileAiDrills(undefined).drills, []);
});

test("multi-page capture merges distinct material for the same grammar point, re-extracts on hint change, and splits multi-page PDFs", async () => {
  const pdfBytes = new TextEncoder().encode("%PDF-1.4\n1 0 obj << /Type /Pages /Count 3 >> endobj\n%%EOF");
  assert.equal(await countPdfPages(pdfBytes), 3);
  const { items, truncated } = expandAttachmentItems(
    [{ id: "pdf1", name: "cours.pdf", pageCount: 3, attachment: { mime: "application/pdf", data: "cGRm" } }],
    8,
  );
  assert.equal(truncated, false);
  assert.deepEqual(
    items.map((x) => [x.id, x.page?.index, x.page?.total]),
    [
      ["pdf1#p1", 1, 3],
      ["pdf1#p2", 2, 3],
      ["pdf1#p3", 3, 3],
    ],
  );

  const cache = createStudyCaptureCache();
  let visionCalls = 0;
  let extractCalls = 0;
  let failPage2Once = true;
  const request = (async (_job: string, req: JsonRequest) => {
    if (req.schemaName === "study_material_page") {
      visionCalls++;
      if (/page 2 of 3/.test(req.text) && failPage2Once) {
        failPage2Once = false;
        throw new Error("502 temporary gateway error");
      }
      const pNum = /page (\d+) of 3/.exec(req.text)?.[1] ?? "1";
      return page(Number(pNum));
    }
    if (req.schemaName === "grammar_extract") {
      extractCalls++;
      if (/Leçon 1/.test(req.text)) {
        return {
          items: [
            grammarItem({
              builtinId: "subjonctif",
              intro: "第 1 页总览",
              rules: [{ h: "触发词", text: "il faut que", formula: ["il faut que + subj."], examples: [{ fr: "Il faut que tu {v:viennes}.", zh: "你得来。" }] }],
              traps: ["espérer + indicatif"],
              drills: [drill({ sentence: "Il faut que tu [viennes].", tag: "r0" })],
            }),
          ],
        };
      }
      if (/Leçon 2/.test(req.text)) {
        return {
          items: [
            grammarItem({
              builtinId: "subjonctif",
              intro: "第 2 页不规则形式",
              rules: [
                { h: "不规则词干", text: "pouvoir → puiss-", formula: [], examples: [{ fr: "Bien qu'il {v:puisse} venir.", zh: "尽管他能来。" }] },
              ],
              traps: ["après que + indicatif"],
              pitfalls: [{ wrong: "Bien qu'il peut", right: "Bien qu'il puisse", why: "bien que 后用虚拟式" }],
              drills: [drill({ sentence: "Bien qu'il [puisse] venir, il reste.", tag: "r0" })],
            }),
          ],
        };
      }
      return { items: [] };
    }
    return { items: [] };
  }) as never;

  const pass1 = await captureStudyItems(items, { protocols: ["grammar"], cache, request, concurrency: 1 });
  assert.equal(pass1.failures.length, 1);
  assert.equal(pass1.failures[0].id, "pdf1#p2");

  const pass2 = await captureStudyItems(items, { protocols: ["grammar"], cache, request, concurrency: 1 });
  assert.equal(pass2.failures.length, 0);
  assert.equal(visionCalls, 4, "3 initial page calls + 1 retry for failed page 2 only");
  assert.equal(pass2.grammar.length, 1, "merged into one subjonctif draft");
  assert.equal(pass2.grammar[0].point.rules.length, 2, "rules from page 1 and page 2 both kept");
  assert.equal(pass2.grammar[0].point.traps.length, 2);
  assert.equal(pass2.grammar[0].point.pitfalls?.length, 2, "pitfalls from page 1 and page 2 both merged");
  assert.equal(pass2.grammar[0].point.drills.length, 2);
  assert.equal(pass2.grammar[0].point.drills[1].g, "r1", "page 2's r0 tag offset to merged r1");

  // Changing hint re-runs text extraction without re-running vision
  const prevExtracts = extractCalls;
  await captureStudyItems(items, { protocols: ["grammar"], cache, hint: "多出改错题", request, concurrency: 1 });
  assert.equal(visionCalls, 4, "vision transcript reused across hint changes");
  assert.equal(extractCalls, prevExtracts + 3, "drafts re-extracted for the new hint");
});

test("recognizeStudyMaterial: timed-out dense photo splits into top/bottom halves and deduplicates seam overlap; non-splittable page retries once", async () => {
  const calls: string[] = [];
  const sharedSeamRule = { type: "rule" as const, text: "Bien que + subjonctif", zh: "尽管", wrong: "", right: "", rows: [] };
  const request = (async (_job: string, req: JsonRequest) => {
    const att = req.attachments![0];
    calls.push(`${att.data}:${req.text}`);
    if (att.data === "dense-photo") {
      throw new Error("Google Gemini 请求超时（超过 120 秒未完成），请检查网络或切换接口");
    }
    if (att.data === "dense-top") {
      return {
        title: "La concession",
        blocks: [
          { type: "heading", text: "La concession", zh: "让步", wrong: "", right: "", rows: [] },
          sharedSeamRule,
        ],
        unsure: ["quoique"],
      };
    }
    if (att.data === "dense-bottom") {
      return {
        title: "",
        blocks: [
          sharedSeamRule, // duplicated in the 12% overlap strip -> deduplicated by mergeStudyPages
          { type: "example", text: "Bien qu'il pleuve, je sors.", zh: "尽管下雨我还是出门。", wrong: "", right: "", rows: [] },
        ],
        unsure: ["quoique", "malgré"],
      };
    }
    if (att.data === "flaky-pdf") {
      if (calls.filter((c) => c.startsWith("flaky-pdf:")).length === 1) {
        throw new Error("Google Gemini 请求超时（超过 75 秒无新数据返回），请检查网络或切换接口");
      }
      return page(1);
    }
    throw new Error(`unexpected ${att.data}`);
  }) as never;

  const out = await recognizeStudyMaterial(
    [
      { id: "img1", name: "IMG_20261130_140851.jpg", attachment: { mime: "image/jpeg", data: "dense-photo", width: 1200, height: 1600 } },
      { id: "pdf1#p1", name: "cours.pdf 第 1 页", attachment: { mime: "application/pdf", data: "flaky-pdf" }, page: { index: 1, total: 1 } },
    ],
    {
      request,
      concurrency: 1,
      splitImage: async (att) =>
        att.data === "dense-photo"
          ? [
              { mime: "image/jpeg", data: "dense-top", name: "top" },
              { mime: "image/jpeg", data: "dense-bottom", name: "bottom" },
            ]
          : null,
    },
  );

  assert.equal(out.failures.length, 0);
  const merged = out.results.get("img1")!;
  assert.equal(merged.title, "La concession");
  assert.equal(merged.blocks.length, 3, "overlapping seam rule kept once");
  assert.deepEqual(merged.unsure, ["quoique", "malgré"]);
  assert.ok(out.results.has("pdf1#p1"), "non-splittable PDF page succeeded on automatic retry");

  // Very tall stitched screenshot (ratio >= 2.4) splits proactively without wasting a full-page timeout first
  calls.length = 0;
  const tallOut = await recognizeStudyMaterial(
    [{ id: "tall1", name: "long-shot.jpg", attachment: { mime: "image/jpeg", data: "dense-photo", width: 960, height: 2800 } }],
    {
      request,
      splitImage: async () => [
        { mime: "image/jpeg", data: "dense-top", name: "top" },
        { mime: "image/jpeg", data: "dense-bottom", name: "bottom" },
      ],
    },
  );
  assert.equal(tallOut.failures.length, 0);
  assert.equal(calls.some((c) => c.startsWith("dense-photo:")), false, "tall image skipped doomed full-page call");
  assert.equal(calls.length, 2);

  // Seam merging keeps repeated headings outside the seam AND merges overlapping table rows across the seam
  const repeatedHeading = { type: "heading" as const, text: "Exemples", zh: "例句", wrong: "", right: "", rows: [] };
  const padding = Array.from({ length: 12 }, (_, i) => ({
    type: "paragraph" as const,
    text: `Ligne ${i + 1}`,
    zh: "",
    wrong: "",
    right: "",
    rows: [],
  }));
  const seamMerged = mergeStudyPages([
    {
      title: "Fiche",
      blocks: [
        repeatedHeading,
        ...padding,
        { type: "table", text: "", zh: "", wrong: "", right: "", rows: [["Pronom", "Forme"], ["je", "puisse"], ["tu", "puisses"]] },
      ],
      unsure: [],
    },
    {
      title: "",
      blocks: [
        { type: "table", text: "", zh: "", wrong: "", right: "", rows: [["Pronom", "Forme"], ["tu", "puisses"], ["il", "puisse"]] },
        ...padding.map((b, i) => ({ ...b, text: `Suite ${i + 1}` })),
        repeatedHeading,
      ],
      unsure: [],
    },
  ]);
  const headings = seamMerged.blocks.filter((b) => b.type === "heading" && b.text === "Exemples");
  assert.equal(headings.length, 2, "identical headings in separate exercises outside seam are preserved");
  const tables = seamMerged.blocks.filter((b) => b.type === "table");
  assert.equal(tables.length, 1, "split table merged into a single table block");
  assert.deepEqual(tables[0].rows, [
    ["Pronom", "Forme"],
    ["je", "puisse"],
    ["tu", "puisses"],
    ["il", "puisse"],
  ]);
  assert.equal(isRetryableVisionError(new Error("OpenAI 返回 502：Bad Gateway")), true);
  assert.equal(isRetryableVisionError(new Error("Google Gemini 流式响应中断，请检查网络后重试")), true);
});
