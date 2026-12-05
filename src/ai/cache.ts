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
export function setAiCacheForTest(m: Map<string, unknown> | null) {
  testCache = m;
}

export const cacheGet = <T,>(key: string): Promise<T | null> =>
  testCache ? Promise.resolve((testCache.get(key) as T | undefined) ?? null) : run<T>("readonly", (s) => s.get(key) as IDBRequest<T>);
/** Keep an answer; true once it is stored (IndexedDB missing, full or refusing gives false: shown, not kept). */
export const cachePut = (key: string, value: unknown): Promise<boolean> => {
  if (testCache) {
    try {
      testCache.set(key, value);
      return Promise.resolve(true);
    } catch {
      return Promise.resolve(false);
    }
  }
  return run("readwrite", (s) => s.put(value, key)).then(
    (r) => r !== null,
    () => false,
  );
};
export const cacheDelete = (key: string) => (testCache ? Promise.resolve(void testCache.delete(key)) : run("readwrite", (s) => s.delete(key)));
