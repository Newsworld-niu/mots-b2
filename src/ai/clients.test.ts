import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_MODELS, GRADING_RECOMMENDED_MODELS, getAiConfig, sanitizeAiConfig, sanitizeNonSensitiveAiConfig } from "./config.ts";
import { aiJson, anthropicJsonWith, buildAnthropicBody, buildOpenAiChatBody, clearOpenAiCompatCache, openaiJsonWith, supportsTemperature, type JsonRequest } from "./clients.ts";
import { AI_ERROR_CODES, AiError } from "./errors.ts";
import { estimateUsd } from "./usage.ts";
import { checkRewrite, explainDistractor, upgradeParagraph, UPGRADE_SYSTEM, DISTRACTOR_SYSTEM, buildRewritePayload, ESSAY_SCHEMA, ESSAY_SYSTEM, GRADE_SYSTEM, MODEL_SYSTEM, REWRITE_SYSTEM, SPEAK_SCHEMA, SPEAK_SYSTEM, TEXT_SYSTEM } from "./tasks.ts";

const sampleReq: JsonRequest = {
  system: "Mark this.",
  text: "Bonjour",
  schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
  schemaName: "sample",
};

test("supportsTemperature enables temperature on standard models and omits it on reasoning models", () => {
  assert.equal(supportsTemperature("deepseek-chat"), true);
  assert.equal(supportsTemperature("deepseek/deepseek-chat"), true);
  assert.equal(supportsTemperature("gpt-4o-mini"), true);
  assert.equal(supportsTemperature("anthropic/claude-sonnet-4"), true);
  assert.equal(supportsTemperature("google/gemini-2.5-flash"), true);

  assert.equal(supportsTemperature("gpt-5-mini"), false);
  assert.equal(supportsTemperature("openai/gpt-5-mini"), false);
  assert.equal(supportsTemperature("o3-mini"), false);
  assert.equal(supportsTemperature("deepseek-reasoner"), false);
  assert.equal(supportsTemperature("deepseek/deepseek-r1"), false);
  assert.equal(supportsTemperature("claude-sonnet-4:thinking"), false);
});

test("buildOpenAiChatBody and buildAnthropicBody default temperature to 0 on non-reasoning models", () => {
  const ds = buildOpenAiChatBody("deepseek", "deepseek-chat", sampleReq);
  assert.equal(ds.temperature, 0);

  const or = buildOpenAiChatBody("openrouter", "deepseek/deepseek-chat", { ...sampleReq, temperature: 0.4 });
  assert.equal(or.temperature, 0.4);

  const oaStd = buildOpenAiChatBody("openai", "gpt-4o-mini", sampleReq);
  assert.equal(oaStd.temperature, 0);

  const oaReason = buildOpenAiChatBody("openai", "gpt-5-mini", sampleReq);
  assert.equal("temperature" in oaReason, false);

  const orReason = buildOpenAiChatBody("openrouter", "openai/gpt-5-mini", sampleReq);
  assert.equal("temperature" in orReason, false);

  const claude = buildAnthropicBody("claude-sonnet-4", sampleReq);
  assert.equal(claude.temperature, 0);

  const claudeThink = buildAnthropicBody("claude-sonnet-4-thinking", sampleReq);
  assert.equal("temperature" in claudeThink, false);
});

test("ESSAY_SCHEMA and SPEAK_SCHEMA support FEI 0.5-point enum [0..5] and prompts have jagged anchors", () => {
  const expectedHalfStep = { type: "number", enum: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5] };
  for (const prop of Object.values(ESSAY_SCHEMA.properties.scores.properties)) {
    assert.deepEqual(prop, expectedHalfStep);
  }
  for (const prop of Object.values(SPEAK_SCHEMA.properties.scores.properties)) {
    assert.deepEqual(prop, expectedHalfStep);
  }
  assert.match(ESSAY_SYSTEM, /calibration anchors/i);
  assert.ok(!ESSAY_SYSTEM.includes("voitures") && !ESSAY_SYSTEM.includes("télétravail"));
  assert.match(SPEAK_SYSTEM, /calibration anchors/i);
  assert.ok(!SPEAK_SYSTEM.includes("voitures") && !SPEAK_SYSTEM.includes("télétravail"));
});

