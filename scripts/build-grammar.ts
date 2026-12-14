/* Grammar points and their drills → public/atlas/grammar.json
 *
 *   data/grammar/points.json   explanations (written for this site, 待核对)
 *   data/grammar/new-points.json   further points { points: [...] } (optional)
 *   data/grammar/enrich/*.json     per-point additions { points: { id: PointEnrichment } } (optional, by file name)
 *   data/grammar/drills.json   hand-written drills for points that rules cannot find (待核对)
 *   data/grammar/new-drills/*.json further hand-written drills { drills: { id: [...] } } (optional, by file name)
 *   data/grammar/matrices.json     comparison tables of points easily mixed up { matrices: [...] } (optional)
 *   data/lexicon.json          example sentences of every entry (and their Chinese)
 *   data/highlights.json       where each entry's headword sits in its examples
 *   public/atlas/conj.json     checked conjugation tables (npm run lexicon:conj)
 *   data/nouns.json, data/forms.json  noun genders, irregular adjective forms
 *
 * Drills are found in the atlas's own sentences by rules, never invented: a blank is made only where the
 * answer is certain from the sentence (one tense and one person for a verb form, the gender of a known noun,
 * a contraction that is spelled out). Distractors are other real forms of the same word. Points without
 * enough sentences get template drills (city and country prepositions).
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { DrillLedger, changesPath, ledgerPath, parseLedger } from "./grammar/drill-ledger.ts";
import { AutoExamples } from "./grammar/auto-examples.ts";
import { drillIdentity } from "../src/lib/drill-id.ts";
import { checkCoverage, coverageStats, readCoverageDir } from "./grammar/coverage.ts";
import { artifactDiff } from "./grammar/artifacts.ts";
import { buildConjIndex, checkDistractors, describeIssue, DETERMINERS } from "./grammar/distractors.ts";
import { resolve } from "node:path";
import { startsWithFrenchVowel } from "../src/lib/conjugation.ts";
import {
  GRAMMAR_CATEGORY_LABEL,
  tagsOf,
  validateGrammarMarks,
  type Drill,
  type GrammarData,
  type GrammarMatrix,
  type GrammarPair,
  type GrammarPitfall,
  type GrammarPoint,
  type GrammarRule,
  type GrammarTable,
  type GrammarWalk,
  type OrderDrill,
} from "../src/lib/grammar.ts";
import { sameJson, verifySourceSpanReversibility } from "./grammar/reversibility.ts";
import { checkSections, projectRuleText, sectionTexts } from "./grammar/sections.ts";
import { ruleContract, STRUCTURE_SKIP, structureRuleTextWithSpans } from "./grammar/structure-rules.ts";
import { applyDrillPatches, checkTieredDrills, checkTieredPoint, conjPresentRows, isTier, mixedFormatErrors, PERSON_HEADERS, resetLegacyFieldsForTiered, suspiciousLe, type DrillPatch } from "./grammar/tiered.ts";
import { parseWritten, type Problem } from "./grammar/written.ts";

const ROOT = resolve(import.meta.dirname, "..");
const checkOnly = process.argv.includes("--check");
const read = (p: string) => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));

interface LexEntry {
  id: string;
  lemma: string;
  pos: string;
  examples?: { fr: string; zh: string }[];
}
interface Verb {
  i: string;
  p?: 1;
  a: "a" | "e" | "ae";
  pp: string;
  f: Record<string, string[]>;
  tr?: Record<string, string[]>;
}

type Point = Omit<GrammarPoint, "drills">;
const points: Point[] = read("data/grammar/points.json").points;
const lexicon: LexEntry[] = read("data/lexicon.json").entries;
const highlights: Record<string, ([number, number] | null)[]> = read("data/highlights.json").entries;
const conjugations = read("public/atlas/conj.json");
const verbs: Record<string, Verb> = conjugations.verbs;
const nouns: Record<string, { g: string }> = read("data/nouns.json").entries;
const forms: Record<string, { fem?: string; pl?: string }> = read("data/forms.json").entries;

/** Automatic drills kept per point (capped lower once a point has its own comprehensive written drills). */
const MAX_AUTO = 120;
const MAX_AUTO_WITH_OWN = 30;
const MAX_SENTENCE = 130;
/** At most this many drills per source word (and per verb or noun asked), so a point is not all one word. */
const PER_WORD = 3;

/* ---------- sentences and tokens ---------- */

