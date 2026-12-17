import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AtlasContext } from "../atlas/context";
import { evictingAtlas, testEntry } from "../test-atlas";
import { flush, store } from "../store/store";

// Supply the public asset root that Vite normally provides.
register("data:text/javascript," + encodeURIComponent(`
  export async function load(url, ctx, next) {
    if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true };
    const mod = await next(url, ctx);
    if (url.endsWith("/Onboarding.tsx")) mod.source = 'import.meta.env = { BASE_URL: "/" };' + mod.source;
    return mod;
  }
`));
const { Onboarding } = await import("./Onboarding");

afterEach(() => {
  cleanup();
  flush();
  resetTestDom();
});

test("onboarding can finish after waking on the next local day", async t => {
  const now = new Date(2026, 10, 1, 12).getTime();
  t.mock.timers.enable({ apis: ["Date"], now });
  store.useDataset("onboarding-day");
  store.settings({ onboarded: false });
  flush();
  const { atlas } = evictingAtlas([testEntry("site", "site", "网站")]);
  render(<AtlasContext.Provider value={atlas}><Onboarding /></AtlasContext.Provider>);
  t.mock.timers.setTime(now + 86400000);
  act(() => { window.dispatchEvent(new Event("focus")); });
  await act(async () => { fireEvent.click(screen.getByText("出发")); });
  assert.equal(store.get().settings.onboarded, true);
});
