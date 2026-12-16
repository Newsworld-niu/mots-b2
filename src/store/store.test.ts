import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  compactProgressForLocalStorage,
  emptyProgress,
  exportBackup,
  flush,
  handleStorageEvent,
  importBackup,
  importBackupAsync,
  needsBackupReminder,
  resetProgress,
  sanitizeProgress,
  sanitizeSession,
  sanitizeSettings,
  shallowEqual,
  store,
  toggleBookmark,
} from "./store";
import { addToDeck, createCustomWord, createDeck, deleteDeck, removeFromDeck, setHidden } from "./decks";
import { addPointToGrammarDeck, appendToGrammarOverlay, createCustomGrammarPoint } from "./grammar-custom";
import { gradePoint } from "./grammar";
import { saveText } from "./texts";
import { setDictNote, toggleDictFav } from "../lib/lexdb/store";
import { DRAFT_PREFIX, getHeavy, putHeavy, resetVaultConnection } from "./vault";

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => {
      map.clear();
    },
  };
}

function makeFakeMultiDbIndexedDb() {
  const dbs = new Map<string, Map<string, Map<string, unknown>>>();
  let failVaultWrites = false;
  let failVaultOpens = 0;

  const getStoreMap = (dbName: string, storeName: string) => {
    let dbMap = dbs.get(dbName);
    if (!dbMap) {
      dbMap = new Map();
      dbs.set(dbName, dbMap);
    }
    let sMap = dbMap.get(storeName);
    if (!sMap) {
      sMap = new Map();
      dbMap.set(storeName, sMap);
    }
    return sMap;
  };

  const makeReq = <T,>(run: () => T) => {
    const req: any = { result: undefined, error: null, onsuccess: null, onerror: null };
    queueMicrotask(() => {
      try {
        req.result = run();
        req.onsuccess?.();
      } catch (err) {
        req.error = err;
        req.onerror?.();
      }
    });
    return req;
  };

  const factory: any = {
    open(dbName: string) {
      const req: any = { result: undefined, error: null, onsuccess: null, onerror: null, onupgradeneeded: null };
      queueMicrotask(() => {
        if (dbName === "fb2-vault" && failVaultOpens > 0) {
          failVaultOpens--;
          req.error = new Error("open failed");
          req.onerror?.();
          return;
        }
        let dbMap = dbs.get(dbName);
        if (!dbMap) {
          dbMap = new Map();
          dbs.set(dbName, dbMap);
        }
        const db: any = {
          objectStoreNames: { contains: (n: string) => dbMap!.has(n) },
          createObjectStore: (n: string) => getStoreMap(dbName, n),
          close: () => {},
          onclose: null,
          onversionchange: null,
          transaction(storeNames: string | string[]) {
            const names = Array.isArray(storeNames) ? storeNames : [storeNames];
            const tx: any = { oncomplete: null, onerror: null, onabort: null };
            let pending = 0;
            let failed = false;
            const finishOne = (err?: boolean) => {
              if (err) failed = true;
              pending--;
              if (pending === 0) {
                if (failed || (dbName === "fb2-vault" && failVaultWrites)) tx.onerror?.();
                else tx.oncomplete?.();
              }
            };
            const wrap = <T,>(fn: () => T) => {
              pending++;
              const r = makeReq(fn);
              const origOk = r.onsuccess;
              const origErr = r.onerror;
              queueMicrotask(() => {
                void origOk;
                void origErr;
              });
              const r2: any = { result: undefined, error: null, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                try {
                  if (dbName === "fb2-vault" && failVaultWrites) throw new Error("vault write failed");
                  r2.result = fn();
                  r2.onsuccess?.();
                  finishOne(false);
                } catch (e) {
                  r2.error = e;
                  r2.onerror?.();
                  finishOne(true);
                }
              });
              return r2;
            };
            tx.objectStore = (name: string) => {
              if (!names.includes(name)) throw new Error(`store ${name} not in tx`);
              const map = getStoreMap(dbName, name);
              return {
                get: (k: string) => wrap(() => map.get(k)),
                getAll: () => wrap(() => [...map.values()]),
                getAllKeys: () => wrap(() => [...map.keys()]),
                put: (val: unknown, key?: string) =>
                  wrap(() => {
                    const k = key ?? (val as { id: string }).id;
                    map.set(k, structuredClone(val));
                    return k;
                  }),
                delete: (k: string) => wrap(() => map.delete(k)),
                clear: () => wrap(() => map.clear()),
              };
            };
            return tx;
          },
        };
        req.result = db;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    factory,
    getStoreMap,
    setFailVaultWrites: (v: boolean) => {
      failVaultWrites = v;
    },
    setFailVaultOpens: (n: number) => {
      failVaultOpens = n;
    },
  };
}

const origLocalStorage = (globalThis as Record<string, unknown>).localStorage;
const origWindow = (globalThis as Record<string, unknown>).window;
const origIndexedDb = (globalThis as Record<string, unknown>).indexedDB;

afterEach(() => {
  resetVaultConnection();
  (globalThis as Record<string, unknown>).localStorage = origLocalStorage;
  (globalThis as Record<string, unknown>).window = origWindow;
  (globalThis as Record<string, unknown>).indexedDB = origIndexedDb;
});

const card = { due: 1, s: 2, d: 5, el: 0, sd: 1, ls: 0, reps: 1, lapses: 0, st: 2, seen: 1 };

test("keeps valid progress and drops malformed records", () => {
  const p = sanitizeProgress(
    {
      version: 2,
      cards: { ok: card, bad: { ...card, d: 99 }, worse: "x" },
      bookmarks: ["ok", 3],
      days: { "2026-10-25": { n: 1, r: 2, c: 1, t: 30 }, nope: { n: 1, r: 1, c: 1, t: 1 } },
      typing: [{ at: 1, mode: "word", items: 10, wpm: 40, accuracy: 98 }, { at: 1, mode: "hack", items: 1, wpm: 1, accuracy: 1 }],
    },
    "word-atlas-open",
  );
  assert.deepEqual(Object.keys(p.cards), ["ok"]);
  assert.deepEqual(p.bookmarks, ["ok"]);
  assert.deepEqual(Object.keys(p.days), ["2026-10-25"]);
  assert.equal(p.typing.length, 1);
});

test("rejects other versions and unknown settings", () => {
  assert.deepEqual(sanitizeProgress({ version: 1, cards: { ok: card } }, "x").cards, {});
  const s = sanitizeSettings({ accent: "fr", dailyNew: 1e9, theme: "dark", retention: 0.5 });
  assert.equal(s.accent, "uk");
  assert.equal(s.dailyNew, 10);
  assert.equal(s.theme, "dark");
  assert.equal(s.retention, 0.9);
  assert.equal(s.examDate, null);
  assert.equal(s.targetScore, 75);
});

test("SYS-2: examDate, targetScore and placement survive sanitization cleanly", () => {
  const s = sanitizeSettings({ examDate: "2027-03-15", targetScore: 82 });
  assert.equal(s.examDate, "2027-03-15");
  assert.equal(s.targetScore, 82);
  assert.equal(sanitizeSettings({ examDate: "2027-02-30", targetScore: 120 }).examDate, null);
  assert.equal(sanitizeSettings({ targetScore: 30 }).targetScore, 75);

  const p = sanitizeProgress(
    {
      version: 2,
      cards: {},
      placement: { at: 100, level: 2, score: 66, sections: { vocab: 75, grammar: 60, read: 65, listen: null }, weak: ["grammar", "read"] },
    },
    "word-atlas-open",
  );
  assert.equal(p.placement?.level, 2);
  assert.equal(p.placement?.sections.listen, null);
});

test("SYS-5: compactProgress strips heavy blobs, backup reminder checks 7-day threshold, and export/import keeps drafts & examBank", () => {
  const full = {
    ...emptyProgress("word-atlas-open"),
    cards: { chat: card as never },
    texts: [{ id: "t1", title: "Test", text: "Bonjour le monde.", created: 100, src: "paste" as const }],
    essays: [{ id: "e1", task: "courrier-voitures", text: "Madame...", created: 100 }],
  };
  const compact = compactProgressForLocalStorage(full);
  assert.equal(compact.texts, undefined);
  assert.equal(compact.essays, undefined);
  assert.ok(compact.cards.chat);

  const now = Date.UTC(2026, 10, 21);
  assert.equal(needsBackupReminder(emptyProgress("x"), null, now).remind, false);
  const oldProgress = { ...full, days: { "2026-11-10": { n: 1, r: 2, c: 2, t: 30 } } };
  assert.equal(needsBackupReminder(oldProgress, null, now).remind, true);
  assert.equal(needsBackupReminder(oldProgress, now - 8 * 86400000, now).remind, true);
  assert.equal(needsBackupReminder(oldProgress, now - 3 * 86400000, now).remind, false);

  assert.equal(sanitizeSettings({ lastBackupAt: 123456 }).lastBackupAt, 123456);

  // Verify exportBackup includes essayDrafts and examBank payload cleanly
  (globalThis as any).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  const payload = JSON.parse(
    exportBackup({
      essayDrafts: { "fb2.essay.draft.t1": "Mon brouillon" },
      examBank: { papers: [], attempts: { p1: [{ at: 1, picked: { "0-0": 1 }, score: 1, total: 1 }] } },
    }),
  );
  assert.deepEqual(payload.essayDrafts, { "fb2.essay.draft.t1": "Mon brouillon" });
  assert.ok(payload.examBank?.attempts?.p1);
  const res = importBackup(JSON.stringify(payload));
  assert.equal(res.ok, true);
});

test("SYS-5: cross-tab storage event keeps in-memory heavy texts/essays and never deletes IDB vault", async () => {
  const storage = makeMemoryStorage();
  const idb = makeFakeMultiDbIndexedDb();
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).indexedDB = idb.factory;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };

  const ds = "tab-sync-ds";
  store.useDataset(ds);
  resetProgress();
  await new Promise((r) => setTimeout(r, 20));

  const t1 = { id: "t-sync1", title: "Article", text: "Texte long en français.", created: 100, src: "paste" as const };
  const e1 = { id: "e-sync1", task: "courrier-voitures", text: "Madame, Monsieur...", created: 100 };
  store.progress((p) => ({ ...p, texts: [t1], essays: [e1] }));
  flush();
  await new Promise((r) => setTimeout(r, 20));

  // Verify heavy data is in IDB
  const before = await getHeavy(ds);
  assert.equal(before?.texts?.length, 1);
  assert.equal(before?.essays?.length, 1);

  // Another tab (which took this tab's reset, so it carries the same replace generation) writes a compact progress
  // payload (without texts/essays) to localStorage
  const otherTab = compactProgressForLocalStorage({
    ...emptyProgress(ds),
    replacedAt: store.get().progress.replacedAt,
    cards: { bonjour: card as never },
    texts: [t1],
    essays: [e1],
  });
  assert.equal(otherTab.texts, undefined);
  assert.equal(otherTab.essays, undefined);

  handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(otherTab) });
  await new Promise((r) => setTimeout(r, 20));

  // Tab A must adopt bonjour AND preserve texts/essays in memory and IDB
  const cur = store.get().progress;
  assert.ok(cur.cards.bonjour);
  assert.deepEqual(cur.texts?.map((x) => x.id), ["t-sync1"]);
  assert.deepEqual(cur.essays?.map((x) => x.id), ["e-sync1"]);

  // Subsequent edit + flush must NOT wipe IDB vault
  store.progress((p) => ({ ...p, cards: { ...p.cards, merci: card as never } }));
  flush();
  await new Promise((r) => setTimeout(r, 20));
  const after = await getHeavy(ds);
  assert.deepEqual(after?.texts?.map((x) => x.id), ["t-sync1"]);
  assert.deepEqual(after?.essays?.map((x) => x.id), ["e-sync1"]);
});

