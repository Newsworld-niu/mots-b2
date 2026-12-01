/**
 * 交际: the learner's own scenarios, topics, phrases and notes, and phrases put into the word deck "交际表达".
 * Every action is a pure `apply…(p, …)` plus a store action without the prefix. Times only move forward on one
 * device (`after`), each part of a custom topic keeps its own time, and a deletion writes one tombstone (a whole
 * scenario, a whole topic, everything added to a built-in topic, or one phrase) so sync never brings it back.
 *
 * Not in the entry bundle: the 交际 page and form load it on demand.
 */
import type { Atlas, WordRef } from "../atlas/types";
import type { Seed } from "../lib/lookup";
import {
  BUILTIN_COMM_TOPIC_IDS,
  COMM_DECK_ID,
  COMM_DECK_NAME,
  COMM_LEN,
  COMM_REGISTER_LABEL,
  CUSTOM_COMM_PHRASE_ID,
  CUSTOM_COMM_SCENARIO_ID,
  CUSTOM_COMM_TOPIC_ID,
  MAX_COMM_CARD_LINKS,
  MAX_COMM_OVERLAYS,
  MAX_COMM_OVERLAY_PHRASES,
  MAX_COMM_TOPIC_PHRASES,
  MAX_CUSTOM_COMM_SCENARIOS,
  MAX_CUSTOM_COMM_TOPICS,
  builtinCommPhraseTopic,
  commLine,
  commRandomId,
  commText,
  customCommTopicLatest,
  formatCommCardLink,
  parseCommCardLink,
  isBuiltinCommScenarioId,
  isCommScenarioRef,
  sanitizeCommOverlay,
  sanitizeCommPhrase,
  sanitizeCustomCommScenario,
  sanitizeCustomCommTopic,
  type CommDialogueLine,
  type CommLevel,
  type CommRegister,
  type CommTopicOverlay,
  type CustomCommPhrase,
  type CustomCommTopic,
} from "../lib/communication-schema";
import { canonicalJson, cleanupCustomOrphans, commPhraseContentKey, normComm } from "./custom-merge";
import { addToDeck, createCustomWord, findExact, senseGlosses, setDeckNote } from "./decks";
import { clearTombstone, markTombstone, store, type Progress } from "./store";

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** A later time than `prev` (edits on one device always move forward, even within one millisecond). */
const after = (now: number, prev = 0) => Math.max(now, prev + 1);

/** Run a pure action on the store and hand back its result. */
function run<T>(fn: (p: Progress) => { p: Progress; result: T }): T {
  let result!: T;
  store.progress((p) => {
    const out = fn(p);
    result = out.result;
    return out.p;
  });
  return result;
}

const without = <T,>(rec: Record<string, T> | undefined, key: string): Record<string, T> | undefined => {
  if (!rec || !(key in rec)) return rec;
  const { [key]: _gone, ...rest } = rec;
  void _gone;
  return Object.keys(rest).length ? rest : undefined;
};

/** Put a record field on a progress (removing it when empty). */
function withField<K extends "customCommScenarios" | "customCommTopics" | "commOverlays" | "commCardLinks">(p: Progress, key: K, value: Progress[K] | undefined): Progress {
  const next: Progress = { ...p };
  if (value && Object.keys(value).length) next[key] = value;
  else delete next[key];
  return next;
}

export const commScenarioExists = (p: Pick<Progress, "customCommScenarios">, id: string) => isBuiltinCommScenarioId(id) || !!p.customCommScenarios?.[id];

/* ---------- scenarios ---------- */

export interface CommScenarioInput {
  label: string;
  fr?: string;
  desc?: string;
}

export function applyCreateCommScenario(p: Progress, input: CommScenarioInput, opts: { now?: number; id?: string } = {}): { p: Progress; result: Result<string> } {
  const now = opts.now ?? Date.now();
  if (Object.keys(p.customCommScenarios ?? {}).length >= MAX_CUSTOM_COMM_SCENARIOS) return { p, result: fail(`自建情景最多 ${MAX_CUSTOM_COMM_SCENARIOS} 个`) };
  let id = opts.id ?? `cs-${commRandomId()}`;
  while (!opts.id && p.customCommScenarios?.[id]) id = `cs-${commRandomId()}`;
  if (!CUSTOM_COMM_SCENARIO_ID.test(id)) return { p, result: fail("编号不合法") };
  const t = after(now, p.tombstones?.[`commScenario:${id}`]);
  const s = sanitizeCustomCommScenario(id, { ...input, id, order: t, created: t, updatedAt: t });
  if (!s) return { p, result: fail("要写情景名称") };
  const next = clearTombstone(withField(p, "customCommScenarios", { ...(p.customCommScenarios ?? {}), [id]: s }), `commScenario:${id}`);
  return { p: next, result: { ok: true, value: id } };
}

