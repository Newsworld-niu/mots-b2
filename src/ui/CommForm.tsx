/**
 * 交际 · 添加 / 编辑: a phrase (in a built-in or own topic), a whole topic (summary, tips, model dialogue, first
 * phrases) or a scenario. Same look and habits as the word and expression forms: AI 一键补全 fills only what is still
 * empty, the same French already in the topic is flagged as it is typed, and a new scenario / topic chosen in the
 * selects is saved together with the phrase or topic in one store update (cancelling leaves nothing behind).
 * Loaded on demand only.
 */
import { Plus, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { aiJson } from "../ai/clients";
import { ready, useAiConfig } from "../ai/config";
import { fillCommPhraseDraft, fillCommTopicDraft } from "../ai/tasks/communication";
import { buildCommCatalog, commFold, type CommTopicView } from "../lib/communication-catalog";
import {
  COMM_LEN,
  COMM_LEVELS,
  COMM_REGISTERS,
  COMM_REGISTER_LABEL,
  MAX_COMM_TOPIC_DIALOGUE,
  MAX_COMM_TOPIC_PHRASES,
  MAX_COMM_TOPIC_TIPS,
  type CommLevel,
  type CommRegister,
} from "../lib/communication-schema";
import {
  applyAddCommPhrase,
  applyCreateCommScenario,
  applyCreateCommTopic,
  applyMoveCommPhrase,
  applyUpdateCommPhrase,
  applyUpdateCommTopic,
  commitCommSteps,
  deleteCommScenario,
  deleteCommTopic,
  removeCommPhrase,
  updateCommScenario,
  createCommScenario,
  type CommPhraseInput,
  type Result,
} from "../store/communication";
import type { Progress } from "../store/store";
import { useStoreShallow } from "../store/store";
import { confirmAction } from "./ConfirmSheet";
import { DictionaryLinks } from "./DictionaryLinks";
import { toast } from "./Toast";

const NEW = "__new";

export type CommFormDone =
  | { kind: "phrase"; topicId: string; phraseId: string }
  | { kind: "topic"; topicId: string }
  | { kind: "scenario"; scenarioId: string | null }
  /** A custom topic was deleted from its edit form: the scenario it lived in. */
  | { kind: "deleted-topic"; topicId: string; scenarioId: string };

export type CommFormProps = {
  onDone: (done: CommFormDone | null) => void;
  deps?: { request?: typeof aiJson };
} & (
  | { mode: "create"; tab?: "phrase" | "topic"; scenarioId?: string; topicId?: string }
  | { mode: "scenario"; scenarioId?: string }
  | { mode: "edit-phrase"; topicId: string; phraseId: string }
  | { mode: "edit-topic"; topicId: string }
);

interface PhraseFields {
  fr: string;
  zh: string;
  register: CommRegister | "";
  note: string;
  reply: string;
}
interface TipRow {
  key: number;
  text: string;
}
interface LineRow {
  key: number;
  speaker: string;
  fr: string;
  zh: string;
}
interface PhraseRow {
  key: number;
  fr: string;
  zh: string;
  register: CommRegister | "";
  /** From AI 一键补全: kept and saved with the phrase (shown under the row). */
  note?: string;
  reply?: string;
}

const emptyPhrase: PhraseFields = { fr: "", zh: "", register: "", note: "", reply: "" };
const toInput = (f: PhraseFields): CommPhraseInput => ({ fr: f.fr.trim(), zh: f.zh.trim(), register: f.register || null, note: f.note.trim(), reply: f.reply.trim() });

function useCommCatalog() {
  const [cs, ct, co] = useStoreShallow((s) => [s.progress.customCommScenarios, s.progress.customCommTopics, s.progress.commOverlays] as const);
  return useMemo(() => buildCommCatalog({ customCommScenarios: cs, customCommTopics: ct, commOverlays: co }), [cs, ct, co]);
}

/** Stable keys for the dynamic rows (tips, dialogue lines, phrases), so adding or removing a row never moves focus. */
function useRowKeys() {
  const n = useRef(0);
  return () => ++n.current;
}

export function CommForm(props: CommFormProps) {
  if (props.mode === "scenario") return <ScenarioForm {...props} />;
  if (props.mode === "edit-topic") return <TopicForm {...props} />;
  if (props.mode === "edit-phrase") return <PhraseForm {...props} />;
  return <CreateForm {...props} />;
}

const CREATE_TABS = [
  { id: "phrase", label: "添加常用表达" },
  { id: "topic", label: "添加交际主题" },
] as const;

function CreateForm(props: Extract<CommFormProps, { mode: "create" }>) {
  const [tab, setTab] = useState<"phrase" | "topic">(props.tab ?? "phrase");
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  // after a switch by keyboard the focus stays on the tab (set after the new panel mounted, so its autofocus field does not take it)
  const focusTab = useRef(false);
  useEffect(() => {
    if (!focusTab.current) return;
    focusTab.current = false;
    tabRefs.current[tab]?.focus();
  }, [tab]);
  // arrow keys move between the two tabs (and activate them), Home / End jump to the first / last
  const onTabKey = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const at = CREATE_TABS.findIndex((t) => t.id === tab);
    let to = -1;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") to = (at + 1) % CREATE_TABS.length;
    else if (e.key === "ArrowLeft" || e.key === "ArrowUp") to = (at - 1 + CREATE_TABS.length) % CREATE_TABS.length;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = CREATE_TABS.length - 1;
    if (to < 0) return;
    e.preventDefault();
    if (to === at) return;
    const id = CREATE_TABS[to].id;
    focusTab.current = true;
    setTab(id);
    tabRefs.current[id]?.focus();
  };
  return (
    <div className="comm-form-wrap">
      <div className="segmented segmented-wide comm-form-tabs" role="tablist" aria-label="添加什么">
        {CREATE_TABS.map((t) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[t.id] = el;
            }}
            type="button"
            role="tab"
            id={`comm-form-tab-${t.id}`}
            aria-controls={`comm-form-panel-${t.id}`}
            aria-selected={tab === t.id}
            tabIndex={tab === t.id ? 0 : -1}
            className={tab === t.id ? "is-on" : ""}
            onClick={() => setTab(t.id)}
            onKeyDown={onTabKey}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={`comm-form-panel-${tab}`} aria-labelledby={`comm-form-tab-${tab}`}>
        {tab === "phrase" ? (
          <PhraseForm mode="create" onDone={props.onDone} deps={props.deps} scenarioId={props.scenarioId} topicId={props.topicId} />
        ) : (
          <TopicForm mode="create" onDone={props.onDone} deps={props.deps} scenarioId={props.scenarioId} />
        )}
      </div>
    </div>
  );
}

