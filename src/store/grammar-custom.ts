/**
 * The learner's own grammar: custom points (自建语法点), additions to built-in points (课堂补充: notes, examples,
 * wrong/right pairs, drills) and grammar sets (语法集). Every action is a pure `apply…(p, …)` function plus a store
 * action of the same name without the prefix. Deletions write tombstones so that sync never brings them back.
 *
 * Not in the entry bundle (it reads lib/grammar.ts); the catalogue derivation is in the light ./grammar-user.ts.
 */
import { foldAccents } from "../lib/accent";
import type { Drill, GrammarPointMeta } from "../lib/grammar";
import { editedSkips, migrateSkips } from "./grammar-skip";
import { stripGrammarMarks } from "../lib/grammar-marks";
import {
  BUILTIN_GRAMMAR_IDS,
  CUSTOM_GRAM_ID,
  GRAM_DECK_ID,
  MAX_CUSTOM_GRAMMAR,
  MAX_DECK_NOTE,
  MAX_DECK_POINTS,
  MAX_GRAMMAR_DECKS,
  OVERLAY_CAP,
  OVERLAY_KINDS,
  OVERLAY_PREFIX,
  isDeckPointId,
  overlayKindOf,
  randomIdPart,
  sanitizeCustomGrammarPoint,
  sanitizeGrammarDeck,
  sanitizeGrammarOverlays,
  sanitizeGrammarRules,
  sanitizeGrammarTraps,
  sortDecks,
  type CustomGrammarPoint,
  type GrammarDeck,
  type GrammarPointOverlay,
  type OverlayExample,
  type OverlayKind,
  type OverlayNote,
  type OverlayPitfall,
} from "../lib/study-items-schema";
import { cleanupCustomOrphans, overlayContentKey } from "./custom-merge";
import { clearTombstone, markTombstone, store, type Progress } from "./store";

export { customPointsOf, customToGrammarPoint, withUserGrammar, withUserGrammarMeta } from "./grammar-user";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** A later time than `prev` (edits on one device always move forward, even within one millisecond). */
const after = (now: number, prev = 0) => Math.max(now, prev + 1);

/** Run a pure action on the store and hand back its result. */
function run<T>(fn: (p: Progress) => { p: Progress; result: T }): T {
  let result!: T;
  store.progress((p) => {
    const out = fn(p);
    result = out.result;
    return out.p;
  });
  return result;
}

const pointExists = (p: Pick<Progress, "customGrammar">, id: string) => BUILTIN_GRAMMAR_IDS.has(id) || !!p.customGrammar?.[id];

/* ---------- custom points ---------- */

export type CustomGrammarInput = Partial<Omit<CustomGrammarPoint, "id" | "created" | "updatedAt">> & { title: string };

/** Create a custom point (optionally straight into a set). */
export function applyCreateCustomGrammar(
  p: Progress,
  input: CustomGrammarInput,
  opts: { now?: number; id?: string; deckId?: string } = {},
): { p: Progress; result: Result<string> } {
  const now = opts.now ?? Date.now();
  if (Object.keys(p.customGrammar ?? {}).length >= MAX_CUSTOM_GRAMMAR) return { p, result: fail(`自建语法点最多 ${MAX_CUSTOM_GRAMMAR} 个`) };
  let id = opts.id ?? `ug-${randomIdPart()}`;
  while (!opts.id && p.customGrammar?.[id]) id = `ug-${randomIdPart()}`;
  if (!CUSTOM_GRAM_ID.test(id)) return { p, result: fail("编号不合法") };
  const point = sanitizeCustomGrammarPoint(id, {
    level: "B1",
    category: "syntax",
    fr: "",
    intro: "",
    rules: [],
    traps: [],
    drills: [],
    ...input,
    id,
    created: now,
    updatedAt: now,
  });
  if (!point) return { p, result: fail("要写出语法点的标题") };
  let next = clearTombstone({ ...p, customGrammar: { ...(p.customGrammar ?? {}), [id]: point } }, `gramCustom:${id}`);
  if (opts.deckId) next = applyAddPointToGrammarDeck(next, opts.deckId, id, now).p;
  return { p: next, result: { ok: true, value: id } };
}

