import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { baseEnvVar, resolveBase, root } from "./check-base.ts";
import {
  aggregate,
  aggregateAsync,
  createExcerptCollector,
  formatFailureExcerpts,
  reviewContext,
  runCapturedStep,
  type Task,
  type Context,
} from "./review-gate.ts";

function simulate(context: Context, codes: Partial<Record<Task, number>> = {}) {
  const calls: Task[] = [];
  const result = aggregate(context, (name) => {
    calls.push(name);
    return codes[name] ?? 0;
  });
  for (const row of result.rows) if (row.status === "skipped") assert.ok(row.reason);
  return { ...result, calls };
}
const local = { actions: false, base: "HEAD", atlasChanged: true };

test("HEAD equal to merge-base still checks a changed working tree, only an empty diff skips C1", () => {
  const changed = reviewContext("HEAD", "previous", "working", { CI: "1" });
  assert.deepEqual(changed, local);
  assert.ok(simulate(changed).calls.includes("C1"));
  const empty = simulate(reviewContext("HEAD", "previous", "previous", {}));
  assert.ok(!empty.calls.includes("C1"));
  assert.ok(empty.calls.includes("progress"));
  assert.ok(empty.calls.includes("LT"));
});

test("missing history is visible and fatal locally, Actions still runs all snapshot and LT configuration checks", () => {
  const missing = { ...local, base: undefined };
  assert.deepEqual(reviewContext(undefined, undefined, "working", { GITHUB_ACTIONS: "false" }), missing);
  assert.deepEqual(reviewContext("HEAD", undefined, "working", { GITHUB_ACTIONS: "false" }), {
    ...local,
    atlasMissingReason: "基准提交 HEAD 缺少 public/atlas/grammar.json",
  });
  assert.deepEqual(reviewContext(undefined, undefined, "working", { GITHUB_ACTIONS: "true" }), {
    ...missing,
    actions: true,
  });
  assert.equal(simulate(missing).exit, 1);
  const ci = simulate({ ...missing, actions: true });
  assert.equal(ci.exit, 0);
  assert.deepEqual(ci.calls, ["build", "variants", "LT config"]);
  assert.equal(ci.rows.find((row) => row.name === "history")?.status, "skipped");
});
test("only GitHub Actions skips service, config failures still block, a correctness failure wins over infra", () => {
  const ci = { ...local, actions: true };
  assert.equal(simulate(ci, { "LT config": 1 }).exit, 1);
  const skipped = simulate(ci, { LT: 3 });
  assert.equal(skipped.exit, 0);
  assert.equal(skipped.rows.find((r) => r.name === "LT")?.status, "skipped");
  const infra = simulate(local, { LT: 3 });
  assert.equal(infra.exit, 3);
  assert.equal(infra.rows.find((r) => r.name === "LT")?.status, "infra");
  assert.equal(simulate(local, { LT: 3, progress: 1 }).exit, 1);
  assert.equal(simulate(local, { build: 3, history: 1 }).exit, 1);
});

test("Actions missing base propagates specific reason to every skipped check and annotates LT config", () => {
  const reason = "REVIEW_GATE_BASE 为全零 SHA（首次推送或新建分支，无推送前提交）";
  const ctx = reviewContext(undefined, undefined, "working", { GITHUB_ACTIONS: "true" }, reason);
  assert.equal(ctx.base, undefined);
  assert.equal(ctx.baseReason, reason);
  const result = simulate(ctx);
  assert.equal(result.exit, 0);
  assert.deepEqual(result.calls, ["build", "variants", "LT config"]);
  for (const name of ["progress", "C1", "history"] as const) {
    const row = result.rows.find((r) => r.name === name);
    assert.equal(row?.status, "skipped");
    assert.equal(row?.reason, reason);
  }
  const ltConfig = result.rows.find((r) => r.name === "LT config");
  assert.equal(ltConfig?.status, "pass");
  assert.match(ltConfig?.reason ?? "", /跳过基线只减校验/);
  assert.ok(ltConfig?.reason?.includes(reason));
  const lt = result.rows.find((r) => r.name === "LT");
  assert.equal(lt?.status, "skipped");
  assert.ok(lt?.reason);

  const failedConfig = simulate(ctx, { "LT config": 1 });
  assert.equal(failedConfig.exit, 1);
  assert.equal(failedConfig.rows.find((r) => r.name === "LT config")?.status, "fail");
  assert.equal(failedConfig.rows.find((r) => r.name === "LT config")?.reason, undefined);
});

