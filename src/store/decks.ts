import { cleanWikiSources } from "../lib/wiktionary";
/**
 * Decks are lists of word ids, including the initial deck after its one-time migration.
 * Legacy backups retain the implicit initial deck until migration. Progress belongs to the word, so:
 *  - a word in several decks has one memory record and is learned once;
 *  - a word in no deck at all is paused: its record is kept but it is not scheduled until it is added again;
 *  - studying some decks only draws new words and reviews from those decks.
 */
import type { Atlas, Entry, WordRef } from "../atlas/types";
import { customEntry, editedEntry } from "../atlas/merge";
import type { WordExplanation } from "../ai/tasks/lexicon";
import { foldAccents } from "../lib/accent";
import { cleanupCommOrphans, dropWordsFromSession } from "./custom-merge";
import { setImage } from "./images";
import { clearTombstone, CORE_DECK, FAVORITES_DECK, markTombstone, MAX_COLLOCATIONS, MAX_EXAMPLES, MAX_OWN_SENSES, MAX_RELATED, MAX_TIP, store, type CardExtras, type CustomWord, type Deck, type OwnSense, type Progress, type Settings, type UserExample, type WordEdit } from "./store";

export const CORE_NAME = "初始词本";

const rid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
export const newDeckId = () => `d-${rid()}`;
export const newCustomId = () => `u-${rid()}`;

export const isCustomId = (id: string) => id.startsWith("u-");

/** Membership lookups for one progress snapshot. */
export interface DeckIndex {
  hidden: Set<string>;
  /** word id → the learner's decks containing it, in deck order. */
  byWord: Map<string, Deck[]>;
  /** In the initial deck: an atlas word (not created by the learner) that is not hidden. */
  inCore: (id: string) => boolean;
  /** In at least one deck; otherwise the word is paused. */
  isActive: (id: string) => boolean;
}

export function deckIndex(atlas: Pick<Atlas, "byId">, p: Pick<Progress, "decks" | "hidden" | "coreMigrated">): DeckIndex {
  const hidden = new Set(p.hidden ?? []);
  const byWord = new Map<string, Deck[]>();
  for (const d of p.decks ?? []) for (const id of d.words) byWord.set(id, [...(byWord.get(id) ?? []), d]);
  const inCore = (id: string) => !p.coreMigrated && !isCustomId(id) && atlas.byId.has(id) && !hidden.has(id);
  return { hidden, byWord, inCore, isActive: (id) => inCore(id) || (byWord.has(id) && atlas.byId.has(id)) };
}

/** The decks 今日 studies: the initial deck or not, and which of the learner's decks. */
export interface StudyRange {
  core: boolean;
  decks: Deck[];
  /** Every deck is in range (nothing chosen). */
  all: boolean;
}

export function studyRange(p: Pick<Progress, "decks" | "coreMigrated">, s: Pick<Settings, "studyDecks">): StudyRange {
  const decks = p.decks ?? [];
  const chosen = s.studyDecks?.filter((id) => (!p.coreMigrated && id === CORE_DECK) || decks.some((d) => d.id === id));
  if (!chosen?.length) return { core: !p.coreMigrated, decks, all: true };
  return { core: !p.coreMigrated && chosen.includes(CORE_DECK), decks: decks.filter((d) => chosen.includes(d.id)), all: false };
}

export function inRange(idx: DeckIndex, range: StudyRange, id: string) {
  if (!idx.isActive(id)) return false;
  if (range.all) return true;
  if (range.core && idx.inCore(id)) return true;
  const mine = idx.byWord.get(id);
  return !!mine && mine.some((d) => range.decks.includes(d));
}

/** The sense a word is studied in: the first deck in range that chose one. */
export function senseFor(range: StudyRange, id: string): number | undefined {
  for (const d of range.decks) {
    const n = d.sense?.[id];
    if (n !== undefined && d.words.includes(id)) return n;
  }
  return undefined;
}

/** Word ids of a deck; the initial deck is the atlas word list minus hidden words. */
export function deckWords(atlas: Atlas, p: Pick<Progress, "decks" | "hidden" | "coreMigrated">, deckId: string): string[] {
  if (deckId === CORE_DECK && !p.coreMigrated) {
    const hidden = new Set(p.hidden ?? []);
    return atlas.words.filter((w) => !hidden.has(w.id)).map((w) => w.id);
  }
  return (p.decks ?? []).find((d) => d.id === deckId)?.words.filter((id) => atlas.byId.has(id)) ?? [];
}

/** Records kept for words that are in no deck (paused). */
export function pausedIds(atlas: Atlas, p: Pick<Progress, "cards" | "decks" | "hidden" | "coreMigrated">) {
  const idx = deckIndex(atlas, p);
  return Object.keys(p.cards).filter((id) => atlas.byId.has(id) && !idx.isActive(id));
}

/* ---------- glosses of a word, per sense (index rows keep the first gloss in zh, the rest in more) ---------- */

export const senseGlosses = (w: WordRef) => [w.zh, ...(w.more ?? [])];

/* ---------- finding a word the learner types ---------- */

/** Exact headword key: NFC, apostrophes and spaces normalised, case-folded, French accents preserved. */
export const exactHeadwordKey = (s: string) =>
  s.normalize("NFC").trim().replace(/[’‘]/g, "'").replace(/\s+/g, " ").toLowerCase();

const foldedHeadwordKey = (s: string) =>
  foldAccents(s.trim().replace(/[’‘]/g, "'").replace(/\s+/g, " "));

/** Same headword: case and accents ignored, apostrophes and spaces normalised. */
export const sameHeadword = (a: string, b: string) => foldedHeadwordKey(a) === foldedHeadwordKey(b);

interface AtlasLookupCache {
  words: WordRef[];
  wordsLen: number;
  custom: WordRef[] | undefined;
  customLen: number;
  exact: Map<string, WordRef[]>;
  folded: Map<string, WordRef[]>;
}

const atlasLookupCache = new WeakMap<Atlas, AtlasLookupCache>();

function getAtlasLookup(atlas: Atlas): AtlasLookupCache {
  const customLen = atlas.custom?.length ?? 0;
  const hit = atlasLookupCache.get(atlas);
  if (
    hit &&
    hit.words === atlas.words &&
    hit.wordsLen === atlas.words.length &&
    hit.custom === atlas.custom &&
    hit.customLen === customLen
  ) {
    return hit;
  }
  const exact = new Map<string, WordRef[]>();
  const folded = new Map<string, WordRef[]>();
  for (const x of [...atlas.words, ...(atlas.custom ?? [])]) {
    const ek = exactHeadwordKey(x.word);
    const eList = exact.get(ek);
    if (eList) eList.push(x);
    else exact.set(ek, [x]);

    const fk = foldedHeadwordKey(x.word);
    const fList = folded.get(fk);
    if (fList) fList.push(x);
    else folded.set(fk, [x]);
  }
  const built: AtlasLookupCache = {
    words: atlas.words,
    wordsLen: atlas.words.length,
    custom: atlas.custom,
    customLen,
    exact,
    folded,
  };
  atlasLookupCache.set(atlas, built);
  return built;
}

/** Existing words (atlas or custom) with the exact accented spelling of `w` (case-insensitive NFC). */
export function findExact(atlas: Atlas, w: string): WordRef[] {
  return getAtlasLookup(atlas).exact.get(exactHeadwordKey(w)) ?? [];
}

/** Existing words (atlas or custom) spelled like `w`: adding the same word twice links to the one already there. */
export function findSame(atlas: Atlas, w: string): WordRef[] {
  return getAtlasLookup(atlas).folded.get(foldedHeadwordKey(w)) ?? [];
}

/* ---------- mutations ---------- */

