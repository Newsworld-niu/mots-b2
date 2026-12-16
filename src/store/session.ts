import { coreSet } from "../lib/core-words";
import { counts, effectivePlan, wordDay, changeWord, preserveLegacyScores } from "./daily";
import type { DailyPlan, WordScope } from "./types";
import { familyStatus, familyWords, familiesFor } from "../lib/families";
import { matchesStudyPos } from "../lib/pos";
import type { Atlas, WordRef } from "../atlas/types";
import { MEDIA } from "../atlas/types";
import { hashSeed, normalize, shuffle } from "../lib/text";
import { isSpellableHeadword } from "../lib/gender";
import { isMastered, retrievability, review, Rating, type CardState, type Grade } from "./srs";
import { afterJourney, bumpDay, CORE_DECK, dayKey, store, type ActiveSession, type DayStat, type Progress, type QuizKind, type Settings, type Step } from "./store";
import { deckIndex, inRange, senseFor, studyRange, type DeckIndex, type StudyRange } from "./decks";

export const LEECH_DEFAULT_THRESHOLD = 6;

export function dueIds(p: Pick<Progress, "cards" | "suspendedLeeches">, now = Date.now()) {
  const suspended = new Set(p.suspendedLeeches ?? []);
  return Object.entries(p.cards)
    .filter(([id, c]) => !suspended.has(id) && c.due <= now)
    .sort((a, b) => a[1].due - b[1].due)
    .map(([id]) => id);
}

/** Word IDs with repeated lapses (`>= threshold`), sorted worst-first for leech review or suspension. */
export function leechIds(p: Pick<Progress, "cards">, threshold = LEECH_DEFAULT_THRESHOLD): string[] {
  return Object.entries(p.cards)
    .filter(([, c]) => c.lapses >= threshold)
    .sort((a, b) => b[1].lapses - a[1].lapses || b[1].d - a[1].d)
    .map(([id]) => id);
}

export function applySuspendLeech(p: Progress, id: string, suspend: boolean): Progress {
  const cur = p.suspendedLeeches ?? [];
  const next = suspend ? (cur.includes(id) ? cur : [id, ...cur]) : cur.filter((x) => x !== id);
  if (next.length) return { ...p, suspendedLeeches: next };
  if (!p.suspendedLeeches) return p;
  const { suspendedLeeches: _drop, ...rest } = p;
  void _drop;
  return rest;
}

export function suspendLeech(id: string) {
  store.progress((p) => applySuspendLeech(p, id, true));
}

export function unsuspendLeech(id: string) {
  store.progress((p) => applySuspendLeech(p, id, false));
}

/** Active non-suspended cards whose FSRS retrievability dropped below `0.78`, lowest retention first. */
export function forgettingRiskCards(
  atlas: Atlas,
  p: Pick<Progress, "cards" | "decks" | "hidden" | "coreMigrated" | "suspendedLeeches">,
  retention: number,
  limit = 12,
  now = Date.now(),
): { id: string; word: string; zh: string; retrievabilityPct: number; lapses: number }[] {
  const ctx = deckIndex(atlas, p);
  const suspended = new Set(p.suspendedLeeches ?? []);
  const out: { id: string; word: string; zh: string; retrievability: number; retrievabilityPct: number; lapses: number }[] = [];
  for (const [id, c] of Object.entries(p.cards)) {
    if (suspended.has(id) || c.reps <= 0 || c.st === 0 || !ctx.isActive(id)) continue;
    const w = atlas.byId.get(id);
    if (!w || !isTaughtReady(w)) continue;
    const r = retrievability(c, now, retention);
    if (r >= 0.78) continue;
    out.push({ id, word: w.word, zh: w.zh, retrievability: r, retrievabilityPct: Math.round(r * 100), lapses: c.lapses });
  }
  return out
    .sort((a, b) => a.retrievability - b.retrievability || b.lapses - a.lapses)
    .slice(0, limit)
    .map(({ retrievability: _r, ...item }) => item);
}

export function newToday(p: Pick<Progress, "days">) {
  return p.days[dayKey()]?.n ?? 0;
}

/**
 * Words whose Chinese gloss is not yet written are browsable but never taught or quizzed:
 * an empty or placeholder gloss would give a meaningless question and a wrong answer key.
 */
export const isTaughtReady = (w: { zh: string }) => w.zh !== "释义待补充" && w.zh.trim() !== "";

/** In each group of five new words, these places go to a noun, so a group is never all function words (être, et, avoir, tu…). */
const NOUN_SLOTS = new Set([1, 3]);

/**
 * Next unseen words: first the learner's own decks in range (in the order added), then the learning path
 * of the initial deck when it is in range, starting at the learner's level and limited to the focus topic
 * when one is chosen. Along the path, order is kept within nouns and within other words; the two are
 * interleaved so two of every five are nouns while both last.
 */
