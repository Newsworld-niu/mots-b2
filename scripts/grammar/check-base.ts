import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

export const root = resolve(import.meta.dirname, "../..");
export const atlasPath = "public/atlas/grammar.json";
export const baseEnvVar = "REVIEW_GATE_BASE";
export const readJson = <T>(path: string): T => JSON.parse(readFileSync(resolve(root, path), "utf8"));

export interface ResolveBaseOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

export type BaseMissingCode = "empty" | "zero" | "invalid" | "unavailable" | "same-as-head" | "no-history";

export type BaseResolution =
  | { base: string; code?: undefined; reason?: undefined }
  | { base: undefined; code: BaseMissingCode; reason: string };

const ZERO_SHA = /^0{40}(?:0{24})?$/;
const COMMIT_SHA = /^(?:[0-9a-f]{7,40}|[0-9a-f]{64})$/i;

type GitObjectCheck =
  | { status: "ok"; type: string; sha: string }
  | { status: "missing" }
  | { status: "ambiguous" };

function gitEnv(): NodeJS.ProcessEnv {
  return { ...process.env, LC_ALL: "C" };
}

function hasGitError(stderr: string): boolean {
  return /(?:^|\r?\n)\s*(?:error|fatal|BUG):/i.test(stderr);
}

function gitCatFileType(spec: string, cwd: string): GitObjectCheck {
  const result = spawnSync("git", ["cat-file", "--batch-check=%(objecttype) %(objectname)"], {
    cwd,
    input: spec + "\n",
    encoding: "utf8",
    env: gitEnv(),
  });
  if (result.error) throw result.error;
  const stderr = result.stderr.trim();
  if (result.status !== 0) {
    throw new Error(`git cat-file 失败（退出码 ${result.status ?? result.signal}）：${stderr || spec}`);
  }
  const line = result.stdout.trim();
  if (line === `${spec} ambiguous`) return { status: "ambiguous" };
  if (hasGitError(stderr)) {
    throw new Error(`git cat-file 报告错误（${spec}）：${stderr}`);
  }
  if (line === `${spec} missing`) {
    if (stderr) {
      throw new Error(`git cat-file 报告异常（${spec}）：${stderr}`);
    }
    return { status: "missing" };
  }
  const space = line.indexOf(" ");
  if (space <= 0) throw new Error(`无法解析 git cat-file 输出：${line}`);
  return { status: "ok", type: line.slice(0, space), sha: line.slice(space + 1) };
}

function resolveObjectBySha(sha: string, cwd: string): GitObjectCheck {
  const query = sha.toLowerCase();
  const disambiguate = spawnSync("git", ["rev-parse", `--disambiguate=${query}`], {
    cwd,
    encoding: "utf8",
    env: gitEnv(),
  });
  if (disambiguate.error) throw disambiguate.error;
  const disambiguateErr = disambiguate.stderr.trim();
  if (disambiguate.status !== 0) {
    throw new Error(
      `git rev-parse --disambiguate 失败（退出码 ${disambiguate.status ?? disambiguate.signal}）：${disambiguateErr || sha}`,
    );
  }
  if (hasGitError(disambiguateErr)) {
    throw new Error(`git rev-parse --disambiguate 报告错误（${sha}）：${disambiguateErr}`);
  }
  const matches = [
    ...new Set(
      disambiguate.stdout
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((oid) => oid.startsWith(query)),
    ),
  ];
  if (matches.length === 0) {
    if (disambiguateErr) {
      throw new Error(`git rev-parse --disambiguate 报告异常（${sha}）：${disambiguateErr}`);
    }
    return { status: "missing" };
  }
  if (matches.length > 1) return { status: "ambiguous" };

  const fullSha = matches[0];
  const typeCheck = spawnSync("git", ["-c", "advice.objectNameWarning=false", "cat-file", "-t", fullSha], {
    cwd,
    encoding: "utf8",
    env: gitEnv(),
  });
  if (typeCheck.error) throw typeCheck.error;
  const typeErr = typeCheck.stderr.trim();
  if (typeCheck.status !== 0) {
    throw new Error(`git cat-file -t 失败（退出码 ${typeCheck.status ?? typeCheck.signal}）：${typeErr || fullSha}`);
  }
  if (hasGitError(typeErr)) {
    throw new Error(`git cat-file -t 报告错误（${fullSha}）：${typeErr}`);
  }
  const type = typeCheck.stdout.trim();
  if (!type) throw new Error(`无法解析 git cat-file -t 输出：${fullSha}`);

  if (type === "commit") {
    const verifyCommit = spawnSync(
      "git",
      ["-c", "advice.objectNameWarning=false", "rev-parse", "--verify", `${fullSha}^{commit}`],
      {
        cwd,
        encoding: "utf8",
        env: gitEnv(),
      },
    );
    if (verifyCommit.error) throw verifyCommit.error;
    const verifyErr = verifyCommit.stderr.trim();
    if (verifyCommit.status !== 0) {
      throw new Error(
        `git rev-parse --verify 失败（退出码 ${verifyCommit.status ?? verifyCommit.signal}）：${verifyErr || fullSha}`,
      );
    }
    if (hasGitError(verifyErr)) {
      throw new Error(`git rev-parse --verify 报告错误（${fullSha}）：${verifyErr}`);
    }
  }

  return { status: "ok", type, sha: fullSha };
}

