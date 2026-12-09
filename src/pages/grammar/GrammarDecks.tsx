/**
 * 语法集 / 文件夹: the learner's own sets of grammar points (a textbook lesson, an exam topic), in their order.
 * The list shows each set with how far it is; a set's page (#/grammar?d=gd-…, like a word deck's page) renames,
 * orders and deletes it, adds built-in or custom points, new points or a whole handout, keeps a note per point and
 * starts a round over the set's due and new points.
 */
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, FolderPlus, Pencil, Plus, ScanText, Search, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import type { GrammarData, GrammarPoint } from "../../lib/grammar";
import { normalizeGrammarSearch, pointPitfallSearchTexts } from "../../lib/grammar-search";
import { go, href } from "../../lib/router";
import { MAX_DECK_NAME, MAX_DECK_NOTE, sortDecks, type GrammarDeck } from "../../lib/study-items-schema";
import {
  addPointToGrammarDeck,
  createGrammarDeck,
  deleteGrammarDeck,
  orphanCustomGrammarPoints,
  removePointFromGrammarDeck,
  renameGrammarDeck,
  reorderGrammarDeck,
  reorderPointInGrammarDeck,
  setGrammarDeckNote,
} from "../../store/grammar-custom";
import { essayErrors, hasPracticableDrills, mineDrills, pickDrills, readIncludeDetail, REVIEW_ROUND, ROUND } from "../../store/grammar";
import { store, useStore } from "../../store/store";
import type { CardState } from "../../store/srs";
import { GrammarFormSheet, StudyCaptureDialog } from "../../ui/capture/sheets";
import { confirmAction } from "../../ui/ConfirmSheet";
import { toast } from "../../ui/Toast";
import { status, type StartRound } from "./helpers";

/** The catalogue view to come back to (a set's page goes back to the list of sets). */
export const GRAMMAR_VIEW_KEY = "fb2.gram.view";
export const rememberGrammarView = (v: string) => {
  try {
    sessionStorage.setItem(GRAMMAR_VIEW_KEY, v);
  } catch {
    /* not remembered */
  }
};

function deckStats(deck: GrammarDeck, byId: Map<string, GrammarPoint>, gram: Record<string, CardState> | undefined, now: number) {
  const points = deck.points.filter((id) => byId.has(id));
  const started = points.filter((id) => gram?.[id]).length;
  const due = points.filter((id) => (gram?.[id]?.due ?? Infinity) <= now).length;
  return { total: points.length, started, due, fresh: points.length - started };
}

/** One round over a set: its due points, then the ones not started, each with a few drills. */
export function deckRound(data: GrammarData, deck: GrammarDeck, seed = Date.now()) {
  const full = store.get().progress;
  const now = Date.now();
  const errors = essayErrors(full);
  /** 细节 drills of tiered points only with the « 包含细节题 » switch on. */
  const detail = { includeDetail: readIncludeDetail() };
  const byId = new Map(data.points.map((p) => [p.id, p]));
  const pts = deck.points
    .map((id) => byId.get(id))
    .filter((p): p is GrammarPoint => !!p && hasPracticableDrills(p, full, mineDrills(errors.get(p.id)), detail));
  const due = pts.filter((p) => (full.gram?.[p.id]?.due ?? Infinity) <= now);
  const fresh = pts.filter((p) => !full.gram?.[p.id]);
  let chosen = [...due, ...fresh].slice(0, 6);
  if (!chosen.length) chosen = pts.slice(0, 6);
  const per = chosen.length === 1 ? ROUND : chosen.length <= 2 ? 5 : REVIEW_ROUND;
  return chosen.flatMap((p, i) => pickDrills(p, full, per, seed + i, mineDrills(errors.get(p.id)), detail).map((drill) => ({ point: p.id, drill })));
}

function DeckBar({ total, started, due }: { total: number; started: number; due: number }) {
  const t = Math.max(1, total);
  return (
    <span className="deck-bar" aria-hidden="true">
      <i className="is-done" style={{ width: `${((started - due) / t) * 100}%` }} />
      <i className="is-seen" style={{ width: `${(due / t) * 100}%` }} />
    </span>
  );
}

/* ---------- the list of sets ---------- */