test("local missing base fails diff checks with specific reason, valid Actions base runs all diff checks cleanly", () => {
  const reason = "REVIEW_GATE_BASE 不是合法的提交 SHA：bad-ref";
  const localMissing = reviewContext(undefined, undefined, "working", { GITHUB_ACTIONS: "false" }, reason);
  assert.equal(localMissing.baseReason, reason);
  const localResult = simulate(localMissing);
  assert.equal(localResult.exit, 1);
  for (const name of ["progress", "C1", "history"] as const) {
    const row = localResult.rows.find((r) => r.name === name);
    assert.equal(row?.status, "fail");
    assert.equal(row?.reason, reason);
  }

  const validCi = reviewContext("2daa78b6", "previous", "working", { GITHUB_ACTIONS: "true" });
  const ciResult = simulate(validCi);
  assert.equal(ciResult.exit, 0);
  assert.deepEqual(ciResult.calls, ["build", "variants", "progress", "C1", "history", "LT config"]);
  assert.equal(ciResult.rows.find((r) => r.name === "LT config")?.reason, undefined);
});

test("corrupt base object makes gate:review exit non-zero while genuinely missing object skips explicitly in Actions", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-gate-corrupt-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_WORK_TREE",
    "GIT_INDEX_FILE",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
    "GIT_COMMON_DIR",
    "GITHUB_ACTIONS",
    baseEnvVar,
  ]) {
    delete env[key];
  }
  const git = (args: string[]) =>
    execFileSync("git", args, { cwd: dir, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

  git(["init", "-b", "main"]);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);
  writeFileSync(join(dir, "atlas.json"), '{"v":1}\n', "utf8");
  git(["add", "atlas.json"]);
  git(["commit", "-m", "first"]);

  const corruptSha = "1".repeat(40);
  const missingSha = "2".repeat(40);
  const corruptDir = join(dir, ".git", "objects", corruptSha.slice(0, 2));
  mkdirSync(corruptDir, { recursive: true });
  writeFileSync(join(corruptDir, corruptSha.slice(2)), "bad object", "utf8");

  assert.throws(
    () => resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: corruptSha } }),
    /inflate|unpack|cat-file/i,
  );

  const gateRun = spawnSync(process.execPath, ["--import", "tsx", "scripts/grammar/review-gate.ts"], {
    cwd: root,
    encoding: "utf8",
    env: {
      ...env,
      GIT_DIR: join(dir, ".git"),
      GITHUB_ACTIONS: "true",
      LT_URL: "http://127.0.0.1:9",
      [baseEnvVar]: corruptSha,
    },
  });
  assert.equal(gateRun.error, undefined);
  assert.notEqual(gateRun.status, 0, `expected non-zero exit for corrupt object, got stdout:\n${gateRun.stdout}`);
  assert.match(gateRun.stderr, /inflate|unpack|cat-file/i);

  const missing = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: missingSha } });
  assert.equal(missing.base, undefined);
  assert.equal(missing.code, "unavailable");
  const missingCtx = reviewContext(missing.base, undefined, "working", { GITHUB_ACTIONS: "true" }, missing.reason);
  const missingResult = simulate(missingCtx);
  assert.equal(missingResult.exit, 0);
  for (const name of ["progress", "C1", "history"] as const) {
    const row = missingResult.rows.find((r) => r.name === name);
    assert.equal(row?.status, "skipped");
    assert.equal(row?.reason, missing.reason);
  }
  assert.match(missingResult.rows.find((r) => r.name === "LT config")?.reason ?? "", /跳过基线只减校验/);
});