const decksOf = (p: Pick<Progress, "decks">) => p.decks ?? [];
const withDecks = (p: Progress, decks: Deck[]): Progress => ({ ...p, decks });
const mapDeck = (p: Progress, id: string, fn: (d: Deck) => Deck) => withDecks(p, decksOf(p).map((d) => (d.id === id ? fn(d) : d)));

export function createDeck(name: string): string {
  const id = newDeckId();
  const clean = name.trim().slice(0, 40) || "新卡组";
  store.progress((p) => clearTombstone(withDecks(p, [...decksOf(p), { id, name: clean, created: Date.now(), words: [] }]), `deck:${id}`));
  return id;
}

export function renameDeck(id: string, name: string) {
  if (id === FAVORITES_DECK) return;
  const clean = name.trim().slice(0, 40);
  if (clean) store.progress((p) => mapDeck(p, id, (d) => ({ ...d, name: clean })));
}

/**
 * Delete a deck. Its words stay in the other decks they are in; words left in no deck are paused (records kept).
 * With `dropOrphans`, words the learner created that were only in this deck are deleted too.
 */
export function deleteDeck(id: string, dropOrphans = false) {
  if (id === FAVORITES_DECK) return;
  const p0 = store.get().progress;
  const deck = decksOf(p0).find((d) => d.id === id);
  if (!deck) return;
  const others = new Set(decksOf(p0).filter((d) => d.id !== id).flatMap((d) => d.words));
  const orphans = dropOrphans ? deck.words.filter((w) => isCustomId(w) && !others.has(w)) : [];
  store.progress((p) => {
    const key = `deck:${id}`;
    const cur = decksOf(p).find((d) => d.id === id) ?? deck;
    // strictly after the deleted generation was made (a deck made again after a tombstone from a clock ahead of this
    // one has `created` past this clock), and never before an earlier deletion
    const at = Math.max(Date.now(), cur.created + 1, p.tombstones?.[key] ?? 0);
    return markTombstone(withDecks(p, decksOf(p).filter((d) => d.id !== id)), key, at);
  });
  store.settings({ studyDecks: dropStudyDeck(store.get().settings.studyDecks, id) });
  orphans.forEach((w) => deleteCustomWord(w));
}

const dropStudyDeck = (list: string[] | null, id: string) => {
  const next = list?.filter((x) => x !== id) ?? null;
  return next?.length ? next : null;
};

/** Custom words that are only in this deck (asked about before the deck is deleted). */
export function orphanCustomWords(p: Pick<Progress, "decks">, deckId: string) {
  const deck = decksOf(p).find((d) => d.id === deckId);
  if (!deck) return [];
  const others = new Set(decksOf(p).filter((d) => d.id !== deckId).flatMap((d) => d.words));
  return deck.words.filter((w) => isCustomId(w) && !others.has(w));
}

export function addToDeck(deckId: string, wordId: string, sense?: number) {
  if (deckId === FAVORITES_DECK) {
    store.progress((p) => clearTombstone({ ...p, bookmarks: p.bookmarks.includes(wordId) ? p.bookmarks : [wordId, ...p.bookmarks] }, `bookmark:${wordId}`));
    if (sense !== undefined) setDeckSense(deckId, wordId, sense);
    return;
  }
  if (deckId === CORE_DECK && !store.get().progress.coreMigrated) return setHidden(wordId, false);
  store.progress((p) =>
    mapDeck(p, deckId, (d) => ({
      ...d,
      words: d.words.includes(wordId) ? d.words : [...d.words, wordId],
      ...(sense !== undefined ? { sense: { ...d.sense, [wordId]: sense } } : {}),
    })),
  );
}

const without = <T,>(rec: Record<string, T> | undefined, key: string) => {
  if (!rec || !(key in rec)) return rec;
  const { [key]: _, ...rest } = rec;
  void _;
  return Object.keys(rest).length ? rest : undefined;
};

/** One atomic membership update; existing destination notes/senses take precedence. */
export function transferDeckWords(p: Progress, sourceId: string, targetId: string, ids: readonly string[], move: boolean): Progress {
  const source = p.decks?.find(d => d.id === sourceId);
  const target = p.decks?.find(d => d.id === targetId);
  if (!source || !target || sourceId === targetId) return p;
  const membership = new Set(source.words);
  const selected = new Set(ids.filter(id => membership.has(id)));
  if (!selected.size) return p;
  const existing = new Set(target.words);
  const sense = { ...target.sense }, note = { ...target.note };
  for (const id of selected) {
    if (existing.has(id)) continue;
    if (source.sense?.[id] !== undefined) sense[id] = source.sense[id];
    if (source.note?.[id] !== undefined) note[id] = source.note[id];
  }
  const keep = <T,>(values: Record<string, T> | undefined) => values ? Object.fromEntries(Object.entries(values).filter(([id]) => !selected.has(id))) : undefined;
  let bookmarks = p.bookmarks;
  if (targetId === FAVORITES_DECK) bookmarks = [...new Set([...bookmarks, ...selected])];
  if (move && sourceId === FAVORITES_DECK) bookmarks = bookmarks.filter(id => !selected.has(id));
  return { ...p, bookmarks, decks: p.decks!.map(d => d.id === targetId
    ? { ...d, words: [...new Set([...d.words, ...selected])], sense, note }
    : move && d.id === sourceId ? { ...d, words: d.words.filter(id => !selected.has(id)), sense: keep(d.sense), note: keep(d.note) } : d) };
}

/** Take a word out of a deck. Its record is kept; if it is in no deck now, it is paused. */
export function removeFromDeck(deckId: string, wordId: string) {
  if (deckId === FAVORITES_DECK) {
    store.progress((p) => markTombstone({ ...p, bookmarks: p.bookmarks.filter((id) => id !== wordId) }, `bookmark:${wordId}`));
    return;
  }
  if (deckId === CORE_DECK && !store.get().progress.coreMigrated) return setHidden(wordId, true);
  store.progress((p) =>
    mapDeck(p, deckId, (d) => {
      const next: Deck = { ...d, words: d.words.filter((x) => x !== wordId), sense: without(d.sense, wordId), note: without(d.note, wordId) };
      if (!next.sense) delete next.sense;
      if (!next.note) delete next.note;
      return next;
    }),
  );
}

/** Hide an atlas word from the initial deck (删词 in 初始词本), or bring it back. */
export function setHidden(wordId: string, hide: boolean) {
  store.progress((p) => {
    const list = p.hidden ?? [];
    const has = list.includes(wordId);
    if (hide === has) return p;
    return { ...p, hidden: hide ? [...list, wordId] : list.filter((x) => x !== wordId) };
  });
}

export function setDeckSense(deckId: string, wordId: string, sense: number | null) {
  store.progress((p) =>
    mapDeck(p, deckId, (d) => {
      const next: Deck = { ...d, sense: sense === null || sense === 0 ? without(d.sense, wordId) : { ...d.sense, [wordId]: sense } };
      if (!next.sense) delete next.sense;
      return next;
    }),
  );
}

export function setDeckNote(deckId: string, wordId: string, note: string) {
  const clean = note.trim().slice(0, 200);
  store.progress((p) =>
    mapDeck(p, deckId, (d) => {
      const next: Deck = { ...d, note: clean ? { ...d.note, [wordId]: clean } : without(d.note, wordId) };
      if (!next.note) delete next.note;
      return next;
    }),
  );
}

