/**
 * A small atlas for component tests whose entry cache can lose entries (like the open atlas's chunk cache once
 * other chunks pushed them out): `peek` then misses and `entry` loads them again, when the test lets it.
 */
import type { Atlas, Entry, WordRef } from "./atlas/types";

export function testEntry(id: string, w: string, zh: string, more: Partial<Entry> = {}): Entry {
  return { id, w, uk: "", us: "", senses: [{ pos: "n.m.", zh, en: "" }], ex: [], col: [], fam: [], syn: [], ant: [], tip: "", cefr: "B1", topic: "t", m: 0, ...more };
}

export interface EvictingAtlas {
  atlas: Atlas;
  /** Take an entry out of the cache: `peek` misses until it is loaded again. */
  evict: (id: string) => void;
  /** Hold loads (`entry`) until `release` is called. */
  hold: () => void;
  /** Finish the loads held so far (and stop holding). */
  release: () => void;
  /** Finish only the held loads of this id (the others stay held): loads that end in another order than asked. */
  releaseId: (id: string) => void;
  /** The next load of this id fails (a network error). */
  failNext: (id: string) => void;
  /** How many loads were asked for. */
  loads: () => number;
}

export function evictingAtlas(entries: Entry[], opts: { id?: string; audio?: (ref: WordRef | Entry) => string | null } = {}): EvictingAtlas {
  const all = new Map(entries.map((e) => [e.id, e]));
  const cached = new Set(all.keys());
  const words: WordRef[] = entries.map((e, order) => ({ id: e.id, word: e.w, zh: e.senses[0]?.zh ?? "", ipa: "", cefr: 2, topic: 0, media: e.m, order, pos: e.senses.map((s) => s.pos) }));
  let holding = false;
  let held: { id: string; done: () => void }[] = [];
  const failing = new Set<string>();
  let asked = 0;
  const atlas: Atlas = {
    id: opts.id ?? "test",
    name: "test",
    kind: "open",
    count: words.length,
    examples: 0,
    illustrated: 0,
    topics: [["t", "测试"]],
    cefr: ["A1", "A2", "B1", "B2"],
    words,
    byId: new Map(words.map((w) => [w.id, w])),
    peek: (id) => (cached.has(id) ? all.get(id) : undefined),
    entry: (id) => {
      asked++;
      return new Promise<Entry>((resolve, reject) => {
        const fail = failing.delete(id);
        const done = () => {
          if (fail) return reject(new Error("词条加载失败（503）"));
          const e = all.get(id);
          if (!e) return reject(new Error(`没有找到词条 ${id}`));
          cached.add(id);
          resolve(e);
        };
        if (holding) held.push({ id, done });
        else queueMicrotask(done);
      });
    },
    img: () => null,
    audio: (ref) => opts.audio?.(ref) ?? null,
  };
  return {
    atlas,
    evict: (id) => void cached.delete(id),
    hold: () => {
      holding = true;
    },
    release: () => {
      holding = false;
      const list = held;
      held = [];
      list.forEach((f) => f.done());
    },
    releaseId: (id) => {
      const mine = held.filter((f) => f.id === id);
      held = held.filter((f) => f.id !== id);
      mine.forEach((f) => f.done());
    },
    failNext: (id) => void failing.add(id),
    loads: () => asked,
  };
}