export function resolveBase(options: ResolveBaseOptions = {}): BaseResolution {
  const cwd = options.cwd ?? root;
  const env = options.env ?? process.env;
  const actions = env.GITHUB_ACTIONS === "true";
  const headObj = gitCatFileType("HEAD", cwd);
  const head = headObj.status === "ok" && headObj.type === "commit" ? headObj.sha : undefined;

  const raw = env[baseEnvVar];
  if (raw !== undefined) {
    const value = raw.trim();
    if (!value) {
      return {
        base: undefined,
        code: "empty",
        reason: `${baseEnvVar} 为空（如手动触发 workflow_dispatch，无推送前提交）`,
      };
    }
    if (ZERO_SHA.test(value)) {
      return {
        base: undefined,
        code: "zero",
        reason: `${baseEnvVar} 为全零 SHA（首次推送或新建分支，无推送前提交）`,
      };
    }
    if (!COMMIT_SHA.test(value)) {
      return {
        base: undefined,
        code: "invalid",
        reason: `${baseEnvVar} 不是合法的提交 SHA：${value}`,
      };
    }
    const obj = resolveObjectBySha(value, cwd);
    if (obj.status === "missing") {
      return {
        base: undefined,
        code: "unavailable",
        reason: `${baseEnvVar} 指定的提交在本地不可用（${value}，可能补取失败或已被清除）`,
      };
    }
    if (obj.status === "ambiguous") {
      return {
        base: undefined,
        code: "invalid",
        reason: `${baseEnvVar} 不是唯一的提交 SHA（存在歧义）：${value}`,
      };
    }
    if (obj.type !== "commit") {
      return {
        base: undefined,
        code: "invalid",
        reason: `${baseEnvVar} 不是合法的提交 SHA（对象类型为 ${obj.type}）：${value}`,
      };
    }
    if (actions && head && obj.sha === head) {
      return {
        base: undefined,
        code: "same-as-head",
        reason: `GitHub Actions 下 ${baseEnvVar} 等于 HEAD（${obj.sha.slice(0, 8)}），无差异可比`,
      };
    }
    return { base: obj.sha };
  }

  if (head) {
    for (const ref of ["origin/main", "main"]) {
      const refObj = gitCatFileType(ref, cwd);
      if (refObj.status !== "ok") continue;
      const result = spawnSync("git", ["merge-base", "HEAD", ref], {
        cwd,
        encoding: "utf8",
        env: gitEnv(),
      });
      if (result.error) throw result.error;
      const stderr = result.stderr.trim();
      if (result.status === 0 && result.stdout.trim()) {
        if (hasGitError(stderr)) {
          throw new Error(`git merge-base 报告错误（${ref}）：${stderr}`);
        }
        const base = result.stdout.trim();
        if (actions && base === head) {
          return {
            base: undefined,
            code: "same-as-head",
            reason: `GitHub Actions 下基准等于 HEAD（${base.slice(0, 8)}，来源 ${ref}），无差异可比`,
          };
        }
        return { base };
      }
      if (result.status !== 1 || hasGitError(stderr)) {
        throw new Error(`git merge-base 失败（${ref}，退出码 ${result.status ?? result.signal}）：${stderr}`);
      }
    }
  }
  return {
    base: undefined,
    code: "no-history",
    reason: actions
      ? "GitHub Actions 缺少基准历史（未找到 origin/main 或 main 共同祖先）"
      : "缺少基准，请先运行 git fetch origin main",
  };
}

export function mergeBase(options?: ResolveBaseOptions) {
  return resolveBase(options).base;
}

export function baseFile(base: string, path: string, cwd = root) {
  // Only a missing path counts as a first introduction. Do not hide git or JSON errors.
  const opts = { cwd, encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024 };
  const listed = execFileSync("git", ["ls-tree", "-z", "--name-only", base, "--", path], opts)
    .split("\0")
    .filter(Boolean);
  if (!listed.includes(path)) return undefined;
  return execFileSync("git", ["show", base + ":" + path], opts);
}

export function parseBase<T>(text: string, path: string): T {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error("解析基准失败 " + path, { cause });
  }
}

export function missingBase(
  reason?: string,
  skippedCheck = "依赖基准的差异检查",
  env: NodeJS.ProcessEnv = process.env,
) {
  const detail =
    reason ??
    (env.GITHUB_ACTIONS === "true"
      ? "GitHub Actions 缺少基准历史"
      : "缺少基准，请先运行 git fetch origin main");
  if (env.GITHUB_ACTIONS === "true") {
    console.log(`跳过${skippedCheck}（GITHUB_ACTIONS=true）：${detail}`);
    return 0;
  }
  console.error(`基准不可用，无法执行${skippedCheck}：${detail}`);
  return 1;
}
