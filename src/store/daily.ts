import { CORE_DECK, dayKey, MAX_DAILY_NEW, type ArchivedScore, type DailyPlan, type Progress, type Settings, type WordChange, type WordDay, type WordScope } from "./types";

type History = Pick<Progress, "cards" | "days" | "vocab"> & Partial<Pick<Progress, "session">>;

// Reserve < 8% of a 5 Mi-character mirror for historical reconciliation:
// roughly 70 days at 100 short ids/day, plus a separate budget for undos.
// Evict oldest evidence by volume, never by offline duration. Beyond the
// window only matching card.last can prove a score; never guess from totals.
export const SCORE_BUDGET = 256 * 1024;
const UNDO_BUDGET = 128 * 1024;

function boundedDays<T>(rows: Record<string, T>, budget: number) {
  const kept: Record<string, T> = {};
  let used = 2;
  for (const day of Object.keys(rows).sort().reverse()) {
    const row = rows[day];
    used += day.length + 4 + JSON.stringify(row).length;
    if (used > budget) break;
    kept[day] = row;
  }
  return Object.keys(kept).length ? kept : undefined;
}

export function boundScores(history: NonNullable<Progress["scoreHistory"]>) {
  return boundedDays(history, SCORE_BUDGET);
}

// Keep neighbouring dates intact for devices on opposite sides of midnight.
// Old positive scores need their identity and delta, independent of card.last.
export function compactVocab({ vocab, scoreHistory }: Pick<Progress, "vocab" | "scoreHistory">, today = dayKey()) {
  if (!vocab) return { vocab, scoreHistory };
  const now = Date.parse(today);
  const kept: NonNullable<Progress["vocab"]> = {};
  const undos: NonNullable<Progress["vocab"]> = {};
  const scores = { ...scoreHistory };
  let changed = false;
  for (const [day, record] of Object.entries(vocab)) {
    if (Math.abs(Date.parse(day) - now) <= 86400000) {
      kept[day] = record;
      continue;
    }
    const revoked: Record<string, WordChange> = {};
    const archived: Record<string, ArchivedScore> = { ...scores[day] };
    for (const [id, change] of Object.entries(record.changes ?? {})) {
      const { at, attempt, contribution } = change;
      if (change.undone) {
        revoked[id] = change;
        if (archived[id]?.[0] === attempt) {
          delete archived[id];
          changed = true;
        }
      } else if (contribution) {
        const { n, c, t } = contribution;
        archived[id] = at === attempt ? [attempt, n, c, t] : [attempt, n, c, t, at];
        changed = true;
      }
    }
    if (Object.keys(archived).length) scores[day] = archived;
    else delete scores[day];
    if (Object.keys(revoked).length) undos[day] = { words: {}, unidentified: 0, changes: revoked };
  }
  Object.assign(kept, boundedDays(undos, UNDO_BUDGET));
  return { vocab: Object.keys(kept).length ? kept : undefined, scoreHistory: changed ? boundScores(scores) : scoreHistory };
}

export const scopeOf = (s: Settings, side: "newScope" | "reviewScope"): WordScope => {
  const scope = s[side];
  return {
    studyDecks: scope?.studyDecks === undefined ? s.studyDecks ?? null : scope.studyDecks,
    studyPos: scope?.studyPos === undefined ? s.studyPos ?? null : scope.studyPos,
    studyFamilies: scope?.studyFamilies === undefined ? s.studyFamilies ?? null : scope.studyFamilies,
  };
};

export function dailyDefaults(s: Settings, day = dayKey()): DailyPlan {
  return {
    day,
    dailyNew: s.dailyNew,
    dailyReviewCap: s.dailyReviewCap ?? null,
    newScope: scopeOf(s, "newScope"),
    reviewScope: scopeOf(s, "reviewScope"),
    focusTopic: s.focusTopic ?? null,
    startLevel: s.startLevel,
    mode: "both",
  };
}

export function asDefaults({ dailyNew, dailyReviewCap, newScope, reviewScope, focusTopic, startLevel }: DailyPlan) {
  return { dailyNew, dailyReviewCap, newScope, reviewScope, focusTopic, startLevel };
}

/** Migrate on the first mutation, before a score can overwrite last or a deletion can remove it.
 * r includes notes and repeated attempts. Only n provides a reliable lower bound. */
export function wordDay(p: History, day = dayKey()): WordDay {
  const recorded = p.vocab?.[day];
  if (recorded) return recorded;
  const words: WordDay["words"] = Object.create(null);
  const midnight = new Date(day + "T00:00:00");
  const first = midnight.getTime();
  const end = midnight.setDate(midnight.getDate() + 1);
  let fresh = 0;
  for (const [id, c] of Object.entries(p.cards)) {
    if (c.seen >= first && c.seen < end) {
      words[id] = "new";
      fresh++;
    } else if (c.seen < first && c.last !== undefined && c.last >= first && c.last < end) {
      words[id] = "review";
    }
  }
  const session = p.session;
  if (session && session.started >= first && session.started < end) {
    const newIds = new Set(session.newIds);
    const reviewIds = new Set(session.reviewIds);
    for (const id of Object.keys(session.graded)) {
      if (words[id]) continue;
      if (newIds.has(id) && !reviewIds.has(id)) {
        words[id] = "new";
        fresh++;
      } else if (reviewIds.has(id) && !newIds.has(id)) words[id] = "review";
    }
  }
  return { words, unidentified: Math.max(0, (p.days[day]?.n ?? 0) - fresh) };
}

