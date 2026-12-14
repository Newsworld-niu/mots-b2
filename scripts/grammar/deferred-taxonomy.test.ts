import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { root } from "./check-base.ts";

test("PR 66 snapshot has one primary classification per open id, counting only distinct source batches", () => {
  const rows = (name: string) =>
    readFileSync(resolve(root, "docs/" + name + ".md"), "utf8")
      .split("\n")
      .filter((line) => line.startsWith("| "))
      .map((line) => line.slice(2, -2).split(" | "));
  const base = rows("deferred");
  const end = base.findIndex((row) => row[0] === "run_384b45-R12");
  assert.ok(end > 0);
  const alreadyClosed = new Set([
    "pr53-R1",
    "pr53-R6",
    "pr47-fsrs-key",
    "run_3e3b25-R26",
    "run_9c1a79-R20",
    "run_9c1a79-R30",
    "run_5d5b36-R13",
    "run_e2029f-R20",
  ]);
  const sources = new Map(
    base
      .slice(2, end + 1)
      .filter((row) => !alreadyClosed.has(row[0]))
      .map((row) => [row[0], row[5]]),
  );
  assert.equal(sources.size, 118);
  for (const [type, , entries, count] of rows("deferred-taxonomy").slice(2)) {
    const batches = new Set<string>();
    for (const id of entries.split("、")) {
      const source = sources.get(id);
      assert.ok(source, "unknown or duplicate: " + id);
      for (const pr of source.match(/#\d+/g) ?? []) batches.add(pr);
      sources.delete(id);
    }
    assert.equal(count, batches.size + "（" + [...batches].sort().join("、") + "）", type);
  }
  assert.deepEqual([...sources.keys()], []);
});