test("SYS-5: IDB write failure surfaces saveError and clears when a later write succeeds", async () => {
  const storage = makeMemoryStorage();
  const idb = makeFakeMultiDbIndexedDb();
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).indexedDB = idb.factory;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };

  const ds = "save-err-ds";
  store.useDataset(ds);
  resetProgress();
  await new Promise((r) => setTimeout(r, 20));

  idb.setFailVaultWrites(true);
  store.progress((p) => ({
    ...p,
    essays: [{ id: "e-err", task: "courrier-voitures", text: "Mon essai...", created: 100 }],
  }));
  flush();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(store.get().saveError, true);

  // Recover on subsequent write
  idb.setFailVaultWrites(false);
  store.progress((p) => ({ ...p, cards: { salut: card as never } }));
  flush();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(store.get().saveError, false);
});

test("SYS-5: importBackupAsync clears stale examBank and essayDrafts when omitted and awaits IDB writes", async () => {
  const storage = makeMemoryStorage();
  const idb = makeFakeMultiDbIndexedDb();
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).indexedDB = idb.factory;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };

  const ds = "import-clean-ds";
  store.useDataset(ds);
  resetProgress();
  await new Promise((r) => setTimeout(r, 20));

  // Seed stale essay draft, stale examBank records, and stale heavy vault data
  storage.setItem(`${DRAFT_PREFIX}old-task`, "Brouillon obsolète");
  idb.getStoreMap("fb2-exam-bank", "papers").set("old-p", {
    id: "old-p",
    kind: "read",
    level: "B2",
    created: 1,
    src: "ai",
    exs: [{ form: "long", topic: "work", docs: [{ text: "Doc" }], questions: [{ q: "Q", options: ["A", "B", "C"], answer: 0 }] }],
  });
  idb.getStoreMap("fb2-exam-bank", "attempts").set("old-p", [{ at: 1, picked: { "0-0": 0 }, score: 1, total: 1 }]);
  await putHeavy(ds, { essays: [{ id: "stale-e", task: "courrier-voitures", text: "stale", created: 1 }] });

  // Import minimal backup WITHOUT examBank and WITHOUT essayDrafts (and with new heavy essay)
  const backup = {
    app: "word-atlas",
    version: 2,
    exported: new Date().toISOString(),
    progress: {
      ...emptyProgress(ds),
      cards: { maison: card },
      essays: [{ id: "new-e", task: "courrier-voitures", text: "Nouvel essai", created: 200 }],
    },
    settings: sanitizeSettings({ onboarded: true }),
  };

  const res = await importBackupAsync(JSON.stringify(backup));
  assert.equal(res.ok, true);

  // Immediately after await importBackupAsync (no extra sleep), stale drafts, examBank, and old heavy data must already be updated
  assert.equal(storage.getItem(`${DRAFT_PREFIX}old-task`), null);
  assert.equal(idb.getStoreMap("fb2-exam-bank", "papers").size, 0);
  assert.equal(idb.getStoreMap("fb2-exam-bank", "attempts").size, 0);
  const heavy = await getHeavy(ds);
  assert.deepEqual(heavy?.essays?.map((x) => x.id), ["new-e"]);
});

