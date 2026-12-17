import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { atlasQuestion } from "./questions.ts";
import { inspect, rules, type Hit } from "./variants.ts";
import { checkBudget, leaks, relaxations } from "./declarations.ts";
import {
  compareHistory,
  describeAdvisories,
  reconcile,
  reviewHistory,
  snapshot,
  variantReport,
  verify,
  type Frozen,
} from "./quality-ledger.ts";
import { readJson, root } from "./check-base.ts";

const make = (h: string) =>
  atlasQuestion("test", {
    id: "test:a",
    k: "t",
    s: "Avant que tu partes.",
    b: [13, 19],
    a: ["partes"],
    g: "rule",
    h,
    y: "",
    z: "",
  });
const old = inspect(make("partir")).hits;
const current = inspect(make("partir！")).hits;
const frozen = old.map((h) => ({ ...h, group: h.rule }));
const decisions = old.map((h) => ({
  ...h,
  conclusion: "invalid-candidate" as const,
  reason: "测试用裁决，省略赘词的限制需要结合完整题面核查。",
  reference: "run_3e3b25-R18",
}));

test("registration is exact and changing just a hint invalidates both kinds of decision", () => {
  assert.equal(old.length, 1);
  reconcile(old, frozen, []);
  reconcile(old, [], decisions);
  assert.throws(() => reconcile(current, frozen, []));
  assert.throws(() => reconcile(current, [], decisions));
  assert.throws(() => reconcile([], frozen, []));
  assert.throws(() => reconcile(old, frozen, decisions));
  assert.throws(() => reconcile(old, [...frozen, ...frozen], []));
  assert.throws(() =>
    reconcile(
      old,
      [],
      decisions.map((d) => ({ ...d, reason: "正确" })),
    ),
  );
  assert.throws(() =>
    reconcile(
      old,
      [],
      decisions.map((d) => ({ ...d, reason: "该答案被题面指令排除，不是本题合适的正确选项。" })),
    ),
  );
});
test("initial introduction is explicit, no resurrection or substitution on later branches", () => {
  compareHistory(undefined, frozen);
  compareHistory(frozen, []);
  assert.throws(() => compareHistory([], frozen));
  assert.throws(() =>
    compareHistory(
      frozen,
      current.map((h) => ({ ...h, group: h.rule })),
    ),
  );
});
test("form practice can explicitly name a tense, discrimination cannot", () => {
  const q = make("用虚拟式，选 parte 或 partes");
  const policy = { point: q.point, tags: ["rule"], tense: [], choices: [] };
  assert.deepEqual(leaks(q, policy), ["tense", "choices"]);
  assert.deepEqual(leaks(make("用虚拟式"), { ...policy, tense: ["rule"] }), []);
  assert.throws(() => leaks(q, { ...policy, tags: [] }));
});
test("changes in exercise count or proportion must be visible", () => {
  const b = {
    file: "x",
    point: "p",
    min: 1,
    max: 2,
    minCorrect: 0,
    maxCorrect: 0.5,
    reason: "原句正确题不超过本批改错题的一半。",
  };
  assert.throws(() => checkBudget(b, [{ k: "f", r: [] }]));
  assert.throws(() => checkBudget(b, [{}, {}, {}]));
  assert.throws(() => relaxations([b], [{ ...b, max: 3 }]));
  assert.equal(relaxations([b], [{ ...b, max: 3, reason: "增加一题用于辨析原句正确的情况。" }]).length, 1);
});
// 识别题数固定下限（起点 2880，每批按实际识别题数抬高、只升不降；低于既有下限按阻塞排查）。
const MIN_ANALYZED_QUESTIONS = 2979;
test("all three banks match the current review register without git or a language service", () => {
  const report = snapshot();
  verify(report);
  assert.ok(
    report.analyzed >= MIN_ANALYZED_QUESTIONS,
    `morphology/variant analyzed count regressed: actual ${report.analyzed} < min ${MIN_ANALYZED_QUESTIONS} (eligible ${report.eligible})`,
  );
});