export function rememberToday<P extends Progress>(p: P): P {
  const day = dayKey();
  if (p.vocab?.[day]) return p;
  const record = wordDay(p, day);
  return Object.keys(record.words).length || record.unidentified
    ? { ...p, ...compactVocab({ ...p, vocab: { ...p.vocab, [day]: record } }, day) }
    : p;
}

/** Materialize list-only evidence before a legacy session is detached or omitted from a backup. */
export function preserveLegacyScores(p: Progress): Progress {
  return p.session && !p.session.source && Object.keys(p.session.graded).length ? rememberToday(p) : p;
}

export function counts(record: WordDay) {
  let learned = record.unidentified, reviewed = 0;
  for (const kind of Object.values(record.words)) {
    if (kind === "new") learned++;
    else reviewed++;
  }
  return { learned, reviewed };
}

export function changeWord(
  p: Progress, day: string, id: string, kind: "new" | "review" | undefined, at: number, change: Omit<WordChange, "at">,
): Progress {
  const before = wordDay(p, day);
  const words = { ...before.words };
  if (kind) words[id] = kind;
  else delete words[id];
  const stamp = Math.max(at, (before.changes?.[id]?.at ?? 0) + 1);
  const changes = { ...before.changes, [id]: { at: stamp, ...change } };
  const vocab = { ...p.vocab, [day]: { ...before, words, changes } };
  return { ...p, ...compactVocab({ vocab, scoreHistory: p.scoreHistory }, day) };
}

export function effectivePlan(p: History & Pick<Progress, "today">, s: Settings, day = dayKey()): DailyPlan {
  if (p.today?.day === day) return p.today;
  const plan = dailyDefaults(s, day);
  const session = p.session;
  if (!session || session.source || dayKey(new Date(session.started)) !== day) return plan;
  // Before plans were stored, infer the workload from the unfinished distinct members.
  const record = wordDay(p, day);
  const { learned, reviewed } = counts(record);
  const outstanding = (ids: string[]) => new Set(ids.filter(id => !record.words[id] && !(id in session.graded))).size;
  return { ...plan, dailyNew: learned + outstanding(session.newIds), dailyReviewCap: reviewed + outstanding(session.reviewIds) };
}

/** Once a completed legacy session is dismissed its list is no longer available
 * to infer the same-day total. Never fill in a different day or a self-selected task. */
export function legacyCompletion(p: Progress, s: Settings) {
  const session = p.session;
  const day = dayKey();
  if (!session || session.source || p.today?.day === day || dayKey(new Date(session.started)) !== day ||
      (!session.finished && session.index < session.steps.length)) return;
  const plan = effectivePlan(p, s, day);
  const tooLarge = plan.dailyNew > MAX_DAILY_NEW || (plan.dailyReviewCap ?? 0) > 300;
  return { plan, tooLarge };
}

/** A deck edit or suspension can invalidate a previously built daily queue.
 * Only remove future work. Keep introductions, existing feedback and grades
 * for a later explicit replan. Legacy and hand-picked lists have no such scope. */
export function pruneDailyQueue(p: Progress): Progress {
  const { session: s, today } = p;
  if (!today || !s || s.source !== "daily" || s.finished || s.index >= s.steps.length ||
      dayKey(new Date(s.started)) !== today.day) return p;
  const excluded = new Set(p.suspendedLeeches);
  const hidden = new Set(p.hidden);
  function restrict(ids: string[], { studyDecks }: WordScope) {
    const core = !p.coreMigrated && (!studyDecks || studyDecks.includes(CORE_DECK));
    const unseen = new Set(ids.filter(id => !core || id.startsWith("u-") || hidden.has(id)));
    for (const d of p.decks ?? []) {
      if (!unseen.size) break;
      if (!studyDecks || studyDecks.includes(d.id)) for (const id of d.words) unseen.delete(id);
    }
    for (const id of unseen) excluded.add(id);
  }
  restrict(s.newIds, today.newScope);
  restrict(s.reviewIds, today.reviewScope);
  if (!excluded.size) return p;
  const start = s.index + Number(!!s.pending);
  const tail = s.steps.slice(start).filter(step => step.kind === "pairing"
    ? step.ids.every(id => !excluded.has(id)) : !excluded.has(step.id));
  if (start + tail.length === s.steps.length) return p;
  const steps = [...s.steps.slice(0, start), ...tail];
  const keep = (id: string) => id in s.graded || !excluded.has(id);
  const session = steps.length ? {
    ...s, steps, newIds: s.newIds.filter(keep), reviewIds: s.reviewIds.filter(keep),
    ...(!tail.length ? { finished: Date.now(), index: steps.length, pending: undefined } : {}),
  } : null;
  return { ...p, session };
}

export function parseTotal(value: string, max: number): number | undefined {
  return /^\d+$/.test(value) && Number(value) <= max ? Number(value) : undefined;
}
