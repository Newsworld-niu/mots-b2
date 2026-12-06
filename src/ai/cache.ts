/**
 * Small IndexedDB store for AI answers (word explanations), so a word is explained once and reopened for free.
 * Kept on this device only, not in backups (it can be generated again).
 */
import { createIdb } from "../lib/idb";

const DB = "word-atlas-ai";
const STORE = "answers";

const cacheIdb = createIdb(DB, 1, (d) => {
  if (!d.objectStoreNames.contains(STORE)) d.createObjectStore(STORE);
});

const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) =>
  cacheIdb.tx(STORE, mode, fn);

// component tests: answers kept in memory instead (no IndexedDB there)
let testCache: Map<string, unknown> | null = null;
/** Tests: make reads fail (as a broken IndexedDB would) while set. */
let testReadFails = false;
export function setAiCacheForTest(m: Map<string, unknown> | null, opts?: { failReads?: boolean }) {
  testCache = m;
  testReadFails = !!opts?.failReads;
}

/** A read that tells a miss (`value: null`) from a failure (`ok: false`: nothing is known about the key). */
export type CheckedRead<T> = { ok: true; value: T | null } | { ok: false };

/** Read one answer, telling a failed read from a miss (a paid request must not follow a read that failed). */
export async function cacheGetChecked<T>(key: string): Promise<CheckedRead<T>> {
  const many = await cacheGetManyChecked<T>([key]);
  return many.ok ? { ok: true, value: many.values.get(key) ?? null } : { ok: false };
}

/** Keys read per transaction by cacheGetManyChecked. */
const READ_CHUNK = 500;

/**
 * Read many answers, a chunk of keys per read-only transaction, yielding between chunks so a long list does not hold
 * the page. `values` holds the keys found; `ok: false` when any read failed (or IndexedDB is missing).
 */
export async function cacheGetManyChecked<T>(keys: readonly string[]): Promise<{ ok: true; values: Map<string, T> } | { ok: false }> {
  const values = new Map<string, T>();
  if (testCache) {
    if (testReadFails) return { ok: false };
    for (const k of keys) if (testCache.has(k)) values.set(k, testCache.get(k) as T);
    return { ok: true, values };
  }
  let db = await cacheIdb.open();
  if (!db) return { ok: false };
  for (let i = 0; i < keys.length; i += READ_CHUNK) {
    const chunk = keys.slice(i, i + READ_CHUNK);
    const readChunk = (conn: IDBDatabase) =>
      new Promise<boolean | "retry">((resolve) => {
        try {
          const t = conn.transaction(STORE, "readonly");
          const s = t.objectStore(STORE);
          for (const k of chunk) {
            const req = s.get(k);
            req.onsuccess = () => {
              if (req.result !== undefined && req.result !== null) values.set(k, req.result as T);
            };
          }
          t.oncomplete = () => resolve(true);
          t.onerror = () => resolve(false);
          t.onabort = () => resolve(false);
        } catch (err) {
          // a connection closed under us (another tab upgraded, the browser closed it): open again, once
          const stale = err instanceof Error && (err.name === "InvalidStateError" || /closing|closed/i.test(err.message));
          resolve(stale ? "retry" : false);
        }
      });
    let ok = await readChunk(db);
    if (ok === "retry") {
      cacheIdb.reset();
      const fresh = await cacheIdb.open();
      if (!fresh) return { ok: false };
      db = fresh;
      ok = await readChunk(db);
    }
    if (ok !== true) return { ok: false };
    if (i + READ_CHUNK < keys.length) await new Promise((r) => setTimeout(r, 0));
  }
  return { ok: true, values };
}

export const cacheGet = <T,>(key: string): Promise<T | null> =>
  testCache ? Promise.resolve((testCache.get(key) as T | undefined) ?? null) : run<T>("readonly", (s) => s.get(key) as IDBRequest<T>);
/**
 * Keep an answer; true once its transaction has committed (IndexedDB missing, full, refusing, or aborting while it
 * commits gives false: shown, not kept).
 */
export const cachePut = (key: string, value: unknown): Promise<boolean> => {
  if (testCache) {
    try {
      testCache.set(key, value);
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }
  return cacheIdb.commit(STORE, (s) => s.put(value, key)).catch(() => false);
};
export const cacheDelete = (key: string) => (testCache ? Promise.resolve(void testCache.delete(key)) : run("readwrite", (s) => s.delete(key)));
