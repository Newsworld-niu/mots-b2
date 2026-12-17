/**
 * The IndexedDB side of fb2-card-heavy (see card-heavy.ts): the database, reading records back (checked), and how
 * what is read is put back into progress. Loaded on demand, out of the first-screen bundle.
 */
import { createIdb } from "../lib/idb";
import { sanitizeUserData } from "./sanitize";
import {
  CUSTOM_HEAVY_KEYS,
  EDIT_HEAVY_KEYS,
  cardHeavyKey,
  extractCardHeavy,
  stripCardHeavy,
  type CardHeavyBackend,
  type CardHeavyChange,
  type CardHeavyCommit,
  type CardHeavyCommitResult,
  type CardHeavyCommitted,
  type CardHeavyFields,
  type CardHeavyIndex,
  type CardHeavyKind,
  type CardHeavyMeta,
  type CardHeavyRecord,
  type StoredJob,
  jobGuardOk,
} from "./card-heavy";
import type { CustomWord, Progress, WordEdit } from "./types";

const DB = "fb2-card-heavy";
const CARDS = "cards";
const META = "meta";
const JOBS = "jobs";

/** Deep equality of plain JSON values (arrays in order, objects by key; an undefined key counts as absent). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJson(a[i], b[i])) return false;
    return true;
  }
  const ra = a as Record<string, unknown>;
  const rb = b as Record<string, unknown>;
  for (const k of Object.keys(ra)) if (ra[k] !== undefined && !sameJson(ra[k], rb[k])) return false;
  for (const k of Object.keys(rb)) if (rb[k] !== undefined && ra[k] === undefined) return false;
  return true;
}

/** Same heavy content, compared all the way down (an example's French or Chinese changed in place counts). */
export function sameCardHeavy(a: CardHeavyFields | null, b: CardHeavyFields | null): boolean {
  if (a === b) return true;
  return sameJson(a ?? {}, b ?? {});
}

export const heavyKeysOf = (kind: CardHeavyKind): readonly (keyof CardHeavyFields)[] => (kind === "e" ? EDIT_HEAVY_KEYS : CUSTOM_HEAVY_KEYS);

/**
 * What changed in a card's heavy part from `before` to `after`, field by field: fields to set and fields taken off.
 * Null when nothing changed.
 */
export function diffCardHeavy(
  kind: CardHeavyKind,
  before: CardHeavyFields | null,
  after: CardHeavyFields | null,
): { set: CardHeavyFields; unset: (keyof CardHeavyFields)[] } | null {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const set: Record<string, unknown> = {};
  const unset: (keyof CardHeavyFields)[] = [];
  for (const k of heavyKeysOf(kind)) {
    if (sameJson(a[k], b[k])) continue;
    if (a[k] === undefined) unset.push(k);
    else set[k] = a[k];
  }
  return Object.keys(set).length || unset.length ? { set: set as CardHeavyFields, unset } : null;
}

/**
 * A card this tab holds (`cur`), rebased on a newer version of its heavy part (`theirs`): fields this tab changed since
 * `before` keep this tab's value, the others take `theirs`. `local` tells whether any field of this tab's stayed and
 * differs from `theirs` (it then still has to be written).
 */
export function rebaseCardHeavy(
  kind: CardHeavyKind,
  cur: CardHeavyFields | null,
  before: CardHeavyFields | null,
  theirs: CardHeavyFields | null,
): { fields: CardHeavyFields; local: boolean } {
  const c = (cur ?? {}) as Record<string, unknown>;
  const b = (before ?? {}) as Record<string, unknown>;
  const t = (theirs ?? {}) as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  let local = false;
  for (const k of heavyKeysOf(kind)) {
    let v: unknown;
    if (!sameJson(c[k], b[k])) {
      v = c[k];
      if (!sameJson(v, t[k])) local = true;
    } else {
      v = t[k];
    }
    if (v !== undefined) out[k] = v;
  }
  return { fields: out as CardHeavyFields, local };
}

/**
 * What a commit does to the stored records, given the stored meta and a way to read a stored record: shared by the
 * IndexedDB backend (inside its transaction) and the memory one, so both behave alike.
 */
export function planCardHeavyCommit(
  op: CardHeavyCommit,
  meta: CardHeavyMeta | null,
  stored: (key: string) => CardHeavyRecord | null,
): { stale: true; conflict?: boolean } | { stale: false; rev: number; bump: boolean; puts: CardHeavyRecord[]; deletes: string[]; records: CardHeavyCommitted[]; meta: CardHeavyMeta | null } {
  if ((meta?.replacedAt ?? 0) > op.replacedAt) return { stale: true };
  const storedRev = meta?.rev ?? 0;
  if (op.replace && (meta?.replacedAt ?? 0) === op.replacedAt && op.expectRev !== undefined && op.expectRev !== storedRev) return { stale: true, conflict: true };
  const bump = !!op.replace || !!op.changes?.length;
  const rev = bump ? Math.max(storedRev, op.minRev) + 1 : storedRev;
  const puts: CardHeavyRecord[] = [];
  const deletes: string[] = [];
  const records: CardHeavyCommitted[] = [];
  const ds = op.datasetId;
  if (op.replace) {
    for (const { kind, id, fields } of op.puts ?? []) {
      puts.push({ key: cardHeavyKey(ds, kind, id), datasetId: ds, kind, id, hv: rev, fields });
      records.push({ kind, id, hv: rev, fields });
    }
  } else {
    for (const ch of op.changes ?? []) {
      const key = cardHeavyKey(ds, ch.kind, ch.id);
      const cur = stored(key);
      if (!cur && (ch.baseHv ?? 0) > 0 && storedRev > ch.baseHv!) {
        // known stored at baseHv and gone since: deleted (by another tab) after this tab last knew it; a late
        // change does not bring it back (the caller learns it is gone)
        records.push({ kind: ch.kind, id: ch.id, hv: storedRev, fields: null });
        continue;
      }
      const fields: Record<string, unknown> = { ...(cur?.fields ?? {}) };
      Object.assign(fields, ch.set);
      for (const k of ch.unset) delete fields[k];
      for (const k of Object.keys(fields)) if (fields[k] === undefined) delete fields[k];
      if (Object.keys(fields).length) {
        puts.push({ key, datasetId: ds, kind: ch.kind, id: ch.id, hv: rev, fields: fields as CardHeavyFields });
        records.push({ kind: ch.kind, id: ch.id, hv: rev, fields: fields as CardHeavyFields });
      } else {
        deletes.push(key);
        records.push({ kind: ch.kind, id: ch.id, hv: rev, fields: null });
      }
    }
  }
  for (const o of op.orphans ?? []) {
    const cur = stored(o.key);
    if (cur && cur.hv === o.hv && !puts.some((p) => p.key === o.key)) deletes.push(o.key);
  }
  const nextMeta: CardHeavyMeta | null = bump
    ? { datasetId: ds, v: 1, rev, migratedAt: Date.now(), replacedAt: op.replace ? op.replacedAt : Math.max(meta?.replacedAt ?? 0, op.replacedAt) }
    : null;
  return { stale: false, rev, bump, puts, deletes, records, meta: nextMeta };
}

