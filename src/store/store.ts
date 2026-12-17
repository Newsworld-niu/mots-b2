import { compactVocab, legacyCompletion, preserveLegacyScores, pruneDailyQueue } from "./daily";
import {
  JOURNAL, captureJourney, exclusiveJourney, matchesJourney, newerJourney, protectJourney, publish, rebaseMembership, replayEdits,
  readJournal, restoredSettings, restoreJourney, revision, withRevision,
  type JourneyGuard, type JourneyAction, type JourneyResult,
} from "./journey";
import { dayKey } from "./types";
import { useRef, useSyncExternalStore } from "react";
import { migrateAliases as migrateAliasesPure, type AliasMap } from "./aliases";
import { createBackupActions } from "./backup";
import { CUSTOM_EXPR_ID, CUSTOM_GRAM_ID } from "../lib/study-items-schema";
import { COMM_DECK_ID, parseCommCardLink } from "../lib/communication-schema";
import {
  canonicalJson,
  cleanupCommOrphans,
  cleanupCustomOrphans,
  customFieldValues,
  mergeCardStateDet,
  mergeCustomFields,
  mergeTabTombstones,
  purgeTombstonedCustomWords,
  withCustomFields,
} from "./custom-merge";
import {
  cardHeavyAvailable,
  cardHeavyBackend,
  cardHeavyKey,
  compactCardHeavyForLocalStorage,
  extractCardHeavy,
  readCardHeavyIndex,
  readCardHeavyFallbackRev,
  loadCardHeavyIo,
  stripCardHeavy,
  type CardHeavyCommitResult,
  type CardHeavyFields,
  type CardHeavyRecord,
  type CardHeavyRead,
  type CardHeavyIndex,
  type CardHeavyKind,
  type JobGuard,
  type StoredJob,
} from "./card-heavy";
import { isObj, sanitizeProgress, sanitizeSettings } from "./sanitize";
import {
  SETTINGS_KEY,
  compactProgressForLocalStorage,
  emptyProgress,
  markTombstone,
  clearTombstone,
  progressKey,
  sanitizeTombstones,
  syncFavorites,
  type Deck,
  type Progress,
  type CustomWord,
  type Settings,
  type State,
  type WordEdit,
} from "./types";
import {
  getHeavy,
  getSnapshotIdb,
  listSnapshotsIdb,
  mergeHeavy,
  putHeavy,
  putSnapshotIdb,
  type PutHeavyOptions,
} from "./vault";

export * from "./types";
export * from "./sanitize";

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

let journalText: string | null = null;
let journal = readJournal(null);
function currentJournal() {
  if (typeof localStorage === "undefined") return journal;
  const text = localStorage.getItem(JOURNAL);
  if (journalText !== text) {
    journal = readJournal(text);
    journalText = text;
  }
  return journal;
}

function loadSettings() {
  const raw = read(SETTINGS_KEY);
  try {
    return restoredSettings(raw, currentJournal());
  } catch (error) {
    console.warn("无法读取计划设置", error);
    return sanitizeSettings(raw);
  }
}

function recover(p: Progress) {
  try {
    return pruneDailyQueue(purgeTombstonedCustomWords(restoreJourney(p, currentJournal())));
  } catch (error) {
    console.warn("无法恢复旅程", error);
    return p;
  }
}

let lastMirror: string | null = null;
let settingsPatch: Partial<Settings> = {};
let wholeSettingsSerial: number | undefined;
let draft: State | undefined;
let state: State = {
  progress: emptyProgress("word-atlas-open"),
  settings: loadSettings(),
  saveError: false,
  cardHeavyStatus: "ready",
};
const listeners = new Set<() => void>();
let saveTimer: number | undefined;
let maxSaveTimer: number | undefined;
let idleHandle: number | undefined;
/** Domain dirty flags: idle/settings-only updates never re-serialize full progress. */
let progressDirty = false;
let settingsDirty = false;
let heavyDirty = false;
/** Progress is written only after it has been read from storage for this dataset. */
let loadedId: string | null = null;
/** Datasets whose heavy fields (texts, essays) have been synced to IndexedDB fb2-vault. */
const vaultSynced = new Set<string>();
const vaultHydrating = new Map<string, Promise<void>>();
const vaultWriting = new Map<string, Promise<boolean>>();
const pendingClearAll = new Set<string>();
const pendingClearTexts = new Set<string>();
const pendingClearEssays = new Set<string>();
let storageSaveError = false;
let vaultSaveError = false;

/* ---------- the learner's own card content in IndexedDB (fb2-card-heavy, see card-heavy.ts) ---------- */

/**
 * How one opened word list's card content is kept. A new one each time a word list is opened or its progress
 * replaced: a write still queued for the one before finishes on its own when the word list was only left (with the
 * progress it was handed), and is dropped when its progress was replaced.
 */
interface HeavyCtx {
  ds: string;
  /**
   * "synced": the heavy parts of the cards live in fb2-card-heavy and localStorage keeps the light part with the
   * index; "legacy": the whole progress goes to localStorage (not migrated yet, IndexedDB failing, or just replaced).
   */
  mode: "legacy" | "synced";
  /** What fb2-card-heavy holds, as far as this tab knows: the truth up to `index.rev`. */
  index: CardHeavyIndex;
  /** Each card as last in sync with fb2-card-heavy: a card still the same object needs no comparing. */
  base: Record<CardHeavyKind, Map<string, WordEdit | CustomWord>>;
  /** The edits / custom objects last compared: unchanged, nothing to write. */
  seen: { edits: Progress["edits"]; custom: Progress["custom"] } | null;
  /** Read back (and merged) from fb2-card-heavy: writes may go there. */
  hydrated: boolean;
  /** Whole progress may replace the IndexedDB copy only after that copy was read (and merged) once, or progress was replaced. */
  legacyMerged: boolean;
  needsReplace: boolean;
  /** That replace drops the word list's batch job too (a reset, an import, a snapshot restored). */
  clearJob: boolean;
  retryAt: number;
  /** Progress replaced since: nothing more of this one is written. */
  dropped: boolean;
  /** The progress last handed to a save: what a write still queued when the word list is left writes. */
  latest: Progress;
  /**
   * Cards announced by another tab or awaiting verification of an ambiguous custom index.
   * Keys are `kind:id`; a new announcement replaces the token to invalidate an in-flight read.
   * Until read, this tab takes nothing of them off and does not export.
   */
  pendingFetch: Map<string, import("./card-heavy-io").CardFetch>;
  /**
   * In "legacy" mode after a failed write of a word list already migrated: the version of fb2-card-heavy the whole
   * progress in localStorage supersedes (kept there as `cardHeavyFallbackRev`, so a reload before the next write
   * succeeds never brings back older records of what was deleted meanwhile). Null otherwise.
   */
  fallbackRev: number | null;
  storageSeq: number;
  rawSeen: string | null;
  canDelta: boolean;
  hydratedRev: number;
  hydratedRecords: CardHeavyRecord[];
  pendingLocalPatch: import("./card-heavy-io").CardHeavyPatch[];
  legacyResave: boolean;
  protectWhole: boolean;
  unseenCustom: Set<string>;
}

const newCtx = (ds: string, p: Progress): HeavyCtx => ({
  ds,
  mode: "legacy",
  index: { v: 1, rev: 0 },
  base: { e: new Map(), c: new Map() },
  seen: null,
  hydrated: false,
  legacyMerged: false,
  needsReplace: false,
  clearJob: false,
  retryAt: 0,
  dropped: false,
  latest: p,
  unseenCustom: new Set(),
  pendingFetch: new Map(),
  fallbackRev: null,
  storageSeq: 0, rawSeen: null, canDelta: false, hydratedRev: 0, hydratedRecords: [], pendingLocalPatch: [], legacyResave: false, protectWhole: false,
});

let hc: HeavyCtx = newCtx(state.progress.datasetId, state.progress);
let heavyChain: Promise<boolean> = Promise.resolve(true);
let heavyHydration: Promise<void> = Promise.resolve();
type CardHeavyIo = Awaited<ReturnType<typeof loadCardHeavyIo>>;
/** The IndexedDB side once loaded (the first read of a word list loads it). */
let ioLoaded: CardHeavyIo | null = null;
/** Word lists whose card content could be kept nowhere (shown until a later write of theirs succeeds). */
const heavyFailed = new Set<string>();
/** Why the card content is not read back: the read failed, or the database cannot be the copy the index describes. */
let heavyProblem: "read" | "missing" | null = null;
let heavyRetryTimer: number | undefined;
/** Bumped when another word list is opened or progress replaced (see waitHydrated). */
let datasetGen = 0;
const batchInvalidators = new Set<(reason: "dataset" | "replaced") => void>();

function invalidateBatches(reason: "dataset" | "replaced") {
  batchInvalidators.forEach((f) => {
    try {
      f(reason);
    } catch {
      /* a listener's own failure is not the store's */
    }
  });
}

const cardsOf = (p: Progress, kind: CardHeavyKind): Record<string, WordEdit | CustomWord> | undefined => (kind === "e" ? p.edits : p.custom);
/** Whether `c` is the open word list's, with its progress in memory. */
const isLive = (c: HeavyCtx) => c === hc && !c.dropped && state.progress.datasetId === c.ds;

function readRaw(ds: string): string | null {
  try {
    return localStorage.getItem(progressKey(ds));
  } catch {
    return null;
  }
}

