import { useRef, useSyncExternalStore } from "react";
import { migrateAliases as migrateAliasesPure, type AliasMap } from "./aliases";
import { createBackupActions } from "./backup";
import { CUSTOM_EXPR_ID, CUSTOM_GRAM_ID } from "../lib/study-items-schema";
import { COMM_DECK_ID, parseCommCardLink } from "../lib/communication-schema";
import {
  canonicalJson,
  cleanupCommOrphans,
  cleanupCustomOrphans,
  customFieldValues,
  mergeCardStateDet,
  mergeCustomFields,
  mergeTabTombstones,
  purgeTombstonedCustomWords,
  withCustomFields,
} from "./custom-merge";
import { sanitizeProgress, sanitizeSettings } from "./sanitize";
import {
  SETTINGS_KEY,
  compactProgressForLocalStorage,
  emptyProgress,
  markTombstone,
  clearTombstone,
  progressKey,
  sanitizeTombstones,
  syncFavorites,
  type Deck,
  type Progress,
  type Settings,
  type State,
} from "./types";
import {
  getHeavy,
  getSnapshotIdb,
  listSnapshotsIdb,
  mergeHeavy,
  putHeavy,
  putSnapshotIdb,
  type PutHeavyOptions,
} from "./vault";

export * from "./types";
export * from "./sanitize";

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

let state: State = {
  progress: emptyProgress("word-atlas-open"),
  settings: sanitizeSettings(read(SETTINGS_KEY)),
  saveError: false,
};
const listeners = new Set<() => void>();
let saveTimer: number | undefined;
let maxSaveTimer: number | undefined;
let idleHandle: number | undefined;
/** Domain dirty flags: idle/settings-only updates never re-serialize full progress. */
let progressDirty = false;
let settingsDirty = false;
let heavyDirty = false;
/** Progress is written only after it has been read from storage for this dataset. */
let loadedId: string | null = null;
/** Datasets whose heavy fields (texts, essays) have been synced to IndexedDB fb2-vault. */
const vaultSynced = new Set<string>();
const vaultHydrating = new Map<string, Promise<void>>();
const vaultWriting = new Map<string, Promise<boolean>>();
const pendingClearAll = new Set<string>();
const pendingClearTexts = new Set<string>();
const pendingClearEssays = new Set<string>();
let storageSaveError = false;
let vaultSaveError = false;

const isDirty = () => progressDirty || settingsDirty || heavyDirty;

function markDirty(kind: "progress" | "settings" | "all" = "all") {
  if (kind === "settings") {
    settingsDirty = true;
    return;
  }
  if (kind === "progress") {
    progressDirty = true;
    return;
  }
  progressDirty = true;
  settingsDirty = true;
  heavyDirty = true;
}

function syncSaveError() {
  const next = storageSaveError || vaultSaveError;
  if (next !== state.saveError) {
    state = { ...state, saveError: next };
    emit();
  }
}

function queueHeavySave(p: Progress, opts?: PutHeavyOptions): Promise<boolean> {
  const prev = vaultWriting.get(p.datasetId) ?? Promise.resolve(true);
  const op = prev
    .catch(() => true)
    .then(() => putHeavy(p.datasetId, { texts: p.texts, essays: p.essays }, opts))
    .then((ok) => {
      if (ok) {
        vaultSynced.add(p.datasetId);
        vaultSaveError = false;
      } else {
        vaultSaveError = true;
      }
      syncSaveError();
      return ok;
    });
  vaultWriting.set(p.datasetId, op);
  return op;
}

