import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DEFAULT_MODELS, GEMINI_PRESET_MODELS, defaultAiConfig, getAiConfig, sanitizeAiConfig, setAiConfig, type AiConfig } from "./config.ts";
import { aiJson, canTranscribeMultimodalAudio, geminiCanSelfHeal, testTextProvider, transcribeViaMultimodalAudio, type JsonRequest } from "./clients.ts";
import {
  buildGeminiBody,
  buildGeminiContinuationBody,
  clearGeminiCompatCache,
  geminiThinkingConfig,
  stitchJsonContinuation,
  strictParseJsonObject,
  trimIncompleteJsonEscape,
  extractSuggestedGeminiModel,
  geminiTranscribeAudio,
  isGeminiModelUnavailable,
  rankGeminiTextModels,
  geminiGenerateImage,
  geminiJsonWith,
  geminiMaxOutputTokens,
  listGeminiModels,
  normalizeGeminiModel,
  toGeminiOpenApiSchema,
} from "./gemini.ts";
import { AiError, createRequestDeadline, resolveGeminiEndpoint } from "./proxy.ts";
import { estimateUsd } from "./usage.ts";
import { ESSAY_SCHEMA } from "./tasks.ts";

const KEY = "AIzaSyFakeTestSecret999";
const OK_SCHEMA = { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"], additionalProperties: false };
const req = (over: Partial<JsonRequest> = {}): JsonRequest => ({ system: "Mark this.", text: "Bonjour", schema: OK_SCHEMA, schemaName: "sample", ...over });

const enc = new TextEncoder();
/** A streamed Response whose body arrives in exactly these byte pieces. */
function streamOf(pieces: Uint8Array[], type = "text/event-stream") {
  return new Response(
    new ReadableStream({
      start(c) {
        for (const p of pieces) c.enqueue(p);
        c.close();
      },
    }),
    { status: 200, headers: { "Content-Type": type } },
  );
}
const sse = (events: unknown[], eol = "\n") => enc.encode(events.map((e) => `data: ${JSON.stringify(e)}${eol}${eol}`).join(""));
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const answer = (text: string, extra: Record<string, unknown> = {}) => ({ candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }], ...extra });

afterEach(() => clearGeminiCompatCache());

test("resolveGeminiEndpoint: forwarder / direct, bare origins get /v1beta, /v1beta or /v1 never doubled, gateways kept, http rejected", () => {
  assert.match(resolveGeminiEndpoint("", "/models?pageSize=100"), /^(?:\/ai-proxy\/gemini|https:\/\/generativelanguage\.googleapis\.com)\/v1beta\/models\?pageSize=100$/);
  assert.equal(
    resolveGeminiEndpoint("  ", "/models/gemini-2.5-flash:generateContent", { forceDirect: true }),
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
  );
  assert.equal(resolveGeminiEndpoint("https://gm.example.com/", "/models"), "https://gm.example.com/v1beta/models");
  assert.equal(resolveGeminiEndpoint("https://gm.example.com/v1beta", "/models"), "https://gm.example.com/v1beta/models");
  assert.equal(resolveGeminiEndpoint("https://gm.example.com/v1", "/models"), "https://gm.example.com/v1/models");
  assert.equal(
    resolveGeminiEndpoint("https://gateway.ai.cloudflare.com/v1/acct/gw/google-ai-studio", "/models/x:generateContent"),
    "https://gateway.ai.cloudflare.com/v1/acct/gw/google-ai-studio/v1beta/models/x:generateContent",
  );
  assert.equal(resolveGeminiEndpoint("http://localhost:8787", "/models"), "http://localhost:8787/v1beta/models");
  assert.throws(() => resolveGeminiEndpoint("http://evil.example.com", "/models"), (e: unknown) => e instanceof AiError && /https:\/\//.test(e.message));
});

test("normalizeGeminiModel strips models/ and google/ prefixes and path characters", () => {
  assert.equal(normalizeGeminiModel(" models/gemini-2.5-pro "), "gemini-2.5-pro");
  assert.equal(normalizeGeminiModel("google/gemini-2.5-flash"), "gemini-2.5-flash");
  assert.equal(normalizeGeminiModel("../../evil/x"), "evilx");
  assert.equal(normalizeGeminiModel("gemini-2.5-flash:streamGenerateContent?key=1"), "gemini-2.5-flashstreamGenerateContentkey1");
  assert.equal(normalizeGeminiModel(""), "gemini-2.5-flash");
  assert.equal(normalizeGeminiModel("models/"), "gemini-2.5-flash");
});

test("buildGeminiBody: systemInstruction kept apart, roles mapped and merged, files before the last user text", () => {
  const body = buildGeminiBody("gemini-2.5-flash", {
    ...req({ text: "Et maintenant ?" }),
    messages: [
      { role: "user", text: "Salut" },
      { role: "assistant", text: "Bonjour !" },
      { role: "model", text: "Ça va ?" },
      { role: "user", text: "Oui" },
    ],
    attachments: [
      { mime: "image/png", data: "iVBOR" },
      { mime: "application/pdf", data: "JVBER" },
    ],
  }) as { systemInstruction: { parts: { text: string }[] }; contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>; generationConfig: Record<string, unknown> };
  assert.deepEqual(body.systemInstruction, { parts: [{ text: "Mark this." }] });
  assert.deepEqual(
    body.contents.map((c) => c.role),
    ["user", "model", "user"],
  );
  assert.ok(!body.contents.some((c) => c.role === "system"));
  assert.deepEqual(body.contents[1].parts, [{ text: "Bonjour !" }, { text: "Ça va ?" }]);
  assert.deepEqual(body.contents[2].parts, [
    { inlineData: { mimeType: "image/png", data: "iVBOR" } },
    { inlineData: { mimeType: "application/pdf", data: "JVBER" } },
    { text: "Oui" },
    { text: "Et maintenant ?" },
  ]);
  assert.equal(body.generationConfig.responseMimeType, "application/json");
  assert.deepEqual(body.generationConfig.responseJsonSchema, OK_SCHEMA);
  assert.equal("responseSchema" in body.generationConfig, false);
  assert.equal(body.generationConfig.temperature, 0);

  const single = buildGeminiBody("gemini-2.5-flash", req({ attachments: [{ mime: "image/jpeg", data: "abc" }] })) as { contents: unknown[] };
  assert.deepEqual(single.contents, [{ role: "user", parts: [{ inlineData: { mimeType: "image/jpeg", data: "abc" } }, { text: "Bonjour" }] }]);

  // Attachment-only final user turn after a model reply creates a trailing user turn rather than mutating history
  const fileOnly = buildGeminiBody("gemini-2.5-flash", {
    ...req({ text: "" }),
    messages: [
      { role: "user", text: "Voici la première page" },
      { role: "model", text: "Envoyez la suivante" },
    ],
    attachments: [{ mime: "image/png", data: "page2" }],
  }) as { contents: Array<{ role: string; parts: unknown[] }> };
  assert.deepEqual(fileOnly.contents, [
    { role: "user", parts: [{ text: "Voici la première page" }] },
    { role: "model", parts: [{ text: "Envoyez la suivante" }] },
    { role: "user", parts: [{ inlineData: { mimeType: "image/png", data: "page2" } }] },
  ]);
});

test("buildGeminiBody modes: openapi_schema excludes responseJsonSchema; json_mime / text inline the schema", () => {
  const o = buildGeminiBody("gemini-2.5-flash", req(), "openapi_schema") as { generationConfig: Record<string, unknown> };
  assert.equal("responseJsonSchema" in o.generationConfig, false);
  assert.deepEqual(o.generationConfig.responseSchema, { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] });
  const m = buildGeminiBody("gemini-2.5-flash", req(), "json_mime") as { systemInstruction: { parts: { text: string }[] }; generationConfig: Record<string, unknown> };
  assert.equal(m.generationConfig.responseMimeType, "application/json");
  assert.ok(!("responseSchema" in m.generationConfig) && !("responseJsonSchema" in m.generationConfig));
  assert.match(m.systemInstruction.parts[0].text, /Mark this\.[\s\S]*"properties"/);
  const t = buildGeminiBody("gemini-2.5-flash", req(), "text") as { systemInstruction: { parts: { text: string }[] }; generationConfig: Record<string, unknown> };
  assert.deepEqual(Object.keys(t.generationConfig).sort(), ["maxOutputTokens", "temperature", "thinkingConfig"]);
  assert.deepEqual(t.generationConfig.thinkingConfig, { thinkingBudget: 4096 });
  assert.match(t.systemInstruction.parts[0].text, /"properties"/);
  // Gemini 3 keeps its default temperature even when deterministic tasks pass temperature: 0; non-zero creative temperatures still apply
  const g3 = buildGeminiBody("gemini-3.8-flash", req(), "json_schema") as { generationConfig: Record<string, unknown> };
  assert.equal("temperature" in g3.generationConfig, false);
  const g3Zero = buildGeminiBody("gemini-3.5-flash-lite", req({ temperature: 0 }), "json_schema") as { generationConfig: Record<string, unknown> };
  assert.equal("temperature" in g3Zero.generationConfig, false);
  const g3t = buildGeminiBody("gemini-3.8-flash", req({ temperature: 0.6 })) as { generationConfig: Record<string, unknown> };
  assert.equal(g3t.generationConfig.temperature, 0.6);
});

test("toGeminiOpenApiSchema: number enums become descriptions, string enums (with \"\") and nesting kept", () => {
  const essay = toGeminiOpenApiSchema(ESSAY_SCHEMA) as { properties: { scores: { properties: Record<string, Record<string, unknown>> } } };
  const firstScore = Object.values(essay.properties.scores.properties)[0];
  assert.equal(firstScore.type, "number");
  assert.equal("enum" in firstScore, false);
  assert.equal(firstScore.description, "Allowed values: 0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5");
  assert.ok(!JSON.stringify(essay).includes("additionalProperties"));
  const recognize = {
    $schema: "x",
    type: "object",
    additionalProperties: false,
    properties: {
      level: { type: "string", enum: ["", "A1", "B2"] },
      items: { type: "array", items: { type: "object", additionalProperties: false, properties: { n: { type: "integer", enum: [1, 2], description: "count" } }, required: ["n"] } },
    },
    required: ["level", "items"],
  };
  assert.deepEqual(toGeminiOpenApiSchema(recognize), {
    type: "object",
    properties: {
      level: { type: "string", enum: ["", "A1", "B2"] },
      items: { type: "array", items: { type: "object", properties: { n: { type: "integer", description: "count (Allowed values: 1, 2)" } }, required: ["n"] } },
    },
    required: ["level", "items"],
  });
});

test("thinking models get output headroom on small budgets; 2.0 / 1.5 stay within 8192", () => {
  assert.equal(geminiMaxOutputTokens("gemini-2.5-flash", 64), 4160);
  assert.equal(geminiMaxOutputTokens("gemini-2.5-pro", 500), 4596);
  assert.equal(geminiMaxOutputTokens("gemini-3.8-flash", undefined), 24576);
  assert.equal(geminiMaxOutputTokens("gemini-2.5-pro", undefined), 28672);
  assert.equal(geminiMaxOutputTokens("gemini-2.5-flash", 64000), 65536);
  assert.equal(geminiMaxOutputTokens("gemini-2.0-flash", 64), 1024);
  assert.equal(geminiMaxOutputTokens("gemini-1.5-pro", 20000), 8192);
  const body = buildGeminiBody("gemini-2.5-flash", req({ maxTokens: 64 })) as { generationConfig: { maxOutputTokens: number } };
  assert.equal(body.generationConfig.maxOutputTokens, 4160);
});