/* ---------- scenario & topic pickers (with 「+ 新建」 written inline, saved with the form) ---------- */

function ScenarioPicker({
  value,
  onChange,
  newLabel,
  onNewLabel,
  newFr,
  onNewFr,
}: {
  value: string;
  onChange: (v: string) => void;
  newLabel: string;
  onNewLabel: (v: string) => void;
  newFr: string;
  onNewFr: (v: string) => void;
}) {
  const cat = useCommCatalog();
  return (
    <>
      <label className="wf-field">
        <span>情景 *</span>
        <select value={value} onChange={(e) => onChange(e.target.value)} aria-label="情景">
          {cat.scenarios.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
              {s.builtin ? "" : "（我添加的）"}
            </option>
          ))}
          <option value={NEW}>+ 新建情景</option>
        </select>
      </label>
      {value === NEW && (
        <div className="wf-row comm-form-inline">
          <label className="wf-field">
            <span>新情景名称 *</span>
            <input value={newLabel} onChange={(e) => onNewLabel(e.target.value)} maxLength={COMM_LEN.scenarioLabel} placeholder="例如：运动与健身" aria-label="新情景名称" autoFocus />
          </label>
          <label className="wf-field">
            <span>法语名称</span>
            <input lang="fr" value={newFr} onChange={(e) => onNewFr(e.target.value)} maxLength={COMM_LEN.scenarioFr} placeholder="Sport & forme" aria-label="新情景法语名称" spellCheck={false} />
          </label>
        </div>
      )}
    </>
  );
}

const firstTopicOf = (topics: CommTopicView[]) => topics[0]?.id ?? NEW;

/** Run the steps that make a new scenario (and topic) first, then `last`, in one store update. */
function withNewParents<T>(
  p: Progress,
  scenario: { sel: string; label: string; fr: string },
  topic: { sel: string; title: string; level: CommLevel } | null,
  last: (p: Progress, scenarioId: string, topicId: string) => { p: Progress; result: Result<T> },
): { p: Progress; result: Result<T> } {
  let cur = p;
  let sid = scenario.sel;
  if (sid === NEW) {
    const r = applyCreateCommScenario(cur, { label: scenario.label, fr: scenario.fr });
    if (!r.result.ok) return { p, result: r.result };
    cur = r.p;
    sid = r.result.value;
  }
  let tid = topic?.sel ?? "";
  if (topic && tid === NEW) {
    if (!topic.title.trim()) return { p, result: { ok: false, error: "要写新主题的标题" } };
    const r = applyCreateCommTopic(cur, { scenarioId: sid, title: topic.title, level: topic.level });
    if (!r.result.ok) return { p, result: r.result };
    cur = r.p;
    tid = r.result.value;
  }
  return last(cur, sid, tid);
}

