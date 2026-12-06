/**
 * Google Gemini, native REST protocol (generativelanguage.googleapis.com `v1beta`, or a custom relay / reverse
 * proxy / Cloudflare AI Gateway base URL). Loaded on demand by clients.ts, so none of it is in the first-screen bundle.
 *  - structured JSON: `responseJsonSchema`, falling back step by step to `responseSchema` (OpenAPI subset), a JSON
 *    MIME type with the schema in the instructions, and plain text, only when the service says the schema fields
 *    are not understood
 *  - `streamGenerateContent?alt=sse` (default) or `generateContent`; single object or chunk-array JSON answers too
 *  - thinking parts are never shown; usage is counted once from the last chunk that carries it
 *  - model list and native image generation
 *  - retired-model self-healing: newly created Google projects get HTTP 404 ("no longer available to new users") on
 *    `gemini-2.5-*` even while `models.list` still names them; with `allowModelFallback` the request moves to the
 *    model the error suggests, or the best text model of the key's catalog, and reports it through `onModelHealed`
 *  - output budgets: up to 64k output tokens on 2.5 / 3.x with a bounded thinking budget, a relay that refuses
 *    `thinkingConfig` or a large `maxOutputTokens` is negotiated down before any schema downgrade, and a JSON answer
 *    cut off at `MAX_TOKENS` is continued (raw suffix turns, stitched back into one object) a few times
 * The key travels in the `x-goog-api-key` header only, never in the URL.
 */
import type { Attachment, JsonRequest } from "./clients";
import { GEMINI_PRESET_MODELS, assertEndpointTrustedForLocalKey, sanitizeBaseUrl } from "./config";
import {
  AiError,
  aiFetch,
  createRequestDeadline,
  createSseParser,
  isQuotaExhausted,
  normalizeGeminiModel,
  parseJsonAnswer,
  parseRetryAfterMs,
  redactSecrets,
  resolveGeminiEndpoint,
  wrapStreamReadError,
} from "./proxy";
import { recordAiUsage } from "./usage";

export { normalizeGeminiModel };

const NAME = "Google Gemini";
const JSON_TIMEOUT_MS = 120_000;
/** Max silence between streamed SSE chunks once headers arrive (active streams never hit a 120s wall-clock cutoff). */
const STREAM_IDLE_TIMEOUT_MS = 60_000;
/** Upper wall-clock safety bound across an initial JSON call and its MAX_TOKENS continuation turns. */
const JSON_OVERALL_TIMEOUT_MS = 600_000;
const DEFAULT_MAX_CONTINUATIONS = 3;
/** `maxOutputTokens` steps tried when a relay says the requested value is out of range. */
const MAX_OUTPUT_STEPS = [65536, 32768, 16384, 8192];
const TRUNCATED = "Google Gemini 的输出太长被截断了，试试少放一些内容";
const IMAGE_TIMEOUT_MS = 90_000;
const LIST_TIMEOUT_MS = 30_000;

export type GeminiCompatMode = "json_schema" | "openapi_schema" | "json_mime" | "text";
const CHAIN: GeminiCompatMode[] = ["json_schema", "openapi_schema", "json_mime", "text"];

/** Downgraded modes that worked: per base|model (the field itself is unknown) or per base|model|schema (one schema too complex). */
const compatCache = new Map<string, GeminiCompatMode>();
/** Custom bases whose `:streamGenerateContent` is not forwarded (404 / 405 / 501): they get `:generateContent`. */
const noStreamBases = new Set<string>();

/** Retired models already healed in this visit: `base|model` → the model that answered instead. */
const healedModels = new Map<string, string>();

/** `base|model` pairs whose service rejected `thinkingConfig`: it is never sent to them again in this visit. */
const noThinkingModels = new Set<string>();
/** `base|model` pairs whose relay rejected `includeThoughts` while accepting `thinkingConfig`. */
const noIncludeThoughtsModels = new Set<string>();
/** `base|model` → the largest `maxOutputTokens` the service accepted after rejecting a bigger one. */
const maxOutputTokensCaps = new Map<string, number>();

/** Clear the in-memory compatibility, streaming, thinking / output-budget and model-healing caches (used in tests). */
export function clearGeminiCompatCache(): void {
  compatCache.clear();
  noStreamBases.clear();
  healedModels.clear();
  noThinkingModels.clear();
  noIncludeThoughtsModels.clear();
  maxOutputTokensCaps.clear();
}

/** The mode a request would start with (what 测试连接 reports). */
export function geminiCompatModeFor(baseUrl: string | undefined, model: string, schemaName?: string): GeminiCompatMode {
  const k = `${baseKey(baseUrl)}|${normalizeGeminiModel(model)}`;
  return (schemaName ? compatCache.get(`${k}|${schemaName}`) : undefined) ?? compatCache.get(k) ?? "json_schema";
}

const baseKey = (baseUrl?: string) => sanitizeBaseUrl(baseUrl ?? "") || "official";

export function geminiHeaders(apiKey: string): Record<string, string> {
  return { "Content-Type": "application/json", "x-goog-api-key": apiKey };
}

const isGemini3Plus = (cleanModel: string) => /^gemini-(?:[3-9]|[1-9]\d+)(?:[.-]|$)/i.test(cleanModel);
const isGemini4Plus = (cleanModel: string) => /^gemini-(?:[4-9]|[1-9]\d+)(?:[.-]|$)/i.test(cleanModel);
const isGemma4Plus = (cleanModel: string) => /^gemma-(?:[4-9]|[1-9]\d+)(?:[.-]|$)/i.test(cleanModel);

/**
 * Output budget. Gemini 2.5 / 3.x / 4.x think by default and `maxOutputTokens` covers the thoughts as well as the answer,
 * so every request gets headroom on top of its visible target (a 64-token probe stays light), up to the model's output
 * ceiling (32k on `gemini-4-argon` / `gemini-4-carbon`, 64k on other 2.5 / 3.x / 4.x); 1.5 / 2.0 stay within 8192;
 * unknown relay aliases within 32768.
 */
export function geminiMaxOutputTokens(model: string, maxTokens?: number): number {
  const clean = normalizeGeminiModel(model);
  if (/^gemini-(?:2\.0|1\.5)/i.test(clean)) return Math.min(Math.max(maxTokens ?? 8192, 1024), 8192);
  if (isGemini3Plus(clean) || /^gemini-2\.5/i.test(clean)) {
    const pro25 = /^gemini-2\.5-pro/i.test(clean);
    const ceiling = /^gemini-4-(?:argon|carbon)\b/i.test(clean) ? 32768 : 65536;
    if (maxTokens !== undefined) {
      const headroom = maxTokens <= 512 ? 4096 : pro25 ? 8192 : 4096;
      return Math.min(Math.max(maxTokens + headroom, 4096), ceiling);
    }
    return Math.min(20480 + (pro25 ? 8192 : 4096), ceiling);
  }
  return Math.min(Math.max((maxTokens ?? 16384) + 4096, 4096), 32768);
}

/**
 * The `thinkingConfig` of a request, or undefined to keep the model's default. Thinking shares `maxOutputTokens`
 * with the answer, so it is bounded: Flash 4096 (512 for a probe, 1024 when asked low, 0 when off), Pro 8192 (1024
 * low / probe: Pro cannot turn it off), Flash-Lite only off on request (it does not think by default), Gemini 3
 * `thinkingLevel: LOW` when asked low / off or for a probe, Gemini 4+ `LOW` when light or `MEDIUM` otherwise (since
 * unbounded default thinking on `gemini-4-neon` can stall >120s before first byte), and Gemma 4+ `MINIMAL` when light
 * (hosted Gemma 4 accepts binary `MINIMAL` / `HIGH` levels).
 */
