/**
 * Tiered grammar points (format "tiered", data/grammar/GEN-SPEC.md §1–§2): rules with stable ids in three layers,
 * pitfalls / tables / pairs hung under a rule, drills tagged by id. Pure checks and transforms used by
 * scripts/build-grammar.ts, kept apart so that they can be tested on small hand-made points.
 */
import {
  GRAMMAR_INDEX_TAG_RE,
  GRAMMAR_PAGE_ANCHORS,
  GRAMMAR_SEMANTIC_TAG_RE,
  GRAMMAR_TIERS,
  tagsOf,
  validateGrammarMarks,
  type Drill,
  type GrammarPoint,
  type GrammarTier,
} from "../../src/lib/grammar.ts";

/** Ids a rule or pitfall may never take: section names of the page, the essay / discourse tags, the layers. */
export const RESERVED_TAG_IDS: ReadonlySet<string> = new Set([
  ...GRAMMAR_PAGE_ANCHORS,
  "essay",
  "discourse",
  "tables",
  "exceptions",
  "pairs",
  "traps",
  "title",
  "core",
  "advanced",
  "detail",
]);

const TIER_SET = new Set<string>(GRAMMAR_TIERS);
export const isTier = (v: unknown): v is GrammarTier => typeof v === "string" && TIER_SET.has(v);

/** Why an id cannot name a rule or pitfall of a tiered point (null when it can). */
export function badTagId(id: unknown): string | null {
  if (typeof id !== "string" || !id) return "an id is required";
  if (id.length < 2 || id.length > 40) return `id « ${id} » must have 2 to 40 characters`;
  if (!GRAMMAR_SEMANTIC_TAG_RE.test(id)) return `id « ${id} » must be lower-case words joined by hyphens`;
  if (GRAMMAR_INDEX_TAG_RE.test(id) || /^[rt]\d+$/.test(id)) return `id « ${id} » looks like an index tag (r0, t1): give it a name`;
  if (RESERVED_TAG_IDS.has(id)) return `id « ${id} » is a reserved section name`;
  return null;
}

type TieredPoint = Omit<GrammarPoint, "drills">;

/**
 * Clear baseline attachments (tables / pitfalls / exceptions / pairs) before a tiered rewrite applies its own,
 * so points from data/grammar/new-points.json do not leak old tables/pitfalls/exceptions/pairs into the tiered output.
 * Uses `delete` (never `= undefined` or `= []`) and keeps an existing `pairs` slot when `incoming.pairs` will overwrite it,
 * preserving exact JSON key order for already-tiered points.
 */
export function resetLegacyFieldsForTiered(
  p: Partial<Pick<GrammarPoint, "tables" | "pitfalls" | "exceptions" | "pairs">>,
  incoming?: { pairs?: unknown },
): void {
  delete p.tables;
  delete p.pitfalls;
  delete p.exceptions;
  if (incoming?.pairs === undefined) delete p.pairs;
}

/** The index-based patches of the old format: a point rewritten as tiered (in any file) may not take them. */
export const LEGACY_PATCH_KEYS = ["rulesPatch", "appendRules", "trapsPatch", "appendTraps"] as const;

/**
 * Points that are made tiered in one enrichment file and patched the old way (rulesPatch, appendRules, trapsPatch,
 * appendTraps) in the same or another file, or split across multiple enrichment files: a tiered point must live in
 * a single enrichment file. The answer does not depend on the order of the files.
 */
export function mixedFormatErrors(files: readonly { file: string; points: Readonly<Record<string, unknown>> }[]): string[] {
  const tieredIn = new Map<string, string[]>();
  const legacyIn = new Map<string, string[]>();
  const seenIn = new Map<string, string[]>();
  for (const { file, points } of files) {
    for (const [id, raw] of Object.entries(points)) {
      if (!raw || typeof raw !== "object") continue;
      const e = raw as Record<string, unknown>;
      seenIn.set(id, [...(seenIn.get(id) ?? []), file]);
      if (e.format === "tiered") tieredIn.set(id, [...(tieredIn.get(id) ?? []), file]);
      const keys = LEGACY_PATCH_KEYS.filter((k) => e[k] !== undefined);
      if (keys.length) legacyIn.set(id, [...(legacyIn.get(id) ?? []), `${file} (${keys.join(", ")})`]);
    }
  }
  const out: string[] = [];
  for (const [id, tFiles] of tieredIn) {
    const lFiles = legacyIn.get(id);
    if (lFiles) {
      out.push(`${id}: tiered in ${tFiles.join(", ")} but patched the old way in ${lFiles.join(", ")} (a tiered point is rewritten whole)`);
    } else {
      const allFiles = seenIn.get(id) ?? [];
      if (allFiles.length > 1) {
        out.push(`${id}: tiered in ${tFiles.join(", ")} must live in a single enrichment file, found in ${allFiles.join(", ")}`);
      }
    }
  }
  return out;
}