test("geminiJsonWith streams SSE: split UTF-8, CRLF, thoughts skipped, onDelta, usage counted once, key in header only", async () => {
  const { getAiUsage, resetAiUsage } = await import("./usage.ts");
  resetAiUsage();
  const bytes = sse(
    [
      { candidates: [{ content: { parts: [{ text: "pensons…", thought: true }] } }], usageMetadata: { promptTokenCount: 10, thoughtsTokenCount: 5 } },
      { candidates: [{ content: { parts: [{ text: '{"ok":true,"note":"élève ' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 4, thoughtsTokenCount: 5 } },
      { candidates: [{ content: { parts: [{ text: '中文"}' }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 9, thoughtsTokenCount: 5 } },
    ],
    "\r\n",
  );
  // cut inside the multi-byte "é" and inside "中"
  const cutA = bytes.indexOf(0xc3) + 1;
  const cutB = bytes.indexOf(0xe4) + 2;
  const deltas: string[] = [];
  let seenUrl = "";
  let seenHeaders: Record<string, string> = {};
  const out = await geminiJsonWith("models/gemini-2.5-flash", req(), {
    apiKey: KEY,
    onDelta: (d) => deltas.push(d),
    fetcher: async (url, init) => {
      seenUrl = String(url);
      seenHeaders = init?.headers as Record<string, string>;
      return streamOf([bytes.slice(0, cutA), bytes.slice(cutA, cutB), bytes.slice(cutB)]);
    },
  });
  assert.deepEqual(out, { ok: true, note: "élève 中文" });
  assert.equal(seenUrl, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse");
  assert.ok(!seenUrl.includes(KEY) && !seenUrl.includes("key="));
  assert.equal(seenHeaders["x-goog-api-key"], KEY);
  assert.deepEqual(deltas, ['{"ok":true,"note":"élève ', '中文"}']);
  const u = getAiUsage();
  assert.equal(u.calls, 1);
  assert.equal(u.promptTokens, 10);
  assert.equal(u.completionTokens, 14);
});

test("geminiJsonWith: non-stream single object and chunk-array JSON answers", async () => {
  let url = "";
  const one = await geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, stream: false, fetcher: async (u) => ((url = String(u)), json(answer('{"ok":true}'))) });
  assert.deepEqual(one, { ok: true });
  assert.match(url, /:generateContent$/);
  const arr = await geminiJsonWith("gemini-2.5-flash", req(), {
    apiKey: KEY,
    stream: false,
    fetcher: async () => json([{ candidates: [{ content: { parts: [{ text: '{"ok":' }] } }] }, { candidates: [{ content: { parts: [{ text: "true}" }] }, finishReason: "STOP" }] }]),
  });
  assert.deepEqual(arr, { ok: true });
});

test("a custom base that 404s :streamGenerateContent falls back to :generateContent once and remembers it", async () => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (u) => {
    urls.push(String(u));
    if (String(u).includes(":streamGenerateContent")) return new Response("not found", { status: 404 });
    return json(answer('{"ok":true}'));
  };
  const opts = { apiKey: KEY, geminiBaseUrl: "https://relay.example.com", fetcher };
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), opts), { ok: true });
  assert.deepEqual(urls, [
    "https://relay.example.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    "https://relay.example.com/v1beta/models/gemini-2.5-flash:generateContent",
  ]);
  urls.length = 0;
  await geminiJsonWith("gemini-2.5-flash", req(), opts);
  assert.deepEqual(urls, ["https://relay.example.com/v1beta/models/gemini-2.5-flash:generateContent"]);
  // the official address never gets this retry: a 404 there is a wrong model name
  urls.length = 0;
  await assert.rejects(
    () => geminiJsonWith("gemini-nope", req(), { apiKey: KEY, fetcher: async (u) => (urls.push(String(u)), new Response("{}", { status: 404 })) }),
    /404（模型名或接口地址不对：gemini-nope）/,
  );
  assert.equal(urls.length, 1);

  // a typo'd model 404 on a fresh relay fails both endpoints and must NOT disable streaming for valid models on that relay
  clearGeminiCompatCache();
  urls.length = 0;
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-typo", req(), {
        apiKey: KEY,
        geminiBaseUrl: "https://relay2.example.com",
        fetcher: async (u) => (urls.push(String(u)), new Response("{}", { status: 404 })),
      }),
    /404/,
  );
  assert.equal(urls.length, 2);
  urls.length = 0;
  await geminiJsonWith("gemini-2.5-flash", req(), {
    apiKey: KEY,
    geminiBaseUrl: "https://relay2.example.com",
    fetcher: async (u) => (urls.push(String(u)), streamOf([sse([answer('{"ok":true}')])])),
  });
  assert.match(urls[0], /:streamGenerateContent\?alt=sse$/);
});

test("schema compatibility downgrades json_schema → openapi_schema → json_mime → text, cached only after success", async () => {
  const seen: string[] = [];
  const modeOf = (b: { generationConfig: Record<string, unknown> }) =>
    "responseJsonSchema" in b.generationConfig ? "json_schema" : "responseSchema" in b.generationConfig ? "openapi_schema" : "responseMimeType" in b.generationConfig ? "json_mime" : "text";
  const fetcher: typeof fetch = async (_u, init) => {
    const mode = modeOf(JSON.parse(String(init?.body)));
    seen.push(mode);
    if (mode === "json_schema") return json({ error: { code: 400, status: "INVALID_ARGUMENT", message: 'Invalid JSON payload received. Unknown name "responseJsonSchema" at \'generation_config\': Cannot find field.' } }, 400);
    if (mode === "openapi_schema") return json({ error: { code: 400, message: "The specified schema produces a constraint that has too many states for serving." } }, 400);
    if (mode === "json_mime") return json({ error: { code: 400, message: "response_mime_type is not supported by this model" } }, 400);
    return json(answer('```json\n{"ok":true}\n```'));
  };
  const opts = { apiKey: KEY, stream: false, geminiBaseUrl: "https://relay.example.com", fetcher };
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), opts), { ok: true });
  assert.deepEqual(seen, ["json_schema", "openapi_schema", "json_mime", "text"]);
  // same schema: straight to text; another schema of the model: starts at openapi_schema (the field is unknown)
  seen.length = 0;
  await geminiJsonWith("gemini-2.5-flash", req(), opts);
  assert.deepEqual(seen, ["text"]);
  seen.length = 0;
  await geminiJsonWith("gemini-2.5-flash", req({ schemaName: "other" }), opts);
  assert.deepEqual(seen, ["openapi_schema", "json_mime", "text"]);

  // a failed chain caches nothing
  clearGeminiCompatCache();
  seen.length = 0;
  const failing: typeof fetch = async (_u, init) => {
    seen.push(modeOf(JSON.parse(String(init?.body))));
    return json({ error: { code: 400, message: "Invalid JSON payload: schema rejected" } }, 400);
  };
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req(), { ...opts, fetcher: failing }), AiError);
  assert.equal(seen.length, 4);
  seen.length = 0;
  await geminiJsonWith("gemini-2.5-flash", req(), opts);
  assert.equal(seen[0], "json_schema");
});

test("key, region, model, quota and attachment errors never trigger downgrade retries and never echo the key", async () => {
  const cases: Array<[number, unknown, RegExp]> = [
    [400, { error: { code: 400, message: `API key not valid. Please pass a valid API key. key=${KEY}`, status: "INVALID_ARGUMENT", details: [{ reason: "API_KEY_INVALID" }] } }, /400（API Key 无效/],
    [403, { error: { code: 403, message: "User location is not supported for the API use. schema" } }, /403（当前网络地区不支持官方直连/],
    [403, { error: { code: 403, message: `Permission denied for ${KEY}` } }, /403（没有权限或 Key 受限）/],
    [404, { error: { code: 404, message: "models/x is not found" } }, /404（模型名或接口地址不对/],
    [429, { error: { code: 429, message: "Resource has been exhausted" } }, /429（请求太频繁或免费\/付费额度用完/],
    [503, { error: { code: 503, message: "overloaded" } }, /服务暂时不可用（HTTP 503）/],
    [400, { error: { code: 400, message: "Request payload size exceeds the limit: inline_data too large (schema)" } }, /Google Gemini 返回 400/],
    [401, { error: { code: 401, message: "unauthenticated" } }, /401（Key 不对或未授权）/],
  ];
  for (const [status, body, re] of cases) {
    let calls = 0;
    await assert.rejects(
      () => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, fetcher: async () => (calls++, json(body, status)) }),
      (e: unknown) => e instanceof AiError && re.test(e.message) && !e.message.includes(KEY) && !e.message.includes("FakeTestSecret"),
    );
    assert.equal(calls, 1, `status ${status} must not retry`);
  }
});

test("blocked input, safety / recitation stops, MAX_TOKENS and empty answers have clear messages", async () => {
  const run = (body: unknown) => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, stream: false, fetcher: async () => json(body) });
  await assert.rejects(() => run({ promptFeedback: { blockReason: "SAFETY" } }), /安全策略拦截了输入内容（SAFETY）/);
  await assert.rejects(
    () => run({ candidates: [{ finishReason: "SAFETY", safetyRatings: [{ category: "HARM_CATEGORY_HARASSMENT", probability: "HIGH" }, { category: "HARM_CATEGORY_HATE_SPEECH", probability: "LOW" }] }] }),
    (e: unknown) => e instanceof AiError && /拦截了本次输出（SAFETY：HARM_CATEGORY_HARASSMENT）/.test(e.message) && !e.message.includes("HATE"),
  );
  await assert.rejects(() => run({ candidates: [{ content: { parts: [{ text: "Il était une fois" }] }, finishReason: "RECITATION" }] }), /RECITATION/);
  await assert.rejects(() => run({ candidates: [{ content: { parts: [{ text: '{"ok":' }] }, finishReason: "MAX_TOKENS" }] }), /输出太长被截断/);
  await assert.rejects(() => run({ candidates: [] }), /未返回有效内容/);
  await assert.rejects(() => run({ candidates: [{ content: { parts: [{ text: "secret", thought: true }] }, finishReason: "STOP" }] }), /未返回有效内容/);
});

test("an SSE stream that ends without finishReason is an error, and in-stream errors are mapped", async () => {
  await assert.rejects(
    () => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, fetcher: async () => streamOf([sse([{ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }] }])]) }),
    /流式响应中断/,
  );
  await assert.rejects(
    () => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, fetcher: async () => streamOf([sse([{ error: { code: 429, status: "RESOURCE_EXHAUSTED", message: "quota" } }])]) }),
    /429（请求太频繁/,
  );
  // an SSE body (even preceded by comment keep-alives) without the header is still read as SSE; corrupted events fail loudly
  const ok = await geminiJsonWith("gemini-2.5-flash", req(), {
    apiKey: KEY,
    fetcher: async () => streamOf([enc.encode(": keep-alive\n\n"), sse([answer('{"ok":true}')]), enc.encode("data: [DONE]\n\n")], "text/plain"),
  });
  assert.deepEqual(ok, { ok: true });
  await assert.rejects(
    () => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, fetcher: async () => streamOf([enc.encode("data: not-json\n\n"), sse([answer('{"ok":true}')])]) }),
    /流式响应数据损坏/,
  );
  // custom relay key of non-AIza format is also redacted literally on HTTP errors
  const relaySecret = "custom-relay-secret-token-888";
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req(), {
        apiKey: relaySecret,
        geminiBaseUrl: "https://relay.example.com",
        fetcher: async () => json({ error: { code: 403, message: `Denied x-goog-api-key: ${relaySecret}` } }, 403),
      }),
    (e: unknown) => e instanceof AiError && !e.message.includes(relaySecret) && e.message.includes("***"),
  );
});