const cleanExamples = (ex: UserExample[] | undefined) => {
  const out = (ex ?? [])
    .map((x) => {
      const fr = x.fr.trim().slice(0, 400);
      const clean: UserExample = { fr, zh: x.zh.trim().slice(0, 400) };
      // a dictionary sentence keeps its source and span while the learner leaves the French unchanged
      if (x.src && fr === x.fr) clean.src = x.src;
      if (x.hl && fr === x.fr && x.hl[1] <= fr.length) clean.hl = x.hl;
      return clean;
    })
    .filter((x) => x.fr);
  return out.length ? out.slice(0, MAX_EXAMPLES) : undefined;
};

/** The longest related word kept on a card (French and its hint together). */
const MAX_RELATED_LEN = 120;

/**
 * A related word as stored: "fr｜中文", "fr (中文)" or plain "fr", at most 120 characters in all. Too long, the hint is
 * cut, never the brackets around it or the French before it, so the French head (headOf) is the same before and after:
 * when not even one character of hint fits, the French alone is kept (no lone "｜", no unclosed bracket). Cleaning a
 * cleaned value changes nothing. Null when nothing is left.
 */
export function cleanRelated(raw: string): string | null {
  const t = raw.trim();
  if (!t) return null;
  const bar = t.indexOf("｜");
  if (bar > 0) {
    const fr = t.slice(0, bar).trim().slice(0, MAX_RELATED_LEN).trim();
    const zh = t.slice(bar + 1).trim();
    const room = MAX_RELATED_LEN - fr.length - 1;
    const hint = room > 0 ? zh.slice(0, room).trim() : "";
    if (fr) return hint ? `${fr}｜${hint}` : fr;
  }
  // the hint is in brackets from the first opening one to the end, as headOf reads it
  const m = bar < 0 ? t.match(/^(.*?)(\s*)([（(])(.*)([)）])$/s) : null;
  if (m && m[1].trim()) {
    const fr = m[1].trim().slice(0, MAX_RELATED_LEN).trim();
    const [, , sep, open, note, close] = m;
    if (fr.length + sep.length + open.length + note.length + close.length <= MAX_RELATED_LEN) return t;
    const room = MAX_RELATED_LEN - fr.length - sep.length - open.length - close.length;
    const hint = room > 0 ? note.slice(0, room).trimEnd() : "";
    return hint.trim() ? `${fr}${sep}${open}${hint}${close}` : fr;
  }
  return t.slice(0, MAX_RELATED_LEN).trim() || null;
}

/** Further meanings and related words as stored: trimmed, repeats dropped, nothing kept when empty. */
function cleanExtras(x: CardExtras): CardExtras {
  const out: CardExtras = {};
  const sources = cleanWikiSources(x.wikiSources);
  if (sources.length) out.wikiSources = sources;
  const senses = (x.senses ?? [])
    .map((s) => ({ pos: s.pos.trim().slice(0, 16), zh: s.zh.trim().slice(0, 300) }))
    .filter((s) => s.zh)
    .slice(0, MAX_OWN_SENSES);
  if (senses.length) out.senses = senses;
  for (const k of ["syn", "ant", "fam"] as const) {
    const list = [...new Set((x[k] ?? []).map(cleanRelated).filter((v): v is string => v !== null))].slice(0, MAX_RELATED);
    if (list.length) out[k] = list;
    else if (k === "fam" && x.fam !== undefined) out.fam = [];
  }
  return out;
}
/** `input` where it says something about a part (even an empty list), otherwise what the word already had. */
const keepExtras = (input: CardExtras, old: CardExtras | undefined): CardExtras =>
  cleanExtras({ wikiSources: input.wikiSources ?? old?.wikiSources, senses: input.senses ?? old?.senses, syn: input.syn ?? old?.syn, ant: input.ant ?? old?.ant, fam: input.fam ?? old?.fam });

/** Collocations as stored: "French｜中文", blanks and repeats dropped. */
export function cleanCollocations(col: string[] | undefined) {
  const out = [
    ...new Set(
      (col ?? [])
        .map((c) => {
          const [fr = "", zh = ""] = c.split("｜");
          const f = fr.trim().slice(0, 100);
          const z = zh.trim().slice(0, 50);
          return f ? (z ? `${f}｜${z}` : f) : "";
        })
        .filter(Boolean),
    ),
  ].slice(0, MAX_COLLOCATIONS);
  return out.length ? out : undefined;
}

/** Create a word that is not in the atlas; returns its id. */
export function createCustomWord(input: Omit<CustomWord, "created">, deckId?: string): string {
  const id = newCustomId();
  const word: CustomWord = { w: input.w.trim().slice(0, 80), pos: input.pos.trim().slice(0, 16), zh: input.zh.trim().slice(0, 300), created: Date.now() };
  if (input.ipa?.trim()) word.ipa = input.ipa.trim().slice(0, 80);
  const ex = cleanExamples(input.ex);
  if (ex) word.ex = ex;
  if (input.note?.trim()) word.note = input.note.trim().slice(0, MAX_TIP);
  if (input.auto) word.auto = true;
  if (input.noImg) word.noImg = true;
  const col = cleanCollocations(input.col);
  if (col) word.col = col;
  Object.assign(word, cleanExtras(input));
  store.progress((p) => clearTombstone({ ...p, custom: { ...p.custom, [id]: word } }, `custom:${id}`));
  if (deckId) addToDeck(deckId, id);
  return id;
}

export function updateCustomWord(id: string, input: Omit<CustomWord, "created">) {
  store.progress((p) => applyCustomWordPure(p, id, input));
}

/** updateCustomWord on a progress value (nothing stored): the same word, cleaned as the form saves it. */
export function applyCustomWordPure(p: Progress, id: string, input: Omit<CustomWord, "created">): Progress {
  const old = p.custom?.[id];
  if (!old) return p;
  return { ...p, custom: { ...p.custom, [id]: normalizeCustomWord(old, input) } };
}

/** An own word as updateCustomWord stores it (one word: nothing else of progress is copied). */
function normalizeCustomWord(old: CustomWord, input: Omit<CustomWord, "created">): CustomWord {
  const word: CustomWord = { w: input.w.trim().slice(0, 80) || old.w, pos: input.pos.trim().slice(0, 16), zh: input.zh.trim().slice(0, 300) || old.zh, created: old.created };
  if (input.ipa?.trim()) word.ipa = input.ipa.trim().slice(0, 80);
  const ex = cleanExamples(input.ex);
  if (ex) word.ex = ex;
  if (input.note?.trim()) word.note = input.note.trim().slice(0, MAX_TIP);
  if (input.auto) word.auto = true;
  if (input.noImg) word.noImg = true;
  const col = cleanCollocations(input.col);
  if (col) word.col = col;
  // the edit form does not show these: they stay as they were
  Object.assign(word, keepExtras(input, old));
  return word;
}

/** Delete a word the learner created, with its record, everywhere (decks, mistakes, bookmarks, the open session, phrase links). */
export function deleteCustomWord(id: string) {
  void setImage(id, null);
  store.progress((p) => {
    const { [id]: _, ...cards } = p.cards;
    void _;
    const key = `custom:${id}`;
    // strictly after the card was made, and never before an earlier deletion of it
    const at = Math.max(Date.now(), (p.custom?.[id]?.created ?? 0) + 1, p.tombstones?.[key] ?? 0);
    const next = markTombstone({
      ...p,
      cards,
      custom: without(p.custom, id),
      decks: p.decks?.map((d) => (d.words.includes(id) ? { ...d, words: d.words.filter((x) => x !== id), sense: without(d.sense, id), note: without(d.note, id) } : d)),
      bookmarks: p.bookmarks.filter((x) => x !== id),
      mistakes: p.mistakes.filter((x) => x !== id),
      ...(p.dictFavs?.includes(id) ? { dictFavs: p.dictFavs.filter((x) => x !== id) } : {}),
      session: dropWordsFromSession(p.session, (x) => x === id),
    }, key, at);
    return cleanupCommOrphans(next);
  });
}

