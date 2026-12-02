/* Inline grammar text: structure marks ({v:…} {p:…} {c:…} {a:…} {k:…}) and, in Chinese explanations, the layer-0
 * forms of inline-zh.ts ([IPA], *wrong form, short hyphenated French kept on one line). */
import { Fragment, type ReactNode } from "react";
import { parseGrammarMarks, type GrammarMarkKind, type GrammarTextSeg } from "../../lib/grammar-marks";
import { hasChinese, inlineTokens, marksInRange } from "./inline-zh";

export const MARK_LABEL: Record<GrammarMarkKind, string> = {
  v: "动词变化",
  p: "介词",
  c: "代词",
  a: "配合",
  k: "引导词",
};

const HAS_MARK = /\{[vpcak]:[^{}]+\}/;
export const hasGrammarMarks = (s: string | undefined) => !!s && HAS_MARK.test(s);

function markNode(text: string, mark: GrammarMarkKind, affix: boolean | undefined, key: number | string) {
  return (
    <span key={key} className={`${affix ? "gm-affix" : "gm-pill"} gm-${mark}`} title={MARK_LABEL[mark]}>
      {text}
    </span>
  );
}

/** Mark segments as nodes; plain parts can be passed through `plain` (to set operators of a formula apart). */
export function renderSegs(segs: GrammarTextSeg[], plain: (s: string, key: number) => ReactNode = (s) => s) {
  return segs.map((seg, i) => (seg.mark ? markNode(seg.text, seg.mark, seg.affix, i) : <Fragment key={i}>{plain(seg.text, i)}</Fragment>));
}

/** Marked text; plain parts can be passed through `plain`. */
export const renderMarked = (text: string, plain?: (s: string, key: number) => ReactNode) => renderSegs(parseGrammarMarks(text), plain);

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

/**
 * A Chinese explanation with French in it: marks as RichGrammarText, plus the layer-0 forms — [IPA] small and soft,
 * *wrong forms struck through (described as « 误写 » by attributes only: no hidden text that a copy or a word lookup
 * would pick up), short hyphenated forms never cut at a hyphen, inside a wrong form too. The French inside a
 * Chinese sentence keeps the body font and colour. A text without Chinese is plain RichGrammarText.
 */
export function MixedGrammarText({ text, className }: { text: string; className?: string }) {
  if (!hasChinese(text)) return <RichGrammarText text={text} className={className} />;
  const tokens = inlineTokens(text);
  if (tokens.every((t) => t.kind === "text")) return <RichGrammarText text={text} className={className} />;
  let at = 0;
  const nodes = tokens.map((t, i) => {
    const start = at;
    at += t.raw.length;
    const segs = () => renderSegs(marksInRange(text, start, at));
    switch (t.kind) {
      case "text":
        return <Fragment key={i}>{segs()}</Fragment>;
      case "ipa":
        return (
          <span key={i} className="ipa gram-ipa">
            {t.raw}
          </span>
        );
      case "wrong": {
        // the body only (no star); its short hyphenated words stay whole, a long sentence still wraps at spaces
        let k = start + 1;
        const body = inlineTokens(text.slice(k, at)).map((w, j) => {
          const from = k;
          k += w.raw.length;
          const ws = renderSegs(marksInRange(text, from, k));
          return w.kind === "keep" ? (
            <span key={j} className="gram-fr-keep">
              {ws}
            </span>
          ) : (
            <Fragment key={j}>{ws}</Fragment>
          );
        });
        return (
          <s key={i} lang="fr" className="gram-wrong-inline" title="误写" aria-description="误写">
            {body}
          </s>
        );
      }
      case "keep":
        return (
          <span key={i} className="gram-fr-keep">
            {segs()}
          </span>
        );
    }
  });
  return className ? <span className={className}>{nodes}</span> : <>{nodes}</>;
}