test("a stalled stream is stopped by the caller's abort at once and its reader cancelled", async () => {
  let cancelled = false;
  const ctrl = new AbortController();
  const stalled = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(sse([{ candidates: [{ content: { parts: [{ text: '{"ok":' }] } }] }]));
    },
    cancel() {
      cancelled = true;
    },
  });
  const p = geminiJsonWith("gemini-2.5-flash", req({ signal: ctrl.signal }), {
    apiKey: KEY,
    fetcher: async () => new Response(stalled, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
  });
  setTimeout(() => ctrl.abort(), 20);
  await assert.rejects(p, (e: unknown) => (e as Error).name === "AbortError");
  assert.equal(cancelled, true);
});

test("createRequestDeadline times out a pending read with a clear AiError and runs onCancel", async () => {
  const dl = createRequestDeadline(undefined, 25, "Google Gemini");
  let cancelled = false;
  await assert.rejects(
    () => dl.wrapRead(new Promise(() => undefined), () => (cancelled = true)),
    (e: unknown) => e instanceof AiError && /Google Gemini 请求超时/.test(e.message),
  );
  assert.equal(cancelled, true);
  assert.equal(dl.signal.aborted, true);
  dl.cleanup();
  const pre = new AbortController();
  pre.abort();
  const dl2 = createRequestDeadline(pre.signal, 1000);
  await assert.rejects(() => dl2.wrapRead(Promise.resolve(1)), (e: unknown) => (e as Error).name === "AbortError");
  dl2.cleanup();
  const dl3 = createRequestDeadline(undefined, 1000);
  assert.equal(await dl3.wrapRead(Promise.resolve(7)), 7);
  dl3.cleanup();
});

test("listGeminiModels follows nextPageToken, keeps generateContent models, presets first; relays' { data } too", async () => {
  const urls: string[] = [];
  const list = await listGeminiModels({
    apiKey: KEY,
    fetcher: async (u) => {
      urls.push(String(u));
      if (!String(u).includes("pageToken"))
        return json({
          models: [
            { name: "models/text-embedding-004", supportedGenerationMethods: ["embedContent"] },
            { name: "models/gemini-zeta", supportedGenerationMethods: ["generateContent"] },
            { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent", "countTokens"] },
          ],
          nextPageToken: "p2",
        });
      return json({ models: [{ name: "models/gemini-alpha", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }, { name: "models/gemini-2.5-pro", supportedGenerationMethods: ["generateContent"] }] });
    },
  });
  assert.deepEqual(list, ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-alpha", "gemini-zeta"]);
  assert.deepEqual(urls, ["https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", "https://generativelanguage.googleapis.com/v1beta/models?pageSize=100&pageToken=p2"]);
  const relay = await listGeminiModels({ apiKey: KEY, geminiBaseUrl: "https://relay.example.com/v1", fetcher: async () => json({ data: [{ id: "models/gemini-b" }, { id: "gemini-2.5-flash" }, { id: "gemini-a" }] }) });
  assert.deepEqual(relay, ["gemini-2.5-flash", "gemini-a", "gemini-b"]);
});

test("geminiGenerateImage skips thought sketches, picks the final visible picture, and enforces IMAGE_SAFETY before data", async () => {
  let body: { generationConfig?: { responseModalities?: string[] } } = {};
  const draftBytes = Buffer.from([1, 2, 3, 4]).toString("base64");
  const finalBytes = Buffer.from([137, 80, 78, 71]).toString("base64");
  const blob = await geminiGenerateImage("gemini-2.5-flash-image", "un chat", {
    apiKey: KEY,
    fetcher: async (_u, init) => {
      body = JSON.parse(String(init?.body));
      return json([
        { candidates: [{ content: { parts: [{ thought: true, inlineData: { mimeType: "image/png", data: draftBytes } }, { text: "Voici" }] } }] },
        { candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: finalBytes } }] }, finishReason: "STOP" }] },
      ]);
    },
  });
  assert.deepEqual(body.generationConfig?.responseModalities, ["TEXT", "IMAGE"]);
  assert.equal(blob.type, "image/png");
  assert.deepEqual([...new Uint8Array(await blob.arrayBuffer())], [137, 80, 78, 71]);
  await assert.rejects(
    () =>
      geminiGenerateImage("gemini-2.5-flash-image", "x", {
        apiKey: KEY,
        fetcher: async () => json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: finalBytes } }] }, finishReason: "IMAGE_SAFETY" }] }),
      }),
    /安全策略拦截了本次配图（IMAGE_SAFETY/,
  );
  await assert.rejects(
    () => geminiGenerateImage("gemini-2.5-flash-image", "x", { apiKey: KEY, fetcher: async () => json(answer("Je ne peux pas dessiner cela.")) }),
    /没有生成图片，只回复了文字：Je ne peux pas/,
  );
  await assert.rejects(() => geminiGenerateImage("gemini-2.5-flash-image", "x", { apiKey: KEY, fetcher: async () => json({ candidates: [{ finishReason: "STOP" }] }) }), /没有返回图片/);
});

/* ---------- testTextProvider, config, routes, pricing ---------- */

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const geminiCfg = (over: Partial<AiConfig> = {}): AiConfig =>
  sanitizeAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, gemini: KEY }, text: { provider: "gemini", model: "gemini-2.5-flash" }, vision: { provider: "gemini", model: "gemini-2.5-flash" }, ...over });