/** Old index → new index (null: removed) of a list edited by the learner, by its text first, then by place. */
export function inferIndexMap(oldKeys: readonly string[], newKeys: readonly string[]): (number | null)[] {
  const norm = (s: string) => foldAccents(stripGrammarMarks(s)).replace(/\s+/g, " ").trim();
  const ok = oldKeys.map(norm);
  const nk = newKeys.map(norm);
  const claimed = new Set<number>();
  const map: (number | null)[] = ok.map((want) => {
    const j = nk.findIndex((x, i) => x === want && !claimed.has(i));
    if (j < 0) return null;
    claimed.add(j);
    return j;
  });
  // not found by its text, and the same place now holds a text that was not there before: edited in place
  ok.forEach((_, i) => {
    if (map[i] === null && i < nk.length && !claimed.has(i) && !ok.includes(nk[i])) {
      map[i] = i;
      claimed.add(i);
    }
  });
  return map;
}

const remapTag = (g: string | undefined, ruleMap: (number | null)[], trapMap: (number | null)[]): string | undefined => {
  if (!g || !/^[rt]\d{1,2}$/.test(g)) return g;
  const n = (g[0] === "r" ? ruleMap : trapMap)[Number(g.slice(1))];
  return n === null || n === undefined ? undefined : `${g[0]}${n}`;
};

/**
 * Edit a custom point. When rules or traps were removed or moved, what trained them follows: drills' `g` tags,
 * tables' and pitfalls' tags and the learner's tag stats (gramTags) are moved to the new places, or dropped with the
 * rule. `ruleMap` / `trapMap` (old index → new index or null) override the guess made from the texts. Unless
 * `drillsPreMapped` is set (the form already placed each drill on its new rule/trap row), the tags of `patch.drills`
 * refer to the rules and traps as they were before the edit.
 */