/* ---------- phrase ---------- */

function PhraseForm(
  props: { onDone: CommFormProps["onDone"]; deps?: CommFormProps["deps"] } & (
    | { mode: "create"; scenarioId?: string; topicId?: string }
    | { mode: "edit-phrase"; topicId: string; phraseId: string }
  ),
) {
  const ai = useAiConfig();
  const cat = useCommCatalog();
  const editing = props.mode === "edit-phrase";
  const original = editing ? cat.phraseById.get(props.phraseId) : undefined;
  const startTopic = props.topicId ? cat.topicById.get(props.topicId) : undefined;
  const startScenario = startTopic?.scenarioId ?? (props.mode === "create" && props.scenarioId && cat.scenarioById.has(props.scenarioId) ? props.scenarioId : cat.scenarios[0]?.id ?? NEW);
  const [scenarioSel, setScenarioSel] = useState(startScenario);
  const [topicSel, setTopicSel] = useState(startTopic?.id ?? firstTopicOf(cat.scenarioById.get(startScenario)?.topics ?? []));
  const [newScenario, setNewScenario] = useState({ label: "", fr: "" });
  const [newTopic, setNewTopic] = useState<{ title: string; level: CommLevel }>({ title: "", level: "B1" });
  const [f, setF] = useState<PhraseFields>(() =>
    original ? { fr: original.fr, zh: original.zh, register: original.register ?? "", note: original.note ?? "", reply: original.reply ?? "" } : emptyPhrase,
  );
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const set = (patch: Partial<PhraseFields>) => setF((x) => ({ ...x, ...patch }));

  const topics = scenarioSel === NEW ? [] : cat.scenarioById.get(scenarioSel)?.topics ?? [];
  const changeScenario = (v: string) => {
    setScenarioSel(v);
    setTopicSel(v === NEW ? NEW : firstTopicOf(cat.scenarioById.get(v)?.topics ?? []));
  };
  const topicView = topicSel !== NEW ? cat.topicById.get(topicSel) : undefined;
  const scenarioLabel = scenarioSel === NEW ? newScenario.label : cat.scenarioById.get(scenarioSel)?.label ?? "";
  const topicTitle = topicSel === NEW ? newTopic.title : topicView?.title ?? "";

  const same = useMemo(() => {
    const want = commFold(f.fr);
    if (want.length < 2 || !topicView) return [];
    // the same French from 2 characters; a phrase containing the other (or contained in it) only from 4 on both sides
    return topicView.phrases.filter((x) => {
      if (editing && x.id === props.phraseId) return false;
      const have = commFold(x.fr);
      return have === want || (want.length >= 4 && have.length >= 4 && (have.includes(want) || want.includes(have)));
    });
  }, [f.fr, topicView, editing, props]);

  if (editing && !original) return <p className="wf-empty">这条表达已经删除了。</p>;

  const aiFill = async () => {
    if (!f.fr.trim() && !f.zh.trim()) return toast("先写法语表达或中文意思", "warn");
    job.current?.abort();
    const c = new AbortController();
    job.current = c;
    setBusy(true);
    try {
      const got = await fillCommPhraseDraft({ scenario: scenarioLabel, topic: topicTitle, ...toInput(f), register: f.register }, { request: props.deps?.request, signal: c.signal });
      if (c.signal.aborted) return;
      // the learner's latest text wins: only fields still empty now are filled
      setF((x) => ({
        fr: x.fr.trim() ? x.fr : got.fr,
        zh: x.zh.trim() ? x.zh : got.zh,
        register: x.register || got.register,
        note: x.note.trim() ? x.note : got.note,
        reply: x.reply.trim() ? x.reply : got.reply,
      }));
      toast("已补全", "ok");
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
    const input = toInput(f);
    if (!input.fr || !input.zh) return void toast("要写法语表达和中文意思", "warn");
    if (topicSel === NEW && !newTopic.title.trim()) return void toast("要写新主题的标题", "warn");
    if (scenarioSel === NEW && !newScenario.label.trim()) return void toast("要写新情景的名称", "warn");
    const r = commitCommSteps<{ topicId: string; phraseId: string }>((p) =>
      withNewParents(p, { sel: scenarioSel, ...newScenario }, { sel: topicSel, ...newTopic }, (cur, _sid, tid) => {
        const step =
          props.mode === "edit-phrase"
            ? tid === props.topicId
              ? applyUpdateCommPhrase(cur, tid, props.phraseId, input)
              : applyMoveCommPhrase(cur, props.topicId, props.phraseId, tid, input)
            : applyAddCommPhrase(cur, tid, input);
        return step.result.ok ? { p: step.p, result: { ok: true, value: { topicId: tid, phraseId: step.result.value } } } : { p: cur, result: step.result };
      }),
    );
    if (!r.ok) return void toast(r.error, "warn");
    toast(editing ? "已保存" : `已添加「${input.fr}」`, "ok");
    props.onDone({ kind: "phrase", ...r.value });
  };

  const remove = async () => {
    if (props.mode !== "edit-phrase" || !original) return;
    if (!(await confirmAction({ title: `删除「${original.fr}」？`, message: "只删除这条自己添加的表达；已经加入卡组的词卡会保留。", confirmLabel: "删除", danger: true }))) return;
    removeCommPhrase(props.topicId, props.phraseId);
    toast("已删除");
    props.onDone(null);
  };

  return (
    <form className="word-form comm-form" onSubmit={submit} aria-label={editing ? "编辑常用表达" : "添加常用表达"}>
      {ready.text(ai) && (
        <div className="wf-all-ai">
          <button type="button" className="btn btn-primary" onClick={() => void aiFill()} disabled={busy}>
            <Sparkles size={16} /> {busy ? "AI 正在补全…" : "✨ AI 一键补全"}
          </button>
          <p className="wf-hint">补全中文、语域、用法提示和一句自然的回应；已经写的内容会保留。</p>
        </div>
      )}
      <ScenarioPicker
        value={scenarioSel}
        onChange={changeScenario}
        newLabel={newScenario.label}
        onNewLabel={(label) => setNewScenario((s) => ({ ...s, label }))}
        newFr={newScenario.fr}
        onNewFr={(fr) => setNewScenario((s) => ({ ...s, fr }))}
      />
      <label className="wf-field">
        <span>主题 *</span>
        <select value={topicSel} onChange={(e) => setTopicSel(e.target.value)} aria-label="主题" disabled={scenarioSel === NEW}>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
              {t.builtin ? "" : "（我添加的）"}
            </option>
          ))}
          <option value={NEW}>+ 新建主题</option>
        </select>
      </label>
      {topicSel === NEW && (
        <div className="wf-row comm-form-inline">
          <label className="wf-field">
            <span>新主题标题 *</span>
            <input value={newTopic.title} onChange={(e) => setNewTopic((t) => ({ ...t, title: e.target.value }))} maxLength={COMM_LEN.topicTitle} placeholder="例如：健身房办卡" aria-label="新主题标题" />
          </label>
          <LevelPicker value={newTopic.level} onChange={(level) => setNewTopic((t) => ({ ...t, level }))} />
        </div>
      )}
      <div className="wf-row">
        <label className="wf-field">
          <span>法语表达 *</span>
          <input lang="fr" value={f.fr} onChange={(e) => set({ fr: e.target.value })} placeholder="Je voudrais m'inscrire, s'il vous plaît." maxLength={COMM_LEN.phraseFr} aria-label="法语表达" spellCheck={false} autoFocus={!f.fr} />
        </label>
        <label className="wf-field">
          <span>中文意思 *</span>
          <input value={f.zh} onChange={(e) => set({ zh: e.target.value })} placeholder="我想报名。" maxLength={COMM_LEN.phraseZh} aria-label="中文意思" />
        </label>
      </div>
      {f.fr.trim().length >= 2 && <DictionaryLinks word={f.fr.trim()} />}
      {same.length > 0 && (
        <div className="wf-same" role="status">
          <p>这个主题里已经有{same.some((x) => commFold(x.fr) === commFold(f.fr)) ? "这条" : "相近的"}表达了：</p>
          <ul>
            {same.slice(0, 4).map((x) => (
              <li key={x.id}>
                <b lang="fr">{x.fr}</b>
                <span>{x.zh}</span>
                <i className={`chip ${x.mine ? "chip-mine" : ""}`}>{x.mine ? "我添加的" : "内置"}</i>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="wf-field">
        <span>语域</span>
        <RegisterPicker value={f.register} onChange={(register) => set({ register })} />
      </div>
      <label className="wf-field">
        <span>用法提示</span>
        <input value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder="对店员用 vous；进门先说 Bonjour" maxLength={COMM_LEN.phraseNote} aria-label="用法提示" />
      </label>
      <label className="wf-field">
        <span>对方可能的回应</span>
        <input lang="fr" value={f.reply} onChange={(e) => set({ reply: e.target.value })} placeholder="Bien sûr, vous avez une pièce d'identité ?" maxLength={COMM_LEN.phraseReply} aria-label="对方可能的回应" spellCheck={false} />
      </label>
      <footer className="wf-actions">
        {editing && (
          <button type="button" className="btn btn-ghost btn-danger" onClick={() => void remove()}>
            <Trash2 size={16} /> 删除这条
          </button>
        )}
        <span className="wf-spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => props.onDone(null)}>
          取消
        </button>
        <button type="submit" className="btn btn-primary">
          {editing ? "保存" : "添加"}
        </button>
      </footer>
    </form>
  );
}

function RegisterPicker({ value, onChange }: { value: CommRegister | ""; onChange: (v: CommRegister | "") => void }) {
  return (
    <div className="segmented comm-form-seg" role="group" aria-label="语域">
      <button type="button" className={value === "" ? "is-on" : ""} aria-pressed={value === ""} onClick={() => onChange("")}>
        不标
      </button>
      {COMM_REGISTERS.map((r) => (
        <button key={r} type="button" className={value === r ? "is-on" : ""} aria-pressed={value === r} onClick={() => onChange(r)}>
          {COMM_REGISTER_LABEL[r]}
        </button>
      ))}
    </div>
  );
}

function LevelPicker({ value, onChange }: { value: CommLevel; onChange: (v: CommLevel) => void }) {
  return (
    <div className="wf-field">
      <span>等级</span>
      <div className="segmented comm-form-seg" role="group" aria-label="等级">
        {COMM_LEVELS.map((l) => (
          <button key={l} type="button" className={value === l ? "is-on" : ""} aria-pressed={value === l} onClick={() => onChange(l)}>
            {l}
          </button>
        ))}
      </div>
    </div>
  );
}

/* ---------- topic ---------- */

function TopicForm(
  props: { onDone: CommFormProps["onDone"]; deps?: CommFormProps["deps"] } & ({ mode: "create"; scenarioId?: string } | { mode: "edit-topic"; topicId: string }),
) {
  const ai = useAiConfig();
  const cat = useCommCatalog();
  const key = useRowKeys();
  const editing = props.mode === "edit-topic";
  const original = editing ? cat.topicById.get(props.topicId) : undefined;
  const startScenario = original?.scenarioId ?? (props.mode === "create" && props.scenarioId && cat.scenarioById.has(props.scenarioId) ? props.scenarioId : cat.scenarios[0]?.id ?? NEW);
  const [scenarioSel, setScenarioSel] = useState(startScenario);
  const [newScenario, setNewScenario] = useState({ label: "", fr: "" });
  const [level, setLevel] = useState<CommLevel>(original?.level ?? "B1");
  // read when an AI answer arrives: a level picked while the request was running is kept
  const levelTouched = useRef(editing);
  const [title, setTitle] = useState(original?.title ?? "");
  const [fr, setFr] = useState(original?.fr ?? "");
  const [summary, setSummary] = useState(original?.summary ?? "");
  const [tips, setTips] = useState<TipRow[]>(() => (original?.tips.length ? original.tips : [""]).map((text) => ({ key: key(), text })));
  const [lines, setLines] = useState<LineRow[]>(() => (original?.dialogue ?? []).map((l) => ({ key: key(), ...l })));
  const [phrases, setPhrases] = useState<PhraseRow[]>(() => (editing ? [] : [{ key: key(), fr: "", zh: "", register: "" }]));
  const [busy, setBusy] = useState(false);
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);

  if (editing && (!original || original.builtin)) return <p className="wf-empty">这个主题已经删除了。</p>;

  const scenarioLabel = scenarioSel === NEW ? newScenario.label : cat.scenarioById.get(scenarioSel)?.label ?? "";
  const filledTips = () => tips.map((t) => t.text.trim()).filter(Boolean);
  const filledLines = () => lines.map(({ speaker, fr: lf, zh }) => ({ speaker: speaker.trim(), fr: lf.trim(), zh: zh.trim() })).filter((l) => l.fr);
  const filledPhrases = () =>
    phrases
      .map((p) => ({ fr: p.fr.trim(), zh: p.zh.trim(), register: p.register || null, note: (p.note ?? "").trim(), reply: (p.reply ?? "").trim() }))
      .filter((p) => p.fr || p.zh);

  const aiFill = async () => {
    if (!title.trim() && !fr.trim()) return toast("先写主题标题（中文或法语）", "warn");
    job.current?.abort();
    const c = new AbortController();
    job.current = c;
    setBusy(true);
    try {
      const got = await fillCommTopicDraft(
        { scenario: scenarioLabel, title: title.trim(), fr: fr.trim(), level: levelTouched.current ? level : "", summary: summary.trim(), tips: filledTips(), dialogue: filledLines(), phrases: editing ? [] : filledPhrases().map((p) => ({ fr: p.fr, zh: p.zh, register: p.register ?? "", note: p.note, reply: p.reply })) },
        { request: props.deps?.request, signal: c.signal },
      );
      if (c.signal.aborted) return;
      // only what is still empty now: the learner's text (typed before or during the request) is never replaced
      setTitle((x) => (x.trim() ? x : got.title));
      setFr((x) => (x.trim() ? x : got.fr));
      setSummary((x) => (x.trim() ? x : got.summary));
      if (!levelTouched.current && got.level) setLevel(got.level);
      setTips((rows) => (rows.some((r) => r.text.trim()) || !got.tips.length ? rows : got.tips.map((text) => ({ key: key(), text }))));
      setLines((rows) => (rows.some((r) => r.speaker.trim() || r.fr.trim() || r.zh.trim()) || !got.dialogue.length ? rows : got.dialogue.map((l) => ({ key: key(), ...l }))));
      if (!editing)
        setPhrases((rows) =>
          rows.some((r) => r.fr.trim() || r.zh.trim() || !!r.register) || !got.phrases.length
            ? rows
            : got.phrases.map((p) => ({ key: key(), fr: p.fr, zh: p.zh, register: p.register, note: p.note, reply: p.reply })),
        );
      toast("已补全", "ok");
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
    if (!title.trim()) return void toast("要写主题标题", "warn");
    if (scenarioSel === NEW && !newScenario.label.trim()) return void toast("要写新情景的名称", "warn");
    const half = filledPhrases().find((p) => !p.fr || !p.zh);
    if (half) return void toast("每条表达都要写法语和中文", "warn");
    const meta = { level, title: title.trim(), fr: fr.trim(), summary: summary.trim(), tips: filledTips(), dialogue: filledLines() };
    const r = commitCommSteps<string>((p) =>
      withNewParents(p, { sel: scenarioSel, ...newScenario }, null, (cur, sid) =>
        props.mode === "edit-topic" ? applyUpdateCommTopic(cur, props.topicId, { scenarioId: sid, ...meta }) : applyCreateCommTopic(cur, { scenarioId: sid, ...meta, phrases: filledPhrases() }),
      ),
    );
    if (!r.ok) return void toast(r.error, "warn");
    toast(editing ? "已保存" : `已添加主题「${meta.title}」`, "ok");
    props.onDone({ kind: "topic", topicId: r.value });
  };

  const remove = async () => {
    if (props.mode !== "edit-topic" || !original) return;
    if (!(await confirmAction({ title: `删除主题「${original.title}」？`, message: `主题里的 ${original.phrases.length} 条表达和学习备注会一起删除；已经加入卡组的词卡会保留。`, confirmLabel: "删除", danger: true }))) return;
    deleteCommTopic(props.topicId);
    toast("已删除");
    props.onDone({ kind: "deleted-topic", topicId: props.topicId, scenarioId: original.scenarioId });
  };

  return (
    <form className="word-form comm-form" onSubmit={submit} aria-label={editing ? "编辑交际主题" : "添加交际主题"}>
      {ready.text(ai) && (
        <div className="wf-all-ai">
          <button type="button" className="btn btn-primary" onClick={() => void aiFill()} disabled={busy}>
            <Sparkles size={16} /> {busy ? "AI 正在补全…" : "✨ AI 一键补全"}
          </button>
          <p className="wf-hint">按标题补全情景说明、语用提示、示范对话{editing ? "" : "和常用表达"}；已经写的内容会保留。</p>
        </div>
      )}
      <ScenarioPicker
        value={scenarioSel}
        onChange={setScenarioSel}
        newLabel={newScenario.label}
        onNewLabel={(label) => setNewScenario((s) => ({ ...s, label }))}
        newFr={newScenario.fr}
        onNewFr={(v) => setNewScenario((s) => ({ ...s, fr: v }))}
      />
      <div className="wf-row">
        <label className="wf-field">
          <span>主题标题 *</span>
          <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={COMM_LEN.topicTitle} placeholder="例如：健身房办卡与咨询课程" aria-label="主题标题" autoFocus={!title} />
        </label>
        <label className="wf-field">
          <span>法语标题</span>
          <input lang="fr" value={fr} onChange={(e) => setFr(e.target.value)} maxLength={COMM_LEN.topicFr} placeholder="S'inscrire à la salle de sport" aria-label="法语标题" spellCheck={false} />
        </label>
      </div>
      <LevelPicker
        value={level}
        onChange={(l) => {
          setLevel(l);
          levelTouched.current = true;
        }}
      />
      <label className="wf-field">
        <span>情景说明</span>
        <textarea value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={COMM_LEN.topicSummary} rows={3} placeholder="在什么场合、和谁、要达成什么目的。" aria-label="情景说明" />
      </label>
      <fieldset className="wf-field comm-form-rows">
        <legend>文化与语用注意点</legend>
        {tips.map((t, i) => (
          <div key={t.key} className="comm-form-row">
            <input value={t.text} onChange={(e) => setTips((rows) => rows.map((r) => (r.key === t.key ? { ...r, text: e.target.value } : r)))} maxLength={COMM_LEN.tip} aria-label={`注意点 ${i + 1}`} placeholder="进店先说 Bonjour, Madame / Monsieur。" />
            <button type="button" className="icon-btn" onClick={() => setTips((rows) => rows.filter((r) => r.key !== t.key))} aria-label={`删除注意点 ${i + 1}`}>
              <X size={16} />
            </button>
          </div>
        ))}
        {tips.length < MAX_COMM_TOPIC_TIPS && (
          <button type="button" className="link small" onClick={() => setTips((rows) => [...rows, { key: key(), text: "" }])}>
            <Plus size={14} /> 加一条注意点
          </button>
        )}
      </fieldset>
      <fieldset className="wf-field comm-form-rows">
        <legend>示范对话</legend>
        {lines.map((l, i) => (
          <div key={l.key} className="comm-form-line">
            <input className="comm-form-speaker" value={l.speaker} onChange={(e) => setLines((rows) => rows.map((r) => (r.key === l.key ? { ...r, speaker: e.target.value } : r)))} maxLength={COMM_LEN.speaker} aria-label={`第 ${i + 1} 句说话人`} placeholder="A" />
            <input lang="fr" value={l.fr} onChange={(e) => setLines((rows) => rows.map((r) => (r.key === l.key ? { ...r, fr: e.target.value } : r)))} maxLength={COMM_LEN.lineFr} aria-label={`第 ${i + 1} 句法语`} placeholder="Bonjour, je voudrais…" spellCheck={false} />
            <input value={l.zh} onChange={(e) => setLines((rows) => rows.map((r) => (r.key === l.key ? { ...r, zh: e.target.value } : r)))} maxLength={COMM_LEN.lineZh} aria-label={`第 ${i + 1} 句中文`} placeholder="中文" />
            <button type="button" className="icon-btn" onClick={() => setLines((rows) => rows.filter((r) => r.key !== l.key))} aria-label={`删除第 ${i + 1} 句`}>
              <X size={16} />
            </button>
          </div>
        ))}
        {lines.length < MAX_COMM_TOPIC_DIALOGUE && (
          <button type="button" className="link small" onClick={() => setLines((rows) => [...rows, { key: key(), speaker: rows.length % 2 ? "B" : "A", fr: "", zh: "" }])}>
            <Plus size={14} /> 加一句对话
          </button>
        )}
      </fieldset>
      {!editing && (
        <fieldset className="wf-field comm-form-rows">
          <legend>常用表达</legend>
          {phrases.map((ph, i) => (
            <div key={ph.key} className="comm-form-line">
              <input lang="fr" value={ph.fr} onChange={(e) => setPhrases((rows) => rows.map((r) => (r.key === ph.key ? { ...r, fr: e.target.value } : r)))} maxLength={COMM_LEN.phraseFr} aria-label={`第 ${i + 1} 条表达法语`} placeholder="法语表达" spellCheck={false} />
              <input value={ph.zh} onChange={(e) => setPhrases((rows) => rows.map((r) => (r.key === ph.key ? { ...r, zh: e.target.value } : r)))} maxLength={COMM_LEN.phraseZh} aria-label={`第 ${i + 1} 条表达中文`} placeholder="中文意思" />
              <select value={ph.register} onChange={(e) => setPhrases((rows) => rows.map((r) => (r.key === ph.key ? { ...r, register: e.target.value as CommRegister | "" } : r)))} aria-label={`第 ${i + 1} 条表达语域`}>
                <option value="">语域</option>
                {COMM_REGISTERS.map((r) => (
                  <option key={r} value={r}>
                    {COMM_REGISTER_LABEL[r]}
                  </option>
                ))}
              </select>
              <button type="button" className="icon-btn" onClick={() => setPhrases((rows) => rows.filter((r) => r.key !== ph.key))} aria-label={`删除第 ${i + 1} 条表达`}>
                <X size={16} />
              </button>
              {(ph.note || ph.reply) && (
                <p className="comm-form-row-extra">
                  {ph.note && <span>提示：{ph.note}</span>}
                  {ph.reply && (
                    <span>
                      回应：<span lang="fr">{ph.reply}</span>
                    </span>
                  )}
                </p>
              )}
            </div>
          ))}
          {phrases.length < MAX_COMM_TOPIC_PHRASES && (
            <button type="button" className="link small" onClick={() => setPhrases((rows) => [...rows, { key: key(), fr: "", zh: "", register: "" }])}>
              <Plus size={14} /> 加一条表达
            </button>
          )}
        </fieldset>
      )}
      <footer className="wf-actions">
        {editing && (
          <button type="button" className="btn btn-ghost btn-danger" onClick={() => void remove()}>
            <Trash2 size={16} /> 删除主题
          </button>
        )}
        <span className="wf-spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => props.onDone(null)}>
          取消
        </button>
        <button type="submit" className="btn btn-primary">
          {editing ? "保存" : "添加主题"}
        </button>
      </footer>
    </form>
  );
}

/* ---------- scenario ---------- */

function ScenarioForm(props: Extract<CommFormProps, { mode: "scenario" }>) {
  const cat = useCommCatalog();
  const editing = !!props.scenarioId;
  const original = props.scenarioId ? cat.scenarioById.get(props.scenarioId) : undefined;
  const [label, setLabel] = useState(original?.label ?? "");
  const [fr, setFr] = useState(original?.fr ?? "");
  const [desc, setDesc] = useState(original?.desc ?? "");
  if (editing && (!original || original.builtin)) return <p className="wf-empty">这个情景已经删除了。</p>;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const input = { label: label.trim(), fr: fr.trim(), desc: desc.trim() };
    if (!input.label) return void toast("要写情景名称", "warn");
    const r = props.scenarioId ? updateCommScenario(props.scenarioId, input) : createCommScenario(input);
    if (!r.ok) return void toast(r.error, "warn");
    toast(editing ? "已保存" : `已新建情景「${input.label}」`, "ok");
    props.onDone({ kind: "scenario", scenarioId: r.value });
  };

  const remove = async () => {
    if (!props.scenarioId || !original) return;
    const n = original.topics.length;
    if (!(await confirmAction({ title: `删除情景「${original.label}」？`, message: n ? `情景里的 ${n} 个主题和它们的表达会一起删除；已经加入卡组的词卡会保留。` : "这个情景还没有主题。", confirmLabel: "删除", danger: true }))) return;
    deleteCommScenario(props.scenarioId);
    toast("已删除");
    props.onDone({ kind: "scenario", scenarioId: null });
  };

  return (
    <form className="word-form comm-form" onSubmit={submit} aria-label={editing ? "编辑情景" : "新建情景"}>
      <div className="wf-row">
        <label className="wf-field">
          <span>情景名称 *</span>
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={COMM_LEN.scenarioLabel} placeholder="例如：运动与健身" aria-label="情景名称" autoFocus={!label} />
        </label>
        <label className="wf-field">
          <span>法语名称</span>
          <input lang="fr" value={fr} onChange={(e) => setFr(e.target.value)} maxLength={COMM_LEN.scenarioFr} placeholder="Sport & forme" aria-label="法语名称" spellCheck={false} />
        </label>
      </div>
      <label className="wf-field">
        <span>简介</span>
        <input value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={COMM_LEN.scenarioDesc} placeholder="这个情景里会遇到哪些交流。" aria-label="情景简介" />
      </label>
      <footer className="wf-actions">
        {editing && (
          <button type="button" className="btn btn-ghost btn-danger" onClick={() => void remove()}>
            <Trash2 size={16} /> 删除情景
          </button>
        )}
        <span className="wf-spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => props.onDone(null)}>
          取消
        </button>
        <button type="submit" className="btn btn-primary">
          {editing ? "保存" : "新建情景"}
        </button>
      </footer>
    </form>
  );
}
