/**
 * The grammar catalogue with the learner's own data: custom points ("ug-…") after the built-in ones, and the
 * 课堂补充 of built-in points (their extra drills practised with the point's own, the rest shown on the point page).
 *
 * Light (type imports only), so atlas/grammar.ts can derive the catalogue in the entry bundle. The cached base data
 * (grammar.json / grammar-meta.json) is never changed in place: a new object is returned when there is user data.
 */
import type { GrammarData, GrammarMeta, GrammarPoint, GrammarPointMeta } from "../lib/grammar";
import { overlayHasItems, type CustomGrammarPoint } from "../lib/study-items-schema";
import type { Progress } from "./types";

export type UserGrammarSource = Pick<Progress, "customGrammar" | "grammarOverlays">;

/** A custom point as a catalogue point. */
export function customToGrammarPoint(c: CustomGrammarPoint): GrammarPoint {
  const point: GrammarPoint = {
    id: c.id,
    level: c.level,
    title: c.title,
    fr: c.fr,
    intro: c.intro,
    category: c.category,
    rules: c.rules,
    traps: c.traps,
    drills: c.drills,
    user: { custom: true, created: c.created, updatedAt: c.updatedAt, ...(c.note ? { note: c.note } : {}) },
  };
  if (c.motto) point.motto = c.motto;
  if (c.decide?.length) point.decide = c.decide;
  if (c.tables?.length) point.tables = c.tables;
  if (c.pitfalls?.length) point.pitfalls = c.pitfalls;
  return point;
}

/** Custom points in the order they were made. */
export const customPointsOf = (p: UserGrammarSource): CustomGrammarPoint[] =>
  Object.values(p.customGrammar ?? {}).sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));

interface Memo<T> {
  cg: UserGrammarSource["customGrammar"];
  ov: UserGrammarSource["grammarOverlays"];
  out: T;
}
const fullMemo = new WeakMap<GrammarData, Memo<GrammarData>>();
const metaMemo = new WeakMap<GrammarMeta, Memo<GrammarMeta>>();

/** grammar.json with the learner's points and additions (same object back when there are none). */
export function withUserGrammar(base: GrammarData, p: UserGrammarSource): GrammarData {
  const cg = p.customGrammar;
  const ov = p.grammarOverlays;
  const hit = fullMemo.get(base);
  if (hit && hit.cg === cg && hit.ov === ov) return hit.out;
  const custom = customPointsOf(p);
  let out = base;
  if (custom.length || (ov && Object.values(ov).some(overlayHasItems))) {
    const builtinIds = new Set(base.points.map((x) => x.id));
    out = {
      ...base,
      points: [
        ...base.points.map((pt) => {
          const o = ov?.[pt.id];
          if (!overlayHasItems(o)) return pt;
          // a 课堂补充 drill tagged with an old index (r0) of a rewritten point counts under its new rule id
          const aliases = pt.tagAliases;
          const extra = (o!.drills ?? []).map((d) =>
            aliases && d.drill.g && Object.hasOwn(aliases, d.drill.g) ? { ...d.drill, g: aliases[d.drill.g] } : d.drill,
          );
          return { ...pt, drills: extra.length ? [...pt.drills, ...extra] : pt.drills, user: { ...(pt.user ?? {}), overlay: o } };
        }),
        ...custom.filter((c) => !builtinIds.has(c.id)).map(customToGrammarPoint),
      ],
    };
  }
  fullMemo.set(base, { cg, ov, out });
  return out;
}

/** grammar-meta.json (or grammar.json) with the learner's points, for the light catalogue (Today, badges, search). */
export function withUserGrammarMeta<M extends GrammarMeta>(base: M, p: UserGrammarSource): GrammarMeta {
  const cg = p.customGrammar;
  const hit = metaMemo.get(base);
  if (hit && hit.cg === cg) return hit.out;
  const custom = customPointsOf(p);
  let out: GrammarMeta = base;
  if (custom.length) {
    const ids = new Set(base.points.map((x) => x.id));
    const metas: GrammarPointMeta[] = custom
      .filter((c) => !ids.has(c.id))
      .map((c) => ({ id: c.id, title: c.title, level: c.level, fr: c.fr, category: c.category }));
    out = { ...base, points: [...base.points, ...metas] };
  }
  metaMemo.set(base, { cg, ov: undefined, out });
  return out;
}