function parseRaw(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

function setBaseFrom(c: HeavyCtx, p: Progress) {
  const next: HeavyCtx["base"] = { e: new Map(Object.entries(p.edits ?? {})), c: new Map(Object.entries(p.custom ?? {})) };
  // cards still to be read in keep their last in-sync copy (what this tab changed is told from it)
  for (const k of c.pendingFetch.keys()) keepBase(next, c.base, k);
  c.base = next;
  c.seen = { edits: p.edits, custom: p.custom };
}

/** Put `from`'s in-sync copy of card `key` (`kind:id`) into `into` (none: none). */
function keepBase(into: HeavyCtx["base"], from: HeavyCtx["base"], key: string) {
  const kind = key.slice(0, 1) as CardHeavyKind;
  const id = key.slice(2);
  const b = from[kind].get(id);
  if (b === undefined) into[kind].delete(id);
  else into[kind].set(id, b);
}

/** The index as written to localStorage: once everything is read back, only the words still there. */
function lsCardIndex(c: HeavyCtx, p: Progress): CardHeavyIndex {
  if (!c.hydrated) return c.index;
  const keep = (kind: CardHeavyKind, m: Record<string, number> | undefined, cards: Record<string, unknown> | undefined) => {
    if (!m) return undefined;
    const out: Record<string, number> = {};
    for (const [id, hv] of Object.entries(m)) if (cards?.[id] || c.pendingFetch.has(`${kind}:${id}`)) out[id] = hv;
    return Object.keys(out).length ? out : undefined;
  };
  const e = keep("e", c.index.e, p.edits);
  const cc = keep("c", c.index.c, p.custom);
  return { v: 1, rev: c.index.rev, ...(e ? { e } : {}), ...(cc ? { c: cc } : {}) };
}

/** What localStorage gets for `p`: texts / essays out once the vault has them, card content out once fb2-card-heavy has it. */
function lsProgressFor(c: HeavyCtx, p: Progress, stripTexts: boolean): unknown {
  const out = stripTexts ? compactProgressForLocalStorage(p) : p;
  if (c.mode === "synced" && cardHeavyAvailable()) return compactCardHeavyForLocalStorage(out, lsCardIndex(c, p));
  // the whole copy after a failed write: it says which stored version it supersedes (see HeavyCtx.fallbackRev)
  return c.fallbackRev !== null ? { ...out, cardHeavyFallbackRev: c.fallbackRev } : out;
}

/** All paths, including asynchronous heavy-card fallback and vault compaction,
 * rebase the journey projection. An older whole-dataset generation cannot write. */
function writeMirror(p: Progress, value: unknown) {
  const key = progressKey(p.datasetId);
  const local = value;
  try {
    const raw = localStorage.getItem(key);
    let latest = p;
    if (raw && (p.datasetId !== loadedId || raw !== lastMirror)) {
      const disk = sanitizeProgress(JSON.parse(raw), p.datasetId);
      if ((disk.replacedAt ?? 0) > (p.replacedAt ?? 0)) return false;
      if (disk.replacedAt === p.replacedAt) {
        const base = p.datasetId === loadedId ? sanitizeProgress(parseRaw(lastMirror), p.datasetId) : undefined;
        const members = rebaseMembership(base, p, disk);
        latest = { ...protectJourney(p, disk), ...members };
        value = { ...Object(value), ...members };
      }
    }
    latest = restoreJourney(latest, currentJournal());
    if (latest !== p) {
      const { cards, days, mistakes, session, vocab, scoreHistory, today, journey } = pruneDailyQueue(purgeTombstonedCustomWords(latest));
      value = { ...Object(value), cards, days, mistakes, session, vocab, scoreHistory, today, journey };
    }
    const text = JSON.stringify(value);
    localStorage.setItem(key, text);
    // Acknowledge the membership edits this tab actually made. On a rebase
    // its in-memory baseline still differs from disk, so the next action
    // reads the merged copy without replaying already flushed edits.
    if (loadedId === p.datasetId) {
      if (latest === p) lastMirror = text;
      else if (p === state.progress) lastMirror = JSON.stringify(local);
    }
    return true;
  } catch (error) {
    console.warn("学习进度副本写入失败", error);
    return false;
  }
}

function writeLightProgress(c: HeavyCtx, p: Progress, stripTexts: boolean) {
  // The other tab's whole copy can be the only durable copy until this tab's transaction succeeds.
  if (c.protectWhole) return true;
  if (isLive(c) && !c.hydrated && c.mode === "synced") {
    const disk = parseRaw(readRaw(c.ds));
    if (disk && !readCardHeavyIndex(disk)) return true;
  }
  return writeMirror(p, lsProgressFor(c, p, stripTexts));
}

/** Every card with a heavy part (a migration, an import or a reset writes them all). */
function heavyAll(p: Progress, snapshot: CardHeavyRecord[] = []) {
  const puts: { kind: CardHeavyKind; id: string; fields: CardHeavyFields }[] = [];
  for (const kind of ["e", "c"] as const) {
    for (const [id, item] of Object.entries(cardsOf(p, kind) ?? {})) {
      const f = extractCardHeavy(kind, item);
      if (f) puts.push({ kind, id, fields: f });
    }
  }
  for (const r of snapshot) {
    if (r.kind === "c" && !p.custom?.[r.id] && p.tombstones?.[`custom:${r.id}`] === undefined) {
      puts.push({ kind: r.kind, id: r.id, fields: r.fields });
    }
  }
  return puts;
}

/** Whether a commit would write anything (cheap: the edits / custom objects are compared first; a failed write always retries). */
function heavyPending(c: HeavyCtx, p: Progress) {
  if (c.needsReplace || c.mode === "legacy" || heavyFailed.has(c.ds) || c.pendingFetch.size > 0) return true;
  return !c.seen || c.seen.edits !== p.edits || c.seen.custom !== p.custom;
}

/** Put a new progress of `c`'s word list where it lives: memory when open, else what a queued write of it writes. */
function setCtxProgress(c: HeavyCtx, p: Progress) {
  if (isLive(c)) {
    state = { ...state, progress: protectJourney(p, state.progress) };
    emit();
  } else {
    c.latest = p;
  }
}

/**
 * A write went through: the index takes the versions written, and cards merged with fields another tab wrote
 * meanwhile come back into progress (see applyCommitResult in card-heavy-io.ts).
 */
function applyCommitted(c: HeavyCtx, p: Progress, res: Extract<CardHeavyCommitResult, { ok: true }>, replace: boolean, io: CardHeavyIo, startIndex: CardHeavyIndex, startSeq: number) {
  const current = isLive(c) ? state.progress : c.latest;
  const out = io.applyCommitResult(c.index, p, current, res, replace, c.base, startIndex, c.unseenCustom);
  for (const id of c.unseenCustom) {
    if (out.index.c?.[id] !== undefined || !(out.progress ?? current).custom?.[id]) c.unseenCustom.delete(id);
  }
  // Only a transaction planned after the last whole copy arrived may retire that copy.
  if (startSeq === c.storageSeq) {
    c.legacyResave = false;
    c.canDelta = false;
    c.protectWhole = false;
    c.mode = "synced";
    c.fallbackRev = null;
  } else if (c.mode === "legacy") {
    c.canDelta = true;
  }
  c.hydratedRecords = [];
  c.index = out.index;
  c.needsReplace = false;
  c.clearJob = false;
  c.legacyMerged = true;
  if (c.pendingFetch.size) {
    // a card this write handed back as stored is read in now; the others keep their last in-sync copy until read
    const written = new Set(res.records.filter(r => r.hv >= (out.index[r.kind]?.[r.id] ?? 0)).map((r) => `${r.kind}:${r.id}`));
    for (const k of [...c.pendingFetch.keys()]) {
      if (written.has(k)) {
        c.pendingFetch.delete(k);
        continue;
      }
      if (!replace) keepBase(out.base, c.base, k);
    }
  }
  c.base = out.base;
  c.seen = { edits: p.edits, custom: p.custom };
  if (out.progress) {
    setCtxProgress(c, out.progress);
    c.seen = null;
    if (out.resave && isLive(c)) scheduleSave("progress");
  }
}

/** A write failed: keep the whole progress in localStorage meanwhile when it fits (read back as the older format), else say so. */
function keepWholeAfterFailure(c: HeavyCtx) {
  const now = isLive(c) ? state.progress : c.latest;
  // leaving the migrated format: the whole copy supersedes what fb2-card-heavy holds up to the version this tab knows
  const fallbackRev = c.mode === "synced" ? Math.max(c.index.rev, c.fallbackRev ?? 0) : c.fallbackRev;
  const lightOrWhole = vaultSynced.has(c.ds) ? compactProgressForLocalStorage(now) : now;
  const whole = !c.pendingFetch.size && writeMirror(now, fallbackRev !== null ? { ...lightOrWhole, cardHeavyFallbackRev: fallbackRev } : lightOrWhole);
  if (whole) {
    c.protectWhole = false;
    c.canDelta ||= c.mode === "synced";
    c.fallbackRev = fallbackRev;
    c.mode = "legacy";
    c.legacyMerged = true;
    heavyFailed.delete(c.ds);
  } else {
    heavyFailed.add(c.ds);
  }
  c.retryAt = Date.now() + 15_000;
  scheduleHeavyRetry();
  syncSaveError();
}

/** After a failed write, try again a little later even when nothing changes meanwhile. */
function scheduleHeavyRetry() {
  if (typeof window === "undefined" || heavyRetryTimer !== undefined) return;
  heavyRetryTimer = window.setTimeout(() => {
    heavyRetryTimer = undefined;
    if (heavyFailed.has(hc.ds) || (hc.mode === "legacy" && hc.legacyMerged) || hc.pendingFetch.size > 0) {
      progressDirty = true;
      flush();
    }
  }, 15_500);
}

/** How a write of card content ended: kept, refused because another tab holds the batch job now, or failed. */
export type CardCommitOutcome = "ok" | "rejected" | "failed";

/**
 * A batch of card content to write with its job: given the word list's progress when the write's turn comes, the
 * progress with the batch on it (null: nothing new) and the job to keep with it.
 */
export type BatchPrepare = (p: Progress) => { next: Progress | null; job: StoredJob };

/**
 * One write of `c`'s cards (see commitHeavy). With `prepare`, the progress written is the one it returns (a batch put
 * on the cards) and it is put into memory only once the write went through; with a guard, a write refused because the
 * stored job is not the one expected changes nothing (neither the database nor memory).
 */
async function runHeavyCommit(c: HeavyCtx, opts: { job?: StoredJob | null; guard?: JobGuard; prepare?: BatchPrepare }): Promise<CardCommitOutcome> {
  if (c.dropped || !c.hydrated || !cardHeavyAvailable()) return "failed";
  if (c.mode === "legacy" && !c.legacyMerged && !c.needsReplace) return "failed";
  // cards another tab wrote are read in first (a read that failed before is tried again)
  if (c.pendingFetch.size && !c.needsReplace) await fetchPending(c);
  if (c.dropped) return "failed";
  const io = ioLoaded ?? (ioLoaded = await loadCardHeavyIo());
  if (c.dropped) return "failed";
  const live = isLive(c) ? state.progress : c.latest;
  if (live.datasetId !== c.ds) return "failed";
  const migrate = !c.needsReplace && c.mode === "legacy" && !c.canDelta;
  let replace = c.needsReplace || migrate;
  // replacing everything while another tab's cards are not read in would drop them: later
  if ((replace || c.protectWhole) && !c.needsReplace && c.pendingFetch.size) {
    if (c.protectWhole) {
      heavyFailed.add(c.ds);
      syncSaveError();
    }
    scheduleHeavyRetry();
    return "failed";
  }
  let p = live;
  let job = opts.job;
  if (opts.prepare) {
    // planned on progress as it is now (no await between this and the write's start)
    const r = opts.prepare(live);
    job = r.job;
    if (r.next) p = r.next;
  }
  const jobOp = job !== undefined ? job : replace && c.clearJob ? null : undefined;
  const changes = replace ? [] : io.heavyChangesOf(c.index, c.base, p, new Set(c.pendingFetch.keys()), c.unseenCustom);
  if (!replace && !changes.length && jobOp === undefined) {
    if (c.pendingFetch.size) { scheduleHeavyRetry(); return "failed"; }
    setBaseFrom(c, p);
    if (c.canDelta || c.protectWhole || c.legacyResave) {
      c.legacyResave = false;
      c.mode = "synced";
      c.fallbackRev = null;
      c.canDelta = c.protectWhole = false;
      if (!writeLightProgress(c, p, vaultSynced.has(c.ds))) {
        if (c === hc) storageSaveError = true;
        syncSaveError();
        return "failed";
      }
    }
    heavyFailed.delete(c.ds);
    syncSaveError();
    return "ok";
  }
  const startIndex = c.index;
  const startBase = migrate ? { e: new Map(c.base.e), c: new Map(c.base.c) } : c.base;
  const startSeq = c.storageSeq;
  const backend = await cardHeavyBackend();
  const op = {
    datasetId: c.ds,
    ...(migrate ? { expectRev: c.hydratedRev } : {}),
    ...(replace ? { replace: true, puts: heavyAll(p, migrate ? c.hydratedRecords : []) } : { changes }),
    minRev: Math.max(c.index.rev, c.fallbackRev ?? 0),
    replacedAt: p.replacedAt ?? 0,
    ...(jobOp !== undefined ? { job: jobOp } : {}),
    ...(jobOp !== undefined && opts.guard ? { jobGuard: opts.guard } : {}),
  };
  let res = await backend.commit(op);
  if (!res.ok && res.conflict && !c.dropped) {
    const latest = await backend.readDataset(c.ds);
    if (!latest.ok) { keepWholeAfterFailure(c); return "failed"; }
    if (c.dropped || (latest.meta?.replacedAt ?? 0) !== op.replacedAt) return "failed";
    const delta = io.planLegacyConflictChanges(p, startBase, c.hydratedRecords, latest.records, latest.meta?.rev ?? 0);
    replace = false;
    res = delta.changes.length || jobOp !== undefined
      ? await backend.commit({ ...op, replace: false, changes: delta.changes, minRev: Math.max(op.minRev, latest.meta?.rev ?? 0) })
      : { ok: true, rev: latest.meta?.rev ?? 0, records: [] };
    if (res.ok) {
      if (res.all) {
        const written = new Set(res.records.map(r => cardHeavyKey(c.ds, r.kind, r.id)));
        const versions = new Map(res.all.map(r => [r.key, r.hv]));
        const rev = res.rev;
        delta.records = delta.records.flatMap(r => {
          const key = cardHeavyKey(c.ds, r.kind, r.id);
          if (written.has(key)) return [];
          const hv = versions.get(key);
          if (hv === undefined) return [{ ...r, hv: rev, fields: null }];
          return hv === r.hv ? [r] : [];
        });
      }
      res.records = [...delta.records, ...res.records];
    }
  }
  if (c.dropped) return res.ok ? "ok" : "failed";
  if (!res.ok) {
    if (res.jobRejected) {
      // another tab holds the job: nothing was written, and memory never had the batch. This tab's own changes
      // (made meanwhile) are still to write: the next save writes them, without the job.
      if (isLive(c) && heavyPending(c, state.progress)) scheduleSave("progress");
      return "rejected";
    }
    // progress replaced in another tab (stale): its write takes over
    if (!res.stale) keepWholeAfterFailure(c);
    return "failed";
  }
  if (p !== live) {
    // the batch is kept: now it goes into memory (on progress as it is now: what the learner changed meanwhile stays)
    const cur = isLive(c) ? state.progress : c.latest;
    setCtxProgress(c, cur === live ? p : mergeBatchInto(io, cur, live, p));
  }
  applyCommitted(c, p, res, replace, io, startIndex, startSeq);
  heavyFailed.delete(c.ds);
  const ok = writeLightProgress(c, isLive(c) ? state.progress : c.latest, vaultSynced.has(c.ds));
  if (c === hc) storageSaveError = !ok;
  syncSaveError();
  // the light progress and the index not kept (localStorage full): not saved, though the cards are in IndexedDB
  return ok ? "ok" : "failed";
}

/**
 * A batch written on `live` (giving `written`), put on progress as it is now (`cur`): each card the batch changed takes
 * the batch's fields except those the learner changed since `live` (theirs stay); an own word deleted meanwhile stays
 * deleted. The light parts are `cur`'s.
 */
function mergeBatchInto(io: CardHeavyIo, cur: Progress, live: Progress, written: Progress): Progress {
  let out = cur;
  for (const kind of ["e", "c"] as const) {
    const w = cardsOf(written, kind) ?? {};
    const l = cardsOf(live, kind) ?? {};
    let next: Record<string, WordEdit | CustomWord> | null = null;
    for (const id of new Set([...Object.keys(w), ...Object.keys(l)])) {
      if (w[id] === l[id]) continue;
      const now = (next ?? cardsOf(out, kind))?.[id];
      if (kind === "c" && !now) continue;
      const merged = io.rebaseCardHeavy(kind, extractCardHeavy(kind, now), extractCardHeavy(kind, l[id]), extractCardHeavy(kind, w[id]));
      const value = { ...(now ? stripCardHeavy(kind, now) : {}), ...merged.fields } as WordEdit & CustomWord;
      next ??= { ...(cardsOf(out, kind) ?? {}) };
      if (kind === "c" || Object.keys(value).length) next[id] = value;
      else delete next[id];
    }
    if (!next) continue;
    if (kind === "e") {
      if (Object.keys(next).length) out = { ...out, edits: next as Record<string, WordEdit> };
      else {
        const { edits: _drop, ...rest } = out;
        void _drop;
        out = rest as Progress;
      }
    } else out = { ...out, custom: next as Record<string, CustomWord> };
  }
  return out;
}

/** Queue `run` after the card writes before it (one at a time). */
function chainHeavy<T>(run: () => Promise<T>, fallback: T): Promise<T> {
  const op = heavyChain.then(run, run);
  heavyChain = op.then(
    () => true,
    () => false,
  );
  return op.catch(() => fallback);
}

/**
 * Write the cards changed since they were last in sync to fb2-card-heavy (one transaction, with the batch job when
 * given; each card's changed fields merged into the latest stored record, the version given out inside it), then the
 * light progress and the new index to localStorage. Writes run one after another; each takes its word list's
 * progress as it is when its turn comes (the open one's memory, or what it was handed when the word list was left).
 * False when nothing could be kept (the whole progress then goes to localStorage when it fits, so nothing is lost, and
 * a failure is shown when it does not), when progress was replaced meanwhile, or when a guarded job was refused.
 */
function commitHeavy(job?: StoredJob | null, c: HeavyCtx = hc, jobGuard?: JobGuard): Promise<boolean> {
  return commitHeavyOutcome(c, { job, guard: jobGuard }).then((o) => o === "ok");
}

function commitHeavyOutcome(c: HeavyCtx, opts: { job?: StoredJob | null; guard?: JobGuard; prepare?: BatchPrepare }): Promise<CardCommitOutcome> {
  return chainHeavy(() => runHeavyCommit(c, opts), "failed" as CardCommitOutcome);
}

/**
 * A batch onto the cards with its job, as one write: the learner's own changes not saved yet go first (without the
 * job: they are kept whatever becomes of the batch), then the batch is planned on progress as it is then and written
 * with the job (guarded). Memory gets the batch only once that write went through.
 */
function commitBatchHeavy(c: HeavyCtx, prepare: BatchPrepare, guard: JobGuard): Promise<CardCommitOutcome> {
  return chainHeavy(async () => {
    const live = isLive(c) ? state.progress : c.latest;
    if (heavyPending(c, live)) {
      const own = await runHeavyCommit(c, {});
      if (own !== "ok") return own;
    }
    return runHeavyCommit(c, { guard, prepare });
  }, "failed" as CardCommitOutcome);
}

/** Drop records nothing lists any more (left by a tab closed between its IndexedDB and localStorage writes), each only while still at that version. */
function deleteHeavyOrphans(c: HeavyCtx, orphans: { key: string; hv: number }[]) {
  if (!orphans.length) return;
  const run = async () => {
    if (c.dropped) return false;
    const backend = await cardHeavyBackend();
    const remaining = orphans.filter(({ key, hv }) => {
      const short = key.slice(c.ds.length + 1);
      const kind = short[0] as CardHeavyKind;
      const id = short.slice(2);
      return (c.index[kind]?.[id] ?? -1) < hv && !c.pendingFetch.has(short);
    });
    if (!remaining.length || c.dropped) return true;
    const res = await backend.commit({ datasetId: c.ds, orphans: remaining, minRev: c.index.rev, replacedAt: (isLive(c) ? state.progress : c.latest).replacedAt ?? 0 });
    return res.ok;
  };
  heavyChain = heavyChain.then(run, run).catch(() => false);
}

/**
 * Read the word list's card content back from fb2-card-heavy into progress, once writes still queued (of this word
 * list opened before) are done: localStorage is read again then, as they may have moved its index on. With an index
 * (the migrated format), the database must be the copy it describes (else the error state: nothing is overwritten,
 * exported or synced; `acceptMissing` reads on with what is there); records it lists, or written after it (a tab
 * closed between the two writes), go into their cards; the rest are orphans. Without one (the older, whole format):
 * records fill only cards that have no heavy part at all and only from the same progress generation; then everything
 * is migrated (one transaction) and localStorage compacted.
 */
function startCardHeavyHydration(c: HeavyCtx, rawText: string | null, opts?: { acceptMissing?: boolean }): Promise<void> {
  const ds = c.ds;
  c.rawSeen = rawText;
  return (async () => {
    await heavyChain;
    if (c !== hc) return;
    const nowText = readRaw(ds);
    if (nowText !== c.rawSeen) {
      const raw = parseRaw(nowText);
      const index = readCardHeavyIndex(raw);
      c.mode = index ? "synced" : "legacy";
      c.index = index ?? { v: 1, rev: 0 };
      c.fallbackRev = index ? null : readCardHeavyFallbackRev(raw);
      state = { ...state, progress: { ...recover(sanitizeProgress(raw, ds)), texts: state.progress.texts, essays: state.progress.essays } };
      c.latest = state.progress;
    }
    void hydrateVaultForDataset(ds);
    const io = await loadCardHeavyIo();
    ioLoaded = io;
    const backend = await cardHeavyBackend();
    let res: CardHeavyRead;
    let index: CardHeavyIndex | null;
    for (let attempt = 0; ; attempt++) {
      const seq = c.storageSeq;
      index = c.mode === "synced" ? c.index : null;
      res = await backend.readDataset(ds);
      if (!isLive(c)) return;
      if (seq === c.storageSeq) break;
      if (attempt >= 4) await new Promise(resolve => setTimeout(resolve, 10));
    }
    if (!res.ok) {
      if (index) {
        heavyProblem = "read";
        state = { ...state, cardHeavyStatus: "error" };
        emit();
        syncSaveError();
      } else {
        // the whole progress is in memory: kept in localStorage until IndexedDB can be read
        setBaseFrom(c, state.progress);
        if (c.pendingLocalPatch.length) {
          c.latest = io.applyHeavyPatch(state.progress, c.pendingLocalPatch);
          state = { ...state, progress: c.latest };
          c.pendingLocalPatch = [];
          if (loadedId === ds) scheduleSave("progress");
        }
        state = { ...state, cardHeavyStatus: "ready" };
        if (c.legacyResave && loadedId === ds) scheduleSave("progress");
        emit();
      }
      return;
    }
    if (index && !opts?.acceptMissing && !io.cardHeavyConsistent(state.progress, res, index)) {
      heavyProblem = "missing";
      state = { ...state, cardHeavyStatus: "error" };
      emit();
      syncSaveError();
      return;
    }
    const hadHeavy = heavyAll(state.progress).length > 0;
    if (index && hadHeavy) c.legacyResave = true;
    const merged = io.mergeHydratedCards(state.progress, res, index, index ? null : c.fallbackRev);
    c.index = { ...merged.index, rev: Math.max(c.index.rev, merged.index.rev) };
    c.hydrated = true;
    heavyProblem = null;
    state = { ...state, progress: merged.progress, cardHeavyStatus: "ready" };
    c.latest = merged.progress;
    setBaseFrom(c, merged.progress);
    if (!index || c.legacyResave) {
      const light = compactCardHeavyForLocalStorage(state.progress, c.index);
      const stored = io.mergeHydratedCards(light, res, index);
      setBaseFrom(c, stored.progress);
      c.seen = null;
      if (index) void commitHeavy(undefined, c);
    }
    if (index) {
      c.mode = "synced";
    } else {
      const sameGeneration = (res.meta?.replacedAt ?? 0) === (state.progress.replacedAt ?? 0);
      c.hydratedRecords = sameGeneration ? res.records : [];
      c.hydratedRev = sameGeneration ? res.meta?.rev ?? 0 : 0;
      c.legacyMerged = true;
    }
    if (c.pendingLocalPatch.length) {
      c.latest = io.applyHeavyPatch(merged.progress, c.pendingLocalPatch);
      state = { ...state, progress: c.latest };
      c.pendingLocalPatch = [];
      c.seen = null;
      if (index) void commitHeavy(undefined, c);
    }
    emit();
    if (!index) {
      // migrate: every card's heavy part into IndexedDB, then the light progress into localStorage
      void commitHeavy(undefined, c);
    } else if (opts?.acceptMissing) {
      // the loss accepted: what is there now is written back whole, with a meta of its own version and progress
      // generation, so the next load finds the database consistent with the index (and not the error state again)
      if (loadedId === ds) storageSaveError = !writeLightProgress(c, state.progress, vaultSynced.has(ds));
      c.needsReplace = true;
      c.clearJob = false;
      void commitHeavy(undefined, c);
    } else {
      if ((merged.recovered && !c.legacyResave) && loadedId === ds) storageSaveError = !writeLightProgress(c, state.progress, vaultSynced.has(ds));
      deleteHeavyOrphans(c, merged.orphans);
    }
    syncSaveError();
  })();
}

/**
 * Load progress as stored (whole or compact) for the open word list and read its card content back. `drop`: the
 * progress before was replaced (another tab reset or imported): writes still queued for it are dropped. True when
 * the card content is being read back (texts / essays are then read once that has started).
 */
function adoptStoredProgress(ds: string, rawText: string | null, progress: Progress, opts?: { drop?: boolean; acceptMissing?: boolean }): boolean {
  datasetGen++;
  if (opts?.drop) hc.dropped = true;
  return restartCardHeavyHydration(ds, rawText, progress, opts);
}

function restartCardHeavyHydration(ds: string, rawText: string | null, progress: Progress, opts?: { acceptMissing?: boolean }, patches: HeavyCtx["pendingLocalPatch"] = []): boolean {
  const c = newCtx(ds, progress);
  c.pendingLocalPatch = patches;
  const parsed = parseRaw(rawText);
  const index = cardHeavyAvailable() ? readCardHeavyIndex(parsed) : null;
  c.mode = index ? "synced" : "legacy";
  c.index = index ?? { v: 1, rev: 0 };
  c.fallbackRev = index || !cardHeavyAvailable() ? null : readCardHeavyFallbackRev(parsed);
  hc = c;
  heavyProblem = null;
  const hydrate = cardHeavyAvailable();
  state = { ...state, progress, cardHeavyStatus: hydrate ? "hydrating" : "ready" };
  if (hydrate) {
    heavyHydration = startCardHeavyHydration(c, rawText, opts);
  } else {
    c.hydrated = true;
    heavyHydration = Promise.resolve();
  }
  syncSaveError();
  return hydrate;
}

/**
 * Progress was replaced as a whole (reset, import, snapshot): memory is the truth. Writes still queued for the old
 * progress and reads still running are dropped, the whole progress goes to localStorage until IndexedDB has taken it
 * (with the word list's batch job deleted in the same write), and running batch jobs stop.
 */
function markCardHeavyReplaced() {
  datasetGen++;
  const old = hc;
  old.dropped = true;
  const c = newCtx(state.progress.datasetId, state.progress);
  c.index = { v: 1, rev: old.index.rev };
  c.legacyMerged = true;
  c.needsReplace = true;
  c.clearJob = true;
  c.hydrated = true;
  hc = c;
  heavyProblem = null;
  if (state.cardHeavyStatus !== "ready") state = { ...state, cardHeavyStatus: "ready" };
  heavyHydration = Promise.resolve();
  syncSaveError();
  invalidateBatches("replaced");
}

const isDirty = () => progressDirty || settingsDirty || heavyDirty;

function markDirty(kind: "progress" | "settings" | "all" = "all") {
  if (kind === "settings") {
    settingsDirty = true;
    return;
  }
  if (kind === "progress") {
    progressDirty = true;
    return;
  }
  progressDirty = true;
  settingsDirty = true;
  heavyDirty = true;
}

function syncSaveError() {
  const next = storageSaveError || vaultSaveError || heavyFailed.size > 0 || heavyProblem !== null;
  if (next !== state.saveError) {
    state = { ...state, saveError: next };
    emit();
  }
}

function queueHeavySave(p: Progress, opts?: PutHeavyOptions): Promise<boolean> {
  const prev = vaultWriting.get(p.datasetId) ?? Promise.resolve(true);
  const op = prev
    .catch(() => true)
    .then(() => putHeavy(p.datasetId, { texts: p.texts, essays: p.essays }, opts))
    .then((ok) => {
      if (ok) {
        vaultSynced.add(p.datasetId);
        vaultSaveError = false;
      } else {
        vaultSaveError = true;
      }
      syncSaveError();
      return ok;
    });
  vaultWriting.set(p.datasetId, op);
  return op;
}

async function hydrateVaultForDataset(datasetId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const existing = vaultHydrating.get(datasetId);
  if (existing) return existing;
  // Only the mirror that supplied vault data needs compacting. Rewriting a
  // peer's already compact copy would echo storage events and pending edits.
  const original = readRaw(datasetId);
  const task = (async () => {
    try {
      for (const key of listSnapshots(datasetId)) {
        const snap = read<Progress>(key);
        if (snap && (await putSnapshotIdb(key, sanitizeProgress(snap, datasetId)))) {
          try {
            localStorage.removeItem(key);
          } catch {
            /* ignore */
          }
        }
      }
      const idb = await getHeavy(datasetId);
      const cur = state.progress.datasetId === datasetId ? state.progress : null;
      if (!cur) return;
      const texts = mergeHeavy(cur.texts, idb?.texts, 60);
      const essays = mergeHeavy(cur.essays, idb?.essays, 40);
      const ok = await queueHeavySave({ ...cur, texts, essays });
      if (!ok) return;
      if (state.progress.datasetId === datasetId) {
        const changed = (texts?.length ?? 0) !== (state.progress.texts?.length ?? 0) || (essays?.length ?? 0) !== (state.progress.essays?.length ?? 0);
        if (changed) {
          state = {
            ...state,
            progress: {
              ...state.progress,
              ...(texts ? { texts } : {}),
              ...(essays ? { essays } : {}),
            },
          };
          emit();
        }
        const source = original && (cur.texts?.length || cur.essays?.length) ? parseRaw(original) : null;
        if (loadedId === datasetId && source && typeof source === "object" &&
            ("texts" in source || "essays" in source) && readRaw(datasetId) === original) {
          storageSaveError = !writeLightProgress(hc, state.progress, true);
          syncSaveError();
        }
      }
    } finally {
      vaultHydrating.delete(datasetId);
    }
  })();
  vaultHydrating.set(datasetId, task);
  return task;
}

let notifiedSerial = journal.serial;
function emit() {
  notifiedSerial = journal.serial;
  listeners.forEach((l) => l());
}

function cancelScheduledSave() {
  if (typeof window === "undefined") return;
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  if (maxSaveTimer !== undefined) {
    window.clearTimeout(maxSaveTimer);
    maxSaveTimer = undefined;
  }
  if (idleHandle !== undefined) {
    const cancelIdle = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    cancelIdle?.(idleHandle);
    idleHandle = undefined;
  }
}

function scheduleIdleFlush() {
  if (typeof window === "undefined") return;
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === "function") {
    idleHandle = ric(() => {
      idleHandle = undefined;
      flush();
    }, { timeout: 100 });
  } else {
    flush();
  }
}

