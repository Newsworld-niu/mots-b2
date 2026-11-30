/**
 * One drill as the learner writes it (a sentence with one [answer], a wrong sentence and its correction, a sentence
 * to put in order, a rewrite), compiled live by lib/drill-compiler.ts so a drill that cannot be stored exactly says
 * why before saving.
 */
import { Check, Trash2 } from "lucide-react";
import { useMemo, useState, type InputHTMLAttributes } from "react";
import { compileDrill, splitOrderTokens, type DrillDraft } from "../../lib/drill-compiler";
import type { Drill } from "../../lib/grammar";

export const DRILL_KIND_LABEL: Record<DrillDraft["k"], string> = { c: "选择", t: "填空", f: "改错", o: "连词成句", x: "改写" };
const KINDS: DrillDraft["k"][] = ["c", "t", "f", "o", "x"];

/** An empty draft of a kind, keeping the sentence (and the shared fields) of the one it replaces. */
export function switchDrillKind(d: DrillDraft, k: DrillDraft["k"]): DrillDraft {
  const meta = { z: d.z, h: d.h, y: d.y, g: d.g, w: d.w };
  const sentence = d.k === "c" || d.k === "t" ? d.marked : d.k === "f" ? d.wrong : d.k === "o" ? d.sentence : d.answer;
  const plain = sentence.replace(/[[\]]/g, "");
  switch (k) {
    case "c":
      return { ...meta, k, marked: d.k === "t" ? d.marked : sentence, options: d.k === "c" ? d.options : [] };
    case "t":
      return { ...meta, k, marked: d.k === "c" ? d.marked : sentence, alts: [] };
    case "f":
      return { ...meta, k, wrong: d.k === "f" ? d.wrong : "", right: d.k === "f" ? d.right : plain };
    case "o":
      return { ...meta, k, sentence: plain };
    case "x":
      return { ...meta, k, q: d.k === "x" ? d.q : "", answer: plain };
  }
}

export const emptyDrillDraft = (k: DrillDraft["k"] = "c"): DrillDraft => switchDrillKind({ k: "t", marked: "", alts: [] }, k);

const split = (s: string) =>
  s
    .split("|")
    .map((x) => x.trim())
    .filter(Boolean);
const join = (xs: readonly string[] | undefined) => (xs ?? []).join(" | ");

/** Pipe-separated list input that preserves spaces and trailing `|` while typing, syncing when external `values` change. */
export function PipeListInput({
  values,
  onChange,
  ...rest
}: { values?: readonly string[]; onChange: (xs: string[]) => void } & Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ext = join(values);
  const [raw, setRaw] = useState(ext);
  const [prevExt, setPrevExt] = useState(ext);
  if (ext !== prevExt) {
    setPrevExt(ext);
    if (ext !== join(split(raw))) setRaw(ext);
  }
  return (
    <input
      {...rest}
      value={raw}
      onChange={(e) => {
        const next = e.target.value;
        setRaw(next);
        onChange(split(next));
      }}
    />
  );
}

/** What a compiled drill asks, in one line (the gap shown as ＿). */
export function drillSummary(d: Drill): string {
  switch (d.k) {
    case "c":
    case "t":
      return `${d.s.slice(0, d.b[0])}［${d.s.slice(d.b[0], d.b[1])}］${d.s.slice(d.b[1])}`;
    case "f":
      return `${d.s.slice(0, d.b[0])}〔${d.s.slice(d.b[0], d.b[1])}〕${d.s.slice(d.b[1])} → ${d.r[0] ?? "（这里没错）"}`;
    case "o":
      return d.t.join(" / ");
    case "x":
      return `${d.q} ⇒ ${d.s}`;
  }
}

export interface TagChoice {
  value: string;
  label: string;
}

/**
 * Edit one draft. `tag` / `tags`: what it trains (a rule or a trap of the point), left out for 课堂补充 drills.
 */