test("testTextProvider: a readable model list with a failing probe is a failure; a relay without /models passes on the probe; new accounts adapt to available catalog models", async () => {
  // the forwarder's ping fails, so requests go straight to the services
  globalThis.fetch = (async (u: RequestInfo | URL) => {
    const url = String(u);
    if (url.endsWith("/ai-proxy/ping")) return new Response("nope", { status: 404 });
    if (url.includes("/models?pageSize")) return json({ models: [{ name: "models/gemini-2.5-flash", supportedGenerationMethods: ["generateContent"] }] });
    return json({ error: { code: 403, message: "Generative Language API has not been used in project" } }, 403);
  }) as typeof fetch;
  await assert.rejects(() => testTextProvider("gemini", geminiCfg()), /403（没有权限或 Key 受限）/);

  globalThis.fetch = (async (u: RequestInfo | URL) => {
    const url = String(u);
    if (url.includes("/models?pageSize")) return new Response("not here", { status: 404 });
    return json(answer('{"ok":true}'));
  }) as typeof fetch;
  const relay = await testTextProvider("gemini", geminiCfg({ geminiBaseUrl: "https://relay.example.com" }));
  assert.deepEqual(relay.models, []);
  assert.equal(relay.probeOk, true);

  // New project whose catalog exposes gemini-3.5-flash-lite instead of restricted gemini-2.5-flash
  const probedUrls: string[] = [];
  globalThis.fetch = (async (u: RequestInfo | URL) => {
    const url = String(u);
    probedUrls.push(url);
    if (url.includes("/models?pageSize"))
      return json({ models: [{ name: "models/gemini-3.5-flash-lite", supportedGenerationMethods: ["generateContent"] }] });
    if (url.includes("gemini-3.5-flash-lite")) return json(answer('{"ok":true}'));
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  const adapted = await testTextProvider("gemini", geminiCfg());
  assert.equal(adapted.model, "gemini-3.5-flash-lite");
  assert.ok(probedUrls.some((u) => u.includes("gemini-3.5-flash-lite")));

  globalThis.fetch = (async (u: RequestInfo | URL) => {
    const url = String(u);
    if (url.includes("/models?pageSize")) return json({ models: [] });
    return json(answer('{"ok":false}'));
  }) as typeof fetch;
  await assert.rejects(() => testTextProvider("gemini", geminiCfg()), /没有按要求返回 \{"ok":true\}/);
});

test("old saved settings gain the Gemini fields and keep everything else", () => {
  const legacy = {
    keys: { openai: "sk-old", deepseek: "sk-ds", anthropic: "", openrouter: "sk-or", azure: "az" },
    openaiBaseUrl: "https://relay.example.com/v1",
    stt: { provider: "custom", baseUrl: "https://api.groq.com/openai/v1", apiKey: "gsk", model: "whisper-large-v3" },
    azureRegion: "westeurope",
    tts: true,
    text: { provider: "deepseek", model: "deepseek-chat" },
    vision: { provider: "openai", model: "gpt-4o" },
    image: { provider: "openrouter", model: "openai/gpt-image-1-mini" },
  };
  const c = sanitizeAiConfig(legacy);
  assert.equal(c.keys.gemini, "");
  assert.equal(c.geminiBaseUrl, "");
  assert.equal(c.keys.openai, "sk-old");
  assert.equal(c.keys.openrouter, "sk-or");
  assert.equal(c.openaiBaseUrl, "https://relay.example.com/v1");
  assert.deepEqual(c.stt, legacy.stt);
  assert.equal(c.tts, true);
  assert.deepEqual(c.vision, legacy.vision);
  assert.deepEqual(c.image, legacy.image);
  const g = sanitizeAiConfig({ keys: { gemini: ` ${KEY} ` }, geminiBaseUrl: "http://evil.example.com", text: { provider: "gemini" }, image: { provider: "gemini" } });
  assert.equal(g.keys.gemini, KEY);
  assert.equal(g.geminiBaseUrl, "");
  assert.deepEqual(g.text, { provider: "gemini", model: "gemini-2.5-flash" });
  assert.deepEqual(g.image, { provider: "gemini", model: "gemini-2.5-flash-image" });
});

test("audio transcription follows the chosen service; a spare Gemini key is only the last resort; safety/truncation stops throw", async () => {
  const keys = { ...defaultAiConfig().keys, gemini: KEY, openrouter: "sk-or" };
  const viaOpenRouter = sanitizeAiConfig({ ...defaultAiConfig(), keys, text: { provider: "openrouter", model: "google/gemini-2.5-flash" } });
  const urls: string[] = [];
  const fetcher: typeof fetch = async (u) => {
    urls.push(String(u));
    return String(u).includes("openrouter")
      ? json({ choices: [{ message: { content: '{"text":"bonjour"}' } }] })
      : json({ candidates: [{ content: { parts: [{ text: "hmm", thought: true }, { text: '{"text":"salut"}' }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, thoughtsTokenCount: 4 } });
  };
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
  assert.equal((await transcribeViaMultimodalAudio(blob, undefined, { cfg: viaOpenRouter, fetcher, durationSec: 1 })).text, "bonjour");
  assert.match(urls[0], /openrouter\.ai/);

  const viaGemini = geminiCfg({ text: { provider: "gemini", model: "models/gemini-2.5-pro" } });
  assert.equal((await transcribeViaMultimodalAudio(blob, undefined, { cfg: viaGemini, fetcher, durationSec: 1 })).text, "salut");
  assert.match(urls[1], /generativelanguage\.googleapis\.com\/v1beta\/models\/gemini-2\.5-pro:generateContent$/);

  const relayGemini = geminiCfg({ geminiBaseUrl: "https://relay.example.com" });
  await transcribeViaMultimodalAudio(blob, undefined, { cfg: relayGemini, fetcher, durationSec: 1 });
  assert.equal(urls[2], "https://relay.example.com/v1beta/models/gemini-2.5-flash:generateContent");

  const deepseekPlusGemini = sanitizeAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "sk-ds", gemini: KEY } });
  assert.equal(canTranscribeMultimodalAudio(deepseekPlusGemini), true);
  await transcribeViaMultimodalAudio(blob, undefined, { cfg: deepseekPlusGemini, fetcher, durationSec: 1 });
  assert.match(urls[3], /models\/gemini-2\.5-flash:generateContent$/);

  await assert.rejects(
    () => transcribeViaMultimodalAudio(blob, undefined, { cfg: viaGemini, fetcher: async () => json({ error: { code: 400, message: "API key not valid", details: [{ reason: "API_KEY_INVALID" }] } }, 400) }),
    /API Key 无效/,
  );
  await assert.rejects(
    () => transcribeViaMultimodalAudio(blob, undefined, { cfg: viaGemini, fetcher: async () => json({ candidates: [{ finishReason: "SAFETY" }] }) }),
    /安全策略拦截了本次音频转写（SAFETY/,
  );
  await assert.rejects(
    () => transcribeViaMultimodalAudio(blob, undefined, { cfg: viaGemini, fetcher: async () => json({ candidates: [{ content: { parts: [{ text: '{"text":"euh' }] }, finishReason: "MAX_TOKENS" }] }) }),
    /输出太长被截断/,
  );
});

test("Gemini pricing: exact names before the generic rate", () => {
  const rate = (m: string) => Math.round(estimateUsd("gemini", m, 1_000_000, 1_000_000) * 1000) / 1000;
  assert.equal(rate("gemini-2.5-flash-image"), 2.8);
  assert.equal(rate("gemini-3.1-flash-lite-image"), 2.8);
  assert.equal(rate("gemini-2.5-flash-lite"), 0.5);
  assert.equal(rate("gemini-3.5-flash-lite"), 0.5);
  assert.equal(rate("gemini-2.5-pro"), 11.25);
  assert.equal(rate("gemini-3.1-pro"), 11.25);
  assert.equal(rate("gemini-2.0-flash"), 0.75);
  assert.equal(rate("gemini-2.5-flash"), 2.8);
  assert.equal(rate("gemini-3.8-flash"), 2.8);
  assert.equal(rate("google/gemini-2.5-flash"), 2.8);
});

/* ---------- retired-model 404 self-healing (new Google projects) ---------- */

const RETIRED = (m = "gemini-2.5-flash", suggest = "") =>
  json(
    {
      error: {
        code: 404,
        status: "NOT_FOUND",
        message: `models/${m} is no longer available to new users.${suggest ? ` Please update your code to use models/${suggest}.` : ""}`,
      },
    },
    404,
  );
const NOT_FOUND = (m: string) => json({ error: { code: 404, status: "NOT_FOUND", message: `models/${m} is not found for API version v1beta, or is not supported for generateContent.` } }, 404);
const catalogOf = (...ids: string[]) => json({ models: ids.map((id) => ({ name: `models/${id}`, supportedGenerationMethods: ["generateContent"] })) });
const info = (message: string, raw = "") => ({ message, status: "", reasons: [], raw });

test("isGeminiModelUnavailable: retired / not-found model 404s count; relay HTML or bare 404 pages and other statuses do not", () => {
  assert.equal(isGeminiModelUnavailable(404, info("models/gemini-2.5-flash is no longer available to new users.")), true);
  assert.equal(isGeminiModelUnavailable(404, info("models/gemini-2.5-flash is not found for API version v1beta, or is not supported for generateContent.")), true);
  assert.equal(isGeminiModelUnavailable(404, info("Model gemini-1.5-pro has been retired")), true);
  assert.equal(isGeminiModelUnavailable(400, info("models/gemini-2.5-flash is no longer available to new users.")), false);
  assert.equal(isGeminiModelUnavailable(404, info("<!DOCTYPE html><html><body>404 Not Found models</body></html>")), false);
  assert.equal(isGeminiModelUnavailable(404, info("404 page not found")), false);
  assert.equal(isGeminiModelUnavailable(404, info("", "{}")), false);
});

test("extractSuggestedGeminiModel reads Google's replacement hint and never returns the failing model", () => {
  assert.equal(extractSuggestedGeminiModel(info("models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3-flash-preview."), "gemini-2.5-flash"), "gemini-3-flash-preview");
  assert.equal(extractSuggestedGeminiModel(info("Please use gemini-3.1-pro-preview instead"), "gemini-2.5-pro"), "gemini-3.1-pro-preview");
  assert.equal(extractSuggestedGeminiModel(info("models/gemini-2.5-flash is not found for API version v1beta"), "gemini-2.5-flash"), null);
  assert.equal(extractSuggestedGeminiModel(info("no hint here"), "gemini-2.5-flash"), null);
});

test("rankGeminiTextModels: newest generation, Flash > Pro > Flash-Lite, stable before preview; never image / TTS / embedding models", () => {
  const catalog = [
    "gemini-2.0-flash",
    "gemini-2.5-flash",
    "gemini-2.5-flash-image",
    "gemini-2.5-flash-preview-tts",
    "gemini-2.5-pro",
    "gemini-2.5-flash-lite",
    "gemini-3-flash-preview",
    "gemini-3.1-pro-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-3-pro-image-preview",
    "gemini-embedding-001",
    "gemini-2.5-flash-native-audio-preview-09-2025",
    "gemini-live-2.5-flash-preview",
    "gemini-robotics-er-1.5-preview",
    "gemini-2.5-computer-use-preview-10-2025",
    "imagen-4.0-generate-001",
    "veo-3.0-generate-001",
    "gemma-3-27b-it",
  ];
  assert.deepEqual(rankGeminiTextModels(catalog, new Set(["gemini-2.5-flash"])), [
    "gemini-3-flash-preview",
    "gemini-3.1-pro-preview",
    "gemini-3.1-flash-lite-preview",
    "gemini-2.5-pro",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
  ]);
  // a stable release beats a preview of the same version; a newer Flash beats an older one
  assert.deepEqual(rankGeminiTextModels(["gemini-3-flash-preview", "gemini-3-flash", "gemini-3.5-flash"]), ["gemini-3.5-flash", "gemini-3-flash", "gemini-3-flash-preview"]);
  assert.deepEqual(rankGeminiTextModels(["models/gemini-2.5-flash-image", "imagen-3.0", "gemini-embedding-001", "gemini-2.5-flash-preview-tts"]), []);
});

test("geminiJsonWith heals a retired model through Google's suggestion, records usage for it, and goes straight there next time", async () => {
  const { getAiUsage, resetAiUsage } = await import("./usage.ts");
  resetAiUsage();
  const urls: string[] = [];
  const healed: Array<[string, string]> = [];
  const fetcher: typeof fetch = async (u) => {
    const url = String(u);
    urls.push(url);
    if (url.includes("/models/gemini-2.5-flash:")) return RETIRED("gemini-2.5-flash", "gemini-3-flash-preview");
    if (url.includes("/models/gemini-3-flash-preview:")) return streamOf([sse([answer('{"ok":true}', { usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } })])]);
    return new Response("unexpected", { status: 500 });
  };
  const opts = { apiKey: KEY, fetcher, allowModelFallback: true, onModelHealed: (f: string, t: string) => healed.push([f, t]) };
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), opts), { ok: true });
  assert.deepEqual(
    urls.map((u) => u.replace("https://generativelanguage.googleapis.com/v1beta", "")),
    ["/models/gemini-2.5-flash:streamGenerateContent?alt=sse", "/models/gemini-3-flash-preview:streamGenerateContent?alt=sse"],
  );
  assert.deepEqual(healed, [["gemini-2.5-flash", "gemini-3-flash-preview"]]);
  assert.equal(getAiUsage().calls, 1);
  assert.equal(getAiUsage().promptTokens, 4);
  urls.length = 0;
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), opts), { ok: true });
  assert.deepEqual(urls.length, 1);
  assert.match(urls[0], /gemini-3-flash-preview:streamGenerateContent/);
});

test("geminiJsonWith heals through the /models catalog when the 404 names no replacement (never an image model)", async () => {
  const urls: string[] = [];
  const fetcher: typeof fetch = async (u) => {
    const url = String(u);
    urls.push(url);
    if (url.includes("/models?pageSize")) return catalogOf("gemini-2.5-flash", "gemini-2.5-flash-image", "gemini-3-flash-preview");
    if (url.includes("/models/gemini-2.5-flash:")) return NOT_FOUND("gemini-2.5-flash");
    if (url.includes("/models/gemini-3-flash-preview:")) return json(answer('{"ok":true}'));
    return new Response("unexpected", { status: 500 });
  };
  let healedTo = "";
  const out = await geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, fetcher, stream: false, allowModelFallback: true, onModelHealed: (_f, t) => (healedTo = t) });
  assert.deepEqual(out, { ok: true });
  assert.equal(healedTo, "gemini-3-flash-preview");
  assert.ok(!urls.some((u) => u.includes("-image:")));
});

test("without allowModelFallback a retired model reports a clear Chinese 404 once; a typo / relay page 404 never loops", async () => {
  let calls = 0;
  await assert.rejects(
    () => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, fetcher: async () => (calls++, RETIRED()) }),
    /404（模型 gemini-2\.5-flash 对当前项目不可用，新创建的项目请改用 gemini-3-flash-preview 等新一代模型，或在 AI 设置中点「测试连接」自动匹配）/,
  );
  assert.equal(calls, 1);

  // a relay whose own address is wrong: HTML 404 on both endpoints, no model fallback, no /models read
  const urls: string[] = [];
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req(), {
        apiKey: KEY,
        geminiBaseUrl: "https://wrong-relay.example.com",
        allowModelFallback: true,
        fetcher: async (u) => (urls.push(String(u)), new Response("<!DOCTYPE html><html><body><h1>404 Not Found</h1>nginx</body></html>", { status: 404, headers: { "Content-Type": "text/html" } })),
      }),
    /404（模型名或接口地址不对：gemini-2\.5-flash）/,
  );
  assert.equal(urls.length, 2);
  assert.ok(urls.every((u) => !u.includes("/models?")));

  // a typo'd model that is not found anywhere: the candidates are tried at most 3 times, then the original error
  urls.length = 0;
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flsh", req(), {
        apiKey: KEY,
        stream: false,
        allowModelFallback: true,
        fetcher: async (u) => {
          const url = String(u);
          urls.push(url);
          if (url.includes("/models?pageSize")) return catalogOf("gemini-a-flash", "gemini-b-flash", "gemini-c-flash", "gemini-d-flash");
          return NOT_FOUND(url.split("/models/")[1].split(":")[0]);
        },
      }),
    /404（模型名或接口地址不对：gemini-2\.5-flsh）/,
  );
  assert.equal(urls.filter((u) => u.includes(":generateContent")).length, 1 + 3);
  assert.equal(urls.filter((u) => u.includes("/models?")).length, 1);
});

