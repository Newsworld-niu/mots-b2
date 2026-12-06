/**
 * 批量 AI 讲解并加到卡片: explain many words of a deck with the AI and put the parts the learner chose on their
 * cards. The word page's AI 讲解 contract is kept (same cache key and record, see explain-cache.ts): a word explained
 * before is not sent again, and one explained here opens on its word page.
 *
 * - Up to MAX_BATCH_WORDS words, in atlas order (entries load chunk by chunk).
 * - Up to `concurrency` AI calls at once (1–10). A 429 halves it (once per rate-limit window) and waits as the
 *   service asked (Retry-After, or doubling from 1 s); calm calls raise it again one at a time. A wait over two
 *   minutes pauses the job until then. A word that keeps failing (5 rate limits, 3 other errors) is skipped and listed.
 * - Errors waiting cannot fix (bad key, no permission, wrong model, quota used up) pause the whole job.
 * - The job (queue, failures, parts chosen, concurrency, counts) is kept in IndexedDB with the cards it wrote, in one
 *   transaction, about once a second: a reload continues with the words left.
 * - Everything outside is reached through `BatchDeps`, so the engine is tested without a browser.
 */
import { customEntry } from "../atlas/merge";
import type { Atlas, Entry } from "../atlas/types";
import type { AddPlan, CardKind, ExplanationBatchItem } from "../store/decks";
import type { JobGuard, StoredJob } from "../store/card-heavy";
import type { CustomWord } from "../store/types";
import { AI_ERROR_CODES, AiError } from "./errors";
import { explainCacheKey, readSavedExplanation, type SavedExplanation } from "./explain-cache";
import type { WordExplanation } from "./tasks/lexicon";
import { estimateUsd } from "./usage";

export const MAX_BATCH_WORDS = 8000;
export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 10;
export const DEFAULT_CONCURRENCY = 10;
/** The parts of a card a batch can fill, in the order the dialog lists them. */
export const ALL_CARD_KINDS: readonly CardKind[] = ["sense", "ex", "syn", "ant", "col", "tip", "fam"];
export const CARD_KIND_LABELS: Record<CardKind, string> = { sense: "释义", ex: "例句", syn: "近义词", ant: "反义词", col: "搭配", tip: "提示", fam: "词族" };

/** A wait the service asks for above this pauses the job (to be continued later) instead of holding it. */
export const LONG_COOLDOWN_MS = 120_000;
const MAX_RATE_LIMIT_TRIES = 5;
const MAX_TRANSIENT_TRIES = 3;
const MAX_ENTRY_LOAD_TRIES = 3;
/** At concurrency 1, this many 429 in a row stop the job. */
const MAX_RATE_LIMITS_AT_ONE = 8;
const CACHE_WRITE_FAILS_TO_PAUSE = 3;
const COMMIT_EVERY = 200;
const COMMIT_INTERVAL_MS = 900;
const SNAPSHOT_THROTTLE_MS = 200;

export const clampConcurrency = (n: number) => Math.max(MIN_CONCURRENCY, Math.min(MAX_CONCURRENCY, Math.round(Number.isFinite(n) ? n : DEFAULT_CONCURRENCY)));

export interface BatchStats {
  /** Words finished (explained and put on the card, or nothing new to add). */
  done: number;
  /** Words whose card got something new. */
  updatedWords: number;
  /** Words with nothing new to add (or gone from the word list). */
  skippedWords: number;
  /** Explanations taken from this device. */
  cachedWords: number;
  /** Explanations written by the AI in this job. */
  aiCalledWords: number;
  itemsAdded: number;
  /** Items left out: the card has them already. */
  itemsSkippedDuplicate: number;
  /** Items left out: that part of the card is full. */
  itemsSkippedFull: number;
  /** Words deleted (or no longer in the atlas) before their turn. */
  missing: number;
}

export interface BatchFailure {
  word: string;
  reason: string;
}

export type BatchStatus = "running" | "paused" | "done" | "cancelled";

/** The job as kept in IndexedDB (fb2-card-heavy/jobs, one per word list). */
export interface BatchJob extends StoredJob {
  v: 1;
  jobId: string;
  datasetId: string;
  createdAt: number;
  updatedAt: number;
  kinds: CardKind[];
  concurrency: number;
  provider: string;
  model: string;
  /** The progress generation the job runs on (a reset or import stops it). */
  replacedAt: number;
  total: number;
  truncatedFrom?: number;
  /** Words still to do, in order (words being worked on stay here until done). */
  queue: string[];
  failed: Record<string, BatchFailure>;
  stats: BatchStats;
  status: BatchStatus;
  pauseReason?: string;
  /** Do not call the AI before this time (a long Retry-After). */
  cooldownUntil?: number;
  /** The run (in whichever tab) that wrote the job last: a write of an older run is refused. */
  runId?: string;
  /*
   * The rate limiting as the last checkpoint left it, so a reload or a pause does not start over at full speed or with
   * fresh retry budgets (absent: the defaults). Dropped when the job goes on with another AI provider or model.
   */
  /** AI calls allowed at once (1..concurrency). */
  effectiveConcurrency?: number;
  /** Rate-limit windows in a row (the exponential wait's step). */
  backoffLevel?: number;
  /** Windows in a row that began with the concurrency already at 1. */
  rateLimitsAtOne?: number;
  /** 429 answers so far of the words still being retried. */
  rateTries?: Record<string, number>;
  /** Other failures so far of the words still being retried. */
  transientTries?: Record<string, number>;
}

/** How a write of the job ended: kept, refused because another tab holds the job now, or failed. */
export type BatchCommitOutcome = "ok" | "rejected" | "failed";

/**
 * A held lock: call it to let go. `isHeld` (when given) says whether it is still held (a lease can be taken over by
 * another tab after this one slept past it), `onLost` calls back as soon as it is known lost.
 */
export type BatchLock = (() => void) & { isHeld?: () => boolean; onLost?: (cb: () => void) => void };

export interface BatchPreflight {
  /** The words to do, at most MAX_BATCH_WORDS, in atlas order. */
  ids: string[];
  total: number;
  /** How many were chosen when more than MAX_BATCH_WORDS. */
  truncatedFrom?: number;
  cached: number;
  uncached: number;
  /** This device's explanations could not be read: nothing is known about them (and no paid call should follow). */
  cacheError: boolean;
}

export interface BatchCostEstimate {
  calls: number;
  inputTokens: number;
  outputTokensMin: number;
  outputTokensMax: number;
  usdMin: number;
  usdMax: number;
}

/** A rough range: about 600 tokens in and 1,200–2,500 out per word (retries, fallbacks and thinking not counted). */
export function estimateBatchCost(calls: number, provider: string, model: string): BatchCostEstimate {
  const n = Math.max(0, Math.floor(calls));
  const inputTokens = n * 600;
  const outputTokensMin = n * 1200;
  const outputTokensMax = n * 2500;
  return {
    calls: n,
    inputTokens,
    outputTokensMin,
    outputTokensMax,
    usdMin: estimateUsd(provider, model, inputTokens, outputTokensMin),
    usdMax: estimateUsd(provider, model, inputTokens, outputTokensMax),
  };
}

export type BatchErrorKind = "abort" | "fatal" | "rate_limit" | "transient";

/** What a failed call means for the batch. */
export function classifyBatchError(err: unknown, signal?: AbortSignal): BatchErrorKind {
  if (signal?.aborted) return "abort";
  if (err && typeof err === "object" && (err as { name?: string }).name === "AbortError") return "abort";
  const e = err as Partial<AiError> & { message?: string };
  const status = typeof e?.status === "number" ? e.status : 0;
  const msg = String(e?.message ?? "");
  if (e?.code === AI_ERROR_CODES.unconfirmedBaseUrl) return "fatal";
  if (e?.quotaExhausted) return "fatal";
  if ([401, 402, 403, 404].includes(status)) return "fatal";
  if (/还没有填|未配置|尚未配置|Key 不对|Key 无效|API Key 无效|没有权限/.test(msg)) return "fatal";
  if (status === 429 || (!status && /返回 429|\b429\b/.test(msg))) return "rate_limit";
  return "transient";
}