/** Change an atlas word for every deck: own gloss for the first sense, own examples, collocations and 注意点. Empty fields restore the atlas text. */
export function setWordEdit(id: string, edit: WordEdit) {
  store.progress((p) => applyWordEditPure(p, id, edit));
}

/** setWordEdit on a progress value (nothing stored). */
export function applyWordEditPure(p: Progress, id: string, edit: WordEdit): Progress {
  const next = normalizeWordEdit(p.edits?.[id], edit);
  const edits = next ? { ...p.edits, [id]: next } : without(p.edits, id);
  return { ...p, edits };
}

/** An atlas word's edit as setWordEdit stores it (`prev` the stored one); null when nothing is left of it. */
function normalizeWordEdit(prev: WordEdit | undefined, edit: WordEdit): WordEdit | null {
  const zh = edit.zh?.trim().slice(0, 300);
  const ex = cleanExamples(edit.ex);
  {
    const next: WordEdit = {};
    if (edit.replaceContent ?? prev?.replaceContent) next.replaceContent = true;
    if (zh) next.zh = zh;
    const more = (edit.zhMore ?? []).slice(0, 12).map((x) => x.trim().slice(0, 300));
    while (more.length && !more[more.length - 1]) more.pop();
    if (more.length) next.zhMore = more;
    if (ex) next.ex = ex;
    const hideEx = [...new Set((edit.hideEx ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n < 40))].sort((a, b) => a - b);
    if (hideEx.length) next.hideEx = hideEx;
    if (edit.noImg) next.noImg = true;
    const col = cleanCollocations(edit.col);
    if (col) next.col = col;
    const tip = edit.tip?.trim().slice(0, MAX_TIP);
    if (tip) next.tip = tip;
    Object.assign(next, keepExtras(edit, prev));
    const hide = [...new Set((edit.hide ?? prev?.hide ?? []).filter((n) => Number.isInteger(n) && n >= 0 && n < 40))].sort((a, b) => a - b);
    if (hide.length) next.hide = hide;
    return Object.keys(next).length ? next : null;
  }
}

/** What the learner put on a card themselves, whichever kind of word it is (an own word keeps its 注意点 as `note`). */
export interface OwnParts extends CardExtras {
  col?: string[];
  fam?: string[];
  tip?: string;
  ex?: UserExample[];
}

export function ownParts(p: Pick<Progress, "custom" | "edits">, id: string): OwnParts {
  if (isCustomId(id)) {
    const c = p.custom?.[id];
    return c ? { col: c.col, tip: c.note, ex: c.ex, senses: c.senses, syn: c.syn, ant: c.ant, fam: c.fam } : {};
  }
  const e = p.edits?.[id];
  return e ? { col: e.col, tip: e.tip, ex: e.ex, senses: e.senses, syn: e.syn, ant: e.ant, fam: e.fam } : {};
}

/**
 * Store what the learner put on a card. Empty lists (not undefined) so that what was removed is not carried over
 * from the stored word, except for the family: `fam` undefined means "the atlas's own family" (an empty list would
 * clear it, a list replaces it), so a family the learner never touched is left out.
 */
function saveOwn(id: string, o: OwnParts) {
  store.progress((p) => applyOwnPartsPure(p, id, o));
}

/** saveOwn on a progress value (nothing stored): an own word through updateCustomWord, an atlas word through setWordEdit. */
export function applyOwnPartsPure(p: Progress, id: string, o: OwnParts): Progress {
  if (isCustomId(id)) {
    const c = p.custom?.[id];
    if (c) return applyCustomWordPure(p, id, ownCustomInput(c, o));
    return p;
  }
  return applyWordEditPure(p, id, ownEditPatch(p.edits?.[id], o));
}

/** What applyOwnPartsPure hands updateCustomWord for an own word. */
const ownCustomInput = (c: CustomWord, o: OwnParts): CustomWord => ({ ...c, col: o.col ?? [], note: o.tip ?? "", ex: o.ex ?? [], senses: o.senses ?? [], syn: o.syn ?? [], ant: o.ant ?? [], ...(o.fam !== undefined ? { fam: o.fam } : {}) });

/** What applyOwnPartsPure hands setWordEdit for an atlas word. */
function ownEditPatch(prev: WordEdit | undefined, o: OwnParts): WordEdit {
  const patch: WordEdit = { ...prev, ...o, col: o.col ?? [], tip: o.tip ?? "", ex: o.ex ?? [], senses: o.senses ?? [], syn: o.syn ?? [], ant: o.ant ?? [] };
  if (o.fam !== undefined) patch.fam = o.fam;
  else delete patch.fam;
  return patch;
}

/** The French part of a collocation ("French｜中文") or of a related word ("mot (中文)"). */
export const headOf = (x: string) => x.split("｜")[0].replace(/\s*[（(].*[)）]\s*$/, "").trim();
/** The lines of a 注意点, each one point. */
export const tipLines = (t: string | undefined) => (t ?? "").split("\n").map((x) => x.trim()).filter(Boolean);

/** One thing to put on a card, or to take off again. Removal names the item by its French (meanings by the Chinese). */
export interface CardItem {
  col?: string;
  tip?: string;
  ex?: UserExample;
  sense?: OwnSense;
  syn?: string;
  ant?: string;
  fam?: string;
}

/** The parts of a card something can be added to. */
export type CardKind = "sense" | "ex" | "col" | "syn" | "ant" | "fam" | "tip";

/** What adding a list of items to a card would do (nothing is stored by the plan itself). */
export interface AddPlan {
  /** The learner's parts with the new items in. */
  nextOwn: OwnParts;
  added: number;
  addedByKind: Partial<Record<CardKind, number>>;
  /** Already on the card (the learner's or the atlas's own). */
  alreadyPresent: number;
  /** Left out: that part of the card is full (a 注意点 line that would make it too long). */
  skippedFull: number;
  /** Items with something in them, once cleaned as they would be stored. */
  totalValid: number;
}

/** A meaning compared loosely: case, spaces and half / full-width semicolons do not count. */
export const senseKey = (zh: string) => zh.trim().toLowerCase().replace(/;/g, "；").replace(/\s+/g, "");
/** A text on one line: a 注意点 is one point per line, so a point written over several lines is joined back. */
export const oneLine = (t: string) => t.replace(/\s*\n+\s*/g, " ").trim();

/** One item cleaned as the store keeps it, or null when nothing is left. */
function cleanItem(kind: CardKind, v: CardItem[CardKind]): CardItem[CardKind] | null {
  switch (kind) {
    case "sense": {
      const s = v as OwnSense;
      const zh = (s.zh ?? "").trim().slice(0, 300);
      return zh ? { pos: (s.pos ?? "").trim().slice(0, 16), zh } : null;
    }
    case "ex": {
      const x = v as UserExample;
      const fr = (x.fr ?? "").trim().slice(0, 400);
      if (!fr) return null;
      const out: UserExample = { fr, zh: (x.zh ?? "").trim().slice(0, 400) };
      if (x.src && fr === x.fr) out.src = x.src;
      if (x.hl && fr === x.fr && x.hl[1] <= fr.length) out.hl = x.hl;
      return out;
    }
    case "col":
      return cleanCollocations([v as string])?.[0] ?? null;
    case "tip": {
      const t = oneLine(v as string);
      return t || null;
    }
    default:
      return cleanRelated(v as string);
  }
}

const KINDS: CardKind[] = ["sense", "ex", "col", "syn", "ant", "fam", "tip"];

