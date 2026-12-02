/* Layer 0 of grammar typography: a few inline forms recognised inside Chinese explanations that are not structured
 * yet (rules[].text, intro, decide, traps, exceptions, pitfalls[].why, class notes). Only in text with Chinese in
 * it; never in a French text (lang="fr").
 *
 *   [pʁɑ̃.tɛl]       a pronunciation: set small and soft in the IPA font
 *   *Je lui pense   a wrong form (left: start, space, Chinese, an opening mark, a dash « — » or a slash; right: a
 *                   Latin letter or a {x:…} mark at once): struck through up to the next Chinese character, Chinese
 *                   punctuation, line break, arrow (→ or ->) or « + 汉字 »; a trailing space, comma, plus, slash or
 *                   dangling hyphen is left out. « 标 * 或 ʼ » (a lone star) is never one.
 *   convainc-t-il   a short hyphenated French form: kept on one line (never cut at a hyphen)
 *
 * The {x:…} marks are atoms: a form never cuts through one, and a word ending parl{v:ais} stays one word.
 */
import { parseGrammarMarks, type GrammarTextSeg } from "../../lib/grammar-marks";

export type InlineToken =
  | { kind: "text"; raw: string }
  | { kind: "ipa"; raw: string }
  | { kind: "wrong"; raw: string }
  | { kind: "keep"; raw: string };

const HAN = /\p{Script=Han}/u;
export const hasChinese = (s: string | undefined) => !!s && HAN.test(s);

