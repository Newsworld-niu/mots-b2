import assert from "node:assert/strict";
import { test } from "node:test";
import { sanitizeBaseUrl } from "./config.ts";
import { AiError, directUrl, errorFrom, errorFromText, fetchWithTimeout, isQuotaExhausted, parseRetryAfterMs, proxyUrl, resolveOpenAiEndpoint, toResponse } from "./proxy.ts";

test("in the app each service is called at its own address; Azure by region", () => {
  assert.equal(directUrl("openai", "/v1/chat/completions"), "https://api.openai.com/v1/chat/completions");
  assert.equal(directUrl("deepseek", "/chat/completions"), "https://api.deepseek.com/chat/completions");
  assert.equal(directUrl("openrouter", "/api/v1/chat/completions"), "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(directUrl("anthropic"), "https://api.anthropic.com");
  assert.equal(directUrl("azure", "/westeurope/cognitiveservices/v1"), "https://westeurope.tts.speech.microsoft.com/cognitiveservices/v1");
  assert.throws(() => directUrl("azure", "/evil.example.com/x"));
  assert.equal(directUrl("azurestt", "/westeurope/speech/recognition/conversation/cognitiveservices/v1?language=fr-FR"), "https://westeurope.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=fr-FR");
  assert.throws(() => directUrl("azurestt", "/evil.example.com/x"));
  assert.throws(() => directUrl("elsewhere", "/x"));
});

test("outside the app requests go to the local forwarder", () => {
  assert.equal(proxyUrl("openai", "/v1/models"), "/ai-proxy/openai/v1/models");
});

test("a native answer becomes a fetch Response: parsed JSON, base64 bytes, error text", async () => {
  const json = toResponse({ status: 200, headers: { "Content-Type": "application/json", "Content-Encoding": "gzip", null: "HTTP/1.1 200 OK" }, data: { choices: [{ message: { content: "é" } }] } });
  assert.equal(json.headers.get("content-encoding"), null);
  assert.deepEqual(await json.json(), { choices: [{ message: { content: "é" } }] });

  const audio = toResponse({ status: 200, headers: { "Content-Type": "audio/mpeg" }, data: Buffer.from([0xff, 0xf3, 0, 1]).toString("base64") });
  assert.deepEqual([...new Uint8Array(await audio.arrayBuffer())], [0xff, 0xf3, 0, 1]);

  const sse = toResponse({ status: 200, headers: { "content-type": "text/event-stream" }, data: Buffer.from("event: ping\ndata: {}\n\n", "utf8").toString("base64") });
  assert.equal(await sse.text(), "event: ping\ndata: {}\n\n");

  const denied = toResponse({ status: 401, headers: { "Content-Type": "text/plain" }, data: "Access denied" });
  assert.equal(denied.ok, false);
  assert.equal(await denied.text(), "Access denied");

  const failed = toResponse({ status: 429, headers: { "Content-Type": "application/json" }, data: { error: { message: "quota" } } });
  assert.equal((await failed.json()).error.message, "quota");
});

test("sanitizeBaseUrl validates HTTPS / localhost origins and resolveOpenAiEndpoint avoids double /v1", () => {
  assert.equal(sanitizeBaseUrl("https://relay.example.com/"), "https://relay.example.com");
  assert.equal(sanitizeBaseUrl("https://api.groq.com/openai/v1/"), "https://api.groq.com/openai/v1");
  assert.equal(sanitizeBaseUrl("http://localhost:11434/v1/"), "http://localhost:11434/v1");
  assert.equal(sanitizeBaseUrl("http://evil.example.com/v1"), "");
  assert.equal(sanitizeBaseUrl("javascript:alert(1)"), "");

  assert.equal(resolveOpenAiEndpoint("", "/chat/completions"), "/ai-proxy/openai/v1/chat/completions");
  assert.equal(resolveOpenAiEndpoint("https://relay.example.com", "/chat/completions"), "https://relay.example.com/v1/chat/completions");
  assert.equal(resolveOpenAiEndpoint("https://relay.example.com/v1", "/models"), "https://relay.example.com/v1/models");
  assert.equal(resolveOpenAiEndpoint("https://api.groq.com/openai/v1", "/audio/transcriptions"), "https://api.groq.com/openai/v1/audio/transcriptions");
  assert.equal(resolveOpenAiEndpoint("https://dashscope.aliyuncs.com/compatible-mode/v1", "/chat/completions"), "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
});

test("fetchWithTimeout rejects with clear AiError timeout message", async () => {
  const hanging: typeof fetch = (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")), { once: true });
    });
  await assert.rejects(
    () => fetchWithTimeout("https://example.com", undefined, 25, "OpenAI", hanging),
    (err: unknown) => err instanceof AiError && err.message.includes("OpenAI 请求超时"),
  );
});

test("Retry-After is read from headers (seconds, ms, a date) and from error bodies (Gemini retryDelay, OpenAI 'try again in')", () => {
  const h = (o: Record<string, string>) => new Headers(o);
  assert.equal(parseRetryAfterMs(h({ "retry-after": "7" })), 7000);
  assert.equal(parseRetryAfterMs(h({ "retry-after-ms": "450" })), 450);
  const now = Date.parse("2026-12-06T10:00:00Z");
  assert.equal(parseRetryAfterMs(h({ "retry-after": "Sun, 06 Dec 2026 10:00:30 GMT" }), "", now), 30_000);
  assert.equal(parseRetryAfterMs(null, '{"error":{"details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"13s"}]}}'), 13_000);
  assert.equal(parseRetryAfterMs(null, "Rate limit reached. Please try again in 1m30s."), 90_000);
  assert.equal(parseRetryAfterMs(null, "Please try again in 450ms."), 450);
  assert.equal(parseRetryAfterMs(null, "nothing here"), undefined);
});

test("an error response carries its status, wait and an exhausted quota", async () => {
  const e = errorFromText(429, JSON.stringify({ error: { message: "Rate limit reached. Please try again in 2s.", code: "rate_limit_exceeded" } }), "OpenAI");
  assert.ok(e instanceof AiError);
  assert.equal(e.status, 429);
  assert.equal(e.retryAfterMs, 2000);
  assert.equal(e.quotaExhausted, undefined);
  const q = errorFromText(429, JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }), "OpenAI");
  assert.equal(q.quotaExhausted, true);
  assert.equal(isQuotaExhausted(402, undefined, ""), true);
  const r = await errorFrom(new Response("busy", { status: 429, headers: { "Retry-After": "3" } }), "DeepSeek");
  assert.equal(r.retryAfterMs, 3000);
  assert.equal(r.message, "DeepSeek 返回 429（请求太频繁或额度用完）：busy");
});