/** What two cleaned items of one kind are the same by: a meaning loosely, an example by its French, a 注意点 by the whole line, the rest by their French head. */
function keyOf(kind: CardKind, v: CardItem[CardKind]): string {
  if (kind === "sense") return senseKey((v as OwnSense).zh);
  if (kind === "ex") return (v as UserExample).fr.trim().toLowerCase();
  if (kind === "tip") return v as string;
  return headOf(v as string).toLowerCase();
}

/** The keys of what the learner put in one part of a card (stored values: already clean). */
function ownKeys(o: OwnParts, kind: CardKind): string[] {
  if (kind === "sense") return (o.senses ?? []).map((x) => keyOf(kind, x));
  if (kind === "ex") return (o.ex ?? []).map((x) => keyOf(kind, x));
  if (kind === "tip") return tipLines(o.tip);
  return (o[kind] ?? []).map((x) => keyOf(kind, x));
}

/** The keys of one part of the card as shown (the atlas's own text with the learner's in it). */
function shownKeys(e: Entry | undefined, kind: CardKind): string[] {
  if (!e) return [];
  if (kind === "sense") return e.senses.map((x) => senseKey(x.zh));
  if (kind === "ex") return e.ex.map((x) => x.en.trim().toLowerCase());
  if (kind === "tip") return tipLines(e.tip);
  return e[kind].map((x) => keyOf(kind, x));
}

/** The first part an item fills, with its value cleaned as stored, or null when it holds nothing. */
function firstPart(item: CardItem): { kind: CardKind; value: CardItem[CardKind] } | null {
  for (const kind of KINDS) {
    const raw = item[kind];
    if (raw === undefined || raw === null || raw === "") continue;
    const value = cleanItem(kind, raw);
    if (value !== null) return { kind, value };
  }
  return null;
}

/**
 * Whether one item is on a card: put there by the learner (`mine`, removable) or shown on it anyway (`card`). The
 * same cleaning and matching as planAddItems and removeFromCard, so a button's state is what adding or removing does.
 */
export function cardItemPresence(own: OwnParts, shown: Entry | undefined, item: CardItem): { mine: boolean; card: boolean } {
  const part = firstPart(item);
  if (!part) return { mine: false, card: false };
  const k = keyOf(part.kind, part.value);
  return { mine: ownKeys(own, part.kind).includes(k), card: shownKeys(shown, part.kind).includes(k) };
}

/**
 * Plan putting `items` on a card, in order: each one cleaned as it would be stored, then left out when the card has
 * it already (what the learner added, or the atlas's own text in `shown`) or that part is full. A 注意点 is compared
 * line by line, whole lines only; a line that does not fit is skipped and the shorter ones after it still tried.
 * An atlas word's family starts from the one the card shows (`shown`) when the learner never changed it.
 * The one rule for a single 加到卡片, 全部加到卡片 and the count shown on that button.
 */
export function planAddItems(own: OwnParts, shown: Entry | undefined, items: CardItem[], isAtlas: boolean): AddPlan {
  const next: OwnParts = { ...own };
  const plan: AddPlan = { nextOwn: next, added: 0, addedByKind: {}, alreadyPresent: 0, skippedFull: 0, totalValid: 0 };
  const add = (k: CardKind) => {
    plan.added++;
    plan.addedByKind[k] = (plan.addedByKind[k] ?? 0) + 1;
  };
  for (const item of items) {
    for (const kind of KINDS) {
      const raw = item[kind];
      if (raw === undefined || raw === null || raw === "") continue;
      // one item is one value (a 注意点 written over several lines is one point, joined on one line by cleanItem, as
      // cardItemPresence and removeFromCard read it)
      {
        const v = cleanItem(kind, raw);
        if (v === null) continue;
        plan.totalValid++;
        if (kind === "sense") {
          const s = v as OwnSense;
          const have = next.senses ?? [];
          if (ownKeys(next, kind).includes(keyOf(kind, s)) || shownKeys(shown, kind).includes(keyOf(kind, s))) plan.alreadyPresent++;
          else if (have.length >= MAX_OWN_SENSES) plan.skippedFull++;
          else {
            next.senses = [...have, s];
            add(kind);
          }
        } else if (kind === "ex") {
          const x = v as UserExample;
          const have = next.ex ?? [];
          if (ownKeys(next, kind).includes(keyOf(kind, x)) || shownKeys(shown, kind).includes(keyOf(kind, x))) plan.alreadyPresent++;
          else if (have.length >= MAX_EXAMPLES) plan.skippedFull++;
          else {
            // after the learner's other examples: the first example is the one cloze and dictation use
            next.ex = [...have, x];
            add(kind);
          }
        } else if (kind === "tip") {
          const line = v as string;
          const have = tipLines(next.tip);
          if (have.includes(line) || shownKeys(shown, kind).includes(line)) plan.alreadyPresent++;
          else {
            const tip = [...have, line].join("\n");
            if (tip.length > MAX_TIP) plan.skippedFull++;
            else {
              next.tip = tip;
              add(kind);
            }
          }
        } else {
          const k = kind as "col" | "syn" | "ant" | "fam";
          const max = k === "col" ? MAX_COLLOCATIONS : MAX_RELATED;
          // an atlas word's family replaces the atlas's own once stored: start from what the card shows
          const have = k === "fam" && isAtlas && next.fam === undefined ? shown?.fam ?? [] : next[k] ?? [];
          const key = keyOf(k, v);
          if (have.some((x) => keyOf(k, x) === key) || shownKeys(shown, k).includes(key)) plan.alreadyPresent++;
          else if (have.length >= max) plan.skippedFull++;
          else {
            next[k] = [...have, v as string];
            add(kind);
          }
        }
      }
    }
  }
  return plan;
}

const emptyPlan = (own: OwnParts): AddPlan => ({ nextOwn: own, added: 0, addedByKind: {}, alreadyPresent: 0, skippedFull: 0, totalValid: 0 });

/**
 * Put several things on a word's card at once: an atlas word gets them in its edit (shown in every deck), an own word
 * in itself. Stored once, and only when something is new: adding what is already there changes nothing at all.
 */
export function addManyToCard(id: string, items: CardItem[], shown?: Entry): AddPlan {
  const p = store.get().progress;
  const own = ownParts(p, id);
  if (isCustomId(id) && !p.custom?.[id]) return emptyPlan(own);
  // the card as it is now, not as it was when `shown` was read (a copy kept while the word loads again)
  const view = shown && !isCustomId(id) ? shownNow(shown, p.edits?.[id]) : shown;
  const plan = planAddItems(own, view, items, !isCustomId(id));
  if (plan.added > 0) saveOwn(id, plan.nextOwn);
  return plan;
}

/** A lead label (« 小结： ») in front of a line, not twice: one there already, with a full- or half-width colon, is dropped. */
const withLead = (label: string, text: string) => `${label}：${text.replace(new RegExp(`^${label}\\s*[：:]\\s*`), "")}`;

/**
 * Everything in an AI explanation as card items, in order: meanings, examples, collocations, near and opposite
 * words, family, then the 注意点 lines: the summary (小结：), the points as they are, how each meaning is used
 * (用法：) and how each near word differs (辨析：). Nothing new in the stored format.
 */
export function extractExplanationItems(d: WordExplanation, kinds?: ReadonlySet<CardKind>): CardItem[] {
  const all = extractAllExplanationItems(d);
  if (!kinds) return all;
  return all.filter((item) => KINDS.some((k) => item[k] !== undefined && kinds.has(k)));
}

