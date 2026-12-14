import { readJson } from "./check-base.ts";
import { keyOf, type Input, type Question } from "./questions.ts";
import assert from "node:assert/strict";

export interface Sample {
  id: string;
  kind: Question["kind"];
  stem: string;
  right: Input[];
  wrong: Input[];
  source: string;
  note?: string;
  migration?: string;
  exact?: boolean;
  explicit?: boolean;
}

export const samples = readJson<Sample[]>("data/grammar/checks/samples.json");

export function checkSource(source: string) {
  const path = /^data\/grammar\/coverage\/[a-z0-9-]+\.json(?:#[\w-]+)?$/.test(source);
  if (path) {
    const [file, tag] = source.split("#");
    const reference = readJson(file);
    if (tag) assert.ok(JSON.stringify(reference).includes('"' + tag + '"'), source);
  } else {
    assert.match(source, /^(?:https?:\/\/\S+\/\S+|(?:conj|lt):\S+|(?:run_[a-z0-9]+|pr\d+)-R\d+|book:.+#.+)$/i);
  }
}

export function checkSamples(bank: Question[], rows = samples) {
  const index = new Map(bank.map(q => [q.id, q]));
  assert.equal(index.size, bank.length, "duplicate question");
  assert.ok(rows.length);
  const seen = new Set<string>();
  for (const s of rows) {
    assert.ok(!seen.has(s.id), "duplicate sample " + s.id);
    seen.add(s.id);
    const q = index.get(s.id);
    assert.ok(q, "retired or unknown question " + s.id);
    assert.equal(q.kind, s.kind, s.id);
    assert.equal(q.stem, s.stem, s.id);
    assert.ok(s.stem.trim() && s.source.trim(), s.id);
    checkSource(s.source);
    const values = new Set<string>();
    for (const result of ["right", "wrong"] as const) {
      assert.ok(Array.isArray(s[result]) && s[result].length, s.id);
      for (const input of s[result]) {
        assert.equal(Array.isArray(input), q.kind === "o", s.id);
        if (Array.isArray(input)) assert.ok(input.length && input.every(w => w.trim()), s.id);
        const key = keyOf(input);
        assert.ok(key && !values.has(key), s.id + " empty/duplicate " + key);
        values.add(key);
        assert.equal(q.grade(input), result, s.id + " " + key);
        if (s.explicit && result === "right") assert.ok(q.answers.includes(input), s.id + " " + key);
      }
    }
    if (s.exact) assert.deepEqual([...q.answers].sort(), [...s.right].sort(), s.id);
  }
}