export function applyUpdateCustomGrammar(
  p: Progress,
  id: string,
  patch: Partial<Omit<CustomGrammarPoint, "id" | "created" | "updatedAt">>,
  opts: { now?: number; ruleMap?: (number | null)[]; trapMap?: (number | null)[]; drillsPreMapped?: boolean } = {},
): { p: Progress; result: Result<string> } {
  const prev = p.customGrammar?.[id];
  if (!prev) return { p, result: fail("这个语法点已经不在了") };
  const now = opts.now ?? Date.now();
  const rules = "rules" in patch && patch.rules !== undefined ? sanitizeGrammarRules(patch.rules) : prev.rules;
  const traps = "traps" in patch && patch.traps !== undefined ? sanitizeGrammarTraps(patch.traps) : prev.traps;
  const ruleMap = opts.ruleMap ?? inferIndexMap(prev.rules.map((r) => r.h), rules.map((r) => r.h));
  const trapMap = opts.trapMap ?? inferIndexMap(prev.traps, traps);
  const tag = (g?: string) => remapTag(g, ruleMap, trapMap);
  const retag = <T extends { tag?: string }>(x: T): T => {
    const t = tag(x.tag);
    const { tag: _t, ...rest } = x;
    void _t;
    return (t ? { ...rest, tag: t } : rest) as T;
  };
  const drills =
    opts.drillsPreMapped && patch.drills
      ? patch.drills
      : (patch.drills ?? prev.drills).map((d) => {
          const g = tag(d.g);
          const { g: _g, ...rest } = d;
          void _g;
          return (g ? { ...rest, g } : rest) as Drill;
        });
  const nextTables = "tables" in patch ? patch.tables : prev.tables;
  const nextPitfalls = "pitfalls" in patch ? patch.pitfalls : prev.pitfalls;
  const point = sanitizeCustomGrammarPoint(id, {
    ...prev,
    ...patch,
    rules,
    traps,
    drills,
    tables: nextTables?.map(retag),
    pitfalls: nextPitfalls?.map(retag),
    id,
    created: prev.created,
    updatedAt: after(now, prev.updatedAt),
  });
  if (!point) return { p, result: fail("要写出语法点的标题") };
  const validTag = (t: string | undefined) =>
    t && (!/^[rt]\d{1,2}$/.test(t) || (t[0] === "r" ? Number(t.slice(1)) < point.rules.length : Number(t.slice(1)) < point.traps.length)) ? t : undefined;
  let gramTags = p.gramTags;
  if (gramTags && Object.keys(gramTags).some((k) => k.startsWith(`${id}|`))) {
    gramTags = {};
    for (const [k, v] of Object.entries(p.gramTags ?? {})) {
      if (!k.startsWith(`${id}|`)) {
        gramTags[k] = v;
        continue;
      }
      const t = k.slice(id.length + 1);
      const moved = validTag(/^[rt]\d{1,2}$/.test(t) ? tag(t) : t);
      if (moved) {
        const prevStat = gramTags[`${id}|${moved}`];
        gramTags[`${id}|${moved}`] = prevStat ? { n: Math.max(prevStat.n, v.n), w: Math.max(prevStat.w, v.w) } : v;
      }
    }
  }
  const gramSkip = p.gramSkip && editedSkips(p, id, prev.drills, point.drills);
  const next: Progress = { ...p, customGrammar: { ...p.customGrammar, [id]: point } };
  if (gramTags !== p.gramTags) {
    if (gramTags && Object.keys(gramTags).length) next.gramTags = gramTags;
    else delete next.gramTags;
  }
  if (gramSkip) {
    if (gramSkip.length) next.gramSkip = gramSkip;
    else delete next.gramSkip;
  }
  return { p: next, result: { ok: true, value: id } };
}

/**
 * Delete a custom point: its card, tag stats, skipped drills and set memberships go; mistakes filed under it stay in
 * 错句本 with no point (they keep their own review). A tombstone keeps it deleted on other devices.
 */
export function applyDeleteCustomGrammar(p: Progress, id: string, now = Date.now()): Progress {
  if (!CUSTOM_GRAM_ID.test(id)) return p;
  const { [id]: _gone, ...rest } = p.customGrammar ?? {};
  void _gone;
  let next: Progress = { ...p, customGrammar: rest };
  if (!Object.keys(rest).length) delete next.customGrammar;
  if (next.grammarDecks?.some((d) => d.points.includes(id)))
    next.grammarDecks = next.grammarDecks.map((d) => (d.points.includes(id) ? removeFromDeck(d, id, now) : d));
  next = markTombstone(next, `gramCustom:${id}`, after(now, p.customGrammar?.[id]?.updatedAt));
  return cleanupCustomOrphans(next);
}

/* ---------- 课堂补充 on built-in points ---------- */

export interface OverlayAddition {
  notes?: string[];
  examples?: { fr: string; zh?: string; note?: string }[];
  pitfalls?: { wrong: string; right: string; why?: string }[];
  /** Compiled drills (lib/drill-compiler.ts). */
  drills?: Drill[];
}

/**
 * Add notes / examples / wrong-right pairs / drills to a built-in point. Idempotent: what the point already has (same
 * text, same pair, same drill) is skipped, so submitting the same import twice stores it once.
 */
