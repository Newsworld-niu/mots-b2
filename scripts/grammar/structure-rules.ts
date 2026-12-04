/* Build-time structure of a text-only rule: lead + sections[].blocks[] cut out of rule.text, character for character.
 *
 * The rule text stays the source (it is never rewritten, and older clients, search and drill generation keep reading
 * it); the structure is derived from it at build time so the page can show steps, French example lists and notes as
 * blocks. Every string leaf of the structure is a slice of the text at a known half-open range [start, end): no
 * character is ever added, changed or dropped, and what lies between two leaves is typography only (circled step
 * numbers, spaces, the colon or full stop that the page shows as layout, the brackets of a pronunciation). See
 * reversibility.ts for the proof that checks this for every rule.
 *
 * Stage A cuts a text into lines, lead, numbered steps (① ② …, a new ① starts a new group with its title) and
 * paragraphs; a step keeps a short title before its first colon. Stage B cuts a step or paragraph into blocks, in
 * reading order: a note that starts with its own label (« 注意： », « 判断方法： »), a French example list after a
 * clause's last colon or in a clause-final bracket (each item French only, with an optional [IPA], « = 中文 » or
 * « （中文） »), and plain rule text. A wrong form « *… » is never turned into a correction (pairing it with a right
 * form is a guess in this corpus: « d'Iran、d'Irak、d'Israël，绝不说 *du Iran »); it stays in its sentence, struck
 * through by the page.
 *
 * A long one-line explanation (over LONG_PLAIN characters) with neither steps nor blocks is cut at its top-level
 * sentence ends into plain paragraphs, one per sentence, each keeping its « 。 » / « ！ » / « ？ ».
 *
 * When unsure the compiler gives null and the rule keeps the plain-text layout of RuleBody: a rule with two step
 * groups and no title for one, a rule whose only block would be one paragraph, a rule in STRUCTURE_SKIP.
 */
import type { GrammarRuleBlock, GrammarRuleSection, GrammarSpecimen } from "../../src/lib/grammar.ts";
import { stripGrammarMarks } from "../../src/lib/grammar-marks.ts";
import { CIRCLED, GROUP_CUT, insideMarks, stepStarts, topLevel } from "../../src/lib/grammar-rule-parse.ts";
import { inlineTokens } from "../../src/pages/grammar/inline-zh.ts";

/** Rules kept on the plain-text layout on purpose (« point#rN »): none so far. */
export const STRUCTURE_SKIP = new Set<string>([]);

/** A half-open range of the rule text. */
export type Range = [number, number];
/** Where a leaf of the structure comes from, in the order the page shows the leaves. */
export interface LeafSpan {
  start: number;
  end: number;
  /** What the leaf is (lead, group, title, rule, fr, ipa, alt, zh, note-label, note-text), for messages. */
  what: string;
}
export interface DerivedStructure {
  lead?: string;
  sections: GrammarRuleSection[];
}

const HAN = /\p{Script=Han}/u;
const LATIN = /\p{Script=Latin}/u;
/** The longest step title (marks dropped), as RuleBody's sub-heads. */
const TITLE_MAX = 24;
/** Labels that open a note of their own: the label stays the text's own (never a default one of the page). */
const NOTE_LABELS: [RegExp, "warn" | "tip"][] = [
  [/^(?:注意|切记|禁区)$/u, "warn"],
  [/^(?:判断方法|记住|提示|小贴士|可以这样记|区分办法|口诀)$/u, "tip"],
];
const SENTENCE_END = new Set(["。", "！", "？"]);
const CLAUSE_END = new Set(["；"]);
/**
 * The end marks a clause lays out as structure (left between two leaves): « 。 » and « ； » only. A « ！ » or « ？ »
 * is the sentence's own tone and stays in its leaf.
 */
const LAYOUT_END = new Set(["。", "；"]);
/** A one-line rule without steps or blocks longer than this (characters) is cut into one paragraph per sentence. */
const LONG_PLAIN = 150;
const ITEM_SEP = new Set(["、", "，", "；"]);
/** Level, exam and grammar codes and one-capital placeholders: never a French example on their own. */
const CODE_WORD = /^(?:[ABC][12]|DELF|DALF|TCF|TEF|COD|COI|BAGS|CV|PC|IMP|PQP|vs|[IVX]{1,5}|[A-Z]|S|V)$/;

