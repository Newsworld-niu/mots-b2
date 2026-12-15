import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { atlasPath, baseFile, resolveBase, root } from "./check-base.ts";

export type Task = "build" | "variants" | "progress" | "C1" | "history" | "LT config" | "LT";
export interface Context {
  actions: boolean;
  base?: string;
  baseReason?: string;
  atlasChanged: boolean;
}
type Row = { name: Task; status: "pass" | "fail" | "infra" | "skipped"; reason?: string };

export function reviewContext(
  base: string | undefined,
  previous: string | undefined,
  working: string,
  env: NodeJS.ProcessEnv,
  baseReason?: string,
): Context {
  // Compare the actual file, even when git merge-base returns HEAD.
  const resolvedBase = previous === undefined ? undefined : base;
  const context: Context = {
    actions: env.GITHUB_ACTIONS === "true",
    base: resolvedBase,
    atlasChanged: previous !== working,
  };
  if (resolvedBase === undefined && baseReason) context.baseReason = baseReason;
  return context;
}

export function aggregate(context: Context, execute: (name: Task) => number) {
  const rows: Row[] = [];
  function run(name: Task, skip?: string, passNote?: string) {
    if (skip) {
      rows.push({ name, status: "skipped", reason: skip });
      return;
    }
    const code = execute(name);
    const status = code === 0 ? "pass" : code === 3 ? "infra" : "fail";
    rows.push(status === "pass" && passNote ? { name, status, reason: passNote } : { name, status });
  }
  run("build");
  run("variants");
  const missingReason =
    context.baseReason ??
    (context.actions ? "GitHub Actions 缺少基准历史" : "缺少基准，请 git fetch origin main");
  for (const name of ["progress", "C1", "history"] as const) {
    if (!context.base) {
      rows.push({
        name,
        status: context.actions ? "skipped" : "fail",
        reason: missingReason,
      });
    } else run(name, name === "C1" && !context.atlasChanged ? "grammar.json 相对基准无差异" : undefined);
  }
  // lt-check validates rules, allowlist and baseline before its CI early
  // return. Locally the same invocation includes the service self-test.
  if (context.actions) {
    run(
      "LT config",
      undefined,
      !context.base ? `仅校验静态配置，跳过基线只减校验（${missingReason}）` : undefined,
    );
    run("LT", "GITHUB_ACTIONS=true，仅核对配置，不请求服务");
  } else run("LT");
  const exit = rows.some((r) => r.status === "fail") ? 1 : rows.some((r) => r.status === "infra") ? 3 : 0;
  return { rows, exit };
}

function main() {
  const resolved = resolveBase();
  const previous = resolved.base ? baseFile(resolved.base, atlasPath) : undefined;
  const baseReason = resolved.base
    ? previous === undefined
      ? `基准提交 ${resolved.base.slice(0, 8)} 缺少 ${atlasPath}`
      : undefined
    : resolved.reason;
  if (resolved.base && previous !== undefined) console.log("门禁基准提交", resolved.base);
  else if (baseReason) console.log("门禁基准不可用：", baseReason);
  const context = reviewContext(
    resolved.base,
    previous,
    readFileSync(resolve(root, atlasPath), "utf8"),
    process.env,
    baseReason,
  );
  const commands: Record<Task, string[]> = {
    build: ["scripts/build-grammar.ts", "--check"],
    variants: ["scripts/grammar/quality-cli.ts", "variants", "--report"],
    progress: ["scripts/grammar/check-progress-ids.ts"],
    C1: ["scripts/grammar/distractors-cli.ts", "--changed"],
    history: ["scripts/grammar/quality-cli.ts", "history"],
    "LT config": ["scripts/grammar/lt-check.ts"],
    LT: ["scripts/grammar/lt-check.ts"],
  };
  const result = aggregate(context, (name) => {
    const args = commands[name];
    console.log("\n▶", name, ...args);
    const child = spawnSync(process.execPath, ["--import", "tsx", ...args], { cwd: root, stdio: "inherit" });
    if (child.error) console.error(child.error);
    if (child.signal) console.error("命令被信号终止", child.signal);
    return child.status ?? 3;
  });
  console.log("\n审查前门禁汇总退出码", result.exit);
  for (const row of result.rows) console.log(row.name, row.status, row.reason ?? "");
  return result.exit;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = main();