// What the four advisory rules do with a finding nobody has registered. Every
// other check keeps failing on one, and so does each register entry.
const advisoryIds = ["agreement", "future", "ne", "superlative"];
const cloze = (s: string, answer: string) => {
  const start = s.indexOf(answer);
  return atlasQuestion("test", {
    id: "test:advisory",
    k: "t",
    s,
    b: [start, start + answer.length],
    a: [answer],
    g: "rule",
    h: "",
    y: "",
    z: "",
  });
};
const fresh: Record<string, { hits: Hit[]; form: string }> = {
  superlative: { hits: inspect(cloze("C'est le meilleur film que je connais.", "connais")).hits, form: "connaisse" },
  future: { hits: inspect(cloze("Quand tu finiras ce livre, tu me le rendras.", "finiras")).hits, form: "auras fini" },
  ne: { hits: inspect(cloze("Avant que tu partes, appelle-moi.", "partes")).hits, form: "ne partes" },
  agreement: { hits: inspect(cloze("Je suis partie tôt.", "suis partie")).hits, form: "suis parti" },
};
const unregistered = (rule: string, direction: Hit["direction"]): Hit => ({ ...old[0], rule, direction, form: "nouveau" });
const blocking = [
  ...rules.filter((r) => !advisoryIds.includes(r.id)).map((r) => unregistered(r.id, "missing")),
  unregistered("evidence", "unsupported"),
  unregistered("instruction", "instruction"),
  unregistered("punctuation", "spacing"),
  unregistered("hint", "hint"),
];
const bank = snapshot();
const withHits = (...hits: Hit[]) => ({ ...bank, hits: [...bank.hits, ...hits] });

test("exactly four rules only remind, each with a written reason", () => {
  // Extending this list loosens the gate and needs its own review.
  const declared = rules.filter((r) => r.advisory !== undefined);
  assert.deepEqual(declared.map((r) => r.id).sort(), advisoryIds);
  assert.equal(new Set(declared.map((r) => r.advisory)).size, advisoryIds.length);
  assert.equal(blocking.length, rules.length - advisoryIds.length + 4);
});
for (const rule of advisoryIds)
  test("an unregistered finding is reported without failing · " + rule, () => {
    const { hits, form } = fresh[rule];
    assert.deepEqual(hits.map((h) => [h.rule, h.form]), [[rule, form]]);
    assert.deepEqual(reconcile(hits, [], []), hits);
    assert.deepEqual(verify(withHits(...hits)).advisory, hits);
    // A repeated finding is still an error of the checks themselves.
    assert.throws(() => verify(withHits(...hits, ...hits)), /duplicate finding/);
  });
for (const hit of blocking)
  test("an unregistered finding still fails, alone or beside a reminder · " + hit.rule, () => {
    assert.throws(() => reconcile([hit], [], []), /unregistered: 1 /);
    assert.throws(() => verify(withHits(hit)), /unregistered: 1 /);
    const reminder = fresh.superlative.hits[0];
    assert.throws(
      () => verify(withHits(reminder, hit)),
      (e: Error) =>
        e.message.includes("unregistered: 1 ") &&
        e.message.includes(JSON.stringify(hit.rule)) &&
        describeAdvisories([reminder]).every((line) => e.message.includes(line)),
    );
  });
