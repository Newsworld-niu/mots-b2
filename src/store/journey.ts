import { canonicalJson } from "./custom-merge";
import { compactVocab } from "./daily";
import { isObj, sanitizeProgress, sanitizeSettings } from "./sanitize";
import { dayKey, progressKey, syncFavorites, WORD_ID, type Progress, type Settings, type State } from "./types";

// Store the chosen defaults, including missing dimensions that still inherit
// the old shared range. An effective plan has already resolved these choices.
export function dailyPreferences({
  dailyNew, dailyReviewCap, newScope, reviewScope, focusTopic, startLevel, studyDecks, studyPos, studyFamilies,
}: Settings) {
  return { dailyNew, dailyReviewCap, newScope, reviewScope, focusTopic, startLevel, studyDecks, studyPos, studyFamilies };
}

/** Only a lock holder publishes here. Legacy progress and settings keys remain mirrors,
 * so a suspended writer of either key cannot invalidate a successful commit. */
export const JOURNAL = "word-atlas:journeys";
interface Journal {
  heads: Record<string, unknown>;
  daily?: ReturnType<typeof dailyPreferences>;
  serial: number;
}

export function readJournal(raw: string | null): Journal {
  if (!raw) return { heads: {}, serial: 0 };
  const j: unknown = JSON.parse(raw);
  if (!isObj(j) || !isObj(j.heads) || typeof j.serial !== "number" || !Number.isSafeInteger(j.serial)) {
    throw new Error("今日计划记录无法读取，请先备份");
  }
  return { heads: j.heads, serial: j.serial, daily: isObj(j.daily) ? dailyPreferences(sanitizeSettings(j.daily)) : undefined };
}

export function restoredSettings(raw: unknown, journal: Journal) {
  const settings = sanitizeSettings(raw);
  if (journal.daily && (!isObj(raw) || raw.dailySerial !== journal.serial)) {
    return { ...settings, ...journal.daily };
  }
  return settings;
}

export function revision(p: Progress) {
  return p.journey?.revision ?? 0;
}

// Outside a lock, deletion/alias cleanup can derive a modified queue. Its
// revision must never outrank a concurrent lock holder, even at the same number.
const published = (p: Progress) => p.journey?.base ?? revision(p);

export function withRevision(previous: Progress, next: Progress, replace: boolean, derived = false): Progress {
  const generation = (previous.journey?.generation ?? 0) + Number(replace);
  return { ...next, journey: { generation, revision: revision(previous) + 1, ...(derived ? { base: published(previous) } : {}) } };
}

export function newerJourney(p: Progress, next: Progress) {
  return p.datasetId === next.datasetId && p.replacedAt === next.replacedAt &&
    (published(p) < published(next) || (published(p) === published(next) && revision(p) < revision(next)));
}

export function protectJourney(p: Progress, newer: Progress): Progress {
  if (!newerJourney(p, newer)) return p;
  const { cards, vocab, scoreHistory, session, today, journey, days, mistakes } = newer;
  return { ...p, cards, vocab, scoreHistory, session, today, journey, days, mistakes };
}

const isSame = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
const itemKey = (v: unknown) => typeof v === "string" ? v : isObj(v) && typeof v.id === "string" ? v.id : canonicalJson(v);

/** What changed from `base` to `edited`, put onto `onto`: key by key in a record, item by item in a list. A key both
 * sides changed keeps `onto`'s value, except inside a word's edits (`depth` 2), which are merged field by field. */
function replayValue(base: unknown, edited: unknown, onto: unknown, depth = 1): unknown {
  if (isSame(base, edited)) return onto;
  if (isSame(base, onto)) return edited;
  const sides = [base, edited, onto].filter(v => v !== undefined);
  if (!depth) return onto;
  if (sides.every(Array.isArray)) {
    const [before, after, current] = [base, edited, onto].map(v => new Map((Array.isArray(v) ? v : []).map(x => [itemKey(x), x])));
    const added = [...after.keys()].filter(k => !current.has(k));
    return [...added, ...current.keys()].map(k => replayValue(before.get(k), after.get(k), current.get(k), depth - 1)).filter(v => v !== undefined);
  }
  if (!sides.every(isObj)) return onto;
  const [before, after, current] = [base, edited, onto].map(v => isObj(v) ? v : {});
  return Object.fromEntries([...new Set([...Object.keys(current), ...Object.keys(after)])]
    .map(k => [k, replayValue(before[k], after[k], current[k], depth - 1)]).filter(([, v]) => v !== undefined));
}

/** Replay one writer's unrelated edits over a copy with a newer journey. The journey and the deck members stay
 * `onto`'s: protectJourney and rebaseMembership decide those. Texts and essays are united by their own merge. */
