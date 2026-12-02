import type { Atlas, Entry, IndexRow, WordRef } from "./types";
import { MEDIA } from "./types";
import { resolveMediaUrl } from "../lib/media";
import { LruCache } from "../lib/lru";

// (no Vite env outside the build: unit tests load the atlas from "/")
const APP_BASE: string = import.meta.env?.BASE_URL ?? "/";
const BASE = APP_BASE.replace(/\/$/, "");
const url = (p: string) => `${BASE}/atlas/${p}`;

/** Where each recording lives (scripts/build-audio.py) and its media bit: "uk" is the female voice, "us" the male. */
const AUDIO_FILES: Record<string, { bit: number; dir: string }> = {
  uk: { bit: MEDIA.uk, dir: "f" },
  us: { bit: MEDIA.us, dir: "m" },
  "ex-uk": { bit: MEDIA.ex, dir: "ex-f" },
  "ex-us": { bit: MEDIA.exM, dir: "ex-m" },
  "ex2-uk": { bit: MEDIA.ex2, dir: "ex2-f" },
  "ex2-us": { bit: MEDIA.ex2M, dir: "ex2-m" },
};

interface IndexFile {
  aliases?: Record<string, string>;
  pairs?: string[];
  id: string;
  name: string;
  count: number;
  examples: number;
  illustrated: number;
  chunk: number;
  topics: [string, string][];
  cefr: string[];
  words: IndexRow[];
}

export async function loadOpenAtlas(): Promise<Atlas> {
  const res = await fetch(url("index.json"));
  if (!res.ok) throw new Error(`词库索引加载失败（${res.status}）`);
  const idx = (await res.json()) as IndexFile;
  const words: WordRef[] = idx.words.map((r, order) => ({
    id: r[0],
    word: r[1],
    zh: r[2],
    ipa: r[3],
    cefr: r[4],
    topic: r[5],
    media: r[6],
    order,
    pos: r[9] ?? [],
    ...(r[7] ? { g: r[7] } : {}),
    ...(r[8]?.length ? { more: r[8] } : {}),
  }));
  const byId = new Map(words.map((w) => [w.id, w]));
  // ~24 chunks of entries: a session and normal browsing stay cached (no reloads after every edit of a card)
  const cache = new LruCache<string, Entry>(2400);
  const pending = new Map<number, Promise<Entry[]>>();

  /** One chunk of entries, put in the cache; the list itself is returned too, as loads running at once may evict them. */
  const loadChunk = (n: number) => {
    let p = pending.get(n);
    if (!p) {
      p = fetch(url(`entries/${n}.json`))
        .then((r) => {
          if (!r.ok) throw new Error(`词条加载失败（${r.status}）`);
          return r.json() as Promise<Entry[]>;
        })
        .then((list) => {
          list.forEach((e) => cache.set(e.id, e));
          return list;
        })
        .finally(() => {
          pending.delete(n);
        });
      pending.set(n, p);
    }
    return p;
  };

  return {
    id: idx.id,
    name: idx.name,
    kind: "open",
    count: idx.count,
    examples: idx.examples,
    illustrated: idx.illustrated,
    topics: idx.topics,
    cefr: idx.cefr,
    aliases: idx.aliases ?? {},
    pairs: new Set(idx.pairs ?? []),
    words,
    byId,
    peek: (id) => cache.get(id),
    async entry(id) {
      const hit = cache.get(id);
      if (hit) return hit;
      const ref = byId.get(id);
      if (!ref) throw new Error(`没有找到词条 ${id}`);
      const list = await loadChunk(Math.floor(ref.order / idx.chunk));
      const cached = cache.get(id);
      if (cached) return cached;
      // evicted again by other chunks loading at the same time: the chunk's own list still has it
      const e = list.find((x) => x.id === id);
      if (!e) throw new Error(`没有找到词条 ${id}`);
      cache.set(e.id, e);
      return e;
    },
    img: (ref, size = "full") =>
      ("media" in ref && typeof ref.media === "number" ? ref.media : (ref as Entry).m) & MEDIA.img
        ? url(`${size === "thumb" ? "thumb" : "img"}/${ref.id}.webp`)
        : null,
    audio(ref, kind, voice = "uk") {
      const m = "media" in ref && typeof ref.media === "number" ? ref.media : (ref as Entry).m;
      const first = kind === "uk" || kind === "us" ? kind : voice;
      for (const v of [first, first === "uk" ? "us" : "uk"] as const) {
        const file = AUDIO_FILES[kind === "uk" || kind === "us" ? v : `${kind}-${v}`];
        if (m & file.bit) return resolveMediaUrl(`atlas/audio/${file.dir}/${ref.id}.mp3`, APP_BASE);
      }
      return null;
    },
  };
}

