/**
 * The learner's own side of a point page: the action bar (edit / delete a custom point, 补充笔记 / 加题 on a built-in
 * one, put it in a grammar set), the custom point's note, the card shown when nothing can be practised yet, and
 * 我的课堂补充 (notes, examples, wrong/right pairs and drills added to a built-in point, each editable).
 */
import { Check, FolderPlus, NotebookPen, Pencil, Plus, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ready, useAiConfig } from "../../ai/config";
import { stripGrammarMarks, type GrammarPoint } from "../../lib/grammar";
import { go } from "../../lib/router";
import { isBuiltinGrammarId, sortDecks, type GrammarPointOverlay } from "../../lib/study-items-schema";
import { addPointToGrammarDeck, appendToGrammarOverlay, createGrammarDeck, deleteCustomGrammarPoint, removeOverlayItem, updateCustomGrammarPoint } from "../../store/grammar-custom";
import { store, useStore } from "../../store/store";
import { GrammarFormSheet, OverlayItemSheet } from "../../ui/capture/sheets";
import { confirmAction } from "../../ui/ConfirmSheet";
import { Sheet } from "../../ui/Sheet";
import { Speak } from "../../ui/Speak";
import { toast } from "../../ui/Toast";
import { MixedGrammarText, RichGrammarText, RuleBody } from "./RichGrammar";

type FormOpen = null | { mode: "edit" } | { mode: "overlay" };

/** Put a point in one of the learner's sets, or in a new one. */
export function AddToDeckSheet({ point, open, onClose }: { point: GrammarPoint; open: boolean; onClose: () => void }) {
  const decks = useStore((s) => s.progress.grammarDecks);
  const [name, setName] = useState("");
  const list = sortDecks([...(decks ?? [])]);
  return (
    <Sheet open={open} onClose={onClose} label="加入语法集">
      <h2 className="sheet-title">把「{point.title}」加入语法集</h2>
      {list.length > 0 ? (
        <ul className="deck-results gram-deck-pick">
          {list.map((d) => {
            const has = d.points.includes(point.id);
            return (
              <li key={d.id}>
                <span>{d.name}</span>
                <small className="muted">{d.points.length} 个语法点</small>
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={has}
                  onClick={() => {
                    const r = addPointToGrammarDeck(d.id, point.id);
                    if (!r.ok) return void toast(r.error, "warn");
                    toast(`已加入「${d.name}」`, "ok");
                    onClose();
                  }}
                >
                  {has ? "已在里面" : <><Plus size={14} /> 加入</>}
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="muted small">还没有语法集。新建一个，把这一课的语法点放在一起练。</p>
      )}
      <form
        className="deck-rename gram-deck-quick"
        onSubmit={(e) => {
          e.preventDefault();
          const r = createGrammarDeck(name);
          if (!r.ok) return void toast(r.error, "warn");
          addPointToGrammarDeck(r.value, point.id);
          toast(`已新建「${name.trim()}」并加入`, "ok");
          setName("");
          onClose();
        }}
      >
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="新语法集，例如 第 3 课" maxLength={50} aria-label="新语法集名称" />
        <button className="btn btn-primary btn-sm" disabled={!name.trim()}>
          <FolderPlus size={15} /> 新建并加入
        </button>
      </form>
    </Sheet>
  );
}

/** 编辑 / 删除 / 补充 / 加入语法集, above the point's lesson. */
export function PointActions({ point }: { point: GrammarPoint }) {
  const custom = !!point.user?.custom;
  const [form, setForm] = useState<FormOpen>(null);
  const [deckOpen, setDeckOpen] = useState(false);
  const remove = async () => {
    if (!(await confirmAction({ title: `删除「${point.title}」？`, message: "它会从所有语法集里移出，练习记录也一起删除；错句本里的句子会保留。", confirmLabel: "删除", danger: true }))) return;
    deleteCustomGrammarPoint(point.id);
    toast("已删除");
    go({ page: "grammar" }, null, true);
  };
  return (
    <div className="gram-point-actions" role="group" aria-label="我的语法点">
      {custom ? (
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm({ mode: "edit" })}>
            <Pencil size={15} /> 编辑
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeckOpen(true)}>
            <FolderPlus size={15} /> 加入语法集
          </button>
          <button type="button" className="btn btn-ghost btn-sm btn-danger" onClick={() => void remove()}>
            <Trash2 size={15} /> 删除
          </button>
        </>
      ) : (
        <>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm({ mode: "overlay" })}>
            <NotebookPen size={15} /> 补充笔记 / 加题
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setDeckOpen(true)}>
            <FolderPlus size={15} /> 加入语法集
          </button>
        </>
      )}
      <GrammarFormSheet
        open={form !== null}
        title={form?.mode === "edit" ? `编辑「${point.title}」` : `给「${point.title}」补充笔记 / 加题`}
        onClose={() => setForm(null)}
        form={form ? (form.mode === "edit" ? { mode: "edit", id: point.id, onDone: () => setForm(null) } : { mode: "overlay", pointId: point.id, onDone: () => setForm(null) }) : null}
      />
      <AddToDeckSheet point={point} open={deckOpen} onClose={() => setDeckOpen(false)} />
    </div>
  );
}