function extractAllExplanationItems(d: WordExplanation): CardItem[] {
  const related = (x: { fr: string; zh: string }) => (x.zh ? `${x.fr} (${x.zh})` : x.fr);
  const items: CardItem[] = [];
  for (const s of d.senses) if (s.zh.trim()) items.push({ sense: { pos: s.pos, zh: s.zh } });
  for (const s of d.senses) if (s.example.trim()) items.push({ ex: { fr: s.example, zh: s.exampleZh } });
  for (const c of d.collocations) items.push({ col: c.zh ? `${c.fr}｜${c.zh}` : c.fr });
  for (const x of d.synonyms) items.push({ syn: related(x) });
  for (const x of d.antonyms) items.push({ ant: related(x) });
  for (const x of d.family) items.push({ fam: related(x) });
  if (d.summary.trim()) items.push({ tip: withLead("小结", oneLine(d.summary)) });
  for (const t of d.tips) if (t.trim()) items.push({ tip: oneLine(t) });
  for (const s of d.senses) if (s.explain.trim()) items.push({ tip: withLead("用法", `${oneLine(s.zh)} — ${oneLine(s.explain).replace(/^用法\s*[：:]\s*/, "")}`) });
  for (const x of d.synonyms) if (x.diff.trim()) items.push({ tip: withLead("辨析", `${x.fr} — ${oneLine(x.diff).replace(/^辨析\s*[：:]\s*/, "")}`) });
  return items;
}

/** What 全部加到卡片 would add to this card now (for the button), without storing anything. */
export function planExplanationApply(own: OwnParts, shown: Entry, d: WordExplanation, isAtlas: boolean): AddPlan {
  return planAddItems(own, shown, extractExplanationItems(d), isAtlas);
}

/** Put the whole explanation on the card (see addManyToCard): one save, none when everything is there already. */
export function applyExplanationToCard(id: string, shown: Entry, d: WordExplanation): AddPlan {
  return addManyToCard(id, extractExplanationItems(d), shown);
}

/**
 * Put something on a word's card (see addManyToCard). Returns false when it is already there or that part of the
 * card is full. `shown`: the card as shown, so an atlas word's own text and family count.
 */
export function addToCard(id: string, add: CardItem, shown?: Entry): boolean {
  return addManyToCard(id, [add], shown).added > 0;
}

/** A part of a card that removing an atlas item may have to store whole. */
export type CardPart = "col" | "tip" | "syn" | "ant" | "fam";

/** What removeFromCard did: `blockedBy`, the parts that could not be stored whole (nothing was changed then). */
export interface RemoveResult {
  removed: boolean;
  blockedBy?: CardPart[];
}

const strip = (s: string) => s.replace(/\s+/g, "");
/**
 * Whether a list can be stored as it is: no item cut by the cleaning that stores it (blank ones and repeats may go),
 * and what is left fits the part.
 */
const storesWhole = (list: string[], clean: (x: string) => string | null, max: number) => {
  const kept = new Set<string>();
  for (const x of list) {
    if (!x.trim()) continue;
    const c = clean(x);
    if (c === null || strip(c) !== strip(x)) return false;
    kept.add(c);
  }
  return kept.size <= max;
};
const cleanCol = (x: string) => cleanCollocations([x])?.[0] ?? null;

/** The parts of a card's content that cannot be stored as they are (an item cut, or more than the part holds). */
export function partsNotWhole(c: { col?: string[]; tip?: string; syn?: string[]; ant?: string[] }): CardPart[] {
  const out: CardPart[] = [];
  if (c.col && !storesWhole(c.col, cleanCol, MAX_COLLOCATIONS)) out.push("col");
  if (c.tip !== undefined && c.tip.trim().length > MAX_TIP) out.push("tip");
  if (c.syn && !storesWhole(c.syn, cleanRelated, MAX_RELATED)) out.push("syn");
  if (c.ant && !storesWhole(c.ant, cleanRelated, MAX_RELATED)) out.push("ant");
  return out;
}

/** The parts of a card a list of `CardPart`s names, in Chinese (for telling the learner what is full). */
export const PART_NAMES: Record<CardPart, string> = { col: "常用搭配", tip: "注意点", syn: "近义词", ant: "反义词", fam: "词族" };

/** What the atlas itself has in an atlas card's collocations, near and opposite words, 注意点 and family. */
function atlasParts(shown: Entry) {
  const o = shown.orig;
  return { col: o?.col ?? shown.col, syn: o?.syn ?? shown.syn, ant: o?.ant ?? shown.ant, tip: o?.tip ?? shown.tip, fam: o?.fam ?? shown.fam };
}

const withOwn = (have: string[], own: string[] | undefined) => (own?.length ? [...have, ...own.filter((x) => !have.includes(x))] : have);

/**
 * An atlas card's collocations, near and opposite words, 注意点 and family as they are now: the atlas's own (read from
 * `shown`, which may be a copy kept while the word loads again, so possibly older than the store) with the latest
 * `edit`, put together as merge.ts's editedEntry does.
 */
export function cardContentNow(shown: Entry, edit: WordEdit | undefined) {
  const a = atlasParts(shown);
  if (!edit) return a;
  const r = edit.replaceContent;
  return {
    col: r ? edit.col ?? [] : edit.col ? [...edit.col, ...a.col.filter((c) => !edit.col!.includes(c))] : a.col,
    syn: r ? edit.syn ?? [] : withOwn(a.syn, edit.syn),
    ant: r ? edit.ant ?? [] : withOwn(a.ant, edit.ant),
    tip: r ? edit.tip ?? "" : edit.tip ? (a.tip ? `${edit.tip}\n\n${a.tip}` : edit.tip) : a.tip,
    fam: edit.fam !== undefined ? edit.fam : a.fam,
  };
}

/**
 * The atlas's own entry behind an atlas card as shown: its senses (glosses from `orig`, the rest of each sense from
 * the card where it is still on it) and examples, collocations, near and opposite words, 注意点 and family.
 */
function atlasEntry(shown: Entry): Entry {
  const o = shown.orig;
  if (!o) return shown;
  // the card's own senses (status 自己添加) carry no `n`; with every atlas sense taken off, or a studied sense put
  // first (focusSense), the card shows the atlas's own without `n`: found by their text then
  const numbered = shown.senses.some((s) => s.n !== undefined);
  const atlasOnly = shown.senses.filter((s) => s.status !== "自己添加");
  const senses = o.senses.map((zh, n) => {
    const s = shown.senses.find((x) => x.n === n) ?? (numbered ? undefined : atlasOnly.find((x) => x.zh === zh) ?? atlasOnly[n]);
    const { n: _n, status, ...rest } = s ?? { pos: "", en: "" };
    void _n;
    return { ...rest, zh, ...(status && status !== "自己改过" ? { status } : {}) };
  });
  const { orig: _o, ...rest } = shown;
  void _o;
  return { ...rest, senses, ex: o.ex, ...atlasParts(shown) };
}

/**
 * `shown` as the card is now: the atlas's own entry (`shown` may be a copy kept while the word loads again, so older
 * than the store) with the latest `edit`, put together by merge.ts's editedEntry: senses, examples and the rest. For
 * telling what is on the card (its recordings, `m`, are the copy's: an example that took an atlas one's place took
 * its recording off for good there).
 */
export const shownNow = (shown: Entry, edit: WordEdit | undefined): Entry => {
  const raw = atlasEntry(shown);
  return edit ? editedEntry(raw, edit) : raw;
};

/**
 * Remove content from any card. What the learner added goes one item at a time: a meaning is named by its Chinese,
 * or by its part of speech and Chinese to tell two apart. On an atlas card shown as `shown`, an item the atlas has
 * makes the card as shown the card's content (replaceContent), less that item; it is done only when every part can be
 * stored whole (a part fuller than it may be stored is `blockedBy`, and nothing changes). What the learner added
 * themselves, and the family (never replaced with the rest), are taken off their own list.
 */
