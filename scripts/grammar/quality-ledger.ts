import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import type { GrammarData } from "../../src/lib/grammar.ts";
import { atlasPath, baseFile, parseBase, readJson, root } from "./check-base.ts";
import {
  checkChoices,
  leaks,
  relaxations,
  validateBudgets,
  validateHints,
  type Budget,
  type HintPolicy,
  hints,
} from "./declarations.ts";
import { questions } from "./questions.ts";
import { checkSamples, checkSource } from "./samples.ts";
import { inspect, instructions, rules, type Hit } from "./variants.ts";

export interface Frozen extends Hit {
  group: string;
  deferred?: string;
}
interface Decision extends Hit {
  conclusion: "invalid-candidate" | "inapplicable";
  reason: string;
  reference: string;
}
const dir = "data/grammar/checks/";
function identity(h: Hit) {
  return JSON.stringify([h.source, h.id, h.kind, h.rule, h.version, h.direction, h.form, h.fingerprint]);
}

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

export function compareHistory(previous: Frozen[] | undefined, pending: Frozen[]) {
  if (previous === undefined) return;
  const available = new Set(previous.map(identity));
  for (const entry of pending)
    assert.ok(available.delete(identity(entry)), "new or revived frozen item: " + identity(entry));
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

const STRUCTURED_CHECK_FILES: readonly {
  name: string;
  extract: (parsed: unknown, path: string) => Map<string, unknown>;
}[] = [
  { name: "rules.json", extract: (v, p) => indexArray(v, p, (x) => fieldString(x, "id")) },
  { name: "instruction-cues.json", extract: (v, p) => indexArray(v, p, (x) => fieldString(x, "cue")) },
  { name: "instructions.json", extract: (v, p) => indexRecord(v, p) },
  {
    name: "choice-guards.json",
    extract: (v, p) =>
      indexArray(v, p, (x) =>
        [fieldString(x, "point"), fieldString(x, "tag"), fieldString(x, "form")].filter(Boolean).join(" / "),
      ),
  },
  { name: "samples.json", extract: (v, p) => indexArray(v, p, (x) => fieldString(x, "id")) },
];

const HANDLED_CHECK_FILES = new Set([
  "frozen.json",
  "decisions.json",
  "budgets.json",
  "hints.json",
  ...STRUCTURED_CHECK_FILES.map((f) => f.name),
]);

function fieldString(item: unknown, field: string): string {
  if (item && typeof item === "object" && field in item) {
    const val = (item as Record<string, unknown>)[field];
    if (typeof val === "string") return val;
  }
  return "";
}

function indexArray(parsed: unknown, path: string, keyOf: (item: unknown) => string): Map<string, unknown> {
  assert.ok(Array.isArray(parsed), "检查数据应为数组: " + path);
  const map = new Map<string, unknown>();
  const seen = new Map<string, number>();
  for (const item of parsed) {
    const baseKey = keyOf(item) || JSON.stringify(item);
    const count = (seen.get(baseKey) ?? 0) + 1;
    seen.set(baseKey, count);
    const key = count === 1 ? baseKey : `${baseKey}#${count}`;
    map.set(key, item);
  }
  return map;
}

function indexRecord(parsed: unknown, path: string): Map<string, unknown> {
  assert.ok(parsed && typeof parsed === "object" && !Array.isArray(parsed), "检查数据应为对象: " + path);
  return new Map(Object.entries(parsed as Record<string, unknown>));
}

function changedFields(before: unknown, after: unknown): string[] {
  if (!before || !after || typeof before !== "object" || typeof after !== "object" || Array.isArray(before) || Array.isArray(after)) {
    return [];
  }
  const left = before as Record<string, unknown>;
  const right = after as Record<string, unknown>;
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].filter((k) => JSON.stringify(left[k]) !== JSON.stringify(right[k])).sort();
}

function listWorkingCheckFiles(cwd: string): string[] {
  const baseAbs = resolve(cwd, dir);
  if (!existsSync(baseAbs)) return [];
  const found: string[] = [];
  const walk = (absDir: string, relPrefix: string) => {
    for (const ent of readdirSync(absDir, { withFileTypes: true })) {
      const nextRel = posix.join(relPrefix, ent.name);
      const nextAbs = resolve(absDir, ent.name);
      if (ent.isDirectory()) walk(nextAbs, nextRel);
      else if (ent.isFile()) found.push(nextRel);
    }
  };
  walk(baseAbs, dir.slice(0, -1));
  return found.sort();
}

function listBaseCheckFiles(base: string, cwd: string): string[] {
  const out = execFileSync("git", ["ls-tree", "-r", "--name-only", base, "--", dir.slice(0, -1)], {
    cwd,
    encoding: "utf8",
  }).trim();
  return out ? out.split(/\r?\n/).filter(Boolean).sort() : [];
}

export interface ReviewHistoryOptions {
  cwd?: string;
  log?: (...args: unknown[]) => void;
}