/** Everything the engine reaches outside itself. */
export interface BatchDeps {
  now(): number;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  random(): number;
  /** The open word list. */
  datasetId(): string;
  /** Its progress generation (Progress.replacedAt). */
  replacedAt(): number;
  /** The headword spelling of a word in the atlas (undefined: not in it). */
  wordOf(id: string): string | undefined;
  /** Its place in the atlas (entries load in this order). */
  orderOf(id: string): number;
  /** The full entry; null when the word is gone; throws when loading failed. */
  loadEntry(id: string): Promise<Entry | null>;
  /** Explain a word with exactly `target` (nothing is sent when the settings say otherwise by then: AI_TARGET_CHANGED). */
  explain(entry: Entry, signal: AbortSignal, target: { provider: string; model: string }): Promise<WordExplanation>;
  cacheGetMany(keys: string[]): Promise<{ ok: true; values: Map<string, unknown> } | { ok: false }>;
  cachePut(key: string, value: SavedExplanation): Promise<boolean>;
  /** The AI the word page uses now, and whether it is set up. */
  aiTarget(): { provider: string; model: string; ready: boolean };
  waitReady(datasetId: string): Promise<boolean>;
  /**
   * Put a batch on the cards and keep it with the job, in one write: planned on the cards as they are when the write
   * goes (per word: its plan, null when the own word was deleted, "renamed" when its spelling changed since it was
   * explained), `finish` giving the job to keep from those plans. With `guard`, nothing is written (and nothing of the
   * batch reaches the cards, even later) unless the stored job is still the one expected ("rejected" otherwise).
   */
  commitBatch(
    batch: ExplanationBatchItem[],
    kinds: ReadonlySet<CardKind>,
    finish: (plans: Map<string, AddPlan | null | "renamed">) => BatchJob,
    guard: JobGuard,
  ): Promise<BatchCommitOutcome>;
  /** Keep the job (and the learner's card changes not saved yet), in one write; guarded as commitBatch. */
  commit(job: BatchJob, guard?: JobGuard): Promise<BatchCommitOutcome>;
  loadJob(datasetId: string): Promise<{ ok: true; job: unknown } | { ok: false }>;
  /** Delete the job (with `guard`: only while the stored one is still the one expected). */
  deleteJob(datasetId: string, guard?: JobGuard): Promise<boolean>;
  /** One job at a time across tabs: the held lock, or null when another tab runs one. */
  acquireLock(datasetId: string): Promise<BatchLock | null>;
}

export interface BatchSnapshot {
  job: BatchJob | null;
  /** Running in this tab now. */
  running: boolean;
  /** AI calls allowed at once now (lowered while rate limited). */
  currentConcurrency: number;
  inFlight: number;
  /** No AI call before this time (a rate-limit wait); 0: none. */
  cooldownUntil: number;
  /** Explanations not kept on this device (shown but written again next time). */
  cacheWriteFailed: number;
  /** Another tab runs a job for this word list. */
  lockedElsewhere: boolean;
}

const emptyStats = (): BatchStats => ({ done: 0, updatedWords: 0, skippedWords: 0, cachedWords: 0, aiCalledWords: 0, itemsAdded: 0, itemsSkippedDuplicate: 0, itemsSkippedFull: 0, missing: 0 });

/** A job read back from IndexedDB (untrusted); null when unusable. */
export function sanitizeBatchJob(raw: unknown, datasetId: string): BatchJob | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Partial<BatchJob>;
  if (r.v !== 1 || r.datasetId !== datasetId || typeof r.jobId !== "string") return null;
  const kinds = Array.isArray(r.kinds) ? r.kinds.filter((k): k is CardKind => ALL_CARD_KINDS.includes(k as CardKind)) : [];
  if (!kinds.length) return null;
  const queue = Array.isArray(r.queue) ? r.queue.filter((x): x is string => typeof x === "string").slice(0, MAX_BATCH_WORDS) : [];
  const failed: Record<string, BatchFailure> = {};
  if (r.failed && typeof r.failed === "object") {
    for (const [id, f] of Object.entries(r.failed)) {
      if (f && typeof f === "object") failed[id] = { word: String((f as BatchFailure).word ?? id), reason: String((f as BatchFailure).reason ?? "") };
    }
  }
  const stats = { ...emptyStats() };
  if (r.stats && typeof r.stats === "object") {
    for (const k of Object.keys(stats) as (keyof BatchStats)[]) {
      const v = (r.stats as Partial<BatchStats>)[k];
      if (typeof v === "number" && Number.isFinite(v) && v >= 0) stats[k] = v;
    }
  }
  const status: BatchStatus = r.status === "done" || r.status === "cancelled" || r.status === "paused" ? r.status : "paused";
  const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
  return {
    v: 1,
    jobId: r.jobId,
    datasetId,
    createdAt: num(r.createdAt),
    updatedAt: num(r.updatedAt),
    kinds,
    concurrency: clampConcurrency(num(r.concurrency, DEFAULT_CONCURRENCY)),
    provider: typeof r.provider === "string" ? r.provider : "",
    model: typeof r.model === "string" ? r.model : "",
    replacedAt: num(r.replacedAt),
    total: num(r.total, queue.length),
    ...(typeof r.truncatedFrom === "number" ? { truncatedFrom: r.truncatedFrom } : {}),
    queue,
    failed,
    stats,
    // a job that was running when the page went away is paused until continued
    status: status === "paused" && r.status === "running" ? "paused" : status,
    ...(typeof r.pauseReason === "string" ? { pauseReason: r.pauseReason } : r.status === "running" ? { pauseReason: "页面关闭或刷新时任务中断，可继续处理剩下的词" } : {}),
    ...(typeof r.cooldownUntil === "number" ? { cooldownUntil: r.cooldownUntil } : {}),
    ...(typeof r.runId === "string" ? { runId: r.runId } : {}),
    ...limiterOf(r, clampConcurrency(num(r.concurrency, DEFAULT_CONCURRENCY))),
  };
}

const MAX_KEPT_TRIES = MAX_CONCURRENCY;

/** Retry counts as kept (untrusted): positive whole numbers, at most MAX_KEPT_TRIES words; undefined when none. */
function triesOf(raw: unknown): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, number> = {};
  for (const [id, n] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_KEPT_TRIES) break;
    if (typeof n === "number" && Number.isInteger(n) && n > 0 && n < 1000) out[id] = n;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The rate-limit state of a job as kept (untrusted), checked: only the fields that hold something. */
function limiterOf(r: Partial<BatchJob>, concurrency: number): Partial<BatchJob> {
  const out: Partial<BatchJob> = {};
  const int = (v: unknown, max: number) => (typeof v === "number" && Number.isInteger(v) && v > 0 ? Math.min(v, max) : 0);
  const eff = int(r.effectiveConcurrency, concurrency);
  if (eff && eff < concurrency) out.effectiveConcurrency = eff;
  const backoff = int(r.backoffLevel, 30);
  if (backoff) out.backoffLevel = backoff;
  const atOne = int(r.rateLimitsAtOne, 1000);
  if (atOne) out.rateLimitsAtOne = atOne;
  const rt = triesOf(r.rateTries);
  if (rt) out.rateTries = rt;
  const tt = triesOf(r.transientTries);
  if (tt) out.transientTries = tt;
  return out;
}

const LIMITER_KEYS = ["effectiveConcurrency", "backoffLevel", "rateLimitsAtOne", "rateTries", "transientTries"] as const;

/** What a write expects the stored job (raw, as read) to be: that very job, as its last run left it. */
export function guardOf(raw: unknown): JobGuard {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  return { jobId: r && typeof r.jobId === "string" ? r.jobId : null, runId: r && typeof r.runId === "string" ? r.runId : null };
}

