import assert from "node:assert/strict";
import { test } from "node:test";
import { SOCIAL_TOPICS } from "./communication-social";
import { ESSAY_TASKS, LETTER_TEMPLATE } from "./essay";
import { ESSAY_MODELS } from "./essay-models";
import { EXPRESSIONS, filledEx } from "./expressions";

// OQLF BDL 22101 (grammar rule ri-formal-letter-formulas): salutations is itself the greeting, so
// the discouraged formal-letter closing should not be modeled in writing or communication materials.
const DISCOURAGED = /l['’]expression de mes salutations/i;
// Its published Progress.expr key must survive the wording correction.
const KEPT_CARD = "lettre-l-expression-de-mes-salutations-distinguees";

test("letter closings in writing and communication materials never model the discouraged formal-letter closing", () => {
  for (const m of ESSAY_MODELS) assert.doesNotMatch(m.text, DISCOURAGED, m.taskId);
  assert.doesNotMatch(JSON.stringify(ESSAY_TASKS), DISCOURAGED, "ESSAY_TASKS");
  assert.doesNotMatch(JSON.stringify(LETTER_TEMPLATE), DISCOURAGED, "LETTER_TEMPLATE");
  assert.doesNotMatch(JSON.stringify(SOCIAL_TOPICS), DISCOURAGED, "SOCIAL_TOPICS");
  for (const e of EXPRESSIONS) assert.doesNotMatch(filledEx(e.ex), DISCOURAGED, e.id);
});

test("the original progress key now teaches the recommended expression de + considération closing", () => {
  const e = EXPRESSIONS.find((x) => x.id === KEPT_CARD);
  assert.ok(e, KEPT_CARD);
  assert.equal(e.fr, "l'expression de ma considération distinguée");
  assert.match(e.zh, /崇高的敬意/);
  assert.equal(e.ex, "Je vous prie d'agréer, Monsieur, [" + e.fr + "].");
  assert.doesNotMatch(e.zh + e.exZh, /不建议/);
  assert.match(e.note ?? "", /不建议/);
  assert.match(e.note ?? "", /mes salutations distinguées/);
  assert.match(e.note ?? "", /mes sentiments distingués/);
});
