/**
 * The learner's own grammar and expression data (自建语法点、内置点课堂补充、语法集、自建表达): ids, persisted shapes and
 * strict sanitizers for stored / synced / imported data (untrusted).
 *
 * Zero heavy dependencies: the entry bundle (store/types, store/sanitize, store/store, atlas/grammar) reads this
 * file, so it must never import lib/grammar.ts, lib/expressions.ts or the AI modules at runtime (type imports only).
 */
import { sanitizeRichMarkText, stripGrammarMarks } from "./grammar-marks";
import type { Drill, GrammarCategory, GrammarPitfall, GrammarRule, GrammarTable } from "./grammar";

/* ---------- ids ---------- */

/** A grammar point the learner made. Fits the grammar card key pattern /^[a-z0-9-]{2,40}$/ (gram, gramTags, gramSkip, essayNotes.point). */
export const CUSTOM_GRAM_ID = /^ug-[a-z0-9]{4,24}$/;
/** A grammar set (语法集 / 文件夹). */
export const GRAM_DECK_ID = /^gd-[a-z0-9]{4,24}$/;
/** An expression the learner made; fits EXPR_ID (lib/expr-schema.ts). The group prefix must be the card's group. */
export const CUSTOM_EXPR_ID = /^(conn|arg|col|reg|lettre|reform)-u-[a-z0-9]{4,24}$/;
/** A sub-item of a built-in point's overlay: on- note, oe- example, op- pitfall (正误), od- drill. */
export const OVERLAY_ITEM_ID = /^o[nepd]-[a-z0-9]{4,24}$/;
/** Any grammar point key (built-in or custom) as the progress stores it. */
export const GRAM_POINT_KEY = /^[a-z0-9-]{2,40}$/;

/**
 * The 66 built-in grammar points of public/atlas/grammar-meta.json (a unit test keeps both identical). Overlays may
 * only target these, so a deck id or a custom id is never taken for a built-in point.
 */
export const BUILTIN_GRAMMAR_ID_LIST = [
  "art-gender", "contraction", "adj-agree", "present", "negation", "place-prep", "partitif", "poss-dem", "toniques",
  "cest-ilest", "pluriel", "passe-compose", "imparfait", "futur", "pronoms-objet", "y-en", "comparatif", "pronominaux",
  "imperatif", "mots-confondus", "nombres-temps", "conditionnel", "subjonctif", "relatifs", "plus-que-parfait",
  "gerondif", "double-pronoms", "passif", "pc-imparfait", "temps-expr", "anteriorite", "interrogation", "restriction",
  "indefinis", "adverbes", "cause-consequence", "opposition-concession", "but", "cond-incertain", "adj-place",
  "prepositions", "lieu", "modaux", "discours-indirect", "cond-passe", "futur-anterieur", "subj-indicatif", "subj-passe",
  "relatifs-composes", "accord-pp", "connecteurs", "participe-present", "mise-en-relief", "nominalisation", "infinitif",
  "verbes-prep", "passe-simple", "impersonnel", "proportion", "comparaison-nuances", "passif-autres", "articles-nuances",
  "negation-nuances", "causatif", "hypothese-systeme", "registre-inversion",
] as const;

export const BUILTIN_GRAMMAR_IDS: ReadonlySet<string> = new Set<string>(BUILTIN_GRAMMAR_ID_LIST);

export const isBuiltinGrammarId = (id: unknown): id is string => typeof id === "string" && BUILTIN_GRAMMAR_IDS.has(id);
export const isCustomGrammarId = (id: unknown): id is string => typeof id === "string" && CUSTOM_GRAM_ID.test(id);
/** A point a deck may hold: a built-in point or a custom one (which may arrive later through sync). */
export const isDeckPointId = (id: unknown): id is string => isBuiltinGrammarId(id) || isCustomGrammarId(id);

export const GRAMMAR_LEVELS = ["A1", "A2", "B1", "B2"] as const;
export type GrammarLevel = (typeof GRAMMAR_LEVELS)[number];
export const GRAMMAR_CATEGORY_IDS = ["tense", "pronoun", "determiner", "syntax", "clause", "preposition"] as const satisfies readonly GrammarCategory[];

export const EXPR_GROUP_IDS = ["conn", "arg", "col", "reg", "lettre", "reform"] as const;
export type ExprGroupId = (typeof EXPR_GROUP_IDS)[number];

/* ---------- limits ---------- */