/** Heavy fields read back from the database (untrusted), cleaned as stored progress is; null when nothing is left. */
export function sanitizeCardHeavyFields(kind: CardHeavyKind, raw: unknown): CardHeavyFields | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  if (kind === "e") {
    const edit = sanitizeUserData({ edits: { x: raw } }).edits?.x;
    return extractCardHeavy("e", edit);
  }
  const word = sanitizeUserData({ custom: { "u-xxxxxxxx": { ...(raw as Record<string, unknown>), w: "x", zh: "x", pos: "" } } }).custom?.["u-xxxxxxxx"];
  return extractCardHeavy("c", word);
}

/** A record read back, checked; null when it is not one of this dataset's. */
function sanitizeRecord(datasetId: string, raw: unknown): CardHeavyRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (r.datasetId !== datasetId || (r.kind !== "e" && r.kind !== "c") || typeof r.id !== "string" || !r.id) return null;
  const hv = typeof r.hv === "number" && Number.isFinite(r.hv) && r.hv >= 0 ? r.hv : 0;
  const fields = sanitizeCardHeavyFields(r.kind, r.fields);
  if (!fields) return null;
  return { key: cardHeavyKey(datasetId, r.kind, r.id), datasetId, kind: r.kind, id: r.id, hv, fields };
}

const heavyIdb = createIdb(DB, 1, (d) => {
  if (!d.objectStoreNames.contains(CARDS)) d.createObjectStore(CARDS);
  if (!d.objectStoreNames.contains(META)) d.createObjectStore(META);
  if (!d.objectStoreNames.contains(JOBS)) d.createObjectStore(JOBS);
});

const rangeOf = (datasetId: string) =>
  typeof IDBKeyRange !== "undefined" ? IDBKeyRange.bound(`${datasetId}:`, `${datasetId}:\uffff`) : undefined;

/** Run `fn` in one transaction; resolve with its value once committed, null when anything failed. */
async function inTx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction, done: (v: T) => void) => void): Promise<{ ok: true; value: T } | { ok: false }> {
  const attempt = (db: IDBDatabase) =>
    new Promise<{ ok: true; value: T } | { ok: false } | "retry">((resolve) => {
      let value: T | undefined;
      try {
        const t = db.transaction(stores, mode);
        t.oncomplete = () => resolve({ ok: true, value: value as T });
        t.onerror = () => resolve({ ok: false });
        t.onabort = () => resolve({ ok: false });
        fn(t, (v) => {
          value = v;
        });
      } catch (err) {
        const retryable = err instanceof Error && (err.name === "InvalidStateError" || /closing|closed/i.test(err.message));
        resolve(retryable ? "retry" : { ok: false });
      }
    });
  const db = await heavyIdb.open();
  if (!db) return { ok: false };
  const first = await attempt(db);
  if (first !== "retry") return first;
  heavyIdb.reset();
  const fresh = await heavyIdb.open();
  if (!fresh) return { ok: false };
  const second = await attempt(fresh);
  return second === "retry" ? { ok: false } : second;
}

/** A meta record read back (untrusted); null when there is none (or it is not one). */
function readMeta(datasetId: string, raw: unknown): CardHeavyMeta | null {
  const m = raw as Partial<CardHeavyMeta> | null | undefined;
  return m && typeof m === "object" && m.datasetId === datasetId && typeof m.rev === "number" && Number.isFinite(m.rev)
    ? { datasetId, v: 1, rev: m.rev, migratedAt: typeof m.migratedAt === "number" ? m.migratedAt : 0, replacedAt: typeof m.replacedAt === "number" ? m.replacedAt : 0 }
    : null;
}

