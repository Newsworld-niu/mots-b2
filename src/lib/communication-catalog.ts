/**
 * 交际 catalogue: the built-in scenarios / topics / phrases with the learner's own ones put in place (custom scenarios
 * and topics, phrases and notes added to built-in topics), plus search. Pure; shared by the 交际 page, its form and
 * the search palette (all loaded on demand, never by the entry bundle).
 */
import { foldAccents } from "./accent";
import { COMM_SCENARIOS, COMM_TOPICS } from "./communication-data";
import {
  sortCommPhrases,
  type CommDialogueLine,
  type CommLevel,
  type CommRegister,
  type CommTopicOverlay,
  type CustomCommPhrase,
  type CustomCommScenario,
  type CustomCommTopic,
} from "./communication-schema";

export interface CommUserSource {
  customCommScenarios?: Record<string, CustomCommScenario>;
  customCommTopics?: Record<string, CustomCommTopic>;
  commOverlays?: Record<string, CommTopicOverlay>;
}

export interface CommPhraseView {
  id: string;
  fr: string;
  zh: string;
  register?: CommRegister;
  note?: string;
  reply?: string;
  /** Revision of a learner phrase's French (unset = the first; built-in phrases have none). */
  frRev?: string;
  /** Written by the learner ("cp-…"). */
  mine: boolean;
  topicId: string;
  scenarioId: string;
}

export interface CommTopicView {
  id: string;
  scenarioId: string;
  level: CommLevel;
  title: string;
  fr: string;
  summary: string;
  tips: string[];
  dialogue: CommDialogueLine[];
  phrases: CommPhraseView[];
  /** A built-in topic (its own text cannot be edited; phrases and a note can be added). */
  builtin: boolean;
  /** Made by the learner, or a built-in topic the learner added phrases or a note to. */
  mine: boolean;
  note?: string;
}

export interface CommScenarioView {
  id: string;
  label: string;
  fr: string;
  desc: string;
  builtin: boolean;
  topics: CommTopicView[];
}

export interface CommCatalog {
  scenarios: CommScenarioView[];
  scenarioById: Map<string, CommScenarioView>;
  topicById: Map<string, CommTopicView>;
  phraseById: Map<string, CommPhraseView>;
  topicCount: number;
  phraseCount: number;
}

const toView = (p: CustomCommPhrase, topicId: string, scenarioId: string): CommPhraseView => {
  const v: CommPhraseView = { id: p.id, fr: p.fr, zh: p.zh, mine: true, topicId, scenarioId };
  if (p.register) v.register = p.register;
  if (p.note) v.note = p.note;
  if (p.reply) v.reply = p.reply;
  if (p.frRev) v.frRev = p.frRev;
  return v;
};

let memo: { cs: unknown; ct: unknown; co: unknown; cat: CommCatalog } | null = null;

/** The catalogue for the learner's data (the last one is kept, so the same data gives the same object). */
export function buildCommCatalog(src: CommUserSource): CommCatalog {
  if (memo && memo.cs === src.customCommScenarios && memo.ct === src.customCommTopics && memo.co === src.commOverlays) return memo.cat;
  const scenarios: CommScenarioView[] = COMM_SCENARIOS.map((s) => ({ ...s, builtin: true, topics: [] }));
  const customScenarios = Object.values(src.customCommScenarios ?? {}).sort((a, b) => a.order - b.order || a.created - b.created || (a.id < b.id ? -1 : 1));
  for (const s of customScenarios) scenarios.push({ id: s.id, label: s.label, fr: s.fr, desc: s.desc ?? "", builtin: false, topics: [] });
  const scenarioById = new Map(scenarios.map((s) => [s.id, s]));
  const topicById = new Map<string, CommTopicView>();
  const phraseById = new Map<string, CommPhraseView>();

  for (const t of COMM_TOPICS) {
    const sc = scenarioById.get(t.scenarioId);
    if (!sc) continue;
    const overlay = src.commOverlays?.[t.id];
    const phrases: CommPhraseView[] = [
      ...t.phrases.map((p) => ({ ...p, mine: false, topicId: t.id, scenarioId: t.scenarioId })),
      ...sortCommPhrases([...(overlay?.phrases ?? [])]).map((p) => toView(p, t.id, t.scenarioId)),
    ];
    const view: CommTopicView = {
      id: t.id,
      scenarioId: t.scenarioId,
      level: t.level,
      title: t.title,
      fr: t.fr,
      summary: t.summary,
      tips: t.tips,
      dialogue: t.dialogue,
      phrases,
      builtin: true,
      mine: !!overlay?.phrases?.length || !!overlay?.note,
    };
    if (overlay?.note) view.note = overlay.note;
    sc.topics.push(view);
    topicById.set(view.id, view);
  }
  const customTopics = Object.values(src.customCommTopics ?? {}).sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : 1));
  for (const t of customTopics) {
    const sc = scenarioById.get(t.scenarioId);
    if (!sc) continue;
    const view: CommTopicView = {
      id: t.id,
      scenarioId: t.scenarioId,
      level: t.level,
      title: t.title,
      fr: t.fr,
      summary: t.summary,
      tips: t.tips,
      dialogue: t.dialogue,
      phrases: t.phrases.map((p) => toView(p, t.id, t.scenarioId)),
      builtin: false,
      mine: true,
    };
    if (t.note) view.note = t.note;
    sc.topics.push(view);
    topicById.set(view.id, view);
  }
  let phraseCount = 0;
  for (const t of topicById.values()) {
    for (const p of t.phrases) phraseById.set(p.id, p);
    phraseCount += t.phrases.length;
  }
  const cat: CommCatalog = { scenarios, scenarioById, topicById, phraseById, topicCount: topicById.size, phraseCount };
  memo = { cs: src.customCommScenarios, ct: src.customCommTopics, co: src.commOverlays, cat };
  return cat;
}

