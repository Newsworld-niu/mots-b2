import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { defaultAiConfig, setAiConfig } from "../ai/config";
import { resetGrammarCache } from "../atlas/grammar";
import type { GrammarData, GrammarMeta } from "../lib/grammar";
import { flush, resetProgress, store } from "../store/store";
import { initialMock, loadMock, saveMock } from "./mock/state";

register(
  "data:text/javascript," +
    encodeURIComponent(
      'export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }',
    ),
);

const { MockExam } = await import("./MockExam");

const grammarFull: GrammarData = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8"));
const grammarMeta: GrammarMeta = JSON.parse(readFileSync(new URL("../../public/atlas/grammar-meta.json", import.meta.url), "utf8"));
const realFetch = globalThis.fetch;

const SAMPLE_PE =
  "Madame, Monsieur, je vous écris pour proposer des solutions concrètes. Hier, il fait beau mais le réseau de transport restait saturé. Il faudrait donc investir dans les lignes locales.";

const DEFAULT_CORRECTION = {
  wrong: "il fait beau",
  right: "il faisait beau",
  type: "tense",
  why: "过去的背景用未完成过去时。",
  point: "imparfait",
};

function mockEssayResponse() {
  return {
    taskAudit: {
      addressedPoints: ["提出了建议"],
      missingOrDrifted: [],
      offTopic: "none",
      wrongGenre: false,
      registerViolation: false,
    },
    corrections: [DEFAULT_CORRECTION],
    profile: {
      hasSystematicB1Errors: false,
      repetitiveBasicLexis: false,
      mechanicalB1Structure: false,
      exceedsB2ToC1: false,
    },
    scores: { task: 3, coherence: 3, socio: 3, lexique: 3, morpho: 3 },
    comment: "整体清晰，注意过去时态。",
    strengths: ["观点明确"],
    todo: ["注意未完成过去时"],
    rewrite: SAMPLE_PE.replace("il fait beau", "il faisait beau"),
  };
}

function mockSpeakingResponse() {
  return {
    monologueAudit: {
      problematiqueQuote: "Faut-il encourager le télétravail ?",
      isPureSummary: false,
      planClear: true,
      concessionMade: true,
    },
    debateAudit: {
      concessionsMade: 1,
      evasionsCount: 0,
      usedInformalTu: false,
    },
    corrections: [DEFAULT_CORRECTION],
    offTopic: "none",
    pastedFromDoc: false,
    cursoryDebate: false,
    scores: { monologue: 3, interaction: 3, lexique: 3, morpho: 3 },
    comment: "表达流畅，注意过去时态。",
    strengths: ["论证有条理"],
    todo: ["巩固未完成过去时"],
    rewrite: "Hier, il faisait beau et le télétravail m'a permis de gagner du temps.",
  };
}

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

async function flushMicrotasks(turns = 16) {
  await act(async () => {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  });
}

beforeEach(() => {
  resetGrammarCache();
  store.useDataset("francais-b2-lexicon");
  resetProgress();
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

test("R1: 模考 PE 交卷时 grammar-meta 500 保留原稿与锁卷状态，不落入 pe_grade 或保存无反馈作文，恢复后重试成功且仅保存一次", async () => {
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
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockEssayResponse()) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  saveMock({
    ...initialMock(0, true),
    stage: "pe",
    peText: SAMPLE_PE,
    writtenLeftSec: 1200,
    peLeftSec: 1200,
  });

  render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));
  fireEvent.click(screen.getByRole("button", { name: /提交并由 AI 批改/ }));

  const alertEl = await screen.findByRole("alert");
  assert.match(alertEl.textContent ?? "", /语法目录加载失败（500）/);
  assert.equal(loadMock()?.stage, "pe", "PE catalogue failure must NOT persist pe_grade");
  assert.equal(screen.queryByText(/PE 写作对照自评/), null);
  assert.equal(aiCalls.length, 0, "must not call AI when grammar-meta failed");
  assert.equal(store.get().progress.essays?.length ?? 0, 0, "must not save an ungraded essay on catalogue failure");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "must not harvest notes on catalogue failure");

  const textarea = document.querySelector("textarea.essay-input") as HTMLTextAreaElement | null;
  assert.ok(textarea, "PE draft textarea should remain visible");
  assert.equal(textarea.value, SAMPLE_PE, "original PE draft must be preserved");
  assert.equal(textarea.readOnly, true, "PE draft must stay locked after submit");
  assert.equal(document.querySelector(".accent-keys"), null, "AccentKeys must be hidden while PE is locked");
  fireEvent.change(textarea, { target: { value: "tampered draft" } });
  assert.equal(textarea.value, SAMPLE_PE, "locked PE draft must reject edits");

  const fetchesBeforeRetry = grammarFetches;
  failGrammar = false;
  fireEvent.click(screen.getByRole("button", { name: /重试 AI 批改/ }));

  await waitFor(() => {
    assert.ok(screen.getByText("2h30 笔试部分已完成！"), "retry should advance to break_po with AI feedback");
  });

  assert.ok(grammarFetches > fetchesBeforeRetry, "retry must re-fetch grammar-meta.json after 500");
  assert.equal(aiCalls.length, 1);
  const sentPoints = (aiCalls[0].grammarPoints as Array<{ id: string }>) ?? [];
  assert.ok(sentPoints.some((p) => p.id === "imparfait"));
  assert.equal(loadMock()?.stage, "break_po");
  assert.equal(store.get().progress.essays?.length, 1, "only one graded essay should be saved");
  assert.equal(store.get().progress.essays?.[0]?.fb?.corrections[0]?.point, "imparfait");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "grammar mistake must not be auto-harvested");

  fireEvent.click(screen.getByText(/逐处修改/));
  assert.match(document.querySelector(".essay-point")?.textContent ?? "", /未完成过去时/);
  const keepBtn = screen.getByRole("button", { name: /存进错句本/ }) as HTMLButtonElement;
  assert.equal(keepBtn.disabled, false);
});