test("sanitizeSession validates steps, grades, pending, and index strictly", () => {
  assert.equal(sanitizeSession(null), null);
  assert.equal(sanitizeSession({ id: "s1", started: 100, steps: [{ id: "bonjour", kind: "bogus" }], index: 0, graded: {} }), null);
  assert.equal(sanitizeSession({ id: "s1", started: 100, steps: [{ id: "bonjour", kind: "meaning" }], index: -1, graded: {} }), null);
  assert.equal(sanitizeSession({ id: "s1", started: 100, steps: [{ id: "bonjour", kind: "meaning" }], index: 0.5, graded: {} }), null);

  const sanitized = sanitizeSession({
    id: "s-valid",
    started: 1234,
    steps: [
      { id: "bonjour", kind: "intro", sense: 0 },
      { id: "bad word", kind: "meaning" },
      { id: "merci", kind: "pairing", ids: ["only-one"] },
      { id: "salut", kind: "pairing", ids: ["salut", "merci", "bonjour"] },
      { id: "bonjour", kind: "collocation", options: ["bonjour", "salut"] },
    ],
    index: 99,
    graded: { bonjour: 3, merci: 99, "bad word": 2 },
    newIds: ["bonjour", "bad word"],
    reviewIds: ["merci"],
    pending: { correct: true, value: "bonjour", grade: 3, accentOnly: true, articleWrong: "nope" },
    finished: 5000,
  });
  assert.ok(sanitized);
  assert.equal(sanitized.steps.length, 3);
  assert.equal(sanitized.index, 3);
  assert.deepEqual(sanitized.graded, { bonjour: 3 });
  assert.deepEqual(sanitized.newIds, ["bonjour"]);
  assert.deepEqual(sanitized.pending, { correct: true, value: "bonjour", grade: 3, accentOnly: true });
  assert.equal(sanitized.finished, 5000);

  // Corrupt pending is stripped without crashing the whole session
  const withBadPending = sanitizeSession({
    id: "s-p",
    started: 10,
    steps: [{ id: "bonjour", kind: "listen" }],
    index: 0,
    graded: {},
    pending: { correct: "yes", value: 123 },
  });
  assert.ok(withBadPending);
  assert.equal(withBadPending.pending, undefined);
});

test("shallowEqual compares objects and arrays accurately", () => {
  const obj = { a: 1 };
  assert.equal(shallowEqual({ a: obj, b: 2 }, { a: obj, b: 2 }), true);
  assert.equal(shallowEqual({ a: obj, b: 2 }, { a: obj, b: 3 }), false);
  assert.equal(shallowEqual({ a: 1 }, { a: 1, b: undefined }), false);
  assert.equal(shallowEqual([1, "x"], [1, "x"]), true);
  assert.equal(shallowEqual([1, "x"], [1, "y"]), false);
});

test("settings-only updates flush settings without re-serializing full progress", () => {
  const base = makeMemoryStorage();
  let progressWrites = 0;
  let settingsWrites = 0;
  (globalThis as Record<string, unknown>).localStorage = {
    ...base,
    getItem: (k: string) => base.getItem(k),
    setItem: (k: string, v: string) => {
      if (k.startsWith("word-atlas:v2:")) progressWrites++;
      if (k === "word-atlas:settings") settingsWrites++;
      base.setItem(k, v);
    },
    removeItem: (k: string) => base.removeItem(k),
  };
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };

  store.useDataset("settings-only-ds");
  resetProgress();
  const pBefore = progressWrites;
  const sBefore = settingsWrites;

  store.settings({ dailyNew: 25 });
  flush();
  assert.equal(settingsWrites, sBefore + 1);
  assert.equal(progressWrites, pBefore);
});

/* ---------- two tabs writing the learner's own grammar / expression data ---------- */

import { applyAddPointToGrammarDeck, applyAppendToGrammarOverlay, applyCreateCustomGrammar, applyCreateGrammarDeck } from "./grammar-custom";
import { mergeTabCustomData } from "./store";

test("two tabs: handleStorageEvent merges sets, custom points and overlay additions instead of overwriting them", async () => {
  const storage = makeMemoryStorage();
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).indexedDB = undefined;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };
  const ds = "tab-custom-ds";
  store.useDataset(ds);
  resetProgress();
  const t = Date.now();
  // the shared starting point both tabs saw: one set
  const shared = applyCreateGrammarDeck(emptyProgress(ds), "第一课", { now: t, id: "gd-shared001" }).p;
  store.progress(() => shared);
  flush();

  // tab A (this one) adds a note, a custom point in the set, and a card for it — not yet saved
  store.progress((p) => {
    let q = applyAppendToGrammarOverlay(p, "subjonctif", { notes: ["A 的笔记"] }, t + 10).p;
    q = applyCreateCustomGrammar(q, { title: "A 的自建点" }, { now: t + 11, id: "ug-taba00001", deckId: "gd-shared001" }).p;
    return { ...q, gram: { ...(q.gram ?? {}), "ug-taba00001": card as never } };
  });
  // tab B saved its own additions from the shared state meanwhile
  let other = applyAppendToGrammarOverlay(shared, "subjonctif", { notes: ["B 的笔记"] }, t + 12).p;
  other = applyAddPointToGrammarDeck(other, "gd-shared001", "present", t + 13).p;
  other = { ...other, cards: { bonjour: card as never } };
  handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(other) });

  const cur = store.get().progress;
  assert.ok(cur.cards.bonjour, "tab B's other progress is taken");
  assert.deepEqual(
    cur.grammarOverlays?.subjonctif.notes?.map((n) => n.text),
    ["A 的笔记", "B 的笔记"],
  );
  assert.ok(cur.customGrammar?.["ug-taba00001"], "tab A's unsaved custom point survives");
  assert.ok(cur.gram?.["ug-taba00001"], "and its card");
  assert.deepEqual(cur.grammarDecks?.[0].points.sort(), ["present", "ug-taba00001"]);

  // the merged copy is written back, and replaying it changes nothing (no ping-pong)
  await new Promise((r) => setTimeout(r, 1300));
  const saved = JSON.parse(storage.getItem(`word-atlas:v2:${ds}`) ?? "{}");
  assert.equal(saved.grammarOverlays?.subjonctif?.notes?.length, 2);
  const replay = sanitizeProgress(saved, ds);
  assert.equal(mergeTabCustomData(store.get().progress, replay), replay);
});

test("backup reminder counts the learner's own grammar and expression data even before any practice", () => {
  const now = Date.UTC(2026, 10, 30);
  const deckOnly = applyCreateGrammarDeck(emptyProgress("x"), "空语法集", { now: now - 10 * 86400000, id: "gd-empty0001" }).p;
  assert.equal(needsBackupReminder(deckOnly, null, now).remind, true);
  assert.equal(needsBackupReminder(deckOnly, null, now).daysSince, 10);
  const overlayOnly = applyAppendToGrammarOverlay(emptyProgress("x"), "present", { notes: ["笔记"] }, now - 2 * 86400000).p;
  assert.deepEqual(needsBackupReminder(overlayOnly, null, now), { remind: false, daysSince: 2 });
});

test("a delayed storage event cannot resurrect a superseded queue", () => {
  const storage = makeMemoryStorage();
  Object.assign(globalThis, { localStorage: storage, window: { setTimeout, clearTimeout } });
  const ds = "journey-write-order";
  store.useDataset(ds);
  const create = (id: string) => ({ id, started: 1, steps: [{ id, kind: "intro" as const }], index: 0, graded: {}, newIds: [id], reviewIds: [] });
  store.progress(p => ({ ...p, session: create("old") }));
  flush();
  const old = JSON.stringify(store.get().progress);
  store.progress(p => ({ ...p, session: create("current") }));
  flush();
  handleStorageEvent({ key: "word-atlas:v2:" + ds, newValue: old });
  assert.equal(store.get().progress.session?.id, "current");
});

import { commitJourney, journeyGuard, dayKey } from "./store";
import { asDefaults, dailyDefaults } from "./daily";
import { JOURNAL } from "./journey";
import { introduce, undoLastStep } from "./session";
import { mergeBackups } from "../sync/merge";

function openJourneyStore(ds: string) {
  const storage = makeMemoryStorage();
  Object.assign(globalThis, { localStorage: storage, window: { setTimeout, clearTimeout } });
  store.useDataset(ds);
  const plan = { ...dailyDefaults(store.get().settings), dailyNew: 20, dailyReviewCap: 3 };
  const session = { id: "learn", started: Date.now(), index: 0, steps: [{ id: "chat", kind: "intro" as const }], graded: {}, newIds: ["chat"], reviewIds: [] };
  const start = () => store.progress(p => ({ ...p, session, today: plan }));
  return { storage, start, plan, key: "word-atlas:v2:" + ds };
}