test("valid base without grammar.json still runs history and LT config cleanly while failing/skipping atlas-dependent checks", () => {
  const baseSha = "abcdef1234567890abcdef1234567890abcdef12";
  const localCtx = reviewContext(baseSha, undefined, "working", { GITHUB_ACTIONS: "false" });
  assert.equal(localCtx.base, baseSha);
  const localRes = simulate(localCtx);
  assert.equal(localRes.exit, 1);
  assert.ok(localRes.calls.includes("history"), "history must still run when base exists without grammar.json");
  assert.ok(!localRes.calls.includes("progress"));
  assert.ok(!localRes.calls.includes("C1"));
  for (const name of ["progress", "C1"] as const) {
    const row = localRes.rows.find((r) => r.name === name);
    assert.equal(row?.status, "fail");
    assert.match(row?.reason ?? "", /abcdef12/);
    assert.match(row?.reason ?? "", /public\/atlas\/grammar\.json/);
  }

  const ciCtx = reviewContext(baseSha, undefined, "working", { GITHUB_ACTIONS: "true" });
  assert.equal(ciCtx.base, baseSha);
  const ciRes = simulate(ciCtx);
  assert.equal(ciRes.exit, 0);
  assert.deepEqual(ciRes.calls, ["build", "variants", "history", "LT config"]);
  for (const name of ["progress", "C1"] as const) {
    const row = ciRes.rows.find((r) => r.name === name);
    assert.equal(row?.status, "skipped");
    assert.match(row?.reason ?? "", /abcdef12/);
    assert.match(row?.reason ?? "", /public\/atlas\/grammar\.json/);
  }
  const ltConfig = ciRes.rows.find((r) => r.name === "LT config");
  assert.equal(ltConfig?.status, "pass");
  assert.equal(ltConfig?.reason, undefined, "LT config has a valid base and must not claim baseline check was skipped");
  // If history fails under Actions, overall exit must still fail (never silently pass)
  assert.equal(simulate(ciCtx, { history: 1 }).exit, 1);
});

