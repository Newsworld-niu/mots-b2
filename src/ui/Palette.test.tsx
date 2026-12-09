import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AtlasContext } from "../atlas/context";
import type { GrammarData } from "../lib/grammar";
import { go } from "../lib/router";
import { flush, resetProgress, store } from "../store/store";
import { evictingAtlas } from "../test-atlas";
import { Palette } from "./Palette";

const grammar: GrammarData = JSON.parse(readFileSync(new URL("../../public/atlas/grammar.json", import.meta.url), "utf8"));
const atlas = evictingAtlas([]).atlas;
const realFetch = globalThis.fetch;

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  go({ page: "today" }, null, true);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.endsWith("atlas/grammar.json")) {
      return new Response(JSON.stringify(grammar), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
});

afterEach(() => {
  cleanup();
  resetProgress();
  flush();
  globalThis.fetch = realFetch;
  resetTestDom();
});

test("Palette searches built-in point pitfalls and navigates to #/grammar?p=present", async () => {
  let closed = 0;
  const view = render(
    <AtlasContext.Provider value={atlas}>
      <Palette open={true} onClose={() => closed++} />
    </AtlasContext.Provider>,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "ils voyent" } });

  const option = await waitFor(() => {
    const el = document.getElementById("pal-g:present");
    assert.ok(el, "present grammar point option should render for built-in pitfall 'ils voyent'");
    return el;
  });
  assert.match(option.textContent ?? "", /现在时/);

  fireEvent.click(option);
  assert.ok(closed >= 1, "palette closes after selecting point");
  await waitFor(() => assert.equal(window.location.hash, "#/grammar?p=present"));
  view.unmount();
});

test("Palette searches matrix pitfalls and navigates via Enter to #/grammar?sheet=1&section=mat-cest-ilest", async () => {
  let closed = 0;
  const view = render(
    <AtlasContext.Provider value={atlas}>
      <Palette open={true} onClose={() => closed++} />
    </AtlasContext.Provider>,
  );
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "c'est belle" } });

  const option = await waitFor(() => {
    const el = document.getElementById("pal-gm:mat-cest-ilest");
    assert.ok(el, "mat-cest-ilest matrix option should render for built-in matrix pitfall 'c'est belle'");
    return el;
  });
  assert.match(option.textContent ?? "", /对比表 · C'est ou il est \?/);

  const allOptions = [...document.querySelectorAll('[role="option"]')];
  const idx = allOptions.indexOf(option);
  assert.ok(idx >= 0);
  for (let i = 0; i < idx; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
  await waitFor(() => assert.equal(option.getAttribute("aria-selected"), "true"));

  fireEvent.keyDown(input, { key: "Enter" });
  assert.ok(closed >= 1, "palette closes after pressing Enter on matrix");
  await waitFor(() => assert.equal(window.location.hash, "#/grammar?sheet=1&section=mat-cest-ilest"));
  view.unmount();
});