export function applyUpdateCommScenario(p: Progress, id: string, patch: Partial<CommScenarioInput>, now = Date.now()): { p: Progress; result: Result<string> } {
  const prev = p.customCommScenarios?.[id];
  if (!prev) return { p, result: fail("这个情景已经不在了") };
  const s = sanitizeCustomCommScenario(id, { ...prev, ...patch, id, updatedAt: after(now, prev.updatedAt) });
  if (!s) return { p, result: fail("要写情景名称") };
  if (canonicalJson({ ...s, updatedAt: 0 }) === canonicalJson({ ...prev, updatedAt: 0 })) return { p, result: { ok: true, value: id } };
  return { p: withField(p, "customCommScenarios", { ...p.customCommScenarios, [id]: s }), result: { ok: true, value: id } };
}

/** Delete a custom scenario: its topics (and their phrases, notes and card links) go with it; one tombstone. */
export function applyDeleteCommScenario(p: Progress, id: string, now = Date.now()): Progress {
  const prev = p.customCommScenarios?.[id];
  if (!prev) return p;
  let next = withField(p, "customCommScenarios", without(p.customCommScenarios, id));
  next = markTombstone(next, `commScenario:${id}`, after(now, prev.updatedAt));
  return cleanupCustomOrphans(next);
}

/* ---------- phrases ---------- */

export interface CommPhraseInput {
  fr: string;
  zh: string;
  register?: CommRegister | null;
  note?: string;
  reply?: string;
}

const draftPhrase = (id: string, input: CommPhraseInput, created: number, updatedAt: number, frRev?: string): CustomCommPhrase | null =>
  sanitizeCommPhrase({
    id,
    fr: input.fr,
    zh: input.zh,
    ...(input.register ? { register: input.register } : {}),
    note: input.note ?? "",
    reply: input.reply ?? "",
    ...(frRev ? { frRev } : {}),
    created,
    updatedAt,
  });

/** A new revision id for a phrase's French (never reused: a change back, or two devices at once, get different ones). */
const newFrRev = () => commRandomId().slice(0, 8);

/** The phrases a topic holds now, where they live, their cap and the time of the tombstone over all of them. */
function phraseHome(p: Progress, topicId: string): { list: CustomCommPhrase[]; cap: number; parentAt: number; parentTomb: number } | null {
  if (BUILTIN_COMM_TOPIC_IDS.has(topicId)) {
    const o = p.commOverlays?.[topicId];
    return { list: o?.phrases ?? [], cap: MAX_COMM_OVERLAY_PHRASES, parentAt: o?.updatedAt ?? 0, parentTomb: p.tombstones?.[`commOverlay:${topicId}`] ?? 0 };
  }
  const t = p.customCommTopics?.[topicId];
  if (!t) return null;
  return { list: t.phrases, cap: MAX_COMM_TOPIC_PHRASES, parentAt: t.updatedAt, parentTomb: p.tombstones?.[`commTopic:${topicId}`] ?? 0 };
}

/** Write a topic's phrase list back (an overlay or a custom topic), with its new time. */
function putPhrases(p: Progress, topicId: string, list: CustomCommPhrase[], t: number): Progress {
  if (BUILTIN_COMM_TOPIC_IDS.has(topicId)) {
    const prev = p.commOverlays?.[topicId];
    const draft: CommTopicOverlay = { ...(prev ?? { updatedAt: 0 }), phrases: list, updatedAt: Math.max(prev?.updatedAt ?? 0, t) };
    if (!list.length) delete draft.phrases;
    const o = sanitizeCommOverlay(draft);
    const overlays = { ...(p.commOverlays ?? {}) };
    if (o) overlays[topicId] = o;
    else delete overlays[topicId];
    return withField(p, "commOverlays", overlays);
  }
  const prev = p.customCommTopics![topicId];
  const topic = sanitizeCustomCommTopic(topicId, { ...prev, phrases: list, updatedAt: Math.max(prev.updatedAt, t) });
  if (!topic) return p;
  return withField(p, "customCommTopics", { ...p.customCommTopics, [topicId]: topic });
}

