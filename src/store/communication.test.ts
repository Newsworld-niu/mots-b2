import assert from "node:assert/strict";
import { test } from "node:test";
import type { Atlas, WordRef } from "../atlas/types";
import { COMM_DECK_ID, MAX_COMM_CARD_LINKS, MAX_COMM_OVERLAY_PHRASES, MAX_COMM_TOPIC_TIPS, MAX_CUSTOM_COMM_SCENARIOS, countCustomComm, parseCommCardLink, sanitizeCommCardLinks } from "../lib/communication-schema";
import { summarizeBackup } from "../sync/decide";
import { mergeBackups } from "../sync/merge";
import {
  addCommPhraseToCardDeck,
  applyAddCommPhrase,
  applyClearCommOverlay,
  applyCommLink,
  applyCreateCommScenario,
  applyCreateCommTopic,
  applyDeleteCommScenario,
  applyDeleteCommTopic,
  applyEnsureCommDeck,
  applyMoveCommPhrase,
  applyRemoveCommPhrase,
  applySetCommNote,
  applyUpdateCommPhrase,
  applyUpdateCommTopic,
  bindCommPhraseCard,
  commitCommSteps,
  getCommPhraseCardState,
} from "./communication";
import { canonicalJson, cleanupCustomOrphans, maxTombstones, mergeCommCardLinks, mergeCustomFields, withCustomFields } from "./custom-merge";
import { deleteCustomWord, deleteDeck, removeFromDeck, renameDeck } from "./decks";
import {
  emptyProgress,
  exportBackup,
  flush,
  handleStorageEvent,
  hasAnyProgress,
  importBackup,
  mergeTabCustomData,
  needsBackupReminder,
  resetProgress,
  sanitizeProgress,
  store,
  type Progress,
} from "./store";

(globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };

const T0 = 1_750_000_000_000;
const DS = "francais-b2-lexicon";

/** The sync merge of two copies (as sync/merge.ts and the storage event do it). */
function merge(a: Progress, b: Progress): Progress {
  const tombstones = maxTombstones(a.tombstones, b.tombstones);
  const base: Progress = { ...a, ...(tombstones ? { tombstones } : {}) };
  return cleanupCustomOrphans(withCustomFields(base, mergeCustomFields(a, b, tombstones)));
}
const commOf = (p: Progress) =>
  canonicalJson({ s: p.customCommScenarios, t: p.customCommTopics, o: p.commOverlays, l: p.commCardLinks });

function ok<T>(r: { p: Progress; result: { ok: true; value: T } | { ok: false; error: string } }): { p: Progress; value: T } {
  assert.ok(r.result.ok, r.result.ok ? "" : r.result.error);
  return { p: r.p, value: (r.result as { value: T }).value };
}

/** A shared starting point: custom scenario S with topics T and T2. */
function base() {
  let p = emptyProgress(DS);
  p = ok(applyCreateCommScenario(p, { label: "运动与健身", fr: "Sport" }, { now: T0, id: "cs-sport0001" })).p;
  p = ok(applyCreateCommTopic(p, { scenarioId: "cs-sport0001", title: "健身房办卡", level: "A2", phrases: [{ fr: "Je voudrais un abonnement.", zh: "我想办张卡。", register: "courant" }] }, { now: T0 + 1, id: "ct-gym000001" })).p;
  p = ok(applyCreateCommTopic(p, { scenarioId: "cs-sport0001", title: "约私教课", phrases: [] }, { now: T0 + 2, id: "ct-coach0001" })).p;
  return p;
}

/* ---------- create / edit / delete, limits ---------- */

test("scenarios, topics and phrases: create, edit, move and delete with one tombstone each", () => {
  let p = base();
  assert.equal(Object.keys(p.customCommTopics ?? {}).length, 2);
  assert.equal(p.customCommTopics!["ct-gym000001"].phrases.length, 1);

  // a phrase on a built-in topic is an overlay; the same content twice is refused
  const added = ok(applyAddCommPhrase(p, "commander-repas", { fr: "Vous avez des plats sans gluten ?", zh: "有无麸质的菜吗？", register: "courant" }, { now: T0 + 10, id: "cp-sansglut1" }));
  p = added.p;
  assert.equal(p.commOverlays?.["commander-repas"]?.phrases?.[0].id, "cp-sansglut1");
  assert.equal(applyAddCommPhrase(p, "commander-repas", { fr: "Vous avez des plats sans gluten ?", zh: "有无麸质的菜吗？", register: "courant" }).result.ok, false);
  // same French with another meaning may live beside it
  assert.equal(applyAddCommPhrase(p, "commander-repas", { fr: "Vous avez des plats sans gluten ?", zh: "有不含麸质的菜吗（问服务员）？", register: "courant" }).result.ok, true);
  assert.equal(applyAddCommPhrase(p, "nope-topic", { fr: "x", zh: "y" }).result.ok, false);
  assert.equal(applyAddCommPhrase(p, "commander-repas", { fr: "Bonjour", zh: "" }).result.ok, false, "a meaning is required");

  p = ok(applyUpdateCommPhrase(p, "commander-repas", "cp-sansglut1", { fr: "Vous avez des plats sans gluten ?", zh: "有无麸质的菜吗？", register: "formel", note: "过敏时问" }, T0 + 11)).p;
  assert.equal(p.commOverlays?.["commander-repas"]?.phrases?.[0].register, "formel");

  // moving a custom topic to a built-in scenario only moves its scenario time
  const before = p.customCommTopics!["ct-gym000001"];
  p = ok(applyUpdateCommTopic(p, "ct-gym000001", { scenarioId: "restaurant" }, T0 + 12)).p;
  const moved = p.customCommTopics!["ct-gym000001"];
  assert.equal(moved.scenarioId, "restaurant");
  assert.ok(moved.scenarioUpdatedAt > before.scenarioUpdatedAt);
  assert.equal(moved.metaUpdatedAt, before.metaUpdatedAt);
  p = ok(applyUpdateCommTopic(p, "ct-gym000001", { title: "健身房办卡与咨询" }, T0 + 13)).p;
  assert.ok(p.customCommTopics!["ct-gym000001"].metaUpdatedAt > before.metaUpdatedAt);
  assert.equal(applyUpdateCommTopic(p, "ct-gym000001", { scenarioId: "cs-missing01" }).result.ok, false);

  // move a phrase between topics: its card link follows it
  p = { ...p, commCardLinks: { "cp-sansglut1": "u-card0001" }, custom: { "u-card0001": { w: "x", pos: "loc.", zh: "x", created: T0 } } };
  const mv = ok(applyMoveCommPhrase(p, "commander-repas", "cp-sansglut1", "ct-coach0001", { fr: "Vous avez des plats sans gluten ?", zh: "有无麸质的菜吗？" }, T0 + 14));
  p = mv.p;
  assert.equal(p.customCommTopics!["ct-coach0001"].phrases[0].id, mv.value);
  assert.equal(p.commCardLinks?.[mv.value], "u-card0001");
  assert.equal(p.commCardLinks?.["cp-sansglut1"], undefined);
  assert.ok(p.tombstones?.["commPhrase:commander-repas:cp-sansglut1"]);

  // removing one phrase: one phrase tombstone
  const gymPhrase = p.customCommTopics!["ct-gym000001"].phrases[0].id;
  p = applyRemoveCommPhrase(p, "ct-gym000001", gymPhrase, T0 + 15);
  assert.equal(p.customCommTopics!["ct-gym000001"].phrases.length, 0);
  assert.ok(p.tombstones?.[`commPhrase:ct-gym000001:${gymPhrase}`]);

  // deleting the scenario: one tombstone, its remaining topic goes, the moved one stays
  const tombsBefore = Object.keys(p.tombstones ?? {}).length;
  p = applyDeleteCommScenario(p, "cs-sport0001", T0 + 16);
  assert.equal(Object.keys(p.tombstones ?? {}).length, tombsBefore + 1);
  assert.ok(p.tombstones?.["commScenario:cs-sport0001"]);
  assert.deepEqual(Object.keys(p.customCommTopics ?? {}), ["ct-gym000001"]);
  assert.equal(p.commCardLinks, undefined, "the link of a phrase in a deleted topic goes");

  // deleting a topic / clearing an overlay: one tombstone each
  p = applyDeleteCommTopic(p, "ct-gym000001", T0 + 17);
  assert.equal(p.customCommTopics, undefined);
  assert.ok(p.tombstones?.["commTopic:ct-gym000001"]);
  p = ok(applySetCommNote(p, "addition-avis", "常用的买单句型", T0 + 18)).p;
  p = applyClearCommOverlay(p, "addition-avis", T0 + 19);
  assert.equal(p.commOverlays?.["addition-avis"], undefined);
  assert.ok(p.tombstones?.["commOverlay:addition-avis"]);
  // a re-add after the clear is later than the tombstone and survives a merge with the tombstone
  const readded: Progress = ok(applyAddCommPhrase(p, "addition-avis", { fr: "On partage ?", zh: "平摊吗？" }, { now: T0 + 19 })).p;
  assert.ok(readded.commOverlays!["addition-avis"].phrases![0].updatedAt > readded.tombstones!["commOverlay:addition-avis"]);
  assert.equal(merge(readded, readded).commOverlays?.["addition-avis"]?.phrases?.length, 1);
});

