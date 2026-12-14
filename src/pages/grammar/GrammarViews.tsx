import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Check,
  ChevronDown,
  Clock,
  Columns3,
  Flame,
  Lightbulb,
  ListOrdered,
  Plus,
  Printer,
  ScanText,
  Search,
  Target,
  X,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { TRACK_META } from "../../lib/exam-tracks";
import { normalizeGrammarSearch, pitfallSearchTexts, pointPitfallSearchTexts } from "../../lib/grammar-search";
import {
  GRAMMAR_CATEGORIES,
  GRAMMAR_CATEGORY_LABEL,
  GRAMMAR_TIER_LABEL,
  GRAMMAR_TIERS,
  isTieredPoint,
  resolveTag,
  sectionForTag,
  stripGrammarMarks,
  tagLabel,
  tagsOf,
  tagTier,
  tierForSection,
  type Drill,
  type GrammarCategory,
  type GrammarData,
  type GrammarMatrix,
  type GrammarPair,
  type GrammarPoint,
  type GrammarRule,
  type GrammarTier,
  type GrammarWalk,
} from "../../lib/grammar";
import { DISCOURSE_EXERCISES, type DiscourseExercise } from "../../lib/grammar-discourse";
import { go } from "../../lib/router";
import { GrammarFormSheet, StudyCaptureDialog } from "../../ui/capture/sheets";
import {
  countMatchingDrills,
  duePoints,
  effectiveTagStat,
  essayErrors,
  mineDrills,
  missingPrereqs,
  nextPoint,
  pickDrills,
  practicableCount,
  readDoneDiscourseIds,
  readIncludeDetail,
  REVIEW_ROUND,
  reviewDrillCount,
  ROUND,
  tagKey,
  untouchedWithErrors,
  writeIncludeDetail,
  type DrillFilter,
} from "../../store/grammar";
import { store, useStore, useStoreShallow } from "../../store/store";
import { Speak } from "../../ui/Speak";
import {
  formatGroupPreview,
  isCatalogGroupOpen,
  mergeGroupOpenOverrides,
  readGroupOpenOverrides,
  type CatalogView,
  type GroupOpenOverrides,
} from "./catalog-groups";
import { GRAMMAR_VIEW_KEY, GrammarDeckList, rememberGrammarView } from "./GrammarDecks";
import { NoDrillsCard, OverlaySection, PointActions } from "./PointUser";
import { KIND_LABEL, KIND_ORDER, scrollToSection, status, tagBadge, titleOf, type StartRound } from "./helpers";
import { ExceptionItem, FormulaBlock, GrammarTableView, MarkLegend, MixedGrammarText, PitfallList, pointHasMarks, RichGrammarText, RuleBody } from "./RichGrammar";

type DiscourseFilter = "all" | "b2" | "fix" | "todo";

interface CatalogGroup {
  key: string;
  title: string;
  meta: string;
  /** Due points in the group (shown as a badge outside 待复习). */
  dueCount: number;
  /** First titles of the group, shown while it is collapsed. */
  preview: string;
  list: GrammarPoint[];
}

/** Search-only open/closed choices, valid for one `${view}\0${q}` scope. */
interface SearchOpenState {
  scope: string;
  map: Record<string, boolean>;
}

const NO_SEARCH_OVERRIDES: Record<string, boolean> = {};

function pointHaystack(p: GrammarPoint) {
  return normalizeGrammarSearch(
    [
      p.title,
      p.fr,
      p.motto ?? "",
      p.intro,
      p.category ? GRAMMAR_CATEGORY_LABEL[p.category] : "",
      ...(p.decide ?? []),
      ...p.rules.flatMap((r) => [r.h, ...(r.formula ?? [])]),
      ...p.traps,
      ...(p.exceptions ?? []),
      ...(p.pairs ?? []).flatMap((x) => [x.a, x.b]),
      ...pointPitfallSearchTexts(p),
      p.user?.note ?? "",
      ...(p.user?.overlay?.notes ?? []).map((n) => n.text),
      ...(p.user?.overlay?.examples ?? []).flatMap((x) => [x.fr, x.zh, x.note ?? ""]),
    ].join(" "),
  );
}

/** The catalogue's views: by topic (the default), the learner's grammar sets, and 待复习 (no view by level). */
type OverviewView = CatalogView | "decks";
const OVERVIEW_VIEWS: readonly OverviewView[] = ["category", "decks", "todo"];
const readView = (): OverviewView => {
  try {
    // a stored « level » view of an older version falls back to the topics
    const v = sessionStorage.getItem(GRAMMAR_VIEW_KEY) as OverviewView | null;
    return v && OVERVIEW_VIEWS.includes(v) ? v : "category";
  } catch {
    return "category";
  }
};
/** A point the learner made or added to. */
const isMine = (p: GrammarPoint) => !!(p.user?.custom || p.user?.overlay);

/** Error rate of a tag (0..1), or null when not practised. */
const errRate = (s: { n: number; w: number } | undefined) => (s?.n ? s.w / s.n : null);

/* ---------- 语法总览 ---------- */

