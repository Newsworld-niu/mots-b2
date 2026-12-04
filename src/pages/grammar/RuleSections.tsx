/* A structured rule (lead + sections[].blocks[]): each section has a top row « [number] title subtitle » and its
 * blocks below at the full width of the card. French blocks (examples, corrections, contrasts) are set in the
 * serif with lang="fr"; Chinese text keeps the body font with the layer-0 forms of MixedGrammarText. */
import { Check, X } from "lucide-react";
import { Fragment, useId } from "react";
import type { GrammarRuleBlock, GrammarRuleSection, GrammarSpecimen } from "../../lib/grammar";
import { stripGrammarMarks } from "../../lib/grammar-marks";
import { MixedGrammarText, RichGrammarText } from "./GrammarInline";

const specimen = (x: string | GrammarSpecimen): GrammarSpecimen => (typeof x === "string" ? { fr: x } : x);

/**
 * Chips for short forms; one per line as soon as one is a long sentence or has an equivalent, a translation or a
 * note (a Chinese line under its French never squeezed into a chip).
 */
export function examplesLayout(b: Extract<GrammarRuleBlock, { kind: "examples" }>): "chips" | "lines" {
  if (b.layout) return b.layout;
  const items = b.items.map(specimen);
  return items.some((x) => x.alt || x.zh || x.note || stripGrammarMarks(x.fr).length > 24) ? "lines" : "chips";
}

function Specimen({ x }: { x: GrammarSpecimen }) {
  return (
    <>
      <span className="gram-blk-fr" lang="fr">
        <RichGrammarText text={x.fr} />
      </span>
      {x.ipa && <span className="ipa gram-ipa">[{x.ipa}]</span>}
      {x.alt && (
        <>
          <span className="gram-blk-eq" role="img" aria-label="等于">
            =
          </span>
          <span className="gram-blk-fr" lang="fr">
            <RichGrammarText text={x.alt} />
          </span>
        </>
      )}
      {x.zh && (
        <small className="gram-blk-zh">
          <MixedGrammarText text={x.zh} />
        </small>
      )}
      {x.note && (
        <small className="gram-blk-sub">
          <MixedGrammarText text={x.note} />
        </small>
      )}
    </>
  );
}

function Label({ text }: { text?: string }) {
  if (!text) return null;
  return (
    <p className="gram-blk-label">
      <MixedGrammarText text={text} />
    </p>
  );
}

const TONE_LABEL = { warn: "注意", reading: "阅读提示", tip: "提示" } as const;

function Block({ b, foldReadingNotes }: { b: GrammarRuleBlock; foldReadingNotes?: boolean }) {
  switch (b.kind) {
    case "rule":
      return (
        <p className="gram-blk-rule">
          <MixedGrammarText text={b.text} />
        </p>
      );
    case "examples": {
      const layout = examplesLayout(b);
      return (
        <div className={`gram-blk-ex is-${layout}`}>
          <Label text={b.label} />
          {/* list-style: none drops the list role in Safari / VoiceOver: say it again */}
          <ul role="list">
            {b.items.map((x, i) => (
              <li key={i}>
                <Specimen x={specimen(x)} />
              </li>
            ))}
          </ul>
        </div>
      );
    }
    case "correction": {
      const wrong = Array.isArray(b.wrong) ? b.wrong : [b.wrong];
      return (
        <div className="gram-blk-fix">
          <p className="gram-fix-line">
            <span className="gram-fix-wrong">
              <span className="gram-pf-mark gram-fix-x" role="img" aria-label="误写">
                <X size={13} strokeWidth={2.4} aria-hidden="true" />
              </span>
              {wrong.map((w, i) => (
                // the « 、 » stays glued to the form before it: never alone at the start of a line
                <span key={i} className="gram-fix-w">
                  <s lang="fr">
                    <RichGrammarText text={w} />
                  </s>
                  {i + 1 < wrong.length && <span className="gram-fix-sep">、</span>}
                </span>
              ))}
            </span>
            <span className="gram-fix-arrow" aria-hidden="true">
              →
            </span>
            <span className="gram-fix-right">
              <span className="gram-pf-mark gram-fix-ok" role="img" aria-label="应写">
                <Check size={13} strokeWidth={2.4} aria-hidden="true" />
              </span>
              <span lang="fr">
                <RichGrammarText text={b.right} />
              </span>
            </span>
          </p>
          {b.note && (
            <p className="gram-fix-note">
              <MixedGrammarText text={b.note} />
            </p>
          )}
        </div>
      );
    }
    case "contrast":
      return (
        <div className="gram-blk-contrast">
          <Label text={b.label} />
          <ul role="list">
            {b.items.map((x, i) => (
              <li key={i}>
                <p className="gram-contrast-head">
                  {x.tag && (
                    <span className="gram-contrast-tag">
                      <MixedGrammarText text={x.tag} />
                    </span>
                  )}
                  <span className="gram-blk-fr" lang="fr">
                    <RichGrammarText text={x.fr} />
                  </span>
                </p>
                <p className="gram-contrast-note">
                  <MixedGrammarText text={x.note} />
                </p>
              </li>
            ))}
          </ul>
        </div>
      );
    case "note": {
      const tone = b.tone ?? "tip";
      const label = b.label ?? TONE_LABEL[tone];
      if (tone === "reading" && foldReadingNotes)
        return (
          <details className="gram-blk-note is-reading is-fold">
            {/* a click opens the note without taking the focus (Enter / Space stay with the drill) */}
            <summary onMouseDown={(e) => e.preventDefault()}>
              <MixedGrammarText text={label} />
            </summary>
            <p>
              <MixedGrammarText text={b.text} />
            </p>
          </details>
        );
      return (
        <div className={`gram-blk-note is-${tone}`}>
          <p>
            <b className="gram-blk-note-label">
              <MixedGrammarText text={label} />
              {/[：:。！？]$/u.test(label) ? "" : "："}
            </b>
            <MixedGrammarText text={b.text} />
          </p>
        </div>
      );
    }
  }
}