test("limits and lengths are enforced; a failed step of a combined save changes nothing", () => {
  let p = emptyProgress(DS);
  for (let i = 0; i < MAX_CUSTOM_COMM_SCENARIOS; i++) p = ok(applyCreateCommScenario(p, { label: `情景${i}` }, { now: T0 + i })).p;
  assert.equal(applyCreateCommScenario(p, { label: "多一个" }).result.ok, false);

  let q = emptyProgress(DS);
  for (let i = 0; i < MAX_COMM_OVERLAY_PHRASES; i++) q = ok(applyAddCommPhrase(q, "saluer-aborder", { fr: `Phrase ${i}`, zh: `句子${i}` }, { now: T0 + i })).p;
  const over = applyAddCommPhrase(q, "saluer-aborder", { fr: "Encore une", zh: "再一条" });
  assert.equal(over.result.ok, false);

  const long = ok(applyCreateCommTopic(emptyProgress(DS), { scenarioId: "restaurant", title: "长".repeat(200), tips: Array.from({ length: 12 }, (_, i) => `tip ${i}`), phrases: [{ fr: "x".repeat(400), zh: "很长" }] }, { now: T0, id: "ct-long00001" })).p;
  const t = long.customCommTopics!["ct-long00001"];
  assert.equal(t.title.length, 80);
  assert.equal(t.tips.length, MAX_COMM_TOPIC_TIPS);
  assert.equal(t.phrases[0].fr.length, 160);
  assert.equal(applyCreateCommTopic(emptyProgress(DS), { scenarioId: "cs-nothere01", title: "x" }).result.ok, false);

  // a new scenario + topic + phrase in one store update; a failure leaves the store untouched
  (globalThis as { window?: unknown }).window ??= { setTimeout: () => 0, clearTimeout: () => undefined };
  store.useDataset("comm-steps-ds");
  resetProgress();
  const before = store.get().progress;
  const failed = commitCommSteps((p0) => {
    const s = ok(applyCreateCommScenario(p0, { label: "新情景" }));
    const tp = ok(applyCreateCommTopic(s.p, { scenarioId: s.value, title: "新主题" }));
    return applyAddCommPhrase(tp.p, tp.value, { fr: "", zh: "" });
  });
  assert.equal(failed.ok, false);
  assert.equal(store.get().progress, before);
  const done = commitCommSteps((p0) => {
    const s = ok(applyCreateCommScenario(p0, { label: "新情景" }));
    const tp = ok(applyCreateCommTopic(s.p, { scenarioId: s.value, title: "新主题" }));
    return applyAddCommPhrase(tp.p, tp.value, { fr: "Salut !", zh: "嗨！" });
  });
  assert.equal(done.ok, true);
  assert.equal(countCustomComm(store.get().progress), 2);
  resetProgress();
});

test("notes: set, clear and keep the time of the clear; progress checks count note-only overlays", () => {
  let p = ok(applySetCommNote(emptyProgress(DS), "saluer-aborder", "进门先说 Bonjour", T0)).p;
  assert.equal(p.commOverlays?.["saluer-aborder"]?.note, "进门先说 Bonjour");
  assert.equal(hasAnyProgress(p), true);
  assert.equal(needsBackupReminder(p, null, T0 + 8 * 86400000).remind, true);
  p = ok(applySetCommNote(p, "saluer-aborder", "", T0 + 5)).p;
  assert.equal(p.commOverlays?.["saluer-aborder"]?.note, undefined);
  assert.ok((p.commOverlays?.["saluer-aborder"]?.noteUpdatedAt ?? 0) > T0, "the clear keeps its time");
  assert.equal(hasAnyProgress(p), false, "an overlay that only remembers a clear is not progress");
  // the custom topic note too
  let q = base();
  q = ok(applySetCommNote(q, "ct-gym000001", "周三晚上去", T0 + 10)).p;
  assert.equal(q.customCommTopics!["ct-gym000001"].note, "周三晚上去");
});

/* ---------- merging two or three copies ---------- */

test("two devices editing the same custom topic: a title here and a phrase there both survive", () => {
  const s = base();
  const a = ok(applyUpdateCommTopic(s, "ct-gym000001", { title: "健身房办卡（新）" }, T0 + 100)).p;
  const b = ok(applyAddCommPhrase(s, "ct-gym000001", { fr: "C'est combien par mois ?", zh: "一个月多少钱？" }, { now: T0 + 101, id: "cp-parmois01" })).p;
  const ab = merge(a, b);
  const ba = merge(b, a);
  assert.equal(commOf(ab), commOf(ba), "commutative");
  const t = ab.customCommTopics!["ct-gym000001"];
  assert.equal(t.title, "健身房办卡（新）");
  assert.deepEqual(t.phrases.map((x) => x.fr), ["Je voudrais un abonnement.", "C'est combien par mois ?"]);

  // both add different phrases to a built-in topic
  const a2 = ok(applyAddCommPhrase(s, "marche-caisse", { fr: "Je peux avoir un sac ?", zh: "能给个袋子吗？" }, { now: T0 + 102, id: "cp-sac000001" })).p;
  const b2 = ok(applyAddCommPhrase(s, "marche-caisse", { fr: "Gardez la monnaie.", zh: "不用找了。" }, { now: T0 + 103, id: "cp-monnaie01" })).p;
  assert.deepEqual(merge(a2, b2).commOverlays!["marche-caisse"].phrases!.map((x) => x.id), ["cp-sac000001", "cp-monnaie01"]);

  // three copies in any order settle on the same result
  const c = ok(applySetCommNote(s, "ct-gym000001", "C 的备注", T0 + 104)).p;
  const r1 = merge(merge(a, b), c);
  const r2 = merge(a, merge(b, c));
  const r3 = merge(merge(c, a), b);
  assert.equal(commOf(r1), commOf(r2));
  assert.equal(commOf(r1), commOf(r3));
  assert.equal(commOf(merge(r1, r1)), commOf(r1), "idempotent");
});

test("a cleared note stays cleared against an older note, also when a third, older device merges later", () => {
  const s = ok(applySetCommNote(base(), "saluer-aborder", "旧备注", T0 + 50)).p;
  const cleared = ok(applySetCommNote(s, "saluer-aborder", "", T0 + 60)).p;
  const old = s; // a device that never saw the clear
  const m = merge(cleared, old);
  assert.equal(m.commOverlays?.["saluer-aborder"]?.note, undefined);
  assert.equal(merge(old, m).commOverlays?.["saluer-aborder"]?.note, undefined);
  // a later note wins over the clear
  const newer = ok(applySetCommNote(old, "saluer-aborder", "新备注", T0 + 70)).p;
  assert.equal(merge(cleared, newer).commOverlays?.["saluer-aborder"]?.note, "新备注");
});

test("A deletes scenario S while B moves topic T to another scenario: T lives on there, T2 goes with S", () => {
  const s = base();
  const a = applyDeleteCommScenario(s, "cs-sport0001", T0 + 200);
  const b = ok(applyUpdateCommTopic(s, "ct-gym000001", { scenarioId: "restaurant" }, T0 + 150)).p; // moved offline, even before the deletion
  for (const m of [merge(a, b), merge(b, a)]) {
    assert.equal(m.customCommScenarios, undefined);
    assert.deepEqual(Object.keys(m.customCommTopics ?? {}), ["ct-gym000001"]);
    assert.equal(m.customCommTopics!["ct-gym000001"].scenarioId, "restaurant");
  }
  assert.equal(commOf(merge(a, b)), commOf(merge(b, a)));
  // a third, old device (still S with T and T2) comes online later: nothing comes back
  const third = merge(merge(a, b), s);
  assert.deepEqual(Object.keys(third.customCommTopics ?? {}), ["ct-gym000001"]);
  assert.equal(third.customCommScenarios, undefined);
  assert.equal(commOf(third), commOf(merge(s, merge(b, a))));
  // B did not move T: both T and T2 go with S
  const b2 = ok(applyUpdateCommTopic(s, "ct-gym000001", { title: "改了标题" }, T0 + 150)).p;
  assert.equal(merge(a, b2).customCommTopics, undefined);
  // the deletion and the move in the same millisecond: the move still keeps T
  const a3 = applyDeleteCommScenario(s, "cs-sport0001", T0 + 300);
  const b3 = ok(applyUpdateCommTopic(s, "ct-gym000001", { scenarioId: "sante" }, T0 + 300)).p;
  assert.equal(merge(a3, b3).customCommTopics?.["ct-gym000001"]?.scenarioId, "sante");
});

test("deletion wins on equal times; an edit after a deletion brings the item back", () => {
  const s = ok(applyAddCommPhrase(emptyProgress(DS), "proposer-sortie", { fr: "On se fait un ciné ?", zh: "去看电影吗？" }, { now: T0, id: "cp-cine00001" })).p;
  const phrase = s.commOverlays!["proposer-sortie"].phrases![0];
  const sameMs: Progress = { ...s, tombstones: { "commPhrase:proposer-sortie:cp-cine00001": phrase.updatedAt } };
  assert.equal(merge(sameMs, s).commOverlays, undefined, "same millisecond: deleted");
  const later = ok(applyUpdateCommPhrase(s, "proposer-sortie", "cp-cine00001", { fr: "On se fait un ciné ce soir ?", zh: "今晚去看电影吗？" }, phrase.updatedAt + 5)).p;
  assert.equal(merge(sameMs, later).commOverlays?.["proposer-sortie"]?.phrases?.[0].fr, "On se fait un ciné ce soir ?");
  // a deleted topic stays deleted against an older copy
  const del = applyDeleteCommTopic(base(), "ct-coach0001", T0 + 50);
  assert.equal(merge(base(), del).customCommTopics?.["ct-coach0001"], undefined);
});