for (const rule of advisoryIds)
  test("registered findings of an advisory rule stay under the register · " + rule, () => {
    const pending = readJson<Frozen[]>("data/grammar/checks/frozen.json").filter((h) => h.rule === rule);
    assert.ok(pending.length);
    for (const entry of pending) {
      const gone = bank.hits.filter((h) => !(h.rule === rule && h.id === entry.id && h.form === entry.form));
      assert.ok(gone.length < bank.hits.length);
      assert.throws(() => verify({ hits: gone }), /stale, duplicate or conflicting: [1-9]/);
    }
    // A changed question leaves a stale entry, the new finding cannot replace it.
    const changed = bank.hits.map((h) => (h.rule === rule ? { ...h, fingerprint: "changed" } : h));
    assert.throws(() => verify({ hits: changed }), /stale, duplicate or conflicting: [1-9]/);
    const added = fresh[rule].hits.map((h) => ({ ...h, group: h.rule }));
    assert.throws(() => compareHistory(pending, [...pending, ...added]), /new or revived/);
    assert.deepEqual(reconcile(added, added, []), []);
  });
test("the report lists every reminder and marks it in the written file, zero included", () => {
  assert.match(describeAdvisories([]).join("\n"), / 0 条$/);
  const many = Array.from({ length: 25 }, (_, i) => ({ ...fresh.ne.hits[0], id: "test:many" + i }));
  const lines = describeAdvisories(many);
  assert.match(lines[0], / 25 条$/);
  for (const h of many)
    assert.ok(lines.some((l) => l.endsWith([h.rule, h.source, h.id, h.direction, h.form].join(" "))), h.id);
  const report = variantReport(withHits(...many, blocking[0]));
  assert.deepEqual(
    report.hits.filter((h) => h.advisory).map((h) => h.id),
    many.map((h) => h.id),
  );
});

test("reviewHistory lists additions, modifications, and removals across all check data files without failing, and rejects corrupt base JSON", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quality-ledger-history-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checksDir = join(dir, "data/grammar/checks");
  mkdirSync(checksDir, { recursive: true });
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) {
    delete env[key];
  }
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (name: string, content: unknown) =>
    writeFileSync(join(checksDir, name), typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);
  put("frozen.json", []);
  put("decisions.json", []);
  put("budgets.json", []);
  put("hints.json", []);
  put("rules.json", [
    { id: "r-keep", version: 1, trigger: "a", generate: "mood", source: "s" },
    { id: "r-mod", version: 1, trigger: "b", generate: "mood", source: "s" },
    { id: "r-del", version: 1, trigger: "c", generate: "mood", source: "s" },
  ]);
  put("instruction-cues.json", [
    { cue: "cue-mod", tense: "fut", source: "s" },
    { cue: "cue-del", tense: "subj", source: "s" },
  ]);
  put("instructions.json", {
    "p:mod": { cue: "old", starts: "A", source: "s" },
    "p:del": { cue: "del", starts: "B", source: "s" },
  });
  put("choice-guards.json", [
    { point: "p1", tag: "t1", form: "^a$", source: "s" },
    { point: "p1", tag: "t2", form: "^b$", source: "s" },
  ]);
  put("samples.json", [
    { id: "s:mod", kind: "t", stem: "x", right: ["a"], wrong: ["b"], source: "s" },
    { id: "s:del", kind: "t", stem: "y", right: ["c"], wrong: ["d"], source: "s" },
  ]);
  put("syntax.json", { verbs: ["aller"] });
  put("obsolete.json", { old: true });
  git(["add", "."]);
  git(["commit", "-m", "base"]);
  const base = git(["rev-parse", "HEAD"]);

  // Now modify, add, and delete entries across all 5 structured check files + other check files
  put("rules.json", [
    { id: "r-keep", version: 1, trigger: "a", generate: "mood", source: "s" },
    { id: "r-mod", version: 2, trigger: "b2", generate: "mood", source: "s" },
    { id: "r-add", version: 1, trigger: "d", generate: "mood", source: "s" },
  ]);
  put("instruction-cues.json", [
    { cue: "cue-mod", tense: "cond", source: "s" },
    { cue: "cue-add", tense: "fut", source: "s" },
  ]);
  put("instructions.json", {
    "p:mod": { cue: "new", starts: "A", source: "s" },
    "p:add": { cue: "add", starts: "C", source: "s" },
  });
  put("choice-guards.json", [
    { point: "p1", tag: "t1", form: "^a$", allOptions: true, source: "s" },
    { point: "p2", tag: "t3", form: "^c$", source: "s" },
  ]);
  put("samples.json", [
    { id: "s:mod", kind: "t", stem: "x", right: ["a", "a2"], wrong: ["b"], source: "s" },
    { id: "s:add", kind: "t", stem: "z", right: ["e"], wrong: ["f"], source: "s" },
  ]);
  put("syntax.json", { verbs: ["aller", "venir"] });
  put("future-check.json", { enabled: true });
  rmSync(join(checksDir, "obsolete.json"));

  const lines: string[] = [];
  reviewHistory(base, {
    cwd: dir,
    log: (...args) => lines.push(args.map(String).join(" ")),
  });
  const output = lines.join("\n");
  for (const needle of [
    "rules.json",
    "r-add",
    "r-mod",
    "r-del",
    "instruction-cues.json",
    "cue-add",
    "cue-mod",
    "cue-del",
    "instructions.json",
    "p:add",
    "p:mod",
    "p:del",
    "choice-guards.json",
    "p2",
    "t1",
    "t2",
    "samples.json",
    "s:add",
    "s:mod",
    "s:del",
    "syntax.json",
    "future-check.json",
    "obsolete.json",
  ]) {
    assert.ok(output.includes(needle), `expected reviewHistory output to include ${needle}, got:\n${output}`);
  }
  assert.ok(!output.includes("r-keep"), "unchanged entries should not be reported as changed");

  // Corrupt base JSON must still throw
  put("rules.json", "{corrupt json");
  git(["add", "data/grammar/checks/rules.json"]);
  git(["commit", "-m", "corrupt-base"]);
  const corruptBase = git(["rev-parse", "HEAD"]);
  put("rules.json", []);
  assert.throws(
    () =>
      reviewHistory(corruptBase, {
        cwd: dir,
        log: () => {},
      }),
    /解析基准失败/,
  );
});

