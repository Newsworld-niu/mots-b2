import assert from "node:assert/strict";
import { test } from "node:test";
import { SOCIAL_TOPICS } from "./communication-social";
import { ESSAY_TASKS, LETTER_TEMPLATE } from "./essay";
import { ESSAY_MODELS } from "./essay-models";
import { EXPRESSIONS, filledEx } from "./expressions";

// OQLF BDL 22101 (grammar rule ri-formal-letter-formulas): salutations is itself the greeting, so
// the discouraged formal-letter closing should not be modeled in writing or communication materials.
const DISCOURAGED = /l['’]expression de mes salutations/i;
// Kept only because its id is the learner's progress key (Progress.expr); it is marked as not recommended.
const KEPT_CARD = "lettre-l-expression-de-mes-salutations-distinguees";

test("letter closings in writing and communication materials never model the discouraged formal-letter closing", () => {
  for (const m of ESSAY_MODELS) assert.doesNotMatch(m.text, DISCOURAGED, m.taskId);
  assert.doesNotMatch(JSON.stringify(ESSAY_TASKS), DISCOURAGED, "ESSAY_TASKS");
  assert.doesNotMatch(JSON.stringify(LETTER_TEMPLATE), DISCOURAGED, "LETTER_TEMPLATE");
  assert.doesNotMatch(JSON.stringify(SOCIAL_TOPICS), DISCOURAGED, "SOCIAL_TOPICS");
  for (const e of EXPRESSIONS) if (e.id !== KEPT_CARD) assert.doesNotMatch(filledEx(e.ex), DISCOURAGED, e.id);
});

test("the card kept for its progress key is marked as not recommended and points to the recommended closings", () => {
  const e = EXPRESSIONS.find((x) => x.id === KEPT_CARD);
  assert.ok(e, KEPT_CARD);
  assert.match(e.zh, /不建议/);
  assert.match(e.ex, /déconseille/);
  assert.match(e.note ?? "", /不建议/);
  assert.match(e.note ?? "", /mes salutations distinguées/);
  assert.match(e.note ?? "", /mes sentiments distingués/);
});
