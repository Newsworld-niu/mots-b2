import { rememberToday } from "./daily";
/**
 * Merging the learner's own grammar / expression data from two copies of the progress (two devices through the
 * E2EE cloud backup, or two tabs through the storage event). Pure, commutative (merge(A, B) = merge(B, A)) and
 * idempotent (merge(A, A) = A): the newer `updatedAt` wins; on equal times the larger canonical JSON wins, so
 * both sides always settle on the same result. Tombstones (already merged by the caller) remove deleted items.
 *
 * Light: used by store/store.ts (entry bundle) and sync/merge.ts.
 */
import {
  CUSTOM_EXPR_ID,
  CUSTOM_GRAM_ID,
  MAX_CUSTOM_EXPR,
  MAX_CUSTOM_GRAMMAR,
  MAX_DECK_POINTS,
  MAX_GRAMMAR_DECKS,
  MAX_GRAMMAR_OVERLAYS,
  OVERLAY_CAP,
  OVERLAY_KINDS,
  overlayHasItems,
  sortDecks,
  sortOverlayItems,
  type CustomExpression,
  type CustomGrammarPoint,
  type GrammarDeck,
  type GrammarPointOverlay,
  type OverlayKind,
} from "../lib/study-items-schema";
import {
  BUILTIN_COMM_TOPIC_IDS,
  COMM_DECK_ID,
  CUSTOM_COMM_PHRASE_ID,
  CUSTOM_COMM_SCENARIO_ID,
  MAX_COMM_CARD_LINKS,
  MAX_COMM_OVERLAYS,
  MAX_COMM_OVERLAY_PHRASES,
  MAX_COMM_TOPIC_PHRASES,
  MAX_CUSTOM_COMM_SCENARIOS,
  MAX_CUSTOM_COMM_TOPICS,
  builtinCommPhraseTopic,
  customCommTopicLatest,
  formatCommCardLink,
  isBuiltinCommScenarioId,
  parseCommCardLink,
  sortCommPhrases,
  type CommTopicOverlay,
  type CustomCommPhrase,
  type CustomCommScenario,
  type CustomCommTopic,
} from "../lib/communication-schema";
import type { CardState } from "./srs";
import type { ActiveSession, Progress, Step } from "./types";

type Tombs = Record<string, number> | undefined;

const COMM_DECK_TOMBSTONE = `deck:${COMM_DECK_ID}`;
/** The deletion of a word card the learner made ("custom:u-…"). */
const CUSTOM_WORD_TOMBSTONE = /^custom:u-[a-z0-9]{4,24}$/;

export const CUSTOM_TOMBSTONE_RE = /^(?:gramCustom|gramOverlay|gramOverlayItem|gramDeck|exprCustom|commScenario|commTopic|commOverlay|commPhrase):/;

/** JSON with object keys sorted: the same value always gives the same text. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v) ?? "null";
}

/** Deterministic, commutative FSRS card reconciliation (newer review wins, then higher reps/due, then canonical JSON). */
export function mergeCardStateDet(a: CardState, b: CardState): CardState {
  const ta = Math.max(a.last ?? 0, a.seen ?? 0);
  const tb = Math.max(b.last ?? 0, b.seen ?? 0);
  if (ta !== tb) return ta > tb ? a : b;
  if (a.reps !== b.reps) return a.reps > b.reps ? a : b;
  if (a.due !== b.due) return a.due > b.due ? a : b;
  return canonicalJson(a) >= canonicalJson(b) ? a : b;
}

/** The newer of two versions; equal times → the larger canonical JSON (deterministic either way round). */
export function pickNewer<T extends { updatedAt: number }>(a: T, b: T): T {
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt ? a : b;
  return canonicalJson(a) >= canonicalJson(b) ? a : b;
}

const tomb = (t: Tombs, key: string): number | undefined => t?.[key];
const cmpId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function mergeRecordById<T extends { id: string; updatedAt: number }>(
  a: Record<string, T> | undefined,
  b: Record<string, T> | undefined,
  tombKey: (id: string) => string,
  tombstones: Tombs,
  max: number,
): Record<string, T> | undefined {
  if (!a && !b) return undefined;
  const out: T[] = [];
  for (const id of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
    const x = a?.[id];
    const y = b?.[id];
    const win = x && y ? pickNewer(x, y) : (x ?? y)!;
    // deleted at or after its last edit: stays deleted (an edit made after the deletion brings it back)
    const td = tomb(tombstones, tombKey(id));
    if (td !== undefined && td >= win.updatedAt) continue;
    out.push(win);
  }
  if (!out.length) return undefined;
  out.sort((p, q) => q.updatedAt - p.updatedAt || cmpId(p.id, q.id));
  return Object.fromEntries(out.slice(0, max).map((x) => [x.id, x]));
}

