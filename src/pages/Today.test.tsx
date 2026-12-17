import { resetTestDom, testWindow } from "../test-dom";
import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AtlasContext } from "../atlas/context";
import { evictingAtlas, testEntry } from "../test-atlas";
import { dayKey, defaultSettings, flush, resetProgress, store } from "../store/store";
import { review, Rating } from "../store/srs";
import { CountPicker } from "../ui/CountPicker";

register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));
const { Today } = await import("./Today");
const { atlas } = evictingAtlas([testEntry("chat", "chat", "猫"), testEntry("chien", "chien", "狗")]);
const originalFetch = globalThis.fetch;

beforeEach(() => {
  Object.assign(globalThis, {
    screen: testWindow.screen, ResizeObserver: testWindow.ResizeObserver, IntersectionObserver: testWindow.IntersectionObserver,
    matchMedia: testWindow.matchMedia.bind(testWindow), devicePixelRatio: testWindow.devicePixelRatio,
  });
  globalThis.fetch = async () => new Response("{}", { status: 404 });
  store.useDataset("today");
  resetProgress();
  store.settings({ ...defaultSettings, autoplay: false, dailyNew: 100, dailyReviewCap: 2 });
  flush();
});

afterEach(() => {
  cleanup();
  resetProgress();
  flush();
  resetTestDom();
  globalThis.fetch = originalFetch;
});

test("home separates first scores from activity, keeps the total through shortage and permits over-target changes", async () => {
  const now = Date.now();
  store.progress(p => ({
    ...p, cards: { chat: review(undefined, Rating.Good, now) },
    days: { [dayKey()]: { n: 12, r: 30, c: 15, t: 7 } },
  }));
  render(<AtlasContext.Provider value={atlas}><Today /></AtlasContext.Provider>);
  const home = () => document.querySelector(".journey-totals")?.textContent ?? "";
  assert.match(home(), /新词 12\/100/);
  assert.match(home(), /复习 0\/2/);
  assert.match(home(), /缺 87/);
  fireEvent.click(screen.getByRole("button", { name: "调整今日计划" }));
  const input = await screen.findByLabelText("新词今日总量");
  for (const value of ["", "1.5", "-2", "2001"]) {
    fireEvent.change(input, { target: { value } });
    assert.equal(screen.getByText("仅应用到今天").hasAttribute("disabled"), true);
    assert.equal(store.get().progress.today, undefined);
  }
  fireEvent.change(input, { target: { value: "10" } });
  fireEvent.click(screen.getByText("只学新词"));
  fireEvent.click(screen.getByText("仅应用到今天"));
  await waitFor(() => assert.match(home(), /新词 12\/10/));
  assert.equal(store.get().settings.dailyNew, 100);
  assert.equal(store.get().progress.session, null);
  act(() => store.settings({ goal: "exam" }));
  assert.ok(screen.getByRole("button", { name: "调整今日计划" }));
});

test("custom zero and non-preset totals require confirmation and reject signed or decimal input", () => {
  const values: number[] = [];
  render(<CountPicker label="每日复习" min={0} max={300} presets={[30, 80]} value={0} onChange={n => values.push(n)} />);
  const input = screen.getByLabelText("每日复习（0–300）") as HTMLInputElement;
  assert.equal(input.value, "0");
  for (const value of ["-7", "5.4", "", "301", "8"]) fireEvent.change(input, { target: { value } });
  assert.deepEqual(values, []);
  fireEvent.click(screen.getByText("确定"));
  assert.deepEqual(values, [8]);
});
