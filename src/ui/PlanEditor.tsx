import { useMemo, useRef, useState } from "react";
import { useAtlas } from "../atlas/context";
import { requestFamilies, useFamilyStatus } from "../lib/families";
import { POS_OPTIONS } from "../lib/pos";
import { asDefaults, parseTotal } from "../store/daily";
import { rearrange, todayPlan } from "../store/session";
import { CORE_DECK, MAX_DAILY_NEW, journeyGuard, store, useStore, type WordScope } from "../store/store";
import { FamilyPicker } from "./FamilyPicker";
import { runJourney, useDueClock, type PlanRequest } from "./journey";
import { toast } from "./Toast";
import "../styles/plan-editor.css";

const modes = [["both", "两项都学"], ["review", "只复习"], ["new", "只学新词"], ["stop", "今天到此为止"]] as const;
const all: WordScope = { studyDecks: null, studyFamilies: null, studyPos: null };

function toggle(ids: string[] | null, id: string) {
  const next = ids?.includes(id) ? ids.filter(x => x !== id) : [...ids ?? [], id];
  return next.length ? next : null;
}

export default function PlanEditor({ request, day, busy, setBusy, close }: {
  request: PlanRequest; day: string; busy: boolean; setBusy: (value: boolean) => void; close: () => void;
}) {
  const atlas = useAtlas();
  const progress = useStore(s => s.progress);
  const settings = useStore(s => s.settings);
  const [scope, setScope] = useState(request.plan);
  const [mode, setMode] = useState(scope.mode);
  const [unlimited, setUnlimited] = useState(scope.dailyReviewCap === null);
  const [daily, setDaily] = useState(false);
  const [conflict, setConflict] = useState(false);
  const submitting = useRef(false);
  const family = useFamilyStatus(!!(scope.newScope.studyFamilies?.length || scope.reviewScope.studyFamilies?.length));
  const clock = useDueClock(progress.cards, day);
  // Count changes slice this fixed pool. Only a range, data or history change rebuilds it.
  const pool = useMemo(() => {
    void family;
    void clock;
    return todayPlan(atlas, progress, settings, { ...scope, dailyNew: MAX_DAILY_NEW, dailyReviewCap: null, mode: "both" });
  }, [atlas, progress, settings, scope, family, clock]);
  const [initialLearned] = useState(pool.learned);
  const [fresh, setFresh] = useState(() => String(request.extra === undefined ? scope.dailyNew : initialLearned + request.extra));
  const [review, setReview] = useState(() => String(scope.dailyReviewCap ?? ""));
  const dailyNew = parseTotal(fresh, MAX_DAILY_NEW);
  const dailyReviewCap = unlimited ? null : parseTotal(review, 300);
  const stopped = mode === "stop";
  const newOn = !stopped && mode !== "review" && dailyNew !== 0;
  const reviewOn = !stopped && mode !== "new" && dailyReviewCap !== 0;
  const blocked = (newOn && pool.newRange.loading) || (reviewOn && pool.reviewRange.loading);
  const stale = day !== request.guard.day || scope.day !== day || journeyGuard().defaults !== request.guard.defaults ||
    progress.datasetId !== request.guard.dataset ||
    (progress.journey?.generation ?? 0) !== request.guard.generation || progress.replacedAt !== request.guard.replaced;
  const disabled = busy || blocked || stale || conflict || dailyNew === undefined || dailyReviewCap === undefined;
  const decks = progress.coreMigrated ? progress.decks ?? [] : [{ id: CORE_DECK, name: "初始词本" }, ...progress.decks ?? []];

  async function apply() {
    if (disabled || submitting.current || dailyNew === undefined || dailyReviewCap === undefined) return;
    submitting.current = true;
    setBusy(true);
    const plan = { ...scope, mode, dailyNew, dailyReviewCap };
    let result = "";
    const ok = await runJourney(request.guard, "adjust", () => {
      const current = store.get();
      const next = rearrange(atlas, current.progress, current.settings, plan);
      store.progress(() => next);
      if (daily) store.settings(asDefaults(plan));
      const s = next.session;
      const n = s?.newIds.filter(id => !(id in s.graded)).length ?? 0;
      const r = s?.reviewIds.filter(id => !(id in s.graded)).length ?? 0;
      result = stopped ? "今天已暂停，可随时恢复" : `按最新进度安排 · 新词 ${n} · 复习 ${r}`;
    }, complete => {
      if (complete) toast(result, "ok");
    });
    submitting.current = false;
    setBusy(false);
    if (!ok) {
      setConflict(true);
      return;
    }
    close();
  }

  function side(key: "newScope" | "reviewScope") {
    const isNew = key === "newScope";
    const label = isNew ? "新词" : "复习";
    const max = isNew ? MAX_DAILY_NEW : 300;
    const total = isNew ? dailyNew : dailyReviewCap;
    const done = isNew ? pool.learned : pool.reviewed;
    const available = isNew ? pool.fresh.length : pool.due.length;
    const on = isNew ? newOn : reviewOn;
    const range = isNew ? pool.newRange : pool.reviewRange;
    const need = total == null ? available : Math.max(0, total - done);
    const value = scope[key];
    const change = (patch: Partial<WordScope>) => setScope({ ...scope, [key]: { ...value, ...patch } });
    const invalid = range.invalid || (isNew && pool.invalidTopic);
    const validDecks = value.studyDecks?.filter(id => decks.some(d => d.id === id)) ?? null;
    const chosen = value.studyDecks === null ? "全部卡组" : value.studyDecks.map(id => decks.find(d => d.id === id)?.name ?? "失效卡组").join("、") || "失效卡组";
    const pos = POS_OPTIONS.filter(([id]) => value.studyPos?.includes(id)).map(([, name]) => name).join("、");
    return <section className="plan-side" aria-label={label + "计划"}>
      <div className="plan-line">
        <label htmlFor={"goal-" + key}><strong>{label}</strong> 今日总量</label>
        {!isNew && <label><input type="checkbox" checked={unlimited} onChange={e => setUnlimited(e.target.checked)} /> 不限</label>}
        <input id={"goal-" + key} className="plan-total" type="text" inputMode="numeric" aria-label={label + "今日总量"}
          value={total === null ? "不限" : isNew ? fresh : review} disabled={total === null} aria-invalid={total === undefined}
          placeholder={"0–" + max} onChange={e => (isNew ? setFresh : setReview)(e.target.value)} />
      </div>
      {total === undefined && <p role="alert">{label}请填写 0–{max} 的整数</p>}
      <p className="plan-amount" aria-live="polite">
        已做 <b>{done}</b> · {total === undefined ? "请修正总量" : total === 0 ? "目标为零" : !on ? "已暂停" : range.loading ? "等待词族数据" :
          <>可安排 <b>{Math.min(available, need)}</b>{need > available && <strong> · 候选不足，缺 {need - available}</strong>}</>}
      </p>
      {!isNew && !range.loading && <p className="small muted">范围内另有 {on ? Math.max(0, available - need) : available} 个到期待排 · 范围外 {pool.otherDue} 个</p>}
      {invalid && <p role="alert">有范围已失效，请重新选择。</p>}
      <details>
        <summary>{label}范围<span>{chosen} · {pos || (value.studyPos ? "失效词性" : "全部词性")} · {value.studyFamilies ? value.studyFamilies.length + " 个词族" : "全部词族"}
          {isNew && scope.focusTopic && " · " + (atlas.topics?.find(([id]) => id === scope.focusTopic)?.[1] ?? "失效主题")}</span></summary>
        <div className="plan-options">
          <button className="link" onClick={() => setScope({ ...scope, [key]: all, ...(isNew ? { focusTopic: null } : {}) })}>重置{label}范围</button>
          <fieldset><legend>卡组</legend>
            <button aria-pressed={value.studyDecks === null} onClick={() => change({ studyDecks: null })}>全部卡组</button>
            {decks.map(d => <button key={d.id} aria-pressed={!!value.studyDecks?.includes(d.id)} onClick={() => change({ studyDecks: toggle(validDecks, d.id) })}>{d.name}</button>)}
          </fieldset>
          <fieldset><legend>词性</legend>
            <button aria-pressed={value.studyPos === null} onClick={() => change({ studyPos: null })}>全部词性</button>
            {POS_OPTIONS.map(([id, title]) => <button key={id} aria-pressed={!!value.studyPos?.includes(id)} onClick={() => change({ studyPos: toggle(value.studyPos, id) })}>{title}</button>)}
          </fieldset>
          <FamilyPicker study side={label} draftDecks={value.studyDecks} value={value.studyFamilies}
            onChange={ids => change({ studyFamilies: ids.length ? ids : null })} />
          {isNew && <>
            <label>初始词本主题<select value={scope.focusTopic ?? ""} onChange={e => setScope({ ...scope, focusTopic: e.target.value || null })}>
              <option value="">按学习路线</option>
              {atlas.topics?.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select></label>
            <label>新词起点<select value={scope.startLevel} onChange={e => setScope({ ...scope, startLevel: Number(e.target.value) })}>
              {atlas.cefr?.map((level, i) => <option key={i} value={i}>{level}</option>)}
            </select></label>
          </>}
        </div>
      </details>
    </section>;
  }

  return <>
    <h2 className="sheet-title">调整今日计划</h2>
    <p className="muted small">已做的词会保留。暂停只影响今天，切回「两项都学」即可恢复。</p>
    {request.previous && <p className="plan-notice">应用后将用今日计划替换{request.previous}，保留已计分的成绩。{request.previous === "旧版旅程" && "旧版总量按已做和未评分名单估算，请核对来源和范围。"}</p>}
    {request.previous === "旧版旅程" && (scope.dailyNew > MAX_DAILY_NEW || (scope.dailyReviewCap ?? 0) > 300) &&
      <p className="plan-notice">旧版任务超过可编辑上限。请主动选择新的总量，或取消后继续原旅程。</p>}
    {request.extra !== undefined && dailyNew === initialLearned + request.extra &&
      <p className="plan-notice">已做 {initialLearned} + 追加 {request.extra}，今日新词总量 {dailyNew}</p>}
    <div className="plan-modes" inert={busy} role="group" aria-label="今日学习模式">
      {modes.map(([value, text]) => <button key={value} aria-pressed={mode === value} onClick={() => setMode(value)}>{text}</button>)}
    </div>
    <div className="plan-grid" inert={busy}>{side("newScope")}{side("reviewScope")}</div>
    <footer className="plan-submit">
      {stale || conflict ? <p role="alert">计划、日期或存储状态已变化。请关闭后重新打开，核对最新进度。</p> :
        blocked && <p role="status">{family === "error" ? <>词族加载失败 <button className="link" onClick={requestFamilies}>重试</button></> : "正在加载词族…"}</p>}
      <label><input type="checkbox" disabled={busy} checked={daily} onChange={e => setDaily(e.target.checked)} /> 同时保存为每日设置（两项总量和范围）</label>
      <div><button className="btn btn-ghost" disabled={busy} onClick={close}>取消</button>
        <button className="btn btn-primary" disabled={disabled} onClick={() => void apply()}>{busy ? "正在保存…" : daily ? "应用并保存每日" : "仅应用到今天"}</button></div>
    </footer>
  </>;
}
