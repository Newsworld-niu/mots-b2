import { spawnSync } from "node:child_process";
import { root } from "./check-base.ts";

const checks = [
  ["scripts/build-grammar.ts", "--check"],
  ["scripts/grammar/check-progress-ids.ts"],
  ["scripts/grammar/distractors-cli.ts", "--changed"],
  ["scripts/grammar/lt-check.ts"],
];
let status = 0;
for (const args of checks) {
  console.log("\n▶ tsx", ...args);
  const result = spawnSync("tsx", args, { cwd: root, stdio: "inherit" });
  if (result.error) console.error(result.error);
  if (result.signal) console.error("命令被信号终止", result.signal);
  if (result.status === 3) status ||= 3;
  else if (result.status !== 0) status = 1;
  console.log(args[0], "退出码", result.status);
}
console.log("审查前门禁汇总退出码", status);
process.exitCode = status;
