/* Structured grammar typography: marked text ({v:…} {p:…} {c:…} {a:…} {k:…}), formulas, comparison tables,
 * and ✗ / ✓ pitfall cards. Marks are for reading only: speech, copying and search use stripGrammarMarks. */
import { Check, Target, X } from "lucide-react";
import { Fragment } from "react";
import { stripGrammarMarks, type GrammarMarkKind, type GrammarPitfall, type GrammarPoint, type GrammarRuleSection, type GrammarTable } from "../../lib/grammar";
import { Speak } from "../../ui/Speak";
import { hasGrammarMarks, MARK_LABEL, MixedGrammarText, renderMarked, RichGrammarText } from "./GrammarInline";
import { ruleBodyParts, splitLeadLabel } from "../../lib/grammar-rule-parse";
import { RuleSections } from "./RuleSections";

export { hasGrammarMarks, MARK_LABEL, MixedGrammarText, RichGrammarText };
/* The text layout primitives moved to src/lib/grammar-rule-parse.ts; re-exported for the existing callers. */
export { ruleBodyParts, splitLeadLabel };
export type { RuleBlock } from "../../lib/grammar-rule-parse";

const MARK_ORDER: GrammarMarkKind[] = ["v", "p", "c", "a", "k"];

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

/* ---------- long explanations: steps ① ② …, paragraphs, short sub-heads ---------- */

/**
 * A rule's explanation, laid out for reading. A structured rule (sections) shows its sections and blocks; otherwise
 * the text is laid out: numbered steps ① ② … become a list, line breaks become paragraphs, anything else stays
 * one paragraph. A step with a short sub-head « label： » puts number and sub-head on a top row and its text below
 * at the full width; a step without one keeps its text beside the number. Never a list in a <p>.
 * foldReadingNotes (the after-answer glance only) folds the « reading » notes of a structured rule.
 */
export function RuleBody({
  text,
  lead,
  sections,
  compact,
  foldReadingNotes,
}: {
  text: string;
  lead?: string;
  sections?: readonly GrammarRuleSection[];
  compact?: boolean;
  foldReadingNotes?: boolean;
}) {
  if (sections?.length) return <RuleSections lead={lead} sections={sections} compact={compact} foldReadingNotes={foldReadingNotes} />;
  const blocks = ruleBodyParts(text);
  if (blocks.length === 1 && blocks[0].kind === "para" && !compact)
    return (
      <p className="gram-rule-text">
        <MixedGrammarText text={blocks[0].text} />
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
              const badge = (
                <span className="gram-rule-step" aria-hidden="true">
                  {idx + 1}
                </span>
              );
              return head ? (
                <li key={idx} className="has-head">
                  <div className="gram-rule-headrow">
                    {badge}
                    <b className="gram-rule-subhead">
                      <MixedGrammarText text={head.label} />：
                    </b>
                  </div>
                  <div className="gram-rule-point">
                    <MixedGrammarText text={head.rest} />
                  </div>
                </li>
              ) : (
                <li key={idx}>
                  {badge}
                  <div className="gram-rule-point">
                    <MixedGrammarText text={step} />
                  </div>
                </li>
              );
            })}
          </ol>
        ) : (
          <p key={i} className={b.kind === "lead" ? "gram-rule-lead-p" : "gram-rule-text"}>
            <MixedGrammarText text={b.text} />
          </p>
        ),
      )}
    </div>
  );
}

/** One line of « 高频例外速记 »: a short lead-in before the first « ： » is set in bold. */
export function ExceptionItem({ text }: { text: string }) {
  const head = splitLeadLabel(text, 26);
  if (!head) return <MixedGrammarText text={text} />;
  return (
    <>
      <b className="gram-exc-lead">
        <MixedGrammarText text={head.label} />：
      </b>
      <MixedGrammarText text={head.rest} />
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
          <MixedGrammarText text={table.title} />
        </b>
        {table.caption && (
          <small>
            <MixedGrammarText text={table.caption} />
          </small>
        )}
      </figcaption>
      <div className="gram-table-scroll" tabIndex={0} role="region" aria-label={stripGrammarMarks(table.title)}>
        <table>
          <thead>
            <tr>
              {table.headers.map((h, i) => (
                <th key={i} scope="col">
                  <MixedGrammarText text={h} />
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
                      <MixedGrammarText text={cell} />
                    </th>
                  ) : (
                    <td key={c}>
                      <MixedGrammarText text={cell} />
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
          <MixedGrammarText text={table.note} />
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
  drillTagOf = (x) => x.tag,
}: {
  pitfalls: readonly GrammarPitfall[];
  onDrillTag?: (tag: string) => void;
  /** Whether a tag has drills to practise. */
  canDrill?: (tag: string) => boolean;
  /** The tag a pitfall is drilled by: its tag (r1, t0), or its own id on a tiered point. */
  drillTagOf?: (x: GrammarPitfall) => string | undefined;
}) {
  if (!pitfalls.length) return null;
  return (
    <ul className="gram-pitfalls">
      {pitfalls.map((x, i) => {
        const tag = drillTagOf(x);
        return (
        <li key={i} className="gram-pitfall">
          <p className="gram-pf-wrong">
            <span className="gram-pf-mark" role="img" aria-label="易错写法">
              <X size={14} strokeWidth={2.4} />
            </span>
            <s lang="fr">
              <RichGrammarText text={x.wrong} />
            </s>
          </p>
          <p className="gram-pf-right">
            <span className="gram-pf-mark" role="img" aria-label="地道法语">
              <Check size={14} strokeWidth={2.4} />
            </span>
            <span lang="fr">
              <RichGrammarText text={x.right} />
            </span>
            <Speak url={null} text={stripGrammarMarks(x.right)} size="sm" />
          </p>
          <p className="gram-pf-why">
            <MixedGrammarText text={x.why} />
          </p>
          {tag && onDrillTag && (!canDrill || canDrill(tag)) && (
            <button type="button" className="btn btn-ghost btn-sm gram-pf-drill" onClick={() => onDrillTag(tag)}>
              <Target size={14} /> 单练此易错点
            </button>
          )}
        </li>
        );
      })}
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
