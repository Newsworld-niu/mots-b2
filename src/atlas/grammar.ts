import { useEffect, useMemo, useState } from "react";
import type { GrammarData, GrammarMeta } from "../lib/grammar";
import { withUserGrammar, withUserGrammarMeta, type UserGrammarSource } from "../store/grammar-user";
import { useStoreShallow } from "../store/store";

let cache: Promise<GrammarData> | null = null;
let loadedFull: GrammarData | null = null;
let metaCache: Promise<GrammarMeta> | null = null;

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
        return d;
      })
      .catch((e) => {
        cache = null;
        throw e;
      });
  return cache;
}

/** Lightweight metadata for all grammar points (< 20 KB), used by Today without fetching full grammar.json. */
export function loadGrammarMeta(): Promise<GrammarMeta> {
  if (loadedFull) return Promise.resolve(loadedFull);
  if (!metaCache)
    metaCache = fetch(`${import.meta.env?.BASE_URL ?? "/"}atlas/grammar-meta.json`)
      .then((r) => {
        if (!r.ok) throw new Error(`语法目录加载失败（${r.status}）`);
        return r.json() as Promise<GrammarMeta>;
      })
      .catch((e) => {
        metaCache = null;
        throw e;
      });
  return metaCache;
}

/** grammar.json with the learner's custom points and 课堂补充 (for the palette and other one-off readers). */
export async function loadEffectiveGrammar(p: UserGrammarSource): Promise<GrammarData> {
  return withUserGrammar(await loadGrammar(), p);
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
    loadGrammar().then(
      (d) => live && setBase(d),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, []);
  const data = useMemo(() => (base ? withUserGrammar(base, user) : null), [base, user]);
  return { data, error };
}

/** The light catalogue (ids, titles, levels) with the learner's custom points (live). */
export function useGrammarMeta() {
  const [base, setBase] = useState<GrammarMeta | null>(loadedFull);
  const [error, setError] = useState<string | null>(null);
  const user = useUserGrammar();
  useEffect(() => {
    let live = true;
    loadGrammarMeta().then(
      (d) => live && setBase(d),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, []);
  const data = useMemo(() => (base ? withUserGrammarMeta(base, user) : null), [base, user]);
  return { data, error };
}