test("a plan accepts a preceding grade, expires old drafts and steps, and survives a stale mirror after close", async () => {
  const ds = "plan-order";
  const { storage, start, plan, key } = openJourneyStore(ds);
  const initial = journeyGuard();
  assert.equal(await commitJourney(initial, "replace", start), "ok");
  const stale = storage.getItem(key)!;
  const guard = journeyGuard();
  assert.equal(await commitJourney(guard, "step", () => introduce("chat", "mastered", 5)), "ok");
  assert.equal(await commitJourney(guard, "step", () => introduce("chat", "mastered", 6)), "conflict");
  const edited = { ...plan, dailyNew: 7 };
  assert.equal(await commitJourney(guard, "adjust", () => {
    store.progress(p => ({ ...p, session: null, today: edited }));
    store.settings(asDefaults(edited));
  }), "ok");
  const before = storage.getItem(key);
  assert.equal(await commitJourney(guard, "adjust", start), "conflict");
  assert.equal(await commitJourney(initial, "replace", start), "conflict");
  assert.equal(storage.getItem(key), before);
  storage.setItem(key, stale);
  store.useDataset(ds);
  const p = store.get().progress;
  assert.equal(p.session, null);
  assert.equal(p.today?.dailyNew, 7);
  assert.equal(p.cards.chat.reps, 1);
  assert.deepEqual(p.days[dayKey()], { n: 1, r: 1, c: 1, t: 5 });
  const backup = JSON.parse(exportBackup());
  assert.equal(backup.progress.today, undefined);
  assert.equal(backup.progress.journey, undefined);
  assert.equal(backup.progress.session, null);
  assert.equal(backup.progress.vocab[dayKey()].words.chat, "new");
  assert.equal(backup.settings.dailyNew, 7);
  assert.equal(backup.settings.dailyReviewCap, 3);
  assert.equal(backup.settings.dailySerial, undefined);
  resetProgress();
  store.useDataset(ds);
  assert.equal(store.get().progress.today, undefined);
  assert.equal(store.get().progress.cards.chat, undefined);
});

test("failed atomic publish does not expose or flush a score; mirror failures recover the committed pair", async () => {
  const ds = "plan-fail";
  const { storage, start, plan, key } = openJourneyStore(ds);
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  const write = storage.setItem;
  storage.setItem = (k, v) => {
    if (k === JOURNAL) throw new Error("journal denied");
    write(k, v);
  };
  const guard = journeyGuard();
  assert.equal(await commitJourney(guard, "step", () => introduce("chat", "mastered", 4)), "failed");
  assert.equal(store.get().progress.cards.chat, undefined);
  assert.equal(undoLastStep(), false);
  flush();
  assert.equal(JSON.parse(storage.getItem(key)!).cards.chat, undefined);
  storage.setItem = (k, v) => {
    if (k === key || k === "word-atlas:settings") throw new Error("mirror denied");
    write(k, v);
  };
  const stopped = { ...plan, mode: "stop" as const, dailyNew: 9 };
  assert.equal(await commitJourney(guard, "adjust", () => {
    store.settings(asDefaults(stopped));
    store.progress(p => ({ ...p, today: stopped, session: null }));
  }), "partial");
  storage.setItem = write;
  store.useDataset(ds);
  assert.equal(store.get().progress.today?.mode, "stop");
  assert.equal(store.get().progress.session, null);
  assert.equal(store.get().settings.dailyNew, 9);
});

test("sync of a late scored backup after undo does not restore the card, fact or attempt in either order", async () => {
  const { start } = openJourneyStore("plan-sync-undo");
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 2)), "ok");
  const stale = exportBackup();
  assert.equal(await commitJourney(journeyGuard(), "step", undoLastStep), "ok");
  const corrected = exportBackup();
  for (const [a, b] of [[stale, corrected], [corrected, stale]]) {
    const merged = mergeBackups(a, b);
    assert.ok(merged.ok);
    const p = JSON.parse(merged.json).progress;
    assert.equal(p.cards.chat, undefined);
    assert.equal(p.vocab[dayKey()].words.chat, undefined);
    assert.equal(p.days[dayKey()], undefined);
  }
});

test("a legacy score known only from today's list and graded is retained when the session ends", async () => {
  const { start } = openJourneyStore("legacy-list");
  start();
  store.progress(p => ({ ...p, session: { ...p.session!, graded: { chat: 3 }, newIds: [], reviewIds: ["chat"] } }));
  flush();
  assert.equal(JSON.parse(exportBackup()).progress.vocab[dayKey()].words.chat, "review");
  assert.equal(await commitJourney(journeyGuard(), "replace", () => store.progress(p => ({ ...p, session: null }))), "ok");
  assert.equal(store.get().progress.vocab?.[dayKey()].words.chat, "review");
});

test("merging a delayed backup after undo removes only the attempt, not intervening activity", async () => {
  const { start } = openJourneyStore("plan-undo-delta");
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "ok");
  const stale = JSON.parse(exportBackup());
  const day = dayKey();
  stale.progress.days[day] = { n: 1, r: 3, c: 2, t: 45 };
  stale.progress.mistakes = ["other"];
  assert.equal(await commitJourney(journeyGuard(), "step", undoLastStep), "ok");
  const corrected = exportBackup();
  for (const [a, b] of [[JSON.stringify(stale), corrected], [corrected, JSON.stringify(stale)]]) {
    const merged = mergeBackups(a, b);
    assert.ok(merged.ok);
    const p = JSON.parse(merged.json).progress;
    assert.deepEqual(p.days[day], { n: 0, r: 2, c: 1, t: 41 });
    assert.deepEqual(p.mistakes, ["other"]);
    assert.equal(p.cards.chat, undefined);
  }
});

import { canonicalHash } from "../sync/decide";

test("editing only the device's plan and replacing its queue do not change the backup hash", async () => {
  const { start } = openJourneyStore("journey-hash");
  flush();
  const before = await canonicalHash(exportBackup());
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  assert.equal(await canonicalHash(exportBackup()), before);
  assert.equal(await commitJourney(journeyGuard(), "adjust", () =>
    store.progress(p => ({ ...p, today: { ...p.today!, mode: "stop" }, session: null }))), "ok");
  assert.equal(await canonicalHash(exportBackup()), before);
});

test("ordinary sync preserves a device's plan, ignores foreign tasks and expires old callbacks, explicit import resets it", async () => {
  const { start, plan } = openJourneyStore("journey-sync");
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  const guard = journeyGuard();
  const payload = JSON.parse(exportBackup());
  payload.progress.today = { ...plan, dailyNew: 42 };
  payload.progress.journey = { revision: 999, generation: 999 };
  payload.progress.session = { ...store.get().progress.session, id: "foreign" };
  payload.settings.dailyNew = 17;
  payload.settings.reviewScope = { studyDecks: ["d-mine1"], studyPos: ["verb"], studyFamilies: null };
  const text = JSON.stringify(payload);
  assert.equal((await importBackupAsync(text, { keepLocalPlan: true })).ok, true);
  assert.deepEqual(store.get().progress.today, plan);
  assert.equal(store.get().progress.session?.id, "learn");
  assert.equal(store.get().settings.dailyNew, 17);
  assert.deepEqual(store.get().settings.reviewScope, payload.settings.reviewScope);
  assert.equal(await commitJourney(guard, "step", () => introduce("chat", "mastered", 5)), "conflict");
  assert.equal((await importBackupAsync(text)).ok, true);
  assert.equal(store.get().progress.today, undefined);
  assert.equal(store.get().progress.journey, undefined);
  assert.equal(store.get().progress.session, null);
});