export const mergeCustomGrammar = (
  a: Record<string, CustomGrammarPoint> | undefined,
  b: Record<string, CustomGrammarPoint> | undefined,
  tombstones: Tombs,
) => mergeRecordById(a, b, (id) => `gramCustom:${id}`, tombstones, MAX_CUSTOM_GRAMMAR);

export const mergeCustomExpr = (
  a: Record<string, CustomExpression> | undefined,
  b: Record<string, CustomExpression> | undefined,
  tombstones: Tombs,
) => mergeRecordById(a, b, (id) => `exprCustom:${id}`, tombstones, MAX_CUSTOM_EXPR);

/** What makes two overlay items the same addition (the same note written twice, on one device or two). */
export function overlayContentKey(kind: OverlayKind, it: Record<string, unknown>): string {
  const n = (v: unknown) => (typeof v === "string" ? v.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase() : "");
  if (kind === "notes") return n(it.text);
  if (kind === "examples") return n(it.fr);
  if (kind === "pitfalls") return `${n(it.wrong)}→${n(it.right)}`;
  return canonicalJson((it as { drill?: unknown }).drill);
}

/** Overlay list items by id, then one per content (the oldest / smallest id is kept), filtered by tombstones. */
function mergeOverlayList<T extends { id: string; created: number; updatedAt: number }>(
  kind: OverlayKind,
  pointId: string,
  a: readonly T[] | undefined,
  b: readonly T[] | undefined,
  tombstones: Tombs,
): T[] {
  const parent = tomb(tombstones, `gramOverlay:${pointId}`);
  const byId = new Map<string, T>();
  for (const it of [...(a ?? []), ...(b ?? [])]) {
    const prev = byId.get(it.id);
    byId.set(it.id, prev ? pickNewer(prev, it) : it);
  }
  const alive = [...byId.values()].filter((it) => {
    const itTomb = tomb(tombstones, `gramOverlayItem:${pointId}:${it.id}`);
    return (parent === undefined || it.updatedAt > parent) && (itTomb === undefined || it.updatedAt > itTomb);
  });
  const seen = new Set<string>();
  const out: T[] = [];
  for (const it of sortOverlayItems(alive)) {
    const key = overlayContentKey(kind, it as unknown as Record<string, unknown>);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  return out.slice(0, OVERLAY_CAP[kind]);
}

export function mergeGrammarOverlays(
  a: Record<string, GrammarPointOverlay> | undefined,
  b: Record<string, GrammarPointOverlay> | undefined,
  tombstones: Tombs,
): Record<string, GrammarPointOverlay> | undefined {
  if (!a && !b) return undefined;
  const out: [string, GrammarPointOverlay][] = [];
  for (const pid of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
    const x = a?.[pid];
    const y = b?.[pid];
    const merged: GrammarPointOverlay = { updatedAt: 0 };
    for (const kind of OVERLAY_KINDS) {
      const items = mergeOverlayList(kind, pid, x?.[kind] as never, y?.[kind] as never, tombstones);
      if (items.length) (merged as unknown as Record<string, unknown>)[kind] = items;
    }
    if (!overlayHasItems(merged)) continue;
    const latest = Math.max(0, ...OVERLAY_KINDS.flatMap((k) => (merged[k] ?? []).map((it) => it.updatedAt)));
    merged.updatedAt = Math.max(x?.updatedAt ?? 0, y?.updatedAt ?? 0, latest);
    out.push([pid, merged]);
  }
  if (!out.length) return undefined;
  out.sort((p, q) => q[1].updatedAt - p[1].updatedAt || cmpId(p[0], q[0]));
  return Object.fromEntries(out.slice(0, MAX_GRAMMAR_OVERLAYS));
}

const maxMap = (a?: Record<string, number>, b?: Record<string, number>) => {
  if (!a && !b) return undefined;
  const out: Record<string, number> = { ...(a ?? {}) };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = Math.max(out[k] ?? 0, v);
  return Object.keys(out).length ? out : undefined;
};

/** Two copies of one grammar set: membership by added / removed times, notes by their own times. */
function mergeDeckPair(x: GrammarDeck, y: GrammarDeck): GrammarDeck {
  const win = pickNewer(x, y);
  const other = win === x ? y : x;
  const addedAt = maxMap(x.addedAt, y.addedAt);
  const removedAt = maxMap(x.removedAt, y.removedAt);
  const inX = new Set(x.points);
  const inY = new Set(y.points);
  const alive = (pid: string) => {
    if (!inX.has(pid) && !inY.has(pid)) return false;
    const rem = removedAt?.[pid] ?? 0;
    const add = addedAt?.[pid] ?? 0;
    // a copy that still lists a point removed later on the other side loses; a re-add after the removal wins
    return !(rem > 0 && rem >= add);
  };
  const points: string[] = [];
  const seen = new Set<string>();
  for (const pid of [...win.points, ...other.points]) {
    if (seen.has(pid) || !alive(pid)) continue;
    seen.add(pid);
    points.push(pid);
    if (points.length >= MAX_DECK_POINTS) break;
  }
  const notesAt = maxMap(x.notesAt, y.notesAt);
  const note: Record<string, string> = {};
  for (const pid of points) {
    const vx = x.note?.[pid];
    const vy = y.note?.[pid];
    const tx = x.notesAt?.[pid] ?? 0;
    const ty = y.notesAt?.[pid] ?? 0;
    let v: string | undefined;
    if (tx !== ty) v = tx > ty ? vx : vy;
    else if (vx !== undefined && vy !== undefined) v = vx >= vy ? vx : vy;
    else v = vx ?? vy;
    if (v) note[pid] = v;
  }
  const deck: GrammarDeck = {
    id: win.id,
    name: win.name,
    order: win.order,
    created: Math.min(x.created || y.created, y.created || x.created),
    updatedAt: Math.max(x.updatedAt, y.updatedAt),
    points,
  };
  if (addedAt) deck.addedAt = addedAt;
  if (removedAt) deck.removedAt = removedAt;
  if (Object.keys(note).length) deck.note = note;
  if (notesAt) deck.notesAt = notesAt;
  return deck;
}

export function mergeGrammarDecks(a: readonly GrammarDeck[] | undefined, b: readonly GrammarDeck[] | undefined, tombstones: Tombs): GrammarDeck[] | undefined {
  if (!a && !b) return undefined;
  const ma = new Map((a ?? []).map((d) => [d.id, d]));
  const mb = new Map((b ?? []).map((d) => [d.id, d]));
  const out: GrammarDeck[] = [];
  for (const id of new Set([...ma.keys(), ...mb.keys()])) {
    const x = ma.get(id);
    const y = mb.get(id);
    const d = x && y ? mergeDeckPair(x, y) : (x ?? y)!;
    const td = tomb(tombstones, `gramDeck:${id}`);
    if (td !== undefined && td >= d.updatedAt) continue;
    out.push(d);
  }
  if (!out.length) return undefined;
  return sortDecks(out).slice(0, MAX_GRAMMAR_DECKS);
}


/* ---------- 交际: scenarios, topics, phrases, notes on built-in topics, card links ---------- */

export const normComm = (v: string | undefined) => (v ?? "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
/** What makes two phrases the same addition: the same French, meaning, register and reply. */
export const commPhraseContentKey = (p: Pick<CustomCommPhrase, "fr" | "zh" | "register" | "reply">) =>
  `${normComm(p.fr)}|${normComm(p.zh)}|${p.register ?? ""}|${normComm(p.reply)}`;

/**
 * The phrases of one topic from two copies: by id (newer wins), without the deleted ones (the whole topic / overlay
 * cleared at `parentTombAt`, or the phrase's own `commPhrase:<topic>:<id>` tombstone), one per content (the oldest
 * kept), at most `cap` (the most recently edited kept), in display order. Shared by custom topics and overlays.
 */
export function mergeCommPhraseList(
  topicId: string,
  parentTombAt: number | undefined,
  a: readonly CustomCommPhrase[] | undefined,
  b: readonly CustomCommPhrase[] | undefined,
  tombstones: Tombs,
  cap: number,
): CustomCommPhrase[] {
  const byId = new Map<string, CustomCommPhrase>();
  for (const it of [...(a ?? []), ...(b ?? [])]) {
    const prev = byId.get(it.id);
    byId.set(it.id, prev ? pickNewer(prev, it) : it);
  }
  const alive = [...byId.values()].filter((it) => {
    if (parentTombAt !== undefined && it.updatedAt <= parentTombAt) return false;
    const td = tomb(tombstones, `commPhrase:${topicId}:${it.id}`);
    return !(td !== undefined && td >= it.updatedAt);
  });
  const seen = new Set<string>();
  let out: CustomCommPhrase[] = [];
  for (const it of sortCommPhrases(alive)) {
    const key = commPhraseContentKey(it);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(it);
  }
  if (out.length > cap) out = out.sort((p, q) => q.updatedAt - p.updatedAt || cmpId(p.id, q.id)).slice(0, cap);
  return sortCommPhrases(out);
}

/**
 * A note set or cleared on two copies: the later time wins (a cleared note stays cleared, and its time is kept so
 * that an older copy never brings the note back); a note not later than `parentTombAt` counts as cleared. On equal
 * times a written note beats a cleared one, then the larger text wins.
 */
export function mergeVersionedNote(
  aNote: string | undefined,
  aAt: number | undefined,
  bNote: string | undefined,
  bAt: number | undefined,
  parentTombAt?: number,
): { note?: string; noteUpdatedAt?: number } {
  const ta = aAt ?? 0;
  const tb = bAt ?? 0;
  const na = parentTombAt !== undefined && ta <= parentTombAt ? undefined : aNote || undefined;
  const nb = parentTombAt !== undefined && tb <= parentTombAt ? undefined : bNote || undefined;
  let note: string | undefined;
  if (ta !== tb) note = ta > tb ? na : nb;
  else if (na !== undefined && nb !== undefined) note = na >= nb ? na : nb;
  else note = na ?? nb;
  const at = Math.max(ta, tb);
  const out: { note?: string; noteUpdatedAt?: number } = {};
  if (note) out.note = note;
  // the time of a clear matters only while no tombstone covers it
  if (at > 0 && (note || parentTombAt === undefined || at > parentTombAt)) out.noteUpdatedAt = at;
  return out;
}

const pickBy = <T,>(x: T, xAt: number, y: T, yAt: number): T => {
  if (xAt !== yAt) return xAt > yAt ? x : y;
  return canonicalJson(x) >= canonicalJson(y) ? x : y;
};

/** Two copies of one custom topic, part by part; null when a tombstone removed it. */
export function mergeCustomCommTopicPair(x: CustomCommTopic, y: CustomCommTopic, tombstones: Tombs): CustomCommTopic | null {
  const id = x.id;
  const td = tomb(tombstones, `commTopic:${id}`);
  if (td !== undefined && td >= Math.max(x.updatedAt, y.updatedAt)) return null;
  const scenario = pickBy(
    { scenarioId: x.scenarioId, scenarioUpdatedAt: x.scenarioUpdatedAt },
    x.scenarioUpdatedAt,
    { scenarioId: y.scenarioId, scenarioUpdatedAt: y.scenarioUpdatedAt },
    y.scenarioUpdatedAt,
  );
  const metaOf = (t: CustomCommTopic) => ({ level: t.level, title: t.title, fr: t.fr, summary: t.summary, tips: t.tips, dialogue: t.dialogue, metaUpdatedAt: t.metaUpdatedAt });
  const meta = pickBy(metaOf(x), x.metaUpdatedAt, metaOf(y), y.metaUpdatedAt);
  const note = mergeVersionedNote(x.note, x.noteUpdatedAt, y.note, y.noteUpdatedAt, td);
  const phrases = mergeCommPhraseList(id, td, x.phrases, y.phrases, tombstones, MAX_COMM_TOPIC_PHRASES);
  const out: CustomCommTopic = {
    id,
    scenarioId: scenario.scenarioId,
    scenarioUpdatedAt: scenario.scenarioUpdatedAt,
    level: meta.level,
    title: meta.title,
    fr: meta.fr,
    summary: meta.summary,
    tips: meta.tips,
    dialogue: meta.dialogue,
    metaUpdatedAt: meta.metaUpdatedAt,
    phrases,
    created: Math.min(x.created, y.created),
    updatedAt: 0,
  };
  if (note.note) out.note = note.note;
  if (note.noteUpdatedAt) out.noteUpdatedAt = note.noteUpdatedAt;
  out.updatedAt = Math.max(x.updatedAt, y.updatedAt, customCommTopicLatest(out));
  return out;
}

export const mergeCustomCommScenarios = (
  a: Record<string, CustomCommScenario> | undefined,
  b: Record<string, CustomCommScenario> | undefined,
  tombstones: Tombs,
) => mergeRecordById(a, b, (id) => `commScenario:${id}`, tombstones, MAX_CUSTOM_COMM_SCENARIOS);

export function mergeCustomCommTopics(
  a: Record<string, CustomCommTopic> | undefined,
  b: Record<string, CustomCommTopic> | undefined,
  tombstones: Tombs,
): Record<string, CustomCommTopic> | undefined {
  if (!a && !b) return undefined;
  const out: CustomCommTopic[] = [];
  for (const id of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
    const x = a?.[id];
    const y = b?.[id];
    const t = mergeCustomCommTopicPair((x ?? y)!, (y ?? x)!, tombstones);
    if (t) out.push(t);
  }
  if (!out.length) return undefined;
  out.sort((p, q) => q.updatedAt - p.updatedAt || cmpId(p.id, q.id));
  return Object.fromEntries(out.slice(0, MAX_CUSTOM_COMM_TOPICS).map((t) => [t.id, t]));
}

export function mergeCommOverlays(
  a: Record<string, CommTopicOverlay> | undefined,
  b: Record<string, CommTopicOverlay> | undefined,
  tombstones: Tombs,
): Record<string, CommTopicOverlay> | undefined {
  if (!a && !b) return undefined;
  const out: [string, CommTopicOverlay][] = [];
  for (const tid of new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})])) {
    if (!BUILTIN_COMM_TOPIC_IDS.has(tid)) continue;
    const x = a?.[tid];
    const y = b?.[tid];
    const td = tomb(tombstones, `commOverlay:${tid}`);
    const phrases = mergeCommPhraseList(tid, td, x?.phrases, y?.phrases, tombstones, MAX_COMM_OVERLAY_PHRASES);
    const note = mergeVersionedNote(x?.note, x?.noteUpdatedAt, y?.note, y?.noteUpdatedAt, td);
    if (!phrases.length && !note.note && !note.noteUpdatedAt) continue;
    const merged: CommTopicOverlay = { updatedAt: 0 };
    if (phrases.length) merged.phrases = phrases;
    if (note.note) merged.note = note.note;
    if (note.noteUpdatedAt) merged.noteUpdatedAt = note.noteUpdatedAt;
    const latest = Math.max(note.noteUpdatedAt ?? 0, ...phrases.map((p) => p.updatedAt));
    const sides = [x?.updatedAt ?? 0, y?.updatedAt ?? 0].filter((t) => td === undefined || t > td);
    merged.updatedAt = Math.max(latest, ...sides);
    out.push([tid, merged]);
  }
  if (!out.length) return undefined;
  out.sort((p, q) => q[1].updatedAt - p[1].updatedAt || cmpId(p[0], q[0]));
  return Object.fromEntries(out.slice(0, MAX_COMM_OVERLAYS));
}

