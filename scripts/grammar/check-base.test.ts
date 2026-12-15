import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { baseEnvVar, baseFile, mergeBase, missingBase, parseBase, resolveBase } from "./check-base.ts";

function cleanGitEnv(): NodeJS.ProcessEnv {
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
  return env;
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: cleanGitEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeTempDir(t: TestContext, prefix = "check-base-"): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeRepo(t: TestContext) {
  const dir = makeTempDir(t);
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test"]);
  git(dir, ["config", "user.email", "test@example.com"]);
  const commit = (file: string, content: string, message: string) => {
    writeFileSync(join(dir, file), content, "utf8");
    git(dir, ["add", file]);
    git(dir, ["commit", "-m", message]);
    return git(dir, ["rev-parse", "HEAD"]);
  };
  return { dir, commit };
}

test("unset REVIEW_GATE_BASE uses merge-base locally and rejects HEAD-equal base in Actions", (t) => {
  const { dir, commit } = makeRepo(t);
  const c1 = commit("atlas.json", '{"v":1}\n', "first");
  git(dir, ["update-ref", "refs/remotes/origin/main", c1]);
  const c2 = commit("atlas.json", '{"v":2}\n', "second");

  assert.deepEqual(resolveBase({ cwd: dir, env: {} }), { base: c1 });
  assert.equal(mergeBase({ cwd: dir, env: {} }), c1);
  assert.deepEqual(resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true" } }), { base: c1 });

  git(dir, ["update-ref", "refs/remotes/origin/main", c2]);
  assert.deepEqual(resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "false" } }), { base: c2 });
  const ciSameHead = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true" } });
  assert.equal(ciSameHead.base, undefined);
  assert.equal(ciSameHead.code, "same-as-head");
  assert.match(ciSameHead.reason, /HEAD/);
  assert.equal(mergeBase({ cwd: dir, env: { GITHUB_ACTIONS: "true" } }), undefined);

  git(dir, ["branch", "-m", "feature"]);
  git(dir, ["update-ref", "-d", "refs/remotes/origin/main"]);
  const localNoHistory = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "false" } });
  assert.equal(localNoHistory.base, undefined);
  assert.equal(localNoHistory.code, "no-history");
  assert.match(localNoHistory.reason, /git fetch/);
  const ciNoHistory = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true" } });
  assert.equal(ciNoHistory.base, undefined);
  assert.equal(ciNoHistory.code, "no-history");
  assert.match(ciNoHistory.reason, /GitHub Actions/);
});

test("explicit REVIEW_GATE_BASE accepts full or short commit SHA and differentiates HEAD in local vs Actions", (t) => {
  const { dir, commit } = makeRepo(t);
  const c1 = commit("atlas.json", '{"v":1}\n', "first");
  const c2 = commit("atlas.json", '{"v":2}\n', "second");
  git(dir, ["update-ref", "refs/remotes/origin/main", c2]);

  assert.deepEqual(
    resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c1 } }),
    { base: c1 },
  );
  assert.equal(mergeBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c1 } }), c1);
  assert.deepEqual(
    resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c1.slice(0, 8).toUpperCase() } }),
    { base: c1 },
  );

  assert.deepEqual(
    resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "false", [baseEnvVar]: c2 } }),
    { base: c2 },
  );
  const ciHeadFull = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c2 } });
  assert.equal(ciHeadFull.base, undefined);
  assert.equal(ciHeadFull.code, "same-as-head");
  assert.match(ciHeadFull.reason, /HEAD/);
  const ciHeadShort = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c2.slice(0, 8) } });
  assert.equal(ciHeadShort.base, undefined);
  assert.equal(ciHeadShort.code, "same-as-head");
});