test("a late unlocked projection with equal or greater revision cannot outrank the accepted grade", async () => {
  const ds = "derived-vs-accepted";
  const { storage, start, key } = openJourneyStore(ds);
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  const stale = JSON.parse(storage.getItem(key)!);
  const base = stale.journey.revision;
  stale.session = null;
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 5)), "ok");
  for (const revision of [base + 1, base + 3]) {
    stale.journey = { revision, base, generation: revision };
    storage.setItem(key, JSON.stringify(stale));
    store.useDataset(ds);
    const p = store.get().progress;
    assert.equal(p.cards.chat.reps, 1);
    assert.equal(p.session?.index, 1);
    assert.equal(p.journey?.revision, base + 1);
    assert.equal(p.vocab?.[dayKey()].words.chat, "new");
    assert.deepEqual(p.days[dayKey()], { n: 1, r: 1, c: 1, t: 5 });
  }
});

test("undoing a correct score keeps a subsequent independent mistake for the same card", async () => {
  const { start } = openJourneyStore("undo-other-mistake");
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "ok");
  store.progress(p => ({ ...p, mistakes: ["chat", "pain"] }));
  assert.equal(await commitJourney(journeyGuard(), "step", undoLastStep), "ok");
  assert.deepEqual(store.get().progress.mistakes, ["chat", "pain"]);
});

test("a legacy client that kept a revoked card's last but dropped the fact cannot revive its grade", async () => {
  const { start } = openJourneyStore("undo-legacy-client");
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "ok");
  const stale = JSON.parse(exportBackup());
  const day = dayKey();
  delete stale.progress.vocab;
  stale.progress.days[day] = { n: 1, r: 2, c: 2, t: 11 };
  assert.equal(await commitJourney(journeyGuard(), "step", undoLastStep), "ok");
  const corrected = exportBackup();
  for (const [a, b] of [[JSON.stringify(stale), corrected], [corrected, JSON.stringify(stale)]]) {
    const merged = mergeBackups(a, b);
    assert.ok(merged.ok);
    const p = JSON.parse(merged.json).progress;
    assert.equal(p.cards.chat, undefined);
    assert.equal(p.vocab[day].words.chat, undefined);
    assert.deepEqual(p.days[day], { n: 0, r: 1, c: 1, t: 7 });
  }
});

test("finishing a legacy journey keeps its inferred totals for the rest of the day", async () => {
  const ds = "legacy-summary";
  openJourneyStore(ds);
  const now = Date.now();
  store.progress(p => ({ ...p, session: {
    id: "old", started: now, finished: now, index: 2,
    steps: [{ kind: "meaning", id: "pain" }, { kind: "intro", id: "chat" }],
    newIds: ["chat"], reviewIds: ["pain"], graded: { pain: 1, chat: 4 },
  } }));
  flush();
  assert.equal(await commitJourney(journeyGuard(), "replace", () => store.progress(p => ({ ...p, session: null }))), "ok");
  store.useDataset(ds);
  const { progress, settings } = store.get();
  assert.equal(progress.session, null);
  assert.deepEqual(progress.today, { ...dailyDefaults(settings), dailyNew: 1, dailyReviewCap: 1 });
  assert.deepEqual(progress.vocab?.[dayKey()].words, { chat: "new", pain: "review" });
});

test("a compact cross-tab snapshot does not trigger a vault rewrite of the entire mirror", async () => {
  const ds = "vault-compact";
  const storage = makeMemoryStorage();
  const key = "word-atlas:v2:" + ds;
  Object.assign(globalThis, { localStorage: storage, indexedDB: makeFakeMultiDbIndexedDb().factory, window: { setTimeout, clearTimeout } });
  store.useDataset(ds);
  assert.ok(await store.waitHydrated(ds));
  assert.ok(await store.commitCardsWithJob(ds, null));
  flush();
  const stored = JSON.parse(storage.getItem(key)!);
  assert.ok(stored.cardHeavyIndex);
  const input = JSON.stringify({ ...stored, bookmarks: ["chat"] });
  storage.setItem(key, input);
  let writes = 0;
  const set = storage.setItem;
  storage.setItem = (k, value) => {
    if (k === key) writes++;
    set(k, value);
  };
  handleStorageEvent({ key, newValue: input });
  assert.ok(await store.waitHydrated(ds));
  assert.deepEqual(store.get().progress.bookmarks, ["chat"]);
  assert.equal(writes, 0);
});

test("an unscored introduction with no elapsed seconds changes only local journey state", async () => {
  const { start } = openJourneyStore("intro-hash");
  assert.equal(await commitJourney(journeyGuard(), "replace", start), "ok");
  const before = await canonicalHash(exportBackup());
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "unknown", 0)), "ok");
  assert.equal(store.get().progress.session?.index, 1);
  assert.equal(await canonicalHash(exportBackup()), before);
});

test("recovering a single daily preference retains inherited dimensions and an unset review default", async () => {
  const { storage } = openJourneyStore("settings-partial");
  store.settings({ dailyNew: 17, studyDecks: ["d-old123"], newScope: { studyPos: null }, reviewScope: undefined, dailyReviewCap: undefined });
  flush();
  const write = storage.setItem;
  storage.setItem = (key, text) => {
    if (key === "word-atlas:settings") throw new Error("storage denied");
    write(key, text);
  };
  assert.equal(await commitJourney(journeyGuard(), "defaults", () => store.settings({ dailyNew: 31 })), "partial");
  storage.setItem = write;
  handleStorageEvent({ key: "word-atlas:settings", newValue: storage.getItem("word-atlas:settings") });
  const { settings } = store.get();
  assert.equal(settings.dailyNew, 31);
  assert.deepEqual(settings.newScope, { studyPos: null });
  assert.equal(settings.reviewScope, undefined);
  assert.deepEqual(dailyDefaults(settings).reviewScope.studyDecks, ["d-old123"]);
  assert.equal(settings.dailyReviewCap, undefined);
});

test("changing defaults and changing them back invalidates a previously opened daily draft", async () => {
  const { start } = openJourneyStore("defaults-aba");
  const initial = journeyGuard();
  const prev = store.get().settings.dailyNew;
  for (const n of [prev + 1, prev]) {
    assert.equal(await commitJourney(journeyGuard(), "defaults", () => store.settings({ dailyNew: n })), "ok");
  }
  assert.equal(await commitJourney(initial, "adjust", start), "conflict");
  assert.equal(store.get().progress.session, null);
});

test("sync removing the sole selected deck prunes the local daily queue without widening its range", async () => {
  const { plan } = openJourneyStore("plan-sync-deck");
  const deck = { id: "d-study", name: "Les animaux", created: 1, words: ["chat"] };
  const today = { ...plan, newScope: { ...plan.newScope, studyDecks: [deck.id] } };
  store.progress(p => ({ ...p, decks: [deck] }));
  assert.equal(await commitJourney(journeyGuard(), "start", () => store.progress(p => ({
    ...p, today,
    session: {
      source: "daily", id: "learn", started: Date.now(), index: 0, steps: [{ id: "chat", kind: "intro" }],
      graded: {}, newIds: ["chat"], reviewIds: [],
    },
  }))), "ok");
  const payload = JSON.parse(exportBackup());
  payload.progress.decks = [];
  assert.equal((await importBackupAsync(JSON.stringify(payload), { keepLocalPlan: true })).ok, true);
  const p = store.get().progress;
  assert.deepEqual(p.today, today);
  assert.equal(p.session, null);
  assert.deepEqual(p.cards, {});
  assert.deepEqual(p.days, {});
});

async function newDeckDuringJourney(ds: string) {
  const { key, start, plan, storage } = openJourneyStore(ds);
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  const old = { mirror: storage.getItem(key)!, journal: storage.getItem(JOURNAL)! };
  const deck = { id: "d-newdeck", name: "Animaux", created: 1, words: ["chat"] };
  store.progress(p => ({ ...p, decks: [deck] }));
  const today = { ...plan, newScope: { ...plan.newScope, studyDecks: [deck.id] } };
  assert.equal(await commitJourney(journeyGuard(), "adjust", () => store.progress(p => ({
    ...p, today, session: { ...p.session!, source: "daily", id: "animals" },
  }))), "ok");
  const current = { mirror: storage.getItem(key)!, journal: storage.getItem(JOURNAL)! };
  return { storage, old, current, key, deck };
}