const isSpace = (ch: string | undefined) => !!ch && /\s/u.test(ch);
/** The range without its leading and trailing spaces. */
function trim([s, e]: Range, raw: string): Range {
  while (s < e && isSpace(raw[s])) s++;
  while (e > s && isSpace(raw[e - 1])) e--;
  return [s, e];
}
const empty = ([s, e]: Range) => e <= s;

/** Brackets and quotes balanced inside a slice (so a slice never opens what another one closes). */
function balanced(s: string): boolean {
  const pairs: Record<string, string> = { "（": "）", "(": ")", "«": "»", "「": "」", "[": "]", "“": "”" };
  const closers = new Map(Object.entries(pairs).map(([o, c]) => [c, o]));
  const stack: string[] = [];
  const inside = insideMarks(s);
  for (let i = 0; i < s.length; i++) {
    if (inside[i]) continue;
    const ch = s[i];
    if (pairs[ch]) stack.push(ch);
    else if (closers.has(ch)) {
      if (stack.pop() !== closers.get(ch)) return false;
    }
  }
  return stack.length === 0;
}

/**
 * A French example: no Chinese, a Latin letter, no wrong-form star, no Chinese dash « —— » (it joins two runs of
 * text, never one example: « avoir affaire à——Je pense à elle »; a single « — » opens a French line of dialogue),
 * balanced brackets, and not a formula of placeholders or codes only (« A + B », « S + V », « COD »).
 */
