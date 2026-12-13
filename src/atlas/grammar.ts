import { useEffect, useMemo, useState } from "react";
import type { GrammarData, GrammarMeta } from "../lib/grammar";
import { withUserGrammar, withUserGrammarMeta, type UserGrammarSource } from "../store/grammar-user";
import { store, useStoreShallow } from "../store/store";

export interface LinkableGrammarPoint {
  id: string;
  title: string;
}

/** Raised when the grammar catalogue (grammar-meta.json) cannot be loaded or is empty. */
export class GrammarCatalogueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GrammarCatalogueError";
  }
}

let cache: Promise<GrammarData> | null = null;
let loadedFull: GrammarData | null = null;
let metaCache: Promise<GrammarMeta> | null = null;
let loadedMeta: GrammarMeta | null = null;

const fullSubs = new Set<() => void>();
const metaSubs = new Set<() => void>();
const notifyFull = () => fullSubs.forEach((f) => f());
const notifyMeta = () => metaSubs.forEach((f) => f());

const makeAbortError = () => new DOMException("已取消", "AbortError");

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(makeAbortError());
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(makeAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Clear in-memory grammar catalogue caches (used in tests). */
export function resetGrammarCache(): void {
  cache = null;
  loadedFull = null;
  metaCache = null;
  loadedMeta = null;
}

/** Grammar points and drills (public/atlas/grammar.json), loaded once on first use. */
export function loadGrammar(): Promise<GrammarData> {
  if (!cache)
    cache = fetch(`${import.meta.env?.BASE_URL ?? "/"}atlas/grammar.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`语法数据加载失败（${r.status}）`);
        return r.json() as Promise<GrammarData>;
      })
      .then((d) => {
        loadedFull = d;
        loadedMeta = d;
        notifyFull();
        notifyMeta();
        return d;
      })
      .catch((e) => {
        cache = null;
        throw e;
      });
  return cache;
}

/** Lightweight metadata for all grammar points (< 20 KB), used without fetching full grammar.json. */
export function loadGrammarMeta(): Promise<GrammarMeta> {
  if (loadedFull) return Promise.resolve(loadedFull);
  if (loadedMeta) return Promise.resolve(loadedMeta);
  if (!metaCache)
    metaCache = fetch(`${import.meta.env?.BASE_URL ?? "/"}atlas/grammar-meta.json`)
      .then((r) => {
        if (!r.ok) throw new GrammarCatalogueError(`语法目录加载失败（${r.status}），请稍后重试`);
        return r.json() as Promise<GrammarMeta>;
      })
      .then((d) => {
        if (!d || !Array.isArray(d.points) || !d.points.length) {
          throw new GrammarCatalogueError("语法目录数据为空，请稍后重试");
        }
        loadedMeta = d;
        notifyMeta();
        return d;
      })
      .catch((e) => {
        metaCache = null;
        if (e instanceof GrammarCatalogueError) throw e;
        const detail = e instanceof Error && e.message ? `（${e.message}）` : "";
        throw new GrammarCatalogueError(`语法目录加载失败，请稍后重试${detail}`);
      });
  return metaCache;
}

/** grammar.json with the learner's custom points and 课堂补充 (for the palette and other one-off readers). */
export async function loadEffectiveGrammar(p: UserGrammarSource): Promise<GrammarData> {
  return withUserGrammar(await loadGrammar(), p);
}

/** grammar-meta.json (or loaded full grammar.json) with the learner's custom points. */
export async function loadEffectiveGrammarMeta(p: UserGrammarSource): Promise<GrammarMeta> {
  return withUserGrammarMeta(await loadGrammarMeta(), p);
}

/**
 * Ready list of linkable grammar points (built-in catalogue + learner's custom points) for AI grading.
 * Respects `signal` without aborting the shared catalogue fetch.
 */
export async function loadLinkableGrammarPoints(signal?: AbortSignal): Promise<LinkableGrammarPoint[]> {
  if (signal?.aborted) throw makeAbortError();
  const base = await raceAbort(loadGrammarMeta(), signal);
  if (signal?.aborted) throw makeAbortError();
  const { customGrammar, grammarOverlays } = store.get().progress;
  const effective = withUserGrammarMeta(base, { customGrammar, grammarOverlays });
  if (!effective.points.length) {
    metaCache = null;
    loadedMeta = null;
    throw new GrammarCatalogueError("语法目录数据为空，请稍后重试");
  }
  return effective.points.map((p) => ({ id: p.id, title: p.title }));
}

/** Use caller-provided non-empty points when supplied; otherwise await the live ready grammar catalogue. */
export async function resolveLinkableGrammarPoints(
  explicit?: readonly LinkableGrammarPoint[],
  signal?: AbortSignal,
): Promise<LinkableGrammarPoint[]> {
  if (signal?.aborted) throw makeAbortError();
  if (explicit && explicit.length > 0) return [...explicit];
  return loadLinkableGrammarPoints(signal);
}

/** The learner's grammar data, re-read when it changes. */
const useUserGrammar = (): UserGrammarSource => {
  const [customGrammar, grammarOverlays] = useStoreShallow((s) => [s.progress.customGrammar, s.progress.grammarOverlays] as const);
  return useMemo(() => ({ customGrammar, grammarOverlays }), [customGrammar, grammarOverlays]);
};

/** The full grammar catalogue with the learner's points and additions (live). */
export function useGrammar() {
  const [base, setBase] = useState<GrammarData | null>(loadedFull);
  const [error, setError] = useState<string | null>(null);
  const user = useUserGrammar();
  useEffect(() => {
    let live = true;
    const sync = () => {
      if (!live || !loadedFull) return;
      setBase(loadedFull);
      setError(null);
    };
    fullSubs.add(sync);
    loadGrammar().then(
      (d) => {
        if (!live) return;
        setBase(d);
        setError(null);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
      fullSubs.delete(sync);
    };
  }, []);
  const data = useMemo(() => (base ? withUserGrammar(base, user) : null), [base, user]);
  return { data, error };
}

/** The light catalogue (ids, titles, levels) with the learner's custom points (live). */
export function useGrammarMeta() {
  const [base, setBase] = useState<GrammarMeta | null>(loadedFull ?? loadedMeta);
  const [error, setError] = useState<string | null>(null);
  const user = useUserGrammar();
  useEffect(() => {
    let live = true;
    const sync = () => {
      const next = loadedFull ?? loadedMeta;
      if (!live || !next) return;
      setBase(next);
      setError(null);
    };
    metaSubs.add(sync);
    loadGrammarMeta().then(
      (d) => {
        if (!live) return;
        setBase(d);
        setError(null);
      },
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
      metaSubs.delete(sync);
    };
  }, []);
  const data = useMemo(() => (base ? withUserGrammarMeta(base, user) : null), [base, user]);
  return { data, error };
}
