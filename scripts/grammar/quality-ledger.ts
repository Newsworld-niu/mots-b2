import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GrammarData } from "../../src/lib/grammar.ts";
import { atlasPath, readJson, root } from "./check-base.ts";
import { checkChoices, leaks, validateBudgets, validateHints } from "./declarations.ts";
import {
  compareHistory,
  hitIdentity as identity,
  reviewHistory,
  type Decision,
  type Frozen,
  type ReviewHistoryOptions,
} from "./quality-history.ts";
import { questions } from "./questions.ts";
import { checkSamples, checkSource } from "./samples.ts";
import { inspect, instructions, rules, type Hit } from "./variants.ts";

export { compareHistory, reviewHistory, type Frozen, type ReviewHistoryOptions };
const dir = "data/grammar/checks/";

// Declared in rules.json, the only place that decides which rules just remind.
const advisoryRules = new Set(rules.filter((r) => r.advisory !== undefined).map((r) => r.id));
/** Findings of advisory rules that no register covers: reported for review, never a failure.
 * Entries already registered stay subject to every check of the register. */
export function advisories(actual: Hit[], pending: Frozen[], reviewed: Decision[]) {
  const registered = new Set([...pending, ...reviewed].map(identity));
  return actual.filter((h) => advisoryRules.has(h.rule) && !registered.has(identity(h)));
}
export function describeAdvisories(found: Hit[]) {
  return [
    "提醒项（只提醒、不阻断，须审查核对） " + found.length + " 条",
    ...found.map((h) => ["提醒", h.rule, h.source, h.id, h.direction, h.form].join(" ")),
  ];
}

export function reconcile(actual: Hit[], pending: Frozen[], reviewed: Decision[]) {
  const missing = new Map(actual.map((h) => [identity(h), h]));
  assert.equal(missing.size, actual.length, "duplicate finding");
  const stale: string[] = [];
  const reasons = new Set<string>();
  for (const entry of pending) {
    assert.equal(entry.group, entry.rule, entry.id + " group");
    if (entry.deferred) assert.match(entry.deferred, /^(?:pr\d+|run_[a-z0-9]+)-(?:R\d+|T1-\d+)$/);
    if (!missing.delete(identity(entry))) stale.push(identity(entry));
  }
  for (const entry of reviewed) {
    assert.ok(["invalid-candidate", "inapplicable"].includes(entry.conclusion), entry.id);
    assert.ok(
      !["instruction", "unsupported", "spacing", "hint"].includes(entry.direction),
      "fix the data or supply evidence: " + entry.id,
    );
    checkSource(entry.reference);
    const reason = entry.reason
      .normalize("NFC")
      .toLowerCase()
      .replace(/[\s\p{P}\d]/gu, "");
    assert.ok(
      reason.length >= 16 && new Set(reason).size >= 10 && !reasons.has(reason),
      "missing or repeated reason: " + entry.id,
    );
    assert.doesNotMatch(
      reason,
      /模板|同上|待补|(?:题面|题干|提示|指令).{0,10}(?:排除|限定|要求|限制|指定|不符)|按要求排除|placeholder|todo|instruction/,
      "declare an instruction separately",
    );
    reasons.add(reason);
    if (!missing.delete(identity(entry))) stale.push(identity(entry));
  }
  const advisory = advisories(actual, pending, reviewed);
  for (const h of advisory) missing.delete(identity(h));
  assert.ok(
    !stale.length && !missing.size,
    "stale, duplicate or conflicting: " +
      stale.length +
      " " +
      stale.slice(0, 10).join("\n") +
      "\nunregistered: " +
      missing.size +
      " " +
      [...missing.keys()].slice(0, 10).join("\n") +
      "\n" +
      describeAdvisories(advisory).join("\n"),
  );
  return advisory;
}

export function snapshot() {
  const data = readJson<GrammarData>(atlasPath);
  const bank = questions(data);
  checkSamples(bank);
  checkChoices(bank);
  validateHints(data);
  validateBudgets();
  for (const id of Object.keys(instructions))
    assert.ok(
      bank.some((q) => q.id === id),
      "stale instruction: " + id,
    );
  const hits: Hit[] = [];
  const unknown: string[] = [];
  let eligible = 0,
    analyzed = 0;
  for (const q of bank) {
    const result = inspect(q);
    if (result.eligible) {
      eligible++;
      if (result.analyzed) analyzed++;
      else unknown.push(q.id);
    }
    hits.push(...result.hits);
    for (const form of leaks(q))
      hits.push({
        source: q.source,
        id: q.id,
        kind: q.kind,
        rule: "hint",
        version: 1,
        direction: "hint",
        form,
        fingerprint: q.fingerprint,
      });
  }
  return { hits, unknown, eligible, analyzed };
}
function registers() {
  const pending = readJson<Frozen[]>(dir + "frozen.json");
  const reviewed = readJson<Decision[]>(dir + "decisions.json");
  assert.ok(Array.isArray(pending) && Array.isArray(reviewed));
  return { pending, reviewed };
}
export function verify(report: Pick<ReturnType<typeof snapshot>, "hits">) {
  const { pending, reviewed } = registers();
  const advisory = reconcile(report.hits, pending, reviewed);
  return { pending: pending.length, reviewed: reviewed.length, advisory };
}
/** The written report: every finding says whether it only reminds. */
export function variantReport(result: ReturnType<typeof snapshot>) {
  const { pending, reviewed } = registers();
  const advisory = new Set(advisories(result.hits, pending, reviewed));
  return { ...result, hits: result.hits.map((h) => ({ ...h, advisory: advisory.has(h) })) };
}

export function reportVariants() {
  const result = variantReport(snapshot());
  const output = resolve(root, "output");
  mkdirSync(output, { recursive: true });
  writeFileSync(resolve(output, "grammar-variants.json"), JSON.stringify(result, null, 2) + "\n");
  const hints = readJson<GrammarData>(atlasPath).points.flatMap((p) =>
    p.drills.flatMap((d) =>
      [d.h, d.y, ...(d.k === "c" ? Object.values(d.e ?? {}) : [])]
        .filter((text) => /绝不|一律|只能|总是|必须|永远|绝对/.test(text))
        .map((text) => ({ id: d.id, text })),
    ),
  );
  writeFileSync(resolve(output, "grammar-wording.json"), JSON.stringify(hints, null, 2) + "\n");
  console.log(
    "analyzed",
    result.analyzed,
    "/",
    result.eligible,
    "unknown",
    result.unknown.length,
    "see output/grammar-variants.json",
  );
  const counts = new Map<string, number>();
  for (const h of result.hits) {
    const key = [h.rule, h.source, h.direction].join(" ");
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  for (const key of [...counts.keys()].sort()) console.log(key, counts.get(key));
  // Printed before the comparison, so a blocking finding does not hide them.
  for (const line of describeAdvisories(result.hits.filter((h) => h.advisory))) console.log(line);
  const { pending, reviewed, advisory } = verify(result);
  console.log("hits", result.hits.length, { pending, reviewed, advisory: advisory.length });
}