export function DrillEditor({
  draft,
  onChange,
  onRemove,
  index,
  tag,
  tags,
  onTag,
}: {
  draft: DrillDraft;
  onChange: (d: DrillDraft) => void;
  onRemove?: () => void;
  index: number;
  tag?: string;
  tags?: readonly TagChoice[];
  onTag?: (t: string) => void;
}) {
  const compiled = useMemo(() => compileDrill(draft), [draft]);
  const set = (patch: Partial<DrillDraft>) => onChange({ ...draft, ...patch } as DrillDraft);
  const n = index + 1;
  return (
    <fieldset className={`gf-drill ${compiled.ok ? "is-ok" : "is-bad"}`} aria-label={`第 ${n} 题`}>
      <div className="gf-drill-head">
        <b className="gf-drill-num">{n}</b>
        <div className="segmented gf-drill-kinds" role="group" aria-label={`第 ${n} 题题型`}>
          {KINDS.map((k) => (
            <button key={k} type="button" className={draft.k === k ? "is-on" : ""} aria-pressed={draft.k === k} onClick={() => draft.k !== k && onChange(switchDrillKind(draft, k))}>
              {DRILL_KIND_LABEL[k]}
            </button>
          ))}
        </div>
        <span className="wf-spacer" />
        {onRemove && (
          <button type="button" className="icon-btn" onClick={onRemove} aria-label={`删除第 ${n} 题`} title="删除这道题">
            <Trash2 size={16} />
          </button>
        )}
      </div>
      {(draft.k === "c" || draft.k === "t") && (
        <label className="wf-field">
          <span>句子（用 [ ] 标出答案）</span>
          <input lang="fr" value={draft.marked} onChange={(e) => set({ marked: e.target.value })} placeholder="Il faut que tu [viennes] demain." maxLength={400} spellCheck={false} aria-label={`第 ${n} 题句子`} />
        </label>
      )}
      {draft.k === "c" && (
        <label className="wf-field">
          <span>选项（用 | 分隔，可不写答案）</span>
          <PipeListInput lang="fr" values={draft.options} onChange={(options) => set({ options })} placeholder="viens | venir | viendras" maxLength={300} spellCheck={false} aria-label={`第 ${n} 题选项`} />
        </label>
      )}
      {(draft.k === "t" || draft.k === "f" || draft.k === "x") && (
        <label className="wf-field">
          <span>其他也算对的答案（用 | 分隔，可不填）</span>
          <PipeListInput lang="fr" values={draft.alts} onChange={(alts) => set({ alts })} maxLength={300} spellCheck={false} aria-label={`第 ${n} 题其他答案`} />
        </label>
      )}
      {draft.k === "f" && (
        <div className="wf-row">
          <label className="wf-field">
            <span>错句（可用 [ ] 标出错的部分）</span>
            <input lang="fr" value={draft.wrong} onChange={(e) => set({ wrong: e.target.value })} placeholder="Je pense qu'il vienne." maxLength={400} spellCheck={false} aria-label={`第 ${n} 题错句`} />
          </label>
          <label className="wf-field">
            <span>改正后</span>
            <input lang="fr" value={draft.right} onChange={(e) => set({ right: e.target.value })} placeholder="Je pense qu'il viendra." maxLength={400} spellCheck={false} aria-label={`第 ${n} 题改正后`} />
          </label>
        </div>
      )}
      {draft.k === "o" && (
        <label className="wf-field">
          <span>正确语序的句子（自动拆成词块）</span>
          <input lang="fr" value={draft.sentence} onChange={(e) => set({ sentence: e.target.value, tokens: undefined, p: undefined })} placeholder="Je ne le lui ai pas dit." maxLength={400} spellCheck={false} aria-label={`第 ${n} 题句子`} />
          {draft.sentence.trim() && <small className="wf-hint">词块：{splitOrderTokens(draft.sentence).tokens.join(" / ")}</small>}
        </label>
      )}
      {draft.k === "x" && (
        <div className="wf-row">
          <label className="wf-field">
            <span>原句</span>
            <input lang="fr" value={draft.q} onChange={(e) => set({ q: e.target.value })} placeholder="On a construit ce pont en 1990." maxLength={400} spellCheck={false} aria-label={`第 ${n} 题原句`} />
          </label>
          <label className="wf-field">
            <span>改写后（参考答案）</span>
            <input lang="fr" value={draft.answer} onChange={(e) => set({ answer: e.target.value })} placeholder="Ce pont a été construit en 1990." maxLength={400} spellCheck={false} aria-label={`第 ${n} 题参考答案`} />
          </label>
        </div>
      )}
      <div className="wf-row">
        <label className="wf-field">
          <span>{draft.k === "x" ? "改写要求" : "提示"}</span>
          <input value={draft.h ?? ""} onChange={(e) => set({ h: e.target.value })} placeholder={draft.k === "x" ? "改成被动语态" : "动词 venir 的虚拟式"} maxLength={200} aria-label={`第 ${n} 题提示`} />
        </label>
        <label className="wf-field">
          <span>中文</span>
          <input value={draft.z ?? ""} onChange={(e) => set({ z: e.target.value })} placeholder="句子的中文意思" maxLength={400} aria-label={`第 ${n} 题中文`} />
        </label>
      </div>
      <label className="wf-field">
        <span>解析（答完后显示）</span>
        <input value={draft.y ?? ""} onChange={(e) => set({ y: e.target.value })} placeholder="il faut que 后面用虚拟式" maxLength={600} aria-label={`第 ${n} 题解析`} />
      </label>
      {tags && tags.length > 0 && onTag && (
        <label className="wf-field gf-drill-tag">
          <span>练的是哪一条</span>
          <select value={tag ?? ""} onChange={(e) => onTag(e.target.value)} aria-label={`第 ${n} 题练的是哪一条`}>
            <option value="">整个语法点</option>
            {tags.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {compiled.ok ? (
        <p className="gf-drill-ok" lang="fr">
          <Check size={14} aria-hidden /> {drillSummary(compiled.value)}
        </p>
      ) : (
        <p className="wf-hint wf-warn gf-drill-err" role="status">
          {compiled.error}
        </p>
      )}
    </fieldset>
  );
}
