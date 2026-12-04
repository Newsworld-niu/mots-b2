/* Proofs that a derived structure (scripts/grammar/structure-rules.ts) loses nothing of its rule text.
 *
 * Proof A — source-span reversibility (build time). Given the rule text, the structure and the range [start, end) of
 * every leaf in the order the page shows them:
 *   1. every leaf is exactly the slice of the text at its range;
 *   2. the ranges are in source order and never overlap;
 *   3. every gap between two leaves (and before the first, after the last) is typography only: spaces, circled step
 *      numbers, the punctuation the page lays out as structure (： 。 ； ， 、 （ ） …); never a Chinese character, a
 *      Latin letter, a digit, a pronunciation or a mark; « [ » « ] » only around a pronunciation leaf;
 *   4. the circled numbers of the gaps, in order, are the numbers the page shows on the numbered sections;
 *   5. leaves and gaps joined in source order give the text back, character for character.
 *
 * Proof B — rendered-DOM bijection (component tests): the visible text of the rendered structure, without the step
 * badges, has the same content characters in the same order as the text (contentChars).
 */
import type { GrammarRuleBlock, GrammarRuleSection } from "../../src/lib/grammar.ts";
import { stripGrammarMarks } from "../../src/lib/grammar-marks.ts";
import type { LeafSpan } from "./structure-rules.ts";

const CIRCLED = "①②③④⑤⑥⑦⑧";
/** What a gap may hold: spaces, circled numbers, the punctuation the page shows as structure. */
const GAP_CHARS = new Set([..."①②③④⑤⑥⑦⑧：:。；;，,、（）()=→—"]);
const isSpace = (ch: string) => /\s/u.test(ch);

export interface Leaf {
  value: string;
  what: string;
}

/**
 * The string leaves of a structure in the order the page shows them (RuleSections): lead, then per section its group
 * title (once, where a new group starts), title, subtitle and blocks.
 */
export function displayLeaves(lead: string | undefined, sections: readonly GrammarRuleSection[]): Leaf[] {
  const out: Leaf[] = [];
  const push = (value: string | undefined, what: string) => {
    if (value !== undefined) out.push({ value, what });
  };
  push(lead, "lead");
  sections.forEach((s, i) => {
    if (s.group !== undefined && (i === 0 || s.group !== sections[i - 1].group)) push(s.group, "group");
    push(s.title, "title");
    push(s.subtitle, "subtitle");
    for (const b of s.blocks) blockLeaves(b, push);
  });
  return out;
}

function blockLeaves(b: GrammarRuleBlock, push: (v: string | undefined, what: string) => void) {
  switch (b.kind) {
    case "rule":
      push(b.text, "rule");
      break;
    case "examples":
      push(b.label, "label");
      for (const x of b.items) {
        if (typeof x === "string") push(x, "fr");
        else {
          push(x.fr, "fr");
          push(x.ipa, "ipa");
          push(x.alt, "alt");
          push(x.zh, "zh");
          push(x.note, "note");
        }
      }
      break;
    case "correction":
      for (const w of Array.isArray(b.wrong) ? b.wrong : [b.wrong]) push(w, "wrong");
      push(b.right, "right");
      push(b.note, "note");
      break;
    case "contrast":
      push(b.label, "label");
      for (const x of b.items) {
        push(x.tag, "contrast-tag");
        push(x.fr, "contrast-fr");
        push(x.note, "contrast-note");
      }
      break;
    case "note":
      // a derived note always carries the text's own label (never the page's default one)
      push(b.label ?? "\u0000default-label", "note-label");
      push(b.text, "note-text");
      break;
  }
}

/** The numbers the page shows on the numbered sections, in order (as RuleSections counts them). */
export function shownNumbers(sections: readonly GrammarRuleSection[]): number[] {
  const out: number[] = [];
  let count = 0;
  sections.forEach((s, i) => {
    if (i === 0 || s.group !== sections[i - 1].group) count = 0;
    if (s.numbered !== false) out.push(++count);
  });
  return out;
}