/** Nothing to practise yet (a custom point saved without drills): let the AI write some, or add them by hand. */
export function NoDrillsCard({ point }: { point: GrammarPoint }) {
  const ai = useAiConfig();
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const custom = !!point.user?.custom;
  const generate = async () => {
    const c = new AbortController();
    job.current?.abort();
    job.current = c;
    setBusy(true);
    try {
      const { generateDrillsForPoint } = await import("../../ai/tasks/study-capture");
      const r = await generateDrillsForPoint(
        { title: point.title, fr: point.fr, intro: stripGrammarMarks(point.intro), rules: point.rules.map((x) => ({ h: x.h, text: x.text })), traps: point.traps },
        { count: 8, signal: c.signal },
      );
      if (c.signal.aborted) return;
      if (!r.drills.length) return void toast("AI 没有写出可用的题，再试一次", "warn");
      if (custom) {
        const prev = store.get().progress.customGrammar?.[point.id];
        if (!prev) return;
        const u = updateCustomGrammarPoint(point.id, { drills: [...prev.drills, ...r.drills] });
        if (!u.ok) return void toast(u.error, "warn");
      } else if (isBuiltinGrammarId(point.id)) {
        const u = appendToGrammarOverlay(point.id, { drills: r.drills.map(({ g: _g, ...d }) => (void _g, d)) });
        if (!u.ok) return void toast(u.error, "warn");
      }
      toast(`已生成 ${r.drills.length} 道配套练习`, "ok");
    } catch (e) {
      if (!c.signal.aborted) toast((e as Error).message || "AI 出错了", "warn");
    } finally {
      if (job.current === c) {
        job.current = null;
        setBusy(false);
      }
    }
  };
  return (
    <aside className="panel gram-nodrills" aria-label="还没有题目">
      <p className="gram-box-title">这个语法点还没有可以练的题</p>
      <p className="muted small">讲义已经存好了。让 AI 按讲义里的规则和易错点出一组配套练习，或者自己写几道。</p>
      <div className="chips">
        {ready.text(ai) && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void generate()} disabled={busy}>
            <Sparkles size={15} /> {busy ? "AI 出题中…" : "✨ AI 生成配套练习"}
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setForm(true)}>
          <Plus size={15} /> 手动添加题目
        </button>
      </div>
      {!ready.text(ai) && <p className="wf-hint">在「我的 → AI 接口」设置 AI 文本服务后，可以一键出题。</p>}
      <GrammarFormSheet
        open={form}
        title={custom ? `给「${point.title}」添加题目` : `给「${point.title}」加题`}
        onClose={() => setForm(false)}
        form={form ? (custom ? { mode: "edit", id: point.id, onDone: () => setForm(false) } : { mode: "overlay", pointId: point.id, onDone: () => setForm(false) }) : null}
      />
    </aside>
  );
}

