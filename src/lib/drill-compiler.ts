/**
 * Deterministic drill compiler: the learner (or the AI) writes a drill the human way — a sentence with one
 * `[answer]` gap, a wrong sentence and its correction, a sentence to put in order, a rewrite — and this turns it
 * into a stored Drill (lib/grammar.ts) with exact UTF-16 spans, and back (decompileDrillToDraft), losslessly.
 *
 * Nothing here guesses: a draft that cannot be compiled exactly is rejected with a reason in Chinese.
 * Light (no lib/grammar.ts at runtime), so forms and AI tasks can share it.
 */
import { minimalFixSpan } from "./fix-span";
import { sanitizeRichMarkText, stripGrammarMarks } from "./grammar-marks";
import type { ChoiceDrill, Drill, FixDrill, OrderDrill, TransformDrill, TypeDrill } from "./grammar";
import { normDrillText, sanitizeDrill } from "./study-items-schema";

export { sanitizeRichMarkText };

export type Compiled<T> = { ok: true; value: T } | { ok: false; error: string };
const fail = (error: string): { ok: false; error: string } => ({ ok: false, error });

/** Shared fields of every draft (hint, explanation, translation, the tag it trains). */
export interface DraftMeta {
  /** Chinese of the sentence. */
  z?: string;
  /** Hint shown with the question. */
  h?: string;
  /** Why: shown after answering. */
  y?: string;
  /** What it trains: "r0" (a rule), "t1" (a trap). */
  g?: string;
  /** Atlas entry the sentence comes from (kept as is). */
  w?: string;
}

export interface ChoiceDraft extends DraftMeta {
  k: "c";
  /** The sentence with exactly one [answer]. */
  marked: string;
  /** Options; the answer is added when missing. 2–4 in all. */
  options: string[];
  /** Why a wrong option is wrong, by option. */
  e?: Record<string, string>;
}

export interface TypeDraft extends DraftMeta {
  k: "t";
  marked: string;
  /** Other accepted answers. */
  alts?: string[];
}

export interface FixDraft extends DraftMeta {
  k: "f";
  /** The sentence as shown; may mark the span to underline with [ ]. */
  wrong: string;
  /** The corrected sentence; the same as `wrong` (without brackets) when the underlined part is right. */
  right: string;
  /** Other accepted corrections of the underlined part. */
  alts?: string[];
}

export interface OrderDraft extends DraftMeta {
  k: "o";
  /** The sentence in the right order. */
  sentence: string;
  /** The words, when the learner chose them (otherwise split from the sentence). */
  tokens?: string[];
  /** Final punctuation ("." " ?"); taken from the sentence when left out. */
  p?: string;
  /** Other right orders. */
  alts?: string[][];
  /** Only `tokens` and `alts` are right (default true: no moving of time adverbs). */
  strict?: boolean;
}

export interface TransformDraft extends DraftMeta {
  k: "x";
  /** The sentence given. */
  q: string;
  /** The reference answer. */
  answer: string;
  alts?: string[];
}

export type DrillDraft = ChoiceDraft | TypeDraft | FixDraft | OrderDraft | TransformDraft;

/* ---------- [answer] gaps ---------- */

/** NFC, apostrophes as ', marks stripped (broken braces removed), single spaces. */
export function cleanDrillSentence(raw: string): string {
  return normDrillText(stripGrammarMarks(sanitizeRichMarkText(raw ?? "", 2000)).replace(/[{}]/g, ""));
}

export interface ClozeParts {
  /** The sentence without brackets. */
  s: string;
  b: [number, number];
  answer: string;
}

/**
 * A sentence with exactly one non-empty `[answer]` → the plain sentence and the answer's UTF-16 span in it.
 * Rejects no gap, several gaps, an empty gap and nested brackets.
 */