test("a replacement that fails for another reason (quota) is the error reported", async () => {
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req(), {
        apiKey: KEY,
        stream: false,
        allowModelFallback: true,
        fetcher: async (u) => (String(u).includes("gemini-2.5-flash:") ? RETIRED("gemini-2.5-flash", "gemini-3-flash-preview") : json({ error: { code: 429, message: "quota" } }, 429)),
      }),
    /429（请求太频繁或免费\/付费额度用完/,
  );
});

test("geminiTranscribeAudio heals a retired model too", async () => {
  const urls: string[] = [];
  const text = await geminiTranscribeAudio(
    "gemini-2.5-flash",
    { mimeType: "audio/webm", data: "AAA" },
    { system: "s", text: "t" },
    {
      apiKey: KEY,
      allowModelFallback: true,
      fetcher: async (u) => {
        urls.push(String(u));
        if (String(u).includes("gemini-2.5-flash:")) return RETIRED();
        if (String(u).includes("/models?pageSize")) return catalogOf("gemini-2.5-flash", "gemini-3-flash-preview");
        return json(answer('{"text":"bonjour"}'));
      },
    },
  );
  assert.equal(text, '{"text":"bonjour"}');
  assert.match(urls.at(-1) ?? "", /gemini-3-flash-preview:generateContent$/);
});

/** Fake Google services for the high-level calls (global fetch): no forwarder, a catalog, and per-model answers. */
function fakeGoogle(catalog: string[], answerFor: (model: string) => Response) {
  const urls: string[] = [];
  globalThis.fetch = (async (u: RequestInfo | URL) => {
    const url = String(u);
    urls.push(url);
    if (url.endsWith("/ai-proxy/ping")) return new Response("nope", { status: 404 });
    if (url.includes("/models?pageSize")) return catalogOf(...catalog);
    const m = /\/models\/([^:/?]+):/.exec(url)?.[1] ?? "";
    return answerFor(m);
  }) as typeof fetch;
  return urls;
}
const newProject = (m: string) => (m.startsWith("gemini-2.5") ? RETIRED(m) : json(answer('{"ok":true}')));

test("测试连接 on a new Google project: models.list names gemini-2.5-flash but it 404s → adapts to gemini-3-flash-preview (wizard and saved settings)", async () => {
  const urls = fakeGoogle(["gemini-2.5-flash", "gemini-3-flash-preview", "gemini-2.5-flash-image"], newProject);
  // the 1 步 wizard (unsaved settings, default model)
  const wizard = await testTextProvider("gemini", geminiCfg());
  assert.equal(wizard.model, "gemini-3-flash-preview");
  assert.equal(wizard.requestedModel, "gemini-2.5-flash");
  assert.ok(!urls.some((u) => u.includes("-image:")));
  assert.equal(urls.filter((u) => u.includes("/models?")).length, 1, "the probe reuses the catalog it already read");

  // the advanced 测试连接 with the saved default
  clearGeminiCompatCache();
  setAiConfig(geminiCfg());
  const advanced = await testTextProvider("gemini");
  assert.equal(advanced.model, "gemini-3-flash-preview");
  setAiConfig(defaultAiConfig());
});

test("测试连接 on a classic project (e2e Check 12): gemini-2.5-flash answers on the first probe", async () => {
  const urls = fakeGoogle(["gemini-2.5-flash", "gemini-2.5-pro"], () => streamOf([sse([answer('{"ok":true}')])]));
  const res = await testTextProvider("gemini", geminiCfg());
  assert.equal(res.model, "gemini-2.5-flash");
  const probes = urls.filter((u) => u.includes(":streamGenerateContent") || u.includes(":generateContent"));
  assert.deepEqual(probes, ["https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"]);
});

test("a model typed on purpose keeps its 404 in 测试连接; only defaults, the last good model and older generations self-heal", async () => {
  fakeGoogle(["gemini-3-flash-preview"], (m) => (m === "gemini-3-flash-preview" ? json(answer('{"ok":true}')) : NOT_FOUND(m)));
  await assert.rejects(
    () => testTextProvider("gemini", geminiCfg({ text: { provider: "gemini", model: "gemini-exp-custom-0901" } })),
    /404（模型名或接口地址不对：gemini-exp-custom-0901）/,
  );
  const cfg = geminiCfg({ lastGoodModel: { gemini: "gemini-3-flash-preview" } });
  assert.equal(geminiCanSelfHeal(DEFAULT_MODELS.gemini, cfg), true);
  assert.equal(geminiCanSelfHeal("models/gemini-2.5-pro", cfg), true);
  assert.equal(geminiCanSelfHeal("gemini-2.0-flash", cfg), true);
  assert.equal(geminiCanSelfHeal("gemini-3-flash-preview", cfg), true);
  assert.equal(geminiCanSelfHeal("gemini-exp-custom-0901", cfg), false);
  assert.equal(geminiCanSelfHeal("gemini-3.1-pro-preview", cfg), false);
});

test("runtime requests heal a retired default once and persist the working model into 文本 / 识图 and lastGoodModel", async () => {
  const urls = fakeGoogle(["gemini-2.5-flash", "gemini-3-flash-preview"], newProject);
  setAiConfig(geminiCfg({ vision: { provider: "gemini", model: "gemini-2.5-flash" } }));
  assert.deepEqual(await aiJson("text", req()), { ok: true });
  const c = getAiConfig();
  assert.deepEqual(c.text, { provider: "gemini", model: "gemini-3-flash-preview" });
  assert.deepEqual(c.vision, { provider: "gemini", model: "gemini-3-flash-preview" });
  assert.equal(c.lastGoodModel?.gemini, "gemini-3-flash-preview");
  // the next call goes straight to the healed model
  urls.length = 0;
  assert.deepEqual(await aiJson("vision", req()), { ok: true });
  assert.deepEqual(
    urls.filter((u) => u.includes("/models/")),
    ["https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:streamGenerateContent?alt=sse"],
  );
  setAiConfig(defaultAiConfig());
});

test("spare-key audio transcription heals a retired gemini-2.5-flash on a new project and starts from the last good model afterwards", async () => {
  setAiConfig(defaultAiConfig());
  const cfg = sanitizeAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, deepseek: "sk-ds", gemini: KEY } });
  const urls: string[] = [];
  const fetcher: typeof fetch = async (u) => {
    const url = String(u);
    urls.push(url);
    if (url.includes("/models?pageSize")) return catalogOf("gemini-2.5-flash", "gemini-2.5-flash-image", "gemini-3-flash-preview");
    if (url.includes("gemini-2.5-flash:")) return RETIRED();
    return json(answer('{"text":"je pense que"}'));
  };
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
  const out = await transcribeViaMultimodalAudio(blob, undefined, { cfg, fetcher, durationSec: 1 });
  assert.equal(out.text, "je pense que");
  assert.match(urls[0], /gemini-2\.5-flash:generateContent$/);
  assert.match(urls.at(-1) ?? "", /gemini-3-flash-preview:generateContent$/);
  assert.equal(getAiConfig().lastGoodModel?.gemini, "gemini-3-flash-preview");

  // a later visit (fresh caches) starts from the saved last good model
  clearGeminiCompatCache();
  urls.length = 0;
  await transcribeViaMultimodalAudio(blob, undefined, { cfg: { ...cfg, lastGoodModel: getAiConfig().lastGoodModel }, fetcher, durationSec: 1 });
  assert.deepEqual(urls, ["https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent"]);
  setAiConfig(defaultAiConfig());
});

test("config: lastGoodModel is sanitized, defaults to {} and the presets are real Gemini ids", () => {
  assert.deepEqual(defaultAiConfig().lastGoodModel, {});
  assert.deepEqual(sanitizeAiConfig({}).lastGoodModel, {});
  const c = sanitizeAiConfig({ lastGoodModel: { gemini: ` gemini-3-flash-preview `, openai: 42, bogus: "x", deepseek: "d".repeat(200) } });
  assert.deepEqual(c.lastGoodModel, { gemini: "gemini-3-flash-preview", deepseek: "d".repeat(80) });
  assert.equal(DEFAULT_MODELS.gemini, "gemini-2.5-flash");
  assert.ok(GEMINI_PRESET_MODELS.includes("gemini-3-flash-preview"));
  assert.ok(!GEMINI_PRESET_MODELS.some((m) => /3\.5-flash-lite|3\.8-flash/.test(m)));
});

test("healed model cache is isolated per API key, and stale async heals never overwrite a changed key", async () => {
  clearGeminiCompatCache();
  const calls: Array<{ key: string; url: string }> = [];
  const fetcher: typeof fetch = async (u, init) => {
    const url = String(u);
    const apiKey = new Headers(init?.headers).get("x-goog-api-key") ?? "";
    calls.push({ key: apiKey, url });
    if (url.includes("/models?pageSize")) return catalogOf("gemini-2.5-flash", "gemini-3-flash-preview");
    if (apiKey === "AIzaNewKeyA" && url.includes("gemini-2.5-flash:")) return RETIRED();
    if (apiKey === "AIzaOldKeyB" && url.includes("gemini-3-flash-preview:")) {
      return new Response(JSON.stringify({ error: { code: 403, message: "Permission denied" } }), { status: 403, headers: { "Content-Type": "application/json" } });
    }
    return json(answer('{"ok":true}'));
  };

  // Key A heals 2.5-flash -> 3-flash-preview
  await geminiJsonWith("gemini-2.5-flash", req(), { apiKey: "AIzaNewKeyA", fetcher, allowModelFallback: true });
  // Switching to Key B must NOT reuse Key A's healed 3-flash-preview (which 403s on Key B); it calls 2.5-flash directly
  calls.length = 0;
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), { apiKey: "AIzaOldKeyB", fetcher, allowModelFallback: true }), { ok: true });
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /gemini-2\.5-flash:/);

  // Stale persist guard: if user already switched keys in AiConfig, an old request's heal does not overwrite the new key's setup
  const { persistHealedGeminiModel } = await import("./clients");
  setAiConfig(geminiCfg({ keys: { ...defaultAiConfig().keys, gemini: "AIzaOldKeyB" } }));
  persistHealedGeminiModel("gemini-2.5-flash", "gemini-3-flash-preview", { apiKey: "AIzaNewKeyA", baseUrl: "" });
  assert.equal(getAiConfig().text.model, "gemini-2.5-flash");
  assert.equal(getAiConfig().lastGoodModel?.gemini, undefined);
  setAiConfig(defaultAiConfig());
});

/* ---------- output budgets, thinking, relay negotiation, MAX_TOKENS continuation ---------- */

const LIST_SCHEMA = {
  type: "object",
  properties: { words: { type: "array", items: { type: "string" } }, note: { type: "string" } },
  required: ["words", "note"],
  additionalProperties: false,
};
const cut = (text: string, usage?: Record<string, number>) => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "MAX_TOKENS" }],
  ...(usage ? { usageMetadata: usage } : {}),
});
const done = (text: string, usage?: Record<string, number>) => ({
  candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
  ...(usage ? { usageMetadata: usage } : {}),
});
type Body = { systemInstruction?: { parts: { text: string }[] }; contents: Array<{ role: string; parts: Array<Record<string, unknown>> }>; generationConfig: Record<string, unknown> };
/** A fetcher answering each call with the next prepared Response and keeping every body it was sent. */
function scripted(responses: Array<() => Response>) {
  const bodies: Body[] = [];
  const fetcher: typeof fetch = async (_u, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Body);
    const next = responses[bodies.length - 1];
    if (!next) throw new Error(`unexpected call #${bodies.length}`);
    return next();
  };
  return { fetcher, bodies };
}