export const MAX_CUSTOM_GRAMMAR = 300;
export const MAX_GRAMMAR_OVERLAYS = 200;
export const MAX_GRAMMAR_DECKS = 100;
export const MAX_CUSTOM_EXPR = 500;
export const MAX_OVERLAY_NOTES = 12;
export const MAX_OVERLAY_NOTE_LEN = 800;
export const MAX_OVERLAY_EXAMPLES = 12;
export const MAX_OVERLAY_PITFALLS = 10;
export const MAX_OVERLAY_DRILLS = 24;
export const MAX_CUSTOM_DRILLS = 60;
export const MAX_DECK_POINTS = 400;
export const MAX_DECK_NAME = 50;
export const MAX_DECK_NOTE = 300;

/* ---------- persisted shapes ---------- */

/** A grammar point the learner made (讲义、规律、题目); stored by id "ug-…". */
export interface CustomGrammarPoint {
  id: string;
  level: GrammarLevel;
  category: GrammarCategory;
  title: string;
  fr: string;
  intro: string;
  motto?: string;
  decide?: string[];
  /** May be empty: a point can hold only its intro / note for reading. */
  rules: GrammarRule[];
  traps: string[];
  tables?: GrammarTable[];
  pitfalls?: GrammarPitfall[];
  /** May be empty: the lesson is saved first, drills come later. */
  drills: Drill[];
  /** The learner's own note on the point (课堂笔记). */
  note?: string;
  created: number;
  updatedAt: number;
}

interface OverlayItemBase {
  id: string;
  created: number;
  updatedAt: number;
}

/** One 课堂笔记 on a built-in point ("on-…"). */
export interface OverlayNote extends OverlayItemBase {
  text: string;
}

/** One example sentence the learner added ("oe-…"). */
export interface OverlayExample extends OverlayItemBase {
  fr: string;
  zh: string;
  note?: string;
}

/** One wrong / right pair the learner added ("op-…"). */
export interface OverlayPitfall extends OverlayItemBase {
  wrong: string;
  right: string;
  why: string;
}

/** One drill the learner added ("od-…"); practised with the point's own drills, on the same grammar card. */
export interface OverlayDrill extends OverlayItemBase {
  drill: Drill;
}

/** The learner's additions to a built-in point, by item; each list merges item by item across devices. */
export interface GrammarPointOverlay {
  notes?: OverlayNote[];
  examples?: OverlayExample[];
  pitfalls?: OverlayPitfall[];
  drills?: OverlayDrill[];
  updatedAt: number;
}

export type OverlayKind = "notes" | "examples" | "pitfalls" | "drills";
export const OVERLAY_KINDS: readonly OverlayKind[] = ["notes", "examples", "pitfalls", "drills"];
export const OVERLAY_PREFIX: Record<OverlayKind, "on" | "oe" | "op" | "od"> = { notes: "on", examples: "oe", pitfalls: "op", drills: "od" };
export const OVERLAY_CAP: Record<OverlayKind, number> = {
  notes: MAX_OVERLAY_NOTES,
  examples: MAX_OVERLAY_EXAMPLES,
  pitfalls: MAX_OVERLAY_PITFALLS,
  drills: MAX_OVERLAY_DRILLS,
};
export const overlayKindOf = (subId: string): OverlayKind | null =>
  !OVERLAY_ITEM_ID.test(subId) ? null : subId[1] === "n" ? "notes" : subId[1] === "e" ? "examples" : subId[1] === "p" ? "pitfalls" : "drills";

/** A grammar set (语法集): an ordered list of built-in and custom points, with membership times for sync. */
export interface GrammarDeck {
  id: string;
  name: string;
  /** Place among the sets (smaller first). */
  order: number;
  created: number;
  updatedAt: number;
  /** In the learner's order. */
  points: string[];
  /** Point id → when it was last put in (survives removal, so a later re-add wins over an older removal). */
  addedAt?: Record<string, number>;
  /** Point id → when it was last taken out (a removal never comes back from another device's older copy). */
  removedAt?: Record<string, number>;
  /** Point id → the learner's note for this set ("第 3 课"). */
  note?: Record<string, string>;
  /** Point id → when its note was last set or cleared. */
  notesAt?: Record<string, number>;
}

