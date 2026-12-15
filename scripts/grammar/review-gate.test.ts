import assert from "node:assert/strict";
import test from "node:test";
import { aggregate, reviewContext, type Task, type Context } from "./review-gate.ts";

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
  assert.deepEqual(reviewContext("HEAD", undefined, "working", { GITHUB_ACTIONS: "false" }), missing);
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
