/* Layer 0 of grammar typography: the inline forms recognised inside Chinese explanations (rules[].text, intro,
 * decide, traps, exceptions, pitfalls[].why, the text blocks of a structured rule, class notes …). Only in text with
 * Chinese in it; a French text (lang="fr") is never cut up: only a *wrong form is struck through there after a ✗,
 * and a right form after « → » gets its ✓ (as in Chinese text; see MixedGrammarText in GrammarInline.tsx).
 *
 *   [pʁɑ̃.tɛl]       a pronunciation: set small and soft in the IPA font
 *   *Je lui pense   a wrong form (left: start, space, Chinese, an opening mark, a dash « — » or a slash; right: a
 *                   Latin letter or a {x:…} mark at once): struck through up to the next Chinese character, Chinese
 *                   punctuation, line break, arrow (→ or ->) or « + 汉字 »; a trailing space, comma, plus, slash or
 *                   dangling hyphen is left out. « 标 * 或 ʼ » (a lone star) is never one.
 *   J'aime les chats  parl{v:ais}  {c:se} {v:faire}  -er  ser-  l'
 *                   French words and phrases (one space, « , » « / » « ? » « ! » « … » « . » between words; marks with
 *                   a Latin body are part of a word): lang="fr", set apart from the Chinese around them (serif, a
 *                   soft paper ground, a hair of margin where they touch a Chinese character — never an added
 *                   space). Short hyphenated words are kept on one line (keep).
 *   A1  DELF  COD  vs  X
 *                   level / exam / grammar codes, Roman numerals, one-capital placeholders: a code (no lang="fr").
 *
 * The {x:…} marks are atoms: a token never cuts through one, and a word ending parl{v:ais} stays one word. Joined
 * back, the tokens give the text unchanged.
 */
import { parseGrammarMarks, type GrammarTextSeg } from "../../lib/grammar-marks";

export type InlineToken =
  | { kind: "text"; raw: string }
  | { kind: "ipa"; raw: string }
  | { kind: "wrong"; raw: string; gapLeft?: boolean; gapRight?: boolean }
  | { kind: "fr"; raw: string; keep?: boolean; code?: boolean; gapLeft?: boolean; gapRight?: boolean };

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
const COMBINING = /\p{M}/u;
/** What a wrong form may hold besides marks: Latin letters, digits, spaces (no-break ones too), apostrophes, hyphens,
 * light punctuation. */
const WRONG_CH = /[\p{Script=Latin}\p{M}0-9 \u00a0\u202f'’\-…?!.,/]/u;
const KEEP_WORD = /^[\p{Script=Latin}\p{M}'’]+(?:-[\p{Script=Latin}\p{M}'’]+)+$/u;
/** The longest hyphenated word kept on one line, and the longest code run. */
export const KEEP_MAX = 24;
/**
 * Level, exam and grammar codes, Roman numerals, one-capital placeholders (« A + B », « X »): not French words. A
 * French one-letter word with an accent (« À ») is never one.
 */