test("the cloud merge (mergeBackups) carries the communication data and counts it in the summary", () => {
  const a = ok(applyAddCommPhrase(base(), "commander-repas", { fr: "Sans oignons, s'il vous plaît.", zh: "不要洋葱。" }, { now: T0 + 10, id: "cp-oignon001" })).p;
  const b = ok(applySetCommNote(emptyProgress(DS), "arrivee-depart", "早餐 7 点", T0 + 11)).p;
  const wrap = (p: Progress) => JSON.stringify({ app: "word-atlas", version: 2, exported: "2026-11-30T00:00:00.000Z", progress: p });
  const res = mergeBackups(wrap(a), wrap(b));
  assert.ok(res.ok);
  if (!res.ok) return;
  const merged = JSON.parse(res.json).progress as Progress;
  assert.ok(merged.customCommScenarios?.["cs-sport0001"]);
  assert.equal(merged.commOverlays?.["commander-repas"]?.phrases?.[0].id, "cp-oignon001");
  assert.equal(merged.commOverlays?.["arrivee-depart"]?.note, "早餐 7 点");
  // 1 scenario + 2 topics + 2 overlays with content
  assert.equal(res.summary.customComm, 5);
  assert.equal(summarizeBackup(wrap(emptyProgress(DS))).customComm, undefined);
});

/* ---------- loading, importing, two tabs ---------- */

test("loading an old or broken copy: no comm fields is fine, invalid ids and orphans are dropped", () => {
  const legacy = sanitizeProgress({ version: 2, datasetId: DS, cards: {}, bookmarks: [], days: {}, typing: [], session: null, mistakes: [] }, DS);
  assert.equal(legacy.customCommTopics, undefined);
  const raw = {
    ...emptyProgress(DS),
    customCommScenarios: { "cs-bad": { id: "cs-bad", label: "x" }, "cs-ok000001": { id: "cs-other001", label: "错 key" } },
    customCommTopics: {
      "ct-orphan001": { id: "ct-orphan001", scenarioId: "cs-gone00001", title: "孤儿主题", created: T0, updatedAt: T0 },
      "ct-okay00001": { id: "ct-okay00001", scenarioId: "restaurant", title: "好主题", created: T0, updatedAt: T0, phrases: [{ id: "cp-good00001", fr: "Bonjour", zh: "你好", created: T0, updatedAt: T0 }, { id: "bad", fr: "x" }] },
    },
    commOverlays: { "not-a-topic": { note: "x", updatedAt: T0 }, "saluer-aborder": { note: "只有备注", noteUpdatedAt: T0, updatedAt: T0 } },
    commCardLinks: { "cp-good00001": "bonjour", "cp-missing01": "bonjour", "saluer-aborder-1": "u-gone00001", "commander-repas-2": "plat" },
  };
  const p = sanitizeProgress(raw, DS);
  assert.equal(p.customCommScenarios, undefined);
  assert.deepEqual(Object.keys(p.customCommTopics ?? {}), ["ct-okay00001"]);
  assert.deepEqual(p.customCommTopics!["ct-okay00001"].phrases.map((x) => x.id), ["cp-good00001"]);
  assert.deepEqual(Object.keys(p.commOverlays ?? {}), ["saluer-aborder"]);
  assert.deepEqual(p.commCardLinks, { "commander-repas-2": "plat", "cp-good00001": "bonjour" });
});

test("JSON backup: export and import keep scenarios, topics, phrases and note-only overlays; deletions stay deleted", () => {
  store.useDataset(DS);
  resetProgress();
  let p = base();
  p = ok(applySetCommNote(p, "saluer-aborder", "只有备注", T0 + 5)).p;
  p = applyDeleteCommTopic(p, "ct-coach0001", Date.now()); // tombstones older than 90 days are dropped on load
  store.progress(() => p);
  const json = exportBackup();
  resetProgress();
  assert.equal(store.get().progress.customCommTopics, undefined);
  const res = importBackup(json);
  assert.ok(res.ok);
  const back = store.get().progress;
  assert.ok(back.customCommScenarios?.["cs-sport0001"]);
  assert.deepEqual(Object.keys(back.customCommTopics ?? {}), ["ct-gym000001"]);
  assert.equal(back.commOverlays?.["saluer-aborder"]?.note, "只有备注");
  assert.ok(back.tombstones?.["commTopic:ct-coach0001"]);
  // an older backup without any communication data still imports
  const legacy = JSON.stringify({ app: "word-atlas", version: 2, progress: { ...emptyProgress(DS) } });
  assert.ok(importBackup(legacy).ok);
  assert.equal(store.get().progress.customCommScenarios, undefined);
  resetProgress();
  flush();
});

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    clear: () => map.clear(),
  };
}

test("two tabs: each adds a topic / phrase, the storage event keeps both and replaying settles", async () => {
  const storage = makeMemoryStorage();
  const prevLs = (globalThis as Record<string, unknown>).localStorage;
  const prevWin = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };
  try {
    const ds = "comm-tab-ds";
    store.useDataset(ds);
    resetProgress();
    const shared = { ...emptyProgress(ds) };
    store.progress(() => shared);
    flush();
    // tab A (this one): a new topic, not yet saved
    store.progress((p) => ok(applyCreateCommTopic(p, { scenarioId: "travail", title: "A 的主题" }, { now: T0 + 1, id: "ct-taba00001" })).p);
    // tab B saved a phrase on a built-in topic meanwhile
    const other = ok(applyAddCommPhrase(shared, "reunion-organisation", { fr: "On fait un point demain ?", zh: "明天碰一下？" }, { now: T0 + 2, id: "cp-tabb00001" })).p;
    handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(other) });
    const cur = store.get().progress;
    assert.ok(cur.customCommTopics?.["ct-taba00001"], "tab A's unsaved topic survives");
    assert.equal(cur.commOverlays?.["reunion-organisation"]?.phrases?.[0].id, "cp-tabb00001", "tab B's phrase is taken");
    await new Promise((r) => setTimeout(r, 1300));
    const saved = sanitizeProgress(JSON.parse(storage.getItem(`word-atlas:v2:${ds}`) ?? "{}"), ds);
    assert.ok(saved.customCommTopics?.["ct-taba00001"] && saved.commOverlays?.["reunion-organisation"]);
    assert.equal(mergeTabCustomData(store.get().progress, saved), saved, "no ping-pong");
    resetProgress();
    flush();
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevLs;
    (globalThis as Record<string, unknown>).window = prevWin;
  }
});

/* ---------- 加入卡组 ---------- */

const ref = (id: string, word: string, zh: string, order: number): WordRef => ({ id, word, zh, ipa: "", cefr: 1, topic: 0, media: 0, order });
const atlas = (() => {
  const words = [ref("je-vous-en-prie", "Je vous en prie.", "不客气", 0), ref("avocat", "avocat", "律师", 1), ref("avocat-2", "avocat", "牛油果", 2)];
  return { id: "t", name: "t", kind: "open", count: words.length, examples: 0, illustrated: 0, topics: [], cefr: [], words, custom: [], byId: new Map(words.map((w) => [w.id, w])), entry: async () => { throw new Error("no"); }, peek: () => undefined, img: () => null, audio: () => null } as unknown as Atlas;
})();
const ctx = { scenarioLabel: "餐厅点餐", topicTitle: "询问菜品" };

