import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { defaultAiConfig, setAiConfig } from "../ai/config";
import { gradeSpeaking } from "../ai/tasks/exam";
import { gradeTrackSpeaking } from "../ai/tasks/speaking-tracks";
import { gradeEssay } from "../ai/tasks/writing";
import { gradeTrackWriting } from "../ai/tasks/writing-tracks";
import { AtlasContext } from "../atlas/context";
import { resetGrammarCache } from "../atlas/grammar";
import { ESSAY_TASKS } from "../lib/essay";
import { SPEAKING_SUBJECTS } from "../lib/exam";
import type { GrammarData, GrammarMeta } from "../lib/grammar";
import { TCF_SPEAKING_SUITES, TEF_SPEAKING_SUITES } from "../lib/speaking-tracks";
import { TCF_WRITING_SUITES, TEF_WRITING_SUITES } from "../lib/writing-tracks";
import { applyCreateCustomGrammar } from "../store/grammar-custom";
import { flush, resetProgress, store } from "../store/store";
import { evictingAtlas } from "../test-atlas";

register(
  "data:text/javascript," +
    encodeURIComponent(
      'export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }',
    ),
);

const { EssayStudio } = await import("./Essay");

const grammarFull: GrammarData = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8"));
const grammarMeta: GrammarMeta = JSON.parse(readFileSync(new URL("../../public/atlas/grammar-meta.json", import.meta.url), "utf8"));
const atlas = evictingAtlas([]).atlas;
const realFetch = globalThis.fetch;

const SAMPLE_LETTER = [
  "Chère Julie,",
  "Merci beaucoup pour ton message et pour ta gentille invitation. Je suis très contente de savoir que tu organises une fête pour ton anniversaire samedi prochain.",
  "Malheureusement, je ne pourrai pas venir le soir parce que je dois travailler jusqu'à vingt heures. Hier, je suis allée voir mon chef et il fait beau, mais il n'a pas voulu changer mon emploi du temps.",
  "En revanche, je peux passer chez toi dans l'après-midi pour t'aider à préparer le repas et à décorer la maison. Je pourrais aussi apporter un gâteau au chocolat, puisque tu l'aimes beaucoup.",
  "Dis-moi si cela te convient et à quelle heure je peux arriver. J'ai hâte de te voir et de rencontrer tes nouveaux amis de l'université.",
  "Je t'embrasse très fort,",
  "Claire",
].join("\n\n");

function mockMarking(corrections: Array<{ wrong: string; right: string; type: string; why: string; point: string }>) {
  return {
    taskAudit: {
      addressedPoints: ["回应了邀请"],
      missingOrDrifted: [],
      offTopic: "none",
      wrongGenre: false,
      registerViolation: false,
    },
    corrections,
    profile: {
      hasSystematicB1Errors: false,
      repetitiveBasicLexis: false,
      mechanicalB1Structure: false,
      exceedsB2ToC1: false,
    },
    scores: { task: 3, coherence: 3, socio: 3, lexique: 3, morpho: 3 },
    comment: "整体清楚，时态还要注意。",
    strengths: ["回应了邀请"],
    todo: ["注意过去时的配合"],
    rewrite: SAMPLE_LETTER.replace("il fait beau", "il faisait beau"),
  };
}

const DEFAULT_CORRECTION = {
  wrong: "il fait beau",
  right: "il faisait beau",
  type: "tense",
  why: "过去的背景用未完成过去时。",
  point: "imparfait",
};

function enableAi() {
  const cfg = defaultAiConfig();
  setAiConfig({
    ...cfg,
    keys: { ...cfg.keys, openai: "test-key" },
    text: { provider: "openai", model: "gpt-5-mini" },
  });
}

function disableAi() {
  setAiConfig(defaultAiConfig());
}

function urlOf(input: RequestInfo | URL): string {
  return typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
}

function parseAiUserPayload(init?: RequestInit): Record<string, unknown> {
  const body = JSON.parse(String(init?.body ?? "{}")) as { messages?: Array<{ content?: unknown }> };
  const content = body.messages?.[1]?.content;
  const raw = Array.isArray(content) ? String((content[0] as { text?: string })?.text ?? "{}") : String(content ?? "{}");
  return JSON.parse(raw) as Record<string, unknown>;
}

