import type { CardHeavyBackend, CardHeavyIndex } from "./card-heavy";
import { mergeHydratedCards, applyCommitResult, reattachCards, cardHeavyConsistent, heavyChangesOf } from "./card-heavy-io";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { compactCardHeavyForLocalStorage, extractCardHeavy, readCardHeavyIndex, setCardHeavyBackendForTest, stripCardHeavy } from "./card-heavy";
import { createMemoryCardHeavyBackend, idbCardHeavyBackend, resetCardHeavyIdbConnection, sanitizeCardHeavyFields } from "./card-heavy-io";
import { commitJourney, emptyProgress, exportBackup, exportBackupAsync, flush, handleStorageEvent, importBackupAsync, journeyGuard, resetProgress, store, toggleBookmark, type CustomWord, type Progress, type WordEdit } from "./store";
import { createCustomWord, planExplanationBatch, removeFromDeck } from "./decks";
import { dailyDefaults } from "./daily";
import { createBatchExplainer, type BatchDeps, type BatchJob } from "../ai/batch-explain";
import type { WordExplanation } from "../ai/tasks/lexicon";
import type { Entry } from "../atlas/types";
import { testEntry } from "../test-atlas";

function memoryStorage(opts?: { quota?: number }) {
  const map = new Map<string, string>();
  let fail = false;
  return {
    map,
    setFail(v: boolean) {
      fail = v;
    },
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (fail || (opts?.quota !== undefined && v.length > opts.quota)) throw new Error("QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;
const origIndexedDb = (globalThis as Record<string, unknown>).indexedDB;

afterEach(() => {
  setCardHeavyBackendForTest(null);
  (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  (globalThis as Record<string, unknown>).indexedDB = origIndexedDb;
});

const tick = () => new Promise((r) => setTimeout(r, 5));

/** A word list with every kind of card content the learner can add (fam: [] and a content-only edit included). */
function richProgress(ds: string): Progress {
  const edits: Record<string, WordEdit> = {
    maison: { replaceContent: true, zh: "房子", ex: [{ fr: "Une grande maison.", zh: "一栋大房子。" }], col: ["maison de campagne｜乡间别墅"], tip: "阴性名词", syn: ["demeure (住所)"], ant: [], fam: [] },
    chat: { senses: [{ pos: "n.m.", zh: "猫" }], fam: ["chaton (小猫)"] },
    lire: { zh: "读", hideEx: [1] },
  };
  // a content-only edit: no light field at all
  delete edits.maison.ant;
  const custom: Record<string, CustomWord> = {
    "u-abcd1234": { w: "truc", pos: "n.m.", zh: "东西", created: 100, ex: [{ fr: "C'est un truc.", zh: "这是个东西。" }], note: "口语", col: ["un truc de ouf｜疯狂的事"], syn: ["chose (东西)"] },
    "u-light001": { w: "bidule", pos: "n.m.", zh: "玩意儿", created: 200 },
  };
  return { ...emptyProgress(ds), edits, custom, decks: [{ id: "d-test0001", name: "测试", created: 1, words: ["maison", "chat", "u-abcd1234"] }] };
}

function setup(ds: string, stored?: unknown, opts?: { quota?: number }) {
  const ls = memoryStorage(opts);
  (globalThis as Record<string, unknown>).localStorage = ls;
  (globalThis as Record<string, unknown>).indexedDB = undefined;
  const mem = createMemoryCardHeavyBackend();
  setCardHeavyBackendForTest(mem.backend);
  if (stored !== undefined) ls.map.set(`word-atlas:v2:${ds}`, JSON.stringify(stored));
  return { ls, mem, key: `word-atlas:v2:${ds}` };
}

function barrier() {
  let open!: () => void;
  const promise = new Promise<void>(resolve => { open = resolve; });
  return { promise, open };
}

function gated(backend: CardHeavyBackend, method: "readDataset" | "readKeys" | "commit", after = true) {
  const entered = barrier(), release = barrier();
  let first = true;
  async function intercept<T>(run: () => Promise<T>): Promise<T> {
    if (!first) return run();
    first = false;
    const value = after ? await run() : undefined;
    entered.open();
    await release.promise;
    return after ? value! : run();
  }
  const controlled: CardHeavyBackend = { ...backend };
  if (method === "commit") controlled.commit = op => intercept(() => backend.commit(op));
  if (method === "readKeys") controlled.readKeys = (ds, keys) => intercept(() => backend.readKeys(ds, keys));
  if (method === "readDataset") controlled.readDataset = ds => intercept(() => backend.readDataset(ds));
  return { backend: controlled, entered: entered.promise, open: release.open };
}

async function migrated(ds: string) {
  const p = richProgress(ds);
  const fixture = setup(ds, p);
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  const disk = () => JSON.parse(fixture.ls.getItem(fixture.key)!);
  const publish = (value: unknown) => {
    const text = JSON.stringify(value);
    fixture.ls.setItem(fixture.key, text);
    handleStorageEvent({ key: fixture.key, newValue: text });
  };
  return { ...fixture, p, disk, publish };
}

for (const cold of [false, true]) test(cold ? "[race-1a-cold]" : "[race-1a-live]", async () => {
  const ds = "old-page-" + cold;
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const old = disk();
  delete old.cardHeavyIndex;
  old.edits.maison.tip = "outdated";
  old.edits.maison.ant = ["new"];
  if (cold) {
    ls.setItem(key, JSON.stringify(old));
    store.useDataset(ds);
    assert.ok(await store.waitHydrated(ds));
  } else publish(old);
  flush();
  await tick();
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, p.edits!.maison.tip);
  assert.deepEqual(mem.cards.get(ds + ":e:maison")?.fields.ant, ["new"]);
  assert.ok(mem.cards.has(ds + ":e:chat"));
  assert.ok(disk().cardHeavyIndex);
  const n = mem.commits();
  publish(old);
  flush();
  await tick();
  assert.equal(mem.commits(), n);
});

test("[race-1b-fallback] full copy survives flush before commit", async () => {
  const ds = "full-copy";
  const { mem, p, disk, publish } = await migrated(ds);
  const rev = disk().cardHeavyIndex.rev;
  const gate = gated(mem.backend, "commit", false);
  setCardHeavyBackendForTest(gate.backend);
  store.progress(cur => ({ ...cur, edits: { ...cur.edits, lire: { tip: "dirty" } } }));
  const fallback = structuredClone(p);
  delete fallback.edits!.chat;
  fallback.edits!.maison.tip = "remote";
  publish({ ...fallback, cardHeavyFallbackRev: rev });
  flush();
  await gate.entered;
  const saved = disk();
  const crashSnapshot = await mem.backend.readDataset(ds);
  gate.open();
  await tick();
  assert.equal(saved.cardHeavyFallbackRev, rev);
  assert.equal(saved.edits.lire.tip, "dirty");
  assert.equal(saved.edits.maison.tip, "remote");
  assert.equal(saved.edits.chat, undefined);
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  assert.ok(disk().cardHeavyIndex);
  // Start with precisely the localStorage and IDB copies that survived closing
  // the first page before its gated transaction ran.
  assert.ok(crashSnapshot.ok && crashSnapshot.meta);
  const reopened = setup(ds, saved);
  reopened.mem.meta.set(ds, crashSnapshot.meta);
  for (const record of crashSnapshot.records) reopened.mem.cards.set(record.key, record);
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(reopened.mem.cards.has(ds + ":e:chat"), false);
  assert.equal(reopened.mem.cards.get(ds + ":e:lire")?.fields.tip, "dirty");
  assert.equal(reopened.mem.cards.get(ds + ":e:maison")?.fields.tip, "remote");
});

test("[race-1b-fallback] a preceding transaction cannot compact a later fallback", async () => {
  const ds = "fallback-during-commit";
  const { mem, p, publish, disk } = await migrated(ds);
  const fallbackRev = disk().cardHeavyIndex.rev;
  const previous = gated(mem.backend, "commit");
  setCardHeavyBackendForTest(previous.backend);
  const writing = store.commitCardsWithJob(ds, null);
  await previous.entered;
  const recovery = gated(mem.backend, "commit", false);
  setCardHeavyBackendForTest(recovery.backend);
  publish({ ...p, edits: { ...p.edits, chat: { tip: "fallback" } }, cardHeavyFallbackRev: fallbackRev });
  flush();
  previous.open();
  await writing;
  await recovery.entered;
  const duringRecovery = disk();
  recovery.open();
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(duringRecovery.cardHeavyFallbackRev, fallbackRev);
  assert.equal(duringRecovery.edits.chat.tip, "fallback");
  assert.equal(mem.cards.get(ds + ":e:chat")?.fields.tip, "fallback");
  assert.ok(disk().cardHeavyIndex);
});

test("[race-1c-error-flush] preserve old and fallback writes", async () => {
  const ds = "err-flush";
  const { mem, p, disk, publish } = await migrated(ds);
  mem.fail.read = true;
  store.useDataset(ds);
  assert.equal(await store.waitHydrated(ds), false);
  for (const value of [p, { ...p, cardHeavyFallbackRev: 1 }]) {
    store.progress(cur => ({ ...cur, target: 42 }));
    publish(value);
    flush();
    assert.equal(disk().cardHeavyIndex, undefined);
    assert.equal(disk().edits.maison.tip, p.edits!.maison.tip);
  }
  await store.waitHydrated(ds);
});

test("[race-2-hydrating] six announcements during snapshots", async () => {
  const ds = "six-reads";
  const { mem, disk, publish } = await migrated(ds);
  const value = disk();
  let reads = 0;
  setCardHeavyBackendForTest({ ...mem.backend, async readDataset(id) {
    const snapshot = await mem.backend.readDataset(id);
    if (++reads <= 6) {
      const put = await mem.backend.commit({ datasetId: ds, replacedAt: 0, minRev: 0, changes: [{ kind: "e", id: "chat", set: { tip: String(reads) }, unset: [] }] });
      assert.ok(put.ok);
      value.cardHeavyIndex.rev = value.cardHeavyIndex.e.chat = put.rev;
      publish(value);
    }
    return snapshot;
  } });
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  assert.equal(store.get().progress.edits!.chat.tip, "6");
  assert.equal(reads, 7);
});

test("[race-2-hydrating] a peer completes the first migration during an empty snapshot", async () => {
  const ds = "peer-first-migration";
  const { mem, key, ls } = setup(ds, emptyProgress(ds));
  const gate = gated(mem.backend, "readDataset");
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  const result = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, replace: true,
    puts: [{ kind: "e", id: "chat", fields: { tip: "peer" } }] });
  assert.ok(result.ok);
  const text = JSON.stringify({ ...emptyProgress(ds), cardHeavyIndex: { v: 1, rev: result.rev, e: { chat: result.rev } } });
  ls.setItem(key, text);
  handleStorageEvent({ key, newValue: text });
  gate.open();
  assert.ok(await store.waitHydrated(ds));
  assert.equal(store.get().progress.edits?.chat?.tip, "peer");
});

for (const retry of [false, true]) test("[race-3-half-init] set/unset/delete retry=" + retry, async () => {
  const ds = "half-" + retry;
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const compact = disk();
  ls.setItem(key, JSON.stringify(p));
  mem.fail.read = true;
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  store.progress(cur => {
    const edits = structuredClone(cur.edits!);
    edits.lire.tip = "new";
    delete edits.maison.tip;
    delete edits.chat;
    return { ...cur, edits };
  });
  const gen = store.datasetGen();
  mem.fail.read = retry;
  publish(compact);
  assert.equal(store.datasetGen(), gen);
  if (retry) {
    assert.equal(await store.waitHydrated(ds), false);
    mem.fail.read = false;
    store.retryCardHeavy();
  }
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.get(ds + ":e:lire")?.fields.tip, "new");
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, undefined);
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.lire?.tip, "new");
  assert.equal(store.get().progress.edits?.maison?.tip, undefined);
  assert.equal(store.get().progress.edits?.chat, undefined);
});

for (const retry of [false, true]) test("[compact-unseen] half-initialized custom words, retry=" + retry, async () => {
  const ds = "compact-unseen-" + retry;
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const compact = disk();
  const existing = { ...p.custom!["u-light001"], note: "existing", ex: [{ fr: "Un mot.", zh: "一个词。" }] };
  const added = { ...existing, note: "new" };
  p.custom!["u-old00001"] = existing;
  ls.setItem(key, JSON.stringify(p));
  mem.fail.read = true;
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  store.progress(cur => ({ ...cur, custom: { ...cur.custom, "u-new0001": added } }));
  mem.fail.read = retry;
  publish(compact);
  if (retry) {
    assert.equal(await store.waitHydrated(ds), false);
    mem.fail.read = false;
    store.retryCardHeavy();
  }
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.ok(await reopen(ds));
  for (const [id, word] of Object.entries({ "u-old00001": existing, "u-new0001": added })) {
    assert.equal(mem.cards.get(ds + ":c:" + id)?.fields.note, word.note);
    assert.deepEqual(mem.cards.get(ds + ":c:" + id)?.fields.ex, word.ex);
    assert.ok(disk().cardHeavyIndex.c[id] > 0);
    assert.deepEqual(store.get().progress.custom?.[id], word);
  }
});

for (const mode of ["synced", "legacy", "half"]) test("[older-fallback] " + mode, async () => {
  const ds = "older-fallback-" + mode;
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const compact = disk(), fallback = compact.cardHeavyIndex.rev;
  const peer = await mem.backend.commit({ datasetId: ds, minRev: fallback, replacedAt: 0,
    changes: [{ kind: "e", id: "voir", set: { tip: "newer" }, unset: [] }] });
  assert.ok(peer.ok);
  compact.cardHeavyIndex.rev = compact.cardHeavyIndex.e.voir = peer.rev;
  const high = mode === "synced" ? peer.rev : peer.rev + 3;
  ls.setItem(key, JSON.stringify(mode === "synced" ? compact : { ...p, cardHeavyFallbackRev: high }));
  const gate = gated(mem.backend, "readDataset");
  mem.fail.read = mode === "half";
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  if (mode === "half") {
    gate.open();
    assert.ok(await store.waitHydrated(ds));
    mem.fail.read = false;
  }
  p.edits!.maison.tip = "remote";
  delete p.edits!.chat;
  publish({ ...p, cardHeavyFallbackRev: fallback });
  gate.open();
  if (mode === "half") {
    store.progress(cur => ({ ...cur, edits: { ...cur.edits, lire: { tip: "local" } } }));
    flush();
    assert.equal(disk().cardHeavyFallbackRev, fallback);
    assert.ok(await reopen(ds));
  }
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, "remote");
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  assert.equal(mem.cards.get(ds + ":e:voir")?.fields.tip, "newer");
  assert.ok(disk().cardHeavyIndex.rev > (mode === "half" ? peer.rev : high));
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.maison.tip, "remote");
  assert.equal(store.get().progress.edits?.chat, undefined);
  assert.equal(store.get().progress.edits?.voir?.tip, "newer");
});

for (const action of ["edit", "edit-again", "delete-again"]) test("[delayed-null] " + action, async () => {
  const ds = "delayed-null-" + action;
  const { mem, disk, publish } = await migrated(ds);
  const compact = disk();
  const reply = gated(mem.backend, "commit");
  const gate = gated(reply.backend, "commit", false);
  setCardHeavyBackendForTest(gate.backend);
  store.progress(p => {
    const edits = { ...p.edits };
    if (action === "delete-again") delete edits.chat;
    else edits.chat = { ...edits.chat, tip: "submitted" };
    return { ...p, edits };
  });
  flush();
  await gate.entered;
  const removed = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
    changes: [{ kind: "e", id: "chat", set: {}, unset: ["senses", "fam"] }] });
  assert.ok(removed.ok);
  delete compact.cardHeavyIndex.e.chat;
  compact.cardHeavyIndex.rev = removed.rev;
  publish(compact);
  gate.open();
  await reply.entered;
  const peer = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
    changes: [{ kind: "e", id: "voir", set: { tip: "peer" }, unset: [] }] });
  assert.ok(peer.ok);
  compact.cardHeavyIndex.rev = compact.cardHeavyIndex.e.voir = peer.rev;
  publish(compact);
  if (action !== "edit") store.progress(p => ({ ...p, edits: { ...p.edits, chat: { ...p.edits?.chat, ant: ["later"] } } }));
  reply.open();
  assert.ok(await store.commitCardsWithJob(ds, null));
  const expected = action === "edit" ? undefined : { ant: ["later"] };
  assert.deepEqual(store.get().progress.edits?.chat, expected);
  assert.deepEqual(mem.cards.get(ds + ":e:chat")?.fields, expected);
  assert.equal(disk().cardHeavyIndex.e.chat !== undefined, !!expected);
  assert.ok(await reopen(ds));
  assert.deepEqual(store.get().progress.edits?.chat, expected);
});

for (const phase of ["hydrating", "hydrating-fails", "half"]) test("[unversioned-fallback] " + phase, async () => {
  const ds = "unversioned-" + phase;
  const { mem, disk, ls, key, p, publish } = await migrated(ds);
  const rev = disk().cardHeavyIndex.rev;
  const stale = richProgress(ds);
  stale.edits!.maison = { tip: "obsolete" };
  delete stale.edits!.chat;
  p.edits!.chat.tip = "offline";
  delete p.edits!.maison;
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: rev }));
  const gate = gated(mem.backend, "readDataset");
  mem.fail.read = phase !== "hydrating";
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  if (phase === "half") {
    gate.open();
    assert.ok(await store.waitHydrated(ds));
  }
  publish(stale);
  gate.open();
  assert.ok(await store.waitHydrated(ds));
  if (mem.fail.read) {
    flush();
    assert.equal(disk().cardHeavyFallbackRev, rev);
    assert.equal(disk().edits.chat?.tip, "offline");
    assert.equal(disk().edits.maison, undefined);
    mem.fail.read = false;
    assert.ok(await reopen(ds));
  }
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.get(ds + ":e:chat")?.fields.tip, "offline");
  assert.equal(mem.cards.has(ds + ":e:maison"), false);
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.chat?.tip, "offline");
});