/**
 * Every problem of a tiered point's explanation (an empty list when it is sound). `baseline` is the number of rules
 * and traps the point had before it was rewritten: every old index tag must keep an alias.
 */
export function checkTieredPoint(p: TieredPoint, baseline: { rules: number; traps: number }): string[] {
  const out: string[] = [];
  if (p.format !== "tiered") return [`${p.id}: not a tiered point`];
  if (!p.rules.length) out.push("a tiered point needs at least one rule");
  const ruleIds = new Set<string>();
  p.rules.forEach((r, i) => {
    const at = `rule ${i} (${r.id ?? "?"})`;
    const bad = badTagId(r.id);
    if (bad) out.push(`${at}: ${bad}`);
    else if (ruleIds.has(r.id!)) out.push(`${at}: duplicate id`);
    else ruleIds.add(r.id!);
    if (!isTier(r.tier)) out.push(`${at}: tier must be core, advanced or detail`);
    if (r.group !== undefined && (typeof r.group !== "string" || !r.group.trim())) out.push(`${at}: group must be a non-empty string`);
    const ex = (r.ex ?? []).filter((e) => Array.isArray(e) && e[0]?.trim() && e[1]?.trim());
    if (ex.length < 2) out.push(`${at}: a rule needs at least 2 examples of its own (has ${ex.length})`);
  });
  if (p.traps.length) out.push("traps must be empty: write pitfalls hung under a rule instead");
  if (p.exceptions?.length) out.push("exceptions must be empty: each exception is a rule (or a pitfall) of its layer");
  const pitfallIds = new Set<string>();
  for (const x of p.pitfalls ?? []) {
    const at = `pitfall « ${x.wrong} »`;
    if (x.id !== undefined) {
      const bad = badTagId(x.id);
      if (bad) out.push(`${at}: ${bad}`);
      else if (ruleIds.has(x.id) || pitfallIds.has(x.id)) out.push(`${at}: id « ${x.id} » is already taken`);
      else pitfallIds.add(x.id);
    }
    if (x.label !== undefined && (typeof x.label !== "string" || !x.label.trim())) out.push(`${at}: label must be a non-empty string`);
  }
  const hung = (what: string, tag: string | undefined, tier: unknown, quickref = false) => {
    if (tier !== undefined && !isTier(tier)) out.push(`${what}: bad tier ${String(tier)}`);
    if (tag !== undefined) {
      if (!ruleIds.has(tag)) out.push(`${what}: tag « ${tag} » is not a rule id of the point`);
    } else if (!quickref && tier === undefined) out.push(`${what}: hang it under a rule (tag) or give it a tier`);
  };
  for (const t of p.tables ?? []) {
    if (t.role !== undefined && t.role !== "quickref") out.push(`table « ${t.title} »: bad role ${String(t.role)}`);
    hung(`table « ${t.title} »`, t.tag, t.tier, t.role === "quickref");
  }
  if ((p.tables ?? []).filter((t) => t.role === "quickref").length > 1) out.push("one quickref table at most");
  for (const x of p.pitfalls ?? []) hung(`pitfall « ${x.wrong} »`, x.tag, x.tier);
  for (const x of p.pairs ?? []) hung(`pair « ${x.a} »`, x.tag, x.tier);
  // old index tags → ids: every rule and trap the point had keeps a target
  const aliases = p.tagAliases ?? {};
  if (!p.tagAliases || typeof p.tagAliases !== "object") out.push("tagAliases is required (old r0… / t0… tags → ids)");
  for (const [k, v] of Object.entries(aliases)) {
    if (!/^[rt]\d{1,2}$/.test(k)) out.push(`tagAliases: key « ${k} » is not an old index tag`);
    if (typeof v !== "string" || !(ruleIds.has(v) || pitfallIds.has(v))) out.push(`tagAliases ${k}: « ${String(v)} » is not a rule or pitfall id`);
  }
  for (let i = 0; i < baseline.rules; i++) if (!Object.hasOwn(aliases, `r${i}`)) out.push(`tagAliases: r${i} is missing`);
  for (let i = 0; i < baseline.traps; i++) if (!Object.hasOwn(aliases, `t${i}`)) out.push(`tagAliases: t${i} is missing`);
  return out;
}