const CODE = /^(?:[ABC][12]|DELF|DALF|TCF|TEF|TCFQ|TEFAQ|CECR|CECRL|TV5|RFI|IPA|COD|COI|BAGS|CV|PC|IMP|PQP|vs|[IVX]{1,5}|[A-Z])$/;
/** The words that end with an elision apostrophe: « l' », « jusqu' » (never a closing quote ‘…’). */
const ELIDED = /^(?:[lLdDcCjJnNmMtTsS]|[qQ]u|[jJ]usqu|[lL]orsqu|[pP]uisqu|[qQ]uoiqu)$/;
/** A mark whose body is French (Latin letters with light punctuation): a word atom. « {k:①} » is never one. */
const LATIN_MARK_BODY = /^[\p{Script=Latin}\p{M}0-9 \u00a0\u202f'’\-…?!.,/()]+$/u;

/** The {x:…} mark starting at i, or null. */
function markAt(s: string, i: number): string | null {
  if (s[i] !== "{") return null;
  const m = MARK_AT.exec(s.slice(i));
  return m ? m[0] : null;
}
/** The {x:…} mark starting at i with a French body, or null. */
function latinMarkAt(s: string, i: number): string | null {
  const m = markAt(s, i);
  if (!m) return null;
  const body = m.slice(3, -1);
  return LATIN_MARK_BODY.test(body) && LATIN.test(body) ? m : null;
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

/** Inside a French word: a Latin letter, a combining mark, a digit. */
const wordCh = (ch: string | undefined) => !!ch && (LATIN.test(ch) || COMBINING.test(ch) || /[0-9]/.test(ch));

/**
 * The end of a French word starting at i (or i): Latin letters, digits and marks with a French body, joined by an
 * inner hyphen (« parle-t-elle », « {v:Vas}-{c:y} ») or an elision apostrophe between two letters (« aujourd'hui »).
 * A word may open with a hyphen (an ending « -er », « -t- ») and close with one (a stem « ser- »); an elided
 * article keeps its apostrophe (« l' », « jusqu' »), a closing quote never (« ‘être en vacances’表示 »).
 */
function wordEnd(s: string, i: number): number {
  let j = i;
  // an ending or infix opens with a hyphen glued to a letter, never after a word (« X-y » is one word)
  if (s[j] === "-" && (LATIN.test(s[j + 1] ?? "") || !!latinMarkAt(s, j + 1)) && !wordCh(s[j - 1]) && s[j - 1] !== "}") j++;
  const start = j;
  let lastWord = false;
  while (j < s.length) {
    const mark = latinMarkAt(s, j);
    if (mark) {
      j += mark.length;
      lastWord = true;
      continue;
    }
    if (markAt(s, j)) break;
    const ch = s[j];
    if (wordCh(ch)) {
      // a word starts with a letter, never a digit (« 1990 年 »)
      if (j === start && !LATIN.test(ch)) return i;
      j++;
      lastWord = true;
      continue;
    }
    if (lastWord && (ch === "-" || ch === "'" || ch === "’") && (LATIN.test(s[j + 1] ?? "") || !!latinMarkAt(s, j + 1))) {
      j++;
      lastWord = false;
      continue;
    }
    break;
  }
  if (j === start) return i;
  // an elided article keeps its apostrophe; a stem keeps its closing hyphen (« ser- », « -t- »)
  const after = s[j];
  if ((after === "'" || after === "’") && ELIDED.test(s.slice(start, j)) && !wordCh(s[j + 1])) j++;
  else if (after === "-" && !wordCh(s[j + 1]) && s[j + 1] !== "{" && s[j + 1] !== ">") j++;
  return j;
}

/** A word may start at i: a Latin letter, a mark with a French body, or a hyphen before one, not inside a word. */
function startsWord(s: string, i: number): boolean {
  const prev = s[i - 1];
  if (wordCh(prev) || prev === "}" || prev === "'" || prev === "’" || prev === "*") return false;
  return LATIN.test(s[i]) || !!latinMarkAt(s, i) || (s[i] === "-" && (LATIN.test(s[i + 1] ?? "") || !!latinMarkAt(s, i + 1)));
}

/** What may join two words of one phrase: one space (no-break ones too), with « , » « ? » « ! » « … » « . » « / ». */
const JOIN = /^(?:[ \u00a0\u202f]?(?:[?!…/]|\.{1,3}|,)?[ \u00a0\u202f]|\/)/u;
/** What may close a phrase: « ? » « ! » (after a space or not), « … », or « … ? » « …! » (never a full-width ？ ！). */
const TAIL = /^(?:…(?:[ \u00a0\u202f]?[?!])?|[ \u00a0\u202f]?[?!])/u;

/** A French word or phrase starting at i: its end, or i. */
function phraseEnd(s: string, i: number): number {
  if (!startsWord(s, i)) return i;
  let end = wordEnd(s, i);
  if (end === i) return i;
  for (;;) {
    const join = JOIN.exec(s.slice(end));
    if (!join) break;
    const at = end + join[0].length;
    if (!startsWord(s, at)) break;
    const next = wordEnd(s, at);
    if (next === at) break;
    end = next;
  }
  const tail = TAIL.exec(s.slice(end));
  // a closing « ? » « ! » « … » stays with its sentence (never one glued to a following word: « …a »)
  if (tail && !wordCh(s[end + tail[0].length])) end += tail[0].length;
  return end;
}

const gapAt = (s: string, at: number) => at >= 0 && at < s.length && HAN.test(s[at]);

/** A French run as plain words (marks dropped) to test it against KEEP_WORD and CODE. */
const plainOf = (raw: string) => raw.replace(/\{[vpcak]:([^{}]+)\}/g, "$1");

/**
 * The layer-0 tokens of a text, in order; joined back they give the text unchanged. Plain runs are merged into one
 * text token. French words are found in any text; the page uses them in Chinese text only.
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
      const t: InlineToken = { kind: "wrong", raw: s.slice(i, i + wrong) };
      if (gapAt(s, i - 1)) t.gapLeft = true;
      if (gapAt(s, i + wrong)) t.gapRight = true;
      out.push(t);
      i += wrong;
      continue;
    }
    const end = phraseEnd(s, i);
    if (end > i) {
      flush();
      const raw = s.slice(i, end);
      const t: InlineToken = { kind: "fr", raw };
      const words = plainOf(raw);
      if (words.length <= KEEP_MAX && KEEP_WORD.test(words)) t.keep = true;
      if (words.split(/[ \u00a0\u202f/]+/).every((w) => CODE.test(w))) t.code = true;
      if (gapAt(s, i - 1)) t.gapLeft = true;
      if (gapAt(s, end)) t.gapRight = true;
      out.push(t);
      i = end;
      continue;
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
 * A French run cut at its short hyphenated words (kept on one line: « convainc-t-il », « {v:Vas}-{c:y} »); a mark with
 * a space (« {k:est-ce que} ») or a long compound is never kept. Joined back, the parts give the run unchanged.
 */
export function keepParts(raw: string): { raw: string; keep: boolean }[] {
  const out: { raw: string; keep: boolean }[] = [];
  let plain = "";
  let i = 0;
  while (i < raw.length) {
    // a hyphenated word: letters, marks without a space, inner hyphens and apostrophes
    let j = i;
    if (!(wordCh(raw[i - 1]) || raw[i - 1] === "}")) {
      while (j < raw.length) {
        const mark = markAt(raw, j);
        if (mark) {
          if (/\s/u.test(mark)) break;
          j += mark.length;
          continue;
        }
        if (!(wordCh(raw[j]) || raw[j] === "'" || raw[j] === "’" || raw[j] === "-")) break;
        j++;
      }
    }
    if (j > i) {
      const word = raw.slice(i, j);
      const p = plainOf(word);
      if (p.length <= KEEP_MAX && KEEP_WORD.test(p)) {
        if (plain) out.push({ raw: plain, keep: false });
        plain = "";
        out.push({ raw: word, keep: true });
      } else plain += word;
      i = j;
      continue;
    }
    const mark = markAt(raw, i);
    const step = mark ? mark.length : 1;
    plain += raw.slice(i, i + step);
    i += step;
  }
  if (plain) out.push({ raw: plain, keep: false });
  return out;
}

/** A French token made of one mark only (« {p:à} », « {k:est-ce que} »): already a pill, never on a second ground. */
export const isMarkedOnly = (raw: string) => /^\{[vpcak]:[^{}]+\}$/.test(raw);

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