class FatalStop extends Error {}
class PauseStop extends Error {}

const abortError = () => {
  const e = new Error("aborted");
  e.name = "AbortError";
  return e;
};

const isAbort = (err: unknown) => err instanceof Error && err.name === "AbortError";

/**
 * Everything one run of a job changes, kept together: a run that was stopped or replaced (another word list opened,
 * progress replaced, a new job started) only ever touches its own counts, never the next run's.
 */
interface RunState {
  gen: number;
  job: BatchJob;
  ctrl: AbortController;
  release: BatchLock;
  /** The lock was lost (another tab took the job over): nothing more is written. */
  lost: boolean;
  currentConcurrency: number;
  aiInFlight: number;
  /** Bumped once per rate-limit window (the first 429 of it). */
  rateLimitEpoch: number;
  /** Rate-limit windows in a row (no calm call between): the exponential wait's step. */
  backoffLevel: number;
  /** Windows in a row that began with the concurrency already at 1. */
  rateLimitsAtOne: number;
  consecutiveOk: number;
  consecutiveCacheWriteFails: number;
  cooldownUntil: number;
  waiters: (() => void)[];
  pending: { item: ExplanationBatchItem; cached: boolean }[];
  finished: { id: string; failure?: BatchFailure; missing?: boolean }[];
  lastCommitAt: number;
  commitChain: Promise<boolean>;
  stopReason: { kind: "pause" | "cancel" | "fatal"; message?: string } | null;
  rateTries: Map<string, number>;
  transientTries: Map<string, number>;
}

const SAVE_FAILED = "保存失败：卡片内容或任务进度没能写入本地数据库（空间不足或被浏览器拒绝）。已暂停，可导出备份后重试。";
const LOCK_LOST = "另一个标签页接管了这个批量任务，本页已停止（不会再调用 AI 或写入进度）。";
const RENAMED = "讲解期间这个词被改了拼写，请重试";
const TARGET_CHANGED = "AI 接口或模型已更改，已暂停。继续时会改用新的设置。";
/** The AI the learner confirmed the estimate for is not the one set now: the job is not started. */
export const TARGET_MISMATCH = "AI 接口或模型已更改，请重新核对预估费用后再开始";
const AI_NOT_READY = "AI 接口未配置，请先在「我的 → AI 接口」里设置";