test("reviewHistory handles non-ASCII (Chinese) check paths for no-diff, add, modify, delete, and corrupt base", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quality-ledger-utf8-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const checksDir = join(dir, "data/grammar/checks");
  mkdirSync(checksDir, { recursive: true });
  const env = { ...process.env };
  for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) {
    delete env[key];
  }
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (name: string, content: unknown) =>
    writeFileSync(join(checksDir, name), typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);
  // Force git's default path quoting on to verify -z avoids octal escaping.
  git(["config", "core.quotePath", "true"]);
  for (const f of ["frozen.json", "decisions.json", "budgets.json", "hints.json", "rules.json", "instruction-cues.json", "choice-guards.json", "samples.json"]) {
    put(f, []);
  }
  put("instructions.json", {});
  put("不变规则.json", { keep: true });
  put("待改规则.json", { v: 1 });
  put("规则.json", { remove: true });
  git(["add", "."]);
  git(["commit", "-m", "base-utf8"]);
  const base = git(["rev-parse", "HEAD"]);

  // 1. No diff on Chinese paths -> 0 changed files
  const cleanLines: string[] = [];
  reviewHistory(base, { cwd: dir, log: (...args) => cleanLines.push(args.map(String).join(" ")) });
  assert.ok(cleanLines.some((l) => l.includes("检查数据变更文件数，须 T3 核对 0")), cleanLines.join("\n"));

  // 2. Add, modify, and delete Chinese check paths while keeping one unchanged
  put("新增规则.json", { added: true });
  put("待改规则.json", { v: 2 });
  rmSync(join(checksDir, "规则.json"));

  const diffLines: string[] = [];
  reviewHistory(base, { cwd: dir, log: (...args) => diffLines.push(args.map(String).join(" ")) });
  const diffOut = diffLines.join("\n");
  assert.ok(diffOut.includes("其他检查数据变更 data/grammar/checks/新增规则.json：新增"), diffOut);
  assert.ok(diffOut.includes("其他检查数据变更 data/grammar/checks/待改规则.json：修改"), diffOut);
  assert.ok(diffOut.includes("其他检查数据变更 data/grammar/checks/规则.json：删除"), diffOut);
  assert.ok(!diffOut.includes("不变规则.json"), diffOut);
  assert.ok(diffOut.includes("检查数据变更文件数，须 T3 核对 3"), diffOut);

  // 3. Corrupt JSON under a Chinese path in base must still fail explicitly
  put("损坏规则.json", "{not valid json");
  git(["add", "data/grammar/checks/损坏规则.json"]);
  git(["commit", "-m", "corrupt-utf8-base"]);
  const corruptBase = git(["rev-parse", "HEAD"]);
  rmSync(join(checksDir, "损坏规则.json"));
  assert.throws(
    () => reviewHistory(corruptBase, { cwd: dir, log: () => {} }),
    /解析基准失败.*损坏规则\.json/,
  );
});