/** A learner-made word card id ("u-…"); other ids are atlas words, always there. */
export const CUSTOM_WORD_CARD_ID = /^u-[a-z0-9]{4,24}$/;

/**
 * The French revision each phrase key stands for now (built-in phrases: ""; a learner phrase: its `frRev`, "" when
 * unset), or undefined when the phrase is not there. A link only counts while it was made for that revision.
 */
export function commPhraseRevs(p: Pick<Progress, "customCommTopics" | "commOverlays">): (phraseId: string) => string | undefined {
  const own = new Map<string, string>();
  for (const t of Object.values(p.customCommTopics ?? {})) for (const ph of t.phrases) own.set(ph.id, ph.frRev ?? "");
  for (const o of Object.values(p.commOverlays ?? {})) for (const ph of o.phrases ?? []) own.set(ph.id, ph.frRev ?? "");
  return (k) => (CUSTOM_COMM_PHRASE_ID.test(k) ? own.get(k) : builtinCommPhraseTopic(k) !== null ? "" : undefined);
}

/**
 * Phrase → word card links of two copies. With `expectedRev`, a link made for another revision of the phrase's French
 * (or for a phrase that is gone) is dropped first. The same phrase linked to two different cards then keeps the card
 * that is still there (`alive`: a custom card neither copy holds any more, or one deleted by a tombstone, loses), then
 * the larger link: a total order, so the result is the same in any order and grouping. Not cut to
 * MAX_COMM_CARD_LINKS: cleanupCommOrphans drops the stale links first, then applies the cap.
 */
