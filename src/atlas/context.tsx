import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Atlas, Entry } from "./types";

export const AtlasContext = createContext<Atlas | null>(null);

export function useAtlas() {
  const a = useContext(AtlasContext);
  if (!a) throw new Error("Atlas not loaded");
  return a;
}

/**
 * Full entry for an id; the cached copy is returned synchronously when there is one.
 *
 * Editing a card makes a new atlas (the learner's changes on top). Its entry is normally cached, but when the
 * chunk had been evicted the entry has to load again: the entry shown so far stays meanwhile and is replaced
 * once the changed one has loaded. Dropping it would unmount the card (back to a spinner), close the open
 * edit form and scroll the page back to the top. Only another word, another word list or a word that is
 * gone (a deleted own word) shows no entry until it is there; a word the atlas does not have gives an error at once.
 */
export function useEntry(id: string | null | undefined) {
  const atlas = useAtlas();
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt(n => n + 1);
  const known = !!id && atlas.byId.has(id);
  const hit = known ? atlas.peek(id!) : undefined;
  const hasHit = !!hit;
  const [loaded, setLoaded] = useState<{ entry: Entry; atlas: Atlas } | null>(null);
  // a failed load, for that word in that atlas only: a changed atlas or another word never shows it
  const [error, setError] = useState<{ id: string; atlas: Atlas; message: string } | null>(null);
  // the entry returned last, kept while the same word is loading again in a changed atlas
  const last = useRef<{ entry: Entry; atlas: Atlas } | null>(null);

  useEffect(() => {
    if (!id || !atlas.byId.has(id) || hasHit) return;
    // missed while rendering, cached by now (another card loaded the chunk): show it without loading again
    const cached = atlas.peek(id);
    if (cached) {
      setLoaded({ entry: cached, atlas });
      return;
    }
    let live = true;
    // a new try: an earlier failure for this word is not shown meanwhile
    setError((x) => (x && x.id === id ? null : x));
    atlas.entry(id).then(
      (e) => {
        if (!live) return;
        setLoaded({ entry: e, atlas });
        setError(null);
      },
      (e: Error) => live && setError({ id, atlas, message: e.message }),
    );
    return () => {
      live = false;
    };
  }, [atlas, id, hasHit, attempt]);

  let entry: Entry | undefined;
  if (known) {
    if (hit) entry = hit;
    else if (loaded && loaded.atlas === atlas && loaded.entry.id === id) entry = loaded.entry;
    else if (last.current && last.current.entry.id === id && last.current.atlas.id === atlas.id) entry = last.current.entry;
  }
  // remembered after the render is committed (a render that is thrown away leaves nothing behind)
  useLayoutEffect(() => {
    last.current = entry ? { entry, atlas } : null;
  });
  // a word that is not in the atlas (an old link, a deleted own word): say so instead of loading forever
  if (id && !known) return { entry: undefined, retry, error: `没有找到词条 ${id}` };
  return { entry, retry, error: !entry && error && error.id === id && error.atlas === atlas ? error.message : null };
}

/** Warm the chunks for a list of ids (e.g. a learning session). */
export function prefetch(atlas: Atlas, ids: string[]) {
  return Promise.all(ids.map((id) => atlas.entry(id).catch(() => null)));
}