export const idbCardHeavyBackend: CardHeavyBackend = {
  async readDataset(datasetId) {
    const r = await inTx<{ rows: unknown[]; meta: unknown }>([CARDS, META], "readonly", (t, done) => {
      const out: { rows: unknown[]; meta: unknown } = { rows: [], meta: null };
      const range = rangeOf(datasetId);
      const all = range ? t.objectStore(CARDS).getAll(range) : t.objectStore(CARDS).getAll();
      all.onsuccess = () => {
        out.rows = Array.isArray(all.result) ? all.result : [];
        done(out);
      };
      const m = t.objectStore(META).get(datasetId);
      m.onsuccess = () => {
        out.meta = m.result ?? null;
        done(out);
      };
    });
    if (!r.ok) return { ok: false };
    const records = r.value.rows.map((x) => sanitizeRecord(datasetId, x)).filter((x): x is CardHeavyRecord => !!x);
    return { ok: true, records, meta: readMeta(datasetId, r.value.meta) };
  },
  async readKeys(datasetId, keys) {
    if (!keys.length) return { ok: true, records: [] };
    const r = await inTx<unknown[]>([CARDS], "readonly", (t, done) => {
      const out: unknown[] = [];
      const s = t.objectStore(CARDS);
      for (const k of keys) {
        const req = s.get(k);
        req.onsuccess = () => {
          if (req.result) out.push(req.result);
        };
      }
      done(out);
    });
    if (!r.ok) return { ok: false };
    return { ok: true, records: r.value.map((x) => sanitizeRecord(datasetId, x)).filter((x): x is CardHeavyRecord => !!x) };
  },
  async commit(op) {
    const stores = op.job === undefined ? [CARDS, META] : [CARDS, META, JOBS];
    let stale = false;
    let conflict = false;
    let rejected = false;
    const r = await inTx<CardHeavyCommitResult>(stores, "readwrite", (t, done) => {
      const cards = t.objectStore(CARDS);
      const metaStore = t.objectStore(META);
      const metaReq = metaStore.get(op.datasetId);
      // with a guarded job, nothing is written unless the stored job is still the one expected (read in this
      // transaction). Both reads must have landed before the plan runs: never lean on the order their callbacks fire in.
      let jobOk = true;
      let metaRaw: unknown = null;
      let reads = 1;
      const readDone = () => {
        if (--reads === 0) afterReads();
      };
      if (op.job !== undefined && op.jobGuard) {
        reads++;
        const jobReq = t.objectStore(JOBS).get(op.datasetId);
        jobReq.onsuccess = () => {
          jobOk = jobGuardOk(jobReq.result ?? null, op.jobGuard);
          readDone();
        };
      }
      metaReq.onsuccess = () => {
        metaRaw = metaReq.result;
        readDone();
      };
      const afterReads = () => {
        const meta = readMeta(op.datasetId, metaRaw);
        // the records the plan needs: every key of the dataset for a replace, else the changed and orphan ones
        const wanted = op.replace ? [] : [...(op.changes ?? []).map((c) => cardHeavyKey(op.datasetId, c.kind, c.id)), ...(op.orphans ?? []).map((o) => o.key)];
        const found = new Map<string, CardHeavyRecord>();
        let left = wanted.length;
        const apply = (existingKeys: string[]) => {
          if (!jobOk) {
            // another tab took the job over (or replaced it): none of this run's cards, meta or job is written
            rejected = true;
            t.abort();
            return;
          }
          const plan = planCardHeavyCommit(op, meta, (k) => found.get(k) ?? null);
          if (plan.stale) {
            conflict = !!plan.conflict;
            stale = !conflict;
            t.abort();
            return;
          }
          if (op.replace) for (const k of existingKeys) cards.delete(k);
          for (const k of plan.deletes) cards.delete(k);
          for (const rec of plan.puts) cards.put(rec, rec.key);
          if (plan.meta) metaStore.put(plan.meta, op.datasetId);
          if (op.job === null) t.objectStore(JOBS).delete(op.datasetId);
          else if (op.job) t.objectStore(JOBS).put(op.job, op.datasetId);
          const result: CardHeavyCommitResult = { ok: true, rev: plan.rev, records: plan.records };
          done(result);
          // another tab wrote since this one last knew: hand back everything, so this tab's index is the truth again
          if ((meta?.rev ?? 0) > op.minRev) {
            const range = rangeOf(op.datasetId);
            const all = range ? cards.getAll(range) : cards.getAll();
            all.onsuccess = () => {
              result.all = (Array.isArray(all.result) ? all.result : []).map((x) => sanitizeRecord(op.datasetId, x)).filter((x): x is CardHeavyRecord => !!x);
            };
          }
        };
        if (op.replace) {
          const range = rangeOf(op.datasetId);
          const keys = range ? cards.getAllKeys(range) : cards.getAllKeys();
          keys.onsuccess = () => {
            const prefix = `${op.datasetId}:`;
            apply(((keys.result ?? []) as IDBValidKey[]).filter((k): k is string => typeof k === "string" && k.startsWith(prefix)));
          };
          return;
        }
        if (!left) {
          apply([]);
          return;
        }
        for (const k of wanted) {
          const req = cards.get(k);
          req.onsuccess = () => {
            const rec = sanitizeRecord(op.datasetId, req.result);
            if (rec) found.set(k, rec);
            if (--left === 0) apply([]);
          };
        }
      };
    });
    if (!r.ok) return { ok: false, ...(stale ? { stale: true } : {}), ...(conflict ? { conflict: true } : {}), ...(rejected ? { jobRejected: true } : {}) };
    return r.value;
  },
  async loadJob(datasetId) {
    const r = await inTx<unknown>([JOBS], "readonly", (t, done) => {
      const req = t.objectStore(JOBS).get(datasetId);
      req.onsuccess = () => done(req.result ?? null);
    });
    return r.ok ? { ok: true, job: r.value ?? null } : { ok: false };
  },
  async saveJob(job) {
    const r = await inTx<true>([JOBS], "readwrite", (t, done) => {
      t.objectStore(JOBS).put(job, job.datasetId);
      done(true);
    });
    return r.ok;
  },
  async deleteJob(datasetId, guard) {
    const r = await inTx<boolean>([JOBS], "readwrite", (t, done) => {
      const s = t.objectStore(JOBS);
      if (!guard) {
        s.delete(datasetId);
        done(true);
        return;
      }
      const req = s.get(datasetId);
      req.onsuccess = () => {
        const ok = jobGuardOk(req.result ?? null, guard);
        if (ok) s.delete(datasetId);
        done(ok);
      };
    });
    return r.ok && r.value;
  },
};

export function resetCardHeavyIdbConnection(): void {
  heavyIdb.reset();
}