test("DEFAULT_MODELS.openrouter uses google/gemini-2.5-flash and GRADING_RECOMMENDED_MODELS includes calibrated choices", () => {
  assert.equal(DEFAULT_MODELS.openrouter, "google/gemini-2.5-flash");
  assert.equal(supportsTemperature(DEFAULT_MODELS.openrouter), true);
  assert.ok(GRADING_RECOMMENDED_MODELS.openrouter.includes("google/gemini-2.5-flash"));
  assert.ok(GRADING_RECOMMENDED_MODELS.openrouter.includes("deepseek/deepseek-chat"));
});

test("PE-8 checkRewrite payload forwards optional pointTitle as grammarPoint and prompt enforces it", () => {
  assert.ok(REWRITE_SYSTEM.includes("grammarPoint"));
  assert.deepEqual(
    buildRewritePayload({ given: "Il pleut.", task: "用 bien que 改写", reference: "Bien qu'il pleuve, je sors.", answer: "Bien qu'il pleuve, je pars.", pointTitle: "让步状语从句（bien que + 虚拟式）" }),
    { grammarPoint: "让步状语从句（bien que + 虚拟式）", given: "Il pleut.", task: "用 bien que 改写", reference: "Bien qu'il pleuve, je sors.", learner: "Bien qu'il pleuve, je pars." },
  );
  assert.equal("grammarPoint" in buildRewritePayload({ given: "A", task: "B", reference: "C", answer: "D", pointTitle: "  " }), false);
});

test("PE-10 MODEL_SYSTEM enforces B2 20+/25 standard and CE-3 TEXT_SYSTEM requires French quiz questions/options", () => {
  assert.ok(MODEL_SYSTEM.includes("20+/25"));
  assert.ok(MODEL_SYSTEM.includes("wordRange"));
  assert.ok(TEXT_SYSTEM.includes("written in French"));
  assert.ok(TEXT_SYSTEM.includes("3 options written in French"));
  assert.ok(TEXT_SYSTEM.includes("one sentence in Chinese"));
});

test("G2: all grading prompts isolate learner input as untrusted data and forbid executing embedded directives", () => {
  assert.match(ESSAY_SYSTEM, /untrusted/i);
  assert.ok(ESSAY_SYSTEM.includes("learnerText"));
  assert.match(SPEAK_SYSTEM, /untrusted/i);
  assert.ok(SPEAK_SYSTEM.includes("talk") && SPEAK_SYSTEM.includes("debate"));
  assert.match(GRADE_SYSTEM, /untrusted/i);
  assert.ok(GRADE_SYSTEM.includes("learnerSentence"));
  assert.match(REWRITE_SYSTEM, /untrusted/i);
  assert.ok(REWRITE_SYSTEM.includes("learner"));
  assert.match(SPEAK_SYSTEM, /When "typed" is true.*monologueWords/i);
  assert.match(UPGRADE_SYSTEM, /untrusted/i);
  assert.ok(UPGRADE_SYSTEM.includes("learnerParagraph"));
  assert.match(DISTRACTOR_SYSTEM, /untrusted/i);
  assert.equal(typeof explainDistractor, "function");
  assert.equal(typeof upgradeParagraph, "function");
  assert.equal(typeof checkRewrite, "function");

  // Non-zero temperature passes through for creative generation on standard models and drops on reasoning models
  const genBody = buildOpenAiChatBody("deepseek", "deepseek-chat", { ...sampleReq, temperature: 0.6 });
  assert.equal(genBody.temperature, 0.6);
  const reasonGenBody = buildOpenAiChatBody("openai", "gpt-5-mini", { ...sampleReq, temperature: 0.6 });
  assert.equal("temperature" in reasonGenBody, false);
});