test("mid-step failure excerpts stay bounded at the tail with step name and cause even after long subsequent output", async () => {
  const collector = createExcerptCollector(300);
  collector.push("MID-FAILURE: broken grammar rule\n");
  collector.push("x".repeat(15000));
  collector.push("\nEND-REASON: AssertionError\n");
  const excerpt = collector.finish();
  assert.ok(excerpt.length <= 300, `expected <=300, got ${excerpt.length}`);
  assert.ok(excerpt.includes("MID-FAILURE: broken grammar rule"));
  assert.ok(excerpt.includes("END-REASON: AssertionError"));
  assert.ok(excerpt.includes("已截断"));

  // Full streaming output, separate stream routing, exit code semantics (normal, spawn failure, signal)
  const outChunks: string[] = [];
  const errChunks: string[] = [];
  const captureStream = (target: string[]) => ({
    write(chunk: Uint8Array | string) {
      target.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    },
  });
  const normal = await runCapturedStep(
    process.execPath,
    ["-e", "process.stdout.write('out1\\n'); process.stderr.write('err1\\n'); process.exit(1);"],
    { cwd: root, stdout: captureStream(outChunks), stderr: captureStream(errChunks) },
  );
  assert.equal(normal.code, 1);
  assert.equal(outChunks.join(""), "out1\n");
  assert.equal(errChunks.join(""), "err1\n");
  assert.ok(normal.excerpt.includes("out1") && normal.excerpt.includes("err1"));

  const missingCmd = await runCapturedStep("/nonexistent-review-gate-binary-xyz", [], {
    cwd: root,
    stdout: captureStream([]),
    stderr: captureStream([]),
  });
  assert.equal(missingCmd.code, 3);
  assert.match(missingCmd.excerpt, /ENOENT/);

  const signaled = await runCapturedStep(
    process.execPath,
    ["-e", "process.kill(process.pid, 'SIGTERM')"],
    { cwd: root, stdout: captureStream([]), stderr: captureStream([]) },
  );
  assert.equal(signaled.code, 3);
  assert.match(signaled.excerpt, /SIGTERM/);

  // Merged-log mode preserves exact chronological write order across synchronous interleaved stdout/stderr writes,
  // full real-time output, bounded excerpts, and exit/error/signal semantics.
  const expectedSequence = Array.from({ length: 10 }, (_, i) => `O${i} E${i} `).join("");
  const interleaveCode =
    "const fs = require('node:fs'); for (let i = 0; i < 10; i++) { fs.writeSync(1, `O${i} `); fs.writeSync(2, `E${i} `); } process.exit(1);";
  const mergedLive: string[] = [];
  const mergedSink = captureStream(mergedLive);
  const mergedRes = await runCapturedStep(process.execPath, ["-e", interleaveCode], {
    cwd: root,
    stdout: mergedSink,
    stderr: mergedSink,
  });
  assert.equal(mergedRes.code, 1);
  assert.equal(mergedLive.join(""), expectedSequence);
  assert.equal(mergedRes.excerpt, expectedSequence.trim());

  // Verify default separate-stream path (real outer process with distinct stdout/stderr pipes)
  // preserves stdout -> stdout and stderr -> stderr instead of merging stderr into stdout.
  const defaultSeparateErrOnly = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      `import { runCapturedStep } from "./scripts/grammar/review-gate.ts";
       const res = await runCapturedStep(process.execPath, ["-e", "console.error(12345)"]);
       if (res.code !== 0 || !res.excerpt.includes("12345")) process.exit(2);`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(defaultSeparateErrOnly.status, 0, defaultSeparateErrOnly.stderr);
  assert.equal(defaultSeparateErrOnly.stdout, "");
  assert.equal(defaultSeparateErrOnly.stderr, "12345\n");

  const separateChildCode = "process.stdout.write('OUT-LINE\\n'); console.error('ERR-LINE'); process.exit(1);";
  const defaultSeparateBoth = spawnSync(
    process.execPath,
    [
      "--import",
      "tsx",
      "-e",
      `import { runCapturedStep } from "./scripts/grammar/review-gate.ts";
       const res = await runCapturedStep(process.execPath, ["-e", ${JSON.stringify(separateChildCode)}]);
       process.stdout.write("EXCERPT:" + JSON.stringify(res));`,
    ],
    { cwd: root, encoding: "utf8" },
  );
  assert.equal(defaultSeparateBoth.status, 0, defaultSeparateBoth.stderr);
  const [separateOutPart, separateExcerptJson] = defaultSeparateBoth.stdout.split("EXCERPT:");
  assert.equal(separateOutPart, "OUT-LINE\n");
  assert.equal(defaultSeparateBoth.stderr, "ERR-LINE\n");
  const separateRes = JSON.parse(separateExcerptJson) as { code: number; excerpt: string };
  assert.equal(separateRes.code, 1);
  assert.ok(separateRes.excerpt.includes("OUT-LINE") && separateRes.excerpt.includes("ERR-LINE"));

  // Verify default merged-log path (as invoked by review_gate.py with stdout=log, stderr=STDOUT)
  // detects shared fd 1/2 and preserves exact chronological interleaving and full real-time output.
  const mergedDir = mkdtempSync(join(tmpdir(), "review-gate-merged-"));
  try {
    const mergedLogPath = join(mergedDir, "gate.log");
    const logFd = openSync(mergedLogPath, "w+");
    let defaultMergedStatus: number | null = null;
    try {
      const defaultMergedProc = spawnSync(
        process.execPath,
        [
          "--import",
          "tsx",
          "-e",
          `import { runCapturedStep } from "./scripts/grammar/review-gate.ts";
           const res = await runCapturedStep(process.execPath, ["-e", ${JSON.stringify(interleaveCode)}]);
           process.stdout.write("\\nEXCERPT:" + JSON.stringify(res));`,
        ],
        { cwd: root, stdio: ["ignore", logFd, logFd] },
      );
      defaultMergedStatus = defaultMergedProc.status;
    } finally {
      closeSync(logFd);
    }
    const mergedLogText = readFileSync(mergedLogPath, "utf8");
    assert.equal(defaultMergedStatus, 0, mergedLogText);
    const [livePart, excerptJson] = mergedLogText.split("\nEXCERPT:");
    assert.equal(livePart, expectedSequence);
    assert.deepEqual(JSON.parse(excerptJson), { code: 1, excerpt: expectedSequence.trim() });
  } finally {
    rmSync(mergedDir, { recursive: true, force: true });
  }

  // Bounded excerpt in merged mode keeps full live stream while truncating only the returned excerpt.
  const longMergedLive: string[] = [];
  const longMerged = await runCapturedStep(
    process.execPath,
    [
      "-e",
      "const fs = require('node:fs'); fs.writeSync(1, 'HEAD-O '); fs.writeSync(2, 'HEAD-E\\n'); fs.writeSync(1, 'x'.repeat(2000)); fs.writeSync(2, '\\nTAIL-E'); process.exit(1);",
    ],
    { cwd: root, stdout: captureStream(longMergedLive), mergeStreams: true, excerptLimit: 200 },
  );
  assert.equal(longMerged.code, 1);
  assert.equal(longMergedLive.join(""), "HEAD-O HEAD-E\n" + "x".repeat(2000) + "\nTAIL-E");
  assert.ok(longMerged.excerpt.length <= 200);
  assert.ok(longMerged.excerpt.startsWith("HEAD-O HEAD-E"));
  assert.ok(longMerged.excerpt.endsWith("TAIL-E"));

  const mergedMissing = await runCapturedStep("/nonexistent-review-gate-binary-xyz", [], {
    cwd: root,
    stdout: captureStream([]),
    mergeStreams: true,
  });
  assert.equal(mergedMissing.code, 3);
  assert.match(mergedMissing.excerpt, /ENOENT/);

  const mergedSignaled = await runCapturedStep(
    process.execPath,
    ["-e", "process.kill(process.pid, 'SIGTERM')"],
    { cwd: root, stdout: captureStream([]), mergeStreams: true },
  );
  assert.equal(mergedSignaled.code, 3);
  assert.match(mergedSignaled.excerpt, /SIGTERM/);

  // Mid-pipeline failure followed by 15000 chars of passing steps still produces named bounded failure excerpt
  const res = await aggregateAsync(local, async (name) => {
    if (name === "variants") return { code: 1, excerpt: "MID-FAILURE: unregistered hit in rule after" };
    return { code: 0, excerpt: "ok ".repeat(5000) };
  });
  assert.equal(res.exit, 1);
  const block = formatFailureExcerpts(res.failures, 1000);
  assert.ok(block.length <= 1000);
  assert.ok(block.includes("--- variants"));
  assert.ok(block.includes("MID-FAILURE: unregistered hit in rule after"));
});