export function frenchOnly(s: string): boolean {
  // a Chinese colon is a label (« avoir：ai, as … »), a bracket inside is a pronunciation set apart by the page
  if (!s.trim() || HAN.test(s) || !LATIN.test(s) || /[*：\[\]]/u.test(s) || s.includes("——") || !balanced(s)) return false;
  const words = stripGrammarMarks(s)
    .split(/[\s+→=/()（）,.!?…'’-]+/u)
    .filter((w) => LATIN.test(w));
  return words.some((w) => !CODE_WORD.test(w));
}

/**
 * The opening bracket that matches the closing bracket at the end of a text, when it opens at top level (outside
 * every other bracket and mark): its index, or -1.
 */
function closingBracketOpen(text: string): number {
  const pairs: Record<string, string> = { "）": "（", ")": "(", "»": "«", "」": "「" };
  const openers = new Set(Object.values(pairs));
  const last = text.length - 1;
  if (!(text[last] === "）" || text[last] === ")")) return -1;
  const inside = insideMarks(text);
  const stack: number[] = [];
  for (let i = 0; i < last; i++) {
    if (inside[i]) continue;
    if (openers.has(text[i])) stack.push(i);
    else if (pairs[text[i]] && stack.length) stack.pop();
  }
  // exactly one bracket left open, and it is the one the last character closes
  if (stack.length !== 1 || text[stack[0]] !== pairs[text[last]] || stack[0] === 0) return -1;
  return stack[0];
}

interface Item {
  fr: Range;
  ipa?: Range;
  alt?: Range;
  /** « fr = 中文 »: a translation. */
  zh?: Range;
  /** « fr（中文） »: a remark in brackets. */
  note?: Range;
}
type Piece =
  | { kind: "rule"; at: Range }
  /** `apart`: a list of its own after « —— », never joined to the list before it. */
  | { kind: "examples"; items: Item[]; lines?: boolean; apart?: boolean }
  /** « A（说明）/ B（说明） »: two right forms, each with the text's own note. */
  | { kind: "contrast"; items: { fr: Range; note: Range }[] }
  | { kind: "note"; tone: "warn" | "tip"; label: Range; text: Range };

/** A pronunciation [ … ] at the end of a French item (after a space): the range inside the brackets. */
function trailingIpa(raw: string, [s, e]: Range): { fr: Range; ipa: Range } | null {
  if (raw[e - 1] !== "]") return null;
  const open = raw.lastIndexOf("[", e - 1);
  if (open <= s || !isSpace(raw[open - 1])) return null;
  const tokens = inlineTokens(raw.slice(open, e));
  if (tokens.length !== 1 || tokens[0].kind !== "ipa") return null;
  const fr = trim([s, open], raw);
  return empty(fr) ? null : { fr, ipa: [open + 1, e - 1] };
}

/** One example item: « fr », « fr [ipa] », « fr = 中文 / fr = alt », « fr（中文） ». */
function parseItem(raw: string, at: Range): Item | null {
  const [s, e] = trim(at, raw);
  if (e <= s) return null;
  const text = raw.slice(s, e);
  const top = topLevel(text);
  let fr: Range = [s, e];
  let zh: Range | undefined;
  let note: Range | undefined;
  let alt: Range | undefined;
  // a translation or note in a closing full-width bracket
  if (text.endsWith("）")) {
    const open = closingBracketOpen(text);
    if (open > 0) {
      const inner = trim([s + open + 1, e - 1], raw);
      const before = trim([s, s + open], raw);
      if (!empty(inner) && !empty(before) && HAN.test(raw.slice(inner[0], inner[1]))) {
        fr = before;
        note = inner;
      }
    }
  }
  if (!note) {
    // « fr = 中文 » or « fr = alt » at top level (one equals sign only)
    const eqs: number[] = [];
    for (let i = 0; i < text.length; i++) if (text[i] === "=" && top[i]) eqs.push(i);
    if (eqs.length === 1) {
      const left = trim([s, s + eqs[0]], raw);
      const right = trim([s + eqs[0] + 1, e], raw);
      if (empty(left) || empty(right)) return null;
      const r = raw.slice(right[0], right[1]);
      fr = left;
      if (HAN.test(r)) zh = right;
      else if (frenchOnly(r)) alt = right;
      else return null;
    } else if (eqs.length > 1) return null;
  }
  const withIpa = trailingIpa(raw, fr);
  const item: Item = withIpa ? { fr: withIpa.fr, ipa: withIpa.ipa } : { fr };
  if (!frenchOnly(raw.slice(item.fr[0], item.fr[1]))) return null;
  if (zh && !balanced(raw.slice(zh[0], zh[1]))) return null;
  if (alt) item.alt = alt;
  if (zh) item.zh = zh;
  if (note) item.note = note;
  return item;
}

/** The ranges of a list cut at top-level « 、 » and « ， ». */
function listParts(raw: string, [s, e]: Range): Range[] {
  const text = raw.slice(s, e);
  const top = topLevel(text);
  const out: Range[] = [];
  let at = s;
  for (let i = 0; i < text.length; i++)
    if (top[i] && ITEM_SEP.has(text[i])) {
      out.push([at, s + i]);
      at = s + i + 1;
    }
  out.push([at, e]);
  return out;
}

/** Enough French to stand as a block: two items, or one item of two words or more. */
function substantial(raw: string, items: Item[]): boolean {
  if (items.length >= 2) return true;
  const fr = stripGrammarMarks(raw.slice(items[0].fr[0], items[0].fr[1])).trim();
  return /\s/u.test(fr);
}

/**
 * The French items at the start of a list, and where the Chinese rest starts (the tail), or null. With
 * `whole`, every part must be an item.
 */
function examplesAt(raw: string, at: Range, whole: boolean): { items: Item[]; tail: Range | null } | null {
  const parts = listParts(raw, at);
  const items: Item[] = [];
  let k = 0;
  for (; k < parts.length; k++) {
    const item = parseItem(raw, parts[k]);
    if (!item) break;
    items.push(item);
  }
  if (!items.length || (whole && k < parts.length)) return null;
  if (!substantial(raw, items)) return null;
  // a mapping « A → B » is one per item or none: « le Mexique、le Belize → au Mexique » maps the whole list
  const arrows = items.filter((x) => raw.slice(x.fr[0], x.fr[1]).includes("→")).length;
  if (arrows && arrows !== items.length) return null;
  if (k === parts.length) return { items, tail: null };
  const tail = trim([parts[k][0], at[1]], raw);
  // the rest is Chinese prose (« 绝不说 *aux déranger »), never French that failed as an item (« au Cambodge 等 »)
  if (empty(tail) || !HAN.test(raw[tail[0]])) return null;
  return { items, tail };
}

/**
 * A pair « A（说明）/ B（说明） » where each French form carries its own Chinese note in the text (never a made-up
 * one): the two items, or null.
 */
function contrastAt(raw: string, at: Range): { fr: Range; note: Range }[] | null {
  const [s, e] = trim(at, raw);
  const text = raw.slice(s, e);
  const top = topLevel(text);
  const slashes: number[] = [];
  for (let i = 0; i < text.length; i++) if (text[i] === "/" && top[i]) slashes.push(i);
  if (slashes.length !== 1) return null;
  const items = [trim([s, s + slashes[0]], raw), trim([s + slashes[0] + 1, e], raw)].map((r) => (empty(r) ? null : parseItem(raw, r)));
  if (items.some((x) => !x || !x.note || x.ipa || x.alt || x.zh)) return null;
  return items.map((x) => ({ fr: x!.fr, note: x!.note! }));
}

/** Cut [s, e) at top-level characters of `ends` (each piece keeps its end mark). */
function cutAt(raw: string, [s, e]: Range, ends: Set<string>): Range[] {
  const text = raw.slice(s, e);
  const top = topLevel(text);
  const out: Range[] = [];
  let at = 0;
  for (let i = 0; i < text.length; i++)
    if (top[i] && ends.has(text[i])) {
      out.push([s + at, s + i + 1]);
      at = i + 1;
    }
  if (at < text.length) out.push([s + at, e]);
  return out.map((r) => trim(r, raw)).filter((r) => !empty(r));
}

/**
 * A list cut at its one top-level « —— »: a whole French list before it and French examples after it (with a
 * Chinese tail or not), or null (the clause is then read as before: the dash never sits inside an example).
 */
function dashedLists(raw: string, [s, e]: Range): { before: Item[]; after: { items: Item[]; tail: Range | null } } | null {
  const text = raw.slice(s, e);
  const top = topLevel(text);
  const dashes: number[] = [];
  for (let i = 0; i + 1 < text.length; i++) if (top[i] && top[i + 1] && text.startsWith("——", i)) dashes.push(i);
  if (dashes.length !== 1) return null;
  const left = trim([s, s + dashes[0]], raw);
  const right = trim([s + dashes[0] + 2, e], raw);
  if (empty(left) || empty(right)) return null;
  const before = examplesAt(raw, left, true);
  const after = before ? examplesAt(raw, right, false) : null;
  return before && after ? { before: before.items, after } : null;
}

/** One clause (ends with « ； », « 。 » … or not at all): rule text, French examples after its colon or in its bracket. */
function clausePieces(raw: string, at: Range): Piece[] {
  const [s, e] = at;
  const endMark = LAYOUT_END.has(raw[e - 1]) ? 1 : 0;
  const body: Range = trim([s, e - endMark], raw);
  const text = raw.slice(body[0], body[1]);
  const top = topLevel(text);
  // a pair of right forms, each with its own note: « un grand homme（伟人）/ un homme grand（高个子） »
  const pair = contrastAt(raw, body);
  if (pair) return [{ kind: "contrast", items: pair }];
  // a clause that is a French list on its own (« au héros、au hasard、aux Halles »)
  const whole = examplesAt(raw, body, true);
  if (whole) return [{ kind: "examples", items: whole.items }];
  // French after the last top-level colon
  let colon = -1;
  for (let i = text.length - 1; i >= 0; i--)
    if (top[i] && text[i] === "：") {
      colon = i;
      break;
    }
  if (colon >= 0) {
    const list = trim([body[0] + colon + 1, body[1]], raw);
    const lead = trim([s, body[0] + colon + 1], raw);
    const pairAfter = empty(list) ? null : contrastAt(raw, list);
    if (pairAfter) return [{ kind: "rule", at: lead }, { kind: "contrast", items: pairAfter }];
    // « verbes：a、b、c——Exemple 1（说明）、Exemple 2 »: the verbs and the examples after « —— » are two lists
    const dashed = empty(list) ? null : dashedLists(raw, list);
    if (dashed) {
      const out: Piece[] = [];
      if (HAN.test(raw.slice(lead[0], lead[1])) || LATIN.test(raw.slice(lead[0], lead[1]))) out.push({ kind: "rule", at: lead });
      out.push({ kind: "examples", items: dashed.before }, { kind: "examples", items: dashed.after.items, apart: true });
      if (dashed.after.tail) out.push({ kind: "rule", at: [dashed.after.tail[0], e] });
      return out;
    }
    const found = empty(list) ? null : examplesAt(raw, list, false);
    if (found) {
      const out: Piece[] = [];
      if (HAN.test(raw.slice(lead[0], lead[1])) || LATIN.test(raw.slice(lead[0], lead[1]))) out.push({ kind: "rule", at: lead });
      out.push({ kind: "examples", items: found.items });
      if (found.tail) out.push({ kind: "rule", at: [found.tail[0], e] });
      return out;
    }
  }
  // French in a closing bracket: « …泛指一整类事物（J'aime les chats = 我喜欢猫） »
  const open = closingBracketOpen(text);
  if (open > 0) {
    const before = trim([body[0], body[0] + open], raw);
    const inner = trim([body[0] + open + 1, body[1] - 1], raw);
    // never the term of a formula: « 背景（imparfait）+ quand + 事件（passé composé） »
    const lastPart = raw.slice(before[0], before[1]).split(/[，；：]/u).pop() ?? "";
    const formula = lastPart.includes("+");
    const found = !formula && !empty(before) && !empty(inner) && HAN.test(raw.slice(before[0], before[1])) ? examplesAt(raw, inner, true) : null;
    if (found) return [{ kind: "rule", at: before }, { kind: "examples", items: found.items }];
  }
  return [{ kind: "rule", at }];
}

/** A note that opens with its own label: « 注意：… », « 判断方法：… » (the label is the text's own). */
function notePiece(raw: string, at: Range): Piece | null {
  const text = raw.slice(at[0], at[1]);
  const colon = text.indexOf("：");
  if (colon <= 0) return null;
  const label = trim([at[0], at[0] + colon], raw);
  const rest = trim([at[0] + colon + 1, at[1]], raw);
  if (empty(rest)) return null;
  const name = raw.slice(label[0], label[1]);
  for (const [re, tone] of NOTE_LABELS) if (re.test(name)) return { kind: "note", tone, label, text: rest };
  return null;
}

/** Stage B: the blocks of a step body or paragraph, in reading order (neighbouring rule text joined). */
function bodyPieces(raw: string, at: Range): Piece[] {
  const out: Piece[] = [];
  for (const sentence of cutAt(raw, at, SENTENCE_END)) {
    const note = notePiece(raw, sentence);
    if (note) {
      out.push(note);
      continue;
    }
    for (const clause of cutAt(raw, sentence, CLAUSE_END)) out.push(...clausePieces(raw, clause));
  }
  // neighbouring rule text is one block (the slice between them is the text's own); neighbouring example lists too
  const merged: Piece[] = [];
  for (const p of out) {
    const last = merged[merged.length - 1];
    if (p.kind === "rule" && last?.kind === "rule") last.at = [last.at[0], p.at[1]];
    else if (p.kind === "examples" && last?.kind === "examples" && !p.apart) last.items = [...last.items, ...p.items];
    else merged.push(p.kind === "rule" ? { kind: "rule", at: [...p.at] } : p.kind === "examples" ? { ...p, items: [...p.items] } : p);
  }
  // a contrast « A ↔ B » without a note of its own stays a pair of French on one line each (never a made-up note)
  for (const p of merged) if (p.kind === "examples" && p.items.some((x) => raw.slice(x.fr[0], x.fr[1]).includes("↔"))) p.lines = true;
  return merged;
}

interface RawSection {
  group?: Range;
  title?: Range;
  numbered: boolean;
  pieces: Piece[];
}

/** A short step title before the first top-level colon of a step (as RuleBody's sub-heads), or null. */
function stepTitle(raw: string, at: Range): { title: Range; rest: Range } | null {
  const text = raw.slice(at[0], at[1]);
  const top = topLevel(text);
  let colon = -1;
  for (let i = 0; i < text.length && colon < 0; i++) if (text[i] === "：" && top[i]) colon = i;
  if (colon <= 0) return null;
  const title = trim([at[0], at[0] + colon], raw);
  const rest = trim([at[0] + colon + 1, at[1]], raw);
  if (empty(title) || empty(rest)) return null;
  const plain = stripGrammarMarks(raw.slice(title[0], title[1]));
  if ([...plain].length > TITLE_MAX || /[。？！；?!;]/u.test(plain)) return null;
  return { title, rest };
}

/** A group title: a short text with no sentence mark, without its closing colon or dash. */
function groupTitle(raw: string, at: Range): Range | null {
  let [s, e] = trim(at, raw);
  while (e > s && /[：:—\s]/u.test(raw[e - 1])) e--;
  if (e <= s) return null;
  const plain = stripGrammarMarks(raw.slice(s, e));
  if ([...plain].length > TITLE_MAX || /[。？！；?!;，、]/u.test(plain)) return null;
  return [s, e];
}

/** Cut a text before a group into what comes first (lead or paragraph) and the group's title. */
function splitBeforeGroup(raw: string, at: Range): { before: Range | null; title: Range | null } {
  const [s, e] = trim(at, raw);
  const text = raw.slice(s, e);
  const top = topLevel(text);
  for (let i = text.length - 1; i >= 0; i--)
    if (top[i] && GROUP_CUT.has(text[i])) return { before: trim([s, s + i + 1], raw), title: groupTitle(raw, [s + i + 1, e]) };
  return { before: null, title: groupTitle(raw, [s, e]) };
}

/** The lines of a text (cut at « \n » outside the marks), trimmed, empty ones left out. */
function lines(raw: string): Range[] {
  const inside = insideMarks(raw);
  const out: Range[] = [];
  let at = 0;
  for (let i = 0; i <= raw.length; i++)
    if (i === raw.length || (raw[i] === "\n" && !inside[i])) {
      const r = trim([at, i], raw);
      if (!empty(r)) out.push(r);
      at = i + 1;
    }
  return out;
}

/**
 * The structure of a rule text with the range of every leaf, in the order the page shows them; null when the rule
 * keeps its plain-text layout.
 */
export function structureRuleTextWithSpans(raw: string): (DerivedStructure & { spans: LeafSpan[] }) | null {
  if (!raw.trim()) return null;
  type Group = { line: number; starts: number[]; end: number };
  const ls = lines(raw);
  // every step group of every line, with absolute offsets
  const perLine: { at: Range; groups: Group[] }[] = ls.map((at, line) => {
    const groups = stepStarts(raw.slice(at[0], at[1])).map((g) => ({ line, starts: g.map((x) => at[0] + x), end: at[1] }));
    groups.forEach((g, k) => {
      if (k + 1 < groups.length) g.end = groups[k + 1].starts[0];
    });
    return { at, groups };
  });
  const groupCount = perLine.reduce((n, l) => n + l.groups.length, 0);
  let lead: Range | undefined;
  const sections: RawSection[] = [];
  const plain = (at: Range) => {
    const r = trim(at, raw);
    if (!empty(r)) sections.push({ numbered: false, pieces: bodyPieces(raw, r) });
  };
  for (const [li, { at, groups }] of perLine.entries()) {
    if (!groups.length) {
      plain(at);
      continue;
    }
    // the text before the first group of the line, then each group (its title cut from what comes before it)
    let before: Range = [at[0], groups[0].starts[0]];
    for (const [gi, g] of groups.entries()) {
      let title: Range | null = null;
      if (groupCount > 1) {
        const cut = splitBeforeGroup(raw, before);
        if (!cut.title) return null; // two groups need a title each
        title = cut.title;
        if (cut.before) {
          if (li === 0 && gi === 0) lead = cut.before;
          else plain(cut.before);
        }
      } else {
        const b = trim(before, raw);
        if (!empty(b)) {
          if (li === 0) lead = b;
          else plain(b);
        }
      }
      g.starts.forEach((st, k) => {
        let end = k + 1 < g.starts.length ? g.starts[k + 1] : g.end;
        // the last step of a group that another group follows in the same line: its tail is the next group's title
        if (k + 1 === g.starts.length && gi + 1 < groups.length) {
          const text = raw.slice(st + 1, end);
          const top = topLevel(text);
          let cut = -1;
          for (let i = text.length - 1; i >= 0; i--)
            if (top[i] && GROUP_CUT.has(text[i])) {
              cut = i;
              break;
            }
          before = cut >= 0 ? [st + 1 + cut + 1, end] : [end, end];
          end = cut >= 0 ? st + 1 + cut + 1 : end;
        }
        const body = trim([st + 1, end], raw);
        if (empty(body)) return;
        const head = stepTitle(raw, body);
        sections.push({ ...(title ? { group: title } : {}), ...(head ? { title: head.title } : {}), numbered: true, pieces: bodyPieces(raw, head ? head.rest : body) });
      });
    }
  }
  if (!sections.length) return null;
  // worth it only with steps, several paragraphs with blocks, or a block other than plain text
  let gain = sections.some((s) => s.numbered) || sections.some((s) => s.pieces.some((p) => p.kind !== "rule"));
  // a long one-line explanation without steps or blocks: one paragraph per sentence (each keeps its end mark)
  if (!gain && ls.length === 1 && !groupCount && [...raw].length > LONG_PLAIN) {
    const sentences = cutAt(raw, ls[0], SENTENCE_END);
    if (sentences.length >= 2) {
      sections.splice(0, sections.length, ...sentences.map((at): RawSection => ({ numbered: false, pieces: [{ kind: "rule", at }] })));
      gain = true;
    }
  }
  if (!gain) return null;
  if (sections.some((s) => !s.pieces.length)) return null;
  return emit(raw, lead, sections);
}

/** The structure and its leaf ranges, in the order the page shows them (RuleSections). */
function emit(raw: string, lead: Range | undefined, raws: RawSection[]): DerivedStructure & { spans: LeafSpan[] } {
  const spans: LeafSpan[] = [];
  const leaf = ([s, e]: Range, what: string) => {
    spans.push({ start: s, end: e, what });
    return raw.slice(s, e);
  };
  const out: DerivedStructure & { spans: LeafSpan[] } = { sections: [], spans };
  if (lead) out.lead = leaf(lead, "lead");
  let prevGroup: string | undefined;
  raws.forEach((r, i) => {
    const sec: GrammarRuleSection = { blocks: [] };
    if (r.group) {
      const g = raw.slice(r.group[0], r.group[1]);
      // the page shows a group title once, before its first section
      sec.group = i === 0 || g !== prevGroup ? leaf(r.group, "group") : g;
    }
    prevGroup = sec.group;
    if (r.title) sec.title = leaf(r.title, "title");
    if (!r.numbered) sec.numbered = false;
    for (const p of r.pieces) {
      let b: GrammarRuleBlock;
      switch (p.kind) {
        case "rule":
          b = { kind: "rule", text: leaf(p.at, "rule") };
          break;
        case "note":
          b = { kind: "note", tone: p.tone, label: leaf(p.label, "note-label"), text: leaf(p.text, "note-text") };
          break;
        case "contrast":
          b = { kind: "contrast", items: p.items.map((x) => ({ fr: leaf(x.fr, "contrast-fr"), note: leaf(x.note, "contrast-note") })) };
          break;
        case "examples":
          b = {
            kind: "examples",
            ...(p.lines ? { layout: "lines" as const } : {}),
            items: p.items.map((x) => {
              const fr = leaf(x.fr, "fr");
              if (!x.ipa && !x.alt && !x.zh && !x.note) return fr;
              const o: GrammarSpecimen = { fr };
              if (x.ipa) o.ipa = leaf(x.ipa, "ipa");
              if (x.alt) o.alt = leaf(x.alt, "alt");
              if (x.zh) o.zh = leaf(x.zh, "zh");
              if (x.note) o.note = leaf(x.note, "note");
              return o;
            }),
          };
          break;
      }
      sec.blocks.push(b);
    }
    // key order as the hand-written sections: group, title, numbered, blocks
    const ordered: GrammarRuleSection = { ...(sec.group !== undefined ? { group: sec.group } : {}), ...(sec.title !== undefined ? { title: sec.title } : {}), ...(sec.numbered === false ? { numbered: false } : {}), blocks: sec.blocks };
    out.sections.push(ordered);
  });
  return out;
}

/** The structure of a rule text (lead + sections), or null when it keeps the plain-text layout. */
export function structureRuleText(raw: string): DerivedStructure | null {
  const s = structureRuleTextWithSpans(raw);
  if (!s) return null;
  return s.lead !== undefined ? { lead: s.lead, sections: s.sections } : { sections: s.sections };
}

export { CIRCLED };

/** What the build keeps of a rule: its text, and lead + sections when it has them. */
export interface RuleShape {
  text: string;
  lead?: string;
  sections?: GrammarRuleSection[];
}

/**
 * Why a rule breaks the two-source contract, or null. A hand-written structure is the source of its text
 * (text === projectRuleText(lead, sections)); a derived one is cut out of its text (lead + sections ===
 * structureRuleText(text), every leaf a slice). `project` is projectRuleText (passed in: no cycle with sections.ts).
 */
export function ruleContract(
  r: RuleShape,
  handWritten: boolean,
  project: (lead: string | undefined, sections: readonly GrammarRuleSection[]) => string,
  same: (a: unknown, b: unknown) => boolean,
): string | null {
  if (!r.sections) return r.lead !== undefined ? "lead needs sections" : null;
  if (handWritten) return r.text === project(r.lead, r.sections) ? null : "text is not the projection of lead + sections";
  const derived = structureRuleText(r.text);
  if (!derived) return "sections given, but the text derives no structure";
  return same({ lead: r.lead, sections: r.sections }, derived) ? null : "lead + sections are not the structure derived from the text";
}