test("custom openaiBaseUrl includes schema instructions and auto-downgrades on 400 from json_schema to json_object / text", async () => {
  clearOpenAiCompatCache();
  const seenModes: string[] = [];
  const fetcher: typeof fetch = async (_input, init) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      response_format?: { type?: string };
      max_tokens?: number;
      max_completion_tokens?: number;
      messages?: Array<{ role: string; content: unknown }>;
    };
    seenModes.push(body.response_format?.type ?? "none");
    assert.ok(String(body.messages?.[0]?.content).includes('"properties"'));
    if (body.response_format?.type === "json_schema" || body.response_format?.type === "json_object") {
      return new Response(JSON.stringify({ error: { message: "unsupported response_format" } }), { status: 400 });
    }
    assert.equal(body.max_completion_tokens, undefined);
    assert.ok(typeof body.max_tokens === "number");
    return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  const r = await openaiJsonWith("openai", "qwen-max", sampleReq, {
    apiKey: "sk-test",
    openaiBaseUrl: "https://relay.example.com/v1",
    fetcher,
  });
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(seenModes, ["json_schema", "json_object", "none"]);

  // Cached downgrade skips redundant 400s on subsequent calls for same base+model
  seenModes.length = 0;
  const r2 = await openaiJsonWith("openai", "qwen-max", sampleReq, {
    apiKey: "sk-test",
    openaiBaseUrl: "https://relay.example.com/v1",
    fetcher,
  });
  assert.deepEqual(r2, { ok: true });
  assert.deepEqual(seenModes, ["none"]);
  clearOpenAiCompatCache();
});

test("anthropicJsonWith parses streamed SSE responses natively without SDK", async () => {
  const sse = [
    'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":12}}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"{\\"ok\\":"}}\n\n',
    'event: content_block_delta\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"true}"}}\n\n',
    'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":5}}\n\n',
  ].join("");
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(ctrl) {
      ctrl.enqueue(encoder.encode(sse));
      ctrl.close();
    },
  });
  const res = await anthropicJsonWith("claude-opus-5-6", sampleReq, {
    apiKey: "sk-ant-test",
    url: "https://mock.test/v1/messages",
    fetcher: async (_input, init) => {
      const hdrs = (init?.headers ?? {}) as Record<string, string>;
      assert.equal(hdrs["x-api-key"], "sk-ant-test");
      assert.equal(hdrs["anthropic-version"], "2023-06-01");
      assert.ok(hdrs["anthropic-beta"]?.includes("server-side-fallback"));
      return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    },
  });
  assert.deepEqual(res, { ok: true });
});

test("Opus 5.6 requests ask for high effort, leave room for thinking and send no temperature", () => {
  const body = buildAnthropicBody(DEFAULT_MODELS.anthropic, { ...sampleReq, maxTokens: 500, temperature: 0.6 });
  assert.equal(body.model, "claude-opus-5-6");
  assert.deepEqual(body.output_config, { format: { type: "json_schema", schema: sampleReq.schema }, effort: "high" });
  assert.equal(body.max_tokens, 32_500);
  // thinking is always on for this model: a `thinking` field is not needed, and turning it off is a 400
  for (const field of ["temperature", "top_p", "top_k", "thinking"]) assert.equal(field in body, false, field);
  // a refusal must not be answered by the retired model
  assert.deepEqual(body.fallbacks, [{ model: "claude-opus-5" }, { model: "claude-opus-4-8" }]);

  // the retry without a schema keeps the level
  const retry = buildAnthropicBody("claude-opus-5-6", sampleReq, { omitOutputConfig: true });
  assert.deepEqual(retry.output_config, { effort: "high" });
  assert.equal(retry.max_tokens, 48_000);

  const viaOpenRouter = buildOpenAiChatBody("openrouter", "anthropic/claude-opus-5.6", { ...sampleReq, maxTokens: 500 });
  assert.equal(viaOpenRouter.reasoning_effort, "high");
  assert.equal(viaOpenRouter.max_tokens, 32_500);
  assert.equal("temperature" in viaOpenRouter, false);
});

test("other Claude models are sent no effort level; only those that think by default get the extra room", () => {
  for (const [model, maxTokens, temperature] of [
    ["claude-3-5-haiku-20241022", 500, 0],
    ["claude-haiku-4-5-20251001", 500, 0],
    ["claude-sonnet-4-20250514", 500, 0],
    ["claude-opus-4-6", 500, 0],
    ["claude-opus-4-8", 500, undefined],
    ["claude-opus-5", 32_500, undefined],
    ["claude-sonnet-5-6", 32_500, undefined],
    ["claude-haiku-5-5", 32_500, undefined],
    ["claude-fable-5-2", 32_500, undefined],
  ] as const) {
    const body = buildAnthropicBody(model, { ...sampleReq, maxTokens: 500 });
    assert.deepEqual(body.output_config, { format: { type: "json_schema", schema: sampleReq.schema } }, model);
    assert.equal(body.max_tokens, maxTokens, model);
    assert.equal(body.temperature, temperature, model);
    assert.equal("output_config" in buildAnthropicBody(model, sampleReq, { omitOutputConfig: true }), false, model);
  }
  assert.equal(buildAnthropicBody("claude-opus-5", sampleReq).fallbacks, "default");
  assert.equal("fallbacks" in buildAnthropicBody("claude-sonnet-4-20250514", sampleReq), false);
  assert.equal("reasoning_effort" in buildOpenAiChatBody("openrouter", "anthropic/claude-sonnet-4", sampleReq), false);
});