/** A drill patch: finds exactly one drill (by id, or by sentence and blank) and sets its tag, layer, Chinese, explanation, hint or distractor notes. */
export interface DrillPatch {
  /** Published id from the ledger (point:hash). */
  id?: string;
  /** The sentence (s), or the sentence given of a rewrite drill (q). */
  match?: string;
  /** The blank, when one sentence has several. */
  b?: [number, number];
  g?: string;
  tier?: GrammarTier;
  z?: string;
  /** Replace the post-answer explanation (all drill kinds). */
  y?: string;
  /** Replace the question hint / prompt (all drill kinds). */
  h?: string;
  /** Partially override per-distractor explanations (choice drills k="c" only; keys must exist on drill.e). */
  e?: Record<string, string>;
  /** Leave the drill out (a sentence beyond the point's level, a cut-off sentence …). */
  drop?: true;
}
const PATCH_KEYS = new Set(["id", "match", "b", "g", "tier", "z", "y", "h", "e", "drop"]);
const isPlainRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const patchHits = (pointId: string, d: Drill, x: DrillPatch) => {
  if (x.id !== undefined) return d.id === x.id && d.id.startsWith(pointId + ":");
  if (x.match === undefined) return false;
  if (!(d.s === x.match || (d.k === "x" && d.q === x.match))) return false;
  if (x.b === undefined) return true;
  return "b" in d && d.b[0] === x.b[0] && d.b[1] === x.b[1];
};

/** The drills with the patches applied; every patch must hit exactly one drill. */
export function applyDrillPatches(pointId: string, drills: readonly Drill[], patches: readonly DrillPatch[]): { drills: Drill[]; errors: string[] } {
  const errors: string[] = [];
  const out: (Drill | null)[] = drills.map((d) => ({ ...d }));
  const touched = new Set<number>();
  patches.forEach((x, n) => {
    const at = `drillPatches[${n}] ${x?.id ?? x?.match ?? "?"}${x?.b ? ` [${x.b.join(",")}]` : ""}`;
    if (!x || typeof x !== "object") return errors.push(`${at}: not an object`);
    for (const k of Object.keys(x)) {
      if (!PATCH_KEYS.has(k)) {
        errors.push(
          k === "x"
            ? `${at}: unknown field x (choice distractors are compiled to e; use e to override explanations)`
            : `${at}: unknown field ${k}`,
        );
      }
    }
    if ((x.id === undefined) === (x.match === undefined)) return errors.push(`${at}: give either id or match`);
    if (x.b !== undefined && !(Array.isArray(x.b) && x.b.length === 2 && x.b.every(Number.isInteger))) return errors.push(`${at}: b must be [start, end]`);
    if (x.tier !== undefined && !isTier(x.tier)) errors.push(`${at}: bad tier ${String(x.tier)}`);
    if (x.z !== undefined && (typeof x.z !== "string" || !x.z.trim())) errors.push(`${at}: z must be a non-empty string`);
    if (x.g !== undefined && (typeof x.g !== "string" || !x.g)) errors.push(`${at}: g must be a non-empty string`);
    let yOk = false;
    if (x.y !== undefined) {
      if (typeof x.y !== "string" || !x.y.trim()) errors.push(`${at}: y must be a non-empty string`);
      else {
        const why = validateGrammarMarks(x.y);
        if (why !== null) errors.push(`${at}: y has malformed mark: ${why}`);
        else yOk = true;
      }
    }
    let hOk = false;
    if (x.h !== undefined) {
      if (typeof x.h !== "string" || !x.h.trim()) errors.push(`${at}: h must be a non-empty string`);
      else {
        const why = validateGrammarMarks(x.h);
        if (why !== null) errors.push(`${at}: h has malformed mark: ${why}`);
        else hOk = true;
      }
    }
    let eValidMap: Map<string, string> | null = null;
    let eEntries: [string, unknown][] = [];
    if (x.e !== undefined) {
      if (!isPlainRecord(x.e)) {
        errors.push(`${at}: e must be a plain object`);
      } else {
        eEntries = Object.entries(x.e);
        if (eEntries.length === 0) {
          errors.push(`${at}: e must not be empty`);
        } else {
          eValidMap = new Map();
          for (const [k, v] of eEntries) {
            if (typeof v !== "string" || !v.trim()) {
              errors.push(`${at}: e[${JSON.stringify(k)}] must be a non-empty string`);
            } else {
              const why = validateGrammarMarks(v);
              if (why !== null) errors.push(`${at}: e[${JSON.stringify(k)}] has malformed mark: ${why}`);
              else eValidMap.set(k, v);
            }
          }
        }
      }
    }
    if (x.drop !== undefined && x.drop !== true) errors.push(`${at}: drop must be true`);
    if (
      x.drop &&
      (x.g !== undefined || x.tier !== undefined || x.z !== undefined || x.y !== undefined || x.h !== undefined || x.e !== undefined)
    ) {
      errors.push(`${at}: a dropped drill takes no other change`);
    }
    const hits = drills.map((d, i) => (patchHits(pointId, d, x) ? i : -1)).filter((i) => i >= 0);
    if (hits.length !== 1) return errors.push(`${at}: matches ${hits.length} drills (exactly one expected)`);
    const i = hits[0];
    if (touched.has(i)) return errors.push(`${at}: drill already patched`);
    touched.add(i);
    if (x.drop) {
      out[i] = null;
      return;
    }
    const d = out[i]!;
    if (x.g !== undefined) d.g = x.g;
    if (x.tier !== undefined) d.tier = x.tier;
    if (x.z !== undefined) d.z = x.z;
    if (yOk) d.y = x.y!;
    if (hOk) d.h = x.h!;
    if (eValidMap !== null) {
      if (d.k !== "c") {
        errors.push(`${at}: e is only valid on choice drills (k="c")`);
      } else if (!d.e) {
        errors.push(`${at}: drill has no e map to override`);
      } else {
        const nextE: Record<string, string> = { ...d.e };
        for (const [k] of eEntries) {
          if (!Object.hasOwn(d.e, k)) errors.push(`${at}: e key « ${k} » does not exist on drill`);
          else if (eValidMap.has(k)) nextE[k] = eValidMap.get(k)!;
        }
        d.e = nextE;
      }
    }
  });
  return { drills: out.filter((d): d is Drill => d !== null), errors };
}

