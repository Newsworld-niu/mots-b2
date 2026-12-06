import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { Entry } from "../atlas/types";
import { testEntry } from "../test-atlas";
import { applyExplanationToCard, planExplanationBatch, createCustomWord, updateCustomWord, type CardKind } from "../store/decks";
import { jobGuardOk } from "../store/card-heavy";
import type { Atlas } from "../atlas/types";
import { emptyProgress, MAX_EXAMPLES, resetProgress, store } from "../store/store";
import {
  acquireLeaseLock,
  ALL_CARD_KINDS,
  classifyBatchError,
  clampConcurrency,
  createBatchExplainer,
  estimateBatchCost,
  liveWordAccess,
  type BatchLock,
  MAX_BATCH_WORDS,
  sanitizeBatchJob,
  type BatchDeps,
  type BatchJob,
} from "./batch-explain";
import { AI_ERROR_CODES, AiError } from "./errors";
import { explainCacheKey, type SavedExplanation } from "./explain-cache";
import type { WordExplanation } from "./tasks/lexicon";

const DS = "batch-test-ds";

function explanationFor(w: string, n = 1): WordExplanation {
  return {
    summary: `${w} 的小结`,
    senses: Array.from({ length: n }, (_, i) => ({ pos: "n.m.", zh: `${w}义${i}`, explain: `${w}用法${i}`, example: `Phrase ${w} ${i}.`, exampleZh: `${w}例句${i}` })),
    synonyms: [{ fr: `${w}-syn`, zh: "近", diff: "差别" }],
    antonyms: [{ fr: `${w}-ant`, zh: "反" }],
    collocations: [{ fr: `faire ${w}`, zh: "做" }],
    tips: [`${w} 注意`],
    family: [{ fr: `${w}-fam`, zh: "族" }],
  };
}

interface Env {
  deps: BatchDeps;
  calls: string[];
  maxInFlight: () => number;
  cache: Map<string, unknown>;
  jobs: Map<string, BatchJob>;
  clock: { t: number };
  sleeps: number[];
  entries: Map<string, Entry>;
  ai: { provider: string; model: string; ready: boolean };
  set: (o: Partial<{ failCacheRead: boolean; failCommit: boolean; failCachePut: boolean; lock: boolean }>) => void;
  /** Make explain fail for a word (a function deciding per call). */
  explainImpl: { fn: (e: Entry, call: number) => Promise<WordExplanation> };
}

function makeEnv(words: string[]): Env {
  const entries = new Map(words.map((w, i) => [w, testEntry(w, w, `${w}中`, { m: i })]));
  const order = new Map(words.map((w, i) => [w, i]));
  const cache = new Map<string, unknown>();
  const jobs = new Map<string, BatchJob>();
  const calls: string[] = [];
  const clock = { t: 1_000_000 };
  const sleeps: number[] = [];
  const flags = { failCacheRead: false, failCommit: false, failCachePut: false, lock: true };
  let inFlight = 0;
  let maxSeen = 0;
  const ai = { provider: "openai", model: "gpt-test", ready: true };
  const perWord = new Map<string, number>();
  const explainImpl: Env["explainImpl"] = {
    fn: async (e: Entry) => {
      await new Promise((r) => setTimeout(r, 1));
      return explanationFor(e.w);
    },
  };
  const deps: BatchDeps = {
    now: () => clock.t,
    sleep: async (ms, signal) => {
      sleeps.push(ms);
      clock.t += ms;
      await new Promise((r) => setTimeout(r, 0));
      void signal;
    },
    random: () => 0,
    datasetId: () => store.get().progress.datasetId,
    replacedAt: () => store.get().progress.replacedAt ?? 0,
    wordOf: (id) => entries.get(id)?.w,
    orderOf: (id) => order.get(id) ?? 1e9,
    loadEntry: async (id) => entries.get(id) ?? null,
    async explain(entry, signal) {
      calls.push(entry.id);
      inFlight++;
      maxSeen = Math.max(maxSeen, inFlight);
      const n = (perWord.get(entry.id) ?? 0) + 1;
      perWord.set(entry.id, n);
      try {
        if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
        return await explainImpl.fn(entry, n);
      } finally {
        inFlight--;
      }
    },
    cacheGetMany: async (keys) => {
      if (flags.failCacheRead) return { ok: false };
      const values = new Map<string, unknown>();
      for (const k of keys) if (cache.has(k)) values.set(k, cache.get(k));
      return { ok: true, values };
    },
    cachePut: async (key, value) => {
      if (flags.failCachePut) return false;
      cache.set(key, value);
      return true;
    },
    aiTarget: () => ({ ...ai }),
    waitReady: async () => true,
    // as the database does: nothing is written unless the stored job is still the one expected, and the batch reaches
    // the cards only once kept
    commitBatch: async (batch, kinds, finish, guard) => {
      const { next, plans } = planExplanationBatch(store.get().progress, batch, kinds);
      const job = finish(plans);
      if (flags.failCommit) return "failed";
      if (!jobGuardOk(jobs.get(job.datasetId) ?? null, guard)) return "rejected";
      if (next) store.progress(() => next);
      jobs.set(job.datasetId, structuredClone(job));
      return "ok";
    },
    commit: async (job, guard) => {
      if (flags.failCommit) return "failed";
      if (!jobGuardOk(jobs.get(job.datasetId) ?? null, guard)) return "rejected";
      jobs.set(job.datasetId, structuredClone(job));
      return "ok";
    },
    loadJob: async (ds) => ({ ok: true, job: jobs.get(ds) ?? null }),
    deleteJob: async (ds, guard) => {
      if (!jobGuardOk(jobs.get(ds) ?? null, guard)) return false;
      jobs.delete(ds);
      return true;
    },
    acquireLock: async () => (flags.lock ? () => undefined : null),
  };
  return {
    deps,
    calls,
    maxInFlight: () => maxSeen,
    cache,
    jobs,
    clock,
    sleeps,
    entries,
    ai,
    set: (o) => Object.assign(flags, o),
    explainImpl,
  };
}

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;
const origIndexedDb = (globalThis as Record<string, unknown>).indexedDB;