function scheduleSave(kind: "progress" | "settings") {
  if (kind === "settings") settingsDirty = true;
  else progressDirty = true;
  if (typeof window !== "undefined") {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = undefined;
      scheduleIdleFlush();
    }, 250);
    if (maxSaveTimer === undefined) {
      maxSaveTimer = window.setTimeout(() => {
        maxSaveTimer = undefined;
        flush();
      }, 1200);
    }
  }
}

export function flush(opts?: { skipHeavy?: boolean }) {
  cancelScheduledSave();
  if (!isDirty()) return;
  const writeProgress = progressDirty || heavyDirty;
  const writeSettings = settingsDirty;
  const writeHeavy = heavyDirty;
  progressDirty = false;
  settingsDirty = false;
  heavyDirty = false;

  let progressOk = true;
  if (writeProgress && loadedId === state.progress.datasetId) {
    const p = state.progress;
    const clearAll = pendingClearAll.delete(p.datasetId);
    const clearTexts = pendingClearTexts.delete(p.datasetId);
    const clearEssays = pendingClearEssays.delete(p.datasetId);
    const shouldWriteHeavy =
      !opts?.skipHeavy &&
      (writeHeavy || vaultSaveError || !vaultSynced.has(p.datasetId) || clearAll || clearTexts || clearEssays);
    if (typeof indexedDB !== "undefined") {
      if (vaultSynced.has(p.datasetId) || clearAll || clearTexts || clearEssays) {
        if (shouldWriteHeavy) void queueHeavySave(p, { clear: clearAll, clearTexts, clearEssays });
        progressOk = writeLightProgress(hc, p, true);
      } else {
        progressOk = writeLightProgress(hc, p, false);
        if (!progressOk) {
          if (!opts?.skipHeavy) void queueHeavySave(p);
          progressOk = writeLightProgress(hc, p, true);
        }
      }
    } else {
      progressOk = writeLightProgress(hc, p, false);
    }
    // the cards' own content: to IndexedDB (a migration first when it is still in the whole format)
    if (cardHeavyAvailable() && state.cardHeavyStatus === "ready" && hc.ds === p.datasetId) {
      hc.latest = p;
      if (heavyPending(hc, p)) {
        const unchanged = hc.seen?.edits === p.edits && hc.seen?.custom === p.custom;
        const failing = hc.mode === "legacy" || heavyFailed.has(hc.ds);
        const waitRetry = failing && !hc.needsReplace && unchanged && Date.now() < hc.retryAt;
        if (!waitRetry) void commitHeavy();
      }
    }
  }
  let settingsOk = true;
  if (writeSettings) {
    // Write only the patch made in this tab over the most recently committed defaults.
    const latest = loadSettings();
    const settings = wholeSettingsSerial === journal.serial
      ? state.settings : { ...latest, ...settingsPatch };
    settingsOk = write(SETTINGS_KEY, { ...settings, ...(journal.serial ? { dailySerial: journal.serial } : {}) });
    if (settingsOk) {
      settingsPatch = {};
      wholeSettingsSerial = undefined;
    }
    if (!shallowEqual(settings, state.settings)) {
      state = { ...state, settings };
      emit();
    }
  }
  storageSaveError = !(progressOk && settingsOk);
  syncSaveError();
}