export function compileBracketCloze(markedFr: string): Compiled<ClozeParts> {
  const text = cleanDrillSentence(markedFr);
  if (!text) return fail("句子是空的");
  const opens: number[] = [];
  const closes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "[") opens.push(i);
    else if (text[i] === "]") closes.push(i);
  }
  if (!opens.length && !closes.length) return fail("要用 [ ] 标出答案，例如：Je pense [qu']il viendra.");
  if (opens.length > 1 || closes.length > 1) {
    const nested = opens.length > 1 && closes.length >= 1 && opens[1] < closes[0];
    return fail(nested ? "[ ] 不能嵌套" : "只能有一处 [ ] 挖空");
  }
  if (opens.length !== 1 || closes.length !== 1 || closes[0] < opens[0]) return fail("[ ] 括号不成对");
  const before = text.slice(0, opens[0]);
  const inner = text.slice(opens[0] + 1, closes[0]);
  const after = text.slice(closes[0] + 1);
  const answer = inner.trim();
  if (!answer) return fail("[ ] 里要写出答案");
  // spaces typed inside the brackets belong to the sentence, never to the answer
  const lead = inner.length - inner.trimStart().length > 0 && before && !/\s$/.test(before) ? " " : "";
  const trail = inner.length - inner.trimEnd().length > 0 && after && !/^\s/.test(after) ? " " : "";
  const pre = before + lead;
  const s = pre + answer + trail + after;
  const b: [number, number] = [pre.length, pre.length + answer.length];
  if (s.slice(b[0], b[1]) !== answer) return fail("内部错误：挖空位置不一致");
  return { ok: true, value: { s, b, answer } };
}

/** The sentence with [ ] around a span (inverse of compileBracketCloze). */
export const markSpan = (s: string, b: readonly [number, number]) => `${s.slice(0, b[0])}[${s.slice(b[0], b[1])}]${s.slice(b[1])}`;

/* ---------- shared ---------- */

const metaOf = (d: DraftMeta) => {
  const out: { z: string; h: string; y: string; g?: string; w?: string } = {
    z: normDrillText(d.z ?? "").slice(0, 400),
    h: sanitizeRichMarkText(d.h ?? "", 200),
    y: sanitizeRichMarkText(d.y ?? "", 600),
  };
  if (d.g && /^(?:[rt]\d{1,2}|essay)$/.test(d.g)) out.g = d.g;
  if (d.w) out.w = d.w;
  return out;
};

const dedupe = (xs: readonly string[]) => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const x of xs) {
    if (!x || seen.has(x)) continue;
    seen.add(x);
    out.push(x);
  }
  return out;
};

/** Run the stored-data sanitizer on the result: the compiler never produces what the store would refuse. */
function finish<T extends Drill>(d: T): Compiled<T> {
  const checked = sanitizeDrill(d);
  if (!checked) return fail("题目不完整（请检查句子、答案和选项）");
  return { ok: true, value: checked as T };
}

/* ---------- the five kinds ---------- */

export function compileChoiceDrill(d: Omit<ChoiceDraft, "k">): Compiled<ChoiceDrill> {
  const gap = compileBracketCloze(d.marked);
  if (!gap.ok) return gap;
  const { s, b, answer } = gap.value;
  const opts = dedupe((d.options ?? []).map((o) => normDrillText(o)));
  const distractors = opts.filter((o) => o !== answer);
  if (!distractors.length) return fail("选择题至少要有一个干扰项");
  const given = opts.includes(answer) ? opts : [answer, ...opts];
  const o = given.filter((x) => x === answer || distractors.slice(0, 3).includes(x));
  if (o.length < 2 || o.length > 4) return fail("选择题要有 2～4 个选项");
  const drill: ChoiceDrill = { ...metaOf(d), k: "c", s, b, o };
  if (d.e) {
    const e: Record<string, string> = {};
    for (const [opt, why] of Object.entries(d.e)) {
      const key = normDrillText(opt);
      const text = sanitizeRichMarkText(why, 300);
      if (key !== answer && o.includes(key) && text) e[key] = text;
    }
    if (Object.keys(e).length) drill.e = e;
  }
  return finish(drill);
}

export function compileTypeDrill(d: Omit<TypeDraft, "k">): Compiled<TypeDrill> {
  const gap = compileBracketCloze(d.marked);
  if (!gap.ok) return gap;
  const { s, b, answer } = gap.value;
  const a = dedupe([answer, ...(d.alts ?? []).map(normDrillText)]).slice(0, 8);
  return finish({ ...metaOf(d), k: "t", s, b, a });
}

/**
 * Fix drill. With a [span] in `wrong`, that span is underlined and the correction is what `right` has in its place
 * (the same sentence when the span is right). Otherwise the smallest whole-word difference is underlined
 * (minimalFixSpan) and put back to check that it gives `right` exactly.
 */
