/* Structured grammar typography: marked text ({v:…} {p:…} {c:…} {a:…} {k:…}), formulas, comparison tables,
 * and ✗ / ✓ pitfall cards. Marks are for reading only: speech, copying and search use stripGrammarMarks. */
import { Check, Target, X } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import {
  parseGrammarMarks,
  stripGrammarMarks,
  type GrammarMarkKind,
  type GrammarPitfall,
  type GrammarPoint,
  type GrammarTable,
} from "../../lib/grammar";
import { Speak } from "../../ui/Speak";

export const MARK_LABEL: Record<GrammarMarkKind, string> = {
  v: "动词变化",
  p: "介词",
  c: "代词",
  a: "配合",
  k: "引导词",
};
const MARK_ORDER: GrammarMarkKind[] = ["v", "p", "c", "a", "k"];

const HAS_MARK = /\{[vpcak]:[^{}]+\}/;
export const hasGrammarMarks = (s: string | undefined) => !!s && HAS_MARK.test(s);

/** Does the point's reading text use any structure mark (to show the colour legend)? */
export function pointHasMarks(p: GrammarPoint) {
  const texts = [
    p.intro,
    ...p.rules.flatMap((r) => [r.text, ...(r.formula ?? []), ...r.ex.flat()]),
    ...(p.tables ?? []).flatMap((t) => [...t.headers, ...t.rows.flat()]),
    ...(p.pitfalls ?? []).flatMap((x) => [x.wrong, x.right]),
  ];
  return texts.some(hasGrammarMarks);
}

function markNode(text: string, mark: GrammarMarkKind, affix: boolean | undefined, key: number) {
  return (
    <span key={key} className={`${affix ? "gm-affix" : "gm-pill"} gm-${mark}`} title={MARK_LABEL[mark]}>
      {text}
    </span>
  );
}

/** Marked text; plain parts can be passed through `plain` (to set operators of a formula apart). */
function renderMarked(text: string, plain: (s: string, key: number) => ReactNode = (s) => s) {
  return parseGrammarMarks(text).map((seg, i) =>
    seg.mark ? markNode(seg.text, seg.mark, seg.affix, i) : <Fragment key={i}>{plain(seg.text, i)}</Fragment>,
  );
}

/** Text with structure marks shown in colour (word endings underlined, whole words as soft pills). */
export function RichGrammarText({ text, lang, className }: { text: string; lang?: string; className?: string }) {
  if (!hasGrammarMarks(text)) {
    return lang || className ? (
      <span lang={lang} className={className}>
        {text}
      </span>
    ) : (
      <>{text}</>
    );
  }
  return (
    <span lang={lang} className={className}>
      {renderMarked(text)}
    </span>
  );
}

/* ---------- long explanations: steps ① ② …, paragraphs, short sub-heads ---------- */

const MARK_SPAN = /\{[vpcak]:[^{}]+\}/g;
const CIRCLED = "①②③④⑤⑥⑦⑧";
const OPENERS: Record<string, string> = { "（": "）", "(": ")", "«": "»", "「": "」" };
const CLOSERS = new Set(Object.values(OPENERS));
/** Which characters of a text sit inside a {x:…} mark (never split or read a colon there). */
function insideMarks(text: string): boolean[] {
  const inside = new Array<boolean>(text.length).fill(false);
  for (const m of text.matchAll(MARK_SPAN)) for (let i = m.index!; i < m.index! + m[0].length; i++) inside[i] = true;
  return inside;
}
/**
 * Which characters of a text are « at top level »: outside every {x:…} mark, bracket （…） (…) and quote « … » 「…」.
 * The opening and closing characters themselves are not top level.
 */