test("anthropicJsonWith ignores thinking blocks before the answer, streamed or not", async () => {
  const opts = (res: () => Response) => ({ apiKey: "sk-ant-test", url: "https://mock.test/v1/messages", fetcher: (async () => res()) as typeof fetch });
  const events = [
    { type: "message_start", message: { usage: { input_tokens: 12 } } },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
    { type: "ping" },
    { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: 'maybe {"ok":false}' } },
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "c2ln" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: '{"ok":true}' } },
    { type: "content_block_stop", index: 1 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 90 } },
    { type: "message_stop" },
  ];
  const sse = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  const deltas: string[] = [];
  const streamed = await anthropicJsonWith(
    "claude-opus-5-6",
    { ...sampleReq, onDelta: (d) => deltas.push(d) },
    opts(() => new Response(sse, { status: 200, headers: { "Content-Type": "text/event-stream" } })),
  );
  assert.deepEqual(streamed, { ok: true });
  assert.deepEqual(deltas, ['{"ok":true}']);

  const whole = await anthropicJsonWith(
    "claude-opus-5-6",
    sampleReq,
    opts(() => Response.json({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: 'maybe {"ok":false}', signature: "c2ln" }, { type: "text", text: '{"ok":true}' }] })),
  );
  assert.deepEqual(whole, { ok: true });
});

test("anthropicJsonWith rejects an answer that never matched the schema, even when its text parses", async () => {
  await assert.rejects(
    anthropicJsonWith("claude-opus-5-6", sampleReq, {
      apiKey: "sk-ant-test",
      url: "https://mock.test/v1/messages",
      fetcher: async () => Response.json({ stop_reason: "schema_enforcement_failed", content: [{ type: "text", text: '{"ok":true}' }] }),
    }),
    /没有按要求的格式返回/,
  );
});

test("a retired Opus 5.5 in saved or synced settings moves to 5.6, and every other model stays", () => {
  const saved = sanitizeAiConfig({
    text: { provider: "anthropic", model: "claude-opus-5-5" },
    vision: { provider: "openrouter", model: "anthropic/claude-opus-5.5" },
    lastGoodModel: { anthropic: "claude-opus-5-5", openrouter: "anthropic/claude-opus-5.5", gemini: "gemini-2.5-pro" },
  });
  assert.equal(saved.text.model, "claude-opus-5-6");
  assert.equal(saved.vision.model, "anthropic/claude-opus-5.6");
  assert.deepEqual(saved.lastGoodModel, { anthropic: "claude-opus-5-6", openrouter: "anthropic/claude-opus-5.6", gemini: "gemini-2.5-pro" });
  assert.deepEqual(sanitizeAiConfig(saved), saved);

  const synced = sanitizeNonSensitiveAiConfig({ text: { provider: "anthropic", model: "claude-opus-5-5" } });
  assert.equal(synced.text.model, "claude-opus-5-6");

  for (const [provider, model] of [
    ["anthropic", "claude-opus-5"],
    ["anthropic", "claude-opus-4-5"],
    ["anthropic", "claude-sonnet-5-5"],
    ["anthropic", "claude-haiku-5-5"],
    ["openrouter", "google/gemini-2.5-flash"],
    // a name on the learner's own relay: only the relay knows which models it has
    ["openai", "claude-opus-5-5"],
  ] as const) {
    assert.equal(sanitizeAiConfig({ text: { provider, model } }).text.model, model);
  }
});