/** Why a derived structure does not give its text back (proof A), or null. */
export function verifySourceSpanReversibility(raw: string, lead: string | undefined, sections: readonly GrammarRuleSection[], spans: readonly LeafSpan[]): string | null {
  const leaves = displayLeaves(lead, sections);
  if (leaves.length !== spans.length) return `${leaves.length} leaves shown, ${spans.length} ranges`;
  let at = 0;
  let rebuilt = "";
  const circled: number[] = [];
  const checkGap = (from: number, to: number, next?: LeafSpan, prev?: LeafSpan): string | null => {
    const gap = raw.slice(from, to);
    for (let i = 0; i < gap.length; i++) {
      const ch = gap[i];
      if (isSpace(ch) || GAP_CHARS.has(ch)) {
        const n = CIRCLED.indexOf(ch);
        if (n >= 0) circled.push(n + 1);
        continue;
      }
      // the brackets of a pronunciation: « [ » right before an ipa leaf, « ] » right after one
      if (ch === "[" && i === gap.length - 1 && next?.what === "ipa") continue;
      if (ch === "]" && i === 0 && prev?.what === "ipa") continue;
      // the slash between the two forms of a contrast pair (the page shows them one under the other)
      if (ch === "/" && prev?.what === "contrast-note" && next?.what === "contrast-fr") {
        continue;
      }
      return `gap ${JSON.stringify(gap)} at ${from} holds « ${ch} » (only typography may sit between two leaves)`;
    }
    rebuilt += gap;
    return null;
  };
  for (const [k, span] of spans.entries()) {
    const leaf = leaves[k];
    if (!(span.start >= at && span.end > span.start && span.end <= raw.length)) return `range ${k} [${span.start}, ${span.end}) overlaps or is out of order`;
    const why = checkGap(at, span.start, span, spans[k - 1]);
    if (why) return why;
    const slice = raw.slice(span.start, span.end);
    if (leaf.value !== slice) return `leaf ${k} (${leaf.what}) « ${leaf.value.slice(0, 40)} » is not the text at [${span.start}, ${span.end}): « ${slice.slice(0, 40)} »`;
    if (leaf.what !== span.what) return `leaf ${k} is a ${leaf.what}, its range a ${span.what}`;
    if (slice.trim() !== slice) return `leaf ${k} (${leaf.what}) starts or ends with a space`;
    rebuilt += slice;
    at = span.end;
  }
  const why = checkGap(at, raw.length, undefined, spans[spans.length - 1]);
  if (why) return why;
  const numbers = shownNumbers(sections);
  if (circled.join(",") !== numbers.join(",")) return `circled numbers ${circled.join(",")} in the text, ${numbers.join(",")} shown`;
  if (rebuilt !== raw) return "leaves and gaps do not join back to the text";
  return null;
}

/**
 * The content characters of a text in order: everything but spaces, the typography a gap may hold, the brackets of
 * a pronunciation, the slash of a contrast pair and the star of a wrong form (the page shows them as layout: badges,
 * ✗, « [ ] » around IPA, one form under the other). Every Chinese character, Latin letter, digit, IPA sign, French
 * punctuation (? ! … ' -) stays.
 */
export function contentChars(s: string): string {
  return [...stripGrammarMarks(s)].filter((ch) => !isSpace(ch) && !GAP_CHARS.has(ch) && !"[]*/".includes(ch)).join("");
}

/** Plain-JSON deep equality (key order ignored; no Map, Date or undefined values in a structure). */
export function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== "object") return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) {
    const bb = b as unknown[];
    return a.length === bb.length && a.every((x, i) => sameJson(x, bb[i]));
  }
  const ao = a as Record<string, unknown>;
  const bo = b as Record<string, unknown>;
  const ka = Object.keys(ao).filter((k) => ao[k] !== undefined);
  const kb = Object.keys(bo).filter((k) => bo[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(bo, k) && sameJson(ao[k], bo[k]));
}