/** A memory backend with the same behaviour as the IndexedDB one (tests; fail switches for each kind of call). */
export function createMemoryCardHeavyBackend() {
  const cards = new Map<string, CardHeavyRecord>();
  const meta = new Map<string, CardHeavyMeta>();
  const jobs = new Map<string, StoredJob>();
  /** readKeys: fails while true (a number: fails that many more times). */
  const fail: { read: boolean; commit: boolean; job: boolean; readKeys: boolean | number } = { read: false, commit: false, job: false, readKeys: false };
  let commits = 0;
  const clone = <T,>(x: T): T => structuredClone(x);
  const b: CardHeavyBackend = {
    async readDataset(datasetId) {
      await Promise.resolve();
      if (fail.read) return { ok: false };
      const records = [...cards.values()].filter((r) => r.datasetId === datasetId).map(clone);
      const m = meta.get(datasetId);
      return { ok: true, records, meta: m ? clone(m) : null };
    },
    async readKeys(datasetId, keys) {
      await Promise.resolve();
      if (fail.read) return { ok: false };
      if (fail.readKeys === true) return { ok: false };
      if (typeof fail.readKeys === "number" && fail.readKeys > 0) {
        fail.readKeys--;
        return { ok: false };
      }
      return { ok: true, records: keys.map((k) => cards.get(k)).filter((r): r is CardHeavyRecord => !!r && r.datasetId === datasetId).map(clone) };
    },
    async commit(op) {
      await Promise.resolve();
      if (fail.commit) return { ok: false };
      const m = meta.get(op.datasetId) ?? null;
      // a guarded job no longer the stored one: nothing of the write goes through
      if (op.job !== undefined && op.jobGuard && !jobGuardOk(jobs.get(op.datasetId) ?? null, op.jobGuard)) return { ok: false, jobRejected: true };
      const plan = planCardHeavyCommit(op, m, (k) => cards.get(k) ?? null);
      if (plan.stale) return plan.conflict ? { ok: false, conflict: true } : { ok: false, stale: true };
      commits++;
      if (op.replace) for (const k of [...cards.keys()]) if (k.startsWith(`${op.datasetId}:`)) cards.delete(k);
      for (const k of plan.deletes) cards.delete(k);
      for (const r of plan.puts) cards.set(r.key, clone(r));
      if (plan.meta) meta.set(op.datasetId, clone(plan.meta));
      if (op.job === null) jobs.delete(op.datasetId);
      else if (op.job) jobs.set(op.datasetId, clone(op.job));
      const result: CardHeavyCommitResult = { ok: true, rev: plan.rev, records: clone(plan.records) };
      if ((m?.rev ?? 0) > op.minRev) result.all = [...cards.values()].filter((r) => r.datasetId === op.datasetId).map(clone);
      return result;
    },
    async loadJob(datasetId) {
      await Promise.resolve();
      if (fail.read) return { ok: false };
      const j = jobs.get(datasetId);
      return { ok: true, job: j ? clone(j) : null };
    },
    async saveJob(job) {
      await Promise.resolve();
      if (fail.job || fail.commit) return false;
      jobs.set(job.datasetId, clone(job));
      return true;
    },
    async deleteJob(datasetId, guard) {
      await Promise.resolve();
      if (fail.job || fail.commit) return false;
      if (!jobGuardOk(jobs.get(datasetId) ?? null, guard)) return false;
      jobs.delete(datasetId);
      return true;
    },
  };
  return { backend: b, cards, meta, jobs, fail, commits: () => commits };
}

const indexOf = (idx: CardHeavyIndex, kind: CardHeavyKind) => (kind === "e" ? idx.e : idx.c);

/**
 * Whether what fb2-card-heavy holds can be the copy the index (written with the light progress) describes. Not when
 * the index lists cards and the database has no meta, an older version or an older progress generation, or misses a
 * listed card (or holds an older version of it) at the very version the index was written at: the database was
 * cleared or rolled back (a browser evicting site data), and reading on would lose that content silently. A listed
 * card missing from a newer database was deleted since (by another tab, or a tab closed before its localStorage
 * write): that is fine.
 */
export function cardHeavyConsistent(p: Progress, res: { records: CardHeavyRecord[]; meta: CardHeavyMeta | null }, index: CardHeavyIndex): boolean {
  const listed: [CardHeavyKind, string, number][] = [];
  for (const kind of ["e", "c"] as const) for (const [id, hv] of Object.entries(indexOf(index, kind) ?? {})) listed.push([kind, id, hv]);
  if (res.meta && (res.meta.replacedAt ?? 0) !== (p.replacedAt ?? 0)) return false;
  if (!listed.length) return true;
  const m = res.meta;
  if (!m || m.rev < index.rev || (m.replacedAt ?? 0) < (p.replacedAt ?? 0)) return false;
  const byKey = new Map(res.records.map((r) => [`${r.kind}:${r.id}`, r]));
  for (const [kind, id, hv] of listed) {
    const rec = byKey.get(`${kind}:${id}`);
    if (!rec) {
      if (m.rev === index.rev) return false;
    } else if (rec.hv < hv) {
      return false;
    }
  }
  return true;
}

/** `base` with every key `over` holds a value for (an undefined key of `over` leaves `base`'s). */
function withDefined(base: object, over: object | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  if (over) for (const [k, v] of Object.entries(over)) if (v !== undefined) out[k] = v;
  return out;
}

/**
 * Put card content read back from IndexedDB into progress. With an index (the migrated format): records it lists,
 * or written after it (a tab closed between its IndexedDB and localStorage writes: `recovered`), go into their cards;
 * older records it does not list are orphans (deleted while still at that version); cards it lists that are gone
 * were deleted since and leave the index. Without one (the older, whole format): records of the same progress
 * generation are merged field by field into the cards (a field progress holds wins; the others come from the record).
 * `fallbackRev` (whole progress written after a failed IndexedDB write of a migrated word list): records up to that
 * version are older than the whole copy, which is the truth for them (a field or card it lacks was deleted since and
 * stays deleted); only records written after it (by another tab) are merged.
 */