export function GrammarDeckList({ data, onStart }: { data: GrammarData; onStart: StartRound }) {
  const decks = useStore((s) => s.progress.grammarDecks);
  const gram = useStore((s) => s.progress.gram);
  const [now] = useState(() => Date.now());
  const [name, setName] = useState("");
  const byId = useMemo(() => new Map(data.points.map((p) => [p.id, p])), [data]);
  const sorted = useMemo(() => sortDecks([...(decks ?? [])]), [decks]);
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const r = createGrammarDeck(name);
    if (!r.ok) return void toast(r.error, "warn");
    setName("");
    toast(`已新建语法集「${name.trim()}」`, "ok");
  };
  const startDeck = (deck: GrammarDeck) => {
    const steps = deckRound(data, deck);
    if (!steps.length) return void toast("这个语法集里还没有可以练的题", "warn");
    onStart(steps, { mode: "round", label: `语法集 · ${deck.name}`, again: () => deckRound(data, store.get().progress.grammarDecks?.find((d) => d.id === deck.id) ?? deck) });
  };
  return (
    <div className={`gram-decks ${sorted.length === 0 ? "is-empty" : ""}`} aria-label="语法集">
      <p className="muted small gram-decks-note">把一课、一个专题的语法点放进一个语法集（文件夹）。同一个语法点可以在几个语法集里，复习进度只有一份。</p>
      <ul className={`deck-grid gram-deck-grid ${sorted.length === 0 ? "is-empty" : ""}`}>
        {sorted.map((d, i) => {
          const st = deckStats(d, byId, gram, now);
          return (
            <li key={d.id} className="gram-deck-item">
              <a className="deck-card gram-deck-card" href={href({ page: "grammar", d: d.id })}>
                <span className="deck-name">{d.name}</span>
                <span className="deck-count">
                  <b>{st.total}</b> 个语法点
                </span>
                <DeckBar {...st} />
                <span className="deck-legend">
                  已开始 {st.started} · 待复习 {st.due} · 未开始 {st.fresh}
                </span>
              </a>
              <div className="gram-deck-tools">
                <button type="button" className="icon-btn" onClick={() => reorderGrammarDeck(d.id, -1)} disabled={i === 0} aria-label={`上移「${d.name}」`} title="上移">
                  <ArrowUp size={16} />
                </button>
                <button type="button" className="icon-btn" onClick={() => reorderGrammarDeck(d.id, 1)} disabled={i === sorted.length - 1} aria-label={`下移「${d.name}」`} title="下移">
                  <ArrowDown size={16} />
                </button>
                <span className="wf-spacer" />
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => startDeck(d)} disabled={!st.total} aria-label={`练习「${d.name}」`}>
                  练习 <ArrowRight size={14} />
                </button>
              </div>
            </li>
          );
        })}
        <li className="gram-deck-new-item">
          <form className="deck-card deck-new" onSubmit={add}>
            <span className="deck-name">
              <span className="gram-deck-new-icon" aria-hidden="true">
                <FolderPlus size={17} aria-hidden />
              </span>{" "}
              新建语法集
            </span>
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="例如《Edito B2》第 3 课" maxLength={MAX_DECK_NAME} aria-label="新语法集名称" />
            <button className="btn btn-primary btn-sm" disabled={!name.trim()}>
              <Plus size={16} /> 新建
            </button>
          </form>
        </li>
      </ul>
    </div>
  );
}

/* ---------- one set ---------- */