export function mergeCommCardLinks(
  a: Record<string, string> | undefined,
  b: Record<string, string> | undefined,
  alive: (wordId: string) => boolean = () => true,
  expectedRev?: (phraseId: string) => string | undefined,
): Record<string, string> | undefined {
  if (!a && !b) return undefined;
  const out = new Map<string, { v: string; w: string; alive: boolean }>();
  for (const [k, raw] of [...Object.entries(a ?? {}), ...Object.entries(b ?? {})]) {
    const link = parseCommCardLink(raw);
    if (!link) continue;
    if (expectedRev && expectedRev(k) !== link.frRev) continue;
    const v = formatCommCardLink(link.wordId, link.frRev);
    const cur = out.get(k);
    if (cur?.v === v) continue;
    const next = { v, w: link.wordId, alive: alive(link.wordId) };
    if (!cur || (next.alive !== cur.alive ? next.alive : v > cur.v)) out.set(k, next);
  }
  const keys = [...out.keys()].sort();
  if (!keys.length) return undefined;
  return Object.fromEntries(keys.map((k) => [k, out.get(k)!.v]));
}

/**
 * Communication records that no longer hold together: a custom topic whose custom scenario is gone (deleted on this
 * or another device and not moved elsewhere meanwhile) is removed with its phrases, and a phrase → card link goes
 * when its phrase or its custom word card is gone. Light; also run when a progress is loaded or imported.
 */