/**
 * Another tab saved its progress: take it, but merge the learner's own grammar / expression / communication data with
 * this tab's (sets, custom points, overlay notes and drills, custom expressions, 交际 scenarios / topics / phrases /
 * notes and phrase → card links), so additions made in both tabs at once all
 * survive. Cards of custom points and expressions this tab created and the other tab has not seen are kept too.
 * Returns `incoming` itself when this tab adds nothing.
 */
export function mergeTabCustomData(prev: Progress, incoming: Progress): Progress {
  const tombstones = sanitizeTombstones(mergeTabTombstones(prev.tombstones, incoming.tombstones));
  const { tombstones: _oldTombs, ...incomingRest } = incoming;
  void _oldTombs;
  const fields = mergeCustomFields(prev, incoming, tombstones);
  let next: Progress = withCustomFields({ ...incomingRest, ...(tombstones ? { tombstones } : {}) }, fields);
  const carryCards = (
    mine: Record<string, Progress["cards"][string]> | undefined,
    theirs: Record<string, Progress["cards"][string]> | undefined,
    own: (k: string) => boolean,
  ) => {
    let out = theirs;
    for (const [k, v] of Object.entries(mine ?? {})) {
      if (!own(k)) continue;
      const existing = out?.[k];
      const merged = existing ? mergeCardStateDet(v, existing) : v;
      if (merged !== existing) out = { ...(out ?? {}), [k]: merged };
    }
    return out;
  };
  const carryGramTags = (
    mine: Progress["gramTags"],
    theirs: Progress["gramTags"],
    own: (k: string) => boolean,
  ) => {
    let out = theirs;
    for (const [k, v] of Object.entries(mine ?? {})) {
      if (!own(k)) continue;
      const existing = out?.[k];
      if (!existing) {
        out = { ...(out ?? {}), [k]: v };
      } else if (v.n > existing.n || v.w > existing.w) {
        out = { ...(out ?? {}), [k]: { n: Math.max(v.n, existing.n), w: Math.max(v.w, existing.w) } };
      }
    }
    return out;
  };
  const customPoint = (k: string) => CUSTOM_GRAM_ID.test(k.split(/[|:]/)[0]) && !!fields.customGrammar?.[k.split(/[|:]/)[0]];
  const gram = carryCards(prev.gram, next.gram, customPoint);
  const gramTags = carryGramTags(prev.gramTags, next.gramTags, customPoint);
  const expr = carryCards(prev.expr, next.expr, (k) => CUSTOM_EXPR_ID.test(k) && !!fields.customExpr?.[k]);
  if (gram !== next.gram || gramTags !== next.gramTags || expr !== next.expr) next = { ...next, gram, gramTags, expr };
  next = carryCommCards(prev, incoming, next, tombstones, carryCards);
  // own word cards deleted in either tab go everywhere (an older copy from the other tab never revives them)
  next = purgeTombstonedCustomWords(cleanupCustomOrphans(next));
  const compared = (p: Progress) =>
    canonicalJson([
      ...customFieldValues(p),
      p.tombstones,
      p.gram,
      p.gramTags,
      p.expr,
      p.gramSkip,
      p.essayNotes,
      p.custom,
      p.decks,
      p.cards,
      p.bookmarks,
      p.mistakes,
      p.dictFavs,
      p.session,
    ]);
  return compared(incoming) === compared(next) ? incoming : next;
}

