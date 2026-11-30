/**
 * 交际 (Communication): ids, limits, persisted shapes and strict sanitizers for the learner's own scenarios, topics,
 * phrases, notes on built-in topics and phrase → word-card links (stored / synced / imported data is untrusted).
 *
 * Zero heavy dependencies: the entry bundle (store/types, store/sanitize, store/custom-merge, store/store) reads this
 * file, so it must never import the built-in communication content (lib/communication-data.ts), the page, the form
 * or the AI modules at runtime. The built-in id tables below are kept identical to the content by a unit test.
 */

/* ---------- ids ---------- */

/** A scenario (情景) the learner made. */
export const CUSTOM_COMM_SCENARIO_ID = /^cs-[a-z0-9]{4,24}$/;
/** A topic (主题) the learner made. */
export const CUSTOM_COMM_TOPIC_ID = /^ct-[a-z0-9]{4,24}$/;
/** A phrase (常用表达) the learner added, in a custom topic or on a built-in topic. */
export const CUSTOM_COMM_PHRASE_ID = /^cp-[a-z0-9]{4,24}$/;
/** Any phrase key (built-in "<topicId>-<n>" or "cp-…"), as commCardLinks stores it. */
export const COMM_PHRASE_KEY = /^[a-z0-9-]{2,60}$/;
/** The fixed word deck phrases are reviewed in (matches DECK_ID /^d-[a-z0-9]{4,24}$/). */
export const COMM_DECK_ID = "d-commexpr";
export const COMM_DECK_NAME = "交际表达";