export function cleanupCommOrphans<P extends Progress>(p: P): P {
  let next: P = p;
  const topics = p.customCommTopics;
  if (topics) {
    const keep = Object.values(topics).filter(
      (t) => isBuiltinCommScenarioId(t.scenarioId) || (CUSTOM_COMM_SCENARIO_ID.test(t.scenarioId) && !!p.customCommScenarios?.[t.scenarioId]),
    );
    if (keep.length !== Object.keys(topics).length) {
      next = { ...next };
      if (keep.length) next.customCommTopics = Object.fromEntries(keep.map((t) => [t.id, t]));
      else delete next.customCommTopics;
    }
  }
  const links = next.commCardLinks;
  if (links) {
    // a link holds while its phrase is there with the French revision the card was made for, and its card is there
    const revOf = commPhraseRevs(next);
    const alive = ([k, raw]: [string, string]) => {
      const link = parseCommCardLink(raw);
      if (!link || revOf(k) !== link.frRev) return false;
      return !CUSTOM_WORD_CARD_ID.test(link.wordId) || !!next.custom?.[link.wordId];
    };
    const entries = Object.entries(links);
    // the stale links go first, then the cap (in key order), so a dead link never pushes a live one out
    if (!entries.every(alive) || entries.length > MAX_COMM_CARD_LINKS) {
      next = next === p ? { ...next } : next;
      const kept = entries
        .filter(alive)
        .sort((x, y) => cmpId(x[0], y[0]))
        .slice(0, MAX_COMM_CARD_LINKS);
      if (kept.length) next.commCardLinks = Object.fromEntries(kept);
      else delete next.commCardLinks;
    }
  }
  return next;
}