for (const retry of [false, true]) test("[compact-fallback-restart] retry=" + retry, async () => {
  const ds = "compact-restart-" + retry;
  const { mem, disk, ls, key, p, publish } = await migrated(ds);
  const compact = disk(), rev = compact.cardHeavyIndex.rev;
  p.edits!.maison.tip = "offline";
  delete p.edits!.chat;
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: rev }));
  mem.fail.read = true;
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  store.progress(cur => ({ ...cur, edits: { ...cur.edits, lire: { tip: "after failure" } } }));
  const peer = await mem.backend.commit({ datasetId: ds, minRev: rev, replacedAt: 0,
    changes: [{ kind: "e", id: "voir", set: { tip: "peer" }, unset: [] }] });
  assert.ok(peer.ok);
  compact.cardHeavyIndex.rev = compact.cardHeavyIndex.e.voir = peer.rev;
  mem.fail.read = retry;
  publish(compact);
  assert.ok(await store.waitHydrated(ds));
  if (retry) {
    flush();
    assert.equal(disk().cardHeavyFallbackRev, rev);
    mem.fail.read = false;
    assert.ok(await reopen(ds));
  }
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.maison.tip, "offline");
  assert.equal(store.get().progress.edits?.chat, undefined);
  assert.equal(store.get().progress.edits?.voir?.tip, "peer");
  assert.equal(store.get().progress.edits?.lire?.tip, "after failure");
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
});

for (const versioned of [true, false]) test("[flush-while-reading] versioned=" + versioned, async () => {
  const ds = "flush-reading-" + versioned;
  const { mem, disk, ls, key, p } = await migrated(ds);
  const gate = gated(mem.backend, "readDataset");
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  p.edits!.chat.tip = "only durable copy";
  const raw = JSON.stringify(versioned ? { ...p, cardHeavyFallbackRev: disk().cardHeavyIndex.rev } : p);
  ls.setItem(key, raw);
  store.progress(cur => ({ ...cur, decks: [] }));
  flush();
  const saved = ls.getItem(key);
  gate.open();
  await store.waitHydrated(ds);
  assert.equal(saved, raw);
});

test("[race-4a-generation] mismatched generations cannot hydrate together", () => {
  const p = richProgress("gen");
  const rec = { datasetId: "gen", kind: "e" as const, id: "other", key: "gen:e:other", fields: { tip: "old" }, hv: 2 };
  for (const [a,b] of [[1,2],[2,1]]) {
    const res = { records: [rec], meta: { datasetId: "gen", v: 1 as const, replacedAt: b, rev: 2, migratedAt: 1 } };
    assert.equal(mergeHydratedCards({ ...p, replacedAt: a }, res, null).progress.edits?.other, undefined);
    assert.equal(cardHeavyConsistent({ ...p, replacedAt: a }, res, { v: 1, rev: 2, e: { other: 2 } }), false);
  }
});

test("[race-4b-migrate-cas] merge concurrent per-field changes and deletions", async () => {
  const ds = "cas-migrate";
  const { mem, ls, key, p, disk } = await migrated(ds);
  const rev = disk().cardHeavyIndex.rev;
  const fallback = structuredClone(p);
  delete fallback.edits!.maison.fam;
  ls.setItem(key, JSON.stringify({ ...fallback, cardHeavyFallbackRev: rev }));
  const gate = gated(mem.backend, "commit", false);
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  await mem.backend.commit({ datasetId: ds, replacedAt: 0, minRev: rev, changes: [
    { kind: "e", id: "chat", set: {}, unset: ["fam","senses"] },
    { kind: "e", id: "maison", set: {}, unset: ["tip"] },
    { kind: "e", id: "lire", set: { tip: "remote" }, unset: [] },
    { kind: "e", id: "voir", set: { tip: "new" }, unset: [] },
  ] });
  gate.open();
  await tick();
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, undefined);
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.fam, undefined);
  assert.equal(store.get().progress.edits?.voir.tip, "new");
  assert.equal(store.get().progress.edits?.lire.tip, "remote");
});

test("[race-4b-migrate-cas] IndexedDB aborts same-generation conflicts and clears older generations", async () => {
  const ds = "cas-idb";
  const fake = makeFifoIndexedDb();
  (globalThis as Record<string, unknown>).indexedDB = fake.factory;
  resetCardHeavyIdbConnection();
  try {
    const op = { datasetId: ds, replacedAt: 1, minRev: 0, replace: true };
    assert.ok((await idbCardHeavyBackend.commit({ ...op, puts: [{ kind: "e", id: "old", fields: { tip: "prior" } }] })).ok);
    const refused = await idbCardHeavyBackend.commit({ ...op, expectRev: 0, puts: [] });
    assert.ok(!refused.ok && refused.conflict);
    assert.ok(fake.stores.get("cards")?.has(ds + ":e:old"));
    const replaced = await idbCardHeavyBackend.commit({ ...op, replacedAt: 2, expectRev: 0, puts: [{ kind: "e", id: "new", fields: { tip: "current" } }] });
    assert.ok(replaced.ok);
    assert.deepEqual([...fake.stores.get("cards")!.keys()], [ds + ":e:new"]);
  } finally {
    resetCardHeavyIdbConnection();
  }
});

test("[race-4c-legacy-base] concurrent compact announcement before migration", async () => {
  const ds = "migration-base";
  const { mem, p, disk, ls, key, publish } = await migrated(ds);
  const value = disk();
  p.edits!.maison.ant = ["local"];
  p.edits!.local = { tip: "local" };
  ls.setItem(key, JSON.stringify(p));
  const gate = gated(mem.backend, "commit", false);
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  const remote = await mem.backend.commit({ datasetId: ds, minRev: 1, replacedAt: 0, changes: [{ kind: "e", id: "maison", set: { tip: "newer" }, unset: [] }] });
  assert.ok(remote.ok);
  value.cardHeavyIndex.e.maison = value.cardHeavyIndex.rev = remote.rev;
  publish(value);
  gate.open();
  await store.commitCardsWithJob(ds, null);
  assert.equal(store.get().progress.edits?.maison.tip, "newer");
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, "newer");
  assert.ok(store.get().progress.edits?.chat);
  assert.ok(mem.cards.has(ds + ":c:u-abcd1234"));
  const index = disk().cardHeavyIndex;
  assert.ok(index.e.chat && index.e.maison && index.c["u-abcd1234"]);
  assert.ok(await reopen(ds));
  assert.deepEqual(store.get().progress.edits?.maison?.ant, ["local"]);
  assert.equal(store.get().progress.edits?.local?.tip, "local");
  assert.ok(store.get().progress.edits?.chat && store.get().progress.custom?.["u-abcd1234"].note);
});

for (const deleted of [true, false]) test("[race-5-stale-fetch] deleted=" + deleted, async () => {
  const ds = "read-token-" + deleted;
  const { mem, disk, publish } = await migrated(ds);
  const value = disk(), gate = gated(mem.backend, "readKeys");
  setCardHeavyBackendForTest(gate.backend);
  const edit = async (tip: string | null) => {
    const result = await mem.backend.commit({ datasetId: ds, replacedAt: 0, minRev: 0, changes: [
      { kind: "e", id: "chat", set: tip ? { tip } : {}, unset: tip ? [] : ["fam","senses","tip"] },
    ] });
    assert.ok(result.ok);
    value.cardHeavyIndex.rev = result.rev;
    if (tip) value.cardHeavyIndex.e.chat = result.rev;
    else delete value.cardHeavyIndex.e.chat;
    publish(value);
  };
  await edit("stale");
  await gate.entered;
  await edit(deleted ? null : "new");
  const observed: (string | undefined)[] = [];
  const unsubscribe = store.subscribe(() => observed.push(store.get().progress.edits?.chat?.tip));
  gate.open();
  await store.commitCardsWithJob(ds, null);
  unsubscribe();
  assert.equal(observed.includes("stale"), false);
  assert.equal(store.get().progress.edits?.chat?.tip, deleted ? undefined : "new");
});

test("[race-5-stale-fetch] local unset survives a failed read and subsequent reload", async () => {
  const ds = "pending-unset";
  const { mem, disk, publish } = await migrated(ds);
  store.progress(p => {
    const maison = { ...p.edits!.maison };
    delete maison.tip;
    return { ...p, edits: { ...p.edits, maison } };
  });
  const remote = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [
    { kind: "e", id: "maison", set: { ant: ["remote"] }, unset: [] },
  ] });
  assert.ok(remote.ok);
  const value = disk();
  value.cardHeavyIndex.rev = value.cardHeavyIndex.e.maison = remote.rev;
  mem.fail.readKeys = true;
  publish(value);
  flush();
  await assert.rejects(exportBackupAsync({ allowUnsaved: true }), /还没能读入/);
  mem.fail.readKeys = false;
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.maison?.tip, undefined);
  assert.deepEqual(store.get().progress.edits?.maison?.ant, ["remote"]);
});

for (const all of [true,false]) for (const deleted of [true,false]) test("[race-6-commit-superseded] all=" + all + " deleted=" + deleted, () => {
  const p = richProgress("superseded");
  p.edits!.chat = { tip: "old" };
  const cur = structuredClone(p);
  if (deleted) delete cur.edits!.chat;
  else cur.edits!.chat.tip = "new";
  const idx: CardHeavyIndex = { v: 1, rev: 3, e: deleted ? {} : { chat: 3 } };
  const base = { e: new Map(Object.entries(cur.edits!)), c: new Map(Object.entries(cur.custom!)) };
  const rec = { key: "superseded:e:chat", datasetId: "superseded", kind: "e" as const, id: "chat", hv: 2, fields: { tip: "late" } };
  const out = applyCommitResult(idx, p, cur, { ok: true, rev: 2, records: [rec], ...(all ? { all: [rec] } : {}) }, false, base, { v: 1, rev: 1 });
  assert.equal(out.index.e?.chat, deleted ? undefined : 3);
  assert.equal(out.base.e.get("chat"), cur.edits!.chat);
  assert.equal((out.progress ?? cur).edits!.chat, cur.edits!.chat);
});

for (const recreate of [false, true]) test("[race-6-commit-superseded] delayed transaction, recreate=" + recreate, async () => {
  const ds = "delayed-card-" + recreate;
  const { mem, disk, publish } = await migrated(ds);
  const gate = gated(mem.backend, "commit");
  setCardHeavyBackendForTest(gate.backend);
  const progress = disk();
  store.progress(p => {
    const edits = { ...p.edits, chat: { tip: "first writer" } };
    if (recreate) return { ...p, edits: Object.fromEntries(Object.entries(edits).filter(([id]) => id !== "chat")) };
    return { ...p, edits };
  });
  flush();
  await gate.entered;
  const newer = await mem.backend.commit({ datasetId: ds, replacedAt: 0, minRev: progress.cardHeavyIndex.rev, changes: [
    { kind: "e", id: "chat", set: recreate ? { tip: "recreated" } : {}, unset: recreate ? [] : ["tip"] },
  ] });
  assert.ok(newer.ok);
  progress.cardHeavyIndex.rev = newer.rev;
  if (recreate) progress.cardHeavyIndex.e.chat = newer.rev;
  else delete progress.cardHeavyIndex.e.chat;
  publish(progress);
  gate.open();
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(store.get().progress.edits?.chat?.tip, recreate ? "recreated" : undefined);
  assert.ok(await reopen(ds));
  assert.equal(mem.cards.has(ds + ":e:chat"), recreate);
  assert.equal(store.get().progress.edits?.chat?.tip, recreate ? "recreated" : undefined);
});

test("[race-7-pending-fallback] a failed write cannot promote an incomplete copy", async () => {
  const ds = "pending-failure";
  const { mem, disk, publish } = await migrated(ds);
  const value = disk();
  const remote = await mem.backend.commit({ datasetId: ds, minRev: 1, replacedAt: 0, changes: [{ kind: "e", id: "voir", set: { tip: "unread" }, unset: [] }] });
  assert.ok(remote.ok);
  value.cardHeavyIndex.rev = value.cardHeavyIndex.e.voir = remote.rev;
  mem.fail.readKeys = 10;
  mem.fail.commit = true;
  publish(value);
  assert.equal(await store.commitCardsWithJob(ds, null), false);
  assert.equal(disk().cardHeavyFallbackRev, undefined);
  assert.equal(disk().cardHeavyIndex.e.voir, remote.rev);
  mem.fail.readKeys = 0;
  mem.fail.commit = false;
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.voir?.tip, "unread");
});

test("[race-8-unclaimed-custom] survives two reopenings and later arrives", async () => {
  const ds = "waiting-own";
  const { mem, disk, publish } = await migrated(ds);
  const key = ds + ":c:u-new0001";
  const added = await mem.backend.commit({ datasetId: ds, minRev: 1, replacedAt: 0, changes: [{ kind: "c", id: "u-new0001", set: { note: "waiting" }, unset: [] }] });
  assert.ok(added.ok);
  for (let i = 0; i < 3; i++) {
    store.useDataset(ds);
    await store.waitHydrated(ds);
    store.progress(cur => ({ ...cur, edits: { ...cur.edits, lire: { tip: "change " + i } } }));
    await store.commitCardsWithJob(ds, null);
    assert.ok(mem.cards.has(key));
    assert.equal(disk().cardHeavyIndex.c?.["u-new0001"], undefined);
  }
  const value = disk();
  value.custom["u-new0001"] = { w: "nouveau", zh: "新", pos: "", created: 1 };
  value.cardHeavyIndex.c["u-new0001"] = added.rev;
  publish(value);
  await store.commitCardsWithJob(ds, null);
  assert.equal(store.get().progress.custom?.["u-new0001"]?.note, "waiting");
});

test("[race-8-unclaimed-custom] whole-copy migration preserves a peer word until a tombstone arrives", async () => {
  const ds = "unclaimed-migration";
  const { mem, p, ls, key, disk } = await migrated(ds);
  const id = "u-new0001";
  const record = ds + ":c:" + id;
  await mem.backend.commit({ datasetId: ds, replacedAt: 0, minRev: 0,
    changes: [{ kind: "c", id, set: { note: "peer" }, unset: [] }] });
  ls.setItem(key, JSON.stringify(p));
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.get(record)?.fields.note, "peer");
  const compact = disk();
  assert.equal(compact.cardHeavyIndex.c?.[id], undefined);
  compact.tombstones = { ["custom:" + id]: Date.now() };
  ls.setItem(key, JSON.stringify(compact));
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.has(record), false);
});

test("[race-9-ls-index-pending] local deletion is still indexed during fetch", async () => {
  const ds = "pending-index";
  const { mem, disk, publish } = await migrated(ds);
  const value = disk();
  const gate = gated(mem.backend, "readKeys");
  setCardHeavyBackendForTest(gate.backend);
  store.progress(cur => {
    const edits = { ...cur.edits };
    delete edits.chat;
    return { ...cur, edits };
  });
  value.cardHeavyIndex.e.chat = ++value.cardHeavyIndex.rev;
  publish(value);
  await gate.entered;
  flush();
  const hv = disk().cardHeavyIndex.e?.chat;
  gate.open();
  await tick();
  assert.equal(hv, value.cardHeavyIndex.rev);
});

for (const claimed of [false, true]) test("[race-10-orphan-recheck] claimed=" + claimed, async () => {
  const ds = "orphan-claimed-" + claimed;
  const { mem, disk, key, ls, publish } = await migrated(ds);
  const value = disk(), id = "u-abcd1234", hv = value.cardHeavyIndex.c[id];
  delete value.cardHeavyIndex.c[id];
  const deletedAt = Date.now() - 1000;
  const word = { ...value.custom[id], created: deletedAt + 1 };
  if (claimed) {
    delete value.custom[id];
    value.tombstones = { ["custom:" + id]: deletedAt };
  }
  ls.setItem(key, JSON.stringify(value));
  const stop = store.subscribe(() => {
    if (store.get().cardHeavyStatus !== "ready") return;
    stop();
    if (claimed) {
      assert.equal(store.get().progress.tombstones?.["custom:" + id], deletedAt);
      assert.equal(store.get().progress.custom?.[id], undefined);
      value.custom[id] = word;
      value.cardHeavyIndex.c[id] = hv;
      publish(value);
    }
  });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  assert.equal(mem.cards.has(ds + ":c:" + id), claimed);
});

for (const unseen of [false, true]) test("[fix-2] delayed custom commit unseen=" + unseen, async () => {
  const ds = "custom-delay-" + unseen, id = unseen ? "u-newword1" : "u-abcd1234";
  const { mem, disk, publish } = await migrated(ds);
  const peer = disk();
  const gate = gated(mem.backend, "commit");
  setCardHeavyBackendForTest(gate.backend);
  store.progress(p => ({ ...p, custom: { ...p.custom, [id]: { ...(p.custom?.[id] ?? newOwnWord()), note: "submitted" } } }));
  flush();
  await gate.entered;
  const peerWrite = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: unseen
    ? [{ kind: "e", id: "chat", set: { tip: "peer" }, unset: [] }]
    : [{ kind: "c", id, set: {}, unset: ["ex", "note", "col", "syn"] }] });
  assert.ok(peerWrite.ok);
  peer.cardHeavyIndex.rev = peerWrite.rev;
  if (unseen) peer.cardHeavyIndex.e.chat = peerWrite.rev;
  else delete peer.cardHeavyIndex.c[id];
  publish(peer);
  if (!unseen) store.progress(p => ({ ...p, custom: { ...p.custom, [id]: { ...p.custom![id], ant: ["later"] } } }));
  gate.open();
  await tick();
  assert.equal(store.get().progress.custom?.[id]?.note, unseen ? "submitted" : undefined);
  if (!unseen) assert.deepEqual(store.get().progress.custom?.[id]?.ant, ["later"]);
  assert.equal(Boolean(disk().cardHeavyIndex.c?.[id]), unseen);
  flush();
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.custom?.[id]?.note, unseen ? "submitted" : undefined);
});

for (const offset of [0, 1]) test("[rework-1] fallback during hydration, revision offset " + offset, async () => {
  const ds = "whole-read-" + offset;
  const { mem, disk, ls, key, p, publish } = await migrated(ds);
  const rev = disk().cardHeavyIndex.rev + 2;
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: rev }));
  const read = gated(mem.backend, "readDataset");
  setCardHeavyBackendForTest(read.backend);
  store.useDataset(ds);
  await read.entered;
  p.edits!.maison.tip = "peer";
  publish({ ...p, cardHeavyFallbackRev: rev - offset });
  read.open();
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(store.get().progress.edits?.maison.tip, "peer");
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, "peer");
  assert.ok(disk().cardHeavyIndex.rev > rev);
});