/* ---------- search ---------- */

/** Search text: accents and case folded, apostrophes and spaces normalised (so "deja" finds "déjà"). */
export const commFold = (s: string) => foldAccents(s).replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim();

const topicHayCache = new WeakMap<CommTopicView, string>();
const phraseHayCache = new WeakMap<CommPhraseView, string>();

export function topicHaystack(t: CommTopicView, sc?: CommScenarioView): string {
  const hit = topicHayCache.get(t);
  if (hit !== undefined) return hit;
  const hay = commFold(
    [t.title, t.fr, t.summary, t.level, ...t.tips, ...t.dialogue.flatMap((l) => [l.fr, l.zh]), t.note ?? "", sc?.label ?? "", sc?.fr ?? ""].join(" \u0001 "),
  );
  topicHayCache.set(t, hay);
  return hay;
}

export function phraseHaystack(p: CommPhraseView): string {
  const hit = phraseHayCache.get(p);
  if (hit !== undefined) return hit;
  const hay = commFold([p.fr, p.zh, p.note ?? "", p.reply ?? ""].join(" \u0001 "));
  phraseHayCache.set(p, hay);
  return hay;
}

export interface CommFilter {
  /** Free text (French without accents, or Chinese). */
  q?: string;
  register?: CommRegister | null;
  /** Only what the learner wrote. */
  mine?: boolean;
  /** Only this scenario. */
  scenarioId?: string | null;
}

export interface CommSearchResult {
  /** Topics to show, in catalogue order. */
  topics: CommTopicView[];
  /** Phrases that match the filter (empty when no filter is on). */
  phrases: CommPhraseView[];
  /** A text, register or 我添加的 filter is on. */
  active: boolean;
}

/**
 * Apply a filter. A phrase matches when its own text, its topic or its scenario matches the words; a topic is kept when
 * its own text matches (and no register filter is on) or one of its phrases matches.
 */
export function filterComm(cat: CommCatalog, f: CommFilter): CommSearchResult {
  const q = commFold(f.q ?? "");
  const words = q ? q.split(" ").filter(Boolean) : [];
  const active = words.length > 0 || !!f.register || !!f.mine;
  const topics: CommTopicView[] = [];
  const phrases: CommPhraseView[] = [];
  for (const sc of cat.scenarios) {
    if (f.scenarioId && sc.id !== f.scenarioId) continue;
    for (const t of sc.topics) {
      if (!active) {
        topics.push(t);
        continue;
      }
      const tHay = topicHaystack(t, sc);
      const topicText = words.every((w) => tHay.includes(w));
      const passes = (p: CommPhraseView) => (!f.register || p.register === f.register) && (!f.mine || p.mine);
      const own = (p: CommPhraseView) => words.every((w) => phraseHaystack(p).includes(w));
      const any = (p: CommPhraseView) => words.every((w) => phraseHaystack(p).includes(w) || tHay.includes(w));
      const topicOk = topicText && !f.register && (!f.mine || t.mine);
      if (topicOk || t.phrases.some((p) => passes(p) && any(p))) topics.push(t);
      // the quick-look list: phrases whose own words match (or every phrase of a matching topic once a register / 我添加的 filter narrows it)
      for (const p of t.phrases) if (passes(p) && (own(p) || ((f.register || f.mine) && any(p)))) phrases.push(p);
    }
  }
  return { topics, phrases: active ? phrases : [], active };
}

export interface CommPaletteHit {
  key: string;
  kind: "topic" | "phrase";
  scenarioId: string;
  topicId: string;
  title: string;
  sub: string;
}

/** Up to `limit` best hits for the search palette: topics whose title matches first, then phrases, then other topics. */
export function searchCommPalette(cat: CommCatalog, query: string, limit = 6): CommPaletteHit[] {
  const q = commFold(query);
  if (!q) return [];
  const words = q.split(" ").filter(Boolean);
  const title: CommPaletteHit[] = [];
  const phr: CommPaletteHit[] = [];
  const rest: CommPaletteHit[] = [];
  for (const sc of cat.scenarios) {
    for (const t of sc.topics) {
      const head = commFold([t.title, t.fr, sc.label, sc.fr].join(" "));
      const topicHit: CommPaletteHit = { key: `ct:${t.id}`, kind: "topic", scenarioId: sc.id, topicId: t.id, title: t.title, sub: `${sc.label} · ${t.fr || t.level}` };
      if (words.every((w) => head.includes(w))) title.push(topicHit);
      else if (words.every((w) => topicHaystack(t, sc).includes(w))) rest.push(topicHit);
      for (const p of t.phrases) {
        if (words.every((w) => phraseHaystack(p).includes(w)))
          phr.push({ key: `cp:${p.id}`, kind: "phrase", scenarioId: sc.id, topicId: t.id, title: p.fr, sub: `${p.zh} · ${t.title}` });
      }
    }
  }
  return [...title, ...phr, ...rest].slice(0, limit);
}