test("empty, zero, invalid or unavailable REVIEW_GATE_BASE gives distinct reasons and never falls back to origin/main", (t) => {
  const { dir, commit } = makeRepo(t);
  const c1 = commit("atlas.json", '{"v":1}\n', "first");
  git(dir, ["update-ref", "refs/remotes/origin/main", c1]);
  commit("atlas.json", '{"v":2}\n', "second");
  const treeSha = git(dir, ["rev-parse", "HEAD^{tree}"]);

  const cases: Array<{ value: string; code: "empty" | "zero" | "invalid" | "unavailable" }> = [
    { value: "", code: "empty" },
    { value: "   ", code: "empty" },
    { value: "0".repeat(40), code: "zero" },
    { value: "0".repeat(64), code: "zero" },
    { value: "not-a-sha", code: "invalid" },
    { value: "origin/main", code: "invalid" },
    { value: "HEAD~1", code: "invalid" },
    { value: "12345", code: "invalid" },
    { value: treeSha, code: "invalid" },
    { value: "1".repeat(40), code: "unavailable" },
  ];

  const reasonsByCode = new Map<string, string>();
  for (const actions of ["true", "false"]) {
    for (const item of cases) {
      const resolved = resolveBase({ cwd: dir, env: { GITHUB_ACTIONS: actions, [baseEnvVar]: item.value } });
      assert.equal(resolved.base, undefined, `must not fall back for ${JSON.stringify(item.value)}`);
      assert.equal(resolved.code, item.code, `wrong code for ${JSON.stringify(item.value)}`);
      assert.ok(resolved.reason.length > 0);
      if (actions === "true" && !reasonsByCode.has(item.code)) {
        reasonsByCode.set(item.code, resolved.reason);
      }
    }
  }
  assert.equal(new Set(reasonsByCode.values()).size, 4);
});

test("shallow clone with disconnected history uses fetched REVIEW_GATE_BASE even when git merge-base fails", (t) => {
  const origin = makeRepo(t);
  const c1 = origin.commit("atlas.json", '{"v":1}\n', "first");
  origin.commit("atlas.json", '{"v":2}\n', "second");

  const shallow = makeTempDir(t, "check-base-shallow-");
  git(shallow, ["clone", "--depth", "1", pathToFileURL(origin.dir).href, "."]);

  const beforeFetch = resolveBase({ cwd: shallow, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c1 } });
  assert.equal(beforeFetch.base, undefined);
  assert.equal(beforeFetch.code, "unavailable");

  git(shallow, ["fetch", "--no-tags", "--depth=1", "origin", c1]);
  const mb = spawnSync("git", ["merge-base", "HEAD", c1], {
    cwd: shallow,
    encoding: "utf8",
    env: cleanGitEnv(),
  });
  assert.equal(mb.status, 1, "shallow histories should be disconnected so merge-base fails");

  const afterFetch = resolveBase({ cwd: shallow, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: c1 } });
  assert.deepEqual(afterFetch, { base: c1 });
  assert.equal(baseFile(c1, "atlas.json", shallow), '{"v":1}\n');
  assert.deepEqual(parseBase<{ v: number }>('{"v":1}\n', "atlas.json"), { v: 1 });
  assert.throws(() => parseBase("{bad json", "atlas.json"), /解析基准失败/);
});

test("unexpected git errors throw instead of silently turning into missing base", (t) => {
  const broken = makeTempDir(t, "check-base-broken-");
  writeFileSync(join(broken, ".git"), "gitdir: /nonexistent/broken-git-dir\n", "utf8");

  assert.throws(() =>
    resolveBase({ cwd: broken, env: { GITHUB_ACTIONS: "true", [baseEnvVar]: "1".repeat(40) } }),
  );
  assert.throws(() => resolveBase({ cwd: broken, env: { GITHUB_ACTIONS: "false" } }));
});

test("missingBase returns 0 in Actions and 1 locally regardless of host environment", () => {
  assert.equal(missingBase("基准为空", "C1 检查", { GITHUB_ACTIONS: "true" }), 0);
  assert.equal(missingBase("基准为空", "C1 检查", { GITHUB_ACTIONS: "false" }), 1);
  assert.equal(missingBase("基准为空", "C1 检查", {}), 1);
});
