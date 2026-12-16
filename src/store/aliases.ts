/**
 * Alias migration: a duplicate word id (alias) is pointed at its primary entry.
 * Rules (chosen so that no learning history is added up or silently discarded):
 *  - only alias record        → moved to the primary id
 *  - only primary record      → unchanged
 *  - both records             → the primary record is kept as it is; the alias record is archived
 *                               in progress.aliasArchive (recoverable), NOT merged: reps are not added,
 *                               stability is not raised to the higher of the two
 *  - bookmarks, mistakes, unfinished session steps are re-pointed to the primary id (de-duplicated)
 *  - running it again changes nothing (idempotent): no alias ids are left to move
 */
import { rememberToday } from "./daily";
import type { CardState } from "./srs";
import type { ActiveSession, Progress } from "./store";

export type AliasMap = Record<string, string>;
export interface AliasReport {
  moved: string[];
  conflicts: { alias: string; primary: string }[];
  bookmarksRepointed: number;
  mistakesRepointed: number;
  changed: boolean;
}

/** Follow alias → primary links (a few hops at most; a cycle stops at the current id). */
export function resolveAlias(id: string, aliases: AliasMap): string {
  let cur = id;
  for (let i = 0; i < 5 && aliases[cur]; i++) cur = aliases[cur];
  return cur;
}

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

export function migrateAliases(p: Progress, aliases: AliasMap): { progress: Progress; report: AliasReport } {
  const report: AliasReport = { moved: [], conflicts: [], bookmarksRepointed: 0, mistakesRepointed: 0, changed: false };
  const map = (id: string) => resolveAlias(id, aliases);
  const cards: Record<string, CardState> = { ...p.cards };
  const archive: Record<string, CardState> = { ...(p.aliasArchive ?? {}) };
  for (const alias of Object.keys(aliases)) {
    const primary = map(alias);
    if (primary === alias) continue;
    const card = cards[alias];
    if (card) {
      if (!cards[primary]) {
        cards[primary] = card;
        report.moved.push(`${alias}→${primary}`);
      } else {
        archive[alias] = card; // both sides have a record: keep the primary, archive the alias untouched
        report.conflicts.push({ alias, primary });
      }
      delete cards[alias];
      report.changed = true;
    }
  }
  const bookmarks = uniq(p.bookmarks.map(map));
  report.bookmarksRepointed = p.bookmarks.filter((x) => map(x) !== x).length;
  const mistakes = uniq(p.mistakes.map(map));
  report.mistakesRepointed = p.mistakes.filter((x) => map(x) !== x).length;
  const withFacts = report.changed ? rememberToday(p) : p;
  const vocab = withFacts.vocab && Object.fromEntries(Object.entries(withFacts.vocab).map(([day, record]) => {
    const words: typeof record.words = {};
    const changes: NonNullable<typeof record.changes> = {};
    for (const [id, kind] of Object.entries(record.words)) {
      const key = map(id);
      if (!words[key] || id === key) words[key] = kind;
    }
    for (const [id, change] of Object.entries(record.changes ?? {})) {
      const key = map(id);
      if (!changes[key] || changes[key].at < change.at) changes[key] = change;
    }
    return [day, { ...record, words, ...(record.changes ? { changes } : {}) }];
  }));
  const mapScope = <T extends { studyFamilies: string[] | null }>(scope: T) =>
    scope.studyFamilies ? { ...scope, studyFamilies: uniq(scope.studyFamilies.map(map)) } : scope;
  const today = p.today && { ...p.today, newScope: mapScope(p.today.newScope), reviewScope: mapScope(p.today.reviewScope) };
  const suspendedLeeches = p.suspendedLeeches && uniq(p.suspendedLeeches.map(map));
  let session: ActiveSession | null = p.session;
  if (session) {
    const graded: Record<string, ActiveSession["graded"][string]> = { ...session.graded };
    for (const k of Object.keys(session.graded)) {
      const n = map(k);
      if (n !== k) {
        if (!(n in graded)) graded[n] = graded[k];
        delete graded[k];
      }
    }
    const steps: ActiveSession["steps"] = [];
    let index = session.index;
    for (const [i, st] of session.steps.entries()) {
      if (st.kind === "pairing") {
        const ids = uniq(st.ids.map(map));
        if (ids.length >= 2) steps.push({ ...st, id: ids[0], ids, ...(st.matched ? { matched: uniq(st.matched.map(map)) } : {}) });
        else if (i < session.index) index--;
      } else {
        steps.push({ ...st, id: map(st.id), ...("options" in st && st.options ? { options: uniq(st.options.map(map)) } : {}) });
      }
    }
    const newIds = uniq(session.newIds.map(map));
    const fresh = new Set(newIds);
    session = steps.length ? {
      ...session, steps, index,
      ...(session.unknown ? { unknown: uniq(session.unknown.map(map)) } : {}),
      graded,
      newIds,
      reviewIds: uniq(session.reviewIds.map(map)).filter(id => !fresh.has(id)),
    } : null;
  }
  // decks and the initial deck's hidden list follow their words to the primary id, like the cards
  const remapKeys = <T,>(rec: Record<string, T> | undefined) => {
    if (!rec) return rec;
    const outRec: Record<string, T> = {};
    for (const [k, v] of Object.entries(rec)) if (!(map(k) in outRec) || map(k) === k) outRec[map(k)] = v;
    return outRec;
  };
  const decks = p.decks?.map((d) => ({
    ...d,
    words: uniq(d.words.map(map)),
    ...(d.sense ? { sense: remapKeys(d.sense) } : {}),
    ...(d.note ? { note: remapKeys(d.note) } : {}),
  }));
  const hidden = p.hidden ? uniq(p.hidden.map(map)) : undefined;
  const edits = remapKeys(p.edits);
  const changedLists =
    bookmarks.join() !== p.bookmarks.join() ||
    mistakes.join() !== p.mistakes.join() ||
    (session !== p.session && JSON.stringify(session) !== JSON.stringify(p.session)) ||
    JSON.stringify(decks) !== JSON.stringify(p.decks) ||
    (hidden ?? []).join() !== (p.hidden ?? []).join() ||
    JSON.stringify(vocab) !== JSON.stringify(p.vocab) ||
    JSON.stringify(today) !== JSON.stringify(p.today) ||
    suspendedLeeches?.join() !== p.suspendedLeeches?.join() ||
    JSON.stringify(edits) !== JSON.stringify(p.edits);
  report.changed = report.changed || changedLists;
  if (!report.changed) return { progress: p, report };
  const next: Progress = {
    ...p,
    cards,
    ...(vocab ? { vocab } : {}),
    ...(today ? { today } : {}),
    ...(suspendedLeeches ? { suspendedLeeches } : {}),
    bookmarks,
    mistakes,
    session,
    ...(decks ? { decks } : {}),
    ...(hidden ? { hidden } : {}),
    ...(edits ? { edits } : {}),
    aliasArchive: Object.keys(archive).length ? archive : p.aliasArchive,
    aliasMigratedAt: Date.now(),
  };
  return { progress: next, report };
}
