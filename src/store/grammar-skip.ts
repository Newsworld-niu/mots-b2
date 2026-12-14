import { DRILL_ID, drillKeys } from "../lib/drill-id";
import type { Drill, GrammarPoint } from "../lib/grammar";
import type { Progress } from "./types";

type Sources = Pick<Progress, "customGrammar" | "grammarOverlays">;
const LIMIT = 5000;

/** No atlas dependency: storage, imports and sync can all run before the catalogue loads. */
export function migrateSkips(raw: unknown[], p: Sources, order: "stored" | "canonical" = "stored"): string[] {
  const skip = new Set(raw.filter((x): x is string => typeof x === "string" && DRILL_ID.test(x)));
  if (!skip.size) return [];
  const redundant = new Set<string>();
  function migrate(point: string, d: Drill) {
    const { legacy, content } = drillKeys(point, d);
    if (!skip.has(legacy)) return;
    skip.add(content);
    redundant.add(legacy);
  }
  for (const c of Object.values(p.customGrammar ?? {})) for (const d of c.drills) migrate(c.id, d);
  for (const [point, overlay] of Object.entries(p.grammarOverlays ?? {}))
    for (const item of overlay.drills ?? []) migrate(point, item.drill);

  // Keep legacy keys for old clients. Sacrifice duplicate representations first at the storage limit.
  const ordered = (ids: Set<string>) => order === "canonical" ? [...ids].sort() : [...ids];
  for (const id of ordered(redundant)) {
    if (skip.size <= LIMIT) break;
    skip.delete(id);
  }
  return ordered(skip).slice(0, LIMIT);
}

/** Also recognize keys from an old app reading a new atlas or a new app reading a cached old atlas. */
export function skipped(point: GrammarPoint, d: Drill, skip: Set<string>) {
  if (!skip.size) return false;
  if (d.id && (skip.has(d.id) || point.drillAliases?.[d.id]?.some((id) => skip.has(id)))) return true;
  const { legacy, content } = drillKeys(point.id, d);
  return skip.has(legacy) || skip.has(content);
}

/** Resolve against the pre-edit text before pruning the custom point. Keep unrelated points intact. */
export function editedSkips(p: Progress, point: string, previous: Drill[], drills: Drill[]) {
  const before = migrateSkips(p.gramSkip ?? [], p);
  const kept = new Set<string>();
  for (const d of drills) {
    const { legacy, content } = drillKeys(point, d);
    kept.add(legacy);
    kept.add(content);
  }
  for (const d of previous) {
    const { legacy, content } = drillKeys(point, d);
    if (kept.has(content)) kept.add(legacy);
  }
  return before.filter((id) => !id.startsWith(point + ":") || kept.has(id));
}