function openRecommendedTaskAndFill() {
  const view = render(
    <AtlasContext.Provider value={atlas}>
      <EssayStudio onExit={() => {}} />
    </AtlasContext.Provider>,
  );
  const rec = document.querySelector(".essay-task.is-rec") as HTMLButtonElement | null;
  assert.ok(rec, "recommended essay task should render");
  fireEvent.click(rec);
  const textarea = screen.getByLabelText("在这里写法语作文") as HTMLTextAreaElement;
  fireEvent.change(textarea, { target: { value: SAMPLE_LETTER } });
  return { view, textarea };
}

async function flushMicrotasks(turns = 12) {
  await act(async () => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  resetGrammarCache();
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  store.settings({ examTrack: "delf" });
  enableAi();
});

afterEach(() => {
  cleanup();
  resetGrammarCache();
  resetProgress();
  flush();
  globalThis.fetch = realFetch;
  resetTestDom();
});

test("语法目录载入失败时交稿：不卡死、不误收错句、保留草稿、给出可见提示，恢复后重试成功", async () => {
  const aiCalls: Record<string, unknown>[] = [];
  let failGrammar = true;
  let grammarFetches = 0;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (/\/ping$/.test(url)) {
      return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      grammarFetches++;
      if (failGrammar) return new Response("server error", { status: 500 });
      const payload = url.endsWith("grammar-meta.json") ? grammarMeta : grammarFull;
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/chat\/completions/.test(url)) {
      aiCalls.push(parseAiUserPayload(init));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockMarking([DEFAULT_CORRECTION])) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  openRecommendedTaskAndFill();
  fireEvent.click(screen.getByRole("button", { name: /交给 AI 批改/ }));

  const alertEl = await screen.findByRole("alert");
  assert.match(alertEl.textContent ?? "", /语法.*加载失败/);
  assert.equal(aiCalls.length, 0, "must not call AI grading when grammar catalogue failed to load");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "must not harvest notes on grammar load failure");
  assert.equal(store.get().progress.essays?.length ?? 0, 0, "must not save graded essay on grammar load failure");
  assert.equal((screen.getByLabelText("在这里写法语作文") as HTMLTextAreaElement).value, SAMPLE_LETTER);

  // Recover grammar endpoint and retry: cache was cleared on failure so retry re-fetches and succeeds
  const fetchesBeforeRetry = grammarFetches;
  failGrammar = false;
  fireEvent.click(screen.getByRole("button", { name: /交给 AI 批改/ }));

  await waitFor(() => {
    assert.ok(document.querySelector(".essay-total"), "retry should render grading result");
  });
  assert.ok(grammarFetches > fetchesBeforeRetry, "retry must re-fetch grammar catalogue after failure");
  assert.equal(store.get().progress.essays?.[0]?.fb?.corrections[0]?.point, "imparfait");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0);

  fireEvent.click(screen.getByText(/逐处修改/));
  assert.match(document.querySelector(".essay-point")?.textContent ?? "", /未完成过去时/);
  const keepBtn = screen.getByRole("button", { name: /存进错句本/ }) as HTMLButtonElement;
  assert.equal(keepBtn.disabled, false);
});