export function applyAppendToGrammarOverlay(
  p: Progress,
  pointId: string,
  add: OverlayAddition,
  now = Date.now(),
): { p: Progress; result: Result<{ added: number; skipped: number; ids: string[] }> } {
  if (!BUILTIN_GRAMMAR_IDS.has(pointId)) return { p, result: fail("只能给内置语法点添加补充") };
  const prev = p.grammarOverlays?.[pointId];
  const t = after(now, Math.max(prev?.updatedAt ?? 0, p.tombstones?.[`gramOverlay:${pointId}`] ?? 0));
  const candidates: Record<OverlayKind, Record<string, unknown>[]> = {
    notes: (add.notes ?? []).map((text) => ({ text })),
    examples: (add.examples ?? []).map((e) => ({ fr: e.fr, zh: e.zh ?? "", ...(e.note ? { note: e.note } : {}) })),
    pitfalls: (add.pitfalls ?? []).map((x) => ({ wrong: x.wrong, right: x.right, why: x.why ?? "" })),
    drills: (add.drills ?? []).map((drill) => ({ drill })),
  };
  const draft: Record<string, unknown> = { updatedAt: t };
  let added = 0;
  let skipped = 0;
  const ids: string[] = [];
  for (const kind of OVERLAY_KINDS) {
    const list: Record<string, unknown>[] = [...((prev?.[kind] as unknown as Record<string, unknown>[] | undefined) ?? [])];
    const keys = new Set(list.map((x) => overlayContentKey(kind, x)));
    for (const raw of candidates[kind]) {
      const probe = sanitizeGrammarOverlays({ [pointId]: { [kind]: [{ ...raw, id: `${OVERLAY_PREFIX[kind]}-probe0000`, created: t, updatedAt: t }] } });
      const item = probe?.[pointId]?.[kind]?.[0] as unknown as Record<string, unknown> | undefined;
      if (!item) {
        skipped++;
        continue;
      }
      const key = overlayContentKey(kind, item);
      if (keys.has(key) || list.length >= OVERLAY_CAP[kind]) {
        skipped++;
        continue;
      }
      keys.add(key);
      const id = `${OVERLAY_PREFIX[kind]}-${randomIdPart()}`;
      list.push({ ...item, id });
      ids.push(id);
      added++;
    }
    if (list.length) draft[kind] = list;
  }
  if (!added) return { p, result: { ok: true, value: { added, skipped, ids } } };
  const overlay = sanitizeGrammarOverlays({ [pointId]: draft })?.[pointId];
  if (!overlay) return { p, result: fail("补充内容不完整") };
  return {
    p: { ...p, grammarOverlays: { ...(p.grammarOverlays ?? {}), [pointId]: overlay } },
    result: { ok: true, value: { added, skipped, ids } },
  };
}

export type OverlayItemPatch = Partial<Pick<OverlayNote, "text"> & Pick<OverlayExample, "fr" | "zh" | "note"> & Pick<OverlayPitfall, "wrong" | "right" | "why"> & { drill: Drill }>;

/** Edit one sub-item of an overlay. */
export function applyUpdateOverlayItem(p: Progress, pointId: string, subId: string, patch: OverlayItemPatch, now = Date.now()): { p: Progress; result: Result<string> } {
  const kind = overlayKindOf(subId);
  const prev = p.grammarOverlays?.[pointId];
  const list = kind ? ((prev?.[kind] ?? []) as unknown as Record<string, unknown>[]) : [];
  const old = list.find((x) => x.id === subId);
  if (!kind || !prev || !old) return { p, result: fail("这条补充已经不在了") };
  const t = after(now, old.updatedAt as number);
  const edited = { ...old, ...patch, id: subId, created: old.created, updatedAt: t };
  const draft = { ...prev, [kind]: list.map((x) => (x.id === subId ? edited : x)), updatedAt: after(now, prev.updatedAt) };
  const overlay = sanitizeGrammarOverlays({ [pointId]: draft })?.[pointId];
  if (!overlay || !(overlay[kind] as unknown as { id: string }[] | undefined)?.some((x) => x.id === subId)) return { p, result: fail("补充内容不完整") };
  const next = { ...p, grammarOverlays: { ...p.grammarOverlays, [pointId]: overlay } };
  if (kind === "drills" && p.gramSkip) next.gramSkip = migrateSkips(p.gramSkip, p);
  return { p: next, result: { ok: true, value: subId } };
}

