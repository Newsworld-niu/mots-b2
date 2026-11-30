/**
 * Scheduling for 表达: one FSRS card per expression (src/lib/expressions.ts and the learner's own, Progress.customExpr),
 * separate from word, conjugation and grammar cards. A card starts when the learner first answers it; a round is its
 * due cards, then new ones (the learner's own first, then the built-in ones in teaching order).
 */
import { foldAccents } from "../lib/accent";
import { EXPRESSIONS, gapOf, type ExprGroup, type Expression, type ExprVerdict } from "../lib/expressions";
import {
  CUSTOM_EXPR_ID,
  EXPR_GROUP_IDS,
  MAX_CUSTOM_EXPR,
  exprGapError,
  randomIdPart,
  sanitizeCustomExpression,
  type CustomExpression,
} from "../lib/study-items-schema";
import { review, Rating, type Grade } from "./srs";
import { clearTombstone, markTombstone, store, type Progress } from "./store";

/** New cards in a round. */
export const EXPR_NEW = 8;
/** Due cards in a round at most (the rest wait for the next round). */
export const EXPR_DUE_MAX = 30;

/** A custom expression as a card. */
export const customToExpression = (c: CustomExpression): Expression => ({ ...c, custom: true });

/** The learner's expressions in the order made. */
const customList = (p: Pick<Progress, "customExpr">): Expression[] =>
  Object.values(p.customExpr ?? {})
    .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1))
    .map(customToExpression);

let memo: { src: Progress["customExpr"]; all: Expression[]; map: Map<string, Expression> } | null = null;
function derived(p: Pick<Progress, "customExpr">) {
  if (!memo || memo.src !== p.customExpr) {
    const all = p.customExpr && Object.keys(p.customExpr).length ? [...EXPRESSIONS, ...customList(p)] : EXPRESSIONS;
    memo = { src: p.customExpr, all, map: new Map(all.map((e) => [e.id, e])) };
  }
  return memo;
}

/** Every card: the built-in ones in teaching order, then the learner's (EXPRESSIONS itself is never changed). */
export const allExpressions = (p: Pick<Progress, "customExpr">): Expression[] => derived(p).all;
/** Every card by id. */
export const exprMapOf = (p: Pick<Progress, "customExpr">): Map<string, Expression> => derived(p).map;

/** Started cards that are due, most overdue first. Cards no longer in the data are left out. */
export function dueExpr(p: Pick<Progress, "expr"> & Partial<Pick<Progress, "customExpr">>, now = Date.now(), group?: ExprGroup | null) {
  const map = exprMapOf(p);
  return Object.entries(p.expr ?? {})
    .filter(([id, c]) => {
      const e = map.get(id);
      return c.due <= now && !!e && (!group || e.group === group);
    })
    .sort((a, b) => a[1].due - b[1].due)
    .map(([id]) => id);
}

/** Cards not started yet: the learner's own first (they were added to be learned), then the built-in teaching order. */
export function freshExpr(p: Pick<Progress, "expr"> & Partial<Pick<Progress, "customExpr">>, n: number, group?: ExprGroup | null) {
  return [...customList(p), ...EXPRESSIONS]
    .filter((e) => !p.expr?.[e.id] && (!group || e.group === group))
    .slice(0, Math.max(0, n))
    .map((e) => e.id);
}

export function exprRound(p: Pick<Progress, "expr"> & Partial<Pick<Progress, "customExpr">>, group?: ExprGroup | null, now = Date.now(), fresh = EXPR_NEW) {
  return [...dueExpr(p, now, group).slice(0, EXPR_DUE_MAX), ...freshExpr(p, fresh, group)];
}

/** Started and total cards, per group or all (the learner's own included). */
export function exprCounts(p: Pick<Progress, "expr"> & Partial<Pick<Progress, "customExpr">>, group?: ExprGroup | null) {
  const all = allExpressions(p).filter((e) => !group || e.group === group);
  return { total: all.length, started: all.filter((e) => p.expr?.[e.id]).length };
}

/** Grade from the check: a slip of accent, another expression of the same function or a hint → Hard. */
export function exprGrade(verdict: ExprVerdict, hinted: boolean, ms: number): Grade {
  if (verdict === "wrong") return Rating.Again;
  if (verdict !== "exact" || hinted || ms > 20000) return Rating.Hard;
  return ms < 5000 ? Rating.Easy : Rating.Good;
}

/** Schedule a card; a card that is gone (a custom one deleted meanwhile) is never written back. */
export function answerExpr(id: string, grade: Grade, now = Date.now()) {
  if (!exprMapOf(store.get().progress).has(id)) return;
  const { settings } = store.get();
  store.progress((p) => (exprMapOf(p).has(id) ? { ...p, expr: { ...(p.expr ?? {}), [id]: review(p.expr?.[id], grade, now, settings.retention) } } : p));
}

/* ---------- the learner's own expressions ---------- */

export type CustomExprInput = Omit<CustomExpression, "id" | "created" | "updatedAt" | "fn"> & { fn?: string };
export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });
const after = (now: number, prev = 0) => Math.max(now, prev + 1);

/** Why a draft cannot be saved, or null. */
export function validateCustomExprDraft(d: Partial<CustomExprInput>): string | null {
  if (!d.group || !(EXPR_GROUP_IDS as readonly string[]).includes(d.group)) return "请选择分类";
  if (!d.fr?.trim()) return "要写出法语表达";
  if (!d.zh?.trim()) return "要写出中文意思";
  if (!d.ex?.trim()) return "要写一个例句，用 [ ] 标出这个表达";
  return exprGapError(d.ex.trim());
}