/** Word card ids (mirrors store/types WORD_ID; not imported to keep this module free of store code). Never holds "@". */
const COMM_WORD_ID = /^[\p{L}\p{N}_.'’-]{1,80}$/u;
/** A revision of a learner phrase's French ("" = the first one; built-in phrases are always ""). */
export const COMM_FR_REV = /^[a-z0-9]{4,16}$/;

/**
 * A phrase → card link as stored: "<wordId>" for a phrase whose French was never changed (all built-in phrases), else
 * "<wordId>@<frRev>" — the revision of the French the card was made for, so a link made for an older wording never
 * counts for the phrase once its French changed (also when it changed back, or on two devices at once).
 */
export function parseCommCardLink(raw: unknown): { wordId: string; frRev: string } | null {
  if (typeof raw !== "string") return null;
  const at = raw.indexOf("@");
  if (at < 0) return COMM_WORD_ID.test(raw) ? { wordId: raw, frRev: "" } : null;
  const wordId = raw.slice(0, at);
  const frRev = raw.slice(at + 1);
  return COMM_WORD_ID.test(wordId) && COMM_FR_REV.test(frRev) ? { wordId, frRev } : null;
}

export const formatCommCardLink = (wordId: string, frRev?: string): string => (frRev ? `${wordId}@${frRev}` : wordId);

/** The 14 built-in scenarios, in their display order. */
export const BUILTIN_COMM_SCENARIO_ID_LIST = [
  "salutations",
  "restaurant",
  "courses",
  "transports",
  "hotel",
  "sante",
  "banque-admin",
  "telephone",
  "travail",
  "logement",
  "ecole",
  "opinion",
  "excuses-merci",
  "invitation",
] as const;

export const BUILTIN_COMM_SCENARIO_IDS: ReadonlySet<string> = new Set<string>(BUILTIN_COMM_SCENARIO_ID_LIST);

/** The 42 built-in topics → the scenario they belong to (three per scenario, in display order). */
export const BUILTIN_COMM_TOPIC_SCENARIO: Readonly<Record<string, string>> = {
  "saluer-aborder": "salutations",
  "presenter-introduire": "salutations",
  "prendre-conge": "salutations",
  "reserver-table": "restaurant",
  "commander-repas": "restaurant",
  "addition-avis": "restaurant",
  "essayer-conseil": "courses",
  "echange-remboursement": "courses",
  "marche-caisse": "courses",
  "demander-chemin": "transports",
  "gare-billets": "transports",
  "incident-retard": "transports",
  "arrivee-depart": "hotel",
  "probleme-chambre": "hotel",
  "tourisme-renseignements": "hotel",
  "rendez-vous-symptomes": "sante",
  "pharmacie-ordonnance": "sante",
  "urgence-remboursement": "sante",
  "ouvrir-compte-carte": "banque-admin",
  "prefecture-dossier": "banque-admin",
  "reclamation-service": "banque-admin",
  "appel-professionnel": "telephone",
  "annonce-questions": "telephone",
  "courriel-confirmation": "telephone",
  "entretien-motivation": "travail",
  "reunion-organisation": "travail",
  "conditions-teletravail": "travail",
  "visite-appartement": "logement",
  "etat-des-lieux-travaux": "logement",
  "voisinage-courtoisie": "logement",
  "cours-clarification": "ecole",
  "secretariat-encadrant": "ecole",
  "expose-travail-groupe": "ecole",
  "exprimer-structurer-avis": "opinion",
  "nuancer-desaccord": "opinion",
  "comparer-objections": "opinion",
  "presenter-excuses": "excuses-merci",
  "remercier-repondre": "excuses-merci",
  "feliciter-encourager": "excuses-merci",
  "proposer-sortie": "invitation",
  "accepter-organiser": "invitation",
  "decliner-negocier": "invitation",
};

export const BUILTIN_COMM_TOPIC_IDS: ReadonlySet<string> = new Set<string>(Object.keys(BUILTIN_COMM_TOPIC_SCENARIO));

export const isBuiltinCommScenarioId = (id: unknown): id is string => typeof id === "string" && BUILTIN_COMM_SCENARIO_IDS.has(id);
export const isBuiltinCommTopicId = (id: unknown): id is string => typeof id === "string" && BUILTIN_COMM_TOPIC_IDS.has(id);
/** A scenario a topic may live in: built-in, or the learner's own (which may arrive later through sync). */
export const isCommScenarioRef = (id: unknown): id is string =>
  isBuiltinCommScenarioId(id) || (typeof id === "string" && CUSTOM_COMM_SCENARIO_ID.test(id));

/** Every built-in topic holds exactly this many phrases, ids "<topic>-1" … "<topic>-8" (unit test). */
export const BUILTIN_COMM_TOPIC_PHRASES = 8;

/** A built-in phrase id is "<built-in topic id>-<n>" (n from 1 to 8); the content keeps to it (unit test). */
export function builtinCommPhraseTopic(id: string): string | null {
  const m = /^([a-z0-9-]+)-([1-8])$/.exec(id);
  return m && BUILTIN_COMM_TOPIC_IDS.has(m[1]) ? m[1] : null;
}

/** A key commCardLinks may hold: a built-in phrase id or a learner's phrase id ("cp-…"). */
export const isCommPhraseKey = (k: string): boolean => CUSTOM_COMM_PHRASE_ID.test(k) || builtinCommPhraseTopic(k) !== null;

/* ---------- limits ---------- */

export const MAX_CUSTOM_COMM_SCENARIOS = 60;
export const MAX_CUSTOM_COMM_TOPICS = 200;
export const MAX_COMM_OVERLAYS = 200;
export const MAX_COMM_TOPIC_TIPS = 8;
export const MAX_COMM_TOPIC_DIALOGUE = 16;
export const MAX_COMM_TOPIC_PHRASES = 40;
export const MAX_COMM_OVERLAY_PHRASES = 30;
export const MAX_COMM_CARD_LINKS = 1000;
/** Hard bound on links read from storage before stale ones are dropped (then cut to MAX_COMM_CARD_LINKS). */
export const MAX_COMM_CARD_LINKS_RAW = 4 * MAX_COMM_CARD_LINKS;

export const COMM_LEN = {
  scenarioLabel: 40,
  scenarioFr: 80,
  scenarioDesc: 200,
  topicTitle: 80,
  topicFr: 140,
  topicSummary: 1200,
  tip: 300,
  note: 1200,
  speaker: 40,
  lineFr: 300,
  lineZh: 300,
  phraseFr: 160,
  /** Built-in phrases stay short enough to become a word card as they are. */
  builtinPhraseFr: 80,
  phraseZh: 200,
  phraseNote: 240,
  phraseReply: 200,
} as const;

/* ---------- shapes ---------- */

export const COMM_REGISTERS = ["formel", "courant", "familier"] as const;
export type CommRegister = (typeof COMM_REGISTERS)[number];
export const COMM_REGISTER_LABEL: Record<CommRegister, string> = { formel: "正式", courant: "日常", familier: "口语" };

export const COMM_LEVELS = ["A2", "B1", "B2"] as const;
export type CommLevel = (typeof COMM_LEVELS)[number];

export interface CommDialogueLine {
  speaker: string;
  fr: string;
  zh: string;
}

/** A built-in phrase (lib/communication-data.ts). */
export interface CommPhrase {
  id: string;
  fr: string;
  zh: string;
  register: CommRegister;
  /** Usage note (语用提示). */
  note?: string;
  /** A natural reply to it (回应). */
  reply?: string;
}

/** A built-in topic. */
export interface CommTopic {
  id: string;
  scenarioId: string;
  level: CommLevel;
  title: string;
  fr: string;
  summary: string;
  tips: string[];
  dialogue: CommDialogueLine[];
  phrases: CommPhrase[];
}

/** A built-in scenario. */
export interface CommScenario {
  id: string;
  label: string;
  fr: string;
  desc: string;
}

export interface CustomCommScenario {
  id: string;
  label: string;
  fr: string;
  desc?: string;
  order: number;
  created: number;
  updatedAt: number;
}

export interface CustomCommPhrase {
  id: string;
  fr: string;
  zh: string;
  register?: CommRegister;
  note?: string;
  reply?: string;
  /** Revision of the French (unset = the first one); a new one each time the French really changes. */
  frRev?: string;
  created: number;
  updatedAt: number;
}

/**
 * A topic the learner made. Its parts carry their own times so that two devices editing different parts at once
 * (a title here, a phrase there, a move to another scenario, a cleared note) all keep their change on merge.
 */
export interface CustomCommTopic {
  id: string;
  /** A built-in scenario id or "cs-…". */
  scenarioId: string;
  scenarioUpdatedAt: number;
  level: CommLevel;
  title: string;
  fr: string;
  summary: string;
  tips: string[];
  dialogue: CommDialogueLine[];
  /** When level / title / fr / summary / tips / dialogue last changed. */
  metaUpdatedAt: number;
  /** Merged phrase by phrase ("cp-…"). */
  phrases: CustomCommPhrase[];
  note?: string;
  noteUpdatedAt?: number;
  created: number;
  updatedAt: number;
}

/** The learner's additions to a built-in topic: own phrases and / or a note. */
export interface CommTopicOverlay {
  phrases?: CustomCommPhrase[];
  note?: string;
  /** When the note was last set or cleared (kept after a clear so an older copy cannot bring the note back). */
  noteUpdatedAt?: number;
  updatedAt: number;
}

/** An overlay holds something the learner wrote (not only the time of a cleared note). */
export const commOverlayHasContent = (o: CommTopicOverlay | undefined): boolean => !!o && (!!o.phrases?.length || !!o.note);

/** The latest time any part of a custom topic changed. */
export const customCommTopicLatest = (t: Pick<CustomCommTopic, "created" | "scenarioUpdatedAt" | "metaUpdatedAt" | "noteUpdatedAt" | "phrases">): number =>
  Math.max(t.created, t.scenarioUpdatedAt, t.metaUpdatedAt, t.noteUpdatedAt ?? 0, ...t.phrases.map((p) => p.updatedAt));

/* ---------- helpers ---------- */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, lo = -Infinity, hi = Infinity): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const ts = (v: unknown): number => (num(v, 0) ? v : 0);
// eslint-disable-next-line no-control-regex
const CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
/** One line of text: control characters and runs of spaces removed, cut to `max`. */
export const commLine = (v: unknown, max: number): string =>
  typeof v === "string" ? v.replace(CTRL, "").replace(/\s+/g, " ").trim().slice(0, max).trim() : "";