test("Gemini's per-minute 429 ('exceeded your current quota' with a PerMinute quota and a retryDelay) is a rate limit, not a used-up quota", () => {
  const rpm = JSON.stringify({
    error: {
      code: 429,
      message:
        "You exceeded your current quota, please check your plan and billing details. For more information on this error, head to: https://ai.google.dev/gemini-api/docs/rate-limits.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 10, model: gemini-2.0-flash",
      status: "RESOURCE_EXHAUSTED",
      details: [
        { "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaMetric: "generativelanguage.googleapis.com/generate_content_free_tier_requests", quotaId: "GenerateRequestsPerMinutePerProjectPerModel-FreeTier", quotaValue: "10" }] },
        { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "13s" },
      ],
    },
  });
  assert.equal(isQuotaExhausted(429, "RESOURCE_EXHAUSTED", rpm), false);
  const e = errorFromText(429, rpm, "Gemini");
  assert.equal(e.quotaExhausted, undefined);
  assert.equal(e.retryAfterMs, 13_000);
  // the daily quota, a zero quota and OpenAI's insufficient_quota are used up
  const rpd = rpm.replace("GenerateRequestsPerMinutePerProjectPerModel-FreeTier", "GenerateRequestsPerDayPerProjectPerModel-FreeTier");
  assert.equal(isQuotaExhausted(429, "RESOURCE_EXHAUSTED", rpd), true);
  const zero = rpm.replace("limit: 10", "limit: 0").replace('"quotaValue":"10"', '"quotaValue":"0"');
  assert.equal(isQuotaExhausted(429, "RESOURCE_EXHAUSTED", zero), true);
  assert.equal(isQuotaExhausted(429, "insufficient_quota", "You exceeded your current quota, please check your plan and billing details."), true);
  // the same words with nothing saying it is a short window: used up
  assert.equal(isQuotaExhausted(429, undefined, "You exceeded your current quota, please check your plan and billing details."), true);
  assert.equal(isQuotaExhausted(429, undefined, "Rate limit reached for requests per minute"), false);
});

test("a 400 saying the balance or credits are used up counts as quota exhausted (Anthropic); other 400s do not", () => {
  const anthropic = JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } });
  assert.equal(isQuotaExhausted(400, "invalid_request_error", anthropic), true);
  assert.equal(isQuotaExhausted(400, undefined, "insufficient balance"), true);
  assert.equal(isQuotaExhausted(400, undefined, "Insufficient credits on this account"), true);
  assert.equal(isQuotaExhausted(400, "insufficient_quota", ""), true);
  assert.equal(isQuotaExhausted(400, undefined, "billing_hard_limit_reached"), true);
  assert.equal(isQuotaExhausted(400, undefined, "账户余额不足"), true);
  assert.equal(isQuotaExhausted(400, "invalid_request_error", "max_tokens: field required"), false);
  assert.equal(isQuotaExhausted(400, undefined, "PerDay limit in the schema description"), false, "a 400 needs a balance marker, not any quota word");
  const err = errorFromText(400, anthropic, "Anthropic");
  assert.equal(err.status, 400);
  assert.equal(err.quotaExhausted, true);
});
