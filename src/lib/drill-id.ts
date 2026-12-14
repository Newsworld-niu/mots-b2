import type { Drill } from "./grammar";

export const DRILL_ID = /^[a-z0-9-]{2,40}:[a-z0-9]{1,12}$/;

// Resolve quotes and lexical hyphens across blank boundaries (e.g. donne-[leur]).
// Each substitution preserves UTF-16 length. Only normalize Unicode and spacing *after* slicing.
function markPunctuation(s: string) {
  return s.replace(/[’‘`ʼ]/gu, "'")
    // Take the last possible closing quote before another opening quote. In ‘L’ arbre’
    // the first right quote belongs to the elision, even with a space after it.
    .replace(/(?<![\p{L}\p{M}\p{N}])'((?:[^']|(?<=[\p{L}\p{M}\p{N}])')+)'(?![\p{L}\p{M}\p{N}])/gu, " $1 ")
    .replace(/[‐‑]/gu, "-")
    .replace(/(?<![\p{L}\p{M}\p{N}])-|-(?![\p{L}\p{M}\p{N}])/gu, " ");
}

function segment(s: string) {
  return s.normalize("NFC")
    .replace(/[^\p{L}\p{M}\p{N}'-]+/gu, " ")
    .replace(/\s*'\s*/gu, "'")
    .trim();
}

/** Keep word boundaries, case, accents, elision and lexical hyphens. Punctuation separates words. */
export const identityText = (s: string) => segment(markPunctuation(s));

/** Slice at the original UTF-16 offsets first. Tuple arity distinguishes order, rewrite and cloze. */
export function drillIdentity(d: Drill): string[] {
  if ("b" in d) {
    const [start, end] = d.b;
    const s = markPunctuation(d.s);
    const before = s.slice(0, start), blank = s.slice(start, end), after = s.slice(end);
    // A blank may cover just part of a word. WORD JOINER never occurs in a normalized segment.
    const join = (a: string, b: string) => /[\p{L}\p{M}\p{N}]$/u.test(a) && /^[\p{L}\p{M}\p{N}]/u.test(b) ? "\u2060" : "";
    return [segment(before) + join(before, blank), segment(blank), join(blank, after) + segment(after)];
  }
  return d.k === "x" ? [identityText(d.q), identityText(d.s)] : [identityText(d.s)];
}

/** The byte-for-byte pre-ledger algorithm, also used when minting a first publication. */
export function legacyDrillId(point: string, d: Drill) {
  const key = "b" in d ? `${d.s}|${d.b[0]}|${d.b[1]}` : d.k === "x" ? `${d.q}|${d.s}` : d.s;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return `${point}:${(h >>> 0).toString(36)}`;
}

/** FNV-1a over UTF-16 code units, low 60 bits fit in twelve base36 digits. */
function contentHash(d: Drill) {
  const key = JSON.stringify(drillIdentity(d));
  let h = 14695981039346656037n;
  for (let i = 0; i < key.length; i++) h = BigInt.asUintN(60, (h ^ BigInt(key.charCodeAt(i))) * 1099511628211n);
  return h.toString(36).padStart(12, "0");
}

// Catalogue drills are immutable. PointView reuses each drill across many filters.
const cache = new WeakMap<Drill, { point: string; legacy: string; content: string }>();
export function drillKeys(point: string, d: Drill) {
  const hit = cache.get(d);
  if (hit?.point === point) return hit;
  const keys = { point, legacy: legacyDrillId(point, d), content: point + ":" + contentHash(d) };
  cache.set(d, keys);
  return keys;
}

/** Built-ins carry their published id. Learner drills and old cached atlases use the content id. */
export const drillId = (point: string, d: Drill) => d.id ?? drillKeys(point, d).content;
