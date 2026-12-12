import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";

export const root = resolve(import.meta.dirname, "../..");
export const atlasPath = "public/atlas/grammar.json";
export const readJson = <T>(path: string): T => JSON.parse(readFileSync(resolve(root, path), "utf8"));

export function mergeBase() {
  for (const ref of ["origin/main", "main"]) {
    const result = spawnSync("git", ["merge-base", "HEAD", ref], { cwd: root, encoding: "utf8" });
    if (result.error) throw result.error;
    if (!result.status && result.stdout.trim()) return result.stdout.trim();
  }
  return undefined;
}

export function baseFile(base: string, path: string) {
  // Only a missing path counts as a first introduction. Do not hide git or JSON errors.
  const opts = { cwd: root, encoding: "utf8" as const, maxBuffer: 64 * 1024 * 1024 };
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

export function missingBase() {
  if (process.env.GITHUB_ACTIONS === "true") {
    console.log("基准缺失（GITHUB_ACTIONS=true），跳过依赖 merge-base 的差异检查");
    return 0;
  }
  console.error("基准缺失，请先运行 git fetch origin main");
  return 1;
}