export function removeFromCard(
  id: string,
  rm: { col?: string; tip?: string; ex?: string | (UserExample & { index?: number }); sense?: string | OwnSense; syn?: string; ant?: string; fam?: string },
  shown?: Entry,
): RemoveResult {
  if (shown && !isCustomId(id) && (rm.col || rm.tip || rm.syn || rm.ant || rm.fam)) {
    const cut = <T,>(list: T[], i: number) => [...list.slice(0, i), ...list.slice(i + 1)];
    const old = store.get().progress.edits?.[id];
    // the card as it is now: the atlas's own parts (from `shown`) with the latest edit, never `shown`'s own lists,
    // which may be older than the store (what was added since would be lost)
    const base = atlasParts(shown);
    const now = cardContentNow(shown, old);
    const nowTip = tipLines(now.tip);
    // where the clicked items are on the card (a line twice on it loses one)
    const at: Partial<Record<CardPart, number>> = {};
    for (const k of ["col", "syn", "ant", "fam"] as const) {
      const v = rm[k];
      if (!v) continue;
      const i = now[k].indexOf(v);
      if (i >= 0) at[k] = i;
    }
    if (rm.tip) {
      let i = nowTip.indexOf(rm.tip);
      if (i < 0) i = nowTip.indexOf(rm.tip.trim());
      if (i >= 0) at.tip = i;
    }
    // nothing named is on the card: nothing stored
    if (!Object.keys(at).length) return { removed: false };

    const next: WordEdit = { ...old };
    const blockedBy: CardPart[] = [];
    // the family is the learner's list or the atlas's whole (merge.ts), never part of replaceContent
    if (at.fam !== undefined) {
      const fam = cut(now.fam, at.fam);
      if (storesWhole(fam, cleanRelated, MAX_RELATED)) next.fam = fam;
      else blockedBy.push("fam");
    }
    // an item only the learner added: off their own list, the atlas's part of the card untouched
    const ownLines = tipLines(old?.tip);
    const ownOnly = (k: CardPart): boolean => {
      if (old?.replaceContent) return false;
      if (k === "tip") return at.tip! < ownLines.length && ownLines.every((x, i) => nowTip[i] === x);
      if (k === "fam") return true;
      const v = rm[k]!;
      return !base[k].includes(v) && !!old?.[k]?.includes(v);
    };
    const parts = (["col", "syn", "ant", "tip"] as const).filter((k) => at[k] !== undefined);
    if (parts.every(ownOnly)) {
      for (const k of parts) {
        if (k === "tip") next.tip = cut(ownLines, at.tip!).join("\n");
        else next[k] = cut(old![k]!, old![k]!.indexOf(rm[k]!));
      }
    } else {
      // an atlas item: the card as it is now becomes its content, every part of it stored whole or not at all
      const content = {
        col: at.col !== undefined ? cut(now.col, at.col) : now.col,
        syn: at.syn !== undefined ? cut(now.syn, at.syn) : now.syn,
        ant: at.ant !== undefined ? cut(now.ant, at.ant) : now.ant,
        tip: (at.tip !== undefined ? cut(nowTip, at.tip) : nowTip).join("\n"),
      };
      blockedBy.push(...partsNotWhole(content));
      Object.assign(next, { replaceContent: true }, content);
    }
    if (blockedBy.length) return { removed: false, blockedBy };
    setWordEdit(id, next);
    return { removed: true };
  }
  const o = ownParts(store.get().progress, id);
  const next: OwnParts = { ...o };
  let changed = false;
  /**
   * Take one item off a list, never more: tried in order, each rule on the text as given and then as cleaned for
   * storing; else the first that planAddItems calls the same (its key). Two different stored items (other part of
   * speech, other punctuation) are two items: removing one leaves the other.
   */
  type Same<T> = (x: T, v: CardItem[CardKind]) => boolean;
  const dropOne = <T,>(kind: CardKind, list: T[] | undefined, raw: CardItem[CardKind], ...rules: Same<T>[]): T[] | undefined => {
    const have = list ?? [];
    const v = cleanItem(kind, raw);
    const named = v === null ? [raw] : [raw, v];
    let i = -1;
    for (const same of rules) for (const n of named) if (i < 0) i = have.findIndex((x) => same(x, n));
    if (i < 0 && v !== null) i = have.findIndex((x) => keyOf(kind, x as CardItem[CardKind]) === keyOf(kind, v));
    if (i < 0) return list;
    changed = true;
    return [...have.slice(0, i), ...have.slice(i + 1)];
  };
  const sameText: Same<string> = (x, v) => x === v;
  if (rm.col) next.col = dropOne("col", o.col, rm.col, sameText);
  if (rm.tip) {
    const lines = tipLines(o.tip);
    const left = dropOne("tip", lines, rm.tip, (x, v) => x === (v as string).trim());
    if (left !== lines) next.tip = (left ?? []).join("\n");
  }
  if (typeof rm.ex === "string" && rm.ex) next.ex = dropOne("ex", o.ex, { fr: rm.ex, zh: "" }, (x, v) => x.fr === (v as UserExample).fr);
  else if (rm.ex && typeof rm.ex === "object") {
    // an example clicked on the card: the very one (its place, if it still holds it), not another with the same French
    const { index, ...want } = rm.ex;
    const at = index !== undefined ? o.ex?.[index] : undefined;
    const sameAll: Same<UserExample> = (x, v) => { const y = v as UserExample; return x.fr === y.fr && x.zh === y.zh && x.src === y.src; };
    const sameFrZh: Same<UserExample> = (x, v) => x.fr === (v as UserExample).fr && x.zh === (v as UserExample).zh;
    const sameFr: Same<UserExample> = (x, v) => x.fr === (v as UserExample).fr;
    if (at && index !== undefined && sameAll(at, want)) {
      next.ex = [...o.ex!.slice(0, index), ...o.ex!.slice(index + 1)];
      changed = true;
    } else next.ex = dropOne("ex", o.ex, want, sameAll, sameFrZh, sameFr);
  }
  if (rm.sense) {
    const sameZh: Same<OwnSense> = (x, v) => x.zh === (v as OwnSense).zh;
    // named with its part of speech: that one first (n.「工作」 and v.「工作」 are two meanings), then by the Chinese
    if (typeof rm.sense === "string") next.senses = dropOne("sense", o.senses, { pos: "", zh: rm.sense }, sameZh);
    else next.senses = dropOne("sense", o.senses, rm.sense, (x, v) => sameZh(x, v) && x.pos === (v as OwnSense).pos, sameZh);
  }
  for (const k of ["syn", "ant", "fam"] as const) if (rm[k]) next[k] = dropOne(k, o[k], rm[k], sameText);
  // nothing named is on the card: nothing stored, nothing told
  if (changed) saveOwn(id, next);
  return { removed: changed };
}

/** Take one of the atlas's own senses off a word's card (a better one was added); 恢复 brings them back. */
export function hideSense(id: string, n: number) {
  const e = store.get().progress.edits?.[id];
  setWordEdit(id, { ...e, hide: [...(e?.hide ?? []), n] });
}

export function restoreSenses(id: string) {
  setWordEdit(id, { ...store.get().progress.edits?.[id], hide: [] });
}

/** Take one of the atlas's own examples off a word's card, by its place in the atlas's list; 恢复 brings them back. */
export function hideExample(id: string, n: number) {
  const e = store.get().progress.edits?.[id];
  setWordEdit(id, { ...e, hideEx: [...(e?.hideEx ?? []), n] });
}

export function restoreExamples(id: string) {
  setWordEdit(id, { ...store.get().progress.edits?.[id], hideEx: [] });
}

/** An own word's first meaning is dropped and the next one takes its place. */
export function dropMainSense(id: string) {
  const c = store.get().progress.custom?.[id];
  const [next, ...rest] = c?.senses ?? [];
  if (c && next) updateCustomWord(id, { ...c, pos: next.pos || c.pos, zh: next.zh, senses: rest });
}