interface Sentence {
  fr: string;
  zh: string;
  w: string;
  /** Owner entry's headword span (when known). */
  hl?: [number, number] | null;
  pos: string;
  lemma: string;
}
const bindings = parseLedger(readFileSync(resolve(ROOT, ledgerPath), "utf8"));
const ledger = new DrillLedger(bindings);
const examples = new AutoExamples(bindings);
const sentences: Sentence[] = [];
for (const e of lexicon)
  (e.examples ?? []).forEach((x, i) => {
    if (!x.fr || !x.zh) return;
    const { fr, hl } = examples.analyse(e.id, x.fr, highlights[e.id]?.[i]);
    if (fr.length > MAX_SENTENCE) return;
    // keep complete sentences only: drop OCR headings, lowercase fragments, dictionary glosses (=, /)
    if (/\p{Lu}{2,}\s+\p{Lu}{2,}|^\p{Lu}{3,}|[=/]/u.test(fr)) return;
    if (!/^[«—–"\s]*\p{Lu}/u.test(fr) || !/[.!?»…]$/.test(fr.trim())) return;
    sentences.push({ fr, zh: x.zh, w: e.id, hl, pos: e.pos, lemma: e.lemma });
  });

interface Tok {
  t: string;
  low: string;
  s: number;
  e: number;
}
/** Words with their offsets; an elided word (l', n', qu') is its own token. */
function tokens(s: string): Tok[] {
  const out: Tok[] = [];
  for (const m of s.matchAll(/\p{L}+(?:-\p{L}+)*['’]?/gu)) out.push({ t: m[0], low: m[0].toLowerCase().replace("’", "'"), s: m.index!, e: m.index! + m[0].length });
  return out;
}
/** Two tokens separated by one space only (a blank over both stays one piece of text). */
const adjacent = (a: Tok, b: Tok, s: string) => s.slice(a.e, b.s) === " ";
const capital = (opt: string, like: string) => (/^\p{Lu}/u.test(like) ? opt.charAt(0).toUpperCase() + opt.slice(1) : opt);

/* ---------- new points and enrichments (optional files) ---------- */

const exists = (p: string) => existsSync(resolve(ROOT, p));
/** The .json files of a folder, by name; none when the folder does not exist. */
const jsonFiles = (dir: string) =>
  exists(dir)
    ? readdirSync(resolve(ROOT, dir))
        .filter((f) => f.endsWith(".json"))
        .sort()
        .map((f) => `${dir}/${f}`)
    : [];
function fail(where: string, msg: string): never {
  throw new Error(`${where}: ${msg}`);
}
const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const isStrList = (v: unknown): v is string[] => Array.isArray(v) && v.every(isStr);
const LEVEL_SET = new Set(["A1", "A2", "B1", "B2"]);
const CATEGORY_SET = new Set(Object.keys(GRAMMAR_CATEGORY_LABEL));

function checkExamples(where: string, ex: unknown) {
  if (!Array.isArray(ex)) fail(where, "ex must be a list");
  for (const e of ex as unknown[])
    if (!Array.isArray(e) || (e.length !== 2 && e.length !== 3) || !e.every(isStr)) fail(where, `bad example ${JSON.stringify(e)}: [fr, zh] or [fr, zh, breakdown]`);
}
/**
 * A rule with lead + sections gets its text from them (the sections are the single source): a hand-written text
 * next to sections is an error.
 */
function checkRule(where: string, r: unknown): GrammarRule {
  const x = r as GrammarRule;
  if (x && typeof x === "object" && (x.sections !== undefined || x.lead !== undefined)) {
    if (x.sections === undefined) fail(where, "lead needs sections");
    const why = checkSections(x.lead, x.sections);
    if (why) fail(where, why);
    const text = projectRuleText(x.lead, x.sections!);
    if (x.text !== undefined && x.text !== text) fail(where, "write either text or lead + sections, not both (text is built from the sections)");
    x.text = text;
  }
  if (!x || typeof x !== "object" || !isStr(x.h) || !isStr(x.text)) fail(where, "a rule needs h and text");
  if (x.formula !== undefined && !isStrList(x.formula)) fail(where, "formula must be a list of strings");
  checkExamples(where, x.ex);
  return x;
}
function checkTable(where: string, t: unknown): GrammarTable {
  const x = t as GrammarTable;
  if (!x || typeof x !== "object" || !isStr(x.title)) fail(where, "a table needs a title");
  if (!Array.isArray(x.headers) || !x.headers.length || x.headers.some((h) => typeof h !== "string") || !x.headers.some(isStr))
    fail(where, `table « ${x.title} »: headers must be a non-empty list of strings`);
  if (!Array.isArray(x.rows) || !x.rows.length) fail(where, `table « ${x.title} »: rows must be a non-empty list`);
  x.rows.forEach((row, i) => {
    if (!Array.isArray(row) || row.length !== x.headers.length || row.some((c) => typeof c !== "string"))
      fail(where, `table « ${x.title} » row ${i + 1}: ${x.headers.length} string cells expected`);
  });
  for (const k of ["caption", "tag", "note"] as const) if (x[k] !== undefined && !isStr(x[k])) fail(where, `table « ${x.title} »: ${k} must be a non-empty string`);
  if (x.tier !== undefined && !isTier(x.tier)) fail(where, `table « ${x.title} »: bad tier ${x.tier}`);
  if (x.role !== undefined && x.role !== "quickref") fail(where, `table « ${x.title} »: bad role ${x.role}`);
  return x;
}
function checkPitfall(where: string, p: unknown): GrammarPitfall {
  const x = p as GrammarPitfall;
  if (!x || typeof x !== "object" || !isStr(x.wrong) || !isStr(x.right) || !isStr(x.why)) fail(where, "a pitfall needs wrong, right and why");
  if (x.tag !== undefined && !isStr(x.tag)) fail(where, "pitfall tag must be a string");
  for (const k of ["id", "label"] as const) if (x[k] !== undefined && !isStr(x[k])) fail(where, `pitfall ${k} must be a non-empty string`);
  if (x.tier !== undefined && !isTier(x.tier)) fail(where, `pitfall « ${x.wrong} »: bad tier ${x.tier}`);
  return x;
}
/** A tag (r<i> / t<i>) must name a rule or trap of the point. */
function checkTag(where: string, p: Point, tag: string | undefined) {
  if (tag === undefined) return;
  const m = /^([rt])(\d+)$/.exec(tag);
  if (!m) fail(where, `bad tag ${tag}`);
  const n = Number(m![2]);
  if (m![1] === "r" ? n >= p.rules.length : n >= p.traps.length) fail(where, `tag ${tag} out of range (${p.rules.length} rules, ${p.traps.length} traps)`);
}

if (exists("data/grammar/new-points.json")) {
  const extra: unknown = read("data/grammar/new-points.json").points;
  if (!Array.isArray(extra)) fail("new-points.json", "points must be a list");
  const ids = new Set(points.map((p) => p.id));
  for (const raw of extra as Point[]) {
    const where = `new-points.json ${raw?.id ?? "?"}`;
    if (!raw || !isStr(raw.id) || !/^[a-z0-9-]+$/.test(raw.id)) fail(where, "id must be lower-case letters, digits and hyphens");
    if (ids.has(raw.id)) fail(where, "id already exists");
    if (!LEVEL_SET.has(raw.level)) fail(where, `bad level ${raw.level}`);
    if (!isStr(raw.title) || !isStr(raw.fr) || !isStr(raw.intro)) fail(where, "title, fr and intro are required");
    if (!Array.isArray(raw.rules) || !raw.rules.length) fail(where, "rules must be a non-empty list");
    raw.rules.forEach((r, i) => checkRule(`${where} rule ${i}`, r));
    if (!isStrList(raw.traps)) fail(where, "traps must be a list of strings");
    if ("drills" in raw) fail(where, "drills go in drills.json or new-drills/, not with the point");
    ids.add(raw.id);
    points.push(raw);
  }
}

/** A table built from public/atlas/conj.json: the présent of these verbs, one per row (never copied by hand). */
type EnrichTable = GrammarTable & { fromConjVerbs?: string[] };
interface PointEnrichment {
  /** "tiered": the point is rewritten in the tiered format (GEN-SPEC.md §1–§2); rules and traps then replace the old ones. */
  format?: "tiered";
  /** Tiered points: the rules, whole (they replace the old indexed rules). */
  rules?: GrammarRule[];
  /** Tiered points: must be [] (pitfalls hung under rules take their place). */
  traps?: string[];
  /** Tiered points: old index tags (r0 … t3) → rule or pitfall ids. */
  tagAliases?: Record<string, string>;
  /** Tiered points: the tag, layer, Chinese, explanation (y), hint (h) or distractor notes (e) of existing drills, or drills left out (applied after the auto-drill cap). */
  drillPatches?: DrillPatch[];
  category?: GrammarPoint["category"];
  intro?: string;
  motto?: string;
  decide?: string[];
  pairs?: GrammarPair[];
  walk?: GrammarWalk;
  tables?: EnrichTable[];
  pitfalls?: GrammarPitfall[];
  exceptions?: string[];
  prereq?: string[];
  related?: string[];
  /** lead + sections replace the rule's text (built from them); a patch never gives both text and sections. */
  rulesPatch?: { index: number; h?: string; text?: string; lead?: string; sections?: GrammarRule["sections"]; formula?: string[]; ex?: GrammarRule["ex"] }[];
  appendRules?: GrammarRule[];
  trapsPatch?: { index: number; text: string }[];
  appendTraps?: string[];
}
/** The fields of a rulesPatch entry: a misspelt one (« section ») is an error, never silently ignored. */
const RULES_PATCH_KEYS = new Set(["index", "h", "text", "lead", "sections", "formula", "ex"]);
const ENRICH_KEYS = new Set(["format", "rules", "traps", "tagAliases", "drillPatches", "category", "intro", "motto", "decide", "pairs", "walk", "tables", "pitfalls", "exceptions", "prereq", "related", "rulesPatch", "appendRules", "trapsPatch", "appendTraps"]);
const pointById = new Map(points.map((p) => [p.id, p]));
/** Rules and traps of every point before the enrichments: a tiered point keeps an alias for each old index tag. */
const baselineCounts = new Map(points.map((p) => [p.id, { rules: p.rules.length, traps: p.traps.length }]));
const drillPatchesOf = new Map<string, DrillPatch[]>();
let enrichCount = 0;
// a point made tiered in one file and patched by index in another: refused whatever the order of the files
{
  const mixed = mixedFormatErrors(
    jsonFiles("data/grammar/enrich").map((file) => {
      const all: unknown = read(file).points;
      return { file, points: all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, unknown>) : {} };
    }),
  );
  if (mixed.length) fail("data/grammar/enrich", mixed.join("; "));
}
for (const file of jsonFiles("data/grammar/enrich")) {
  const all: unknown = read(file).points;
  if (!all || typeof all !== "object" || Array.isArray(all)) fail(file, "points must be an object keyed by point id");
  for (const [id, raw] of Object.entries(all as Record<string, PointEnrichment>)) {
    const where = `${file} ${id}`;
    const p = pointById.get(id) ?? fail(where, "no such grammar point");
    if (!raw || typeof raw !== "object") fail(where, "not an object");
    for (const k of Object.keys(raw)) if (!ENRICH_KEYS.has(k)) fail(where, `unknown field ${k}`);
    const e = raw;
    if (e.format !== undefined) {
      if (e.format !== "tiered") fail(where, `bad format ${e.format}`);
      if (e.rules === undefined || e.traps === undefined || e.tagAliases === undefined) fail(where, "a tiered point gives rules, traps and tagAliases");
      p.format = "tiered";
      resetLegacyFieldsForTiered(p, e);
    }
    const tiered = p.format === "tiered";
    if (!tiered && (e.rules !== undefined || e.traps !== undefined || e.tagAliases !== undefined || e.drillPatches !== undefined))
      fail(where, "rules, traps, tagAliases and drillPatches are for a tiered point (format: \"tiered\")");
    if (tiered && (e.rulesPatch !== undefined || e.appendRules !== undefined || e.trapsPatch !== undefined || e.appendTraps !== undefined))
      fail(where, "a tiered point is rewritten whole: no rulesPatch, appendRules, trapsPatch or appendTraps");
    if (e.rules !== undefined) {
      if (!Array.isArray(e.rules) || !e.rules.length) fail(where, "rules must be a non-empty list");
      p.rules = e.rules.map((r, i) => checkRule(`${where} rule ${i}`, r));
    }
    if (e.traps !== undefined) p.traps = Array.isArray(e.traps) && e.traps.every(isStr) ? e.traps : fail(where, "traps must be a list of strings");
    if (e.tagAliases !== undefined) {
      if (!e.tagAliases || typeof e.tagAliases !== "object" || Array.isArray(e.tagAliases)) fail(where, "tagAliases must be an object");
      p.tagAliases = e.tagAliases;
    }
    if (e.drillPatches !== undefined) {
      if (!Array.isArray(e.drillPatches)) fail(where, "drillPatches must be a list");
      drillPatchesOf.set(id, [...(drillPatchesOf.get(id) ?? []), ...e.drillPatches]);
    }
    if (e.category !== undefined) {
      if (!CATEGORY_SET.has(e.category)) fail(where, `bad category ${e.category}`);
      p.category = e.category;
    }
    if (e.intro !== undefined) p.intro = isStr(e.intro) ? e.intro : fail(where, "intro must be a non-empty string");
    if (e.motto !== undefined) p.motto = isStr(e.motto) ? e.motto : fail(where, "motto must be a non-empty string");
    if (e.decide !== undefined) p.decide = isStrList(e.decide) ? e.decide : fail(where, "decide must be a list of strings");
    if (e.pairs !== undefined) {
      if (!Array.isArray(e.pairs) || e.pairs.some((x) => !isStr(x?.a) || !isStr(x?.b) || !isStr(x?.d))) fail(where, "pairs need a, b and d");
      p.pairs = e.pairs;
    }
    if (e.walk !== undefined) {
      const w = e.walk;
      if (!isStr(w?.s) || !isStr(w?.z) || !Array.isArray(w.steps) || w.steps.some((x) => !Array.isArray(x) || x.length !== 2 || !x.every(isStr))) fail(where, "walk needs s, z and [question, answer] steps");
      p.walk = w;
    }
    if (e.exceptions !== undefined) p.exceptions = [...(p.exceptions ?? []), ...(isStrList(e.exceptions) ? e.exceptions : fail(where, "exceptions must be a list of strings"))];
    if (e.prereq !== undefined) p.prereq = isStrList(e.prereq) ? e.prereq : fail(where, "prereq must be a list of ids");
    if (e.related !== undefined) p.related = isStrList(e.related) ? e.related : fail(where, "related must be a list of ids");
    // rule and trap indices are what drill tags point at: patch in place, append at the end, never remove or reorder
    for (const patch of e.rulesPatch ?? []) {
      const n = patch?.index;
      if (!patch || typeof patch !== "object" || Array.isArray(patch)) fail(where, "a rulesPatch entry must be an object");
      for (const k of Object.keys(patch)) if (!RULES_PATCH_KEYS.has(k)) fail(where, `rulesPatch ${n}: unknown field ${k} (known: ${[...RULES_PATCH_KEYS].join(", ")})`);
      if (!Number.isInteger(n) || n < 0 || n >= p.rules.length) fail(where, `rulesPatch index ${n} out of range (${p.rules.length} rules)`);
      const merged: GrammarRule = { ...p.rules[n] };
      if (patch.h !== undefined) merged.h = patch.h;
      if (patch.sections !== undefined) {
        if (patch.text !== undefined) fail(where, `rulesPatch ${n}: write either text or lead + sections, not both (text is built from the sections)`);
        delete merged.lead;
        if (patch.lead !== undefined) merged.lead = patch.lead;
        merged.sections = patch.sections;
        // built from the sections by checkRule (the key keeps its place after h)
        (merged as Partial<GrammarRule>).text = undefined;
      } else if (patch.lead !== undefined) fail(where, `rulesPatch ${n}: lead needs sections`);
      else if (patch.text !== undefined) {
        merged.text = patch.text;
        delete merged.lead;
        delete merged.sections;
      }
      if (patch.formula !== undefined) merged.formula = patch.formula;
      if (patch.ex !== undefined) merged.ex = patch.ex;
      p.rules[n] = checkRule(`${where} rulesPatch ${n}`, merged);
    }
    for (const r of e.appendRules ?? []) p.rules.push(checkRule(`${where} appendRules`, r));
    for (const patch of e.trapsPatch ?? []) {
      const n = patch?.index;
      if (!Number.isInteger(n) || n < 0 || n >= p.traps.length) fail(where, `trapsPatch index ${n} out of range (${p.traps.length} traps)`);
      p.traps[n] = isStr(patch.text) ? patch.text : fail(where, `trapsPatch ${n}: text must be a non-empty string`);
    }
    if (e.appendTraps !== undefined) p.traps.push(...(isStrList(e.appendTraps) ? e.appendTraps : fail(where, "appendTraps must be a list of strings")));
    // tables and pitfalls add up across files
    if (e.tables !== undefined) {
      if (!Array.isArray(e.tables)) fail(where, "tables must be a list");
      p.tables = [
        ...(p.tables ?? []),
        ...e.tables.map((raw) => {
          const { fromConjVerbs, ...t } = raw;
          if (fromConjVerbs !== undefined) {
            if (raw.headers !== undefined || raw.rows !== undefined) fail(where, `table « ${t.title} »: fromConjVerbs builds headers and rows (write neither)`);
            try {
              t.headers = ["动词", ...PERSON_HEADERS];
              t.rows = conjPresentRows(verbs, fromConjVerbs);
            } catch (err) {
              fail(where, `table « ${t.title} »: ${(err as Error).message}`);
            }
          }
          return checkTable(where, t);
        }),
      ];
    }
    if (e.pitfalls !== undefined) {
      if (!Array.isArray(e.pitfalls)) fail(where, "pitfalls must be a list");
      p.pitfalls = [...(p.pitfalls ?? []), ...e.pitfalls.map((x) => checkPitfall(where, x))];
    }
    enrichCount++;
  }
}
// tags of tables and pitfalls, once every rule and trap is in (a tiered point: ids, layers and aliases)
for (const p of points) {
  if (p.format === "tiered") {
    const problems = checkTieredPoint(p, baselineCounts.get(p.id) ?? { rules: 0, traps: 0 });
    if (problems.length) fail(`${p.id} (tiered)`, `\n  ${problems.join("\n  ")}`);
    // only the présent: a past-tense point rightly translates with 了
    const le = p.id === "present" ? suspiciousLe(p) : [];
    if (le.length) console.warn(`${p.id}: ${le.length} example(s) translate a présent with 了:\n  ${le.join("\n  ")}`);
    continue;
  }
  for (const t of p.tables ?? []) checkTag(`${p.id} table « ${t.title} »`, p, t.tag);
  for (const x of p.pitfalls ?? []) checkTag(`${p.id} pitfall « ${x.wrong} »`, p, x.tag);
}
for (const p of points)
  for (const k of ["prereq", "related"] as const)
    for (const id of p[k] ?? []) if (!pointById.has(id) || id === p.id) fail(`${p.id} ${k}`, `no grammar point "${id}"`);

const LV_ORDER: Record<string, number> = { A1: 0, A2: 1, B1: 2, B2: 3 };
let matrices: GrammarMatrix[] = [];
if (exists("data/grammar/matrices.json")) {
  const list: unknown = read("data/grammar/matrices.json").matrices;
  if (!Array.isArray(list)) fail("matrices.json", "matrices must be a list");
  const seenIds = new Set<string>();
  for (const raw of list as (Partial<GrammarMatrix> & { intro?: string })[]) {
    const where = `matrices.json ${raw?.id ?? "?"}`;
    if (!raw || !isStr(raw.id)) fail(where, "id is required");
    if (seenIds.has(raw.id)) fail(where, "duplicate id");
    seenIds.add(raw.id);
    const summary = raw.summary ?? raw.intro ?? "";
    if (!isStr(raw.title) || !isStr(raw.fr) || !isStr(summary)) fail(where, "title, fr and summary/intro are required");
    if (raw.motto !== undefined && !isStr(raw.motto)) fail(where, "motto must be a non-empty string");
    if (!isStrList(raw.points) || !raw.points.length) fail(where, "points must list grammar point ids");
    for (const id of raw.points) if (!pointById.has(id)) fail(where, `no grammar point "${id}"`);
    const linkedPts = raw.points.map((id) => pointById.get(id)!);
    const derivedLv = linkedPts.reduce<GrammarPoint["level"]>((acc, pt) => (LV_ORDER[pt.level] > LV_ORDER[acc] ? pt.level : acc), linkedPts[0].level);
    const level = raw.level ?? derivedLv;
    const category = raw.category ?? linkedPts[0].category ?? "clause";
    if (!LEVEL_SET.has(level)) fail(where, `bad level ${level}`);
    if (!CATEGORY_SET.has(category)) fail(where, `bad category ${category}`);
    const rawTables = Array.isArray(raw.tables) && raw.tables.length
      ? raw.tables.map((t) => checkTable(where, t))
      : raw.headers && raw.rows
        ? [checkTable(where, { title: raw.title, headers: raw.headers, rows: raw.rows })]
        : fail(where, "tables (or headers + rows) are required");
    if (raw.decide !== undefined && !isStrList(raw.decide)) fail(where, "decide must be a list of strings");
    const pitfalls = (raw.pitfalls ?? []).map((x) => checkPitfall(where, x));
    matrices.push({
      id: raw.id,
      title: raw.title,
      fr: raw.fr,
      level,
      category,
      summary,
      ...(raw.motto ? { motto: raw.motto } : {}),
      tables: rawTables,
      ...(raw.decide?.length ? { decide: raw.decide } : {}),
      ...(pitfalls.length ? { pitfalls } : {}),
      points: raw.points,
    });
  }
}

/* every text that may carry {v:…} marks must be well-formed */
function checkMarks(where: string, texts: (string | undefined)[]) {
  for (const t of texts) {
    if (t === undefined) continue;
    const why = validateGrammarMarks(t);
    if (why) fail(where, `bad mark (${why}) in « ${t.slice(0, 80)} »`);
  }
}
const tableTexts = (t: GrammarTable) => [t.title, t.caption, t.note, ...t.headers, ...t.rows.flat()];
const pitfallTexts = (x: GrammarPitfall) => [x.wrong, x.right, x.why];
for (const p of points) {
  // a structured rule's text is always its projection (never a stale hand-written text)
  p.rules.forEach((r, i) => {
    if (r.sections && r.text !== projectRuleText(r.lead, r.sections)) fail(`${p.id} rule ${i}`, "text is not the projection of lead + sections");
    if (!r.sections && r.lead !== undefined) fail(`${p.id} rule ${i}`, "lead needs sections");
  });
  checkMarks(p.id, [
    p.intro,
    p.motto,
    ...(p.decide ?? []),
    ...(p.exceptions ?? []),
    ...p.traps,
    ...p.rules.flatMap((r) => [r.h, r.text, ...(r.sections ? sectionTexts(r.lead, r.sections) : []), ...(r.formula ?? []), ...r.ex.flat()]),
    ...(p.tables ?? []).flatMap(tableTexts),
    ...(p.pitfalls ?? []).flatMap(pitfallTexts),
    ...(p.pitfalls ?? []).map((x) => x.label),
    ...p.rules.map((r) => r.group),
    ...(p.pairs ?? []).flatMap((x) => [x.a, x.b, x.d]),
    ...(p.walk ? [p.walk.s, p.walk.z, ...p.walk.steps.flat()] : []),
  ]);
}
for (const m of matrices)
  checkMarks(`matrix ${m.id}`, [m.title, m.summary, m.motto, ...m.tables.flatMap(tableTexts), ...(m.decide ?? []), ...(m.pitfalls ?? []).flatMap(pitfallTexts)]);

/* ---------- drill collection ---------- */

const collected = new Map<string, { drills: Drill[]; per: Map<string, number>; seen: Set<string> }>();
for (const p of points) collected.set(p.id, { drills: [], per: new Map(), seen: new Set() });

function add(point: string, d: Drill, ...keys: string[]) {
  const c = collected.get(point)!;
  const sig = JSON.stringify(drillIdentity(d));
  if (c.seen.has(sig)) return;
  if (keys.some((k) => (c.per.get(k) ?? 0) >= PER_WORD)) return;
  if (d.k === "c") {
    const answer = d.s.slice(d.b[0], d.b[1]);
    const opts = new Set(d.o.map((o) => o.toLowerCase()));
    if (!d.o.includes(answer) || opts.size !== d.o.length || d.o.length < 2) throw new Error(`bad drill in ${point}: ${JSON.stringify(d)}`);
  }
  c.seen.add(sig);
  keys.forEach((k) => c.per.set(k, (c.per.get(k) ?? 0) + 1));
  c.drills.push(d);
}

const uniq = <T,>(xs: T[]) => [...new Set(xs)];

/** je before a consonant or aspirated h, j' before a vowel or mute h: "j'ai raté", "je hurle". */
const withJe = (form: string, like: string) => {
  const je = startsWithFrenchVowel(form) ? "j'" : "je ";
  return (/^J/.test(like) ? je.toUpperCase().slice(0, 1) + je.slice(1) : je) + form;
};
/**
 * When the verb follows je / j' directly, the blank takes the subject too, so that every option is spelled
 * right (j'irai / je vais) and the elision does not give the answer away.
 */
function blankWithSubject(toks: Tok[], i: number, s: string): Tok | null {
  const prev = toks[i - 1];
  if (!prev || !(prev.low === "j'" || prev.low === "je")) return null;
  return prev.low === "j'" ? (prev.e === toks[i].s ? prev : null) : adjacent(prev, toks[i], s) ? prev : null;
}

/* ---------- verbs: present, imparfait, futur, conditionnel, subjonctif ---------- */

const PERSON_OF: Record<string, number[]> = { je: [0], "j'": [0], tu: [1], il: [2], elle: [2], on: [2], ce: [2], "c'": [2], nous: [3], vous: [4], ils: [5], elles: [5] };
const CLITICS = new Set(["ne", "n'", "me", "m'", "te", "t'", "se", "s'", "le", "la", "les", "l'", "lui", "leur", "y", "en", "nous", "vous"]);
const TENSE_POINT: Record<string, string> = { pres: "present", imp: "imparfait", fut: "futur", cond: "conditionnel", subj: "subjonctif" };
const TENSE_ZH: Record<string, string> = { pres: "现在时", imp: "未完成过去时", fut: "简单将来时", cond: "条件式现在时", subj: "虚拟式现在时" };
/**
 * Distractors: the same person in other tenses that cannot be right in the sentence's place, then other
 * persons of the same tense. The présent is asked against other persons only (a futur or imparfait can often
 * be right too: je reviens / je reviendrai demain), and is never a distractor for the futur.
 */
const DISTRACT: Record<string, string[]> = { pres: [], imp: ["cond", "fut"], fut: ["cond", "imp"], cond: ["fut", "imp"], subj: ["fut", "imp"] };
const PERSON_ZH = ["je", "tu", "il / elle", "nous", "vous", "ils / elles"];

/** Which rule of the tense's point a verb drill trains (r0 = the regular pattern, r1… = the irregular ones). */
const FOUR = new Set(["etre", "avoir", "aller", "faire"]);
const stemOf = (f: string | undefined, cut: RegExp) => (f ?? "").replace(cut, "");
function verbTag(t: string, v: string): string {
  const verb = verbs[v];
  if (t === "pres") {
    if (FOUR.has(v)) return "r2";
    if (verb.i.endsWith("er")) return "r0";
    // a second-group verb ends in -ir (paraître → paraissons is not one)
    if (verb.i.endsWith("ir") && verb.f.pres?.[3]?.endsWith("issons")) return "r1";
    return "r3";
  }
  if (t === "fut") return stemOf(verb.f.fut?.[0], /ai$/) === verb.i.replace(/e$/, "") ? "r0" : "r1";
  if (t === "subj") return stemOf(verb.f.subj?.[5], /ent$/) === stemOf(verb.f.pres?.[5], /ent$/) ? "r0" : "r1";
  return "r0";
}

/** form → every (verb, tense, person) it can be. */
const analyses = new Map<string, { v: string; t: string; p: number }[]>();
for (const [v, verb] of Object.entries(verbs))
  for (const [t, list] of Object.entries(verb.f))
    list.forEach((f, p) => {
      if (!f) return;
      const k = f.toLowerCase();
      analyses.set(k, [...(analyses.get(k) ?? []), { v, t, p }]);
    });

/** The subject pronoun before a verb (only clitics in between): its persons, or null. */
function subjectBefore(toks: Tok[], i: number): number[] | null {
  for (let j = i - 1, steps = 0; j >= 0 && steps < 4; j--, steps++) {
    const w = toks[j].low;
    if (PERSON_OF[w] && !(w === "nous" || w === "vous") ) return PERSON_OF[w];
    if (w === "nous" || w === "vous") {
      // "nous" right before a verb is the subject unless another subject comes before it (il nous parle)
      const before = j > 0 ? toks[j - 1].low : "";
      if (PERSON_OF[before] && before !== "nous" && before !== "vous") return PERSON_OF[before];
      return PERSON_OF[w];
    }
    if (!CLITICS.has(w)) return null;
  }
  return null;
}

const AUX: Record<string, { aux: "a" | "e"; p: number }> = {};
verbs.avoir.f.pres.forEach((f, p) => (AUX[f] = { aux: "a", p }));
verbs.etre.f.pres.forEach((f, p) => (AUX[f] = { aux: "e", p }));
// past participle forms (with agreement endings) → verbs
const ppIndex = new Map<string, string[]>();
for (const [v, verb] of Object.entries(verbs))
  for (const f of uniq([verb.pp, verb.pp + "e", verb.pp.endsWith("s") ? verb.pp : verb.pp + "s", verb.pp + "es"])) ppIndex.set(f, uniq([...(ppIndex.get(f) ?? []), v]));

for (const sen of sentences) {
  const toks = tokens(sen.fr);
  toks.forEach((tok, i) => {
    if (tok.t.includes("-")) return; // inverted questions (vas-tu)
    const next = toks[i + 1];
    // a présent form of avoir / être followed by a participle belongs to a passé composé
    if (AUX[tok.low] && next && ppIndex.has(next.low)) return;
    const all = analyses.get(tok.low);
    if (!all) return;
    let persons = subjectBefore(toks, i);
    // ce is a subject only before être (c'est, ce sera); before a noun it is a determiner (ce produit)
    if (persons && ["ce", "c'"].includes(toks[i - 1]?.low ?? "") && !all.some((a) => a.v === "etre")) return;
    // no subject pronoun: a noun subject (third person) is assumed only for tenses whose endings tell it
    if (!persons) {
      const prev = toks[i - 1]?.low ?? "";
      const third = uniq(all.filter((a) => (a.p === 2 || a.p === 5) && a.t !== "pres" && a.t !== "subj").map((a) => a.p));
      if (third.length !== 1 || !prev || CLITICS.has(prev) || DETERMINERS.has(prev) || /^\p{Lu}/u.test(tok.t)) return;
      persons = third;
    }
    const subj = persons;
    const fit = all.filter((a) => subj.includes(a.p));
    const vs = uniq(fit.map((a) => a.v));
    const ts = uniq(fit.map((a) => a.t));
    if (vs.length !== 1 || ts.length !== 1) return;
    const { v, t, p } = fit[0];
    const verb = verbs[v];
    const inf = (verb.p ? (startsWithFrenchVowel(verb.i, verb.i) ? "s'" : "se ") : "") + verb.i;
    // each wrong form with what it is: analogical traps and other tenses of the same person first
    const why = new Map<string, string>();
    for (const f of verb.tr?.[`${t}:${p}`] ?? []) {
      if (f && f !== tok.low && !why.has(f)) why.set(f, `法语里没有这个词形，${inf} 的${TENSE_ZH[t]}（${PERSON_ZH[p]}）是 ${tok.low}`);
    }
    for (const x of DISTRACT[t]) {
      const f = verb.f[x]?.[p];
      if (f && f !== tok.low && !why.has(f)) why.set(f, `这是${TENSE_ZH[x]}，这里要${TENSE_ZH[t]}`);
    }
    // only ask other persons on tenses where person endings are the point itself
    if (t === "pres" || t === "imp" || t === "fut") {
      for (const q of [p ^ 1, (p + 3) % 6, (p + 2) % 6, (p + 4) % 6]) {
        const f = verb.f[t]?.[q];
        if (f && f !== tok.low && !why.has(f)) why.set(f, `这是 ${PERSON_ZH[q]} 的形式，主语是 ${PERSON_ZH[p]}`);
      }
    }
    const forms4 = uniq([tok.low, ...why.keys()]).slice(0, 4);
    if (forms4.length < 3) return;
    // the présent keeps the subject outside the blank: its options are other persons (je … vais / allons / vont)
    const je = t === "pres" ? null : blankWithSubject(toks, i, sen.fr);
    if (!je && toks[i - 1]?.low.endsWith("'") && toks[i - 1].e === tok.s && !["s'", "m'", "t'", "n'", "l'", "c'"].includes(toks[i - 1].low)) return;
    // after an elided pronoun (s', m', n', l') every option must start with a vowel or mute h too
    if (!je && toks[i - 1]?.e === tok.s && forms4.some((f) => !startsWithFrenchVowel(f, verb.i))) return;
    const shown = (f: string) => (je ? withJe(f, je.t) : capital(f, tok.t));
    const options = forms4.map(shown);
    const e = Object.fromEntries(forms4.slice(1).map((f) => [shown(f), why.get(f)!]));
    add(
      TENSE_POINT[t],
      { k: "c", s: sen.fr, z: sen.zh, b: [je ? je.s : tok.s, tok.e], o: options, e, h: `${inf} · ${TENSE_ZH[t]}`, y: `主语是 ${PERSON_ZH[p]}，${inf} 的${TENSE_ZH[t]}：${tok.low}`, w: sen.w, g: verbTag(t, v) },
      sen.w,
      v,
    );
  });
}

/* ---------- passé composé: auxiliary and agreement ---------- */

for (const sen of sentences) {
  const toks = tokens(sen.fr);
  toks.forEach((tok, i) => {
    const aux = AUX[tok.low];
    const next = toks[i + 1];
    if (!aux || !next || !adjacent(tok, next, sen.fr)) return;
    // être + a verb conjugated with avoir is a passive or an adjective (il est fatigué): not a passé composé
    const cands = (ppIndex.get(next.low) ?? []).filter((v) => {
      const verb = verbs[v];
      return aux.aux === "a" ? verb.a !== "e" && !verb.p : verb.a === "e" || verb.a === "ae" || !!verb.p;
    });
    if (cands.length !== 1) return;
    const v = cands[0];
    const verb = verbs[v];
    // reflexive verbs need their pronoun before the auxiliary
    if (verb.p && !(i > 0 && ["me", "m'", "te", "t'", "se", "s'", "nous", "vous"].includes(toks[i - 1].low))) return;
    if (!verb.p && aux.aux === "e" && i > 0 && ["se", "s'"].includes(toks[i - 1].low)) return;
    const p = aux.p;
    const inf = (verb.p ? (startsWithFrenchVowel(verb.i, verb.i) ? "s'" : "se ") : "") + verb.i;
    const answer = `${tok.low} ${next.low}`;
    const other = aux.aux === "a" ? verbs.etre.f.pres[p] : verbs.avoir.f.pres[p];
    const agree = aux.aux === "e" ? uniq([verb.pp, verb.pp + "e", verb.pp.endsWith("s") ? verb.pp : verb.pp + "s", verb.pp + "es"]).filter((f) => f !== next.low) : [];
    const otherAux = `${other} ${verb.pp}`;
    const imp = verb.f.imp?.[p] ?? "";
    const plain = uniq([answer, otherAux, ...agree.slice(0, 2).map((f) => `${tok.low} ${f}`), imp])
      .filter(Boolean)
      .slice(0, 4);
    if (plain.length < 3) return;
    const je = blankWithSubject(toks, i, sen.fr);
    // after s', m', t', n' the options would not fit the elision: skip
    if (!je && toks[i - 1]?.e === tok.s) return;
    const shown = (o: string) => (je ? withJe(o, je.t) : capital(o, tok.t));
    const options = plain.map(shown);
    const start = je ? je.s : tok.s;
    const why =
      aux.aux === "e"
        ? `${inf} 用 être 作助动词，过去分词和主语配合：${next.low}`
        : `${inf} 用 avoir 作助动词，过去分词不和主语配合：${next.low}`;
    const e: Record<string, string> = {};
    for (const o of plain.slice(1))
      e[shown(o)] =
        o === otherAux
          ? `助动词错了：${inf} 用 ${aux.aux === "e" ? "être" : "avoir"}`
          : o === imp
            ? "这是未完成过去时，这里要复合过去时"
            : `配合不对：用 être 时分词和主语的性数一致，这里是 ${next.low}`;
    const g = aux.aux === "a" ? "r0" : next.low !== verb.pp ? "r2" : "r1";
    add("passe-compose", { k: "c", s: sen.fr, z: sen.zh, b: [start, next.e], o: options, e, h: `${inf} · 复合过去时`, y: why, w: sen.w, g }, sen.w, v);
  });
}

/* ---------- nouns: un / une, le / la ---------- */

const nounGender = new Map<string, "m" | "f" | "x">();
for (const e of lexicon) {
  const g = nouns[e.id]?.g;
  if (!/^n\./.test(e.pos) || (g !== "m" && g !== "f") || /[\s(]/.test(e.lemma)) continue;
  const k = e.lemma.toLowerCase();
  const had = nounGender.get(k);
  nounGender.set(k, had && had !== g ? "x" : g);
}
const SUBJECTS = new Set([...Object.keys(PERSON_OF), "ne", "n'", "me", "m'", "te", "t'", "se", "s'"]);
for (const sen of sentences) {
  const toks = tokens(sen.fr);
  toks.forEach((tok, i) => {
    const next = toks[i + 1];
    if (!next || !["un", "une", "le", "la"].includes(tok.low) || !adjacent(tok, next, sen.fr)) return;
    // la / le right after a pronoun is an object pronoun (je la vois)
    if (i > 0 && SUBJECTS.has(toks[i - 1].low)) return;
    const g = nounGender.get(next.low);
    if (g !== "m" && g !== "f") return;
    const def = tok.low === "le" || tok.low === "la";
    const want = def ? (g === "m" ? "le" : "la") : g === "m" ? "un" : "une";
    if (want !== tok.low) return; // the sentence disagrees with the noun list: skip it
    const options = (def ? ["le", "la"] : ["un", "une"]).map((o) => capital(o, tok.t));
    const wrong = options.find((o) => o.toLowerCase() !== want)!;
    const e = { [wrong]: `${next.low} 是${g === "m" ? "阳" : "阴"}性名词，不用 ${wrong.toLowerCase()}` };
    add("art-gender", { k: "c", s: sen.fr, z: sen.zh, b: [tok.s, tok.e], o: options, e, h: `${next.low} 的冠词`, y: `${next.low} 是${g === "m" ? "阳" : "阴"}性名词 → ${want}`, w: sen.w, g: "r0" }, sen.w, next.low);
  });
}

/* ---------- contractions: au, aux, du, à la, de la ---------- */

const CONTRACT: Record<string, { set: string[]; why: string }> = {
  au: { set: ["au", "à la", "à l'", "aux"], why: "à + le → au（后面是阳性单数名词）" },
  aux: { set: ["au", "à la", "à l'", "aux"], why: "à + les → aux（后面是复数名词）" },
  "à la": { set: ["au", "à la", "à l'", "aux"], why: "à + la 不缩合（后面是阴性单数名词）" },
  du: { set: ["du", "de la", "de l'", "des"], why: "de + le → du（后面是阳性单数名词）" },
  "de la": { set: ["du", "de la", "de l'", "des"], why: "de + la 不缩合（后面是阴性单数名词）" },
};
/** What a wrong contraction would need after it. */
const CONTRACT_WHY: Record<string, string> = {
  au: "au 只用在阳性单数名词前",
  "à la": "à la 用在辅音开头的阴性单数名词前",
  "à l'": "à l' 只用在元音或哑音 h 开头的单数名词前",
  aux: "aux 用在复数名词前",
  du: "du 只用在阳性单数名词前",
  "de la": "de la 用在辅音开头的阴性单数名词前",
  "de l'": "de l' 只用在元音或哑音 h 开头的单数名词前",
  des: "des 用在复数名词前",
};
for (const sen of sentences) {
  const toks = tokens(sen.fr);
  toks.forEach((tok, i) => {
    let key = tok.low;
    let end = tok.e;
    const next = toks[i + 1];
    if ((tok.low === "à" || tok.low === "de") && next?.low === "la" && adjacent(tok, next, sen.fr)) {
      key = `${tok.low} la`;
      end = next.e;
    }
    const c = CONTRACT[key];
    const after = toks[key.includes(" ") ? i + 2 : i + 1];
    if (!c || !after || startsWithFrenchVowel(after.low)) return;
    // the noun's gender must agree with the contraction when the noun is known
    const g = nounGender.get(after.low);
    if ((key === "au" || key === "du") && g === "f") return;
    if (key.endsWith("la") && g === "m") return;
    // "de la" after a verb of saying etc. is still de + la: fine; skip "la" as a pronoun (de la voir)
    if (key.endsWith("la") && analyses.has(after.low)) return;
    const toA = key.startsWith("à") || key.startsWith("au");
    const e = Object.fromEntries(c.set.filter((o) => o !== key).map((o) => [capital(o, tok.t), CONTRACT_WHY[o]]));
    add("contraction", { k: "c", s: sen.fr, z: sen.zh, b: [tok.s, end], o: c.set.map((o) => capital(o, tok.t)), e, h: toA ? "à + 定冠词" : "de + 定冠词", y: c.why, w: sen.w, g: toA ? "r0" : "r1" }, sen.w, `${key}:${after.low}`);
  });
}

/* ---------- adjectives: agreement ---------- */

const fold = (x: string) => x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** [masc. sing., fem. sing., masc. plural, fem. plural] (regular rules unless data/forms.json says otherwise). */
function adjForms(lemma: string): string[] {
  const l = lemma.toLowerCase();
  const fem = forms[fold(l)]?.fem ?? (l.endsWith("e") ? l : l + "e");
  const mpl = /[sx]$/.test(l) ? l : l.endsWith("al") ? l.slice(0, -2) + "aux" : l.endsWith("eau") ? l + "x" : l + "s";
  const fpl = fem.endsWith("s") ? fem : fem + "s";
  return [l, fem, mpl, fpl];
}
const SLOT = ["阳性单数", "阴性单数", "阳性复数", "阴性复数"];
for (const sen of sentences) {
  if (sen.pos !== "adj." || !sen.hl || /\s/.test(sen.lemma)) continue;
  // with je / tu / nous / vous the gender of the person is unknown: both forms could be right
  if (tokens(sen.fr).some((t) => ["je", "j'", "tu", "nous", "vous", "me", "m'", "te", "t'", "moi", "toi", "on"].includes(t.low))) continue;
  const form = sen.fr.slice(sen.hl[0], sen.hl[1]);
  if (/\s|-/.test(form)) continue;
  const named = adjForms(sen.lemma);
  const options = uniq(named);
  // the sentence's form must be one of the forms the rules give (else the adjective is irregular in a way we do not know)
  if (!options.includes(form.toLowerCase()) || options.length < 2) continue;
  const slot = named.map((x, j) => (x === form.toLowerCase() ? SLOT[j] : "")).filter(Boolean);
  const e = Object.fromEntries(
    options.filter((o) => o !== form.toLowerCase()).map((o) => [capital(o, form), `这是${named.map((x, j) => (x === o ? SLOT[j] : "")).filter(Boolean).join("或")}形式，这里要${slot.join("或")}`]),
  );
  add(
    "adj-agree",
    { k: "c", s: sen.fr, z: sen.zh, b: [sen.hl[0], sen.hl[1]], o: options.map((o) => capital(o, form)), e, h: `（${sen.lemma}）`, y: `这里要用${slot.join("或")}：${form.toLowerCase()}`, w: sen.w, g: forms[fold(sen.lemma.toLowerCase())] ? "r1" : "r0" },
    sen.w,
  );
}

/* ---------- negation: word order ---------- */

const NEG = new Set(["pas", "jamais", "plus", "rien", "personne"]);
const LOWER_FIRST = new Set(["je", "j'", "tu", "il", "elle", "on", "nous", "vous", "ils", "elles", "ce", "c'", "ça", "ne", "n'", "le", "la", "les", "l'", "un", "une", "mon", "ma", "mes", "ton", "ta", "ses", "son", "sa", "cette", "ce", "il"]);
for (const sen of sentences) {
  if (sen.fr.length > 70 || /[,;:«»"()]/.test(sen.fr)) continue;
  const toks = tokens(sen.fr);
  if (toks.length < 4 || toks.length > 9) continue;
  const lows = toks.map((t) => t.low);
  if (!lows.some((w) => w === "ne" || w === "n'") || !lows.some((w) => NEG.has(w))) continue;
  // the sentence is the tokens and spaces only, ending with one punctuation mark
  const rebuilt = toks.map((t, i) => (i > 0 && !toks[i - 1].t.endsWith("'") ? " " : "") + t.t).join("");
  // the final mark keeps its French space (« Attention ! »)
  const tail = sen.fr.slice(toks[toks.length - 1].e);
  if (rebuilt !== sen.fr.slice(0, toks[toks.length - 1].e) || !/^\s?[.!?]?$/.test(tail)) continue;
  const words = toks.map((t, i) => (i === 0 && LOWER_FIRST.has(t.low) ? t.low : t.t));
  // compound tense (n'ai pas vu), object pronoun before the verb (ne le vois pas), rien / jamais / plus …, or simple
  const compound = lows.some((w, i) => AUX[w] && ppIndex.has(lows[i + 1] ?? "") || (AUX[w] && NEG.has(lows[i + 1] ?? "") && ppIndex.has(lows[i + 2] ?? "")));
  const pronoun = lows.some((w, i) => (w === "ne" || w === "n'") && CLITICS.has(lows[i + 1] ?? "") && lows[i + 1] !== "ne");
  const g = compound ? "r1" : pronoun ? "r2" : lows.some((w) => w !== "pas" && NEG.has(w)) ? "r3" : "r0";
  const d: OrderDrill = { k: "o", s: sen.fr, z: sen.zh, t: words, p: tail, h: "排出正确的语序", y: "ne（n'）在变位动词前，pas / jamais / plus / rien 在变位动词后；复合时态夹住助动词。", w: sen.w, g };
  add("negation", d, sen.w);
}

/* ---------- city and country prepositions (templates) ---------- */

const PLACES: [string, string, "city" | "f" | "m" | "mv" | "pl"][] = [
  ["Paris", "巴黎", "city"], ["Lyon", "里昂", "city"], ["Marseille", "马赛", "city"], ["Londres", "伦敦", "city"], ["Tokyo", "东京", "city"], ["Pékin", "北京", "city"], ["Shanghai", "上海", "city"], ["Montréal", "蒙特利尔", "city"], ["Rome", "罗马", "city"], ["Berlin", "柏林", "city"], ["Amsterdam", "阿姆斯特丹", "city"], ["Athènes", "雅典", "city"],
  ["France", "法国", "f"], ["Chine", "中国", "f"], ["Italie", "意大利", "f"], ["Espagne", "西班牙", "f"], ["Allemagne", "德国", "f"], ["Belgique", "比利时", "f"], ["Suisse", "瑞士", "f"], ["Angleterre", "英格兰", "f"], ["Russie", "俄罗斯", "f"], ["Inde", "印度", "f"], ["Australie", "澳大利亚", "f"], ["Grèce", "希腊", "f"], ["Égypte", "埃及", "f"], ["Algérie", "阿尔及利亚", "f"], ["Corée", "韩国", "f"], ["Tunisie", "突尼斯", "f"],
  ["Japon", "日本", "m"], ["Canada", "加拿大", "m"], ["Brésil", "巴西", "m"], ["Portugal", "葡萄牙", "m"], ["Maroc", "摩洛哥", "m"], ["Mexique", "墨西哥", "m"], ["Sénégal", "塞内加尔", "m"], ["Danemark", "丹麦", "m"], ["Chili", "智利", "m"], ["Vietnam", "越南", "m"], ["Cambodge", "柬埔寨", "m"],
  ["Iran", "伊朗", "mv"], ["Irak", "伊拉克", "mv"],
  ["États-Unis", "美国", "pl"], ["Pays-Bas", "荷兰", "pl"], ["Philippines", "菲律宾", "pl"],
];
const vowel = (s: string) => startsWithFrenchVowel(s);
const PLACE_WHY: Record<string, string> = {
  à: "à 用在城市前",
  en: "en 用在阴性国家、元音开头的阳性国家前",
  au: "au 用在辅音开头的阳性国家前",
  aux: "aux 用在复数国名前",
  de: "de 用在城市、辅音开头的阴性国家前",
  "d'": "d' 用在元音开头的城市或国家前",
  du: "du 用在辅音开头的阳性国家前",
  des: "des 用在复数国名前",
};
const IN: [string, string][] = [
  ["J'habite ___ {X}.", "我住在{Z}。"],
  ["Elle part ___ {X} demain.", "她明天去{Z}。"],
  ["Nous passons nos vacances ___ {X}.", "我们在{Z}度假。"],
  ["Il travaille ___ {X} depuis deux ans.", "他在{Z}工作两年了。"],
];
const FROM: [string, string][] = [
  ["Je viens ___ {X}.", "我来自{Z}。"],
  ["Elle rentre ___ {X} ce soir.", "她今晚从{Z}回来。"],
  ["Ils arrivent ___ {X} lundi.", "他们周一从{Z}到。"],
];
PLACES.forEach(([x, z, kind], n) => {
  const inAns = kind === "city" ? "à" : kind === "f" || kind === "mv" ? "en" : kind === "m" ? "au" : "aux";
  const fromAns = kind === "pl" ? "des" : kind === "m" ? "du" : vowel(x) ? "d'" : "de";
  const inWhy = { city: "城市前用 à", f: `${x} 是阴性国家 → en`, mv: `${x} 是元音开头的阳性国家 → en`, m: `${x} 是阳性国家 → au`, pl: `${x} 是复数 → aux` }[kind];
  const fromWhy = { city: "城市前用 de（元音前 d'）", f: `${x} 是阴性国家 → de（元音前 d'）`, mv: `${x} 是元音开头的阳性国家 → d'`, m: `${x} 是阳性国家 → du`, pl: `${x} 是复数 → des` }[kind];
  for (const [tpl, ztpl, ans, opts, why, g] of [
    [...IN[n % IN.length], inAns, ["à", "en", "au", "aux"], inWhy, "r0"],
    [...FROM[n % FROM.length], fromAns, ["de", "d'", "du", "des"], fromWhy, "r1"],
  ] as [string, string, string, string[], string, string][]) {
    const at = tpl.indexOf("___");
    const glue = ans.endsWith("'") ? "" : " ";
    const s = tpl.slice(0, at) + ans + glue + tpl.slice(at + 4).replace("{X}", x);
    const e = Object.fromEntries(opts.filter((o) => o !== ans).map((o) => [o, PLACE_WHY[o]]));
    add("place-prep", { k: "c", s, z: ztpl.replace("{Z}", z), b: [at, at + ans.length], o: opts, e, h: `${x}`, y: why, g });
  }
});

/* ---------- subjonctif and conditionnel (templates) ---------- */

const SUBJECTS_T: [string, string, number][] = [["tu", "你", 1], ["vous", "您", 4], ["il", "他", 2], ["nous", "我们", 3], ["elles", "她们", 5]];
const que = (s: string) => (startsWithFrenchVowel(s) ? "qu'" : "que ");
const ACTIONS: [string, string, string][] = [
  ["etre", "à l'heure", "准时"],
  ["avoir", "de la patience", "有耐心"],
  ["aller", "chez le médecin", "去看医生"],
  ["faire", "attention", "注意"],
  ["pouvoir", "venir demain", "明天能来"],
  ["savoir", "la vérité", "知道真相"],
  ["venir", "avec nous", "和我们一起来"],
  ["prendre", "le train de huit heures", "坐八点的火车"],
  ["finir", "ce travail ce soir", "今晚完成这项工作"],
  ["parler", "plus lentement", "说得慢一点"],
];
const TRIGGERS: [string, (s: string, v: string) => string][] = [
  ["Il faut ", (s, v) => `${s}必须${v}。`],
  ["Je voudrais ", (s, v) => `我希望${s}${v}。`],
  ["Il est important ", (s, v) => `${s}${v}很重要。`],
];
ACTIONS.forEach(([v, rest, vz], n) => {
  const verb = verbs[v];
  if (!verb) return;
  for (let k = 0; k < 2; k++) {
    const [subj, sz, p] = SUBJECTS_T[(n + k * 2) % SUBJECTS_T.length];
    const [trig, zh] = TRIGGERS[(n + k) % TRIGGERS.length];
    const ans = verb.f.subj[p];
    const head = `${trig}${que(subj)}${subj} `;
    const s = `${head}${ans} ${rest}.`;
    const options = uniq([ans, verb.f.pres[p], verb.f.fut[p], verb.f.imp[p]]).slice(0, 4);
    if (options.length < 3) continue;
    const label = new Map([[verb.f.pres[p], "直陈式现在时"], [verb.f.fut[p], "简单将来时"], [verb.f.imp[p], "未完成过去时"]]);
    const e = Object.fromEntries(options.slice(1).map((o) => [o, `这是${label.get(o)}；${trig.trim()} que 后面要用虚拟式`]));
    add("subjonctif", { k: "c", s, z: zh(sz, vz), b: [head.length, head.length + ans.length], o: options, e, h: verb.i, y: `${trig.trim()} que 后面用虚拟式：${ans}`, g: "r2" }, `t:${v}`);
  }
});

const WISHES: [string, string, string][] = [
  ["voyager", "plus souvent", "更常旅行"],
  ["apprendre", "le piano", "学钢琴"],
  ["aller", "au cinéma", "去看电影"],
  ["faire", "du sport", "做运动"],
  ["lire", "davantage", "多读书"],
  ["sortir", "avec des amis", "和朋友出去"],
];
const SUBJ_ALL: [string, string, number][] = [["je", "我", 0], ["tu", "你", 1], ["il", "他", 2], ["nous", "我们", 3], ["vous", "你们", 4], ["ils", "他们", 5]];
WISHES.forEach(([v, rest, vz], n) => {
  const verb = verbs[v];
  if (!verb) return;
  for (let k = 0; k < 3; k++) {
    const [subj, sz, p] = SUBJ_ALL[(n + k * 2) % SUBJ_ALL.length];
    const had = verbs.avoir.f.imp[p];
    const si = subj === "il" || subj === "ils" ? "S'" : "Si ";
    const s1 = subj === "je" ? "j'" : `${subj} `;
    const head = `${si}${s1}${had} plus de temps, ${subj === "je" ? "je" : subj} `;
    const ans = verb.f.cond[p];
    const s = `${head}${ans} ${rest}.`;
    const options = uniq([ans, verb.f.fut[p], verb.f.imp[p], verb.f.pres[p]]).slice(0, 4);
    if (options.length < 3) continue;
    const label = new Map([[verb.f.pres[p], "直陈式现在时"], [verb.f.fut[p], "简单将来时"], [verb.f.imp[p], "未完成过去时"]]);
    const e = Object.fromEntries(options.slice(1).map((o) => [o, `这是${label.get(o)}；si + 未完成过去时，主句要用条件式`]));
    add("conditionnel", { k: "c", s, z: `如果${sz}有更多时间，${sz}会${vz}。`, b: [head.length, head.length + ans.length], o: options, e, h: verb.i, y: `si + 未完成过去时（${had}），主句用条件式：${ans}`, g: "r1" }, `t:${v}`);
  }
});

/* ---------- hand-written drills (data/grammar/drills.json) ---------- */

/**
 * Points whose answer cannot be told from a sentence by rule (relative pronouns, reported speech, connectors …)
 * have drills written for this site, in the formats of scripts/grammar/written.ts. Written drills come before the
 * automatic ones, and the automatic ones of a point are capped so that they do not crowd them out.
 */
const written: Record<string, unknown[]> = read("data/grammar/drills.json").drills;
/** What makes two written drills the same: their kind and sentence without the answer brackets. */
const writtenKey = (raw: unknown) => {
  const r = raw as { k?: string; s?: unknown; q?: unknown } | null;
  const text = typeof r?.s === "string" ? r.s : typeof r?.q === "string" ? r.q : "";
  return `${r?.k ?? "c"}|${text.replace(/[[\]{}]/g, "")}`;
};
let addedWritten = 0;
for (const file of jsonFiles("data/grammar/new-drills")) {
  const more: unknown = read(file).drills;
  if (!more || typeof more !== "object" || Array.isArray(more)) fail(file, "drills must be an object keyed by point id");
  for (const [point, list] of Object.entries(more as Record<string, unknown[]>)) {
    if (!pointById.has(point)) fail(file, `no grammar point "${point}"`);
    if (!Array.isArray(list)) fail(`${file} ${point}`, "drills must be a list");
    const had = written[point] ?? [];
    const keys = new Set(had.map(writtenKey));
    const fresh = list.filter((d) => {
      const k = writtenKey(d);
      if (keys.has(k)) return false;
      keys.add(k);
      return true;
    });
    addedWritten += fresh.length;
    written[point] = [...had, ...fresh];
  }
}
const problems: Problem[] = [];
const writtenBy = new Map<string, Drill[]>();
for (const [point, list] of Object.entries(written)) {
  const p = points.find((x) => x.id === point);
  if (!p) throw new Error(`drills: no grammar point "${point}"`);
  // a tiered point's drills.json still carries the old index tags: they are checked against the old rules and traps,
  // and every one of them is re-tagged by a drill patch (checked once the drills are picked); a new drill may name a
  // rule or pitfall id outright
  const counts = p.format === "tiered" ? { ...baselineCounts.get(point)!, ids: new Set(tagsOf(p)) } : { rules: p.rules.length, traps: p.traps.length };
  writtenBy.set(point, parseWritten(point, list, counts, problems));
}
// a distractor that only differs in person is a weakness, not a broken drill: warn
const leaks = problems.filter((x) => x.msg.includes("another person"));
const broken = problems.filter((x) => !leaks.includes(x));
if (broken.length) throw new Error(`written drills:\n${broken.map((x) => `  ${x.point} ${x.at}: ${x.msg}`).join("\n")}`);
if (leaks.length) console.warn(`${leaks.length} distractor(s) differ from the answer only in person (see scripts/grammar/check-gen.ts)`);

/* ---------- derived structure of the text-only rules ---------- */

/*
 * Two sources, one contract each. A hand-written structure (lead + sections in an enrichment) is the source of its
 * text: text === projectRuleText(lead, sections), checked above and again below. Every other rule keeps its text as
 * the source, untouched; its lead + sections are cut out of it (scripts/grammar/structure-rules.ts) only when that
 * gives steps or blocks, and every leaf must be a slice of the text with typography only between two leaves (proof A,
 * scripts/grammar/reversibility.ts). A rule that derives nothing keeps the plain-text layout.
 */
const handWritten = new Set<GrammarRule>(points.flatMap((p) => p.rules.filter((r) => r.sections)));
type ReportRule = { id: string; chars: number; derived: boolean; sections?: number; numbered?: number; blocks?: Record<string, number>; why?: string };
const reportRules: ReportRule[] = [];
for (const p of points)
  p.rules.forEach((r, i) => {
    const id = `${p.id}#r${i}`;
    const chars = [...r.text].length;
    if (handWritten.has(r)) {
      reportRules.push({ id, chars, derived: false, why: "hand-written sections" });
      return;
    }
    if (STRUCTURE_SKIP.has(id)) {
      reportRules.push({ id, chars, derived: false, why: "STRUCTURE_SKIP" });
      return;
    }
    const s = structureRuleTextWithSpans(r.text);
    if (!s) {
      reportRules.push({ id, chars, derived: false, why: "no structure (one paragraph, or two step groups without titles)" });
      return;
    }
    const why = checkSections(s.lead, s.sections) ?? verifySourceSpanReversibility(r.text, s.lead, s.sections, s.spans);
    if (why) fail(`${id} derived structure`, why);
    checkMarks(`${id} derived structure`, sectionTexts(s.lead, s.sections));
    if (s.lead !== undefined) r.lead = s.lead;
    r.sections = s.sections;
    const blocks: Record<string, number> = {};
    for (const sec of s.sections) for (const b of sec.blocks) blocks[b.kind] = (blocks[b.kind] ?? 0) + 1;
    reportRules.push({ id, chars, derived: true, sections: s.sections.length, numbered: s.sections.filter((x) => x.numbered !== false).length, blocks });
  });
for (const p of points)
  p.rules.forEach((r, i) => {
    const why = ruleContract(r, handWritten.has(r), projectRuleText, sameJson);
    if (why) fail(`${p.id} rule ${i}`, why);
  });
{
  // the diagnosis of every rule (never committed: output/ is ignored); long rules left as one paragraph are listed
  const derived = reportRules.filter((x) => x.derived);
  const blockTotals: Record<string, number> = {};
  for (const x of derived) for (const [k, n] of Object.entries(x.blocks ?? {})) blockTotals[k] = (blockTotals[k] ?? 0) + n;
  const longPlain = reportRules.filter((x) => x.chars > 150 && x.why !== "hand-written sections" && (!x.derived || ((x.sections ?? 0) === 1 && (x.numbered ?? 0) === 0 && Object.keys(x.blocks ?? {}).join() === "rule")));
  const report = {
    rules: reportRules.length,
    handWritten: reportRules.filter((x) => x.why === "hand-written sections").length,
    derived: derived.length,
    plainText: reportRules.filter((x) => !x.derived && x.why !== "hand-written sections").length,
    blockTotals,
    longPlain: longPlain.map(({ id, chars, why }) => ({ id, chars, ...(why ? { why } : {}) })),
    perRule: reportRules,
  };
  if (!checkOnly) {
    mkdirSync(resolve(ROOT, "output"), { recursive: true });
    writeFileSync(resolve(ROOT, "output/grammar-structure-report.json"), JSON.stringify(report, null, 1));
    console.log(`structure     ${report.derived} derived · ${report.handWritten} hand-written · ${report.plainText} plain text (${longPlain.length} over 150 chars) → output/grammar-structure-report.json`);
  }
}

/* ---------- output ---------- */

const out: GrammarData = {
  v: 1,
  points: points.map((p) => {
    const auto = collected.get(p.id)!.drills;
    const own = writtenBy.get(p.id) ?? [];
    const cap = own.length >= 25 ? MAX_AUTO_WITH_OWN : MAX_AUTO;
    const picked = ledger.select(p.id, auto, own, cap);
    const drills = [...own, ...picked.map((d) => examples.restore(d))].map((d) => ledger.forPatch(p.id, d));
    if (p.format !== "tiered") {
      if (drillPatchesOf.has(p.id)) fail(p.id, "drillPatches are for a tiered point");
      return { ...p, drills };
    }
    // after the cap, so that no unreviewed sentence comes in and the kept drills keep their ids
    const patched = applyDrillPatches(p.id, drills, drillPatchesOf.get(p.id) ?? []);
    const why = [...patched.errors, ...checkTieredDrills(p, patched.drills)];
    if (why.length) fail(`${p.id} (tiered drills)`, `\n  ${why.join("\n  ")}`);
    return { ...p, drills: patched.drills };
  }),
  ...(matrices.length ? { matrices } : {}),
};
ledger.publish(out, read(changesPath));
if (checkOnly && ledger.additions.length) fail(ledgerPath, "未登记新题，运行 npm run lexicon:grammar 并提交");
const coverage = readCoverageDir(resolve(ROOT, "data/grammar/coverage"));
const coverageProblems = checkCoverage(out, coverage);
if (coverageProblems.length) fail("coverage (GEN-SPEC §10)", "\n  " + coverageProblems.join("\n  "));
const issues = checkDistractors(out, buildConjIndex(conjugations));
const errors = issues.filter(i => i.level === "error");
if (errors.length) fail("distractors (GEN-SPEC 选择题)", "\n  " + errors.map(describeIssue).join("\n  "));
console.log("distractor hints", issues.length);
const meta = JSON.stringify({
  v: out.v,
  points: out.points.map(({ id, title, level, fr, category }) => ({ id, title, level, fr, ...(category ? { category } : {}) })),
});
const artifacts = [
  { path: resolve(ROOT, "public/atlas/grammar.json"), content: JSON.stringify(out) },
  { path: resolve(ROOT, "public/atlas/grammar-meta.json"), content: meta },
];
if (checkOnly) {
  const stale = artifactDiff(artifacts, readFileSync);
  if (stale.length) fail("产物未重建：运行 npm run lexicon:grammar 并提交", stale.join(", "));
  console.log("构建产物与源数据一致");
} else {
  mkdirSync(resolve(ROOT, "public/atlas"), { recursive: true });
  if (ledger.additions.length) appendFileSync(resolve(ROOT, ledgerPath), ledger.additions.map((row) => JSON.stringify(row) + "\n").join(""));
  for (const { path, content } of artifacts) writeFileSync(path, content);
}
for (const p of out.points) console.log(`${p.id.padEnd(22)} ${String(writtenBy.get(p.id)?.length ?? 0).padStart(4)} written, ${String(collected.get(p.id)!.drills.length).padStart(5)} found, ${p.drills.length} kept`);

const kinds = new Map<string, number>();
for (const p of out.points) for (const d of p.drills) kinds.set(d.k, (kinds.get(d.k) ?? 0) + 1);
const KIND_ZH: Record<string, string> = { c: "选择", t: "填空", f: "改错", x: "改写", o: "语序" };
const totalDrills = out.points.reduce((n, p) => n + p.drills.length, 0);
console.log("\n—— grammar build summary ——");
for (const line of coverageStats(out, coverage)) console.log(line);
console.log(`points        ${out.points.length}（categorised ${out.points.filter((p) => p.category).length}, enrichments ${enrichCount}）`);
console.log(`drills        ${totalDrills}（written ${[...writtenBy.values()].reduce((n, l) => n + l.length, 0)}, from new-drills ${addedWritten}）`);
console.log(`by kind       ${[...kinds].map(([k, n]) => `${KIND_ZH[k] ?? k} ${n}`).join(" · ")}`);
console.log(`tables        ${out.points.reduce((n, p) => n + (p.tables?.length ?? 0), 0)} · pitfalls ${out.points.reduce((n, p) => n + (p.pitfalls?.length ?? 0), 0)} · matrices ${matrices.length}`);
console.log(`meta          ${(Buffer.byteLength(meta) / 1024).toFixed(1)} KB`);