async function hydrateVaultForDataset(datasetId: string): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  const existing = vaultHydrating.get(datasetId);
  if (existing) return existing;
  const task = (async () => {
    try {
      for (const key of listSnapshots(datasetId)) {
        const snap = read<Progress>(key);
        if (snap && (await putSnapshotIdb(key, sanitizeProgress(snap, datasetId)))) {
          try {
            localStorage.removeItem(key);
          } catch {
            /* ignore */
          }
        }
      }
      const idb = await getHeavy(datasetId);
      const cur = state.progress.datasetId === datasetId ? state.progress : null;
      if (!cur) return;
      const texts = mergeHeavy(cur.texts, idb?.texts, 60);
      const essays = mergeHeavy(cur.essays, idb?.essays, 40);
      const ok = await queueHeavySave({ ...cur, texts, essays });
      if (!ok) return;
      if (state.progress.datasetId === datasetId) {
        const changed = (texts?.length ?? 0) !== (state.progress.texts?.length ?? 0) || (essays?.length ?? 0) !== (state.progress.essays?.length ?? 0);
        if (changed) {
          state = {
            ...state,
            progress: {
              ...state.progress,
              ...(texts ? { texts } : {}),
              ...(essays ? { essays } : {}),
            },
          };
          emit();
        }
        write(progressKey(datasetId), compactProgressForLocalStorage(state.progress));
      }
    } finally {
      vaultHydrating.delete(datasetId);
    }
  })();
  vaultHydrating.set(datasetId, task);
  return task;
}

function emit() {
  listeners.forEach((l) => l());
}

function cancelScheduledSave() {
  if (typeof window === "undefined") return;
  if (saveTimer !== undefined) {
    window.clearTimeout(saveTimer);
    saveTimer = undefined;
  }
  if (maxSaveTimer !== undefined) {
    window.clearTimeout(maxSaveTimer);
    maxSaveTimer = undefined;
  }
  if (idleHandle !== undefined) {
    const cancelIdle = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    cancelIdle?.(idleHandle);
    idleHandle = undefined;
  }
}

function scheduleIdleFlush() {
  if (typeof window === "undefined") return;
  const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
  if (typeof ric === "function") {
    idleHandle = ric(() => {
      idleHandle = undefined;
      flush();
    }, { timeout: 100 });
  } else {
    flush();
  }
}

function scheduleSave(kind: "progress" | "settings") {
  if (kind === "settings") settingsDirty = true;
  else progressDirty = true;
  if (typeof window !== "undefined") {
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = undefined;
      scheduleIdleFlush();
    }, 250);
    if (maxSaveTimer === undefined) {
      maxSaveTimer = window.setTimeout(() => {
        maxSaveTimer = undefined;
        flush();
      }, 1200);
    }
  }
}

export function flush(opts?: { skipHeavy?: boolean }) {
  cancelScheduledSave();
  if (!isDirty()) return;
  const writeProgress = progressDirty || heavyDirty;
  const writeSettings = settingsDirty;
  const writeHeavy = heavyDirty;
  progressDirty = false;
  settingsDirty = false;
  heavyDirty = false;

  let progressOk = true;
  if (writeProgress && loadedId === state.progress.datasetId) {
    const p = state.progress;
    const clearAll = pendingClearAll.delete(p.datasetId);
    const clearTexts = pendingClearTexts.delete(p.datasetId);
    const clearEssays = pendingClearEssays.delete(p.datasetId);
    const shouldWriteHeavy =
      !opts?.skipHeavy &&
      (writeHeavy || vaultSaveError || !vaultSynced.has(p.datasetId) || clearAll || clearTexts || clearEssays);
    if (typeof indexedDB !== "undefined") {
      if (vaultSynced.has(p.datasetId) || clearAll || clearTexts || clearEssays) {
        if (shouldWriteHeavy) void queueHeavySave(p, { clear: clearAll, clearTexts, clearEssays });
        progressOk = write(progressKey(p.datasetId), compactProgressForLocalStorage(p));
      } else {
        progressOk = write(progressKey(p.datasetId), p);
        if (!progressOk) {
          if (!opts?.skipHeavy) void queueHeavySave(p);
          progressOk = write(progressKey(p.datasetId), compactProgressForLocalStorage(p));
        }
      }
    } else {
      progressOk = write(progressKey(p.datasetId), p);
    }
  }
  const settingsOk = writeSettings ? write(SETTINGS_KEY, state.settings) : true;
  storageSaveError = !(progressOk && settingsOk);
  syncSaveError();
}

