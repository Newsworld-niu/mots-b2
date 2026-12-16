import { effectivePlan, parseTotal } from "../store/daily";
import { journeyGuard, type WordScope } from "../store/store";
import { runJourney, saveDefaults, startDaily, useDueClock, usePlanEditor } from "../ui/journey";
import { ArrowRight, BookMarked, BookOpen, Calendar, Check, Compass, Download, Flame, GraduationCap, Headphones, Keyboard, Layers, MessageSquareQuote, Mic, SlidersHorizontal, Sparkles, Sprout, Target } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { prefetch, useAtlas, useEntry } from "../atlas/context";
import { useGrammarMeta } from "../atlas/grammar";
import { cloudSyncHealthy, downloadBackupFile, isBackupSnoozedToday, snoozeBackupToday } from "../lib/backup";
import { DRILL_QUESTIONS_COUNT } from "../lib/drill-schema";
import { EXPRESSIONS_COUNT } from "../lib/expr-schema";
import { requestFamilies, useFamilyStatus } from "../lib/families";
import { go, href, openWord } from "../lib/router";
import { cue } from "../lib/sound";
import { buildPrepSchedule, reconcileDailyTasks, type PrepKind } from "../lib/study-plan";
import { hashSeed } from "../lib/text";
import { dueGrammarCountFromMeta, untouchedGrammarErrorCount, useMistakeDue } from "../store/grammar-due";
import { buildSession, needsFamilies, isTaughtReady, masteredCount, todayPlan } from "../store/session";
import { isMastered } from "../store/srs";
import { latestLoungeResume } from "../lib/lounge-resume";
import { dayKey, MAX_DAILY_NEW, needsBackupReminder, store, useStore, useStoreShallow } from "../store/store";
import { unifiedStreakOf, unifiedWeek } from "../lib/activity";
import { useSyncState } from "../sync/state";
import { Highlight, Pronounce } from "../ui/WordText";
import { Illustration, plateArticle } from "../ui/Illustration";
import { Ring } from "../ui/Ring";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";

const LazyGalaxy = lazy(() => import("../galaxy/Galaxy").then((m) => ({ default: m.Galaxy })));
const LazyHomeDictionary = lazy(() => import("../ui/HomeDictionary").then((m) => ({ default: m.HomeDictionary })));
const LazyPlacementTest = lazy(() => import("../ui/PlacementTest").then((m) => ({ default: m.PlacementTest })));
const LazyCockpitInsights = lazy(() => import("../ui/CockpitInsights").then((m) => ({ default: m.CockpitInsights })));

const BRAND = `${import.meta.env?.BASE_URL ?? "/"}brand`;
/** Topics without their own tile art borrow a related one. */
const TOPIC_ART: Record<string, string> = { people: "society" };

/** Enter or Space activates a card-like control (role="button"). */
const activateOn = (fn: () => void) => (e: ReactKeyboardEvent) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    fn();
  }
};

function scopeLabel(scope: WordScope) {
  return [
    scope.studyDecks && `${scope.studyDecks.length} 个卡组`,
    scope.studyPos && `${scope.studyPos.length} 种词性`,
    scope.studyFamilies && `${scope.studyFamilies.length} 个词族`,
  ].filter(Boolean).join(" · ");
}

type Goal = "everyday" | "exam";

/** 日常进阶 / 备考冲刺: one click switches what the home page puts first. */
function ModeSwitch({ goal }: { goal: Goal }) {
  const set = (next: Goal) => {
    if (next === goal) return;
    store.settings({ goal: next });
    toast(next === "exam" ? "已切换到「备考冲刺」：首页按考期安排听说读写" : "已切换到「日常进阶」：首页只保留今日学习清单", "ok");
  };
  return (
    <div className="segmented today-mode" role="group" aria-label="学习模式">
      <button type="button" aria-pressed={goal === "everyday"} className={goal === "everyday" ? "is-on" : ""} onClick={() => set("everyday")}>
        <Sprout size={14} /> 日常进阶
      </button>
      <button type="button" aria-pressed={goal === "exam"} className={goal === "exam" ? "is-on" : ""} onClick={() => set("exam")}>
        <GraduationCap size={14} /> 备考冲刺
      </button>
    </div>
  );
}

/** French greeting: "bonjour" until evening, then "bonsoir". */
const greetingFr = (h: number) => (h < 5 || h >= 18 ? "Bonsoir" : "Bonjour");

function greeting(h: number) {
  if (h < 5) return "夜深了";
  if (h < 11) return "早上好";
  if (h < 14) return "中午好";
  if (h < 18) return "下午好";
  return "晚上好";
}

export function streakOf(days: Record<string, { r: number }>) {
  let n = 0;
  const d = new Date();
  if (!(days[dayKey(d)]?.r > 0)) d.setDate(d.getDate() - 1);
  while (days[dayKey(d)]?.r > 0) {
    n++;
    d.setDate(d.getDate() - 1);
  }
  return n;
}