test("语法目录尚未就绪时交稿：等待目录（含用户自建语法点）就绪后再批改，保留合法 point 且不误收错句", async () => {
  let customId = "";
  act(() => {
    store.progress((p) => {
      const r = applyCreateCustomGrammar(p, { title: "我的课：tant que 专题", level: "B2" });
      customId = r.result.ok ? r.result.value : "";
      return r.p;
    });
  });
  assert.match(customId, /^ug-/);

  const aiCalls: Record<string, unknown>[] = [];
  let releaseGrammar: (() => void) | null = null;
  const grammarGate = new Promise<void>((resolve) => {
    releaseGrammar = resolve;
  });

  const corrections = [
    DEFAULT_CORRECTION,
    {
      wrong: "pendant qu'il pleuvra",
      right: "tant qu'il pleuvra",
      type: "word-choice",
      why: "表示持续条件用 tant que。",
      point: customId,
    },
  ];

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (/\/ping$/.test(url)) {
      return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar-meta\.json$/.test(url)) {
      await grammarGate;
      return new Response(JSON.stringify(grammarMeta), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar\.json$/.test(url)) {
      await grammarGate;
      return new Response(JSON.stringify(grammarFull), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/chat\/completions/.test(url)) {
      aiCalls.push(parseAiUserPayload(init));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockMarking(corrections)) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  openRecommendedTaskAndFill();
  fireEvent.click(screen.getByRole("button", { name: /交给 AI 批改/ }));

  // While grammar catalogue is still pending, AI must not have been called yet and UI stays in grading busy state
  await flushMicrotasks();
  assert.equal(aiCalls.length, 0, "AI grading must wait for grammar catalogue instead of sending empty points");
  assert.ok(screen.getByText(/AI 批改中/), "busy indicator should show while waiting for grammar catalogue");

  releaseGrammar!();

  await waitFor(() => {
    assert.ok(document.querySelector(".essay-total"), "grading result should render after grammar resolves");
  });

  const savedEssay = store.get().progress.essays?.[0];
  assert.ok(savedEssay?.fb, "graded essay should be saved");
  assert.deepEqual(
    savedEssay.fb.corrections.map((c) => c.point),
    ["imparfait", customId],
    "both built-in and custom grammar point ids must be preserved",
  );
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "grammar mistakes must NOT be auto-harvested");

  assert.equal(aiCalls.length, 1);
  const sentPoints = (aiCalls[0].grammarPoints as Array<{ id: string; title: string }>) ?? [];
  assert.ok(sentPoints.some((p) => p.id === "imparfait"));
  assert.ok(sentPoints.some((p) => p.id === customId && p.title === "我的课：tant que 专题"));

  fireEvent.click(screen.getByText(/逐处修改/));
  const links = [...document.querySelectorAll(".essay-point")].map((el) => el.textContent ?? "");
  assert.ok(links.some((t) => /未完成过去时/.test(t)));
  assert.ok(links.some((t) => /我的课：tant que 专题/.test(t)));
  const keepBtns = screen.getAllByRole("button", { name: /存进错句本/ }) as HTMLButtonElement[];
  assert.equal(keepBtns.length, 2);
  assert.ok(keepBtns.every((b) => !b.disabled), "存进错句本 buttons must be enabled");
});

test("等待语法目录期间取消或离开：不会在目录返回后继续发 AI 请求或写入存储", async () => {
  const aiCalls: Record<string, unknown>[] = [];
  let releaseGrammar: (() => void) | null = null;
  const grammarGate = new Promise<void>((resolve) => {
    releaseGrammar = resolve;
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (/\/ping$/.test(url)) {
      return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      await grammarGate;
      const payload = url.endsWith("grammar-meta.json") ? grammarMeta : grammarFull;
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/chat\/completions/.test(url)) {
      aiCalls.push(parseAiUserPayload(init));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockMarking([DEFAULT_CORRECTION])) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  openRecommendedTaskAndFill();
  fireEvent.click(screen.getByRole("button", { name: /交给 AI 批改/ }));
  await flushMicrotasks();

  // Click cancel while still waiting for grammar catalogue
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => {
    assert.ok(screen.getByRole("button", { name: /交给 AI 批改/ }));
  });
  assert.equal(screen.queryByRole("alert"), null, "user cancel must not show error alert");

  // Even after the shared grammar fetch resolves, cancelled grading must never fire AI or write storage
  releaseGrammar!();
  await flushMicrotasks();
  assert.equal(aiCalls.length, 0);
  assert.equal(store.get().progress.essays?.length ?? 0, 0);
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0);

  // Also test unmount during pending grammar load
  cleanup();
  resetGrammarCache();
  let releaseGrammar2: (() => void) | null = null;
  const grammarGate2 = new Promise<void>((resolve) => {
    releaseGrammar2 = resolve;
  });
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (/\/ping$/.test(url)) {
      return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      await grammarGate2;
      const payload = url.endsWith("grammar-meta.json") ? grammarMeta : grammarFull;
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/chat\/completions/.test(url)) {
      aiCalls.push(parseAiUserPayload(init));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockMarking([DEFAULT_CORRECTION])) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const { view } = openRecommendedTaskAndFill();
  fireEvent.click(screen.getByRole("button", { name: /交给 AI 批改/ }));
  await flushMicrotasks();
  view.unmount();
  releaseGrammar2!();
  await flushMicrotasks();
  assert.equal(aiCalls.length, 0, "unmounted submit must not fire AI after grammar resolves");
  assert.equal(store.get().progress.essays?.length ?? 0, 0);
});

test("未配置 AI 时自评路径不受语法目录加载状态阻塞", async () => {
  disableAi();
  // Grammar fetch stays pending forever
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      return new Promise<Response>(() => {});
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  openRecommendedTaskAndFill();
  fireEvent.click(screen.getByRole("button", { name: /保存并自己检查/ }));

  await waitFor(() => {
    assert.ok(screen.getByText("离线对照官方评分表自评（0–5 分）"));
  });
  assert.equal(store.get().progress.essays?.length, 1);
  assert.equal(store.get().progress.essays?.[0]?.fb, undefined);
});

test("所有 AI 批改任务（DELF 写作/口语、TCF/TEF 写作/口语）均共用已就绪语法目录并保留合法 point", async () => {
  const aiPayloads: Record<string, unknown>[] = [];
  let releaseGrammar: (() => void) | null = null;
  const grammarGate = new Promise<void>((resolve) => {
    releaseGrammar = resolve;
  });

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (/\/ping$/.test(url)) {
      return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      await grammarGate;
      const payload = url.endsWith("grammar-meta.json") ? grammarMeta : grammarFull;
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/chat\/completions/.test(url)) {
      const parsed = parseAiUserPayload(init);
      aiPayloads.push(parsed);
      const body = JSON.parse(String(init?.body ?? "{}")) as { response_format?: { json_schema?: { name?: string } } };
      const schemaName = body.response_format?.json_schema?.name ?? "";
      let content: unknown;
      if (schemaName === "essay_marking") {
        content = mockMarking([DEFAULT_CORRECTION]);
      } else if (schemaName === "speaking_assessment") {
        content = {
          monologueAudit: { problematiqueQuote: "Faut-il...", isPureSummary: false, planClear: true, concessionMade: true },
          debateAudit: { concessionsMade: 1, evasionsCount: 0, usedInformalTu: false },
          corrections: [DEFAULT_CORRECTION],
          offTopic: "none",
          pastedFromDoc: false,
          cursoryDebate: false,
          scores: { monologue: 3, interaction: 3, lexique: 3, morpho: 3 },
          comment: "不错。",
          strengths: ["结构清晰"],
          todo: ["注意时态"],
          rewrite: "Je pense que...",
        };
      } else if (schemaName === "tcf_writing_grade" || schemaName === "tef_writing_grade") {
        content = {
          audit: { offTopicOrBlankTasks: [], tcfDocCopiedVerbatim: false, tefPastTensesAndPassiveUsed: true, tefFormalLetterFrameOk: true },
          corrections: [DEFAULT_CORRECTION],
          scores: { partA: 3, partB: 3, lexique: 3, morpho: 3 },
          taskNotes: [{ label: "T1", feedbackZh: "清楚", modelUpgradeFr: "Bonjour..." }],
          comment: "不错。",
          strengths: ["切题"],
          todo: ["注意时态"],
        };
      } else {
        content = {
          audit: { part1Fulfilled: true, questionVarietyNote: "ok", argumentationOrPersuasionNote: "ok", registerViolationConfirmed: false },
          corrections: [DEFAULT_CORRECTION],
          scores: { crit1: 3, crit2: 3, lexique: 3, morpho: 3 },
          comment: "不错。",
          strengths: ["流利"],
          todo: ["注意时态"],
          modelSamples: [{ label: "示范", fr: "Pourriez-vous..." }],
        };
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(content) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const pEssay = gradeEssay({ task: ESSAY_TASKS[0], text: SAMPLE_LETTER });
  const pSpeak = gradeSpeaking({
    subject: SPEAKING_SUBJECTS[0],
    transcript: SAMPLE_LETTER,
    turns: [{ q: "Pourquoi ?", a: "Parce que c'est utile." }],
    typed: true,
  });
  const pTcfW = gradeTrackWriting({
    track: "tcf",
    suite: TCF_WRITING_SUITES[0],
    texts: [SAMPLE_LETTER, SAMPLE_LETTER, SAMPLE_LETTER],
  });
  const pTefW = gradeTrackWriting({
    track: "tef",
    suite: TEF_WRITING_SUITES[0],
    secAText: SAMPLE_LETTER,
    secBText: SAMPLE_LETTER,
  });
  const pTcfS = gradeTrackSpeaking({
    track: "tcf",
    suite: TCF_SPEAKING_SUITES[0],
    t1Transcript: SAMPLE_LETTER,
    t2Turns: [{ speaker: "candidate", text: "Pourriez-vous préciser les horaires ?" }],
    t3Transcript: SAMPLE_LETTER,
    typed: true,
  });
  const pTefS = gradeTrackSpeaking({
    track: "tef",
    suite: TEF_SPEAKING_SUITES[0],
    secATurns: [{ speaker: "candidate", text: "Pourriez-vous m'indiquer le tarif ?" }],
    secBTurns: [{ speaker: "candidate", text: "Tu devrais vraiment essayer ce cours !" }],
    typed: true,
  });

  await flushMicrotasks();
  assert.equal(aiPayloads.length, 0, "none of the 6 grading paths may call AI before grammar catalogue resolves");

  releaseGrammar!();
  const [fbEssay, fbSpeak, fbTcfW, fbTefW, fbTcfS, fbTefS] = await Promise.all([pEssay, pSpeak, pTcfW, pTefW, pTcfS, pTefS]);

  assert.equal(aiPayloads.length, 6);
  for (const payload of aiPayloads) {
    const pts = (payload.grammarPoints as Array<{ id: string }>) ?? [];
    assert.ok(pts.some((p) => p.id === "imparfait"), "every AI grading request must carry ready grammarPoints");
  }
  assert.equal(fbEssay.corrections[0]?.point, "imparfait");
  assert.equal(fbSpeak.corrections[0]?.point, "imparfait");
  assert.equal(fbTcfW.corrections[0]?.point, "imparfait");
  assert.equal(fbTefW.corrections[0]?.point, "imparfait");
  assert.equal(fbTcfS.corrections[0]?.point, "imparfait");
  assert.equal(fbTefS.corrections[0]?.point, "imparfait");
});

test("第二稿交稿时语法目录尚未就绪：同样等待目录就绪、保留合法 point 且不误收错句", async () => {
  const aiCalls: Record<string, unknown>[] = [];
  let releaseGrammar: (() => void) | null = null;
  const grammarGate = new Promise<void>((resolve) => {
    releaseGrammar = resolve;
  });
  let gateActive = false;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = urlOf(input);
    if (/\/ping$/.test(url)) {
      return new Response(JSON.stringify({ ok: false }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      if (gateActive) await grammarGate;
      const payload = url.endsWith("grammar-meta.json") ? grammarMeta : grammarFull;
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (/chat\/completions/.test(url)) {
      aiCalls.push(parseAiUserPayload(init));
      return new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockMarking([DEFAULT_CORRECTION])) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  openRecommendedTaskAndFill();
  fireEvent.click(screen.getByRole("button", { name: /交给 AI 批改/ }));
  await waitFor(() => assert.ok(document.querySelector(".essay-total")));

  // Simulate revision submission before grammar cache is ready
  resetGrammarCache();
  gateActive = true;
  fireEvent.click(screen.getByRole("button", { name: /照批改改一稿/ }));
  const revBox = screen.getByLabelText("第二稿") as HTMLTextAreaElement;
  fireEvent.change(revBox, { target: { value: `${SAMPLE_LETTER}\n\nP.-S. Merci encore !` } });
  fireEvent.click(screen.getByRole("button", { name: /交第二稿/ }));

  await flushMicrotasks();
  assert.equal(aiCalls.length, 1, "revision grading must wait for grammar catalogue");

  releaseGrammar!();
  await waitFor(() => assert.ok(document.querySelector(".essay-gain")));
  assert.equal(aiCalls.length, 2);
  assert.equal(store.get().progress.essays?.[0]?.rev?.fb?.corrections[0]?.point, "imparfait");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0);
});
