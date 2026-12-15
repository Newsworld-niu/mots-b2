import assert from "node:assert/strict";
import test from "node:test";
import { captureWaitError, evaluateWaitCheck, firstLineError } from "./e2e-lib.mjs";

test("firstLineError extracts only the first line of an Error or arbitrary value", () => {
  assert.equal(firstLineError(new Error("Timeout 10000ms exceeded.\nCall log:\n  - waiting for .essay-point")), "Timeout 10000ms exceeded.");
  assert.equal(firstLineError("line1\nline2"), "line1");
});

test("captureWaitError returns empty string on resolve and first line on reject", async () => {
  assert.equal(await captureWaitError(Promise.resolve("ok")), "");
  assert.equal(
    await captureWaitError(Promise.reject(new Error("locator.waitFor: Timeout 10000ms exceeded.\nwaiting for .essay-point"))),
    "locator.waitFor: Timeout 10000ms exceeded.",
  );
});

test("evaluateWaitCheck fails the check whenever any wait error is present, even if the state condition is true", () => {
  // All 5 e2e wait-error scenarios: essayPointErr, keepNoteErr, historyErr, newTaskErr, speakLogErr
  assert.deepEqual(evaluateWaitCheck(true, ["", ""]), { ok: true, detail: "" });
  assert.deepEqual(evaluateWaitCheck(false, ["", ""]), { ok: false, detail: "" });

  // essayPointErr fails -> check must FAIL even though keep-note condition is true
  const essayPointFailed = evaluateWaitCheck(true, ["Timeout waiting for .essay-point", ""]);
  assert.equal(essayPointFailed.ok, false);
  assert.equal(essayPointFailed.detail, "Timeout waiting for .essay-point");

  // Both essayPointErr and keepNoteErr fail -> joined in detail, ok is false
  const bothFailed = evaluateWaitCheck(true, ["essayPoint timeout", "keepNote timeout"]);
  assert.equal(bothFailed.ok, false);
  assert.equal(bothFailed.detail, "essayPoint timeout | keepNote timeout");

  // historyErr / speakLogErr fail -> ok is false
  assert.deepEqual(evaluateWaitCheck(true, ["history timeout"]), { ok: false, detail: "history timeout" });
  assert.deepEqual(evaluateWaitCheck(true, ["speakLog timeout"]), { ok: false, detail: "speakLog timeout" });

  // newTaskErr with extra diagnostic detail -> ok is false and err= appended
  const newTaskFailed = evaluateWaitCheck(true, ["newTask timeout"], "title=邀请同学参加读书会 kept=1 calls=essay_task");
  assert.equal(newTaskFailed.ok, false);
  assert.equal(newTaskFailed.detail, "title=邀请同学参加读书会 kept=1 calls=essay_task err=newTask timeout");

  // newTask passes cleanly without err= suffix
  assert.deepEqual(evaluateWaitCheck(true, [""], "title=邀请同学参加读书会 kept=1 calls=essay_task"), {
    ok: true,
    detail: "title=邀请同学参加读书会 kept=1 calls=essay_task",
  });
});