test("加入卡组: the fixed deck d-commexpr, renamed or deleted, the card link, long and ambiguous phrases", () => {
  store.useDataset("comm-deck-ds");
  resetProgress();
  const phrase = { id: "commander-repas-7", fr: "Une carafe d'eau, s'il vous plaît.", zh: "请来一壶自来水。", register: "courant" as const };
  assert.equal(getCommPhraseCardState(atlas, store.get().progress, phrase).inDeck, false);
  const r1 = addCommPhraseToCardDeck(atlas, phrase, ctx);
  assert.equal(r1.action, "added");
  let p = store.get().progress;
  const deck = p.decks?.find((d) => d.id === COMM_DECK_ID);
  assert.ok(deck, "the deck is made with its fixed id");
  assert.equal(deck!.name, "交际表达");
  const wordId = (r1 as { wordId: string }).wordId;
  assert.deepEqual(deck!.words, [wordId]);
  assert.equal(p.custom?.[wordId]?.pos, "loc.");
  assert.equal(p.commCardLinks?.[phrase.id], wordId);
  assert.match(deck!.note?.[wordId] ?? "", /日常 · 餐厅点餐 · 询问菜品/);
  assert.deepEqual(getCommPhraseCardState(atlas, p, phrase), { inDeck: true, wordId });
  assert.equal(addCommPhraseToCardDeck(atlas, phrase, ctx).action, "exists");

  // renamed: still the same deck
  renameDeck(COMM_DECK_ID, "我的交际卡");
  const known = { id: "remercier-repondre-6", fr: "Je vous en prie.", zh: "不客气。", register: "formel" as const };
  const r2 = addCommPhraseToCardDeck(atlas, known, ctx);
  assert.deepEqual(r2, { action: "added", wordId: "je-vous-en-prie", created: false });
  p = store.get().progress;
  assert.equal(p.decks?.filter((d) => d.id === COMM_DECK_ID).length, 1);
  assert.equal(p.decks?.find((d) => d.id === COMM_DECK_ID)?.name, "我的交际卡");
  assert.equal(p.edits, undefined, "an existing word's own meaning is never changed");

  // deleted: the next add makes it again with the same id, made after the tombstone, which stays (it hides only the
  // deleted generation on other devices); the phrase's card still exists, so that card goes back in, not a new one
  deleteDeck(COMM_DECK_ID);
  const td = store.get().progress.tombstones?.[`deck:${COMM_DECK_ID}`];
  assert.ok(td);
  assert.equal(getCommPhraseCardState(atlas, store.get().progress, phrase).inDeck, false);
  assert.deepEqual(addCommPhraseToCardDeck(atlas, phrase, ctx), { action: "added", wordId, created: false });
  p = store.get().progress;
  assert.ok(p.decks?.some((d) => d.id === COMM_DECK_ID && d.words.length === 1 && d.words[0] === wordId && d.created > td!));
  assert.equal(p.tombstones?.[`deck:${COMM_DECK_ID}`], td);

  // too long for a card: the word form opens with a seed, nothing is created yet
  const long = { id: "cp-longphrase", fr: "Bonjour, je vous appelle parce que j'ai vu votre annonce et j'aimerais en savoir plus.", zh: "您好，我看到您的广告想了解更多。" };
  const decksBefore = store.get().progress.decks;
  const r3 = addCommPhraseToCardDeck(atlas, long, ctx);
  assert.equal(r3.action, "open-form");
  if (r3.action !== "open-form") return;
  assert.equal(r3.reason, "long");
  assert.equal(r3.seed.w.length, 80);
  assert.equal(r3.seed.pos, "loc.");
  assert.equal(r3.seed.ex[0].fr, long.fr);
  assert.equal(store.get().progress.decks, decksBefore);
  // saved from the form: linked and in the deck
  store.progress((q) => ({ ...q, custom: { ...q.custom, "u-longcard01": { w: r3.seed.w, pos: "loc.", zh: long.zh, created: T0 } } }));
  bindCommPhraseCard(long.id, "u-longcard01", r3.deckNote);
  p = store.get().progress;
  assert.equal(p.commCardLinks?.[long.id], "u-longcard01");
  assert.deepEqual(getCommPhraseCardState(atlas, p, long), { inDeck: true, wordId: "u-longcard01" });
  // the card deleted: the phrase is no longer in a deck, and the stale link is dropped on the next load
  deleteCustomWord("u-longcard01");
  p = store.get().progress;
  assert.equal(getCommPhraseCardState(atlas, p, long).inDeck, false);
  assert.equal(sanitizeProgress(p, "comm-deck-ds").commCardLinks?.[long.id], undefined);

  // several cards of the same spelling: the meaning decides, otherwise the form opens
  assert.deepEqual(addCommPhraseToCardDeck(atlas, { id: "cp-avocat001", fr: "avocat", zh: "牛油果" }, ctx), { action: "added", wordId: "avocat-2", created: false });
  const amb = addCommPhraseToCardDeck(atlas, { id: "cp-avocat002", fr: "avocat", zh: "鳄梨酱" }, ctx);
  assert.equal(amb.action, "open-form");
  assert.equal(amb.action === "open-form" && amb.reason, "ambiguous");
  resetProgress();
  flush();
});

/* ---------- review fixes: tabs, the deck made again, card links, imports, edits ---------- */

const wrapBackup = (p: Progress) => JSON.stringify({ app: "word-atlas", version: 2, exported: "2026-11-30T00:00:00.000Z", progress: p });
const mergedOf = (a: Progress, b: Progress): Progress => {
  const res = mergeBackups(wrapBackup(a), wrapBackup(b));
  assert.ok(res.ok, res.ok ? "" : res.error);
  return (JSON.parse((res as { json: string }).json) as { progress: Progress }).progress;
};
const commDeckOf = (p: Progress) => p.decks?.find((d) => d.id === COMM_DECK_ID);

test("two tabs: A puts a phrase in 交际表达 while B adds a topic — the card, its review, its place and note, and the link all stay", async () => {
  const storage = makeMemoryStorage();
  const prevLs = (globalThis as Record<string, unknown>).localStorage;
  const prevWin = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).localStorage = storage;
  (globalThis as Record<string, unknown>).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    addEventListener: () => undefined,
  };
  try {
    const ds = "comm-tab-card-ds";
    store.useDataset(ds);
    resetProgress();
    const now = Date.now();
    // both tabs know the deck with one older card
    const shared: Progress = {
      ...emptyProgress(ds),
      decks: [{ id: COMM_DECK_ID, name: "交际表达", created: now - 5000, words: ["bonjour"], note: { bonjour: "日常" } }],
      commCardLinks: { "saluer-aborder-1": "bonjour" },
    };
    store.progress(() => shared);
    flush();
    // tab A (this one): a new card for a phrase, reviewed once, in the deck with its note and linked
    const card = { due: now + 86400000, stability: 1, difficulty: 5, reps: 1, lapses: 0, state: 1, last: now, seen: now } as unknown as Progress["cards"][string];
    store.progress((p) => ({
      ...p,
      custom: { "u-tabcard001": { w: "On se fait un point ?", pos: "loc.", zh: "碰一下？", created: now } },
      cards: { ...p.cards, "u-tabcard001": card },
      decks: [{ ...p.decks![0], words: ["bonjour", "u-tabcard001"], note: { bonjour: "日常", "u-tabcard001": "日常 · 工作 · 会议" } }],
      commCardLinks: { ...p.commCardLinks, "reunion-organisation-1": "u-tabcard001" },
    }));
    // tab B saved a new topic on top of the older copy meanwhile
    const other = ok(applyCreateCommTopic(shared, { scenarioId: "travail", title: "B 的主题" }, { now: now + 1, id: "ct-tabb00002" })).p;
    handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(other) });
    const cur = store.get().progress;
    assert.ok(cur.customCommTopics?.["ct-tabb00002"], "tab B's topic is taken");
    assert.ok(cur.custom?.["u-tabcard001"], "tab A's card stays");
    assert.equal(cur.cards["u-tabcard001"]?.reps, 1, "with its review");
    assert.deepEqual(commDeckOf(cur)?.words, ["bonjour", "u-tabcard001"], "and its place in 交际表达");
    assert.equal(commDeckOf(cur)?.note?.["u-tabcard001"], "日常 · 工作 · 会议");
    assert.equal(cur.commCardLinks?.["reunion-organisation-1"], "u-tabcard001", "and the phrase link");
    await new Promise((r) => setTimeout(r, 1300));
    const saved = sanitizeProgress(JSON.parse(storage.getItem(`word-atlas:v2:${ds}`) ?? "{}"), ds);
    assert.ok(saved.custom?.["u-tabcard001"] && saved.customCommTopics?.["ct-tabb00002"]);
    // tab B gets the merged copy back: nothing more to add either way (no ping-pong)
    assert.equal(mergeTabCustomData(other, saved), saved);
    assert.equal(mergeTabCustomData(store.get().progress, saved), saved);

    // a word tab B took out of the deck stays out; a deck tab B deleted is not brought back
    const removed: Progress = { ...saved, decks: [{ ...commDeckOf(saved)!, words: ["u-tabcard001"], note: { "u-tabcard001": "日常 · 工作 · 会议" } }] };
    assert.deepEqual(commDeckOf(mergeTabCustomData(saved, removed))?.words, ["u-tabcard001"]);
    const deleted: Progress = { ...saved, decks: undefined, tombstones: { ...(saved.tombstones ?? {}), [`deck:${COMM_DECK_ID}`]: now + 10 } };
    assert.equal(commDeckOf(mergeTabCustomData(saved, deleted)), undefined);
    // a card tab B deleted (tombstone) is not brought back either
    const { "u-tabcard001": _gone, ...restCustom } = saved.custom!;
    void _gone;
    const cardGone: Progress = { ...saved, custom: Object.keys(restCustom).length ? restCustom : undefined, tombstones: { ...(saved.tombstones ?? {}), "custom:u-tabcard001": now + 10 } };
    assert.equal(mergeTabCustomData(saved, cardGone).custom?.["u-tabcard001"], undefined);
    resetProgress();
    flush();
  } finally {
    (globalThis as Record<string, unknown>).localStorage = prevLs;
    (globalThis as Record<string, unknown>).window = prevWin;
  }
});