/** Remove one sub-item (tombstoned, so another device's copy does not bring it back). */
export function applyRemoveOverlayItem(p: Progress, pointId: string, subId: string, now = Date.now()): Progress {
  const kind = overlayKindOf(subId);
  const prev = p.grammarOverlays?.[pointId];
  const list = kind ? ((prev?.[kind] ?? []) as unknown as { id: string; updatedAt: number }[]) : [];
  const old = list.find((x) => x.id === subId);
  if (!kind || !prev || !old) return p;
  const rest = list.filter((x) => x.id !== subId);
  const overlay: GrammarPointOverlay = { ...prev, updatedAt: after(now, prev.updatedAt) };
  if (rest.length) (overlay as unknown as Record<string, unknown>)[kind] = rest;
  else delete overlay[kind];
  const overlays = { ...p.grammarOverlays };
  if (OVERLAY_KINDS.some((k) => overlay[k]?.length)) overlays[pointId] = overlay;
  else delete overlays[pointId];
  const next: Progress = { ...p, grammarOverlays: overlays };
  if (!Object.keys(overlays).length) delete next.grammarOverlays;
  return markTombstone(next, `gramOverlayItem:${pointId}:${subId}`, after(now, old.updatedAt));
}

/** Clear everything the learner added to a built-in point. */
export function applyClearGrammarOverlay(p: Progress, pointId: string, now = Date.now()): Progress {
  const prev = p.grammarOverlays?.[pointId];
  if (!prev) return p;
  const { [pointId]: _gone, ...rest } = p.grammarOverlays ?? {};
  void _gone;
  const latest = Math.max(prev.updatedAt, ...OVERLAY_KINDS.flatMap((k) => (prev[k] ?? []).map((x) => x.updatedAt)));
  const next: Progress = { ...p, grammarOverlays: rest };
  if (!Object.keys(rest).length) delete next.grammarOverlays;
  return markTombstone(next, `gramOverlay:${pointId}`, after(now, latest));
}

/* ---------- grammar sets ---------- */

const decksOf = (p: Progress) => sortDecks([...(p.grammarDecks ?? [])]);
const putDeck = (p: Progress, deck: GrammarDeck): Progress => ({
  ...p,
  grammarDecks: sortDecks((p.grammarDecks ?? []).map((d) => (d.id === deck.id ? deck : d))),
});

function removeFromDeck(d: GrammarDeck, pointId: string, now: number): GrammarDeck {
  const { [pointId]: _n, ...note } = d.note ?? {};
  void _n;
  const deck: GrammarDeck = {
    ...d,
    points: d.points.filter((x) => x !== pointId),
    removedAt: { ...(d.removedAt ?? {}), [pointId]: after(now, d.addedAt?.[pointId] ?? 0) },
    updatedAt: after(now, d.updatedAt),
  };
  if (d.note?.[pointId] !== undefined || d.notesAt?.[pointId] !== undefined) {
    deck.notesAt = { ...(d.notesAt ?? {}), [pointId]: after(now, Math.max(d.notesAt?.[pointId] ?? 0, d.updatedAt)) };
  }
  if (Object.keys(note).length) deck.note = note;
  else delete deck.note;
  return deck;
}

export function applyCreateGrammarDeck(p: Progress, name: string, opts: { now?: number; id?: string } = {}): { p: Progress; result: Result<string> } {
  const now = opts.now ?? Date.now();
  if ((p.grammarDecks?.length ?? 0) >= MAX_GRAMMAR_DECKS) return { p, result: fail(`语法集最多 ${MAX_GRAMMAR_DECKS} 个`) };
  let id = opts.id ?? `gd-${randomIdPart()}`;
  while (!opts.id && p.grammarDecks?.some((d) => d.id === id)) id = `gd-${randomIdPart()}`;
  if (!GRAM_DECK_ID.test(id) || p.grammarDecks?.some((d) => d.id === id)) return { p, result: fail("编号不合法") };
  const order = Math.max(-1, ...(p.grammarDecks ?? []).map((d) => d.order)) + 1;
  const deck = sanitizeGrammarDeck({ id, name, order, created: now, updatedAt: now, points: [] });
  if (!deck) return { p, result: fail("要给语法集起个名字") };
  const next = clearTombstone({ ...p, grammarDecks: sortDecks([...(p.grammarDecks ?? []), deck]) }, `gramDeck:${id}`);
  return { p: next, result: { ok: true, value: id } };
}