/**
 * Another tab saved its progress: take it, but merge the learner's own grammar / expression / communication data with
 * this tab's (sets, custom points, overlay notes and drills, custom expressions, 交际 scenarios / topics / phrases /
 * notes and phrase → card links), so additions made in both tabs at once all
 * survive. Cards of custom points and expressions this tab created and the other tab has not seen are kept too.
 * Returns `incoming` itself when this tab adds nothing.
 */
export function mergeTabCustomData(prev: Progress, incoming: Progress): Progress {
  const tombstones = sanitizeTombstones(mergeTabTombstones(prev.tombstones, incoming.tombstones));
  const { tombstones: _oldTombs, ...incomingRest } = incoming;
  void _oldTombs;
  const fields = mergeCustomFields(prev, incoming, tombstones);
  let next: Progress = withCustomFields({ ...incomingRest, ...(tombstones ? { tombstones } : {}) }, fields);
  const carryCards = (
    mine: Record<string, Progress["cards"][string]> | undefined,
    theirs: Record<string, Progress["cards"][string]> | undefined,
    own: (k: string) => boolean,
  ) => {
    let out = theirs;
    for (const [k, v] of Object.entries(mine ?? {})) {
      if (!own(k)) continue;
      const existing = out?.[k];
      const merged = existing ? mergeCardStateDet(v, existing) : v;
      if (merged !== existing) out = { ...(out ?? {}), [k]: merged };
    }
    return out;
  };
  const carryGramTags = (
    mine: Progress["gramTags"],
    theirs: Progress["gramTags"],
    own: (k: string) => boolean,
  ) => {
    let out = theirs;
    for (const [k, v] of Object.entries(mine ?? {})) {
      if (!own(k)) continue;
      const existing = out?.[k];
      if (!existing) {
        out = { ...(out ?? {}), [k]: v };
      } else if (v.n > existing.n || v.w > existing.w) {
        out = { ...(out ?? {}), [k]: { n: Math.max(v.n, existing.n), w: Math.max(v.w, existing.w) } };
      }
    }
    return out;
  };
  const customPoint = (k: string) => CUSTOM_GRAM_ID.test(k.split(/[|:]/)[0]) && !!fields.customGrammar?.[k.split(/[|:]/)[0]];
  const gram = carryCards(prev.gram, next.gram, customPoint);
  const gramTags = carryGramTags(prev.gramTags, next.gramTags, customPoint);
  const expr = carryCards(prev.expr, next.expr, (k) => CUSTOM_EXPR_ID.test(k) && !!fields.customExpr?.[k]);
  if (gram !== next.gram || gramTags !== next.gramTags || expr !== next.expr) next = { ...next, gram, gramTags, expr };
  next = carryCommCards(prev, incoming, next, tombstones, carryCards);
  // own word cards deleted in either tab go everywhere (an older copy from the other tab never revives them)
  next = purgeTombstonedCustomWords(cleanupCustomOrphans(next));
  const compared = (p: Progress) =>
    canonicalJson([
      ...customFieldValues(p),
      p.tombstones,
      p.gram,
      p.gramTags,
      p.expr,
      p.gramSkip,
      p.essayNotes,
      p.custom,
      p.decks,
      p.cards,
      p.bookmarks,
      p.mistakes,
      p.dictFavs,
      p.session,
    ]);
  return compared(incoming) === compared(next) ? incoming : next;
}

/**
 * Cross-tab: word cards this tab made (a phrase put into the deck "交际表达") that the other tab has not seen yet. Without
 * this, the other tab's older copy would drop the new card, its review record, its place in "交际表达" and its note,
 * and then the phrase → card link with them. Kept: the custom words this tab holds that the other copy lacks and no
 * tombstone deleted (with their cards), and the members of this tab's "交际表达" the other copy has not seen — the whole
 * deck when the other copy has none (and did not delete it), else the words this tab added: the carried cards and the
 * cards of phrase links the other copy lacks and the merge kept (a link the other tab deleted or unbound by changing the
 * phrase's French brings nothing back). A word the other tab took out of the deck stays out.
 */
