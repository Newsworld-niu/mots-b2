import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { loadOpenAtlas } from "./data";
import type { Entry, IndexRow } from "./types";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const CHUNK = 1000;
const N = 4 * CHUNK;
const idOf = (i: number) => `w${i}`;

/** An index of 4000 words in 4 chunks: three chunks loaded at once hold more entries than the cache keeps (2400). */
function serve() {
  const words = Array.from({ length: N }, (_, i) => [idOf(i), idOf(i), "义", "", 0, 0, 0] as unknown as IndexRow);
  const entry = (i: number): Entry => ({ id: idOf(i), w: idOf(i), uk: "", us: "", senses: [{ pos: "n.m.", zh: "义", en: "" }], ex: [], col: [], fam: [], syn: [], ant: [], tip: "", cefr: "A1", topic: "t", m: 0 });
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const u = String(input);
    asked.push(u);
    if (u.endsWith("/atlas/index.json"))
      return new Response(JSON.stringify({ id: "t", name: "t", count: N, examples: 0, illustrated: 0, chunk: CHUNK, topics: [["t", "t"]], cefr: ["A1"], words }));
    const m = u.match(/entries\/(\d+)\.json$/);
    if (m) {
      const n = Number(m[1]);
      return new Response(JSON.stringify(Array.from({ length: CHUNK }, (_, k) => entry(n * CHUNK + k))));
    }
    return new Response("", { status: 404 });
  }) as typeof fetch;
  return asked;
}

test("loadOpenAtlas: an entry asked for while other chunks load at once is found, even when they push it out of the cache", async () => {
  const asked = serve();
  const atlas = await loadOpenAtlas();
  // the first word of chunks 0, 1 and 2 at once: chunk 0 is cached first, then mostly pushed out by the other two
  const got = await Promise.all([idOf(0), idOf(CHUNK), idOf(2 * CHUNK)].map((id) => atlas.entry(id)));
  assert.deepEqual(
    got.map((e) => e.id),
    [idOf(0), idOf(CHUNK), idOf(2 * CHUNK)],
  );
  // the entry asked for is cached again for the card that shows it
  assert.equal(atlas.peek(idOf(0))?.id, idOf(0));
  assert.equal(asked.filter((u) => u.includes("entries/")).length, 3, "each chunk loaded once");
});

test("loadOpenAtlas: a chunk asked for twice at once is loaded once; the cache keeps a whole session (2400 entries)", async () => {
  const asked = serve();
  const atlas = await loadOpenAtlas();
  await Promise.all([atlas.entry(idOf(1)), atlas.entry(idOf(2)), atlas.entry(idOf(CHUNK + 1))]);
  assert.equal(asked.filter((u) => u.includes("entries/")).length, 2);
  // two chunks (2000 entries) fit: nothing loaded is pushed out
  assert.ok(atlas.peek(idOf(3)));
  assert.ok(atlas.peek(idOf(CHUNK + 999)));
});

test("loadOpenAtlas: a word not in the index is an error", async () => {
  serve();
  const atlas = await loadOpenAtlas();
  await assert.rejects(atlas.entry("nope"), /没有找到词条 nope/);
});