export function applyRenameGrammarDeck(p: Progress, id: string, name: string, now = Date.now()): { p: Progress; result: Result<string> } {
  const d = p.grammarDecks?.find((x) => x.id === id);
  if (!d) return { p, result: fail("这个语法集已经不在了") };
  const deck = sanitizeGrammarDeck({ ...d, name, updatedAt: after(now, d.updatedAt) });
  if (!deck) return { p, result: fail("要给语法集起个名字") };
  return { p: putDeck(p, deck), result: { ok: true, value: id } };
}

/** Move a set one place up (-1) or down (+1) among the sets. */
export function applyReorderGrammarDeck(p: Progress, id: string, dir: -1 | 1, now = Date.now()): Progress {
  const decks = decksOf(p);
  const i = decks.findIndex((d) => d.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= decks.length) return p;
  // places 0, 1, 2 … first, so that equal orders (from two devices) still move
  const renumbered = decks.map((d, k) => (d.order === k ? d : { ...d, order: k, updatedAt: after(now, d.updatedAt) }));
  const a = renumbered[i];
  const b = renumbered[j];
  renumbered[i] = { ...b, order: i, updatedAt: after(now, b.updatedAt) };
  renumbered[j] = { ...a, order: j, updatedAt: after(now, a.updatedAt) };
  return { ...p, grammarDecks: sortDecks(renumbered) };
}

/** Custom points that are in this set and in no other (deleting the set with them leaves nothing behind). */
export function orphanCustomGrammarPoints(p: Pick<Progress, "grammarDecks" | "customGrammar">, deckId: string): string[] {
  const deck = p.grammarDecks?.find((d) => d.id === deckId);
  if (!deck) return [];
  const elsewhere = new Set((p.grammarDecks ?? []).filter((d) => d.id !== deckId).flatMap((d) => d.points));
  return deck.points.filter((id) => CUSTOM_GRAM_ID.test(id) && !!p.customGrammar?.[id] && !elsewhere.has(id));
}

/** Delete a set; with `dropOrphans`, also the custom points that were only in it. */
export function applyDeleteGrammarDeck(p: Progress, id: string, dropOrphans = false, now = Date.now()): Progress {
  const d = p.grammarDecks?.find((x) => x.id === id);
  if (!d) return p;
  const orphans = dropOrphans ? orphanCustomGrammarPoints(p, id) : [];
  let next: Progress = { ...p, grammarDecks: p.grammarDecks!.filter((x) => x.id !== id) };
  if (!next.grammarDecks?.length) delete next.grammarDecks;
  next = markTombstone(next, `gramDeck:${id}`, after(now, d.updatedAt));
  for (const pid of orphans) next = applyDeleteCustomGrammar(next, pid, now);
  return next;
}

export function applyAddPointToGrammarDeck(p: Progress, deckId: string, pointId: string, now = Date.now()): { p: Progress; result: Result<string> } {
  const d = p.grammarDecks?.find((x) => x.id === deckId);
  if (!d) return { p, result: fail("这个语法集已经不在了") };
  if (!isDeckPointId(pointId) || !pointExists(p, pointId)) return { p, result: fail("找不到这个语法点") };
  if (d.points.includes(pointId)) return { p, result: { ok: true, value: deckId } };
  if (d.points.length >= MAX_DECK_POINTS) return { p, result: fail(`一个语法集最多 ${MAX_DECK_POINTS} 个语法点`) };
  const deck: GrammarDeck = {
    ...d,
    points: [...d.points, pointId],
    addedAt: { ...(d.addedAt ?? {}), [pointId]: after(now, d.removedAt?.[pointId] ?? 0) },
    updatedAt: after(now, d.updatedAt),
  };
  return { p: putDeck(p, deck), result: { ok: true, value: deckId } };
}