export function reviewHistory(base: string, options: ReviewHistoryOptions = {}) {
  const cwd = options.cwd ?? root;
  const log = options.log ?? console.log;
  const readLocalText = (relPath: string): string | undefined => {
    const abs = resolve(cwd, relPath);
    return existsSync(abs) ? readFileSync(abs, "utf8") : undefined;
  };
  const readLocalJson = <T>(relPath: string): T => JSON.parse(readFileSync(resolve(cwd, relPath), "utf8"));
  function previous<T>(name: string) {
    const path = dir + name + ".json";
    const text = baseFile(base, path, cwd);
    return text === undefined ? undefined : parseBase<T[]>(text, path);
  }
  const frozen = previous<Frozen>("frozen");
  if (frozen === undefined) log("首次引入存量台账，核对当前快照");
  compareHistory(frozen, readLocalJson<Frozen[]>(dir + "frozen.json"));
  const prior = new Set((previous<Decision>("decisions") ?? []).map((d) => JSON.stringify(d)));
  const added = readLocalJson<Decision[]>(dir + "decisions.json").filter((d) => !prior.has(JSON.stringify(d)));
  log("新增或变更裁决，须 T3 核对", added.length);
  for (const d of added) log(JSON.stringify(d));
  const currentBudgets = readLocalJson<Budget[]>(dir + "budgets.json");
  for (const note of relaxations(previous<Budget>("budgets") ?? [], currentBudgets)) log("题量或比例放宽", note);
  const currentHints = existsSync(resolve(cwd, dir + "hints.json"))
    ? readLocalJson<HintPolicy[]>(dir + "hints.json")
    : hints;
  for (const old of previous<HintPolicy>("hints") ?? []) {
    const current = currentHints.find((h) => h.point === old.point);
    for (const field of ["tense", "choices"] as const)
      for (const tag of current?.[field] ?? [])
        if (!old[field].includes(tag)) log("提示授权增加", old.point, tag, field);
  }

  let changedCheckFiles = 0;
  for (const spec of STRUCTURED_CHECK_FILES) {
    const relPath = dir + spec.name;
    const baseText = baseFile(base, relPath, cwd);
    const curText = readLocalText(relPath);
    const baseEntries = baseText === undefined ? new Map<string, unknown>() : spec.extract(parseBase(baseText, relPath), relPath);
    const curEntries = curText === undefined ? new Map<string, unknown>() : spec.extract(JSON.parse(curText), relPath);
    const addedKeys: string[] = [];
    const modifiedEntries: { key: string; fields: string[] }[] = [];
    const removedKeys: string[] = [];
    for (const [key, val] of curEntries) {
      if (!baseEntries.has(key)) addedKeys.push(key);
      else {
        const oldVal = baseEntries.get(key);
        if (JSON.stringify(oldVal) !== JSON.stringify(val)) {
          modifiedEntries.push({ key, fields: changedFields(oldVal, val) });
        }
      }
    }
    for (const key of baseEntries.keys()) {
      if (!curEntries.has(key)) removedKeys.push(key);
    }
    const fileStatus =
      baseText === undefined && curText !== undefined
        ? "（新增文件）"
        : baseText !== undefined && curText === undefined
          ? "（删除文件）"
          : "";
    if (addedKeys.length || modifiedEntries.length || removedKeys.length || fileStatus) {
      changedCheckFiles++;
      log(
        `检查数据变更 ${spec.name}${fileStatus}：新增 ${addedKeys.length} / 修改 ${modifiedEntries.length} / 删除 ${removedKeys.length}`,
      );
      for (const key of addedKeys) log(`  新增 ${key}`);
      for (const { key, fields } of modifiedEntries) {
        log(`  修改 ${key}${fields.length ? `（${fields.join(", ")}）` : ""}`);
      }
      for (const key of removedKeys) log(`  删除 ${key}`);
    }
  }

  const allOtherFiles = new Set([
    ...listBaseCheckFiles(base, cwd),
    ...listWorkingCheckFiles(cwd),
  ]);
  for (const relPath of [...allOtherFiles].sort()) {
    const name = relPath.startsWith(dir) ? relPath.slice(dir.length) : relPath;
    if (HANDLED_CHECK_FILES.has(name)) continue;
    const baseText = baseFile(base, relPath, cwd);
    const curText = readLocalText(relPath);
    if (relPath.endsWith(".json")) {
      if (baseText !== undefined) parseBase(baseText, relPath);
      if (curText !== undefined) JSON.parse(curText);
    }
    if (baseText === undefined && curText !== undefined) {
      changedCheckFiles++;
      log(`其他检查数据变更 ${relPath}：新增`);
    } else if (baseText !== undefined && curText === undefined) {
      changedCheckFiles++;
      log(`其他检查数据变更 ${relPath}：删除`);
    } else if (baseText !== curText) {
      changedCheckFiles++;
      log(`其他检查数据变更 ${relPath}：修改`);
    }
  }
  log("检查数据变更文件数，须 T3 核对", changedCheckFiles);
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
