import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { pathToFileURL } from "node:url";
import { atlasPath, baseFile, resolveBase, root } from "./check-base.ts";

export type Task = "build" | "variants" | "progress" | "C1" | "history" | "LT config" | "LT";
export interface Context {
  actions: boolean;
  base?: string;
  baseReason?: string;
  atlasMissingReason?: string;
  atlasChanged: boolean;
}
type Row = { name: Task; status: "pass" | "fail" | "infra" | "skipped"; reason?: string };

export interface FailureExcerpt {
  name: Task;
  status: "fail" | "infra";
  code: number;
  excerpt: string;
}

type PlannedTask =
  | { name: Task; kind: "run"; passNote?: string }
  | { name: Task; kind: "skip"; reason: string }
  | { name: Task; kind: "fail"; reason: string };

const EXCERPT_MARKER = "\n…（输出过长已截断，完整日志见上方）…\n";
const DEFAULT_STEP_EXCERPT_LIMIT = 1400;
const DEFAULT_TOTAL_EXCERPT_BUDGET = 5000;

export function createExcerptCollector(limit = DEFAULT_STEP_EXCERPT_LIMIT) {
  const headLimit = Math.max(0, Math.floor((limit - EXCERPT_MARKER.length) * 0.35));
  const tailLimit = Math.max(0, limit - EXCERPT_MARKER.length - headLimit);
  let full = "";
  let truncated = false;
  let head = "";
  let tail = "";

  return {
    push(chunk: string) {
      if (!chunk) return;
      if (!truncated) {
        if (full.length + chunk.length <= limit) {
          full += chunk;
          return;
        }
        truncated = true;
        const combined = full + chunk;
        full = "";
        head = combined.slice(0, headLimit);
        tail = tailLimit > 0 ? combined.slice(-tailLimit) : "";
        return;
      }
      if (tailLimit > 0) {
        tail = chunk.length >= tailLimit ? chunk.slice(-tailLimit) : (tail + chunk).slice(-tailLimit);
      }
    },
    finish() {
      if (!truncated) return full.trim();
      return (head + EXCERPT_MARKER + tail).trim();
    },
  };
}

export function trimExcerpt(text: string, budget: number): string {
  const trimmed = text.trim();
  if (budget <= 0) return "";
  if (trimmed.length <= budget) return trimmed;
  if (budget <= EXCERPT_MARKER.length + 2) return trimmed.slice(-budget);
  const headLimit = Math.floor((budget - EXCERPT_MARKER.length) * 0.35);
  const tailLimit = budget - EXCERPT_MARKER.length - headLimit;
  return trimmed.slice(0, headLimit) + EXCERPT_MARKER + trimmed.slice(-tailLimit);
}

export function formatFailureExcerpts(
  failures: readonly FailureExcerpt[],
  totalBudget = DEFAULT_TOTAL_EXCERPT_BUDGET,
): string {
  if (!failures.length) return "";
  const title = `失败步骤摘录（共 ${failures.length} 项）：`;
  let output = title;
  for (let i = 0; i < failures.length; i++) {
    const remaining = totalBudget - output.length;
    if (remaining <= 1) break;
    const item = failures[i];
    const share = Math.floor(remaining / (failures.length - i));
    const header = `\n--- ${item.name}（${item.status}，退出码=${item.code}） ---`;
    if (share <= header.length) {
      output += header.slice(0, share);
      continue;
    }
    const bodyBudget = share - header.length - 1;
    const body = trimExcerpt(item.excerpt || "（无输出）", bodyBudget);
    output += header + (body ? "\n" + body : "");
  }
  return output;
}

export async function runCapturedStep(
  command: string,
  args: string[],
  options: {
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    excerptLimit?: number;
    stdout?: { write: (chunk: Uint8Array | string) => unknown };
    stderr?: { write: (chunk: Uint8Array | string) => unknown };
  } = {},
): Promise<{ code: number; excerpt: string }> {
  const stdout = options.stdout ?? process.stdout;
  const stderr = options.stderr ?? process.stderr;
  const collector = createExcerptCollector(options.excerptLimit ?? DEFAULT_STEP_EXCERPT_LIMIT);
  const outDecoder = new StringDecoder("utf8");
  const errDecoder = new StringDecoder("utf8");

  return new Promise((resolveStep) => {
    let settled = false;
    const finish = (code: number) => {
      if (settled) return;
      settled = true;
      collector.push(outDecoder.end());
      collector.push(errDecoder.end());
      resolveStep({ code, excerpt: collector.finish() });
    };

    const child = spawn(command, args, {
      cwd: options.cwd ?? root,
      env: options.env ?? process.env,
      stdio: ["inherit", "pipe", "pipe"],
    });
    child.stdout.on("data", (chunk: Buffer) => {
      stdout.write(chunk);
      collector.push(outDecoder.write(chunk));
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr.write(chunk);
      collector.push(errDecoder.write(chunk));
    });
    child.on("error", (error) => {
      const msg = String(error) + "\n";
      stderr.write(msg);
      collector.push(msg);
      finish(3);
    });
    child.on("close", (status, signal) => {
      if (signal) {
        const msg = `命令被信号终止 ${signal}\n`;
        stderr.write(msg);
        collector.push(msg);
        finish(3);
        return;
      }
      finish(status ?? 3);
    });
  });
}