/** A paragraph (line breaks kept). */
export const commText = (v: unknown, max: number): string =>
  typeof v === "string"
    ? v
        .replace(CTRL, "")
        .replace(/\r\n?/g, "\n")
        .split("\n")
        .map((l) => l.replace(/[ \t]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim()
        .slice(0, max)
        .trim()
    : "";

export const isCommRegister = (v: unknown): v is CommRegister => typeof v === "string" && (COMM_REGISTERS as readonly string[]).includes(v);
export const isCommLevel = (v: unknown): v is CommLevel => typeof v === "string" && (COMM_LEVELS as readonly string[]).includes(v);

/** A random id part: 10 lowercase letters / digits. */
export function commRandomId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.getRandomValues) {
    const a = new Uint32Array(2);
    c.getRandomValues(a);
    return (a[0].toString(36) + a[1].toString(36)).replace(/[^a-z0-9]/g, "").padEnd(10, "0").slice(0, 10);
  }
  return (Math.random().toString(36).slice(2) + Date.now().toString(36)).padEnd(10, "0").slice(0, 10);
}

/* ---------- sanitizers ---------- */

export function sanitizeCommPhrase(raw: unknown): CustomCommPhrase | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !CUSTOM_COMM_PHRASE_ID.test(raw.id)) return null;
  const fr = commLine(raw.fr, COMM_LEN.phraseFr);
  if (!fr) return null;
  const created = ts(raw.created);
  const out: CustomCommPhrase = { id: raw.id, fr, zh: commLine(raw.zh, COMM_LEN.phraseZh), created, updatedAt: Math.max(created, ts(raw.updatedAt)) };
  if (isCommRegister(raw.register)) out.register = raw.register;
  const note = commLine(raw.note, COMM_LEN.phraseNote);
  if (note) out.note = note;
  const reply = commLine(raw.reply, COMM_LEN.phraseReply);
  if (reply) out.reply = reply;
  if (typeof raw.frRev === "string" && COMM_FR_REV.test(raw.frRev)) out.frRev = raw.frRev;
  return out;
}