test("real quality-cli history entrypoint reports whole-file deletions of all five structured check files while variants still requires them", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "quality-cli-enoent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deletedFiles = [
    "rules.json",
    "instruction-cues.json",
    "instructions.json",
    "choice-guards.json",
    "samples.json",
  ];
  const preload = join(dir, "simulate-deleted.cjs");
  writeFileSync(
    preload,
    `const fs = require("node:fs");
const mod = require("node:module");
const targets = new Set(${JSON.stringify(deletedFiles.map((f) => "data/grammar/checks/" + f))});
const matches = (p) => {
  const s = String(p).replaceAll("\\\\", "/");
  for (const t of targets) if (s.endsWith("/" + t) || s === t) return true;
  return false;
};
const origRead = fs.readFileSync;
const origExists = fs.existsSync;
fs.readFileSync = function(p, ...rest) {
  if (matches(p)) {
    const err = new Error("ENOENT: no such file or directory, open " + p);
    err.code = "ENOENT";
    throw err;
  }
  return origRead.call(this, p, ...rest);
};
fs.existsSync = function(p) {
  if (matches(p)) return false;
  return origExists.call(this, p);
};
mod.syncBuiltinESMExports();
`,
    "utf8",
  );

  const headSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
  const cliEnv: NodeJS.ProcessEnv = { ...process.env, REVIEW_GATE_BASE: headSha };
  delete cliEnv.GITHUB_ACTIONS;

  // Run the real CLI history entrypoint: must succeed and list every deleted structured check file.
  const historyRun = spawnSync(
    process.execPath,
    ["--require", preload, "--import", "tsx", "scripts/grammar/quality-cli.ts", "history"],
    { cwd: root, env: cliEnv, encoding: "utf8" },
  );
  assert.equal(historyRun.error, undefined);
  assert.equal(historyRun.status, 0, `expected exit 0 from quality-cli history, stderr:\n${historyRun.stderr}`);
  for (const name of deletedFiles) {
    assert.ok(
      historyRun.stdout.includes(`检查数据变更 ${name}（删除文件）：新增 0 / 修改 0 / 删除`),
      `expected ${name} deletion in history output, got:\n${historyRun.stdout}`,
    );
  }
  assert.ok(
    historyRun.stdout.includes("检查数据变更文件数，须 T3 核对 5"),
    `expected 5 changed check files, got:\n${historyRun.stdout}`,
  );

  // Run the real CLI variants entrypoint under the same deletion: must still fail on missing rules/check data.
  const variantsRun = spawnSync(
    process.execPath,
    ["--require", preload, "--import", "tsx", "scripts/grammar/quality-cli.ts", "variants", "--report"],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(variantsRun.error, undefined);
  assert.notEqual(variantsRun.status, 0, "variants --report must still fail when required check files are missing");
  assert.match(variantsRun.stderr, /ENOENT/);
});