export function reviewContext(
  base: string | undefined,
  previous: string | undefined,
  working: string,
  env: NodeJS.ProcessEnv,
  baseReason?: string,
): Context {
  // Compare the actual file, even when git merge-base returns HEAD.
  const context: Context = {
    actions: env.GITHUB_ACTIONS === "true",
    base,
    atlasChanged: previous !== working,
  };
  if (base === undefined) {
    if (baseReason) context.baseReason = baseReason;
  } else if (previous === undefined) {
    context.atlasMissingReason = baseReason ?? `基准提交 ${base.slice(0, 8)} 缺少 ${atlasPath}`;
  }
  return context;
}

function planTasks(context: Context): PlannedTask[] {
  const tasks: PlannedTask[] = [
    { name: "build", kind: "run" },
    { name: "variants", kind: "run" },
  ];
  const missingReason =
    context.baseReason ??
    (context.actions ? "GitHub Actions 缺少基准历史" : "缺少基准，请 git fetch origin main");
  for (const name of ["progress", "C1", "history"] as const) {
    if (!context.base) {
      tasks.push({ name, kind: context.actions ? "skip" : "fail", reason: missingReason });
    } else if (name !== "history" && context.atlasMissingReason) {
      tasks.push({ name, kind: context.actions ? "skip" : "fail", reason: context.atlasMissingReason });
    } else if (name === "C1" && !context.atlasChanged) {
      tasks.push({ name, kind: "skip", reason: "grammar.json 相对基准无差异" });
    } else {
      tasks.push({ name, kind: "run" });
    }
  }
  // lt-check validates rules, allowlist and baseline before its CI early
  // return. Locally the same invocation includes the service self-test.
  if (context.actions) {
    tasks.push({
      name: "LT config",
      kind: "run",
      passNote: !context.base ? `仅校验静态配置，跳过基线只减校验（${missingReason}）` : undefined,
    });
    tasks.push({ name: "LT", kind: "skip", reason: "GITHUB_ACTIONS=true，仅核对配置，不请求服务" });
  } else {
    tasks.push({ name: "LT", kind: "run" });
  }
  return tasks;
}

function finalizeRows(rows: Row[]) {
  const exit = rows.some((r) => r.status === "fail") ? 1 : rows.some((r) => r.status === "infra") ? 3 : 0;
  return { rows, exit };
}

export function aggregate(context: Context, execute: (name: Task) => number) {
  const rows: Row[] = [];
  for (const task of planTasks(context)) {
    if (task.kind === "skip") {
      rows.push({ name: task.name, status: "skipped", reason: task.reason });
    } else if (task.kind === "fail") {
      rows.push({ name: task.name, status: "fail", reason: task.reason });
    } else {
      const code = execute(task.name);
      const status = code === 0 ? "pass" : code === 3 ? "infra" : "fail";
      rows.push(status === "pass" && task.passNote ? { name: task.name, status, reason: task.passNote } : { name: task.name, status });
    }
  }
  return finalizeRows(rows);
}

export async function aggregateAsync(
  context: Context,
  execute: (name: Task) => Promise<{ code: number; excerpt: string }>,
) {
  const rows: Row[] = [];
  const failures: FailureExcerpt[] = [];
  for (const task of planTasks(context)) {
    if (task.kind === "skip") {
      rows.push({ name: task.name, status: "skipped", reason: task.reason });
    } else if (task.kind === "fail") {
      rows.push({ name: task.name, status: "fail", reason: task.reason });
    } else {
      const { code, excerpt } = await execute(task.name);
      const status = code === 0 ? "pass" : code === 3 ? "infra" : "fail";
      rows.push(status === "pass" && task.passNote ? { name: task.name, status, reason: task.passNote } : { name: task.name, status });
      if (status !== "pass") failures.push({ name: task.name, status, code, excerpt });
    }
  }
  return { ...finalizeRows(rows), failures };
}

async function main() {
  const resolved = resolveBase();
  const previous = resolved.base ? baseFile(resolved.base, atlasPath) : undefined;
  const baseReason = resolved.base
    ? previous === undefined
      ? `基准提交 ${resolved.base.slice(0, 8)} 缺少 ${atlasPath}`
      : undefined
    : resolved.reason;
  if (resolved.base) {
    console.log("门禁基准提交", resolved.base);
    if (previous === undefined && baseReason) console.log("门禁基准缺少图谱文件：", baseReason);
  } else if (baseReason) {
    console.log("门禁基准不可用：", baseReason);
  }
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
  const result = await aggregateAsync(context, (name) => {
    const args = commands[name];
    console.log("\n▶", name, ...args);
    return runCapturedStep(process.execPath, ["--import", "tsx", ...args], { cwd: root });
  });
  const excerptBlock = formatFailureExcerpts(result.failures);
  if (excerptBlock) console.log("\n" + excerptBlock);
  console.log("\n审查前门禁汇总退出码", result.exit);
  for (const row of result.rows) console.log(row.name, row.status, row.reason ?? "");
  return result.exit;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error);
      process.exitCode = 1;
    },
  );
}