function carryCommCards(
  prev: Progress,
  incoming: Progress,
  next: Progress,
  tombstones: Record<string, number> | undefined,
  carryCards: (
    mine: Record<string, Progress["cards"][string]> | undefined,
    theirs: Record<string, Progress["cards"][string]> | undefined,
    own: (k: string) => boolean,
  ) => Record<string, Progress["cards"][string]> | undefined,
): Progress {
  const deletedAfter = (key: string, at: number) => {
    const td = tombstones?.[key];
    return typeof td === "number" && td > at;
  };
  const carried = new Set<string>();
  let custom = next.custom;
  for (const [id, w] of Object.entries(prev.custom ?? {})) {
    if (incoming.custom?.[id] || deletedAfter(`custom:${id}`, w.created)) continue;
    carried.add(id);
    custom = { ...(custom ?? {}), [id]: w };
  }
  let out = next;
  if (carried.size) {
    const cards = carryCards(prev.cards, next.cards, (k) => carried.has(k)) ?? next.cards;
    out = { ...out, custom, cards };
  }
  // links the merge left dead (phrase / topic / scenario deleted, French changed, card gone) go before they are read
  out = cleanupCommOrphans(out);
  // each side's copy of 交际表达 counts only when no tombstone deleted it after it was made
  const deckTomb = `deck:${COMM_DECK_ID}`;
  const decks = out.decks ?? [];
  const mine = prev.decks?.find((d) => d.id === COMM_DECK_ID);
  const theirs = decks.find((d) => d.id === COMM_DECK_ID);
  const mineAlive = !!mine && !deletedAfter(deckTomb, mine.created);
  const theirsAlive = !!theirs && !deletedAfter(deckTomb, theirs.created);
  const others = () => decks.filter((d) => d.id !== COMM_DECK_ID);
  if (!mineAlive && !theirsAlive) return theirs ? { ...out, decks: others() } : out;
  if (!theirsAlive) return { ...out, decks: [...others(), mine!] };
  if (!mineAlive) return out;
  const wordDeleted = (w: string) => {
    if (!/^u-/.test(w)) return false;
    const td = tombstones?.[`custom:${w}`];
    if (typeof td !== "number") return false;
    const word = out.custom?.[w] ?? prev.custom?.[w];
    return word ? td > word.created : td > 0;
  };
  const unseenLinks = new Set<string>();
  for (const [phrase, raw] of Object.entries(prev.commCardLinks ?? {})) {
    // only a link that survived the merge and that the other copy has not seen brings its card back into the deck
    if (out.commCardLinks?.[phrase] !== raw || incoming.commCardLinks?.[phrase] === raw) continue;
    const link = parseCommCardLink(raw);
    if (link && !wordDeleted(link.wordId)) unseenLinks.add(link.wordId);
  }
  const own = mine!;
  const their = theirs!;
  const add = own.words.filter((w) => !their.words.includes(w) && (carried.has(w) || unseenLinks.has(w)));
  const created = Math.max(own.created, their.created);
  if (!add.length && created === their.created) return out;
  const merged: Deck = { ...their, created, words: [...their.words, ...add] };
  for (const w of add) {
    if (own.note?.[w]) merged.note = { ...(merged.note ?? {}), [w]: own.note[w] };
    if (own.sense?.[w] !== undefined) merged.sense = { ...(merged.sense ?? {}), [w]: own.sense[w] };
  }
  return { ...out, decks: decks.map((d) => (d.id === COMM_DECK_ID ? merged : d)) };
}

