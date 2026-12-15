import { deepStrictEqual, equal, ok } from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { drillIdentity, legacyDrillId } from "../../src/lib/drill-id.ts";
import type { GrammarData } from "../../src/lib/grammar.ts";
import { EXPR_ID, EXPRESSIONS, type Expression } from "../../src/lib/expressions.ts";
import { CUSTOM_EXPR_ID } from "../../src/lib/study-items-schema.ts";
import { atlasPath, baseFile, missingBase, parseBase, readJson, resolveBase, root } from "./check-base.ts";
import { changesPath, DrillLedger, ledgerPath, parseLedger, type Change } from "./drill-ledger.ts";

const exprPath = "data/expression-ids.json";
const retiredPath = "data/expression-retired.json";
export interface Publication {
  atlas: GrammarData;
  ledger: string;
  changes: Change[];
  expressions: string[];
  retired: { id: string; reason: string }[];
}

export function publication(): Publication {
  return {
    atlas: readJson(atlasPath),
    ledger: readFileSync(resolve(root, ledgerPath), "utf8"),
    changes: readJson(changesPath),
    expressions: readJson(exprPath),
    retired: readJson(retiredPath),
  };
}

export function checkExpressions(current: Pick<Publication, "expressions" | "retired">, cards: Expression[]) {
  const remaining = new Set(current.expressions);
  equal(remaining.size, current.expressions.length, "Duplicate expression snapshot id");
  for (const e of cards) {
    ok(e.id.startsWith(e.group + "-"), "Wrong group " + e.id);
    ok(remaining.delete(e.id), "Unknown or duplicate expression key " + e.id);
  }
  for (const { id, reason } of current.retired) {
    ok(typeof reason === "string" && reason.trim(), "Missing retirement reason " + id);
    ok(remaining.delete(id), "Invalid expression retirement " + id);
  }
  for (const id of current.expressions) ok(EXPR_ID.test(id) && !CUSTOM_EXPR_ID.test(id), "Invalid built-in key " + id);
  equal(remaining.size, 0, "Missing expression cards: " + [...remaining].join(", "));
}

/** Rebuild the projection from the frozen rows, independently of any ids or aliases in the artifact. */
export function checkAtlas(current: Publication) {
  const ledger = new DrillLedger(parseLedger(current.ledger));
  const expected = structuredClone(current.atlas);
  ledger.publish(expected, current.changes);
  equal(ledger.additions.length, 0, "Unregistered drill " + ledger.additions[0]?.id);
  current.atlas.points.forEach((p, i) => {
    deepStrictEqual(p.drillAliases, expected.points[i].drillAliases, "Wrong aliases on " + p.id);
    p.drills.forEach((d, j) => equal(d.id, expected.points[i].drills[j].id, "Wrong published id for " + d.s));
  });
}

export function checkHistory(base: Publication, current: Publication) {
  ok(current.ledger.startsWith(base.ledger), "The published drill ledger is append-only");
  for (const field of ["changes", "expressions", "retired"] as const) {
    deepStrictEqual(current[field].slice(0, base[field].length), base[field], field + " is append-only");
  }
  const frozen = new Map(parseLedger(current.ledger).map(({ id, key }) => [id, key]));
  for (const p of base.atlas.points) {
    for (const d of p.drills) {
      const id = d.id ?? legacyDrillId(p.id, d);
      ok(id.startsWith(p.id + ":"), "Wrong point " + id);
      deepStrictEqual(frozen.get(id), drillIdentity(d), "Published binding changed " + id);
    }
  }
  checkAtlas(current);
}

function main() {
  const resolved = resolveBase();
  if (!resolved.base) return missingBase(resolved.reason, "进度键只增不改检查");
  const base = resolved.base;
  const atlas = baseFile(base, atlasPath);
  if (atlas === undefined)
    return missingBase(`基准提交 ${base.slice(0, 8)} 缺少 ${atlasPath}`, "进度键只增不改检查");
  const previous = <T>(path: string) => parseBase<T>(baseFile(base, path) ?? "[]", path);
  const current = publication();
  checkHistory({
    atlas: parseBase(atlas, atlasPath),
    ledger: baseFile(base, ledgerPath) ?? "",
    changes: previous(changesPath),
    expressions: previous(exprPath),
    retired: previous(retiredPath),
  }, current);
  checkExpressions(current, EXPRESSIONS);
  console.log("进度键核对通过", base, parseLedger(current.ledger).length, "题", current.expressions.length, "张表达卡");
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