test("a delayed event predating the selected deck cannot prune the current journey", async () => {
  const { key, old, deck } = await newDeckDuringJourney("older-membership-event");
  handleStorageEvent({ key, newValue: old.mirror });
  assert.equal(store.get().progress.session?.id, "animals");
  assert.deepEqual(store.get().progress.decks?.find(d => d.id === deck.id)?.words, ["chat"]);
});

test("a delayed bookmark flush preserves a new deck underpinning the committed plan through close", async () => {
  const ds = "older-membership-flush";
  const { storage, old, current, key, deck } = await newDeckDuringJourney(ds);
  // A tab with the earlier state misses all storage notifications before pagehide.
  storage.setItem(key, old.mirror);
  storage.setItem(JOURNAL, old.journal);
  store.useDataset(ds);
  store.progress(p => ({ ...p, bookmarks: ["chien"] }));
  storage.setItem(key, current.mirror);
  storage.setItem(JOURNAL, current.journal);
  flush();
  store.useDataset(ds);
  const p = store.get().progress;
  assert.equal(p.session?.id, "animals");
  assert.deepEqual(p.decks?.find(d => d.id === deck.id)?.words, ["chat"]);
  assert.deepEqual(p.bookmarks, ["chien"]);
  assert.deepEqual(p.today?.newScope.studyDecks, [deck.id]);
});

async function partialDeckPlan(ds: string) {
  const { storage, key, start, plan } = openJourneyStore(ds);
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  const old = { mirror: storage.getItem(key)!, journal: storage.getItem(JOURNAL)! };
  const deck = { id: "d-dialogues", name: "Dialogues", created: 1, words: ["chat"] };
  store.progress(p => ({ ...p, decks: [deck], hidden: ["jour"], suspendedLeeches: ["nuit"] }));
  flush();
  const mirror = storage.getItem(key)!;
  assert.equal(JSON.parse(mirror).journey.revision, JSON.parse(old.mirror).journey.revision);
  const set = storage.setItem;
  storage.setItem = (k, v) => {
    if (k === key) throw new Error("mirror denied");
    set(k, v);
  };
  const today = { ...plan, newScope: { ...plan.newScope, studyDecks: [deck.id] } };
  assert.equal(await commitJourney(journeyGuard(), "adjust", () => store.progress(p => ({
    ...p, today, session: { ...p.session!, source: "daily", id: "dialogues" },
  }))), "partial");
  storage.setItem = set;
  assert.equal(storage.getItem(key), mirror);
  return { storage, key, old, mirror, journal: storage.getItem(JOURNAL)! };
}

function checkDeckPlan() {
  const p = store.get().progress;
  assert.equal(p.session?.id, "dialogues");
  assert.deepEqual(p.decks?.find(d => d.id === "d-dialogues")?.words, ["chat"]);
  assert.equal(p.journey?.revision, 2);
  assert.ok(p.hidden?.includes("jour"));
  assert.ok(p.suspendedLeeches?.includes("nuit"));
}

test("same-revision membership survives an older tab flushing after a partial plan commit", async () => {
  const ds = "partial-members-flush";
  const { storage, key, old, mirror, journal } = await partialDeckPlan(ds);
  storage.setItem(key, old.mirror);
  storage.setItem(JOURNAL, old.journal);
  store.useDataset(ds);
  store.progress(p => ({ ...p, bookmarks: ["chien"], hidden: ["lundi"], suspendedLeeches: ["mardi"] }));
  storage.setItem(key, mirror);
  storage.setItem(JOURNAL, journal);
  flush();
  store.useDataset(ds);
  checkDeckPlan();
  assert.deepEqual(store.get().progress.bookmarks, ["chien"]);
  assert.ok(store.get().progress.hidden?.includes("lundi"));
  assert.ok(store.get().progress.suspendedLeeches?.includes("mardi"));
});

test("a delayed same-revision membership event cannot prune the journal's partial commit", async () => {
  const { key, old } = await partialDeckPlan("partial-members-event");
  handleStorageEvent({ key, newValue: old.mirror });
  checkDeckPlan();
});

test("same-revision deck deletion and unbookmark win over an unrelated unsaved edit in either order", async () => {
  for (const remote of [true, false]) {
    const ds = "members-delete-" + remote;
    const { storage, key, start } = openJourneyStore(ds);
    assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
    const deck = { id: "d-dialogues", name: "Dialogues", created: 1, words: ["chat"] };
    store.progress(p => ({ ...p, decks: [deck], bookmarks: ["chat"], hidden: ["jour"], suspendedLeeches: ["nuit"] }));
    flush();
    const remove = { decks: [], bookmarks: [], hidden: [], suspendedLeeches: [] };
    const add = { bookmarks: ["chat", "chien"] };
    const disk = JSON.parse(storage.getItem(key)!);
    store.progress(p => ({ ...p, ...remote ? add : remove }));
    const other = JSON.stringify({ ...disk, ...remote ? remove : add });
    storage.setItem(key, other);
    if (!remote) handleStorageEvent({ key, newValue: other });
    flush();
    store.useDataset(ds);
    const p = store.get().progress;
    assert.deepEqual(p.bookmarks, ["chien"]);
    assert.ok(!p.decks?.some(d => d.id === deck.id));
    assert.ok(!p.hidden?.length);
    assert.ok(!p.suspendedLeeches?.length);
  }
});

import { review, Rating } from "./srs";
import type { Progress, WordDay } from "./types";

function yearOfScores(ds: string) {
  const p: Progress = { ...emptyProgress(ds), vocab: {} };
  for (let d = 365; d >= 0; d--) {
    const date = new Date();
    date.setDate(date.getDate() - d);
    const day = dayKey(date);
    const row: WordDay = { words: {}, unidentified: 0, changes: {} };
    p.vocab![day] = row;
    p.days[day] = { n: 10, r: 100, c: 100, t: 400 };
    for (let j = 0; j < 100; j++) {
      const id = "mot-" + ((365 - d) * 10 + j);
      const at = date.getTime() + j;
      const n = Number(j >= 90);
      row.words[id] = n ? "new" : "review";
      row.changes![id] = { at, attempt: at, contribution: { n, r: 1, c: 1, t: 4 } };
      p.cards[id] = review(p.cards[id], Rating.Good, at);
    }
  }
  return p;
}

test("a year's daily scores shrink on load, import and sync and leave quota to start, grade and adjust", async () => {
  const ds = "year-of-words";
  const { storage, key, start, plan } = openJourneyStore(ds);
  const history = yearOfScores(ds);
  storage.setItem(key, JSON.stringify(history));
  store.useDataset(ds);
  const check = (p: Progress) => {
    assert.ok(JSON.stringify(p.vocab).length < 50000);
    assert.ok(p.scoreHistory);
    assert.ok(JSON.stringify(p.scoreHistory).length <= 256 * 1024);
    const days = Object.keys(history.days);
    assert.ok(p.scoreHistory[days[days.length - 11]]);
    assert.equal(p.scoreHistory[days[0]], undefined);
    assert.equal(Object.keys(p.days).length, 366);
    assert.equal(Object.keys(p.vocab![dayKey()].words).length, 100);
  };
  check(store.get().progress);
  assert.ok(storage.getItem(key)!.length < 1000000);
  const full = JSON.stringify({ ...JSON.parse(exportBackup()), progress: history });
  const synced = mergeBackups(exportBackup(), full);
  assert.ok(synced.ok);
  check(JSON.parse(synced.json).progress);
  assert.ok((await importBackupAsync(full)).ok);
  check(store.get().progress);
  const set = storage.setItem;
  storage.setItem = (k, v) => {
    const other = k === JOURNAL ? key : JOURNAL;
    if (v.length + (storage.getItem(other)?.length ?? 0) > 5 * 1024 * 1024) throw new Error("quota");
    set(k, v);
  };
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "ok");
  assert.equal(await commitJourney(journeyGuard(), "adjust", () =>
    store.progress(p => ({ ...p, today: { ...plan, dailyNew: 30 }, session: null }))), "ok");
  assert.ok(storage.getItem(JOURNAL)!.length < 50000);
  assert.ok(storage.getItem(key)!.length < 1000000);
  store.useDataset(ds);
  assert.equal(store.get().progress.days[dayKey()].r, 101);
  assert.equal(store.get().progress.cards.chat.reps, 1);
  assert.equal(store.get().progress.today?.dailyNew, 30);
});