export function Today() {
  const atlas = useAtlas();
  const progress = useStoreShallow((s) => ({
    cards: s.progress.cards,
    days: s.progress.days,
    session: s.progress.session,
    vocab: s.progress.vocab,
    today: s.progress.today,
    journey: s.progress.journey,
    decks: s.progress.decks,
    hidden: s.progress.hidden,
    coreMigrated: s.progress.coreMigrated,
    custom: s.progress.custom,
    edits: s.progress.edits,
    suspendedLeeches: s.progress.suspendedLeeches,
    gram: s.progress.gram,
    gramDays: s.progress.gramDays,
    gramTags: s.progress.gramTags,
    conjDays: s.progress.conjDays,
    expr: s.progress.expr,
    customExpr: s.progress.customExpr,
    essays: s.progress.essays,
    essayTasks: s.progress.essayTasks,
    essayNotes: s.progress.essayNotes,
    speakCorrections: s.progress.speakCorrections,
    compMisses: s.progress.compMisses,
    noteCards: s.progress.noteCards,
    examLog: s.progress.examLog,
    drillDays: s.progress.drillDays,
    placement: s.progress.placement,
    speakingSessions: s.progress.speakingSessions,
    listenSources: s.progress.listenSources,
    texts: s.progress.texts,
    bookProgress: s.progress.bookProgress,
    mediaProgress: s.progress.mediaProgress,
    loungeDays: s.progress.loungeDays,
    mistakes: s.progress.mistakes,
  }));
  const settings = useStore((s) => s.settings);
  const { day, show, editor } = usePlanEditor();
  const target = useMemo(() => effectivePlan(progress, settings, day), [progress, settings, day]);
  const family = useFamilyStatus(needsFamilies(target) || !!target.reviewScope.studyFamilies?.length);
  const clock = useDueClock(progress.cards, day);
  const plan = useMemo(() => {
    void family;
    void clock;
    return todayPlan(atlas, progress, settings, target);
  }, [atlas, progress, settings, target, family, clock]);
  // Warm the first cards of today's journey so the session opens instantly.
  const firstIds = [...plan.due.slice(0, 4), ...plan.fresh.slice(0, 6)].join(",");
  useEffect(() => {
    const ids = firstIds.split(",").filter(Boolean);
    const t = window.setTimeout(() => void prefetch(atlas, ids), 800);
    return () => window.clearTimeout(t);
  }, [atlas, firstIds]);
  const now = new Date();
  const today = progress.days[dayKey()];
  const streak = unifiedStreakOf(progress, now);
  const active = progress.session && !progress.session.finished && progress.session.index < progress.session.steps.length ? progress.session : null;
  const carry = active && dayKey(new Date(active.started)) !== day;
  const selected = active?.source === "selection";
  const guard = journeyGuard();
  const total = plan.due.length + plan.fresh.length;
  const doneToday = today?.r ?? 0;
  const stopped = target.mode === "stop";
  const gap = plan.newShort + plan.reviewShort;
  const applicable = (plan.newOn && plan.learned > 0) || (plan.reviewOn && plan.reviewed > 0);
  const scheduled = plan.newOn || plan.reviewOn;
  const achieved = !stopped && !plan.blocked && !gap && !total && applicable;
  const newScope = [scopeLabel(target.newScope), atlas.topics?.find(([id]) => id === target.focusTopic)?.[1]].filter(Boolean).join(" · ");
  const reviewScope = scopeLabel(target.reviewScope);
  const status = stopped ? "今天已暂停" : plan.blocked ? family === "error" ? "词族加载失败" : "正在加载词族…" :
    !scheduled ? "今日未安排" : gap ? "候选不足" : achieved ? "今日已达标" : active ? "旅程进行中" : !total ? "暂无到期词" : "今日旅程";
  const completed = plan.learned + plan.reviewed;
  const goal = (plan.newOn ? Math.max(plan.learned, target.dailyNew) : plan.learned) +
    (plan.reviewOn ? Math.max(plan.reviewed, target.dailyReviewCap ?? plan.reviewed + plan.due.length) : plan.reviewed);
  const canStart = !!active || (!plan.blocked && total > 0);
  const detail = status + (active ? ` · 还剩 ${active.steps.length - active.index} 步` : "") +
    (!plan.blocked && total ? ` · 待学 ${plan.fresh.length} · 待复习 ${plan.due.length}` : "");

  const goalMode: Goal = settings.goal === "exam" ? "exam" : "everyday";
  const examMode = goalMode === "exam";
  const [more, setMore] = useState("");
  const [placeOpen, setPlaceOpen] = useState(false);
  const [discoverOpen, setDiscoverOpen] = useState(() => !Object.keys(progress.cards).length && !settings.examDate);
  const [icebreakerDismissed, setIcebreakerDismissed] = useState(() => {
    try {
      return localStorage.getItem("fb2.icebreaker.dismissed") === "1";
    } catch {
      return false;
    }
  });
  const sync = useSyncState();
  const [backupDismissed, setBackupDismissed] = useState(isBackupSnoozedToday);
  const backupDue = useStoreShallow((s) => needsBackupReminder(s.progress, s.settings.lastBackupAt));
  const moreN = parseTotal(more, MAX_DAILY_NEW - plan.learned);
  const start = () => {
    if (!canStart) return show();
    void startDaily(atlas, guard, !!active, () => {
      if (settings.sfx) void cue("start");
      go({ page: "learn" });
    });
  };
  const practiceAgain = () => {
    void runJourney(guard, "replace", () => {
      const { progress: latest, settings: current } = store.get();
      const ids = todayPlan(atlas, latest, current, target).again;
      if (ids.length) store.progress(p => ({ ...p, session: buildSession(atlas, p, { ...current, studyDecks: target.reviewScope.studyDecks }, { ids }) }));
    }, () => go({ page: "learn" }));
  };
  const extra = (n: number) => show({ mode: target.mode === "review" ? "both" : stopped ? "new" : target.mode }, n);

  const { data: grammar } = useGrammarMeta();
  const grammarDueCount = useMemo(() => dueGrammarCountFromMeta(grammar?.points, progress), [grammar, progress]);
  const grammarUntouchedErrors = useMemo(() => untouchedGrammarErrorCount(grammar?.points, progress), [grammar, progress]);
  const prep = useMemo(
    () =>
      buildPrepSchedule({
        progress,
        settings,
        vocabMinutes: plan.minutes,
        dueCount: plan.due.length,
        freshCount: plan.fresh.length,
        grammarDueCount,
        grammarUntouchedErrors,
      }),
    [progress, settings, plan.minutes, plan.due.length, plan.fresh.length, grammarDueCount, grammarUntouchedErrors],
  );

  const launchPrepTask = (kind: PrepKind) => {
    if (kind === "listen") return go({ page: "listen" });
    if (kind === "read") return go({ page: "examread" });
    if (kind === "essay") return go({ page: "essay" });
    if (kind === "speak") return go({ page: "speak" });
    if (kind === "grammar") return go({ page: "grammar" });
    start();
  };

  const week = unifiedWeek(progress, now);

  const dailyStatus = reconcileDailyTasks(prep.tasks, progress, now, { done: achieved, detail });
  const dk = dayKey(now);
  const microDone = dailyStatus.listen.done || dailyStatus.read.done || dailyStatus.speak.done || (progress.loungeDays?.[dk] ?? 0) > 0;

  const learned = Object.keys(progress.cards).length;
  const beginnerIce = !examMode || settings.startLevel < 2;
  const mastered = masteredCount(progress);
  const mistakeDue = useMistakeDue(progress);
  const loungeResume = useMemo(() => latestLoungeResume(progress), [progress]);
  const teaser = (active ? active.newIds.filter(id => !(id in active.graded)) : plan.fresh).slice(0, 5).map((id) => atlas.byId.get(id)!).filter(Boolean);

  return (
    <div className="page today">
      <header className="greet">
        <div>
          <p className="eyebrow">
            {greeting(now.getHours())} · {now.getMonth() + 1}月{now.getDate()}日 · 星期{"日一二三四五六"[now.getDay()]}
          </p>
          <h1 className="display">
            <span lang="fr">{greetingFr(now.getHours())}</span>，探索者。
          </h1>
          <ModeSwitch goal={goalMode} />
        </div>
        <dl className="greet-stats">
          <div className={streak ? "is-hot" : ""}>
            <dt><Flame size={14} /> 连续</dt>
            <dd>{streak}<small>天</small></dd>
          </div>
          <div>
            <dt>今日答题</dt>
            <dd>{doneToday}</dd>
          </div>
          <div>
            <dt>已点亮</dt>
            <dd>{learned.toLocaleString()}</dd>
          </div>
        </dl>
      </header>
      <section className="today-dict-section" aria-label="快速查词">
        <Suspense fallback={null}>
          <LazyHomeDictionary />
        </Suspense>
      </section>

      {backupDue.remind && !cloudSyncHealthy(sync) && !backupDismissed && (
        <aside className="backup-remind" role="status">
          <span>
            已超过 {backupDue.daysSince} 天未导出备份（Safari 等浏览器可能清理本地数据），建议保存一份 JSON 备份。
          </span>
          <div className="backup-remind-actions">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void downloadBackupFile()}>
              <Download size={14} /> 立即导出
            </button>
            <button
              type="button"
              className="link small"
              onClick={() => {
                snoozeBackupToday();
                setBackupDismissed(true);
              }}
            >
              今天先不提醒
            </button>
          </div>
        </aside>
      )}

      <section className={`journey ${total === 0 && !active ? "is-clear" : ""}`}>
        <img className="journey-art" src={`${BRAND}/hero.webp`} alt="" fetchPriority="high" />
        <div className="journey-body">
          <div className="journey-heading">
            <p className="eyebrow eyebrow-light">{status}</p>
            <button className="btn btn-glass btn-sm" onClick={() => show()}><SlidersHorizontal size={16} /> 调整今日计划</button>
          </div>
          <div className="journey-totals">
            <div><h2>新词 <b>{plan.learned}</b>/{target.dailyNew}</h2>
              <span>{!plan.newOn ? target.dailyNew ? "已暂停" : "目标为零" : plan.newRange.loading ? "等待词族" : `可学 ${plan.fresh.length}`}
                {plan.newShort > 0 && ` · 缺 ${plan.newShort}`}</span>
              {newScope && <span>{newScope}</span>}
            </div>
            <div><h2>复习 <b>{plan.reviewed}</b>/{target.dailyReviewCap ?? "不限"}</h2>
              <span>{!plan.reviewOn ? target.dailyReviewCap === 0 ? "目标为零" : "已暂停" : plan.reviewRange.loading ? "等待词族" : `范围内剩余 ${plan.due.length}`}
                {plan.reviewShort > 0 && ` · 缺 ${plan.reviewShort}`}</span>
              {reviewScope && <span>{reviewScope}</span>}
            </div>
          </div>
          {(active || (!plan.blocked && total > 0)) && <p className="journey-lede">
            {active && <>{carry ? "往日" : ""}{selected ? "自选旅程" : active.source ? "学习旅程" : "旧版旅程"} · 还剩 {active.steps.length - active.index} 步</>}
            {!plan.blocked && total > 0 && <>{active && " · "}{active && !selected && !carry ? "" : "今日计划剩余"}约 {plan.minutes} 分钟</>}
          </p>}
          {(plan.blocked || plan.reviewRange.loading) && family === "error" && <button className="btn btn-glass btn-sm" onClick={requestFamilies}>重试加载词族</button>}
          {(plan.newRange.invalid || plan.invalidTopic || plan.reviewRange.invalid) &&
            <p className="journey-lede">{[(plan.newRange.invalid || plan.invalidTopic) && "新词", plan.reviewRange.invalid && "复习"].filter(Boolean).join("、")}范围有失效项，请重新选择。</p>}
          {!!(plan.overflowDue || plan.otherDue) && <p className="journey-lede">范围内另有 {plan.overflowDue} 个到期待排 · 范围外 {plan.otherDue} 个到期</p>}
          {teaser.length > 0 && (
            <div className="teaser" aria-label="今天将遇见的新词">
              {teaser.map((w, i) => (
                <Illustration key={w.id} src={atlas.img(w, "thumb")} word={w.word} topic={w.topic} className={`teaser-${i}`} art={plateArticle(w)} />
              ))}
              <span>今天会遇见它们</span>
            </div>
          )}
          <div className="journey-actions">
            {canStart && <button className="btn btn-primary btn-xl" onClick={start}>
              {active ? "继续旅程" : "开始今天的旅程"} <ArrowRight size={20} />
            </button>}
            {!active && !!plan.again.length && <button className="btn btn-glass" onClick={practiceAgain}>再练今日已做的 {plan.again.length} 个到期词</button>}
            {!active && !total && <button className="btn btn-glass" onClick={() => go({ page: "practice" })}>
              <Keyboard size={18} /> 打字练习
            </button>}
            {!active && plan.learned < MAX_DAILY_NEW && <form className="journey-more" noValidate onSubmit={e => {
              e.preventDefault();
              if (moreN) extra(moreN);
            }}>
              <label>今天追加<input type="text" inputMode="numeric" value={more} onChange={e => setMore(e.target.value)}
                placeholder="5" aria-label="今天要学的新词数" />个新词</label>
              <button className="btn btn-glass" disabled={!moreN}>预览总量{moreN ? " " + (plan.learned + moreN) : ""}</button>
              {more && !moreN && <small role="alert">请输入 1–{MAX_DAILY_NEW - plan.learned} 的整数</small>}
            </form>}
          </div>
        </div>
      </section>
      {editor}

      {!icebreakerDismissed && learned < 5 && !(progress.examLog?.length) && (
        <section className="panel today-icebreaker" aria-label={beginnerIce ? "3 分钟快速上手" : "3 分钟快速体验 DELF B2"}>
          <div className="panel-head">
            <div>
              <p className="eyebrow">{beginnerIce ? "新手 3 分钟上手 · 从零开始" : "新手 3 分钟破冰 · DELF B2"}</p>
              <h2>无需配置 Key，先完成这 3 步体验闭环</h2>
            </div>
            <button
              type="button"
              className="link small"
              onClick={() => {
                setIcebreakerDismissed(true);
                try {
                  localStorage.setItem("fb2.icebreaker.dismissed", "1");
                } catch {
                  /* optional */
                }
              }}
            >
              收起引导
            </button>
          </div>
          <div className="today-icebreaker-steps">
            {beginnerIce ? (
              <>
                <button type="button" className="icebreaker-step" onClick={() => extra(5)}>
                  <span className="chip">第 1 步 · 1 分钟</span>
                  <b>完成第一组核心词卡</b>
                  <small>预览今天再学 5 个新词的安排</small>
                </button>
                <button type="button" className="icebreaker-step" onClick={() => go({ page: "conj" })}>
                  <span className="chip">第 2 步 · 1 分钟</span>
                  <b>查一个常见动词变位</b>
                  <small>être、avoir、aller……现在时一张表看清</small>
                </button>
                <button type="button" className="icebreaker-step" onClick={() => go({ page: "lounge" })}>
                  <span className="chip">第 3 步 · 1 分钟</span>
                  <b>逛逛双语漫游馆微读</b>
                  <small>短故事与短片，不计分，点词即查</small>
                </button>
              </>
            ) : (
              <>
                <button type="button" className="icebreaker-step" onClick={() => extra(5)}>
                  <span className="chip">第 1 步 · 1 分钟</span>
                  <b>5 词快速热身</b>
                  <small>预览今天再学 5 个新词的安排</small>
                </button>
                <button type="button" className="icebreaker-step" onClick={() => go({ page: "read" })}>
                  <span className="chip">第 2 步 · 1 分钟</span>
                  <b>精读一篇免 AI B2 报刊</b>
                  <small>即点即查词典与句级跟读，直接对接真题题材</small>
                </button>
                <button type="button" className="icebreaker-step" onClick={() => go({ page: "essay" })}>
                  <span className="chip">第 3 步 · 1 分钟</span>
                  <b>看一遍高分作文批改样张</b>
                  <small>免 Key 预览官方五项评分表与润色对照</small>
                </button>
              </>
            )}
          </div>
        </section>
      )}

      <div className="today-primary-grid">
        {!examMode ? (
          <section className="panel prep-card today-checklist" aria-label="今日学习清单">
            <div className="prep-head">
              <div className="prep-meta">
                <p className="eyebrow">今日学习清单 · 词汇记忆 · 语法精讲 · 听说微读</p>
                <h2 className="today-checklist-title">每天三小步，稳稳往前走</h2>
              </div>
              <div className="prep-head-actions">
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPlaceOpen(true)}>
                  <Compass size={15} /> {progress.placement ? `重测定级（${atlas.cefr[progress.placement.level] ?? "B1"}）` : "测测我的水平"}
                </button>
              </div>
            </div>
            <ol className="prep-tasks">
              <li className={`prep-task is-vocab${dailyStatus.vocab.done ? " is-done" : ""}`}>
                <span className="today-checklist-icon" aria-hidden="true">{dailyStatus.vocab.done ? <Check size={16} /> : <Sparkles size={16} />}</span>
                <div className="prep-task-body">
                  <div className="prep-task-top">
                    <b>词汇记忆</b>
                    {!!total && !plan.blocked && <span className="prep-task-time">约 {plan.minutes} 分钟</span>}
                  </div>
                  <small className="muted">{detail}</small>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={start}>
                  {active ? "继续" : canStart ? "去背词" : "调整计划"} <ArrowRight size={14} />
                </button>
              </li>
              <li className={`prep-task is-grammar${dailyStatus.grammar.done ? " is-done" : ""}`}>
                <span className="today-checklist-icon" aria-hidden="true">{dailyStatus.grammar.done ? <Check size={16} /> : <Layers size={16} />}</span>
                <div className="prep-task-body">
                  <div className="prep-task-top">
                    <b>语法精讲</b>
                    <span className="prep-task-time">约 8 分钟</span>
                  </div>
                  <small className="muted">
                    {dailyStatus.grammar.done
                      ? dailyStatus.grammar.detail
                      : grammarDueCount > 0
                        ? `${grammarDueCount} 个语法点到期，练一轮巩固`
                        : "读一个语法点的讲解，再做 8 道小练习"}
                  </small>
                </div>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => go({ page: "grammar" })}>
                  {grammarDueCount > 0 ? "去复习" : "去学语法"} <ArrowRight size={14} />
                </button>
              </li>
              <li className={`prep-task is-listen${microDone ? " is-done" : ""}`}>
                <span className="today-checklist-icon" aria-hidden="true">{microDone ? <Check size={16} /> : <BookOpen size={16} />}</span>
                <div className="prep-task-body">
                  <div className="prep-task-top">
                    <b>听说微读</b>
                    <span className="prep-task-time">约 5 分钟</span>
                  </div>
                  <small className="muted">{microDone ? "今天已经听过、读过或开过口了" : "漫游馆读一小段双语故事，或说一分钟口语"}</small>
                </div>
                <div className="today-checklist-actions">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => go({ page: "lounge" })}>
                    去微读 <ArrowRight size={14} />
                  </button>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => go({ page: "drill" })}>
                    <Mic size={14} /> 说一分钟
                  </button>
                </div>
              </li>
            </ol>
          </section>
        ) : (
          <section className="panel prep-card" aria-label="今日备考调度">
            <div className="prep-head">
              <div className="prep-meta">
                <p className="eyebrow">
                  今日备考调度 · {settings.examTrack === "tcf" ? "TCF 全科" : settings.examTrack === "tef" ? "TEF 新政" : "DELF B2"}
                </p>
                <div className="prep-pills">
                  <button type="button" className="prep-pill" onClick={() => go({ page: "me" })}>
                    <Calendar size={14} />
                    {prep.daysLeft === null
                      ? "未设考期 · 点此设定"
                      : prep.daysLeft > 0
                        ? `距考还有 ${prep.daysLeft} 天`
                        : prep.daysLeft === 0
                          ? "考试就在今天"
                          : "已过设定考期"}
                  </button>
                  <span className="prep-pill">
                    <Target size={14} />{" "}
                    {settings.examTrack === "tcf"
                      ? "CEFR B2：听读 400+ · 写说 10+"
                      : settings.examTrack === "tef"
                        ? "CEFR B2：各科 400+"
                        : `目标 ${prep.targetScore}/100（均 ${prep.targetPerPart}/25）`}
                  </span>
                  {settings.examTrack === "tcf" && (
                    <span className="prep-pill" title="加拿大移民 NCLC 7 与 CEFR B2 是两套标准，分数线不同">
                      移民 NCLC 7：听 458+ · 读 453+ · 写说 10+
                    </span>
                  )}
                  {settings.examTrack === "tef" && (
                    <span className="prep-pill" title="加拿大移民 NCLC 7 与 CEFR B2 是两套标准，分数线不同">
                      移民 NCLC 7：听读 434+ · 写说 456+
                    </span>
                  )}
                  <button type="button" className="prep-pill" onClick={() => go({ page: "me" })}>
                    每日预算 {prep.totalMinutes} 分钟
                  </button>
                  {prep.phase === "urgent" && (
                    <span className="prep-pill is-urgent">考前 30 天内 · 冲刺模式</span>
                  )}
                </div>
              </div>
              <div className="prep-head-actions">
                <a className="btn btn-ghost btn-sm" href="#/practice">
                  <Target size={15} /> 四科实测总览
                </a>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPlaceOpen(true)}>
                  <Compass size={15} /> {progress.placement ? `重测定级（${atlas.cefr[progress.placement.level] ?? "B1"}）` : "摸底定级"}
                </button>
              </div>
            </div>

            {prep.vocabOverCap && (
              <div className="prep-warn" role="status">
                <span>
                  {prep.phase === "urgent" ? `考前 ${prep.daysLeft} 天冲刺` : "距考不足 6 个月"}：当前背词预计 {prep.vocabRawMinutes} 分钟（占今日 {prep.vocabSharePct}%），建议控制在 ≤{prep.vocabCapPct}%（≤{prep.vocabCapMinutes} 分钟）。
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => show({ dailyNew: prep.suggestedDailyNew })}
                >
                  预览今日新词总量 {prep.suggestedDailyNew}
                </button>
              </div>
            )}

            <ol className="prep-tasks">
              {prep.tasks.map((t) => {
                const st = dailyStatus[t.kind];
                return (
                  <li key={t.kind} className={`prep-task is-${t.kind}${st?.done ? " is-done" : ""}`}>
                    <div className="prep-task-body">
                      <div className="prep-task-top">
                        <b>
                          {st?.done ? "✓ " : ""}
                          {t.title}
                        </b>
                        <span className="prep-task-time">
                          {t.minutes} 分钟 · {t.sharePct}%
                        </span>
                      </div>
                      <small className="muted">
                        {t.kind === "vocab" ? detail : (st?.done ? `${st.detail} · ` : "") + t.reason}
                      </small>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => launchPrepTask(t.kind)}>
                      {t.kind === "vocab" ? active ? "继续旅程学习" : canStart ? "去背词" : "调整计划" : st?.done ? "再练一次" : t.cta} <ArrowRight size={14} />
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        )}
        <div className="today-side">
          <section className="panel streak-panel">
            <div className="panel-head">
              <h2 className="eyebrow">这一周</h2>
              <span className={`streak ${streak ? "is-on" : ""}`}>
                <Flame size={16} /> 连续 {streak} 天
              </span>
            </div>
            <div className="streak-body">
              <Ring value={goal && scheduled && !plan.blocked ? Math.min(1, completed / goal) : 0} size={112} stroke={8} tone="terra">
                <b>{completed}</b>
                <small>{stopped ? "已暂停" : !scheduled ? "未安排" : achieved ? "已达标" : gap ? "候选不足" : "已做词数"}</small>
              </Ring>
              <ol className="week">
                {week.map((d) => (
                  <li key={d.k} className={`${d.v ? "is-on" : ""} ${d.today ? "is-today" : ""}`} title={`${d.k}：${d.v} 题`}>
                    <span style={{ "--h": Math.min(1, d.v / 40) } as React.CSSProperties} />
                    <small>{d.label}</small>
                  </li>
                ))}
              </ol>
            </div>
            <dl className="mini-stats">
              <div>
                <dt>已点亮</dt>
                <dd>{learned.toLocaleString()}</dd>
              </div>
              <div>
                <dt>已掌握</dt>
                <dd>{mastered.toLocaleString()}</dd>
              </div>
              <div>
                <dt>全部词汇</dt>
                <dd>{atlas.count.toLocaleString()}</dd>
              </div>
            </dl>
          </section>

          <section className="panel today-quick-links" aria-label="B2 专项直达">
            <h2 className="eyebrow">专项训练直达</h2>
            <div className="today-quick-grid">
              <button type="button" className="btn btn-ghost" onClick={() => go({ page: "real" })}>
                <Headphones size={16} /> 真实电台 RFI
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => go({ page: "reflow" })}>
                <BookMarked size={16} /> 统一错题中心{mistakeDue.total > 0 ? ` (${mistakeDue.total})` : ""}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => go({ page: "expr" })}>
                高频论证表达
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => go({ page: "mock" })}>
                全真模考
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => go({ page: "conj" })}>
                动词变位
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => go({ page: "compare" })}>
                易混词辨析
              </button>
            </div>
          </section>
        </div>
      </div>
      <Suspense fallback={null}>
        <LazyCockpitInsights />
      </Suspense>

      <section className="panel today-lounge-card" aria-label="漫游 · 书影音馆">
        <div className="panel-head">
          <div>
            <p className="eyebrow">漫游 · 书影音馆 · Flânerie</p>
            <p>
              {!achieved
                ? "脑子转不动了？去翻两页法语故事或看支短片，不计分、不催复习 →"
                : `${examMode ? "今日备考收工" : "今日学习收工"} · 去漫游馆听场雨声读篇睡前法语 →`}
            </p>
          </div>
          <div className="backup-remind-actions">
            {loungeResume && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() =>
                  go({
                    page: "lounge",
                    shelf: loungeResume.shelf,
                    item: loungeResume.item,
                    ...(loungeResume.ch !== undefined ? { ch: String(loungeResume.ch) } : {}),
                  })
                }
              >
                继续《{loungeResume.title}》({loungeResume.label})
              </button>
            )}
            <a className="btn btn-ghost btn-sm" href="#/lounge">
              进入漫游馆 →
            </a>
          </div>
        </div>
      </section>

      <details className="today-discover" open={discoverOpen} onToggle={(e) => setDiscoverOpen(e.currentTarget.open)}>
        <summary className="today-discover-summary">
          <span>词汇星图 · 每日一词 · 一分钟口语 · 话题与易混词探索</span>
          <small className="muted">{discoverOpen ? "收起探索区" : "展开更多探索"}</small>
        </summary>
        <div className="today-grid">
          <WordOfDay />
          <section className="panel compare-teaser" onClick={() => go({ page: "drill" })} role="link" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go({ page: "drill" })} aria-labelledby="today-drill-title">
            <p className="eyebrow">每日一分钟口语</p>
            <h2 id="today-drill-title">想 15 秒 · 说 60 秒</h2>
            <p>内置 {DRILL_QUESTIONS_COUNT} 个 DELF B2 高频辩题，录音回放并支持 Azure 发音评测。</p>
            <span className="compare-teaser-go">
              <Mic size={15} /> 去开口说 <ArrowRight size={16} />
            </span>
          </section>
          <section className="panel compare-teaser" onClick={() => go({ page: "expr" })} role="link" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go({ page: "expr" })} aria-labelledby="today-expr-title">
            <p className="eyebrow">B2 论证表达库</p>
            <h2 id="today-expr-title">{EXPRESSIONS_COUNT + Object.keys(progress.customExpr ?? {}).length} 张连接词与书信套话卡</h2>
            <p>按 FSRS 记忆曲线主动填空掌握让步、因果、立场转折与正式信函表达。</p>
            <span className="compare-teaser-go">
              <MessageSquareQuote size={15} /> 去练表达 <ArrowRight size={16} />
            </span>
          </section>
          <LevelPath />
          <CompareTeaser />
          <GalaxyPanel learned={learned} total={atlas.count} />
          <Topics />
        </div>
      </details>
      <Sheet open={placeOpen} onClose={() => setPlaceOpen(false)} label="摸底定级小测" wide>
        <h2 className="sheet-title">摸底定级小测</h2>
        {placeOpen && (
          <Suspense fallback={<span className="spinner" />}>
            <LazyPlacementTest
              initial={progress.placement}
              onCancel={() => setPlaceOpen(false)}
              onApply={(res) => {
                store.progress((p) => ({ ...p, placement: res }));
                void saveDefaults({ startLevel: res.level }).then(saved => {
                  if (saved) toast(`已定级为 ${atlas.cefr[res.level] ?? "B1"}，已更新每日新词起点`, "ok");
                });
                setPlaceOpen(false);
              }}
            />
          </Suspense>
        )}
      </Sheet>
    </div>
  );
}