export function GrammarDeckDetail({ data, deckId, onStart }: { data: GrammarData; deckId: string; onStart: StartRound }) {
  const deck = useStore((s) => s.progress.grammarDecks?.find((d) => d.id === deckId));
  const gram = useStore((s) => s.progress.gram);
  const [now] = useState(() => Date.now());
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(deck?.name ?? "");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState<string | null>(null);
  const [capturing, setCapturing] = useState(false);
  const byId = useMemo(() => new Map(data.points.map((p) => [p.id, p])), [data]);
  const back = () => {
    rememberGrammarView("decks");
    go({ page: "grammar" });
  };
  const results = useMemo(() => {
    const needle = normalizeGrammarSearch(q.trim());
    if (!needle) return [];
    return data.points
      .filter((p) => normalizeGrammarSearch([p.title, p.fr, p.motto ?? "", ...pointPitfallSearchTexts(p)].join(" ")).includes(needle))
      .slice(0, 8);
  }, [q, data]);

  if (!deck)
    return (
      <div className="page gram gram-deck-page">
        <button className="link deck-back" onClick={back}>
          <ArrowLeft size={16} /> 全部语法集
        </button>
        <p className="muted gram-empty">这个语法集已经不在了（可能在另一台设备上删除了）。</p>
      </div>
    );

  const st = deckStats(deck, byId, gram, now);
  const points = deck.points.map((id) => byId.get(id)).filter((p): p is GrammarPoint => !!p);
  const inDeck = new Set(deck.points);

  const remove = async () => {
    const orphans = orphanCustomGrammarPoints(store.get().progress, deck.id);
    let drop = false;
    if (orphans.length) {
      if (!(await confirmAction({ title: `删除语法集「${deck.name}」？`, message: `其中 ${orphans.length} 个自建语法点只在这个语法集里。\n确定后会再问一次是否一起删除它们。`, confirmLabel: "继续", danger: true }))) return;
      drop = await confirmAction({
        title: `一起删除这 ${orphans.length} 个自建语法点？`,
        message: "删除自建语法点会同时清除它们的练习记录。\n选「仅删语法集、保留自建点」则它们仍在「我添加的」里。",
        confirmLabel: "一起删除仅在本集的自建语法点",
        cancelLabel: "仅删语法集、保留自建点",
        danger: true,
      });
    } else if (!(await confirmAction({ title: `删除语法集「${deck.name}」？`, message: "里面的语法点和练习记录都会保留。", confirmLabel: "删除语法集", danger: true }))) return;
    deleteGrammarDeck(deck.id, drop);
    toast(drop ? `语法集和 ${orphans.length} 个自建语法点已删除` : "语法集已删除");
    back();
  };
  const startDeck = () => {
    const steps = deckRound(data, deck);
    if (!steps.length) return void toast("这个语法集里还没有可以练的题：先加语法点或补题", "warn");
    onStart(steps, { mode: "round", label: `语法集 · ${deck.name}`, again: () => deckRound(data, store.get().progress.grammarDecks?.find((d) => d.id === deck.id) ?? deck) });
  };

  return (
    <div className="page gram gram-deck-page">
      <header className="page-head">
        <button className="link deck-back" onClick={back}>
          <ArrowLeft size={16} /> 全部语法集
        </button>
        <p className="eyebrow">语法 · 语法集</p>
        {renaming ? (
          <form
            className="deck-rename"
            onSubmit={(e) => {
              e.preventDefault();
              const r = renameGrammarDeck(deck.id, name);
              if (!r.ok) return void toast(r.error, "warn");
              setRenaming(false);
            }}
          >
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={MAX_DECK_NAME} autoFocus aria-label="语法集名称" />
            <button className="btn btn-primary btn-sm">保存</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRenaming(false)}>
              取消
            </button>
          </form>
        ) : (
          <h1 className="display">
            {deck.name}
            <button
              className="icon-btn"
              onClick={() => {
                setName(deck.name);
                setRenaming(true);
              }}
              aria-label="重命名语法集"
              title="重命名"
            >
              <Pencil size={18} />
            </button>
          </h1>
        )}
        <p className="lede">
          {st.total} 个语法点 · 已开始 {st.started} · 待复习 {st.due} · 未开始 {st.fresh}
        </p>
        <div className="deck-actions">
          <button className="btn btn-primary" onClick={startDeck} disabled={!points.length}>
            开始练习本集 <ArrowRight size={16} />
          </button>
          <button className="btn btn-ghost btn-danger" onClick={() => void remove()}>
            <Trash2 size={16} /> 删除语法集
          </button>
        </div>
      </header>

      <section className="panel deck-add">
        <label className="search">
          <Search size={19} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="加语法点：搜标题或法语术语（内置和自建的都能找到）" aria-label="搜索语法点加入本集" spellCheck={false} autoComplete="off" />
          {q && (
            <button className="icon-btn" onClick={() => setQ("")} aria-label="清空">
              <X size={16} />
            </button>
          )}
        </label>
        {q.trim() && (
          <ul className="deck-results">
            {results.map((p) => (
              <li key={p.id}>
                <a className="link" href={href({ page: "grammar", p: p.id, d: deck.id })}>
                  {p.title}
                </a>
                <span className="deck-results-zh" lang="fr">
                  {p.fr}
                </span>
                {p.user?.custom && <i className="chip chip-mine">自建</i>}
                <button
                  className="btn btn-ghost btn-sm"
                  disabled={inDeck.has(p.id)}
                  onClick={() => {
                    const r = addPointToGrammarDeck(deck.id, p.id);
                    if (!r.ok) toast(r.error, "warn");
                  }}
                  aria-label={inDeck.has(p.id) ? `${p.title} 已在本集` : `把 ${p.title} 加入本集`}
                >
                  {inDeck.has(p.id) ? "已在本集" : <><Plus size={14} /> 加入</>}
                </button>
              </li>
            ))}
            <li className="deck-results-new">
              <span>{results.length ? "都不是？" : "没有找到。"}</span>
              <button className="btn btn-ghost btn-sm" onClick={() => setCreating(q.trim())}>
                <Plus size={14} /> 新建「{q.trim()}」
              </button>
            </li>
          </ul>
        )}
        {!q.trim() && (
          <div className="deck-add-links">
            <button className="link" onClick={() => setCreating("")}>
              <Plus size={14} /> 新建语法点
            </button>
            <button className="link" onClick={() => setCapturing(true)}>
              <ScanText size={14} /> 导入本课语法（文字 · 拍照 · 文件 · AI）
            </button>
          </div>
        )}
      </section>

      {points.length === 0 ? (
        <p className="deck-empty">语法集还是空的。在上面搜一个语法点加进来，或者新建、导入本课的语法。</p>
      ) : (
        <ol className="gram-deck-points">
          {points.map((p, i) => (
            <DeckPointRow key={p.id} deckId={deck.id} point={p} note={deck.note?.[p.id] ?? ""} card={gram?.[p.id]} now={now} first={i === 0} last={i === points.length - 1} />
          ))}
        </ol>
      )}

      <GrammarFormSheet
        open={creating !== null}
        title={`新建语法点 · 加入「${deck.name}」`}
        onClose={() => setCreating(null)}
        form={creating !== null ? { mode: "create", deckId: deck.id, initialTitle: creating, onDone: () => (setCreating(null), setQ("")) } : null}
      />
      <StudyCaptureDialog
        open={capturing}
        title={`导入本课语法 · 加入「${deck.name}」`}
        onClose={() => setCapturing(false)}
        capture={{ defaultTargets: ["grammar"], deckId: deck.id, onDone: () => setCapturing(false) }}
      />
    </div>
  );
}