function SectionHead({ s, n }: { s: GrammarRuleSection; n?: number }) {
  if (!s.title && n === undefined) return null;
  return (
    <div className="gram-rule-headrow">
      {n !== undefined && (
        <span className="gram-rule-step" aria-hidden="true">
          {n}
        </span>
      )}
      {s.title && (
        <b className="gram-rule-subhead">
          <MixedGrammarText text={s.title} />
        </b>
      )}
      {s.subtitle && (
        <span className="gram-rule-subtitle">
          <MixedGrammarText text={s.subtitle} />
        </span>
      )}
    </div>
  );
}

function SectionBlocks({ s, foldReadingNotes }: { s: GrammarRuleSection; foldReadingNotes?: boolean }) {
  return (
    <div className="gram-rule-blocks">
      {s.blocks.map((b, i) => (
        <Block key={i} b={b} foldReadingNotes={foldReadingNotes} />
      ))}
    </div>
  );
}

type Run = { title?: string; numbered: boolean; start: number; sections: GrammarRuleSection[] };

/**
 * Consecutive numbered sections of one group make one list; an unnumbered section stands alone. Numbers count on
 * through a group (as in the projected text) and start again at 1 with a new group, whose title comes first.
 */
function runs(sections: readonly GrammarRuleSection[]): Run[] {
  const out: Run[] = [];
  let count = 0;
  sections.forEach((s, i) => {
    const numbered = s.numbered !== false;
    const newGroup = i === 0 || s.group !== sections[i - 1].group;
    if (newGroup) count = 0;
    const last = out[out.length - 1];
    if (!newGroup && last && numbered && last.numbered) last.sections.push(s);
    else out.push({ ...(newGroup && s.group ? { title: s.group } : {}), numbered, start: count + 1, sections: [s] });
    if (numbered) count++;
  });
  return out;
}

export function RuleSections({
  lead,
  sections,
  compact,
  foldReadingNotes,
}: {
  lead?: string;
  sections: readonly GrammarRuleSection[];
  compact?: boolean;
  foldReadingNotes?: boolean;
}) {
  // one id per rule (hooks at the top level only): a group title names its list
  const baseId = useId();
  return (
    <div className={`gram-rule-body is-structured${compact ? " is-compact" : ""}`}>
      {lead && (
        <p className="gram-rule-lead-p">
          <MixedGrammarText text={lead} />
        </p>
      )}
      {runs(sections).map((run, r) => (
        <Fragment key={r}>
          {run.title && (
            <p className="gram-rule-lead-p gram-rule-group" id={`${baseId}-grp-${r}`}>
              <MixedGrammarText text={run.title} />
            </p>
          )}
          {run.numbered ? (
            <ol
              className="gram-rule-points"
              role="list"
              start={run.start > 1 ? run.start : undefined}
              aria-labelledby={run.title ? `${baseId}-grp-${r}` : undefined}
            >
              {run.sections.map((s, i) =>
                s.title ? (
                  <li key={i} className="gram-rule-sec has-head">
                    <SectionHead s={s} n={run.start + i} />
                    <SectionBlocks s={s} foldReadingNotes={foldReadingNotes} />
                  </li>
                ) : (
                  // no title: the number in the left column, the blocks beside it (as a text step without sub-head)
                  <li key={i} className="gram-rule-sec">
                    <span className="gram-rule-step" aria-hidden="true">
                      {run.start + i}
                    </span>
                    <SectionBlocks s={s} foldReadingNotes={foldReadingNotes} />
                  </li>
                ),
              )}
            </ol>
          ) : (
            run.sections.map((s, i) => (
              <section key={i} className="gram-rule-sec is-plain">
                <SectionHead s={s} />
                <SectionBlocks s={s} foldReadingNotes={foldReadingNotes} />
              </section>
            ))
          )}
        </Fragment>
      ))}
    </div>
  );
}
