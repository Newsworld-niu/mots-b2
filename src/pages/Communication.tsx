/**
 * 交际 (#/communication): real-life communication by scenario → topic → model dialogue and phrases, with the learner's
 * own scenarios, topics, phrases and notes, and one tap to put a phrase in the word deck "交际表达".
 *
 * Overview: scenario bar, search (French without accents or Chinese) + register + 我添加的 filters, the scenarios as
 * collapsible groups of equal-height topic cards (or one scenario's banner and cards), and a quick-look list of the
 * matching phrases while a filter is on. Topic page: a two-part layout that stays balanced on desktop and phone —
 * tips and dialogue beside the first 8 phrases, every further phrase in a full-width grid below; a topic without a
 * dialogue shows its tips (if any) full width above and its phrases across the full width.
 */
import { ArrowDown, ArrowLeft, ArrowRight, BookmarkCheck, BookmarkPlus, ChevronDown, Eye, EyeOff, MessagesSquare, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { useAtlas } from "../atlas/context";
import { buildCommCatalog, commFold, filterComm, type CommCatalog, type CommPhraseView, type CommScenarioView, type CommTopicView } from "../lib/communication-catalog";
import { BUILTIN_COMM_TOPIC_SCENARIO, COMM_LEN, COMM_REGISTERS, COMM_REGISTER_LABEL, commText, isBuiltinCommScenarioId, type CommRegister } from "../lib/communication-schema";
import type { Seed } from "../lib/lookup";
import { go, href } from "../lib/router";
import { addCommPhraseToCardDeck, bindCommPhraseCardChecked, clearCommOverlay, getCommPhraseCardState, removeCommPhrase, setCommNote } from "../store/communication";
import { store, useStoreShallow } from "../store/store";
import { confirmAction } from "../ui/ConfirmSheet";
import type { CommFormProps } from "../ui/CommForm";
import { Sheet } from "../ui/Sheet";
import { Speak } from "../ui/Speak";
import { toast } from "../ui/Toast";
import "../styles/communication.css";

const CommForm = lazy(() => import("../ui/CommForm").then((m) => ({ default: m.CommForm })));
const WordForm = lazy(() => import("../ui/WordForm").then((m) => ({ default: m.WordForm })));

/** Phrases shown beside the dialogue; the rest flow into the full-width grid below. */
const SIDE_PHRASES = 8;
/** Topic cards preview this many phrases. */
const PREVIEW = 3;
/** Scenario chips shown before 展开全部. */
const BAR_LIMIT = 18;
/** Quick-look phrases shown before 显示更多. */
const HITS_STEP = 24;

type FormSpec = CommFormProps extends infer T ? (T extends unknown ? Omit<T, "onDone" | "deps"> : never) : never;
/** The word form opened for a phrase, with the phrase as it was then (it may change in another tab meanwhile). */
type CardForm = { seed: Seed; phraseId: string; deckNote: string; topicId: string; fr: string; frRev: string };

function useCommCatalog(): CommCatalog {
  const [cs, ct, co] = useStoreShallow((s) => [s.progress.customCommScenarios, s.progress.customCommTopics, s.progress.commOverlays] as const);
  return useMemo(() => buildCommCatalog({ customCommScenarios: cs, customCommTopics: ct, commOverlays: co }), [cs, ct, co]);
}

const topicHref = (t: Pick<CommTopicView, "id" | "scenarioId">) => href({ page: "communication", s: t.scenarioId, t: t.id });
const scenarioHref = (id?: string) => href(id ? { page: "communication", s: id } : { page: "communication" });

const formTitle = (f: FormSpec) =>
  f.mode === "create" ? "添加到交际" : f.mode === "scenario" ? (f.scenarioId ? "编辑情景" : "新建情景") : f.mode === "edit-topic" ? "编辑交际主题" : "编辑常用表达";

export function Communication({ scenarioId, topicId, query }: { scenarioId?: string; topicId?: string; query?: string }) {
  const cat = useCommCatalog();
  const atlas = useAtlas();
  const [form, setForm] = useState<FormSpec | null>(null);
  const [cardForm, setCardForm] = useState<CardForm | null>(null);

  const addToDeck = (phrase: CommPhraseView, topic: CommTopicView) => {
    const sc = cat.scenarioById.get(topic.scenarioId);
    const want = commFold(phrase.fr);
    const line = topic.dialogue.find((l) => commFold(l.fr).includes(want));
    const r = addCommPhraseToCardDeck(atlas, phrase, { scenarioLabel: sc?.label ?? "", topicTitle: topic.title, dialogueEx: line ? { fr: line.fr, zh: line.zh } : undefined });
    if (r.action === "open-form") {
      setCardForm({ seed: r.seed, phraseId: phrase.id, deckNote: r.deckNote, topicId: topic.id, fr: phrase.fr, frRev: phrase.frRev ?? "" });
      toast(r.reason === "long" ? "这句较长，先整理成词卡再加入" : "词库里有几个同形词条，请确认词卡内容", "warn");
    } else if (r.action === "exists") toast("已经在卡组里了", "ok");
    else toast(r.created ? "已加入卡组「交际表达」" : "已把词库里的这张卡加入「交际表达」", "ok");
  };

  const onEditPhrase = (phrase: CommPhraseView) => setForm({ mode: "edit-phrase", topicId: phrase.topicId, phraseId: phrase.id });
  const onRemovePhrase = async (phrase: CommPhraseView) => {
    if (!(await confirmAction({ title: `删除「${phrase.fr}」？`, message: "只删除这条自己添加的表达；已经加入卡组的词卡会保留。", confirmLabel: "删除", danger: true }))) return;
    removeCommPhrase(phrase.topicId, phrase.id);
    toast("已删除");
  };
  const actions: PhraseActions = { addToDeck, onEdit: onEditPhrase, onRemove: (p) => void onRemovePhrase(p) };

  const done: CommFormProps["onDone"] = (d) => {
    setForm(null);
    if (!d) return;
    // read the saved progress, not this render's catalogue (a topic just moved to another scenario is not in it yet)
    const p = store.get().progress;
    const scenarioAlive = (id: string) => isBuiltinCommScenarioId(id) || !!p.customCommScenarios?.[id];
    if (d.kind === "topic") go({ page: "communication", t: d.topicId, s: p.customCommTopics?.[d.topicId]?.scenarioId ?? BUILTIN_COMM_TOPIC_SCENARIO[d.topicId] });
    else if (d.kind === "deleted-topic") go(scenarioAlive(d.scenarioId) ? { page: "communication", s: d.scenarioId } : { page: "communication" });
    else if (d.kind === "scenario" && d.scenarioId) go({ page: "communication", s: d.scenarioId });
    else if (d.kind === "scenario" && !d.scenarioId && scenarioId && !cat.scenarioById.get(scenarioId)?.builtin) go({ page: "communication" });
  };

  /**
   * The card form saved a new card, or an existing card was picked in it: always into "交际表达", and linked to the
   * phrase only if it still reads as it did when the form opened (another tab may have changed or deleted it).
   */
  const bindCard = (id: string | null, picked: boolean) => {
    const f = cardForm;
    setCardForm(null);
    if (!id || !f) return;
    const linked = bindCommPhraseCardChecked({ phraseId: f.phraseId, fr: f.fr, frRev: f.frRev }, id, f.deckNote);
    if (!linked) toast("词卡已加入「交际表达」（原表达已变更，未自动绑定）", "warn");
    else toast(picked ? "已把这张卡加入「交际表达」" : "已加入卡组「交际表达」", "ok");
  };

  return (
    <>
      {topicId ? (
        <TopicDetail cat={cat} topicId={topicId} actions={actions} onForm={setForm} />
      ) : (
        <Overview cat={cat} scenarioId={scenarioId && cat.scenarioById.has(scenarioId) ? scenarioId : undefined} initialQuery={query ?? ""} actions={actions} onForm={setForm} />
      )}
      <Sheet open={!!form} onClose={() => setForm(null)} label={form ? formTitle(form) : "交际"} wide>
        <h2 className="sheet-title">{form ? formTitle(form) : ""}</h2>
        {form && (
          <Suspense fallback={<div className="learn-loading"><span className="spinner" /></div>}>
            <CommForm {...(form as CommFormProps)} onDone={done} />
          </Suspense>
        )}
      </Sheet>
      <Sheet open={!!cardForm} onClose={() => setCardForm(null)} label="整理成词卡" wide>
        <h2 className="sheet-title">整理成词卡 · 加入「交际表达」</h2>
        {cardForm && (
          <Suspense fallback={<div className="learn-loading"><span className="spinner" /></div>}>
            <WordForm mode="create" seed={cardForm.seed} seedAuto={false} suppressCreateToast onPickExisting={(id) => bindCard(id, true)} onDone={(id) => bindCard(id, false)} />
          </Suspense>
        )}
      </Sheet>
    </>
  );
}

/* ---------- phrase card ---------- */

interface PhraseActions {
  addToDeck: (phrase: CommPhraseView, topic: CommTopicView) => void;
  onEdit: (phrase: CommPhraseView) => void;
  onRemove: (phrase: CommPhraseView) => void;
}

function PhraseCard({ phrase, topic, scenario, actions, showSource }: { phrase: CommPhraseView; topic: CommTopicView; scenario?: CommScenarioView; actions: PhraseActions; showSource?: boolean }) {
  const atlas = useAtlas();
  const [decks, custom, commCardLinks] = useStoreShallow((s) => [s.progress.decks, s.progress.custom, s.progress.commCardLinks] as const);
  const state = useMemo(() => getCommPhraseCardState(atlas, { decks, custom, commCardLinks }, phrase), [atlas, decks, custom, commCardLinks, phrase]);
  return (
    <article className={`comm-phrase ${phrase.mine ? "is-mine" : ""}`} data-phrase={phrase.id}>
      <div className="comm-phrase-main">
        <p className="comm-phrase-fr" lang="fr">
          {phrase.fr}
        </p>
        <Speak url={null} text={phrase.fr} size="sm" className="comm-phrase-speak" />
      </div>
      <p className="comm-phrase-sub">
        <span className="comm-phrase-zh">{phrase.zh}</span>
        {phrase.register && <span className={`comm-reg comm-reg-${phrase.register}`}>{COMM_REGISTER_LABEL[phrase.register]}</span>}
        {phrase.mine && <span className="chip chip-mine">我添加的</span>}
      </p>
      {phrase.note && <p className="comm-phrase-note">{phrase.note}</p>}
      {phrase.reply && (
        <p className="comm-phrase-reply">
          <span className="comm-phrase-reply-label">回应</span>
          <span lang="fr">{phrase.reply}</span>
        </p>
      )}
      {showSource && (
        <a className="comm-phrase-source" href={topicHref(topic)}>
          {scenario?.label ?? ""} · {topic.title}
        </a>
      )}
      <footer className="comm-phrase-actions">
        <button
          type="button"
          className={`btn btn-sm ${state.inDeck ? "btn-ghost is-done" : "btn-ghost"}`}
          onClick={() => actions.addToDeck(phrase, topic)}
          disabled={state.inDeck}
          aria-label={state.inDeck ? `「${phrase.fr}」已加入卡组` : `把「${phrase.fr}」加入卡组`}
        >
          {state.inDeck ? <BookmarkCheck size={15} /> : <BookmarkPlus size={15} />} {state.inDeck ? "已加入卡组" : "加入卡组"}
        </button>
        {phrase.mine && (
          <>
            <button type="button" className="icon-btn comm-icon-btn" onClick={() => actions.onEdit(phrase)} aria-label={`编辑「${phrase.fr}」`} title="编辑">
              <Pencil size={15} />
            </button>
            <button type="button" className="icon-btn comm-icon-btn" onClick={() => actions.onRemove(phrase)} aria-label={`删除「${phrase.fr}」`} title="删除">
              <Trash2 size={15} />
            </button>
          </>
        )}
      </footer>
    </article>
  );
}

/* ---------- overview ---------- */

function TopicCard({ topic }: { topic: CommTopicView }) {
  const preview = topic.phrases.slice(0, PREVIEW);
  return (
    <a className={`comm-topic-card ${topic.mine ? "is-mine" : ""}`} href={topicHref(topic)} data-topic={topic.id}>
      <span className="comm-topic-badges">
        <span className="comm-level">{topic.level}</span>
        {topic.mine && <span className="chip chip-mine">{topic.builtin ? "有我的补充" : "我添加的"}</span>}
      </span>
      <span className="comm-topic-title">{topic.title}</span>
      {topic.fr && (
        <span className="comm-topic-fr" lang="fr">
          {topic.fr}
        </span>
      )}
      {topic.summary && <span className="comm-topic-summary">{topic.summary}</span>}
      {preview.length > 0 && (
        <span className="comm-topic-preview" lang="fr">
          {preview.map((p) => (
            <span key={p.id}>{p.fr}</span>
          ))}
        </span>
      )}
      <span className="comm-topic-foot">
        共 {topic.phrases.length} 条表达 · 查看对话与详情 <ArrowRight size={14} aria-hidden="true" />
      </span>
    </a>
  );
}

function Overview({ cat, scenarioId, initialQuery, actions, onForm }: { cat: CommCatalog; scenarioId?: string; initialQuery: string; actions: PhraseActions; onForm: (f: FormSpec) => void }) {
  const [query, setQuery] = useState(initialQuery);
  const [register, setRegister] = useState<CommRegister | null>(null);
  const [mineOnly, setMineOnly] = useState(false);
  const [barOpen, setBarOpen] = useState(false);
  const [hitsShown, setHitsShown] = useState(HITS_STEP);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const [searchOverrides, setSearchOverrides] = useState<{ scope: string; map: Record<string, boolean> }>({ scope: "", map: {} });
  useEffect(() => setQuery(initialQuery), [initialQuery]);

  const scenario = scenarioId ? cat.scenarioById.get(scenarioId) : undefined;
  const result = useMemo(() => filterComm(cat, { q: query, register, mine: mineOnly, scenarioId: scenarioId ?? null }), [cat, query, register, mineOnly, scenarioId]);
  const mineCount = useMemo(() => [...cat.topicById.values()].filter((t) => t.mine).length + [...cat.scenarioById.values()].filter((s) => !s.builtin).length, [cat]);
  const scope = `${commFold(query)}\u0000${register ?? ""}\u0000${mineOnly ? 1 : 0}`;
  useEffect(() => setHitsShown(HITS_STEP), [scope]);

  const groups = useMemo(() => {
    const keep = new Set(result.topics.map((t) => t.id));
    const words = commFold(query).split(" ").filter(Boolean);
    // 我添加的 keeps the learner's own scenarios even while they have no topic yet (unless a register or a search rules them out)
    const ownShown = (s: CommScenarioView) => mineOnly && !register && !s.builtin && words.every((w) => commFold(`${s.label} ${s.fr} ${s.desc ?? ""}`).includes(w));
    return cat.scenarios
      .map((s) => ({ scenario: s, topics: s.topics.filter((t) => keep.has(t.id)) }))
      .filter((g) => g.topics.length || (!result.active && !g.scenario.builtin) || ownShown(g.scenario));
  }, [cat, result, query, mineOnly, register]);
  const firstKey = groups[0]?.scenario.id;
  const searchMap = searchOverrides.scope === scope ? searchOverrides.map : {};
  const openOf = (id: string) => (result.active ? searchMap[id] ?? true : overrides[id] ?? id === firstKey);
  const setOpen = (patch: Record<string, boolean>) => {
    if (result.active) setSearchOverrides((prev) => ({ scope, map: { ...(prev.scope === scope ? prev.map : {}), ...patch } }));
    else setOverrides((prev) => ({ ...prev, ...patch }));
  };
  const openCount = groups.filter((g) => openOf(g.scenario.id)).length;

  const chips = cat.scenarios;
  const shownChips = barOpen || chips.length <= BAR_LIMIT ? chips : chips.slice(0, BAR_LIMIT).concat(scenario && chips.indexOf(scenario) >= BAR_LIMIT ? [scenario] : []);
  const scenarioTopics = scenario ? result.topics : [];

  return (
    <div className="page comm comm-home">
      <header className="page-head comm-head">
        <div className="comm-head-text">
          <p className="eyebrow">交际 · Communication</p>
          <h1 className="display">开口之前，先知道该怎么说。</h1>
          <p className="lede">
            {cat.scenarios.length} 个生活情景 · {cat.topicCount} 个交际主题 · {cat.phraseCount} 条地道常用表达。每个主题有语用提示和示范对话，常用表达标好语域，可以朗读、加入卡组复习。
          </p>
        </div>
        <div className="comm-head-actions" role="group" aria-label="添加自己的交际内容">
          <button type="button" className="btn btn-primary" onClick={() => onForm({ mode: "create", tab: "phrase", scenarioId })}>
            <Plus size={16} /> 添加表达
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onForm({ mode: "create", tab: "topic", scenarioId })}>
            <Plus size={16} /> 添加主题
          </button>
        </div>
      </header>

      <nav className={`comm-scenario-bar ${barOpen ? "is-open" : ""}`} aria-label="选择情景">
        <a className={`comm-scenario-chip ${!scenario ? "is-on" : ""}`} href={scenarioHref()} aria-current={!scenario ? "page" : undefined}>
          全部情景
        </a>
        {shownChips.map((s) => (
          <a key={s.id} className={`comm-scenario-chip ${scenario?.id === s.id ? "is-on" : ""} ${s.builtin ? "" : "is-mine"}`} href={scenarioHref(s.id)} aria-current={scenario?.id === s.id ? "page" : undefined}>
            {s.label}
            <small>{s.topics.length}</small>
          </a>
        ))}
        {chips.length > BAR_LIMIT && (
          <button type="button" className="comm-scenario-chip comm-scenario-more" onClick={() => setBarOpen((v) => !v)} aria-expanded={barOpen}>
            {barOpen ? "收起" : `展开全部 ${chips.length} 个情景`}
          </button>
        )}
        <button type="button" className="comm-scenario-chip comm-scenario-new" onClick={() => onForm({ mode: "scenario" })}>
          <Plus size={14} /> 新建情景
        </button>
      </nav>

      <div className="comm-toolbar">
        <label className="gram-search comm-search">
          <Search size={16} aria-hidden />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜情景、主题、对话或表达（法语可不带重音，也可输中文）" aria-label="搜索交际内容" />
          {query && (
            <button type="button" className="gram-search-clear" onClick={() => setQuery("")} aria-label="清空搜索">
              <X size={14} />
            </button>
          )}
        </label>
        <div className="segmented comm-reg-filter" role="group" aria-label="按语域筛选">
          <button type="button" className={!register ? "is-on" : ""} aria-pressed={!register} onClick={() => setRegister(null)}>
            全部
          </button>
          {COMM_REGISTERS.map((r) => (
            <button key={r} type="button" className={register === r ? "is-on" : ""} aria-pressed={register === r} onClick={() => setRegister(register === r ? null : r)}>
              {COMM_REGISTER_LABEL[r]}
            </button>
          ))}
        </div>
        <button type="button" className={`chip-btn gram-mine-chip comm-mine-chip ${mineOnly ? "is-on" : ""}`} aria-pressed={mineOnly} onClick={() => setMineOnly((v) => !v)} title="只看自己添加的情景、主题与表达">
          我添加的 <small>{mineCount}</small>
        </button>
      </div>

      {result.active && (
        <section className="comm-hits" aria-label="命中表达速查">
          <div className="comm-section-head">
            <h2 className="comm-section-title">命中表达速查</h2>
            <p className="muted small" aria-live="polite">
              {result.phrases.length} 条表达 · {result.topics.length} 个主题
            </p>
          </div>
          {result.phrases.length ? (
            <>
              <div className="comm-phrase-grid">
                {result.phrases.slice(0, hitsShown).map((p) => {
                  const t = cat.topicById.get(p.topicId)!;
                  return <PhraseCard key={p.id} phrase={p} topic={t} scenario={cat.scenarioById.get(t.scenarioId)} actions={actions} showSource />;
                })}
              </div>
              {result.phrases.length > hitsShown && (
                <button type="button" className="btn btn-ghost comm-more" onClick={() => setHitsShown((n) => n + HITS_STEP)}>
                  显示更多（还有 {result.phrases.length - hitsShown} 条）
                </button>
              )}
            </>
          ) : (
            <p className="muted comm-empty">{mineOnly && !query && !register ? "还没有自己添加的表达。点「添加表达」开始。" : "没有匹配的表达，换个关键词试试（法语可以不带重音）。"}</p>
          )}
        </section>
      )}

      {scenario ? (
        <section className="comm-scenario" aria-label={`${scenario.label} 情景`}>
          <div className={`panel comm-banner ${scenario.builtin ? "" : "is-mine"}`}>
            <div className="comm-banner-text">
              <p className="eyebrow" lang="fr">
                {scenario.fr || "Scénario"}
              </p>
              <h2 className="comm-banner-title">
                {scenario.label}
                {!scenario.builtin && <span className="chip chip-mine">我添加的</span>}
              </h2>
              {scenario.desc && <p className="muted">{scenario.desc}</p>}
            </div>
            <div className="comm-banner-actions">
              <button type="button" className="btn btn-primary btn-sm" onClick={() => onForm({ mode: "create", tab: "topic", scenarioId: scenario.id })}>
                <Plus size={15} /> 添加主题
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => onForm({ mode: "create", tab: "phrase", scenarioId: scenario.id })}>
                <Plus size={15} /> 添加表达
              </button>
              {!scenario.builtin && (
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => onForm({ mode: "scenario", scenarioId: scenario.id })}>
                  <Pencil size={15} /> 重命名 / 删除
                </button>
              )}
            </div>
          </div>
          {scenarioTopics.length ? (
            <div className="comm-topic-grid">
              {scenarioTopics.map((t) => (
                <TopicCard key={t.id} topic={t} />
              ))}
            </div>
          ) : (
            <div className="comm-empty-box">
              <p className="muted">{result.active ? "这个情景里没有匹配的主题。" : "这个情景还没有主题。"}</p>
              {!result.active && (
                <button type="button" className="btn btn-primary" onClick={() => onForm({ mode: "create", tab: "topic", scenarioId: scenario.id })}>
                  <Plus size={16} /> 添加第一个主题
                </button>
              )}
            </div>
          )}
        </section>
      ) : (
        <section className="comm-catalog" aria-label="交际情景目录">
          <div className="gram-catalog-aux comm-catalog-aux">
            <p className="muted small">
              {result.active ? `匹配 ${result.topics.length} 个主题` : `共 ${groups.length} 个情景`} · 已展开 {openCount} 个
            </p>
            {groups.length > 0 && (
              <div className="gram-bulk-actions" role="group" aria-label="情景展开控制">
                <button type="button" className="link small gram-bulk-btn" disabled={openCount === groups.length} onClick={() => setOpen(Object.fromEntries(groups.map((g) => [g.scenario.id, true])))}>
                  全部展开
                </button>
                <button type="button" className="link small gram-bulk-btn" disabled={openCount === 0} onClick={() => setOpen(Object.fromEntries(groups.map((g) => [g.scenario.id, false])))}>
                  全部收起
                </button>
              </div>
            )}
          </div>
          {groups.length === 0 && <p className="muted comm-empty">{mineOnly && !query && !register ? "还没有自己添加的内容。可以给内置主题补充表达，或新建自己的情景与主题。" : "没有匹配的主题。"}</p>}
          {groups.map(({ scenario: s, topics }) => {
            const open = openOf(s.id);
            const panelId = `comm-panel-${s.id}`;
            return (
              <section key={s.id} id={`comm-group-${s.id}`} className={`gram-group comm-group ${open ? "is-open" : "is-collapsed"}`}>
                <h2 className="gram-group-heading">
                  <button type="button" id={`comm-toggle-${s.id}`} className="gram-group-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen({ [s.id]: !open })}>
                    <span className="gram-group-main">
                      <span className="gram-group-title-row">
                        <span className="gram-group-title">{s.label}</span>
                        {!s.builtin && <span className="chip chip-mine">我添加的</span>}
                      </span>
                      {s.fr && (
                        <span className="comm-group-fr" lang="fr">
                          {s.fr}
                        </span>
                      )}
                      {!open && topics.length > 0 && (
                        <span className="gram-group-preview" aria-hidden="true">
                          {topics.map((t) => t.title).join(" · ")}
                        </span>
                      )}
                    </span>
                    <span className="gram-group-side">
                      <small className="gram-group-meta">{result.active ? `匹配 ${topics.length} 个` : `${topics.length} 个主题`}</small>
                      <ChevronDown size={17} aria-hidden="true" className={`gram-group-chevron ${open ? "is-flipped" : ""}`} />
                    </span>
                  </button>
                </h2>
                <div id={panelId} hidden={!open} className="comm-group-body">
                  {topics.length ? (
                    <div className="comm-topic-grid">
                      {topics.map((t) => (
                        <TopicCard key={t.id} topic={t} />
                      ))}
                    </div>
                  ) : (
                    <p className="muted small comm-empty">还没有主题。</p>
                  )}
                  <a className="link small comm-group-link" href={scenarioHref(s.id)}>
                    只看「{s.label}」 <ArrowRight size={13} aria-hidden="true" />
                  </a>
                </div>
              </section>
            );
          })}
        </section>
      )}
    </div>
  );
}