/**
 * Cross-tab: word cards this tab made (a phrase put into the deck "交际表达") that the other tab has not seen yet. Without
 * this, the other tab's older copy would drop the new card, its review record, its place in "交际表达" and its note,
 * and then the phrase → card link with them. Kept: the custom words this tab holds that the other copy lacks and no
 * tombstone deleted (with their cards), and the members of this tab's "交际表达" the other copy has not seen — the whole
 * deck when the other copy has none (and did not delete it), else the words this tab added: the carried cards and the
 * cards of phrase links the other copy lacks and the merge kept (a link the other tab deleted or unbound by changing the
 * phrase's French brings nothing back). A word the other tab took out of the deck stays out.
 */
function carryCommCards(
  prev: Progress,
  incoming: Progress,
  next: Progress,
  tombstones: Record<string, number> | undefined,
  carryCards: (
    mine: Record<string, Progress["cards"][string]> | undefined,
    theirs: Record<string, Progress["cards"][string]> | undefined,
    own: (k: string) => boolean,
  ) => Record<string, Progress["cards"][string]> | undefined,
): Progress {
  const deletedAfter = (key: string, at: number) => {
    const td = tombstones?.[key];
    return typeof td === "number" && td > at;
  };
  const carried = new Set<string>();
  let custom = next.custom;
  for (const [id, w] of Object.entries(prev.custom ?? {})) {
    if (incoming.custom?.[id] || deletedAfter(`custom:${id}`, w.created)) continue;
    carried.add(id);
    custom = { ...(custom ?? {}), [id]: w };
  }
  let out = next;
  if (carried.size) {
    const cards = carryCards(prev.cards, next.cards, (k) => carried.has(k)) ?? next.cards;
    out = { ...out, custom, cards };
  }
  // links the merge left dead (phrase / topic / scenario deleted, French changed, card gone) go before they are read
  out = cleanupCommOrphans(out);
  // each side's copy of 交际表达 counts only when no tombstone deleted it after it was made
  const deckTomb = `deck:${COMM_DECK_ID}`;
  const decks = out.decks ?? [];
  const mine = prev.decks?.find((d) => d.id === COMM_DECK_ID);
  const theirs = decks.find((d) => d.id === COMM_DECK_ID);
  const mineAlive = !!mine && !deletedAfter(deckTomb, mine.created);
  const theirsAlive = !!theirs && !deletedAfter(deckTomb, theirs.created);
  const others = () => decks.filter((d) => d.id !== COMM_DECK_ID);
  if (!mineAlive && !theirsAlive) return theirs ? { ...out, decks: others() } : out;
  if (!theirsAlive) return { ...out, decks: [...others(), mine!] };
  if (!mineAlive) return out;
  const wordDeleted = (w: string) => {
    if (!/^u-/.test(w)) return false;
    const td = tombstones?.[`custom:${w}`];
    if (typeof td !== "number") return false;
    const word = out.custom?.[w] ?? prev.custom?.[w];
    return word ? td > word.created : td > 0;
  };
  const unseenLinks = new Set<string>();
  for (const [phrase, raw] of Object.entries(prev.commCardLinks ?? {})) {
    // only a link that survived the merge and that the other copy has not seen brings its card back into the deck
    if (out.commCardLinks?.[phrase] !== raw || incoming.commCardLinks?.[phrase] === raw) continue;
    const link = parseCommCardLink(raw);
    if (link && !wordDeleted(link.wordId)) unseenLinks.add(link.wordId);
  }
  const own = mine!;
  const their = theirs!;
  const add = own.words.filter((w) => !their.words.includes(w) && (carried.has(w) || unseenLinks.has(w)));
  const created = Math.max(own.created, their.created);
  if (!add.length && created === their.created) return out;
  const merged: Deck = { ...their, created, words: [...their.words, ...add] };
  for (const w of add) {
    if (own.note?.[w]) merged.note = { ...(merged.note ?? {}), [w]: own.note[w] };
    if (own.sense?.[w] !== undefined) merged.sense = { ...(merged.sense ?? {}), [w]: own.sense[w] };
  }
  return { ...out, decks: decks.map((d) => (d.id === COMM_DECK_ID ? merged : d)) };
}

function retainCardContent(merged: Progress, cards: ReturnType<typeof heavyAll>): Progress {
  const { cardHeavyIndex: _index, ...light } = compactCardHeavyForLocalStorage(merged, hc.index);
  void _index;
  for (const card of cards) {
    if (card.kind === "e") (light.edits ??= {})[card.id] = { ...light.edits?.[card.id], ...card.fields };
    else if (light.custom?.[card.id]) Object.assign(light.custom[card.id], card.fields);
  }
  return light;
}

/**
 * The journey on disk is newer than this late event, but the disk may hold a copy this tab wrote before it saw the
 * event: the other tab's data is then only in the event. Put this tab's unsaved edits and what the event changed
 * (`oldValue` → `incoming`) onto the disk copy. Undefined when the event is a replacement of the whole progress, not an edit.
 */
function replayLateWrite(oldValue: string | null, raw: unknown, incoming: Progress, actual: unknown, disk: Progress): Progress | undefined {
  const before = parseRaw(oldValue);
  const old = sanitizeProgress(before, disk.datasetId);
  const prev = state.progress;
  if (old.replacedAt !== incoming.replacedAt || prev.replacedAt !== incoming.replacedAt) return undefined;
  const compact = !!readCardHeavyIndex(actual);
  const local = replayEdits(sanitizeProgress(parseRaw(lastMirror), disk.datasetId),
    compact ? compactCardHeavyForLocalStorage(prev, hc.index) : prev, disk);
  const next = replayEdits(old, incoming, local);
  // A whole copy next to compact ones (IndexedDB failing in the other tab) can be the only place its card content is
  // in: like any event, it comes in as it is, with the version it names.
  if ([raw, before].some(x => isObj(x) && (!!readCardHeavyIndex(x) !== compact || readCardHeavyFallbackRev(x) !== null))) {
    next.edits = incoming.edits;
    next.custom = incoming.custom;
  }
  // The learner's own study items have a merge of their own, which needs both copies whole.
  const { customGrammar, grammarOverlays, grammarDecks, customExpr, customCommScenarios, customCommTopics, commOverlays, commCardLinks } = incoming;
  return mergeTabCustomData(disk, sanitizeProgress(withCustomFields(next, {
    customGrammar, grammarOverlays, grammarDecks, customExpr, customCommScenarios, customCommTopics, commOverlays, commCardLinks,
  }), disk.datasetId));
}