test("交际表达 deleted and made again on A, an offline B still holds the old deck: old words never return, the new deck is kept", () => {
  const t = Date.now() - 60_000;
  const old: Progress = { ...emptyProgress(DS), decks: [{ id: COMM_DECK_ID, name: "交际表达", created: t, words: ["mot-x", "mot-z"] }] };
  // A: deleted at t + 100, then made again (after the tombstone, which stays) with a new word
  let a: Progress = { ...old, decks: [], tombstones: { [`deck:${COMM_DECK_ID}`]: t + 100 } };
  a = applyEnsureCommDeck(a, t + 50); // a clock behind the tombstone: still made after it
  assert.equal(commDeckOf(a)?.created, t + 101);
  assert.equal(a.tombstones?.[`deck:${COMM_DECK_ID}`], t + 100, "the tombstone stays");
  a = { ...a, decks: [{ ...commDeckOf(a)!, words: ["mot-y"] }] };
  // B: never saw the deletion and added a word to the old deck
  const b: Progress = { ...old, decks: [{ ...commDeckOf(old)!, words: ["mot-x", "mot-z", "mot-w"] }] };
  const ab = mergedOf(a, b);
  const ba = mergedOf(b, a);
  for (const m of [ab, ba]) {
    assert.deepEqual(commDeckOf(m)?.words, ["mot-y"], "the old generation's words stay deleted");
    assert.equal(commDeckOf(m)?.created, t + 101);
    assert.equal(m.tombstones?.[`deck:${COMM_DECK_ID}`], t + 100);
  }
  assert.equal(canonicalJson(ab.decks), canonicalJson(ba.decks), "commutative");
  // a third device that only knows the deletion: the new deck is not removed by the tombstone
  const c: Progress = { ...emptyProgress(DS), tombstones: { [`deck:${COMM_DECK_ID}`]: t + 100 } };
  assert.deepEqual(commDeckOf(mergedOf(ab, c))?.words, ["mot-y"]);
  assert.deepEqual(commDeckOf(mergedOf(c, mergedOf(b, a)))?.words, ["mot-y"]);
  // two copies of the same generation: merged the same either way round (newer created leads, words united)
  const x: Progress = { ...emptyProgress(DS), decks: [{ id: "d-same0001", name: "甲", created: t, words: ["mot-a"], note: { "mot-a": "甲的备注" } }] };
  const y: Progress = { ...emptyProgress(DS), decks: [{ id: "d-same0001", name: "乙", created: t + 5, words: ["mot-b"], note: { "mot-a": "乙的备注" } }] };
  const xy = mergedOf(x, y).decks!.find((d) => d.id === "d-same0001")!;
  const yx = mergedOf(y, x).decks!.find((d) => d.id === "d-same0001")!;
  assert.equal(canonicalJson(xy), canonicalJson(yx));
  assert.equal(xy.name, "乙");
  assert.equal(xy.created, t + 5);
  assert.deepEqual([...xy.words].sort(), ["mot-a", "mot-b"]);
});

test("card links: a link to a deleted card never beats a live one; stale links never push live ones past the cap", () => {
  const t = Date.now() - 60_000;
  // A relinked the phrase to a new card u-aaaa0001; B still links it to u-zzzz0001, which A deleted
  const a: Progress = {
    ...emptyProgress(DS),
    custom: { "u-aaaa0001": { w: "Bonjour, Madame.", pos: "loc.", zh: "您好", created: t + 10 } },
    commCardLinks: { "saluer-aborder-1": "u-aaaa0001" },
    tombstones: { "custom:u-zzzz0001": t + 5 },
  };
  const b: Progress = {
    ...emptyProgress(DS),
    custom: { "u-zzzz0001": { w: "Bonjour, Madame.", pos: "loc.", zh: "您好", created: t } },
    commCardLinks: { "saluer-aborder-1": "u-zzzz0001" },
  };
  assert.equal(mergeCustomFields(a, b, a.tombstones).commCardLinks?.["saluer-aborder-1"], "u-aaaa0001");
  assert.equal(mergeCustomFields(b, a, a.tombstones).commCardLinks?.["saluer-aborder-1"], "u-aaaa0001");
  for (const m of [mergedOf(a, b), mergedOf(b, a)]) {
    assert.equal(m.commCardLinks?.["saluer-aborder-1"], "u-aaaa0001", "the live card wins");
    assert.equal(m.custom?.["u-zzzz0001"], undefined);
  }
  // both alive: the larger id, the same either way round
  const both = { ...b, custom: { ...a.custom, ...b.custom }, tombstones: undefined };
  assert.equal(mergeCustomFields(a, both, undefined).commCardLinks?.["saluer-aborder-1"], "u-zzzz0001");
  assert.equal(mergeCustomFields(both, a, undefined).commCardLinks?.["saluer-aborder-1"], "u-zzzz0001");

  // a full copy of stale links (phrases that are gone) plus one live one: the live link is kept, the cap holds
  const links: Record<string, string> = {};
  for (let i = 0; i < MAX_COMM_CARD_LINKS + 5; i++) links[`cp-gone${String(i).padStart(5, "0")}`] = "bonjour";
  links["saluer-aborder-2"] = "bonjour";
  const loaded = sanitizeProgress({ ...emptyProgress(DS), commCardLinks: links }, DS);
  assert.deepEqual(loaded.commCardLinks, { "saluer-aborder-2": "bonjour" });
  // linking a phrase from the store keeps the cap (a relink of a linked phrase still works)
  const full: Progress = { ...emptyProgress(DS), commCardLinks: Object.fromEntries(Array.from({ length: MAX_COMM_CARD_LINKS }, (_, i) => [`cp-full${String(i).padStart(5, "0")}`, "bonjour"])) };
  assert.equal(applyCommLink(full, "saluer-aborder-3", "bonjour"), full);
  assert.equal(applyCommLink(full, "cp-full00000", "merci").commCardLinks?.["cp-full00000"], "merci");
});

test("a backup loaded or imported directly applies its own 交际 tombstones, as the cloud merge does", () => {
  const t = Date.now() - 60_000;
  let p = base();
  p = ok(applyAddCommPhrase(p, "commander-repas", { fr: "Sans sel, s'il vous plaît.", zh: "不要盐。" }, { now: t, id: "cp-sanssel01" })).p;
  p = ok(applySetCommNote(p, "arrivee-depart", "早餐 7 点", t)).p;
  const raw: Progress = {
    ...p,
    // tombstones later than the items (written by another device whose copy was then exported with stale items)
    tombstones: {
      "commScenario:cs-sport0001": Date.now(),
      "commTopic:ct-coach0001": Date.now(),
      "commOverlay:arrivee-depart": t + 10,
      "commPhrase:commander-repas:cp-sanssel01": t + 10,
    },
    commCardLinks: { "cp-sanssel01": "bonjour", "saluer-aborder-1": "bonjour" },
  };
  const direct = sanitizeProgress(raw, DS);
  assert.equal(direct.customCommScenarios, undefined);
  assert.equal(direct.customCommTopics, undefined, "both topics go: one deleted, one in the deleted custom scenario");
  assert.equal(direct.commOverlays, undefined);
  assert.deepEqual(direct.commCardLinks, { "saluer-aborder-1": "bonjour" });
  const viaMerge = mergedOf(raw, emptyProgress(DS));
  assert.equal(commOf(direct), commOf(viaMerge), "the same as the cloud merge");
  assert.equal(commOf(sanitizeProgress(direct, DS)), commOf(direct), "idempotent");
});

test("editing a phrase's French unlinks its old card; a paused card is put back, not made again", () => {
  // the pure edit: other French drops the link, a new meaning only keeps it
  let p = ok(applyAddCommPhrase(emptyProgress(DS), "commander-repas", { fr: "Sans oignons, s'il vous plaît.", zh: "不要洋葱。" }, { now: T0, id: "cp-oignon002" })).p;
  p = { ...p, custom: { "u-oignon0001": { w: "Sans oignons", pos: "loc.", zh: "不要洋葱", created: T0 } }, commCardLinks: { "cp-oignon002": "u-oignon0001" } };
  const sameFr = ok(applyUpdateCommPhrase(p, "commander-repas", "cp-oignon002", { fr: "Sans  oignons, s'il vous plaît.", zh: "请不要放洋葱。" }, T0 + 1)).p;
  assert.equal(sameFr.commCardLinks?.["cp-oignon002"], "u-oignon0001", "spacing / meaning only: still that card");
  const otherFr = ok(applyUpdateCommPhrase(p, "commander-repas", "cp-oignon002", { fr: "Sans ail, s'il vous plaît.", zh: "不要蒜。" }, T0 + 2)).p;
  assert.equal(otherFr.commCardLinks, undefined, "other French: unlinked");
  assert.ok(otherFr.custom?.["u-oignon0001"], "the old card and its reviews stay");
  // a move with other French does not carry the link either; a move of a phrase that is gone fails
  const movedOther = ok(applyMoveCommPhrase(p, "commander-repas", "cp-oignon002", "addition-avis", { fr: "Sans ail, s'il vous plaît.", zh: "不要蒜。" }, T0 + 3)).p;
  assert.equal(movedOther.commCardLinks, undefined);
  assert.equal(applyMoveCommPhrase(p, "commander-repas", "cp-nothere01", "addition-avis", { fr: "x", zh: "y" }).result.ok, false);
  // a phrase id written again after its own tombstone is later than it
  const removed = applyRemoveCommPhrase(p, "commander-repas", "cp-oignon002", T0 + 50);
  const again = ok(applyAddCommPhrase(removed, "commander-repas", { fr: "Sans oignons, s'il vous plaît.", zh: "不要洋葱。" }, { now: T0, id: "cp-oignon002" })).p;
  assert.ok(again.commOverlays!["commander-repas"].phrases![0].updatedAt > removed.tombstones!["commPhrase:commander-repas:cp-oignon002"]);

  // the store: a long phrase's card taken out of the deck, then 加入卡组 again
  store.useDataset("comm-pause-ds");
  resetProgress();
  const long = { id: "cp-pauselong", fr: "Bonjour, je vous appelle parce que j'ai vu votre annonce et j'aimerais en savoir plus.", zh: "您好，我看到您的广告想了解更多。" };
  store.progress((q) => ({ ...q, custom: { "u-pausecard1": { w: long.fr.slice(0, 80), pos: "loc.", zh: long.zh, created: Date.now() } } }));
  bindCommPhraseCard(long.id, "u-pausecard1", "日常");
  removeFromDeck(COMM_DECK_ID, "u-pausecard1");
  assert.equal(getCommPhraseCardState(atlas, store.get().progress, long).inDeck, false);
  const customBefore = Object.keys(store.get().progress.custom ?? {}).length;
  assert.deepEqual(addCommPhraseToCardDeck(atlas, long, ctx), { action: "added", wordId: "u-pausecard1", created: false });
  const after = store.get().progress;
  assert.equal(Object.keys(after.custom ?? {}).length, customBefore, "no second card");
  assert.deepEqual(commDeckOf(after)?.words, ["u-pausecard1"]);
  resetProgress();
  flush();
});