test("aged undo survives a stale backup and a legacy card in both merge orders without double subtraction", async t => {
  const ds = "aged-undo";
  const { start } = openJourneyStore(ds);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: now - 365 * 86400000 });
  const day = dayKey();
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "ok");
  const stale = JSON.parse(exportBackup());
  stale.progress.days[day] = { n: 1, r: 2, c: 2, t: 11 };
  assert.equal(await commitJourney(journeyGuard(), "step", undoLastStep), "ok");
  t.mock.timers.setTime(now);
  store.useDataset(ds);
  const corrected = exportBackup();
  for (const old of [JSON.stringify(stale), JSON.stringify({ ...stale, progress: { ...stale.progress, vocab: undefined } })]) {
    const merge = (a: string, b: string) => {
      const result = mergeBackups(a, b);
      assert.ok(result.ok);
      const p = JSON.parse(result.json).progress;
      assert.equal(p.cards.chat, undefined);
      assert.deepEqual(p.days[day], { n: 0, r: 1, c: 1, t: 7 });
      assert.ok(!p.vocab?.[day]?.words.chat);
      return result.json;
    };
    const once = merge(corrected, old);
    for (const again of [merge(old, corrected), merge(once, old), merge(old, once), merge(once, once)]) {
      assert.deepEqual(JSON.parse(again).progress, JSON.parse(once).progress);
    }
  }
});

test("only unmirrored heads survive dataset switches and their pending scores remain recoverable", async () => {
  const ds = "pending-dataset";
  const { storage, key, start } = openJourneyStore(ds);
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  const set = storage.setItem;
  storage.setItem = (k, v) => {
    if (k === key) throw new Error("mirror denied");
    set(k, v);
  };
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "partial");
  for (let i = 0; i < 12; i++) {
    store.useDataset("other-" + i);
    assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  }
  assert.ok(Object.keys(JSON.parse(storage.getItem(JOURNAL)!).heads).length <= 2);
  storage.setItem = set;
  store.useDataset(ds);
  assert.equal(store.get().progress.cards.chat.reps, 1);
  assert.equal(store.get().progress.days[dayKey()].r, 1);
});

test("an unmirrored grade remains recoverable after the fact window rolls over and another commit fails to mirror", async t => {
  const ds = "partial-rollover";
  const { storage, key, start, plan } = openJourneyStore(ds);
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now: now - 10 * 86400000 });
  const day = dayKey();
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  const set = storage.setItem;
  storage.setItem = (k, v) => {
    if (k === key) throw new Error("mirror denied");
    set(k, v);
  };
  assert.equal(await commitJourney(journeyGuard(), "step", () => introduce("chat", "mastered", 4)), "partial");
  t.mock.timers.setTime(now);
  store.useDataset(ds);
  assert.equal(await commitJourney(journeyGuard(), "adjust", () =>
    store.progress(p => ({ ...p, today: { ...plan, day: dayKey(), dailyNew: 8 }, session: null }))), "partial");
  storage.setItem = set;
  store.useDataset(ds);
  const p = store.get().progress;
  assert.equal(p.cards.chat.reps, 1);
  assert.equal(p.days[day].r, 1);
  assert.equal(p.today?.dailyNew, 8);
  assert.equal(p.vocab?.[day], undefined);
  assert.deepEqual(p.scoreHistory?.[day]?.chat, [p.cards.chat.last, 1, 1, 4]);
});

test("unbookmark immediately after a rebased flush is a real deletion even before storage events arrive", async () => {
  const ds = "partial-members-unbookmark";
  const { storage, key, old, mirror, journal } = await partialDeckPlan(ds);
  storage.setItem(key, old.mirror);
  storage.setItem(JOURNAL, old.journal);
  store.useDataset(ds);
  store.progress(p => ({ ...p, bookmarks: ["chien"] }));
  storage.setItem(key, mirror);
  storage.setItem(JOURNAL, journal);
  flush();
  assert.deepEqual(JSON.parse(storage.getItem(key)!).bookmarks, ["chien"]);
  store.progress(p => ({ ...p, bookmarks: [] }));
  flush();
  store.useDataset(ds);
  checkDeckPlan();
  assert.deepEqual(store.get().progress.bookmarks, []);
});

test("delayed native membership events before the first journey cannot bring back deleted members", () => {
  const { storage, key } = openJourneyStore("members-before-first");
  store.progress(p => ({ ...p, bookmarks: ["chien"], hidden: ["hier"] }));
  flush();
  const stale = storage.getItem(key);
  store.progress(p => ({ ...p, bookmarks: [], hidden: [] }));
  flush();
  handleStorageEvent({ key, oldValue: null, newValue: stale });
  assert.deepEqual(store.get().progress.bookmarks, []);
  assert.ok(!store.get().progress.hidden?.length);
});

for (const journey of [false, true]) {
  async function baseline(ds: string) {
    const data = openJourneyStore(ds);
    if (journey) assert.equal(await commitJourney(journeyGuard(), "start", data.start), "ok");
    else setHidden("jour", true);
    flush();
    return { ...data, m0: data.storage.getItem(data.key)! };
  }

  test(`unbookmark after a rebased deck write and a late event survives reopen (journey=${journey})`, async () => {
    const ds = "late-unbookmark-" + journey;
    const { key, storage, m0 } = await baseline(ds);
    toggleBookmark("chien");
    flush();
    const m1 = storage.getItem(key)!;
    storage.setItem(key, m0);
    store.useDataset(ds);
    const local = createDeck("Dialogues");
    storage.setItem(key, m1);
    flush();
    const m2 = storage.getItem(key)!;
    handleStorageEvent({ key, oldValue: m0, newValue: m1 });
    assert.deepEqual(store.get().progress.bookmarks, ["chien"]);
    toggleBookmark("chien");
    flush();
    handleStorageEvent({ key, oldValue: m1, newValue: m2 });
    assert.deepEqual(store.get().progress.bookmarks, []);
    store.useDataset(ds);
    assert.deepEqual(store.get().progress.bookmarks, []);
    assert.ok(store.get().progress.decks?.some(d => d.id === local));
  });

  test(`deleting members first observed through a delayed event preserves unsaved edits (journey=${journey})`, async () => {
    const ds = "late-deck-" + journey;
    const { key, storage, m0 } = await baseline(ds);
    const one = createDeck("one");
    flush();
    const m1 = storage.getItem(key)!;
    const two = createDeck("two");
    addToDeck(one, "chien");
    setHidden("lundi", true);
    store.progress(p => ({ ...p, suspendedLeeches: ["mardi"] }));
    flush();
    const m2 = storage.getItem(key)!;
    storage.setItem(key, m0);
    store.useDataset(ds);
    toggleBookmark("local");
    storage.setItem(key, m2);
    handleStorageEvent({ key, oldValue: m0, newValue: m1 });
    assert.ok(store.get().progress.decks?.some(d => d.id === two));
    assert.deepEqual(store.get().progress.decks?.find(d => d.id === one)?.words, ["chien"]);
    assert.ok(store.get().progress.hidden?.includes("lundi"));
    assert.deepEqual(store.get().progress.suspendedLeeches, ["mardi"]);
    // A second delivery before this page flushes must not acknowledge its bookmark.
    handleStorageEvent({ key, oldValue: m0, newValue: m1 });
    assert.deepEqual(store.get().progress.bookmarks, ["local"]);
    deleteDeck(two);
    removeFromDeck(one, "chien");
    setHidden("lundi", false);
    store.progress(p => ({ ...p, suspendedLeeches: [] }));
    flush();
    handleStorageEvent({ key, oldValue: m1, newValue: m2 });
    const verify = (p: Progress) => {
      assert.ok(!p.decks?.some(d => d.id === two));
      assert.deepEqual(p.decks?.find(d => d.id === one)?.words, []);
      assert.ok(!p.hidden?.includes("lundi"));
      assert.ok(!p.suspendedLeeches?.length);
      assert.deepEqual(p.bookmarks, ["local"]);
    };
    verify(store.get().progress);
    store.useDataset(ds);
    verify(store.get().progress);
  });
}