/** The batch engine: one job at a time (for the open word list). */
export function createBatchExplainer(deps: BatchDeps) {
  /** The job shown (the running one, or the one read back). */
  let job: BatchJob | null = null;
  let run: RunState | null = null;
  let lockedElsewhere = false;
  let runGen = 0;
  let cacheWriteFailed = 0;

  const listeners = new Set<() => void>();
  let snap: BatchSnapshot = { job: null, running: false, currentConcurrency: DEFAULT_CONCURRENCY, inFlight: 0, cooldownUntil: 0, cacheWriteFailed: 0, lockedElsewhere: false };
  let notifyTimer: ReturnType<typeof setTimeout> | null = null;
  let lastNotify = 0;
  /** The concurrency the shown job would go on with (as its last checkpoint left it). */
  const idleConcurrency = () => clampConcurrency(job?.effectiveConcurrency ?? job?.concurrency ?? DEFAULT_CONCURRENCY);
  const makeSnap = (): BatchSnapshot => ({
    job: job ? { ...job, stats: { ...job.stats } } : null,
    running: run !== null,
    currentConcurrency: run?.currentConcurrency ?? idleConcurrency(),
    inFlight: run?.aiInFlight ?? 0,
    cooldownUntil: run ? (run.cooldownUntil > deps.now() ? run.cooldownUntil : 0) : (job?.cooldownUntil ?? 0) > deps.now() ? job!.cooldownUntil! : 0,
    cacheWriteFailed,
    lockedElsewhere,
  });
  /** Tell the UI: at once for a change of state, otherwise at most every SNAPSHOT_THROTTLE_MS. */
  const notify = (now = false) => {
    const fire = () => {
      notifyTimer = null;
      lastNotify = deps.now();
      snap = makeSnap();
      listeners.forEach((l) => l());
    };
    if (now) {
      if (notifyTimer) clearTimeout(notifyTimer);
      fire();
      return;
    }
    if (notifyTimer) return;
    const wait = Math.max(0, SNAPSHOT_THROTTLE_MS - (deps.now() - lastNotify));
    if (wait === 0) fire();
    else notifyTimer = setTimeout(fire, wait);
  };

  const wake = (rs: RunState) => {
    const w = rs.waiters;
    rs.waiters = [];
    w.forEach((f) => f());
  };

  /** Whether `rs` is no longer the run that may write (stopped, replaced, word list left, progress replaced). */
  const stale = (rs: RunState) => rs !== run || rs.gen !== runGen || deps.datasetId() !== rs.job.datasetId || deps.replacedAt() !== rs.job.replacedAt;

  /** The lock of `rs` is gone (taken over by another tab): the run stops at once and writes nothing more. */
  function lockLost(rs: RunState): boolean {
    if (rs.lost) return true;
    if (!rs.release.isHeld || rs.release.isHeld()) return false;
    onLockLost(rs);
    return true;
  }
  function onLockLost(rs: RunState) {
    if (rs.lost) return;
    rs.lost = true;
    stop(rs, { kind: "pause", message: LOCK_LOST });
    if (rs === run) notify(true);
  }
  /** A run that lost its lock ends here: shown paused, nothing written. */
  function finishLost(rs: RunState) {
    if (run !== rs) return;
    run = null;
    runGen++;
    rs.job.status = "paused";
    rs.job.pauseReason = LOCK_LOST;
    job = rs.job;
    rs.release();
    notify(true);
  }

  /** Wait for an AI call slot of this run: under its current concurrency and past any cooldown. */
  async function acquireSlot(rs: RunState, signal: AbortSignal) {
    for (;;) {
      if (signal.aborted || stale(rs) || lockLost(rs)) throw abortError();
      const wait = rs.cooldownUntil - deps.now();
      if (wait > 0) {
        await deps.sleep(Math.min(wait, 1000), signal);
        continue;
      }
      if (rs.aiInFlight < rs.currentConcurrency) {
        rs.aiInFlight++;
        return;
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          signal.removeEventListener("abort", done);
          resolve();
        };
        rs.waiters.push(done);
        signal.addEventListener("abort", done);
      });
    }
  }
  const releaseSlot = (rs: RunState) => {
    rs.aiInFlight = Math.max(0, rs.aiInFlight - 1);
    wake(rs);
  };

  /** A rate-limit wait set: kept with the job and shown at once. True when it set or moved the wait on. */
  const setCooldown = (rs: RunState, until: number): boolean => {
    const moved = until > rs.cooldownUntil;
    rs.cooldownUntil = Math.max(rs.cooldownUntil, until);
    rs.job.cooldownUntil = rs.cooldownUntil;
    notify(true);
    return moved;
  };

  /** Put the run's rate-limit state (and its cooldown) into `j`, as a checkpoint keeps it. */
  function writeLimiter(rs: RunState, j: BatchJob) {
    for (const k of LIMITER_KEYS) delete j[k];
    Object.assign(
      j,
      limiterOf(
        {
          effectiveConcurrency: rs.currentConcurrency,
          backoffLevel: rs.backoffLevel,
          rateLimitsAtOne: rs.rateLimitsAtOne,
          rateTries: Object.fromEntries(rs.rateTries),
          transientTries: Object.fromEntries(rs.transientTries),
        },
        clampConcurrency(j.concurrency),
      ),
    );
    if (rs.cooldownUntil > deps.now()) j.cooldownUntil = rs.cooldownUntil;
    else delete j.cooldownUntil;
  }

  /**
   * The job after a batch and the words ended (a copy: the run's job takes it only once it is kept). `plans`: what
   * the batch did to each word's card.
   */
  function jobAfter(
    rs: RunState,
    batch: { item: ExplanationBatchItem; cached: boolean }[],
    ends: { id: string; failure?: BatchFailure; missing?: boolean }[],
    plans: Map<string, AddPlan | null | "renamed">,
    doneIds: Set<string>,
  ): BatchJob {
    const j = structuredClone(rs.job);
    const st = j.stats;
    for (const { item, cached } of batch) {
      const plan = plans.get(item.id);
      doneIds.add(item.id);
      if (cached) st.cachedWords++;
      else st.aiCalledWords++;
      if (plan === "renamed") {
        // explained for its old spelling: nothing written, listed to be done again with the new one
        j.failed[item.id] = { word: deps.wordOf(item.id) ?? item.shown.w, reason: RENAMED };
        continue;
      }
      st.done++;
      if (!plan) {
        st.skippedWords++;
        st.missing++;
      } else {
        if (plan.added > 0) st.updatedWords++;
        else st.skippedWords++;
        st.itemsAdded += plan.added;
        st.itemsSkippedDuplicate += plan.alreadyPresent;
        st.itemsSkippedFull += plan.skippedFull;
      }
    }
    for (const f of ends) {
      doneIds.add(f.id);
      if (f.failure) j.failed[f.id] = f.failure;
      else if (f.missing) {
        st.done++;
        st.skippedWords++;
        st.missing++;
      }
    }
    if (doneIds.size) j.queue = j.queue.filter((id) => !doneIds.has(id));
    j.updatedAt = deps.now();
    // the retry counts kept are those of the words still to do
    const tries = { rate: new Map(rs.rateTries), transient: new Map(rs.transientTries) };
    for (const id of doneIds) {
      tries.rate.delete(id);
      tries.transient.delete(id);
    }
    writeLimiter({ ...rs, rateTries: tries.rate, transientTries: tries.transient }, j);
    return j;
  }

  /**
   * Put what is ready on the cards and keep it with the job (one write, one at a time). The run's job takes the new
   * counts only once that write went through; a write that failed leaves the words to the next one, a write refused
   * (another tab holds the job now) stops the run at once.
   */
  function commitNow(rs: RunState): Promise<boolean> {
    const go = async () => {
      if (rs.gen !== runGen) return true;
      // another tab holds the job now: its checkpoint is not overwritten
      if (lockLost(rs)) return false;
      const j = rs.job;
      if (deps.datasetId() !== j.datasetId || deps.replacedAt() !== j.replacedAt) return false;
      const batch = rs.pending;
      rs.pending = [];
      const ends = rs.finished;
      rs.finished = [];
      rs.lastCommitAt = deps.now();
      const doneIds = new Set<string>();
      let next: BatchJob | null = null;
      const finish = (plans: Map<string, AddPlan | null | "renamed">) => (next = jobAfter(rs, batch, ends, plans, doneIds));
      const guard: JobGuard = { jobId: j.jobId, runId: j.runId ?? null };
      const out = batch.length
        ? await deps.commitBatch(
            batch.map((b) => b.item),
            new Set(j.kinds),
            finish,
            guard,
          )
        : await deps.commit(finish(new Map()), guard);
      const kept: BatchJob | null = out === "ok" ? next : null;
      if (kept) {
        // the run's job is the very object the run holds: it takes the kept copy's fields
        for (const k of Object.keys(j) as (keyof BatchJob)[]) if (!(k in kept)) delete j[k];
        Object.assign(j, kept);
        for (const id of doneIds) {
          rs.rateTries.delete(id);
          rs.transientTries.delete(id);
        }
        // a wait set while the write was under way stays
        if (rs.cooldownUntil > deps.now()) j.cooldownUntil = rs.cooldownUntil;
      } else if (out === "rejected") {
        // another tab took the job over: nothing of this write was kept, and this run stops (Web Locks or not)
        onLockLost(rs);
      } else {
        // not kept: the words go with the next write
        rs.pending = [...batch, ...rs.pending];
        rs.finished = [...ends, ...rs.finished];
      }
      if (rs.gen === runGen) notify();
      return !!kept;
    };
    const op = rs.commitChain.then(go, go);
    rs.commitChain = op.catch(() => false);
    return op;
  }

  async function maybeCommit(rs: RunState, force = false) {
    if (!force && rs.pending.length + rs.finished.length < COMMIT_EVERY && deps.now() - rs.lastCommitAt < COMMIT_INTERVAL_MS) return;
    const ok = await commitNow(rs);
    if (!ok && !stale(rs) && !rs.lost) stop(rs, { kind: "fatal", message: SAVE_FAILED });
  }

  /** Keep a rate-limit wait just set with the job (in turn with the other writes; a failed write stops the run). */
  function persistCooldown(rs: RunState) {
    if (rs.lost || stale(rs)) return;
    void maybeCommit(rs, true).catch(() => {
      if (!stale(rs) && !rs.lost) stop(rs, { kind: "fatal", message: SAVE_FAILED });
    });
  }

  function stop(rs: RunState, reason: { kind: "pause" | "cancel" | "fatal"; message?: string }) {
    if (!rs.stopReason || reason.kind === "cancel" || (rs.stopReason.kind === "pause" && reason.kind === "fatal")) rs.stopReason = reason;
    rs.ctrl.abort();
    wake(rs);
  }

  async function loadEntryWithRetry(rs: RunState, id: string, signal: AbortSignal): Promise<Entry | null | "failed"> {
    for (let i = 1; ; i++) {
      if (signal.aborted || stale(rs)) throw abortError();
      try {
        return await deps.loadEntry(id);
      } catch {
        if (i >= MAX_ENTRY_LOAD_TRIES) return "failed";
        await deps.sleep(500 * i, signal);
      }
    }
  }

  async function processWord(rs: RunState, id: string, signal: AbortSignal) {
    const j = rs.job;
    const target = { provider: j.provider, model: j.model };
    const check = () => {
      if (signal.aborted || stale(rs)) throw abortError();
    };
    const entry = await loadEntryWithRetry(rs, id, signal);
    check();
    if (entry === "failed") {
      rs.finished.push({ id, failure: { word: deps.wordOf(id) ?? id, reason: "词条加载失败（网络或数据文件异常）" } });
      return;
    }
    if (!entry) {
      rs.finished.push({ id, missing: true });
      return;
    }
    const key = explainCacheKey(entry.id, entry.w);
    const read = await deps.cacheGetMany([key]);
    check();
    if (!read.ok) throw new FatalStop("本机的讲解缓存读取失败，为避免重复付费调用 AI 已暂停。请刷新页面后继续。");
    const saved = readSavedExplanation(read.values.get(key));
    if (saved) {
      rs.pending.push({ item: { id, shown: entry, data: saved.data }, cached: true });
      return;
    }
    for (;;) {
      const changed = (): FatalStop | PauseStop | null => {
        const ai = deps.aiTarget();
        if (!ai.ready) return new FatalStop("AI 接口未配置或已被关闭，已暂停。请在「我的 → AI 接口」里设置后继续。");
        if (ai.provider !== target.provider || ai.model !== target.model) return new PauseStop(TARGET_CHANGED);
        return null;
      };
      const before = changed();
      if (before) throw before;
      await acquireSlot(rs, signal);
      if (lockLost(rs)) {
        releaseSlot(rs);
        throw abortError();
      }
      // the settings may have changed while this word waited for its slot or a cooldown: stop the run before the slot
      // is let go (a word queued for it must not start a call either)
      const after = changed();
      if (after) {
        stop(rs, { kind: after instanceof FatalStop ? "fatal" : "pause", message: after.message });
        releaseSlot(rs);
        throw after;
      }
      const epoch = rs.rateLimitEpoch;
      let data: WordExplanation;
      try {
        data = await deps.explain(entry, signal, target);
      } catch (err) {
        // the slot is let go only once the run is stopped or its wait set: a word queued for it must not start a call
        const kind = classifyBatchError(err, signal);
        if (kind === "abort" || signal.aborted || stale(rs)) {
          releaseSlot(rs);
          throw abortError();
        }
        const message = (err as Error)?.message || "生成失败";
        const halt = (e: FatalStop | PauseStop): never => {
          stop(rs, { kind: e instanceof FatalStop ? "fatal" : "pause", message: e.message });
          releaseSlot(rs);
          throw e;
        };
        // the settings changed between the check and the request: nothing was sent
        if ((err as AiError)?.code === AI_ERROR_CODES.targetChanged) halt(changed() ?? new PauseStop(TARGET_CHANGED));
        if (kind === "fatal") halt(new FatalStop(`AI 服务拒绝了请求，已暂停整批：${message}`));
        if (kind === "rate_limit") {
          const asked = (err as AiError)?.retryAfterMs;
          let waitMoved = false;
          // counted first: the checkpoint the wait is kept with carries it (a reload does not give a fresh budget)
          const n = (rs.rateTries.get(id) ?? 0) + 1;
          rs.rateTries.set(id, n);
          const exhausted = n >= MAX_RATE_LIMIT_TRIES;
          if (epoch === rs.rateLimitEpoch) {
            // the first 429 of a window: halve once, wait one step longer than the window before
            const wasAtOne = rs.currentConcurrency === MIN_CONCURRENCY;
            rs.rateLimitEpoch++;
            rs.backoffLevel++;
            rs.currentConcurrency = Math.max(MIN_CONCURRENCY, Math.floor(rs.currentConcurrency / 2));
            rs.consecutiveOk = 0;
            if (wasAtOne && ++rs.rateLimitsAtOne >= MAX_RATE_LIMITS_AT_ONE)
              halt(new FatalStop(`AI 服务持续限流（并发已降到 1 仍连续 ${MAX_RATE_LIMITS_AT_ONE} 次 429），已暂停，请稍后再继续。`));
            if (!(typeof asked === "number" && asked > LONG_COOLDOWN_MS)) {
              const wait =
                typeof asked === "number" && asked > 0
                  ? Math.max(500, asked)
                  : Math.min(60_000, 1000 * 2 ** (rs.backoffLevel - 1)) + Math.floor(deps.random() * 250);
              setCooldown(rs, deps.now() + wait);
              waitMoved = true;
            }
          } else if (typeof asked === "number" && asked > 0 && asked <= LONG_COOLDOWN_MS) {
            // more 429 of the same window: the wait it set holds (longer when asked)
            waitMoved = setCooldown(rs, deps.now() + Math.max(500, asked));
          }
          if (typeof asked === "number" && asked > LONG_COOLDOWN_MS) {
            setCooldown(rs, deps.now() + asked);
            halt(new PauseStop(`AI 服务要求等待约 ${Math.ceil(asked / 60_000)} 分钟后再请求，已暂停，到时可继续。`));
          }
          // (a stop above leaves the word to do, its count kept.) Out of tries: listed as failed
          if (exhausted) rs.finished.push({ id, failure: { word: entry.w, reason: `多次被限流（429）：${message}` } });
          // the wait (and the lowered concurrency, the retry count) is kept with the job now: a reload meanwhile still
          // waits it out, at the speed it had come down to
          if (waitMoved || exhausted) persistCooldown(rs);
          releaseSlot(rs);
          if (exhausted) return;
          continue;
        }
        releaseSlot(rs);
        const n = (rs.transientTries.get(id) ?? 0) + 1;
        rs.transientTries.set(id, n);
        if (n >= MAX_TRANSIENT_TRIES) {
          rs.finished.push({ id, failure: { word: entry.w, reason: message } });
          return;
        }
        await deps.sleep(1000 * 2 ** (n - 1), signal);
        check();
        continue;
      }
      releaseSlot(rs);
      // an answer already got (paid for) is kept when the run is paused or stopped meanwhile (it goes on the cards with
      // the run's last write); not after a cancel, a takeover by another tab, or once this run is not the current one
      const keep = () => {
        if (stale(rs) || rs.lost || (signal.aborted && rs.stopReason?.kind === "cancel")) throw abortError();
      };
      keep();
      // the word was renamed or deleted while it was explained: the answer is not for it any more
      const now = await deps.loadEntry(id).catch(() => entry);
      keep();
      if (!now || now.w !== entry.w) {
        if (!now) rs.finished.push({ id, missing: true });
        else rs.finished.push({ id, failure: { word: now.w, reason: "讲解期间这个词被改了拼写，请重试" } });
        return;
      }
      const kept = await deps.cachePut(key, { at: deps.now(), provider: target.provider, model: target.model, data });
      keep();
      if (kept) rs.consecutiveCacheWriteFails = 0;
      else {
        cacheWriteFailed++;
        rs.consecutiveCacheWriteFails++;
        notify(true);
        if (rs.consecutiveCacheWriteFails >= CACHE_WRITE_FAILS_TO_PAUSE) {
          rs.pending.push({ item: { id, shown: entry, data }, cached: false });
          throw new FatalStop("讲解缓存连续写入失败（本机存储空间不足或被拒绝），已暂停，避免重复付费。");
        }
      }
      if (epoch === rs.rateLimitEpoch) {
        // a calm call of the current window: the backoff starts over, and the concurrency goes up again bit by bit
        rs.backoffLevel = 0;
        rs.rateLimitsAtOne = 0;
        rs.consecutiveOk++;
        if (rs.currentConcurrency < j.concurrency && rs.consecutiveOk >= Math.max(4, rs.currentConcurrency * 2)) {
          rs.currentConcurrency++;
          rs.consecutiveOk = 0;
          wake(rs);
        }
      }
      rs.pending.push({ item: { id, shown: entry, data }, cached: false });
      return;
    }
  }

  /** Run the job's queue with up to MAX_CONCURRENCY workers (AI calls limited by the run's current concurrency). */
  async function runLoop(rs: RunState) {
    const j = rs.job;
    const todo = [...j.queue];
    let next = 0;
    const signal = rs.ctrl.signal;
    let sinceYield = 0;
    const worker = async () => {
      while (!signal.aborted && !stale(rs)) {
        const id = todo[next++];
        if (id === undefined) return;
        try {
          await processWord(rs, id, signal);
        } catch (err) {
          if (stale(rs)) return;
          if (err instanceof FatalStop) stop(rs, { kind: "fatal", message: err.message });
          else if (err instanceof PauseStop) stop(rs, { kind: "pause", message: err.message });
          else if (!isAbort(err)) rs.finished.push({ id, failure: { word: deps.wordOf(id) ?? id, reason: (err as Error)?.message || "未知错误" } });
          if (signal.aborted) return;
        }
        // cached words go fast: let the page breathe now and then
        if (++sinceYield % 25 === 0) await deps.sleep(0);
        if (stale(rs) || rs.lost) return;
        await maybeCommit(rs);
        notify();
      }
    };
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));
    if (rs.lost) return finishLost(rs);
    if (stale(rs)) return;
    // what is ready goes on the cards first, then the job's end state is kept
    const applied = await commitNow(rs);
    if (rs.lost) return finishLost(rs);
    if (stale(rs)) return;
    const reason = !applied && rs.stopReason?.kind !== "cancel" ? { kind: "fatal" as const, message: SAVE_FAILED } : rs.stopReason;
    if (reason?.kind === "cancel") j.status = "cancelled";
    else if (reason) {
      j.status = "paused";
      j.pauseReason = reason.message ?? "已暂停";
    } else if (j.queue.length) {
      j.status = "paused";
      j.pauseReason = "部分词尚未处理，可继续";
    } else {
      j.status = "done";
      delete j.pauseReason;
    }
    const kept = await commitNow(rs);
    if (rs.lost) return finishLost(rs);
    if (stale(rs)) return;
    if (!kept && j.status !== "cancelled") {
      j.status = "paused";
      j.pauseReason = "保存失败：任务进度没能写入本地数据库（空间不足或被浏览器拒绝）。可导出备份后重试。";
    }
    run = null;
    rs.release();
    notify(true);
  }

  /** Checks before taking the lock: the word list read back, the AI set up. */
  async function precheck(ds: string): Promise<string | null> {
    if (!(await deps.waitReady(ds))) return "卡片数据还没准备好（或读取失败），请稍后再试";
    if (!deps.aiTarget().ready) return AI_NOT_READY;
    return null;
  }

  /** The lock of the word list's jobs, or null (and said) when another tab holds it. */
  async function lock(ds: string): Promise<BatchLock | null> {
    const rel = await deps.acquireLock(ds);
    lockedElsewhere = !rel;
    if (!rel) notify(true);
    return rel;
  }

  /**
   * With the lock held: the job as kept now (another tab may have moved it on, cleared it or replaced it since this
   * tab read it). `error` when it cannot be used: the lock is then released.
   */
  async function latestJob(ds: string, rel: () => void): Promise<{ job: BatchJob; guard: JobGuard } | { error: string }> {
    const r = await deps.loadJob(ds);
    if (!r.ok) {
      rel();
      return { error: "任务记录读取失败，请稍后再试" };
    }
    const latest = sanitizeBatchJob(r.job, ds);
    if (!latest || (job && job.datasetId === ds && latest.jobId !== job.jobId)) {
      rel();
      job = latest && latest.replacedAt === deps.replacedAt() ? latest : null;
      notify(true);
      return { error: "这个任务已在另一个标签页被清除或替换" };
    }
    if (latest.replacedAt !== deps.replacedAt()) {
      // from before a reset or an import: its words and counts are not for this data
      await deps.deleteJob(ds, guardOf(r.job));
      rel();
      job = null;
      notify(true);
      return { error: "学习数据已被导入或重置，旧任务已作废" };
    }
    return { job: latest, guard: guardOf(r.job) };
  }

  /**
   * Run `j` in this tab (the lock held: `rel` releases it). `expect`: what the stored job is now (read with the lock
   * held): the first write is refused when another tab changed it since.
   */
  async function launch(
    j: BatchJob,
    rel: BatchLock,
    expect: JobGuard,
    expectedTarget?: { provider: string; model: string },
  ): Promise<{ ok: true } | { ok: false; error: string; targetChanged?: boolean }> {
    if (run) {
      rel();
      return { ok: false, error: "已有任务在运行" };
    }
    if (deps.datasetId() !== j.datasetId || deps.replacedAt() !== j.replacedAt) {
      rel();
      return { ok: false, error: "学习数据或词库已变化，任务未开始" };
    }
    // the AI as set now (it may have changed while the lock and the job were read): set up, and the one confirmed
    const ai = deps.aiTarget();
    if (!ai.ready) {
      rel();
      return { ok: false, error: AI_NOT_READY };
    }
    if (expectedTarget && (ai.provider !== expectedTarget.provider || ai.model !== expectedTarget.model)) {
      rel();
      return { ok: false, error: TARGET_MISMATCH, targetChanged: true };
    }
    if (j.provider !== ai.provider || j.model !== ai.model) {
      // another AI: the rate limiting of the old one does not carry over
      for (const k of LIMITER_KEYS) delete j[k];
      delete j.cooldownUntil;
    }
    j.provider = ai.provider;
    j.model = ai.model;
    j.status = "running";
    j.runId = `br-${deps.now().toString(36)}${Math.floor(deps.random() * 1e9).toString(36)}${(++runGen).toString(36)}`;
    delete j.pauseReason;
    const rs: RunState = {
      gen: runGen,
      job: j,
      ctrl: new AbortController(),
      release: rel,
      lost: false,
      // as the last checkpoint left it (a reload does not start over at full speed)
      currentConcurrency: Math.min(clampConcurrency(j.concurrency), clampConcurrency(j.effectiveConcurrency ?? j.concurrency)),
      aiInFlight: 0,
      rateLimitEpoch: 0,
      backoffLevel: j.backoffLevel ?? 0,
      rateLimitsAtOne: j.rateLimitsAtOne ?? 0,
      consecutiveOk: 0,
      consecutiveCacheWriteFails: 0,
      cooldownUntil: j.cooldownUntil ?? 0,
      waiters: [],
      pending: [],
      finished: [],
      lastCommitAt: deps.now(),
      commitChain: Promise.resolve(true),
      stopReason: null,
      rateTries: new Map(Object.entries(j.rateTries ?? {})),
      transientTries: new Map(Object.entries(j.transientTries ?? {})),
    };
    run = rs;
    job = j;
    lockedElsewhere = false;
    rel.onLost?.(() => onLockLost(rs));
    // the job is kept before the first call: a reload finds it even if nothing is done yet
    const saved = await deps.commit(j, expect);
    if (rs !== run) return { ok: false, error: "任务已被替换" };
    if (saved !== "ok" || rs.lost) {
      const lost = rs.lost || saved === "rejected" || lockLost(rs);
      rs.lost = rs.lost || lost;
      j.status = "paused";
      j.pauseReason = lost ? LOCK_LOST : "任务没能保存到本地数据库（空间不足或被浏览器拒绝），未开始。";
      run = null;
      runGen++;
      rel();
      notify(true);
      return { ok: false, error: j.pauseReason };
    }
    notify(true);
    void runLoop(rs);
    return { ok: true };
  }

  return {
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    getSnapshot: () => snap,

    /** What a batch of these words would do: the words kept (at most MAX_BATCH_WORDS) and how many are explained already. */
    async inspect(selected: readonly string[]): Promise<BatchPreflight> {
      const truncatedFrom = selected.length > MAX_BATCH_WORDS ? selected.length : undefined;
      const ids = [...new Set(selected)].filter((id) => deps.wordOf(id) !== undefined).slice(0, MAX_BATCH_WORDS);
      ids.sort((a, b) => deps.orderOf(a) - deps.orderOf(b));
      const keys = ids.map((id) => explainCacheKey(id, deps.wordOf(id)!));
      const read = await deps.cacheGetMany(keys);
      let cached = 0;
      if (read.ok) for (const k of keys) if (readSavedExplanation(read.values.get(k))) cached++;
      return { ids, total: ids.length, ...(truncatedFrom ? { truncatedFrom } : {}), cached, uncached: ids.length - cached, cacheError: !read.ok };
    },

    /** Start a new job for these words (a finished or stopped job of the word list is replaced). */
    /**
     * Start a new job for these words (a finished or stopped job of the word list is replaced). `expectedJobId`: the
     * job the learner saw when confirming (null: none): an unfinished one another tab made meanwhile is not replaced.
     */
    /**
     * `expectedTarget`: the AI the learner confirmed the estimate for: when the one set by the time the job would start
     * is another (or none), nothing starts (`targetChanged`) and the estimate is to be checked again.
     */
    async start(opts: {
      ids: readonly string[];
      kinds: readonly CardKind[];
      concurrency: number;
      truncatedFrom?: number;
      expectedJobId?: string | null;
      expectedTarget?: { provider: string; model: string };
    }): Promise<{ ok: true } | { ok: false; error: string; targetChanged?: boolean }> {
      if (run) return { ok: false as const, error: "已有任务在运行" };
      const kinds = ALL_CARD_KINDS.filter((k) => opts.kinds.includes(k));
      if (!kinds.length) return { ok: false as const, error: "请至少选择一个栏目" };
      const ids = [...new Set(opts.ids)].slice(0, MAX_BATCH_WORDS);
      if (!ids.length) return { ok: false as const, error: "没有要处理的词" };
      const ds = deps.datasetId();
      const bad = await precheck(ds);
      if (bad) return { ok: false as const, error: bad };
      const rel = await lock(ds);
      if (!rel) return { ok: false as const, error: "另一个标签页正在运行批量讲解任务" };
      if (deps.datasetId() !== ds) {
        rel();
        return { ok: false as const, error: "切换了词库，任务未开始" };
      }
      // the job kept now (with the lock held): another tab may have made one since the learner confirmed
      const stored = await deps.loadJob(ds);
      if (!stored.ok) {
        rel();
        return { ok: false as const, error: "任务记录读取失败，请稍后再试" };
      }
      const cur = sanitizeBatchJob(stored.job, ds);
      const unfinished = !!cur && cur.replacedAt === deps.replacedAt() && cur.status !== "done" && cur.queue.length > 0;
      if (unfinished && opts.expectedJobId !== undefined && cur!.jobId !== opts.expectedJobId) {
        rel();
        job = cur;
        notify(true);
        return { ok: false as const, error: "另一个标签页刚建立了未完成的批量任务（已刷新显示），请查看后再决定是否开始新任务" };
      }
      const ai = deps.aiTarget();
      if (!ai.ready) {
        rel();
        return { ok: false as const, error: AI_NOT_READY };
      }
      if (opts.expectedTarget && (ai.provider !== opts.expectedTarget.provider || ai.model !== opts.expectedTarget.model)) {
        rel();
        return { ok: false as const, error: TARGET_MISMATCH, targetChanged: true };
      }
      const now = deps.now();
      const fresh: BatchJob = {
        v: 1,
        jobId: `bj-${now.toString(36)}${Math.floor(deps.random() * 1e6).toString(36)}`,
        datasetId: ds,
        createdAt: now,
        updatedAt: now,
        kinds,
        concurrency: clampConcurrency(opts.concurrency),
        provider: ai.provider,
        model: ai.model,
        replacedAt: deps.replacedAt(),
        total: ids.length,
        ...(opts.truncatedFrom ? { truncatedFrom: opts.truncatedFrom } : {}),
        queue: ids,
        failed: {},
        stats: emptyStats(),
        status: "paused",
      };
      cacheWriteFailed = 0;
      return launch(fresh, rel, guardOf(stored.job), opts.expectedTarget);
    },

    /** Continue the job (paused, interrupted by a reload, or cancelled with words left), as kept now. */
    async resume(): Promise<{ ok: true } | { ok: false; error: string }> {
      if (run) return { ok: true };
      const ds = job?.datasetId ?? deps.datasetId();
      if (ds !== deps.datasetId()) return { ok: false, error: "切换了词库，任务未开始" };
      const bad = await precheck(ds);
      if (bad) return { ok: false, error: bad };
      const rel = await lock(ds);
      if (!rel) return { ok: false, error: "另一个标签页正在运行批量讲解任务" };
      const latest = await latestJob(ds, rel);
      if ("error" in latest) return { ok: false, error: latest.error };
      return launch(latest.job, rel, latest.guard);
    },

    pause() {
      if (run) stop(run, { kind: "pause", message: "已手动暂停" });
    },

    /** Stop: what is done stays on the cards; the rest is not done. */
    async cancel() {
      if (run) {
        stop(run, { kind: "cancel" });
        return;
      }
      if (!job) return;
      const ds = job.datasetId;
      const rel = await lock(ds);
      if (!rel) return;
      const latest = await latestJob(ds, rel);
      if ("error" in latest) return;
      const j = latest.job;
      j.status = "cancelled";
      j.updatedAt = deps.now();
      const ok = (await deps.commit(j, latest.guard)) === "ok";
      rel();
      if (ok && !run) job = j;
      notify(true);
    },

    /** Put the failed words back in the queue (counts and what is done stay) and run them. */
    async retryFailed(): Promise<{ ok: true } | { ok: false; error: string }> {
      if (run) return { ok: false, error: "任务正在运行" };
      if (!job) return { ok: false, error: "没有任务" };
      const ds = job.datasetId;
      if (ds !== deps.datasetId()) return { ok: false, error: "切换了词库，任务未开始" };
      const bad = await precheck(ds);
      if (bad) return { ok: false, error: bad };
      const rel = await lock(ds);
      if (!rel) return { ok: false, error: "另一个标签页正在运行批量讲解任务" };
      const latest = await latestJob(ds, rel);
      if ("error" in latest) return { ok: false, error: latest.error };
      const j = latest.job;
      const ids = Object.keys(j.failed);
      if (!ids.length) {
        rel();
        job = j;
        notify(true);
        return { ok: false, error: "没有失败的词" };
      }
      j.queue = [...j.queue.filter((id) => !j.failed[id]), ...ids];
      j.failed = {};
      return launch(j, rel, latest.guard);
    },

    /**
     * Forget the job this tab shows (what it put on the cards stays); not while another tab runs it, and not when
     * another tab made or replaced the job since (this tab then shows that one).
     */
    async clear() {
      if (run) return false;
      const ds = job?.datasetId ?? deps.datasetId();
      const seen = job && job.datasetId === ds ? job.jobId : null;
      const rel = await lock(ds);
      if (!rel) return false;
      const r = await deps.loadJob(ds);
      if (!r.ok) {
        rel();
        return false;
      }
      const latest = sanitizeBatchJob(r.job, ds);
      if (latest && latest.jobId !== seen && latest.replacedAt === deps.replacedAt()) {
        rel();
        if (!run) job = latest;
        notify(true);
        return false;
      }
      const ok = r.job ? await deps.deleteJob(ds, guardOf(r.job)) : true;
      rel();
      if (ok && !run) {
        job = null;
        cacheWriteFailed = 0;
      }
      notify(true);
      return ok;
    },

    /** Read the word list's job back (after a reload): a running one counts as paused. */
    async load(datasetId: string) {
      if (run) return job;
      const r = await deps.loadJob(datasetId);
      if (!r.ok || run || deps.datasetId() !== datasetId) return run ? job : null;
      let j = sanitizeBatchJob(r.job, datasetId);
      if (j && j.replacedAt !== deps.replacedAt()) {
        // from before a reset or an import (of this tab's data): dropped (that very job only)
        if (j.replacedAt < deps.replacedAt()) void deps.deleteJob(datasetId, guardOf(r.job));
        j = null;
      }
      // another job (or none): the cache warnings of the one shown before are not its
      if (!j || j.jobId !== job?.jobId) cacheWriteFailed = 0;
      job = j;
      notify(true);
      return job;
    },

    /** Progress was replaced, or another word list opened: a running job stops (nothing more is written) and is let go. */
    invalidate(reason: "dataset" | "replaced") {
      void reason;
      const rs = run;
      if (rs) {
        runGen++;
        run = null;
        rs.ctrl.abort();
        wake(rs);
        rs.release();
      }
      job = null;
      cacheWriteFailed = 0;
      notify(true);
    },

    /** Tests: AI calls of the running job under way now (the snapshot's count, unthrottled). */
    inFlight: () => run?.aiInFlight ?? 0,
    /** Tests and the UI: the AI concurrency in force now. */
    currentConcurrency: () => run?.currentConcurrency ?? idleConcurrency(),
    /** Wait for the job's last write (tests). */
    idle: async () => {
      for (let i = 0; i < 1000 && run; i++) await new Promise((r) => setTimeout(r, 1));
      const rs = run;
      if (rs) await rs.commitChain;
    },
  };
}