test("geminiMaxOutputTokens: 64k ceiling on 2.5 / 3.x, Pro headroom, light probes, relay aliases within 32768", () => {
  assert.equal(geminiMaxOutputTokens("gemini-2.5-flash", undefined), 24576);
  assert.equal(geminiMaxOutputTokens("gemini-2.5-flash", 24576), 28672);
  assert.equal(geminiMaxOutputTokens("gemini-2.5-pro", 20000), 28192);
  assert.equal(geminiMaxOutputTokens("gemini-2.5-flash-lite", 16384), 20480);
  assert.equal(geminiMaxOutputTokens("gemini-3-flash-preview", 16384), 20480);
  assert.equal(geminiMaxOutputTokens("gemini-3.1-pro-preview", 70000), 65536);
  assert.equal(geminiMaxOutputTokens("gemini-2.0-flash", undefined), 8192);
  assert.equal(geminiMaxOutputTokens("my-relay-alias", undefined), 20480);
  assert.equal(geminiMaxOutputTokens("my-relay-alias", 64), 4160);
  assert.equal(geminiMaxOutputTokens("my-relay-alias", 64000), 32768);
});

test("geminiThinkingConfig: bounded per model family, never on 1.5 / 2.0 / aliases / image models", () => {
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-flash"), { thinkingBudget: 4096 });
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-flash", { maxTokens: 64 }), { thinkingBudget: 512 });
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-flash", { thinking: "low" }), { thinkingBudget: 1024 });
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-flash", { thinking: "off", maxTokens: 64 }), { thinkingBudget: 0 });
  assert.deepEqual(geminiThinkingConfig("models/gemini-2.5-flash-preview-09-2025", { maxTokens: 24576 }), { thinkingBudget: 4096 });
  assert.equal(geminiThinkingConfig("gemini-2.5-flash-lite"), undefined);
  assert.equal(geminiThinkingConfig("gemini-2.5-flash-lite", { thinking: "low" }), undefined);
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-flash-lite", { thinking: "off" }), { thinkingBudget: 0 });
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-pro"), { thinkingBudget: 8192 });
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-pro", { thinking: "off" }), { thinkingBudget: 1024 });
  assert.deepEqual(geminiThinkingConfig("gemini-2.5-pro", { maxTokens: 200 }), { thinkingBudget: 1024 });
  assert.equal(geminiThinkingConfig("gemini-3-flash-preview"), undefined);
  assert.deepEqual(geminiThinkingConfig("gemini-3-flash-preview", { thinking: "low" }), { thinkingLevel: "LOW" });
  assert.deepEqual(geminiThinkingConfig("gemini-3.1-pro-preview", { thinking: "off" }), { thinkingLevel: "LOW" });
  assert.deepEqual(geminiThinkingConfig("gemini-3.1-flash-lite-preview", { maxTokens: 64 }), { thinkingLevel: "LOW" });
  assert.equal(geminiThinkingConfig("gemini-3.1-pro-preview", { thinking: "medium" }), undefined);
  assert.equal(geminiThinkingConfig("gemini-2.0-flash", { thinking: "off" }), undefined);
  assert.equal(geminiThinkingConfig("gemini-1.5-pro"), undefined);
  assert.equal(geminiThinkingConfig("my-relay-alias", { thinking: "low" }), undefined);
  assert.equal(geminiThinkingConfig("gemini-2.5-flash-image", { thinking: "low" }), undefined);
  const body = buildGeminiBody("gemini-2.0-flash", req()) as Body;
  assert.equal("thinkingConfig" in body.generationConfig, false);
  const capped = buildGeminiBody("gemini-2.5-flash", req({ maxTokens: 30000 }), "json_schema", { omitThinkingConfig: true, maxOutputTokensCap: 8192 }) as Body;
  assert.equal("thinkingConfig" in capped.generationConfig, false);
  assert.equal(capped.generationConfig.maxOutputTokens, 8192);
  // gemini-2.5-pro under an 8192 relay cap clamps thinkingBudget strictly below maxOutputTokens (4096) instead of 8192/8192
  const proCapped = buildGeminiBody("gemini-2.5-pro", req(), "json_schema", { maxOutputTokensCap: 8192 }) as Body;
  assert.equal(proCapped.generationConfig.maxOutputTokens, 8192);
  assert.deepEqual(proCapped.generationConfig.thinkingConfig, { thinkingBudget: 4096 });
});

test("a relay that rejects thinkingConfig is retried without it in json_schema mode, remembered per base|model", async () => {
  const seen: Array<{ thinking: boolean; schema: boolean }> = [];
  const fetcher: typeof fetch = async (_u, init) => {
    const b = JSON.parse(String(init?.body)) as Body;
    const thinking = "thinkingConfig" in b.generationConfig;
    seen.push({ thinking, schema: "responseJsonSchema" in b.generationConfig });
    if (thinking) return json({ error: { code: 400, status: "INVALID_ARGUMENT", message: 'Invalid JSON payload received. Unknown name "thinkingConfig" at \'generation_config\': Cannot find field.' } }, 400);
    return json(answer('{"ok":true}'));
  };
  const opts = { apiKey: KEY, stream: false, geminiBaseUrl: "https://relay-think.example.com", fetcher };
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), opts), { ok: true });
  assert.deepEqual(seen, [
    { thinking: true, schema: true },
    { thinking: false, schema: true },
  ]);
  seen.length = 0;
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req({ schemaName: "other" }), opts), { ok: true });
  assert.deepEqual(seen, [{ thinking: false, schema: true }]);
  // the schema mode was never downgraded
  const { geminiCompatModeFor } = await import("./gemini.ts");
  assert.equal(geminiCompatModeFor("https://relay-think.example.com", "gemini-2.5-flash", "sample"), "json_schema");
  // another relay still gets thinkingConfig
  seen.length = 0;
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req(), { ...opts, geminiBaseUrl: "https://relay-other.example.com", fetcher: async (u, i) => (await fetcher(u, i), json(answer("{}"), 500)) }));
  assert.equal(seen[0].thinking, true);
});

test("a relay that caps maxOutputTokens at 8192 is stepped down in json_schema mode and the cap is cached", async () => {
  const sent: Array<{ max: number; schema: boolean }> = [];
  const fetcher: typeof fetch = async (_u, init) => {
    const b = JSON.parse(String(init?.body)) as Body;
    const max = Number(b.generationConfig.maxOutputTokens);
    sent.push({ max, schema: "responseJsonSchema" in b.generationConfig });
    if (max > 8192) return json({ error: { code: 400, message: `maxOutputTokens (${max}) is too large; maximum allowed is 8192` } }, 400);
    return json(answer('{"ok":true}'));
  };
  const opts = { apiKey: KEY, stream: false, geminiBaseUrl: "https://relay-cap.example.com", fetcher };
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), opts), { ok: true });
  assert.deepEqual(sent, [
    { max: 24576, schema: true },
    { max: 16384, schema: true },
    { max: 8192, schema: true },
  ]);
  sent.length = 0;
  await geminiJsonWith("gemini-2.5-flash", req({ maxTokens: 64000 }), opts);
  assert.deepEqual(sent, [{ max: 8192, schema: true }]);
  // a service that refuses even 8192 is not looped on
  clearGeminiCompatCache();
  let calls = 0;
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.0-flash", req(), {
        ...opts,
        fetcher: async () => (calls++, json({ error: { code: 400, message: "max_output_tokens must be at most 4096" } }, 400)),
      }),
    /Google Gemini 返回 400/,
  );
  assert.equal(calls, 1);
});

test("MAX_TOKENS continuation (SSE): 2 turns stitched, clean deltas, attachments kept, usage per call, raw-suffix body", async () => {
  const { getAiUsage, resetAiUsage } = await import("./usage.ts");
  resetAiUsage();
  const full = '{"words":["chat","chien","oiseau"],"note":"trois animaux"}';
  const first = full.slice(0, 22); // {"words":["chat","chie
  const { fetcher, bodies } = scripted([
    () => streamOf([sse([{ candidates: [{ content: { parts: [{ text: first.slice(0, 10) }] } }] }, cut(first.slice(10), { promptTokenCount: 100, candidatesTokenCount: 30, thoughtsTokenCount: 50 })])]),
    () => streamOf([sse([done(full.slice(22), { promptTokenCount: 140, candidatesTokenCount: 20 })])]),
  ]);
  const deltas: string[] = [];
  const attachments = [{ mime: "image/jpeg", data: "PHOTO1" }];
  const out = await geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA, attachments, maxTokens: 24576 }), { apiKey: KEY, fetcher, onDelta: (d) => deltas.push(d) });
  assert.deepEqual(out, { words: ["chat", "chien", "oiseau"], note: "trois animaux" });
  assert.equal(deltas.join(""), full);
  assert.equal(bodies.length, 2);
  const cont = bodies[1];
  assert.equal("responseMimeType" in cont.generationConfig, false);
  assert.equal("responseJsonSchema" in cont.generationConfig, false);
  assert.equal("responseSchema" in cont.generationConfig, false);
  assert.deepEqual(cont.generationConfig.thinkingConfig, { thinkingBudget: 1024, includeThoughts: true });
  assert.equal(cont.generationConfig.maxOutputTokens, 28672);
  assert.deepEqual(cont.contents[0].parts[0], { inlineData: { mimeType: "image/jpeg", data: "PHOTO1" } });
  assert.deepEqual(cont.contents[1], { role: "model", parts: [{ text: first }] });
  assert.equal(cont.contents[2].role, "user");
  assert.match(String(cont.contents[2].parts[0].text), /Continue the JSON output/);
  assert.match(cont.systemInstruction!.parts[0].text, /Mark this\.[\s\S]*"words"[\s\S]*never restart from `\{`/);
  const u = getAiUsage();
  assert.equal(u.calls, 2);
  assert.equal(u.promptTokens, 240);
  assert.equal(u.completionTokens, 100);
});

test("MAX_TOKENS continuation (non-stream): 3 turns, mid-string cuts, overlap dedupe and code fences on the last turn", async () => {
  const { getAiUsage, resetAiUsage } = await import("./usage.ts");
  resetAiUsage();
  const t1 = '{"words":["un","deux","trois","quatre","cinq","six"],"note":"les nombres de un à';
  const t2 = ' dix, puis onze, douze","words2":';
  // the last turn repeats the end of the prefix (which a plain join cannot parse) and wraps itself in a fence
  const t3 = '```json\n"words2":"treize"}\n```';
  const { fetcher, bodies } = scripted([
    () => json(cut(t1, { promptTokenCount: 10, candidatesTokenCount: 10 })),
    () => json(cut(t2, { promptTokenCount: 20, candidatesTokenCount: 10 })),
    () => json(done(t3, { promptTokenCount: 30, candidatesTokenCount: 5 })),
  ]);
  const deltas: string[] = [];
  const out = await geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher, onDelta: (d) => deltas.push(d) });
  assert.deepEqual(out, {
    words: ["un", "deux", "trois", "quatre", "cinq", "six"],
    note: "les nombres de un à dix, puis onze, douze",
    words2: "treize",
  });
  assert.equal(bodies.length, 3);
  assert.deepEqual(bodies[2].contents[bodies[2].contents.length - 2], { role: "model", parts: [{ text: t1 + t2 }] });
  assert.equal(deltas.join(""), `${t1 + t2}"treize"}`);
  assert.deepEqual(getAiUsage().calls, 3);
  assert.deepEqual(getAiUsage().promptTokens, 60);
  assert.deepEqual(getAiUsage().completionTokens, 25);
});