/* ---------- 从文章取词 ---------- */

/** Longest source sentence stored as an example; a longer one would crowd the card. */
export const MAX_SOURCE_SENTENCE = 200;

export interface PickedWord {
  kind: "learning" | "atlas" | "dict" | "new" | "unknown";
  id?: string;
  word: string;
  /** Part of speech, IPA and examples (dictionary, word list or AI) for a word not in the atlas. */
  pos?: string;
  ipa?: string;
  dictEx?: UserExample[];
  note?: string;
  zh: string;
  sentence: string;
  span?: [number, number];
  /** Atlas word: the sense this deck studies, and a note for this deck (a list's own translation). */
  sense?: number;
  deckNote?: string;
  /** Collocations ("French｜中文"), related words, and 注意点 for a new word (from LexDB or AI). */
  col?: string[];
  fam?: string[];
  syn?: string[];
  ant?: string[];
  tip?: string;
}

const posGender = (pos: string) => (/^n\.m\./.test(pos) ? "m" : /^n\.f\./.test(pos) ? "f" : "");

/**
 * Add words picked from a text, a photo or a file to a deck. Atlas words and existing own words are linked;
 * the rest become the learner's words (dictionary ones marked 自动填写·待核对). With `withSentence`, the sentence
 * the word was found in becomes its first example (for an atlas word, one of the learner's own examples, shown
 * in every deck). A word created earlier in the same batch, or an own word spelled exactly the same with a
 * compatible gender, is linked instead of being created twice.
 * Returns how many were added and how many were left out for lack of a Chinese meaning.
 */
export function addPicked(deckId: string, picked: PickedWord[], withSentence: boolean) {
  let added = 0;
  let skipped = 0;
  const sourceEx = (p: PickedWord): UserExample[] =>
    withSentence && p.sentence && p.sentence.length <= MAX_SOURCE_SENTENCE ? [{ fr: p.sentence, zh: "", ...(p.span ? { hl: p.span } : {}) }] : [];
  const link = (id: string, p: PickedWord) => {
    addToDeck(deckId, id, p.sense);
    if (p.deckNote) setDeckNote(deckId, id, p.deckNote);
    const ex = sourceEx(p);
    if (ex.length && !isCustomId(id)) {
      const old = store.get().progress.edits?.[id];
      if (!old?.ex?.some((x) => x.fr === ex[0].fr)) setWordEdit(id, { ...old, ex: [...ex, ...(old?.ex ?? [])] });
    } else if (ex.length) {
      const c = store.get().progress.custom?.[id];
      if (c && !c.ex?.some((x) => x.fr === ex[0].fr)) updateCustomWord(id, { ...c, ex: [...ex, ...(c.ex ?? [])] });
    }
  };
  const sameOwn = (p: PickedWord) => {
    const w = p.word.trim().toLowerCase();
    const g = posGender(p.pos ?? "");
    const own = store.get().progress.custom ?? {};
    return Object.keys(own).find((id) => {
      const c = own[id];
      const cg = posGender(c.pos);
      return c.w.trim().toLowerCase() === w && (!g || !cg || g === cg);
    });
  };
  for (const p of picked) {
    const existing = p.id ?? sameOwn(p);
    if (existing) {
      link(existing, p);
      added++;
      continue;
    }
    if (!p.zh.trim()) {
      skipped++;
      continue;
    }
    createCustomWord(
      {
        w: p.word,
        pos: p.pos ?? "",
        zh: p.zh,
        ipa: p.ipa,
        note: [p.tip, p.note].filter(Boolean).join("；") || undefined,
        col: p.col, fam: p.fam, syn: p.syn, ant: p.ant,
        ex: [...sourceEx(p), ...(p.dictEx ?? [])].slice(0, 3),
        auto: p.kind === "dict" ? true : undefined,
      },
      deckId,
    );
    added++;
  }
  return { added, skipped };
}

/** One-time conversion: keep ids and memory records; deleted initial decks never reappear. */
export function migrateCoreDeck(atlas: Pick<Atlas, "words">) {
  store.progress(p => {
    if (p.coreMigrated) return p;
    const hidden = new Set(p.hidden ?? []);
    return { ...p, coreMigrated: true, decks: [...(p.decks ?? []).filter(d => d.id !== CORE_DECK),
      { id: CORE_DECK, name: CORE_NAME, created: 0, words: atlas.words.filter(w => !hidden.has(w.id)).map(w => w.id) }] };
  });
}

/** One word of a batch: its id, the card as loaded (`shown`), and the explanation to put on it. */
export interface ExplanationBatchItem {
  id: string;
  shown: Entry;
  data: WordExplanation;
}

/**
 * Plan putting the explanations of many words on their cards at once (the deck page's batch AI 讲解), keeping only the
 * parts in `kinds`, on progress `p` (nothing is stored: the batch is written with its job, see commitBatchWithJob).
 * Each word follows the rules of 全部加到卡片 (applyExplanationToCard): what the card has is left out, a full part is
 * skipped, an own word deleted meanwhile gets nothing, and an own word whose spelling changed since it was explained
 * (`shown.w`) gets nothing either (the explanation was for the old spelling). The edits / own words are copied once,
 * not once per word. Returns the progress with the batch on it (null when nothing is new) and the plan for each word
 * (a deleted own word: null; a renamed one: "renamed").
 */
export function planExplanationBatch(
  p0: Progress,
  batch: readonly ExplanationBatchItem[],
  kinds: ReadonlySet<CardKind>,
): { next: Progress | null; plans: Map<string, AddPlan | null | "renamed"> } {
  const plans = new Map<string, AddPlan | null | "renamed">();
  let edits = p0.edits;
  let custom = p0.custom;
  let editsCopied = false;
  let customCopied = false;
  for (const item of batch) {
    const isCustom = isCustomId(item.id);
    const live = isCustom ? custom?.[item.id] : undefined;
    if (isCustom && !live) {
      plans.set(item.id, null);
      continue;
    }
    if (live && live.w !== item.shown.w) {
      plans.set(item.id, "renamed");
      continue;
    }
    const cur = { edits, custom };
    const own = ownParts(cur, item.id);
    const view = live ? customEntry(item.id, live) : shownNow(item.shown, edits?.[item.id]);
    const plan = planAddItems(own, view, extractExplanationItems(item.data, kinds), !isCustom);
    plans.set(item.id, plan);
    if (plan.added <= 0) continue;
    if (live) {
      if (!customCopied) {
        custom = { ...custom };
        customCopied = true;
      }
      custom![item.id] = normalizeCustomWord(live, ownCustomInput(live, plan.nextOwn));
    } else {
      const next = normalizeWordEdit(edits?.[item.id], ownEditPatch(edits?.[item.id], plan.nextOwn));
      if (!editsCopied) {
        edits = { ...edits };
        editsCopied = true;
      }
      if (next) edits![item.id] = next;
      else delete edits![item.id];
    }
  }
  if (!editsCopied && !customCopied) return { next: null, plans };
  const next: Progress = { ...p0, ...(customCopied ? { custom } : {}) };
  if (editsCopied) {
    if (edits && Object.keys(edits).length) next.edits = edits;
    else delete next.edits;
  }
  return { next, plans };
}

/** planExplanationBatch on the progress now, stored at once (one store update, none when nothing is new). */
export function applyExplanationBatchToCards(batch: readonly ExplanationBatchItem[], kinds: ReadonlySet<CardKind>): Map<string, AddPlan | null | "renamed"> {
  const { next, plans } = planExplanationBatch(store.get().progress, batch, kinds);
  if (next) store.progress(() => next);
  return plans;
}