/* A late storage event is the only place left for what the other page wrote once this page has saved over it. */

const otherPageEdits: Record<string, { edit: () => void; kept: (p: Progress) => void }> = {
  "own word": {
    edit: () => void createCustomWord({ w: "truc", pos: "n.m.", zh: "东西" }),
    kept: p => assert.deepEqual(Object.values(p.custom ?? {}).map(w => w.w), ["truc"]),
  },
  "dictionary favourite": { edit: () => void toggleDictFav("chien"), kept: p => assert.ok(p.dictFavs?.includes("chien")) },
  "dictionary note": { edit: () => setDictNote("chien", "另一页的笔记"), kept: p => assert.equal(p.dictNotes?.chien, "另一页的笔记") },
  "saved text": {
    edit: () => void saveText({ src: "paste", text: "Bonjour le monde." }),
    kept: p => assert.deepEqual(p.texts?.map(t => t.text), ["Bonjour le monde."]),
  },
  "grammar round": {
    edit: () => void gradePoint("subjonctif", [{ ok: true }]),
    kept: p => {
      assert.equal(p.gram?.subjonctif?.reps, 1);
      assert.equal(p.gramDays?.[dayKey()]?.r, 1);
    },
  },
  "grammar additions": {
    edit: () => {
      assert.ok(appendToGrammarOverlay("subjonctif", { notes: ["另一页的补充"] }).ok);
      assert.ok(addPointToGrammarDeck("gd-shared001", "present").ok);
    },
    kept: p => {
      assert.ok(p.grammarOverlays?.subjonctif?.notes?.some(n => n.text === "另一页的补充"));
      assert.ok(p.grammarDecks?.find(d => d.id === "gd-shared001")?.points.includes("present"));
    },
  },
};

const twoSteps = (index: number) => ({
  id: "learn", started: 1, index, graded: {}, newIds: ["chat", "lit"], reviewIds: [],
  steps: [{ id: "chat", kind: "intro" as const }, { id: "lit", kind: "intro" as const }],
});

for (const journey of ["none", "same", "newer"] as const) {
  for (const [name, { edit, kept }] of Object.entries(otherPageEdits)) {
    test(`a late native event keeps the closed page's ${name} and this page's own edits (journey=${journey})`, async () => {
      const ds = `late-${journey}-${name.replace(/ /g, "-")}`;
      const { storage, key } = openJourneyStore(ds);
      const commit = (index: number) => commitJourney(journeyGuard(), index ? "step" : "start", () =>
        store.progress(p => ({ ...p, session: twoSteps(index) })));
      store.progress(p => ({ ...p, grammarDecks: [{ id: "gd-shared001", name: "第一课", created: 1, updatedAt: 1, order: 0, points: [] }] }));
      if (journey !== "none") assert.equal(await commit(0), "ok");
      flush();
      const m0 = storage.getItem(key)!;
      edit();
      flush();
      const m1 = storage.getItem(key)!;
      kept(sanitizeProgress(JSON.parse(m1), ds));
      // this page still holds M0 and saves over M1 before it hears of it; the other page is closed by then
      storage.setItem(key, m0);
      store.useDataset(ds);
      storage.setItem(key, m1);
      toggleBookmark("chat");
      setHidden("jour", true);
      assert.ok(appendToGrammarOverlay("subjonctif", { notes: ["本页的补充"] }).ok);
      const point = createCustomGrammarPoint({ title: "本页的语法点" }, { deckId: "gd-shared001" });
      assert.ok(point.ok);
      flush();
      if (journey === "newer") {
        setDictNote("loup", "本页的笔记");
        flush();
        assert.equal(await commit(1), "ok");
        assert.ok(JSON.parse(storage.getItem(key)!).journey.revision > JSON.parse(m1).journey.revision);
      }
      handleStorageEvent({ key, oldValue: m0, newValue: m1 });
      const verify = (p: Progress) => {
        kept(p);
        assert.ok(p.bookmarks.includes("chat"));
        assert.ok(p.hidden?.includes("jour"));
        assert.ok(p.grammarOverlays?.subjonctif?.notes?.some(n => n.text === "本页的补充"));
        assert.ok(p.grammarDecks?.find(d => d.id === "gd-shared001")?.points.includes(point.value));
        assert.equal(p.session?.index, { none: undefined, same: 0, newer: 1 }[journey]);
        if (journey === "newer") assert.equal(p.dictNotes?.loup, "本页的笔记");
      };
      verify(store.get().progress);
      // the next save of this page, then both pages closed
      setHidden("lundi", true);
      flush();
      store.useDataset(ds);
      verify(store.get().progress);
      assert.ok(store.get().progress.hidden?.includes("lundi"));
    });
  }
}

test("late events in a row behind a newer journey keep each other's changes, deletions and this page's unsaved edits", async () => {
  const ds = "late-chain";
  const { storage, key } = openJourneyStore(ds);
  const commit = (index: number) => commitJourney(journeyGuard(), index ? "step" : "start", () =>
    store.progress(p => ({ ...p, session: twoSteps(index) })));
  for (const id of ["eau", "feu"]) toggleDictFav(id);
  assert.equal(await commit(0), "ok");
  const writes = [storage.getItem(key)!];
  for (const edit of [() => setDictNote("chien", "另一页"), () => toggleDictFav("eau"), () => toggleBookmark("pomme")]) {
    edit();
    flush();
    writes.push(storage.getItem(key)!);
  }
  storage.setItem(key, writes[0]);
  store.useDataset(ds);
  storage.setItem(key, writes[3]);
  toggleDictFav("terre");
  flush();
  assert.equal(await commit(1), "ok");
  setDictNote("loup", "还没保存");
  for (let i = 1; i < writes.length; i++) handleStorageEvent({ key, oldValue: writes[i - 1], newValue: writes[i] });
  const verify = (p: Progress) => {
    assert.deepEqual(p.dictNotes, { chien: "另一页", loup: "还没保存" });
    assert.deepEqual(p.dictFavs?.slice().sort(), ["feu", "terre"]);
    assert.ok(p.bookmarks.includes("pomme"));
    assert.equal(p.session?.index, 1);
  };
  verify(store.get().progress);
  flush();
  store.useDataset(ds);
  verify(store.get().progress);
});

test("a late write from before a replacement of the progress is not replayed over the replacement", async () => {
  const ds = "late-replaced";
  const { storage, key, start } = openJourneyStore(ds);
  setDictNote("chien", "替换前");
  flush();
  const m0 = storage.getItem(key)!;
  const replaced = JSON.stringify({ ...emptyProgress(ds), replacedAt: Date.now(), dictNotes: { loup: "替换后" }, dictNotesAt: { loup: 1 } });
  storage.setItem(key, replaced);
  store.useDataset(ds);
  assert.equal(await commitJourney(journeyGuard(), "start", start), "ok");
  const m2 = storage.getItem(key)!;
  // the page that still has the progress from before gets the replacement once the disk holds a newer journey on it
  storage.setItem(key, m0);
  const journals = storage.getItem(JOURNAL)!;
  storage.removeItem(JOURNAL);
  store.useDataset(ds);
  storage.setItem(key, m2);
  storage.setItem(JOURNAL, journals);
  handleStorageEvent({ key, oldValue: m0, newValue: replaced });
  assert.deepEqual(store.get().progress.dictNotes, { loup: "替换后" });
  assert.equal(store.get().progress.session?.id, "learn");
});