beforeEach(() => {
  const map = new Map<string, string>();
  (globalThis as Record<string, unknown>).localStorage = {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
  (globalThis as Record<string, unknown>).indexedDB = undefined;
  store.useDataset(DS);
  resetProgress();
});

afterEach(() => {
  (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  (globalThis as Record<string, unknown>).indexedDB = origIndexedDb;
});

async function runToEnd(engine: ReturnType<typeof createBatchExplainer>) {
  await engine.idle();
  await new Promise((r) => setTimeout(r, 5));
  await engine.idle();
}

const words = (n: number, prefix = "mot") => Array.from({ length: n }, (_, i) => `${prefix}${i}`);

test("helpers: concurrency clamp, cost range, error kinds, 8000-word cap", () => {
  assert.equal(clampConcurrency(0), 1);
  assert.equal(clampConcurrency(42), 10);
  assert.equal(clampConcurrency(Number.NaN), 10);
  const c = estimateBatchCost(100, "openai", "gpt-4o-mini");
  assert.equal(c.inputTokens, 60_000);
  assert.ok(c.usdMin > 0 && c.usdMax > c.usdMin);
  assert.equal(classifyBatchError(new AiError("x", { status: 429 })), "rate_limit");
  assert.equal(classifyBatchError(new AiError("x", { status: 429, quotaExhausted: true })), "fatal");
  assert.equal(classifyBatchError(new AiError("x", { status: 401 })), "fatal");
  assert.equal(classifyBatchError(new AiError("还没有填 OpenAI 的 Key")), "fatal");
  assert.equal(classifyBatchError(new AiError("x", { status: 503 })), "transient");
  assert.equal(classifyBatchError(new Error("AI 返回的讲解内容为空或格式异常，请重试")), "transient");
  const ctrl = new AbortController();
  ctrl.abort();
  assert.equal(classifyBatchError(new Error("x"), ctrl.signal), "abort");
  assert.equal(MAX_BATCH_WORDS, 8000);
});

test("inspect: more than 8000 words are cut to 8000, cached explanations counted, a failed cache read said", async () => {
  const env = makeEnv(words(8005));
  env.cache.set(explainCacheKey("mot1", "mot1"), { at: 1, provider: "openai", model: "m", data: explanationFor("mot1") } satisfies SavedExplanation);
  env.cache.set(explainCacheKey("mot2", "mot2"), { at: 1, provider: "openai", model: "m", data: { junk: true } });
  const engine = createBatchExplainer(env.deps);
  const pre = await engine.inspect(words(8005));
  assert.equal(pre.total, 8000);
  assert.equal(pre.truncatedFrom, 8005);
  assert.equal(pre.cached, 1, "an unusable record is not counted");
  assert.equal(pre.uncached, 7999);
  env.set({ failCacheRead: true });
  assert.equal((await engine.inspect(["mot1"])).cacheError, true);
});

test("a run explains each word once, never above the concurrency, writes the cache as the word page does, and puts the chosen parts on the cards", async () => {
  const ids = words(12);
  const env = makeEnv(ids);
  const engine = createBatchExplainer(env.deps);
  const res = await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 3 });
  assert.deepEqual(res, { ok: true });
  await runToEnd(engine);
  assert.equal(env.calls.length, 12);
  assert.ok(env.maxInFlight() <= 3, `at most 3 at once, saw ${env.maxInFlight()}`);
  const saved = env.cache.get(explainCacheKey("mot0", "mot0")) as SavedExplanation;
  assert.equal(saved.provider, "openai");
  assert.equal(saved.model, "gpt-test");
  assert.equal(saved.data.summary, "mot0 的小结");
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.equal(job.stats.done, 12);
  assert.equal(job.stats.aiCalledWords, 12);
  assert.equal(job.stats.updatedWords, 12);
  assert.equal(job.queue.length, 0);
  const edit = store.get().progress.edits?.mot3;
  assert.deepEqual(edit?.senses, [{ pos: "n.m.", zh: "mot3义0" }]);
  assert.deepEqual(edit?.ex, [{ fr: "Phrase mot3 0.", zh: "mot3例句0" }]);
  assert.ok(edit?.tip?.includes("小结：mot3 的小结"));
  // the same as 全部加到卡片 on the word page
  const p0 = store.get().progress;
  store.progress(() => ({ ...emptyProgress(DS), replacedAt: p0.replacedAt }));
  applyExplanationToCard("mot3", env.entries.get("mot3")!, explanationFor("mot3"));
  assert.deepEqual(store.get().progress.edits?.mot3, edit);
});

test("run again: cached words call no AI and add nothing twice", async () => {
  const ids = words(5);
  const env = makeEnv(ids);
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 10 });
  await runToEnd(engine);
  const before = structuredClone(store.get().progress.edits);
  env.calls.length = 0;
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 10 });
  await runToEnd(engine);
  assert.equal(env.calls.length, 0);
  const job = env.jobs.get(DS)!;
  assert.equal(job.stats.cachedWords, 5);
  assert.equal(job.stats.updatedWords, 0);
  assert.equal(job.stats.skippedWords, 5);
  assert.equal(job.stats.itemsAdded, 0);
  assert.ok(job.stats.itemsSkippedDuplicate > 0);
  assert.deepEqual(store.get().progress.edits, before);
});

test("only the chosen parts go on the cards; a full part is skipped and counted", async () => {
  const env = makeEnv(["plein"]);
  // the card already has MAX_EXAMPLES own examples
  store.progress((p) => ({ ...p, edits: { plein: { ex: Array.from({ length: MAX_EXAMPLES }, (_, i) => ({ fr: `Ex ${i}.`, zh: `例${i}` })) } } }));
  env.explainImpl.fn = async (e) => explanationFor(e.w, 2);
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["plein"], kinds: ["ex", "syn"] satisfies CardKind[], concurrency: 1 });
  await runToEnd(engine);
  const edit = store.get().progress.edits?.plein;
  assert.equal(edit?.ex?.length, MAX_EXAMPLES);
  assert.deepEqual(edit?.syn, ["plein-syn (近)"]);
  assert.equal(edit?.senses, undefined, "meanings were not chosen");
  assert.equal(edit?.tip, undefined);
  const job = env.jobs.get(DS)!;
  assert.equal(job.stats.itemsSkippedFull, 2);
  assert.equal(job.stats.itemsAdded, 1);
});

test("429: concurrency halves once per window, waits as asked, recovers on calm calls, and finishes", async () => {
  const ids = words(30);
  const env = makeEnv(ids);
  let limited = 0;
  env.explainImpl.fn = async (e, n) => {
    await new Promise((r) => setTimeout(r, 1));
    // the first call of the first 6 words is rate limited (Retry-After 2 s)
    if (n === 1 && Number(e.id.slice(3)) < 6) {
      limited++;
      throw new AiError("OpenAI 返回 429（请求太频繁或额度用完）", { status: 429, retryAfterMs: 2000 });
    }
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  const seen: number[] = [];
  const inner = env.explainImpl.fn;
  env.explainImpl.fn = (e, n) => {
    seen.push(engine.currentConcurrency());
    return inner(e, n);
  };
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 8 });
  await runToEnd(engine);
  seen.push(engine.currentConcurrency());
  assert.ok(limited >= 1);
  assert.ok(Math.min(...seen) <= 4, `concurrency went down (saw ${Math.min(...seen)})`);
  assert.ok(env.sleeps.some((ms) => ms >= 1000), "waited as the service asked");
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.equal(job.stats.done, 30);
  assert.deepEqual(job.failed, {});
  assert.ok(seen[seen.length - 1] > Math.min(...seen), "concurrency recovered after calm calls");
  assert.ok(Math.min(...seen) >= 2, "one rate-limit window halves it once, not once per failed call");
});