test("[rework-2] peer writes after migration lands survive its delayed reply", async () => {
  const ds = "replace-reply";
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const compact = disk();
  p.edits!.maison.tip = "offline";
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: compact.cardHeavyIndex.rev }));
  const first = gated(mem.backend, "commit");
  setCardHeavyBackendForTest(first.backend);
  store.useDataset(ds);
  await first.entered;
  const peer = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [
    { kind: "e", id: "maison", set: { tip: "peer" }, unset: [] },
    { kind: "e", id: "voir", set: { tip: "added" }, unset: [] },
    { kind: "e", id: "chat", set: {}, unset: ["senses", "fam"] },
  ] });
  assert.ok(peer.ok);
  const index = compact.cardHeavyIndex;
  for (const record of mem.cards.values()) index[record.kind][record.id] = record.hv;
  index.rev = peer.rev;
  delete index.e.chat;
  publish(compact);
  first.open();
  const check = (progress: Progress) => {
    assert.equal(progress.edits?.maison.tip, "peer");
    assert.equal(progress.edits?.voir?.tip, "added");
    assert.equal(progress.edits?.chat, undefined);
  };
  await tick();
  check(store.get().progress);
  const saved = disk().cardHeavyIndex;
  assert.equal(saved.e.maison, peer.rev);
  assert.equal(saved.e.voir, peer.rev);
  assert.equal(saved.e.chat, undefined);
  check(JSON.parse(await exportBackupAsync()).progress);
  assert.ok(await reopen(ds));
  check(store.get().progress);
});

test("[rework-3] a fallback arriving during migration uses deltas for the next save", async () => {
  const ds = "fallback-after-replace";
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const rev = disk().cardHeavyIndex.rev;
  p.edits!.maison.tip = "offline";
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: rev }));
  const first = gated(mem.backend, "commit");
  setCardHeavyBackendForTest(first.backend);
  store.useDataset(ds);
  await first.entered;
  p.edits!.lire.tip = "fallback";
  publish({ ...p, cardHeavyFallbackRev: rev });
  first.open();
  await tick();
  assert.ok((await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
    changes: [{ kind: "e", id: "chat", set: {}, unset: ["senses", "fam"] }] })).ok);
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, "offline");
  assert.equal(mem.cards.get(ds + ":e:lire")?.fields.tip, "fallback");
});

for (const retry of [false, true]) test("[rework-4] confirmed deletion during CAS recovery, retry=" + retry, async () => {
  const ds = "cas-delete-" + retry;
  const { mem, ls, key, p, disk, publish } = await migrated(ds);
  const compact = disk();
  p.edits!.chat.tip = "offline";
  if (retry) p.edits!.maison.tip = "force retry";
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: compact.cardHeavyIndex.rev }));
  const first = gated(mem.backend, "commit", false);
  const second = gated(mem.backend, "commit", false);
  let calls = 0;
  setCardHeavyBackendForTest({ ...mem.backend, commit: op => (++calls === 1 ? first : second).backend.commit(op) });
  store.useDataset(ds);
  await first.entered;
  const del = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
    changes: [{ kind: "e", id: "chat", set: {}, unset: ["senses", "fam"] }] });
  assert.ok(del.ok);
  delete compact.cardHeavyIndex.e.chat;
  compact.cardHeavyIndex.rev = del.rev;
  publish(compact);
  first.open();
  if (retry) {
    await second.entered;
    const third = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
      changes: [{ kind: "e", id: "voir", set: { tip: "third" }, unset: [] }] });
    assert.ok(third.ok);
    compact.cardHeavyIndex.rev = compact.cardHeavyIndex.e.voir = third.rev;
    publish(compact);
  }
  second.open();
  flush();
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(store.get().progress.edits?.chat, undefined);
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  assert.equal(disk().cardHeavyIndex.e.chat, undefined);
  assert.equal(disk().edits?.chat, undefined);
});

test("[rework-5] stale compact event cannot hide a peer's confirmed custom clearing", async () => {
  const ds = "stale-custom-clear", id = "u-abcd1234";
  const { mem, disk, publish } = await migrated(ds);
  const stale = disk(), peer = disk();
  delete stale.custom[id];
  delete stale.cardHeavyIndex.c[id];
  const first = gated(mem.backend, "commit");
  setCardHeavyBackendForTest(first.backend);
  store.progress(p => ({ ...p, custom: { ...p.custom, [id]: { ...p.custom![id], note: "submitted" } } }));
  flush();
  await first.entered;
  const clear = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
    changes: [{ kind: "c", id, set: {}, unset: ["ex", "note", "col", "syn"] }] });
  assert.ok(clear.ok);
  peer.cardHeavyIndex.rev = clear.rev;
  delete peer.cardHeavyIndex.c[id];
  publish(peer);
  publish(stale);
  first.open();
  await tick();
  assert.equal(store.get().progress.custom?.[id]?.note, undefined);
  assert.equal(disk().cardHeavyIndex.c?.[id], undefined);
});

test("[fix-3] reading one newer card preserves the announced dataset revision", async () => {
  const ds = "partial-read-index";
  const { mem, disk, publish } = await migrated(ds);
  const peer = disk();
  const put = async (id: string, tip: string) => {
    const r = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [{ kind: "e", id, set: { tip }, unset: [] }] });
    assert.ok(r.ok);
    return r;
  };
  const gate = gated(mem.backend, "readKeys", false);
  setCardHeavyBackendForTest(gate.backend);
  const announced = (await put("chat", "two")).rev;
  peer.cardHeavyIndex.rev = peer.cardHeavyIndex.e.chat = announced;
  publish(peer);
  await gate.entered;
  const delayed = await put("voir", "three");
  const newest = await put("chat", "four");
  gate.open();
  await tick();
  store.progress(p => ({ ...p, target: 42 }));
  flush();
  const index = disk().cardHeavyIndex;
  assert.equal(index.rev, announced);
  assert.equal(index.e.chat, newest.rev);
  const p = { ...store.get().progress, edits: { voir: { tip: "three" } } };
  assert.equal(applyCommitResult(index, p, p, delayed, false, undefined, peer.cardHeavyIndex).index.e?.voir, delayed.rev);
  assert.ok(await reopen(ds));
  assert.equal(store.get().progress.edits?.voir?.tip, "three");
});

test("[fix-4] untouched deleted card stays absent from base", () => {
  const p = richProgress("unwritten-base");
  const cur = structuredClone(p);
  delete cur.edits!.chat;
  const index = { v: 1 as const, rev: 2 };
  const base = { e: new Map(Object.entries(cur.edits!)), c: new Map(Object.entries(cur.custom!)) };
  const out = applyCommitResult(index, p, cur, { ok: true, rev: 3, records: [] }, false, base, { v: 1, rev: 1 });
  assert.equal(out.base.e.has("chat"), false);
  assert.deepEqual(heavyChangesOf(out.index, out.base, cur), []);
});

test("[fix-4] unrelated save after peer deletion preserves a recreated card", async () => {
  const ds = "recreated-unwritten";
  const { mem, disk, publish } = await migrated(ds);
  const peer = disk(), gate = gated(mem.backend, "commit", false);
  setCardHeavyBackendForTest(gate.backend);
  store.progress(p => ({ ...p, edits: { ...p.edits, maison: { tip: "local" } } }));
  flush();
  await gate.entered;
  const remove = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [{ kind: "e", id: "chat", unset: ["senses", "fam"], set: {} }] });
  assert.ok(remove.ok);
  delete peer.cardHeavyIndex.e.chat;
  peer.cardHeavyIndex.rev = remove.rev;
  publish(peer);
  gate.open();
  await tick();
  await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [{ kind: "e", id: "chat", unset: [], set: { fam: ["new"] } }] });
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.deepEqual(mem.cards.get(ds + ":e:chat")?.fields.fam, ["new"]);
});

test("[fix-5] old page writes during first migration", async () => {
  const ds = "old-during-migration";
  const { mem, disk, ls, key, p, publish } = await migrated(ds);
  const stale = disk();
  delete stale.cardHeavyIndex;
  stale.edits.maison = { tip: "outdated", ant: ["new"] };
  ls.setItem(key, JSON.stringify(p));
  mem.fail.commit = true;
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  await tick();
  publish(stale);
  mem.fail.commit = false;
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.ok(mem.cards.has(ds + ":e:chat"));
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, p.edits!.maison.tip);
  assert.deepEqual(mem.cards.get(ds + ":e:maison")?.fields.ant, ["new"]);
});

for (const newer of [false, true]) test("[fix-6] compact while reading fallback newer=" + newer, async () => {
  const ds = "offline-read-" + newer;
  const { mem, disk, ls, key, p, publish } = await migrated(ds);
  const compact = disk(), rev = compact.cardHeavyIndex.rev;
  p.edits!.maison.tip = "offline";
  delete p.edits!.chat;
  ls.setItem(key, JSON.stringify({ ...p, cardHeavyFallbackRev: newer ? rev : rev + 4 }));
  const gate = gated(mem.backend, "readDataset");
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  if (newer) {
    const r = await mem.backend.commit({ datasetId: ds, minRev: rev, replacedAt: 0, changes: [{ kind: "e", id: "lire", set: { tip: "peer" }, unset: [] }] });
    assert.ok(r.ok);
    compact.cardHeavyIndex.rev = compact.cardHeavyIndex.e.lire = r.rev;
  }
  publish(compact);
  gate.open();
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.equal(mem.cards.get(ds + ":e:maison")?.fields.tip, "offline");
  assert.equal(mem.cards.has(ds + ":e:chat"), false);
  if (newer) assert.equal(mem.cards.get(ds + ":e:lire")?.fields.tip, "peer");
});

test("[fix-7] synchronous flush after protected fetch and failed commit", async () => {
  const ds = "protected-flush", { mem, publish, disk, p } = await migrated(ds);
  const compact = disk();
  const r = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [{ kind: "e", id: "voir", set: { tip: "peer" }, unset: [] }] });
  assert.ok(r.ok);
  compact.cardHeavyIndex.rev = compact.cardHeavyIndex.e.voir = r.rev;
  mem.fail.readKeys = 20;
  publish(compact);
  publish({ ...p, cardHeavyFallbackRev: r.rev });
  assert.equal(await store.commitCardsWithJob(ds, null), false);
  assert.ok(store.get().saveError);
  mem.fail.readKeys = 0;
  mem.fail.commit = true;
  assert.equal(await store.commitCardsWithJob(ds, null), false);
  store.progress(cur => ({ ...cur, bookmarks: ["lire"], edits: { ...cur.edits, lire: { tip: "immediate" } } }));
  flush();
  assert.deepEqual(disk().bookmarks, ["lire"]);
  assert.equal(disk().edits.lire.tip, "immediate");
  await tick();
});

test("[fix-8] third writer between CAS reread and retry", async () => {
  const ds = "late-cas", { mem, ls, key, p, disk } = await migrated(ds);
  p.edits!.maison.ant = ["local"];
  ls.setItem(key, JSON.stringify(p));
  const retry = gated(mem.backend, "commit", false);
  const first = gated(mem.backend, "commit", false);
  // Gate the two commits separately while peer writes bypass both gates.
  let calls = 0;
  setCardHeavyBackendForTest({ ...mem.backend, commit: op => ++calls === 1 ? first.backend.commit(op) : retry.backend.commit(op) });
  store.useDataset(ds);
  await first.entered;
  await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [{ kind: "e", id: "autre", set: { tip: "conflict" }, unset: [] }] });
  first.open();
  await retry.entered;
  const peer = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0, changes: [
    { kind: "e", id: "chat", set: { tip: "third" }, unset: [] },
    { kind: "c", id: "u-abcd1234", set: {}, unset: ["ex", "note", "col", "syn"] },
  ] });
  assert.ok(peer.ok);
  retry.open();
  await tick();
  assert.equal(store.get().progress.edits?.chat?.tip, "third");
  assert.equal(store.get().progress.custom?.["u-abcd1234"]?.note, undefined);
  assert.equal(disk().cardHeavyIndex.e.chat, peer.rev);
  assert.equal(disk().cardHeavyIndex.c?.["u-abcd1234"], undefined);
});

for (const restart of [false, true]) test("[fix-10] half-init patch survives whole write restart=" + restart, async () => {
  const ds = "half-init-whole-" + restart, { mem, ls, key, disk, publish, p } = await migrated(ds);
  const compact = disk();
  ls.setItem(key, JSON.stringify(p));
  mem.fail.read = true;
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  store.progress(cur => ({ ...cur, edits: { ...cur.edits, voir: { tip: "first" } } }));
  flush();
  if (restart) {
    publish(compact);
    assert.equal(await store.waitHydrated(ds), false);
    publish({ ...p, cardHeavyFallbackRev: compact.cardHeavyIndex.rev });
    assert.ok(await store.waitHydrated(ds));
    store.progress(cur => ({ ...cur, edits: { ...cur.edits, autre: { tip: "second" } } }));
    mem.fail.read = false;
    publish(compact);
    assert.ok(await store.waitHydrated(ds));
    assert.ok(await store.commitCardsWithJob(ds, null));
    assert.ok(await reopen(ds));
    assert.equal(store.get().progress.edits?.autre?.tip, "second");
    assert.equal(store.get().progress.edits?.voir?.tip, "first");
  } else {
    publish(p);
    flush();
    assert.equal(disk().edits.voir?.tip, "first");
  }
});

test("[fix-6] legacy fields survive successive compact announcements during the same read", async () => {
  const ds = "legacy-read-compact";
  const { mem, disk, ls, key, p, publish } = await migrated(ds);
  const compact = disk();
  p.edits!.maison.ant = ["local"];
  ls.setItem(key, JSON.stringify(p));
  const gate = gated(mem.backend, "readDataset");
  setCardHeavyBackendForTest(gate.backend);
  store.useDataset(ds);
  await gate.entered;
  publish(compact);
  publish({ ...compact, bookmarks: ["chat"] });
  gate.open();
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  assert.deepEqual(mem.cards.get(ds + ":e:maison")?.fields.ant, ["local"]);
});

test("[race-11-stale-index-converge] only a stale compact write needs an echo", () => {
  const p: Progress = { ...emptyProgress("echo"), edits: { chat: { tip: "echo" } }, custom: {} };
  const known: CardHeavyIndex = { v: 1, rev: 3, e: { chat: 3 } };
  const compact = compactCardHeavyForLocalStorage(p, known);
  const base = { e: new Map(Object.entries(p.edits!)), c: new Map(Object.entries(p.custom ?? {})) };
  for (const e of [{ chat: 1 }, { chat: 3, gone: 1 }]) {
    const out = reattachCards(p, compact, { v: 1, rev: 2, e } as CardHeavyIndex, known, base);
    assert.ok(out.resave);
    assert.equal(reattachCards(out.progress, compact, out.index, out.index, base).resave, false);
  }
});

test("[race-11-stale-index-converge] a settled announcement causes no further writes", async () => {
  const ds = "settled-echo";
  const { mem, ls, key, disk } = await migrated(ds);
  const stale = disk();
  store.progress(p => ({ ...p, edits: { ...p.edits, maison: { ...p.edits?.maison, tip: "latest" } } }));
  flush();
  assert.ok(await store.commitCardsWithJob(ds, null));
  const latest = disk().cardHeavyIndex;
  const commits = mem.commits();
  let writes = 0;
  const set = ls.setItem;
  ls.setItem = (k, value) => {
    if (k === key) writes++;
    set(k, value);
  };
  const receive = (value: string) => {
    ls.map.set(key, value);
    handleStorageEvent({ key, newValue: value });
    flush();
  };
  receive(JSON.stringify(stale));
  await tick();
  assert.deepEqual(disk().cardHeavyIndex, latest);
  assert.equal(writes, 1);
  receive(ls.getItem(key)!);
  receive(ls.getItem(key)!);
  await tick();
  assert.equal(writes, 1);
  assert.equal(mem.commits(), commits);
});

for (const compact of [true, false]) test("[race-12-tombstone-custom-delete] compact=" + compact, async () => {
  const ds = "tombstone-" + compact;
  const { mem, disk, publish } = await migrated(ds);
  const value = disk(), id = "u-abcd1234";
  if (compact) delete value.cardHeavyIndex.c[id];
  else delete value.cardHeavyIndex;
  delete value.custom[id];
  value.tombstones = { ["custom:" + id]: Date.now() };
  publish(value);
  flush();
  await tick();
  assert.equal(mem.cards.has(ds + ":c:" + id), false);
  store.useDataset(ds);
  await store.waitHydrated(ds);
  assert.equal(store.get().progress.custom?.[id], undefined);
});

test("card content helpers: heavy fields extracted and stripped, fam: [] kept, the index read strictly", () => {
  const e: WordEdit = { zh: "x", fam: [], tip: "t" };
  assert.deepEqual(extractCardHeavy("e", e), { fam: [], tip: "t" });
  assert.deepEqual(stripCardHeavy("e", e), { zh: "x" });
  const light: WordEdit = { zh: "y" };
  assert.equal(stripCardHeavy("e", light), light);
  assert.equal(extractCardHeavy("e", light), null);
  const c = { w: "a", pos: "", zh: "b", created: 1, note: "n", tip: "not an own word field" } as CustomWord & { tip: string };
  assert.deepEqual(extractCardHeavy("c", c), { note: "n" });
  assert.deepEqual(sanitizeCardHeavyFields("e", { fam: [], ex: [{ fr: "a", zh: "b" }], bogus: 1 }), { fam: [], ex: [{ fr: "a", zh: "b" }] });
  assert.equal(sanitizeCardHeavyFields("e", "junk"), null);
  assert.equal(readCardHeavyIndex({ cardHeavyIndex: { v: 2, rev: 1 } }), null);
  assert.deepEqual(readCardHeavyIndex({ cardHeavyIndex: { v: 1, rev: 3, e: { a: 2, b: "x" } } }), { v: 1, rev: 3, e: { a: 2 } });
  const compact = compactCardHeavyForLocalStorage(richProgress("x"), { v: 1, rev: 1 });
  assert.equal(compact.edits?.maison?.ex, undefined);
  assert.equal(compact.edits?.chat, undefined, "an edit left with nothing light is dropped from localStorage");
  assert.deepEqual(compact.custom?.["u-abcd1234"], { w: "truc", pos: "n.m.", zh: "东西", created: 100 });
});

test("old localStorage progress migrates to IndexedDB losslessly; reopened, every field is back", async () => {
  const ds = "heavy-migrate";
  const original = richProgress(ds);
  const { ls, mem, key } = setup(ds, original);
  store.useDataset(ds);
  assert.equal(store.get().cardHeavyStatus, "hydrating");
  assert.equal(await store.waitHydrated(ds), true);
  await tick();
  assert.deepEqual(store.get().progress.edits, original.edits);
  assert.deepEqual(store.get().progress.custom, original.custom);
  // stored: records in IndexedDB, light progress + index in localStorage
  assert.equal(mem.cards.size, 3);
  assert.deepEqual(mem.cards.get(`${ds}:e:maison`)?.fields.fam, []);
  const saved = JSON.parse(ls.getItem(key)!);
  assert.equal(saved.cardHeavyIndex.v, 1);
  assert.deepEqual(Object.keys(saved.cardHeavyIndex.e).sort(), ["chat", "maison"]);
  assert.deepEqual(Object.keys(saved.cardHeavyIndex.c), ["u-abcd1234"]);
  assert.equal(saved.edits.maison.ex, undefined);
  assert.equal(saved.edits.maison.replaceContent, true);
  assert.equal(saved.custom["u-abcd1234"].note, undefined);
  // reopened (as after a reload): read back whole
  store.useDataset("heavy-other");
  await store.waitHydrated("heavy-other");
  store.useDataset(ds);
  assert.equal(await store.waitHydrated(ds), true);
  assert.deepEqual(store.get().progress.edits, original.edits);
  assert.deepEqual(store.get().progress.custom, original.custom);
  assert.equal(store.get().saveError, false);
});