function DeckPointRow({ deckId, point, note, card, now, first, last }: { deckId: string; point: GrammarPoint; note: string; card?: CardState; now: number; first: boolean; last: boolean }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(note);
  const st = status(card, now);
  return (
    <li className="deck-word gram-deck-point">
      <span className="gram-deck-order">
        <button type="button" className="icon-btn" onClick={() => reorderPointInGrammarDeck(deckId, point.id, -1)} disabled={first} aria-label={`上移 ${point.title}`} title="上移">
          <ArrowUp size={15} />
        </button>
        <button type="button" className="icon-btn" onClick={() => reorderPointInGrammarDeck(deckId, point.id, 1)} disabled={last} aria-label={`下移 ${point.title}`} title="下移">
          <ArrowDown size={15} />
        </button>
      </span>
      <a className="deck-word-main" href={href({ page: "grammar", p: point.id, d: deckId })}>
        <b>{point.title}</b>
        {point.user?.custom && <i className="chip chip-mine">自建</i>}
        {point.user?.overlay && <i className="chip chip-mine">已补充</i>}
        <small className={`gram-status ${st.cls}`}>{st.label}</small>
      </a>
      {editing ? (
        <form
          className="deck-note-form"
          onSubmit={(e) => {
            e.preventDefault();
            setGrammarDeckNote(deckId, point.id, text);
            setEditing(false);
          }}
        >
          <textarea value={text} onChange={(e) => setText(e.target.value)} placeholder="本课专属备注" aria-label={`${point.title} 在本集的备注`} maxLength={MAX_DECK_NOTE} rows={3} autoFocus />
          <button className="btn btn-ghost btn-sm">好</button>
        </form>
      ) : (
        <button
          className={`deck-note ${note ? "" : "is-empty"}`}
          onClick={() => {
            setText(note);
            setEditing(true);
          }}
          title="备注只在这个语法集里显示"
          aria-label={note ? `编辑 ${point.title} 的本课备注` : `给 ${point.title} 写本课备注`}
        >
          {note || "本课备注"}
        </button>
      )}
      <button className="icon-btn" onClick={() => removePointFromGrammarDeck(deckId, point.id)} aria-label={`从语法集移出 ${point.title}`} title="移出语法集（练习记录保留）">
        <X size={16} />
      </button>
    </li>
  );
}