export function replayEdits(base: Progress, edited: Progress, onto: Progress): Progress {
  const { version, datasetId, replacedAt, cards, vocab, scoreHistory, session, today, journey, days, mistakes,
    decks, coreMigrated, bookmarks, hidden, suspendedLeeches, ...current } = onto;
  const before: Record<string, unknown> = { ...base };
  const after: Record<string, unknown> = { ...edited };
  const values: Record<string, unknown> = current;
  const replayed: Partial<Progress> = {};
  for (const key of new Set([...Object.keys(base), ...Object.keys(edited), ...Object.keys(current)])) {
    if (key in onto && !(key in current)) continue;
    Object.assign(replayed, { [key]: replayValue(before[key], after[key], values[key], key === "edits" ? 2 : 1) });
  }
  const typing = [...(replayed.typing ?? [])].sort((a, b) => a.at - b.at);
  return { ...replayed, typing, version, datasetId, replacedAt, cards, vocab, scoreHistory, session, today, journey, days, mistakes,
    decks, coreMigrated, bookmarks, hidden, suspendedLeeches, texts: edited.texts, essays: edited.essays };
}

/** A late flush may carry a bookmark or another unrelated edit. A queue cannot
 * be restored against the deck list from before the user chose its range.
 * Replay only this writer's membership edits over the committed deck list. */
export function rebaseMembership(base: Progress | undefined, local: Progress, disk: Progress) {
  const merge = (before: string[] = [], mine: string[] = [], theirs: string[] = []) => {
    if (!base) return theirs;
    if (canonicalJson(theirs) === canonicalJson(before)) return mine;
    const previous = new Set(before);
    const retained = new Set(mine);
    return [...new Set([...mine.filter(id => !previous.has(id)), ...theirs.filter(id => !previous.has(id) || retained.has(id))])];
  };
  const decks = new Map(disk.decks?.map(d => [d.id, d]));
  if (base) {
    const before = new Map(base.decks?.map(d => [d.id, d]));
    for (const deck of local.decks ?? []) {
      const prev = before.get(deck.id);
      before.delete(deck.id);
      const current = decks.get(deck.id);
      if (!prev) decks.set(deck.id, deck);
      else if (current && canonicalJson(prev) !== canonicalJson(deck)) {
        decks.set(deck.id, { ...deck, words: merge(prev.words, deck.words, current.words) });
      }
    }
    for (const id of before.keys()) decks.delete(id);
  }
  const hidden = merge(base?.hidden, local.hidden, disk.hidden);
  const suspendedLeeches = merge(base?.suspendedLeeches, local.suspendedLeeches, disk.suspendedLeeches);
  const members = syncFavorites({
    ...disk, decks: [...decks.values()], coreMigrated: disk.coreMigrated || local.coreMigrated,
    bookmarks: merge(base?.bookmarks, local.bookmarks, disk.bookmarks),
  });
  return {
    decks: members.decks?.length ? members.decks : undefined, coreMigrated: members.coreMigrated, bookmarks: members.bookmarks,
    hidden: hidden.length ? hidden : undefined, suspendedLeeches: suspendedLeeches.length ? suspendedLeeches : undefined,
  };
}

export function restoreJourney(p: Progress, journal: Journal): Progress {
  const raw = journal.heads[p.datasetId];
  if (!isObj(raw) || raw.datasetId !== p.datasetId || raw.replacedAt !== p.replacedAt || !isObj(raw.journey) ||
      typeof raw.journey.revision !== "number" || raw.journey.revision <= published(p)) return p;
  const head = sanitizeProgress(raw, p.datasetId, { replayHistory: true });
  const cards = { ...p.cards };
  if (Array.isArray(raw.patchDays)) {
    const days = { ...p.days };
    const vocab = { ...p.vocab };
    for (const day of raw.patchDays) {
      if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      if (head.days[day]) days[day] = head.days[day];
      else delete days[day];
      if (head.vocab?.[day]) vocab[day] = head.vocab[day];
      else delete vocab[day];
    }
    Object.assign(cards, head.cards);
    if (Array.isArray(raw.removed)) for (const id of raw.removed) {
      if (typeof id === "string" && WORD_ID.test(id)) delete cards[id];
    }
    return protectJourney(p, { ...head, cards, days, ...compactVocab({ vocab, scoreHistory: p.scoreHistory }) });
  }
  // Older journals were full snapshots with an implicit list of changed cards.
  for (const day of Object.values(head.vocab ?? {})) {
    for (const id of Object.keys(day.changes ?? {})) {
      if (head.cards[id]) cards[id] = head.cards[id];
      else delete cards[id];
    }
  }
  return protectJourney(p, { ...head, cards, ...compactVocab({ vocab: head.vocab, scoreHistory: p.scoreHistory }) });
}

/** Keep today's changes for late writers. Carry earlier dates only while an
 * unmirrored commit still owns them, even if a tab stayed open across midnight. */