function topLevel(text: string): boolean[] {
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
function splitOutside(text: string, test: (ch: string) => boolean): string[] {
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
const STEP_BEFORE = new Set(["：", ":", "。", "；", ";", "！", "!", "？", "?"]);
/** Where a group title before a second ① list starts: after the last sentence or clause end of the step. */
const GROUP_CUT = new Set(["。", "；", ";", "！", "!", "？", "?"]);

/**
 * The step starts of one block: circled numbers at top level, at the start of the block or after an end, clause
 * or colon mark (or a lead-in dash « —— »), counting ① ② ③ … without a gap. A new ① starts a new group; a group
 * needs two steps. Anything else (« 不要和 ③ 混为一谈 », « ① … → ② … », « （③④⑤） ») is a cross-reference.
 */
function stepStarts(block: string): number[][] {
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
function cutGroupTitle(step: string): { step: string; title: string } {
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

/**
 * A rule's explanation, laid out for reading: numbered steps ① ② … become a list (each with its short sub-head
 * « label： » in bold), line breaks become paragraphs, anything else stays one paragraph. Never a list in a <p>.
 */
export function RuleBody({ text, compact }: { text: string; compact?: boolean }) {
  const blocks = ruleBodyParts(text);
  if (blocks.length === 1 && blocks[0].kind === "para" && !compact)
    return (
      <p className="gram-rule-text">
        <RichGrammarText text={blocks[0].text} />
      </p>
    );
  return (
    <div className={`gram-rule-body${compact ? " is-compact" : ""}`}>
      {blocks.map((b, i) =>
        b.kind === "steps" ? (
          // list-style: none drops the list role in Safari / VoiceOver: say it again
          <ol key={i} className="gram-rule-points" role="list">
            {b.steps.map((step, idx) => {
              const head = splitLeadLabel(step, 24);
              return (
                <li key={idx}>
                  <span className="gram-rule-step" aria-hidden="true">
                    {idx + 1}
                  </span>
                  <div className="gram-rule-point">
                    {head ? (
                      <>
                        <b className="gram-rule-subhead">
                          <RichGrammarText text={head.label} />：
                        </b>
                        <RichGrammarText text={head.rest} />
                      </>
                    ) : (
                      <RichGrammarText text={step} />
                    )}
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p key={i} className={b.kind === "lead" ? "gram-rule-lead-p" : "gram-rule-text"}>
            <RichGrammarText text={b.text} />
          </p>
        ),
      )}
    </div>
  );
}

/** One line of « 高频例外速记 »: a short lead-in before the first « ： » is set in bold. */
export function ExceptionItem({ text }: { text: string }) {
  const head = splitLeadLabel(text, 26);
  if (!head) return <RichGrammarText text={text} />;
  return (
    <>
      <b className="gram-exc-lead">
        <RichGrammarText text={head.label} />：
      </b>
      <RichGrammarText text={head.rest} />
    </>
  );
}

const OPERATOR = /(\s*(?:→|=>|\+|\/|=)\s*)/;
function withOperators(s: string, key: number) {
  return s.split(OPERATOR).map((part, i) =>
    OPERATOR.test(part) ? (
      <span key={`${key}-${i}`} className="gram-op">
        {part.trim()}
      </span>
    ) : (
      <Fragment key={`${key}-${i}`}>{part}</Fragment>
    ),
  );
}

/** Structure formulas, one per line: « sujet + {v:verbe} → … ». */
export function FormulaBlock({ formulas }: { formulas: readonly string[] }) {
  if (!formulas.length) return null;
  return (
    <div className="gram-formula" role="group" aria-label="结构公式">
      {formulas.map((f, i) => (
        <p key={i} className="gram-formula-line" aria-label={stripGrammarMarks(f)}>
          {renderMarked(f, withOperators)}
        </p>
      ))}
    </div>
  );
}

/** A comparison table that scrolls on its own on a narrow screen (never the page). */
export function GrammarTableView({ table, id }: { table: GrammarTable; id?: string }) {
  return (
    <figure className="gram-table" id={id}>
      <figcaption>
        <b>
          <RichGrammarText text={table.title} />
        </b>
        {table.caption && (
          <small>
            <RichGrammarText text={table.caption} />
          </small>
        )}
      </figcaption>
      <div className="gram-table-scroll" tabIndex={0} role="region" aria-label={stripGrammarMarks(table.title)}>
        <table>
          <thead>
            <tr>
              {table.headers.map((h, i) => (
                <th key={i} scope="col">
                  <RichGrammarText text={h} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, c) =>
                  c === 0 ? (
                    <th key={c} scope="row">
                      <RichGrammarText text={cell} />
                    </th>
                  ) : (
                    <td key={c}>
                      <RichGrammarText text={cell} />
                    </td>
                  ),
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.note && (
        <p className="gram-table-note">
          <RichGrammarText text={table.note} />
        </p>
      )}
    </figure>
  );
}

/** ✗ the usual mistake / ✓ the French way, with why; a pitfall with a tag can be drilled on its own. */
export function PitfallList({
  pitfalls,
  onDrillTag,
  canDrill,
}: {
  pitfalls: readonly GrammarPitfall[];
  onDrillTag?: (tag: string) => void;
  /** Whether a tag has drills to practise. */
  canDrill?: (tag: string) => boolean;
}) {
  if (!pitfalls.length) return null;
  return (
    <ul className="gram-pitfalls">
      {pitfalls.map((x, i) => (
        <li key={i} className="gram-pitfall">
          <p className="gram-pf-wrong">
            <span className="gram-pf-mark" aria-label="易错写法">
              <X size={14} strokeWidth={2.4} />
            </span>
            <s lang="fr">
              <RichGrammarText text={x.wrong} />
            </s>
          </p>
          <p className="gram-pf-right">
            <span className="gram-pf-mark" aria-label="地道法语">
              <Check size={14} strokeWidth={2.4} />
            </span>
            <span lang="fr">
              <RichGrammarText text={x.right} />
            </span>
            <Speak url={null} text={stripGrammarMarks(x.right)} size="sm" />
          </p>
          <p className="gram-pf-why">
            <RichGrammarText text={x.why} />
          </p>
          {x.tag && onDrillTag && (!canDrill || canDrill(x.tag)) && (
            <button type="button" className="btn btn-ghost btn-sm gram-pf-drill" onClick={() => onDrillTag(x.tag!)}>
              <Target size={14} /> 单练此易错点
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** The five colours of the marks, as a small key. */
export function MarkLegend() {
  return (
    <p className="gram-legend" aria-label="结构高亮图例">
      {MARK_ORDER.map((k) => (
        <span key={k} className={`gm-pill gm-${k}`}>
          {MARK_LABEL[k]}
        </span>
      ))}
    </p>
  );
}