function GalaxyPanel({ learned, total }: { learned: number; total: number }) {
  const today = useStore((s) => s.progress.days[dayKey()]);
  const ids = useStore((s) => s.progress.cards);
  const todayIds = useMemo(() => {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    return Object.entries(ids)
      .filter(([, c]) => c.seen >= start.getTime())
      .map(([id]) => id);
  }, [ids]);
  void today;
  return (
    <section className="galaxy-panel" onClick={() => go({ page: "atlas", view: "galaxy" })} role="link" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go({ page: "atlas", view: "galaxy" })}>
      <Suspense fallback={<div className="galaxy galaxy-mini" />}>
        <LazyGalaxy mode="mini" highlight={todayIds} />
      </Suspense>
      <div className="galaxy-panel-copy">
        <p className="eyebrow eyebrow-light">你的词汇星图</p>
        <h2>
          已点亮 <b>{learned.toLocaleString()}</b> 颗星
        </h2>
        <p>{learned ? `还有 ${(total - learned).toLocaleString()} 颗在等你。金色是今天新点亮的。` : `${total.toLocaleString()} 个词是 ${total.toLocaleString()} 颗星。学会一个，就点亮一颗。`}</p>
        <span className="btn btn-glass">
          进入星图 <ArrowRight size={18} />
        </span>
      </div>
    </section>
  );
}