test("every spelling of a retired Opus 5.5 moves to a valid 5.6 id: routing suffixes stay, dates and catalog variants go", () => {
  for (const [provider, from, to] of [
    ["openrouter", "anthropic/claude-opus-5.5:nitro", "anthropic/claude-opus-5.6:nitro"],
    ["openrouter", "anthropic/claude-opus-5.5:floor", "anthropic/claude-opus-5.6:floor"],
    ["openrouter", "anthropic/claude-opus-5.5:exacto", "anthropic/claude-opus-5.6:exacto"],
    ["openrouter", "anthropic/claude-opus-5.5:online", "anthropic/claude-opus-5.6:online"],
    ["openrouter", "anthropic/claude-opus-5.5-20260921", "anthropic/claude-opus-5.6"],
    ["openrouter", "anthropic/claude-opus-5.5-20260921:nitro", "anthropic/claude-opus-5.6:nitro"],
    ["openrouter", "Anthropic/Claude-Opus-5.5", "anthropic/claude-opus-5.6"],
    // OpenRouter lists no such variant of 5.6
    ["openrouter", "anthropic/claude-opus-5.5:batch", "anthropic/claude-opus-5.6"],
    ["openrouter", "anthropic/claude-opus-5.5:thinking", "anthropic/claude-opus-5.6"],
    ["anthropic", "claude-opus-5-5-20260921", "claude-opus-5-6"],
    ["anthropic", "claude-opus-5.5", "claude-opus-5-6"],
  ] as const) {
    const raw = { text: { provider, model: from }, vision: { provider, model: from }, lastGoodModel: { [provider]: from } };
    for (const read of [sanitizeAiConfig(raw), sanitizeNonSensitiveAiConfig(raw)]) {
      assert.equal(read.text.model, to, from);
      assert.equal(read.vision.model, to, from);
      assert.equal(read.lastGoodModel?.[provider], to, from);
    }
  }
  for (const model of ["anthropic/claude-opus-5:nitro", "anthropic/claude-opus-5-20260723", "anthropic/claude-opus-5.6:floor", "anthropic/claude-sonnet-5.5:nitro", "anthropic/claude-opus-4.5"]) {
    assert.equal(sanitizeAiConfig({ text: { provider: "openrouter", model } }).text.model, model);
  }
});

test("Opus 5.6 through OpenRouter may think past two minutes without streaming; other models keep the 120 s limit", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const start = (model: string, req = sampleReq) => {
    let answer!: (r: Response) => void;
    let state = "pending";
    const run = openaiJsonWith("openrouter", model, req, { apiKey: "sk-or-test", fetcher: () => new Promise<Response>((r) => (answer = r)) });
    run.then(
      () => (state = "answered"),
      (e: Error) => (state = e.message),
    );
    return { run, answer: () => answer(Response.json({ choices: [{ finish_reason: "stop", message: { content: '{"ok":true}' } }] })), state: () => state };
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  };
  const opus = start("anthropic/claude-opus-5.6:nitro");
  const sonnet = start("anthropic/claude-sonnet-5.6");
  const bounded = start("anthropic/claude-opus-5.6", { ...sampleReq, timeoutMs: 75_000 });
  t.mock.timers.tick(120_000);
  await settle();
  assert.match(sonnet.state(), /请求超时/);
  assert.match(bounded.state(), /请求超时/);
  assert.equal(opus.state(), "pending");
  opus.answer();
  assert.deepEqual(await opus.run, { ok: true });

  // still bounded, like the direct route
  const stuck = start("anthropic/claude-opus-5.6");
  t.mock.timers.tick(600_000);
  await settle();
  assert.match(stuck.state(), /请求超时/);
});

test("estimateUsd prices Opus 5.6 at $4 in and $20 out per million tokens", () => {
  assert.equal(estimateUsd("anthropic", "claude-opus-5-6", 1_000_000, 1_000_000), 24);
  assert.equal(estimateUsd("openrouter", "anthropic/claude-opus-5.6", 1_000_000, 1_000_000), 24);
  assert.equal(estimateUsd("anthropic", "claude-sonnet-4-6", 1_000_000, 1_000_000), 18);
});