test("a card change writes that card only; removing an edit deletes its record", async () => {
  const ds = "heavy-delta";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const before = mem.commits();
  const chatHv = mem.cards.get(`${ds}:e:chat`)!.hv;
  store.progress((p) => ({ ...p, edits: { ...p.edits, maison: { ...p.edits!.maison, tip: "阴性名词\n新的一条" } } }));
  flush();
  await tick();
  assert.equal(mem.commits(), before + 1);
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, "阴性名词\n新的一条");
  assert.equal(mem.cards.get(`${ds}:e:chat`)!.hv, chatHv, "an unchanged card is not written again");
  store.progress((p) => {
    const { chat: _drop, ...edits } = p.edits!;
    void _drop;
    return { ...p, edits };
  });
  flush();
  await tick();
  assert.equal(mem.cards.has(`${ds}:e:chat`), false);
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.e.chat, undefined);
  // a change of a light field only writes no card
  const n = mem.commits();
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...p.edits!.lire, zh: "阅读" } } }));
  flush();
  await tick();
  assert.equal(mem.commits(), n);
  assert.equal(JSON.parse(ls.getItem(key)!).edits.lire.zh, "阅读");
});

test("IndexedDB refusing the migration keeps the whole localStorage copy; failing both shows saveError", async () => {
  const ds = "heavy-fail";
  const original = richProgress(ds);
  const { mem, ls, key } = setup(ds, original);
  mem.fail.commit = true;
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved = JSON.parse(ls.getItem(key)!);
  assert.equal(saved.cardHeavyIndex, undefined, "not compacted");
  assert.deepEqual(saved.edits.maison.ex, original.edits!.maison.ex);
  assert.equal(store.get().saveError, false, "nothing lost: the whole copy fits");
  // now localStorage refuses as well: the failure is shown
  ls.setFail(true);
  store.progress((p) => ({ ...p, edits: { ...p.edits, chat: { ...p.edits!.chat, tip: "新" } } }));
  flush();
  await tick();
  assert.equal(store.get().saveError, true);
  assert.equal(store.get().progress.edits?.chat?.tip, "新", "kept in memory");
  // both work again: migrated, error cleared
  ls.setFail(false);
  mem.fail.commit = false;
  store.progress((p) => ({ ...p, edits: { ...p.edits, chat: { ...p.edits!.chat, tip: "新2" } } }));
  flush();
  await tick();
  assert.equal(store.get().saveError, false);
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "新2");
});

test("compact progress whose IndexedDB read fails: error state, nothing overwritten, a retry recovers", async () => {
  const ds = "heavy-readfail";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const compactSaved = ls.getItem(key)!;
  assert.ok(JSON.parse(compactSaved).cardHeavyIndex);
  mem.fail.read = true;
  store.useDataset("heavy-elsewhere");
  await store.waitHydrated("heavy-elsewhere");
  store.useDataset(ds);
  assert.equal(await store.waitHydrated(ds), false);
  assert.equal(store.get().cardHeavyStatus, "error");
  assert.equal(store.get().saveError, true);
  await assert.rejects(exportBackupAsync(), /无法导出完整备份/);
  // a light change while in error: its index stays, records stay
  store.progress((p) => ({ ...p, bookmarks: ["maison"] }));
  flush();
  await tick();
  const after = JSON.parse(ls.getItem(key)!);
  assert.deepEqual(after.cardHeavyIndex, JSON.parse(compactSaved).cardHeavyIndex);
  assert.equal(mem.cards.size, 3);
  mem.fail.read = false;
  store.retryCardHeavy();
  assert.equal(await store.waitHydrated(ds), true);
  assert.deepEqual(store.get().progress.edits?.maison?.ex, richProgress(ds).edits!.maison.ex);
  assert.deepEqual(store.get().progress.bookmarks, ["maison"]);
});

test("a tab closed between the IndexedDB and localStorage writes: the newer record comes back; orphans go", async () => {
  const ds = "heavy-crash";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved = JSON.parse(ls.getItem(key)!);
  const rev = saved.cardHeavyIndex.rev as number;
  // committed to IndexedDB after the last localStorage write: a new card content for "lire"
  mem.cards.set(`${ds}:e:lire`, { key: `${ds}:e:lire`, datasetId: ds, kind: "e", id: "lire", hv: rev + 1, fields: { tip: "崩溃前写入" } });
  // and an old record nothing lists
  mem.cards.set(`${ds}:e:vieux`, { key: `${ds}:e:vieux`, datasetId: ds, kind: "e", id: "vieux", hv: rev, fields: { tip: "孤儿" } });
  store.useDataset("heavy-crash-2");
  await store.waitHydrated("heavy-crash-2");
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  assert.equal(store.get().progress.edits?.lire?.tip, "崩溃前写入");
  assert.equal(store.get().progress.edits?.lire?.zh, "读");
  assert.equal(store.get().progress.edits?.vieux, undefined);
  assert.equal(mem.cards.has(`${ds}:e:vieux`), false);
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.e.lire, rev + 1);
});

test("backup export / import round trip keeps the card content; the index never leaks into it", async () => {
  const ds = "heavy-backup";
  const original = richProgress(ds);
  const { mem } = setup(ds, original);
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const json1 = await exportBackupAsync();
  assert.equal(json1.includes("cardHeavyIndex"), false);
  const parsed = JSON.parse(json1);
  assert.deepEqual(parsed.progress.edits, original.edits);
  assert.deepEqual(parsed.progress.custom, original.custom);
  // import into a fresh store of the same word list
  resetProgress();
  await tick();
  assert.equal(store.get().progress.edits, undefined);
  assert.equal(mem.cards.size, 0, "a reset clears the stored card content");
  const res = await importBackupAsync(json1);
  assert.equal(res.ok, true);
  await tick();
  assert.deepEqual(store.get().progress.edits, original.edits);
  assert.equal(mem.cards.size, 3);
  const json2 = await exportBackupAsync();
  const p1 = JSON.parse(json1).progress;
  const p2 = JSON.parse(json2).progress;
  assert.deepEqual(p2.edits, p1.edits);
  assert.deepEqual(p2.custom, p1.custom);
  // reopened after the import: still whole
  store.useDataset("heavy-backup-2");
  await store.waitHydrated("heavy-backup-2");
  store.useDataset(ds);
  await store.waitHydrated(ds);
  assert.deepEqual(store.get().progress.edits, original.edits);
});

test("8,000 cards of own content: localStorage stays small, everything comes back", async () => {
  const ds = "heavy-big";
  const p = emptyProgress(ds);
  const edits: Record<string, WordEdit> = {};
  for (let i = 0; i < 8000; i++) {
    edits[`mot${i}`] = {
      senses: [{ pos: "n.m.", zh: `第${i}个意思，比较长的中文释义` }],
      ex: [{ fr: `Voici une phrase d'exemple assez longue numéro ${i}.`, zh: `这是第${i}个比较长的例句翻译。` }],
      col: [`faire ${i}｜做${i}`],
      tip: `小结：第${i}个词的注意点，写得稍微长一点以模拟真实内容。`,
      syn: [`synonyme${i} (近义)`],
    };
  }
  // the whole format would not fit a 1 MB quota
  const { ls, key } = setup(ds, { ...p, edits }, { quota: 1_000_000 });
  assert.ok(JSON.stringify({ ...p, edits }).length > 1_000_000);
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  await tick();
  const saved = ls.getItem(key)!;
  assert.ok(saved.length < 400_000, `localStorage holds ${saved.length} chars`);
  assert.equal(Object.keys(store.get().progress.edits ?? {}).length, 8000);
  const json = exportBackup();
  assert.equal(Object.keys(JSON.parse(json).progress.edits).length, 8000);
  assert.equal(json.includes("\n "), false, "a big backup is written compactly");
});

test("another tab's compact write: cards it changed are read from IndexedDB, the rest keep this tab's content", async () => {
  const ds = "heavy-tabs";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved = JSON.parse(ls.getItem(key)!);
  const rev = saved.cardHeavyIndex.rev as number;
  // tab B changed "chat" (examples) and wrote IndexedDB, then localStorage
  mem.cards.set(`${ds}:e:chat`, { key: `${ds}:e:chat`, datasetId: ds, kind: "e", id: "chat", hv: rev + 1, fields: { senses: [{ pos: "n.m.", zh: "猫" }], fam: ["chaton (小猫)"], ex: [{ fr: "Le chat dort.", zh: "猫在睡觉。" }] } });
  // this tab meanwhile changed maison's tip (not saved yet)
  store.progress((p) => ({ ...p, edits: { ...p.edits, maison: { ...p.edits!.maison, tip: "本页改的注意点" } } }));
  const other = { ...saved, bookmarks: ["chat"], cardHeavyIndex: { ...saved.cardHeavyIndex, rev: rev + 1, e: { ...saved.cardHeavyIndex.e, chat: rev + 1 } } };
  handleStorageEvent({ key, newValue: JSON.stringify(other) });
  await tick();
  const cur = store.get().progress;
  assert.deepEqual(cur.bookmarks, ["chat"]);
  assert.deepEqual(cur.edits?.chat?.ex, [{ fr: "Le chat dort.", zh: "猫在睡觉。" }]);
  assert.equal(cur.edits?.maison?.tip, "本页改的注意点", "this tab's unsaved change stays");
  assert.deepEqual(cur.edits?.maison?.ex, richProgress(ds).edits!.maison.ex, "content the other tab did not touch stays");
  assert.deepEqual(cur.custom?.["u-abcd1234"]?.ex, richProgress(ds).custom!["u-abcd1234"].ex);
  flush();
  await tick();
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, "本页改的注意点");
  assert.deepEqual(mem.cards.get(`${ds}:e:chat`)?.fields.ex, [{ fr: "Le chat dort.", zh: "猫在睡觉。" }], "not overwritten with an older copy");
});

test("commitCardsWithJob keeps the cards and the job in one write; a failed write says so", async () => {
  const ds = "heavy-job";
  const { mem } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...p.edits!.lire, tip: "批量写入" } } }));
  assert.equal(await store.commitCardsWithJob(ds, { datasetId: ds, n: 1 }), true);
  assert.equal(mem.cards.get(`${ds}:e:lire`)?.fields.tip, "批量写入");
  assert.deepEqual(mem.jobs.get(ds), { datasetId: ds, n: 1 });
  mem.fail.commit = true;
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...p.edits!.lire, tip: "批量写入2" } } }));
  assert.equal(await store.commitCardsWithJob(ds, { datasetId: ds, n: 2 }), false);
  assert.deepEqual(mem.jobs.get(ds), { datasetId: ds, n: 1 }, "the job is not ahead of its cards");
  mem.fail.commit = false;
});

test("alias migration runs on the card content read back: a content-only edit under an alias lands on the primary id", async () => {
  const ds = "heavy-alias";
  const { mem } = setup(ds, { ...emptyProgress(ds), edits: { "chat-2": { ex: [{ fr: "Un chat.", zh: "一只猫。" }] } } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  // reopened from the compact copy: the edit lives in IndexedDB only
  store.useDataset("heavy-alias-x");
  await store.waitHydrated("heavy-alias-x");
  store.useDataset(ds);
  const gen = store.datasetGen();
  const report = await store.migrateAliasesAsync({ "chat-2": "chat" }, gen);
  assert.ok(report?.changed);
  await tick();
  assert.deepEqual(store.get().progress.edits?.chat?.ex, [{ fr: "Un chat.", zh: "一只猫。" }]);
  assert.equal(store.get().progress.edits?.["chat-2"], undefined);
  flush();
  await tick();
  assert.ok(mem.cards.has(`${ds}:e:chat`));
  assert.equal(mem.cards.has(`${ds}:e:chat-2`), false);
});

/* ---------- rework round: each case below lost or overwrote card content before ---------- */

const reopen = async (ds: string, other = `${ds}-elsewhere`) => {
  store.useDataset(other);
  await store.waitHydrated(other);
  store.useDataset(ds);
  return store.waitHydrated(ds);
};

test("an example's or a meaning's Chinese changed in place (same length) is written and comes back", async () => {
  const ds = "heavy-inplace";
  const { mem } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  store.progress((p) => ({ ...p, edits: { ...p.edits, maison: { ...p.edits!.maison, ex: [{ fr: "Une grande maison.", zh: "一座大宅子。" }] } } }));
  store.progress((p) => ({ ...p, edits: { ...p.edits, chat: { ...p.edits!.chat, senses: [{ pos: "n.m.", zh: "猫咪" }] } } }));
  flush();
  await tick();
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.ex?.[0]?.zh, "一座大宅子。");
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.senses?.[0]?.zh, "猫咪");
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.maison?.ex?.[0]?.zh, "一座大宅子。");
  assert.equal(store.get().progress.edits?.chat?.senses?.[0]?.zh, "猫咪");
});

test("a card changed, then another word list opened at once and this one again: the change is kept", async () => {
  const ds = "heavy-switch";
  const { mem } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  store.progress((p) => ({ ...p, edits: { ...p.edits, maison: { ...p.edits!.maison, tip: "切换前改的注意点" } } }));
  // no flush of its own: opening the other word list saves, and its write runs after the switch
  store.useDataset("heavy-switch-b");
  store.useDataset(ds);
  assert.equal(await store.waitHydrated(ds), true);
  assert.equal(store.get().progress.edits?.maison?.tip, "切换前改的注意点");
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, "切换前改的注意点");
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.maison?.tip, "切换前改的注意点");
});

test("another tab adds a content-only edit while this tab has none: read in, kept in the index, still there after reopening", async () => {
  const ds = "heavy-tabs-new";
  const { mem, ls, key } = setup(ds, { ...emptyProgress(ds), custom: { "u-abcd1234": richProgress(ds).custom!["u-abcd1234"] } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  assert.equal(store.get().progress.edits, undefined);
  const saved = JSON.parse(ls.getItem(key)!);
  // the other tab writes the record (in one transaction, as a commit does), then its compact progress
  const res = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip: "另一页加的" }, unset: [] }], minRev: saved.cardHeavyIndex.rev, replacedAt: 0 });
  assert.ok(res.ok);
  const rev = res.ok ? res.rev : 0;
  const other = { ...saved, cardHeavyIndex: { ...saved.cardHeavyIndex, rev, e: { chat: rev } } };
  ls.map.set(key, JSON.stringify(other));
  handleStorageEvent({ key, newValue: JSON.stringify(other) });
  await tick();
  await tick();
  assert.equal(store.get().progress.edits?.chat?.tip, "另一页加的");
  // an unrelated save keeps the card listed
  store.progress((p) => ({ ...p, bookmarks: ["x"] }));
  flush();
  await tick();
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.e.chat, rev);
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.chat?.tip, "另一页加的");
  assert.ok(mem.cards.has(`${ds}:e:chat`), "not deleted as an orphan");
});

test("another tab's write while this tab has unsaved card changes (an edit and a deletion): both are written afterwards", async () => {
  const ds = "heavy-tabs-dirty";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved = JSON.parse(ls.getItem(key)!);
  store.progress((p) => {
    const { chat: _drop, ...edits } = p.edits!;
    void _drop;
    return { ...p, edits: { ...edits, maison: { ...edits.maison, tip: "未保存的改动" } } };
  });
  // the other tab only changed a light field (same card versions)
  handleStorageEvent({ key, newValue: JSON.stringify({ ...saved, bookmarks: ["lire"] }) });
  await tick();
  assert.equal(store.get().progress.edits?.maison?.tip, "未保存的改动");
  assert.equal(store.get().progress.edits?.chat, undefined, "the unsaved deletion stays");
  flush();
  await tick();
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, "未保存的改动");
  assert.equal(mem.cards.has(`${ds}:e:chat`), false);
  assert.deepEqual(store.get().progress.bookmarks, ["lire"]);
});

test("the same card changed in both tabs (examples there, the tip here, not saved yet): both fields stay, in memory and in IndexedDB", async () => {
  const ds = "heavy-tabs-both";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved = JSON.parse(ls.getItem(key)!);
  store.progress((p) => ({ ...p, edits: { ...p.edits, maison: { ...p.edits!.maison, tip: "这页改的注意点" } } }));
  const res = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "maison", set: { ex: [{ fr: "La maison bleue.", zh: "蓝房子。" }] }, unset: [] }], minRev: saved.cardHeavyIndex.rev, replacedAt: 0 });
  const rev = res.ok ? res.rev : 0;
  const other = { ...saved, cardHeavyIndex: { ...saved.cardHeavyIndex, rev, e: { ...saved.cardHeavyIndex.e, maison: rev } } };
  handleStorageEvent({ key, newValue: JSON.stringify(other) });
  await tick();
  await tick();
  const m = store.get().progress.edits?.maison;
  assert.equal(m?.tip, "这页改的注意点");
  assert.deepEqual(m?.ex, [{ fr: "La maison bleue.", zh: "蓝房子。" }]);
  flush();
  await tick();
  const stored = mem.cards.get(`${ds}:e:maison`)!.fields;
  assert.equal(stored.tip, "这页改的注意点");
  assert.deepEqual(stored.ex, [{ fr: "La maison bleue.", zh: "蓝房子。" }]);
  assert.deepEqual(stored.col, richProgress(ds).edits!.maison.col);
});