export function compileFixDrill(d: Omit<FixDraft, "k">): Compiled<FixDrill> {
  const right = cleanDrillSentence(d.right ?? "");
  const alts = (d.alts ?? []).map(normDrillText).filter(Boolean);
  const rawWrong = d.wrong ?? "";
  if (/[[\]]/.test(rawWrong)) {
    const gap = compileBracketCloze(rawWrong);
    if (!gap.ok) return gap;
    const { s, b } = gap.value;
    const target = right || s;
    if (target === s) return finish({ ...metaOf(d), k: "f", s, b, r: [] });
    const pre = s.slice(0, b[0]);
    const post = s.slice(b[1]);
    if (!target.startsWith(pre) || !target.endsWith(post) || target.length < pre.length + post.length)
      return fail("改正后的句子只能改动 [ ] 里的部分");
    const r0 = target.slice(pre.length, target.length - post.length).trim();
    if (!r0) return fail("改正后的句子不能只是删掉 [ ] 里的内容");
    if (pre + r0 + post !== target) return fail("改正后的句子和 [ ] 的位置对不上");
    return finish({ ...metaOf(d), k: "f", s, b, r: dedupe([r0, ...alts]).slice(0, 6) });
  }
  const wrong = cleanDrillSentence(rawWrong);
  if (!wrong) return fail("错句是空的");
  if (!right) return fail("要写出改正后的句子");
  if (wrong === right) return fail("这句没有错：请用 [ ] 标出要判断的部分");
  const span = minimalFixSpan(wrong, right);
  const b = span.b;
  const r0 = span.r.trim();
  if (!(b[0] >= 0 && b[0] < b[1] && b[1] <= wrong.length) || !r0) return fail("找不到要改的部分，请用 [ ] 标出");
  if (wrong.slice(0, b[0]) + r0 + wrong.slice(b[1]) !== right) {
    return fail("改正后的句子无法由一处改动得到，请用 [ ] 标出要改的部分");
  }
  return finish({ ...metaOf(d), k: "f", s: wrong, b, r: dedupe([r0, ...alts]).slice(0, 6) });
}

const COMMON_FIRST = new Set(
  "je j' tu il elle on nous vous ils elles le la les l' un une des du de d' ce c' cet cette ces mon ma mes ton ta tes son sa ses notre nos votre vos leur leurs si s' quand que qu' qui quoi où pourquoi comment combien est-ce ne n' il y a en y moi toi lui eux bien même tout tous toutes chaque aucun aucune personne rien dès depuis pendant après avant hier demain aujourd'hui parce puisque lorsque lorsqu' bien sans pour malgré selon voici voilà".split(" "),
);
const CLITIC_TAIL = /^(.+?)(-t-(?:il|elle|on|ils|elles)|-(?:je|tu|il|elle|on|nous|vous|ils|elles|le|la|les|lui|leur|moi|toi|en|y|ce))$/i;