test("429 without a wait asked for backs off exponentially; a word limited 5 times is skipped and retried later", async () => {
  const env = makeEnv(["a1", "a2"]);
  env.explainImpl.fn = async (e) => {
    if (e.id === "a1") throw new AiError("返回 429", { status: 429 });
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["a1", "a2"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.ok(job.failed.a1, "a1 failed after its tries");
  assert.match(job.failed.a1.reason, /429/);
  assert.equal(job.stats.done, 1);
  // backoff doubled: 1 s, 2 s, 4 s … (with no jitter in the test)
  assert.ok(env.sleeps.includes(1000) && env.sleeps.includes(2000) || env.sleeps.filter((x) => x >= 1000).length >= 2);
  // retry only the failed word, which now works
  env.explainImpl.fn = async (e) => explanationFor(e.w);
  env.calls.length = 0;
  const r = await engine.retryFailed();
  assert.deepEqual(r, { ok: true });
  await runToEnd(engine);
  assert.deepEqual(env.calls, ["a1"]);
  const after = env.jobs.get(DS)!;
  assert.deepEqual(after.failed, {});
  assert.equal(after.stats.done, 2);
  assert.equal(after.status, "done");
});

test("a Retry-After over two minutes pauses the job with its cooldown kept", async () => {
  const env = makeEnv(["x1", "x2"]);
  env.explainImpl.fn = async () => {
    throw new AiError("429", { status: 429, retryAfterMs: 300_000 });
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["x1", "x2"], kinds: ALL_CARD_KINDS, concurrency: 2 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "paused");
  assert.match(job.pauseReason ?? "", /等待约 5 分钟/);
  assert.ok((job.cooldownUntil ?? 0) >= env.clock.t + 200_000 - 1);
  assert.deepEqual(job.failed, {}, "words waiting are not failures");
  assert.equal(job.queue.length, 2);
});

test("a fatal error (bad key) stops the whole job at once; words in flight go back to the queue", async () => {
  const ids = words(20);
  const env = makeEnv(ids);
  env.explainImpl.fn = async (e) => {
    await new Promise((r) => setTimeout(r, 2));
    if (e.id === "mot2") throw new AiError("OpenAI 返回 401（Key 不对或没有权限）", { status: 401 });
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 4 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "paused");
  assert.match(job.pauseReason ?? "", /401/);
  assert.deepEqual(job.failed, {});
  assert.ok(job.queue.includes("mot2"));
  assert.ok(job.queue.length > 0 && job.stats.done + job.queue.length === 20);
  assert.ok(env.calls.length < 20, "the rest was not called");
});

test("other errors are retried three times, then the word is listed and the batch goes on", async () => {
  const env = makeEnv(["b1", "b2", "b3"]);
  env.explainImpl.fn = async (e) => {
    if (e.id === "b2") throw new Error("AI 返回的讲解内容为空或格式异常，请重试");
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["b1", "b2", "b3"], kinds: ALL_CARD_KINDS, concurrency: 2 });
  await runToEnd(engine);
  assert.equal(env.calls.filter((x) => x === "b2").length, 3);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.equal(job.stats.done, 2);
  assert.ok(job.failed.b2);
});

test("a failed cache read never leads to a paid call: the job pauses", async () => {
  const env = makeEnv(["c1"]);
  env.set({ failCacheRead: true });
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["c1"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  assert.equal(env.calls.length, 0);
  assert.equal(env.jobs.get(DS)!.status, "paused");
  assert.match(env.jobs.get(DS)!.pauseReason ?? "", /缓存读取失败/);
});

test("pause, then a reload: the job is read back and continues with the words left only", async () => {
  const ids = words(40);
  const env = makeEnv(ids);
  let gate: (() => void) | null = null;
  const blocked = new Promise<void>((r) => (gate = r));
  env.explainImpl.fn = async (e) => {
    if (Number(e.id.slice(3)) >= 10) await blocked;
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 10 });
  // ten words done, ten more waiting on the AI
  for (let i = 0; i < 500 && env.calls.length < 20; i++) await new Promise((r) => setTimeout(r, 2));
  engine.pause();
  gate!();
  await runToEnd(engine);
  const paused = env.jobs.get(DS)!;
  assert.equal(paused.status, "paused");
  const doneBefore = paused.stats.done;
  assert.ok(doneBefore >= 10 && doneBefore < 40);
  const editsBefore = Object.keys(store.get().progress.edits ?? {}).length;
  assert.equal(editsBefore, doneBefore, "what was done is on the cards");
  // a new page: another engine reads the job back
  env.calls.length = 0;
  const engine2 = createBatchExplainer(env.deps);
  const loaded = await engine2.load(DS);
  assert.equal(loaded?.queue.length, 40 - doneBefore);
  await engine2.resume();
  await runToEnd(engine2);
  const done = env.jobs.get(DS)!;
  assert.equal(done.status, "done");
  assert.equal(done.stats.done, 40);
  assert.equal(new Set(env.calls).size, env.calls.length);
  assert.ok(env.calls.every((id) => paused.queue.includes(id)), "only the words left are explained");
  assert.equal(Object.keys(store.get().progress.edits ?? {}).length, 40);
});

test("a job found running after a reload counts as paused (interrupted)", () => {
  const raw: Partial<BatchJob> = { v: 1, jobId: "bj-1", datasetId: DS, kinds: ["ex"], queue: ["a"], failed: {}, status: "running", concurrency: 99, total: 1 };
  const j = sanitizeBatchJob(raw, DS)!;
  assert.equal(j.status, "paused");
  assert.equal(j.concurrency, 10);
  assert.match(j.pauseReason ?? "", /中断/);
  assert.equal(sanitizeBatchJob({ ...raw, datasetId: "other" }, DS), null);
  assert.equal(sanitizeBatchJob({ ...raw, kinds: ["bogus"] }, DS), null);
});

test("cancel keeps what is done; nothing is written after it", async () => {
  const ids = words(30);
  const env = makeEnv(ids);
  env.explainImpl.fn = async (e) => {
    await new Promise((r) => setTimeout(r, 3));
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 2 });
  for (let i = 0; i < 200 && (env.jobs.get(DS)?.stats.done ?? 0) < 4; i++) await new Promise((r) => setTimeout(r, 2));
  await engine.cancel();
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "cancelled");
  const n = Object.keys(store.get().progress.edits ?? {}).length;
  assert.equal(n, job.stats.done);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(Object.keys(store.get().progress.edits ?? {}).length, n);
});

test("a reset (or import) stops a running job: late answers are not written", async () => {
  const ids = words(10);
  const env = makeEnv(ids);
  let gate: (() => void) | null = null;
  const blocked = new Promise<void>((r) => (gate = r));
  env.explainImpl.fn = async (e) => {
    await blocked;
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  const off = store.onProgressReplaced((r) => engine.invalidate(r));
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 3 });
  await new Promise((r) => setTimeout(r, 5));
  resetProgress();
  gate!();
  await runToEnd(engine);
  off();
  assert.equal(store.get().progress.edits, undefined);
  assert.equal(engine.getSnapshot().running, false);
});

