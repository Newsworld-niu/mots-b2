import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, render } from "@testing-library/react";
import { AtlasContext, useEntry } from "./context";
import { withUserData } from "./merge";
import type { Atlas, Entry } from "./types";
import { evictingAtlas, testEntry } from "../test-atlas";

afterEach(() => {
  cleanup();
  resetTestDom();
});

/** What useEntry gave on each render, for the id shown. */
function probe() {
  const seen: (Entry | undefined)[] = [];
  const errors: (string | null)[] = [];
  function Probe({ id }: { id: string | null }) {
    const { entry, error } = useEntry(id);
    seen.push(entry);
    errors.push(error);
    return <p className="probe">{entry ? `${entry.id}:${entry.senses.map((s) => s.zh).join("/")}` : error ? `error:${error}` : "loading"}</p>;
  }
  const view = (atlas: Atlas, id: string | null) => (
    <AtlasContext.Provider value={atlas}>
      <Probe id={id} />
    </AtlasContext.Provider>
  );
  return { seen, errors, view };
}

const text = () => document.querySelector(".probe")?.textContent;
const tick = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));

test("useEntry: a cached entry is there on the first render", () => {
  const { atlas } = evictingAtlas([testEntry("site", "site", "网站")]);
  const { seen, view } = probe();
  render(view(atlas, "site"));
  assert.equal(text(), "site:网站");
  assert.ok(seen.every(Boolean), "never shown as loading");
});

test("useEntry: the same word in a changed atlas whose cache lost it keeps the old entry, then shows the changed one", async () => {
  const base = evictingAtlas([testEntry("site", "site", "网站"), testEntry("lieu", "lieu", "地方")]);
  const { seen, view } = probe();
  const r = render(view(withUserData(base.atlas, undefined, undefined), "site"));
  assert.equal(text(), "site:网站");

  // the chunk was pushed out of the cache, then the learner adds a meaning: a new atlas, peek misses
  base.evict("site");
  base.hold();
  const edited = withUserData(base.atlas, undefined, { site: { senses: [{ pos: "n.m.", zh: "场所" }] } });
  assert.equal(edited.peek("site"), undefined);
  seen.length = 0;
  r.rerender(view(edited, "site"));
  assert.equal(text(), "site:网站", "the card stays on the screen while the entry loads again");
  assert.ok(seen.every(Boolean), "never undefined: the card is not unmounted");

  base.release();
  await tick();
  assert.equal(text(), "site:网站/场所", "the changed entry replaces it once loaded");
  assert.ok(seen.every(Boolean));
});

test("useEntry: another word that is not cached shows loading; a deleted own word is gone at once (not found)", async () => {
  const base = evictingAtlas([testEntry("site", "site", "网站"), testEntry("lieu", "lieu", "地方")]);
  const { view } = probe();
  const r = render(view(base.atlas, "site"));
  base.evict("lieu");
  base.hold();
  r.rerender(view(base.atlas, "lieu"));
  assert.equal(text(), "loading", "a different word does not show the previous one");
  base.release();
  await tick();
  assert.equal(text(), "lieu:地方");

  // an own word, then deleted: the id is not in the atlas any more
  const custom = { "u-abcd1": { w: "truc", pos: "n.m.", zh: "东西", created: 1 } };
  r.rerender(view(withUserData(base.atlas, custom, undefined), "u-abcd1"));
  assert.equal(text(), "u-abcd1:东西");
  r.rerender(view(withUserData(base.atlas, {}, undefined), "u-abcd1"));
  assert.equal(text(), "error:没有找到词条 u-abcd1", "a deleted word is not kept: it is gone");
});

test("useEntry: another word list (atlas id) does not keep the entry", () => {
  const a = evictingAtlas([testEntry("site", "site", "网站")], { id: "one" });
  const b = evictingAtlas([testEntry("site", "site", "网站（二）")], { id: "two" });
  const { view } = probe();
  const r = render(view(a.atlas, "site"));
  b.evict("site");
  b.hold();
  r.rerender(view(b.atlas, "site"));
  assert.equal(text(), "loading");
});

test("useEntry: a word the atlas does not have (an old link) is an error at once, not a spinner forever", async () => {
  const base = evictingAtlas([testEntry("site", "site", "网站")]);
  const { view } = probe();
  render(view(base.atlas, "nonexistent"));
  assert.equal(text(), "error:没有找到词条 nonexistent");
  await tick();
  assert.equal(text(), "error:没有找到词条 nonexistent");
  assert.equal(base.loads(), 0, "nothing is loaded for it");
});

test("useEntry: loads ending in another order do not show the earlier word", async () => {
  const base = evictingAtlas([testEntry("site", "site", "网站"), testEntry("lieu", "lieu", "地方")]);
  base.evict("site");
  base.evict("lieu");
  base.hold();
  const { view } = probe();
  const r = render(view(base.atlas, "lieu"));
  r.rerender(view(base.atlas, "site"));
  assert.equal(text(), "loading");
  base.releaseId("site");
  await tick();
  assert.equal(text(), "site:网站");
  base.releaseId("lieu");
  await tick();
  assert.equal(text(), "site:网站", "the slower load of the word left behind changes nothing");
});

test("useEntry: a failed load shows its error; another try in a changed atlas does not show the old error meanwhile", async () => {
  const base = evictingAtlas([testEntry("site", "site", "网站"), testEntry("lieu", "lieu", "地方")]);
  base.evict("site");
  base.failNext("site");
  const { errors, view } = probe();
  const r = render(view(base.atlas, "site"));
  await tick();
  assert.equal(text(), "error:词条加载失败（503）");

  // the learner changes another card: a new atlas, the word is loaded again
  base.hold();
  errors.length = 0;
  r.rerender(view(withUserData(base.atlas, { "u-abcd1": { w: "truc", pos: "n.m.", zh: "东西", created: 1 } }, undefined), "site"));
  assert.equal(text(), "loading");
  assert.ok(errors.every((x) => x === null), "the old error is not shown while loading again");
  base.release();
  await tick();
  assert.equal(text(), "site:网站");
  assert.ok(errors.every((x) => x === null));
});

test("useEntry: missed while rendering, cached before the effect ran: shown without loading", async () => {
  const base = evictingAtlas([testEntry("site", "site", "网站")]);
  let misses = 1;
  // another card loads the chunk between this render and its effect
  const atlas: Atlas = { ...base.atlas, peek: (id) => (misses-- > 0 ? undefined : base.atlas.peek(id)) };
  const { view } = probe();
  render(view(atlas, "site"));
  await tick();
  assert.equal(text(), "site:网站", "not stuck on loading");
  assert.equal(base.loads(), 0, "no load was needed");
});
