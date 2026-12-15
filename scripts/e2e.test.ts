import assert from "node:assert/strict";
import test from "node:test";
import { captureWaitError, evaluateWaitCheck, firstLineError } from "./e2e-lib.mjs";

test("firstLineError extracts the first non-empty line and provides a fallback for blank/empty rejections", () => {
  assert.equal(
    firstLineError(new Error("Timeout 10000ms exceeded.\nCall log:\n  - waiting for .essay-point")),
    "Timeout 10000ms exceeded.",
  );
  assert.equal(firstLineError(new Error("\nwait failed\nmore detail")), "wait failed");
  assert.equal(firstLineError(new Error("   \r\n  \t  \nactual cause")), "actual cause");
  assert.equal(firstLineError(new Error("")), "Error (empty message)");
  assert.equal(firstLineError(new Error("   \n\t  ")), "Error (empty message)");
  assert.equal(firstLineError(""), "wait rejected (empty error)");
  assert.equal(firstLineError("   \n  "), "wait rejected (empty error)");
  assert.equal(firstLineError(null), "wait rejected (empty error)");
  assert.equal(firstLineError("line1\nline2"), "line1");
});

test("captureWaitError separates rejection status from display text for normal, blank-first-line, and empty rejections", async () => {
  assert.deepEqual(await captureWaitError(Promise.resolve("ok")), { ok: true, detail: "" });
  assert.deepEqual(
    await captureWaitError(
      Promise.reject(new Error("locator.waitFor: Timeout 10000ms exceeded.\nwaiting for .essay-point")),
    ),
    { ok: false, detail: "locator.waitFor: Timeout 10000ms exceeded." },
  );
  assert.deepEqual(await captureWaitError(Promise.reject(new Error("\nwait failed"))), {
    ok: false,
    detail: "wait failed",
  });
  assert.deepEqual(await captureWaitError(Promise.reject(new Error(""))), {
    ok: false,
    detail: "Error (empty message)",
  });
  assert.deepEqual(await captureWaitError(Promise.reject("   \n  ")), {
    ok: false,
    detail: "wait rejected (empty error)",
  });
});

test("evaluateWaitCheck fails whenever any wait rejected, including blank-first-line, empty messages, and merged-wait paths", async () => {
  const pass = await captureWaitError(Promise.resolve());
  const blankFirstLine = await captureWaitError(Promise.reject(new Error("\nwait failed")));
  const emptyMsg = await captureWaitError(Promise.reject(new Error("")));
  const whitespaceOnly = await captureWaitError(Promise.reject("   \n\t "));
  const timeout = await captureWaitError(
    Promise.reject(new Error("Timeout 10000ms exceeded.\nCall log:\n  - waiting for selector")),
  );

  // Clean passes and pure condition failure
  assert.deepEqual(evaluateWaitCheck(true, [pass, pass]), { ok: true, detail: "" });
  assert.deepEqual(evaluateWaitCheck(false, [pass, pass]), { ok: false, detail: "" });

  // Single rejection with blank first line or empty/whitespace message still fails with usable detail
  assert.deepEqual(evaluateWaitCheck(true, [blankFirstLine]), { ok: false, detail: "wait failed" });
  assert.deepEqual(evaluateWaitCheck(true, [emptyMsg]), { ok: false, detail: "Error (empty message)" });
  assert.deepEqual(evaluateWaitCheck(true, [whitespaceOnly]), { ok: false, detail: "wait rejected (empty error)" });

  // Rejection state is independent of diagnostic text even if a caller constructs { ok: false, detail: "" }
  assert.deepEqual(evaluateWaitCheck(true, [{ ok: false, detail: "" }]), {
    ok: false,
    detail: "wait rejected (empty error)",
  });

  // Merged-wait path 1 (keepNoteCheck): [essayPointWait, keepNoteBtnWait, keepNoteStoreWait]
  const keepNoteBlankAndTimeout = evaluateWaitCheck(true, [blankFirstLine, pass, timeout]);
  assert.equal(keepNoteBlankAndTimeout.ok, false);
  assert.equal(keepNoteBlankAndTimeout.detail, "wait failed | Timeout 10000ms exceeded.");

  const keepNoteEmptyMiddle = evaluateWaitCheck(true, [pass, emptyMsg, pass]);
  assert.equal(keepNoteEmptyMiddle.ok, false);
  assert.equal(keepNoteEmptyMiddle.detail, "Error (empty message)");

  const keepNoteAllThree = evaluateWaitCheck(true, [emptyMsg, blankFirstLine, timeout]);
  assert.equal(keepNoteAllThree.ok, false);
  assert.equal(keepNoteAllThree.detail, "Error (empty message) | wait failed | Timeout 10000ms exceeded.");

  // Merged-wait path 2 (newTaskCheck): [newTaskTitleWait, newTaskStoreWait] with extraDetail
  const newTaskEmptyAndTimeout = evaluateWaitCheck(
    true,
    [emptyMsg, timeout],
    "title=邀请同学参加读书会 kept=1 calls=essay_task",
  );
  assert.equal(newTaskEmptyAndTimeout.ok, false);
  assert.equal(
    newTaskEmptyAndTimeout.detail,
    "title=邀请同学参加读书会 kept=1 calls=essay_task err=Error (empty message) | Timeout 10000ms exceeded.",
  );

  const newTaskBlankSecond = evaluateWaitCheck(
    true,
    [pass, blankFirstLine],
    "title=邀请同学参加读书会 kept=1 calls=essay_task",
  );
  assert.equal(newTaskBlankSecond.ok, false);
  assert.equal(
    newTaskBlankSecond.detail,
    "title=邀请同学参加读书会 kept=1 calls=essay_task err=wait failed",
  );

  // Passing merged-wait path with extraDetail has no err= suffix
  assert.deepEqual(
    evaluateWaitCheck(true, [pass, pass], "title=邀请同学参加读书会 kept=1 calls=essay_task"),
    { ok: true, detail: "title=邀请同学参加读书会 kept=1 calls=essay_task" },
  );
});