/** Add a phrase to a built-in topic (as the learner's addition) or to a custom topic. */
export function applyAddCommPhrase(p: Progress, topicId: string, input: CommPhraseInput, opts: { now?: number; id?: string } = {}): { p: Progress; result: Result<string> } {
  const now = opts.now ?? Date.now();
  const home = phraseHome(p, topicId);
  if (!home) return { p, result: fail("这个主题已经不在了") };
  if (BUILTIN_COMM_TOPIC_IDS.has(topicId) && !p.commOverlays?.[topicId] && Object.keys(p.commOverlays ?? {}).length >= MAX_COMM_OVERLAYS)
    return { p, result: fail(`最多给 ${MAX_COMM_OVERLAYS} 个内置主题添加内容`) };
  if (home.list.length >= home.cap) return { p, result: fail(`每个主题最多 ${home.cap} 条自己添加的表达`) };
  let id = opts.id ?? `cp-${commRandomId()}`;
  while (!opts.id && home.list.some((x) => x.id === id)) id = `cp-${commRandomId()}`;
  if (!CUSTOM_COMM_PHRASE_ID.test(id)) return { p, result: fail("编号不合法") };
  const t = after(now, Math.max(home.parentAt, home.parentTomb, p.tombstones?.[`commPhrase:${topicId}:${id}`] ?? 0));
  const phrase = draftPhrase(id, input, t, t);
  if (!phrase || !phrase.zh) return { p, result: fail("要写法语表达和中文意思") };
  const key = commPhraseContentKey(phrase);
  if (home.list.some((x) => commPhraseContentKey(x) === key)) return { p, result: fail("这个主题里已经有这条表达了") };
  return { p: putPhrases(p, topicId, [...home.list, phrase], t), result: { ok: true, value: id } };
}

export function applyUpdateCommPhrase(p: Progress, topicId: string, phraseId: string, input: CommPhraseInput, now = Date.now()): { p: Progress; result: Result<string> } {
  const home = phraseHome(p, topicId);
  const old = home?.list.find((x) => x.id === phraseId);
  if (!home || !old) return { p, result: fail("这条表达已经不在了") };
  const t = after(now, Math.max(old.updatedAt, home.parentAt));
  // the same French keeps its revision (and its card); other French gets a new revision, so a card link made for
  // the old wording never counts again — also after a change back, or a different change on another device
  const sameFr = normComm(commLine(input.fr, COMM_LEN.phraseFr)) === normComm(old.fr);
  const phrase = draftPhrase(phraseId, input, old.created, t, sameFr ? old.frRev : newFrRev());
  if (!phrase || !phrase.zh) return { p, result: fail("要写法语表达和中文意思") };
  const key = commPhraseContentKey(phrase);
  if (home.list.some((x) => x.id !== phraseId && commPhraseContentKey(x) === key)) return { p, result: fail("这个主题里已经有这条表达了") };
  if (canonicalJson({ ...phrase, updatedAt: 0 }) === canonicalJson({ ...old, updatedAt: 0 })) return { p, result: { ok: true, value: phraseId } };
  let next = putPhrases(p, topicId, home.list.map((x) => (x.id === phraseId ? phrase : x)), t);
  // other French: the card made from the old sentence keeps its reviews, but the phrase is no longer that card
  if (!sameFr) next = withField(next, "commCardLinks", without(next.commCardLinks, phraseId));
  return { p: next, result: { ok: true, value: phraseId } };
}

/** Remove one phrase the learner added (one `commPhrase:` tombstone). */
export function applyRemoveCommPhrase(p: Progress, topicId: string, phraseId: string, now = Date.now()): Progress {
  const home = phraseHome(p, topicId);
  const old = home?.list.find((x) => x.id === phraseId);
  if (!home || !old) return p;
  const t = after(now, Math.max(old.updatedAt, home.parentAt));
  let next = putPhrases(p, topicId, home.list.filter((x) => x.id !== phraseId), t);
  next = markTombstone(next, `commPhrase:${topicId}:${phraseId}`, after(now, old.updatedAt));
  return cleanupCustomOrphans(next);
}

