import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactDiff } from "./artifacts.ts";

test("artifact comparison checks bytes and missing files", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "atlas-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "atlas.json");
  const content = '{"label":"é"}';
  const diff = () => artifactDiff([{ path, content }], readFileSync);
  assert.deepEqual(diff(), [path]);
  writeFileSync(path, content);
  assert.deepEqual(diff(), []);
  writeFileSync(path, content + "\n");
  assert.deepEqual(diff(), [path]);
  assert.throws(() => artifactDiff([{ path: dir, content }], readFileSync), /EISDIR/);
});