test("two writers change the same word's different parts from the same version: the later write merges, nothing is overwritten", async () => {
  const ds = "heavy-two-writers";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const rev0 = JSON.parse(ls.getItem(key)!).cardHeavyIndex.rev as number;
  // the other tab writes its examples from the same version; its storage event has not arrived
  const theirs = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { ex: [{ fr: "Le chat dort.", zh: "猫在睡觉。" }] }, unset: [] }], minRev: rev0, replacedAt: 0 });
  assert.ok(theirs.ok);
  store.progress((p) => ({ ...p, edits: { ...p.edits, chat: { ...p.edits!.chat, tip: "这页写的注意点" } } }));
  flush();
  await tick();
  const stored = mem.cards.get(`${ds}:e:chat`)!;
  assert.equal(stored.fields.tip, "这页写的注意点");
  assert.deepEqual(stored.fields.ex, [{ fr: "Le chat dort.", zh: "猫在睡觉。" }]);
  assert.ok(theirs.ok && stored.hv > theirs.rev, "versions given out in the transaction never repeat");
  // this tab took the other tab's part in, and its index lists the latest version
  assert.deepEqual(store.get().progress.edits?.chat?.ex, [{ fr: "Le chat dort.", zh: "猫在睡觉。" }]);
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.e.chat, stored.hv);
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.chat?.tip, "这页写的注意点");
  assert.deepEqual(store.get().progress.edits?.chat?.ex, [{ fr: "Le chat dort.", zh: "猫在睡觉。" }]);
});

test("IndexedDB cleared under a compact copy: the error state (no export), until the loss is accepted", async () => {
  const ds = "heavy-cleared";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const compact = ls.getItem(key)!;
  mem.cards.clear();
  mem.meta.clear();
  assert.equal(await reopen(ds), false);
  assert.equal(store.get().cardHeavyStatus, "error");
  assert.equal(store.cardHeavyProblem(), "missing");
  assert.equal(store.get().saveError, true);
  await assert.rejects(exportBackupAsync(), /无法导出完整备份/);
  assert.equal(ls.getItem(key), compact, "the index is not overwritten");
  store.retryCardHeavy({ acceptMissing: true });
  assert.equal(await store.waitHydrated(ds), true);
  assert.equal(store.get().progress.edits?.maison?.ex, undefined);
  assert.equal(store.get().progress.edits?.maison?.zh, "房子", "the light part stays");
  assert.equal(store.get().saveError, false);
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.e, undefined, "the index follows what is there");
});

test("a card deleted by a tab closed before its localStorage write (database newer than the index): read on, the index follows", async () => {
  const ds = "heavy-crash-delete";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const rev = JSON.parse(ls.getItem(key)!).cardHeavyIndex.rev as number;
  const r = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: {}, unset: ["senses", "fam"] }], minRev: rev, replacedAt: 0 });
  assert.ok(r.ok);
  assert.equal(mem.cards.has(`${ds}:e:chat`), false);
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.chat, undefined);
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.e.chat, undefined);
  assert.ok(store.get().progress.edits?.maison?.ex);
});

test("a write failing in IndexedDB and in localStorage (big word list) is tried again later even with no new change", async () => {
  const ds = "heavy-retry";
  const p = richProgress(ds);
  const { mem, ls } = setup(ds, p, { quota: 1500 });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  assert.equal(store.get().saveError, false, "migrated: the compact copy fits");
  mem.fail.commit = true;
  store.progress((q) => ({ ...q, edits: { ...q.edits, chat: { ...q.edits!.chat, tip: "要保存的内容".repeat(200) } } }));
  flush();
  await tick();
  assert.equal(store.get().saveError, true);
  mem.fail.commit = false;
  const realNow = Date.now;
  Date.now = () => realNow() + 20_000;
  try {
    // a light change only (the cards unchanged): the failed write goes again
    store.progress((q) => ({ ...q, bookmarks: ["chat"] }));
    flush();
    await tick();
  } finally {
    Date.now = realNow;
  }
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "要保存的内容".repeat(200));
  assert.equal(store.get().saveError, false);
  void ls;
});

test("importBackupAsync says it failed when neither IndexedDB nor localStorage could keep the import", async () => {
  const ds = "heavy-import-fail";
  const { mem } = setup(ds, richProgress(ds), { quota: 1500 });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const big = { ...richProgress(ds), edits: { ...richProgress(ds).edits, chat: { tip: "备份里的长内容".repeat(400) } } };
  const json = JSON.stringify({ app: "word-atlas", version: 2, progress: big, settings: store.get().settings });
  mem.fail.commit = true;
  const res = await importBackupAsync(json);
  assert.equal(res.ok, false);
  assert.match(res.ok ? "" : res.error, /没能/);
  mem.fail.commit = false;
});

test("A → B → A while B is still read back: the store ends on A, with A's content", async () => {
  const dsA = "heavy-aba-a";
  const dsB = "heavy-aba-b";
  const { mem, ls } = setup(dsA, richProgress(dsA));
  ls.map.set(`word-atlas:v2:${dsB}`, JSON.stringify(richProgress(dsB)));
  store.useDataset(dsA);
  await store.waitHydrated(dsA);
  await tick();
  let releaseB: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    releaseB = r;
  });
  const real = mem.backend.readDataset;
  setCardHeavyBackendForTest({
    ...mem.backend,
    readDataset: async (id) => {
      if (id === dsB) await gate;
      return real(id);
    },
  });
  store.useDataset(dsB);
  assert.equal(store.isOpen(dsA), false);
  store.useDataset(dsA);
  assert.equal(store.isOpen(dsA), true);
  const ready = store.waitHydrated(dsA);
  releaseB();
  assert.equal(await ready, true);
  await tick();
  assert.equal(store.get().progress.datasetId, dsA);
  assert.deepEqual(store.get().progress.edits, richProgress(dsA).edits);
});

test("a reset drops the word list's batch job with the cards it replaces", async () => {
  const ds = "heavy-reset-job";
  const { mem } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  assert.equal(await store.commitCardsWithJob(ds, { datasetId: ds, n: 1 }), true);
  assert.ok(mem.jobs.has(ds));
  resetProgress();
  await tick();
  assert.equal(mem.jobs.has(ds), false);
  assert.equal(mem.cards.size, 0);
});

/* ---------- rework round 2 (Tier 3 review) ---------- */

/** Another tab wrote a content-only edit of "chat" (IndexedDB, then its compact progress); its storage event arrives. */
async function otherTabAddsChat(ds: string, mem: ReturnType<typeof createMemoryCardHeavyBackend>, ls: ReturnType<typeof memoryStorage>, key: string, tip = "另一页加的") {
  const saved = JSON.parse(ls.getItem(key)!);
  const res = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip }, unset: [] }], minRev: saved.cardHeavyIndex.rev, replacedAt: 0 });
  assert.ok(res.ok);
  const rev = res.ok ? res.rev : 0;
  const other = { ...saved, cardHeavyIndex: { ...saved.cardHeavyIndex, rev, e: { ...(saved.cardHeavyIndex.e ?? {}), chat: rev } } };
  ls.map.set(key, JSON.stringify(other));
  handleStorageEvent({ key, newValue: JSON.stringify(other) });
}

test("a save right after another tab's write (before its cards are read in) never clears them", async () => {
  const ds = "r2-fetch-race";
  const { mem, ls, key } = setup(ds, { ...emptyProgress(ds), custom: { "u-abcd1234": richProgress(ds).custom!["u-abcd1234"] } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  await otherTabAddsChat(ds, mem, ls, key);
  // no wait: this tab saves at once
  store.progress((p) => ({ ...p, bookmarks: ["x"] }));
  flush();
  await tick();
  await tick();
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "另一页加的", "still in IndexedDB");
  assert.equal(store.get().progress.edits?.chat?.tip, "另一页加的", "and read in here");
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.chat?.tip, "另一页加的");
});

test("reading another tab's cards fails: saves meanwhile leave them alone, export waits, the next save reads them in", async () => {
  const ds = "r2-fetch-fail";
  const { mem, ls, key } = setup(ds, { ...emptyProgress(ds), custom: { "u-abcd1234": richProgress(ds).custom!["u-abcd1234"] } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  mem.fail.readKeys = true;
  await otherTabAddsChat(ds, mem, ls, key);
  await tick();
  store.progress((p) => ({ ...p, bookmarks: ["x"] }));
  flush();
  await tick();
  await tick();
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "另一页加的", "not cleared by the save");
  assert.equal(store.get().progress.edits?.chat?.tip, undefined, "not read in yet");
  await assert.rejects(exportBackupAsync({ allowUnsaved: true }), /还没能读入/);
  mem.fail.readKeys = false;
  store.progress((p) => ({ ...p, bookmarks: ["y"] }));
  flush();
  await tick();
  await tick();
  assert.equal(store.get().progress.edits?.chat?.tip, "另一页加的");
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "另一页加的");
  const exported = JSON.parse(await exportBackupAsync());
  assert.equal(exported.progress.edits.chat.tip, "另一页加的");
});

test("export right after another tab's write waits for its cards: the backup holds them", async () => {
  const ds = "r2-export-fetch";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  // the other tab adds a tip to "chat", which here has senses and a family
  const saved = JSON.parse(ls.getItem(key)!);
  const res = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip: "另一页的注意点" }, unset: [] }], minRev: saved.cardHeavyIndex.rev, replacedAt: 0 });
  const rev = res.ok ? res.rev : 0;
  const other = { ...saved, cardHeavyIndex: { ...saved.cardHeavyIndex, rev, e: { ...saved.cardHeavyIndex.e, chat: rev } } };
  handleStorageEvent({ key, newValue: JSON.stringify(other) });
  const json = JSON.parse(await exportBackupAsync());
  assert.equal(json.progress.edits.chat.tip, "另一页的注意点");
  assert.deepEqual(json.progress.edits.chat.fam, ["chaton (小猫)"]);
});

test("old whole-format progress and IndexedDB records of the same word: merged field by field (edits and own words)", async () => {
  const ds = "r2-legacy-merge";
  const legacy: Progress = {
    ...emptyProgress(ds),
    edits: { chat: { tip: "本地的注意点" } },
    custom: { "u-abcd1234": { w: "truc", pos: "n.m.", zh: "东西", created: 100, note: "本地的备注" } },
  };
  const { mem, key, ls } = setup(ds, legacy);
  mem.cards.set(`${ds}:e:chat`, { key: `${ds}:e:chat`, datasetId: ds, kind: "e", id: "chat", hv: 2, fields: { ex: [{ fr: "Le chat.", zh: "猫。" }] } });
  mem.cards.set(`${ds}:c:u-abcd1234`, { key: `${ds}:c:u-abcd1234`, datasetId: ds, kind: "c", id: "u-abcd1234", hv: 2, fields: { ex: [{ fr: "Un truc.", zh: "一个东西。" }] } });
  mem.meta.set(ds, { datasetId: ds, v: 1, rev: 2, migratedAt: 1, replacedAt: 0 });
  store.useDataset(ds);
  assert.equal(await store.waitHydrated(ds), true);
  await tick();
  const check = () => {
    const p = store.get().progress;
    assert.equal(p.edits?.chat?.tip, "本地的注意点");
    assert.deepEqual(p.edits?.chat?.ex, [{ fr: "Le chat.", zh: "猫。" }]);
    assert.equal(p.custom?.["u-abcd1234"]?.note, "本地的备注");
    assert.deepEqual(p.custom?.["u-abcd1234"]?.ex, [{ fr: "Un truc.", zh: "一个东西。" }]);
  };
  check();
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "本地的注意点");
  assert.deepEqual(mem.cards.get(`${ds}:e:chat`)?.fields.ex, [{ fr: "Le chat.", zh: "猫。" }]);
  assert.equal(mem.cards.get(`${ds}:c:u-abcd1234`)?.fields.note, "本地的备注");
  assert.deepEqual(mem.cards.get(`${ds}:c:u-abcd1234`)?.fields.ex, [{ fr: "Un truc.", zh: "一个东西。" }]);
  assert.ok(readCardHeavyIndex(JSON.parse(ls.getItem(key)!)));
  assert.equal(await reopen(ds), true);
  check();
});

test("a card deleted in IndexedDB is not brought back by a late change based on the version before; a new card is written", async () => {
  const ds = "r2-late-change";
  const mem = createMemoryCardHeavyBackend();
  const r1 = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip: "v1" }, unset: [] }], minRev: 0, replacedAt: 0 });
  assert.ok(r1.ok);
  const hv1 = r1.ok ? r1.rev : 0;
  // another tab deletes it
  const r2 = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: {}, unset: ["tip"], baseHv: hv1 }], minRev: hv1, replacedAt: 0 });
  assert.ok(r2.ok && !mem.cards.has(`${ds}:e:chat`));
  // a tab that last knew it at hv1 changes it, in the same progress generation; and adds a brand-new card
  const r3 = await mem.backend.commit({
    datasetId: ds,
    changes: [
      { kind: "e", id: "chat", set: { ex: [{ fr: "Tard.", zh: "迟到的改动。" }] }, unset: [], baseHv: hv1 },
      { kind: "e", id: "lire", set: { tip: "新词" }, unset: [] },
    ],
    minRev: hv1,
    replacedAt: 0,
  });
  assert.ok(r3.ok);
  assert.equal(mem.cards.has(`${ds}:e:chat`), false, "not revived");
  assert.equal(mem.cards.get(`${ds}:e:lire`)?.fields.tip, "新词");
  const gone = r3.ok ? r3.records.find((x) => x.id === "chat") : undefined;
  assert.equal(gone?.fields, null, "the caller learns it is gone");
  // a database cleared as a whole (no meta) takes the change again: nothing known was deleted there
  mem.cards.clear();
  mem.meta.clear();
  const r4 = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip: "v2" }, unset: [], baseHv: hv1 }], minRev: 0, replacedAt: 0 });
  assert.ok(r4.ok);
  assert.equal(mem.cards.get(`${ds}:e:chat`)?.fields.tip, "v2");
});

test("loss accepted with part of the cards and no meta left: the next load reads normally (no error loop)", async () => {
  const ds = "r2-accept-partial";
  const { mem } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  mem.cards.delete(`${ds}:e:maison`);
  mem.meta.clear();
  assert.equal(await reopen(ds), false);
  assert.equal(store.cardHeavyProblem(), "missing");
  store.retryCardHeavy({ acceptMissing: true });
  assert.equal(await store.waitHydrated(ds), true);
  await tick();
  await tick();
  assert.ok(mem.meta.get(ds), "a meta written again");
  assert.equal(await reopen(ds), true, "consistent now");
  assert.equal(store.get().cardHeavyStatus, "ready");
  assert.equal(store.get().saveError, false);
  assert.deepEqual(store.get().progress.edits?.chat?.fam, ["chaton (小猫)"], "what was left is kept");
  assert.equal(store.get().progress.edits?.maison?.ex, undefined);
});

test("IndexedDB kept the cards but localStorage refused the light progress: the write says it failed", async () => {
  const ds = "r2-ls-fail";
  const { mem, ls } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...p.edits!.lire, tip: "批量写入" } } }));
  ls.setFail(true);
  assert.equal(await store.commitCardsWithJob(ds, { datasetId: ds, n: 1 }), false);
  assert.equal(mem.cards.get(`${ds}:e:lire`)?.fields.tip, "批量写入", "the cards are in IndexedDB");
  assert.deepEqual(mem.jobs.get(ds), { datasetId: ds, n: 1 }, "with the job");
  assert.equal(store.get().saveError, true);
  ls.setFail(false);
  store.progress((p) => ({ ...p, bookmarks: ["saved"] }));
  flush();
  await tick();
  assert.equal(store.get().saveError, false);
});

test("export: a failed card write refuses the default (sync) export; the learner's rescue download still works", async () => {
  const ds = "r2-export-unsaved";
  const { mem, ls } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  mem.fail.commit = true;
  ls.setFail(true);
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...p.edits!.lire, tip: "没存下来的" } } }));
  flush();
  await tick();
  assert.equal(store.get().saveError, true);
  await assert.rejects(exportBackupAsync(), /没能保存/);
  const rescue = JSON.parse(await exportBackupAsync({ allowUnsaved: true }));
  assert.equal(rescue.progress.edits.lire.tip, "没存下来的");
  mem.fail.commit = false;
  ls.setFail(false);
  // saved at last: the failure is over (for the next tests too)
  store.progress((p) => ({ ...p, bookmarks: ["saved"] }));
  flush();
  await tick();
  assert.equal(store.get().saveError, false);
});

test("export while the word list is switched away and back (A → B → A) is refused", async () => {
  const ds = "r2-export-aba";
  setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const p = exportBackupAsync();
  store.useDataset(`${ds}-b`);
  store.useDataset(ds);
  await assert.rejects(p, /切换|读出/);
  await store.waitHydrated(ds);
});

test("a failed write shown, then the card changed back: the failure is no longer shown", async () => {
  const ds = "r2-failed-then-same";
  const { mem, ls } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const before = store.get().progress.edits!.lire;
  mem.fail.commit = true;
  ls.setFail(true);
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...before, tip: "临时" } } }));
  flush();
  await tick();
  assert.equal(store.get().saveError, true);
  mem.fail.commit = false;
  ls.setFail(false);
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...before } } }));
  flush();
  await tick();
  assert.equal(store.get().saveError, false);
});