/* ---------- topic page ---------- */

function TopicDetail({ cat, topicId, actions, onForm }: { cat: CommCatalog; topicId: string; actions: PhraseActions; onForm: (f: FormSpec) => void }) {
  const topic = cat.topicById.get(topicId);
  const [showZh, setShowZh] = useState(true);
  if (!topic) {
    return (
      <div className="page comm comm-topic-page">
        <a className="link deck-back comm-back" href={scenarioHref()}>
          <ArrowLeft size={16} /> 返回交际总览
        </a>
        <div className="comm-empty-box">
          <MessagesSquare size={28} aria-hidden="true" />
          <p className="muted">这个主题已经不在了（可能已删除，或在另一台设备上删除了）。</p>
          <a className="btn btn-primary" href={scenarioHref()}>
            ← 返回交际总览
          </a>
        </div>
      </div>
    );
  }
  // the topic itself says where it lives (an `s` in the address may be stale after a move)
  const scenario = cat.scenarioById.get(topic.scenarioId);
  const siblings = scenario?.topics ?? [];
  const at = siblings.findIndex((t) => t.id === topic.id);
  const prev = at > 0 ? siblings[at - 1] : undefined;
  const next = at >= 0 && at < siblings.length - 1 ? siblings[at + 1] : undefined;
  // the side-by-side workbench only with a dialogue; tips alone sit full width above the phrases (no short side column)
  const hasSide = topic.dialogue.length > 0;
  const side = hasSide ? topic.phrases.slice(0, SIDE_PHRASES) : [];
  const rest = hasSide ? topic.phrases.slice(SIDE_PHRASES) : topic.phrases;
  const card = (p: CommPhraseView) => <PhraseCard key={p.id} phrase={p} topic={topic} scenario={scenario} actions={actions} />;
  const removeTopicAdditions = async () => {
    if (!(await confirmAction({ title: "清空我在这个主题里的补充？", message: "自己添加的表达和学习备注会一起删除；内置内容不受影响。", confirmLabel: "清空", danger: true }))) return;
    clearCommOverlay(topic.id);
    toast("已清空");
  };

  return (
    <div className="page comm comm-topic-page">
      <nav className="comm-crumbs" aria-label="返回">
        <a className="link comm-back" href={scenarioHref(scenario?.id)}>
          <ArrowLeft size={16} /> {scenario?.label ?? "交际"}
        </a>
        <span aria-hidden="true">/</span>
        <a className="link" href={scenarioHref()}>
          全部情景
        </a>
      </nav>

      <header className={`panel comm-topic-head ${topic.mine ? "is-mine" : ""}`}>
        <div className="comm-topic-head-text">
          <p className="comm-topic-badges">
            <span className="comm-level">{topic.level}</span>
            {scenario && (
              <a className="chip" href={scenarioHref(scenario.id)}>
                {scenario.label}
              </a>
            )}
            {topic.mine && <span className="chip chip-mine">{topic.builtin ? "有我的补充" : "我添加的"}</span>}
          </p>
          <h1 className="comm-topic-h1">{topic.title}</h1>
          {topic.fr && (
            <p className="comm-topic-h1-fr" lang="fr">
              {topic.fr}
            </p>
          )}
          {topic.summary && <p className="comm-topic-lede">{topic.summary}</p>}
        </div>
        <div className="comm-topic-head-actions">
          <button type="button" className="btn btn-primary btn-sm" onClick={() => onForm({ mode: "create", tab: "phrase", topicId: topic.id })}>
            <Plus size={15} /> 添加表达
          </button>
          {!topic.builtin && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => onForm({ mode: "edit-topic", topicId: topic.id })}>
              <Pencil size={15} /> 编辑 / 删除
            </button>
          )}
          {hasSide && topic.phrases.length > 0 && (
            <button type="button" className="btn btn-ghost btn-sm comm-jump" onClick={jumpToPhrases}>
              <ArrowDown size={15} /> 跳到常用表达
            </button>
          )}
        </div>
      </header>

      {hasSide ? (
        <div className="comm-work">
          <div className="comm-work-side">
            {topic.tips.length > 0 && (
              <section className="panel comm-tips" aria-label="文化与语用注意点">
                <h2 className="comm-section-title">文化与语用注意点</h2>
                <ul>
                  {topic.tips.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              </section>
            )}
            {topic.dialogue.length > 0 && (
              <section className="panel comm-dialogue" aria-label="示范对话">
                <div className="comm-section-head">
                  <h2 className="comm-section-title">示范对话</h2>
                  <button type="button" className="link small" onClick={() => setShowZh((v) => !v)} aria-pressed={!showZh}>
                    {showZh ? <EyeOff size={14} /> : <Eye size={14} />} {showZh ? "隐藏中文" : "显示中文"}
                  </button>
                </div>
                <ol className="comm-lines">
                  {topic.dialogue.map((l, i) => (
                    <li key={i} className={`comm-line ${i % 2 ? "is-b" : "is-a"}${l.speaker ? "" : " is-nospeaker"}`}>
                      {l.speaker && <span className="comm-speaker">{l.speaker}</span>}
                      <span className="comm-line-body">
                        <span className="comm-line-fr" lang="fr">
                          {l.fr}
                        </span>
                        {showZh && l.zh && <span className="comm-line-zh">{l.zh}</span>}
                      </span>
                      <Speak url={null} text={l.fr} size="sm" className="comm-line-speak" />
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </div>
          <section className="comm-work-main" id="comm-phrases" aria-label="常用表达" tabIndex={-1}>
            <div className="comm-section-head">
              <h2 className="comm-section-title">常用表达</h2>
              <p className="muted small">共 {topic.phrases.length} 条</p>
            </div>
            {side.length ? (
              <div className="panel comm-phrase-list">{side.map(card)}</div>
            ) : (
              <EmptyPhrases onAdd={() => onForm({ mode: "create", tab: "phrase", topicId: topic.id })} />
            )}
          </section>
          {rest.length > 0 && (
            <section className="comm-more-grid" aria-label="更多常用表达">
              <h2 className="comm-section-title">更多表达</h2>
              <div className="comm-phrase-grid">{rest.map(card)}</div>
            </section>
          )}
        </div>
      ) : (
        <>
          {topic.tips.length > 0 && (
            <section className="panel comm-tips comm-tips-wide" aria-label="文化与语用注意点">
              <h2 className="comm-section-title">文化与语用注意点</h2>
              <ul>
                {topic.tips.map((t, i) => (
                  <li key={i}>{t}</li>
                ))}
              </ul>
            </section>
          )}
          <section className="comm-full" id="comm-phrases" aria-label="常用表达" tabIndex={-1}>
          <div className="comm-section-head">
            <h2 className="comm-section-title">常用表达</h2>
            <p className="muted small">共 {topic.phrases.length} 条</p>
          </div>
          {rest.length ? <div className="comm-phrase-grid">{rest.map(card)}</div> : <EmptyPhrases onAdd={() => onForm({ mode: "create", tab: "phrase", topicId: topic.id })} />}
          </section>
        </>
      )}

      <NoteBox key={topic.id} topicId={topic.id} note={topic.note ?? ""} />
      {topic.builtin && topic.mine && (
        <p className="comm-clear">
          <button type="button" className="link small" onClick={() => void removeTopicAdditions()}>
            清空我在这个主题里的补充
          </button>
        </p>
      )}

      {(prev || next) && (
        <nav className="comm-pager" aria-label="同情景的其他主题">
          {prev ? (
            <a className="comm-pager-link" href={topicHref(prev)}>
              <ArrowLeft size={15} aria-hidden="true" />
              <span>
                <small>上一个主题</small>
                {prev.title}
              </span>
            </a>
          ) : (
            <span />
          )}
          {next && (
            <a className="comm-pager-link is-next" href={topicHref(next)}>
              <span>
                <small>下一个主题</small>
                {next.title}
              </span>
              <ArrowRight size={15} aria-hidden="true" />
            </a>
          )}
        </nav>
      )}
    </div>
  );
}

function EmptyPhrases({ onAdd }: { onAdd: () => void }) {
  return (
    <div className="comm-empty-box">
      <p className="muted">这个主题还没有常用表达。</p>
      <button type="button" className="btn btn-primary" onClick={onAdd}>
        <Plus size={16} /> 添加第一条表达
      </button>
    </div>
  );
}

/** Scroll to the phrases (no animation when reduced motion is asked for) and move keyboard / reader focus there. */
function jumpToPhrases() {
  const el = document.getElementById("comm-phrases");
  if (!el) return;
  const reduce = typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  el.scrollIntoView?.({ behavior: reduce ? "auto" : "smooth", block: "start" });
  el.focus({ preventScroll: true });
}

function NoteBox({ topicId, note }: { topicId: string; note: string }) {
  const [draft, setDraft] = useState(note);
  // the note as last taken in: a new note from another tab / device replaces the draft only while it is unedited
  const prevNoteRef = useRef(note);
  useEffect(() => {
    const old = prevNoteRef.current;
    if (old === note) return;
    prevNoteRef.current = note;
    setDraft((d) => (d === old ? note : d));
  }, [note]);
  // compared as it would be saved (blank lines and runs of spaces folded), so a saved note never looks unsaved
  const dirty = commText(draft, COMM_LEN.note) !== note;
  const save = (value: string): boolean => {
    const r = setCommNote(topicId, value);
    if (!r.ok) {
      toast(r.error, "warn");
      return false;
    }
    // the draft becomes the saved text, and the note it now matches (so a later note from another tab replaces it)
    const cleaned = commText(value, COMM_LEN.note);
    prevNoteRef.current = cleaned;
    setDraft(cleaned);
    toast(cleaned ? "备注已保存" : "备注已清空", "ok");
    return true;
  };
  return (
    <section className="panel comm-note" aria-label="我的学习备注">
      <h2 className="comm-section-title">我的学习备注</h2>
      <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={3} maxLength={COMM_LEN.note} placeholder="记下自己的用法心得、想练的句子、考试时的提醒……" aria-label="学习备注" />
      <div className="comm-note-actions">
        {note && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              if (save("")) setDraft("");
            }}
          >
            清空
          </button>
        )}
        <button type="button" className="btn btn-primary btn-sm" onClick={() => save(draft)} disabled={!dirty}>
          保存备注
        </button>
      </div>
    </section>
  );
}