/** Phrases in display order (oldest first), one per id, at most `cap` (the newest kept). */
export function sanitizeCommPhraseList(raw: unknown, cap: number): CustomCommPhrase[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, CustomCommPhrase>();
  for (const r of raw) {
    const p = sanitizeCommPhrase(r);
    if (!p) continue;
    const prev = byId.get(p.id);
    if (!prev || p.updatedAt > prev.updatedAt) byId.set(p.id, p);
  }
  let list = [...byId.values()];
  if (list.length > cap) list = list.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1)).slice(0, cap);
  return sortCommPhrases(list);
}

export const sortCommPhrases = <T extends { id: string; created: number }>(list: T[]): T[] =>
  list.sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

export function sanitizeCommDialogue(raw: unknown): CommDialogueLine[] {
  if (!Array.isArray(raw)) return [];
  const out: CommDialogueLine[] = [];
  for (const r of raw) {
    if (!isObj(r)) continue;
    const fr = commLine(r.fr, COMM_LEN.lineFr);
    if (!fr) continue;
    out.push({ speaker: commLine(r.speaker, COMM_LEN.speaker), fr, zh: commLine(r.zh, COMM_LEN.lineZh) });
    if (out.length >= MAX_COMM_TOPIC_DIALOGUE) break;
  }
  return out;
}

export function sanitizeCommTips(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const r of raw) {
    const t = commLine(r, COMM_LEN.tip);
    if (t && !out.includes(t)) out.push(t);
    if (out.length >= MAX_COMM_TOPIC_TIPS) break;
  }
  return out;
}

export function sanitizeCustomCommScenario(id: string, raw: unknown): CustomCommScenario | null {
  if (!CUSTOM_COMM_SCENARIO_ID.test(id) || !isObj(raw) || raw.id !== id) return null;
  const label = commLine(raw.label, COMM_LEN.scenarioLabel);
  if (!label) return null;
  const created = ts(raw.created);
  const out: CustomCommScenario = {
    id,
    label,
    fr: commLine(raw.fr, COMM_LEN.scenarioFr),
    order: num(raw.order, -1e15, 1e15) ? raw.order : created,
    created,
    updatedAt: Math.max(created, ts(raw.updatedAt)),
  };
  const desc = commLine(raw.desc, COMM_LEN.scenarioDesc);
  if (desc) out.desc = desc;
  return out;
}

export function sanitizeCustomCommScenarios(v: unknown): Record<string, CustomCommScenario> | undefined {
  if (!isObj(v)) return undefined;
  const list: CustomCommScenario[] = [];
  for (const [k, raw] of Object.entries(v)) {
    const s = sanitizeCustomCommScenario(k, raw);
    if (s) list.push(s);
  }
  if (!list.length) return undefined;
  list.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  return Object.fromEntries(list.slice(0, MAX_CUSTOM_COMM_SCENARIOS).map((s) => [s.id, s]));
}