export function applyRemovePointFromGrammarDeck(p: Progress, deckId: string, pointId: string, now = Date.now()): Progress {
  const d = p.grammarDecks?.find((x) => x.id === deckId);
  if (!d || !d.points.includes(pointId)) return p;
  return putDeck(p, removeFromDeck(d, pointId, now));
}

/** Move a point one place up (-1) or down (+1) inside its set. */
export function applyReorderPointInGrammarDeck(p: Progress, deckId: string, pointId: string, dir: -1 | 1, now = Date.now()): Progress {
  const d = p.grammarDecks?.find((x) => x.id === deckId);
  const i = d ? d.points.indexOf(pointId) : -1;
  const j = i + dir;
  if (!d || i < 0 || j < 0 || j >= d.points.length) return p;
  const points = [...d.points];
  [points[i], points[j]] = [points[j], points[i]];
  return putDeck(p, { ...d, points, updatedAt: after(now, d.updatedAt) });
}

/** The learner's note for a point in this set; "" clears it (the clearing syncs too). */
export function applySetGrammarDeckNote(p: Progress, deckId: string, pointId: string, text: string, now = Date.now()): Progress {
  const d = p.grammarDecks?.find((x) => x.id === deckId);
  if (!d || !d.points.includes(pointId)) return p;
  const value = text.replace(/\s+/g, " ").trim().slice(0, MAX_DECK_NOTE);
  if ((d.note?.[pointId] ?? "") === value) return p;
  const { [pointId]: _old, ...note } = d.note ?? {};
  void _old;
  if (value) note[pointId] = value;
  const deck: GrammarDeck = {
    ...d,
    notesAt: { ...(d.notesAt ?? {}), [pointId]: after(now, d.notesAt?.[pointId] ?? 0) },
    updatedAt: after(now, d.updatedAt),
  };
  if (Object.keys(note).length) deck.note = note;
  else delete deck.note;
  return putDeck(p, deck);
}

/* ---------- duplicate check ---------- */

export interface SimilarPoint {
  id: string;
  title: string;
  fr: string;
  builtin: boolean;
  /** 0..1 */
  score: number;
}

const FR_STOP = new Set(["le", "la", "les", "l", "de", "du", "des", "d", "et", "a", "au", "aux", "en", "un", "une", "avec", "sur", "pour", "ou"]);
const frStems = (s: string) =>
  new Set(
    foldAccents(stripGrammarMarks(s))
      .replace(/[^a-z0-9]+/g, " ")
      .split(" ")
      .filter((w) => w.length > 1 && !FR_STOP.has(w))
      .map((w) => w.slice(0, 6)),
  );
const zhGrams = (s: string) => {
  const t = foldAccents(stripGrammarMarks(s)).replace(/[\s\p{P}\p{S}]+/gu, "");
  const out = new Set<string>();
  for (let i = 0; i + 1 < t.length; i++) out.add(t.slice(i, i + 2));
  if (t.length === 1) out.add(t);
  return out;
};
const dice = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let n = 0;
  for (const x of a) if (b.has(x)) n++;
  return (2 * n) / (a.size + b.size);
};

/**
 * Points that look like the one being added: by its French name (accents ignored, word stems), its title (character
 * pairs) or one title inside the other. Built-in points come first on equal scores.
 */