export function mergeHydratedCards(
  p: Progress,
  res: { records: CardHeavyRecord[]; meta: CardHeavyMeta | null },
  index: CardHeavyIndex | null,
  fallbackRev: number | null = null,
): { progress: Progress; index: CardHeavyIndex; recovered: boolean; orphans: { key: string; hv: number }[] } {
  const sameGeneration = (res.meta?.replacedAt ?? 0) === (p.replacedAt ?? 0);
  let edits = p.edits;
  let custom = p.custom;
  let editsCopied = false;
  let customCopied = false;
  let recovered = false;
  const orphans: { key: string; hv: number }[] = [];
  const idx: CardHeavyIndex = index ? { v: 1, rev: index.rev, ...(index.e ? { e: { ...index.e } } : {}), ...(index.c ? { c: { ...index.c } } : {}) } : { v: 1, rev: 0 };
  const seen = new Set<string>();
  let maxHv = 0;
  for (const rec of res.records) {
    if (!index && !sameGeneration) continue;
    if (rec.kind === "c" && !custom?.[rec.id]) {
      if (index && p.tombstones?.[`custom:${rec.id}`] !== undefined && index.c?.[rec.id] === undefined && rec.hv <= index.rev) {
        orphans.push({ key: rec.key, hv: rec.hv });
      }
      continue;
    }
    maxHv = Math.max(maxHv, rec.hv);
    seen.add(`${rec.kind}:${rec.id}`);
    if (index) {
      const listedHv = indexOf(index, rec.kind)?.[rec.id];
      if (listedHv === undefined && rec.hv <= index.rev) {
        orphans.push({ key: rec.key, hv: rec.hv });
        continue;
      }
      if (listedHv === undefined || rec.hv > listedHv) {
        recovered = true;
        if (rec.kind === "e") idx.e = { ...(idx.e ?? {}), [rec.id]: rec.hv };
        else idx.c = { ...(idx.c ?? {}), [rec.id]: rec.hv };
      }
    } else {
      (idx[rec.kind] ??= {})[rec.id] = rec.hv;
      if (fallbackRev !== null && rec.hv <= fallbackRev) continue;
    }
    // Stored fields win overlaps. The whole copy may also supply fields absent from IDB.
    if (rec.kind === "e") {
      const mem = edits?.[rec.id];
      if (!editsCopied) {
        edits = { ...(edits ?? {}) };
        editsCopied = true;
      }
      edits![rec.id] = withDefined(mem ?? {}, rec.fields) as WordEdit;
    } else {
      const mem = custom?.[rec.id];
      if (!mem) continue;
      if (!customCopied) {
        custom = { ...(custom ?? {}) };
        customCopied = true;
      }
      custom![rec.id] = withDefined(mem, rec.fields) as unknown as CustomWord;
    }
  }
  if (index) {
    // listed but gone: deleted since (the index follows)
    for (const kind of ["e", "c"] as const) {
      const m = kind === "e" ? idx.e : idx.c;
      if (!m) continue;
      for (const id of Object.keys(m)) {
        if (seen.has(`${kind}:${id}`)) continue;
        delete m[id];
        recovered = true;
      }
      if (!Object.keys(m).length) delete idx[kind];
    }
  }
  const progress = editsCopied || customCopied ? { ...p, ...(edits ? { edits } : {}), ...(custom ? { custom } : {}) } : p;
  return { progress, index: { ...idx, rev: Math.max(idx.rev, index || sameGeneration ? res.meta?.rev ?? 0 : 0, maxHv) }, recovered, orphans };
}

/**
 * Put cards read from IndexedDB (changed by another tab) into progress. `bases` holds each card as this tab last had
 * it in sync: the fields this tab changed since stay (compared all the way down), the rest take the stored version.
 * Returns the new progress, each card's new in-sync copy (null: none), and whether a field of this tab's stayed that
 * the database does not have yet (to be written). Null when no card was taken.
 */
export function mergeFetchedCards(
  p: Progress,
  list: { kind: CardHeavyKind; id: string }[],
  records: CardHeavyRecord[],
  bases: Map<string, WordEdit | CustomWord | undefined>,
): { progress: Progress; base: Map<string, WordEdit | CustomWord | null>; local: boolean } | null {
  const found = new Map(records.map((r) => [`${r.kind}:${r.id}`, r]));
  let edits = p.edits ? { ...p.edits } : undefined;
  let custom = p.custom ? { ...p.custom } : undefined;
  const base = new Map<string, WordEdit | CustomWord | null>();
  let local = false;
  for (const { kind, id } of list) {
    const key = `${kind}:${id}`;
    const rec = found.get(key);
    const cards = (kind === "e" ? edits : custom) as Record<string, WordEdit | CustomWord> | undefined;
    const cur = cards?.[id];
    if (kind === "c" && !cur) continue;
    const before = bases.get(key);
    const merged = rebaseCardHeavy(kind, extractCardHeavy(kind, cur), extractCardHeavy(kind, before), rec?.fields ?? null);
    if (merged.local) local = true;
    const light: Record<string, unknown> = cur ? { ...stripCardHeavy(kind, cur) } : {};
    const value = { ...light, ...merged.fields } as unknown as WordEdit & CustomWord;
    const keep = kind === "c" || Object.keys(value).length > 0;
    if (kind === "e") {
      edits ??= {};
      if (keep) edits[id] = value;
      else delete edits[id];
    } else {
      (custom ??= {})[id] = value;
    }
    if (!merged.local) base.set(key, keep ? value : null);
    else {
      const stored = { ...light, ...(rec?.fields ?? {}) } as unknown as WordEdit;
      base.set(key, kind === "c" || Object.keys(stored).length ? stored : null);
    }
  }
  if (!base.size) return null;
  const progress: Progress = { ...p, ...(custom ? { custom } : {}) };
  if (edits && Object.keys(edits).length) progress.edits = edits;
  else delete progress.edits;
  return { progress, base, local };
}

export type CardFetch =
  | { kind: CardHeavyKind; id: string; verify?: false }
  | { kind: "c"; id: string; verify: true };

/**
 * Another tab wrote compact progress (its cards' heavy parts in IndexedDB, versions in `index`): put card content back
 * into the merged progress, card by card, comparing the other tab's version with the one this tab knows (`known`).
 * Except for a custom word saved in two stages, the index of each tab is the truth up to its `rev`, so:
 *  - newer there (or unknown here and above this tab's rev): read from IndexedDB (`fetch`); this tab's content stays
 *    meanwhile, and its unsaved changes stay after;
 *  - the version this tab has, or one the other tab cannot have seen yet (above its rev): this tab's content stays
 *    (`resave` when the other tab's index lacks it, so localStorage settles on both);
 *  - gone there at a version this tab knows, or gone here at one the other tab knew: gone, unless changed here and
 *    not saved yet.
 * `base` (each card as last in sync) follows the cards taken from the other tab; cards to fetch keep theirs (what
 * this tab changed is told from it). `resave`: this tab holds card content to write.
 * `unseen`: own words the other tab's copy lacks (this tab's, carried back by the merge): its index says nothing of
 * them. Verify stored content before announcing it above the other tab's rev.
 * A custom word can arrive before its content is indexed. The dataset revision alone cannot tell whether
 * this tab has seen that word's content.
 */