test("R1: 模考 PO 辩论交卷时 grammar-meta 500 保留口语回答与锁卷状态，不落入 po_grade，恢复后重试成功且仅保存一次", async () => {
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
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockSpeakingResponse()) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  const monologue = "Je pense que le télétravail permet de réduire le stress quotidien et de mieux équilibrer vie professionnelle et vie privée.";
  const debateAnswer = "Hier, il fait beau et j'ai pu finir mon dossier sans perdre deux heures dans les transports.";

  saveMock({
    ...initialMock(0, true),
    stage: "po_debate",
    poSaid: monologue,
    poTurns: [{ q: "Quels sont les risques du télétravail ?", a: debateAnswer }],
    poDebateSec: 180,
  });

  render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));
  fireEvent.click(screen.getByRole("button", { name: /结束辩论并进入评分/ }));

  const alertEl = await screen.findByRole("alert");
  assert.match(alertEl.textContent ?? "", /语法目录加载失败（500）/);
  assert.equal(loadMock()?.stage, "po_debate", "PO catalogue failure must NOT persist po_grade");
  assert.equal(screen.queryByText(/PO 口语评分/), null);
  assert.equal(aiCalls.length, 0, "must not call AI when grammar-meta failed");
  assert.equal(store.get().progress.speakCorrections?.length ?? 0, 0);
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0);

  const debateBox = document.querySelector("textarea.essay-notes") as HTMLTextAreaElement | null;
  assert.ok(debateBox, "PO debate answer textarea should remain visible");
  assert.equal(debateBox.value, debateAnswer, "PO debate answer must be preserved");
  assert.equal(debateBox.readOnly, true, "PO debate answer must be locked after submit");
  assert.equal((screen.getByRole("button", { name: /下一个考官追问/ }) as HTMLButtonElement).disabled, true);
  assert.equal(loadMock()?.poSaid, monologue, "PO monologue must be preserved");

  const fetchesBeforeRetry = grammarFetches;
  failGrammar = false;
  fireEvent.click(screen.getByRole("button", { name: /重试 AI 批改/ }));

  await waitFor(() => {
    assert.ok(screen.getByText(/PO 口语评分（满分 25）/), "retry should advance to po_grade with AI feedback");
  });

  assert.ok(grammarFetches > fetchesBeforeRetry, "retry must re-fetch grammar-meta.json after 500");
  assert.equal(aiCalls.length, 1);
  const sentPoints = (aiCalls[0].grammarPoints as Array<{ id: string }>) ?? [];
  assert.ok(sentPoints.some((p) => p.id === "imparfait"));
  assert.equal(screen.queryByText(/官方五项口语自评/), null, "AI grading result must render instead of offline rubric");
  assert.equal(store.get().progress.speakCorrections?.length, 1);
  assert.equal(store.get().progress.speakCorrections?.[0]?.corrections[0]?.point, "imparfait");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "grammar mistake must not be auto-harvested");

  fireEvent.click(screen.getByText(/逐处修改/));
  assert.match(document.querySelector(".essay-point")?.textContent ?? "", /未完成过去时/);
});