export type CustomFields = Pick<
  Progress,
  "customGrammar" | "grammarOverlays" | "grammarDecks" | "customExpr" | "customCommScenarios" | "customCommTopics" | "commOverlays" | "commCardLinks"
>;

/** The learner's own study-item fields of a progress, in a fixed order (merging and cross-tab comparison share it). */
export const customFieldValues = (p: CustomFields): unknown[] => [
  p.customGrammar,
  p.grammarOverlays,
  p.grammarDecks,
  p.customExpr,
  p.customCommScenarios,
  p.customCommTopics,
  p.commOverlays,
  p.commCardLinks,
];

/** What mergeCustomFields reads from each copy: its own fields, and its word cards (to tell live card links). */
export type CustomFieldsSource = CustomFields & Partial<Pick<Progress, "custom">>;

/**
 * Whether a word card a link points to is still there after merging two copies: atlas words always are; a custom card
 * ("u-…") only when one copy holds it and no tombstone deleted it after it was made.
 */
export function commLinkTargetAlive(a: CustomFieldsSource, b: CustomFieldsSource, tombstones: Tombs): (wordId: string) => boolean {
  return (w) => {
    if (!CUSTOM_WORD_CARD_ID.test(w)) return true;
    const word = a.custom?.[w] ?? b.custom?.[w];
    if (!word) return false;
    const td = tomb(tombstones, `custom:${w}`);
    return !(td !== undefined && td > word.created);
  };
}

/** The learner's own grammar / expression / communication data, merged. */
export function mergeCustomFields(a: CustomFieldsSource, b: CustomFieldsSource, tombstones: Tombs): CustomFields {
  const out: CustomFields = {};
  const customGrammar = mergeCustomGrammar(a.customGrammar, b.customGrammar, tombstones);
  if (customGrammar) out.customGrammar = customGrammar;
  const grammarOverlays = mergeGrammarOverlays(a.grammarOverlays, b.grammarOverlays, tombstones);
  if (grammarOverlays) out.grammarOverlays = grammarOverlays;
  const grammarDecks = mergeGrammarDecks(a.grammarDecks, b.grammarDecks, tombstones);
  if (grammarDecks) out.grammarDecks = grammarDecks;
  const customExpr = mergeCustomExpr(a.customExpr, b.customExpr, tombstones);
  if (customExpr) out.customExpr = customExpr;
  const customCommScenarios = mergeCustomCommScenarios(a.customCommScenarios, b.customCommScenarios, tombstones);
  if (customCommScenarios) out.customCommScenarios = customCommScenarios;
  const customCommTopics = mergeCustomCommTopics(a.customCommTopics, b.customCommTopics, tombstones);
  if (customCommTopics) out.customCommTopics = customCommTopics;
  const commOverlays = mergeCommOverlays(a.commOverlays, b.commOverlays, tombstones);
  if (commOverlays) out.commOverlays = commOverlays;
  const commCardLinks = mergeCommCardLinks(a.commCardLinks, b.commCardLinks, commLinkTargetAlive(a, b, tombstones), commPhraseRevs(out));
  if (commCardLinks) out.commCardLinks = commCardLinks;
  return out;
}

/** Tombstones of both copies (later deletion time wins). */
export function maxTombstones(a: Tombs, b: Tombs): Record<string, number> | undefined {
  return maxMap(a, b);
}