/** 我的课堂补充 on a built-in point. */
export function OverlaySection({ point, overlay }: { point: GrammarPoint; overlay: GrammarPointOverlay }) {
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const del = async (subId: string, what: string) => {
    if (!(await confirmAction({ title: `删除这条${what}？`, message: "删除后其他设备同步时也会删除。", confirmLabel: "删除", danger: true }))) return;
    removeOverlayItem(point.id, subId);
  };
  const tools = (id: string, what: string) => (
    <span className="gram-overlay-tools">
      <button type="button" className="icon-btn" onClick={() => setEditing(id)} aria-label={`编辑这条${what}`} title="编辑">
        <Pencil size={14} />
      </button>
      <button type="button" className="icon-btn" onClick={() => void del(id, what)} aria-label={`删除这条${what}`} title="删除">
        <Trash2 size={14} />
      </button>
    </span>
  );
  return (
    <section id="gram-sec-overlay" className="gram-sec gram-overlay">
      <h2 className="gram-sec-title">我的课堂补充</h2>
      {!!overlay.notes?.length && (
        <div className="gram-overlay-block">
          <p className="gram-box-title">课堂笔记</p>
          <ul className="gram-overlay-notes">
            {overlay.notes.map((n) => (
              <li key={n.id}>
                <RuleBody text={n.text} compact />
                {tools(n.id, "笔记")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!overlay.examples?.length && (
        <div className="gram-overlay-block">
          <p className="gram-box-title">补充例句</p>
          <ul className="gram-examples gram-overlay-examples">
            {overlay.examples.map((x) => (
              <li key={x.id}>
                <p className="gram-ex-fr">
                  <RichGrammarText text={x.fr} lang="fr" />
                  <Speak url={null} text={stripGrammarMarks(x.fr)} size="sm" />
                </p>
                {x.zh && <small className="gram-ex-zh">{x.zh}</small>}
                {x.note && (
                  <small className="muted">
                    {" "}
                    · <MixedGrammarText text={x.note} />
                  </small>
                )}
                {tools(x.id, "例句")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!overlay.pitfalls?.length && (
        <div className="gram-overlay-block">
          <p className="gram-box-title">正误对比</p>
          <ul className="gram-overlay-pits">
            {overlay.pitfalls.map((x) => (
              <li key={x.id}>
                <span className="gram-overlay-wrong">
                  <span className="gram-pf-mark gram-fix-x" role="img" aria-label="误写">
                    <X size={12} strokeWidth={2.4} aria-hidden="true" />
                  </span>
                  <s lang="fr">
                    <RichGrammarText text={x.wrong} />
                  </s>
                </span>
                <span className="gram-overlay-right">
                  <span className="gram-pf-mark gram-fix-ok" role="img" aria-label="应写">
                    <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                  </span>
                  <span lang="fr">
                    <RichGrammarText text={x.right} />
                  </span>
                </span>
                {x.why && (
                  <small>
                    <MixedGrammarText text={x.why} />
                  </small>
                )}
                {tools(x.id, "正误对比")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!!overlay.drills?.length && (
        <div className="gram-overlay-block">
          <p className="gram-box-title">自编补充题 · {overlay.drills.length} 道（和本点原有的题一起练）</p>
          <ol className="gram-overlay-drills">
            {overlay.drills.map((x) => (
              <li key={x.id}>
                <span lang="fr">{x.drill.k === "x" ? x.drill.q : x.drill.k === "o" ? x.drill.t.join(" / ") : x.drill.s}</span>
                {tools(x.id, "题")}
              </li>
            ))}
          </ol>
        </div>
      )}
      <button type="button" className="btn btn-ghost btn-sm" onClick={() => setAdding(true)}>
        <Plus size={15} /> 继续补充
      </button>
      <OverlayItemSheet open={editing !== null} onClose={() => setEditing(null)} editor={editing ? { pointId: point.id, subId: editing, onDone: () => setEditing(null) } : null} />
      <GrammarFormSheet
        open={adding}
        title={`给「${point.title}」补充笔记 / 加题`}
        onClose={() => setAdding(false)}
        form={adding ? { mode: "overlay", pointId: point.id, onDone: () => setAdding(false) } : null}
      />
    </section>
  );
}
