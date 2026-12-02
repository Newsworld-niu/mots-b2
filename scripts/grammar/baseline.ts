/* What a rule text holds that a rewrite must never lose: its French forms, its [IPA] and its *wrong forms.
 *
 * origin-rule-baseline.json keeps this for every rule of the atlas as it was published before rules were
 * structured (make-origin-baseline.ts); sections.test.ts checks every structured rule against it, so moving a rule
 * into lead + sections drops nothing.
 */
import { stripGrammarMarks } from "../../src/lib/grammar.ts";
import { hasChinese, inlineTokens } from "../../src/pages/grammar/inline-zh.ts";

/** A French form: Latin letters (with their combining accents and apostrophes), hyphenated parts kept together
 * (« Donne-m'en »). */
const WORD = /[\p{Script=Latin}\p{M}'’]+(?:-[\p{Script=Latin}\p{M}'’]+)*/gu;
/**
 * An affix written with its hyphen and standing on its own (« -eux », « -al », « -t- »): kept as a form of its own,
 * so a rewrite that drops « -t- » is not hidden by a « t » left elsewhere.
 */
const AFFIX = /(?<![\p{Script=Latin}\p{M}'’-])-[\p{Script=Latin}\p{M}]+(?:-[\p{Script=Latin}\p{M}]+)*-?(?![\p{Script=Latin}\p{M}'’])/gu;

export interface RuleFingerprint {
  /** French forms, without marks. */
  words: string[];
  /** [IPA] as written, brackets included. */
  ipa: string[];
  /** *wrong forms, without the star and without marks. */
  wrong: string[];
}

const uniq = (xs: Iterable<string>) => [...new Set(xs)];

/**
 * Every French form of a text (marks taken off), and its free-standing affixes. A pronunciation [ … ] is no French
 * form: « [ɑ̃ o] » or « [t] » would else count as words.
 */
export function frenchWords(text: string): string[] {
  const nfc = text.normalize("NFC");
  const noIpa = inlineTokens(nfc)
    .map((t) => (t.kind === "ipa" ? " " : t.raw))
    .join("");
  const plain = stripGrammarMarks(noIpa);
  return uniq([...[...plain.matchAll(WORD)].map((m) => m[0]), ...[...plain.matchAll(AFFIX)].map((m) => m[0])]);
}

/** The [IPA] and *wrong forms that the page finds in a Chinese text (layer 0, inline-zh). */
export function inlineForms(text: string): { ipa: string[]; wrong: string[] } {
  if (!hasChinese(text)) return { ipa: [], wrong: [] };
  const tokens = inlineTokens(text.normalize("NFC"));
  return {
    ipa: uniq(tokens.filter((t) => t.kind === "ipa").map((t) => t.raw)),
    wrong: uniq(tokens.filter((t) => t.kind === "wrong").map((t) => stripGrammarMarks(t.raw.replace(/^\*/, "")))),
  };
}

export function ruleFingerprint(text: string): RuleFingerprint {
  return { words: frenchWords(text), ...inlineForms(text) };
}