/** An expression card the learner made; stored by id "<group>-u-…". */
export interface CustomExpression {
  id: string;
  group: ExprGroupId;
  fn: string;
  fr: string;
  zh: string;
  /** Example with exactly one non-empty [gap]. */
  ex: string;
  exZh: string;
  note?: string;
  alt?: string[];
  syn?: string[];
  reg?: { familier?: string; courant?: string; soutenu?: string };
  frDef?: string;
  created: number;
  updatedAt: number;
}

/** What withUserGrammar puts on a point (lib/grammar.ts GrammarPoint.user). */
export interface GrammarPointUser {
  /** The whole point is the learner's (ug-…). */
  custom?: boolean;
  note?: string;
  created?: number;
  updatedAt?: number;
  /** 我的课堂补充 on a built-in point. */
  overlay?: GrammarPointOverlay;
}

/* ---------- helpers ---------- */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, lo = -Infinity, hi = Infinity): v is number => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const ts = (v: unknown): number => (num(v, 0) ? v : 0);

/** NFC, one kind of apostrophe, single spaces: the text drills and answers are compared on. */
export function normDrillText(s: string): string {
  return s
    .normalize("NFC")
    .replace(/[’‘`ʼ]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

const plain = (v: unknown, max: number): string => (typeof v === "string" ? normDrillText(v).slice(0, max).trim() : "");
const rich = (v: unknown, max: number): string => sanitizeRichMarkText(v, max);
/** Multi-line text (notes, intro): keeps line breaks, trims each line's end. */
const prose = (v: unknown, max: number): string => {
  if (typeof v !== "string") return "";
  const s = v
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((l) => l.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return sanitizeRichMarkText(s, max);
};
const list = (v: unknown, maxItems: number, each: (x: unknown) => string): string[] => {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const x of v) {
    const s = each(x);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
};

const validSpan = (b: unknown, s: string): b is [number, number] =>
  Array.isArray(b) &&
  b.length === 2 &&
  Number.isInteger(b[0]) &&
  Number.isInteger(b[1]) &&
  (b[0] as number) >= 0 &&
  (b[0] as number) < (b[1] as number) &&
  (b[1] as number) <= s.length;

/** Same words, each as many times (case and apostrophe kind ignored). */
function sameWords(a: readonly string[], b: readonly string[]) {
  if (a.length !== b.length) return false;
  const k = (w: string) => normDrillText(w).toLowerCase();
  const x = a.map(k).sort();
  const y = b.map(k).sort();
  return x.every((w, i) => w === y[i]);
}

/* ---------- drills ---------- */

/**
 * One stored drill (custom point or overlay), strictly: spans inside the sentence, the choice's answer among 2–4
 * options, typed / rewrite answers non-empty, order tokens 2–30. The sentence is plain text (no marks, so spans
 * stay exact); hints and explanations may carry marks (broken braces are removed).
 */
export function sanitizeDrill(v: unknown): Drill | null {
  if (!isObj(v) || typeof v.k !== "string") return null;
  // kept exactly as stored: spans are UTF-16 offsets into it (the compiler already wrote it NFC-normalized)
  const s = typeof v.s === "string" ? v.s : "";
  if (!s.trim() || s.length > 400 || /[{}]/.test(s)) return null;
  const base: { s: string; z: string; h: string; y: string; w?: string; g?: string } = {
    s,
    z: plain(v.z, 400),
    h: rich(v.h, 200),
    y: rich(v.y, 600),
  };
  if (typeof v.w === "string" && /^[\p{L}\p{N}_.'’-]{1,80}$/u.test(v.w)) base.w = v.w;
  if (typeof v.g === "string" && /^(?:[rt]\d{1,2}|essay)$/.test(v.g)) base.g = v.g;
  switch (v.k) {
    case "c": {
      if (!validSpan(v.b, s) || !Array.isArray(v.o)) return null;
      const answer = s.slice(v.b[0], v.b[1]);
      const o = list(v.o, 4, (x) => (typeof x === "string" ? x.trim().slice(0, 80) : ""));
      if (o.length < 2 || o.filter((x) => x === answer).length !== 1) return null;
      const drill: Drill = { ...base, k: "c", b: [v.b[0], v.b[1]], o };
      if (isObj(v.e)) {
        const e: Record<string, string> = {};
        for (const [opt, why] of Object.entries(v.e)) if (o.includes(opt) && opt !== answer && rich(why, 300)) e[opt] = rich(why, 300);
        if (Object.keys(e).length) drill.e = e;
      }
      return drill;
    }
    case "t": {
      if (!validSpan(v.b, s)) return null;
      const answer = s.slice(v.b[0], v.b[1]);
      if (!answer.trim()) return null;
      const a = list([answer, ...(Array.isArray(v.a) ? v.a : [])], 8, (x) => (typeof x === "string" ? x.normalize("NFC").trim().slice(0, 120) : ""));
      return { ...base, k: "t", b: [v.b[0], v.b[1]], a };
    }
    case "f": {
      if (!validSpan(v.b, s) || !Array.isArray(v.r)) return null;
      const span = s.slice(v.b[0], v.b[1]);
      // no correction: the underlined part is right
      const r = list(v.r, 6, (x) => (typeof x === "string" ? x.normalize("NFC").trim().slice(0, 200) : "")).filter((x) => x !== span);
      return { ...base, k: "f", b: [v.b[0], v.b[1]], r };
    }
    case "o": {
      const t = Array.isArray(v.t) ? v.t.filter((x): x is string => typeof x === "string").map((x) => x.normalize("NFC").trim()) : [];
      if (t.length < 2 || t.length > 30 || t.some((x) => !x || x.length > 60)) return null;
      const p = typeof v.p === "string" && /^\s?[.!?…]{0,3}$/.test(v.p) ? v.p : "";
      const drill: Drill = { ...base, k: "o", t, p };
      if (Array.isArray(v.alts)) {
        const alts = v.alts
          .filter((x): x is string[] => Array.isArray(x) && x.every((w) => typeof w === "string"))
          .map((x) => x.map((w) => w.normalize("NFC").trim()))
          .filter((x) => sameWords(x, t) && x.join("\u0001") !== t.join("\u0001"))
          .slice(0, 6);
        if (alts.length) drill.alts = alts;
      }
      if (v.strict === true) drill.strict = true;
      return drill;
    }
    case "x": {
      const q = plain(v.q, 400);
      if (!q) return null;
      const a = list([s, ...(Array.isArray(v.a) ? v.a : [])], 8, (x) => (typeof x === "string" ? normDrillText(x).slice(0, 400) : ""));
      if (!a.length) return null;
      return { ...base, k: "x", q, a };
    }
    default:
      return null;
  }
}

/* ---------- custom grammar points ---------- */

export function sanitizeGrammarRule(v: unknown): GrammarRule | null {
  if (!isObj(v)) return null;
  const h = rich(v.h, 120);
  if (!h) return null;
  const rule: GrammarRule = { h, text: prose(v.text, 1500), ex: [] };
  const formula = list(v.formula, 6, (x) => rich(x, 200));
  if (formula.length) rule.formula = formula;
  if (Array.isArray(v.ex))
    for (const e of v.ex) {
      if (!Array.isArray(e)) continue;
      const fr = rich(e[0], 300);
      if (!fr) continue;
      const zh = plain(e[1], 300);
      const br = rich(e[2], 300);
      rule.ex.push(br ? [fr, zh, br] : [fr, zh]);
      if (rule.ex.length >= 8) break;
    }
  return rule;
}

export const sanitizeGrammarRules = (v: unknown): GrammarRule[] =>
  Array.isArray(v) ? v.map(sanitizeGrammarRule).filter((x): x is GrammarRule => !!x).slice(0, 12) : [];

export const sanitizeGrammarTraps = (v: unknown): string[] => list(v, 12, (x) => rich(x, 400));

function sanitizeTable(v: unknown): GrammarTable | null {
  if (!isObj(v)) return null;
  const title = rich(v.title, 120);
  const headers = Array.isArray(v.headers) ? v.headers.slice(0, 8).map((x) => rich(x, 80)) : [];
  const rows = Array.isArray(v.rows)
    ? v.rows
        .filter(Array.isArray)
        .slice(0, 30)
        .map((r) => (r as unknown[]).slice(0, 8).map((x) => rich(x, 200)))
        .filter((r) => r.some(Boolean))
    : [];
  if (!title && !rows.length) return null;
  const table: GrammarTable = { title: title || "表格", headers, rows };
  const caption = rich(v.caption, 200);
  if (caption) table.caption = caption;
  if (typeof v.tag === "string" && /^[rt]\d{1,2}$/.test(v.tag)) table.tag = v.tag;
  const note = rich(v.note, 400);
  if (note) table.note = note;
  return table;
}

function sanitizePitfall(v: unknown): GrammarPitfall | null {
  if (!isObj(v)) return null;
  const wrong = rich(v.wrong, 300);
  const right = rich(v.right, 300);
  if (!wrong || !right || wrong === right) return null;
  const p: GrammarPitfall = { wrong, right, why: rich(v.why, 400) };
  if (typeof v.tag === "string" && /^[rt]\d{1,2}$/.test(v.tag)) p.tag = v.tag;
  return p;
}

/** One custom point (its id must already be checked by the caller), or null. */
export function sanitizeCustomGrammarPoint(id: string, v: unknown): CustomGrammarPoint | null {
  if (!CUSTOM_GRAM_ID.test(id) || !isObj(v) || v.id !== id) return null;
  const title = plain(stripGrammarMarks(rich(v.title, 120)), 80);
  if (!title) return null;
  const created = ts(v.created);
  const point: CustomGrammarPoint = {
    id,
    level: (GRAMMAR_LEVELS as readonly string[]).includes(v.level as string) ? (v.level as GrammarLevel) : "B1",
    category: (GRAMMAR_CATEGORY_IDS as readonly string[]).includes(v.category as string) ? (v.category as GrammarCategory) : "syntax",
    title,
    fr: plain(v.fr, 120),
    intro: prose(v.intro, 2000),
    rules: sanitizeGrammarRules(v.rules),
    traps: sanitizeGrammarTraps(v.traps),
    drills: [],
    created,
    updatedAt: Math.max(created, ts(v.updatedAt)),
  };
  const tagOk = (g?: string) => !g || (g[0] === "r" ? Number(g.slice(1)) < point.rules.length : g[0] === "t" ? Number(g.slice(1)) < point.traps.length : false);
  if (Array.isArray(v.drills))
    for (const d of v.drills) {
      const drill = sanitizeDrill(d);
      if (!drill) continue;
      if (!tagOk(drill.g)) delete drill.g;
      point.drills.push(drill);
      if (point.drills.length >= MAX_CUSTOM_DRILLS) break;
    }
  const motto = rich(v.motto, 200);
  if (motto) point.motto = motto;
  const decide = list(v.decide, 10, (x) => rich(x, 300));
  if (decide.length) point.decide = decide;
  const tables = Array.isArray(v.tables)
    ? v.tables
        .map(sanitizeTable)
        .filter((x): x is GrammarTable => !!x)
        .slice(0, 6)
        .map((t) => {
          if (!tagOk(t.tag)) delete t.tag;
          return t;
        })
    : [];
  if (tables.length) point.tables = tables;
  const pitfalls = Array.isArray(v.pitfalls)
    ? v.pitfalls
        .map(sanitizePitfall)
        .filter((x): x is GrammarPitfall => !!x)
        .slice(0, 12)
        .map((p) => {
          if (!tagOk(p.tag)) delete p.tag;
          return p;
        })
    : [];
  if (pitfalls.length) point.pitfalls = pitfalls;
  const note = prose(v.note, 2000);
  if (note) point.note = note;
  return point;
}

/** Custom grammar points by id (map key must equal the item's id), newest first past the cap. */
export function sanitizeCustomGrammar(v: unknown): Record<string, CustomGrammarPoint> | undefined {
  if (!isObj(v)) return undefined;
  const points: CustomGrammarPoint[] = [];
  for (const [id, raw] of Object.entries(v)) {
    const p = sanitizeCustomGrammarPoint(id, raw);
    if (p) points.push(p);
  }
  if (!points.length) return undefined;
  points.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  return Object.fromEntries(points.slice(0, MAX_CUSTOM_GRAMMAR).map((p) => [p.id, p]));
}

/* ---------- overlays on built-in points ---------- */

function sanitizeOverlayItem(kind: OverlayKind, v: unknown): OverlayNote | OverlayExample | OverlayPitfall | OverlayDrill | null {
  if (!isObj(v) || typeof v.id !== "string" || overlayKindOf(v.id) !== kind) return null;
  const created = ts(v.created);
  const base = { id: v.id, created, updatedAt: Math.max(created, ts(v.updatedAt)) };
  if (kind === "notes") {
    const text = prose(v.text, MAX_OVERLAY_NOTE_LEN);
    return text ? { ...base, text } : null;
  }
  if (kind === "examples") {
    const fr = rich(v.fr, 400);
    if (!fr) return null;
    const ex: OverlayExample = { ...base, fr, zh: plain(v.zh, 400) };
    const note = rich(v.note, 300);
    if (note) ex.note = note;
    return ex;
  }
  if (kind === "pitfalls") {
    const p = sanitizePitfall(v);
    return p ? { ...base, wrong: p.wrong, right: p.right, why: p.why } : null;
  }
  const drill = sanitizeDrill(v.drill);
  if (!drill) return null;
  // built-in tags can change between releases: an overlay drill trains the point as a whole
  delete drill.g;
  return { ...base, drill };
}

/** Sub-items of one overlay list: valid, one per id, oldest first, capped. */
export function sanitizeOverlayList<T extends OverlayItemBase>(kind: OverlayKind, v: unknown): T[] {
  if (!Array.isArray(v)) return [];
  const byId = new Map<string, T>();
  for (const raw of v) {
    const item = sanitizeOverlayItem(kind, raw) as T | null;
    if (!item) continue;
    const prev = byId.get(item.id);
    if (!prev || item.updatedAt > prev.updatedAt) byId.set(item.id, item);
  }
  return sortOverlayItems([...byId.values()]).slice(0, OVERLAY_CAP[kind]);
}

export const sortOverlayItems = <T extends OverlayItemBase>(items: T[]): T[] =>
  items.sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** Whether an overlay holds anything. */
export const overlayHasItems = (o: GrammarPointOverlay | undefined): boolean =>
  !!o && OVERLAY_KINDS.some((k) => (o[k]?.length ?? 0) > 0);

/** Overlays by built-in point id (never a custom id or a deck id); empty ones are dropped. */
export function sanitizeGrammarOverlays(v: unknown): Record<string, GrammarPointOverlay> | undefined {
  if (!isObj(v)) return undefined;
  const out: [string, GrammarPointOverlay][] = [];
  for (const [pid, raw] of Object.entries(v)) {
    if (!BUILTIN_GRAMMAR_IDS.has(pid) || !isObj(raw)) continue;
    const o: GrammarPointOverlay = { updatedAt: 0 };
    for (const kind of OVERLAY_KINDS) {
      const items = sanitizeOverlayList(kind, raw[kind]);
      if (items.length) (o as unknown as Record<string, unknown>)[kind] = items;
    }
    if (!overlayHasItems(o)) continue;
    const latest = Math.max(0, ...OVERLAY_KINDS.flatMap((k) => (o[k] ?? []).map((x) => x.updatedAt)));
    o.updatedAt = Math.max(ts(raw.updatedAt), latest);
    out.push([pid, o]);
  }
  if (!out.length) return undefined;
  out.sort((a, b) => b[1].updatedAt - a[1].updatedAt || (a[0] < b[0] ? -1 : 1));
  return Object.fromEntries(out.slice(0, MAX_GRAMMAR_OVERLAYS));
}

/* ---------- grammar sets ---------- */

const timeMap = (v: unknown): Record<string, number> | undefined => {
  if (!isObj(v)) return undefined;
  const out: Record<string, number> = {};
  for (const [k, t] of Object.entries(v)) if (isDeckPointId(k) && num(t, 1)) out[k] = t;
  return Object.keys(out).length ? out : undefined;
};

/** One grammar set, or null. */
export function sanitizeGrammarDeck(v: unknown): GrammarDeck | null {
  if (!isObj(v) || typeof v.id !== "string" || !GRAM_DECK_ID.test(v.id)) return null;
  const name = plain(v.name, MAX_DECK_NAME);
  if (!name) return null;
  const created = ts(v.created);
  const points = Array.isArray(v.points) ? [...new Set(v.points.filter(isDeckPointId))].slice(0, MAX_DECK_POINTS) : [];
  const deck: GrammarDeck = {
    id: v.id,
    name,
    order: num(v.order) ? v.order : 0,
    created,
    updatedAt: Math.max(created, ts(v.updatedAt)),
    points,
  };
  const addedAt = timeMap(v.addedAt);
  if (addedAt) deck.addedAt = addedAt;
  const removedAt = timeMap(v.removedAt);
  if (removedAt) deck.removedAt = removedAt;
  if (isObj(v.note)) {
    const inDeck = new Set(points);
    const note: Record<string, string> = {};
    for (const [k, n] of Object.entries(v.note)) {
      const text = plain(n, MAX_DECK_NOTE);
      if (inDeck.has(k) && text) note[k] = text;
    }
    if (Object.keys(note).length) deck.note = note;
  }
  const notesAt = timeMap(v.notesAt);
  if (notesAt) deck.notesAt = notesAt;
  return deck;
}

/** Grammar sets, one per id, in their order. */
export function sanitizeGrammarDecks(v: unknown): GrammarDeck[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const decks: GrammarDeck[] = [];
  for (const raw of v) {
    const d = sanitizeGrammarDeck(raw);
    if (!d || seen.has(d.id)) continue;
    seen.add(d.id);
    decks.push(d);
    if (decks.length >= MAX_GRAMMAR_DECKS) break;
  }
  return decks.length ? sortDecks(decks) : undefined;
}

export const sortDecks = (decks: GrammarDeck[]): GrammarDeck[] =>
  decks.sort((a, b) => a.order - b.order || a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/* ---------- custom expressions ---------- */

/** Why an example is not a valid gap sentence (exactly one non-empty [gap], no nested or stray brackets), or null. */
export function exprGapError(ex: string): string | null {
  const opens = [...ex].filter((c) => c === "[").length;
  const closes = [...ex].filter((c) => c === "]").length;
  if (!opens && !closes) return "例句需要用 [ ] 标出要填的表达";
  if (opens !== 1 || closes !== 1) return "例句只能有一处 [ ] 挖空";
  const i = ex.indexOf("[");
  const j = ex.indexOf("]");
  if (j < i) return "例句的 [ ] 括号顺序不对";
  if (!ex.slice(i + 1, j).trim()) return "[ ] 里要写出答案";
  return null;
}

/** One custom expression (the id must be the map key), or null. */
export function sanitizeCustomExpression(id: string, v: unknown): CustomExpression | null {
  if (!CUSTOM_EXPR_ID.test(id) || !isObj(v) || v.id !== id) return null;
  const group = v.group as ExprGroupId;
  if (!(EXPR_GROUP_IDS as readonly string[]).includes(group) || !id.startsWith(`${group}-u-`)) return null;
  const fr = plain(v.fr, 120);
  const zh = plain(v.zh, 200);
  const ex = plain(v.ex, 400);
  if (!fr || !zh || !ex || exprGapError(ex)) return null;
  const created = ts(v.created);
  const e: CustomExpression = {
    id,
    group,
    fn: plain(v.fn, 40) || "自建",
    fr,
    zh,
    ex,
    exZh: plain(v.exZh, 400),
    created,
    updatedAt: Math.max(created, ts(v.updatedAt)),
  };
  const note = plain(v.note, 300);
  if (note) e.note = note;
  const alt = list(v.alt, 8, (x) => plain(x, 120));
  if (alt.length) e.alt = alt;
  const syn = list(v.syn, 8, (x) => plain(x, 120));
  if (syn.length) e.syn = syn;
  if (isObj(v.reg)) {
    const reg: NonNullable<CustomExpression["reg"]> = {};
    for (const k of ["familier", "courant", "soutenu"] as const) {
      const t = plain(v.reg[k], 120);
      if (t) reg[k] = t;
    }
    if (Object.keys(reg).length) e.reg = reg;
  }
  const frDef = plain(v.frDef, 300);
  if (frDef) e.frDef = frDef;
  return e;
}

/** Custom expressions by id, newest first past the cap. */
export function sanitizeCustomExpr(v: unknown): Record<string, CustomExpression> | undefined {
  if (!isObj(v)) return undefined;
  const items: CustomExpression[] = [];
  for (const [id, raw] of Object.entries(v)) {
    const e = sanitizeCustomExpression(id, raw);
    if (e) items.push(e);
  }
  if (!items.length) return undefined;
  items.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
  return Object.fromEntries(items.slice(0, MAX_CUSTOM_EXPR).map((e) => [e.id, e]));
}

/* ---------- misc ---------- */

/** A random id suffix (base36, 10 chars) for "ug-", "gd-", "<group>-u-" and overlay item ids. */
export function randomIdPart(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.getRandomValues) {
    const a = new Uint32Array(2);
    c.getRandomValues(a);
    return (a[0].toString(36) + a[1].toString(36)).replace(/[^a-z0-9]/g, "").padEnd(10, "0").slice(0, 10);
  }
  return (Math.random().toString(36).slice(2) + Date.now().toString(36)).padEnd(10, "0").slice(0, 10);
}

/** Plain text of a marked grammar text, for search and duplicate checks. */
export const plainGrammarText = (s: string) => stripGrammarMarks(s).replace(/\s+/g, " ").trim();
