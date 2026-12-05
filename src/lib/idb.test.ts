import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { createIdb } from "./idb.ts";

function makeFakeFactory() {
  let openCount = 0;
  let failOpens = 0;
  let failFirstTxInvalid = false;
  const instances: Array<{
    closeCalls: number;
    onclose: (() => void) | null;
    onversionchange: (() => void) | null;
  }> = [];
  const data = new Map<string, unknown>();

  const factory = {
    open() {
      openCount++;
      const req: any = { result: undefined, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        if (failOpens > 0) {
          failOpens--;
          req.onerror?.();
          return;
        }
        const meta = { closeCalls: 0, onclose: null as (() => void) | null, onversionchange: null as (() => void) | null };
        instances.push(meta);
        const db: any = {
          objectStoreNames: { contains: () => true },
          createObjectStore: () => {},
          close() {
            meta.closeCalls++;
          },
          set onclose(fn: (() => void) | null) {
            meta.onclose = fn;
          },
          get onclose() {
            return meta.onclose;
          },
          set onversionchange(fn: (() => void) | null) {
            meta.onversionchange = fn;
          },
          get onversionchange() {
            return meta.onversionchange;
          },
          transaction() {
            if (failFirstTxInvalid) {
              failFirstTxInvalid = false;
              const err = new Error("database connection is closing");
              err.name = "InvalidStateError";
              throw err;
            }
            return {
              objectStore: () => ({
                put: (v: unknown, k: string) => {
                  const r: any = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    data.set(k, v);
                    r.result = k;
                    r.onsuccess?.();
                  });
                  return r;
                },
                get: (k: string) => {
                  const r: any = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => {
                    r.result = data.get(k);
                    r.onsuccess?.();
                  });
                  return r;
                },
              }),
            };
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    factory,
    get openCount() {
      return openCount;
    },
    setFailOpens(n: number) {
      failOpens = n;
    },
    setFailFirstTxInvalid(v: boolean) {
      failFirstTxInvalid = v;
    },
    instances,
  };
}

const origIndexedDB = (globalThis as Record<string, unknown>).indexedDB;

afterEach(() => {
  (globalThis as Record<string, unknown>).indexedDB = origIndexedDB;
});

test("createIdb reuses single connection, resets on close/versionchange, and retries InvalidStateError", async () => {
  const fake = makeFakeFactory();
  (globalThis as Record<string, unknown>).indexedDB = fake.factory;

  const idb = createIdb("test-db", 1, () => {});
  const [d1, d2] = await Promise.all([idb.open(), idb.open()]);
  assert.equal(d1, d2);
  assert.equal(fake.openCount, 1, "concurrent opens reuse one connection");

  // Trigger onclose -> next open creates a fresh connection
  fake.instances[0].onclose?.();
  await idb.tx("s", "readwrite", (s) => s.put("val1", "k1"));
  assert.equal(fake.openCount, 2);
  assert.equal(await idb.tx("s", "readonly", (s) => s.get("k1")), "val1");
  assert.equal(fake.openCount, 2);

  // Trigger onversionchange -> closes db and resets cache
  fake.instances[1].onversionchange?.();
  assert.equal(fake.instances[1].closeCalls, 1);
  await idb.open();
  assert.equal(fake.openCount, 3);

  // Stale handle throws InvalidStateError once -> automatically reopens and succeeds
  fake.setFailFirstTxInvalid(true);
  assert.equal(await idb.tx("s", "readonly", (s) => s.get("k1")), "val1");
  assert.equal(fake.openCount, 4);

  // Failed open does not poison cache
  idb.reset();
  fake.setFailOpens(1);
  assert.equal(await idb.open(), null);
  assert.ok(await idb.open());
});

/** A database whose one write succeeds as a request, then whose transaction ends as `end` says. */
function fakeWithTxEnd(end: "complete" | "abort" | "error" | "request-error") {
  type Cb = (() => void) | null;
  interface FakeReq { result: unknown; onsuccess: Cb; onerror: Cb; onupgradeneeded?: Cb }
  interface FakeTx { oncomplete: Cb; onabort: Cb; onerror: Cb; objectStore: () => { put: () => FakeReq } }
  const db = {
    objectStoreNames: { contains: () => true },
    close() {},
    transaction(): FakeTx {
      const t: FakeTx = {
        oncomplete: null,
        onabort: null,
        onerror: null,
        objectStore: () => ({
          put: () => {
            const r: FakeReq = { result: undefined, onsuccess: null, onerror: null };
            queueMicrotask(() => {
              if (end === "request-error") {
                r.onerror?.();
                t.onerror?.();
                t.onabort?.();
                return;
              }
              r.result = "k";
              r.onsuccess?.();
              // the commit comes after the request's success, and may still fail
              queueMicrotask(() => (end === "complete" ? t.oncomplete?.() : end === "abort" ? t.onabort?.() : (t.onerror?.(), t.onabort?.())));
            });
            return r;
          },
        }),
      };
      return t;
    },
  };
  return {
    open() {
      const req: FakeReq = { result: db, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    },
  };
}

test("commit is true only once the transaction has committed, not when the request alone succeeded", async () => {
  for (const [end, want] of [["complete", true], ["abort", false], ["error", false], ["request-error", false]] as const) {
    (globalThis as Record<string, unknown>).indexedDB = fakeWithTxEnd(end);
    const idb = createIdb(`commit-${end}`, 1, () => {});
    assert.equal(await idb.commit("s", (s) => s.put("v", "k")), want, end);
  }
});

test("commit without IndexedDB is false; a stale connection is reopened once", async () => {
  (globalThis as Record<string, unknown>).indexedDB = undefined;
  assert.equal(await createIdb("none", 1, () => {}).commit("s", (s) => s.put("v", "k")), false);
  const fake = makeFakeFactory();
  (globalThis as Record<string, unknown>).indexedDB = fake.factory;
  const idb = createIdb("retry", 1, () => {});
  await idb.open();
  fake.setFailFirstTxInvalid(true);
  // the plain fake fires no transaction events: the write never counts as kept (still pending), and the reopen happened
  const done = idb.commit("s", (s) => s.put("v", "k"));
  const r = await Promise.race([done, new Promise((res) => setTimeout(() => res("pending"), 20))]);
  assert.equal(r, "pending");
  assert.equal(fake.openCount, 2);
});