/** Words of an order drill: elisions (l', qu') and hyphenated clitics (-tu, -t-il) apart, commas as their own word. */
export function splitOrderTokens(sentence: string): { tokens: string[]; p: string } {
  const text = cleanDrillSentence(sentence);
  const m = /\s?[.!?…]{1,3}$/.exec(text);
  const p = m ? m[0] : "";
  const body = m ? text.slice(0, m.index) : text;
  const tokens: string[] = [];
  for (const raw of body.split(" ")) {
    if (!raw) continue;
    let w = raw;
    let comma = false;
    if (w.endsWith(",") && w.length > 1) {
      w = w.slice(0, -1);
      comma = true;
    }
    const parts: string[] = [];
    // split elisions, keeping the apostrophe on the first part (jusqu'à → jusqu' à, qu'il → qu' il)
    let rest = w;
    for (let el = /^([\p{L}]{1,8}')(\p{L}.*)$/u.exec(rest); el && !/^aujourd'hui$/i.test(rest); el = /^([\p{L}]{1,8}')(\p{L}.*)$/u.exec(rest)) {
      parts.push(el[1]);
      rest = el[2];
    }
    const cl = CLITIC_TAIL.exec(rest);
    if (cl && !/^(?:peut-être|rendez-vous|c'est-à-dire|vis-à-vis|après-midi|là-bas|au-dessus|au-dessous|celle-ci|celui-ci|ceux-ci|celles-ci|celle-là|celui-là|ceux-là|celles-là)$/i.test(rest)) {
      parts.push(cl[1], cl[2]);
    } else parts.push(rest);
    tokens.push(...parts);
    if (comma) tokens.push(",");
  }
  if (tokens.length && COMMON_FIRST.has(tokens[0].toLowerCase()) && tokens[0] !== tokens[0].toLowerCase() && !/^[A-ZÀ-Ý]{2,}$/.test(tokens[0]))
    tokens[0] = tokens[0][0].toLowerCase() + tokens[0].slice(1);
  return { tokens, p };
}

export function compileOrderDrill(d: Omit<OrderDraft, "k">): Compiled<OrderDrill> {
  const s = cleanDrillSentence(d.sentence ?? "");
  if (!s) return fail("句子是空的");
  const auto = splitOrderTokens(s);
  const tokens = d.tokens?.length ? d.tokens.map(normDrillText).filter(Boolean) : auto.tokens;
  const p = d.p !== undefined ? d.p : auto.p;
  if (tokens.length < 2) return fail("连词成句至少要有两个词");
  if (tokens.length > 30) return fail("连词成句最多 30 个词");
  const drill: OrderDrill = { ...metaOf(d), k: "o", s, t: tokens, p, ...(d.strict === false ? {} : { strict: true }) };
  if (d.alts?.length) drill.alts = d.alts.map((a) => a.map(normDrillText).filter(Boolean));
  return finish(drill);
}

export function compileTransformDrill(d: Omit<TransformDraft, "k">): Compiled<TransformDrill> {
  const q = cleanDrillSentence(d.q ?? "");
  const s = cleanDrillSentence(d.answer ?? "");
  if (!q) return fail("要给出原句");
  if (!s) return fail("要给出改写后的参考答案");
  if (q === s) return fail("参考答案和原句一样");
  const a = dedupe([s, ...(d.alts ?? []).map(cleanDrillSentence)]).slice(0, 8);
  return finish({ ...metaOf(d), k: "x", q, s, a });
}

/** Any draft → a stored drill. */
export function compileDrill(d: DrillDraft): Compiled<Drill> {
  switch (d?.k) {
    case "c":
      return compileChoiceDrill(d);
    case "t":
      return compileTypeDrill(d);
    case "f":
      return compileFixDrill(d);
    case "o":
      return compileOrderDrill(d);
    case "x":
      return compileTransformDrill(d);
    default:
      return fail("未知题型");
  }
}

/** Compile many drafts; the ones that fail come back with their place and reason (never silently dropped). */
export function compileDrills(drafts: readonly DrillDraft[]): { drills: Drill[]; errors: { index: number; error: string }[] } {
  const drills: Drill[] = [];
  const errors: { index: number; error: string }[] = [];
  drafts.forEach((d, index) => {
    const r = compileDrill(d);
    if (r.ok) drills.push(r.value);
    else errors.push({ index, error: r.error });
  });
  return { drills, errors };
}

const metaBack = (d: Drill): DraftMeta => ({
  ...(d.z ? { z: d.z } : {}),
  ...(d.h ? { h: d.h } : {}),
  ...(d.y ? { y: d.y } : {}),
  ...(d.g ? { g: d.g } : {}),
  ...(d.w ? { w: d.w } : {}),
});

/** A stored drill → the draft a form edits; compileDrill(decompileDrillToDraft(d)) gives d back. */
export function decompileDrillToDraft(d: Drill): DrillDraft {
  switch (d.k) {
    case "c":
      return { ...metaBack(d), k: "c", marked: markSpan(d.s, d.b), options: [...d.o], ...(d.e ? { e: { ...d.e } } : {}) };
    case "t": {
      const answer = d.s.slice(d.b[0], d.b[1]);
      return { ...metaBack(d), k: "t", marked: markSpan(d.s, d.b), alts: d.a.filter((x) => x !== answer) };
    }
    case "f": {
      const right = d.r.length ? d.s.slice(0, d.b[0]) + d.r[0] + d.s.slice(d.b[1]) : d.s;
      return { ...metaBack(d), k: "f", wrong: markSpan(d.s, d.b), right, alts: d.r.slice(1) };
    }
    case "o":
      return { ...metaBack(d), k: "o", sentence: d.s, tokens: [...d.t], p: d.p, strict: !!d.strict, ...(d.alts?.length ? { alts: d.alts.map((a) => [...a]) } : {}) };
    case "x":
      return { ...metaBack(d), k: "x", q: d.q, answer: d.s, alts: d.a.filter((x) => x !== d.s) };
  }
}