export function reattachCards(
  prev: Progress,
  merged: Progress,
  index: CardHeavyIndex,
  known: CardHeavyIndex,
  base: Record<CardHeavyKind, Map<string, WordEdit | CustomWord>>,
  unseen?: ReadonlySet<string>,
  options?: { pending: ReadonlyMap<string, CardFetch>; fallbackRev?: number | null },
): { progress: Progress; index: CardHeavyIndex; resave: boolean; fetch: CardFetch[] } {
  let resave = false;
  const fetch: CardFetch[] = [];
  const out: Progress = { ...merged };
  const idx: CardHeavyIndex = { v: 1, rev: Math.max(index.rev, known.rev) };
  const cardsOf = (p: Progress, kind: CardHeavyKind): Record<string, WordEdit | CustomWord> | undefined => (kind === "e" ? p.edits : p.custom);
  for (const kind of ["e", "c"] as const) {
    const theirs = indexOf(index, kind) ?? {};
    const ours = indexOf(known, kind) ?? {};
    const src = cardsOf(merged, kind);
    const mine = cardsOf(prev, kind) ?? {};
    const kb = base[kind];
    const nextIdx: Record<string, number> = {};
    if (!src && !Object.keys(mine).length && !Object.keys(theirs).length && !Object.keys(ours).length && !kb.size) continue;
    const next: Record<string, WordEdit | CustomWord> = { ...(src ?? {}) };
    const ids = new Set([...Object.keys(next), ...Object.keys(theirs), ...Object.keys(ours), ...Object.keys(mine), ...kb.keys()]);
    for (const id of ids) {
      const light = next[id];
      const local = mine[id];
      const localHeavy = extractCardHeavy(kind, local);
      const inBase = kb.has(id);
      const b = kb.get(id);
      const dirty = local !== b && (local !== undefined || inBase) && !sameCardHeavy(localHeavy, extractCardHeavy(kind, b));
      if (dirty) resave = true;
      // an own word the merge dropped (deleted in either tab): nothing of it stays
      if (kind === "c" && !light) {
        if (b && merged.tombstones?.[`custom:${id}`] !== undefined) resave = true;
        continue;
      }
      const t = theirs[id];
      const o = ours[id];
      if (options?.fallbackRev !== undefined) {
        const baseHeavy = extractCardHeavy(kind, b);
        const incoming = extractCardHeavy(kind, light);
        const revision = options.fallbackRev;
        const protectedCard = options.pending.has(`${kind}:${id}`) || (kind === "c" && unseen?.has(id)) || (revision !== null && o !== undefined && o > revision);
        const remote = revision === null ? { ...incoming, ...baseHeavy } : incoming;
        const fields = protectedCard ? localHeavy : rebaseCardHeavy(kind, localHeavy, baseHeavy, remote).fields;
        const value = { ...(light && stripCardHeavy(kind, light)), ...fields };
        if (Object.keys(value).length) next[id] = value;
        else delete next[id];
        if (o !== undefined) nextIdx[id] = o;
        resave = true;
        continue;
      }
      const withLocal = () => {
        if (localHeavy) next[id] = { ...(light ?? {}), ...localHeavy } as WordEdit;
        else if (light === undefined) delete next[id];
      };
      // Until verified, another light copy cannot turn the held fields into
      // either a deletion or a fresh local edit. A newer announcement supersedes the read.
      if (kind === "c" && options?.pending.get(`c:${id}`)?.verify && (t === undefined || t <= known.rev)) {
        withLocal();
        if (!unseen?.has(id)) fetch.push({ kind, id, verify: true });
        continue;
      }
      if (kind === "c" && unseen?.has(id)) {
        // A missing word says nothing about its stored content. Keep the true
        // base so a subsequent local clear still produces a field deletion.
        withLocal();
        if (localHeavy) resave = true;
        if (!dirty && o !== undefined) fetch.push({ kind, id, verify: true });
        else if (o !== undefined) nextIdx[id] = o;
        continue;
      }
      // The first light copy may arrive after the content is already stored.
      // An unrelated write can advance either revision before the index
      // announcement. A missing entry can also mean a real clear.
      // Hold the fields and base, but publish no version until IndexedDB confirms it.
      if (kind === "c" && !dirty && (
        (!local && t === undefined) ||
        (o === undefined && t !== undefined && t <= known.rev && !localHeavy) ||
        (t === undefined && o !== undefined && o <= index.rev)
      )) {
        withLocal();
        fetch.push({ kind, id, verify: true });
        continue;
      }
      const brought = kind === "c" && !local && t !== undefined;
      if (t !== undefined && (brought || (o === undefined ? t > known.rev : t > o))) {
        // newer in the other tab (or an own word it brought, whose content this tab never had): read it from IndexedDB
        nextIdx[id] = brought ? Math.max(t, o ?? 0) : t;
        withLocal();
        if (!localHeavy && light === undefined && !(local === undefined && inBase)) next[id] = {} as WordEdit;
        fetch.push({ kind, id });
        continue;
      }
      if (o !== undefined && (t !== undefined || o > index.rev)) {
        // the version this tab has (or one the other tab cannot have seen yet)
        nextIdx[id] = o;
        if (t === undefined || o > t) resave = true;
        withLocal();
        if (!dirty && local && next[id]) kb.set(id, next[id]);
        continue;
      }
      if (dirty && (localHeavy || kind === "c")) {
        // A local clear is also an unsaved change. An incomplete index
        // cannot acknowledge it on behalf of IndexedDB.
        withLocal();
        continue;
      }
      if (t !== undefined) resave = true;
      // gone (deleted in the other tab, or here and already saved)
      if (light === undefined) delete next[id];
      if (o !== undefined || inBase) {
        if (next[id]) kb.set(id, next[id]);
        else kb.delete(id);
      }
    }
    if (Object.keys(nextIdx).length) idx[kind] = nextIdx;
    if (kind === "e") {
      if (Object.keys(next).length) out.edits = next as Record<string, WordEdit>;
      else delete out.edits;
    } else if (Object.keys(next).length) out.custom = next as Record<string, CustomWord>;
    else delete out.custom;
  }
  return { progress: out, index: idx, resave, fetch };
}