function WordOfDay() {
  const atlas = useAtlas();
  const pick = useMemo(() => {
    // a taught-ready word from the first 3,000 on the learning path, not a rare or untranslated one
    const pool = atlas.words.filter((w) => w.order < 3000 && w.cefr <= 3 && isTaughtReady(w));
    const list = pool.length ? pool : atlas.words;
    return list[hashSeed(dayKey()) % list.length];
  }, [atlas]);
  const { entry } = useEntry(pick?.id);
  if (!pick) return null;
  return (
    <section className="panel wotd" onClick={() => openWord(pick.id)} aria-labelledby="today-wotd-title">
      <Illustration src={atlas.img(pick)} word={pick.word} topic={pick.topic} className="wotd-art" art={entry?.art ?? plateArticle(pick)} />
      <div className="wotd-body">
        <h2 className="eyebrow" id="today-wotd-title">今日一词</h2>
        {/* The word itself is the control; 发音 is a sibling button, never nested inside another button. */}
        <p className="wotd-word" lang="fr">
          <a
            href={href({ page: "today" }, pick.id)}
            className="wotd-open"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              openWord(pick.id);
            }}
            onKeyDown={activateOn(() => openWord(pick.id))}
            aria-label={`打开今日一词 ${pick.word} 的词条`}
          >
            {pick.word}
          </a>
        </p>
        {entry && (
          <div onClick={(e) => e.stopPropagation()}>
            <Pronounce entry={entry} refw={pick} />
          </div>
        )}
        <p className="wotd-zh">{pick.zh}</p>
        {entry?.ex[0] && (
          <p className="wotd-ex" lang="fr">
            <Highlight text={entry.ex[0].en} word={entry.w} span={entry.ex[0].hl} />
          </p>
        )}
      </div>
    </section>
  );
}