export function geminiThinkingConfig(model: string, req?: Pick<JsonRequest, "maxTokens" | "thinking">): Record<string, unknown> | undefined {
  const clean = normalizeGeminiModel(model);
  if (NOT_TEXT.test(clean)) return undefined;
  const probe = req?.maxTokens !== undefined && req.maxTokens <= 256;
  const light = req?.thinking === "off" || req?.thinking === "low" || probe;
  if (/^gemini-2\.5-flash-lite/i.test(clean)) return req?.thinking === "off" ? { thinkingBudget: 0 } : undefined;
  if (/^gemini-2\.5-flash/i.test(clean)) {
    const thinkingBudget = req?.thinking === "off" ? 0 : req?.thinking === "low" ? 1024 : probe ? 512 : 4096;
    return { thinkingBudget };
  }
  if (/^gemini-2\.5-pro/i.test(clean)) return { thinkingBudget: light ? 1024 : 8192 };
  if (isGemini4Plus(clean)) return { thinkingLevel: light ? "LOW" : "MEDIUM" };
  if (isGemma4Plus(clean)) return light ? { thinkingLevel: "MINIMAL" } : undefined;
  if (isGemini3Plus(clean)) return light ? { thinkingLevel: "LOW" } : undefined;
  return undefined;
}

/** What `buildGeminiBody` must leave out, lower, or stream-annotate for a service. */
export interface GeminiBodyOptions {
  omitThinkingConfig?: boolean;
  maxOutputTokensCap?: number;
  /**
   * When streaming SSE (`:streamGenerateContent`), ask Gemini to emit `thought: true` chunks during reasoning so HTTP
   * headers flush within a few seconds and SSE chunks reset the idle deadline continuously (`collector` skips them).
   */
  streamThoughts?: boolean;
}

const capped = (n: number, cap?: number) => (cap && cap > 0 ? Math.min(n, cap) : n);

/** Keep any positive `thinkingBudget` strictly below `maxOutputTokens` so thoughts never starve JSON or trigger 400 on capped relays. */
function clampThinkingToOutput(cleanModel: string, tc: Record<string, unknown> | undefined, maxOutputTokens: number): Record<string, unknown> | undefined {
  if (!tc || typeof tc.thinkingBudget !== "number" || tc.thinkingBudget <= 0) return tc;
  const minBudget = /^gemini-2\.5-pro/i.test(cleanModel) ? 128 : 0;
  const maxAllowed = Math.max(minBudget, Math.floor(maxOutputTokens / 2));
  if (tc.thinkingBudget <= maxAllowed) return tc;
  return maxOutputTokens > minBudget ? { ...tc, thinkingBudget: maxAllowed } : undefined;
}

/**
 * The OpenAPI-subset schema of `responseSchema`: no `additionalProperties` / `$schema`, and number enums (which it
 * does not accept: its enums are strings) turned into a description of the allowed values. String enums, including
 * an empty-string value, nested properties, required and items are kept.
 */
export function toGeminiOpenApiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(toGeminiOpenApiSchema);
  if (!schema || typeof schema !== "object") return schema;
  const o = schema as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) {
    if (k === "additionalProperties" || k === "$schema") continue;
    if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      out.properties = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([pk, pv]) => [pk, toGeminiOpenApiSchema(pv)]));
    } else if (k === "enum") {
      out.enum = Array.isArray(v) ? [...v] : v;
    } else out[k] = v && typeof v === "object" ? toGeminiOpenApiSchema(v) : v;
  }
  if ((o.type === "number" || o.type === "integer") && Array.isArray(o.enum)) {
    delete out.enum;
    const note = `Allowed values: ${o.enum.join(", ")}`;
    out.description = typeof o.description === "string" && o.description.trim() ? `${o.description} (${note})` : note;
  }
  return out;
}

type GeminiPart = { text: string } | { inlineData: { mimeType: string; data: string } };
interface GeminiContent {
  role: "user" | "model";
  parts: GeminiPart[];
}

const inlinePart = (a: Attachment): GeminiPart => ({ inlineData: { mimeType: a.mime, data: a.data } });

/** The conversation: `messages` (history) then `text` + `attachments` as the last user turn; same-role neighbours merged; files at the head of that final user turn. */
function buildContents(req: JsonRequest): GeminiContent[] {
  const turns: GeminiContent[] = [];
  const pushText = (role: "user" | "model", text: string) => {
    if (!text) return;
    const last = turns[turns.length - 1];
    if (last?.role === role) last.parts.push({ text });
    else turns.push({ role, parts: [{ text }] });
  };
  for (const m of req.messages ?? []) pushText(m.role === "user" ? "user" : "model", m.text);
  pushText("user", req.text);
  const files = (req.attachments ?? []).map(inlinePart);
  if (files.length) {
    if (turns[turns.length - 1]?.role === "user") turns[turns.length - 1].parts.unshift(...files);
    else turns.push({ role: "user", parts: files });
  } else if (!turns.length) {
    turns.push({ role: "user", parts: [{ text: "" }] });
  }
  return turns;
}

function withStreamThoughts(
  cleanModel: string,
  tc: Record<string, unknown> | undefined,
  streamThoughts?: boolean,
): Record<string, unknown> | undefined {
  if (!streamThoughts) return tc;
  if (tc) {
    if (typeof tc.thinkingBudget === "number" && tc.thinkingBudget <= 0) return tc;
    if (tc.thinkingLevel === "MINIMAL") return tc;
    return { ...tc, includeThoughts: true };
  }
  if ((isGemini3Plus(cleanModel) || isGemma4Plus(cleanModel)) && !NOT_TEXT.test(cleanModel)) {
    return { includeThoughts: true };
  }
  return undefined;
}

/**
 * Gemini 3+ / Gemma 4+ thinking models are tuned for their default temperature (1.0), and thinking variants omit
 * sampling overrides: an explicit `temperature: 0` from deterministic grading/STT tasks is omitted on them.
 */
function geminiTemperature(cleanModel: string, requested?: number): number | undefined {
  if (/[-/:]thinking\b/i.test(cleanModel)) return undefined;
  if (isGemini3Plus(cleanModel) || isGemma4Plus(cleanModel)) return requested !== undefined && requested > 0 ? requested : undefined;
  return requested ?? 0;
}

/**
 * The request body for one compatibility mode. The system prompt goes into `systemInstruction` (never a "system"
 * turn); in `json_mime` / `text` modes it also carries the schema. `responseJsonSchema` and `responseSchema` are
 * never sent together.
 */
export function buildGeminiBody(model: string, req: JsonRequest, mode: GeminiCompatMode = "json_schema", opts?: GeminiBodyOptions): Record<string, unknown> {
  const clean = normalizeGeminiModel(model);
  const inline = mode === "json_mime" || mode === "text";
  const systemText = inline ? [req.system, `Answer with one JSON object only, following this JSON schema exactly:\n${JSON.stringify(req.schema)}`].filter((x) => x?.trim()).join("\n\n") : req.system;
  const temp = geminiTemperature(clean, req.temperature);
  const maxOutputTokens = capped(geminiMaxOutputTokens(clean, req.maxTokens), opts?.maxOutputTokensCap);
  const baseThinking = opts?.omitThinkingConfig ? undefined : clampThinkingToOutput(clean, geminiThinkingConfig(clean, req), maxOutputTokens);
  const thinkingConfig = opts?.omitThinkingConfig ? undefined : withStreamThoughts(clean, baseThinking, opts?.streamThoughts);
  const generationConfig: Record<string, unknown> = {
    ...(mode === "text" ? {} : { responseMimeType: "application/json" }),
    ...(mode === "json_schema" ? { responseJsonSchema: req.schema } : mode === "openapi_schema" ? { responseSchema: toGeminiOpenApiSchema(req.schema) } : {}),
    maxOutputTokens,
    ...(temp !== undefined ? { temperature: temp } : {}),
    ...(thinkingConfig ? { thinkingConfig } : {}),
  };
  return {
    ...(systemText?.trim() ? { systemInstruction: { parts: [{ text: systemText }] } } : {}),
    contents: buildContents(req),
    generationConfig,
  };
}