/** Move a phrase to another topic (edited on the way): removed there, added here; its card link follows it. */
export function applyMoveCommPhrase(p: Progress, fromTopic: string, phraseId: string, toTopic: string, input: CommPhraseInput, now = Date.now()): { p: Progress; result: Result<string> } {
  if (fromTopic === toTopic) return applyUpdateCommPhrase(p, fromTopic, phraseId, input, now);
  const old = phraseHome(p, fromTopic)?.list.find((x) => x.id === phraseId);
  if (!old) return { p, result: fail("这条表达已经不在了") };
  const link = parseCommCardLink(p.commCardLinks?.[phraseId]);
  const added = applyAddCommPhrase(p, toTopic, input, { now });
  if (!added.result.ok) return added;
  let next = applyRemoveCommPhrase(added.p, fromTopic, phraseId, now);
  // the card link follows the phrase (whose new id starts at the first revision), unless the link was made for an older
  // wording or the French changed on the way (then the old card is no longer it)
  if (
    link &&
    link.frRev === (old.frRev ?? "") &&
    normComm(commLine(input.fr, COMM_LEN.phraseFr)) === normComm(old.fr) &&
    Object.keys(next.commCardLinks ?? {}).length < MAX_COMM_CARD_LINKS
  )
    next = withField(next, "commCardLinks", { ...(next.commCardLinks ?? {}), [added.result.value]: formatCommCardLink(link.wordId, "") });
  return { p: cleanupCustomOrphans(next), result: added.result };
}

/* ---------- topics ---------- */

export interface CommTopicInput {
  scenarioId: string;
  level?: CommLevel;
  title: string;
  fr?: string;
  summary?: string;
  tips?: string[];
  dialogue?: CommDialogueLine[];
  /** First phrases (written with the topic). */
  phrases?: CommPhraseInput[];
  note?: string;
}

export function applyCreateCommTopic(p: Progress, input: CommTopicInput, opts: { now?: number; id?: string } = {}): { p: Progress; result: Result<string> } {
  const now = opts.now ?? Date.now();
  if (Object.keys(p.customCommTopics ?? {}).length >= MAX_CUSTOM_COMM_TOPICS) return { p, result: fail(`自建主题最多 ${MAX_CUSTOM_COMM_TOPICS} 个`) };
  if (!isCommScenarioRef(input.scenarioId) || !commScenarioExists(p, input.scenarioId)) return { p, result: fail("请选择一个情景") };
  let id = opts.id ?? `ct-${commRandomId()}`;
  while (!opts.id && p.customCommTopics?.[id]) id = `ct-${commRandomId()}`;
  if (!CUSTOM_COMM_TOPIC_ID.test(id)) return { p, result: fail("编号不合法") };
  const t = after(now, p.tombstones?.[`commTopic:${id}`]);
  const phrases: CustomCommPhrase[] = [];
  const keys = new Set<string>();
  for (const [i, ph] of (input.phrases ?? []).entries()) {
    if (phrases.length >= MAX_COMM_TOPIC_PHRASES) break;
    const made = draftPhrase(`cp-${commRandomId()}`, ph, t + i, t + i);
    if (!made || !made.zh) continue;
    const key = commPhraseContentKey(made);
    if (keys.has(key)) continue;
    keys.add(key);
    phrases.push(made);
  }
  const note = (input.note ?? "").trim();
  const topic = sanitizeCustomCommTopic(id, {
    id,
    scenarioId: input.scenarioId,
    scenarioUpdatedAt: t,
    level: input.level ?? "B1",
    title: input.title,
    fr: input.fr ?? "",
    summary: input.summary ?? "",
    tips: input.tips ?? [],
    dialogue: input.dialogue ?? [],
    metaUpdatedAt: t,
    phrases,
    ...(note ? { note, noteUpdatedAt: t } : {}),
    created: t,
    updatedAt: t,
  });
  if (!topic) return { p, result: fail("要写主题标题") };
  const next = clearTombstone(withField(p, "customCommTopics", { ...(p.customCommTopics ?? {}), [id]: topic }), `commTopic:${id}`);
  return { p: next, result: { ok: true, value: id } };
}

export type CommTopicPatch = Partial<Omit<CommTopicInput, "phrases" | "note">>;

const metaOf = (t: Pick<CustomCommTopic, "level" | "title" | "fr" | "summary" | "tips" | "dialogue">) =>
  canonicalJson({ level: t.level, title: t.title, fr: t.fr, summary: t.summary, tips: t.tips, dialogue: t.dialogue });