const build = (id: string, d: Partial<CustomExprInput>, created: number, updatedAt: number) =>
  sanitizeCustomExpression(id, { fn: "自建", exZh: "", ...d, id, created, updatedAt });

export function applyCreateCustomExpr(p: Progress, d: CustomExprInput, opts: { now?: number; id?: string } = {}): { p: Progress; result: Result<string> } {
  const why = validateCustomExprDraft(d);
  if (why) return { p, result: fail(why) };
  if (Object.keys(p.customExpr ?? {}).length >= MAX_CUSTOM_EXPR) return { p, result: fail(`自建表达最多 ${MAX_CUSTOM_EXPR} 条`) };
  const now = opts.now ?? Date.now();
  let id = opts.id ?? `${d.group}-u-${randomIdPart()}`;
  while (!opts.id && p.customExpr?.[id]) id = `${d.group}-u-${randomIdPart()}`;
  const e = build(id, d, now, now);
  if (!e) return { p, result: fail("表达不完整") };
  return { p: clearTombstone({ ...p, customExpr: { ...(p.customExpr ?? {}), [id]: e } }, `exprCustom:${id}`), result: { ok: true, value: id } };
}

/**
 * Edit a custom expression. A new group means a new id ("<group>-u-…"): the card's review history moves to it and
 * the old id is tombstoned, so another device's older copy does not bring the old card back. Returns the id now.
 */
export function applyUpdateCustomExpr(p: Progress, id: string, patch: Partial<CustomExprInput>, opts: { now?: number; newId?: string } = {}): { p: Progress; result: Result<string> } {
  const prev = p.customExpr?.[id];
  if (!prev) return { p, result: fail("这条表达已经不在了") };
  const merged = { ...prev, ...patch };
  const why = validateCustomExprDraft(merged);
  if (why) return { p, result: fail(why) };
  const now = opts.now ?? Date.now();
  if (merged.group === prev.group) {
    const e = build(id, merged, prev.created, after(now, prev.updatedAt));
    if (!e) return { p, result: fail("表达不完整") };
    return { p: { ...p, customExpr: { ...p.customExpr, [id]: e } }, result: { ok: true, value: id } };
  }
  const suffix = id.slice(id.indexOf("-u-") + 3);
  let newId = opts.newId ?? `${merged.group}-u-${suffix}`;
  while (!opts.newId && p.customExpr?.[newId]) newId = `${merged.group}-u-${randomIdPart()}`;
  if (!CUSTOM_EXPR_ID.test(newId) || p.customExpr?.[newId]) return { p, result: fail("编号不合法") };
  const e = build(newId, merged, prev.created, after(now, prev.updatedAt));
  if (!e) return { p, result: fail("表达不完整") };
  const { [id]: _old, ...rest } = p.customExpr ?? {};
  void _old;
  let next: Progress = { ...p, customExpr: { ...rest, [newId]: e } };
  if (p.expr?.[id]) {
    const { [id]: card, ...cards } = p.expr;
    next.expr = { ...cards, [newId]: card };
  }
  next = markTombstone(next, `exprCustom:${id}`, after(now, prev.updatedAt));
  next = clearTombstone(next, `exprCustom:${newId}`);
  return { p: next, result: { ok: true, value: newId } };
}

/** Delete a custom expression and its card (tombstoned for sync). */
export function applyDeleteCustomExpr(p: Progress, id: string, now = Date.now()): Progress {
  const prev = p.customExpr?.[id];
  if (!prev) return p;
  const { [id]: _gone, ...rest } = p.customExpr ?? {};
  void _gone;
  const next: Progress = { ...p, customExpr: rest };
  if (!Object.keys(rest).length) delete next.customExpr;
  if (p.expr?.[id]) {
    const { [id]: _card, ...cards } = p.expr;
    void _card;
    if (Object.keys(cards).length) next.expr = cards;
    else delete next.expr;
  }
  return markTombstone(next, `exprCustom:${id}`, after(now, prev.updatedAt));
}

const foldKey = (s: string) =>
  foldAccents(s)
    .replace(/[’']/g, "'")
    .replace(/[^a-z0-9']+/g, " ")
    .trim();

/** Cards with the same or nearly the same French (accents, case and punctuation ignored), built-in ones first. */
export function findSimilarExpr(fr: string, p: Pick<Progress, "customExpr">, opts: { excludeId?: string; limit?: number } = {}): Expression[] {
  const want = foldKey(gapOf(fr).answer || fr);
  if (want.length < 2) return [];
  const exact: Expression[] = [];
  const near: Expression[] = [];
  for (const e of allExpressions(p)) {
    if (e.id === opts.excludeId) continue;
    const k = foldKey(e.fr);
    if (k === want) exact.push(e);
    else if (want.length >= 4 && k.length >= 4 && (k.includes(want) || want.includes(k))) near.push(e);
  }
  const rank = (xs: Expression[]) => xs.sort((a, b) => Number(!!a.custom) - Number(!!b.custom));
  return [...rank(exact), ...rank(near)].slice(0, opts.limit ?? 5);
}

/* ---------- store actions ---------- */

function run<T>(fn: (p: Progress) => { p: Progress; result: T }): T {
  let result!: T;
  store.progress((p) => {
    const out = fn(p);
    result = out.result;
    return out.p;
  });
  return result;
}

export const createCustomExpr = (d: CustomExprInput) => run((p) => applyCreateCustomExpr(p, d));
export const updateCustomExpr = (id: string, patch: Partial<CustomExprInput>) => run((p) => applyUpdateCustomExpr(p, id, patch));
export const deleteCustomExpr = (id: string) => store.progress((p) => applyDeleteCustomExpr(p, id));