export function handleStorageEvent(e: { key: string | null; newValue: string | null; oldValue?: string | null }): void {
  if (!e.newValue) return;
  try {
    if (e.key === JOURNAL) {
      refreshJourney();
      return;
    }
    if (e.key === SETTINGS_KEY) {
      const settings = restoredSettings(read(SETTINGS_KEY) ?? JSON.parse(e.newValue), currentJournal());
      state = { ...state, settings: { ...settings, ...settingsPatch } };
    } else if (e.key === progressKey(state.progress.datasetId)) {
      const prev = state.progress;
      let mirror = e.newValue;
      let raw = JSON.parse(mirror) as unknown;
      let incoming = sanitizeProgress(raw, prev.datasetId);
      // Only the words in the snapshot carrying the index or fallback revision
      // were visible to its writer. Replaying a late write can add disk words.
      let rawCustom = incoming.custom;
      const stored = readRaw(prev.datasetId);
      let membership = incoming;
      let membershipMirror = mirror;
      if (stored && stored !== mirror) {
        // Delayed notifications can predate even the existence of a selected deck.
        // Identify the current mirror before restoring or pruning its journey.
        const actual = parseRaw(stored);
        const disk = sanitizeProgress(actual, prev.datasetId);
        // Native storage notifications describe completed writes. A legacy
        // unversioned update without oldValue can also be delivered directly,
        // while the disk still holds the unchanged local baseline.
        if (disk.replacedAt === incoming.replacedAt && (e.oldValue !== undefined || disk.journey || stored !== lastMirror)) {
          membership = disk;
          membershipMirror = stored;
        }
        if (newerJourney(incoming, disk)) {
          const late = e.oldValue === undefined ? undefined : replayLateWrite(e.oldValue, raw, incoming, actual, disk);
          if (late) incoming = late;
          else {
            mirror = stored;
            raw = actual;
            incoming = disk;
            rawCustom = disk.custom;
          }
        }
      }
      // Membership writes do not advance the journey revision. Replay only
      // local edits since the last mirror, before a recovered queue can be
      // pruned against the wrong decks. Never carry edits across a replacement.
      if (incoming.replacedAt === prev.replacedAt) {
        const base = sanitizeProgress(parseRaw(lastMirror), prev.datasetId);
        incoming = { ...protectJourney(incoming, prev), ...rebaseMembership(base, prev, membership) };
      }
      incoming = recover(incoming);
      if (prev.session && revision(incoming) === revision(prev) && prev.replacedAt === incoming.replacedAt &&
          canonicalJson(prev.session) === canonicalJson(incoming.session)) incoming.session = prev.session;
      // Baseline the disk members just observed, never the rebased result:
      // it also contains unsaved local edits. A direct legacy notification
      // can still supply the heavy-card payload independently of membership.
      if (stored === membershipMirror) lastMirror = stored;
      if ((incoming.replacedAt ?? 0) > (prev.replacedAt ?? 0)) {
        cancelScheduledSave();
        progressDirty = false;
        heavyDirty = false;
        // the other tab replaced everything: its card content is read back from IndexedDB (or comes whole); what
        // this tab still had to write of the old progress is dropped
        const started = adoptStoredProgress(prev.datasetId, mirror, syncFavorites(incoming), { drop: true });
        invalidateBatches("replaced");
        emit();
        if (!started && typeof indexedDB !== "undefined") void hydrateVaultForDataset(prev.datasetId);
        return;
      }
      if ((prev.replacedAt ?? 0) > (incoming.replacedAt ?? 0)) {
        // this tab replaced the whole progress (reset, import, snapshot restore) after the copy the other tab just
        // wrote was made: that copy is from before the replace, so nothing of it is taken (the old data would come
        // back and the replace generation would go backwards). Write this tab's copy back at once so both tabs and
        // the storage settle on the replaced data.
        if (loadedId === prev.datasetId) {
          progressDirty = true;
          flush();
        }
        return;
      }
      const texts = incoming.texts?.length ? mergeHeavy(incoming.texts, prev.texts, 60) : prev.texts;
      const essays = incoming.essays?.length ? mergeHeavy(incoming.essays, prev.essays, 40) : prev.essays;
      const merged = mergeTabCustomData(prev, incoming);
      const incomingIndex = cardHeavyAvailable() ? readCardHeavyIndex(raw) : null;
      let withCards = { progress: merged, resave: false };
      const fallback = readCardHeavyFallbackRev(raw);
      const status = state.cardHeavyStatus;
      const unversionedOverFallback = !incomingIndex && fallback === null && hc.fallbackRev !== null;
      if (status === "ready" && !hc.hydrated && incomingIndex && hc.fallbackRev !== null) {
        hc.index = { ...hc.index, rev: Math.max(hc.index.rev, incomingIndex.rev) };
        hc.legacyResave = true;
        hc.latest = syncFavorites({ ...retainCardContent(merged, heavyAll(prev)), texts, essays });
        state = { ...state, progress: hc.latest, cardHeavyStatus: "hydrating" };
        heavyHydration = startCardHeavyHydration(hc, mirror);
        emit();
        return;
      }
      if ((status === "error" && !incomingIndex && fallback !== null) || (status === "ready" && !hc.hydrated && incomingIndex)) {
        const patches = status === "ready" && ioLoaded ? ioLoaded.captureHeavyPatch(hc.base, prev) : hc.pendingLocalPatch;
        restartCardHeavyHydration(prev.datasetId, mirror, syncFavorites({ ...merged, texts, essays }), undefined, patches);
        emit();
        return;
      }
      if (status === "hydrating") {
        hc.storageSeq++;
        hc.rawSeen = mirror;
        if (incomingIndex && (hc.mode === "legacy" || hc.legacyResave)) {
          const fields = heavyAll(prev);
          withCards.progress = retainCardContent(merged, fields);
          if (hc.fallbackRev === null && fields.length) hc.legacyResave = true;
        } else if (unversionedOverFallback) {
          withCards.progress = retainCardContent(merged, heavyAll(prev));
          hc.legacyResave = true;
        } else if (!incomingIndex && fallback !== null) {
          hc.index = { ...hc.index, rev: Math.max(hc.index.rev, hc.fallbackRev ?? 0, fallback) };
          hc.mode = "legacy";
          hc.fallbackRev = fallback;
        } else if (!incomingIndex && hc.mode === "synced") hc.legacyResave = true;
      }
      const unseenCustom = () => new Set(Object.keys(merged.custom ?? {}).filter(id => !rawCustom?.[id]));
      if (!incomingIndex && status === "ready" && hc.hydrated && ioLoaded) {
        const unseen = unseenCustom();
        withCards = ioLoaded.reattachCards(prev, merged, hc.index, hc.index, hc.base, unseen, { fallbackRev: fallback, pending: hc.pendingFetch });
        hc.seen = null;
        if (fallback !== null) {
          hc.storageSeq++;
          hc.canDelta ||= hc.mode === "synced";
          hc.protectWhole = hc.pendingFetch.size > 0;
          hc.fallbackRev = Math.max(fallback, hc.fallbackRev ?? 0, hc.index.rev);
          if (!hc.protectWhole) hc.mode = "legacy";
        }
      } else if (unversionedOverFallback && status === "ready" && !hc.hydrated) {
        withCards = { progress: retainCardContent(merged, heavyAll(prev)), resave: true };
      } else if (!incomingIndex && status === "ready" && !hc.hydrated && ioLoaded) {
        const patches = ioLoaded.captureHeavyPatch(hc.base, prev);
        withCards.progress = ioLoaded.applyHeavyPatch(merged, patches);
        withCards.resave = patches.length > 0;
        setBaseFrom(hc, merged);
        if (fallback !== null) {
          hc.index = { ...hc.index, rev: Math.max(hc.index.rev, hc.fallbackRev ?? 0, fallback) };
          hc.fallbackRev = fallback;
        }
      } else if (incomingIndex && status === "ready" && hc.hydrated) withCards = reattachCardHeavy(prev, merged, incomingIndex, unseenCustom());
      else if (incomingIndex && !hc.hydrated && hc.fallbackRev === null && incomingIndex.rev >= hc.index.rev) {
        // still reading back: the newer index is the one to read with
        hc.mode = "synced";
        hc.index = incomingIndex;
        hc.fallbackRev = null;
      }
      state = {
        ...state,
        progress: syncFavorites({
          ...withCards.progress,
          ...(texts?.length ? { texts } : {}),
          ...(essays?.length ? { essays } : {}),
        }),
      };
      emit();
      // this tab held changes the other tab had not seen yet: write the merged copy so both tabs settle on it
      // (the whole format from a tab not yet migrated: its card content goes to IndexedDB too)
      if (hc.protectWhole) void commitHeavy(undefined, hc);
      else if (status === "ready" && (merged !== incoming || withCards.resave || (!incomingIndex && hc.mode === "synced")) && loadedId === prev.datasetId) scheduleSave("progress");
      if (typeof indexedDB !== "undefined") void hydrateVaultForDataset(prev.datasetId);
      return;
    } else {
      return;
    }
    emit();
  } catch (error) {
    console.warn("无法读取其他页面的学习记录", error);
  }
}

/**
 * Another tab wrote compact progress: put card content back into the merged progress (see reattachCards in
 * card-heavy-io.ts; loaded by then, as this runs only once the word list was read back). The next save compares
 * every card again (this tab may hold changes not written yet); cards changed there are read in.
 */
function reattachCardHeavy(prev: Progress, merged: Progress, index: CardHeavyIndex, unseen: Set<string>): { progress: Progress; resave: boolean } {
  if (!ioLoaded) return { progress: merged, resave: false };
  const c = hc;
  if (index.rev >= c.index.rev) c.unseenCustom = unseen;
  const out = ioLoaded.reattachCards(prev, merged, index, c.index, c.base, unseen, { pending: c.pendingFetch });
  c.index = out.index;
  c.seen = null;
  for (const [k, v] of c.pendingFetch) {
    if (v.verify ? !out.progress.custom?.[v.id] : out.index[v.kind]?.[v.id] === undefined) c.pendingFetch.delete(k);
  }
  if (out.fetch.length) {
    // each entry a new object: a read already under way leaves a card announced again meanwhile still to read
    for (const f of out.fetch) c.pendingFetch.set(`${f.kind}:${f.id}`, f);
    queueFetch(c);
  }
  return { progress: out.progress, resave: out.resave };
}

/** Read the cards another tab changed, in turn with the writes (a write queued after it sees them read in). */
function queueFetch(c: HeavyCtx) {
  const run = async () => {
    await fetchPending(c);
    return true;
  };
  heavyChain = heavyChain.then(run, run).catch(() => false);
}

/**
 * Read cards another tab changed and put them into this tab's progress: the fields this tab changed since they were
 * last in sync stay (and are written again when the database lacks them). True when none is left to read; a read
 * that failed is tried again later (and by the next write).
 */
