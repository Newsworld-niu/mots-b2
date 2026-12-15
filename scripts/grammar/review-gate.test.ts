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