test("a word renamed while it is explained is not written; a deleted own word is skipped", async () => {
  const env = makeEnv(["r1", "r2"]);
  env.explainImpl.fn = async (e) => {
    if (e.id === "r1") env.entries.set("r1", testEntry("r1", "r1-neu", "x"));
    if (e.id === "r2") env.entries.delete("r2");
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["r1", "r2"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.ok(job.failed.r1);
  assert.equal(job.stats.missing, 1);
  assert.equal(store.get().progress.edits?.r1, undefined);
  assert.equal(env.cache.has(explainCacheKey("r1", "r1")), false, "the answer for the old spelling is not kept");
});

test("storage refusing the job's write pauses it with a visible reason; another tab holding the lock refuses to start", async () => {
  const env = makeEnv(["s1", "s2"]);
  env.set({ failCommit: true });
  const engine = createBatchExplainer(env.deps);
  const r = await engine.start({ ids: ["s1", "s2"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  assert.equal(r.ok, false);
  assert.equal(env.calls.length, 0, "no AI call before the job is kept");
  assert.match(engine.getSnapshot().job?.pauseReason ?? "", /没能保存/);
  env.set({ failCommit: false, lock: false });
  const r2 = await engine.resume();
  assert.equal(r2.ok, false);
  assert.match(r2.ok ? "" : r2.error, /另一个标签页/);
  assert.equal(engine.getSnapshot().lockedElsewhere, true);
});

test("cache writes failing three times in a row pause the job (the answers already got stay on the cards)", async () => {
  const env = makeEnv(words(6));
  env.set({ failCachePut: true });
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: words(6), kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "paused");
  assert.match(job.pauseReason ?? "", /缓存连续写入失败/);
  // the third failure stops the run; an answer already got meanwhile (paid for) is kept on its card too
  assert.ok(job.stats.done >= 3 && job.stats.done <= 4, `${job.stats.done} done`);
  assert.equal(env.calls.length, job.stats.done, "every answer got is on the cards, no call after the stop");
  assert.equal(job.queue.length + job.stats.done, 6);
  assert.equal(engine.getSnapshot().cacheWriteFailed, job.stats.done);
});

test("AI not set up: the job does not start", async () => {
  const env = makeEnv(["n1"]);
  env.ai.ready = false;
  const engine = createBatchExplainer(env.deps);
  const r = await engine.start({ ids: ["n1"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  assert.equal(r.ok, false);
  assert.equal(env.calls.length, 0);
});

/* ---------- rework round ---------- */

test("paused, then a reset (or an import), then a reload: the old job is dropped and cannot be continued", async () => {
  const ids = words(20);
  const env = makeEnv(ids);
  let gate: (() => void) | null = null;
  const blocked = new Promise<void>((r) => (gate = r));
  env.explainImpl.fn = async (e) => {
    if (Number(e.id.slice(3)) >= 5) await blocked;
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  const off = store.onProgressReplaced((r) => engine.invalidate(r));
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 5 });
  for (let i = 0; i < 500 && env.calls.length < 10; i++) await new Promise((r) => setTimeout(r, 2));
  engine.pause();
  gate!();
  await runToEnd(engine);
  assert.equal(env.jobs.get(DS)?.status, "paused");
  resetProgress();
  off();
  assert.equal(engine.getSnapshot().job, null, "the paused job is let go at once");
  const r0 = await engine.resume();
  assert.equal(r0.ok, false);
  // a new page reads the old job back: from before the reset, so dropped
  env.calls.length = 0;
  const engine2 = createBatchExplainer(env.deps);
  assert.equal(await engine2.load(DS), null);
  assert.equal(env.jobs.has(DS), false, "the old job record is deleted");
  const r = await engine2.resume();
  assert.equal(r.ok, false);
  assert.equal(env.calls.length, 0);
  assert.equal(store.get().progress.edits, undefined, "nothing of the old queue lands on the new data");
});

test("resuming a job kept from an older progress generation is refused, its generation never overwritten", async () => {
  const env = makeEnv(["g1"]);
  const engine = createBatchExplainer(env.deps);
  env.jobs.set(DS, { ...sanitizeBatchJob({ v: 1, jobId: "bj-old", datasetId: DS, kinds: ["ex"], queue: ["g1"], failed: {}, status: "paused", total: 1, replacedAt: store.get().progress.replacedAt ?? 0 }, DS)! });
  await engine.load(DS);
  assert.ok(engine.getSnapshot().job);
  // the data is replaced in another tab after this one read the job (no event reached this engine)
  const job = env.jobs.get(DS)!;
  job.replacedAt = (store.get().progress.replacedAt ?? 0) - 1;
  const r = await engine.resume();
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /作废/);
  assert.equal(env.calls.length, 0);
  assert.equal(env.jobs.has(DS), false);
});

test("lease lock without Web Locks: one holder at a time, free again once released or run out", async () => {
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
  let t = 1000;
  const env = { storage, now: () => t, wait: async () => undefined };
  const a = await acquireLeaseLock("x", env);
  assert.ok(a);
  assert.equal(await acquireLeaseLock("x", env), null, "held by the first");
  a!();
  const b = await acquireLeaseLock("x", env);
  assert.ok(b, "free after release");
  // a holder that went away without releasing: free once its lease runs out
  t += 16_000;
  const c = await acquireLeaseLock("x", env);
  assert.ok(c);
  b!();
  assert.ok(map.has("fb2-lock:x"), "a stale holder's release does not free the new holder's lease");
  c!();
  // two tabs taking it at the same moment: only one gets it
  const both = await Promise.all([
    acquireLeaseLock("y", { storage, now: () => t, wait: () => new Promise((r) => setTimeout(r, 5)) }),
    acquireLeaseLock("y", { storage, now: () => t, wait: () => new Promise((r) => setTimeout(r, 5)) }),
  ]);
  assert.equal(both.filter(Boolean).length, 1);
  both.forEach((r) => r?.());
});

test("while another tab runs the job, this tab can neither clear nor cancel it", async () => {
  const env = makeEnv(["k1", "k2"]);
  const kept = sanitizeBatchJob({ v: 1, jobId: "bj-k", datasetId: DS, kinds: ["ex"], queue: ["k1", "k2"], failed: {}, status: "paused", total: 2, replacedAt: store.get().progress.replacedAt ?? 0 }, DS)!;
  env.jobs.set(DS, structuredClone(kept));
  const engine = createBatchExplainer(env.deps);
  await engine.load(DS);
  env.set({ lock: false });
  assert.equal(await engine.clear(), false);
  assert.ok(env.jobs.has(DS));
  await engine.cancel();
  assert.equal(env.jobs.get(DS)?.status, "paused", "not cancelled from here");
  assert.equal(engine.getSnapshot().lockedElsewhere, true);
});

test("another tab moved the job on: continuing here starts from where it is kept now, not from this tab's older copy", async () => {
  const ids = words(12);
  const env = makeEnv(ids);
  const kept = sanitizeBatchJob({ v: 1, jobId: "bj-m", datasetId: DS, kinds: ["ex"], queue: ids, failed: {}, status: "paused", total: 12, replacedAt: store.get().progress.replacedAt ?? 0 }, DS)!;
  env.jobs.set(DS, structuredClone(kept));
  const engine = createBatchExplainer(env.deps);
  await engine.load(DS);
  assert.equal(engine.getSnapshot().job?.queue.length, 12);
  // the other tab did 9 words and paused
  env.jobs.set(DS, { ...structuredClone(kept), queue: ids.slice(9), stats: { ...kept.stats, done: 9, updatedWords: 9 } });
  await engine.resume();
  await runToEnd(engine);
  assert.deepEqual([...env.calls].sort(), ids.slice(9).sort());
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.equal(job.stats.done, 12, "the other tab's counts are kept");
  // a job the other tab cleared meanwhile is not brought back
  const engine2 = createBatchExplainer(env.deps);
  await engine2.load(DS);
  env.jobs.delete(DS);
  const r = await engine2.retryFailed();
  assert.equal(r.ok, false);
  assert.equal(env.jobs.has(DS), false);
});

test("a run stopped while its answer is being cached never writes into the next run (cards, counts or concurrency)", async () => {
  const env = makeEnv(["old1", "new1", "new2"]);
  let releasePut: () => void = () => undefined;
  const putGate = new Promise<void>((r) => (releasePut = r));
  const realPut = env.deps.cachePut;
  env.deps.cachePut = async (key, value) => {
    if (key.includes("old1")) await putGate;
    return realPut(key, value);
  };
  const engine = createBatchExplainer(env.deps);
  const off = store.onProgressReplaced((r) => engine.invalidate(r));
  await engine.start({ ids: ["old1"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  for (let i = 0; i < 200 && !env.calls.includes("old1"); i++) await new Promise((r) => setTimeout(r, 2));
  await new Promise((r) => setTimeout(r, 5));
  // the data is replaced (an import) and a new job starts while old1's answer is still being cached
  resetProgress();
  let releaseExplain: () => void = () => undefined;
  const explainGate = new Promise<void>((r) => (releaseExplain = r));
  env.explainImpl.fn = async (e) => {
    await explainGate;
    return explanationFor(e.w);
  };
  const r = await engine.start({ ids: ["new1", "new2"], kinds: ALL_CARD_KINDS, concurrency: 2 });
  assert.deepEqual(r, { ok: true });
  for (let i = 0; i < 200 && env.calls.filter((c) => c.startsWith("new")).length < 2; i++) await new Promise((r) => setTimeout(r, 2));
  assert.equal(engine.inFlight(), 2, "the new run's own calls");
  releasePut();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(engine.inFlight(), 2, "the old run's end does not free a slot of the new run");
  releaseExplain();
  await runToEnd(engine);
  off();
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.equal(job.stats.done, 2);
  assert.equal(store.get().progress.edits?.old1, undefined, "the old run's answer is not put on a card");
  assert.ok(store.get().progress.edits?.new1);
});

test("a burst of 429 at concurrency 10 is one window: one halving, a 1 s wait (not 60 s), and the job finishes", async () => {
  const ids = words(10);
  const env = makeEnv(ids);
  env.explainImpl.fn = async (e, n) => {
    await new Promise((r) => setTimeout(r, 2));
    if (n === 1) throw new AiError("返回 429", { status: 429 });
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  let maxWait = 0;
  engine.subscribe(() => {
    const s = engine.getSnapshot();
    if (s.cooldownUntil) maxWait = Math.max(maxWait, s.cooldownUntil - env.clock.t);
  });
  const seen: number[] = [];
  const inner = env.explainImpl.fn;
  env.explainImpl.fn = (e, n) => {
    seen.push(engine.currentConcurrency());
    return inner(e, n);
  };
  const t0 = env.clock.t;
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 10 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done");
  assert.deepEqual(job.failed, {});
  assert.equal(Math.min(...seen), 5, "halved once for the whole burst");
  assert.ok(maxWait > 0 && maxWait <= 1250, `the wait shown at once is the first step (${maxWait} ms)`);
  assert.ok(env.clock.t - t0 < 10_000, `waited ${env.clock.t - t0} ms in all`);
});

test("rate limits stop the job only after 8 windows in a row at concurrency 1, not as soon as it gets there", async () => {
  const env = makeEnv(["q1", "q2", "q3"]);
  env.explainImpl.fn = async () => {
    await new Promise((r) => setTimeout(r, 1));
    throw new AiError("返回 429", { status: 429 });
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["q1", "q2", "q3"], kinds: ALL_CARD_KINDS, concurrency: 2 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "paused");
  assert.match(job.pauseReason ?? "", /持续限流/);
  // the first window (both calls at concurrency 2) and then 8 at concurrency 1
  assert.ok(env.calls.length >= 10, `${env.calls.length} calls`);
  assert.equal(Object.keys(job.failed).length, 1, "a word limited 5 times is listed; the words in flight go back");
});

test("an answer arriving after another word list was opened and a job started there is dropped (no card, no count, no slot)", async () => {
  const DS2 = "batch-test-ds-2";
  const env = makeEnv(["late1", "w1", "w2"]);
  let releaseOld: () => void = () => undefined;
  const oldGate = new Promise<void>((r) => (releaseOld = r));
  env.explainImpl.fn = async (e) => {
    if (e.id === "late1") await oldGate;
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  const off = store.onProgressReplaced((r) => engine.invalidate(r));
  await engine.start({ ids: ["late1"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  for (let i = 0; i < 200 && !env.calls.includes("late1"); i++) await new Promise((r) => setTimeout(r, 2));
  store.useDataset(DS2);
  resetProgress();
  const r = await engine.start({ ids: ["w1", "w2"], kinds: ALL_CARD_KINDS, concurrency: 2 });
  assert.deepEqual(r, { ok: true });
  releaseOld();
  await runToEnd(engine);
  off();
  const job = env.jobs.get(DS2)!;
  assert.equal(job.status, "done");
  assert.equal(job.stats.done, 2);
  assert.equal(job.stats.aiCalledWords, 2);
  assert.equal(store.get().progress.edits?.late1, undefined);
  assert.equal(engine.inFlight(), 0);
  assert.equal(env.jobs.get(DS)?.status, "running", "the old word list's job is left as kept (paused on its next read)");
  store.useDataset(DS);
});

/* ---------- rework round 2 (Tier 3 review) ---------- */

test("lease lock: not held when it cannot be written; taken over by another tab after this one slept past it: lost at once", async () => {
  const refusing = { getItem: () => null, setItem: () => {
    throw new Error("QuotaExceededError");
  }, removeItem: () => undefined };
  assert.equal(await acquireLeaseLock("w", { storage: refusing, wait: async () => undefined }), null);
  const map = new Map<string, string>();
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
  let t = 1000;
  const env = { storage, now: () => t, wait: async () => undefined };
  const a = (await acquireLeaseLock("z", env))!;
  assert.ok(a && a.isHeld?.());
  let lost = 0;
  a.onLost?.(() => lost++);
  // this tab slept: its lease ran out and another tab took it
  t += 16_000;
  const b = await acquireLeaseLock("z", env);
  assert.ok(b);
  assert.equal(a.isHeld?.(), false);
  assert.equal(lost, 1);
  assert.equal(b!.isHeld?.(), true);
  a();
  assert.ok(map.has("fb2-lock:z"), "the lost holder's release leaves the new holder's lease");
  b!();
});

/** A lock a test controls: held until `lose()`. */
function testLock() {
  let held = true;
  const cbs: (() => void)[] = [];
  const lock: BatchLock = Object.assign(() => undefined, { isHeld: () => held, onLost: (cb: () => void) => void cbs.push(cb) });
  return {
    lock,
    lose() {
      held = false;
      cbs.splice(0).forEach((f) => f());
    },
  };
}

test("a job taken over by another tab (lease lost): this tab stops at once, calls no more AI and never overwrites the other's checkpoint", async () => {
  const ids = words(12);
  const env = makeEnv(ids);
  const gates: (() => void)[] = [];
  env.explainImpl.fn = (e) => new Promise((resolve) => gates.push(() => resolve(explanationFor(e.w))));
  const la = testLock();
  const engineA = createBatchExplainer({ ...env.deps, acquireLock: async () => la.lock });
  await engineA.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 1 });
  for (let i = 0; i < 50 && env.calls.length < 1; i++) await new Promise((r) => setTimeout(r, 1));
  assert.equal(env.calls.length, 1);
  // tab A sleeps past its lease; tab B takes the job over and runs it to the end
  la.lose();
  const callsA = env.calls.length;
  const lb = testLock();
  const engineB = createBatchExplainer({ ...env.deps, acquireLock: async () => lb.lock });
  await engineB.load(DS);
  env.explainImpl.fn = async (e) => explanationFor(e.w);
  const r = await engineB.resume();
  assert.equal(r.ok, true);
  // A's answer arrives late
  gates.splice(0).forEach((g) => g());
  await runToEnd(engineB);
  await runToEnd(engineA);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "done", "B's end state stays");
  assert.equal(job.runId, engineB.getSnapshot().job?.runId);
  assert.equal(engineA.getSnapshot().running, false);
  assert.match(engineA.getSnapshot().job?.pauseReason ?? "", /接管/);
  // A called nothing after the loss (B called the 12 words; A's one call was before)
  assert.equal(env.calls.length - callsA, 12);
});

test("clear: a job another tab made or replaced meanwhile is not deleted (this tab shows it instead)", async () => {
  const env = makeEnv(["c1", "c2"]);
  const gen = store.get().progress.replacedAt ?? 0;
  env.jobs.set(DS, sanitizeBatchJob({ v: 1, jobId: "bj-old", datasetId: DS, kinds: ["ex"], queue: ["c1"], failed: {}, status: "paused", total: 1, replacedAt: gen }, DS)!);
  const engine = createBatchExplainer(env.deps);
  await engine.load(DS);
  assert.equal(engine.getSnapshot().job?.jobId, "bj-old");
  // the other tab replaced it with a new unfinished job
  env.jobs.set(DS, sanitizeBatchJob({ v: 1, jobId: "bj-new", datasetId: DS, kinds: ["ex"], queue: ["c1", "c2"], failed: {}, status: "paused", total: 2, replacedAt: gen }, DS)!);
  assert.equal(await engine.clear(), false);
  assert.equal(env.jobs.get(DS)?.jobId, "bj-new", "not deleted");
  assert.equal(engine.getSnapshot().job?.jobId, "bj-new", "shown here now");
  // the one shown now can be cleared
  assert.equal(await engine.clear(), true);
  assert.equal(env.jobs.has(DS), false);
});

test("start: an unfinished job another tab made after this tab's dialog opened is not replaced", async () => {
  const env = makeEnv(["s1", "s2", "s3"]);
  const engine = createBatchExplainer(env.deps);
  await engine.load(DS);
  assert.equal(engine.getSnapshot().job, null);
  const theirs = sanitizeBatchJob({ v: 1, jobId: "bj-theirs", datasetId: DS, kinds: ["ex"], queue: ["s1", "s2"], failed: {}, status: "paused", total: 2, replacedAt: store.get().progress.replacedAt ?? 0 }, DS)!;
  env.jobs.set(DS, structuredClone(theirs));
  const r = await engine.start({ ids: ["s3"], kinds: ALL_CARD_KINDS, concurrency: 1, expectedJobId: null });
  assert.equal(r.ok, false);
  assert.match(r.ok ? "" : r.error, /另一个标签页/);
  assert.equal(env.jobs.get(DS)?.jobId, "bj-theirs");
  assert.equal(engine.getSnapshot().job?.jobId, "bj-theirs");
  assert.equal(env.calls.length, 0);
  // confirmed with that job in view: replaced
  const r2 = await engine.start({ ids: ["s3"], kinds: ALL_CARD_KINDS, concurrency: 1, expectedJobId: "bj-theirs" });
  assert.equal(r2.ok, true);
  await runToEnd(engine);
  assert.deepEqual(env.calls, ["s3"]);
});

test("an own word renamed after its explanation was found (cache) or written (AI), before it goes on the card: not written, listed with its new spelling", async () => {
  const cachedId = createCustomWord({ w: "truc", pos: "n.m.", zh: "东西" });
  const aiId = createCustomWord({ w: "bidule", pos: "n.m.", zh: "玩意儿" });
  const env = makeEnv([]);
  // the engine's view of the words is an older copy (as the deck page's atlas once the page is left)
  env.entries.set(cachedId, testEntry(cachedId, "truc", "东西"));
  env.entries.set(aiId, testEntry(aiId, "bidule", "玩意儿"));
  env.cache.set(explainCacheKey(cachedId, "truc"), { at: 1, provider: "openai", model: "gpt-test", data: explanationFor("truc") } satisfies SavedExplanation);
  const rename = (id: string, w: string) => {
    const c = store.get().progress.custom![id];
    updateCustomWord(id, { ...c, w });
  };
  const getMany = env.deps.cacheGetMany;
  env.deps.cacheGetMany = async (keys) => {
    const out = await getMany(keys);
    if (keys.includes(explainCacheKey(cachedId, "truc"))) rename(cachedId, "machin");
    return out;
  };
  env.explainImpl.fn = async (e) => {
    if (e.id === aiId) rename(aiId, "chose");
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: [cachedId, aiId], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  const job = env.jobs.get(DS)!;
  assert.match(job.failed[cachedId]?.reason ?? "", /改了拼写/);
  assert.match(job.failed[aiId]?.reason ?? "", /改了拼写/);
  const c1 = store.get().progress.custom![cachedId];
  const c2 = store.get().progress.custom![aiId];
  assert.equal(c1.w, "machin");
  assert.equal(c1.ex, undefined, "the old spelling's explanation is not on the card");
  assert.equal(c2.ex, undefined);
  assert.equal(job.stats.updatedWords, 0);
});

test("the app's view of words: own words read from progress as it is now, not from an older atlas", async () => {
  const id = "u-live0001";
  const stale = { byId: new Map([[id, { id, word: "truc", order: 3 }], ["chat", { id: "chat", word: "chat", order: 1 }]]), entry: async (x: string) => testEntry(x, x === id ? "truc" : x, "x") } as unknown as Atlas;
  let custom: Record<string, import("../store/types").CustomWord> | undefined = { [id]: { w: "machin", pos: "n.m.", zh: "东西", created: 1 } };
  const access = liveWordAccess(() => stale, () => custom);
  assert.equal(access.wordOf(id), "machin");
  assert.equal((await access.loadEntry(id))?.w, "machin");
  assert.equal(access.wordOf("chat"), "chat");
  assert.equal(access.orderOf(id), 3);
  custom = {};
  assert.equal(access.wordOf(id), undefined);
  assert.equal(await access.loadEntry(id), null);
});

test("a fatal error stops the job before its AI slot is let go: no word queued for the slot starts a call", async () => {
  const ids = words(5);
  const env = makeEnv(ids);
  env.explainImpl.fn = async (e) => {
    await new Promise((r) => setTimeout(r, 2));
    if (e.id === "mot0") throw new AiError("OpenAI 返回 401（Key 不对或没有权限）", { status: 401 });
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  assert.deepEqual(env.calls, ["mot0"]);
  assert.equal(env.jobs.get(DS)?.status, "paused");
  assert.equal(env.jobs.get(DS)?.queue.length, 5);
});

/* ---------- rework round 3 (Tier 3 review) ---------- */

test("a 429 asking for 60 s: the wait is kept with the job at once; a reload during it waits out what is left before calling", async () => {
  const env = makeEnv(["k1", "k2"]);
  const callTimes: number[] = [];
  env.explainImpl.fn = async (e, n) => {
    callTimes.push(env.clock.t);
    if (e.id === "k1" && n === 1) throw new AiError("OpenAI 返回 429（请求太频繁）", { status: 429, retryAfterMs: 60_000 });
    return explanationFor(e.w);
  };
  // the first page: its waits never end (the page is reloaded while waiting)
  const engine = createBatchExplainer({ ...env.deps, sleep: (ms, signal) => (ms >= 500 ? new Promise<void>(() => void signal) : env.deps.sleep(ms, signal)) });
  await engine.start({ ids: ["k1", "k2"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  const limitedAt = env.clock.t;
  for (let i = 0; i < 200 && !env.jobs.get(DS)?.cooldownUntil; i++) await new Promise((r) => setTimeout(r, 2));
  const kept = env.jobs.get(DS)!;
  assert.equal(kept.cooldownUntil, limitedAt + 60_000, "the cooldown is in the stored job while the page waits");
  assert.equal(env.calls.length, 1, "no second call during the wait");
  // reloaded 20 s into the wait: the new page reads the job back and waits the 40 s left
  env.clock.t = limitedAt + 20_000;
  const engine2 = createBatchExplainer(env.deps);
  const loaded = await engine2.load(DS);
  assert.equal(loaded?.cooldownUntil, limitedAt + 60_000);
  assert.equal(engine2.getSnapshot().cooldownUntil, limitedAt + 60_000, "shown before it continues");
  await engine2.resume();
  await runToEnd(engine2);
  assert.equal(callTimes.length, 3);
  assert.ok(callTimes.slice(1).every((t) => t >= limitedAt + 60_000), `calls after the reload at ${callTimes.slice(1).map((t) => t - limitedAt)} ms`);
  const done = env.jobs.get(DS)!;
  assert.equal(done.status, "done");
  assert.equal(done.stats.done, 2);
  assert.equal(done.cooldownUntil, undefined, "the wait is over");
});

test("AI model changed while a word waits for its slot: that word sends nothing, the job pauses with it still queued", async () => {
  const env = makeEnv(["m1", "m2"]);
  const targets: { provider: string; model: string }[] = [];
  const realExplain = env.deps.explain;
  env.deps.explain = (entry, signal, target) => {
    targets.push({ ...target });
    return realExplain(entry, signal, target);
  };
  env.explainImpl.fn = async (e) => {
    // the learner picks another model while m1 is being explained (m2 waits for the only slot)
    await new Promise((r) => setTimeout(r, 5));
    if (e.id === "m1") env.ai.model = "gpt-other";
    return explanationFor(e.w);
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["m1", "m2"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  assert.deepEqual(env.calls, ["m1"], "m2 never called");
  assert.deepEqual(targets, [{ provider: "openai", model: "gpt-test" }], "the call was bound to the confirmed model");
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "paused");
  assert.match(job.pauseReason ?? "", /已更改/);
  assert.deepEqual(job.queue, ["m2"]);
  assert.deepEqual(job.failed, {});
  assert.equal((env.cache.get(explainCacheKey("m1", "m1")) as SavedExplanation).model, "gpt-test", "m1 cached with the model it was sent to");
  assert.equal(env.cache.has(explainCacheKey("m2", "m2")), false);
});

test("the request layer refusing a changed model (AI_TARGET_CHANGED): the job pauses, nothing is counted as failed", async () => {
  const env = makeEnv(["t1", "t2", "t3"]);
  env.explainImpl.fn = async () => {
    throw new AiError("AI 接口或模型已更改，本次请求未发送", { code: AI_ERROR_CODES.targetChanged });
  };
  const engine = createBatchExplainer(env.deps);
  await engine.start({ ids: ["t1", "t2", "t3"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  assert.equal(env.calls.length, 1);
  const job = env.jobs.get(DS)!;
  assert.equal(job.status, "paused");
  assert.match(job.pauseReason ?? "", /已更改/);
  assert.equal(job.queue.length, 3);
  assert.deepEqual(job.failed, {});
});

test("an endpoint synced from the cloud and not confirmed, or a 400 for a balance used up: the whole job stops at the first word", async () => {
  assert.equal(classifyBatchError(new AiError("云同步更新了自定义接口地址", { code: AI_ERROR_CODES.unconfirmedBaseUrl })), "fatal");
  assert.equal(classifyBatchError(new AiError("Anthropic 返回 400", { status: 400, quotaExhausted: true })), "fatal");
  assert.equal(classifyBatchError(new AiError("Anthropic 返回 400", { status: 400 })), "transient");
  for (const err of [
    new AiError("云同步更新了 OpenAI 自定义接口地址（https://relay.example）。为保护本机原有的 API Key，确认前不会向该地址发送请求", { code: AI_ERROR_CODES.unconfirmedBaseUrl }),
    new AiError("Anthropic 返回 400：Your credit balance is too low", { status: 400, quotaExhausted: true }),
  ]) {
    resetProgress();
    const ids = words(6);
    const env = makeEnv(ids);
    env.explainImpl.fn = async () => {
      throw err;
    };
    const engine = createBatchExplainer(env.deps);
    await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 1 });
    await runToEnd(engine);
    assert.equal(env.calls.length, 1, "one call, not three tries per word");
    const job = env.jobs.get(DS)!;
    assert.equal(job.status, "paused");
    assert.equal(job.queue.length, 6);
    assert.deepEqual(job.failed, {});
  }
});

/* ---------- rework round 5 (Tier 3 review) ---------- */

test("start: the AI changed or turned off while the lock was awaited: nothing starts, no job written, no AI call", async () => {
  const env = makeEnv(words(3));
  const confirmed = { provider: "openai", model: "gpt-test" };
  let released = 0;
  const lockThen = (change: () => void) => async () => {
    change();
    return () => void released++;
  };
  // the model switched (another tab) while this tab waited for the lock
  const e1 = createBatchExplainer({ ...env.deps, acquireLock: lockThen(() => (env.ai.model = "gpt-pricier")) });
  const r1 = await e1.start({ ids: words(3), kinds: ALL_CARD_KINDS, concurrency: 2, expectedTarget: confirmed });
  assert.equal(r1.ok, false);
  assert.equal(!r1.ok && r1.targetChanged, true);
  assert.match(!r1.ok ? r1.error : "", /重新核对预估费用/);
  assert.equal(env.jobs.size, 0, "no job written");
  assert.equal(env.calls.length, 0, "no AI call");
  assert.equal(released, 1, "the lock let go");
  assert.equal(e1.getSnapshot().running, false);
  // the AI turned off meanwhile
  env.ai.model = "gpt-test";
  const e2 = createBatchExplainer({ ...env.deps, acquireLock: lockThen(() => (env.ai.ready = false)) });
  const r2 = await e2.start({ ids: words(3), kinds: ALL_CARD_KINDS, concurrency: 2, expectedTarget: confirmed });
  assert.equal(r2.ok, false);
  assert.equal(env.jobs.size, 0);
  assert.equal(env.calls.length, 0);
  assert.equal(released, 2);
  // the AI confirmed is the one set: it starts and runs with it
  env.ai.ready = true;
  const e3 = createBatchExplainer(env.deps);
  const r3 = await e3.start({ ids: words(3), kinds: ALL_CARD_KINDS, concurrency: 2, expectedTarget: confirmed });
  assert.equal(r3.ok, true);
  await runToEnd(e3);
  assert.equal(env.jobs.get(DS)?.status, "done");
  assert.equal(env.jobs.get(DS)?.model, "gpt-test");
  assert.equal(env.calls.length, 3);
});

test("rate limiting kept across a reload: concurrency brought down from 10 to 1 starts again at 1 after the cooldown", async () => {
  const ids = words(30);
  const env = makeEnv(ids);
  env.explainImpl.fn = async () => {
    await new Promise((r) => setTimeout(r, 1));
    throw new AiError("返回 429", { status: 429 });
  };
  const engine: ReturnType<typeof createBatchExplainer> = createBatchExplainer({
    ...env.deps,
    // the page is closed once the concurrency is down to 1 (during a wait)
    sleep: async (ms, signal) => {
      if (engine.currentConcurrency() === 1) engine.pause();
      return env.deps.sleep(ms, signal);
    },
  });
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 10 });
  await runToEnd(engine);
  const kept = env.jobs.get(DS)!;
  assert.equal(kept.status, "paused");
  assert.equal(kept.effectiveConcurrency, 1, "the lowered concurrency is kept");
  assert.ok((kept.backoffLevel ?? 0) >= 3, `backoff step ${kept.backoffLevel}`);
  assert.ok(kept.rateTries && Object.keys(kept.rateTries).length > 0, "the retry counts of words still to do are kept");
  assert.ok(Object.keys(kept.rateTries!).length <= 10);
  assert.ok(Object.keys(kept.rateTries!).every((id) => kept.queue.includes(id)));
  // a new page: shown at 1, and the first wave after the cooldown is a single call
  const env2Calls: number[] = [];
  const engine2 = createBatchExplainer(env.deps);
  await engine2.load(DS);
  assert.equal(engine2.getSnapshot().currentConcurrency, 1);
  env.explainImpl.fn = async (e) => {
    env2Calls.push(engine2.inFlight());
    await new Promise((r) => setTimeout(r, 2));
    return explanationFor(e.w);
  };
  const before = env.calls.length;
  await engine2.resume();
  await runToEnd(engine2);
  assert.equal(env.jobs.get(DS)?.status, "done");
  assert.ok(env.calls.length > before);
  assert.deepEqual(env2Calls.slice(0, 4), [1, 1, 1, 1], "one call at a time until calm calls raise it again");
  assert.ok((env.jobs.get(DS)?.effectiveConcurrency ?? 10) > 1, "raised again by calm calls (kept as it is now)");
  assert.ok(Math.max(...env2Calls) > 1);
  assert.equal(env.jobs.get(DS)?.rateTries, undefined);
});

test("a word's 429 count adds up across a reload: its budget used up, it is listed as failed", async () => {
  const env = makeEnv(["r1"]);
  let calls = 0;
  env.explainImpl.fn = async () => {
    calls++;
    throw new AiError("返回 429", { status: 429, retryAfterMs: 1000 });
  };
  const engine: ReturnType<typeof createBatchExplainer> = createBatchExplainer({
    ...env.deps,
    // the page goes away during the wait after the third 429
    sleep: async (ms, signal) => {
      if (calls >= 3) engine.pause();
      return env.deps.sleep(ms, signal);
    },
  });
  await engine.start({ ids: ["r1"], kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  const kept = env.jobs.get(DS)!;
  assert.equal(kept.status, "paused");
  assert.deepEqual(kept.rateTries, { r1: 3 });
  assert.deepEqual(kept.queue, ["r1"]);
  assert.equal(kept.rateLimitsAtOne, 3);
  const engine2 = createBatchExplainer(env.deps);
  await engine2.load(DS);
  await engine2.resume();
  await runToEnd(engine2);
  const done = env.jobs.get(DS)!;
  assert.equal(calls, 5, "two more tries only (five in all)");
  assert.equal(done.status, "done");
  assert.match(done.failed.r1?.reason ?? "", /多次被限流/);
  assert.equal(done.rateTries, undefined);
});

test("the rate limiting of another AI does not carry over: continuing with a new model starts at full speed", async () => {
  const env = makeEnv(words(4));
  env.jobs.set(DS, {
    ...(sanitizeBatchJob(
      { v: 1, jobId: "j-old", datasetId: DS, kinds: ["ex"], concurrency: 4, provider: "openai", model: "gpt-old", replacedAt: store.get().progress.replacedAt ?? 0, total: 4, queue: words(4), failed: {}, status: "paused", effectiveConcurrency: 1, backoffLevel: 4, rateLimitsAtOne: 6, rateTries: { mot0: 4 }, cooldownUntil: env.clock.t + 50_000 },
      DS,
    ) as BatchJob),
  });
  const engine = createBatchExplainer(env.deps);
  const loaded = await engine.load(DS);
  assert.equal(loaded?.effectiveConcurrency, 1);
  assert.equal(engine.getSnapshot().currentConcurrency, 1);
  const seen: number[] = [];
  env.explainImpl.fn = async (e) => {
    seen.push(engine.currentConcurrency());
    return explanationFor(e.w);
  };
  const t0 = env.clock.t;
  await engine.resume();
  await runToEnd(engine);
  assert.equal(env.jobs.get(DS)?.status, "done");
  assert.equal(env.jobs.get(DS)?.model, "gpt-test");
  assert.ok(seen.every((c) => c === 4), `concurrency ${seen}`);
  assert.ok(env.clock.t - t0 < 50_000, "the old cooldown is not waited");
});

test("a checkpoint refused because another tab holds the job (Web Locks: no isHeld): the run stops at once, nothing of it on the cards", async () => {
  const ids = words(10);
  const env = makeEnv(ids);
  const engine = createBatchExplainer(env.deps);
  env.explainImpl.fn = async (e, n) => {
    // another tab takes the job over after the third word
    if (env.calls.length === 3 && n === 1) {
      const cur = env.jobs.get(DS)!;
      env.jobs.set(DS, { ...structuredClone(cur), runId: "run-elsewhere" });
    }
    return explanationFor(e.w);
  };
  await engine.start({ ids, kinds: ALL_CARD_KINDS, concurrency: 1 });
  await runToEnd(engine);
  const snap = engine.getSnapshot();
  assert.equal(snap.running, false);
  assert.match(snap.job?.pauseReason ?? "", /接管/);
  const theirs = env.jobs.get(DS)!;
  assert.equal(theirs.runId, "run-elsewhere", "never overwritten");
  assert.ok(env.calls.length <= 4 + 9, `${env.calls.length} calls`);
  const onCards = Object.keys(store.get().progress.edits ?? {}).length;
  assert.equal(onCards, theirs.stats.done, "only what the kept checkpoint lists went on the cards");
});

test("the cache-write warning belongs to its job: cleared on clear, on another word list or progress replaced, and when another job is read back", async () => {
  const env = makeEnv(words(2));
  env.set({ failCachePut: true });
  const engine = createBatchExplainer(env.deps);
  const runOnce = async () => {
    env.cache.clear();
    const r = await engine.start({ ids: words(2), kinds: ALL_CARD_KINDS, concurrency: 1 });
    assert.equal(r.ok, true);
    await runToEnd(engine);
    assert.equal(engine.getSnapshot().cacheWriteFailed, 2);
  };
  await runOnce();
  assert.equal(await engine.clear(), true);
  assert.equal(engine.getSnapshot().cacheWriteFailed, 0, "cleared with the job");
  await runOnce();
  engine.invalidate("dataset");
  assert.equal(engine.getSnapshot().cacheWriteFailed, 0, "another word list opened");
  await runOnce();
  // the same job read back again: the warning stays
  await engine.load(DS);
  assert.equal(engine.getSnapshot().cacheWriteFailed, 2);
  // another job (made in another tab) read back: not its warning
  env.jobs.set(DS, { ...env.jobs.get(DS)!, jobId: "bj-other-tab" });
  await engine.load(DS);
  assert.equal(engine.getSnapshot().job?.jobId, "bj-other-tab");
  assert.equal(engine.getSnapshot().cacheWriteFailed, 0);
  // none read back
  await runOnce();
  env.jobs.delete(DS);
  await engine.load(DS);
  assert.equal(engine.getSnapshot().cacheWriteFailed, 0);
});