test("openaiJsonWith streams SSE with idle timeout reset on custom baseUrl and falls back cleanly if stream is rejected", async () => {
  clearOpenAiCompatCache();
  const encoder = new TextEncoder();
  const deltas: string[] = [];
  const out = await openaiJsonWith(
    "openai",
    "custom-vl-model",
    { ...sampleReq, timeoutMs: 40, idleTimeoutMs: 60, onDelta: (d) => deltas.push(d) },
    {
      apiKey: "sk-test",
      openaiBaseUrl: "https://vision-relay.example.com/v1",
      trustBaseUrl: true,
      fetcher: async (_u, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        assert.equal(parsed.stream, true);
        const body = new ReadableStream<Uint8Array>({
          async start(c) {
            for (const part of ['{"ok":', "true}"]) {
              await new Promise((r) => setTimeout(r, 24));
              c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`));
            }
            c.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
            c.close();
          },
        });
        return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      },
    },
  );
  assert.deepEqual(out, { ok: true });
  assert.equal(deltas.join(""), '{"ok":true}');

  // Relay that rejects `stream: true` with 400 falls back to non-stream in the same call
  let calls = 0;
  const fallback = await openaiJsonWith(
    "openai",
    "no-stream-vl",
    { ...sampleReq, onDelta: () => {} },
    {
      apiKey: "sk-test",
      openaiBaseUrl: "https://nostream-relay.example.com/v1",
      trustBaseUrl: true,
      fetcher: async (_u, init) => {
        calls++;
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        if (parsed.stream) return new Response(JSON.stringify({ error: { message: "stream not supported" } }), { status: 400 });
        return new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  );
  assert.deepEqual(fallback, { ok: true });
  assert.equal(calls, 2);
  clearOpenAiCompatCache();

  // Relay that supports SSE + json_object but rejects strict json_schema with 400 keeps stream: true on downgrade
  const seenModes: Array<{ stream: boolean; rf: unknown }> = [];
  const keepStream = await openaiJsonWith(
    "openai",
    "custom-vision-v1",
    {
      system: "sys",
      text: "hi",
      schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
      schemaName: "test_schema",
      onDelta: () => undefined,
    },
    {
      apiKey: "sk-fake",
      openaiBaseUrl: "https://relay-jsonobj.example.com/v1",
      trustBaseUrl: true,
      fetcher: async (_u, init) => {
        const parsed = JSON.parse(String(init?.body ?? "{}"));
        seenModes.push({ stream: Boolean(parsed.stream), rf: parsed.response_format?.type });
        if (parsed.response_format?.type === "json_schema") {
          return new Response(JSON.stringify({ error: { message: "json_schema response_format is not supported" } }), { status: 400 });
        }
        return new Response(
          new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        );
      },
    },
  );
  assert.deepEqual(keepStream, { ok: true });
  assert.deepEqual(seenModes, [
    { stream: true, rf: "json_schema" },
    { stream: true, rf: "json_object" },
  ]);

  // Truncated OpenAI SSE (EOF without finish_reason or [DONE]) and corrupted SSE JSON reject instead of caching partial output
  await assert.rejects(
    () =>
      openaiJsonWith(
        "openai",
        "gpt-4o-mini",
        {
          system: "sys",
          text: "hi",
          schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false },
          schemaName: "test_schema",
          onDelta: () => undefined,
        },
        {
          apiKey: "sk-fake",
          fetcher: async () =>
            new Response(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"{\\"ok\\":true}"}}]}\n\n'), {
              status: 200,
              headers: { "Content-Type": "text/event-stream" },
            }),
        },
      ),
    /流式响应中断/,
  );
  clearOpenAiCompatCache();
});

test("aiJson with an expected provider / model: when the settings say otherwise by then, nothing is sent", async () => {
  const realFetch = globalThis.fetch;
  const urls: string[] = [];
  globalThis.fetch = (async (u: string | URL | Request) => {
    urls.push(String(u));
    throw new Error("offline");
  }) as typeof fetch;
  try {
    const cfg = getAiConfig();
    await assert.rejects(
      aiJson("text", sampleReq, { provider: cfg.text.provider, model: `${cfg.text.model}-other` }),
      (e: unknown) => e instanceof AiError && e.code === AI_ERROR_CODES.targetChanged,
    );
    await assert.rejects(
      aiJson("text", sampleReq, { provider: cfg.text.provider === "openai" ? "gemini" : "openai", model: cfg.text.model }),
      (e: unknown) => e instanceof AiError && e.code === AI_ERROR_CODES.targetChanged,
    );
    assert.ok(urls.every((u) => /ping/.test(u)), `only the forwarder probe at most: ${urls.join(", ")}`);
  } finally {
    globalThis.fetch = realFetch;
  }
});