/**
 * The cards whose heavy part changed since they were last in sync (`base`), field by field (merged into the stored
 * record). `pending` (keys `kind:id`): cards another tab wrote that are not read in yet: this tab does not hold their
 * content, so nothing of them is taken off (only fields this tab set go).
 */
export function heavyChangesOf(
  index: CardHeavyIndex,
  bases: Record<CardHeavyKind, Map<string, WordEdit | CustomWord>>,
  p: Progress,
  pending?: ReadonlySet<string>,
  unseenCustom?: ReadonlySet<string>,
): CardHeavyChange[] {
  const out: CardHeavyChange[] = [];
  for (const kind of ["e", "c"] as const) {
    const cur = ((kind === "e" ? p.edits : p.custom) ?? {}) as Record<string, WordEdit | CustomWord>;
    const listed = indexOf(index, kind) ?? {};
    const base = bases[kind];
    const visit = (id: string) => {
      const item = cur[id];
      const b = base.get(id);
      const baseHv = listed[id];
      const announce = kind === "c" && unseenCustom?.has(id) && baseHv !== undefined &&
        baseHv <= index.rev && !pending?.has(`c:${id}`);
      if (item !== undefined && b === item && !announce) return;
      const f = extractCardHeavy(kind, item);
      const withBase = (c: CardHeavyChange): CardHeavyChange => (baseHv !== undefined ? { ...c, baseHv } : c);
      const unread = pending?.has(`${kind}:${id}`) ?? false;
      if (b === undefined && baseHv !== undefined) {
        // stored, but never in sync here: what this tab holds is the card (every field not held goes), unless its
        // content is still to be read in (then only what this tab set goes)
        const set = diffCardHeavy(kind, null, f)?.set ?? {};
        const unset = unread ? [] : heavyKeysOf(kind).filter((k) => f?.[k] === undefined);
        if (Object.keys(set).length || unset.length) out.push(withBase({ kind, id, set, unset }));
        return;
      }
      const d = diffCardHeavy(kind, extractCardHeavy(kind, b), f);
      if (!d) {
        // An empty patch bumps the version of the transaction's current
        // record. Never replay fields read before a concurrent edit or clear.
        if (announce && f) out.push({ kind, id, baseHv, set: {}, unset: [] });
        return;
      }
      const unset = unread ? [] : d.unset;
      if (Object.keys(d.set).length || unset.length) out.push(withBase({ kind, id, set: d.set, unset }));
    };
    for (const id of Object.keys(cur)) visit(id);
    for (const id of Object.keys(listed)) if (cur[id] === undefined) visit(id);
    for (const id of base.keys()) if (cur[id] === undefined && listed[id] === undefined) visit(id);
  }
  return out;
}

/**
 * A write went through (`p` the progress it wrote, `cur` the progress now): the index takes the versions written,
 * the cards are in sync as written, and cards merged with fields another tab wrote meanwhile come back into progress
 * (this tab's later changes stay). When the database had moved on (another tab wrote since this one last knew), the
 * index becomes what it holds and the cards changed there are read in. `progress`: the new progress when cards came
 * back (null: unchanged); `resave`: a field of this tab's stayed that the database lacks.
 */
export type CardHeavyPatch = Omit<CardHeavyChange, "baseHv">;
type CardBases = Record<CardHeavyKind, Map<string, WordEdit | CustomWord>>;

export function captureHeavyPatch(base: CardBases, p: Progress): CardHeavyPatch[] {
  return heavyChangesOf({ v: 1, rev: 0 }, base, p);
}

export function applyHeavyPatch(p: Progress, patches: CardHeavyPatch[]): Progress {
  if (!patches.length) return p;
  const edits = { ...p.edits };
  const custom = { ...p.custom };
  for (const { kind, id, set, unset } of patches) {
    if (kind === "c" && !custom[id]) continue;
    const cards = kind === "e" ? edits : custom;
    const value = { ...cards[id], ...set };
    for (const key of unset) delete value[key];
    if (kind === "c") custom[id] = value as CustomWord;
    else if (Object.keys(value).length) edits[id] = value;
    else delete edits[id];
  }
  const out = { ...p, edits, custom } as Progress;
  if (!Object.keys(edits).length) delete out.edits;
  if (!Object.keys(custom).length) delete out.custom;
  return out;
}

export function planLegacyConflictChanges(p: Progress, base: CardBases, initial: CardHeavyRecord[], latest: CardHeavyRecord[], latestRev = 0) {
  const before = new Map(initial.map(r => [r.key, r]));
  const after = new Map(latest.map(r => [r.key, r]));
  const changes: CardHeavyChange[] = [];
  const records: CardHeavyCommitted[] = [];
  for (const kind of ["e", "c"] as const) {
    const cards = kind === "e" ? p.edits : p.custom;
    const ids = new Set([...Object.keys(cards ?? {}), ...initial.concat(latest).filter(r => r.kind === kind).map(r => r.id)]);
    for (const id of ids) {
      const key = cardHeavyKey(p.datasetId, kind, id);
      const old = before.get(key);
      const current = after.get(key);
      const ours = extractCardHeavy(kind, cards?.[id]);
      if (kind === "c" && !cards?.[id] && p.tombstones?.[`custom:${id}`] === undefined) continue;
      let target = ours;
      if ((kind === "c" && !cards?.[id]) || (old && !current)) target = null;
      else if (current && current.hv !== old?.hv) {
        const remote = rebaseCardHeavy(kind, current.fields, old?.fields ?? null, ours).fields;
        target = rebaseCardHeavy(kind, ours, extractCardHeavy(kind, base[kind].get(id)), remote).fields;
      }
      const delta = diffCardHeavy(kind, current?.fields ?? null, target);
      if (delta) changes.push({ kind, id, ...delta, baseHv: current?.hv });
      else records.push({ kind, id, hv: current?.hv ?? latestRev, fields: current?.fields ?? null });
    }
  }
  return { changes, records };
}