test("alias migration waits for its snapshot: not written (storage refuses), or the word list switched meanwhile: nothing changes", async () => {
  const ds = "r2-alias-snap";
  const { ls } = setup(ds, { ...emptyProgress(ds), edits: { "chat-2": { ex: [{ fr: "Un chat.", zh: "一只猫。" }] } } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  ls.setFail(true);
  assert.equal(await store.migrateAliasesAsync({ "chat-2": "chat" }), null);
  assert.ok(store.get().progress.edits?.["chat-2"], "not migrated");
  assert.equal(store.get().progress.edits?.chat, undefined);
  ls.setFail(false);
  // the word list is switched while the snapshot is written
  const orig = ls.setItem;
  ls.setItem = (k: string, v: string) => {
    orig(k, v);
    if (k.startsWith("word-atlas:snapshot:")) store.useDataset(`${ds}-other`);
  };
  assert.equal(await store.migrateAliasesAsync({ "chat-2": "chat" }), null);
  ls.setItem = orig;
  assert.equal(await reopen(ds), true);
  assert.ok(store.get().progress.edits?.["chat-2"], "the old word list was not migrated after the switch");
  // and when it goes through, the snapshot key is real
  const r = await store.migrateAliasesAsync({ "chat-2": "chat" });
  assert.ok(r?.changed && r.snapshot && ls.getItem(r.snapshot));
  assert.deepEqual(store.get().progress.edits?.chat?.ex, [{ fr: "Un chat.", zh: "一只猫。" }]);
});

function explanationOf(w: string): WordExplanation {
  return {
    summary: `${w} 的小结`,
    senses: [{ pos: "n.m.", zh: `${w}的意思`, explain: `${w}用法`, example: `Une phrase avec ${w}.`, exampleZh: `含${w}的例句` }],
    synonyms: [{ fr: `${w}-syn`, zh: "近", diff: "差别" }],
    antonyms: [],
    collocations: [{ fr: `faire ${w}`, zh: "做" }],
    tips: [`${w} 注意`],
    family: [],
  };
}

/** The batch engine wired to the real store and the memory card database (as the app wires it, minus the AI). */
function storeEngine(mem: ReturnType<typeof createMemoryCardHeavyBackend>, entries: Map<string, Entry>, opts: { onExplain?: (n: number) => void; now?: () => number } = {}) {
  const calls: string[] = [];
  const work = { maxUnits: 0, active: 0, peak: 0, copies: 0, total: 0, largest: 0, batches: 0, yields: 0, burst: 0 };
  let lastYield = 0;
  /** AI calls made when a commit first said it failed. */
  let callsAtFail = -1;
  const deps: BatchDeps = {
    now: opts.now ?? (() => Date.now()),
    sleep: (ms) => {
      if (ms === 0) {
        work.yields++;
        work.burst = Math.max(work.burst, calls.length - lastYield);
        lastYield = calls.length;
      }
      return new Promise((r) => setTimeout(r, 0));
    },
    random: () => 0,
    datasetId: () => store.get().progress.datasetId,
    replacedAt: () => store.get().progress.replacedAt ?? 0,
    wordOf: (id) => entries.get(id)?.w,
    orderOf: () => 0,
    loadEntry: async (id) => entries.get(id) ?? null,
    explain: async (e) => {
      calls.push(e.id);
      opts.onExplain?.(calls.length);
      return explanationOf(e.w);
    },
    cacheGetMany: async () => ({ ok: true, values: new Map() }),
    cachePut: async () => true,
    aiTarget: () => ({ provider: "openai", model: "gpt-test", ready: true }),
    waitReady: (ds) => store.waitHydrated(ds),
    commitBatch: async (batch, kinds, finish, guard) => {
      work.batches++;
      work.peak = Math.max(work.peak, ++work.active);
      work.largest = Math.max(work.largest, batch.length);
      const out = await store.commitBatchWithJob(
        store.get().progress.datasetId,
        (p) => {
          // Count actual traversals of the growing edits map and reads of
          // batch elements, including a repeated scan within a single batch.
          let units = 0;
          const edits = new Proxy(p.edits ?? {}, {
            ownKeys(target) {
              const keys = Reflect.ownKeys(target);
              units += keys.length;
              work.copies += keys.length;
              return keys;
            },
          });
          const input = new Proxy(batch, {
            get(target, key, receiver) {
              if (typeof key === "string" && /^\d+$/.test(key)) units++;
              return Reflect.get(target, key, receiver);
            },
          });
          const { next, plans } = planExplanationBatch({ ...p, edits }, input, kinds);
          // planExplanationBatch also tests the resulting map for emptiness.
          units += Object.keys(next?.edits ?? {}).length;
          work.total += units;
          work.maxUnits = Math.max(work.maxUnits, units);
          return { next, job: finish(plans) };
        },
        guard,
      );
      work.active--;
      if (out !== "ok" && callsAtFail < 0) callsAtFail = calls.length;
      return out;
    },
    commit: async (job, guard) => {
      const out = await store.commitJob(job.datasetId, job, guard);
      if (out !== "ok" && callsAtFail < 0) callsAtFail = calls.length;
      return out;
    },
    loadJob: (ds) => mem.backend.loadJob(ds),
    deleteJob: (ds, guard) => mem.backend.deleteJob(ds, guard),
    acquireLock: async () => () => undefined,
  };
  return { engine: createBatchExplainer(deps), calls, work, callsAtFail: () => callsAtFail };
}

async function untilIdle(engine: ReturnType<typeof createBatchExplainer>) {
  for (let i = 0; i < 3; i++) {
    await engine.idle();
    await tick();
  }
}

test("localStorage refusing the light progress during a batch: the job pauses at once, no further AI call", async () => {
  const ds = "r2-batch-ls-fail";
  const { mem, ls } = setup(ds, emptyProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const ids = Array.from({ length: 40 }, (_, i) => `mot${i}`);
  const entries = new Map(ids.map((id) => [id, testEntry(id, id, `${id}中`)]));
  // a clock that moves a second per reading: every word is committed
  let t = 1_000_000;
  const { engine, calls, callsAtFail } = storeEngine(mem, entries, { now: () => (t += 1000), onExplain: (n) => n === 5 && ls.setFail(true) });
  const r = await engine.start({ ids, kinds: ["ex", "tip"], concurrency: 1 });
  assert.equal(r.ok, true);
  await untilIdle(engine);
  ls.setFail(false);
  const snap = engine.getSnapshot();
  assert.equal(snap.running, false);
  assert.equal(snap.job?.status, "paused");
  assert.match(snap.job?.pauseReason ?? "", /保存失败/);
  assert.ok(callsAtFail() > 0, "a commit failed");
  assert.ok(calls.length <= callsAtFail() + 1, `${calls.length} AI calls, ${callsAtFail()} when the write failed`);
  assert.ok(calls.length < 15);
  const kept = mem.jobs.get(ds) as unknown as BatchJob;
  // the checkpoint in IndexedDB is kept: the words written there are done, the rest left
  assert.equal(kept.queue.length + kept.stats.done, 40);
  assert.ok(kept.queue.length > 25, `${kept.queue.length} words left`);
  assert.equal(kept.status, "paused");
});

test("8,000 words through the batch engine onto the cards: all written, localStorage small, back after reopening, no long block", async () => {
  const ds = "r2-batch-8000";
  const { mem, ls, key } = setup(ds, emptyProgress(ds), { quota: 1_000_000 });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const ids = Array.from({ length: 8000 }, (_, i) => `mot${i}`);
  const entries = new Map(ids.map((id) => [id, testEntry(id, id, `${id}中`)]));
  // Freeze only the engine's commit clock: exercise the count-triggered path.
  const { engine, calls, work } = storeEngine(mem, entries, { now: () => 1_000_000 });
  const r = await engine.start({ ids, kinds: ["sense", "ex", "syn", "col", "tip"], concurrency: 10 });
  assert.equal(r.ok, true);
  await untilIdle(engine);
  const job = mem.jobs.get(ds) as unknown as BatchJob;
  assert.equal(job.status, "done");
  assert.equal(job.stats.updatedWords, 8000);
  assert.equal(calls.length, 8000);
  assert.equal(Object.keys(store.get().progress.edits ?? {}).length, 8000);
  assert.equal([...mem.cards.keys()].filter((k) => k.startsWith(`${ds}:e:`)).length, 8000);
  const saved = ls.getItem(key)!;
  assert.ok(saved.length < 400_000, `localStorage holds ${saved.length} chars`);
  // A yield every 25 completions, at most ten workers already in flight.
  assert.equal(work.peak, 1);
  assert.equal(work.active, 0);
  assert.ok(work.yields >= 8000 / 25 && work.burst <= 25 + 10, JSON.stringify(work));
  // Commit threshold 200 plus one in-flight group. Forty batches copying
  // a growing map once and enumerating the result cost ~328k key visits.
  assert.ok(work.largest <= 210 && work.batches <= 41, JSON.stringify(work));
  assert.ok(work.copies <= 164_000 && work.maxUnits <= 16_210 && work.total <= 345_000, JSON.stringify(work));
  assert.equal(await reopen(ds), true);
  const e = store.get().progress.edits!;
  assert.equal(Object.keys(e).length, 8000);
  assert.deepEqual(e.mot7999.ex, [{ fr: "Une phrase avec mot7999.", zh: "含mot7999的例句" }]);
  assert.ok(e.mot0.tip?.includes("mot0 注意"));
});

/* ---------- rework round 3 (Tier 3 review) ---------- */

/**
 * A fake IndexedDB with the ordering real ones have: the requests of a transaction succeed one by one, in the order
 * they were made (FIFO), each callback seeing the ones before it done; writes are kept only when the transaction
 * completes (an abort drops them).
 */
function makeFifoIndexedDb() {
  const stores = new Map<string, Map<string, unknown>>();
  const factory = {
    open() {
      const req: Record<string, unknown> & { result?: unknown } = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        const db = {
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore: (n: string) => {
            if (!stores.has(n)) stores.set(n, new Map());
          },
          close: () => undefined,
          onclose: null,
          onversionchange: null,
          transaction(names: string | string[]) {
            const list = Array.isArray(names) ? names : [names];
            const work = new Map(list.map((n) => [n, new Map(stores.get(n))]));
            const tx: Record<string, unknown> & { oncomplete?: () => void; onabort?: () => void; onerror?: () => void } = {};
            let queued = 0;
            let aborted = false;
            let finished = false;
            const finish = () => {
              if (finished || aborted || queued) return;
              finished = true;
              for (const [n, m] of work) stores.set(n, m);
              tx.oncomplete?.();
            };
            const request = <T,>(fn: () => T) => {
              queued++;
              const r: { result?: T; onsuccess: (() => void) | null; onerror: (() => void) | null } = { onsuccess: null, onerror: null };
              queueMicrotask(() => {
                queued--;
                if (aborted) return;
                r.result = fn();
                r.onsuccess?.();
                // completes once nothing is left (a callback may have queued more)
                queueMicrotask(finish);
              });
              return r;
            };
            tx.abort = () => {
              if (aborted || finished) return;
              aborted = true;
              queueMicrotask(() => tx.onabort?.());
            };
            tx.objectStore = (n: string) => {
              const m = work.get(n)!;
              const prefixed = () => [...m.entries()];
              return {
                get: (k: string) => request(() => structuredClone(m.get(k))),
                put: (v: unknown, k: string) => request(() => (m.set(k, structuredClone(v)), k)),
                delete: (k: string) => request(() => (m.delete(k), undefined)),
                getAll: () => request(() => prefixed().map(([, v]) => structuredClone(v))),
                getAllKeys: () => request(() => prefixed().map(([k]) => k)),
              };
            };
            queueMicrotask(finish);
            return tx;
          },
        };
        req.result = db;
        (req.onupgradeneeded as (() => void) | null)?.();
        (req.onsuccess as (() => void) | null)?.();
      });
      return req;
    },
  };
  return { factory, stores };
}

test("IndexedDB commit: a job written by an older run is refused even when no card changes (both reads waited for)", async () => {
  const ds = "r3-idb-guard";
  const fake = makeFifoIndexedDb();
  (globalThis as Record<string, unknown>).indexedDB = fake.factory;
  resetCardHeavyIdbConnection();
  try {
    // the run that took the job over (B) is stored
    const seed = await idbCardHeavyBackend.commit({ datasetId: ds, changes: [], minRev: 0, replacedAt: 0, job: { datasetId: ds, jobId: "job-B", runId: "run-B", n: 1 } });
    assert.ok(seed.ok);
    assert.deepEqual(fake.stores.get("jobs")?.get(ds), { datasetId: ds, jobId: "job-B", runId: "run-B", n: 1 });
    // an older tab (run A) writes its job with no card change: refused, B's job kept
    const empty = await idbCardHeavyBackend.commit({ datasetId: ds, changes: [], minRev: 0, replacedAt: 0, job: { datasetId: ds, jobId: "job-A", runId: "run-A", n: 2 }, jobGuard: { jobId: "job-A", runId: "run-A" } });
    assert.deepEqual(empty, { ok: false, jobRejected: true });
    assert.deepEqual(fake.stores.get("jobs")?.get(ds), { datasetId: ds, jobId: "job-B", runId: "run-B", n: 1 });
    // deleting the job (a cancel) the same way: refused too
    const del = await idbCardHeavyBackend.commit({ datasetId: ds, changes: [], minRev: 0, replacedAt: 0, job: null, jobGuard: { jobId: "job-A", runId: "run-A" } });
    assert.ok(!del.ok && del.jobRejected);
    assert.ok(fake.stores.get("jobs")?.has(ds));
    const metaBefore = structuredClone(fake.stores.get("meta")?.get(ds));
    // with card changes: nothing of the write goes through (no card, no meta, no job)
    const withCards = await idbCardHeavyBackend.commit({
      datasetId: ds,
      changes: [{ kind: "e", id: "chat", set: { tip: "旧页写的" }, unset: [] }],
      minRev: 0,
      replacedAt: 0,
      job: { datasetId: ds, jobId: "job-A", runId: "run-A", n: 3 },
      jobGuard: { jobId: "job-A", runId: "run-A" },
    });
    assert.deepEqual(withCards, { ok: false, jobRejected: true });
    assert.equal(fake.stores.get("cards")?.has(`${ds}:e:chat`), false);
    assert.deepEqual(fake.stores.get("meta")?.get(ds), metaBefore);
    assert.deepEqual(fake.stores.get("jobs")?.get(ds), { datasetId: ds, jobId: "job-B", runId: "run-B", n: 1 });
    // a replace guarded the same way: refused whole too
    const replaced = await idbCardHeavyBackend.commit({
      datasetId: ds,
      replace: true,
      puts: [{ kind: "e", id: "lire", fields: { tip: "旧页" } }],
      minRev: 0,
      replacedAt: 0,
      job: { datasetId: ds, jobId: "job-A", runId: "run-A", n: 5 },
      jobGuard: { jobId: "job-A", runId: "run-A" },
    });
    assert.deepEqual(replaced, { ok: false, jobRejected: true });
    assert.equal(fake.stores.get("cards")?.has(`${ds}:e:lire`), false);
    // the run that owns it writes through
    const own = await idbCardHeavyBackend.commit({
      datasetId: ds,
      changes: [{ kind: "e", id: "chat", set: { tip: "接管页写的" }, unset: [] }],
      minRev: 1,
      replacedAt: 0,
      job: { datasetId: ds, jobId: "job-B", runId: "run-B", n: 4 },
      jobGuard: { jobId: "job-B", runId: "run-B" },
    });
    assert.ok(own.ok);
    assert.equal((fake.stores.get("jobs")?.get(ds) as { n: number }).n, 4);
    assert.equal((fake.stores.get("cards")?.get(`${ds}:e:chat`) as { fields: { tip: string } }).fields.tip, "接管页写的");
  } finally {
    resetCardHeavyIdbConnection();
  }
});

const newOwnWord = (): CustomWord => ({ w: "machin", pos: "n.m.", zh: "玩意", created: 500, ex: [{ fr: "Passe-moi le machin.", zh: "把那玩意递给我。" }], note: "口语" });

test("own word made in this tab while another tab saves an edit before seeing it: its content is written again, never orphaned", async () => {
  const ds = "r3-carry-own";
  const { mem, ls, key } = setup(ds, { ...emptyProgress(ds), edits: { lire: { tip: "旧的" } } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  // the other tab's copy, from before this tab made its word
  const theirs = JSON.parse(ls.getItem(key)!);
  store.progress((p) => ({ ...p, custom: { ...(p.custom ?? {}), "u-newword1": newOwnWord() } }));
  flush();
  await tick();
  assert.equal(mem.cards.get(`${ds}:c:u-newword1`)?.fields.note, "口语");
  // the other tab edits "chat" (knowing nothing of the new word) and writes its copy without it
  const res = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip: "另一页" }, unset: [] }], minRev: theirs.cardHeavyIndex.rev, replacedAt: 0 });
  assert.ok(res.ok);
  const rev = res.ok ? res.rev : 0;
  const other = { ...theirs, cardHeavyIndex: { ...theirs.cardHeavyIndex, rev, e: { ...(theirs.cardHeavyIndex.e ?? {}), chat: rev } } };
  ls.map.set(key, JSON.stringify(other));
  handleStorageEvent({ key, newValue: JSON.stringify(other) });
  for (let i = 0; i < 4; i++) await tick();
  flush();
  for (let i = 0; i < 4; i++) await tick();
  const rec = mem.cards.get(`${ds}:c:u-newword1`);
  assert.equal(rec?.fields.note, "口语", "still in IndexedDB");
  assert.ok(rec && rec.hv > rev, `written again above the other tab's rev (${rec?.hv} > ${rev})`);
  const saved = JSON.parse(ls.getItem(key)!);
  assert.equal(saved.cardHeavyIndex.c?.["u-newword1"], rec?.hv, "listed in localStorage");
  assert.equal(store.get().progress.edits?.chat?.tip, "另一页");
  assert.equal(await reopen(ds), true);
  assert.deepEqual(store.get().progress.custom?.["u-newword1"], newOwnWord());
  assert.ok(mem.cards.has(`${ds}:c:u-newword1`), "not deleted as an orphan on reload");
});

test("another tab's new own word reaches this tab's write first (and later its copy): never deleted, read in once it arrives", async () => {
  const ds = "r3-brought-own";
  const { mem, ls, key } = setup(ds, { ...emptyProgress(ds), edits: { lire: { tip: "旧的" } } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved0 = JSON.parse(ls.getItem(key)!);
  // the other tab makes an own word with content (IndexedDB first; its localStorage event comes later)
  const b = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "c", id: "u-newword1", set: { ex: newOwnWord().ex, note: "口语" }, unset: [] }], minRev: saved0.cardHeavyIndex.rev, replacedAt: 0 });
  assert.ok(b.ok);
  const bRev = b.ok ? b.rev : 0;
  const { ex: _ex, note: _note, ...light } = newOwnWord();
  void _ex;
  void _note;
  const theirs = { ...saved0, custom: { ...(saved0.custom ?? {}), "u-newword1": light }, cardHeavyIndex: { ...saved0.cardHeavyIndex, rev: bRev, c: { "u-newword1": bRev } } };
  // this tab saves an edit: its write sees the database moved on (the new word's record handed back)
  store.progress((p) => ({ ...p, edits: { ...p.edits, chat: { tip: "这一页" } } }));
  flush();
  await tick();
  await tick();
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.c, undefined, "a word this tab lacks is not listed");
  // and saves again before the other tab's copy arrives
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { tip: "又改了" } } }));
  flush();
  await tick();
  await tick();
  assert.equal(mem.cards.get(`${ds}:c:u-newword1`)?.fields.note, "口语", "not deleted by this tab's second write");
  // the other tab's copy arrives at last: the word comes in, its content read from IndexedDB
  handleStorageEvent({ key, newValue: JSON.stringify(theirs) });
  for (let i = 0; i < 4; i++) await tick();
  assert.deepEqual(store.get().progress.custom?.["u-newword1"], newOwnWord());
  // a save after it keeps the record and lists it
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { tip: "第三次" } } }));
  flush();
  for (let i = 0; i < 3; i++) await tick();
  const rec = mem.cards.get(`${ds}:c:u-newword1`);
  assert.equal(rec?.fields.note, "口语");
  assert.equal(JSON.parse(ls.getItem(key)!).cardHeavyIndex.c?.["u-newword1"], rec?.hv);
  assert.equal(await reopen(ds), true);
  assert.deepEqual(store.get().progress.custom?.["u-newword1"], newOwnWord());
  assert.equal(store.get().progress.edits?.chat?.tip, "这一页");
});

