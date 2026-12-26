import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { AtlasContext } from "../atlas/context";
import { evictingAtlas, testEntry } from "../test-atlas";
import { setBaseFamiliesForTest } from "../lib/families";
import { flush, store } from "../store/store";
import { FamilyPicker } from "./FamilyPicker";

afterEach(() => {
  cleanup();
  flush();
  resetTestDom();
});

for (const modal of [false, true]) {
  test(`draft deck membership determines invalid families in the ${modal ? "sheet" : "plan"}`, () => {
    store.useDataset("family-decks");
    const ids = ["chat", "chien", "ciel"];
    const { atlas } = evictingAtlas(ids.map(id => testEntry(id, id, id)));
    setBaseFamiliesForTest(ids.map(id => ({ id, name: id, zh: id, words: [id], examples: [] })));
    store.progress(p => ({ ...p, decks: [{ id: "d-voices", created: 1, name: "Animals", words: ids.slice(0, 2) }] }));
    const calls: string[][] = [];
    const view = (decks: string[] | null) => <AtlasContext.Provider value={atlas}>
      <FamilyPicker study side="新词" draftDecks={decks} value={ids} onChange={v => calls.push(v)} />
    </AtlasContext.Provider>;
    const { rerender } = render(view(null));
    assert.equal(screen.queryByText("移除失效词族"), null);
    rerender(view(["d-voices"]));
    if (modal) {
      fireEvent.click(screen.getByRole("button", { name: "选择新词词族" }));
      const dialog = within(screen.getByRole("dialog"));
      fireEvent.click(dialog.getByRole("button", { name: /移除失效词族 ciel/ }));
      assert.ok(dialog.getByText("已选 2 个词族"));
      fireEvent.click(dialog.getByText("应用到学习范围"));
    } else fireEvent.click(screen.getByText("移除失效词族"));
    assert.deepEqual(calls, [["chat", "chien"]]);
    assert.deepEqual(store.get().progress.decks?.[0].words, ["chat", "chien"]);
  });
}