test("small actions: notes are cleaned like stored text; links alone count as progress; orphan topics are not counted", () => {
  const p = ok(applySetCommNote(emptyProgress(DS), "saluer-aborder", "  第一行\u0007  \r\n\r\n\r\n第二行   ", T0)).p;
  assert.equal(p.commOverlays?.["saluer-aborder"]?.note, "第一行\n\n第二行");
  assert.equal(hasAnyProgress({ ...emptyProgress(DS), commCardLinks: { "saluer-aborder-1": "bonjour" } }), true);
  const orphan = {
    ...emptyProgress(DS),
    customCommTopics: { "ct-orphan002": { id: "ct-orphan002", scenarioId: "cs-gone00002", title: "孤儿", created: T0, updatedAt: T0 } },
  };
  assert.equal(summarizeBackup(wrapBackup(orphan as unknown as Progress)).customComm, undefined);
});


/* ---------- deletions across tabs, French revisions of card links, whole-progress replaces ---------- */

/** Run `fn` with an in-memory localStorage and real timers (as the two-tab tests above). */
async function withTabStorage(fn: (storage: ReturnType<typeof makeMemoryStorage>) => Promise<void> | void) {
  const storage = makeMemoryStorage();
  const g = globalThis as Record<string, unknown>;
  const prevLs = g.localStorage;
  const prevWin = g.window;
  g.localStorage = storage;
  g.window = { setTimeout: globalThis.setTimeout.bind(globalThis), clearTimeout: globalThis.clearTimeout.bind(globalThis), addEventListener: () => undefined };
  try {
    await fn(storage);
  } finally {
    resetProgress();
    flush();
    g.localStorage = prevLs;
    g.window = prevWin;
  }
}

const reviewed = (at: number): Progress["cards"][string] => ({ due: at + 86400000, s: 1, d: 5, el: 0, sd: 0, ls: 0, reps: 1, lapses: 0, st: 2, last: at, seen: at });
const savedOf = (storage: ReturnType<typeof makeMemoryStorage>, ds: string) => sanitizeProgress(JSON.parse(storage.getItem(`word-atlas:v2:${ds}`) ?? "{}"), ds);

test("a card deleted in tab A never comes back from tab B's older copy: storage event, cloud merge and load", async () => {
  await withTabStorage(async (storage) => {
    const ds = "comm-del-card-ds";
    store.useDataset(ds);
    resetProgress();
    const now = Date.now();
    const id = "u-delcard01";
    // both tabs hold the card: reviewed, in 交际表达 with a note, bookmarked, in the mistakes, linked to a phrase
    const stale: Progress = {
      ...emptyProgress(ds),
      replacedAt: store.get().progress.replacedAt,
      custom: { [id]: { w: "On se voit ?", pos: "loc.", zh: "见面吗？", created: now - 5000 } },
      cards: { [id]: reviewed(now - 4000), bonjour: reviewed(now - 4000) },
      decks: [{ id: COMM_DECK_ID, name: "交际表达", created: now - 6000, words: [id, "bonjour"], note: { [id]: "日常" }, sense: { [id]: 0 } }],
      bookmarks: [id, "bonjour"],
      mistakes: [id],
      commCardLinks: { "saluer-aborder-1": id },
    };
    store.progress(() => stale);
    flush();
    // tab A deletes it; tab B then saves its copy from before the deletion
    deleteCustomWord(id);
    const td = store.get().progress.tombstones?.[`custom:${id}`];
    assert.ok(td && td > now - 5000);
    assert.equal(store.get().progress.commCardLinks, undefined, "the delete drops the phrase link at once");
    flush();
    handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(stale) });

    const gone = (p: Progress, where: string) => {
      assert.equal(p.custom?.[id], undefined, `${where}: custom`);
      assert.equal(p.cards[id], undefined, `${where}: cards`);
      assert.ok(!p.decks?.some((d) => d.words.includes(id) || d.note?.[id] !== undefined || d.sense?.[id] !== undefined), `${where}: decks`);
      assert.ok(!p.bookmarks.includes(id), `${where}: bookmarks`);
      assert.ok(!p.mistakes.includes(id), `${where}: mistakes`);
      assert.equal(p.commCardLinks?.["saluer-aborder-1"], undefined, `${where}: link`);
      assert.ok(p.cards.bonjour && p.bookmarks.includes("bonjour"), `${where}: other records stay`);
      assert.ok(p.decks?.find((d) => d.id === COMM_DECK_ID)?.words.includes("bonjour"), `${where}: the deck stays`);
    };
    gone(store.get().progress, "storage event");
    assert.ok(store.get().progress.tombstones?.[`custom:${id}`], "the tombstone survives the older copy");
    // the merged copy is written back; tab B takes it without bringing the card back, and nothing ping-pongs
    await new Promise((r) => setTimeout(r, 1300));
    const saved = savedOf(storage, ds);
    gone(saved, "written back");
    assert.equal(mergeTabCustomData(store.get().progress, saved), saved, "no ping-pong");
    gone(mergeTabCustomData(stale, saved), "tab B");
    // the cloud merge, either way round, and loading the older copy under the tombstone
    const deleted = store.get().progress;
    gone(mergedOf(stale, deleted), "mergeBackups(old, new)");
    gone(mergedOf(deleted, stale), "mergeBackups(new, old)");
    gone(sanitizeProgress({ ...stale, tombstones: { [`custom:${id}`]: td } }, ds), "sanitizeProgress");
  });
});

test("交际表达 deleted in tab A (cards kept) never comes back from tab B's copy of the old deck", async () => {
  await withTabStorage(() => {
    const ds = "comm-del-deck-ds";
    store.useDataset(ds);
    resetProgress();
    const now = Date.now();
    const stale: Progress = {
      ...emptyProgress(ds),
      replacedAt: store.get().progress.replacedAt,
      custom: { "u-keepcard1": { w: "Ça marche !", pos: "loc.", zh: "行！", created: now - 5000 } },
      cards: { "u-keepcard1": reviewed(now - 4000) },
      decks: [{ id: COMM_DECK_ID, name: "交际表达", created: now - 6000, words: ["u-keepcard1", "bonjour"] }],
      commCardLinks: { "accepter-organiser-1": "u-keepcard1" },
    };
    store.progress(() => stale);
    flush();
    deleteDeck(COMM_DECK_ID);
    const deleted = store.get().progress;
    handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(stale) });
    for (const [where, p] of [
      ["storage event", store.get().progress],
      ["mergeTabCustomData", mergeTabCustomData(deleted, stale)],
      ["mergeBackups(old, new)", mergedOf(stale, deleted)],
      ["mergeBackups(new, old)", mergedOf(deleted, stale)],
    ] as const) {
      assert.equal(commDeckOf(p), undefined, `${where}: the deck stays deleted`);
      assert.ok(p.custom?.["u-keepcard1"], `${where}: its card stays`);
      assert.equal(p.cards["u-keepcard1"]?.reps, 1, `${where}: with its review`);
    }
  });
});