/**
 * Cross-tab tombstones: keep `incoming`'s non-custom tombstones authoritative (so a re-added bookmark in another tab
 * is never killed by this tab's stale tombstone), while taking the max over custom study-item tombstones, over the
 * deletion of the fixed deck "交际表达" (made again with `created` after it, so the tombstone only ever hides the deleted
 * generation of that deck) and over deleted own word cards ("custom:u-…": ids are never reused, and a card made again
 * under one would carry a `created` after the tombstone), so an older copy written by another tab never revives them.
 */
export function mergeTabTombstones(prev: Tombs, incoming: Tombs): Record<string, number> | undefined {
  if (!prev && !incoming) return undefined;
  const out: Record<string, number> = { ...(incoming ?? {}) };
  for (const [k, v] of Object.entries(prev ?? {})) {
    if (CUSTOM_TOMBSTONE_RE.test(k) || k === COMM_DECK_TOMBSTONE || CUSTOM_WORD_TOMBSTONE.test(k)) out[k] = Math.max(out[k] ?? 0, v);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Put the merged fields on a progress (removing the ones that merged to nothing). */
export function withCustomFields<P extends Progress>(p: P, fields: CustomFields): P {
  const {
    customGrammar: _g,
    grammarOverlays: _o,
    grammarDecks: _d,
    customExpr: _e,
    customCommScenarios: _cs,
    customCommTopics: _ct,
    commOverlays: _co,
    commCardLinks: _cl,
    ...rest
  } = p;
  void [_g, _o, _d, _e, _cs, _ct, _co, _cl];
  return { ...rest, ...fields } as P;
}

/**
 * After a merge: records of custom points or expressions that no longer exist go. A deleted "ug-…" point loses its
 * card, tag stats, skipped drills and set memberships, and mistakes filed under it fall back to "no point" (they
 * stay in 错句本 and keep their own review); a deleted "<group>-u-…" expression loses its card. Communication topics
 * of a deleted custom scenario and stale phrase → card links go too (cleanupCommOrphans).
 */
export function cleanupCustomOrphans<P extends Progress>(p: P): P {
  const alive = (id: string) => !CUSTOM_GRAM_ID.test(id) || !!p.customGrammar?.[id];
  const pointOf = (k: string, sep: string) => k.slice(0, k.indexOf(sep) < 0 ? k.length : k.indexOf(sep));
  let changed = false;
  const next: P = { ...p };
  const filterRecord = <T>(rec: Record<string, T> | undefined, keep: (k: string) => boolean): Record<string, T> | undefined => {
    if (!rec) return rec;
    const keys = Object.keys(rec);
    if (keys.every(keep)) return rec;
    changed = true;
    const out = Object.fromEntries(keys.filter(keep).map((k) => [k, rec[k]]));
    return Object.keys(out).length ? out : undefined;
  };
  const gram = filterRecord<CardState>(p.gram, alive);
  if (gram !== p.gram) {
    if (gram) next.gram = gram;
    else delete next.gram;
  }
  const gramTags = filterRecord(p.gramTags, (k) => alive(pointOf(k, "|")));
  if (gramTags !== p.gramTags) {
    if (gramTags) next.gramTags = gramTags;
    else delete next.gramTags;
  }
  if (p.gramSkip?.some((k) => !alive(pointOf(k, ":")))) {
    changed = true;
    const skip = p.gramSkip.filter((k) => alive(pointOf(k, ":")));
    if (skip.length) next.gramSkip = skip;
    else delete next.gramSkip;
  }
  if (p.grammarDecks?.some((d) => d.points.some((id) => !alive(id)) || Object.keys(d.note ?? {}).some((id) => !alive(id)))) {
    changed = true;
    next.grammarDecks = p.grammarDecks.map((d) => {
      if (!d.points.some((id) => !alive(id)) && !Object.keys(d.note ?? {}).some((id) => !alive(id))) return d;
      const deck: GrammarDeck = { ...d, points: d.points.filter(alive) };
      if (d.note) {
        const note = Object.fromEntries(Object.entries(d.note).filter(([id]) => alive(id)));
        if (Object.keys(note).length) deck.note = note;
        else delete deck.note;
      }
      return deck;
    });
  }
  if (p.essayNotes?.some((n) => n.point && !alive(n.point))) {
    changed = true;
    next.essayNotes = p.essayNotes.map((n) => (n.point && !alive(n.point) ? { ...n, point: "" } : n));
  }
  const expr = filterRecord<CardState>(p.expr, (id) => !CUSTOM_EXPR_ID.test(id) || !!p.customExpr?.[id]);
  if (expr !== p.expr) {
    if (expr) next.expr = expr;
    else delete next.expr;
  }
  const base = changed ? next : p;
  return cleanupCommOrphans(base);
}

/** Remove unavailable work without changing the category of an actual score.
 * A word removed only from the plan can still serve as a distractor. */
export function dropWordsFromSession(
  session: ActiveSession | null, gone: (id: string) => boolean, deleted = gone,
): ActiveSession | null {
  if (!session) return session;
  const hit = (st: Step) => gone(st.id) || (st.kind === "pairing" && st.ids.some(gone));
  const ungraded = (id: string) => gone(id) && !(id in session.graded);
  const brokenChoice = (st: Step) => "options" in st && st.options?.some(deleted);
  if (!session.steps.some(st => hit(st) || brokenChoice(st)) && !session.newIds.some(ungraded) &&
      !session.reviewIds.some(ungraded) && !session.unknown?.some(gone)) return session;
  const before = session.steps.slice(0, session.index).filter(hit).length;
  const current = session.steps[session.index];
  const out: ActiveSession = {
    ...session,
    steps: session.steps.filter(st => !hit(st)).map(st =>
      "options" in st && st.options?.some(deleted) ? { ...st, options: st.options.filter(id => !deleted(id)) } : st),
    index: Math.max(0, session.index - before),
    ...(session.unknown ? { unknown: session.unknown.filter(id => !gone(id)) } : {}),
    newIds: session.newIds.filter(id => !ungraded(id)),
    reviewIds: session.reviewIds.filter(id => !ungraded(id)),
  };
  if (out.pending && current && hit(current)) delete out.pending;
  return out.steps.length ? out : null;
}

/**
 * Own word cards ("u-…") a `custom:` tombstone deleted after they were made (or that no copy holds any more) go
 * everywhere, as deleteCustomWord removes them: the word, its review record, its place / note / sense in every deck,
 * bookmarks, mistakes, dictionary favourites, the open session, and then the phrase → card links to it. Only ids a
 * tombstone covers are touched. Returns `p` itself when nothing changes.
 */
export function purgeTombstonedCustomWords<P extends Progress>(p: P): P {
  const dead = new Set<string>();
  for (const [k, td] of Object.entries(p.tombstones ?? {})) {
    if (!CUSTOM_WORD_TOMBSTONE.test(k) || typeof td !== "number") continue;
    const id = k.slice("custom:".length);
    const word = p.custom?.[id];
    if (word ? td > word.created : td > 0) dead.add(id);
  }
  if (!dead.size) return p;
  const gone = (id: string) => dead.has(id);
  if (Object.keys(p.cards).some(gone)) p = rememberToday(p);
  const next: P = { ...p };
  let changed = false;
  if (p.custom && Object.keys(p.custom).some(gone)) {
    changed = true;
    const custom = Object.fromEntries(Object.entries(p.custom).filter(([id]) => !gone(id)));
    if (Object.keys(custom).length) next.custom = custom;
    else delete next.custom;
  }
  if (Object.keys(p.cards).some(gone)) {
    changed = true;
    next.cards = Object.fromEntries(Object.entries(p.cards).filter(([id]) => !gone(id)));
  }
  const dropKeys = <T,>(rec: Record<string, T> | undefined) => {
    if (!rec || !Object.keys(rec).some(gone)) return rec;
    const kept = Object.fromEntries(Object.entries(rec).filter(([id]) => !gone(id)));
    return Object.keys(kept).length ? kept : undefined;
  };
  if (p.decks?.some((d) => d.words.some(gone) || Object.keys(d.note ?? {}).some(gone) || Object.keys(d.sense ?? {}).some(gone))) {
    changed = true;
    next.decks = p.decks.map((d) => {
      if (!d.words.some(gone) && !Object.keys(d.note ?? {}).some(gone) && !Object.keys(d.sense ?? {}).some(gone)) return d;
      const deck = { ...d, words: d.words.filter((w) => !gone(w)) };
      const note = dropKeys(d.note);
      const sense = dropKeys(d.sense);
      if (note) deck.note = note;
      else delete deck.note;
      if (sense) deck.sense = sense;
      else delete deck.sense;
      return deck;
    });
  }
  if (p.bookmarks.some(gone)) {
    changed = true;
    next.bookmarks = p.bookmarks.filter((x) => !gone(x));
  }
  if (p.mistakes.some(gone)) {
    changed = true;
    next.mistakes = p.mistakes.filter((x) => !gone(x));
  }
  if (p.dictFavs?.some(gone)) {
    changed = true;
    const favs = p.dictFavs.filter((x) => !gone(x));
    if (favs.length) next.dictFavs = favs;
    else delete next.dictFavs;
  }
  const session = dropWordsFromSession(p.session, gone);
  if (session !== p.session) {
    changed = true;
    next.session = session;
  }
  return cleanupCommOrphans(changed ? next : p);
}
