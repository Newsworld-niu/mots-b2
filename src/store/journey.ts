import { canonicalJson } from "./custom-merge";
import { isObj, sanitizeProgress, sanitizeSettings } from "./sanitize";
import { dayKey, syncFavorites, type Progress, type Settings, type State } from "./types";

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
  const { cards, vocab, session, today, journey, days, mistakes } = newer;
  return { ...p, cards, vocab, session, today, journey, days, mistakes };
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
    decks: members.decks, coreMigrated: members.coreMigrated, bookmarks: members.bookmarks,
    hidden: hidden.length ? hidden : undefined, suspendedLeeches: suspendedLeeches.length ? suspendedLeeches : undefined,
  };
}

export function restoreJourney(p: Progress, journal: Journal): Progress {
  const raw = journal.heads[p.datasetId];
  if (!isObj(raw) || raw.datasetId !== p.datasetId || raw.replacedAt !== p.replacedAt || !isObj(raw.journey) ||
      typeof raw.journey.revision !== "number" || raw.journey.revision <= published(p)) return p;
  const head = sanitizeProgress(raw, p.datasetId);
  const cards = { ...p.cards };
  for (const day of Object.values(head.vocab ?? {})) {
    for (const id of Object.keys(day.changes ?? {})) {
      if (head.cards[id]) cards[id] = head.cards[id];
      else delete cards[id];
    }
  }
  return protectJourney(p, { ...head, cards });
}

/** Store only affected schedules. A later undo may require restoring an earlier card or
 * removing it completely. An unchanged old card is still owned by the normal mirror. */
function projection(p: Progress) {
  const cards: Progress["cards"] = {};
  for (const day of Object.values(p.vocab ?? {})) {
    for (const id of Object.keys(day.changes ?? {})) if (p.cards[id]) cards[id] = p.cards[id];
  }
  const { version, datasetId, replacedAt, today, session, journey, days, vocab, mistakes } = p;
  return { version, datasetId, replacedAt, today, session, journey, days, vocab, mistakes, cards };
}

export function publish(journal: Journal, p: Progress | undefined, defaults?: Settings) {
  const next: Journal = {
    ...journal,
    heads: p ? { ...journal.heads, [p.datasetId]: projection(p) } : journal.heads,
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