export function handleStorageEvent(e: { key: string | null; newValue: string | null }): void {
  if (!e.newValue) return;
  try {
    if (e.key === SETTINGS_KEY) {
      state = { ...state, settings: sanitizeSettings(JSON.parse(e.newValue)) };
    } else if (e.key === progressKey(state.progress.datasetId)) {
      const prev = state.progress;
      const incoming = sanitizeProgress(JSON.parse(e.newValue), prev.datasetId);
      if ((incoming.replacedAt ?? 0) > (prev.replacedAt ?? 0)) {
        cancelScheduledSave();
        progressDirty = false;
        heavyDirty = false;
        state = { ...state, progress: syncFavorites(incoming) };
        emit();
        if (typeof indexedDB !== "undefined") void hydrateVaultForDataset(prev.datasetId);
        return;
      }
      if ((prev.replacedAt ?? 0) > (incoming.replacedAt ?? 0)) {
        // this tab replaced the whole progress (reset, import, snapshot restore) after the copy the other tab just
        // wrote was made: that copy is from before the replace, so nothing of it is taken (the old data would come
        // back and the replace generation would go backwards). Write this tab's copy back at once so both tabs and
        // the storage settle on the replaced data.
        if (loadedId === prev.datasetId) {
          progressDirty = true;
          flush();
        }
        return;
      }
      const texts = incoming.texts?.length ? mergeHeavy(incoming.texts, prev.texts, 60) : prev.texts;
      const essays = incoming.essays?.length ? mergeHeavy(incoming.essays, prev.essays, 40) : prev.essays;
      const merged = mergeTabCustomData(prev, incoming);
      state = {
        ...state,
        progress: syncFavorites({
          ...merged,
          ...(texts?.length ? { texts } : {}),
          ...(essays?.length ? { essays } : {}),
        }),
      };
      emit();
      // this tab held changes the other tab had not seen yet: write the merged copy so both tabs settle on it
      if (merged !== incoming && loadedId === prev.datasetId) scheduleSave("progress");
      if (typeof indexedDB !== "undefined") void hydrateVaultForDataset(prev.datasetId);
      return;
    } else {
      return;
    }
    emit();
  } catch {
    /* ignore malformed writes */
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => flush());
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => document.visibilityState === "hidden" && flush());
  }
  window.addEventListener("storage", handleStorageEvent);
}

/* ---------- alias migration with snapshots ---------- */

export const listSnapshots = (datasetId: string) =>
  typeof localStorage === "undefined"
    ? []
    : Object.keys(localStorage)
        .filter((k) => k.startsWith(`word-atlas:snapshot:${datasetId}:`))
        .sort();

export async function listSnapshotsAsync(datasetId: string): Promise<string[]> {
  const idb = await listSnapshotsIdb(datasetId);
  return [...new Set([...listSnapshots(datasetId), ...idb])].sort();
}

/** Keep the five newest snapshots; write to IndexedDB when available to spare localStorage quota. */
function writeSnapshot(p: Progress): string {
  const key = `word-atlas:snapshot:${p.datasetId}:${Date.now()}`;
  if (typeof indexedDB !== "undefined") {
    void putSnapshotIdb(key, p);
    return key;
  }
  write(key, p);
  const keys = listSnapshots(p.datasetId);
  for (const k of keys.slice(0, Math.max(0, keys.length - 5))) localStorage.removeItem(k);
  return key;
}