const CONTINUE_RULES = [
  "Your previous answer was cut off by the output limit. The assistant turn above is the exact prefix already written.",
  "Continue from the exact next character after that prefix so that prefix + continuation forms ONE valid JSON object matching the schema.",
  "Output ONLY the raw remaining JSON suffix: never repeat any text of the prefix, never restart from `{`, never wrap it in code fences, no commentary.",
].join("\n");
const CONTINUE_PROMPT = "Continue the JSON output from the exact character where it stopped. Output only the remaining raw JSON suffix, with no repetition and no markdown fences.";

/**
 * The request for one continuation turn after a `MAX_TOKENS` cut: the original conversation (attachments included),
 * the prefix written so far as the model's turn, and a request for the raw suffix. No JSON MIME type or schema (a
 * suffix is not a JSON value on its own), low thinking, a generous output budget.
 */
export function buildGeminiContinuationBody(model: string, req: JsonRequest, prefix: string, opts?: GeminiBodyOptions): Record<string, unknown> {
  const clean = normalizeGeminiModel(model);
  const systemText = [req.system, `The answer is ONE JSON object following this JSON schema exactly:\n${JSON.stringify(req.schema)}`, CONTINUE_RULES]
    .filter((x) => x?.trim())
    .join("\n\n");
  const temp = geminiTemperature(clean, 0);
  const maxOutputTokens = capped(geminiMaxOutputTokens(clean, Math.max(req.maxTokens ?? 24576, 24576)), opts?.maxOutputTokensCap);
  const baseThinking = opts?.omitThinkingConfig ? undefined : clampThinkingToOutput(clean, geminiThinkingConfig(clean, { thinking: "low" }), maxOutputTokens);
  const thinkingConfig = opts?.omitThinkingConfig ? undefined : withStreamThoughts(clean, baseThinking, opts?.streamThoughts);
  return {
    systemInstruction: { parts: [{ text: systemText }] },
    contents: [...buildContents(req), { role: "model", parts: [{ text: prefix }] }, { role: "user", parts: [{ text: CONTINUE_PROMPT }] }],
    generationConfig: {
      maxOutputTokens,
      ...(temp !== undefined ? { temperature: temp } : {}),
      ...(thinkingConfig ? { thinkingConfig } : {}),
    },
  };
}

/* ---------- continuation helpers ---------- */