export function applyCommitResult(
  prevIndex: CardHeavyIndex,
  p: Progress,
  cur: Progress,
  res: Extract<CardHeavyCommitResult, { ok: true }>,
  replace: boolean,
  curBase?: Record<CardHeavyKind, Map<string, WordEdit | CustomWord>>,
  startIndex: CardHeavyIndex = prevIndex,
  unseenCustom?: ReadonlySet<string>,
): { index: CardHeavyIndex; base: Record<CardHeavyKind, Map<string, WordEdit | CustomWord>>; progress: Progress | null; resave: boolean } {
  const afterReplace = replace && startIndex !== prevIndex && prevIndex.rev > res.rev;
  function retained(kind: CardHeavyKind): Record<string, number> {
    if (!replace) return { ...prevIndex[kind] };
    if (!afterReplace) return {};
    return Object.fromEntries(Object.entries(prevIndex[kind] ?? {}).filter(([, hv]) => hv > res.rev));
  }
  const e = retained("e");
  const cc = retained("c");
  const superseded = (kind: CardHeavyKind, id: string, hv: number) => {
    if ((replace && !afterReplace) || startIndex === prevIndex) return false;
    const current = prevIndex[kind]?.[id];
    return current !== undefined ? current > hv : prevIndex.rev > hv && (kind === "e" || !cur.custom?.[id] || !unseenCustom?.has(id));
  };
  for (const r of res.records) {
    if (superseded(r.kind, r.id, r.hv)) continue;
    if (r.kind === "c" && r.fields && !p.custom?.[r.id] && !cur.custom?.[r.id]) continue;
    const m = r.kind === "e" ? e : cc;
    if (r.fields) m[r.id] = r.hv;
    else delete m[r.id];
  }
  const before = { e: { ...e }, c: { ...cc } };
  let rev = replace && !afterReplace ? res.rev : Math.max(prevIndex.rev, res.rev);
  const fetched: { kind: CardHeavyKind; id: string }[] = [];
  if (res.all) {
    const written = new Set(res.records.map((r) => `${r.kind}:${r.id}`));
    for (const k of Object.keys(e)) if (e[k] <= res.rev) delete e[k];
    for (const k of Object.keys(cc)) if (cc[k] <= res.rev) delete cc[k];
    for (const r of res.all) {
      if (superseded(r.kind, r.id, r.hv)) {
        const current = prevIndex[r.kind]?.[r.id];
        if (current !== undefined) (r.kind === "e" ? e : cc)[r.id] = current;
        continue;
      }
      rev = Math.max(rev, r.hv);
      // an own word this tab does not have (made in another tab, not merged in yet): its content is not this tab's to
      // list (listed, a later write here would take it for a card cleared and delete it); it comes with that word
      if (r.kind === "c" && !p.custom?.[r.id] && !cur.custom?.[r.id]) continue;
      (r.kind === "e" ? e : cc)[r.id] = r.hv;
    }
    for (const kind of ["e", "c"] as const) {
      const was = before[kind];
      const now = kind === "e" ? e : cc;
      for (const id of new Set([...Object.keys(was), ...Object.keys(now)])) {
        if (!written.has(`${kind}:${id}`) && was[id] !== now[id]) fetched.push({ kind, id });
      }
    }
  }
  const index: CardHeavyIndex = { v: 1, rev, ...(Object.keys(e).length ? { e } : {}), ...(Object.keys(cc).length ? { c: cc } : {}) };
  const base: Record<CardHeavyKind, Map<string, WordEdit | CustomWord>> = !replace && curBase
    ? { e: new Map(curBase.e), c: new Map(curBase.c) }
    : { e: new Map(Object.entries(p.edits ?? {})), c: new Map(Object.entries(p.custom ?? {})) };
  let next = cur;
  let changed = false;
  let resave = false;
  if (!replace || afterReplace) {
    // cards whose stored record also holds fields another tab wrote meanwhile
    for (const r of res.records) {
      const newer = superseded(r.kind, r.id, r.hv);
      // A peer deleted the record after our transaction. Its storage event may have
      // retained our in-flight edit as dirty. Keep only edits made since submission.
      if (newer && prevIndex[r.kind]?.[r.id] !== undefined) continue;
      const storedFields = newer ? null : r.fields;
      const was = (r.kind === "e" ? p.edits : p.custom)?.[r.id];
      const wasHeavy = extractCardHeavy(r.kind, was);
      if (sameCardHeavy(wasHeavy, storedFields)) {
        if (was) base[r.kind].set(r.id, was);
        else base[r.kind].delete(r.id);
        continue;
      }
      const now = (r.kind === "e" ? next.edits : next.custom)?.[r.id];
      if (r.kind === "c" && !now) {
        base.c.delete(r.id);
        continue;
      }
      const merged = rebaseCardHeavy(r.kind, extractCardHeavy(r.kind, now), wasHeavy, storedFields);
      const light = now ? stripCardHeavy(r.kind, now) : {};
      const value = { ...light, ...merged.fields } as WordEdit & CustomWord;
      const stored = { ...light, ...(storedFields ?? {}) } as WordEdit & CustomWord;
      if (r.kind === "e") {
        const edits = { ...(next.edits ?? {}) };
        if (Object.keys(value).length) edits[r.id] = value;
        else delete edits[r.id];
        next = { ...next, edits };
      } else {
        next = { ...next, custom: { ...(next.custom ?? {}), [r.id]: value } };
      }
      const baseValue = merged.local ? stored : value;
      if (r.kind === "c" || Object.keys(baseValue).length) base[r.kind].set(r.id, baseValue);
      else base[r.kind].delete(r.id);
      if (merged.local) resave = true;
      changed = true;
    }
  }
  if (fetched.length && res.all) {
    const bases = new Map(fetched.map(({ kind, id }) => [`${kind}:${id}`, base[kind].get(id)]));
    const out = mergeFetchedCards(next, fetched, res.all, bases);
    if (out) {
      for (const [k, v] of out.base) {
        const kind = k.slice(0, 1) as CardHeavyKind;
        if (v) base[kind].set(k.slice(2), v);
        else base[kind].delete(k.slice(2));
      }
      next = out.progress;
      changed = true;
      if (out.local) resave = true;
    }
  }
  if (changed && next.edits && !Object.keys(next.edits).length) {
    const { edits: _drop, ...rest } = next;
    void _drop;
    next = rest as Progress;
  }
  return { index, base, progress: changed ? next : null, resave };
}