async function fetchPending(c: HeavyCtx): Promise<boolean> {
  if (!c.pendingFetch.size) return true;
  if (!isLive(c)) return false;
  const ds = c.ds;
  const entries = [...c.pendingFetch.entries()];
  const list = entries.map(([, v]) => v);
  const io = ioLoaded ?? (ioLoaded = await loadCardHeavyIo());
  const backend = await cardHeavyBackend();
  const keys = list.map(({ kind, id }) => cardHeavyKey(ds, kind, id));
  let res = await backend.readKeys(ds, keys);
  // Only a missing announced version warrants a second read. For verification,
  // a successful lookup with no record is itself the answer.
  const returned = res.ok && res.records.length < list.length ? new Set(res.records.map(r => r.key)) : undefined;
  if (returned && list.some((item, i) => !item.verify && !returned.has(keys[i]))) {
    await new Promise((r) => setTimeout(r, 120));
    res = await backend.readKeys(ds, keys);
  }
  if (!isLive(c)) return false;
  if (!res.ok) {
    scheduleHeavyRetry();
    return false;
  }
  const found = new Map(res.records.map(r => [`${r.kind}:${r.id}`, r]));
  let reindexed = false;
  const active = entries.filter(([key, token]) => {
    if (c.pendingFetch.get(key) !== token) return false;
    const listed = c.index[token.kind]?.[token.id];
    const record = found.get(key);
    if (record && listed !== undefined && record.hv < listed) { scheduleHeavyRetry(); return false; }
    c.pendingFetch.delete(key);
    if (listed === undefined && !token.verify) return false;
    if (token.kind === "c" && !state.progress.custom?.[token.id]) return false;
    if (record && (listed === undefined || record.hv > listed)) {
      c.index = { ...c.index, [token.kind]: { ...c.index[token.kind], [token.id]: record.hv } };
      if (listed === undefined) reindexed = true;
    }
    return true;
  }).map(([, token]) => token);
  const bases = new Map(list.map(({ kind, id }) => [`${kind}:${id}`, c.base[kind].get(id)]));
  const out = io.mergeFetchedCards(state.progress, active, res.records, bases);
  if (out) {
    for (const [k, v] of out.base) {
      const kind = k.slice(0, 1) as CardHeavyKind;
      if (v) c.base[kind].set(k.slice(2), v);
      else c.base[kind].delete(k.slice(2));
    }
    c.seen = null;
    state = { ...state, progress: out.progress };
    emit();
    if ((out.local || reindexed) && loadedId === ds) scheduleSave("progress");
  }
  return c.pendingFetch.size === 0;
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => flush());
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());
  }
  window.addEventListener("storage", handleStorageEvent);
}

/* ---------- alias migration with snapshots ---------- */

export const listSnapshots = (datasetId: string) =>
  typeof localStorage === "undefined"
    ? []
    : Object.keys(localStorage)
        .filter((k) => k.startsWith(`word-atlas:snapshot:${datasetId}:`))
        .sort();

export async function listSnapshotsAsync(datasetId: string): Promise<string[]> {
  const idb = await listSnapshotsIdb(datasetId);
  return [...new Set([...listSnapshots(datasetId), ...idb])].sort();
}

/** writeSnapshot, once the snapshot is really kept: its key, or null when it could not be. */
async function writeSnapshotConfirmed(p: Progress): Promise<string | null> {
  const key = `word-atlas:snapshot:${p.datasetId}:${Date.now()}`;
  if (typeof indexedDB !== "undefined") return (await putSnapshotIdb(key, p)) ? key : null;
  if (!write(key, p)) return null;
  const keys = listSnapshots(p.datasetId);
  for (const k of keys.slice(0, Math.max(0, keys.length - 5))) localStorage.removeItem(k);
  return key;
}

/** Keep the five newest snapshots; write to IndexedDB when available to spare localStorage quota. */
function writeSnapshot(p: Progress): string {
  const key = `word-atlas:snapshot:${p.datasetId}:${Date.now()}`;
  if (typeof indexedDB !== "undefined") {
    void putSnapshotIdb(key, p);
    return key;
  }
  write(key, p);
  const keys = listSnapshots(p.datasetId);
  for (const k of keys.slice(0, Math.max(0, keys.length - 5))) localStorage.removeItem(k);
  return key;
}

/** Re-read under the write lock, not from a potentially delayed storage event. */
export function refreshJourney() {
  if (!loadedId || typeof localStorage === "undefined") return;
  const raw = localStorage.getItem(progressKey(loadedId));
  if (raw && raw !== lastMirror) handleStorageEvent({ key: progressKey(loadedId), newValue: raw });
  const progress = restoreJourney(state.progress, currentJournal());
  const stored = localStorage.getItem(SETTINGS_KEY);
  const settings = stored || journal.daily
    ? { ...restoredSettings(parseRaw(stored), journal), ...settingsPatch } : state.settings;
  if (progress === state.progress && notifiedSerial === journal.serial && JSON.stringify(state.settings) === JSON.stringify(settings)) return;
  state = { ...state, progress: purgeTombstonedCustomWords(progress), settings };
  emit();
}

export const journeyGuard = () => captureJourney(state, datasetGen, journal.serial);

let onCommitted: (() => void) | undefined;
export function afterJourney(fn: () => void) {
  if (draft) onCommitted = fn;
  else fn();
}

/** Stage reducers privately. The journal setItem is the commit point for progress and
 * optional defaults together. Never navigate, expose an undo, or enqueue a flush on rejection. */
export async function commitJourney(
  guard: JourneyGuard, action: JourneyAction, reduce: () => void,
): Promise<JourneyResult> {
  let committed = false;
  try {
    return await exclusiveJourney<JourneyResult>(() => {
      if (loadedId !== guard.dataset) return "conflict";
      refreshJourney();
      if (!matchesJourney(guard, journeyGuard(), action) || state.cardHeavyStatus !== "ready") return "conflict";
      if (action === "resume") return "ok";
      const before = state;
      draft = before;
      try {
        reduce();
        const changedSettings = draft.settings !== before.settings;
        if (dayKey() !== guard.day) return "conflict";
        if (!changedSettings && draft.progress === before.progress) return action === "start" ? "empty" : "conflict";
        if (action === "replace" && before.progress.session !== draft.progress.session &&
            draft.progress.today === before.progress.today) {
          const legacy = legacyCompletion(before.progress, before.settings);
          if (legacy && !legacy.tooLarge) draft.progress = { ...draft.progress, today: legacy.plan };
        }
        const p = draft.progress === before.progress ? before.progress : withRevision(before.progress,
          { ...draft.progress, ...compactVocab(draft.progress, guard.day) },
          action === "adjust" || action === "replace" || action === "start");
        const settings = draft.settings;
        const publication = publish(currentJournal(), p !== before.progress ? p : undefined, changedSettings ? settings : undefined);
        journal = publication.journal;
        journalText = publication.text;
        committed = true;
        state = { ...before, progress: p, settings };
        onCommitted?.();
        if (changedSettings) {
          wholeSettingsSerial = journal.serial;
          settingsPatch = {};
          settingsDirty = true;
        }
        if (p !== before.progress) progressDirty = true;
      } finally {
        draft = undefined;
        onCommitted = undefined;
      }
      emit();
      flush();
      return storageSaveError || hc.protectWhole ? "partial" : "ok";
    });
  } catch (error) {
    console.error("提交今日旅程失败", error);
    return committed ? "partial" : "failed";
  }
}

/** Destructive confirmations and file reads can outlive the score they were opened on.
 * Keep the lock through persistence. Drop the obsolete recovery copy only once the
 * replacement is durable, without touching another dataset's journal. */
export async function replaceWhileCurrent<T>(guard: JourneyGuard, apply: () => T | Promise<T>): Promise<T> {
  const result = await exclusiveJourney<"conflict" | { value: T }>(async () => {
    refreshJourney();
    if (!matchesJourney(guard, journeyGuard(), "replace")) return "conflict";
    const value = await apply();
    const p = state.progress;
    if (p.datasetId === guard.dataset && p.replacedAt !== guard.replaced && !state.saveError) {
      const current = currentJournal();
      const defaultsChanged = journeyGuard().defaults !== guard.defaults;
      if (current.heads[p.datasetId] || defaultsChanged) {
        const heads = { ...current.heads };
        delete heads[p.datasetId];
        const publication = publish({ ...current, heads }, undefined, defaultsChanged ? state.settings : undefined);
        journal = publication.journal;
        journalText = publication.text;
        if (defaultsChanged) {
          wholeSettingsSerial = journal.serial;
          settingsDirty = true;
          flush();
        }
      }
    }
    return { value };
  });
  if (result === "unavailable") throw new Error("当前环境不支持跨页锁，无法安全替换学习记录。");
  if (result === "conflict") throw new Error("日期、计划或学习进度已变化，请核对后重新操作。");
  return result.value;
}

