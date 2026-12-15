import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isValidLocalRoute, pickBrowser, PROJECT_ROOT, resolveRouteUrl, routeSlug } from "./ui-shot-lib.mjs";

const scriptPath = resolve(import.meta.dirname, "ui-shot.mjs");

test("PROJECT_ROOT locates the repository root independently of cwd", () => {
  assert.ok(existsSync(resolve(PROJECT_ROOT, "vite.config.ts")));
});

test("resolveRouteUrl resolves local routes via URL and rejects cross-origin or malformed routes", () => {
  assert.equal(resolveRouteUrl("http://127.0.0.1:5190/", "#/"), "http://127.0.0.1:5190/#/");
  assert.equal(
    resolveRouteUrl("http://127.0.0.1:5190/", "#/grammar?p=present"),
    "http://127.0.0.1:5190/#/grammar?p=present",
  );
  assert.equal(resolveRouteUrl("http://127.0.0.1:5190/", "/atlas"), "http://127.0.0.1:5190/atlas");
  assert.equal(isValidLocalRoute("#/"), true);
  assert.equal(isValidLocalRoute("#/grammar?p=present"), true);
  for (const bad of [
    "https://example.com/",
    "http://127.0.0.1:9999/",
    "//example.com/x",
    "\\\\example.com/x",
    "javascript:alert(1)",
    "http://[::1",
    "",
    " #/",
    "#/bad\nline",
  ]) {
    assert.throws(() => resolveRouteUrl("http://127.0.0.1:5190/", bad), bad);
    assert.equal(isValidLocalRoute(bad), false, bad);
  }
  assert.equal(isValidLocalRoute("http://127.0.0.1:5190/#/"), false);
});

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

test("ui-shot CLI rejects cross-origin and invalid routes with usage exit code 2", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "ui-shot-bad-route-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const badRoute of [
    "https://example.com/",
    "http://127.0.0.1:9999/#/grammar",
    "//example.com/path",
    "\\\\example.com/path",
    "javascript:alert(1)",
    "http://[::1",
    "",
  ]) {
    const res = spawnSync(process.execPath, [scriptPath, "--out", dir, badRoute], {
      cwd: dir,
      encoding: "utf8",
      timeout: 15000,
    });
    assert.equal(res.status, 2, `expected exit 2 for route ${JSON.stringify(badRoute)}, got ${res.status}: ${res.stderr}`);
  }
});
