/* Layer 0 of lexicon typography: the French inside a Chinese gloss, tip or deck note (« site强调地点 »,
 * « 常用介词contre表示 », « ‘être en vacances’表示 », « （如 site） »). Same visual rules as the grammar layer 0
 * (src/pages/grammar/inline-zh.ts), kept apart so the two can evolve without touching each other.
 *
 *   [ʒ]  /meʃ/        a pronunciation: small and soft. A slash pair only with an IPA sign inside or right after
 *                     « 发音 / 读作 / 读音 / 音标 » — « un/une », « le/la », « A1/B2 », URLs stay plain text.
 *   *le site de web   a wrong form (same edges as grammar layer 0): struck through, star dropped when shown.
 *   site  être en vacances  chassé-croisé
 *                     French words and space-joined phrases: lang="fr", a hair of space where they touch a Chinese
 *                     character (margin, never an added space), short hyphenated words never cut at a hyphen.
 *   B2  DELF  II      level / exam codes and Roman numerals: no lang="fr", same spacing.
 *
 * Joined back, the tokens give the text unchanged (the star of a wrong form included).
 */

export type LexInlineToken =
  | { kind: "text"; raw: string }
  | { kind: "ipa"; raw: string }
  | { kind: "wrong"; raw: string; gapLeft?: boolean; gapRight?: boolean }
  | { kind: "fr"; raw: string; keep?: boolean; code?: boolean; gapLeft?: boolean; gapRight?: boolean };

const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
const MARK = /\p{M}/u;

export const hasChinese = (s: string | undefined): boolean => !!s && HAN.test(s);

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
function isCjk(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return HAN.test(ch) || (c >= 0x3001 && c <= 0x303f) || (c >= 0xff00 && c <= 0xffef);
}

/** Opening marks before a wrong form: ( （ 「 « “ ‘ [ 【 《 */
const OPEN = new Set([0x28, 0xff08, 0x300c, 0xab, 0x201c, 0x2018, 0x5b, 0x3010, 0x300a].map((c) => String.fromCodePoint(c)));
/** What a wrong form may hold: Latin letters, marks, digits, spaces (no-break ones too), apostrophes, hyphens, light punctuation. */
const WRONG_CH = /[\p{Script=Latin}\p{M}0-9 \u00a0\u202f'’\-…?!.,/]/u;
/**
 * Kept on one line: a hyphenated word (« chassé-croisé »), a suffix with its hyphen (« -ier », « -tion »), a stem
 * with the hyphen it ends with (« vacanc- »).
 */
const KEEP_WORD =
  /^(?:-[\p{Script=Latin}\p{M}'’]+(?:-[\p{Script=Latin}\p{M}'’]+)*|[\p{Script=Latin}\p{M}'’]+(?:-[\p{Script=Latin}\p{M}'’]+)+|[\p{Script=Latin}\p{M}'’]+(?:-[\p{Script=Latin}\p{M}'’]+)*-)$/u;
const KEEP_MAX = 24;
/** Level and exam codes, Roman numerals: not French words. */
const CODE = /^(?:[ABC][12]|DELF|DALF|TCF|TEF|TCFQ|TEFAQ|CECR|CECRL|TV5|RFI|IPA|[IVX]{1,5})$/;
/** The Chinese cue before a slash pronunciation: « 发音 /sit/ », « 读作：/sit/ », « 发音为/p/ », « 发音多为/v/ ». */
const SAY_CUE = /(?:发音(?:[常多]?为)?|读作|读音|音标)[\s:：]*$/u;

/** A Latin letter or digit (Chinese characters are letters too, but not here). */
const latinAlnum = (ch: string | undefined) => !!ch && (LATIN.test(ch) || /[0-9]/.test(ch));
/** Inside a French word: Latin letters, combining marks, digits (« TV5 », « B2 »). */
const wordCh = (ch: string | undefined) => !!ch && (LATIN.test(ch) || MARK.test(ch) || /[0-9]/.test(ch));

/**
 * A pronunciation [ … ] starting at i: its length, or 0. Brackets glued to a word on either side are an affix, no
 * pronunciation: « télé[vision] » (a combining accent before counts as the word: « te\u0301le\u0301[vision] »),
 * « [re]faire ».
 */