function LevelPath() {
  const atlas = useAtlas();
  const cards = useStore((s) => s.progress.cards);
  const start = useStore((s) => s.settings.startLevel);
  const levels = useMemo(() => {
    const out = atlas.cefr.map((name) => ({ name, total: 0, seen: 0, mastered: 0 }));
    for (const w of atlas.words) {
      const l = out[w.cefr];
      l.total++;
      const c = cards[w.id];
      if (c) {
        l.seen++;
        if (isMastered(c)) l.mastered++;
      }
    }
    return out;
  }, [atlas, cards]);
  const NAMES = ["入门", "基础", "进阶", "中高", "高级", "精通"];
  // levels with no words (C1, C2: nothing is rated that high) are left out
  const bands = levels.filter((l) => l.total > 0);
  return (
    <section className="panel path-panel">
      <div className="panel-head">
        <h2 className="eyebrow">学习路线 · {bands.length ? `${bands[0].name} 到 ${bands[bands.length - 1].name}` : "全部等级"}</h2>
        <span className="legend">
          <i className="lg-seen" /> 已学 <i className="lg-done" /> 已掌握
        </span>
      </div>
      <ol className="route">
        {levels.map((l, i) => {
          if (l.total === 0) return null;
          const seen = l.seen / Math.max(1, l.total);
          const done = l.mastered / Math.max(1, l.total);
          return (
            <li key={l.name} className={`${i === start ? "is-start" : ""} ${l.seen ? "is-on" : ""}`}>
              <button onClick={() => go({ page: "atlas", level: l.name })} aria-label={`${l.name} ${NAMES[i]}，已学 ${l.seen} / ${l.total}`}>
                <span className="station" style={{ "--seen": seen, "--done": done } as React.CSSProperties}>
                  <b>{l.name}</b>
                </span>
                <span className="station-name">{NAMES[i]}</span>
                <span className="station-count">
                  {l.seen}
                  <small>/{l.total}</small>
                </span>
                {i === start && <span className="station-flag">每日起点</span>}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Topics() {
  const atlas = useAtlas();
  const focus = useStore((s) => s.settings.focusTopic);
  const counts = useMemo(() => {
    const c = new Array(atlas.topics.length).fill(0);
    atlas.words.forEach((w) => c[w.topic]++);
    return c;
  }, [atlas]);
  return (
    <section className="topics-panel">
      <div className="panel-head">
        <h2 className="eyebrow">按主题探索</h2>
        <button className="link" onClick={() => go({ page: "atlas" })}>
          打开图鉴
        </button>
      </div>
      <ul className="topic-tiles">
        {atlas.topics.map(([key, name], i) => (
          <li key={key} className={focus === key ? "is-focus" : ""}>
            <button onClick={() => go({ page: "atlas", topic: key })}>
              <img src={`${BRAND}/topic-${TOPIC_ART[key] ?? key}.webp`} alt="" loading="lazy" onError={(e) => (e.currentTarget.style.visibility = "hidden")} />
              <span>
                <b>{name}</b>
                <small>{focus === key ? "每日新词 · " : ""}{counts[i]} 个词</small>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Entry to the 易混词辨析 page: the page is not in the tab bar, so the home page points to it. */
function CompareTeaser() {
  return (
    <section className="panel compare-teaser" onClick={() => go({ page: "compare" })} role="link" tabIndex={0} onKeyDown={(e) => e.key === "Enter" && go({ page: "compare" })} aria-labelledby="today-compare-title">
      <p className="eyebrow">易混词辨析</p>
      <h2 id="today-compare-title" lang="fr">
        ou / où <i>·</i> voir / regarder <i>·</i> emprunter / prêter
      </h2>
      <p>读音一样、意思相近、中文都翻成一个词的法语词，放在一起比一比，再用例句填空检验。</p>
      <span className="compare-teaser-go">
        去辨析 <ArrowRight size={16} />
      </span>
    </section>
  );
}