/** Edit a custom topic: a move to another scenario and the text each carry their own time. */
export function applyUpdateCommTopic(p: Progress, id: string, patch: CommTopicPatch, now = Date.now()): { p: Progress; result: Result<string> } {
  const prev = p.customCommTopics?.[id];
  if (!prev) return { p, result: fail("这个主题已经不在了") };
  if (patch.scenarioId !== undefined && (!isCommScenarioRef(patch.scenarioId) || !commScenarioExists(p, patch.scenarioId))) return { p, result: fail("请选择一个情景") };
  const probe = sanitizeCustomCommTopic(id, { ...prev, ...patch, id });
  if (!probe) return { p, result: fail("要写主题标题") };
  const moved = probe.scenarioId !== prev.scenarioId;
  const metaChanged = metaOf(probe) !== metaOf(prev);
  if (!moved && !metaChanged) return { p, result: { ok: true, value: id } };
  const draft: CustomCommTopic = {
    ...probe,
    scenarioUpdatedAt: moved ? after(now, prev.scenarioUpdatedAt) : prev.scenarioUpdatedAt,
    metaUpdatedAt: metaChanged ? after(now, prev.metaUpdatedAt) : prev.metaUpdatedAt,
  };
  draft.updatedAt = Math.max(after(now, prev.updatedAt), customCommTopicLatest(draft));
  const topic = sanitizeCustomCommTopic(id, draft);
  if (!topic) return { p, result: fail("要写主题标题") };
  return { p: withField(p, "customCommTopics", { ...p.customCommTopics, [id]: topic }), result: { ok: true, value: id } };
}

/** Delete a custom topic with all its phrases and note (one tombstone). */
export function applyDeleteCommTopic(p: Progress, id: string, now = Date.now()): Progress {
  const prev = p.customCommTopics?.[id];
  if (!prev) return p;
  let next = withField(p, "customCommTopics", without(p.customCommTopics, id));
  next = markTombstone(next, `commTopic:${id}`, after(now, prev.updatedAt));
  return cleanupCustomOrphans(next);
}

/** Set (or clear, with "") the learner's note on a topic: an overlay note on a built-in topic, the note of a custom one. */
export function applySetCommNote(p: Progress, topicId: string, note: string, now = Date.now()): { p: Progress; result: Result<string> } {
  const clean = commText(note, COMM_LEN.note);
  if (BUILTIN_COMM_TOPIC_IDS.has(topicId)) {
    const prev = p.commOverlays?.[topicId];
    if (!prev && !clean) return { p, result: { ok: true, value: topicId } };
    if ((prev?.note ?? "") === clean) return { p, result: { ok: true, value: topicId } };
    if (!prev && Object.keys(p.commOverlays ?? {}).length >= MAX_COMM_OVERLAYS) return { p, result: fail(`最多给 ${MAX_COMM_OVERLAYS} 个内置主题添加内容`) };
    const t = after(now, Math.max(prev?.noteUpdatedAt ?? 0, prev?.updatedAt ?? 0, p.tombstones?.[`commOverlay:${topicId}`] ?? 0));
    const draft: CommTopicOverlay = { ...(prev ?? { updatedAt: 0 }), noteUpdatedAt: t, updatedAt: t };
    if (clean) draft.note = clean;
    else delete draft.note;
    const o = sanitizeCommOverlay(draft);
    const overlays = { ...(p.commOverlays ?? {}) };
    if (o) overlays[topicId] = o;
    else delete overlays[topicId];
    return { p: withField(p, "commOverlays", overlays), result: { ok: true, value: topicId } };
  }
  const prev = p.customCommTopics?.[topicId];
  if (!prev) return { p, result: fail("这个主题已经不在了") };
  if ((prev.note ?? "") === clean) return { p, result: { ok: true, value: topicId } };
  const t = after(now, Math.max(prev.noteUpdatedAt ?? 0, prev.updatedAt));
  const draft: CustomCommTopic = { ...prev, noteUpdatedAt: t, updatedAt: t };
  if (clean) draft.note = clean;
  else delete draft.note;
  const topic = sanitizeCustomCommTopic(topicId, draft);
  if (!topic) return { p, result: fail("保存失败") };
  return { p: withField(p, "customCommTopics", { ...p.customCommTopics, [topicId]: topic }), result: { ok: true, value: topicId } };
}