for (const how of ["deletes", "rewrites the French of"] as const) {
  test(`tab B ${how} a linked phrase and takes its card out of 交际表达: tab A's storage event does not put the card back`, async () => {
    await withTabStorage(async (storage) => {
      const ds = `comm-unlink-${how === "deletes" ? "del" : "fr"}-ds`;
      store.useDataset(ds);
      resetProgress();
      const now = Date.now();
      const PH = "cp-tabshared1";
      let shared: Progress = { ...emptyProgress(ds), replacedAt: store.get().progress.replacedAt };
      shared = ok(applyCreateCommTopic(shared, { scenarioId: "travail", title: "共有主题" }, { now: now - 9000, id: "ct-tabshared1" })).p;
      shared = ok(applyAddCommPhrase(shared, "ct-tabshared1", { fr: "Bonjour à tous !", zh: "大家好！", register: "courant" }, { now: now - 8000, id: PH })).p;
      const rev = shared.customCommTopics!["ct-tabshared1"].phrases[0].frRev ?? "";
      shared = applyCommLink(shared, PH, "bonjour", rev);
      shared = {
        ...shared,
        cards: { bonjour: reviewed(now - 7000) },
        decks: [{ id: COMM_DECK_ID, name: "交际表达", created: now - 7000, words: ["bonjour", "merci"], note: { bonjour: "日常" } }],
      };
      // both tabs hold cp → bonjour with bonjour in the deck
      store.progress(() => shared);
      flush();
      assert.ok(store.get().progress.commCardLinks?.[PH], "the link is there in both tabs");
      // tab B deletes (or rewrites) the phrase, then takes bonjour out of 交际表达, and saves
      let other: Progress =
        how === "deletes"
          ? applyRemoveCommPhrase(shared, "ct-tabshared1", PH, now - 1000)
          : ok(applyUpdateCommPhrase(shared, "ct-tabshared1", PH, { fr: "Salut tout le monde !", zh: "大家好！", register: "courant" }, now - 1000)).p;
      assert.equal(other.commCardLinks?.[PH], undefined, "tab B drops the link");
      other = { ...other, decks: [{ ...commDeckOf(other)!, words: ["merci"], note: undefined }] };
      storage.setItem(`word-atlas:v2:${ds}`, JSON.stringify(other));
      handleStorageEvent({ key: `word-atlas:v2:${ds}`, newValue: JSON.stringify(other) });
      const cur = store.get().progress;
      assert.equal(cur.commCardLinks?.[PH], undefined, "the dead link stays gone");
      assert.deepEqual(commDeckOf(cur)?.words, ["merci"], "bonjour stays out of 交际表达");
      assert.equal(commDeckOf(cur)?.note?.bonjour, undefined);
      assert.ok(cur.cards.bonjour, "the card itself (and its review) stays");
      if (how === "deletes") assert.equal(cur.customCommTopics?.["ct-tabshared1"]?.phrases.some((x) => x.id === PH), false);
      else assert.equal(cur.customCommTopics?.["ct-tabshared1"]?.phrases.find((x) => x.id === PH)?.fr, "Salut tout le monde !");
      // after any write-back, the stored copy and tab B agree: nothing comes back, and nothing ping-pongs
      await new Promise((r) => setTimeout(r, 1300));
      const saved = savedOf(storage, ds);
      assert.deepEqual(commDeckOf(saved)?.words, ["merci"]);
      assert.equal(mergeTabCustomData(store.get().progress, saved), saved, "no ping-pong");
      assert.deepEqual(commDeckOf(mergeTabCustomData(other, saved))?.words, ["merci"], "tab B");
    });
  });
}

test("交际表达 deleted again on a clock behind a future tombstone: the new tombstone is after the copy it deletes", () => {
  store.useDataset("comm-skew-ds");
  resetProgress();
  const t = Date.now() - 60_000;
  // a tombstone from a clock ahead (t + 200); the deck made again here at t + 150 is made after it
  let p: Progress = { ...emptyProgress("comm-skew-ds"), tombstones: { [`deck:${COMM_DECK_ID}`]: t + 200 } };
  p = applyEnsureCommDeck(p, t + 150);
  assert.equal(commDeckOf(p)?.created, t + 201);
  p = { ...p, decks: [{ ...commDeckOf(p)!, words: ["mot-a"] }] };
  store.progress(() => p);
  const realNow = Date.now;
  Date.now = () => t + 160;
  try {
    deleteDeck(COMM_DECK_ID);
  } finally {
    Date.now = realNow;
  }
  const deleted = store.get().progress;
  const td = deleted.tombstones?.[`deck:${COMM_DECK_ID}`];
  assert.ok(td !== undefined && td > t + 201, `tombstone ${td && td - t} must be after created 201`);
  assert.equal(commDeckOf(deleted), undefined);
  // the copy that still holds that generation (created t + 201), merged either way round: not brought back
  const holder: Progress = { ...p, tombstones: { [`deck:${COMM_DECK_ID}`]: t + 200 } };
  assert.equal(commDeckOf(mergedOf(deleted, holder)), undefined);
  assert.equal(commDeckOf(mergedOf(holder, deleted)), undefined);
  assert.equal(commDeckOf(mergeTabCustomData(deleted, holder)), undefined);
  // deleting a card on a clock behind its creation still writes a tombstone after it
  store.progress((q) => ({ ...q, custom: { "u-skewcard1": { w: "x", pos: "loc.", zh: "x", created: t + 500 } } }));
  Date.now = () => t + 160;
  try {
    deleteCustomWord("u-skewcard1");
  } finally {
    Date.now = realNow;
  }
  assert.ok((store.get().progress.tombstones?.["custom:u-skewcard1"] ?? 0) > t + 500);
  resetProgress();
  flush();
});

const linkOf = (p: Progress, phraseId: string) => p.commCardLinks?.[phraseId];
const overlayPhrase = (p: Progress, topicId: string, phraseId: string) => p.commOverlays?.[topicId]?.phrases?.find((x) => x.id === phraseId);

test("French revisions: A (Bonjour, card K) + B (Salut) + C (Bonjour again) never links K again, in any order or grouping", () => {
  const t = Date.now() - 60_000;
  const TOPIC = "commander-repas";
  const PH = "cp-assoc0001";
  const K = "u-zzzz9999";
  const K2 = "u-aaaa1111";
  const p0 = ok(applyAddCommPhrase(emptyProgress(DS), TOPIC, { fr: "Bonjour", zh: "你好" }, { now: t + 10, id: PH })).p;
  assert.equal(overlayPhrase(p0, TOPIC, PH)?.frRev, undefined, "a new phrase is at the first revision");
  const cards = { [K]: { w: "Bonjour", pos: "loc.", zh: "你好", created: t + 10 }, [K2]: { w: "Salut", pos: "loc.", zh: "你好", created: t + 25 } };
  // every copy holds both cards (the local merge helper keeps the first copy's cards)
  const A: Progress = { ...p0, custom: cards, commCardLinks: { [PH]: K } };
  const B = ok(applyUpdateCommPhrase(A, TOPIC, PH, { fr: "Salut", zh: "你好" }, t + 20)).p;
  const revB = overlayPhrase(B, TOPIC, PH)?.frRev;
  assert.match(revB ?? "", /^[a-z0-9]{4,16}$/, "other French: a new revision");
  assert.equal(linkOf(B, PH), undefined, "and the old card is unlinked");
  const C = ok(applyUpdateCommPhrase(B, TOPIC, PH, { fr: "Bonjour", zh: "你好" }, t + 30)).p;
  const revC = overlayPhrase(C, TOPIC, PH)?.frRev;
  assert.ok(revC && revC !== revB, "changed back: yet another revision");

  const results: [string, Progress][] = [
    ["(A+B)+C", merge(merge(A, B), C)],
    ["A+(B+C)", merge(A, merge(B, C))],
    ["(B+A)+C", merge(merge(B, A), C)],
    ["C+(A+B)", merge(C, merge(A, B))],
    ["(A+C)+B", merge(merge(A, C), B)],
    ["cloud (A+B)+C", mergedOf(mergedOf(A, B), C)],
    ["cloud A+(B+C)", mergedOf(A, mergedOf(B, C))],
    ["cloud C+A", mergedOf(C, A)],
  ];
  for (const [where, m] of results) {
    assert.equal(overlayPhrase(m, TOPIC, PH)?.fr, "Bonjour", where);
    assert.equal(overlayPhrase(m, TOPIC, PH)?.frRev, revC, where);
    assert.equal(linkOf(m, PH), undefined, `${where}: K is not linked again`);
  }
  assert.equal(commOf(results[0][1]), commOf(results[1][1]), "associative");
  for (const [where, m] of results.filter(([w]) => w.startsWith("cloud"))) assert.ok(m.custom?.[K], `${where}: the card K itself stays`);
  // the storage event: this tab holds A, the other tab writes C
  store.useDataset(DS);
  resetProgress();
  store.progress(() => A);
  handleStorageEvent({ key: `word-atlas:v2:${DS}`, newValue: JSON.stringify(C) });
  assert.equal(linkOf(store.get().progress, PH), undefined, "storage event: no link");
  assert.ok(store.get().progress.custom?.[K], "storage event: the card stays");
  store.progress(() => C);
  handleStorageEvent({ key: `word-atlas:v2:${DS}`, newValue: JSON.stringify(A) });
  assert.equal(linkOf(store.get().progress, PH), undefined, "storage event the other way: no link");
  resetProgress();

  // Salut linked to a new card K2 for its revision: kept over K, although K's id is larger
  const B2: Progress = applyCommLink(B, PH, K2, revB);
  assert.equal(linkOf(B2, PH), `${K2}@${revB}`);
  assert.deepEqual(parseCommCardLink(linkOf(B2, PH)), { wordId: K2, frRev: revB });
  assert.equal(mergeCommCardLinks(A.commCardLinks, B2.commCardLinks)?.[PH], K, "without revisions the larger id would win");
  for (const m of [merge(A, B2), merge(B2, A), mergedOf(A, B2), mergedOf(B2, A)]) assert.equal(linkOf(m, PH), `${K2}@${revB}`);
  // the revision travels through load and import
  assert.equal(linkOf(sanitizeProgress(B2, DS), PH), `${K2}@${revB}`);
  assert.deepEqual(sanitizeCommCardLinks({ [PH]: `${K2}@${revB}`, "saluer-aborder-1": "bonjour@", "saluer-aborder-2": "bon@jour@x1y2", "saluer-aborder-3": "bonjour" }), { [PH]: `${K2}@${revB}`, "saluer-aborder-3": "bonjour" });

  // only the meaning / note changed: the revision and the link stay
  const B3 = ok(applyUpdateCommPhrase(B2, TOPIC, PH, { fr: "salut", zh: "嗨", note: "熟人之间" }, t + 40)).p;
  assert.equal(overlayPhrase(B3, TOPIC, PH)?.frRev, revB);
  assert.equal(linkOf(B3, PH), `${K2}@${revB}`);
  assert.deepEqual(getCommPhraseCardState(atlas, { ...B3, decks: [{ id: COMM_DECK_ID, name: "交际表达", created: t, words: [K2] }] }, { ...overlayPhrase(B3, TOPIC, PH)!, id: PH }), { inDeck: true, wordId: K2 });
  // a link of another revision does not count for the phrase
  assert.deepEqual(getCommPhraseCardState(atlas, { ...A, decks: [{ id: COMM_DECK_ID, name: "交际表达", created: t, words: [K] }] }, { ...overlayPhrase(C, TOPIC, PH)!, id: PH }), { inDeck: false });
});