test("another tab's own word whose version this tab already knows (t === o): its content is still read in, not cleared", async () => {
  const ds = "r3-brought-known";
  const { mem, ls, key } = setup(ds, emptyProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const saved0 = JSON.parse(ls.getItem(key)!);
  const b = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "c", id: "u-newword1", set: { ex: newOwnWord().ex, note: "口语" }, unset: [] }], minRev: saved0.cardHeavyIndex.rev, replacedAt: 0 });
  const bRev = b.ok ? b.rev : 0;
  const { ex: _ex, note: _note, ...light } = newOwnWord();
  void _ex;
  void _note;
  // a light-only copy first (the word, its version listed), then a save here
  const theirs = { ...saved0, custom: { "u-newword1": light }, cardHeavyIndex: { v: 1, rev: bRev, c: { "u-newword1": bRev } } };
  store.progress((p) => ({ ...p, edits: { chat: { tip: "这一页" } } }));
  flush();
  await tick();
  handleStorageEvent({ key, newValue: JSON.stringify(theirs) });
  for (let i = 0; i < 3; i++) await tick();
  store.progress((p) => ({ ...p, edits: { ...p.edits, chat: { tip: "再改" } } }));
  flush();
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(mem.cards.get(`${ds}:c:u-newword1`)?.fields.note, "口语");
  assert.deepEqual(store.get().progress.custom?.["u-newword1"], newOwnWord());
});

/* ---------- rework round 5 (Tier 3 review) ---------- */

test("a batch checkpoint refused (another tab took the job over) writes nothing, never reaches memory or a later save; the page's own edit is kept", async () => {
  const ds = "r5-batch-takeover";
  const { mem, ls, key } = setup(ds, emptyProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const ids = Array.from({ length: 12 }, (_, i) => `mot${i}`);
  const entries = new Map(ids.map((id) => [id, testEntry(id, id, `${id}中`)]));
  let t = 1_000_000;
  let theirs: BatchJob | null = null;
  const { engine, calls } = storeEngine(mem, entries, {
    // a clock that moves a second per reading: every word is committed on its own
    now: () => (t += 1000),
    onExplain: (n) => {
      if (n !== 4) return;
      // another tab takes the job over now (its run id in the stored job), and the learner edits a card here
      theirs = { ...(mem.jobs.get(ds) as unknown as BatchJob), runId: "run-other-tab" };
      mem.jobs.set(ds, structuredClone(theirs) as never);
      store.progress((p) => ({ ...p, edits: { ...(p.edits ?? {}), lire: { tip: "我自己加的" } } }));
    },
  });
  const r = await engine.start({ ids, kinds: ["ex", "tip"], concurrency: 1 });
  assert.equal(r.ok, true);
  await untilIdle(engine);
  const snap = engine.getSnapshot();
  assert.equal(snap.running, false);
  assert.match(snap.job?.pauseReason ?? "", /接管/);
  assert.ok(calls.length < ids.length, `${calls.length} AI calls: the run stopped`);
  // the other tab's job stays as it took it
  const stored = mem.jobs.get(ds) as unknown as BatchJob;
  assert.equal(stored.runId, "run-other-tab");
  assert.deepEqual(stored, theirs);
  const checkpointed = ids.length - theirs!.queue.length;
  const batchCards = () => [...mem.cards.keys()].filter((k) => k.startsWith(`${ds}:e:mot`)).length;
  const batchEdits = () => Object.keys(store.get().progress.edits ?? {}).filter((id) => id.startsWith("mot")).length;
  assert.equal(batchCards(), checkpointed, "only what the kept checkpoint lists is in IndexedDB");
  assert.equal(batchEdits(), checkpointed, "nothing of the refused batch is in memory");
  // later saves (the page's own) do not write the refused batch either; the learner's edit is kept
  store.progress((p) => ({ ...p, edits: { ...(p.edits ?? {}), lire: { tip: "我自己加的", zh: "读" } } }));
  flush();
  for (let i = 0; i < 4; i++) await tick();
  assert.equal(batchCards(), checkpointed);
  assert.equal(mem.cards.get(`${ds}:e:lire`)?.fields.tip, "我自己加的");
  assert.equal(JSON.parse(ls.getItem(key)!).edits.lire.zh, "读");
  assert.equal(await reopen(ds), true);
  assert.deepEqual(store.get().progress.edits?.lire, { tip: "我自己加的", zh: "读" });
  assert.equal(batchEdits(), checkpointed);
});

test("a batch kept while the learner changed the same card meanwhile: the batch's parts are added, the learner's change stays", async () => {
  const ds = "r5-batch-rebase";
  const { mem } = setup(ds, { ...emptyProgress(ds), edits: { mot0: { tip: "原来的" } } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  mem.jobs.set(ds, { datasetId: ds, jobId: "j1", runId: "r1" } as never);
  const out = await store.commitBatchWithJob(
    ds,
    (p) => {
      const { next } = planExplanationBatch(p, [{ id: "mot0", shown: testEntry("mot0", "mot0", "中"), data: explanationOf("mot0") }], new Set(["ex", "col"] as const));
      // the learner edits the card's 注意点 while the write is under way
      queueMicrotask(() => store.progress((q) => ({ ...q, edits: { ...q.edits, mot0: { ...q.edits!.mot0, tip: "刚改的" } } })));
      return { next, job: { datasetId: ds, jobId: "j1", runId: "r1", n: 1 } };
    },
    { jobId: "j1", runId: "r1" },
  );
  assert.equal(out, "ok");
  const e = store.get().progress.edits!.mot0;
  assert.equal(e.tip, "刚改的", "the learner's change stays");
  assert.deepEqual(e.ex, [{ fr: "Une phrase avec mot0.", zh: "含mot0的例句" }]);
  assert.deepEqual(e.col, ["faire mot0｜做"]);
  flush();
  for (let i = 0; i < 3; i++) await tick();
  assert.equal(mem.cards.get(`${ds}:e:mot0`)?.fields.tip, "刚改的");
  assert.ok(mem.cards.get(`${ds}:e:mot0`)?.fields.ex?.length);
});

test("IndexedDB failing after migration, then fields and cards deleted, then a reload: what was deleted stays deleted; later writes of another tab stay", async () => {
  const ds = "r5-fallback";
  const { mem, ls, key } = setup(ds, richProgress(ds));
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const migrated = JSON.parse(ls.getItem(key)!);
  assert.ok(migrated.cardHeavyIndex, "migrated");
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, "阴性名词");
  // IndexedDB starts refusing; the learner deletes a field (maison's 注意点), a whole edit (chat) and an own word's
  // example and note
  mem.fail.commit = true;
  store.progress((p) => {
    const { tip: _tip, ...maison } = p.edits!.maison;
    void _tip;
    const { chat: _chat, ...edits } = p.edits!;
    void _chat;
    const { ex: _ex, note: _note, ...truc } = p.custom!["u-abcd1234"];
    void _ex;
    void _note;
    return { ...p, edits: { ...edits, maison }, custom: { ...p.custom!, "u-abcd1234": truc } };
  });
  flush();
  for (let i = 0; i < 3; i++) await tick();
  let saved = JSON.parse(ls.getItem(key)!);
  assert.equal(saved.cardHeavyIndex, undefined, "the whole copy is kept meanwhile");
  assert.equal(typeof saved.cardHeavyFallbackRev, "number");
  const fallbackRev = saved.cardHeavyFallbackRev as number;
  assert.equal(store.get().saveError, false, "nothing lost: the whole copy fits");
  // a later save (still failing) keeps the mark
  store.progress((p) => ({ ...p, edits: { ...p.edits, lire: { ...p.edits!.lire, zh: "阅读" } } }));
  flush();
  for (let i = 0; i < 3; i++) await tick();
  saved = JSON.parse(ls.getItem(key)!);
  assert.equal(saved.cardHeavyFallbackRev, fallbackRev);
  assert.equal(saved.edits.lire.zh, "阅读");
  // never in memory's progress, a backup or a sync payload
  assert.equal((store.get().progress as unknown as Record<string, unknown>).cardHeavyFallbackRev, undefined);
  assert.equal((JSON.parse(exportBackup()) as Record<string, unknown>).cardHeavyFallbackRev, undefined);
  // the old records are still in IndexedDB (the writes failed); another tab writes a newer card meanwhile
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, "阴性名词");
  assert.ok(mem.cards.has(`${ds}:e:chat`));
  mem.fail.commit = false;
  const other = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "voir", set: { tip: "另一页写的" }, unset: [] }], minRev: fallbackRev, replacedAt: 0 });
  assert.ok(other.ok && other.rev > fallbackRev);
  // reloaded with IndexedDB working again
  assert.equal(await reopen(ds), true);
  const p = store.get().progress;
  assert.equal(p.edits?.maison?.tip, undefined, "a deleted field does not come back");
  assert.deepEqual(p.edits?.maison?.ex, richProgress(ds).edits!.maison.ex);
  assert.equal(p.edits?.chat, undefined, "a deleted edit does not come back");
  assert.equal(p.custom?.["u-abcd1234"]?.ex, undefined);
  assert.equal(p.custom?.["u-abcd1234"]?.note, undefined);
  assert.equal(p.edits?.lire?.zh, "阅读");
  assert.equal(p.edits?.voir?.tip, "另一页写的", "a newer write of another tab is kept");
  for (let i = 0; i < 3; i++) await tick();
  // written back whole: the old records are gone, localStorage migrated again without the mark
  assert.equal(mem.cards.has(`${ds}:e:chat`), false);
  assert.equal(mem.cards.get(`${ds}:e:maison`)?.fields.tip, undefined);
  saved = JSON.parse(ls.getItem(key)!);
  assert.ok(saved.cardHeavyIndex);
  assert.equal(saved.cardHeavyFallbackRev, undefined);
  assert.equal(await reopen(ds), true);
  assert.equal(store.get().progress.edits?.chat, undefined);
  assert.equal(store.get().progress.edits?.voir?.tip, "另一页写的");
});

for (const journey of [false, true]) {
  test(`a late native event after this page saved still brings the card another page changed (newer journey=${journey})`, async () => {
    const ds = "heavy-late-" + journey;
    const { mem, ls, key } = setup(ds, { ...emptyProgress(ds), edits: { chat: { zh: "猫", tip: "旧提示" }, lire: { zh: "读" } } });
    store.useDataset(ds);
    await store.waitHydrated(ds);
    await tick();
    const m0 = ls.getItem(key)!;
    const saved = JSON.parse(m0);
    const res = await mem.backend.commit({ datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip: "另一页的新提示" }, unset: [] }], minRev: saved.cardHeavyIndex.rev, replacedAt: 0 });
    assert.ok(res.ok);
    const rev = res.ok ? res.rev : 0;
    const m1 = JSON.stringify({ ...saved, edits: { ...saved.edits, chat: { zh: "猫咪" } }, cardHeavyIndex: { ...saved.cardHeavyIndex, rev, e: { chat: rev } } });
    ls.map.set(key, m1);
    toggleBookmark("chien");
    store.progress(p => ({ ...p, edits: { ...p.edits, lire: { zh: "阅读" } } }));
    flush();
    await tick();
    if (journey) {
      assert.equal(await commitJourney(journeyGuard(), "start", () => store.progress(p => ({
        ...p, session: { id: "learn", started: 1, index: 0, steps: [{ id: "lit", kind: "intro" }], graded: {}, newIds: ["lit"], reviewIds: [] },
      }))), "ok");
      await tick();
    }
    assert.ok(JSON.parse(ls.getItem(key)!).cardHeavyIndex.rev < rev);
    handleStorageEvent({ key, oldValue: m0, newValue: m1 });
    await tick();
    await tick();
    const verify = () => {
      const p = store.get().progress;
      assert.deepEqual(p.edits?.chat, { zh: "猫咪", tip: "另一页的新提示" });
      if (journey) assert.equal(p.edits?.lire?.zh, "阅读");
      assert.ok(p.bookmarks.includes("chien"));
    };
    verify();
    toggleBookmark("pomme");
    flush();
    await tick();
    const index = JSON.parse(ls.getItem(key)!).cardHeavyIndex;
    assert.equal(index.e.chat, rev);
    assert.ok(index.rev >= rev);
    assert.equal(await reopen(ds), true);
    verify();
    assert.ok(store.get().progress.bookmarks.includes("pomme"));
  });
}

test("a late whole copy of a page whose database failed keeps its card content behind a newer journey", async () => {
  const ds = "heavy-late-fallback";
  const { ls, key } = setup(ds, { ...emptyProgress(ds), edits: { chat: { zh: "猫", tip: "旧提示" } } });
  store.useDataset(ds);
  await store.waitHydrated(ds);
  await tick();
  const m0 = ls.getItem(key)!;
  const { cardHeavyIndex, ...whole } = JSON.parse(m0);
  const m1 = JSON.stringify({ ...whole, edits: { chat: { zh: "猫", tip: "只在这份副本里" } }, cardHeavyFallbackRev: cardHeavyIndex.rev });
  toggleBookmark("chien");
  flush();
  assert.equal(await commitJourney(journeyGuard(), "start", () => store.progress(p => ({
    ...p, session: { id: "learn", started: 1, index: 0, steps: [{ id: "lit", kind: "intro" }], graded: {}, newIds: ["lit"], reviewIds: [] },
  }))), "ok");
  handleStorageEvent({ key, oldValue: m0, newValue: m1 });
  await tick();
  flush();
  await tick();
  assert.equal(await reopen(ds), true);
  const p = store.get().progress;
  assert.equal(p.edits?.chat?.tip, "只在这份副本里");
  assert.ok(p.bookmarks.includes("chien"));
  assert.equal(p.session?.id, "learn");
});

for (const fallback of [false, true]) {
  test(`a late write behind a newer journey cannot erase a custom word the writer never saw (fallback=${fallback})`, async () => {
    const ds = "late-unseen-" + fallback;
    const deck = "d-d1test";
    const { ls, key, mem } = setup(ds, {
      ...emptyProgress(ds), edits: { chat: { zh: "猫", tip: "旧提示" } },
      decks: [{ id: deck, name: "测试", created: 1, words: ["chat", "lit"] }],
    });
    store.useDataset(ds);
    assert.ok(await store.waitHydrated(ds));
    assert.ok(await store.commitCardsWithJob(ds, null));
    const start = () => commitJourney(journeyGuard(), "start", () => store.progress(p => ({
      ...p,
      today: { ...dailyDefaults(store.get().settings), newScope: { studyDecks: [deck], studyFamilies: null, studyPos: null } },
      session: {
        id: "learn", source: "daily", started: Date.now(), index: 0, graded: {}, newIds: ["lit", "chat"], reviewIds: [],
        steps: [{ id: "lit", kind: "intro" }, { id: "chat", kind: "intro" }],
      },
    })));
    if (!fallback) assert.equal(await start(), "ok");
    const original = ls.getItem(key)!;
    const { cardHeavyIndex, ...peer } = JSON.parse(original);
    const fields = { note: "本页笔记", ex: [{ fr: "Le hibou chasse.", zh: "猫头鹰捕猎。" }] };
    const id = createCustomWord({ w: "hibou", pos: "n.m.", zh: "猫头鹰", ...fields });
    flush();
    assert.ok(await store.commitCardsWithJob(ds, null));
    const own = ls.getItem(key)!;
    const version = JSON.parse(own).cardHeavyIndex.c[id];
    assert.ok(version > cardHeavyIndex.rev);

    // The peer writes from the original snapshot, without receiving the custom word.
    const tip = "另一页的新提示";
    let newValue: string;
    if (fallback) {
      newValue = JSON.stringify({ ...peer, edits: { chat: { zh: "猫", tip } }, cardHeavyFallbackRev: version });
      assert.equal(await start(), "ok");
    } else {
      const result = await mem.backend.commit({
        datasetId: ds, changes: [{ kind: "e", id: "chat", set: { tip }, unset: [] }], minRev: cardHeavyIndex.rev, replacedAt: 0,
      });
      assert.ok(result.ok && result.rev > version);
      newValue = JSON.stringify({ ...peer, cardHeavyIndex: { ...cardHeavyIndex, rev: result.rev, e: { chat: result.rev } } });
      ls.setItem(key, newValue);
      removeFromDeck(deck, "lit");
      flush();
    }
    const revision = JSON.parse(ls.getItem(key)!).journey.revision;
    assert.ok(revision > (peer.journey?.revision ?? 0));
    handleStorageEvent({ key, oldValue: fallback ? original : own, newValue });
    const checkWord = () => {
      const p = store.get().progress;
      assert.equal(p.custom?.[id]?.note, fields.note);
      assert.deepEqual(p.custom?.[id]?.ex, fields.ex);
      assert.equal(p.journey?.revision, revision);
    };
    checkWord();
    toggleBookmark("pomme");
    flush();
    assert.ok(await store.commitCardsWithJob(ds, null));
    const checkSaved = () => {
      checkWord();
      assert.equal(store.get().progress.edits?.chat?.tip, tip);
      const index = JSON.parse(ls.getItem(key)!).cardHeavyIndex;
      const custom = mem.cards.get(`${ds}:c:${id}`);
      const chat = mem.cards.get(`${ds}:e:chat`);
      assert.deepEqual(custom?.fields, fields);
      assert.equal(chat?.fields.tip, tip);
      assert.equal(index.c[id], custom?.hv);
      assert.equal(index.e.chat, chat?.hv);
    };
    checkSaved();
    assert.ok(await reopen(ds));
    checkSaved();
  });
}

