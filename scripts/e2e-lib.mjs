/** @param {unknown} error */
export function firstLineError(error) {
  if (error instanceof Error) return error.message.split("\n")[0];
  return String(error).split("\n")[0];
}

/**
 * Run an awaited wait step, returning "" on success or the first line of the error on failure.
 * @param {Promise<unknown>} waitPromise
 * @returns {Promise<string>}
 */
export async function captureWaitError(waitPromise) {
  try {
    await waitPromise;
    return "";
  } catch (error) {
    return firstLineError(error);
  }
}

/**
 * Evaluate an E2E check whose prerequisite waits may fail.
 * Any non-empty wait error makes `ok` false even when the subsequent state check looks true.
 * @param {boolean} condition
 * @param {readonly (string | null | undefined)[]} waitErrors
 * @param {string} [extraDetail]
 */
export function evaluateWaitCheck(condition, waitErrors, extraDetail = "") {
  const errors = waitErrors.map((e) => (e ?? "").trim()).filter(Boolean);
  const ok = Boolean(condition) && errors.length === 0;
  const errText = errors.join(" | ");
  const detail = extraDetail ? (errText ? `${extraDetail} err=${errText}` : extraDetail) : errText;
  return { ok, detail };
}