const MARK_AT = /^\{[vpcak]:[^{}]+\}/;
/** One character of a pronunciation (by code point: no combining marks inside a regex class); a plain space only. */
function ipaChar(ch: string): boolean {
  if (/[a-z. ']/.test(ch)) return true;
  const c = ch.codePointAt(0)!;
  return (
    [0xe6, 0xe7, 0xf0, 0xf8, 0x127, 0x14b, 0x153, 0x3b2, 0x3b8, 0x3c7, 0x203f].includes(c) ||
    (c >= 0x250 && c <= 0x2ff) || // IPA extensions, spacing modifiers (ˈ ˌ ː)
    (c >= 0x300 && c <= 0x36f) // combining diacritics (the tilde of ɑ̃)
  );
}
/** A Chinese character or Chinese punctuation (CJK symbols, full-width forms). */
const isCjk = (ch: string) => {
  const c = ch.codePointAt(0) ?? 0;
  return HAN.test(ch) || (c >= 0x3001 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef);
};
/** Opening marks: ( （ 「 « “ ‘ [ 【 《 */
const OPEN = new Set([0x28, 0xff08, 0x300c, 0xab, 0x201c, 0x2018, 0x5b, 0x3010, 0x300a].map((c) => String.fromCodePoint(c)));
const LATIN = /\p{Script=Latin}/u;
/** What a wrong form may hold besides marks: Latin letters, digits, spaces (no-break ones too), apostrophes, hyphens,
 * light punctuation. */
const WRONG_CH = /[\p{Script=Latin}\p{M}0-9 \u00a0\u202f'’\-…?!.,/]/u;
/** What a kept word holds: Latin letters, apostrophes, hyphens. */
const WORD_CH = /[\p{Script=Latin}\p{M}'’-]/u;
const KEEP_WORD = /^[\p{Script=Latin}\p{M}'’]+(?:-[\p{Script=Latin}\p{M}'’]+)+$/u;

/** The {x:…} mark starting at i, or null. */
function markAt(s: string, i: number): string | null {
  if (s[i] !== "{") return null;
  const m = MARK_AT.exec(s.slice(i));
  return m ? m[0] : null;
}

/** A pronunciation [ … ] starting at i: its length, or 0. */
function ipaAt(s: string, i: number): number {
  if (s[i] !== "[") return 0;
  const close = s.indexOf("]", i + 1);
  if (close < 0 || close - i - 1 > 24) return 0;
  const body = s.slice(i + 1, close);
  if (!body.trim() || /^\d+$/.test(body) || HAN.test(body) || ![...body].every(ipaChar)) return 0;
  // at least one letter or IPA sign: « [...] » or « [. .] » is no pronunciation
  if (![...body].some((ch) => !/[. ']/.test(ch))) return 0;
  return close - i + 1;
}

/** A wrong form « *… » starting at i: its length (star included), or 0. */
function wrongAt(s: string, i: number): number {
  if (s[i] !== "*") return 0;
  const before = i > 0 ? s[i - 1] : "";
  if (before && !/\s/u.test(before) && !isCjk(before) && !OPEN.has(before) && before !== "—" && before !== "/") return 0;
  const first = s[i + 1] ?? "";
  if (!LATIN.test(first) && !markAt(s, i + 1)) return 0;
  let j = i + 1;
  while (j < s.length) {
    const mark = markAt(s, j);
    if (mark) {
      j += mark.length;
      continue;
    }
    const ch = s[j];
    // an ASCII arrow « -> » ends the form (its « - » is not a hyphen of the form)
    if (ch === "-" && s[j + 1] === ">") break;
    if (ch === "+") {
      // « + 句子 »: the Chinese after a plus ends the form; a plus between French words is part of it
      const rest = s.slice(j + 1).trimStart();
      if (!rest || isCjk(rest[0])) break;
      j++;
      continue;
    }
    if (!WRONG_CH.test(ch)) break;
    j++;
  }
  // trailing spaces, commas, slashes, a dangling plus or hyphen are not part of the form
  while (j > i + 1 && /[\s,+/-]/u.test(s[j - 1])) j--;
  return j > i + 1 ? j - i : 0;
}

/** A word of Latin letters, apostrophes, hyphens and glued marks starting at i: its end. */
function wordEnd(s: string, i: number): number {
  let j = i;
  while (j < s.length) {
    const mark = markAt(s, j);
    if (mark) {
      if (/\s/u.test(mark)) break;
      j += mark.length;
      continue;
    }
    if (!WORD_CH.test(s[j])) break;
    j++;
  }
  return j;
}

/**
 * The layer-0 tokens of a text, in order; joined back they give the text unchanged. Plain runs are merged into one
 * text token.
 */
export function inlineTokens(s: string): InlineToken[] {
  const out: InlineToken[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push({ kind: "text", raw: plain });
    plain = "";
  };
  let i = 0;
  while (i < s.length) {
    const ipa = ipaAt(s, i);
    if (ipa) {
      flush();
      out.push({ kind: "ipa", raw: s.slice(i, i + ipa) });
      i += ipa;
      continue;
    }
    const wrong = wrongAt(s, i);
    if (wrong) {
      flush();
      out.push({ kind: "wrong", raw: s.slice(i, i + wrong) });
      i += wrong;
      continue;
    }
    const prev = i > 0 ? s[i - 1] : "";
    const startsWord = (LATIN.test(s[i]) || (s[i] === "{" && !!markAt(s, i))) && !(prev && WORD_CH.test(prev));
    if (startsWord) {
      const end = wordEnd(s, i);
      if (end > i) {
        const raw = s.slice(i, end);
        const plainWord = raw.replace(/\{[vpcak]:([^{}]+)\}/g, "$1");
        if (plainWord.length <= 20 && KEEP_WORD.test(plainWord)) {
          flush();
          out.push({ kind: "keep", raw });
        } else plain += raw;
        i = end;
        continue;
      }
    }
    const mark = markAt(s, i);
    if (mark) {
      plain += mark;
      i += mark.length;
      continue;
    }
    plain += s[i];
    i++;
  }
  flush();
  return out;
}

/**
 * The mark segments of s.slice(start, end) with affix flags read in the whole text, so a word ending cut off from
 * its stem by a token edge stays an affix. start and end never fall inside a mark.
 */
export function marksInRange(s: string, start: number, end: number): GrammarTextSeg[] {
  const before = start > 0 ? s[start - 1] : "";
  const after = end < s.length ? s[end] : "";
  // read the slice with its neighbours, then drop them again
  const pad = (c: string) => (c && /[\p{L}'’]/u.test(c) ? c : "");
  const left = pad(before);
  const right = pad(after);
  const segs = parseGrammarMarks(left + s.slice(start, end) + right);
  if (left) {
    const first = segs[0];
    if (first && !first.mark) first.text = first.text.slice(left.length);
    if (first && !first.text) segs.shift();
  }
  if (right) {
    const last = segs[segs.length - 1];
    if (last && !last.mark) last.text = last.text.slice(0, last.text.length - right.length);
    if (last && !last.text) segs.pop();
  }
  return segs;
}