test("a split escape sequence at the cut is trimmed before the continuation and completed cleanly", async () => {
  for (const [t1, t2, note] of [
    ['{"words":[],"note":"il a dit \\', '\\"oui\\""}', 'il a dit "oui"'],
    ['{"words":[],"note":"caf\\u00', '\\u00e9 cr\\u00e8me"}', "café crème"],
  ] as const) {
    clearGeminiCompatCache();
    const { fetcher, bodies } = scripted([() => json(cut(t1)), () => json(done(t2))]);
    const out = await geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher });
    assert.deepEqual(out, { words: [], note });
    const prefix = bodies[1].contents[bodies[1].contents.length - 2].parts[0].text as string;
    assert.ok(t1.startsWith(prefix) && t1.length - prefix.length >= 1 && !prefix.endsWith("\\"));
  }
});

test("MAX_TOKENS on an already complete object returns it without another call", async () => {
  const { fetcher, bodies } = scripted([() => json(cut('```json\n{"ok":true}\n```'))]);
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, stream: false, fetcher }), { ok: true });
  assert.equal(bodies.length, 1);
});

test("MAX_TOKENS with no visible text (all thoughts) retries once with the largest budget and low thinking, same schema mode", async () => {
  const thoughtsOnly = { candidates: [{ content: { parts: [{ text: "hmm…", thought: true }] }, finishReason: "MAX_TOKENS" }] };
  const { fetcher, bodies } = scripted([() => json(thoughtsOnly), () => json(answer('{"ok":true}'))]);
  assert.deepEqual(await geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, stream: false, fetcher }), { ok: true });
  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[1].generationConfig.responseJsonSchema, OK_SCHEMA);
  assert.equal(bodies[1].generationConfig.maxOutputTokens, 65536);
  assert.deepEqual(bodies[1].generationConfig.thinkingConfig, { thinkingBudget: 1024 });
  // twice in a row: a clear truncation error, no endless retry
  const again = scripted([() => json(thoughtsOnly), () => json(thoughtsOnly), () => json(thoughtsOnly)]);
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, stream: false, fetcher: again.fetcher }), /输出太长被截断/);
  assert.equal(again.bodies.length, 2);
});

test("exhausted continuations, a turn that adds nothing, or maxContinuations 0 end with the truncation error", async () => {
  const many = scripted(Array.from({ length: 6 }, (_, i) => () => json(cut(i === 0 ? '{"words":["a"' : `,"w${i}"`))));
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher: many.fetcher }), /输出太长被截断/);
  assert.equal(many.bodies.length, 4);
  const empty = scripted([() => json(cut('{"words":["a"')), () => json(done(""))]);
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher: empty.fetcher }), /输出太长被截断/);
  assert.equal(empty.bodies.length, 2);
  const prefix = '{"words":["a long repeated prefix of thirty chars"';
  const repeat = scripted([() => json(cut(prefix)), () => json(cut(prefix.slice(-30)))]);
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher: repeat.fetcher }), /输出太长被截断/);
  assert.equal(repeat.bodies.length, 2);
  const off = scripted([() => json(cut('{"words":["a"'))]);
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher: off.fetcher, maxContinuations: 0 }), /输出太长被截断/);
  assert.equal(off.bodies.length, 1);
});

test("other finish reasons (OTHER, LANGUAGE), relay-echoed secrets in finish/block reasons, and safety stops on continuation turns", async () => {
  for (const reason of ["OTHER", "LANGUAGE"]) {
    await assert.rejects(
      () => geminiJsonWith("gemini-2.5-flash", req(), { apiKey: KEY, stream: false, fetcher: async () => json({ candidates: [{ content: { parts: [{ text: '{"ok":' }] }, finishReason: reason }] }) }),
      new RegExp(`未正常完成生成（原因：${reason}）`),
    );
  }
  const relayKey = "custom-relay-secret-999";
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req(), {
        apiKey: relayKey,
        stream: false,
        fetcher: async () => json({ candidates: [{ content: { parts: [{ text: "{}" }] }, finishReason: `UPSTREAM_ERR_${relayKey}` }] }),
      }),
    (e: unknown) => e instanceof AiError && /未正常完成生成/.test(e.message) && !e.message.includes(relayKey) && e.message.includes("***"),
  );
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req(), {
        apiKey: relayKey,
        stream: false,
        fetcher: async () => json({ promptFeedback: { blockReason: `BLOCKED_${relayKey}` } }),
      }),
    (e: unknown) => e instanceof AiError && !e.message.includes(relayKey) && e.message.includes("***"),
  );
  // thinking-mode error without literal field name still drops thinkingConfig without downgrading schema
  const seenModes: boolean[] = [];
  const res = await geminiJsonWith("gemini-2.5-flash", req({ thinking: "off" }), {
    apiKey: KEY,
    stream: false,
    geminiBaseUrl: "https://relay-think-msg.example.com",
    fetcher: async (_u, init) => {
      const b = JSON.parse(String(init?.body)) as Body;
      seenModes.push("responseJsonSchema" in b.generationConfig);
      if ("thinkingConfig" in b.generationConfig) {
        return json({ error: { code: 400, message: "Invalid JSON payload: Budget 0 is invalid. Thinking mode is not supported for this model." } }, 400);
      }
      return json(answer('{"ok":true}'));
    },
  });
  assert.deepEqual(res, { ok: true });
  assert.deepEqual(seenModes, [true, true]);

  const { fetcher } = scripted([() => json(cut('{"words":["a"')), () => json({ candidates: [{ content: { parts: [{ text: ',"b"' }] }, finishReason: "RECITATION" }] })]);
  await assert.rejects(() => geminiJsonWith("gemini-2.5-flash", req({ schema: LIST_SCHEMA }), { apiKey: KEY, stream: false, fetcher }), /RECITATION/);
});

test("stitchJsonContinuation, trimIncompleteJsonEscape, strictParseJsonObject and buildGeminiContinuationBody units", () => {
  // zero overlap wins when it parses, even when the chunk starts with text the prefix ends with
  assert.deepEqual(stitchJsonContinuation('{"a":"aa', 'aa"}', true), { text: '{"a":"aaaa"}', delta: 'aa"}', progressed: true });
  assert.deepEqual(stitchJsonContinuation('{"a":"bonjour', 'jour"}', true), { text: '{"a":"bonjourjour"}', delta: 'jour"}', progressed: true });
  // overlap dedupe on the final turn when only the deduplicated join parses
  assert.deepEqual(stitchJsonContinuation('{"a":1,"b":', '"b":2}', true), { text: '{"a":1,"b":2}', delta: "2}", progressed: true });
  assert.deepEqual(stitchJsonContinuation('{"a":1}', "}", true), { text: '{"a":1}', delta: "", progressed: false });
  // leading space / comma kept as the next JSON character
  assert.equal(stitchJsonContinuation('{"a":1', ', "b":2}', true).text, '{"a":1, "b":2}');
  assert.equal(stitchJsonContinuation('{"a":"x', ' y"}', true).text, '{"a":"x y"}');
  // fences stripped only when the chunk opens with one
  assert.equal(stitchJsonContinuation('{"a":', '```json\n1}\n```', true).text, '{"a":1}');
  // nothing that parses: plain join for parseJsonAnswer to judge
  assert.equal(stitchJsonContinuation('{"a":', "oops", true).text, '{"a":oops');
  assert.deepEqual(stitchJsonContinuation('{"a":', "", true), { text: '{"a":', delta: "", progressed: false });
  // intermediate turns drop only long overlaps
  const p = '{"note":"abcdefghijklmnopqrstuvwxyz';
  assert.equal(stitchJsonContinuation(p, "uvwxyz0123", false).delta, "uvwxyz0123");
  assert.equal(stitchJsonContinuation(p, "cdefghijklmnopqrstuvwxyz0123", false).delta, "0123");
  assert.equal(stitchJsonContinuation(p, "cdefghijklmnopqrstuvwxyz", false).progressed, false);

  assert.equal(trimIncompleteJsonEscape('{"a":"x\\'), '{"a":"x');
  assert.equal(trimIncompleteJsonEscape('{"a":"x\\u'), '{"a":"x');
  assert.equal(trimIncompleteJsonEscape('{"a":"x\\u00e'), '{"a":"x');
  assert.equal(trimIncompleteJsonEscape('{"a":"x\\u00e9'), '{"a":"x\\u00e9');
  assert.equal(trimIncompleteJsonEscape('{"a":"x\\\\'), '{"a":"x\\\\');
  assert.equal(trimIncompleteJsonEscape('{"a":"x\\"'), '{"a":"x\\"');
  assert.equal(trimIncompleteJsonEscape('{"a":1,'), '{"a":1,');

  assert.deepEqual(strictParseJsonObject(' ```json\n{"a":1}\n``` '), { a: 1 });
  assert.equal(strictParseJsonObject("[1]"), undefined);
  assert.equal(strictParseJsonObject('{"a":1} trailing'), undefined);
  assert.equal(strictParseJsonObject('{"a":'), undefined);

  const body = buildGeminiContinuationBody("gemini-3-flash-preview", req({ attachments: [{ mime: "image/png", data: "P" }] }), '{"ok":', { omitThinkingConfig: true, maxOutputTokensCap: 8192 }) as Body;
  assert.equal("thinkingConfig" in body.generationConfig, false);
  assert.equal(body.generationConfig.maxOutputTokens, 8192);
  assert.equal("temperature" in body.generationConfig, false);
  assert.deepEqual(
    body.contents.map((c) => c.role),
    ["user", "model", "user"],
  );
  const g3 = buildGeminiContinuationBody("gemini-3-flash-preview", req(), '{"ok":') as Body;
  assert.deepEqual(g3.generationConfig.thinkingConfig, { thinkingLevel: "LOW" });
});