/** Clear everything the learner added to a built-in topic (phrases and note; one tombstone). */
export function applyClearCommOverlay(p: Progress, topicId: string, now = Date.now()): Progress {
  const prev = p.commOverlays?.[topicId];
  if (!prev) return p;
  const latest = Math.max(prev.updatedAt, prev.noteUpdatedAt ?? 0, ...(prev.phrases ?? []).map((x) => x.updatedAt));
  let next = withField(p, "commOverlays", without(p.commOverlays, topicId));
  next = markTombstone(next, `commOverlay:${topicId}`, after(now, latest));
  return cleanupCustomOrphans(next);
}

/* ---------- store actions ---------- */

export const createCommScenario = (input: CommScenarioInput) => run((p) => applyCreateCommScenario(p, input));
export const updateCommScenario = (id: string, patch: Partial<CommScenarioInput>) => run((p) => applyUpdateCommScenario(p, id, patch));
export const deleteCommScenario = (id: string) => store.progress((p) => applyDeleteCommScenario(p, id));
export const createCommTopic = (input: CommTopicInput) => run((p) => applyCreateCommTopic(p, input));
export const updateCommTopic = (id: string, patch: CommTopicPatch) => run((p) => applyUpdateCommTopic(p, id, patch));
export const deleteCommTopic = (id: string) => store.progress((p) => applyDeleteCommTopic(p, id));
export const addCommPhrase = (topicId: string, input: CommPhraseInput) => run((p) => applyAddCommPhrase(p, topicId, input));
export const updateCommPhrase = (topicId: string, phraseId: string, input: CommPhraseInput) => run((p) => applyUpdateCommPhrase(p, topicId, phraseId, input));
export const moveCommPhrase = (fromTopic: string, phraseId: string, toTopic: string, input: CommPhraseInput) =>
  run((p) => applyMoveCommPhrase(p, fromTopic, phraseId, toTopic, input));
export const removeCommPhrase = (topicId: string, phraseId: string) => store.progress((p) => applyRemoveCommPhrase(p, topicId, phraseId));
export const setCommNote = (topicId: string, note: string) => run((p) => applySetCommNote(p, topicId, note));
export const clearCommOverlay = (topicId: string) => store.progress((p) => applyClearCommOverlay(p, topicId));

/**
 * Several steps in one store update (a new scenario, then a new topic in it, then a phrase): either all of them are
 * saved or none (a failing step leaves the progress as it was, so a cancelled or failed form leaves nothing empty behind).
 */
export function commitCommSteps<T>(steps: (p: Progress) => { p: Progress; result: Result<T> }): Result<T> {
  return run((p) => {
    const out = steps(p);
    return out.result.ok ? out : { p, result: out.result };
  });
}

/* ---------- 加入卡组: phrases as word cards in the deck "交际表达" ---------- */

/** The phrase as the deck sees it. */
export interface CommCardPhrase {
  id: string;
  fr: string;
  zh: string;
  register?: CommRegister;
  note?: string;
  reply?: string;
  /** Revision of a learner phrase's French (unset = the first; built-in phrases have none). */
  frRev?: string;
}

export interface CommCardContext {
  scenarioLabel: string;
  topicTitle: string;
  /** A dialogue line using the phrase, kept as the card's example. */
  dialogueEx?: { fr: string; zh: string };
}

/** The card a long phrase (> 80 characters) or an ambiguous one is made from in the word form. */
export const MAX_COMM_CARD_WORD = 80;

const inAnyDeck = (p: Pick<Progress, "decks">, wordId: string) => !!p.decks?.some((d) => d.words.includes(wordId));
const wordExists = (atlas: Pick<Atlas, "byId">, p: Pick<Progress, "custom">, wordId: string) => atlas.byId.has(wordId) || !!p.custom?.[wordId];

/** The one existing card spelled like the phrase (several of the same spelling: the one whose gloss fits), or null. */
function existingWord(atlas: Atlas, phrase: Pick<CommCardPhrase, "fr" | "zh">): { word: WordRef | null; ambiguous: boolean } {
  const same = findExact(atlas, phrase.fr);
  if (same.length <= 1) return { word: same[0] ?? null, ambiguous: false };
  const zh = phrase.zh.trim();
  const fits = zh ? same.filter((w) => senseGlosses(w).some((g) => !!g && (g.includes(zh) || zh.includes(g)))) : [];
  return fits.length === 1 ? { word: fits[0], ambiguous: false } : { word: null, ambiguous: true };
}

