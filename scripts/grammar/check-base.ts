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

function gitCatFileType(
  spec: string,
  cwd: string,
): { status: "ok"; type: string; sha: string } | { status: "missing" } | { status: "ambiguous" } {
  const result = spawnSync("git", ["cat-file", "--batch-check=%(objecttype) %(objectname)"], {
    cwd,
    input: spec + "\n",
    encoding: "utf8",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`git cat-file 失败（退出码 ${result.status}）：${result.stderr.trim() || spec}`);
  }
  const line = result.stdout.trim();
  if (line === `${spec} missing`) return { status: "missing" };
  if (line === `${spec} ambiguous`) return { status: "ambiguous" };
  const space = line.indexOf(" ");
  if (space <= 0) throw new Error(`无法解析 git cat-file 输出：${line}`);
  return { status: "ok", type: line.slice(0, space), sha: line.slice(space + 1) };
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
    const obj = gitCatFileType(value, cwd);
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
      const result = spawnSync("git", ["merge-base", "HEAD", ref], { cwd, encoding: "utf8" });
      if (result.error) throw result.error;
      if (result.status === 0 && result.stdout.trim()) {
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
      if (result.status !== 1) {
        throw new Error(`git merge-base 失败（${ref}，退出码 ${result.status}）：${result.stderr.trim()}`);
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
  if (!execFileSync("git", ["ls-tree", "--name-only", base, "--", path], opts).trim()) return undefined;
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