test("streaming idle timeout: active SSE stream exceeding first-byte timeout completes cleanly, while mid-stream silence aborts", async () => {
  // 1. Total stream duration (~95ms) exceeds timeoutMs (40ms), but chunks arrive every 22ms (< idleTimeoutMs 55ms) -> succeeds!
  const slowActiveStream = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        async start(c) {
          const events = [
            { candidates: [{ content: { parts: [{ text: "thinking…", thought: true }] } }] },
            { candidates: [{ content: { parts: [{ text: '{"ok":' }] } }] },
            { candidates: [{ content: { parts: [{ text: "tr" }] } }] },
            { candidates: [{ content: { parts: [{ text: "ue}" }] }, finishReason: "STOP" }] },
          ];
          for (const ev of events) {
            await new Promise((r) => setTimeout(r, 24));
            c.enqueue(sse([ev]));
          }
          c.close();
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );

  const ok = await geminiJsonWith("custom-vision-model", req({ timeoutMs: 40, idleTimeoutMs: 60 }), {
    apiKey: KEY,
    geminiBaseUrl: "https://custom-relay.example.com",
    fetcher: async () => slowActiveStream(),
  });
  assert.deepEqual(ok, { ok: true });

  // 2. Stream sends one chunk then stalls with 0 new bytes past idleTimeoutMs (30ms) -> aborts with idle-timeout message
  let readerCancelled = false;
  const stalledMidStream = () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          c.enqueue(sse([{ candidates: [{ content: { parts: [{ text: '{"ok":' }] } }] }]));
        },
        cancel() {
          readerCancelled = true;
        },
      }),
      { status: 200, headers: { "Content-Type": "text/event-stream" } },
    );

  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req({ timeoutMs: 200, idleTimeoutMs: 30 }), {
        apiKey: KEY,
        fetcher: async () => stalledMidStream(),
      }),
    (e: unknown) => e instanceof AiError && /Google Gemini 请求超时（超过 .*无新数据返回）/.test(e.message),
  );
  assert.equal(readerCancelled, true);

  // 3. Dropped proxy/upstream socket (TypeError: terminated on reader.read) surfaces as retryable 流式响应中断, and maxContinuations=0 skips extra turns
  let dropCalls = 0;
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req(), {
        apiKey: KEY,
        fetcher: async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull() {
                dropCalls++;
                return Promise.reject(new TypeError("terminated"));
              },
            }),
            { status: 200, headers: { "Content-Type": "text/event-stream" } },
          ),
      }),
    (e: unknown) => e instanceof AiError && /Google Gemini 流式响应中断/.test(e.message),
  );
  assert.equal(dropCalls, 1);

  let maxTokCalls = 0;
  await assert.rejects(
    () =>
      geminiJsonWith("gemini-2.5-flash", req({ maxContinuations: 0, maxTokens: 8192 }), {
        apiKey: KEY,
        fetcher: async () => {
          maxTokCalls++;
          return json({ candidates: [{ content: { parts: [{ text: '{"ok":' }] }, finishReason: "MAX_TOKENS" }] });
        },
      }),
    (e: unknown) => e instanceof AiError && /输出太长被截断/.test(e.message),
  );
  assert.equal(maxTokCalls, 1, "maxContinuations=0 surfaces truncation on the first turn without 3 whole-image retries");
});

test("Gemini 4 family (neon / hydrogen / carbon / argon): bounded thinkingLevel, temperature=0 omitted, output caps, streaming includeThoughts & relay fallback", async () => {
  clearGeminiCompatCache();
  // 1. geminiThinkingConfig bounds Gemini 4+ at LOW for OCR/light and MEDIUM by default, and Gemma 4 at MINIMAL when light
  assert.deepEqual(geminiThinkingConfig("gemini-4-neon", { thinking: "off", maxTokens: 8192 }), { thinkingLevel: "LOW" });
  assert.deepEqual(geminiThinkingConfig("gemini-4-neon", { thinking: "low" }), { thinkingLevel: "LOW" });
  assert.deepEqual(geminiThinkingConfig("gemini-4-neon"), { thinkingLevel: "MEDIUM" });
  assert.deepEqual(geminiThinkingConfig("gemini-4-carbon", { thinking: "off" }), { thinkingLevel: "LOW" });
  assert.deepEqual(geminiThinkingConfig("gemma-4-31b-it", { thinking: "off" }), { thinkingLevel: "MINIMAL" });
  assert.equal(geminiThinkingConfig("gemma-4-31b-it"), undefined);
  // Explicit customtools selection still keeps thinking controls even though catalog ranking skips it by default
  assert.deepEqual(geminiThinkingConfig("gemini-3.1-pro-preview-customtools", { thinking: "low" }), { thinkingLevel: "LOW" });
  assert.equal(geminiThinkingConfig("gemini-001", { thinking: "low" }), undefined, "leading-zero model string is not matched as >= 10");

  // 2. Output token ceilings: 65536 on neon/hydrogen, 32768 on carbon/argon (including MAX_TOKENS empty-thought boost)
  assert.equal(geminiMaxOutputTokens("gemini-4-neon", 8192), 12288);
  assert.equal(geminiMaxOutputTokens("gemini-4-neon", 64000), 65536);
  assert.equal(geminiMaxOutputTokens("gemini-4-hydrogen", 64000), 65536);
  assert.equal(geminiMaxOutputTokens("gemini-4-carbon", 64000), 32768);
  assert.equal(geminiMaxOutputTokens("gemini-4-argon", 64000), 32768);

  // 3. Temperature & streamThoughts: temperature=0 omitted on Gemini 4+, skipped on thinkingBudget<=0 / MINIMAL, added on 3+ streams
  const bOcr = buildGeminiBody("gemini-4-neon", req({ thinking: "off", maxTokens: 8192, temperature: 0 }), "json_schema", { streamThoughts: true }) as Body;
  assert.equal("temperature" in bOcr.generationConfig, false);
  assert.deepEqual(bOcr.generationConfig.thinkingConfig, { thinkingLevel: "LOW", includeThoughts: true });
  const bG25Off = buildGeminiBody("gemini-2.5-flash", req({ thinking: "off" }), "json_schema", { streamThoughts: true }) as Body;
  assert.deepEqual(bG25Off.generationConfig.thinkingConfig, { thinkingBudget: 0 });
  const bGemmaMin = buildGeminiBody("gemma-4-31b-it", req({ thinking: "off" }), "json_schema", { streamThoughts: true }) as Body;
  assert.deepEqual(bGemmaMin.generationConfig.thinkingConfig, { thinkingLevel: "MINIMAL" });
  const bG3Default = buildGeminiBody("gemini-3-flash-preview", req(), "json_schema", { streamThoughts: true }) as Body;
  assert.deepEqual(bG3Default.generationConfig.thinkingConfig, { includeThoughts: true });
  const bCreative = buildGeminiBody("gemini-4-neon", req({ temperature: 0.7 })) as Body;
  assert.equal(bCreative.generationConfig.temperature, 0.7);

  // 4. Generic relay 400 ("Invalid thinkingConfig") strips ONLY includeThoughts first, keeping thinkingLevel: "LOW" intact
  const seenConfigs: Array<Record<string, unknown> | undefined> = [];
  const out = await geminiJsonWith("gemini-4-neon", req({ thinking: "off", maxTokens: 8192 }), {
    apiKey: KEY,
    geminiBaseUrl: "https://relay-generic-tc.example.com",
    fetcher: async (_u, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Body;
      const tc = parsed.generationConfig.thinkingConfig as Record<string, unknown> | undefined;
      seenConfigs.push(tc);
      if (tc?.includeThoughts) {
        return json({ error: { code: 400, message: "Invalid thinkingConfig payload" } }, 400);
      }
      return streamOf([sse([done('{"ok":true}')])]);
    },
  });
  assert.deepEqual(out, { ok: true });
  assert.deepEqual(seenConfigs, [
    { thinkingLevel: "LOW", includeThoughts: true },
    { thinkingLevel: "LOW" },
  ]);
  // Subsequent call hits noIncludeThoughtsModels cache and sends { thinkingLevel: "LOW" } directly
  const cachedConfigs: Array<Record<string, unknown> | undefined> = [];
  await geminiJsonWith("gemini-4-neon", req({ thinking: "off", maxTokens: 8192 }), {
    apiKey: KEY,
    geminiBaseUrl: "https://relay-generic-tc.example.com",
    fetcher: async (_u, init) => {
      cachedConfigs.push((JSON.parse(String(init?.body ?? "{}")) as Body).generationConfig.thinkingConfig as Record<string, unknown> | undefined);
      return streamOf([sse([done('{"ok":true}')])]);
    },
  });
  assert.deepEqual(cachedConfigs, [{ thinkingLevel: "LOW" }]);

  // 5. Custom relay returning 404 on :streamGenerateContent rebuilds :generateContent body with streamThoughts=false
  const fallbackConfigs: Array<{ url: string; tc: unknown }> = [];
  await geminiJsonWith("gemini-4-neon", req({ thinking: "off" }), {
    apiKey: KEY,
    geminiBaseUrl: "https://relay-nostream-g4.example.com",
    fetcher: async (u, init) => {
      const tc = (JSON.parse(String(init?.body ?? "{}")) as Body).generationConfig.thinkingConfig;
      fallbackConfigs.push({ url: String(u), tc });
      if (String(u).includes(":streamGenerateContent")) return new Response("not found", { status: 404 });
      return json(done('{"ok":true}'));
    },
  });
  assert.deepEqual(fallbackConfigs, [
    { url: "https://relay-nostream-g4.example.com/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse", tc: { thinkingLevel: "LOW", includeThoughts: true } },
    { url: "https://relay-nostream-g4.example.com/v1beta/models/gemini-4-neon:generateContent", tc: { thinkingLevel: "LOW" } },
  ]);

  // 6. Catalog ranking (hydrogen #1 free/Flash tier > neon > argon > carbon), pricing & multimodal audio recognition
  assert.deepEqual(
    rankGeminiTextModels([
      "gemini-4-carbon",
      "gemini-4-argon",
      "gemini-4-neon",
      "gemini-4-hydrogen",
      "gemini-3.8-flash",
      "gemini-3.5-transcribe",
      "gemini-3.1-pro-preview-customtools",
    ]),
    ["gemini-4-hydrogen", "gemini-4-neon", "gemini-4-argon", "gemini-4-carbon", "gemini-3.8-flash"],
  );
  assert.equal(Math.round(estimateUsd("gemini", "gemini-4-hydrogen", 1_000_000, 1_000_000) * 100) / 100, 9.0);
  assert.equal(Math.round(estimateUsd("gemini", "gemini-4-carbon", 1_000_000, 1_000_000) * 100) / 100, 12.0);
  assert.equal(Math.round(estimateUsd("gemini", "gemini-4-neon", 1_000_000, 1_000_000) * 100) / 100, 18.0);
  const { isMultimodalAudioModel } = await import("./clients.ts");
  assert.equal(isMultimodalAudioModel("google/gemini-4-neon"), true);
  assert.equal(isMultimodalAudioModel("gemini-4-hydrogen"), true);

  // 7. Audio transcription on gemini-4-neon passes thinkingLevel: "LOW" and retries without it if relay rejects thinkingConfig
  const sttSeen: Array<unknown> = [];
  const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
  const sttCfg = geminiCfg({ geminiBaseUrl: "https://relay-stt-g4.example.com", text: { provider: "gemini", model: "gemini-4-neon" } });
  await transcribeViaMultimodalAudio(blob, undefined, {
    cfg: sttCfg,
    durationSec: 1,
    fetcher: async (_u, init) => {
      const gc = (JSON.parse(String(init?.body ?? "{}")) as Body).generationConfig;
      sttSeen.push(gc.thinkingConfig);
      if (gc.thinkingConfig) return json({ error: { code: 400, message: "thinkingConfig is not supported" } }, 400);
      return json(done('{"text":"tout va bien"}'));
    },
  });
  assert.deepEqual(sttSeen, [{ thinkingLevel: "LOW" }, undefined]);
  clearGeminiCompatCache();
});