export type BatchExplainer = ReturnType<typeof createBatchExplainer>;

/* ---------- the app's own engine (a single one, so a job runs on while the deck page is left) ---------- */

const LEASE_TTL_MS = 15_000;
const LEASE_BEAT_MS = 5_000;
const LEASE_SETTLE_MS = 60;

/**
 * A lock across tabs kept in localStorage, for browsers without Web Locks: a lease with an owner token, renewed while
 * held and let go on release (or when the page goes away); a lease not renewed for LEASE_TTL_MS is free. Two tabs
 * taking it at once: each writes, waits a moment and reads back, and only the one whose token stayed has it. A lease
 * that cannot be written is not held. Once another tab took it over (this one slept past it) or renewing it fails, it
 * is lost: `isHeld` says so and `onLost` callbacks run.
 */
export async function acquireLeaseLock(
  name: string,
  env: { storage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null; now?: () => number; wait?: (ms: number) => Promise<void> } = {},
): Promise<BatchLock | null> {
  const storage = env.storage !== undefined ? env.storage : typeof localStorage !== "undefined" ? localStorage : null;
  // nothing shared between tabs to lock with: this tab alone
  if (!storage) return () => undefined;
  const now = env.now ?? Date.now;
  const wait = env.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const key = `fb2-lock:${name}`;
  const token = `${now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  const readLease = (): { owner: string; until: number } | null => {
    try {
      const v = JSON.parse(storage.getItem(key) ?? "null") as { owner?: unknown; until?: unknown } | null;
      return v && typeof v.owner === "string" && typeof v.until === "number" ? { owner: v.owner, until: v.until } : null;
    } catch {
      return null;
    }
  };
  const writeLease = () => {
    try {
      storage.setItem(key, JSON.stringify({ owner: token, until: now() + LEASE_TTL_MS }));
      return true;
    } catch {
      return false;
    }
  };
  const held = readLease();
  if (held && held.until > now()) return null;
  // localStorage refusing writes: no lease another tab could see, so none is held
  if (!writeLease()) return null;
  await wait(LEASE_SETTLE_MS);
  if (readLease()?.owner !== token) return null;
  let released = false;
  let lost = false;
  const lostCbs: (() => void)[] = [];
  const markLost = () => {
    if (lost || released) return;
    lost = true;
    clearInterval(beat);
    lostCbs.splice(0).forEach((f) => {
      try {
        f();
      } catch {
        /* a callback's own failure */
      }
    });
  };
  const beat = setInterval(() => {
    if (readLease()?.owner !== token || !writeLease()) markLost();
  }, LEASE_BEAT_MS);
  const onStorage = (e: StorageEvent) => {
    if (e.key === key && readLease()?.owner !== token) markLost();
  };
  const isHeld = () => {
    if (released || lost) return false;
    const cur = readLease();
    // another tab took it (this one slept past the lease), or it is gone
    if (cur?.owner !== token) {
      markLost();
      return false;
    }
    // ran out while this tab slept, and nobody took it: renewed
    if (cur.until <= now() && !writeLease()) {
      markLost();
      return false;
    }
    return true;
  };
  const release = Object.assign(
    () => {
      if (released) return;
      released = true;
      clearInterval(beat);
      if (readLease()?.owner === token) {
        try {
          storage.removeItem(key);
        } catch {
          /* the lease runs out by itself */
        }
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", release);
        window.removeEventListener("storage", onStorage);
      }
    },
    {
      isHeld,
      onLost: (cb: () => void) => {
        if (lost) cb();
        else if (!released) lostCbs.push(cb);
      },
    },
  );
  if (typeof window !== "undefined") {
    window.addEventListener("pagehide", release);
    window.addEventListener("storage", onStorage);
  }
  return release;
}

/** Web Locks where the browser has them (one job per word list across tabs); a localStorage lease otherwise. */
export async function acquireWebLock(name: string): Promise<BatchLock | null> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  if (!locks?.request) return acquireLeaseLock(name);
  return new Promise((resolve) => {
    let releaseLock: () => void = () => undefined;
    const held = new Promise<void>((r) => {
      releaseLock = r;
    });
    let settled = false;
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        settled = true;
        if (!lock) {
          resolve(null);
          return undefined;
        }
        resolve(() => releaseLock());
        return held;
      })
      .catch(() => {
        // Web Locks refused (an opaque origin, a policy): the lease instead
        if (!settled) void acquireLeaseLock(name).then(resolve);
      });
  });
}

/** The atlas the engine loads entries from (set by the deck page; the latest one is used). */
let atlasSource: Atlas | null = null;
export function setBatchAtlas(a: Atlas | null) {
  if (a) atlasSource = a;
}

/**
 * How the app's engine sees a word: atlas words from the atlas the deck page last set, own words from progress as it
 * is now (the atlas set may be an older copy, e.g. once the deck page is left, and miss a rename).
 */
export function liveWordAccess(atlas: () => Atlas | null, custom: () => Record<string, CustomWord> | undefined) {
  const own = (id: string) => (id.startsWith("u-") ? (custom()?.[id] ?? null) : undefined);
  return {
    wordOf(id: string): string | undefined {
      const c = own(id);
      if (c !== undefined) return c?.w;
      return atlas()?.byId.get(id)?.word;
    },
    orderOf: (id: string) => atlas()?.byId.get(id)?.order ?? Number.MAX_SAFE_INTEGER,
    async loadEntry(id: string): Promise<Entry | null> {
      const c = own(id);
      if (c !== undefined) return c ? customEntry(id, c) : null;
      const a = atlas();
      if (!a || !a.byId.has(id)) return null;
      return a.entry(id);
    },
  };
}

let appEngine: Promise<BatchExplainer> | null = null;

/** The engine used by the deck page (built on first use; wired to the store, the AI cache and the AI settings). */
export function getBatchExplainer(): Promise<BatchExplainer> {
  if (!appEngine) {
    appEngine = (async () => {
      const [{ cacheGetManyChecked, cachePut }, { getAiConfig, ready }, { explainWord }, { planExplanationBatch }, { store }, heavy, { buildExplainWordInput }] = await Promise.all([
        import("./cache"),
        import("./config"),
        import("./tasks/lexicon"),
        import("../store/decks"),
        import("../store/store"),
        import("../store/card-heavy"),
        import("./explain-cache"),
      ]);
      const sleep = (ms: number, signal?: AbortSignal) =>
        new Promise<void>((resolve) => {
          if (signal?.aborted) return resolve();
          const t = setTimeout(done, ms);
          function done() {
            clearTimeout(t);
            signal?.removeEventListener("abort", done);
            resolve();
          }
          signal?.addEventListener("abort", done);
        });
      const words = liveWordAccess(
        () => atlasSource,
        () => store.get().progress.custom,
      );
      const engine = createBatchExplainer({
        now: () => Date.now(),
        sleep,
        random: Math.random,
        datasetId: () => store.get().progress.datasetId,
        replacedAt: () => store.get().progress.replacedAt ?? 0,
        wordOf: words.wordOf,
        orderOf: words.orderOf,
        loadEntry: words.loadEntry,
        explain: (entry, signal, target) => explainWord(buildExplainWordInput(entry), signal, { expect: target }),
        cacheGetMany: (keys) => cacheGetManyChecked<unknown>(keys),
        cachePut: (key, value) => cachePut(key, value),
        aiTarget() {
          const cfg = getAiConfig();
          return { provider: cfg.text.provider, model: cfg.text.model, ready: ready.text(cfg) };
        },
        waitReady: (ds) => store.waitHydrated(ds),
        commitBatch: (batch, kinds, finish, guard) =>
          store.commitBatchWithJob(
            store.get().progress.datasetId,
            (p) => {
              const { next, plans } = planExplanationBatch(p, batch, kinds);
              return { next, job: finish(plans) };
            },
            guard,
          ),
        commit: (job, guard) => store.commitJob(job.datasetId, job, guard),
        // without IndexedDB nothing of a job is kept (commitJob then saves the cards to localStorage only):
        // there is no stored job to read or delete
        loadJob: async (ds) =>
          heavy.cardHeavyAvailable() ? (await heavy.cardHeavyBackend()).loadJob(ds) : { ok: true as const, job: null },
        deleteJob: async (ds, guard) => (heavy.cardHeavyAvailable() ? (await heavy.cardHeavyBackend()).deleteJob(ds, guard) : true),
        acquireLock: (ds) => acquireWebLock(`fb2-batch-explain:${ds}`),
      });
      store.onProgressReplaced((reason) => engine.invalidate(reason));
      return engine;
    })();
  }
  return appEngine;
}
