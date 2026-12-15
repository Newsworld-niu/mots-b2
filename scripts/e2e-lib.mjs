/**
 * Extract the first non-empty line from an error for concise diagnostics, falling back
 * to error.name or a default label so every rejected wait produces usable diagnostics.
 * @param {unknown} error
 * @returns {string}
 */
export function firstLineError(error) {
  const raw = error instanceof Error ? error.message : error == null ? "" : String(error);
  const firstNonEmpty = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (firstNonEmpty) return firstNonEmpty;
  if (error instanceof Error && error.name && error.name.trim()) {
    return `${error.name.trim()} (empty message)`;
  }
  return "wait rejected (empty error)";
}

/**
 * @typedef {{ ok: true, detail: "" } | { ok: false, detail: string }} WaitOutcome
 */

/**
 * Run an awaited wait step, returning an explicit pass/fail outcome whose rejection
 * state is independent of the error message text.
 * @param {Promise<unknown>} waitPromise
 * @returns {Promise<WaitOutcome>}
 */
export async function captureWaitError(waitPromise) {
  try {
    await waitPromise;
    return { ok: true, detail: "" };
  } catch (error) {
    return { ok: false, detail: firstLineError(error) };
  }
}

/**
 * Evaluate an E2E check whose prerequisite waits may fail.
 * Any rejected wait outcome makes `ok` false even when the subsequent state check looks true
 * or the rejection carried an empty/blank message.
 * @param {boolean} condition
 * @param {readonly (WaitOutcome | string | null | undefined)[]} waitResults
 * @param {string} [extraDetail]
 */
export function evaluateWaitCheck(condition, waitResults, extraDetail = "") {
  let anyFailed = false;
  /** @type {string[]} */
  const details = [];
  for (const item of waitResults) {
    if (item && typeof item === "object") {
      if (!item.ok) {
        anyFailed = true;
        const text = (item.detail ?? "").trim();
        details.push(text || "wait rejected (empty error)");
      }
    } else if (typeof item === "string") {
      const text = item.trim();
      if (text) {
        anyFailed = true;
        details.push(text);
      }
    }
  }
  const ok = Boolean(condition) && !anyFailed;
  const errText = details.join(" | ");
  const detail = extraDetail ? (errText ? `${extraDetail} err=${errText}` : extraDetail) : errText;
  return { ok, detail };
}
