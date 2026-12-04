/* The text layout of a rule (no React): where its steps ① ② …, lead-ins and paragraphs are. Used by the plain-text
 * path of RuleBody (src/pages/grammar/RichGrammar.tsx) and, for the position-keeping scans only (insideMarks,
 * topLevel, stepStarts), by the build-time structure compiler (scripts/grammar/structure-rules.ts). */
import { stripGrammarMarks } from "./grammar-marks";

const MARK_SPAN = /\{[vpcak]:[^{}]+\}/g;
export const CIRCLED = "①②③④⑤⑥⑦⑧";
const OPENERS: Record<string, string> = { "（": "）", "(": ")", "«": "»", "「": "」" };
const CLOSERS = new Set(Object.values(OPENERS));
/** Which characters of a text sit inside a {x:…} mark (never split or read a colon there). */
export function insideMarks(text: string): boolean[] {
  const inside = new Array<boolean>(text.length).fill(false);
  for (const m of text.matchAll(MARK_SPAN)) for (let i = m.index!; i < m.index! + m[0].length; i++) inside[i] = true;
  return inside;
}
/**
 * Which characters of a text are « at top level »: outside every {x:…} mark, bracket （…） (…) and quote « … » 「…」.
 * The opening and closing characters themselves are not top level.
 */
export function topLevel(text: string): boolean[] {
  const inside = insideMarks(text);
  const top = new Array<boolean>(text.length).fill(false);
  let depth = 0;
  for (let i = 0; i < text.length; i++) {
    if (inside[i]) continue;
    const ch = text[i];
    if (OPENERS[ch]) depth++;
    else if (CLOSERS.has(ch)) depth = Math.max(0, depth - 1);
    else top[i] = depth === 0;
  }
  return top;
}
/** Split a text at every character that passes `test` outside a mark; the separators are dropped. */
export function splitOutside(text: string, test: (ch: string) => boolean): string[] {
  const inside = insideMarks(text);
  const parts: string[] = [];
  let at = 0;
  for (let i = 0; i < text.length; i++)
    if (!inside[i] && test(text[i])) {
      parts.push(text.slice(at, i));
      at = i + 1;
    }
  parts.push(text.slice(at));
  return parts;
}
/**
 * A short lead-in before the first full-width colon at top level (« 补音 -t-：… »): at most `max` characters,
 * no sentence punctuation. A colon inside {v:…}, a bracket or a quote is never one.
 */
export function splitLeadLabel(text: string, max: number): { label: string; rest: string } | null {
  const top = topLevel(text);
  let at = -1;
  for (let i = 0; i < text.length; i++)
    if (top[i] && text[i] === "：") {
      at = i;
      break;
    }
  if (at <= 0) return null;
  const label = text.slice(0, at).trim();
  const rest = text.slice(at + 1).trim();
  if (!label || !rest) return null;
  const plain = stripGrammarMarks(label);
  if (plain.length > max || /[。？！；?!;]/.test(plain)) return null;
  return { label, rest };
}
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ").trim();
/** A lead-in keeps its colon (« 介词 à 后面跟定冠词时： »); a lead-in dash « —— » becomes one. */
const tidyLead = (s: string) => oneLine(s).replace(/\s*——\s*$/u, "：");
/** Every step ends the same way: a trailing ； , 、 becomes 。, and a step without end punctuation gets one. */
function tidyStep(s: string): string {
  const t = oneLine(s).replace(/[；;，,、\s]+$/u, "");
  if (!t) return t;
  return /[。！？!?.…）)]$/u.test(stripGrammarMarks(t)) ? t : `${t}。`;
}

/** Characters after which a circled number may start a step: start of text, an end or clause mark, a colon. */
export const STEP_BEFORE = new Set(["：", ":", "。", "；", ";", "！", "!", "？", "?"]);
/** Where a group title before a second ① list starts: after the last sentence or clause end of the step. */
export const GROUP_CUT = new Set(["。", "；", ";", "！", "!", "？", "?"]);

/**
 * The step starts of one block: circled numbers at top level, at the start of the block or after an end, clause
 * or colon mark (or a lead-in dash « —— »), counting ① ② ③ … without a gap. A new ① starts a new group; a group
 * needs two steps. Anything else (« 不要和 ③ 混为一谈 », « ① … → ② … », « （③④⑤） ») is a cross-reference.
 */
export function stepStarts(block: string): number[][] {
  const top = topLevel(block);
  const groups: number[][] = [];
  let expected = 1;
  for (let i = 0; i < block.length; i++) {
    const n = CIRCLED.indexOf(block[i]) + 1;
    if (!n || !top[i]) continue;
    let j = i - 1;
    while (j >= 0 && /\s/u.test(block[j])) j--;
    const okBefore = j < 0 || STEP_BEFORE.has(block[j]) || (block[j] === "—" && block[j - 1] === "—");
    if (!okBefore) continue;
    if (n === 1) {
      groups.push([i]);
      expected = 2;
    } else if (n === expected && groups.length) {
      groups[groups.length - 1].push(i);
      expected++;
    }
  }
  return groups.filter((g) => g.length >= 2);
}

export type RuleBlock = { kind: "para"; text: string } | { kind: "lead"; text: string } | { kind: "steps"; steps: string[] };

/** Cut a step's trailing group title (« …。复合过去时： ») off at its last top-level sentence or clause end. */
export function cutGroupTitle(step: string): { step: string; title: string } {
  const top = topLevel(step);
  for (let i = step.length - 1; i >= 0; i--)
    if (top[i] && GROUP_CUT.has(step[i])) {
      const title = step.slice(i + 1).trim();
      return title ? { step: step.slice(0, i + 1), title } : { step, title: "" };
    }
  return { step, title: "" };
}

/** One block of a rule text (no line break): a paragraph, or lead-ins and numbered step lists. */
function blockParts(block: string): RuleBlock[] {
  const groups = stepStarts(block);
  if (!groups.length) return [{ kind: "para", text: oneLine(block) }];
  const out: RuleBlock[] = [];
  const lead = tidyLead(block.slice(0, groups[0][0]));
  if (lead) out.push({ kind: "lead", text: lead });
  groups.forEach((starts, g) => {
    const end = g + 1 < groups.length ? groups[g + 1][0] : block.length;
    const raw = starts.map((s, k) => block.slice(s + 1, k + 1 < starts.length ? starts[k + 1] : end));
    let title = "";
    if (g + 1 < groups.length) {
      const cut = cutGroupTitle(raw[raw.length - 1]);
      raw[raw.length - 1] = cut.step;
      title = tidyLead(cut.title);
    }
    out.push({ kind: "steps", steps: raw.map(tidyStep).filter(Boolean) });
    if (title) out.push({ kind: "lead", text: title });
  });
  return out;
}

/**
 * The blocks of a rule text: each line (\n outside the marks) is its own block — a paragraph, or an optional
 * lead-in followed by numbered steps (① ② …, possibly two groups each counted from ①).
 */
export function ruleBodyParts(text: string): RuleBlock[] {
  const blocks = splitOutside(text, (ch) => ch === "\n")
    .map((x) => x.trim())
    .filter(Boolean)
    .flatMap(blockParts);
  return blocks.length ? blocks : [{ kind: "para", text }];
}
