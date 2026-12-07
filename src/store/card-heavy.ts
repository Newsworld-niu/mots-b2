/**
 * IndexedDB store (`fb2-card-heavy`) for what the learner put on word cards themselves: own meanings, examples,
 * collocations, 注意点, near / opposite words and family (`edits` of atlas words, `custom` own words). Thousands of
 * cards of it no longer fit localStorage's ~5 MB, so localStorage keeps only the light part of each card and a small
 * version index (`cardHeavyIndex`); the rest is here, one record per word.
 *
 * A database of its own (not a new version of fb2-vault), so a tab still open on an older version never has its
 * vault upgraded under it. Stores:
 *  - `cards`: key `${datasetId}:e:${wordId}` (atlas word edit) or `${datasetId}:c:${wordId}` (own word):
 *    `{ key, datasetId, kind, id, hv, fields }`, `hv` the version that wrote it;
 *  - `meta`: key datasetId: `{ datasetId, v: 1, rev, migratedAt }`;
 *  - `jobs`: key datasetId: the deck page's batch AI 讲解 task (one per word list), committed with the cards it wrote.
 *
 * Reads say whether they failed (`ok: false`), so a broken database is never taken for an empty one.
 */
import type { CustomWord, Progress, WordEdit } from "./types";

export type CardHeavyKind = "e" | "c";

/** The heavy part of a card (an atlas word's edit has a `tip`, an own word a `note`). */
export interface CardHeavyFields {
  senses?: WordEdit["senses"];
  ex?: WordEdit["ex"];
  col?: string[];
  tip?: string;
  note?: string;
  syn?: string[];
  ant?: string[];
  fam?: string[];
}

export interface CardHeavyRecord {
  key: string;
  datasetId: string;
  kind: CardHeavyKind;
  id: string;
  hv: number;
  fields: CardHeavyFields;
}

export interface CardHeavyMeta {
  datasetId: string;
  v: 1;
  rev: number;
  migratedAt: number;
  /** The progress generation (Progress.replacedAt) these cards belong to: older ones never come back after a reset or import. */
  replacedAt?: number;
}

/**
 * Kept in localStorage beside the light progress (never in memory's progress, a backup or a sync payload):
 * which words have a record here and the version that wrote it. `v: 1` marks progress whose heavy parts are here;
 * progress without it is the older, whole format.
 */
export interface CardHeavyIndex {
  v: 1;
  rev: number;
  e?: Record<string, number>;
  c?: Record<string, number>;
}

/** A job record as stored (the batch module checks its shape). */
export interface StoredJob {
  datasetId: string;
  [k: string]: unknown;
}

export const EDIT_HEAVY_KEYS = ["senses", "ex", "col", "tip", "syn", "ant", "fam"] as const;
export const CUSTOM_HEAVY_KEYS = ["senses", "ex", "col", "note", "syn", "ant", "fam"] as const;

export const cardHeavyKey = (datasetId: string, kind: CardHeavyKind, id: string) => `${datasetId}:${kind}:${id}`;

/** The heavy fields of a card, or null when it has none (`fam: []` counts: it clears the atlas's family). */
export function extractCardHeavy(kind: CardHeavyKind, item: WordEdit | CustomWord | undefined): CardHeavyFields | null {
  if (!item) return null;
  const keys = kind === "e" ? EDIT_HEAVY_KEYS : CUSTOM_HEAVY_KEYS;
  const src = item as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let any = false;
  for (const k of keys) {
    if (src[k] !== undefined) {
      out[k] = src[k];
      any = true;
    }
  }
  return any ? (out as CardHeavyFields) : null;
}

/** A card without its heavy fields (the same object when it has none). */
export function stripCardHeavy<T extends WordEdit | CustomWord>(kind: CardHeavyKind, item: T): T {
  const keys = kind === "e" ? EDIT_HEAVY_KEYS : CUSTOM_HEAVY_KEYS;
  const src = item as Record<string, unknown>;
  if (!keys.some((k) => src[k] !== undefined)) return item;
  const out: Record<string, unknown> = { ...src };
  for (const k of keys) delete out[k];
  return out as T;
}

/** The index as read from localStorage (untrusted); null when there is none (older, whole format). */
export function readCardHeavyIndex(raw: unknown): CardHeavyIndex | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const x = (raw as Record<string, unknown>).cardHeavyIndex;
  if (!x || typeof x !== "object" || Array.isArray(x)) return null;
  const r = x as Record<string, unknown>;
  if (r.v !== 1) return null;
  const rev = typeof r.rev === "number" && Number.isFinite(r.rev) && r.rev >= 0 ? r.rev : 0;
  const map = (m: unknown) => {
    if (!m || typeof m !== "object" || Array.isArray(m)) return undefined;
    const out: Record<string, number> = {};
    for (const [k, v] of Object.entries(m as Record<string, unknown>)) if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
    return Object.keys(out).length ? out : undefined;
  };
  const e = map(r.e);
  const c = map(r.c);
  return { v: 1, rev, ...(e ? { e } : {}), ...(c ? { c } : {}) };
}

/**
 * The version of fb2-card-heavy a whole progress written to localStorage (after a failed IndexedDB write of a word list
 * already migrated) supersedes: records up to it are older than that whole copy (what it lacks was deleted), so they
 * never come back into it. Null when there is none.
 */
export function readCardHeavyFallbackRev(raw: unknown): number | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const v = (raw as Record<string, unknown>).cardHeavyFallbackRev;
  return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null;
}

/**
 * Progress as written to localStorage once its heavy card parts live in IndexedDB: every edit and own word without
 * them (an edit left empty is dropped: the index still lists it), plus the index.
 */
