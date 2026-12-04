/* Inline grammar text: structure marks ({v:…} {p:…} {c:…} {a:…} {k:…}) and, in Chinese explanations, the layer-0
 * forms of inline-zh.ts (French words and phrases, [IPA], *wrong form with ✗, a right form after « → » with ✓, short
 * hyphenated French kept on one line). */
import { Check, X } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { parseGrammarMarks, type GrammarMarkKind, type GrammarTextSeg } from "../../lib/grammar-marks";
import { hasChinese, inlineTokens, isMarkedOnly, keepParts, marksInRange, type InlineToken } from "./inline-zh";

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

/** The ✗ / ✓ beside an inline wrong form and its right form: decoration only (the form says « 误写 » itself). */
function InlineMark({ ok }: { ok?: boolean }) {
  return (
    <span className={`gram-inline-mark ${ok ? "is-right" : "is-wrong"}`} aria-hidden="true">
      {ok ? <Check size={11} strokeWidth={2.6} aria-hidden="true" /> : <X size={11} strokeWidth={2.6} aria-hidden="true" />}
    </span>
  );
}

const gapClass = (t: { gapLeft?: boolean; gapRight?: boolean }) => `${t.gapLeft ? " is-gap-l" : ""}${t.gapRight ? " is-gap-r" : ""}`;

/** A French run of s (from start to end) with its short hyphenated words kept on one line. */
function keptRun(s: string, start: number, end: number) {
  let k = start;
  return keepParts(s.slice(start, end)).map((w, j) => {
    const from = k;
    k += w.raw.length;
    const ws = renderSegs(marksInRange(s, from, k));
    return w.keep ? (
      <span key={j} className="gram-fr-keep">
        {ws}
      </span>
    ) : (
      <Fragment key={j}>{ws}</Fragment>
    );
  });
}

/** Text between a wrong form and its right form: an arrow only (« → », « -> »), with spaces. */
const ARROW_ONLY = /^[ \u00a0]*(?:→|->)[ \u00a0]*$/u;
/**
 * What may follow a right form (or its own [IPA]) for a ✓: the end, a line break, punctuation; never a Chinese word
 * (« → pouvoir 的… ») nor a bracket that is not an IPA token (« → pouvoir [规则 2]：… »).
 */
const RIGHT_END = /^(?:$|[ \u00a0]*(?:\n|[。；，、（）()!?！？：:]|$))/u;

/**
 * Which French tokens are the right form of a wrong form before them: « *wrong → right » with only an arrow between
 * and the end, a line break or punctuation after — or after its own [IPA], only when inlineTokens reads that bracket
 * as an IPA token (never a Chinese word: « *Peux-je → pouvoir 的第一人称… » has no right form, nor
 * « *Peux-je → pouvoir [规则 2]：… »).
 */
function rightForms(text: string, tokens: InlineToken[]): Set<number> {
  const out = new Set<number>();
  let at = 0;
  const ends = tokens.map((t) => (at += t.raw.length));
  tokens.forEach((t, i) => {
    if (t.kind !== "fr" || t.code || i < 2) return;
    const arrow = tokens[i - 1];
    if (tokens[i - 2].kind !== "wrong" || arrow.kind !== "text" || !ARROW_ONLY.test(arrow.raw)) return;
    const next = tokens[i + 1];
    // its own [IPA] (as an IPA token only), with or without a space before it
    const end =
      next?.kind === "ipa"
        ? ends[i + 1]
        : next?.kind === "text" && /^[ \u00a0]+$/u.test(next.raw) && tokens[i + 2]?.kind === "ipa"
          ? ends[i + 2]
          : ends[i];
    if (RIGHT_END.test(text.slice(end))) out.add(i);
  });
  return out;
}

/**
 * A Chinese explanation with French in it: marks as RichGrammarText, plus the layer-0 forms — French words and
 * phrases set apart (lang="fr", serif on a soft paper ground; a lone mark stays a pill without a second ground),
 * codes (A1, COD) without lang, [IPA] small and soft, *wrong forms struck through after a ✗ (described as « 误写 »
 * by attributes only: no hidden text that a copy or a word lookup would pick up), a right form after « → » with a
 * ✓, short hyphenated forms never cut at a hyphen. A text without Chinese is plain RichGrammarText, unless it holds
 * a wrong form: then the wrong form is struck through after a ✗ and its right form after « → » (if any) gets its ✓,
 * as in a Chinese text; every other word and [IPA] is left as it is.
 */
export function MixedGrammarText({ text, className }: { text: string; className?: string }) {
  const zh = hasChinese(text);
  if (!zh && !text.includes("*")) return <RichGrammarText text={text} className={className} />;
  const tokens = inlineTokens(text);
  if (zh ? tokens.every((t) => t.kind === "text") : !tokens.some((t) => t.kind === "wrong")) return <RichGrammarText text={text} className={className} />;
  const rights = rightForms(text, tokens);
  let at = 0;
  const nodes = tokens.map((t, i) => {
    const start = at;
    at += t.raw.length;
    const segs = () => renderSegs(marksInRange(text, start, at));
    // French text: only wrong forms and their right forms after « → » are touched (no other word, no [IPA])
    if (!zh && t.kind !== "wrong" && !rights.has(i)) return <Fragment key={i}>{segs()}</Fragment>;
    switch (t.kind) {
      case "text":
        return <Fragment key={i}>{segs()}</Fragment>;
      case "ipa":
        return (
          <span key={i} className="ipa gram-ipa">
            {t.raw}
          </span>
        );
      case "wrong":
        // the body only (no star); its short hyphenated words stay whole, a long sentence still wraps at spaces
        return (
          <span key={i} className={`gram-wrong-wrap${gapClass(t)}`}>
            <InlineMark />
            <s lang="fr" className="gram-wrong-inline" title="误写" aria-description="误写">
              {keptRun(text, start + 1, at)}
            </s>
          </span>
        );
      case "fr": {
        if (t.code)
          return (
            <span key={i} className={`gram-code-inline${gapClass(t)}`}>
              {segs()}
            </span>
          );
        const right = rights.has(i);
        const cls = `gram-fr-inline${isMarkedOnly(t.raw) ? " is-marked-only" : ""}${right ? " gram-right-inline" : ""}${gapClass(t)}`;
        const fr = (
          <span key={i} lang="fr" className={cls}>
            {keptRun(text, start, at)}
          </span>
        );
        return right ? (
          <Fragment key={i}>
            <InlineMark ok />
            {fr}
          </Fragment>
        ) : (
          fr
        );
      }
    }
  });
  return className ? <span className={className}>{nodes}</span> : <>{nodes}</>;
}