export function nextNew(
  atlas: Atlas,
  p: Pick<Progress, "cards" | "decks" | "hidden" | "coreMigrated" | "custom" | "edits">,
  settings: Settings,
  count: number,
  ctx = rangeOf(atlas, p, settings),
  exclude = new Set<string>(),
  family = familyWords(settings.studyFamilies, settings.studyFamilies?.length ? familiesFor(atlas, p) : []),
) {
  if (count <= 0) return [];
  const { idx, range } = ctx;
  const out: string[] = [];
  const taken = new Set(exclude);
  const userDecks = range.decks.filter((d) => d.id !== CORE_DECK);
  const coreDeck = range.decks.find((d) => d.id === CORE_DECK);
  for (const d of userDecks)
    for (const id of d.words) {
      if (out.length >= count) return out;
      const w = atlas.byId.get(id);
      if (!w || (family && !family.has(id)) || !matchesStudyPos(w.pos, settings.studyPos) || taken.has(id) || p.cards[id] || !isTaughtReady(w)) continue;
      taken.add(id);
      out.push(id);
    }
  if (!coreDeck && !range.core) return out;
  const topic = settings.focusTopic ? (atlas.topics?.findIndex((t) => t[0] === settings.focusTopic) ?? -1) : -1;
  // After migrateCoreDeck, CORE_DECK lives in range.decks (with coreMigrated=true, range.core=false).
  // Use its actual word list so removals/additions survive, while restoring level, topic and noun interleaving.
  const coreWords: WordRef[] = coreDeck
    ? coreDeck.words.map((id) => atlas.byId.get(id)).filter((w): w is WordRef => !!w)
    : atlas.words.filter((w) => !idx.hidden.has(w.id));
  const core = settings.startLevel >= 2 ? coreSet(atlas) : null;
  const takeTier = (match: (w: WordRef) => boolean) => {
    const want = count - out.length;
    if (want <= 0) return;
    // nouns and other words are gathered separately, up to `want` each: the path's first words are nearly all function words
    const nouns: WordRef[] = [];
    const rest: WordRef[] = [];
    for (const w of coreWords) {
      if (nouns.length >= want && rest.length >= want) break;
      if ((family && !family.has(w.id)) || !matchesStudyPos(w.pos, settings.studyPos) || !isTaughtReady(w) || p.cards[w.id] || taken.has(w.id)) continue;
      if (topic >= 0 && w.topic !== topic) continue;
      if (!match(w)) continue;
      const list = w.g ? nouns : rest;
      if (list.length >= want) continue;
      taken.add(w.id);
      list.push(w);
    }
    for (let i = 0; out.length < count && (nouns.length || rest.length); i++) {
      const preferNoun = NOUN_SLOTS.has(i % 5);
      const w = (preferNoun ? nouns.shift() ?? rest.shift() : rest.shift() ?? nouns.shift())!;
      out.push(w.id);
    }
  };
  if (core) takeTier((w) => w.custom || (w.cefr >= settings.startLevel && core.has(w.id)));
  takeTier((w) => w.custom || w.cefr >= settings.startLevel);
  if (settings.startLevel > 0) takeTier(() => true);
  return out;
}

export const rangeOf = (
  atlas: Pick<Atlas, "byId">,
  p: Pick<Progress, "decks" | "hidden" | "coreMigrated">,
  s: Pick<Settings, "studyDecks">,
): { idx: DeckIndex; range: StudyRange } => ({ idx: deckIndex(atlas, p), range: studyRange(p, s) });

type PlanningProgress = Pick<Progress, "cards" | "days" | "decks" | "hidden" | "coreMigrated" | "custom" | "edits" | "suspendedLeeches" | "today" | "vocab">
  & Partial<Pick<Progress, "session">>;

export function strictRange(p: Pick<Progress, "decks" | "coreMigrated">, scope: Pick<WordScope, "studyDecks">) {
  const range = studyRange(p, scope);
  return scope.studyDecks && range.all ? { core: false, all: false, decks: [] } : range;
}

export function needsFamilies(plan: DailyPlan) {
  return (plan.mode === "new" || plan.mode === "both") && plan.dailyNew > 0 && !!plan.newScope.studyFamilies?.length ||
    (plan.mode === "review" || plan.mode === "both") && plan.dailyReviewCap !== 0 && !!plan.reviewScope.studyFamilies?.length;
}

/** The explicit target is used by every daily queue. Old range-only callers without a day record
 * query eligible due cards, including same-day practice, as before. */