/** Rows from the legacy private catalog served only by the local dev server. */
interface PrivateWord {
  id: string;
  seq: number;
  word: string;
  meaning: string;
  phonetic: string;
  sentence: string;
  translation: string;
  hint: string;
  image?: string | null;
  uk?: string | null;
  us?: string | null;
  sentenceAudio?: string | null;
}

export async function loadPrivateAtlas(open: Atlas | null): Promise<Atlas | null> {
  let res: Response;
  try {
    res = await fetch("/local/catalog.json", { cache: "no-store" });
  } catch {
    return null;
  }
  if (!res.ok || !(res.headers.get("content-type") || "").includes("json")) return null;
  const cat = (await res.json()) as { id: string; name: string; words: PrivateWord[] };
  const entries = new Map<string, Entry>();
  const twins = new Map(open?.words.map((o) => [o.word.toLowerCase(), o]) ?? []);
  const words: WordRef[] = cat.words.map((w, order) => {
    const twin = twins.get(w.word.toLowerCase());
    const pos = (w.meaning.match(/·\s*([a-z]+\.)\s*$/) || [])[1] || "";
    const zh = w.meaning.replace(/\s*·\s*[a-z]+\.\s*$/, "");
    entries.set(w.id, {
      id: w.id,
      w: w.word,
      uk: w.phonetic,
      us: "",
      senses: [{ pos, zh, en: "" }],
      ex: w.sentence ? [{ en: w.sentence, zh: w.translation }] : [],
      col: [],
      fam: [],
      syn: [],
      ant: [],
      tip: w.hint,
      cefr: twin ? (open?.cefr[twin.cefr] ?? "B1") : "B1",
      topic: twin ? (open?.topics[twin.topic]?.[0] ?? "thinking") : "thinking",
      m: (w.image ? MEDIA.img : 0) | (w.uk ? MEDIA.uk : 0) | (w.us ? MEDIA.us : 0) | (w.sentenceAudio ? MEDIA.ex : 0),
      media: { img: w.image, uk: w.uk, us: w.us, ex: w.sentenceAudio },
    });
    return {
      id: w.id,
      word: w.word,
      pos: [pos],
      zh: `${pos} ${zh}`.trim(),
      ipa: w.phonetic,
      cefr: twin?.cefr ?? 2,
      topic: twin?.topic ?? 16,
      media: entries.get(w.id)!.m,
      order,
    };
  });
  const byId = new Map(words.map((w) => [w.id, w]));
  const pick = (ref: WordRef | Entry) => entries.get(ref.id)?.media;
  return {
    id: cat.id,
    name: cat.name,
    kind: "private",
    count: words.length,
    examples: [...entries.values()].reduce((n, e) => n + e.ex.length, 0),
    illustrated: words.filter((w) => w.media & MEDIA.img).length,
    topics: open?.topics ?? [["thinking", "综合"]],
    cefr: open?.cefr ?? ["A1", "A2", "B1", "B2", "C1", "C2"],
    words,
    byId,
    peek: (id) => entries.get(id),
    entry: async (id) => {
      const e = entries.get(id);
      if (!e) throw new Error(`没有找到词条 ${id}`);
      return e;
    },
    img: (ref) => pick(ref)?.img ?? null,
    audio: (ref, kind) => pick(ref)?.[kind] ?? null,
  };
}