function projection(p: Progress, pending: unknown, currentDay: string) {
  const touched = new Set([currentDay]);
  const ids = new Set<string>();
  const vocab: NonNullable<Progress["vocab"]> = {};
  if (isObj(pending) && pending.replacedAt === p.replacedAt) {
    const previous = sanitizeProgress(pending, p.datasetId, { replayHistory: true });
    const patch = Array.isArray(pending.patchDays) ? pending.patchDays :
      [...Object.keys(previous.days), ...Object.keys(previous.vocab ?? {})];
    for (const day of patch) if (typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day)) touched.add(day);
    // An unmirrored patch may be the only copy of a score that has since
    // aged out of the active window. Replay it through compaction on restore.
    for (const day of touched) if (day !== currentDay && previous.vocab?.[day]) vocab[day] = previous.vocab[day];
    for (const id of Object.keys(previous.cards)) ids.add(id);
    if (Array.isArray(pending.removed)) for (const id of pending.removed) {
      if (typeof id === "string" && WORD_ID.test(id)) ids.add(id);
    }
    for (const day of Object.values(previous.vocab ?? {})) {
      for (const id of Object.keys(day.changes ?? {})) ids.add(id);
    }
  }
  const days: Progress["days"] = {};
  for (const day of touched) {
    if (p.days[day]) days[day] = p.days[day];
    const record = p.vocab?.[day];
    if (record) {
      vocab[day] ??= record;
      for (const id of Object.keys(record.changes ?? {})) ids.add(id);
    }
  }
  const cards: Progress["cards"] = {};
  const removed: string[] = [];
  for (const id of ids) {
    if (p.cards[id]) cards[id] = p.cards[id];
    else removed.push(id);
  }
  const { version, datasetId, replacedAt, today, session, journey, mistakes } = p;
  return { version, datasetId, replacedAt, today, session, journey, days, vocab, mistakes, cards, removed, patchDays: [...touched] };
}

/** Only a durable mirror can acknowledge a head. A derived local revision
 * may have a higher number without containing the published transaction. */
function mirrored(id: string, head: unknown) {
  if (!isObj(head) || head.datasetId !== id || !isObj(head.journey) || typeof head.journey.revision !== "number") return false;
  const text = localStorage.getItem(progressKey(id));
  if (!text) return false;
  let disk: unknown;
  try {
    disk = JSON.parse(text);
  } catch (error) {
    console.warn("无法确认其他词库的副本，保留恢复记录", error);
    return false;
  }
  if (!isObj(disk) || disk.version !== 2 || disk.datasetId !== id) return false;
  if (typeof disk.replacedAt === "number" && disk.replacedAt > (Number(head.replacedAt) || 0)) return true;
  if (disk.replacedAt !== head.replacedAt || !isObj(disk.journey)) return false;
  const accepted = disk.journey.base ?? disk.journey.revision;
  return typeof accepted === "number" && accepted >= head.journey.revision;
}

export function publish(journal: Journal, p: Progress | undefined, defaults?: Settings) {
  const today = dayKey();
  const heads = Object.fromEntries(Object.entries(journal.heads).filter(([id, head]) => {
    // A fresh projection already includes today's whole patch, even on
    // partial writes. Avoid parsing a large progress mirror on every step.
    if (id === p?.datasetId && isObj(head) && Array.isArray(head.patchDays) &&
        head.patchDays.length === 1 && head.patchDays[0] === today) return false;
    return !mirrored(id, head);
  }));
  if (p) heads[p.datasetId] = projection(p, heads[p.datasetId], today);
  const next: Journal = {
    ...journal,
    heads,
    ...(defaults ? { daily: dailyPreferences(defaults), serial: journal.serial + 1 } : {}),
  };
  const text = JSON.stringify(next);
  localStorage.setItem(JOURNAL, text);
  return { journal: next, text };
}

export function captureJourney({ progress: p, settings }: State, epoch: number, serial: number) {
  const s = p.session;
  const step = s?.steps[s.index];
  return {
    epoch, dataset: p.datasetId, replaced: p.replacedAt, day: dayKey(),
    generation: p.journey?.generation ?? 0, revision: revision(p),
    session: s?.id, phase: canonicalJson([s?.index, step, s?.pending, s?.finished]),
    defaults: canonicalJson([serial, dailyPreferences(settings)]),
    route: typeof location === "undefined" ? "" : location.hash,
  };
}

export type JourneyGuard = ReturnType<typeof captureJourney>;
export type JourneyAction = "step" | "start" | "replace" | "adjust" | "defaults" | "resume";
export type JourneyResult = "ok" | "empty" | "conflict" | "failed" | "partial" | "unavailable";

export function matchesJourney(before: JourneyGuard, now: JourneyGuard, action: JourneyAction) {
  return before.dataset === now.dataset && before.replaced === now.replaced && before.day === now.day &&
    before.epoch === now.epoch && before.generation === now.generation && before.session === now.session && before.route === now.route &&
    (action === "step" || before.defaults === now.defaults) &&
    (action === "adjust" || (before.revision === now.revision && before.phase === now.phase));
}

/** A browser without a cross-context lock must not fall back to read/check/write.
 * Non-browser consumers (e.g. the in-memory store) have no competing browsing contexts. */
export async function exclusiveJourney<T>(run: () => T | Promise<T>): Promise<T | "unavailable"> {
  if (typeof navigator !== "undefined" && navigator.locks?.request) return navigator.locks.request(JOURNAL, async () => run());
  if (typeof Window === "undefined") return run();
  return "unavailable";
}