export function compactCardHeavyForLocalStorage(p: Progress, index: CardHeavyIndex): Progress & { cardHeavyIndex: CardHeavyIndex } {
  let edits: Record<string, WordEdit> | undefined;
  if (p.edits) {
    edits = {};
    for (const [id, e] of Object.entries(p.edits)) {
      const light = stripCardHeavy("e", e);
      if (Object.keys(light).length) edits[id] = light;
    }
  }
  let custom: Record<string, CustomWord> | undefined;
  if (p.custom) {
    custom = {};
    for (const [id, c] of Object.entries(p.custom)) custom[id] = stripCardHeavy("c", c);
  }
  const { edits: _e, custom: _c, ...rest } = p;
  void _e;
  void _c;
  return {
    ...rest,
    ...(edits && Object.keys(edits).length ? { edits } : {}),
    ...(custom && Object.keys(custom).length ? { custom } : {}),
    cardHeavyIndex: index,
  };
}

/* ---------- backend (IndexedDB, or a stand-in in tests) ---------- */

/** One card's heavy fields this tab changed: merged, inside the write's transaction, into the latest stored record. */
export interface CardHeavyChange {
  kind: CardHeavyKind;
  id: string;
  set: CardHeavyFields;
  unset: (keyof CardHeavyFields)[];
  /**
   * The version of the record this tab last knew (its index); absent for a card this tab never knew stored. A record
   * known at a version and gone since was deleted (by another tab): a late change to it does not bring it back.
   */
  baseHv?: number;
}

/**
 * What the stored batch job must be for a write of it to go through (it is refused when another tab took the job
 * over or replaced it meanwhile): its jobId (null: none stored) and, when given, the run that wrote it last.
 */
export interface JobGuard {
  jobId: string | null;
  runId?: string | null;
}

/** Whether the stored job (raw, untrusted) is the one `guard` expects. */
export function jobGuardOk(stored: unknown, guard: JobGuard | undefined): boolean {
  if (!guard) return true;
  const s = stored && typeof stored === "object" ? (stored as Record<string, unknown>) : null;
  const jobId = s && typeof s.jobId === "string" ? s.jobId : null;
  if (jobId !== guard.jobId) return false;
  if (guard.runId === undefined) return true;
  const runId = s && typeof s.runId === "string" ? s.runId : null;
  return runId === guard.runId;
}

export interface CardHeavyCommit {
  datasetId: string;
  /** Drop every record of the dataset and write `puts` instead (a migration, an import, a reset). */
  replace?: boolean;
  expectRev?: number;
  puts?: { kind: CardHeavyKind; id: string; fields: CardHeavyFields }[];
  /** Field changes (not with `replace`). */
  changes?: CardHeavyChange[];
  /** Records nothing lists any more: deleted only while still at that version. */
  orphans?: { key: string; hv: number }[];
  /** The version this tab knows: the write's version is above it and above the stored one. */
  minRev: number;
  /** The progress generation written for: a write for an older one than stored is refused (`stale`). */
  replacedAt: number;
  /** The batch job to keep with these cards (null: delete it; undefined: leave it). */
  job?: StoredJob | null;
  /**
   * With a job: the whole write (cards, meta and job) goes through only while the stored job is still the one expected;
   * otherwise nothing is written (`jobRejected`: another tab took the job over or replaced it).
   */
  jobGuard?: JobGuard;
}

/** A card as the write left it (fields null: no record any more). */
export interface CardHeavyCommitted {
  kind: CardHeavyKind;
  id: string;
  hv: number;
  fields: CardHeavyFields | null;
}

export type CardHeavyCommitResult =
  | {
      ok: true;
      /** The version written (the stored one when nothing was). */
      rev: number;
      /** The cards changed or replaced, as now stored. */
      records: CardHeavyCommitted[];
      /** Every record of the dataset after the write: given when another tab had written since `minRev`. */
      all?: CardHeavyRecord[];
    }
  /** `jobRejected`: nothing written, the stored job is no longer the one `jobGuard` expected. */
  | { ok: false; stale?: boolean; conflict?: boolean; jobRejected?: boolean };

export type CardHeavyRead = { ok: true; records: CardHeavyRecord[]; meta: CardHeavyMeta | null } | { ok: false };

export interface CardHeavyBackend {
  readDataset(datasetId: string): Promise<CardHeavyRead>;
  readKeys(datasetId: string, keys: string[]): Promise<{ ok: true; records: CardHeavyRecord[] } | { ok: false }>;
  /** One transaction over cards, meta and jobs: ok once it has committed. */
  commit(op: CardHeavyCommit): Promise<CardHeavyCommitResult>;
  loadJob(datasetId: string): Promise<{ ok: true; job: unknown } | { ok: false }>;
  saveJob(job: StoredJob): Promise<boolean>;
  /** False when it failed, or the stored job is no longer the one `guard` expects (nothing deleted then). */
  deleteJob(datasetId: string, guard?: JobGuard): Promise<boolean>;
}

let override: CardHeavyBackend | null = null;
let io: Promise<typeof import("./card-heavy-io")> | null = null;

/** The IndexedDB side (loaded on first use: it is only needed once a word list is read or written). */
export const loadCardHeavyIo = () => (io ??= import("./card-heavy-io"));

/** The backend in use (tests put a stand-in in). */
export async function cardHeavyBackend(): Promise<CardHeavyBackend> {
  return override ?? (await loadCardHeavyIo()).idbCardHeavyBackend;
}

export function setCardHeavyBackendForTest(b: CardHeavyBackend | null) {
  override = b;
}

/** Whether card content can go to IndexedDB here (a stand-in backend in tests counts). */
export const cardHeavyAvailable = () => override !== null || typeof indexedDB !== "undefined";

export async function resetCardHeavyConnection(): Promise<void> {
  if (io) (await io).resetCardHeavyIdbConnection();
}