function bracketIpaAt(s: string, i: number): number {
  if (s[i] !== "[" || (i > 0 && wordCh(s[i - 1]))) return 0;
  const close = s.indexOf("]", i + 1);
  if (close < 0 || close - i - 1 > KEEP_MAX) return 0;
  if (close + 1 < s.length && wordCh(s[close + 1])) return 0;
  const body = s.slice(i + 1, close);
  if (!body.trim() || /^\d+$/.test(body) || HAN.test(body) || ![...body].every(ipaChar)) return 0;
  // at least one letter or IPA sign: « [...] » is no pronunciation
  if (![...body].some((ch) => !/[. ']/.test(ch))) return 0;
  return close - i + 1;
}

/** A pronunciation / … / starting at i: its length, or 0. */
function slashIpaAt(s: string, i: number): number {
  if (s[i] !== "/") return 0;
  const before = s[i - 1];
  if (latinAlnum(before) || before === "/") return 0;
  const close = s.indexOf("/", i + 1);
  if (close < 0) return 0;
  const body = s.slice(i + 1, close);
  if (!body || body.length > KEEP_MAX || body.includes("\n")) return 0;
  if (!body.trim() || ![...body].every(ipaChar) || ![...body].some((ch) => !/[. ']/.test(ch))) return 0;
  const after = s[close + 1];
  if (latinAlnum(after) || after === "/") return 0;
  // a strong cue: an IPA sign that ASCII has not, or a Chinese « 发音 » right before
  const ipaSign = [...body].some((ch) => (ch.codePointAt(0) ?? 0) > 0x7f);
  if (!ipaSign && !SAY_CUE.test(s.slice(Math.max(0, i - 12), i))) return 0;
  return close - i + 1;
}

/** A wrong form « *… » starting at i: its length (star included), or 0. Edges as in grammar layer 0. */
function wrongAt(s: string, i: number): number {
  if (s[i] !== "*") return 0;
  const before = i > 0 ? s[i - 1] : "";
  if (before && !/\s/u.test(before) && !isCjk(before) && !OPEN.has(before) && before !== "—" && before !== "/") return 0;
  if (!LATIN.test(s[i + 1] ?? "")) return 0;
  let j = i + 1;
  while (j < s.length) {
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
  // trailing spaces, commas, plus, slashes, a dangling hyphen or a closing quote (« ‘*je lui pense’表示 ») are not
  // part of the form; an elision inside it stays (« *l’homme »)
  while (j > i + 1 && /[\s,+/'’-]/u.test(s[j - 1])) j--;
  return j > i + 1 ? j - i : 0;
}

/** The words French elides before a vowel: « l’ », « d’ », « qu’ », « jusqu’ »… */
const ELIDED = /^(?:[cdjlmnst]|qu|jusqu|lorsqu|puisqu|quelqu)$/i;

/** Whether the quote at j closes a quotation opened before it (« ‘être en vacances’ », « 'site' »), not an elision. */
function closesQuote(s: string, j: number): boolean {
  if (s[j] === "’") {
    const open = s.lastIndexOf("‘", j - 1);
    return open >= 0 && s.indexOf("’", open + 1) === j;
  }
  // a plain ' : walked from the start. Outside a quotation, one after a word is an elision (« l' 或 d' »), not an
  // opening; inside one, one between two letters is an elision (« 'l'homme' »), any other closes it.
  let inQuote = false;
  for (let k = 0; k < j; k++) {
    if (s[k] !== "'") continue;
    if (!inQuote) {
      if (!wordCh(s[k - 1])) inQuote = true;
    } else if (!(wordCh(s[k - 1]) && LATIN.test(s[k + 1] ?? ""))) inQuote = false;
  }
  return inQuote;
}

/**
 * The end of a French word starting at i: letters, marks and digits, joined by an inner hyphen (« chassé-croisé »,
 * « parle-t-elle ») or an elision apostrophe between two letters (« l’afflux », « aujourd’hui »). A closing quote
 * after a word (« ‘être en vacances’表示 ») is never taken in; an elided word on its own keeps its apostrophe
 * (« 用 l’ 还是 le »), and a stem keeps the hyphen it ends with (« vacanc-（词干） »).
 */
function wordEnd(s: string, i: number): number {
  let j = i;
  while (j < s.length) {
    const ch = s[j];
    if (wordCh(ch)) {
      j++;
      continue;
    }
    if ((ch === "-" || ch === "'" || ch === "’") && LATIN.test(s[j + 1] ?? "") && wordCh(s[j - 1])) {
      j++;
      continue;
    }
    break;
  }
  const ch = s[j];
  const next = s[j + 1];
  if (j > i && (ch === "'" || ch === "’") && ELIDED.test(s.slice(i, j)) && !closesQuote(s, j)) return j + 1;
  if (j > i && ch === "-" && wordCh(s[j - 1]) && next !== ">" && next !== "-" && !latinAlnum(next) && !(next && /\s/u.test(next))) return j + 1;
  return j;
}

/** What joins the words of a phrase: a plain space, or a no-break one (« 100\u00a0km », « Qu’est-ce\u202f? »). */
const JOIN = /^[ \u00a0\u202f]$/;

/**
 * A French word or space-joined phrase starting at i: its end, or i. A suffix starts with its hyphen (« 后缀-ier »),
 * when nothing Latin or a digit comes before it (« 1-2 », « A-B » are no suffix).
 */
function phraseEnd(s: string, i: number): number {
  const suffix = s[i] === "-" && LATIN.test(s[i + 1] ?? "") && !latinAlnum(s[i - 1]) && s[i - 1] !== "-" && !MARK.test(s[i - 1] ?? "");
  if (!suffix && (!LATIN.test(s[i]) || wordCh(s[i - 1]))) return i;
  let end = suffix ? wordEnd(s, i + 1) : wordEnd(s, i);
  // one plain space and another word: the same phrase (« être en vacances »)
  while (JOIN.test(s[end] ?? "") && LATIN.test(s[end + 1] ?? "")) {
    const next = wordEnd(s, end + 1);
    if (next === end + 1) break;
    end = next;
  }
  return end;
}

const gapAt = (s: string, at: number) => at >= 0 && at < s.length && HAN.test(s[at]);

/** The layer-0 tokens of a lexicon text, in order; joined back they give the text unchanged. */
export function inlineLex(s: string): LexInlineToken[] {
  if (!s) return [];
  if (!hasChinese(s)) return [{ kind: "text", raw: s }];
  const out: LexInlineToken[] = [];
  let plain = "";
  const flush = () => {
    if (plain) out.push({ kind: "text", raw: plain });
    plain = "";
  };
  let i = 0;
  while (i < s.length) {
    const ipa = bracketIpaAt(s, i) || slashIpaAt(s, i);
    if (ipa) {
      flush();
      out.push({ kind: "ipa", raw: s.slice(i, i + ipa) });
      i += ipa;
      continue;
    }
    const wrong = wrongAt(s, i);
    if (wrong) {
      flush();
      const t: LexInlineToken = { kind: "wrong", raw: s.slice(i, i + wrong) };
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
      const t: LexInlineToken = { kind: "fr", raw };
      if (raw.length <= KEEP_MAX && KEEP_WORD.test(raw)) t.keep = true;
      if (raw.split(/[ \u00a0\u202f]/).every((w) => CODE.test(w))) t.code = true;
      if (gapAt(s, i - 1)) t.gapLeft = true;
      if (gapAt(s, end)) t.gapRight = true;
      out.push(t);
      i = end;
      continue;
    }
    plain += s[i];
    i++;
  }
  flush();
  return out;
}

/** A French run cut into parts, short hyphenated words marked to stay on one line (« chassé-croisé »). */
export function keepParts(raw: string): { raw: string; keep: boolean }[] {
  const out: { raw: string; keep: boolean }[] = [];
  let plain = "";
  for (const [part] of raw.matchAll(/[\p{Script=Latin}\p{M}'’-]+|[^\p{Script=Latin}\p{M}'’-]+/gu)) {
    if (part.length <= KEEP_MAX && KEEP_WORD.test(part)) {
      if (plain) out.push({ raw: plain, keep: false });
      plain = "";
      out.push({ raw: part, keep: true });
    } else plain += part;
  }
  if (plain) out.push({ raw: plain, keep: false });
  return out;
}
