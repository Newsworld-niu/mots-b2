import assert from "node:assert/strict";
import { test } from "node:test";

test("on load, a pathname deep link is rewritten to its hash route before the first render", async () => {
  const replaced: string[] = [];
  const location = { pathname: "/grammar/causatif", search: "?sheet=s2", hash: "", protocol: "https:", origin: "https://app.test" };
  const win = {
    location,
    history: {
      replaceState: (_s: unknown, _t: string, url: string) => {
        replaced.push(url);
        const u = new URL(url, "https://app.test");
        location.pathname = u.pathname;
        location.search = u.search;
        location.hash = u.hash;
      },
      pushState: () => undefined,
    },
    addEventListener: () => undefined,
  };
  (globalThis as { window?: unknown }).window = win;
  try {
    const router = await import("./router");
    assert.deepEqual(replaced, ["/#/grammar?p=causatif&sheet=s2"]);
    assert.deepEqual(router.currentLocation(), {
      route: { page: "grammar", p: "causatif", sheet: "s2", sprint: undefined, section: undefined },
      word: null,
    });
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test("a pathname deep link to a point opened from a grammar set keeps the set", async () => {
  const { resolvePathnameToHash, parseHash } = await import("./router");
  const h = resolvePathnameToHash("/grammar/ug-abcd1234", "?d=gd-lesson03x&section=practice");
  assert.equal(h, "#/grammar?p=ug-abcd1234&d=gd-lesson03x&section=practice");
  assert.deepEqual(parseHash(h!).route, { page: "grammar", p: "ug-abcd1234", sheet: undefined, sprint: undefined, section: "practice", d: "gd-lesson03x" });
});

test("history-style communication links become hash routes; deeper paths are not app routes", async () => {
  const { resolvePathnameToHash } = await import("./router");
  assert.equal(resolvePathnameToHash("/communication"), "#/communication");
  assert.equal(resolvePathnameToHash("/communication/saluer-aborder"), "#/communication?t=saluer-aborder");
  assert.equal(resolvePathnameToHash("/communication", "?s=restaurant&t=commander-repas"), "#/communication?s=restaurant&t=commander-repas");
  assert.equal(resolvePathnameToHash("/communication/a/b"), null);
  assert.equal(resolvePathnameToHash("/communication/app.js"), null);
});