export const store = {
  get: () => state,
  /** Move alias records onto their primary ids. Saves a snapshot first; changes nothing when already migrated. */
  migrateAliases(aliases: AliasMap) {
    const { progress, report } = migrateAliasesPure(state.progress, aliases);
    if (!report.changed) return { ...report, snapshot: null as string | null };
    const snapshot = writeSnapshot(state.progress);
    state = { ...state, progress: syncFavorites(progress) };
    markDirty("all");
    emit();
    flush();
    return { ...report, snapshot };
  },
  /** Replace the current progress with a snapshot taken earlier (keeps everything else). */
  restoreSnapshot(key: string): boolean {
    const raw = read<Progress>(key);
    if (!raw) return false;
    const prevReplaced = state.progress.replacedAt ?? 0;
    const restored = sanitizeProgress(raw, state.progress.datasetId);
    state = { ...state, progress: { ...restored, replacedAt: Math.max(Date.now(), prevReplaced + 1) } };
    markDirty("all");
    emit();
    flush();
    return true;
  },
  async restoreSnapshotAsync(key: string): Promise<boolean> {
    const raw = (await getSnapshotIdb(key)) ?? read<Progress>(key);
    if (!raw) return false;
    const prevReplaced = state.progress.replacedAt ?? 0;
    const restored = sanitizeProgress(raw, state.progress.datasetId);
    state = { ...state, progress: { ...restored, replacedAt: Math.max(Date.now(), prevReplaced + 1) } };
    markDirty("all");
    emit();
    flush();
    return true;
  },
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  useDataset(datasetId: string) {
    flush();
    state = { ...state, progress: sanitizeProgress(read(progressKey(datasetId)), datasetId) };
    loadedId = datasetId;
    emit();
    void hydrateVaultForDataset(datasetId);
  },
  progress(fn: (p: Progress) => Progress) {
    const prev = state.progress;
    const next = syncFavorites(fn(prev));
    if (prev.texts !== next.texts || prev.essays !== next.essays) heavyDirty = true;
    if (prev.texts?.length && !next.texts?.length) {
      pendingClearTexts.add(next.datasetId);
      heavyDirty = true;
    }
    if (next.texts?.length) pendingClearTexts.delete(next.datasetId);
    if (prev.essays?.length && !next.essays?.length) {
      pendingClearEssays.add(next.datasetId);
      heavyDirty = true;
    }
    if (next.essays?.length) pendingClearEssays.delete(next.datasetId);
    state = { ...state, progress: next };
    emit();
    scheduleSave("progress");
  },
  settings(patch: Partial<Settings>) {
    state = { ...state, settings: { ...state.settings, ...patch } };
    emit();
    scheduleSave("settings");
  },
};

export function shallowEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
    return true;
  }
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i++) {
    const k = keysA[i];
    if (!Object.prototype.hasOwnProperty.call(b, k) || !Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) {
      return false;
    }
  }
  return true;
}

export function useStore<T>(select: (s: State) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(state), () => select(state));
}

/**
 * Subscribe to a derived slice object/tuple without re-rendering when unselected store branches change.
 * Caches the previous snapshot in a ref so React 19 useSyncExternalStore receives a referentially stable value.
 */
export function useStoreShallow<T>(select: (s: State) => T): T {
  const cacheRef = useRef<{ has: boolean; val: T }>({ has: false, val: undefined as T });
  const getSnapshot = () => {
    const next = select(state);
    if (cacheRef.current.has && shallowEqual(cacheRef.current.val, next)) {
      return cacheRef.current.val;
    }
    cacheRef.current = { has: true, val: next };
    return next;
  };
  return useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}

export function toggleBookmark(id: string) {
  store.progress((p) => {
    const removing = p.bookmarks.includes(id);
    const next: Progress = {
      ...p,
      bookmarks: removing ? p.bookmarks.filter((x) => x !== id) : [id, ...p.bookmarks],
    };
    return removing ? markTombstone(next, `bookmark:${id}`) : clearTombstone(next, `bookmark:${id}`);
  });
}

/* ---------- backup & reset ---------- */

const backupActions = createBackupActions({
  getState: () => state,
  setState: (next) => {
    state = next;
  },
  updateSettings: (patch) => store.settings(patch),
  flush,
  emit,
  markDirty,
  hydrateVault: hydrateVaultForDataset,
  waitHeavyWrite: (id) => vaultWriting.get(id),
  queueHeavySave,
});

export const markBackupExported = backupActions.markBackupExported;
export const exportBackup = backupActions.exportBackup;
export const exportBackupAsync = backupActions.exportBackupAsync;
export const importBackup = backupActions.importBackup;
export const importBackupAsync = backupActions.importBackupAsync;

export function resetProgress() {
  const id = state.progress.datasetId;
  const prevReplaced = state.progress.replacedAt ?? 0;
  state = { ...state, progress: { ...emptyProgress(id), replacedAt: Math.max(Date.now(), prevReplaced + 1) } };
  pendingClearAll.add(id);
  if (typeof indexedDB !== "undefined") void queueHeavySave(state.progress, { clear: true });
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem("fb2.mock.v1");
      localStorage.removeItem("fb2.mock.last.v1");
    } catch {
      /* ignore quota or private mode storage errors */
    }
  }
  emit();
  markDirty("all");
  flush({ skipHeavy: true });
}