for (const journey of [false, true]) for (const edit of ["word", "tip"]) {
  test(`split custom save survives a newer ${edit} write and a journey commit (peer journey=${journey})`, async () => {
    const ds = `split-${edit}-${journey}`, id = "u-hibou001";
    const { ls, key, mem } = setup(ds, { ...emptyProgress(ds), edits: { chat: { zh: "猫", tip: "旧提示" } } });
    // Independent module state, shared localStorage and card database. The memory
    // backend completes in microtasks, so yield a turn between browser events.
    type Tab = typeof import("./store");
    const a: Tab = await import("./store");
    const b: Tab = await import(new URL("./store.ts?peer", import.meta.url).href);
    const drain = () => new Promise<void>(resolve => setImmediate(resolve));
    for (const tab of [a, b]) {
      tab.store.useDataset(ds);
      assert.ok(await tab.store.waitHydrated(ds));
      await drain();
    }
    type Notice = { key: string; oldValue: string | null; newValue: string };
    const toA: Notice[] = [], toB: Notice[] = [];
    let target = toB;
    const write = ls.setItem;
    ls.setItem = (key, newValue) => {
      const oldValue = ls.getItem(key);
      write(key, newValue);
      if (oldValue !== newValue) target.push({ key, oldValue, newValue });
    };
    const deliver = async (tab: Tab, events: Notice[]) => {
      target = tab === a ? toB : toA;
      for (const event of events.splice(0)) {
        tab.handleStorageEvent(event);
        await drain();
      }
    };
    const start = (tab: Tab) => tab.commitJourney(tab.journeyGuard(), "start", () => tab.store.progress(p => ({
      ...p, session: {
        id: "learn", started: Date.now(), index: 0, graded: {}, newIds: ["lit"], reviewIds: [],
        steps: [{ id: "lit", kind: "intro" }],
      },
    })));
    const fields = { note: "甲的笔记", ex: [{ fr: "Le hibou chasse.", zh: "猫头鹰捕猎。" }] };
    const checkWord = (tab: Tab) => {
      const word = tab.store.get().progress.custom?.[id];
      assert.equal(word?.note, fields.note);
      assert.deepEqual(word.ex, fields.ex);
    };
    const disk = () => JSON.parse(ls.getItem(key)!);
    const checkSaved = () => {
      const record = mem.cards.get(`${ds}:c:${id}`);
      assert.deepEqual(record?.fields, fields);
      assert.equal(disk().cardHeavyIndex.c?.[id], record.hv);
    };

    a.store.progress(p => ({ ...p, custom: { [id]: { w: "hibou", pos: "n.m.", zh: "猫头鹰", created: 1, ...fields } } }));
    a.flush();
    await drain();
    assert.equal(toB.length, 2);
    assert.equal(toB[0].key, key);
    assert.equal(toB[1].key, key);
    assert.equal(toB[1].oldValue, toB[0].newValue);
    const first = JSON.parse(toB[0].newValue);
    assert.equal(first.custom[id].w, "hibou");
    assert.equal(first.cardHeavyIndex.c?.[id], undefined);
    const version = JSON.parse(toB[1].newValue).cardHeavyIndex.c[id];
    checkSaved();

    target = toA;
    b.store.progress(p => edit === "word"
      ? { ...p, custom: { "u-lapin001": { w: "lapin", pos: "n.m.", zh: "兔子", created: 2, note: "乙的笔记" } } }
      : { ...p, edits: { chat: { zh: "猫", tip: "新提示" } } });
    b.flush();
    await drain();
    if (journey) assert.equal(await start(b), "ok");
    assert.ok(disk().cardHeavyIndex.rev >= version);
    assert.equal(disk().journey?.revision, journey ? 1 : undefined);
    await deliver(b, toB);
    checkWord(b);
    b.toggleBookmark("pomme");
    b.flush();
    await drain();
    checkSaved();

    // A refreshes from disk under the journey lock before any B notification.
    target = toB;
    assert.ok(toA.length);
    assert.equal(await start(a), journey ? "conflict" : "ok");
    checkWord(a);
    for (const tab of [a, b]) {
      await deliver(tab, tab === a ? toA : toB);
      tab.toggleBookmark(tab === a ? "maison" : "chien");
      tab.flush();
      await drain();
      checkSaved();
    }
    await deliver(a, toA);
    checkWord(a);
    checkWord(b);
    b.store.useDataset(ds + "-closed");
    assert.ok(await b.store.waitHydrated(ds + "-closed"));
    assert.ok(await reopen(ds));
    checkWord(a);
    checkSaved();
  });
}

// Two independent stores sharing the same durable data. Delivery is explicit:
// a compact write and its later index announcement are separate storage events.
async function customTabs(ds: string, shared: boolean, journey: boolean) {
  const id = "u-machin01", word = newOwnWord();
  const { ls, key, mem } = setup(ds, {
    ...emptyProgress(ds), edits: { chat: { zh: "猫", tip: "旧提示" } },
    ...(shared ? { custom: { [id]: word } } : {}),
  });
  type Tab = typeof import("./store");
  type Notice = { key: string; oldValue: string | null; newValue: string };
  const a: Tab = await import("./store");
  const b: Tab = await import(new URL("./store.ts?custom-peer", import.meta.url).href);
  const turn = () => new Promise<void>(resolve => setImmediate(resolve));
  const start = (tab: Tab) => tab.commitJourney(tab.journeyGuard(), "start", () => tab.store.progress(p => ({
    ...p, session: {
      id: "learn", started: Date.now(), index: 0, graded: {}, newIds: ["lit"], reviewIds: [],
      steps: [{ id: "lit", kind: "intro" }],
    },
  })));
  for (const tab of [a, b]) {
    tab.store.useDataset(ds);
    assert.ok(await tab.store.waitHydrated(ds));
    await turn();
    if (journey && tab === a) assert.equal(await start(a), "ok");
    assert.deepEqual(tab.store.get().progress.custom?.[id], shared ? word : undefined);
  }
  const toA: Notice[] = [], toB: Notice[] = [];
  let target = toB;
  const write = ls.setItem;
  ls.setItem = (key, newValue) => {
    const oldValue = ls.getItem(key);
    write(key, newValue);
    if (oldValue !== newValue) target.push({ key, oldValue, newValue });
  };
  const run = async (tab: Tab, action: () => unknown) => {
    target = tab === a ? toB : toA;
    await action();
    await turn(); // the memory backend finishes its writes in microtasks
  };
  const save = (tab: Tab, bookmark: string) => {
    tab.toggleBookmark(bookmark);
    tab.flush();
  };
  const deliver = async () => {
    let count = 0;
    while (toA.length || toB.length) {
      assert.ok(++count < 100, "storage events must converge");
      const tab = toA.length ? a : b;
      const event = (tab === a ? toA : toB).shift()!;
      await run(tab, () => tab.handleStorageEvent(event));
    }
  };
  const index = () => readCardHeavyIndex(JSON.parse(ls.getItem(key)!))!;
  const record = () => mem.cards.get(`${ds}:c:${id}`);
  const reopenBoth = async () => {
    for (const tab of [a, b]) {
      tab.store.useDataset(ds + "-closed");
      assert.ok(await tab.store.waitHydrated(ds + "-closed"));
    }
    for (const tab of [a, b]) {
      tab.store.useDataset(ds);
      assert.equal(await tab.store.waitHydrated(ds), true);
      assert.equal(tab.store.get().cardHeavyStatus, "ready");
      assert.equal(tab.store.get().saveError, false);
    }
  };
  return { a, b, id, word, key, mem, index, record, start, run, save, toA, toB, deliver, reopenBoth };
}

test("the first light announcement alone makes an already stored note available to clear", async () => {
  const { a, b, id, word, toB, run, index, record, deliver, reopenBoth } = await customTabs("first-light", false, false);
  await run(a, () => {
    a.store.progress(p => ({ ...p, custom: { [id]: word } }));
    a.flush();
  });
  assert.equal(toB.length, 2);
  const first = toB.shift()!;
  assert.equal(readCardHeavyIndex(JSON.parse(first.newValue))?.c?.[id], undefined);
  await run(b, () => b.handleStorageEvent(first));
  assert.deepEqual(b.store.get().progress.custom?.[id], word);
  const light = stripCardHeavy("c", word);
  await run(b, () => {
    b.store.progress(p => ({ ...p, custom: { [id]: light } }));
    b.flush();
  });
  await deliver();
  assert.equal(record(), undefined);
  assert.equal(index().c?.[id], undefined);
  for (const tab of [a, b]) assert.deepEqual(tab.store.get().progress.custom?.[id], light);
  await reopenBoth();
  for (const tab of [a, b]) assert.deepEqual(tab.store.get().progress.custom?.[id], light);
});

for (const flushMode of ["deferred", "on-drain", "every-event"]) {
  for (const order of ["start-before-clear", "remote-clear", "event-before-clear", "clear-before-index"]) {
    test(`a newly created word stays cleared across tabs (${order}, ${flushMode})`, async () => {
      const ds = `new-clear-${order}-${flushMode}`;
      const { a, b, id, word, mem, index, record, start, run, save, toA, toB, reopenBoth } = await customTabs(ds, false, false);
      const light = stripCardHeavy("c", word);
      const deliverOne = async (tab: typeof a, draining = false) => {
        const event = (tab === a ? toA : toB).shift();
        assert.ok(event);
        await run(tab, () => tab.handleStorageEvent(event));
        if (flushMode === "every-event" || (draining && flushMode === "on-drain")) await run(tab, () => tab.flush());
      };
      const settle = async () => {
        let count = 0;
        while (toA.length || toB.length) {
          assert.ok(++count < 100, "storage events must converge");
          await deliverOne(toA.length ? a : b, true);
        }
      };
      const create = (tab: typeof a) => run(tab, () => {
        tab.store.progress(p => ({ ...p, custom: { [id]: word } }));
        tab.flush();
      });
      const clear = (tab: typeof a, persist = true) => run(tab, () => {
        assert.deepEqual(tab.store.get().progress.custom?.[id], word);
        tab.store.progress(p => ({ ...p, custom: { [id]: light } }));
        if (persist) tab.flush();
      });
      const editTip = () => run(b, () => {
        b.store.progress(p => ({ ...p, edits: { chat: { zh: "猫", tip: "新提示" } } }));
        b.flush();
      });
      const begin = (tab: typeof a) => run(tab, async () => assert.equal(await start(tab), "ok"));
      if (order === "start-before-clear") {
        await begin(b);
        await create(a);
        await run(b, () => save(b, "chat"));
        // Refresh reads B's copy before rejecting A's outdated start.
        await run(a, async () => assert.equal(await start(a), "conflict"));
        await clear(a);
      } else if (order === "remote-clear") {
        await editTip();
        await create(b);
        await begin(a);
        assert.deepEqual(a.store.get().progress.custom?.[id], word);
        await clear(b);
        while (toA.length) await deliverOne(a);
        await run(a, () => a.flush());
      } else {
        await create(a);
        await editTip();
        if (order === "clear-before-index") {
          assert.equal(toB.length, 2);
          // Hold B's read so its bookmark is published between the two
          // announcements even when the backend can answer immediately.
          const gate = gated(mem.backend, "readKeys", false);
          setCardHeavyBackendForTest(gate.backend);
          try {
            await deliverOne(b);
            await run(b, () => save(b, "chat"));
            assert.equal(index().c?.[id], undefined);
            await clear(a, false);
          } finally {
            gate.open();
          }
        }
        while (toA.length) await deliverOne(a);
        if (order === "event-before-clear") await clear(a);
        else await run(a, () => a.flush());
      }
      await settle();
      for (const tab of [a, b]) {
        await run(tab, async () => {
          save(tab, tab === a ? "lit" : "chien");
          await tab.exportBackupAsync();
        });
        await settle();
      }
      const check = () => {
        assert.equal(record(), undefined, "IndexedDB no longer holds note or examples");
        assert.equal(index().c?.[id], undefined, "no dangling version in localStorage");
        for (const tab of [a, b]) assert.deepEqual(tab.store.get().progress.custom?.[id], light);
      };
      check();
      await reopenBoth();
      check();
    });
  }
}

for (const journey of [false, true]) for (const immediate of [false, true]) {
  for (const order of ["clear-first", "bookmark-first", "refresh"]) {
    test(`a stale index cannot undo a custom clearing (${order}, immediate=${immediate}, journey=${journey})`, async () => {
      const ds = `clear-${order}-${immediate}-${journey}`;
      const { a, b, id, word, index, record, run, save, start, toB, reopenBoth } = await customTabs(ds, true, journey);
      const light = stripCardHeavy("c", word);
      const writer = order === "refresh" ? a : b;
      const clear = () => run(writer, () => {
        writer.store.progress(p => ({ ...p, custom: { [id]: light } }));
        writer.flush();
      });
      if (order === "clear-first") await clear();
      await run(a, () => save(a, "pomme"));
      if (order !== "clear-first") await clear();
      assert.equal(record(), undefined);
      if (order === "refresh") await run(b, () => b.refreshJourney());
      const stale = toB.shift()!;
      assert.ok(readCardHeavyIndex(JSON.parse(stale.newValue))?.c?.[id]);
      await run(b, async () => {
        b.handleStorageEvent(stale);
        if (!immediate) await b.exportBackupAsync();
        save(b, "poire");
        assert.equal(index().c?.[id], undefined, "no stale version even on synchronous flush");
      });
      await b.exportBackupAsync();
      assert.deepEqual(b.store.get().progress.custom?.[id], light);
      assert.equal(index().c?.[id], undefined);
      assert.equal(record(), undefined);
      await reopenBoth();
      for (const tab of [a, b]) assert.deepEqual(tab.store.get().progress.custom?.[id], light);
      assert.equal(await start(b), "ok");
    });
  }
}

for (const journey of [false, true]) for (const edit of ["word", "tip"]) for (const action of ["start", "save"]) {
  test(`a ${action} between custom announcements preserves both pages' content (${edit}, journey=${journey})`, async () => {
    const ds = `between-${journey}-${edit}-${action}`;
    const { a, b, id, word, key, mem, index, record, run, save, start, toB, deliver, reopenBoth } = await customTabs(ds, false, journey);
    await run(a, () => {
      a.store.progress(p => ({ ...p, custom: { [id]: word } }));
      a.flush();
    });
    assert.equal(toB.length, 2);
    const first = toB.shift()!;
    assert.equal(first.key, key);
    assert.equal(first.newValue, toB[0].oldValue);
    assert.equal(readCardHeavyIndex(JSON.parse(first.newValue))?.c?.[id], undefined);
    const version = record()!.hv;
    assert.equal(index().c?.[id], version);
    await run(b, () => {
      b.store.progress(p => edit === "word"
        ? { ...p, custom: { "u-lapin001": { w: "lapin", pos: "n.m.", zh: "兔子", created: 2, note: "乙的笔记" } } }
        : { ...p, edits: { chat: { zh: "猫", tip: "新提示" } } });
      b.flush();
    });
    assert.ok(index().rev > version);
    await run(b, () => b.handleStorageEvent(first));
    assert.equal(b.store.get().progress.custom?.[id]?.w, word.w);
    await run(b, async () => {
      if (action === "start") assert.equal(await start(b), "ok");
      else save(b, "pomme");
    });
    await run(a, async () => {
      assert.equal(await start(a), action === "start" ? "conflict" : "ok");
    });
    assert.deepEqual(a.store.get().progress.custom?.[id], word);
    await deliver();
    for (const tab of [a, b]) {
      await run(tab, () => save(tab, tab === a ? "lit" : "chien"));
      await deliver();
    }
    const check = () => {
      for (const tab of [a, b]) assert.deepEqual(tab.store.get().progress.custom?.[id], word);
      const stored = record();
      assert.deepEqual(stored?.fields, { note: word.note, ex: word.ex });
      assert.equal(index().c?.[id], stored.hv);
      if (edit === "word") assert.equal(mem.cards.get(ds + ":c:u-lapin001")?.fields.note, "乙的笔记");
      else assert.equal(mem.cards.get(ds + ":e:chat")?.fields.tip, "新提示");
    };
    check();
    await reopenBoth();
    check();
  });
}

for (const change of ["edit", "clear"]) {
  test(`an unseen word's version bump respects a peer ${change} after verification`, async () => {
    const ds = "announce-" + change, id = "u-abcd1234";
    const { mem, disk, publish, p } = await migrated(ds);
    const stale = disk();
    delete stale.custom[id];
    delete stale.cardHeavyIndex.c[id];
    const gate = gated(mem.backend, "commit", false);
    setCardHeavyBackendForTest(gate.backend);
    publish(stale);
    flush();
    await gate.entered;
    const fields = change === "edit" ? { note: "对方改过的笔记" } : {};
    try {
      const peer = await mem.backend.commit({
        datasetId: ds, minRev: 0, replacedAt: 0,
        changes: [{ kind: "c", id, set: fields,
          unset: change === "clear" ? ["ex", "col", "syn", "note"] : ["ex", "col", "syn"] }],
      });
      assert.ok(peer.ok);
    } finally {
      gate.open();
    }
    await exportBackupAsync();
    const expected = { ...stripCardHeavy("c", p.custom![id]), ...fields };
    assert.deepEqual(store.get().progress.custom?.[id], expected);
    const stored = mem.cards.get(ds + ":c:" + id);
    assert.deepEqual(stored?.fields, change === "edit" ? fields : undefined);
    assert.equal(readCardHeavyIndex(disk())?.c?.[id], stored?.hv);
    assert.ok(await reopen(ds));
    assert.deepEqual(store.get().progress.custom?.[id], expected);
  });
}

for (const change of ["edit", "clear", "delete"]) {
  test(`a second event during custom verification respects a later ${change}`, async () => {
    const ds = "verify-custom-" + change, id = "u-abcd1234";
    const { mem, disk, publish, p } = await migrated(ds);
    const incomplete = disk();
    delete incomplete.cardHeavyIndex.c[id];
    const gate = gated(mem.backend, "readKeys");
    setCardHeavyBackendForTest(gate.backend);
    publish(incomplete);
    await gate.entered; // the answer still contains the original note and examples
    try {
      assert.deepEqual(store.get().progress.custom?.[id], p.custom![id]);
      if (change === "edit") {
        store.progress(cur => ({ ...cur, custom: { ...cur.custom, [id]: { ...cur.custom![id], note: "本页新笔记" } } }));
      } else {
        const peer = await mem.backend.commit({ datasetId: ds, minRev: 0, replacedAt: 0,
          changes: [{ kind: "c", id, set: {}, unset: ["ex", "note", "col", "syn"] }] });
        assert.ok(peer.ok);
        incomplete.cardHeavyIndex.rev = peer.rev;
        if (change === "delete") {
          delete incomplete.custom[id];
          incomplete.tombstones = { ["custom:" + id]: Date.now() };
        }
      }
      publish(incomplete);
      toggleBookmark("lit");
      flush();
      assert.equal(readCardHeavyIndex(disk())?.c?.[id], undefined);
    } finally {
      gate.open();
    }
    await exportBackupAsync();
    flush();
    const expected = change === "edit" ? { ...p.custom![id], note: "本页新笔记" }
      : change === "clear" ? stripCardHeavy("c", p.custom![id]) : undefined;
    assert.deepEqual(store.get().progress.custom?.[id], expected);
    const stored = mem.cards.get(ds + ":c:" + id);
    assert.deepEqual(stored?.fields, extractCardHeavy("c", expected) ?? undefined);
    assert.equal(readCardHeavyIndex(disk())?.c?.[id], stored?.hv);
    assert.ok(await reopen(ds));
    assert.deepEqual(store.get().progress.custom?.[id], expected);
  });
}
