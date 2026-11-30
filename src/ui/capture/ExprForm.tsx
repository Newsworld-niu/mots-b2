/**
 * 添加 / 编辑一条自建表达 ("<group>-u-…"): group, function, the French and its meaning, an example with the
 * expression in one [gap] (checked as it is typed), and the optional variants, synonyms, register and French clue.
 * The same French among the built-in and the learner's cards is flagged as it is typed. Loaded on demand only.
 */
import { Brackets, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { aiJson } from "../../ai/clients";
import { ready, useAiConfig } from "../../ai/config";
import { fillExprDraft } from "../../ai/tasks/study-capture";
import { EXPR_GROUPS, type ExprGroup } from "../../lib/expressions";
import { exprGapError, normDrillText } from "../../lib/study-items-schema";
import { createCustomExpr, deleteCustomExpr, findSimilarExpr, updateCustomExpr, type CustomExprInput } from "../../store/expr";
import { useStore } from "../../store/store";
import { confirmAction } from "../ConfirmSheet";
import { toast } from "../Toast";

interface ExprFields {
  group: ExprGroup;
  fn: string;
  fr: string;
  zh: string;
  ex: string;
  exZh: string;
  note: string;
  alt: string;
  syn: string;
  familier: string;
  courant: string;
  soutenu: string;
  frDef: string;
}

const split = (s: string) =>
  s
    .split("|")
    .map((x) => x.trim())
    .filter(Boolean);

/** The example with [ ] around the expression (an earlier gap is removed first), or null when it is not in it. */
export function wrapGap(ex: string, fr: string): string | null {
  const s = normDrillText(ex.replace(/[[\]]/g, ""));
  const want = normDrillText(fr);
  if (!want) return null;
  const i = s.toLowerCase().indexOf(want.toLowerCase());
  return i < 0 ? null : `${s.slice(0, i)}[${s.slice(i, i + want.length)}]${s.slice(i + want.length)}`;
}

export const toExprInput = (f: ExprFields): CustomExprInput => {
  const reg = { ...(f.familier.trim() ? { familier: f.familier.trim() } : {}), ...(f.courant.trim() ? { courant: f.courant.trim() } : {}), ...(f.soutenu.trim() ? { soutenu: f.soutenu.trim() } : {}) };
  return {
    group: f.group,
    fn: f.fn.trim() || "自建",
    fr: f.fr.trim(),
    zh: f.zh.trim(),
    ex: f.ex.trim(),
    exZh: f.exZh.trim(),
    note: f.note.trim(),
    alt: split(f.alt),
    syn: split(f.syn),
    reg,
    frDef: f.frDef.trim(),
  };
};

type Props = { onDone: (id: string | null) => void; deps?: { request?: typeof aiJson } } & ({ mode: "create"; group?: ExprGroup | null; initialFr?: string } | { mode: "edit"; id: string });

export function ExprForm(props: Props) {
  const ai = useAiConfig();
  const editId = props.mode === "edit" ? props.id : "";
  const custom = useStore((s) => (editId ? s.progress.customExpr?.[editId] : undefined));
  const customExpr = useStore((s) => s.progress.customExpr);
  const [f, setF] = useState<ExprFields>(() => ({
    group: (custom?.group ?? (props.mode === "create" ? props.group : null) ?? "arg") as ExprGroup,
    fn: custom?.fn === "自建" ? "" : custom?.fn ?? "",
    fr: custom?.fr ?? (props.mode === "create" ? props.initialFr ?? "" : ""),
    zh: custom?.zh ?? "",
    ex: custom?.ex ?? "",
    exZh: custom?.exZh ?? "",
    note: custom?.note ?? "",
    alt: (custom?.alt ?? []).join(" | "),
    syn: (custom?.syn ?? []).join(" | "),
    familier: custom?.reg?.familier ?? "",
    courant: custom?.reg?.courant ?? "",
    soutenu: custom?.reg?.soutenu ?? "",
    frDef: custom?.frDef ?? "",
  }));
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const set = (patch: Partial<ExprFields>) => setF((x) => ({ ...x, ...patch }));
  const same = useMemo(() => (f.fr.trim().length >= 2 ? findSimilarExpr(f.fr, { customExpr }, { excludeId: editId || undefined }) : []), [f.fr, customExpr, editId]);
  const gapError = f.ex.trim() ? exprGapError(f.ex.trim()) : null;
  const wrapped = f.fr.trim() && f.ex.trim() ? wrapGap(f.ex, f.fr) : null;
  const showWrap = !!wrapped && wrapped !== f.ex.trim();

  const aiFill = async () => {
    if (!f.fr.trim() && !f.zh.trim() && !f.ex.trim()) return toast("先写法语表达或中文意思", "warn");
    job.current?.abort();
    const c = new AbortController();
    job.current = c;
    setBusy(true);
    try {
      const input = toExprInput(f);
      const r = await fillExprDraft({ group: f.group, fn: f.fn.trim(), fr: input.fr, zh: input.zh, ex: input.ex, exZh: input.exZh, note: f.note.trim(), alt: split(f.alt), syn: split(f.syn), frDef: f.frDef.trim() }, { request: props.deps?.request, signal: c.signal });
      if (c.signal.aborted) return;
      const got = r.expr ?? { ...r.raw, alt: r.raw?.alt ?? [], syn: r.raw?.syn ?? [] };
      setF((x) => ({
        ...x,
        group: x.fr.trim() || x.zh.trim() ? x.group : ((got.group as ExprGroup) ?? x.group),
        fn: x.fn.trim() ? x.fn : got.fn === "自建" ? "" : got.fn ?? "",
        fr: x.fr.trim() ? x.fr : got.fr ?? "",
        zh: x.zh.trim() ? x.zh : got.zh ?? "",
        ex: x.ex.trim() && !exprGapError(x.ex.trim()) ? x.ex : got.ex ?? x.ex,
        exZh: x.exZh.trim() ? x.exZh : got.exZh ?? "",
        note: x.note.trim() ? x.note : got.note ?? "",
        alt: x.alt.trim() ? x.alt : (got.alt ?? []).join(" | "),
        syn: x.syn.trim() ? x.syn : (got.syn ?? []).join(" | "),
        frDef: x.frDef.trim() ? x.frDef : got.frDef ?? "",
      }));
      toast(r.error ? `已补全，还要改一处：${r.error}` : "已补全", r.error ? "warn" : "ok");
    } catch (e) {
      if (!c.signal.aborted) toast((e as Error).message || "AI 出错了", "warn");
    } finally {
      if (job.current === c) {
        job.current = null;
        setBusy(false);
      }
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input = toExprInput(f);
    const r = props.mode === "edit" ? updateCustomExpr(editId, input) : createCustomExpr(input);
    if (!r.ok) return void toast(r.error, "warn");
    toast(props.mode === "edit" ? "已保存" : `已添加「${input.fr}」，下一轮就会出现`, "ok");
    props.onDone(r.value);
  };

  const remove = async () => {
    if (!custom) return;
    if (!(await confirmAction({ title: `删除「${custom.fr}」？`, message: "这条表达和它的复习记录会一起删除。", confirmLabel: "删除", danger: true }))) return;
    deleteCustomExpr(editId);
    toast("已删除");
    props.onDone(null);
  };

  if (props.mode === "edit" && !custom) return <p className="wf-empty">这条表达已经删除了。</p>;
  const regOpen = f.group === "reg" || !!(f.familier || f.courant || f.soutenu);
  const regFields = (
    <div className="wf-row expr-form-reg">
      <label className="wf-field">
        <span>familier 口语</span>
        <input lang="fr" value={f.familier} onChange={(e) => set({ familier: e.target.value })} maxLength={120} aria-label="familier 口语" spellCheck={false} />
      </label>
      <label className="wf-field">
        <span>courant 日常</span>
        <input lang="fr" value={f.courant} onChange={(e) => set({ courant: e.target.value })} maxLength={120} aria-label="courant 日常" spellCheck={false} />
      </label>
      <label className="wf-field">
        <span>soutenu 正式</span>
        <input lang="fr" value={f.soutenu} onChange={(e) => set({ soutenu: e.target.value })} maxLength={120} aria-label="soutenu 正式" spellCheck={false} />
      </label>
    </div>
  );

  return (
    <form className="word-form expr-form" onSubmit={submit} aria-label={props.mode === "edit" ? "编辑表达" : "添加表达"}>
      {ready.text(ai) && (
        <div className="wf-all-ai">
          <button type="button" className="btn btn-primary" onClick={() => void aiFill()} disabled={busy}>
            <Sparkles size={16} /> {busy ? "AI 正在补全…" : "✨ AI 一键补全"}
          </button>
          <p className="wf-hint">补全功能、中文、带 [ ] 挖空的例句、译文、同义表达和纯法语线索；已经写的内容会保留。</p>
        </div>
      )}
      <div className="wf-field">
        <span>分类</span>
        <div className="segmented segmented-wide expr-form-groups" role="group" aria-label="表达分类">
          {EXPR_GROUPS.map(([k, name]) => (
            <button key={k} type="button" className={f.group === k ? "is-on" : ""} aria-pressed={f.group === k} onClick={() => set({ group: k })}>
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="wf-row">
        <label className="wf-field">
          <span>法语表达 *</span>
          <input lang="fr" value={f.fr} onChange={(e) => set({ fr: e.target.value })} placeholder="en raison de" maxLength={120} aria-label="法语表达" spellCheck={false} autoFocus={!f.fr} />
        </label>
        <label className="wf-field">
          <span>中文意思 *</span>
          <input value={f.zh} onChange={(e) => set({ zh: e.target.value })} placeholder="由于" maxLength={200} aria-label="中文意思" />
        </label>
      </div>
      {same.length > 0 && (
        <div className="wf-same" role="status">
          <p>已经有{same.some((x) => x.fr.toLowerCase() === f.fr.trim().toLowerCase()) ? "这条" : "相近的"}表达了：</p>
          <ul>
            {same.slice(0, 4).map((x) => (
              <li key={x.id}>
                <b lang="fr">{x.fr}</b>
                <span>{x.zh}</span>
                <i className={`chip ${x.custom ? "chip-mine" : ""}`}>{x.custom ? "自建" : "内置"}</i>
              </li>
            ))}
          </ul>
        </div>
      )}
      <label className="wf-field">
        <span>功能提示</span>
        <input value={f.fn} onChange={(e) => set({ fn: e.target.value })} placeholder="原因 · 介词短语" maxLength={40} aria-label="功能提示" />
      </label>
      <div className="wf-field">
        <label className="wf-field">
          <span>例句 *（用 [ ] 标出要填的表达）</span>
          <input lang="fr" value={f.ex} onChange={(e) => set({ ex: e.target.value })} placeholder="Le train est en retard [en raison de] la grève." maxLength={400} aria-label="例句" spellCheck={false} />
        </label>
        {gapError && <small className="wf-hint wf-warn">{gapError}</small>}
        {showWrap && (
          <button type="button" className="link small expr-form-wrap" onClick={() => set({ ex: wrapped! })}>
            <Brackets size={14} /> 把例句里的「{f.fr.trim()}」括成 [ ]
          </button>
        )}
      </div>
      <label className="wf-field">
        <span>例句译文</span>
        <input value={f.exZh} onChange={(e) => set({ exZh: e.target.value })} placeholder="由于罢工，火车晚点了。" maxLength={400} aria-label="例句译文" />
      </label>
      <label className="wf-field">
        <span>用法备注</span>
        <input value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder="+ 名词；中性，多用于书面" maxLength={300} aria-label="用法备注" />
      </label>
      <div className="wf-row">
        <label className="wf-field">
          <span>可接受的其他写法（| 分隔）</span>
          <input lang="fr" value={f.alt} onChange={(e) => set({ alt: e.target.value })} maxLength={400} aria-label="可接受变体" spellCheck={false} />
        </label>
        <label className="wf-field">
          <span>同一个空也能填的近义表达（| 分隔）</span>
          <input lang="fr" value={f.syn} onChange={(e) => set({ syn: e.target.value })} placeholder="à cause de | du fait de" maxLength={400} aria-label="近义表达" spellCheck={false} />
        </label>
      </div>
      {regOpen ? (
        <div className="wf-field">
          <span>语域（口语 / 日常 / 正式）</span>
          {regFields}
        </div>
      ) : (
        <details className="expr-form-more">
          <summary>语域三栏（可不填）</summary>
          {regFields}
        </details>
      )}
      <label className="wf-field">
        <span>纯法语线索（可不填）</span>
        <input lang="fr" value={f.frDef} onChange={(e) => set({ frDef: e.target.value })} placeholder="à cause de (registre soutenu)" maxLength={300} aria-label="纯法语线索" spellCheck={false} />
      </label>
      <footer className="wf-actions">
        {props.mode === "edit" && (
          <button type="button" className="btn btn-ghost btn-danger" onClick={() => void remove()}>
            <Trash2 size={16} /> 删除这条
          </button>
        )}
        <span className="wf-spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => props.onDone(null)}>
          取消
        </button>
        <button type="submit" className="btn btn-primary">
          {props.mode === "edit" ? "保存" : "添加"}
        </button>
      </footer>
    </form>
  );
}