/** Every kept drill of a tiered point names a rule or pitfall id (never an old index tag). */
export function checkTieredDrills(p: TieredPoint, drills: readonly Drill[]): string[] {
  const out: string[] = [];
  const valid = new Set(tagsOf(p));
  drills.forEach((d, i) => {
    const at = `drill ${i + 1} « ${d.s.slice(0, 60)} »`;
    if (!d.g) out.push(`${at}: g is required`);
    else if (/^[rt]\d+$/.test(d.g)) out.push(`${at}: g « ${d.g} » is an old index tag; tag it with a rule or pitfall id (drillPatches)`);
    else if (!valid.has(d.g)) out.push(`${at}: g « ${d.g} » is not a rule or pitfall id of the point`);
    if (d.tier !== undefined && !isTier(d.tier)) out.push(`${at}: bad tier ${String(d.tier)}`);
  });
  return out;
}

export interface ConjVerb {
  i: string;
  p?: 1;
  f: Record<string, string[]>;
}
export const PERSON_HEADERS = ["je / j'", "tu", "il / elle / on", "nous", "vous", "ils / elles"];

/**
 * A présent table of verbs from public/atlas/conj.json, one verb per row (looked up by infinitive, never by key:
 * pouvoir is « pouvoir-v »). Throws when a verb is missing, ambiguous or has no six présent forms.
 */
export function conjPresentRows(verbs: Record<string, ConjVerb>, infinitives: readonly string[]): string[][] {
  if (!Array.isArray(infinitives) || !infinitives.length) throw new Error("fromConjVerbs must list infinitives");
  return infinitives.map((inf) => {
    const hits = Object.values(verbs).filter((v) => v.i === inf && !v.p);
    if (hits.length !== 1) throw new Error(`conj.json: ${hits.length} non-pronominal verbs « ${inf} » (exactly one expected)`);
    const pres = hits[0].f.pres;
    if (!Array.isArray(pres) || pres.length !== 6 || pres.some((f) => typeof f !== "string" || !f)) throw new Error(`conj.json: « ${inf} » has no six présent forms`);
    return [inf, ...pres];
  });
}

/** Chinese of examples that use 了 for a présent (a soft check: printed, never fatal). */
export function suspiciousLe(p: TieredPoint): string[] {
  const out: string[] = [];
  const seen = (fr: string, zh: string) => {
    // 「…了」 is fine for a duration up to now (depuis / ça fait … que) and for 太…了 / 好了 / 快…了
    if (!zh.includes("了") || /depuis|ça fait|il y a/i.test(fr) || /太.*了|好了|快.*了|就.*了|已经/.test(zh)) return;
    out.push(`${fr} → ${zh}`);
  };
  for (const r of p.rules) for (const e of r.ex) seen(e[0], e[1]);
  return out;
}
