import test from "node:test";
import assert from "node:assert/strict";
import { pickBrowser, routeSlug } from "./ui-shot-lib.mjs";

test("route slugs stay local, preserve the point, and name the home page", () => {
  assert.equal(routeSlug("#/"), "home");
  assert.equal(routeSlug("#/grammar?p=present"), "grammar-p-present");
  assert.equal(routeSlug("#/../../a/b?c"), "a-b-c");
});

test("pickBrowser checks each candidate and honors overrides", () => {
  const pick = (...paths: string[]) => pickBrowser("custom", "bundled", (p: string) => paths.includes(p));
  assert.equal(pick("bundled", "custom"), "custom");
  assert.equal(pick("bundled", "/usr/bin/chromium"), "bundled");
  assert.equal(pick("/usr/bin/chromium", "/usr/bin/google-chrome"), "/usr/bin/chromium");
  assert.equal(pick("/usr/bin/google-chrome"), "/usr/bin/google-chrome");
  assert.equal(pick(), undefined);
});
