import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import { baseFile, parseBase, root } from "./check-base.ts";
import type { Hit } from "./variants.ts";

export interface HintPolicy {
  point: string;
  tags: string[];
  tense: string[];
  choices: string[];
}

export interface Budget {
  file: string;
  point: string;
  min: number;
  max: number;
  minCorrect: number;
  maxCorrect: number;
  reason: string;
}

export interface Frozen extends Hit {
  group: string;
  deferred?: string;
}

export interface Decision extends Hit {
  conclusion: "invalid-candidate" | "inapplicable";
  reason: string;
  reference: string;
}

const dir = "data/grammar/checks/";

export function hitIdentity(h: Hit) {
  return JSON.stringify([h.source, h.id, h.kind, h.rule, h.version, h.direction, h.form, h.fingerprint]);
}

export function compareHistory(previous: Frozen[] | undefined, pending: Frozen[]) {
  if (previous === undefined) return;
  const available = new Set(previous.map(hitIdentity));
  for (const entry of pending)
    assert.ok(available.delete(hitIdentity(entry)), "new or revived frozen item: " + hitIdentity(entry));
}

const budgetKey = (b: Budget) => b.file + "/" + b.point;

export function compareBudgetRelaxations(previous: Budget[], current: Budget[]) {
  const notes: string[] = [];
  for (const old of previous) {
    const key = budgetKey(old);
    const b = current.find((x) => budgetKey(x) === key);
    if (!b) notes.push("removed " + key);
    else if (old.min > b.min || old.max < b.max || old.minCorrect > b.minCorrect || old.maxCorrect < b.maxCorrect) {
      notes.push(JSON.stringify({ old, b }));
      assert.notEqual(b.reason.trim(), old.reason.trim(), "explain relaxed budget: " + key);
    }
  }
  return notes;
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
  if (
    !before ||
    !after ||
    typeof before !== "object" ||
    typeof after !== "object" ||
    Array.isArray(before) ||
    Array.isArray(after)
  ) {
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
  // -z disables path quoting/escaping and terminates entries with NUL so non-ASCII paths round-trip verbatim.
  const out = execFileSync("git", ["ls-tree", "-r", "-z", "--name-only", base, "--", dir.slice(0, -1)], {
    cwd,
    encoding: "utf8",
  });
  return out ? out.split("\0").filter(Boolean).sort() : [];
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
  for (const note of compareBudgetRelaxations(previous<Budget>("budgets") ?? [], currentBudgets))
    log("题量或比例放宽", note);
  const currentHints = existsSync(resolve(cwd, dir + "hints.json"))
    ? readLocalJson<HintPolicy[]>(dir + "hints.json")
    : [];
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
    const baseEntries =
      baseText === undefined ? new Map<string, unknown>() : spec.extract(parseBase(baseText, relPath), relPath);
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

  const allOtherFiles = new Set([...listBaseCheckFiles(base, cwd), ...listWorkingCheckFiles(cwd)]);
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