export function sanitizeCustomCommTopic(id: string, raw: unknown): CustomCommTopic | null {
  if (!CUSTOM_COMM_TOPIC_ID.test(id) || !isObj(raw) || raw.id !== id || !isCommScenarioRef(raw.scenarioId)) return null;
  const title = commLine(raw.title, COMM_LEN.topicTitle);
  if (!title) return null;
  const created = ts(raw.created);
  const out: CustomCommTopic = {
    id,
    scenarioId: raw.scenarioId,
    scenarioUpdatedAt: Math.max(created, ts(raw.scenarioUpdatedAt)),
    level: isCommLevel(raw.level) ? raw.level : "B1",
    title,
    fr: commLine(raw.fr, COMM_LEN.topicFr),
    summary: commText(raw.summary, COMM_LEN.topicSummary),
    tips: sanitizeCommTips(raw.tips),
    dialogue: sanitizeCommDialogue(raw.dialogue),
    metaUpdatedAt: Math.max(created, ts(raw.metaUpdatedAt)),
    phrases: sanitizeCommPhraseList(raw.phrases, MAX_COMM_TOPIC_PHRASES),
    created,
    updatedAt: 0,
  };
  const note = commText(raw.note, COMM_LEN.note);
  const noteAt = ts(raw.noteUpdatedAt);
  if (note) out.note = note;
  if (noteAt > 0) out.noteUpdatedAt = noteAt;
  out.updatedAt = Math.max(ts(raw.updatedAt), customCommTopicLatest(out));
  return out;
}

export function sanitizeCustomCommTopics(v: unknown): Record<string, CustomCommTopic> | undefined {
  if (!isObj(v)) return undefined;
  const list: CustomCommTopic[] = [];
  for (const [k, raw] of Object.entries(v)) {
    const t = sanitizeCustomCommTopic(k, raw);
    if (t) list.push(t);
  }
  if (!list.length) return undefined;
  list.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  return Object.fromEntries(list.slice(0, MAX_CUSTOM_COMM_TOPICS).map((t) => [t.id, t]));
}

export function sanitizeCommOverlay(raw: unknown): CommTopicOverlay | null {
  if (!isObj(raw)) return null;
  const phrases = sanitizeCommPhraseList(raw.phrases, MAX_COMM_OVERLAY_PHRASES);
  const note = commText(raw.note, COMM_LEN.note);
  const noteAt = ts(raw.noteUpdatedAt);
  const out: CommTopicOverlay = { updatedAt: 0 };
  if (phrases.length) out.phrases = phrases;
  if (note) out.note = note;
  if (noteAt > 0) out.noteUpdatedAt = noteAt;
  if (!out.phrases && !out.note && !out.noteUpdatedAt) return null;
  out.updatedAt = Math.max(ts(raw.updatedAt), noteAt, ...phrases.map((p) => p.updatedAt));
  return out;
}

export function sanitizeCommOverlays(v: unknown): Record<string, CommTopicOverlay> | undefined {
  if (!isObj(v)) return undefined;
  const list: [string, CommTopicOverlay][] = [];
  for (const [k, raw] of Object.entries(v)) {
    if (!BUILTIN_COMM_TOPIC_IDS.has(k)) continue;
    const o = sanitizeCommOverlay(raw);
    if (o) list.push([k, o]);
  }
  if (!list.length) return undefined;
  list.sort((a, b) => b[1].updatedAt - a[1].updatedAt || (a[0] < b[0] ? -1 : 1));
  return Object.fromEntries(list.slice(0, MAX_COMM_OVERLAYS));
}

/**
 * Phrase → card links as stored: only well-formed phrase keys and links (parseCommCardLink). Not cut to MAX_COMM_CARD_LINKS here (only
 * to a hard bound): links whose phrase or card is gone are dropped first by cleanupCommOrphans, which then applies the
 * cap, so stale links never push live ones out.
 */
export function sanitizeCommCardLinks(v: unknown): Record<string, string> | undefined {
  if (!isObj(v)) return undefined;
  const out: [string, string][] = [];
  for (const [k, w] of Object.entries(v)) {
    if (!COMM_PHRASE_KEY.test(k) || !isCommPhraseKey(k)) continue;
    const link = parseCommCardLink(w);
    if (!link) continue;
    out.push([k, formatCommCardLink(link.wordId, link.frRev)]);
  }
  if (!out.length) return undefined;
  out.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  return Object.fromEntries(out.slice(0, MAX_COMM_CARD_LINKS_RAW));
}

/** How many of the learner's own communication items a progress holds (custom scenarios + topics + overlays with content). */
export function countCustomComm(p: {
  customCommScenarios?: Record<string, unknown>;
  customCommTopics?: Record<string, unknown>;
  commOverlays?: Record<string, CommTopicOverlay>;
}): number {
  return (
    Object.keys(p.customCommScenarios ?? {}).length +
    Object.keys(p.customCommTopics ?? {}).length +
    Object.values(p.commOverlays ?? {}).filter(commOverlayHasContent).length
  );
}