export function todayPlan(atlas: Atlas, p: PlanningProgress, s: Settings, target?: DailyPlan) {
  const plan = target ?? effectivePlan(p, s);
  const record = wordDay(p, plan.day);
  const { learned, reviewed } = counts(record);
  const newOn = (plan.mode === "both" || plan.mode === "new") && plan.dailyNew > 0;
  const reviewOn = (plan.mode === "both" || plan.mode === "review") && plan.dailyReviewCap !== 0;
  const idx = deckIndex(atlas, p);
  const groups = familyStatus() === "ready" && (plan.newScope.studyFamilies || plan.reviewScope.studyFamilies)
    ? familiesFor(atlas, p) : [];
  const byFamily = new Map(groups.map(g => [g.id, g.words]));
  const selected = (scope: WordScope) => {
    const range = strictRange(p, scope);
    const decks = new Set(range.decks.map(d => d.id));
    if (range.core) decks.add(CORE_DECK);
    const loading = !!scope.studyFamilies?.length && familyStatus() !== "ready";
    const invalid = Object.values(scope).some(list => list?.length === 0)
      || !!scope.studyDecks?.some(id => !decks.has(id))
      || (!loading && !!scope.studyFamilies?.some(id => !byFamily.get(id)?.some(word => inRange(idx, range, word))));
    const family = familyWords(scope.studyFamilies, groups);
    const empty = loading || Object.values(scope).some(list => list?.length === 0);
    const includes = (id: string) => !empty && (!family || family.has(id)) && inRange(idx, range, id)
      && matchesStudyPos(atlas.byId.get(id)?.pos, scope.studyPos);
    return { range, family, invalid, empty, loading, includes };
  };
  const n = selected(plan.newScope), r = selected(plan.reviewScope);
  const blocked = (newOn && n.loading) || (reviewOn && r.loading);
  const allDue: string[] = [], again: string[] = [];
  const rangeQuery = !target && !p.today && !p.days[plan.day] && !p.vocab?.[plan.day];
  let otherDue = 0;
  for (const id of dueIds(p)) {
    const ref = atlas.byId.get(id);
    if (!ref || !isTaughtReady(ref) || !idx.isActive(id) || r.loading) continue;
    if (r.includes(id)) {
      if (record.words[id]) again.push(id);
      if (!record.words[id] || rangeQuery) allDue.push(id);
    } else if (!record.words[id] || rangeQuery) otherDue++;
  }
  const reviewLeft = !reviewOn ? 0 : plan.dailyReviewCap === null ? allDue.length : Math.max(0, plan.dailyReviewCap - reviewed);
  const due = allDue.slice(0, reviewLeft);
  const overflowDue = allDue.length - due.length;
  const newLeft = newOn ? Math.max(0, plan.dailyNew - learned) : 0;
  const excluded = new Set([...Object.keys(record.words), ...p.suspendedLeeches ?? []]);
  const invalidTopic = !!plan.focusTopic && !atlas.topics?.some(t => t[0] === plan.focusTopic);
  const fresh = n.empty || invalidTopic ? [] : nextNew(atlas, p, {
    ...s, ...plan.newScope, focusTopic: plan.focusTopic, startLevel: plan.startLevel,
  }, newLeft, { idx, range: n.range }, excluded, n.family);
  return {
    plan, learned, reviewed, newOn, reviewOn, blocked, newRange: n, reviewRange: r, invalidTopic,
    newShort: n.loading ? 0 : newLeft - fresh.length,
    reviewShort: r.loading ? 0 : reviewLeft - due.length,
    due, again, overflowDue, fresh, otherDue, range: n.range,
    minutes: due.length + fresh.length ? Math.max(1, Math.round(due.length * 0.25 + fresh.length * 0.9)) : 0,
  };
}

/**
 * Question type by stage. The first pass is fixed, as DuoCards does with its card directions
 * (duocards-research/REPORT.md §4): every word is met in a set order (recognise, place in context, recall and
 * type, recognise by ear) so it is practised both ways. After that the type is drawn at random from `cycle`
 * (see laterKind), so reviews do not settle into a pattern. FSRS still decides when; this only decides how.
 * The stage is the card's FSRS review count. A card being relearned after a lapse goes back to recognition.
 */
export function stagePlan(noun: boolean, spell: boolean, inContext: QuizKind): { first: QuizKind[]; cycle: QuizKind[] } {
  const recall: QuizKind = spell ? "spell" : inContext;
  const ear: QuizKind = spell ? "dictation" : "listen";
  return noun
    ? { first: ["meaning", "gender", inContext, recall, ear], cycle: [recall, "gender", ear, inContext] }
    : { first: ["meaning", inContext, recall, ear], cycle: [recall, ear, inContext, "listen"] };
}

export function quizKind(ref: WordRef, p: Pick<Progress, "cards">, s: Settings): QuizKind {
  const c = p.cards[ref.id];
  const inContext: QuizKind = ref.media & MEDIA.img ? "picture" : "cloze";
  if (c && c.st === 3) return "meaning"; // relearning: back to recognition, like DuoCards after a miss
  const allowSpell = s.spell && isSpellableHeadword(ref.word);
  const { first, cycle } = stagePlan(!!ref.g, allowSpell, inContext);
  const r = c?.reps ?? 0;
  if (r < first.length) return first[r];
  if (ref.cefr >= 3 && r >= 5) {
    const b2Cycle: QuizKind[] = [...cycle, "collocation", "register"];
    return laterKind(ref.id, r, first, cycle, 5, b2Cycle);
  }
  return laterKind(ref.id, r, first, cycle);
}

/**
 * After the fixed first pass: a random type for review `r` of word `id`, never the one asked the time before,
 * and recall (typing the word, or picking it in context when spelling is off) at least once in any three, so the
 * harder direction is not left out by chance. Random per word and review, the same on every device.
 */
export function laterKind(id: string, r: number, first: QuizKind[], cycle: QuizKind[], switchAt?: number, altCycle?: QuizKind[]): QuizKind {
  const recall = cycle[0];
  let prev2 = first[first.length - 2];
  let prev = first[first.length - 1];
  let k = prev;
  for (let i = first.length; i <= r; i++) {
    const active = switchAt !== undefined && i >= switchAt && altCycle ? altCycle : cycle;
    const kinds = [...new Set(active)];
    const open = kinds.filter((x) => x !== prev);
    k = prev !== recall && prev2 !== recall ? recall : open[hashSeed(`${id}:${i}`) % open.length];
    prev2 = prev;
    prev = k;
  }
  return k;
}

/** Kinds answered by typing the word (graded on a slower clock). */
export const isTyped = (k: QuizKind) => k === "spell" || k === "dictation";