test("French revisions: two devices change the same phrase to different French in the same millisecond and each link a card", () => {
  const t = Date.now() - 60_000;
  const TOPIC = "ct-samems001";
  const PH = "cp-samems001";
  let base0 = ok(applyCreateCommTopic(emptyProgress(DS), { scenarioId: "travail", title: "同毫秒" }, { now: t, id: TOPIC })).p;
  base0 = ok(applyAddCommPhrase(base0, TOPIC, { fr: "On se voit demain ?", zh: "明天见？" }, { now: t + 1, id: PH })).p;
  // both cards on both copies (the local merge helper keeps the first copy's cards)
  base0 = {
    ...base0,
    custom: {
      "u-dev1card1": { w: "On se retrouve demain ?", pos: "loc.", zh: "明天见？", created: t + 51 },
      "u-dev2card2": { w: "Rendez-vous demain ?", pos: "loc.", zh: "明天见？", created: t + 51 },
    },
  };
  const edit = (fr: string, card: string) => {
    const e = ok(applyUpdateCommPhrase(base0, TOPIC, PH, { fr, zh: "明天见？" }, t + 50)).p;
    const ph = e.customCommTopics![TOPIC].phrases.find((x) => x.id === PH)!;
    return applyCommLink(e, PH, card, ph.frRev);
  };
  const D1 = edit("On se retrouve demain ?", "u-dev1card1");
  const D2 = edit("Rendez-vous demain ?", "u-dev2card2");
  const ph1 = D1.customCommTopics![TOPIC].phrases[0];
  const ph2 = D2.customCommTopics![TOPIC].phrases[0];
  assert.equal(ph1.updatedAt, ph2.updatedAt, "the same time");
  assert.notEqual(ph1.frRev, ph2.frRev, "different revisions");
  for (const pair of [
    [mergedOf(D1, D2), mergedOf(D2, D1)],
    [merge(D1, D2), merge(D2, D1)],
  ]) {
    assert.equal(commOf(pair[0]), commOf(pair[1]), "the same either way round");
    const won = pair[0].customCommTopics![TOPIC].phrases.find((x) => x.id === PH)!;
    const wantCard = won.fr === ph1.fr ? "u-dev1card1" : "u-dev2card2";
    assert.equal(linkOf(pair[0], PH), `${wantCard}@${won.frRev}`, "the one link that matches the French that won");
  }
});

test("French revisions: a move keeps an up-to-date link on the new id; a cleared overlay replayed from an old copy stays cleared", () => {
  const t = Date.now() - 60_000;
  let p = ok(applyAddCommPhrase(emptyProgress(DS), "commander-repas", { fr: "Bonjour", zh: "你好" }, { now: t, id: "cp-mover0001" })).p;
  p = ok(applyUpdateCommPhrase(p, "commander-repas", "cp-mover0001", { fr: "Salut", zh: "你好" }, t + 1)).p;
  const rev = overlayPhrase(p, "commander-repas", "cp-mover0001")!.frRev!;
  p = { ...applyCommLink(p, "cp-mover0001", "u-movecard1", rev), custom: { "u-movecard1": { w: "Salut", pos: "loc.", zh: "你好", created: t + 1 } } };
  // same French: the link follows to the new id (a first revision there), the old id is gone
  const moved = ok(applyMoveCommPhrase(p, "commander-repas", "cp-mover0001", "addition-avis", { fr: "Salut", zh: "你好" }, t + 2));
  assert.equal(linkOf(moved.p, moved.value), "u-movecard1");
  assert.equal(overlayPhrase(moved.p, "addition-avis", moved.value)?.frRev, undefined);
  assert.equal(linkOf(moved.p, "cp-mover0001"), undefined);
  assert.equal(overlayPhrase(moved.p, "commander-repas", "cp-mover0001"), undefined);
  // other French on the way: no link
  const movedOther = ok(applyMoveCommPhrase(p, "commander-repas", "cp-mover0001", "addition-avis", { fr: "Coucou", zh: "你好" }, t + 2));
  assert.equal(movedOther.p.commCardLinks, undefined);
  // a stale link (made for an older revision) does not follow either
  const stale: Progress = { ...p, commCardLinks: { "cp-mover0001": "u-movecard1" } };
  assert.equal(ok(applyMoveCommPhrase(stale, "commander-repas", "cp-mover0001", "addition-avis", { fr: "Salut", zh: "你好" }, t + 2)).p.commCardLinks, undefined);
  // and is dropped on load
  assert.equal(sanitizeProgress(stale, DS).commCardLinks, undefined);

  // a built-in topic's additions cleared, a new phrase added; the old copy replayed twice never brings the old ones back
  let old = ok(applyAddCommPhrase(emptyProgress(DS), "prendre-conge", { fr: "À plus !", zh: "回见！" }, { now: t, id: "cp-oldphr001" })).p;
  old = { ...old, commCardLinks: { "cp-oldphr001": "bonjour", "prendre-conge-1": "bonjour" } };
  const cleared = applyClearCommOverlay(old, "prendre-conge", t + 5);
  const fresh = ok(applyAddCommPhrase(cleared, "prendre-conge", { fr: "Bonne soirée !", zh: "晚上愉快！" }, { now: t + 6, id: "cp-newphr001" })).p;
  for (const m of [merge(merge(fresh, old), old), mergedOf(mergedOf(fresh, old), old), mergedOf(old, mergedOf(old, fresh))]) {
    assert.deepEqual(m.commOverlays?.["prendre-conge"]?.phrases?.map((x) => x.id), ["cp-newphr001"]);
    assert.equal(linkOf(m, "cp-oldphr001"), undefined);
    assert.equal(linkOf(m, "prendre-conge-1"), "bonjour", "the built-in phrase's link stays");
  }
});

test("a whole-progress replace in tab A is not undone by tab B writing its copy from before the replace", async () => {
  await withTabStorage((storage) => {
    const ds = "comm-replace-ds";
    const key = `word-atlas:v2:${ds}`;
    store.useDataset(ds);
    resetProgress();
    const genOld = store.get().progress.replacedAt;
    let before: Progress = { ...emptyProgress(ds), replacedAt: genOld };
    before = ok(applyCreateCommTopic(before, { scenarioId: "travail", title: "旧主题", phrases: [{ fr: "On fait le point ?", zh: "碰一下？" }] }, { now: Date.now(), id: "ct-oldgen001" })).p;
    before = { ...before, commCardLinks: { "saluer-aborder-1": "bonjour" }, cards: { bonjour: reviewed(Date.now()) } };
    store.progress(() => before);
    flush();
    // tab A replaces everything (here: a reset)
    resetProgress();
    const gen = store.get().progress.replacedAt!;
    assert.ok(gen > (genOld ?? 0));
    for (const old of [before, { ...before, replacedAt: undefined }]) {
      // tab B, not yet aware of it, writes its older copy
      storage.setItem(key, JSON.stringify(old));
      handleStorageEvent({ key, newValue: JSON.stringify(old) });
      const cur = store.get().progress;
      assert.equal(cur.customCommTopics, undefined, "tab A keeps the replaced data");
      assert.equal(cur.commCardLinks, undefined);
      assert.deepEqual(cur.cards, {});
      assert.equal(cur.replacedAt, gen, "and its replace generation");
      // written back at once: the storage holds the replaced data again
      const saved = savedOf(storage, ds);
      assert.equal(saved.customCommTopics, undefined);
      assert.equal(saved.commCardLinks, undefined);
      assert.deepEqual(saved.cards, {});
      assert.equal(saved.replacedAt, gen);
    }
    // a copy of the same generation is merged as usual
    const later = ok(applyCreateCommTopic({ ...emptyProgress(ds), replacedAt: gen }, { scenarioId: "travail", title: "新主题" }, { now: Date.now(), id: "ct-newgen001" })).p;
    handleStorageEvent({ key, newValue: JSON.stringify(later) });
    assert.ok(store.get().progress.customCommTopics?.["ct-newgen001"]);
  });
});