/** `text` parsed when it is (after optional ``` fences) exactly one JSON object, otherwise undefined. */
export function strictParseJsonObject(text: string): unknown | undefined {
  const t = text
    .trim()
    .replace(/^```(?:json)?[ \t]*\r?\n?/i, "")
    .replace(/\r?\n?```$/, "")
    .trim();
  if (!t.startsWith("{") || !t.endsWith("}")) return undefined;
  try {
    const v: unknown = JSON.parse(t);
    return v && typeof v === "object" && !Array.isArray(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A cut-off JSON prefix without the escape sequence split at its very end (`\`, or `\u` with 0-3 hex digits) when
 * the cut falls inside a string, so the continuation starts at a clean character boundary. Anything else is kept.
 */
export function trimIncompleteJsonEscape(text: string): string {
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!inString) {
      if (c === '"') inString = true;
      continue;
    }
    if (c === '"') {
      inString = false;
      continue;
    }
    if (c !== "\\") continue;
    if (i + 1 >= text.length) return text.slice(0, i);
    if (text[i + 1] === "u") {
      const rest = text.slice(i + 2);
      if (rest.length < 4) return /^[0-9a-fA-F]*$/.test(rest) ? text.slice(0, i) : text;
      i += 5;
    } else i++;
  }
  return text;
}

/**
 * Join a continuation chunk onto the prefix. Outer ``` fences are dropped only when the chunk opens with one; the
 * chunk is otherwise kept as it is (a leading space, quote or comma may be the next JSON character). On the final
 * turn the plain join wins when it parses, then the shortest boundary overlap that makes it parse; on an
 * intermediate turn only a long (24+ character) repeated overlap is removed. `progressed` is false when nothing new
 * was added.
 */
export function stitchJsonContinuation(prefix: string, rawChunk: string, isFinal: boolean): { text: string; delta: string; progressed: boolean } {
  const chunk = rawChunk.trimStart().startsWith("```") ? rawChunk.replace(/^\s*```(?:json)?\r?\n?/i, "").replace(/\r?\n?```\s*$/, "") : rawChunk;
  if (!chunk) return { text: prefix, delta: "", progressed: false };
  const most = Math.min(prefix.length, chunk.length, 512);
  if (isFinal) {
    if (strictParseJsonObject(prefix + chunk) !== undefined) return { text: prefix + chunk, delta: chunk, progressed: true };
    for (let k = 1; k <= most; k++) {
      if (prefix.endsWith(chunk.slice(0, k)) && strictParseJsonObject(prefix + chunk.slice(k)) !== undefined) {
        return { text: prefix + chunk.slice(k), delta: chunk.slice(k), progressed: chunk.length > k };
      }
    }
    return { text: prefix + chunk, delta: chunk, progressed: true };
  }
  let k = 0;
  for (let n = most; n >= 24; n--) {
    if (prefix.endsWith(chunk.slice(0, n))) {
      k = n;
      break;
    }
  }
  const delta = chunk.slice(k);
  return { text: prefix + delta, delta, progressed: delta.length > 0 };
}

/* ---------- errors ---------- */

export interface GeminiErrorInfo {
  message: string;
  status: string;
  reasons: string[];
  raw: string;
  /** How long Gemini asked to wait (Retry-After header or `details[].retryDelay`), in ms. */
  retryAfterMs?: number;
}

function errorInfo(err: unknown, raw = ""): GeminiErrorInfo {
  const e = (Array.isArray(err) ? err[0] : err) as { error?: unknown } | undefined;
  const inner = (e && typeof e === "object" && "error" in e ? e.error : e) as { message?: unknown; status?: unknown; details?: unknown } | string | undefined;
  if (typeof inner === "string") return { message: inner, status: "", reasons: [], raw };
  const details = Array.isArray(inner?.details) ? (inner.details as Array<{ reason?: unknown }>) : [];
  return {
    message: typeof inner?.message === "string" ? inner.message : raw,
    status: typeof inner?.status === "string" ? inner.status : "",
    reasons: details.map((d) => (typeof d?.reason === "string" ? d.reason : "")).filter(Boolean),
    raw,
  };
}

async function readErrorInfo(r: Response, read: <T>(p: Promise<T>) => Promise<T> = (p) => p): Promise<GeminiErrorInfo> {
  let raw = "";
  try {
    raw = await read(r.text());
  } catch (e) {
    if (e instanceof AiError || (e as Error)?.name === "AbortError") throw e;
  }
  const retryAfterMs = parseRetryAfterMs(r.headers, raw);
  const wait = retryAfterMs !== undefined ? { retryAfterMs } : {};
  try {
    return { ...errorInfo(JSON.parse(raw), raw), ...wait };
  } catch {
    return { message: raw, status: "", reasons: [], raw, ...wait };
  }
}

const isKeyInvalid = (i: GeminiErrorInfo) => i.reasons.includes("API_KEY_INVALID") || /api[_\s-]?key\s+not\s+valid|invalid\s+api[_\s-]?key/i.test(`${i.message} ${i.raw}`);
const isRegion = (i: GeminiErrorInfo) =>
  /location is not supported|not available in your (?:country|region)|country, region, or territory is not supported/i.test(`${i.message} ${i.raw}`);
const isAttachmentIssue = (i: GeminiErrorInfo) => {
  // Strip schema / output-token field names first so "maxOutputTokens is too large" is not misclassified as an attachment error
  const stripped = `${i.message} ${i.raw}`.replace(/response_?mime_?type|max_?output_?tokens/gi, "");
  return /inline_data|inlineData|mime[\s_-]?type|file size|payload size|too large/i.test(stripped);
};
const isIncludeThoughtsIssue = (i: GeminiErrorInfo) =>
  !isKeyInvalid(i) && !isAttachmentIssue(i) && /include[_\s]?thoughts|thought\s+summar/i.test(`${i.message} ${i.raw}`);
/** The service does not accept the `thinkingConfig` sent (an older relay, a model without thinking controls, or an unsupported budget). */
const isThinkingConfigIssue = (i: GeminiErrorInfo) =>
  !isKeyInvalid(i) &&
  !isAttachmentIssue(i) &&
  /thinkingConfig|thinking_config|thinkingBudget|thinking_budget|thinkingLevel|thinking_level|include[_\s]?thoughts|thought\s+summar|thinking\s+(?:mode|level|is\s+not\s+supported)|budget\s+\d+\s+is\s+invalid/i.test(`${i.message} ${i.raw}`);
/** The requested `maxOutputTokens` is above what the service / model allows. */
const isMaxTokensIssue = (i: GeminiErrorInfo) => {
  const t = `${i.message} ${i.raw}`;
  return /maxOutputTokens|max_output_tokens/i.test(t) && /exceed|maximum|limit|range|less than|<=|must be|at most|invalid|too large|too big/i.test(t);
};
const isSchemaIssue = (i: GeminiErrorInfo) =>
  /responseJsonSchema|response_json_schema|responseSchema|response_schema|generation_config|generationConfig|Unknown name|Invalid JSON payload|schema|response_mime_type|responseMimeType/i.test(`${i.message} ${i.raw}`);
const detailOf = (i: GeminiErrorInfo, secret?: string) => redactSecrets(String(i.message || i.raw || "").replace(/\s+/g, " ").trim(), secret).slice(0, 200);
const safeTag = (v: unknown, secret?: string) => redactSecrets(String(v ?? "").replace(/\s+/g, " ").trim(), secret).slice(0, 80);

const MODEL_GONE = /no longer available|not found|is not supported for generateContent|retired|deprecated|shut ?down|discontinued/i;

/**
 * True when a 404 says the model itself is unavailable to this key / project (retired for new users, not found for
 * this API version, not usable with generateContent). A relay whose own address is wrong answers an HTML page or a
 * bare "404 page not found" that never names a model: that is an address problem, not a model problem.
 */
export function isGeminiModelUnavailable(status: number, info: GeminiErrorInfo): boolean {
  if (status !== 404) return false;
  const text = `${info.message} ${info.raw}`;
  if (/<!doctype|<html|<body|<head/i.test(text)) return false;
  if (!/\bmodels?\b|gemini-/i.test(text)) return false;
  return MODEL_GONE.test(text);
}

/** The model a Google error message tells the caller to use instead ("…please use models/gemini-…"), if any. */
export function extractSuggestedGeminiModel(info: GeminiErrorInfo, failing?: string): string | null {
  const text = `${info.message} ${info.raw}`;
  const failed = failing ? normalizeGeminiModel(failing) : "";
  const found: string[] = [];
  const use = /\b(?:use|try|switch to|migrate to|upgrade to)\s+(?:the\s+)?(?:model\s+)?[`'"]?(?:models\/)?(gemini-[\w.-]+)/gi;
  for (const m of text.matchAll(use)) found.push(m[1]);
  for (const m of text.matchAll(/models\/(gemini-[\w.-]+)/gi)) found.push(m[1]);
  for (const raw of found) {
    const id = normalizeGeminiModel(raw.replace(/[.-]+$/, ""));
    if (id && id !== failed && /^gemini-/i.test(id)) return id;
  }
  return null;
}

/** Models that cannot answer a JSON text request: pictures, speech, embeddings, video, music, live audio, agents. */
const NOT_TEXT = /image|imagen|tts|transcribe|embed|aqa|veo|lyria|live|native-audio|robotics|learnlm|computer-use/i;
const NOT_CATALOG_DEFAULT = /customtools/i;

/**
 * The text models of a catalog, best first: newest generation first (4, then 3 / 3.1 together, then 2.5, then 2.0); inside
 * one generation general Flash (or 4-hydrogen, the fast free-tier Gemini 4 model), then Pro / frontier (4-neon > 4-argon > 4-carbon),
 * then Flash-Lite; then the newer version; a stable release before a `-preview` / `-exp` of the same version; the
 * shorter (undated) name first. Image / speech / embedding / customtools models are never offered by default.
 */
export function rankGeminiTextModels(models: readonly string[], exclude?: ReadonlySet<string>): string[] {
  const skip = new Set([...(exclude ?? [])].map((m) => normalizeGeminiModel(m)));
  const ids = [...new Set(models.map((m) => (m ? normalizeGeminiModel(m) : "")))].filter(
    (m) => /^gemini-/i.test(m) && !NOT_TEXT.test(m) && !NOT_CATALOG_DEFAULT.test(m) && !skip.has(m),
  );
  const score = (m: string) => {
    const v = /^gemini-(\d+)(?:\.(\d+))?/i.exec(m);
    const version = v ? Number(v[1]) + Number(`0.${v[2] ?? 0}`) : 0;
    // one generation per half version: 3 and 3.1 together, 2.5 apart from 2.0
    const major = Math.floor(version * 2) / 2;
    const lite = /flash-lite|-lite\b/i.test(m);
    const tier = (/flash|-hydrogen\b/i.test(m) && !lite) ? 3 : /pro|-neon\b|-argon\b|-carbon\b/i.test(m) ? 2 : lite ? 1 : 0;
    const g4Sub = /-neon\b/i.test(m) ? 3 : /-argon\b/i.test(m) ? 2 : /-carbon\b/i.test(m) ? 1 : 0;
    const stable = /preview|exp|experimental/i.test(m) ? 0 : 1;
    return [major, tier, g4Sub, version, stable];
  };
  return ids.sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i++) if (sa[i] !== sb[i]) return sb[i] - sa[i];
    return a.length - b.length || a.localeCompare(b);
  });
}

/** HTTP status and error body of a thrown Gemini AiError (for the retired-model fallback). */
const httpFailure = new WeakMap<object, { status: number; info: GeminiErrorInfo }>();

function geminiError(status: number, info: GeminiErrorInfo, model: string, secret?: string): AiError {
  const base = geminiErrorOf(status, info, model, secret);
  // the same message, with what a retry needs to know (status, the wait asked for, an exhausted quota)
  const err = new AiError(base.message, {
    ...(status ? { status } : {}),
    ...(info.retryAfterMs !== undefined ? { retryAfterMs: info.retryAfterMs } : {}),
    ...(info.status ? { code: info.status } : {}),
    ...(isQuotaExhausted(status, info.status, `${info.message} ${info.raw}`) ? { quotaExhausted: true } : {}),
  });
  httpFailure.set(err, { status, info });
  return err;
}

function geminiErrorOf(status: number, info: GeminiErrorInfo, model: string, secret?: string): AiError {
  if (isKeyInvalid(info)) return new AiError(`Google Gemini 返回 ${status || 400}（API Key 无效，请检查 Key 是否正确）`);
  const detail = detailOf(info, secret);
  if ((status === 403 || status === 400) && isRegion(info))
    return new AiError(`Google Gemini 返回 ${status}（当前网络地区不支持官方直连，请配置自定义反代 Base URL 或切换网络）`);
  if (status === 401) return new AiError("Google Gemini 返回 401（Key 不对或未授权）");
  if (status === 403) {
    return new AiError(`Google Gemini 返回 403（没有权限或 Key 受限）${detail ? `：${detail}` : ""}`);
  }
  if (status === 404 && isGeminiModelUnavailable(404, info) && /no longer available to new users|not available to new (?:users|projects)/i.test(`${info.message} ${info.raw}`))
    return new AiError(
      `Google Gemini 返回 404（模型 ${normalizeGeminiModel(model)} 对当前项目不可用，新创建的项目请改用 gemini-3-flash-preview 等新一代模型，或在 AI 设置中点「测试连接」自动匹配）`,
    );
  if (status === 404) return new AiError(`Google Gemini 返回 404（模型名或接口地址不对：${normalizeGeminiModel(model)}）`);
  if (status === 429) return new AiError("Google Gemini 返回 429（请求太频繁或免费/付费额度用完，请稍后再试）");
  if ([500, 502, 503, 504].includes(status)) return new AiError(`Google Gemini 服务暂时不可用（HTTP ${status}），请稍后重试`);
  return new AiError(`Google Gemini 返回 ${status || "错误"}${detail ? `：${detail}` : ""}`);
}

/** A readable, key-free AiError for a failed Gemini HTTP response. */
export async function mapGeminiHttpError(r: Response, model: string, secret?: string): Promise<AiError> {
  return geminiError(r.status, await readErrorInfo(r), model, secret);
}

/* ---------- answers ---------- */

interface WireChunk {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string; thought?: boolean; inlineData?: { mimeType?: string; data?: string } }> };
    finishReason?: string;
    safetyRatings?: Array<{ category?: string; probability?: string; blocked?: boolean }>;
  }>;
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number };
  error?: unknown;
}

export interface GeminiAnswer {
  text: string;
  finishReason?: string;
  blockReason?: string;
  /** Blocked or HIGH-probability safety categories. */
  flagged: string[];
  promptTokens?: number;
  completionTokens?: number;
}

const SAFETY_STOPS = ["SAFETY", "RECITATION", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY"];

function collector(model: string, onDelta?: (chunk: string) => void, secret?: string) {
  const out: GeminiAnswer = { text: "", flagged: [] };
  const add = (c: WireChunk) => {
    if (!c || typeof c !== "object") return;
    if (c.error) {
      const info = errorInfo(c, JSON.stringify(c.error));
      const code = Number((c.error as { code?: unknown })?.code ?? 0);
      throw code ? geminiError(code, info, model, secret) : new AiError(`Google Gemini 返回错误：${detailOf(info, secret) || "未知错误"}`);
    }
    if (c.promptFeedback?.blockReason) out.blockReason = c.promptFeedback.blockReason;
    const cand = c.candidates?.[0];
    for (const p of cand?.content?.parts ?? []) {
      if (p.thought === true || typeof p.text !== "string" || !p.text) continue;
      out.text += p.text;
      onDelta?.(p.text);
    }
    if (cand?.finishReason && cand.finishReason !== "FINISH_REASON_UNSPECIFIED") out.finishReason = cand.finishReason;
    for (const s of cand?.safetyRatings ?? [])
      if (s.category && (s.blocked || s.probability === "HIGH") && !out.flagged.includes(s.category)) out.flagged.push(s.category);
    const u = c.usageMetadata;
    if (u && [u.promptTokenCount, u.candidatesTokenCount, u.thoughtsTokenCount].some((n) => typeof n === "number")) {
      // streamed usage is cumulative: the last chunk that carries it is the whole call
      out.promptTokens = u.promptTokenCount;
      out.completionTokens = (u.candidatesTokenCount ?? 0) + (u.thoughtsTokenCount ?? 0);
    }
  };
  return { out, add };
}

const parseEvent = (data: string): WireChunk | WireChunk[] | null => {
  try {
    return JSON.parse(data) as WireChunk | WireChunk[];
  } catch {
    return null;
  }
};

/**
 * Read a Gemini answer: `text/event-stream` (checked to have really finished), one `GenerateContentResponse`, or an
 * array of them. Every read goes through `read`, so a deadline or abort stops it at once.
 */
export async function consumeGeminiResponse(
  res: Response,
  opts: {
    model: string;
    onDelta?: (chunk: string) => void;
    onChunk?: () => void;
    read?: <T>(p: Promise<T>, onCancel?: () => void) => Promise<T>;
    signal?: AbortSignal;
    secret?: string;
  },
): Promise<GeminiAnswer> {
  const read = opts.read ?? (<T,>(p: Promise<T>) => p);
  const { out, add } = collector(opts.model, opts.onDelta, opts.secret);
  const addAny = (v: WireChunk | WireChunk[] | null) => (Array.isArray(v) ? v.forEach(add) : v && add(v));
  const addSseEvent = (d: string) => {
    const parsed = parseEvent(d);
    if (!parsed) throw new AiError("Google Gemini 流式响应数据损坏，请重试");
    addAny(parsed);
  };
  const ct = res.headers.get("content-type") ?? "";
  let sse = ct.includes("text/event-stream");
  if (sse && res.body) {
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    const parser = createSseParser(addSseEvent);
    let finished = false;
    try {
      for (;;) {
        const { done, value } = await read(reader.read(), () => void reader.cancel().catch(() => undefined)).catch((e) =>
          wrapStreamReadError(e, opts.signal, NAME),
        );
        if (done) break;
        if (value?.byteLength) opts.onChunk?.();
        parser.feed(dec.decode(value, { stream: true }));
      }
      finished = true;
      parser.feed(dec.decode());
      parser.end();
    } finally {
      if (!finished) void reader.cancel().catch(() => undefined);
    }
  } else {
    const raw = await read(res.text()).catch((e) => wrapStreamReadError(e, opts.signal, NAME));
    const t = raw.trim();
    if (/^(?::[^\r\n]*\r?\n|\s)*data:/.test(t)) {
      sse = true;
      const parser = createSseParser(addSseEvent);
      parser.feed(raw);
      parser.end();
    } else {
      const v = parseEvent(t);
      if (!v) throw new AiError("Google Gemini 返回的不是有效的 JSON 响应，请检查接口地址");
      addAny(v);
    }
  }
  if (sse && !out.finishReason && !out.blockReason) throw new AiError("Google Gemini 流式响应中断，请检查网络后重试");
  return out;
}

/** The learner-facing error for a blocked input or a safety stop, if any. */
function safetyProblem(a: GeminiAnswer, what = "输出", secret?: string): AiError | null {
  if (a.blockReason) return new AiError(`Google Gemini 安全策略拦截了输入内容（${safeTag(a.blockReason, secret) || "BLOCKED"}），请调整文本后重试`);
  if (a.finishReason && SAFETY_STOPS.includes(a.finishReason)) {
    const cats = a.flagged.length ? `：${a.flagged.map((c) => safeTag(c, secret)).filter(Boolean).join(", ")}` : "";
    return new AiError(`Google Gemini 安全策略拦截了本次${what}（${safeTag(a.finishReason, secret)}${cats}），请调整内容或更换模型重试`);
  }
  return null;
}

/** The learner-facing error for a blocked, cut-off or empty answer, if any. */
function answerProblem(a: GeminiAnswer, what = "输出", secret?: string): AiError | null {
  const safety = safetyProblem(a, what, secret);
  if (safety) return safety;
  if (a.finishReason === "MAX_TOKENS") return new AiError(TRUNCATED);
  return null;
}

/* ---------- requests ---------- */

export interface GeminiOptions {
  apiKey: string;
  geminiBaseUrl?: string;
  fetcher?: typeof fetch;
  /** `streamGenerateContent?alt=sse` (default) or `generateContent`. */
  stream?: boolean;
  onDelta?: (chunk: string) => void;
  /**
   * When the model answers 404 because it is retired / unavailable for this project, retry once on the model the
   * error suggests or the best text models of the key's catalog (at most 3, never recursively). Off by default: a
   * model the learner typed on purpose reports its 404 as it is.
   */
  allowModelFallback?: boolean;
  /** The catalog already read (testTextProvider), so a fallback need not read `/models` again. */
  knownModels?: readonly string[];
  /** Called once a fallback model answered in place of `fromModel` (persist it so later calls go there directly). */
  onModelHealed?: (fromModel: string, toModel: string) => void;
  /** Single-request probe override (1 步 wizard testing a candidate address without unlocking the saved guard). */
  trustBaseUrl?: boolean;
  /** JSON answers cut off at MAX_TOKENS are continued at most this many times (default 3; 0 disables it). */
  maxContinuations?: number;
  /** First-byte / non-stream timeout override in ms (default 120s). */
  timeoutMs?: number;
  /** Max silence between streamed SSE chunks in ms once headers arrive (default 60s). */
  idleTimeoutMs?: number;
  /** Overall wall-clock safety bound in ms across the request and any continuations (default 600s). */
  overallTimeoutMs?: number;
}

/** At most this many replacement models are tried after a retired-model 404. */
const MAX_HEAL_CANDIDATES = 3;

const isAbort = (e: unknown) => (e as Error)?.name === "AbortError";

/** The status and error body of a Gemini HTTP failure that says the model itself is unavailable. */
function unavailableInfo(e: unknown): GeminiErrorInfo | null {
  const f = e && typeof e === "object" ? httpFailure.get(e) : undefined;
  return f && isGeminiModelUnavailable(f.status, f.info) ? f.info : null;
}

/**
 * Run `once` on `model`; if it is retired for this project (and `allowModelFallback`), on the replacement models in
 * turn: first the one already healed in this visit, then the error's suggestion, then the ranked catalog. The first
 * that answers is remembered for the visit and reported through `onModelHealed`. When none answers, the original
 * error is thrown, unless a replacement failed for another reason than a 404 (quota, permission), which is more useful.
 */
/** Short non-reversible fingerprint of an API key so in-memory healed-model caches never leak across accounts/keys. */
function keyFingerprint(apiKey: string): string {
  const s = apiKey.trim();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}

async function withModelHealing<T>(model: string, opts: GeminiOptions, signal: AbortSignal | undefined, once: (m: string) => Promise<T>): Promise<T> {
  const clean = normalizeGeminiModel(model);
  const healKey = `${keyFingerprint(opts.apiKey)}|${baseKey(opts.geminiBaseUrl)}|${clean}`;
  const healed = opts.allowModelFallback ? healedModels.get(healKey) : undefined;
  const tried = new Set<string>([clean]);
  if (healed) {
    try {
      const out = await once(healed);
      opts.onModelHealed?.(clean, healed);
      return out;
    } catch (e) {
      if (!unavailableInfo(e)) throw e;
      healedModels.delete(healKey);
      tried.add(healed);
    }
  }
  let original: unknown;
  let info: GeminiErrorInfo | null;
  try {
    return await once(clean);
  } catch (e) {
    info = opts.allowModelFallback ? unavailableInfo(e) : null;
    if (!info) throw e;
    original = e;
  }

  const queue: string[] = [];
  const suggested = extractSuggestedGeminiModel(info, clean);
  if (suggested) queue.push(...rankGeminiTextModels([suggested], tried));
  let catalogRead = false;
  const readCatalog = async () => {
    catalogRead = true;
    let catalog: readonly string[] = opts.knownModels ?? [];
    if (!catalog.length) {
      try {
        catalog = await listGeminiModels({ ...opts, signal });
      } catch (e) {
        if (isAbort(e)) throw e;
        catalog = [];
      }
    }
    // a relay without /models: the current generation is still worth a try
    if (!catalog.length) catalog = GEMINI_PRESET_MODELS;
    for (const m of rankGeminiTextModels(catalog, tried)) if (!queue.includes(m)) queue.push(m);
  };
  if (!queue.length) await readCatalog();

  let other: unknown = null;
  for (let attempts = 0; attempts < MAX_HEAL_CANDIDATES; attempts++) {
    if (!queue.length && !catalogRead) await readCatalog();
    const next = queue.shift();
    if (!next) break;
    tried.add(next);
    try {
      const out = await once(next);
      healedModels.set(healKey, next);
      opts.onModelHealed?.(clean, next);
      return out;
    } catch (e) {
      if (isAbort(e) || signal?.aborted) throw e;
      const f = e && typeof e === "object" ? httpFailure.get(e) : undefined;
      if (!f || f.status !== 404) other ??= e;
    }
  }
  throw other ?? original;
}

const endpoint = (opts: GeminiOptions, path: string) => resolveGeminiEndpoint(opts.geminiBaseUrl ?? "", path, { forceDirect: Boolean(opts.fetcher) });

/** Never send this device's own Gemini key to a custom address cloud sync changed until the learner confirms it. */
const guardEndpoint = (opts: GeminiOptions) => {
  if (!opts.trustBaseUrl) assertEndpointTrustedForLocalKey("gemini", opts.geminiBaseUrl ?? "", !!opts.apiKey?.trim());
};

/**
 * A JSON answer from a Gemini model, with the schema-compatibility fallback described above and, with
 * `allowModelFallback`, the retired-model self-healing.
 */
export async function geminiJsonWith(model: string, req: JsonRequest, opts: GeminiOptions): Promise<unknown> {
  return withModelHealing(model, opts, req.signal, (m) => geminiJsonOnce(m, req, opts));
}

type GeminiTurn = { answer: GeminiAnswer } | { status: number; info: GeminiErrorInfo };

async function geminiJsonOnce(model: string, req: JsonRequest, opts: GeminiOptions): Promise<unknown> {
  guardEndpoint(opts);
  const clean = normalizeGeminiModel(model);
  const base = baseKey(opts.geminiBaseUrl);
  const custom = base !== "official";
  const fetcher = opts.fetcher ?? aiFetch;
  const onDelta = opts.onDelta ?? req.onDelta;
  const modelKey = `${base}|${clean}`;
  const schemaKey = `${modelKey}|${req.schemaName}`;
  const startMode = compatCache.get(schemaKey) ?? compatCache.get(modelKey) ?? "json_schema";
  const maxContinuations = Math.max(0, Math.floor(req.maxContinuations ?? opts.maxContinuations ?? DEFAULT_MAX_CONTINUATIONS));
  const firstByteMs = req.timeoutMs ?? opts.timeoutMs ?? JSON_TIMEOUT_MS;
  const idleMs = req.idleTimeoutMs ?? opts.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const overallTimeoutMs = opts.overallTimeoutMs ?? (maxContinuations > 0 ? JSON_OVERALL_TIMEOUT_MS : Math.max(firstByteMs, JSON_OVERALL_TIMEOUT_MS));
  const deadlineAt = Date.now() + overallTimeoutMs;
  let stream = (opts.stream ?? true) && !(custom && noStreamBases.has(base));
  let streamRetried = false;
  let fellBackFromStream = false;
  let modelFloor: GeminiCompatMode | undefined;

  const overallTimeoutError = () =>
    new AiError(`${NAME} 请求超时（总耗时超过 ${Math.round(overallTimeoutMs / 1000)} 秒未完成），请检查网络或切换接口`);

  type GeminiTurnWithBody = { answer: GeminiAnswer } | { status: number; info: GeminiErrorInfo; sentBody: Record<string, unknown> };

  /** One HTTP call (with the relay's stream → generateContent fallback, rebuilding without streamThoughts); usage recorded once per answered call. */
  const call = async (buildBody: (streaming: boolean) => Record<string, unknown>, delta?: (chunk: string) => void): Promise<GeminiTurnWithBody> => {
    for (;;) {
      const left = deadlineAt - Date.now();
      if (left <= 0) throw overallTimeoutError();
      const body = buildBody(stream);
      const url = endpoint(opts, `/models/${encodeURIComponent(clean)}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`);
      const dl = createRequestDeadline(req.signal, Math.min(firstByteMs, left), NAME, { maxDurationMs: left });
      try {
        const r = await dl.wrapRead(fetcher(url, { method: "POST", headers: geminiHeaders(opts.apiKey), body: JSON.stringify(body), signal: dl.signal }));
        if (!r.ok) {
          if (stream && custom && !streamRetried && [404, 405, 501].includes(r.status)) {
            // this relay may forward :generateContent only; cache only after :generateContent succeeds
            void r.body?.cancel().catch(() => undefined);
            stream = false;
            streamRetried = true;
            fellBackFromStream = true;
            continue;
          }
          return { status: r.status, info: await readErrorInfo(r, dl.wrapRead), sentBody: body };
        }
        const isSse = (r.headers.get("content-type") ?? "").includes("text/event-stream");
        const touchRemaining = () => {
          const rem = deadlineAt - Date.now();
          if (rem <= 0) throw overallTimeoutError();
          dl.touch(Math.min(isSse ? idleMs : firstByteMs, rem));
        };
        touchRemaining();
        const answer = await consumeGeminiResponse(r, {
          model: clean,
          onDelta: delta,
          onChunk: touchRemaining,
          read: dl.wrapRead,
          signal: req.signal,
          secret: opts.apiKey,
        });
        if (fellBackFromStream) noStreamBases.add(base);
        recordAiUsage({ provider: "gemini", model: clean, promptTokens: answer.promptTokens, completionTokens: answer.completionTokens });
        return { answer };
      } finally {
        dl.cleanup();
      }
    }
  };

  /**
   * `call`, negotiating what the service refuses before anything else: a rejected `includeThoughts` is stripped first
   * (preserving `thinkingLevel` / `thinkingBudget`), then `thinkingConfig` if still rejected, and a too-large
   * `maxOutputTokens` stepped down (65536 → 32768 → 16384 → 8192), all remembered per base|model in the same schema mode.
   */
  const send = async (build: (o: GeminiBodyOptions) => Record<string, unknown>, delta?: (chunk: string) => void): Promise<GeminiTurn> => {
    let thinkingDropped = false;
    let thoughtsDropped = false;
    for (;;) {
      const res = await call(
        (streaming) =>
          build({
            omitThinkingConfig: noThinkingModels.has(modelKey),
            maxOutputTokensCap: maxOutputTokensCaps.get(modelKey),
            streamThoughts: streaming && !noIncludeThoughtsModels.has(modelKey),
          }),
        delta,
      );
      if ("answer" in res) return res;
      if (res.status !== 400 && res.status !== 422) return { status: res.status, info: res.info };
      const gc = (res.sentBody.generationConfig ?? {}) as Record<string, unknown>;
      const tc = gc.thinkingConfig as Record<string, unknown> | undefined;
      if (!thoughtsDropped && tc && tc.includeThoughts === true && (isIncludeThoughtsIssue(res.info) || isThinkingConfigIssue(res.info))) {
        noIncludeThoughtsModels.add(modelKey);
        thoughtsDropped = true;
        continue;
      }
      if (!thinkingDropped && "thinkingConfig" in gc && isThinkingConfigIssue(res.info)) {
        noThinkingModels.add(modelKey);
        thinkingDropped = true;
        continue;
      }
      if (!isKeyInvalid(res.info) && isMaxTokensIssue(res.info)) {
        const sent = Number(gc.maxOutputTokens);
        const next = MAX_OUTPUT_STEPS.find((n) => n < sent);
        if (next) {
          maxOutputTokensCaps.set(modelKey, next);
          continue;
        }
      }
      return { status: res.status, info: res.info };
    }
  };

  let answer: GeminiAnswer | undefined;
  let mode: GeminiCompatMode = startMode;
  for (let i = CHAIN.indexOf(startMode); i < CHAIN.length; ) {
    mode = CHAIN[i];
    const m = mode;
    const res = await send((o) => buildGeminiBody(clean, req, m, o), onDelta);
    if ("answer" in res) {
      answer = res.answer;
      break;
    }
    const { status, info } = res;
    const downgrade = (status === 400 || status === 422) && !isKeyInvalid(info) && !isAttachmentIssue(info) && isSchemaIssue(info) && i < CHAIN.length - 1;
    if (!downgrade) throw geminiError(status, info, clean, opts.apiKey);
    // the field itself is unknown here: every schema of this model needs the next mode
    if (/Unknown name/i.test(`${info.message} ${info.raw}`)) modelFloor = CHAIN[i + 1];
    i++;
  }
  if (!answer) throw new AiError("Google Gemini 未返回有效内容，请稍后重试");
  if (modelFloor) compatCache.set(modelKey, modelFloor);
  if (mode !== startMode && mode !== modelFloor) compatCache.set(schemaKey, mode);

  const answeredMode = mode;
  let text = "";
  let continuation = false;
  let continuationsUsed = 0;
  let emptyRetried = false;
  for (;;) {
    const safety = safetyProblem(answer, "输出", opts.apiKey);
    if (safety) throw safety;
    const reason = answer.finishReason;
    if (reason && reason !== "STOP" && reason !== "MAX_TOKENS")
      throw new AiError(`Google Gemini 未正常完成生成（原因：${safeTag(reason, opts.apiKey) || "UNKNOWN"}），请重试或更换模型`);
    if (continuation) {
      const stitched = stitchJsonContinuation(text, answer.text, reason !== "MAX_TOKENS");
      if (!stitched.progressed) throw new AiError(TRUNCATED);
      text = stitched.text;
      if (stitched.delta) onDelta?.(stitched.delta);
    } else text = answer.text;
    if (reason !== "MAX_TOKENS") break;

    const whole = strictParseJsonObject(text);
    if (whole !== undefined) return whole;
    if (continuationsUsed >= maxContinuations) throw new AiError(TRUNCATED);
    continuationsUsed++;
    let res: GeminiTurn;
    if (!text.trim()) {
      // the thoughts ate the whole budget before any visible JSON: once more with the largest budget, thinking low
      if (emptyRetried) throw new AiError(TRUNCATED);
      emptyRetried = true;
      continuation = false;
      const boosted: JsonRequest = { ...req, maxTokens: 65536, thinking: "low" };
      res = await send((o) => buildGeminiBody(clean, boosted, answeredMode, o), onDelta);
    } else {
      text = trimIncompleteJsonEscape(text);
      continuation = true;
      const prefix = text;
      res = await send((o) => buildGeminiContinuationBody(clean, req, prefix, o));
    }
    if (!("answer" in res)) throw geminiError(res.status, res.info, clean, opts.apiKey);
    answer = res.answer;
  }
  if (!text.trim()) throw new AiError("Google Gemini 未返回有效内容，请稍后重试");
  return parseJsonAnswer(text, NAME);
}

/** Model ids the key can use for generateContent; the recommended text presets first, then the rest alphabetically. */
export async function listGeminiModels(opts: GeminiOptions & { signal?: AbortSignal }): Promise<string[]> {
  guardEndpoint(opts);
  const fetcher = opts.fetcher ?? aiFetch;
  const found: string[] = [];
  let token = "";
  for (let page = 0; page < 4; page++) {
    const url = endpoint(opts, `/models?pageSize=100${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`);
    const dl = createRequestDeadline(opts.signal, LIST_TIMEOUT_MS, NAME);
    let j: {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      data?: Array<{ id?: string }>;
      nextPageToken?: string;
    };
    try {
      const r = await dl.wrapRead(fetcher(url, { headers: geminiHeaders(opts.apiKey), signal: dl.signal }));
      if (!r.ok) throw geminiError(r.status, await readErrorInfo(r, dl.wrapRead), "models", opts.apiKey);
      j = JSON.parse(await dl.wrapRead(r.text()));
    } catch (e) {
      if (e instanceof SyntaxError) throw new AiError("Google Gemini 模型列表不是有效的 JSON，请检查接口地址");
      throw e;
    } finally {
      dl.cleanup();
    }
    for (const m of j?.models ?? []) {
      if (typeof m?.name !== "string") continue;
      if (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes("generateContent")) continue;
      found.push(m.name.replace(/^models\//i, ""));
    }
    for (const m of j?.data ?? []) if (typeof m?.id === "string") found.push(m.id.replace(/^(?:models|google)\//i, ""));
    token = typeof j?.nextPageToken === "string" ? j.nextPageToken : "";
    if (!token) break;
  }
  const all = new Set(found.filter(Boolean));
  const preset: string[] = [...GEMINI_PRESET_MODELS].filter((m) => all.has(m));
  return [...preset, ...[...all].filter((m) => !preset.includes(m)).sort()];
}

const bytesOf = (b64: string) => {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
};

/** One picture from a Gemini image model (`responseModalities: TEXT + IMAGE`), skipping intermediate thought drafts. */
export async function geminiGenerateImage(model: string, prompt: string, opts: GeminiOptions & { signal?: AbortSignal }): Promise<Blob> {
  guardEndpoint(opts);
  const clean = normalizeGeminiModel(model);
  const fetcher = opts.fetcher ?? aiFetch;
  const dl = createRequestDeadline(opts.signal, IMAGE_TIMEOUT_MS, `${NAME} 图片`);
  let raw: WireChunk | WireChunk[];
  try {
    const r = await dl.wrapRead(
      fetcher(endpoint(opts, `/models/${encodeURIComponent(clean)}:generateContent`), {
        method: "POST",
        headers: geminiHeaders(opts.apiKey),
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }),
        signal: dl.signal,
      }),
    );
    if (!r.ok) throw geminiError(r.status, await readErrorInfo(r, dl.wrapRead), clean, opts.apiKey);
    try {
      raw = JSON.parse(await dl.wrapRead(r.text())) as WireChunk | WireChunk[];
    } catch (e) {
      if (e instanceof SyntaxError) throw new AiError("Google Gemini 返回的不是有效的 JSON 响应，请检查接口地址");
      throw e;
    }
  } finally {
    dl.cleanup();
  }
  const chunks = Array.isArray(raw) ? raw : [raw];
  const { out, add } = collector(clean, undefined, opts.apiKey);
  const visibleImages: Array<{ mimeType: string; data: string }> = [];
  for (const c of chunks) {
    add(c);
    for (const p of c?.candidates?.[0]?.content?.parts ?? []) {
      if (p.thought === true) continue;
      if (p.inlineData?.mimeType?.startsWith("image/") && p.inlineData.data) {
        visibleImages.push({ mimeType: p.inlineData.mimeType, data: p.inlineData.data });
      }
    }
  }
  recordAiUsage({ provider: "gemini", model: clean, promptTokens: out.promptTokens, completionTokens: out.completionTokens });
  const problem = answerProblem(out, "配图", opts.apiKey);
  if (problem) throw problem;
  const finalImg = visibleImages[visibleImages.length - 1];
  if (finalImg) return new Blob([bytesOf(finalImg.data)], { type: finalImg.mimeType });
  if (out.text.trim()) throw new AiError(`Google Gemini 没有生成图片，只回复了文字：${redactSecrets(out.text.trim(), opts.apiKey).slice(0, 120)}`);
  throw new AiError("Google Gemini 没有返回图片，请稍后重试或换一个图片模型");
}

/**
 * Verbatim French audio transcription via Gemini `:generateContent`, with full read-deadline and safety/truncation
 * checks, and (with `allowModelFallback`) the retired-model self-healing.
 */
export async function geminiTranscribeAudio(
  model: string,
  audio: { mimeType: string; data: string },
  prompts: { system: string; text: string },
  opts: GeminiOptions & { signal?: AbortSignal },
): Promise<string> {
  return withModelHealing(model, opts, opts.signal, (m) => geminiTranscribeOnce(m, audio, prompts, opts));
}

async function geminiTranscribeOnce(
  model: string,
  audio: { mimeType: string; data: string },
  prompts: { system: string; text: string },
  opts: GeminiOptions & { signal?: AbortSignal },
): Promise<string> {
  guardEndpoint(opts);
  const clean = normalizeGeminiModel(model);
  const base = baseKey(opts.geminiBaseUrl);
  const modelKey = `${base}|${clean}`;
  const fetcher = opts.fetcher ?? aiFetch;
  const temp = geminiTemperature(clean, 0);
  let answer: GeminiAnswer | undefined;
  let retriedWithoutThinking = false;
  for (;;) {
    const tc = noThinkingModels.has(modelKey) ? undefined : geminiThinkingConfig(clean, { thinking: "off" });
    const dl = createRequestDeadline(opts.signal, IMAGE_TIMEOUT_MS, NAME);
    try {
      const r = await dl.wrapRead(
        fetcher(endpoint(opts, `/models/${encodeURIComponent(clean)}:generateContent`), {
          method: "POST",
          headers: geminiHeaders(opts.apiKey),
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: prompts.system }] },
            contents: [{ role: "user", parts: [{ inlineData: { mimeType: audio.mimeType, data: audio.data } }, { text: prompts.text }] }],
            generationConfig: {
              ...(temp !== undefined ? { temperature: temp } : {}),
              responseMimeType: "application/json",
              maxOutputTokens: geminiMaxOutputTokens(clean, 4096),
              ...(tc ? { thinkingConfig: tc } : {}),
            },
          }),
          signal: dl.signal,
        }),
      );
      if (!r.ok) {
        const info = await readErrorInfo(r, dl.wrapRead);
        if (!retriedWithoutThinking && tc && (r.status === 400 || r.status === 422) && isThinkingConfigIssue(info)) {
          noThinkingModels.add(modelKey);
          retriedWithoutThinking = true;
          continue;
        }
        throw geminiError(r.status, info, clean, opts.apiKey);
      }
      answer = await consumeGeminiResponse(r, { model: clean, read: dl.wrapRead, signal: opts.signal, secret: opts.apiKey });
      break;
    } finally {
      dl.cleanup();
    }
  }
  recordAiUsage({ provider: "gemini", model: clean, promptTokens: answer.promptTokens, completionTokens: answer.completionTokens });
  if (answer.blockReason) throw new AiError(`Google Gemini 安全策略拦截了这段录音（${safeTag(answer.blockReason, opts.apiKey) || "BLOCKED"}），请重新录一段再试`);
  const problem = answerProblem(answer, "音频转写", opts.apiKey);
  if (problem) throw problem;
  return answer.text;
}