export const store = {
  get: () => state,
  /** Move alias records onto their primary ids. Saves a snapshot first; changes nothing when already migrated. */
  migrateAliases(aliases: AliasMap) {
    const { progress, report } = migrateAliasesPure(state.progress, aliases);
    if (!report.changed) return { ...report, snapshot: null as string | null };
    const snapshot = writeSnapshot(state.progress);
    state = { ...state, progress: syncFavorites(withRevision(state.progress, progress, true, true)) };
    markDirty("all");
    emit();
    flush();
    return { ...report, snapshot };
  },
  /** Replace the current progress with a snapshot taken earlier (keeps everything else). */
  restoreSnapshot(key: string): boolean {
    const raw = read<Progress>(key);
    if (!raw) return false;
    const prevReplaced = state.progress.replacedAt ?? 0;
    if (raw.datasetId !== state.progress.datasetId) return false;
    const restored = sanitizeProgress({ ...raw, session: null, today: undefined, journey: undefined }, state.progress.datasetId);
    state = { ...state, progress: { ...restored, replacedAt: Math.max(Date.now(), prevReplaced + 1) } };
    markCardHeavyReplaced();
    markDirty("all");
    emit();
    flush();
    return true;
  },
  async restoreSnapshotAsync(key: string): Promise<boolean> {
    const guard = journeyGuard();
    const raw = (await getSnapshotIdb(key)) ?? read<Progress>(key);
    if (!raw || raw.datasetId !== guard.dataset) return false;
    return replaceWhileCurrent(guard, async () => {
      const prevReplaced = state.progress.replacedAt ?? 0;
      const restored = sanitizeProgress({ ...raw, session: null, today: undefined, journey: undefined }, guard.dataset);
      state = { ...state, progress: { ...restored, replacedAt: Math.max(Date.now(), prevReplaced + 1) } };
      markCardHeavyReplaced();
      markDirty("all");
      emit();
      flush();
      await heavyChain;
      return !state.saveError;
    });
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  useDataset(datasetId: string) {
    flush();
    const switching = loadedId !== null && loadedId !== datasetId;
    const text = readRaw(datasetId);
    loadedId = datasetId;
    lastMirror = text;
    const raw = parseRaw(text);
    const loaded = sanitizeProgress(raw, datasetId);
    // Make space for the first journal write even when an earlier client
    // already filled the quota. Preserve the exact heavy-card representation.
    if (isObj(raw) && isObj(raw.vocab) && Object.entries(raw.vocab).some(([day, row]) => {
      const kept = loaded.vocab?.[day];
      return !kept || (isObj(row) && isObj(row.changes) && Object.keys(row.changes).length > Object.keys(kept.changes ?? {}).length);
    })) {
      writeMirror(loaded, { ...raw, vocab: loaded.vocab, scoreHistory: loaded.scoreHistory });
    }
    const started = adoptStoredProgress(datasetId, lastMirror, recover(loaded));
    if (switching) invalidateBatches("dataset");
    emit();
    if (!started) void hydrateVaultForDataset(datasetId);
  },
  /**
   * Wait until the word list's card content is read back from IndexedDB (and its texts / essays from the vault).
   * True when progress is whole and `datasetId` is still the one open (and, with `gen`, not reopened meanwhile).
   */
  async waitHydrated(datasetId: string, gen?: number): Promise<boolean> {
    for (let i = 0; i < 20 && state.progress.datasetId === datasetId && state.cardHeavyStatus === "hydrating"; i++) await heavyHydration;
    await vaultHydrating.get(datasetId);
    if (gen !== undefined && gen !== datasetGen) return false;
    return state.progress.datasetId === datasetId && state.cardHeavyStatus === "ready";
  },
  /** Whether `datasetId` is the word list open in the store (opened, not only shown). */
  isOpen: (datasetId: string) => loadedId === datasetId && state.progress.datasetId === datasetId,
  /** The current load generation (see waitHydrated). */
  datasetGen: () => datasetGen,
  /**
   * Read the card content again after it could not be read (the error screen's 重试). `acceptMissing`: the database
   * is known to have lost cards (cleared by the browser): read on with what is there, the index following it.
   */
  retryCardHeavy(opts?: { acceptMissing?: boolean }) {
    const ds = loadedId;
    if (!ds || state.cardHeavyStatus !== "error") return;
    datasetGen++;
    restartCardHeavyHydration(ds, readRaw(ds), state.progress, opts, hc.pendingLocalPatch);
    syncSaveError();
    emit();
  },
  /** Why the card content is not read back (the error screen tells): the read failed, or cards are missing from the database. */
  cardHeavyProblem: () => heavyProblem,
  /**
   * migrateAliases once the card content is read back (it moves that content too), and only once its snapshot is
   * really kept: null (nothing changed) when the content could not be read, the snapshot not written, or the word
   * list reopened, switched or replaced meanwhile (`gen`, default the current one).
   */
  async migrateAliasesAsync(aliases: AliasMap, gen?: number) {
    const ds = state.progress.datasetId;
    const g = gen ?? datasetGen;
    if (!(await store.waitHydrated(ds, g))) return null;
    const first = migrateAliasesPure(state.progress, aliases).report;
    if (!first.changed) return { ...first, snapshot: null as string | null };
    const snapshot = await writeSnapshotConfirmed(state.progress);
    const still = datasetGen === g && state.progress.datasetId === ds && loadedId === ds && state.cardHeavyStatus === "ready";
    if (!snapshot || !still) return null;
    // on progress as it is now (it may have changed while the snapshot was written)
    const { progress, report } = migrateAliasesPure(state.progress, aliases);
    if (!report.changed) return { ...report, snapshot };
    state = { ...state, progress: syncFavorites(withRevision(state.progress, progress, true, true)) };
    markDirty("all");
    emit();
    flush();
    return { ...report, snapshot };
  },
  /**
   * Store the cards changed so far in IndexedDB together with a batch job record (one transaction: a job never says
   * a card was written when it was not). Without IndexedDB, saves to localStorage. True once kept.
   */
  async commitCardsWithJob(datasetId: string, job: StoredJob | null, guard?: JobGuard): Promise<boolean> {
    return (await store.commitJob(datasetId, job, guard)) === "ok";
  },
  /** commitCardsWithJob, telling a write refused because another tab holds the job now ("rejected") from a failure. */
  async commitJob(datasetId: string, job: StoredJob | null, guard?: JobGuard): Promise<CardCommitOutcome> {
    if (state.progress.datasetId !== datasetId || loadedId !== datasetId || hc.ds !== datasetId) return "failed";
    if (!cardHeavyAvailable()) {
      progressDirty = true;
      flush();
      return state.saveError ? "failed" : "ok";
    }
    hc.latest = state.progress;
    const out = await commitHeavyOutcome(hc, { job, guard });
    return out === "ok" && state.progress.datasetId !== datasetId ? "failed" : out;
  },
  /**
   * Put a batch on the cards and keep it with its job, as one guarded write (see commitBatchHeavy): `prepare` gets the
   * progress when the write's turn comes and gives the progress with the batch on it and the job. Memory is not
   * touched unless the write went through: a write refused ("rejected": another tab holds the job) or failed leaves
   * nothing of the batch behind, in memory or for a later save. Without IndexedDB: memory, then localStorage.
   */
  async commitBatchWithJob(datasetId: string, prepare: BatchPrepare, guard: JobGuard): Promise<CardCommitOutcome> {
    if (state.progress.datasetId !== datasetId || loadedId !== datasetId || hc.ds !== datasetId) return "failed";
    if (!cardHeavyAvailable()) {
      const { next } = prepare(state.progress);
      if (next) store.progress(() => next);
      progressDirty = true;
      flush();
      return state.saveError ? "failed" : "ok";
    }
    hc.latest = state.progress;
    const out = await commitBatchHeavy(hc, prepare, guard);
    return out === "ok" && state.progress.datasetId !== datasetId ? "failed" : out;
  },
  /** Called when progress is replaced as a whole or another word list is opened (running batch jobs stop). */
  onProgressReplaced(fn: (reason: "dataset" | "replaced") => void) {
    batchInvalidators.add(fn);
    return () => batchInvalidators.delete(fn);
  },
  progress(fn: (p: Progress) => Progress) {
    if (draft) {
      const previous = draft.progress;
      let progress = fn(previous);
      if (progress.session !== previous.session && progress.vocab === previous.vocab) {
        const saved = preserveLegacyScores(previous);
        if (saved !== previous) progress = { ...progress, vocab: saved.vocab, scoreHistory: saved.scoreHistory };
      }
      draft = { ...draft, progress };
      return;
    }
    const prev = state.progress;
    const value = fn(prev);
    if (value === prev) return;
    const membershipChanged = value.decks !== prev.decks || value.hidden !== prev.hidden || value.coreMigrated !== prev.coreMigrated ||
      value.bookmarks !== prev.bookmarks || value.suspendedLeeches !== prev.suspendedLeeches;
    const synced = syncFavorites(value);
    const checked = membershipChanged ? pruneDailyQueue(synced) : synced;
    const next = checked.session !== prev.session || checked.today !== prev.today
      ? withRevision(prev, checked, true, true) : checked;
    if (prev.texts !== next.texts || prev.essays !== next.essays) heavyDirty = true;
    if (prev.texts?.length && !next.texts?.length) {
      pendingClearTexts.add(next.datasetId);
      heavyDirty = true;
    }
    if (next.texts?.length) pendingClearTexts.delete(next.datasetId);
    if (prev.essays?.length && !next.essays?.length) {
      pendingClearEssays.add(next.datasetId);
      heavyDirty = true;
    }
    if (next.essays?.length) pendingClearEssays.delete(next.datasetId);
    state = { ...state, progress: next };
    emit();
    scheduleSave("progress");
  },
  settings(patch: Partial<Settings>) {
    if (draft) {
      draft = { ...draft, settings: { ...draft.settings, ...patch } };
      return;
    }
    settingsPatch = { ...settingsPatch, ...patch };
    state = { ...state, settings: { ...state.settings, ...patch } };
    emit();
    scheduleSave("settings");
  },
};

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) {
      return false;
    }
  }
  return true;
}

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(state), () => select(state));
}

/**
 * Subscribe to a derived slice object/tuple without re-rendering when unselected store branches change.
 * Caches the previous snapshot in a ref so React 19 useSyncExternalStore receives a referentially stable value.
 */
export function useStoreShallow<T>(select: (s: State) => T): T {
  const cacheRef = useRef<{ has: boolean; val: T }>({ has: false, val: undefined as T });
  const getSnapshot = () => {
    const next = select(state);
    if (cacheRef.current.has && shallowEqual(cacheRef.current.val, next)) {
      return cacheRef.current.val;
    }
    cacheRef.current = { has: true, val: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

export function toggleBookmark(id: string) {
  store.progress((p) => {
    const removing = p.bookmarks.includes(id);
    const next: Progress = {
      ...p,
      bookmarks: removing ? p.bookmarks.filter((x) => x !== id) : [id, ...p.bookmarks],
    };
    return removing ? markTombstone(next, `bookmark:${id}`) : clearTombstone(next, `bookmark:${id}`);
  });
}

/* ---------- backup & reset ---------- */

const backupActions = createBackupActions({
  getState: () => state,
  setState: (next) => {
    wholeSettingsSerial = journal.serial;
    settingsPatch = {};
    state = next;
  },
  updateSettings: (patch) => store.settings(patch),
  flush,
  emit,
  markDirty,
  hydrateVault: hydrateVaultForDataset,
  waitHeavyWrite: (id) => vaultWriting.get(id),
  queueHeavySave,
  waitCardsReady: async (id, gen) => {
    if (!(await store.waitHydrated(id, gen))) return false;
    return state.cardHeavyStatus === "ready";
  },
  datasetGen: () => datasetGen,
  settleCards: async (id) => {
    // what is waiting to be saved goes now; cards another tab wrote are read in (once more when that failed)
    flush();
    const c = hc;
    if (c.ds === id && c.pendingFetch.size) queueFetch(c);
    await heavyChain;
    return { pendingFetch: c.ds === id ? c.pendingFetch.size : 0, unsaved: heavyFailed.has(id) };
  },
  markCardsReplaced: markCardHeavyReplaced,
  commitCards: () => (cardHeavyAvailable() ? commitHeavy() : Promise.resolve(true)),
});

/** Whether progress holds the card content (false while it is read back from IndexedDB, or when that failed). */
export const isCardHeavyReady = () => state.cardHeavyStatus === "ready";

export const markBackupExported = backupActions.markBackupExported;
export const exportBackup = backupActions.exportBackup;
export const exportBackupAsync = backupActions.exportBackupAsync;
export const importBackup = backupActions.importBackup;
export const importBackupAsync = backupActions.importBackupAsync;

export function resetProgress() {
  const id = state.progress.datasetId;
  const prevReplaced = state.progress.replacedAt ?? 0;
  state = { ...state, progress: { ...emptyProgress(id), replacedAt: Math.max(Date.now(), prevReplaced + 1) } };
  markCardHeavyReplaced();
  pendingClearAll.add(id);
  if (typeof indexedDB !== "undefined") void queueHeavySave(state.progress, { clear: true });
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem("fb2.mock.v1");
      localStorage.removeItem("fb2.mock.last.v1");
    } catch {
      /* ignore quota or private mode storage errors */
    }
  }
  emit();
  markDirty("all");
  flush({ skipHeavy: true });
}