/** The card a phrase is linked to, when the link was made for the phrase's current French revision. */
function linkedWord(p: Pick<Progress, "commCardLinks">, phrase: Pick<CommCardPhrase, "id" | "frRev">): string | undefined {
  const link = parseCommCardLink(p.commCardLinks?.[phrase.id]);
  return link && link.frRev === (phrase.frRev ?? "") ? link.wordId : undefined;
}

/** Whether a phrase is already a card in one of the learner's decks (by its link, else by an exact spelling match). */
export function getCommPhraseCardState(
  atlas: Atlas,
  p: Pick<Progress, "decks" | "custom" | "commCardLinks">,
  phrase: Pick<CommCardPhrase, "id" | "fr" | "zh" | "frRev">,
): { inDeck: boolean; wordId?: string } {
  const linked = linkedWord(p, phrase);
  if (linked && wordExists(atlas, p, linked) && inAnyDeck(p, linked)) return { inDeck: true, wordId: linked };
  const { word } = existingWord(atlas, phrase);
  if (word && inAnyDeck(p, word.id)) return { inDeck: true, wordId: word.id };
  return { inDeck: false };
}

/** The deck note for a phrase: register, scenario and topic. */
export function commDeckNote(phrase: Pick<CommCardPhrase, "register">, ctx: Pick<CommCardContext, "scenarioLabel" | "topicTitle">): string {
  return [phrase.register ? COMM_REGISTER_LABEL[phrase.register] : "", ctx.scenarioLabel, ctx.topicTitle].filter(Boolean).join(" · ").slice(0, 200);
}

function cardNote(phrase: CommCardPhrase, ctx: CommCardContext): string {
  return [`交际 · ${commDeckNote(phrase, ctx)}`, phrase.note ?? "", phrase.reply ? `回应：${phrase.reply}` : ""].filter(Boolean).join("\n");
}

/**
 * The deck "交际表达" (fixed id d-commexpr) with it present: made again after a deletion with `created` after the
 * deletion's tombstone, which is kept. A merge (sync, another tab) then drops any copy of the deleted generation
 * (`created` not after the tombstone) and its words, and keeps this one.
 */
export function applyEnsureCommDeck(p: Progress, now = Date.now()): Progress {
  if (p.decks?.some((d) => d.id === COMM_DECK_ID)) return p;
  const td = p.tombstones?.[`deck:${COMM_DECK_ID}`] ?? 0;
  const deck = { id: COMM_DECK_ID, name: COMM_DECK_NAME, created: Math.max(now, td + 1), words: [] as string[] };
  return { ...p, decks: [...(p.decks ?? []), deck] };
}

export function ensureCommDeck(): void {
  store.progress((p) => applyEnsureCommDeck(p));
}

/**
 * Link a phrase to its card, for the phrase's French revision `frRev` (within MAX_COMM_CARD_LINKS, as an import keeps
 * them; relinking an existing phrase always works).
 */
export function applyCommLink(p: Progress, phraseId: string, wordId: string, frRev = ""): Progress {
  const value = formatCommCardLink(wordId, frRev);
  if (p.commCardLinks?.[phraseId] === value) return p;
  const links = p.commCardLinks ?? {};
  if (!(phraseId in links) && Object.keys(links).length >= MAX_COMM_CARD_LINKS) return p;
  return { ...p, commCardLinks: { ...links, [phraseId]: value } };
}

function link(phraseId: string, wordId: string, frRev = ""): void {
  store.progress((p) => applyCommLink(p, phraseId, wordId, frRev));
}

/** A card saved from the word form for a phrase: into the deck, with the deck note, linked to the phrase. */
export function bindCommPhraseCard(phraseId: string, wordId: string, deckNote = "", frRev = ""): void {
  ensureCommDeck();
  addToDeck(COMM_DECK_ID, wordId);
  if (deckNote) setDeckNote(COMM_DECK_ID, wordId, deckNote);
  link(phraseId, wordId, frRev);
}

