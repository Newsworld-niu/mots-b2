import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { morphFrom, transition } from "./motion";

const origDocument = (globalThis as Record<string, unknown>).document;
const origMatchMedia = (globalThis as Record<string, unknown>).matchMedia;

afterEach(() => {
  (globalThis as Record<string, unknown>).document = origDocument;
  (globalThis as Record<string, unknown>).matchMedia = origMatchMedia;
});

function abortError(name: "InvalidStateError" | "AbortError" | "TimeoutError") {
  const err = new Error(`Transition aborted (${name})`);
  err.name = name;
  return err;
}

const ABORT_CASES: readonly { label: string; make: () => Error }[] = [
  { label: "InvalidStateError", make: () => abortError("InvalidStateError") },
  { label: "AbortError", make: () => abortError("AbortError") },
  { label: "TimeoutError (Error)", make: () => abortError("TimeoutError") },
  {
    label: "TimeoutError (DOMException)",
    make: () => new DOMException("Transition was aborted because of timeout in DOM update", "TimeoutError"),
  },
];

const NON_ABORT_CASES: readonly { label: string; err: unknown }[] = [
  { label: "Error", err: new Error("boom") },
  { label: "TypeError", err: new TypeError("bad") },
  { label: "string", err: "string-err" },
  { label: "null", err: null },
];

function createPromiseTracker() {
  const derived: Promise<unknown>[] = [];
  const track = (p: Promise<unknown>) =>
    ({
      catch(onRejected?: (e: unknown) => unknown) {
        const next = p.catch(onRejected);
        derived.push(next);
        return next;
      },
      then(onFulfilled?: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) {
        const next = p.then(onFulfilled, onRejected);
        derived.push(next);
        return next;
      },
    }) as unknown as Promise<unknown>;
  return { derived, track };
}

test("transition and morphFrom swallow InvalidStateError, AbortError, and TimeoutError asynchronously", async () => {
  (globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);

  try {
    for (const { label, make } of ABORT_CASES) {
      (globalThis as Record<string, unknown>).document = {
        startViewTransition(cb: () => void) {
          cb();
          return {
            ready: Promise.reject(make()),
            updateCallbackDone: Promise.reject(make()),
            finished: Promise.reject(make()),
          };
        },
      };

      let updated = false;
      transition(() => {
        updated = true;
      });
      assert.equal(updated, true, `transition should run update (${label})`);

      const el = { style: { viewTransitionName: "" } } as unknown as HTMLElement;
      let morphed = false;
      morphFrom(el, () => {
        morphed = true;
      });
      assert.equal(morphed, true, `morphFrom should run update (${label})`);

      await new Promise((r) => setTimeout(r, 20));
      assert.equal(el.style.viewTransitionName, "", `morphFrom should reset viewTransitionName (${label})`);
    }
    assert.equal(unhandled.length, 0, `unexpected unhandledRejections: ${String(unhandled)}`);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("transition and morphFrom fall back to update when startViewTransition throws an abort error synchronously", () => {
  (globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false });

  for (const { label, make } of ABORT_CASES) {
    (globalThis as Record<string, unknown>).document = {
      startViewTransition() {
        throw make();
      },
    };

    let tUpdated = false;
    transition(() => {
      tUpdated = true;
    });
    assert.equal(tUpdated, true, `transition sync fallback (${label})`);

    const el = { style: { viewTransitionName: "" } } as unknown as HTMLElement;
    let mUpdated = false;
    morphFrom(el, () => {
      mUpdated = true;
    });
    assert.equal(mUpdated, true, `morphFrom sync fallback (${label})`);
    assert.equal(el.style.viewTransitionName, "", `morphFrom sync reset (${label})`);
  }
});

test("morphFrom resets viewTransitionName when startViewTransition skips callback and rejects with abort error", async () => {
  (globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false });
  const unhandled: unknown[] = [];
  const onUnhandled = (e: unknown) => unhandled.push(e);
  process.on("unhandledRejection", onUnhandled);

  try {
    (globalThis as Record<string, unknown>).document = {
      startViewTransition() {
        return {
          ready: Promise.reject(new DOMException("Transition was aborted because of timeout in DOM update", "TimeoutError")),
          finished: Promise.reject(abortError("InvalidStateError")),
          updateCallbackDone: Promise.reject(abortError("AbortError")),
        };
      },
    };

    const el = { style: { viewTransitionName: "" } } as unknown as HTMLElement;
    morphFrom(el, () => {});
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(el.style.viewTransitionName, "");
    assert.equal(unhandled.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("transition and morphFrom rethrow non-abort errors synchronously without fallback", () => {
  (globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false });

  for (const { label, err } of NON_ABORT_CASES) {
    (globalThis as Record<string, unknown>).document = {
      startViewTransition() {
        throw err;
      },
    };

    let tUpdated = false;
    assert.throws(
      () =>
        transition(() => {
          tUpdated = true;
        }),
      (caught: unknown) => caught === err,
      `transition should rethrow ${label}`,
    );
    assert.equal(tUpdated, false, `transition should not fall back on ${label}`);

    const el = { style: { viewTransitionName: "" } } as unknown as HTMLElement;
    let mUpdated = false;
    assert.throws(
      () =>
        morphFrom(el, () => {
          mUpdated = true;
        }),
      (caught: unknown) => caught === err,
      `morphFrom should rethrow ${label}`,
    );
    assert.equal(mUpdated, false, `morphFrom should not fall back on ${label}`);
    assert.equal(el.style.viewTransitionName, "", `morphFrom should clear viewTransitionName before rethrowing ${label}`);
  }
});

test("transition and morphFrom propagate non-abort rejections on ready, updateCallbackDone, and finished", async () => {
  (globalThis as Record<string, unknown>).matchMedia = () => ({ matches: false });

  for (const { label, err } of NON_ABORT_CASES) {
    // transition
    {
      const { derived, track } = createPromiseTracker();
      (globalThis as Record<string, unknown>).document = {
        startViewTransition(cb: () => void) {
          cb();
          return {
            ready: track(Promise.reject(err)),
            updateCallbackDone: track(Promise.reject(err)),
            finished: track(Promise.reject(err)),
          };
        },
      };
      transition(() => {});
      assert.equal(derived.length, 3, `transition should attach guards to all 3 promises (${label})`);
      await Promise.all(derived.map((p) => assert.rejects(p, (caught: unknown) => caught === err)));
    }

    // morphFrom (skip cb so viewTransitionName stays set until finished settles)
    {
      const { derived, track } = createPromiseTracker();
      (globalThis as Record<string, unknown>).document = {
        startViewTransition() {
          return {
            ready: track(Promise.reject(err)),
            updateCallbackDone: track(Promise.reject(err)),
            finished: track(Promise.reject(err)),
          };
        },
      };
      const el = { style: { viewTransitionName: "" } } as unknown as HTMLElement;
      morphFrom(el, () => {});
      assert.equal(derived.length, 3, `morphFrom should attach guards to all 3 promises (${label})`);
      await Promise.all(derived.map((p) => assert.rejects(p, (caught: unknown) => caught === err)));
      assert.equal(el.style.viewTransitionName, "", `morphFrom should clear viewTransitionName when finished rejects (${label})`);
    }
  }
});
