/* A Chinese gloss, tip or note with French in it, set with the lexicon layer 0 (src/lib/inline-lex.ts): French
 * words in the body font with lang="fr" and a hair of space where they touch Chinese, short hyphenated words never
 * cut, [IPA] small and soft, *wrong forms struck through. Nothing is added to the text: what is copied or looked up
 * is the text itself (the star of a wrong form aside). Text without Chinese is left as it is. */
import { X } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import { hasChinese, inlineLex, keepParts } from "../lib/inline-lex";

const cls = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ");

/**
 * A short Chinese lead label at the start of a line, ending in a word that names a note (« 常见搭配： », « 注意： »,
 * « 阴阳同形： », « 读作： »): at most 8 characters before the colon, and text after it. Speech (« 他说： ») is no label.
 */
const LEAD =
  /^((?:\p{Script=Han}[\p{Script=Han}/·]{0,6}?)?(?:搭配|辨析|用法|注意|提示|易混|词源|记忆|发音|读音|读作|音标|语体|区别|表达|结构|句型|阴阳性|阴阳同形|性数|配合|变位|介词|位置|比较|错误|误写|常见|复数|阳性|阴性|缩写|直译|引申|口语|书面|正式|例如|比如|对比|反义|近义|同源|派生|文化|背景|考点|陷阱|固定|补充|备注|说明|小结|规则|例外)[：:])(?=\s*\S)/u;
const LEAD_MAX = 9;

/** The lead label of a text, when it has one. */
function leadOf(text: string): string | undefined {
  const lead = LEAD.exec(text)?.[1];
  return lead && lead.length <= LEAD_MAX ? lead : undefined;
}

function kept(raw: string): ReactNode {
  const parts = keepParts(raw);
  if (parts.length === 1 && !parts[0].keep) return raw;
  return parts.map((p, i) =>
    p.keep ? (
      <span key={i} className="mx-keep">
        {p.raw}
      </span>
    ) : (
      <Fragment key={i}>{p.raw}</Fragment>
    ),
  );
}

/** The text set with layer 0; a lead label, cut from the first text token after the whole text is read. */
function mixed(text: string, lead: string | undefined): ReactNode[] {
  const toks = inlineLex(text);
  const first = toks[0];
  const cut = !!lead && first?.kind === "text" && first.raw.startsWith(lead);
  return toks.map((t, i) => {
    switch (t.kind) {
      case "text":
        if (cut && i === 0)
          return (
            <Fragment key={i}>
              <strong className="mx-lead">{lead}</strong>
              {t.raw.slice(lead.length)}
            </Fragment>
          );
        return <Fragment key={i}>{t.raw}</Fragment>;
      case "ipa":
        return (
          <span key={i} className="ipa mx-ipa">
            {t.raw}
          </span>
        );
      case "wrong":
        // a small ✗ before the struck form (not text: nothing is added to what is copied or read out)
        return (
          <span key={i} className={cls("mx-wrong-wrap", t.gapLeft && "is-gap-l", t.gapRight && "is-gap-r")}>
            <span className="mx-inline-mark is-wrong" aria-hidden="true">
              <X size={10} strokeWidth={2.6} />
            </span>
            <s lang="fr" className="mx-wrong" title="误写" aria-description="误写">
              {kept(t.raw.slice(1))}
            </s>
          </span>
        );
      case "fr":
        return (
          <span key={i} lang={t.code ? undefined : "fr"} className={cls("mx-fr", t.code && "is-code", t.keep && "mx-keep", t.gapLeft && "is-gap-l", t.gapRight && "is-gap-r")}>
            {t.keep ? t.raw : kept(t.raw)}
          </span>
        );
    }
  });
}

export function MixedText({ text, className, splitLead }: { text: string; className?: string; splitLead?: boolean }) {
  if (!hasChinese(text)) return className ? <span className={className}>{text}</span> : <>{text}</>;
  const nodes = <>{mixed(text, splitLead ? leadOf(text) : undefined)}</>;
  return className ? <span className={className}>{nodes}</span> : nodes;
}