/** A phrase as it is now: its French and revision (built-in phrases never change), or null when it is gone. */
export function currentCommPhrase(p: Pick<Progress, "customCommTopics" | "commOverlays">, phraseId: string): { fr: string; frRev: string } | "builtin" | null {
  if (builtinCommPhraseTopic(phraseId) !== null) return "builtin";
  for (const t of Object.values(p.customCommTopics ?? {})) {
    const ph = t.phrases.find((x) => x.id === phraseId);
    if (ph) return { fr: ph.fr, frRev: ph.frRev ?? "" };
  }
  for (const o of Object.values(p.commOverlays ?? {})) {
    const ph = o.phrases?.find((x) => x.id === phraseId);
    if (ph) return { fr: ph.fr, frRev: ph.frRev ?? "" };
  }
  return null;
}

/** The phrase a word form was opened for, as it was then. */
export interface CommCardTarget {
  phraseId: string;
  fr: string;
  frRev?: string;
}

/**
 * A card saved (or picked) in the word form opened for a phrase: always put in "交际表达" (with the deck note), and
 * linked to the phrase only when the phrase is still there with the same French (another tab or device may have
 * changed or deleted it while the form was open). Returns whether it was linked.
 */
export function bindCommPhraseCardChecked(target: CommCardTarget, wordId: string, deckNote = ""): boolean {
  ensureCommDeck();
  addToDeck(COMM_DECK_ID, wordId);
  if (deckNote) setDeckNote(COMM_DECK_ID, wordId, deckNote);
  const now = currentCommPhrase(store.get().progress, target.phraseId);
  const same = now === "builtin" || (!!now && now.frRev === (target.frRev ?? "") && normComm(now.fr) === normComm(target.fr));
  if (same) link(target.phraseId, wordId, target.frRev ?? "");
  return same;
}

export type AddCommCardResult =
  | { action: "added"; wordId: string; created: boolean }
  | { action: "exists"; wordId: string }
  /** Too long for a headword, or several cards of that spelling: the word form opens with this seed. */
  | { action: "open-form"; seed: Seed; reason: "long" | "ambiguous"; deckNote: string };

/**
 * Put a phrase in the deck "交际表达": the existing card of that spelling when there is exactly one (its meaning is never
 * changed, the deck note carries the context), otherwise a new card ("loc."). A phrase too long for a card, or one
 * whose spelling matches several cards, opens the word form instead (nothing is created until it is saved).
 */
export function addCommPhraseToCardDeck(atlas: Atlas, phrase: CommCardPhrase, ctx: CommCardContext): AddCommCardResult {
  const p = store.get().progress;
  const state = getCommPhraseCardState(atlas, p, phrase);
  const rev = phrase.frRev ?? "";
  if (state.inDeck && state.wordId) {
    link(phrase.id, state.wordId, rev);
    return { action: "exists", wordId: state.wordId };
  }
  const deckNote = commDeckNote(phrase, ctx);
  // its card was taken out of the deck (paused) but still exists: put that card back, never a second one
  const linked = linkedWord(p, phrase);
  if (linked && wordExists(atlas, p, linked)) {
    bindCommPhraseCard(phrase.id, linked, deckNote, rev);
    return { action: "added", wordId: linked, created: false };
  }
  const { word, ambiguous } = existingWord(atlas, phrase);
  if (phrase.fr.length > MAX_COMM_CARD_WORD || ambiguous) {
    const seed: Seed = {
      w: phrase.fr.slice(0, MAX_COMM_CARD_WORD),
      pos: "loc.",
      zh: phrase.zh,
      ipa: "",
      senses: [],
      ex: [{ fr: phrase.fr, zh: phrase.zh }, ...(ctx.dialogueEx ? [ctx.dialogueEx] : [])],
      col: [],
      fam: [],
      syn: [],
      ant: [],
      note: cardNote(phrase, ctx),
    };
    return { action: "open-form", seed, reason: ambiguous ? "ambiguous" : "long", deckNote };
  }
  if (word) {
    bindCommPhraseCard(phrase.id, word.id, deckNote, rev);
    return { action: "added", wordId: word.id, created: false };
  }
  ensureCommDeck();
  const wordId = createCustomWord({ w: phrase.fr, pos: "loc.", zh: phrase.zh, ex: ctx.dialogueEx ? [ctx.dialogueEx] : [], note: cardNote(phrase, ctx), auto: false }, COMM_DECK_ID);
  setDeckNote(COMM_DECK_ID, wordId, deckNote);
  link(phrase.id, wordId, rev);
  return { action: "added", wordId, created: true };
}