export function findSimilarGrammarPoints(
  input: { title?: string; fr?: string },
  all: readonly Pick<GrammarPointMeta, "id" | "title" | "fr">[],
  opts: { min?: number; limit?: number; excludeId?: string } = {},
): SimilarPoint[] {
  const min = opts.min ?? 0.5;
  const fr = frStems(input.fr ?? "");
  const frAsTitle = frStems(input.title ?? "");
  const title = zhGrams(input.title ?? "");
  const flat = (s: string) => foldAccents(stripGrammarMarks(s)).replace(/[\s\p{P}\p{S}]+/gu, "");
  const tIn = flat(input.title ?? "");
  const out: SimilarPoint[] = [];
  for (const pt of all) {
    if (pt.id === opts.excludeId) continue;
    const ptFr = frStems(pt.fr ?? "");
    const ptFlat = flat(pt.title);
    let score = Math.max(dice(fr, ptFr), dice(frAsTitle, ptFr) * 0.9, dice(title, zhGrams(pt.title)));
    if (tIn.length >= 2 && ptFlat.length >= 2 && (ptFlat.includes(tIn) || tIn.includes(ptFlat))) score = Math.max(score, 0.8);
    if (input.fr && flat(input.fr) && flat(input.fr) === flat(pt.fr ?? "")) score = 1;
    if (score >= min) out.push({ id: pt.id, title: pt.title, fr: pt.fr ?? "", builtin: BUILTIN_GRAMMAR_IDS.has(pt.id), score: Math.round(score * 100) / 100 });
  }
  out.sort((a, b) => b.score - a.score || Number(b.builtin) - Number(a.builtin) || (a.id < b.id ? -1 : 1));
  return out.slice(0, opts.limit ?? 5);
}

/* ---------- store actions ---------- */

export const createCustomGrammarPoint = (input: CustomGrammarInput, opts?: { deckId?: string }) =>
  run((p) => applyCreateCustomGrammar(p, input, opts));
export const updateCustomGrammarPoint = (
  id: string,
  patch: Partial<Omit<CustomGrammarPoint, "id" | "created" | "updatedAt">>,
  opts?: { ruleMap?: (number | null)[]; trapMap?: (number | null)[]; drillsPreMapped?: boolean },
) => run((p) => applyUpdateCustomGrammar(p, id, patch, opts));
export const deleteCustomGrammarPoint = (id: string) => store.progress((p) => applyDeleteCustomGrammar(p, id));
export const appendToGrammarOverlay = (pointId: string, add: OverlayAddition) => run((p) => applyAppendToGrammarOverlay(p, pointId, add));
export const updateOverlayItem = (pointId: string, subId: string, patch: OverlayItemPatch) =>
  run((p) => applyUpdateOverlayItem(p, pointId, subId, patch));
export const removeOverlayItem = (pointId: string, subId: string) => store.progress((p) => applyRemoveOverlayItem(p, pointId, subId));
export const clearGrammarOverlay = (pointId: string) => store.progress((p) => applyClearGrammarOverlay(p, pointId));
export const createGrammarDeck = (name: string) => run((p) => applyCreateGrammarDeck(p, name));
export const renameGrammarDeck = (id: string, name: string) => run((p) => applyRenameGrammarDeck(p, id, name));
export const reorderGrammarDeck = (id: string, dir: -1 | 1) => store.progress((p) => applyReorderGrammarDeck(p, id, dir));
export const deleteGrammarDeck = (id: string, dropOrphans = false) => store.progress((p) => applyDeleteGrammarDeck(p, id, dropOrphans));
export const addPointToGrammarDeck = (deckId: string, pointId: string) => run((p) => applyAddPointToGrammarDeck(p, deckId, pointId));
export const removePointFromGrammarDeck = (deckId: string, pointId: string) => store.progress((p) => applyRemovePointFromGrammarDeck(p, deckId, pointId));
export const reorderPointInGrammarDeck = (deckId: string, pointId: string, dir: -1 | 1) =>
  store.progress((p) => applyReorderPointInGrammarDeck(p, deckId, pointId, dir));
export const setGrammarDeckNote = (deckId: string, pointId: string, text: string) => store.progress((p) => applySetGrammarDeckNote(p, deckId, pointId, text));