export function Overview({
  data,
  tabs,
  onStart,
  onDiscourse,
}: {
  data: GrammarData;
  tabs: ReactNode;
  onStart: StartRound;
  onDiscourse: (ex: DiscourseExercise) => void;
}) {
  const progress = useStoreShallow((s) => ({
    gram: s.progress.gram,
    gramTags: s.progress.gramTags,
    gramSkip: s.progress.gramSkip,
    essayNotes: s.progress.essayNotes,
    essays: s.progress.essays,
    speakCorrections: s.progress.speakCorrections,
    examLog: s.progress.examLog,
  }));
  const startLevel = useStore((s) => s.settings.startLevel);
  const examTrack = useStore((s) => s.settings.examTrack);
  const [now] = useState(() => Date.now());
  const due = useMemo(() => duePoints(data, progress, now), [data, progress, now]);
  const fresh = useMemo(() => untouchedWithErrors(data, progress), [data, progress]);
  const started = data.points.filter((p) => progress.gram?.[p.id]).length;
  const next = nextPoint(data, progress, startLevel);
  const [discFilter, setDiscFilter] = useState<DiscourseFilter>("all");
  const [expandAllDisc, setExpandAllDisc] = useState(false);
  const doneDiscIds = useMemo(() => readDoneDiscourseIds(), []);
  const [query, setQuery] = useState("");
  const [viewState, setViewState] = useState<OverviewView>(readView);
  const [mineOnly, setMineOnly] = useState(false);
  const [adding, setAdding] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const decksView = viewState === "decks";
  /** The grouped view (the sets view keeps the topic groups' state underneath). */
  const view: CatalogView = decksView ? "category" : viewState;
  const mineCount = useMemo(() => data.points.filter(isMine).length, [data.points]);

  const byId = useMemo(() => new Map(data.points.map((p) => [p.id, p])), [data]);

  /**
   * Rules and traps the learner gets wrong most, across points (an old tag of a rewritten point counts as its rule).
   * Only those a focused round can draw now: skipped drills out, and the « 包含细节题 » switch followed (as every
   * round put together from several points does).
   */
  const weakTags = useMemo(() => {
    const out: { point: GrammarPoint; tag: string; rate: number }[] = [];
    const seen = new Set<string>();
    const withDetail = readIncludeDetail();
    for (const k of Object.keys(progress.gramTags ?? {})) {
      const cut = k.lastIndexOf("|");
      const point = byId.get(k.slice(0, cut));
      if (!point) continue;
      const tag = resolveTag(point, k.slice(cut + 1));
      if (seen.has(tagKey(point.id, tag)) || !tagsOf(point).includes(tag)) continue;
      seen.add(tagKey(point.id, tag));
      const s = effectiveTagStat(point, progress.gramTags, tag);
      const rate = errRate(s);
      if (!s || rate === null || s.n < 2 || rate < 0.25) continue;
      if (countMatchingDrills(point, { gramSkip: progress.gramSkip }, [], { tag, includeDetail: withDetail }) === 0) continue;
      out.push({ point, tag, rate });
    }
    return out.sort((a, b) => b.rate - a.rate).slice(0, 6);
  }, [progress.gramTags, progress.gramSkip, byId]);

  const isPassagePractised = useCallback(
    (ex: DiscourseExercise) =>
      doneDiscIds.has(ex.id) || (doneDiscIds.size === 0 && ex.slots.every((s) => Boolean(progress.gram?.[s.point]))),
    [doneDiscIds, progress.gram],
  );
  const b2Count = useMemo(() => DISCOURSE_EXERCISES.filter((e) => e.level === "B2").length, []);
  const fixCount = useMemo(() => DISCOURSE_EXERCISES.filter((e) => e.kind === "fix").length, []);
  const todoCount = useMemo(() => DISCOURSE_EXERCISES.filter((e) => !isPassagePractised(e)).length, [isPassagePractised]);
  const filteredDiscourse = useMemo(
    () =>
      DISCOURSE_EXERCISES.filter((ex) => {
        if (discFilter === "b2") return ex.level === "B2";
        if (discFilter === "fix") return ex.kind === "fix";
        if (discFilter === "todo") return !isPassagePractised(ex);
        return true;
      }),
    [discFilter, isPassagePractised],
  );
  const visibleDiscourse = expandAllDisc ? filteredDiscourse : filteredDiscourse.slice(0, 6);

  const latestStructLog = useMemo(() => {
    const rows = progress.examLog ?? [];
    const tcf = rows.find((r) => r.track === "tcf" && (r.trackSection === "struct" || r.what === "struct-tcf"));
    const tef = rows.find((r) => r.track === "tef" && (r.trackSection === "struct" || r.what === "struct-tef"));
    return { tcf, tef };
  }, [progress.examLog]);

  /** Due points a review round can draw from now (skipped drills out, the « 包含细节题 » switch followed). */
  const reviewable = useMemo(() => {
    const errors = essayErrors(progress);
    const count = (includeDetail: boolean) => {
      let points = 0, drills = 0;
      for (const id of due) {
        const n = reviewDrillCount(byId.get(id)!, progress, mineDrills(errors.get(id)), includeDetail);
        if (n > 0) points++;
        drills += n;
      }
      return { points, drills };
    };
    const withDetail = readIncludeDetail();
    const { points, drills } = count(withDetail);
    return { now: drills, points, withDetail: !drills && !withDetail ? count(true).drills : 0 };
  }, [due, byId, progress]);

  const review = () => {
    const seed = Date.now();
    const full = store.get().progress;
    const errors = essayErrors(full);
    onStart(
      due.flatMap((id) =>
        pickDrills(byId.get(id)!, full, REVIEW_ROUND, seed, mineDrills(errors.get(id)), { includeDetail: readIncludeDetail() }).map((drill) => ({ point: id, drill })),
      ),
      { mode: "round", label: "到期综合复习" },
    );
  };

  const weakRound = useCallback(() => {
    const seed = Date.now();
    const full = store.get().progress;
    const per = weakTags.length <= 3 ? 4 : 2;
    const withDetail = readIncludeDetail();
    return weakTags.flatMap(({ point, tag }, i) =>
      pickDrills(point, full, per, seed + i, [], { tag, includeDetail: withDetail }).map((drill) => ({ point: point.id, drill })),
    );
  }, [weakTags]);
  const startWeak = () => onStart(weakRound(), { mode: "focused", label: "薄弱细分项特训", again: weakRound });

  /* catalog */
  const hay = useMemo(() => new Map(data.points.map((p) => [p.id, pointHaystack(p)])), [data]);
  const q = normalizeGrammarSearch(query.trim());
  const shown = useMemo(
    () => data.points.filter((p) => (!q || hay.get(p.id)!.includes(q)) && (!mineOnly || isMine(p))),
    [q, data, hay, mineOnly],
  );
  const dueSet = useMemo(() => new Set(due), [due]);
  const groups = useMemo((): CatalogGroup[] => {
    const summarize = (inGroup: (p: GrammarPoint) => boolean, list: GrammarPoint[]) => {
      const all = data.points.filter(inGroup);
      const startedCount = all.filter((p) => progress.gram?.[p.id]).length;
      return {
        meta: q || mineOnly ? `匹配 ${list.length} 个` : `${startedCount} / ${all.length} 已开始`,
        dueCount: all.filter((p) => dueSet.has(p.id)).length,
        preview: formatGroupPreview(list, 3),
        list,
      };
    };
    if (view === "todo") {
      const weakPoint = (p: GrammarPoint) =>
        !!progress.gram?.[p.id] &&
        !dueSet.has(p.id) &&
        tagsOf(p).some((t) => {
          const s = effectiveTagStat(p, progress.gramTags, t);
          const r = errRate(s);
          return r !== null && (s?.n ?? 0) >= 2 && r >= 0.4;
        });
      const todo: { key: string; title: string; hint?: string; list: GrammarPoint[] }[] = [
        { key: "due", title: "该复习了", hint: "到期或作文里又错了", list: shown.filter((p) => dueSet.has(p.id)) },
        { key: "weak", title: "还没掌握", hint: "有细分项错误率 ≥ 40%", list: shown.filter(weakPoint) },
        { key: "new", title: "还没开始", list: shown.filter((p) => !progress.gram?.[p.id]) },
      ];
      return todo
        .filter((x) => x.list.length)
        .map(({ key, title, hint, list }) => {
          const count = q ? `匹配 ${list.length} 个` : `${list.length} 个`;
          return { key, title, meta: hint ? `${hint} · ${count}` : count, dueCount: 0, preview: formatGroupPreview(list, 3), list };
        });
    }
    const keyed: { key: string; title: string; inGroup: (p: GrammarPoint) => boolean }[] = [
      ...GRAMMAR_CATEGORIES.map((c) => ({ key: c, title: GRAMMAR_CATEGORY_LABEL[c], inGroup: (p: GrammarPoint) => p.category === c })),
      { key: "other", title: "其他语法点", inGroup: (p: GrammarPoint) => !p.category },
    ];
    return keyed
      .map(({ key, title, inGroup }) => ({ key, title, ...summarize(inGroup, shown.filter(inGroup)) }))
      .filter((x) => x.list.length);
  }, [view, q, mineOnly, shown, dueSet, progress.gram, progress.gramTags, data.points]);
  const matchedInView = useMemo(() => groups.reduce((n, g) => n + g.list.length, 0), [groups]);

  /* catalog groups: open/closed */
  const [overrides, setOverrides] = useState<GroupOpenOverrides>(() => readGroupOpenOverrides());
  const [searchState, setSearchState] = useState<SearchOpenState>({ scope: "", map: {} });
  // a search, or 我添加的, opens every matching group
  const isSearching = q !== "" || mineOnly;
  const currentScope = `${view}\0${q}\0${mineOnly ? 1 : 0}`;
  const activeSearchOverrides = searchState.scope === currentScope ? searchState.map : NO_SEARCH_OVERRIDES;
  const firstGroupKey = groups[0]?.key;
  const openOf = (key: string) =>
    isCatalogGroupOpen({ view, groupKey: key, firstGroupKey, isSearching, overrides, searchOverrides: activeSearchOverrides });
  const openGroupCount = groups.filter((g) => openOf(g.key)).length;
  const allOpen = groups.length > 0 && openGroupCount === groups.length;
  const noneOpen = openGroupCount === 0;

  /** Persist choices for a view (never while searching), merging with any concurrent tab updates. */
  const saveOverrides = (v: CatalogView, patch: Record<string, boolean>) => {
    setOverrides((prev) => mergeGroupOpenOverrides(prev, v, patch));
  };
  /** Search-only choices for one (view, q) scope; dropped as soon as the query or the view changes. */
  const saveSearchOverrides = (scope: string, patch: Record<string, boolean>) =>
    setSearchState((prev) => ({ scope, map: { ...(prev.scope === scope ? prev.map : {}), ...patch } }));
  const setGroupsOpen = (patch: Record<string, boolean>) => {
    if (isSearching) saveSearchOverrides(currentScope, patch);
    else saveOverrides(view, patch);
  };
  /** Search-only choices end with their search: a new query or view starts with every match open. */
  const changeQuery = (value: string) => {
    setQuery(value);
    if (normalizeGrammarSearch(value.trim()) !== q) setSearchState({ scope: "", map: {} });
  };
  const changeView = (next: OverviewView) => {
    setViewState(next);
    rememberGrammarView(next);
    if (next !== viewState) setSearchState({ scope: "", map: {} });
  };
  const toggleGroup = (key: string) => setGroupsOpen({ [key]: !openOf(key) });
  const expandAll = () => setGroupsOpen(Object.fromEntries(groups.map((g) => [g.key, true])));
  const collapseAll = () => setGroupsOpen(Object.fromEntries(groups.map((g) => [g.key, false])));

  return (
    <div className="page gram gram-home">
      <header className="page-head">
        {tabs}
        <p className="eyebrow">语法 · Grammaire</p>
        <h1 className="display">规则，要在句子里练。</h1>
        <p className="lede">
          每个语法点都有精讲、判断顺序、规律表和正误对比；练习覆盖它的每条规则和每个易错点。一轮做错得多，就会更早回来；哪一部分常错，那一部分就出得多。
        </p>
        <div className="gram-head-bar">
          <div className="gram-own-tools" role="group" aria-label="添加自己的语法">
            <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
              <Plus size={16} /> 添加语法点
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setCapturing(true)}>
              <ScanText size={16} /> 导入讲义（拍照 · AI · 文件）
            </button>
          </div>
        </div>
      </header>
      <GrammarFormSheet open={adding} title="添加语法点" onClose={() => setAdding(false)} form={adding ? { mode: "create", onDone: () => setAdding(false) } : null} />
      <StudyCaptureDialog open={capturing} title="导入讲义 · 语法点与表达" onClose={() => setCapturing(false)} capture={{ defaultTargets: ["grammar"], onDone: () => setCapturing(false) }} />
      <div className="gram-home-grid">
        <section className="gram-actions" aria-label="今天练什么">
          <div className="panel gram-act-main">
            <dl className="mini-stats conj-stats">
              <div>
                <dt>已开始</dt>
                <dd>
                  {started} / {data.points.length}
                </dd>
              </div>
              <div className={due.length > 0 ? "is-due" : undefined}>
                <dt>该复习</dt>
                <dd>{due.length}</dd>
              </div>
            </dl>
            <div className="gram-prog-track" aria-hidden="true">
              <span style={{ width: `${(started / Math.max(1, data.points.length)) * 100}%` }} />
            </div>
            {due.length > 0 ? (
              <>
                <button
                  className="btn btn-primary btn-xl"
                  onClick={review}
                  disabled={reviewable.now === 0}
                  title={reviewable.now === 0 ? (reviewable.withDetail > 0 ? "勾选「包含细节题」后可练" : "到期的语法点暂无可练题目") : undefined}
                >
                  复习 {reviewable.points || due.length} 个语法点（约 {reviewable.now} 题） <ArrowRight size={18} />
                </button>
                {reviewable.now === 0 && (
                  <p className="muted small gram-review-empty">
                    {reviewable.withDetail > 0
                      ? "到期的语法点只剩细节题：在语法点页勾选「包含细节题」后可练。"
                      : "到期的语法点暂无可练题目。"}
                  </p>
                )}
              </>
            ) : next ? (
              <a className="btn btn-primary btn-xl" href={`#/grammar?p=${next.id}`}>
                推荐新学：{next.title} <ArrowRight size={18} />
              </a>
            ) : (
              <p className="muted">所有语法点都在复习计划里了，今天没有到期的。</p>
            )}
            {due.length > 0 && next && (
              <p className="muted small">
                下一个推荐新学：{" "}
                <a className="link" href={`#/grammar?p=${next.id}`}>
                  {next.title}
                </a>
              </p>
            )}
            {weakTags.length > 0 && (
              <div className="gram-weak-box">
                <p className="gram-box-title">
                  <Flame size={15} /> 薄弱细分项特训
                </p>
                <ul>
                  {weakTags.slice(0, 3).map(({ point, tag, rate }) => (
                    <li key={point.id + tag}>
                      <a className="link" href={`#/grammar?p=${point.id}${sectionForTag(point, tag) ? `&section=${sectionForTag(point, tag)}` : ""}`}>
                        {tagLabel(point, tag) || tagBadge(point, tag)}
                      </a>
                      <small>
                        {point.title} · 错 {Math.round(rate * 100)}%
                      </small>
                    </li>
                  ))}
                </ul>
                <button type="button" className="btn btn-ghost btn-sm" onClick={startWeak}>
                  <Target size={15} /> 合成一轮特训（{weakTags.length} 项）
                </button>
              </div>
            )}
            {fresh.length > 0 && (
              <div className="gram-fresh">
                <p className="muted small">批改纠错里出现过、还没开始练的语法点：</p>
                <ul>
                  {fresh.map(({ point, n }) => (
                    <li key={point.id}>
                      <a className="link" href={`#/grammar?p=${point.id}`}>
                        {point.title}
                      </a>
                      <small>错过 {n} 处</small>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>

          <a className="gram-hub-link" href="#/grammar?sheet=1">
            <span className="gram-hub-icon" aria-hidden="true">
              <Columns3 size={18} />
            </span>
            <span className="gram-hub-text">
              <b>语法规律总表 &amp; 易混辨析中心</b>
              <small>
                {data.matrices?.length ? `${data.matrices.length} 张横向对比表 · ` : ""}全部语法点的口诀与判断顺序 · 可打印
              </small>
            </span>
            <ArrowRight size={17} aria-hidden="true" className="gram-hub-arrow" />
          </a>

          <div className="panel gram-sprint-box">
            <div className="gram-sprint-head">
              <h2 className="eyebrow">
                <Clock size={14} aria-hidden="true" className="gram-sprint-clock" />
                TCF / TEF 限时语言结构冲刺
              </h2>
              {(examTrack === "tcf" || examTrack === "tef") && (
                <span className="chip chip-status is-done">当前轨道：{TRACK_META[examTrack].shortName}</span>
              )}
            </div>
            <p className="muted small gram-sprint-desc">全真倒计时 + 排除干扰项 + 699 分制与 NCLC 换算；错题自动排入对应语法点复习。</p>
            <div className="gram-sprint-btns">
              <button
                type="button"
                className={`btn btn-sm ${examTrack === "tef" ? "btn-ghost" : "btn-primary"}`}
                onClick={() => go({ page: "grammar", sprint: "tcf" })}
              >
                <span>
                  TCF（18 题 · 15:00）
                  {latestStructLog.tcf?.scaledScore !== undefined && ` · 最近 ${latestStructLog.tcf.scaledScore}`}
                </span>
                <ArrowRight size={15} />
              </button>
              <button
                type="button"
                className={`btn btn-sm ${examTrack === "tef" ? "btn-primary" : "btn-ghost"}`}
                onClick={() => go({ page: "grammar", sprint: "tef" })}
              >
                <span>
                  TEF（40 题 · 30:00）
                  {latestStructLog.tef?.scaledScore !== undefined && ` · 最近 ${latestStructLog.tef.scaledScore}`}
                </span>
                <ArrowRight size={15} />
              </button>
            </div>
          </div>

        </section>

        <section className="gram-catalog" aria-label="语法目录">
          <div className="gram-catalog-tools">
            <div className="segmented gram-view-switch" role="group" aria-label="目录视图">
              {(
                [
                  ["category", "按专题"],
                  ["decks", "语法集"],
                  ["todo", "待复习"],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" className={viewState === k ? "is-on" : ""} aria-pressed={viewState === k} onClick={() => changeView(k)}>
                  {label}
                </button>
              ))}
            </div>
            {!decksView && (
              <button
                type="button"
                className={`chip-btn gram-mine-chip ${mineOnly ? "is-on" : ""}`}
                aria-pressed={mineOnly}
                onClick={() => setMineOnly((v) => !v)}
                title="只看自建的和补充过的语法点"
              >
                我添加的 <small>{mineCount}</small>
              </button>
            )}
            {!decksView && (
              <label className="gram-search">
                <Search size={16} aria-hidden />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => changeQuery(e.target.value)}
                  placeholder="搜标题、法语术语、口诀、连词或代词…"
                  aria-label="搜索语法点"
                />
                {query && (
                  <button type="button" className="gram-search-clear" onClick={() => changeQuery("")} aria-label="清空搜索">
                    <X size={14} />
                  </button>
                )}
              </label>
            )}
          </div>
          {decksView && <GrammarDeckList data={data} onStart={onStart} />}
          {!decksView && (groups.length > 0 || q) && (
            <div className="gram-catalog-aux">
              {q ? (
                <p className="muted small gram-search-count" aria-live="polite">
                  找到 {matchedInView} 个语法点
                </p>
              ) : (
                <p className="muted small gram-catalog-summary">
                  共 {groups.length} 组 · 已展开 {openGroupCount} 组
                </p>
              )}
              {groups.length > 0 && (
                <div className="gram-bulk-actions" role="group" aria-label="分组展开控制">
                  <button type="button" className="link small gram-bulk-btn" disabled={allOpen} onClick={expandAll}>
                    全部展开
                  </button>
                  <button type="button" className="link small gram-bulk-btn" disabled={noneOpen} onClick={collapseAll}>
                    全部收起
                  </button>
                </div>
              )}
            </div>
          )}
          {!decksView && groups.length === 0 && (
            <p className="muted gram-empty">
              {mineOnly && !q
                ? "还没有自建或补充过的语法点。点上面的「添加语法点」或「导入讲义」开始。"
                : q && view === "todo"
                ? "待复习中没有匹配的语法点，可切到「按专题」查看。"
                : q
                  ? "没有匹配的语法点，换个关键词试试（支持不带重音输入）。"
                  : view === "todo"
                    ? "没有待复习或未掌握的语法点。"
                    : "暂无语法点。"}
            </p>
          )}
          {!decksView && groups.map((g) => {
            const isOpen = openOf(g.key);
            const sectionId = `gram-group-${view}-${g.key}`;
            const toggleId = `gram-toggle-${view}-${g.key}`;
            const panelId = `gram-panel-${view}-${g.key}`;
            return (
              <section key={`${view}-${g.key}`} id={sectionId} className={`gram-group ${isOpen ? "is-open" : "is-collapsed"}`}>
                <h2 className="gram-group-heading">
                  <button
                    type="button"
                    id={toggleId}
                    className="gram-group-toggle"
                    aria-expanded={isOpen}
                    aria-controls={panelId}
                    onClick={() => toggleGroup(g.key)}
                  >
                    <span className="gram-group-main">
                      <span className="gram-group-title-row">
                        <span className="gram-group-title">{g.title}</span>
                        {view !== "todo" && !q && g.dueCount > 0 && (
                          <span className="gram-group-due">{g.dueCount} 待复习</span>
                        )}
                      </span>
                      {!isOpen && g.preview && (
                        <span className="gram-group-preview" aria-hidden="true">
                          {g.preview}
                        </span>
                      )}
                    </span>
                    <span className="gram-group-side">
                      <small className="gram-group-meta">{g.meta}</small>
                      <ChevronDown size={17} aria-hidden="true" className={`gram-group-chevron ${isOpen ? "is-flipped" : ""}`} />
                    </span>
                  </button>
                </h2>
                <ul id={panelId} className="gram-list" hidden={!isOpen}>
                  {g.list.map((p) => (
                    <li key={p.id}>
                      <PointCard point={p} card={progress.gram?.[p.id]} now={now} />
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </section>
      </div>

      <section className="panel gram-discourse-sec" aria-label="语篇综合训练">
        <div className="gram-discourse-sec-head">
          <div className="gram-discourse-sec-title">
            <h2 className="eyebrow">语篇综合训练 · {DISCOURSE_EXERCISES.length} 篇</h2>
            <p className="muted small">跨句时态与改错，提交即同步掌握度</p>
          </div>
          <div className="chips gram-discourse-filters" role="group" aria-label="语篇筛选">
            {(
              [
                ["all", `全部 ${DISCOURSE_EXERCISES.length}`],
                ["b2", `B2 核心 ${b2Count}`],
                ["fix", `改错 ${fixCount}`],
                ["todo", `未练 ${todoCount}`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={`chip-btn ${discFilter === k ? "is-on" : ""}`}
                aria-pressed={discFilter === k}
                onClick={() => setDiscFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        {filteredDiscourse.length === 0 ? (
          <p className="muted small">该筛选下暂无篇章。</p>
        ) : (
          <>
            <ul className="gram-discourse-list">
              {visibleDiscourse.map((ex) => (
                <li key={ex.id}>
                  <button type="button" className="gram-discourse-item" onClick={() => onDiscourse(ex)}>
                    <span className="gram-discourse-body">
                      <span className="gram-discourse-badges">
                        <span className="chip gram-discourse-level">{ex.level}</span>
                        {ex.kind === "fix" && <span className="chip">改错</span>}
                        {isPassagePractised(ex) && <span className="chip chip-status is-done">已练</span>}
                      </span>
                      <b>{ex.title}</b>
                      <small>{ex.subtitle}</small>
                    </span>
                    <ArrowRight size={15} />
                  </button>
                </li>
              ))}
            </ul>
            {filteredDiscourse.length > 6 && (
              <div className="gram-discourse-more">
                <button type="button" className="link small" onClick={() => setExpandAllDisc((v) => !v)}>
                  {expandAllDisc ? "收起" : `展开其余 ${filteredDiscourse.length - 6} 篇`}
                </button>
              </div>
            )}
          </>
        )}
      </section>
    </div>
  );
}

function PointCard({ point, card, now }: { point: GrammarPoint; card: { due: number } | undefined; now: number }) {
  const st = status(card, now);
  return (
    <a className="gram-card" href={`#/grammar?p=${point.id}`}>
      <span className="gram-card-top">
        {point.category && <span className="gram-cat">{GRAMMAR_CATEGORY_LABEL[point.category]}</span>}
        <span className={`gram-status ${st.cls}`}>{st.label}</span>
        {point.user?.custom ? <i className="chip chip-mine gram-own-badge">自建</i> : point.user?.overlay ? <i className="chip chip-mine gram-own-badge">已补充</i> : null}
      </span>
      <span className="gram-card-title">{point.title}</span>
      <small className="gram-card-fr" lang="fr">
        {point.fr}
      </small>
      {point.motto && <span className="gram-card-motto">{stripGrammarMarks(point.motto)}</span>}
      <small className="gram-count">{point.drills.length} 题</small>
    </a>
  );
}

/* ---------- 语法规律总表 & 易混辨析中心 ---------- */

export function CheatSheet({ data, section }: { data: GrammarData; section?: string }) {
  const matrices = useMemo(() => data.matrices ?? [], [data.matrices]);
  const matrixOf = useCallback(
    (sec: string | undefined) => (sec ? matrices.find((m) => m.id === sec || `mat-${m.id}` === sec || m.id === sec.replace(/^mat-/, "")) : undefined),
    [matrices],
  );
  const [tab, setTab] = useState<"matrix" | "points">(() => (matrices.length && (!section || matrixOf(section)) ? "matrix" : "points"));
  const [open, setOpen] = useState<Set<string>>(() => new Set(matrixOf(section) ? [matrixOf(section)!.id] : []));
  const [cat, setCat] = useState<GrammarCategory | "all">("all");
  const [mq, setMq] = useState("");
  const [sheetCat, setSheetCat] = useState<GrammarCategory | "other" | "all">("all");
  const [query, setQuery] = useState("");
  const [showPairs, setShowPairs] = useState(false);

  // a deep link to a matrix opens its tab and the matrix, clearing filters, then scrolls to it
  useEffect(() => {
    const m = matrixOf(section);
    if (m) {
      setTab("matrix");
      setCat("all");
      setMq("");
      setOpen((s) => (s.has(m.id) ? s : new Set([...s, m.id])));
    } else if (section) {
      setTab("points");
      setSheetCat("all");
      setQuery("");
    }
    const raf = requestAnimationFrame(() => {
      if (!scrollToSection(section)) window.scrollTo({ top: 0 });
    });
    return () => cancelAnimationFrame(raf);
  }, [section, matrixOf]);

  const cats = useMemo(() => GRAMMAR_CATEGORIES.filter((c) => matrices.some((m) => m.category === c)), [matrices]);
  const mqn = normalizeGrammarSearch(mq.trim());
  const shownMatrices = matrices.filter(
    (m) =>
      (cat === "all" || m.category === cat) &&
      (!mqn ||
        normalizeGrammarSearch(
          [
            m.title,
            m.fr,
            m.summary,
            m.motto ?? "",
            ...(m.tables ?? []).flatMap((t) => [t.title, ...t.headers, ...t.rows.flat()]),
            ...(m.headers ?? []),
            ...(m.rows?.flat() ?? []),
            ...(m.decide ?? []),
            ...pitfallSearchTexts(m.pitfalls),
            ...m.points.map((id) => titleOf(data, id)),
          ].join(" "),
        ).includes(mqn)),
  );

  const q = normalizeGrammarSearch(query.trim());
  const matches = (p: GrammarPoint) =>
    !q ||
    normalizeGrammarSearch(
      [
        p.title,
        p.fr,
        p.motto ?? "",
        ...(p.decide ?? []),
        ...p.rules.map((r) => r.h),
        ...p.traps,
        ...(p.pairs ?? []).flatMap((x) => [x.a, x.b, x.d]),
        ...pointPitfallSearchTexts(p),
      ].join(" "),
    ).includes(q);
  /** The cheat sheet by topic: the six categories, then points without one. */
  const sheetGroups = useMemo(
    () =>
      [
        ...GRAMMAR_CATEGORIES.map((c) => ({ key: c as GrammarCategory | "other", title: GRAMMAR_CATEGORY_LABEL[c], inGroup: (p: GrammarPoint) => p.category === c })),
        { key: "other" as const, title: "其他语法点", inGroup: (p: GrammarPoint) => !p.category },
      ].filter((g) => data.points.some((p) => g.inGroup(p) && (p.motto || p.decide?.length))),
    [data.points],
  );
  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <div className="page gram gram-sheet">
      <header className="page-head">
        <button className="link deck-back" onClick={() => go({ page: "grammar" })}>
          <ArrowLeft size={16} /> 全部语法点
        </button>
        <p className="eyebrow">语法 · 总表与辨析</p>
        <h1 className="display">语法规律总表 &amp; 易混辨析中心</h1>
        <p className="lede">易混的语法点放在一张表里横向比；每个语法点一句口诀、几步判断。考前翻一遍，做题时照着问。</p>
        <div className="segmented gram-sheet-tabs" role="tablist" aria-label="总表视图">
          <button role="tab" aria-selected={tab === "matrix"} className={tab === "matrix" ? "is-on" : ""} onClick={() => setTab("matrix")}>
            <Columns3 size={15} /> 核心易混横向对比{matrices.length ? `（${matrices.length}）` : ""}
          </button>
          <button role="tab" aria-selected={tab === "points"} className={tab === "points" ? "is-on" : ""} onClick={() => setTab("points")}>
            <ListOrdered size={15} /> 全部口诀 &amp; 判断顺序
          </button>
        </div>
      </header>

      {tab === "matrix" ? (
        <section className="gram-matrices" aria-label="易混横向对比表">
          {matrices.length === 0 ? (
            <p className="muted gram-empty">横向对比表正在整理中。先用「全部口诀 &amp; 判断顺序」复习吧。</p>
          ) : (
            <>
              <div className="gram-sheet-tools">
                <label className="gram-search">
                  <Search size={16} aria-hidden />
                  <input type="search" value={mq} onChange={(e) => setMq(e.target.value)} placeholder="搜对比表：连词、代词、时态…" aria-label="搜索对比表" />
                </label>
                {cats.length > 1 && (
                  <div className="chips" role="group" aria-label="按专题筛选">
                    <button type="button" className={`chip-btn ${cat === "all" ? "is-on" : ""}`} aria-pressed={cat === "all"} onClick={() => setCat("all")}>
                      全部专题
                    </button>
                    {cats.map((c) => (
                      <button key={c} type="button" className={`chip-btn ${cat === c ? "is-on" : ""}`} aria-pressed={cat === c} onClick={() => setCat(c)}>
                        {GRAMMAR_CATEGORY_LABEL[c]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              {shownMatrices.length === 0 && <p className="muted gram-empty">没有匹配的对比表。</p>}
              {shownMatrices.map((m) => (
                <MatrixCard key={m.id} data={data} matrix={m} open={open.has(m.id)} onToggle={() => toggle(m.id)} />
              ))}
            </>
          )}
        </section>
      ) : (
        <section aria-label="口诀与判断顺序">
          <div className="gram-sheet-tools">
            <label className="gram-search">
              <Search size={16} aria-hidden />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜语法点、关键词、连词、代词…"
                aria-label="搜索速查表"
              />
            </label>
            <div className="chips gram-sheet-cats" role="group" aria-label="按专题筛选">
              <button type="button" className={`chip-btn ${sheetCat === "all" ? "is-on" : ""}`} aria-pressed={sheetCat === "all"} onClick={() => setSheetCat("all")}>
                全部专题
              </button>
              {sheetGroups.map((g) => (
                <button key={g.key} type="button" className={`chip-btn ${sheetCat === g.key ? "is-on" : ""}`} aria-pressed={sheetCat === g.key} onClick={() => setSheetCat(g.key)}>
                  {g.title}
                </button>
              ))}
            </div>
            <label className="gram-sheet-toggle">
              <input type="checkbox" checked={showPairs} onChange={(e) => setShowPairs(e.target.checked)} />
              显示对比句
            </label>
            <button className="btn btn-ghost gram-print" onClick={() => window.print()}>
              <Printer size={16} /> 打印 / 存成 PDF
            </button>
          </div>
          {sheetGroups.filter((g) => sheetCat === "all" || g.key === sheetCat).map((g) => {
            const list = data.points.filter((p) => g.inGroup(p) && (p.motto || p.decide?.length) && matches(p));
            if (!list.length) return null;
            return (
              <section key={g.key} className="gram-sheet-group">
                <h2 className="eyebrow">{g.title}</h2>
                {list.map((p) => (
                  <article key={p.id} id={`gram-sheet-${p.id}`} className="gram-sheet-item">
                    <h3>
                      <a href={`#/grammar?p=${p.id}`}>{p.title}</a>
                    </h3>
                    {p.motto && (
                      <p className="gram-motto">
                        <MixedGrammarText text={p.motto} />
                      </p>
                    )}
                    {p.decide && p.decide.length > 0 && (
                      <ol className="gram-decide">
                        {p.decide.map((d) => (
                          <li key={d}>
                            <MixedGrammarText text={d} />
                          </li>
                        ))}
                      </ol>
                    )}
                    {showPairs && p.pairs && p.pairs.length > 0 && (
                      <ul className="gram-sheet-pairs">
                        {p.pairs.map((x) => (
                          <li key={x.a + x.b}>
                            <span lang="fr">
                              <RichGrammarText text={x.a} />
                            </span>{" "}
                            /{" "}
                            <span lang="fr">
                              <RichGrammarText text={x.b} />
                            </span>{" "}
                            —{" "}
                            <small>
                              <MixedGrammarText text={x.d} />
                            </small>
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                ))}
              </section>
            );
          })}
        </section>
      )}
    </div>
  );
}

function MatrixCard({ data, matrix: m, open, onToggle }: { data: GrammarData; matrix: GrammarMatrix; open: boolean; onToggle: () => void }) {
  const extra = (m.decide?.length ?? 0) + (m.pitfalls?.length ?? 0) > 0;
  const tables =
    m.tables && m.tables.length > 0
      ? m.tables
      : m.headers && m.rows
        ? [{ title: "横向对比", headers: m.headers, rows: m.rows }]
        : [];
  return (
    <article id={`gram-mat-${m.id}`} className="panel gram-matrix">
      <header className="gram-matrix-head">
        <p className="gram-card-top">
          <span className="gram-cat">{GRAMMAR_CATEGORY_LABEL[m.category]}</span>
        </p>
        <h2>
          {m.title} <small lang="fr">{m.fr}</small>
        </h2>
        <p className="gram-matrix-summary">
          <MixedGrammarText text={m.summary} />
        </p>
        {m.motto && (
          <p className="gram-motto">
            <MixedGrammarText text={m.motto} />
          </p>
        )}
      </header>
      {tables.map((tbl, idx) => (
        <GrammarTableView key={`${tbl.title}-${idx}`} table={tbl} />
      ))}
      {extra && (
        <button type="button" className="link gram-matrix-toggle" aria-expanded={open} onClick={onToggle}>
          <ChevronDown size={15} className={open ? "is-flipped" : ""} /> {open ? "收起判断步骤与正误对比" : "展开判断步骤与正误对比"}
        </button>
      )}
      {open && extra && (
        <div className="gram-matrix-more">
          {m.decide && m.decide.length > 0 && <DecideTimeline steps={m.decide} />}
          {m.pitfalls && m.pitfalls.length > 0 && <PitfallList pitfalls={m.pitfalls} />}
        </div>
      )}
      <p className="gram-matrix-links">
        <span className="muted small">关联语法点：</span>
        {m.points.map((id) => (
          <a key={id} className="chip" href={`#/grammar?p=${id}`}>
            {titleOf(data, id)}
          </a>
        ))}
      </p>
    </article>
  );
}

/** Decision steps as a numbered timeline: the question before « → », the conclusion after it. */
function DecideTimeline({ steps }: { steps: readonly string[] }) {
  return (
    <ol className="gram-timeline">
      {steps.map((d, i) => {
        const cut = d.indexOf("→");
        const ask = cut >= 0 ? d.slice(0, cut).trim() : d;
        const then = cut >= 0 ? d.slice(cut + 1).trim() : "";
        return (
          <li key={i}>
            <span className="gram-tl-num" aria-hidden>
              {i + 1}
            </span>
            <div>
              <p className="gram-tl-ask">
                <MixedGrammarText text={ask} />
              </p>
              {then && (
                <p className="gram-tl-then">
                  <ArrowRight size={14} aria-hidden /> <MixedGrammarText text={then} />
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/* ---------- one point ---------- */

interface Section {
  id: string;
  label: string;
}

const LazyWordPopup = lazy(() => import("../../ui/WordPopup").then((m) => ({ default: m.WordPopup })));

/**
 * A rule's French examples with tap/select-to-lookup (LexDB). The popup listens on this list only: formulas,
 * tables and the drill buttons keep their own behaviour, and the card is portaled so the layout never changes.
 */
function ExampleList({ examples }: { examples: GrammarPoint["rules"][number]["ex"] }) {
  const ref = useRef<HTMLUListElement>(null);
  return (
    <>
      <ul className="gram-examples" ref={ref}>
        {examples.map((ex, k) => (
          <li key={k}>
            <p className="gram-ex-fr">
              <RichGrammarText text={ex[0]} lang="fr" />
              <Speak url={null} text={stripGrammarMarks(ex[0])} size="sm" />
            </p>
            <small className="gram-ex-zh">{ex[1]}</small>
            {ex[2] && (
              <span className="gram-ex-break">
                <b>结构</b> <MixedGrammarText text={ex[2]} />
              </span>
            )}
          </li>
        ))}
      </ul>
      <Suspense fallback={null}>
        <LazyWordPopup containerRef={ref} />
      </Suspense>
    </>
  );
}

/** Minimal pairs: two sentences that differ in one place, and what the difference does. */
function PairList({ pairs }: { pairs: readonly GrammarPair[] }) {
  return (
    <ul>
      {pairs.map((p) => (
        <li key={p.a + p.b}>
          <p lang="fr">
            <span className="gram-pair-tag">A</span>
            <RichGrammarText text={p.a} className="gram-pair-s" />
            <Speak url={null} text={stripGrammarMarks(p.a)} size="sm" />
          </p>
          <p lang="fr">
            <span className="gram-pair-tag">B</span>
            <RichGrammarText text={p.b} className="gram-pair-s" />
            <Speak url={null} text={stripGrammarMarks(p.b)} size="sm" />
          </p>
          <small>
            <MixedGrammarText text={p.d} />
          </small>
        </li>
      ))}
    </ul>
  );
}

/** One sentence worked through step by step. */
function WalkBody({ walk }: { walk: GrammarWalk }) {
  return (
    <>
      <p className="gram-walk-s">
        <RichGrammarText text={walk.s} lang="fr" />
        <Speak url={null} text={stripGrammarMarks(walk.s)} size="sm" />
      </p>
      <p className="muted">{walk.z}</p>
      <ol className="gram-walk-steps">
        {walk.steps.map(([q, a], k) => (
          <li key={k}>
            <span className="gram-walk-q">
              <MixedGrammarText text={q} />
            </span>
            <span className="gram-walk-a">
              <MixedGrammarText text={a} />
            </span>
          </li>
        ))}
      </ol>
    </>
  );
}

const TIER_HINT: Record<GrammarTier, string> = {
  core: "先掌握这些",
  advanced: "拼写微调、高频不规则家族与用法",
  detail: "两可的拼写和少见形式，知道就好",
};

/** A layer shows when it has a rule, or a table / pair / pitfall hung under no rule but given that layer. */
const tierHasContent = (point: GrammarPoint, tier: GrammarTier) =>
  point.rules.some((r) => r.tier === tier) ||
  (point.tables ?? []).some((t) => !t.tag && t.role !== "quickref" && t.tier === tier) ||
  (point.pairs ?? []).some((x) => !x.tag && x.tier === tier) ||
  (point.pitfalls ?? []).some((x) => !x.tag && x.tier === tier);

/**
 * The three layers of a tiered point (核心 / 进阶 / 细节), each a disclosure with its count. Inside a layer the rules
 * come in their groups; each rule card carries its own tables, examples, pairs and pitfalls (nothing is repeated in a
 * section of its own). Layer-wide tables close the layer, the worked sentence closes 核心.
 */
function TieredLayers({
  point,
  isOpen,
  onToggle,
  tagCount,
  onDrillTag,
}: {
  point: GrammarPoint;
  isOpen: (tier: GrammarTier) => boolean;
  onToggle: (tier: GrammarTier) => void;
  tagCount: (tag: string) => number;
  onDrillTag: (tag: string) => void;
}) {
  return (
    <>
      {GRAMMAR_TIERS.map((tier) => {
        const rules = point.rules.filter((r) => r.tier === tier);
        const looseTables = (point.tables ?? []).filter((t) => !t.tag && t.role !== "quickref" && t.tier === tier);
        // pairs and pitfalls hung under no rule, only a layer: they close the layer
        const loosePairs = (point.pairs ?? []).filter((x) => !x.tag && x.tier === tier);
        const loosePitfalls = (point.pitfalls ?? []).filter((x) => !x.tag && x.tier === tier);
        if (!rules.length && !looseTables.length && !loosePairs.length && !loosePitfalls.length) return null;
        const open = isOpen(tier);
        const panelId = `gram-tier-panel-${tier}`;
        return (
          <section key={tier} id={`gram-sec-tier-${tier}`} className={`gram-sec gram-tier gram-tier-${tier} ${open ? "is-open" : "is-collapsed"}`}>
            <h2 className="gram-tier-heading">
              <button type="button" id={`gram-tier-toggle-${tier}`} className="gram-tier-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => onToggle(tier)}>
                <span className="gram-tier-main">
                  <span className="gram-tier-name">{GRAMMAR_TIER_LABEL[tier]}</span>
                  <span className="gram-tier-count">· {rules.length} 条</span>
                  <small className="gram-tier-hint">{TIER_HINT[tier]}</small>
                </span>
                <ChevronDown size={18} aria-hidden="true" className={`gram-tier-chevron ${open ? "is-flipped" : ""}`} />
              </button>
            </h2>
            <div id={panelId} className="gram-tier-panel" hidden={!open}>
              {rules.map((r, k) => (
                <TieredRuleCard
                  key={r.id}
                  point={point}
                  rule={r}
                  n={k + 1}
                  groupTitle={r.group && r.group !== rules[k - 1]?.group ? r.group : undefined}
                  tagCount={tagCount}
                  onDrillTag={onDrillTag}
                />
              ))}
              {looseTables.map((t, k) => (
                <GrammarTableView key={k} table={t} />
              ))}
              {loosePairs.length > 0 && (
                <div className="gram-pairs gram-rule-pairs gram-tier-loose">
                  <p className="gram-rule-sub">最小对比</p>
                  <PairList pairs={loosePairs} />
                </div>
              )}
              {loosePitfalls.length > 0 && (
                <div className="gram-rule-pitfalls gram-tier-loose">
                  <p className="gram-rule-sub">易错</p>
                  <PitfallList pitfalls={loosePitfalls} onDrillTag={onDrillTag} canDrill={(t) => tagCount(t) > 0} drillTagOf={(x) => x.id} />
                </div>
              )}
              {tier === "core" && point.walk && (
                <section id="gram-sec-walk" className="gram-walk gram-tier-walk">
                  <h3 className="gram-sec-title">一步步拆一句</h3>
                  <WalkBody walk={point.walk} />
                </section>
              )}
            </div>
          </section>
        );
      })}
    </>
  );
}

/** One rule of a tiered point: its explanation, formula, tables, own examples, pairs and pitfalls. */
function TieredRuleCard({
  point,
  rule: r,
  n,
  groupTitle,
  tagCount,
  onDrillTag,
}: {
  point: GrammarPoint;
  rule: GrammarRule;
  n: number;
  groupTitle?: string;
  tagCount: (tag: string) => number;
  onDrillTag: (tag: string) => void;
}) {
  const id = r.id!;
  const count = tagCount(id);
  const tables = (point.tables ?? []).filter((t) => t.tag === id);
  const pairs = (point.pairs ?? []).filter((x) => x.tag === id);
  const pitfalls = (point.pitfalls ?? []).filter((x) => x.tag === id);
  return (
    <>
      {groupTitle && <p className="gram-rule-group-title">{groupTitle}</p>}
      <section id={`gram-sec-${id}`} className="gram-sec gram-rule-card gram-rule-tiered">
        <header className="gram-rule-head">
          <span className="gram-rule-num">
            {GRAMMAR_TIER_LABEL[r.tier ?? "core"]} {String(n).padStart(2, "0")}
          </span>
          <h3 className="gram-rule-h">
            <MixedGrammarText text={r.h} />
          </h3>
          {count > 0 && (
            <button type="button" className="btn btn-ghost btn-sm gram-rule-drill" onClick={() => onDrillTag(id)} title={`共 ${count} 题`}>
              <Target size={14} /> 单练此条
            </button>
          )}
        </header>
        <RuleBody text={r.text} lead={r.lead} sections={r.sections} />
        {r.formula && r.formula.length > 0 && <FormulaBlock formulas={r.formula} />}
        {tables.map((t, k) => (
          <GrammarTableView key={k} table={t} />
        ))}
        {r.ex.length > 0 && <ExampleList examples={r.ex} />}
        {pairs.length > 0 && (
          <div className="gram-pairs gram-rule-pairs">
            <p className="gram-rule-sub">最小对比</p>
            <PairList pairs={pairs} />
          </div>
        )}
        {pitfalls.length > 0 && (
          <div className="gram-rule-pitfalls">
            <p className="gram-rule-sub">易错</p>
            <PitfallList pitfalls={pitfalls} onDrillTag={onDrillTag} canDrill={(t) => tagCount(t) > 0} drillTagOf={(x) => x.id} />
          </div>
        )}
      </section>
    </>
  );
}

export function PointView({ data, point, section, deckId, onStart }: { data: GrammarData; point: GrammarPoint; section?: string; deckId?: string; onStart: StartRound }) {
  const deckName = useStore((s) => (deckId ? s.progress.grammarDecks?.find((d) => d.id === deckId)?.name : undefined));
  const progress = useStoreShallow((s) => ({
    gram: s.progress.gram,
    gramTags: s.progress.gramTags,
    gramSkip: s.progress.gramSkip,
    essayNotes: s.progress.essayNotes,
    essays: s.progress.essays,
    speakCorrections: s.progress.speakCorrections,
  }));
  const card = progress.gram?.[point.id];
  const st = status(card, Date.now());
  const errors = useMemo(() => essayErrors(progress).get(point.id) ?? [], [progress, point.id]);
  const mine = useMemo(() => mineDrills(errors), [errors]);
  const missing = missingPrereqs(data, point, progress);
  const [jumpOpen, setJumpOpen] = useState(false);
  const tiered = isTieredPoint(point);
  /** « 包含细节题 » (tiered points): off by default, remembered on this device. */
  const [includeDetail, setIncludeDetailState] = useState(readIncludeDetail);
  const setIncludeDetail = useCallback((v: boolean) => {
    setIncludeDetailState(v);
    writeIncludeDetail(v);
  }, []);

  /* the layers of a tiered point: 核心 open, 进阶 and 细节 closed; a deep link opens the layer of its rule */
  const targetSection = tiered ? (sectionForTag(point, section) ?? section) : section;
  const forcedTier = tierForSection(point, targetSection);
  const [tierOpen, setTierOpen] = useState<Record<GrammarTier, boolean>>({ core: true, advanced: false, detail: false });
  /** The deep link whose layer the learner closed again (it no longer forces that layer open). */
  const [dismissedFor, setDismissedFor] = useState<string | undefined>(undefined);
  // a manual close only holds while the learner stays on that anchor: leaving it forgets the close
  if (dismissedFor !== undefined && dismissedFor !== section) setDismissedFor(undefined);
  const isTierOpen = (tier: GrammarTier) => tierOpen[tier] || (forcedTier === tier && dismissedFor !== section);
  const toggleTier = (tier: GrammarTier) => {
    const open = isTierOpen(tier);
    if (open && forcedTier === tier) setDismissedFor(section);
    setTierOpen((m) => ({ ...m, [tier]: !open }));
  };

  useEffect(() => {
    const raf = requestAnimationFrame(() => {
      if (!scrollToSection(targetSection)) window.scrollTo({ top: 0 });
    });
    return () => cancelAnimationFrame(raf);
  }, [point.id, targetSection]);

  /** A 细节 rule or pitfall drilled on its own brings its 细节 drills, whatever the switch says. */
  const filterFor = useCallback(
    (filter: DrillFilter | undefined): DrillFilter | undefined => {
      if (!tiered) return filter;
      const detailTag = !!filter?.tag && tagTier(point, filter.tag) === "detail";
      return { ...filter, includeDetail: filter?.includeDetail ?? (detailTag || includeDetail) };
    },
    [tiered, point, includeDetail],
  );
  /** Start a round: a whole-point one, or one filtered to a tag / a kind (focused). */
  const startWith = useCallback(
    (raw: DrillFilter | undefined, n = ROUND) => {
      const filter = filterFor(raw);
      const focused = !!(filter?.tag || filter?.kind);
      const draw = () =>
        pickDrills(point, store.get().progress, n, Date.now(), mine, filter).map((drill) => ({ point: point.id, drill }));
      const label = filter?.tag
        ? `${tagBadge(point, filter.tag)} · ${tagLabel(point, filter.tag)}`
        : filter?.kind
          ? `${KIND_LABEL[filter.kind]}题专项`
          : undefined;
      onStart(draw(), { mode: focused ? "focused" : "round", label, again: draw });
    },
    [point, mine, onStart, filterFor],
  );
  const drillTag = useCallback((tag: string) => startWith({ tag }), [startWith]);
  const tagCount = useCallback(
    (tag: string) => countMatchingDrills(point, progress, [], filterFor({ tag })),
    [point, progress, filterFor],
  );

  const tablesFor = (i: number) => (point.tables ?? []).filter((t) => t.tag === `r${i}`);
  const looseTables = (point.tables ?? []).filter((t) => !t.tag || !/^r\d+$/.test(t.tag) || Number(t.tag.slice(1)) >= point.rules.length);
  const showLegend = useMemo(() => pointHasMarks(point), [point]);

  const quickref = tiered ? (point.tables ?? []).find((t) => t.role === "quickref") : undefined;
  const sections: Section[] = tiered
    ? [
        ...(quickref ? [{ id: "quickref", label: "速查表" }] : []),
        ...(point.decide?.length ? [{ id: "decide", label: "判断顺序" }] : []),
        ...GRAMMAR_TIERS.filter((t) => tierHasContent(point, t)).map((t) => ({
          id: `tier-${t}`,
          label: `${GRAMMAR_TIER_LABEL[t]} · ${point.rules.filter((r) => r.tier === t).length} 条`,
        })),
        ...(point.user?.overlay ? [{ id: "overlay", label: "我的课堂补充" }] : []),
        ...(errors.length ? [{ id: "mine", label: "我的错句" }] : []),
        { id: "practice", label: "专项练习" },
      ]
    : [
    ...(point.decide?.length ? [{ id: "decide", label: "判断顺序" }] : []),
    ...point.rules.map((r, i) => ({ id: `r${i}`, label: `${String(i + 1).padStart(2, "0")} ${stripGrammarMarks(r.h)}` })),
    ...(looseTables.length ? [{ id: "tables", label: "规律总表" }] : []),
    ...(point.exceptions?.length ? [{ id: "exceptions", label: "高频例外" }] : []),
    ...(point.pairs?.length ? [{ id: "pairs", label: "最小对比" }] : []),
    ...(point.walk ? [{ id: "walk", label: "逐句拆解" }] : []),
    ...(point.traps.length || point.pitfalls?.length ? [{ id: "traps", label: "易错与正误对比" }] : []),
    ...(point.user?.overlay ? [{ id: "overlay", label: "我的课堂补充" }] : []),
    ...(errors.length ? [{ id: "mine", label: "我的错句" }] : []),
    { id: "practice", label: "专项练习" },
  ];
  const jump = (id: string) => {
    setJumpOpen(false);
    if (id === section) {
      // the same link again: open its layer if the learner closed it, then go there
      if (dismissedFor === section) setDismissedFor(undefined);
      requestAnimationFrame(() => scrollToSection(sectionForTag(point, id) ?? id));
    }
    else go({ page: "grammar", p: point.id, section: id, ...(deckId ? { d: deckId } : {}) }, null, true);
  };
  const quickStart = () => startWith(undefined);
  const practicable = practicableCount(point, progress, mine, tiered ? { includeDetail } : undefined);
  const canPractise = practicable > 0;
  /** « 还没有可以练的题 » only when nothing is left even with the 细节 drills (else the switch says how). */
  const noDrillsAtAll = tiered ? practicableCount(point, progress, mine, { includeDetail: true }) === 0 : !canPractise;

  return (
    <div className="page gram gram-point">
      <header className="page-head gram-point-head">
        {deckId && deckName ? (
          <button className="link deck-back" onClick={() => go({ page: "grammar", d: deckId })}>
            <ArrowLeft size={16} /> 返回「{deckName}」
          </button>
        ) : (
          <button className="link deck-back" onClick={() => go({ page: "grammar" })}>
            <ArrowLeft size={16} /> 全部语法点
          </button>
        )}
        <p className="gram-card-top">
          {point.category && <span className="gram-cat">{GRAMMAR_CATEGORY_LABEL[point.category]}</span>}
          <span className={`gram-status ${st.cls}`}>{st.label}</span>
          {point.user?.custom ? <i className="chip chip-mine">自建</i> : point.user?.overlay ? <i className="chip chip-mine">已补充</i> : null}
        </p>
        <p className="eyebrow" lang="fr">
          {point.fr}
        </p>
        <h1 className="display gram-title">{point.title}</h1>
        <p className="lede gram-intro">
          <MixedGrammarText text={point.intro} />
        </p>
        {point.motto && (
          <p className="gram-motto gram-motto-banner">
            <Lightbulb size={17} aria-hidden />
            <span>
              <MixedGrammarText text={point.motto} />
            </span>
          </p>
        )}
        {showLegend && <MarkLegend />}
        {point.user?.note && (
          <aside className="tip gram-user-note">
            <Lightbulb size={17} strokeWidth={1.8} />
            <div>
              <b>我的笔记</b>
              <RuleBody text={point.user.note} compact />
            </div>
          </aside>
        )}
        <PointActions point={point} />
      </header>

      <div className="gram-mobile-bar">
        <button type="button" className="btn btn-primary" onClick={quickStart} disabled={!canPractise}>
          立即练本点 <ArrowRight size={16} />
        </button>
        <button type="button" className="btn btn-ghost" aria-expanded={jumpOpen} onClick={() => setJumpOpen((v) => !v)}>
          <BookOpen size={15} /> 章节跳转 <ChevronDown size={15} className={jumpOpen ? "is-flipped" : ""} />
        </button>
        {jumpOpen && (
          <nav className="gram-jump" aria-label="章节快速跳转">
            {sections.map((s) => (
              <button key={s.id} type="button" className={s.id === section ? "is-on" : ""} onClick={() => jump(s.id)}>
                {s.label}
              </button>
            ))}
          </nav>
        )}
      </div>

      <div className="gram-detail-layout">
        <article className="gram-read">
          {noDrillsAtAll && <NoDrillsCard point={point} />}
          {missing.length > 0 && (
            <aside className="tip gram-prereq">
              <Lightbulb size={17} strokeWidth={1.8} />
              <div>
                先学会这些会更顺：
                {missing.map((p, i) => (
                  <span key={p.id}>
                    {i > 0 && "、"}
                    <a className="link" href={`#/grammar?p=${p.id}`}>
                      {p.title}
                    </a>
                  </span>
                ))}
              </div>
            </aside>
          )}

          {quickref && (
            <section id="gram-sec-quickref" className="gram-sec gram-quickref">
              <h2 className="gram-sec-title">速查表</h2>
              <GrammarTableView table={quickref} />
            </section>
          )}

          {point.decide && point.decide.length > 0 && (
            <section id="gram-sec-decide" className="gram-sec gram-decide-card">
              <h2 className="gram-sec-title">遇到这类句子，按这个顺序判断</h2>
              <DecideTimeline steps={point.decide} />
            </section>
          )}

          {tiered && <TieredLayers point={point} isOpen={isTierOpen} onToggle={toggleTier} tagCount={tagCount} onDrillTag={drillTag} />}

          {!tiered && point.rules.map((r, i) => {
            const tag = `r${i}`;
            const n = tagCount(tag);
            return (
              <section key={i} id={`gram-sec-${tag}`} className="gram-sec gram-rule-card">
                <header className="gram-rule-head">
                  <span className="gram-rule-num">规则 {String(i + 1).padStart(2, "0")}</span>
                  <h2>
                    <MixedGrammarText text={r.h} />
                  </h2>
                  {n > 0 && (
                    <button type="button" className="btn btn-ghost btn-sm gram-rule-drill" onClick={() => drillTag(tag)} title={`共 ${n} 题`}>
                      <Target size={14} /> 单练此条
                    </button>
                  )}
                </header>
                <RuleBody text={r.text} lead={r.lead} sections={r.sections} />
                {r.formula && r.formula.length > 0 && <FormulaBlock formulas={r.formula} />}
                {tablesFor(i).map((t, k) => (
                  <GrammarTableView key={k} table={t} />
                ))}
                {r.ex.length > 0 && <ExampleList examples={r.ex} />}
              </section>
            );
          })}

          {!tiered && looseTables.length > 0 && (
            <section id="gram-sec-tables" className="gram-sec gram-tables">
              <h2 className="gram-sec-title">规律总表</h2>
              {looseTables.map((t, k) => (
                <GrammarTableView key={k} table={t} />
              ))}
            </section>
          )}

          {!tiered && point.exceptions && point.exceptions.length > 0 && (
            <section id="gram-sec-exceptions" className="gram-sec gram-exceptions">
              <h2 className="gram-sec-title">高频例外速记</h2>
              <ul>
                {point.exceptions.map((x, k) => (
                  <li key={k}>
                    <ExceptionItem text={x} />
                  </li>
                ))}
              </ul>
            </section>
          )}

          {!tiered && point.pairs && point.pairs.length > 0 && (
            <section id="gram-sec-pairs" className="gram-sec gram-pairs">
              <h2 className="gram-sec-title">最小对比：只差一处，答案就变</h2>
              <PairList pairs={point.pairs} />
            </section>
          )}

          {!tiered && point.walk && (
            <section id="gram-sec-walk" className="gram-sec gram-walk">
              <h2 className="gram-sec-title">一步步拆一句</h2>
              <WalkBody walk={point.walk} />
            </section>
          )}

          {!tiered && (point.traps.length > 0 || (point.pitfalls?.length ?? 0) > 0) && (
            <section id="gram-sec-traps" className="gram-sec gram-traps-sec">
              <h2 className="gram-sec-title">易错陷阱与正误对比</h2>
              {point.traps.length > 0 && (
                <ul className="gram-trap-list">
                  {point.traps.map((t, k) => {
                    const tag = `t${k}`;
                    const n = tagCount(tag);
                    return (
                      <li key={k}>
                        <span className="gram-trap-num">{String(k + 1).padStart(2, "0")}</span>
                        <span>
                          <MixedGrammarText text={t} />
                        </span>
                        {n > 0 && (
                          <button type="button" className="link small" onClick={() => drillTag(tag)}>
                            单练
                          </button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              )}
              {point.pitfalls && <PitfallList pitfalls={point.pitfalls} onDrillTag={drillTag} canDrill={(t) => tagCount(t) > 0} />}
            </section>
          )}

          {point.user?.overlay && <OverlaySection point={point} overlay={point.user.overlay} />}

          {errors.length > 0 && (
            <section id="gram-sec-mine" className="gram-sec gram-mine">
              <h2 className="gram-sec-title">你在作文或口语里错过</h2>
              <ul>
                {errors.slice(0, 8).map((e) => (
                  <li key={e.wrong + e.right}>
                    <span className="chip">{e.source === "speak" ? "口语" : "作文"}</span>
                    <span className="gram-mine-wrong">
                      <span className="gram-pf-mark gram-fix-x" role="img" aria-label="误写">
                        <X size={12} strokeWidth={2.4} aria-hidden="true" />
                      </span>
                      <s lang="fr">{e.wrong}</s>
                    </span>
                    <span className="gram-mine-right">
                      <span className="gram-pf-mark gram-fix-ok" role="img" aria-label="应写">
                        <Check size={12} strokeWidth={2.4} aria-hidden="true" />
                      </span>
                      <span lang="fr">{e.right}</span>
                    </span>
                    {e.why && (
                      <small>
                        <MixedGrammarText text={e.why} />
                      </small>
                    )}
                  </li>
                ))}
              </ul>
              <p className="muted small">练习时会夹进这些句子，让你自己改。</p>
            </section>
          )}

          {(point.related?.length ?? 0) + (point.prereq?.length ?? 0) > 0 && (
            <section className="gram-links">
              {point.prereq && point.prereq.length > 0 && (
                <p>
                  <span className="muted">先学：</span>
                  {point.prereq.map((id) => (
                    <a key={id} className="chip" href={`#/grammar?p=${id}`}>
                      {titleOf(data, id)}
                    </a>
                  ))}
                </p>
              )}
              {point.related && point.related.length > 0 && (
                <p>
                  <span className="muted">相关：</span>
                  {point.related.map((id) => (
                    <a key={id} className="chip" href={`#/grammar?p=${id}`}>
                      {titleOf(data, id)}
                    </a>
                  ))}
                </p>
              )}
            </section>
          )}

          <div className="gram-read-end">
            <p>读完了？趁热练一轮，错的地方会自动多出题。</p>
            <button type="button" className="btn btn-primary" onClick={quickStart} disabled={!canPractise}>
              练 {Math.min(ROUND, practicable)} 题 <ArrowRight size={16} />
            </button>
          </div>
        </article>

        <aside className="gram-side">
          <nav className="gram-toc-card" aria-label="本课目录">
            <p className="gram-box-title">本课目录</p>
            <ol>
              {sections.map((s) => (
                <li key={s.id}>
                  <button type="button" className={s.id === section ? "is-on" : ""} onClick={() => jump(s.id)}>
                    {s.label}
                  </button>
                </li>
              ))}
            </ol>
          </nav>
          <PracticePanel
            point={point}
            mine={mine}
            progress={progress}
            card={card}
            statusLabel={st.label}
            onStart={startWith}
            onDrillTag={drillTag}
            tagCount={tagCount}
            includeDetail={tiered ? includeDetail : undefined}
            onIncludeDetail={setIncludeDetail}
          />
        </aside>
      </div>
    </div>
  );
}

/** 专项开练台: kind filter, round size, live count, and mastery per rule / trap (each one a focused round). */
function PracticePanel({
  point,
  mine,
  progress,
  card,
  statusLabel,
  onStart,
  onDrillTag,
  tagCount,
  includeDetail,
  onIncludeDetail,
}: {
  point: GrammarPoint;
  mine: ReturnType<typeof mineDrills>;
  progress: { gramTags?: Record<string, { n: number; w: number }>; gramSkip?: string[] };
  card: { reps: number } | undefined;
  statusLabel: string;
  onStart: (filter: DrillFilter | undefined, n?: number) => void;
  /** A focused round on one rule or pitfall (a 细节 one brings its 细节 drills). */
  onDrillTag: (tag: string) => void;
  /** Drills a focused round on this tag can draw now (skipped ones out; the « 包含细节题 » switch as onDrillTag applies it). */
  tagCount: (tag: string) => number;
  /** Tiered points: whether 细节 drills are in (undefined: the point has no layers). */
  includeDetail?: boolean;
  onIncludeDetail: (v: boolean) => void;
}) {
  const [kind, setKind] = useState<Drill["k"] | undefined>(undefined);
  const [size, setSize] = useState(ROUND);
  const tiered = includeDetail !== undefined;
  const withDetail = includeDetail === true;
  const kindCounts = useMemo(
    () => KIND_ORDER.map((k) => [k, countMatchingDrills(point, progress, mine, { kind: k, includeDetail: withDetail })] as const).filter(([, n]) => n > 0),
    [point, progress, mine, withDetail],
  );
  const available = countMatchingDrills(point, progress, mine, { ...(kind ? { kind } : {}), includeDetail: withDetail });
  /** 细节 drills the switch would add (with the kind filter on). */
  const detailExtra = tiered ? countMatchingDrills(point, progress, mine, { ...(kind ? { kind } : {}), includeDetail: true }) - countMatchingDrills(point, progress, mine, kind ? { kind } : undefined) : 0;
  const detailTotal = tiered ? countMatchingDrills(point, progress, [], { includeDetail: true }) - countMatchingDrills(point, progress, []) : 0;
  /** Practice counts always exclude skips, including on learner-created points. */
  const bankSize = countMatchingDrills(point, progress, [], { includeDetail: withDetail });
  const statOf = useCallback((t: string) => effectiveTagStat(point, progress.gramTags, t), [point, progress.gramTags]);
  const tags = useMemo(
    () => tagsOf(point).filter((t) => point.drills.some((d) => resolveTag(point, d.g) === t) || Boolean(statOf(t)?.n)),
    [point, statOf],
  );
  const practised = tags.filter((t) => statOf(t)?.n).length;
  const discourse = progress.gramTags?.[tagKey(point.id, "discourse")];
  const discourseRate = discourse?.n ? Math.round((1 - discourse.w / discourse.n) * 100) : null;
  const n = Math.min(size, available);

  return (
    <section id="gram-sec-practice" className="gram-sec gram-practice-panel" aria-label="专项开练台">
      <p className="gram-box-title">专项开练台</p>
      <p className="muted small">
        题库 {bankSize} 题 · {statusLabel}
        {card ? ` · 已复习 ${card.reps} 次` : ""}
      </p>
      {tiered && detailTotal > 0 && (
        <label className="gram-detail-toggle">
          <input type="checkbox" checked={withDetail} onChange={(e) => onIncludeDetail(e.target.checked)} />
          <span>
            包含细节题 <small className="muted">{withDetail ? `含 ${detailTotal} 道细节题` : `+${detailTotal} 道细节题`}</small>
          </span>
        </label>
      )}
      {kindCounts.length > 1 && (
        <div className="chips gram-kind-filter" role="group" aria-label="题型">
          <button type="button" className={`chip-btn ${!kind ? "is-on" : ""}`} aria-pressed={!kind} onClick={() => setKind(undefined)}>
            全部
          </button>
          {kindCounts.map(([k, c]) => (
            <button key={k} type="button" className={`chip-btn ${kind === k ? "is-on" : ""}`} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {KIND_LABEL[k]} <small>{c}</small>
            </button>
          ))}
        </div>
      )}
      <div className="segmented gram-size" role="group" aria-label="题量">
        {[ROUND, 15].map((s) => (
          <button key={s} type="button" className={size === s ? "is-on" : ""} aria-pressed={size === s} onClick={() => setSize(s)}>
            {s} 题
          </button>
        ))}
      </div>
      {available === 0 ? (
        <div className="gram-empty-filter">
          <p className="muted small">
            {!withDetail && detailExtra > 0
              ? "核心和进阶层里没有符合条件的题：勾选「包含细节题」或重置筛选。"
              : kind
                ? "这个题型下暂时没有可练的题。"
                : "这个语法点还没有可练的题。"}
          </p>
          {kind && (
            <button type="button" className="link small" onClick={() => setKind(undefined)}>
              重置筛选
            </button>
          )}
        </div>
      ) : (
        <button type="button" className="btn btn-primary gram-practice-go" onClick={() => onStart(kind ? { kind } : undefined, size)}>
          {n < size ? `练这 ${n} 题` : `练 ${n} 题`}
          {kind ? ` · ${KIND_LABEL[kind]}` : ""} <ArrowRight size={16} />
        </button>
      )}

      {tags.length > 0 && (
        <>
          <p className="gram-box-title gram-mastery-title">
            细分掌握度 <small className="muted">已练 {practised} / {tags.length}</small>
          </p>
          <ul className="gram-mastery">
            {tags.map((t) => {
              const s = statOf(t);
              const rate = s?.n ? Math.round((1 - s.w / s.n) * 100) : null;
              const has = tagCount(t) > 0;
              // a rule whose only drills left are 细节 ones comes back with the switch
              const why = has
                ? "专项练这一条"
                : tiered && !withDetail && countMatchingDrills(point, progress, [], { tag: t, includeDetail: true }) > 0
                  ? "勾选「包含细节题」后可练"
                  : "暂无可练题目";
              return (
                <li key={t}>
                  <button type="button" onClick={() => onDrillTag(t)} disabled={!has} title={why}>
                    <span className="gram-mastery-label">
                      <small>{tagBadge(point, t)}</small>
                      {tagLabel(point, t)}
                    </span>
                    {rate === null ? (
                      <small className="muted">待检验</small>
                    ) : (
                      <span className="gram-mastery-rate">
                        <span className="gram-tag-bar" aria-hidden>
                          <span style={{ width: `${rate}%` }} className={rate < 60 ? "is-weak" : rate < 85 ? "is-mid" : ""} />
                        </span>
                        <small>{rate}%</small>
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
            {discourseRate !== null && (
              <li>
                <span className="gram-mastery-static">
                  <span className="gram-mastery-label">
                    <small>语篇</small>跨句综合应用
                  </span>
                  <span className="gram-mastery-rate">
                    <span className="gram-tag-bar" aria-hidden>
                      <span style={{ width: `${discourseRate}%` }} className={discourseRate < 60 ? "is-weak" : discourseRate < 85 ? "is-mid" : ""} />
                    </span>
                    <small>{discourseRate}%</small>
                  </span>
                </span>
              </li>
            )}
          </ul>
        </>
      )}
    </section>
  );
}
