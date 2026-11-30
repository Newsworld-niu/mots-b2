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
import type { CardState } from "./srs";
import type { Progress } from "./types";

type Tombs = Record<string, number> | undefined;

export const CUSTOM_TOMBSTONE_RE = /^(?:gramCustom|gramOverlay|gramOverlayItem|gramDeck|exprCustom):/;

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

export type CustomFields = Pick<Progress, "customGrammar" | "grammarOverlays" | "grammarDecks" | "customExpr">;

/** The four fields of the learner's own grammar / expression data, merged. */
export function mergeCustomFields(a: CustomFields, b: CustomFields, tombstones: Tombs): CustomFields {
  const out: CustomFields = {};
  const customGrammar = mergeCustomGrammar(a.customGrammar, b.customGrammar, tombstones);
  if (customGrammar) out.customGrammar = customGrammar;
  const grammarOverlays = mergeGrammarOverlays(a.grammarOverlays, b.grammarOverlays, tombstones);
  if (grammarOverlays) out.grammarOverlays = grammarOverlays;
  const grammarDecks = mergeGrammarDecks(a.grammarDecks, b.grammarDecks, tombstones);
  if (grammarDecks) out.grammarDecks = grammarDecks;
  const customExpr = mergeCustomExpr(a.customExpr, b.customExpr, tombstones);
  if (customExpr) out.customExpr = customExpr;
  return out;
}

/** Tombstones of both copies (later deletion time wins). */
export function maxTombstones(a: Tombs, b: Tombs): Record<string, number> | undefined {
  return maxMap(a, b);
}

/**
 * Cross-tab tombstones: keep `incoming`'s non-custom tombstones authoritative (so a re-added bookmark in another tab
 * is never killed by this tab's stale tombstone), while taking the max over custom study-item tombstones.
 */
export function mergeTabTombstones(prev: Tombs, incoming: Tombs): Record<string, number> | undefined {
  if (!prev && !incoming) return undefined;
  const out: Record<string, number> = { ...(incoming ?? {}) };
  for (const [k, v] of Object.entries(prev ?? {})) {
    if (CUSTOM_TOMBSTONE_RE.test(k)) out[k] = Math.max(out[k] ?? 0, v);
  }
  return Object.keys(out).length ? out : undefined;
}

/** Put the merged fields on a progress (removing the ones that merged to nothing). */
export function withCustomFields<P extends Progress>(p: P, fields: CustomFields): P {
  const { customGrammar: _g, grammarOverlays: _o, grammarDecks: _d, customExpr: _e, ...rest } = p;
  void _g;
  void _o;
  void _d;
  void _e;
  return { ...rest, ...fields } as P;
}

/**
 * After a merge: records of custom points or expressions that no longer exist go. A deleted "ug-…" point loses its
 * card, tag stats, skipped drills and set memberships, and mistakes filed under it fall back to "no point" (they
 * stay in 错句本 and keep their own review); a deleted "<group>-u-…" expression loses its card.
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
  return changed ? next : p;
}