test("merged log read error propagates as infra exit code 3 with diagnostics in live log and excerpt", async () => {
  const captureStream = (target: string[]) => ({
    write(chunk: Uint8Array | string) {
      target.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
      return true;
    },
  });

  // Case 1: socket fails via setImmediate after connection while child exits 0 cleanly
  const origCreateServer = net.createServer;
  const live1: string[] = [];
  net.createServer = new Proxy(origCreateServer, {
    apply(target, thisArg, argArray) {
      const server = Reflect.apply(target, thisArg, argArray) as net.Server;
      server.on("connection", (socket) => {
        setImmediate(() => socket.destroy(new Error("simulated read failure")));
      });
      return server;
    },
  });
  try {
    const failedStep = await runCapturedStep(process.execPath, ["-e", "process.exit(0)"], {
      cwd: root,
      stdout: captureStream(live1),
      mergeStreams: true,
    });
    assert.equal(failedStep.code, 3);
    assert.match(live1.join(""), /simulated read failure/);
    assert.match(failedStep.excerpt, /simulated read failure/);

    // Verify aggregateAsync treats the read error as an infra failure (exit 3) and preserves excerpt
    const gateRes = await aggregateAsync(local, async (name) => {
      if (name === "build") {
        return runCapturedStep(process.execPath, ["-e", "process.exit(0)"], {
          cwd: root,
          stdout: captureStream([]),
          mergeStreams: true,
        });
      }
      return { code: 0, excerpt: "" };
    });
    assert.equal(gateRes.exit, 3);
    assert.equal(gateRes.rows.find((r) => r.name === "build")?.status, "infra");
    assert.match(formatFailureExcerpts(gateRes.failures), /simulated read failure/);
  } finally {
    net.createServer = origCreateServer;
  }

  // Case 2: socket fails mid-stream after receiving output while child exits 0
  const live2: string[] = [];
  net.createServer = new Proxy(origCreateServer, {
    apply(target, thisArg, argArray) {
      const server = Reflect.apply(target, thisArg, argArray) as net.Server;
      server.on("connection", (socket) => {
        socket.once("data", () => {
          socket.destroy(new Error("mid-stream read failure"));
        });
      });
      return server;
    },
  });
  try {
    const midStream = await runCapturedStep(
      process.execPath,
      ["-e", "process.stdout.write('PARTIAL-BEFORE-ERR\\n'); process.exit(0);"],
      {
        cwd: root,
        stdout: captureStream(live2),
        mergeStreams: true,
      },
    );
    assert.equal(midStream.code, 3);
    assert.ok(live2.join("").includes("PARTIAL-BEFORE-ERR"));
    assert.match(live2.join(""), /mid-stream read failure/);
    assert.ok(midStream.excerpt.includes("PARTIAL-BEFORE-ERR"));
    assert.match(midStream.excerpt, /mid-stream read failure/);
  } finally {
    net.createServer = origCreateServer;
  }
});