test("R1: 未配置 AI 时 PE 与 PO 离线自评不受语法目录失败影响", async () => {
  disableAi();
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = urlOf(input);
    if (/atlas\/grammar(?:-meta)?\.json$/.test(url)) {
      return new Response("server error", { status: 500 });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  saveMock({
    ...initialMock(0, true),
    stage: "pe",
    peText: SAMPLE_PE,
    writtenLeftSec: 1200,
    peLeftSec: 1200,
  });

  const peView = render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));
  fireEvent.click(screen.getByRole("button", { name: /提交并对照静态 B2\+ 范文自评/ }));
  await waitFor(() => {
    assert.ok(screen.getByText(/PE 写作对照自评/));
  });
  assert.equal(store.get().progress.essays?.length, 1);
  assert.equal(store.get().progress.essays?.[0]?.fb, undefined);
  peView.unmount();

  saveMock({
    ...initialMock(0, true),
    stage: "po_debate",
    poSaid: "Mon exposé sur l'éducation.",
    poTurns: [{ q: "Pourquoi ?", a: "Parce que c'est essentiel." }],
    poDebateSec: 90,
  });

  render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));
  fireEvent.click(screen.getByRole("button", { name: /结束辩论并进入评分/ }));
  await waitFor(() => {
    assert.ok(screen.getByText(/官方五项口语自评/));
  });
});

test("R2: 双计时归零恢复后退出或卸载再释放语法目录，断言零 AI 请求、零新增作文与笔记", async () => {
  const aiCalls: Record<string, unknown>[] = [];
  let releaseGrammar: (() => void) | null = null;
  let grammarGate = new Promise<void>((resolve) => {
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
      return new Response(JSON.stringify({ error: { message: "bad request" } }), {
        status: 400,
        headers: { "content-type": "application/json" },
      });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  saveMock({
    ...initialMock(0, true),
    stage: "pe",
    peText: "Bonjour ma classe",
    writtenLeftSec: 0,
    peLeftSec: 0,
  });

  render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));

  await waitFor(() => {
    assert.ok(screen.getByRole("button", { name: /AI 批改中…/ }));
  });
  assert.equal(aiCalls.length, 0);

  fireEvent.click(screen.getByRole("button", { name: /退出模考（进度保留）/ }));
  await waitFor(() => {
    assert.ok(screen.getByRole("button", { name: /继续上次未完成模考/ }));
  });

  releaseGrammar!();
  await flushMicrotasks();

  assert.equal(aiCalls.length, 0, "exiting while double-zero submit awaits catalogue must not fire AI");
  assert.equal(store.get().progress.essays?.length ?? 0, 0, "must not save essay after exit");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "must not save notes after exit");
  assert.equal(loadMock()?.stage, "pe");
  assert.equal(loadMock()?.peText, "Bonjour ma classe");

  // Unmount variant
  cleanup();
  resetGrammarCache();
  grammarGate = new Promise<void>((resolve) => {
    releaseGrammar = resolve;
  });

  const view2 = render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));
  await waitFor(() => {
    assert.ok(screen.getByRole("button", { name: /AI 批改中…/ }));
  });

  view2.unmount();
  releaseGrammar!();
  await flushMicrotasks();

  assert.equal(aiCalls.length, 0, "unmounting while double-zero submit awaits catalogue must not fire AI");
  assert.equal(store.get().progress.essays?.length ?? 0, 0, "must not save essay after unmount");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0, "must not save notes after unmount");
});

test("R2: 双计时归零恢复且未退出时，释放语法目录后仅批改一次并仅保存一篇作文", async () => {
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
        JSON.stringify({ choices: [{ message: { content: JSON.stringify(mockEssayResponse()) }, finish_reason: "stop" }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;

  saveMock({
    ...initialMock(0, true),
    stage: "pe",
    peText: "Bonjour ma classe",
    writtenLeftSec: 0,
    peLeftSec: 0,
  });

  render(<MockExam onExit={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /继续上次未完成模考/ }));

  await waitFor(() => {
    assert.ok(screen.getByRole("button", { name: /AI 批改中…/ }));
  });
  await flushMicrotasks();
  assert.equal(aiCalls.length, 0, "AI must wait until grammar-meta resolves");

  releaseGrammar!();

  await waitFor(() => {
    assert.ok(screen.getByText("2h30 笔试部分已完成！"));
  });
  await flushMicrotasks();

  assert.equal(aiCalls.length, 1, "double-zero timeout must trigger only ONE AI grading call");
  assert.equal(store.get().progress.essays?.length, 1, "double-zero timeout must save only ONE essay");
  assert.equal(store.get().progress.essays?.[0]?.fb?.corrections[0]?.point, "imparfait");
  assert.equal(store.get().progress.essayNotes?.length ?? 0, 0);
});