/** Every meaning of a word, reduced to its first gloss ("面试；会谈" → "面试"): a wrong option must not share one with the answer. */
const senseCores = (w: WordRef) =>
  [w.zh.replace(/^[a-z.]+\s*/, ""), ...(w.more ?? [])].map((g) => g.split(/[；;，,]/)[0].replace(/[（(].*$/, "").trim()).filter((c) => c.length > 0);
/** True when two words can both be the right answer to "what does this mean?" (they share a sense). */
export const sharesSense = (a: WordRef, b: WordRef) => {
  const ca = senseCores(a);
  const cb = senseCores(b);
  const gloss = (w: WordRef) => [w.zh, ...(w.more ?? [])];
  return ca.some((x) => gloss(b).some((g) => g.includes(x))) || cb.some((x) => gloss(a).some((g) => g.includes(x)));
};

const pools = new WeakMap<WordRef[], WordRef[]>();
const candidateKeys = new WeakMap<WordRef, { normalized: string; part: string }>();
function candidateKey(ref: WordRef) {
  const prev = candidateKeys.get(ref);
  if (prev) return prev;
  const key = { normalized: normalize(ref.word), part: ref.zh.split(" ")[0] };
  candidateKeys.set(ref, key);
  return key;
}

/** Distractors that look plausible: same level, similar spelling or length, different meaning. */
export function distractors(atlas: Atlas, ref: WordRef, kind: QuizKind, seed: number) {
  const { normalized: target, part } = candidateKey(ref);
  const scored: [number, WordRef][] = [];
  let pool = pools.get(atlas.words);
  if (!pool) {
    pool = atlas.words.filter(isTaughtReady);
    pools.set(atlas.words, pool);
  }
  // a word the learner created has no place on the path: compare it with a stretch of the path chosen by its id
  const at = ref.order >= 0 ? ref.order : pool.length ? hashSeed(ref.id) % pool.length : 0;
  const start = Math.max(0, at - 400);
  for (let i = start; i < Math.min(pool.length, at + 400); i++) {
    const w = pool[i];
    const key = candidateKey(w);
    if (w.id === ref.id || key.normalized === target) continue;
    // a French option that contains the answer (être → être à jour) or sits inside it gives the answer away
    if (kind !== "meaning" && (key.normalized.includes(target) || target.includes(key.normalized))) continue;
    let score = hashSeed(w.id + seed) % 100;
    if (kind !== "meaning") {
      if (w.word[0]?.toLowerCase() === target[0]) score += 120;
      score += Math.max(0, 60 - Math.abs(w.word.length - target.length) * 20);
    } else {
      if (w.cefr === ref.cefr) score += 40;
      if (key.part === part) score += 60; // same part of speech
    }
    scored.push([score, w]);
  }
  scored.sort((a, b) => b[0] - a[0]);
  const seen = new Set<string>();
  const picks: string[] = [];
  for (const [, w] of scored) {
    // Only finalists need the expensive sense check. Scores do not depend on it.
    const key = kind === "meaning" ? w.zh : candidateKey(w).normalized;
    if (seen.has(key) || sharesSense(ref, w)) continue;
    seen.add(key);
    picks.push(w.id);
    if (picks.length === 3) break;
  }
  return shuffle([ref.id, ...picks], seed);
}

export function buildSession(
  atlas: Atlas,
  p: PlanningProgress,
  s: Settings,
  opts?: { ids?: string[]; reviewOnly?: boolean; plan?: ReturnType<typeof todayPlan>; deck?: string },
): ActiveSession {
  const seed = Date.now();
  const ids = opts?.ids && [...new Set(opts.ids)].filter(id => atlas.byId.has(id));
  const queue = ids ? undefined : opts?.plan ?? todayPlan(atlas, p, s, effectivePlan(p, s));
  const reviewIds = ids ? ids.filter(id => p.cards[id]) : queue!.due;
  const newIds = ids ? ids.filter(id => !p.cards[id]) : opts?.reviewOnly ? [] : queue!.fresh;
  const newSet = new Set(newIds);
  const steps: Step[] = [];
  const selected = studyRange(p, opts?.deck ? { studyDecks: [opts.deck] } : s);
  const sense = (id: string) => {
    const range = queue ? (newSet.has(id) ? queue.newRange.range : queue.reviewRange.range) : selected;
    const n = senseFor(range, id);
    return n ? { sense: n } : {};
  };
  const quiz = (id: string, salt: number): Step => {
    const ref = atlas.byId.get(id)!;
    // a masculine/feminine pair (ami / amie) gets meaning questions only: no cloze, listening or spelling that could need an article
    const pair = atlas.pairs?.has(id) ?? false;
    const kind: QuizKind = pair ? "meaning" : quizKind(ref, p, s);
    return {
      id,
      kind,
      options: isTyped(kind) || kind === "gender" ? undefined : distractors(atlas, ref, kind === "register" ? "meaning" : kind, seed + salt),
      ...(pair ? { pair: true } : {}),
      ...sense(id),
    };
  };
  // Reviews first while attention is fresh, then new words in small groups:
  // meet five, then recall those five in a different order.
  reviewIds.forEach((id, i) => steps.push(quiz(id, i)));
  for (let g = 0; g < newIds.length; g += 5) {
    const group = newIds.slice(g, g + 5);
    group.forEach((id) => steps.push({ id, kind: "intro", ...sense(id) }));
    shuffle(group, seed + g).forEach((id, i) => steps.push(quiz(id, 1000 + g + i)));
  }
  return { id: `s${seed}-${Math.random().toString(36).slice(2)}`, source: ids ? "selection" : "daily", started: seed, steps: withPairing(atlas, p, steps, seed), index: 0, graded: {}, newIds, reviewIds };
}

/** Keep only work already performed, plus compatible practice. Every future graded
 * step comes from the same bounded queue as the preview. Never reschedule a card. */
export function rearrange(atlas: Atlas, p: Progress, settings: Settings, plan: DailyPlan) {
  p = preserveLegacyScores(p);
  const queue = todayPlan(atlas, p, settings, plan);
  if (queue.blocked) throw new Error("词族尚未加载，请重试或更改范围");
  const next = buildSession(atlas, p, settings, { plan: queue });
  const old = p.session;
  if (!old || old.source === "selection" || dayKey(new Date(old.started)) !== plan.day) {
    return { ...p, today: plan, session: next.steps.length ? next : null };
  }
  const history = old.steps.slice(0, old.index);
  const introduced = new Set(history.filter(st => st.kind === "intro").map(st => st.id));
  const formerNew = new Set(old.newIds);
  const topic = plan.focusTopic ? atlas.topics?.findIndex(([id]) => id === plan.focusTopic) : undefined;
  const compatible = (id: string) => {
    const ref = atlas.byId.get(id);
    if (!ref || !isTaughtReady(ref) || p.suspendedLeeches?.includes(id)) return false;
    // Practice spends no quota. A full quota or the last available candidate
    // can still leave an unfinished pairing or retry on an enabled side.
    if (!formerNew.has(id)) return queue.reviewOn &&
      (plan.dailyReviewCap === null || plan.dailyReviewCap >= queue.reviewed) && queue.reviewRange.includes(id);
    if (!queue.newOn || plan.dailyNew < queue.learned || queue.invalidTopic || !queue.newRange.includes(id)) return false;
    // As in nextNew, a topic restricts the initial deck only.
    return topic === undefined || ref.topic === topic ||
      queue.newRange.range.decks.some(d => d.id !== CORE_DECK && d.words.includes(id));
  };
  const tail = next.steps.filter(st => st.kind !== "intro" || !introduced.has(st.id));
  const current = old.steps[old.index];
  const practice = old.steps.slice(old.index + (old.pending ? 1 : 0)).filter(st =>
    st.kind === "pairing" ? st === current && st.ids.every(compatible) : "retry" in st && st.retry && compatible(st.id));
  for (const step of practice) {
    const at = step === current ? 0 : Math.min(3, tail.length);
    if (step.kind === "pairing") tail.splice(at, 0, step);
    else {
      const updated = { ...step };
      const sense = senseFor((formerNew.has(step.id) ? queue.newRange : queue.reviewRange).range, step.id);
      if (sense) updated.sense = sense;
      else delete updated.sense;
      tail.splice(at, 0, updated);
    }
  }
  const pending = old.pending && current && tail.length ? old.pending : undefined;
  const index = history.length;
  if (old.pending && current) history.push(current);
  const steps = [...history, ...tail];
  const scored = (id: string) => id in old.graded;
  const session: ActiveSession | null = steps.length ? {
    ...next, steps, seconds: old.seconds, started: old.started, index: tail.length ? index : steps.length,
    graded: old.graded,
    newIds: [...new Set([...old.newIds.filter(scored), ...next.newIds])],
    reviewIds: [...new Set([...old.reviewIds.filter(scored), ...next.reviewIds])],
    ...(old.unknown ? { unknown: old.unknown } : {}),
    ...(pending ? { pending } : {}),
    ...(!tail.length ? { finished: old.finished ?? Date.now() } : {}),
  } : null;
  return { ...p, today: plan, session };
}

/** A pairing round after every this many questions (DuoCards' default "balanced" frequency is 10). */
export const PAIR_EVERY = 10;
const PAIR_SIZE = 5;

/**
 * Insert a pairing round after every PAIR_EVERY questions, built from words already asked in this session.
 * Like DuoCards' pairing it prefers words still early in learning and those missed most (REPORT.md §5),
 * and it is extra practice only: it never changes a card's schedule.
 */
export function withPairing(atlas: Atlas, p: Pick<Progress, "cards">, steps: Step[], seed: number): Step[] {
  const out: Step[] = [];
  const asked: string[] = [];
  const seen = new Set<string>();
  let since = 0;
  for (const st of steps) {
    out.push(st);
    if (st.kind === "intro" || st.kind === "pairing") continue;
    if (!seen.has(st.id)) {
      seen.add(st.id);
      asked.push(st.id);
    }
    if (++since < PAIR_EVERY) continue;
    const ids = pickPairing(atlas, p, asked.slice(-100), seed + out.length);
    if (ids) {
      out.push({ id: ids[0], kind: "pairing", ids });
      since = 0;
    }
  }
  return out;
}

/** Five words to pair: fewest reviews and most lapses first, no two sharing a meaning (both would fit one gloss). */
export function pickPairing(atlas: Atlas, p: Pick<Progress, "cards">, pool: string[], seed: number): string[] | null {
  const rank = (id: string) => {
    const c = p.cards[id];
    return (c?.reps ?? 0) * 10 - (c?.lapses ?? 0) * 25 + (hashSeed(id + seed) % 10);
  };
  const picked: WordRef[] = [];
  for (const id of [...pool].sort((a, b) => rank(a) - rank(b))) {
    const w = atlas.byId.get(id);
    if (!w || !isTaughtReady(w)) continue;
    if (picked.some((x) => sharesSense(x, w) || normalize(x.word) === normalize(w.word))) continue;
    picked.push(w);
    if (picked.length === PAIR_SIZE) return picked.map((x) => x.id);
  }
  return null;
}

export function gradeFor(kind: QuizKind, correct: boolean, ms: number, hinted: boolean): Grade {
  if (!correct) return Rating.Again;
  if (hinted) return Rating.Hard;
  const slow = isTyped(kind) ? 20000 : 9000;
  const fast = isTyped(kind) ? 6000 : 2500;
  if (ms > slow) return Rating.Hard;
  if (ms < fast && isTyped(kind)) return Rating.Easy;
  return Rating.Good;
}

/** The mistakes list with `id` moved to the front (no duplicates), capped at 300. */
export const withMistake = (mistakes: string[], id: string) => [id, ...mistakes.filter((x) => x !== id)].slice(0, 300);

/** Add a word to the mistakes book without touching its memory schedule (used by practice that is not graded). */
export function recordMistake(id: string) {
  store.progress((p) => (p.mistakes[0] === id ? p : { ...p, mistakes: withMistake(p.mistakes, id) }));
}

/** A match and any mistake it creates are one guarded phase change, never a score. */
export function matchPair(step: Extract<Step, { kind: "pairing" }>, left: string, right: string) {
  store.progress(p => {
    const s = p.session;
    if (!s || s.finished || s.pending || s.steps[s.index] !== step ||
        !step.ids.includes(left) || !step.ids.includes(right) || step.matched?.includes(left) || step.matched?.includes(right)) return p;
    const steps = s.steps.slice();
    const correct = left === right;
    steps[s.index] = correct
      ? { ...step, matched: [...step.matched ?? [], left] }
      : { ...step, misses: (step.misses ?? 0) + 1 };
    return { ...p, session: { ...s, steps }, mistakes: correct ? p.mistakes : withMistake(p.mistakes, left) };
  });
}

interface UndoSnapshot {
  sessionId: string;
  wordId: string;
  stepIndex: number;
  kind: "quiz" | "intro";
  prevCard: CardState | undefined;
  prevMistakes: string[];
  movedMistake: boolean;
  prevDayKey: string;
  prevDay: DayStat | undefined;
  prevKind?: "new" | "review";
  expected: ActiveSession;
  contribution: DayStat;
  prevSession: ActiveSession;
  wasFirst: boolean;
  at: number;
}

let lastUndo: UndoSnapshot | null = null;

export function resetSessionUndo() {
  lastUndo = null;
}

function validUndo(snap: UndoSnapshot | null): snap is UndoSnapshot {
  return !!snap && snap.expected === store.get().progress.session && snap.prevDayKey === dayKey();
}

export function canUndoStep(sessionId: string): boolean {
  return validUndo(lastUndo) && lastUndo.sessionId === sessionId;
}

export function canRegradePending(sessionId: string, stepIndex: number): boolean {
  return Boolean(validUndo(lastUndo) && lastUndo.sessionId === sessionId && lastUndo.stepIndex === stepIndex && lastUndo.kind === "quiz" && lastUndo.wasFirst);
}

export function getPendingPrevCard(sessionId: string, stepIndex: number): CardState | undefined {
  return canRegradePending(sessionId, stepIndex) ? lastUndo?.prevCard : undefined;
}

function buildRetrySteps(atlas: Atlas | undefined, prevSteps: Step[], step: Step & { kind: QuizKind }, stepIndex: number): Step[] {
  if (!atlas) return prevSteps;
  const ref = atlas.byId.get(step.id);
  if (!ref) return prevSteps;
  const retries = prevSteps.filter((x) => x.id === step.id && "retry" in x && x.retry).length;
  if (retries >= 2) return prevSteps;
  const steps = [...prevSteps];
  const kind: QuizKind = step.pair ? "meaning" : step.kind === "gender" ? "gender" : step.kind === "meaning" ? (ref.media & MEDIA.img ? "picture" : "cloze") : "meaning";
  const at = Math.min(steps.length, stepIndex + 4);
  steps.splice(at, 0, {
    id: step.id,
    kind,
    retry: true,
    options: kind === "gender" ? undefined : distractors(atlas, ref, kind, Date.now()),
    ...(step.pair ? { pair: true } : {}),
    ...(step.sense ? { sense: step.sense } : {}),
  });
  return steps;
}

function scored(p: Progress, id: string, now: number, correct: boolean, t = 0) {
  const day = dayKey(new Date(now));
  const previous = wordDay(p, day).words[id];
  return changeWord(p, day, id, previous ?? (p.cards[id] ? "review" : "new"), now, {
    attempt: now, contribution: { n: p.cards[id] ? 0 : 1, r: 1, c: Number(correct), t },
  });
}

function snapshot(p: Progress, next: Progress, id: string, now: number, kind: UndoSnapshot["kind"], first: boolean) {
  const key = dayKey(new Date(now));
  const before = p.days[key], after = next.days[key];
  const delta = (field: keyof DayStat) => (after?.[field] ?? 0) - (before?.[field] ?? 0);
  const sess = p.session!;
  const snap: UndoSnapshot = {
    sessionId: sess.id, wordId: id, stepIndex: sess.index, kind, prevCard: p.cards[id],
    prevDayKey: key, prevDay: before, prevMistakes: p.mistakes, movedMistake: p.mistakes !== next.mistakes, prevSession: sess,
    prevKind: p.vocab?.[key]?.words[id] ?? (first ? wordDay(p, key).words[id] : undefined),
    expected: next.session!, at: now, wasFirst: first,
    contribution: { n: delta("n"), r: delta("r"), c: delta("c"), t: delta("t") },
  };
  afterJourney(() => { lastUndo = snap; });
}

function restoreMistake(p: Progress, snap: UndoSnapshot) {
  if (!snap.movedMistake || p.mistakes === snap.prevMistakes) return p.mistakes;
  const without = p.mistakes.filter(id => id !== snap.wordId);
  const previous = snap.prevMistakes.indexOf(snap.wordId);
  if (previous >= 0) {
    const ahead = snap.prevMistakes.slice(previous + 1).find(id => without.includes(id));
    without.splice(ahead ? without.indexOf(ahead) : without.length, 0, snap.wordId);
  }
  if (snap.prevMistakes.length === 300 && without.length < 300 && !without.includes(snap.prevMistakes[299])) {
    without.push(snap.prevMistakes[299]);
  }
  return without.slice(0, 300);
}

/** Apply an answer. Only the first attempt for a word in a session updates memory and stats. */
export function answer(atlas: Atlas, step: Step & { kind: QuizKind }, correct: boolean, grade: Grade, value: string, accentOnly = false, articleWrong = false, seconds = 0) {
  const { settings } = store.get();
  const now = Date.now();
  store.progress((p) => {
    const sess = p.session;
    if (!sess || sess.pending || sess.finished || sess.steps[sess.index] !== step) return p;
    const first = !(step.id in sess.graded) && !step.retry;
    const t = stepSeconds(seconds);
    const effectiveGrade: Grade = first && sess.unknown?.includes(step.id) ? Rating.Again : grade;
    let next: Progress = {
      ...(first ? scored(p, step.id, now, correct, t) : p),
      session: {
        ...sess,
        ...(t ? { seconds: (sess.seconds ?? 0) + t } : {}),
        pending: { correct, value, grade: effectiveGrade, ...(t ? { spent: t } : {}), ...(accentOnly ? { accentOnly } : {}), ...(articleWrong ? { articleWrong } : {}) },
      },
    };
    if (first) {
      next = {
        ...next,
        // a word met as 不认识: whatever the answer, initial memory is left at the very start (learner can still override manually in Feedback)
        cards: { ...next.cards, [step.id]: review(p.cards[step.id], effectiveGrade, now, settings.retention) },
        session: { ...next.session!, graded: { ...sess.graded, [step.id]: effectiveGrade } },
        mistakes: correct ? next.mistakes : withMistake(next.mistakes, step.id),
      };
      next = bumpDay(next, { r: 1, c: correct ? 1 : 0, n: p.cards[step.id] ? 0 : 1, t });
    } else if (t) next = bumpDay(next, { t });
    if (!correct) {
      // Practise it again a few steps later in another format; never re-graded.
      const steps = [...next.session!.steps];
      const retries = steps.filter((x) => x.id === step.id && "retry" in x && x.retry).length;
      if (retries < 2) {
        const ref = atlas.byId.get(step.id)!;
        // A wrong article (asked, or typed in a spelling) is practised again as an article; other mistakes switch format.
        const kind: QuizKind = step.pair ? "meaning" : step.kind === "gender" || (articleWrong && ref.g) ? "gender" : step.kind === "meaning" ? (ref.media & MEDIA.img ? "picture" : "cloze") : "meaning";
        const at = Math.min(steps.length, sess.index + 4);
        steps.splice(at, 0, { id: step.id, kind, retry: true, options: kind === "gender" ? undefined : distractors(atlas, ref, kind, now), ...(step.pair ? { pair: true } : {}), ...(step.sense ? { sense: step.sense } : {}) });
        next = { ...next, session: { ...next.session!, steps } };
      }
    }
    snapshot(p, next, step.id, now, "quiz", first);
    return next;
  });
}

/** Override FSRS grade of the currently displayed first-attempt answer while Feedback is open. */
export function regradePending(nextGrade: Grade, atlas?: Atlas): boolean {
  const snap = lastUndo;
  if (!validUndo(snap) || snap.kind !== "quiz" || !snap.wasFirst) return false;
  let updated = false;
  const { settings } = store.get();
  store.progress((p) => {
    const sess = p.session;
    if (!sess?.pending || sess.id !== snap.sessionId || sess.index !== snap.stepIndex) return p;
    const nextCard = review(snap.prevCard, nextGrade, snap.at, settings.retention);
    const step = snap.prevSession.steps[snap.stepIndex];
    const nextSteps =
      nextGrade === Rating.Again && step && step.kind !== "intro" && step.kind !== "pairing"
        ? buildRetrySteps(atlas, snap.prevSession.steps, step, snap.stepIndex)
        : snap.prevSession.steps;
    const prevPass = sess.pending.correct ? 1 : 0;
    const nextPass = nextGrade !== Rating.Again ? 1 : 0;
    const deltaC = nextPass - prevPass;
    const dayEntry = p.days[snap.prevDayKey];
    const nextDays =
      dayEntry && deltaC !== 0
        ? { ...p.days, [snap.prevDayKey]: { ...dayEntry, c: Math.max(0, dayEntry.c + deltaC) } }
        : p.days;
    const nextCorrect = nextGrade !== Rating.Again;
    updated = true;
    const mistakes = restoreMistake(p, snap);
    const next = {
      ...changeWord(p, snap.prevDayKey, snap.wordId, wordDay(p, snap.prevDayKey).words[snap.wordId], Date.now(), {
        attempt: snap.at, contribution: { ...snap.contribution, c: snap.contribution.c + deltaC },
      }),
      cards: { ...p.cards, [snap.wordId]: nextCard },
      days: nextDays,
      mistakes: nextGrade === Rating.Again ? withMistake(mistakes, snap.wordId) : mistakes,
      session: {
        ...sess,
        steps: nextSteps,
        graded: { ...sess.graded, [snap.wordId]: nextGrade },
        pending: { ...sess.pending, grade: nextGrade, correct: nextCorrect },
      },
    };
    afterJourney(() => {
      snap.contribution.c += deltaC;
      snap.movedMistake = nextGrade === Rating.Again;
      snap.expected = next.session;
    });
    return next;
  });
  return updated;
}

/** Roll back the most recent graded step (quiz or intro), restoring FSRS card, mistakes, daily count, and step index. */
export function undoLastStep(): boolean {
  const snap = lastUndo;
  if (!validUndo(snap)) return false;
  let restored = false;
  store.progress((p) => {
    const sess = p.session;
    if (!sess || sess.id !== snap.sessionId) return p;
    const cards = { ...p.cards };
    if (snap.prevCard) cards[snap.wordId] = snap.prevCard;
    else delete cards[snap.wordId];
    const days = { ...p.days };
    const stat = days[snap.prevDayKey];
    if (stat) {
      const delta = snap.contribution;
      const restoredDay = { n: stat.n - delta.n, r: stat.r - delta.r, c: stat.c - delta.c, t: stat.t - delta.t };
      if (!snap.prevDay && Object.values(restoredDay).every(v => v === 0)) delete days[snap.prevDayKey];
      else days[snap.prevDayKey] = restoredDay;
    }
    restored = true;
    return {
      ...(snap.wasFirst ? changeWord(p, snap.prevDayKey, snap.wordId, snap.prevKind, Date.now(), { undone: true, attempt: snap.at, contribution: snap.contribution }) : p),
      cards: snap.wasFirst ? cards : p.cards,
      days,
      mistakes: snap.wasFirst ? restoreMistake(p, snap) : p.mistakes,
      session: { ...snap.prevSession, pending: undefined },
    };
  });
  if (restored) afterJourney(resetSessionUndo);
  return restored;
}

/** What the learner says on first meeting a word. */
export type IntroVerdict = "unknown" | "known" | "mastered";

/**
 * The learner's verdict on a new word's card, applied to the progress (the caller then advances):
 * - known (认识): nothing here; the question that follows grades it as usual.
 * - unknown (不认识): the word is noted, so that its first answer in this session cannot raise familiarity.
 * - mastered (完全认识): graded Easy at once, which starts it at a long interval, and its questions are dropped
 *   from the rest of the session. Pairing rounds are left alone: they never change a schedule.
 */
export function applyIntro(p: Progress, id: string, verdict: IntroVerdict, retention: number, now = Date.now(), seconds = 0): Progress {
  const sess = p.session;
  if (!sess || verdict === "known" || id in sess.graded) return p;
  if (verdict === "unknown") return sess.unknown?.includes(id) ? p : { ...p, session: { ...sess, unknown: [...(sess.unknown ?? []), id] } };
  const steps = sess.steps.filter((x, k) => k <= sess.index || x.kind === "pairing" || x.kind === "intro" || x.id !== id);
  const next: Progress = {
    ...scored(p, id, now, true, stepSeconds(seconds)),
    cards: { ...p.cards, [id]: review(p.cards[id], Rating.Easy, now, retention) },
    session: { ...sess, steps, graded: { ...sess.graded, [id]: Rating.Easy } },
  };
  return bumpDay(next, { r: 1, c: 1, n: p.cards[id] ? 0 : 1 });
}

/** Record the verdict on a new word's card and move on. */
export function introduce(id: string, verdict: IntroVerdict, seconds: number) {
  const { settings } = store.get();
  const now = Date.now();
  store.progress((p) => {
    const sess = p.session;
    const step = sess?.steps[sess.index];
    if (!sess || sess.finished || sess.pending || step?.kind !== "intro" || step.id !== id) return p;
    const next = move(applyIntro(p, id, verdict, settings.retention, now, seconds), seconds);
    snapshot(p, next, id, now, "intro", verdict === "mastered" && !(id in sess.graded));
    return next;
  });
}

const stepSeconds = (seconds: number) => Math.max(0, Math.min(90, Math.round(seconds)));

function move(p: Progress, seconds: number): Progress {
  const s = p.session!;
  const index = s.index + 1;
  const finished = index >= s.steps.length ? Date.now() : undefined;
  const t = Math.min(90 - (s.pending?.spent ?? 0), stepSeconds(seconds));
  return { ...(t ? bumpDay(p, { t }) : p), session: { ...s, index, pending: undefined, finished, seconds: (s.seconds ?? 0) + t } };
}

/** Move from feedback or a pairing round. An intro verdict and its move are a single write. */
export function advance(seconds: number, expected = store.get().progress.session) {
  store.progress((p) => {
    const s = p.session;
    if (!s || s !== expected || s.finished || (!s.pending && s.steps[s.index]?.kind !== "pairing")) return p;
    let next = move(p, seconds);
    if (validUndo(lastUndo) && s.pending) {
      const snap = lastUndo;
      const time = snap.contribution.t + (next.session!.seconds ?? 0) - (s.seconds ?? 0);
      if (snap.wasFirst && time !== snap.contribution.t) {
        const day = snap.prevDayKey;
        next = changeWord(next, day, snap.wordId, wordDay(p, day).words[snap.wordId], Date.now(), {
          attempt: snap.at, contribution: { ...snap.contribution, t: time },
        });
      }
      afterJourney(() => {
        snap.expected = next.session!;
        snap.contribution.t = time;
      });
    }
    return next;
  });
}

export function sessionStats(s: ActiveSession) {
  const graded = Object.values(s.graded);
  const correct = graded.filter((g) => g !== Rating.Again).length;
  const fresh = s.newIds.filter(id => id in s.graded).length;
  const reviewed = s.reviewIds.filter(id => id in s.graded).length;
  return { fresh, reviewed, total: graded.length, correct, accuracy: graded.length ? Math.round((correct / graded.length) * 100) : 0 };
}

export const masteredCount = (p: Pick<Progress, "cards">) => Object.values(p.cards).filter(isMastered).length;
