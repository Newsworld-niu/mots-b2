/**
 * 批量 AI 讲解并加到卡片 on a deck page: the banner for a job that is running, paused or left unfinished, and the dialog
 * (choose the parts and the concurrency, see the counts and the rough cost, then follow the progress and the summary).
 * Loaded on demand by the deck page, with the engine (ai/batch-explain.ts).
 */
import { AlertTriangle, Pause, Play, RefreshCw, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import {
  ALL_CARD_KINDS,
  CARD_KIND_LABELS,
  DEFAULT_CONCURRENCY,
  estimateBatchCost,
  getBatchExplainer,
  MAX_BATCH_WORDS,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
  setBatchAtlas,
  type BatchExplainer,
  type BatchJob,
  type BatchPreflight,
  type BatchSnapshot,
} from "../ai/batch-explain";
import { getAiConfig } from "../ai/config";
import { EXPLAIN_PROVIDER_LABELS } from "../ai/explain-cache";
import type { Atlas } from "../atlas/types";
import { downloadBackupFile } from "../lib/backup";
import { openWord } from "../lib/router";
import type { CardKind } from "../store/decks";
import { useStore } from "../store/store";
import { Sheet } from "./Sheet";
import { toast } from "./Toast";

const EMPTY: BatchSnapshot = { job: null, running: false, currentConcurrency: DEFAULT_CONCURRENCY, inFlight: 0, cooldownUntil: 0, cacheWriteFailed: 0, lockedElsewhere: false };
const noop = () => () => undefined;

/** The app's engine and its latest snapshot (null until it has loaded). */
function useBatchEngine(): { engine: BatchExplainer | null; snap: BatchSnapshot } {
  const [engine, setEngine] = useState<BatchExplainer | null>(null);
  useEffect(() => {
    let live = true;
    void getBatchExplainer().then((e) => live && setEngine(e));
    return () => {
      live = false;
    };
  }, []);
  const snap = useSyncExternalStore(engine ? engine.subscribe : noop, engine ? engine.getSnapshot : () => EMPTY, () => EMPTY);
  return { engine, snap };
}

const fmtInt = (n: number) => n.toLocaleString("zh-CN");
const fmtUsd = (n: number) => (n < 0.01 ? "$0.01" : `$${n.toFixed(n < 1 ? 2 : 1)}`);
const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const failedCount = (j: BatchJob) => Object.keys(j.failed).length;

/** Seconds left until `until`, ticking while there are any (the clock is read again as soon as `until` changes). */
function useCountdown(until: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!until) return;
    const tick = () => setNow(Date.now());
    const first = window.setTimeout(tick, 0);
    const t = window.setInterval(tick, 1000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(t);
    };
  }, [until]);
  return until ? Math.max(0, Math.ceil((until - now) / 1000)) : 0;
}

/** Whether the job has words left that can be continued (paused, interrupted, or cancelled with words left). */
const canContinue = (job: BatchJob, running: boolean) => !running && job.queue.length > 0 && job.status !== "done";

export interface BatchAiExplainProps {
  atlas: Atlas;
  /** The words chosen for a new job (null: the dialog shows the current job). */
  ids: string[] | null;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  /** Called when a new job started (the deck page clears its selection). */
  onStarted?: () => void;
}

/** The banner for the word list's job and the dialog. */
export function BatchAiExplain({ atlas, ids, open, onOpen, onClose, onStarted }: BatchAiExplainProps) {
  const { engine, snap } = useBatchEngine();
  const datasetId = useStore((s) => s.progress.datasetId);
  useEffect(() => {
    setBatchAtlas(atlas);
  }, [atlas]);
  useEffect(() => {
    if (engine) void engine.load(datasetId);
  }, [engine, datasetId]);
  const job = snap.job && snap.job.datasetId === datasetId ? snap.job : null;
  // opened while a job runs: the dialog stays on its progress and summary (it ending does not switch to a new job's
  // settings under the learner's eyes) until it is closed or the learner asks for the new job
  const [wasOpen, setWasOpen] = useState(open);
  const [stayOnJob, setStayOnJob] = useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    setStayOnJob(open && snap.running);
  }
  const configure = !!ids && !snap.running && !(stayOnJob && job);
  return (
    <>
      {job && <BatchBanner job={job} snap={snap} engine={engine!} onOpen={onOpen} />}
      <Sheet open={open} onClose={onClose} label="AI 讲解并加到卡片" wide className="batch-ai-sheet">
        <h2 className="sheet-title">
          <Sparkles size={20} aria-hidden="true" /> AI 讲解并加到卡片
        </h2>
        {open && engine && (configure ? <BatchConfig engine={engine} ids={ids} job={job} onClose={onClose} onStarted={onStarted} /> : job ? <BatchProgress engine={engine} job={job} snap={snap} onClose={onClose} /> : <p className="muted">没有进行中的批量任务。</p>)}
        {open && engine && !configure && ids && !snap.running && job && (
          <div className="batch-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setStayOnJob(false)}>
              为所选的 {fmtInt(ids.length)} 个词新建任务
            </button>
          </div>
        )}
        {open && !engine && (
          <div className="sheet-loading">
            <span className="spinner" />
          </div>
        )}
      </Sheet>
    </>
  );
}

/** 清除记录: said when it did not happen (another tab runs the job, or made a new one meanwhile: shown now). */
async function clearJob(engine: BatchExplainer) {
  if (!(await engine.clear())) toast("没能清除：任务正在另一个标签页运行，或刚被另一个标签页更新（已刷新显示）", "warn");
}

function BatchBanner({ job, snap, engine, onOpen }: { job: BatchJob; snap: BatchSnapshot; engine: BatchExplainer; onOpen: () => void }) {
  const failed = failedCount(job);
  const left = job.queue.length;
  if (!snap.running && job.status === "done" && !failed) return null;
  if (!snap.running && job.status === "cancelled" && !failed && !left) return null;
  const pct = job.total ? Math.round(((job.stats.done + failed) / job.total) * 100) : 0;
  const continueJob = async () => {
    const r = await engine.resume();
    if (!r.ok) toast(r.error, "warn");
  };
  const retry = async () => {
    const r = await engine.retryFailed();
    if (!r.ok) toast(r.error, "warn");
  };
  return (
    <div className={`batch-banner ${snap.running ? "is-running" : ""}`} role="status" aria-live="polite">
      <Sparkles size={16} aria-hidden="true" />
      <div className="batch-banner-text">
        <strong>{snap.running ? "AI 讲解批量任务进行中" : job.status === "paused" ? "AI 讲解批量任务已暂停" : job.status === "cancelled" ? "AI 讲解批量任务已取消" : "AI 讲解批量任务已完成"}</strong>
        <span className="muted">
          已完成 {fmtInt(job.stats.done)} / {fmtInt(job.total)}（{pct}%）{left && !snap.running ? ` · 剩余 ${fmtInt(left)} 个词` : ""}
          {failed ? ` · 失败 ${fmtInt(failed)}` : ""}
        </span>
        {snap.lockedElsewhere && <span className="batch-banner-note">另一个标签页正在运行这个任务</span>}
      </div>
      <div className="batch-banner-actions">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onOpen}>
          查看进度
        </button>
        {canContinue(job, snap.running) && (
          <button type="button" className="btn btn-primary btn-sm" onClick={() => void continueJob()}>
            <Play size={14} aria-hidden="true" /> 继续未完成的词
          </button>
        )}
        {!snap.running && failed > 0 && !left && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void retry()}>
            <RefreshCw size={14} aria-hidden="true" /> 重试失败项
          </button>
        )}
        {!snap.running && (
          <button type="button" className="link" onClick={() => void clearJob(engine)}>
            清除记录
          </button>
        )}
      </div>
    </div>
  );
}

function BatchConfig({ engine, ids, job, onClose, onStarted }: { engine: BatchExplainer; ids: string[]; job: BatchJob | null; onClose: () => void; onStarted?: () => void }) {
  const [kinds, setKinds] = useState<CardKind[]>(() => [...ALL_CARD_KINDS]);
  const [concurrency, setConcurrency] = useState(DEFAULT_CONCURRENCY);
  const [pre, setPre] = useState<BatchPreflight | null>(null);
  const [starting, setStarting] = useState(false);
  /** The AI changed between the estimate shown and the start: the estimate is shown again for the AI set now. */
  const [targetChanged, setTargetChanged] = useState(0);
  useEffect(() => {
    let live = true;
    void engine.inspect(ids).then((p) => live && setPre(p));
    return () => {
      live = false;
    };
  }, [engine, ids]);
  const cfg = getAiConfig();
  const cost = useMemo(() => (pre ? estimateBatchCost(pre.uncached, cfg.text.provider, cfg.text.model) : null), [pre, cfg.text.provider, cfg.text.model]);
  const unfinished = job && job.queue.length > 0 && job.status !== "done";
  const toggle = (k: CardKind) => setKinds((cur) => (cur.includes(k) ? cur.filter((x) => x !== k) : ALL_CARD_KINDS.filter((x) => x === k || cur.includes(x))));
  const start = async () => {
    if (!pre || !kinds.length) return;
    setStarting(true);
    // the job seen when confirming: an unfinished one another tab made meanwhile is not replaced; the AI the estimate
    // shown is for: when another is set by the time the job starts, nothing starts
    const r = await engine.start({
      ids: pre.ids,
      kinds,
      concurrency,
      truncatedFrom: pre.truncatedFrom,
      expectedJobId: job?.jobId ?? null,
      expectedTarget: { provider: cfg.text.provider, model: cfg.text.model },
    });
    setStarting(false);
    if (!r.ok) {
      // re-rendered: the AI set now and its estimate are shown, to be confirmed again
      setTargetChanged((n) => (r.targetChanged ? n + 1 : 0));
      toast(r.error, "warn");
    } else onStarted?.();
  };
  const provider = EXPLAIN_PROVIDER_LABELS[cfg.text.provider] ?? cfg.text.provider;
  return (
    <div className="batch-config">
      {ids.length > MAX_BATCH_WORDS && (
        <p className="batch-alert" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          已选 {fmtInt(ids.length)} 个词，单次最多处理 {fmtInt(MAX_BATCH_WORDS)} 个：本次只处理前 {fmtInt(MAX_BATCH_WORDS)} 个，其余可之后再选。
        </p>
      )}
      {unfinished && (
        <p className="batch-alert" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          这个词库还有一个未完成的批量任务（剩余 {fmtInt(job!.queue.length)} 个词）。开始新任务会替换它（已写进卡片的内容保留）。
        </p>
      )}
      <fieldset className="batch-kinds">
        <legend>写进卡片的栏目</legend>
        <div className="batch-kind-grid">
          {ALL_CARD_KINDS.map((k) => (
            <label key={k} className={`batch-kind ${kinds.includes(k) ? "is-on" : ""}`}>
              <input type="checkbox" checked={kinds.includes(k)} onChange={() => toggle(k)} />
              <span>{CARD_KIND_LABELS[k]}</span>
              {k === "tip" && <small className="muted">含小结、用法、辨析</small>}
            </label>
          ))}
        </div>
        {!kinds.length && <p className="batch-note">至少选择一个栏目。</p>}
      </fieldset>
      {!pre ? (
        <div className="batch-loading">
          <span className="spinner" /> 正在统计已有讲解缓存…
        </div>
      ) : (
        <>
          <dl className="batch-stats">
            <div>
              <dt>将处理</dt>
              <dd>
                {fmtInt(pre.total)}
                <small> 个词</small>
              </dd>
            </div>
            <div>
              <dt>已有讲解缓存</dt>
              <dd>
                {pre.cacheError ? "—" : fmtInt(pre.cached)}
                <small> 个（不再调用 AI）</small>
              </dd>
            </div>
            <div>
              <dt>需新调用 AI</dt>
              <dd>
                {pre.cacheError ? "—" : fmtInt(pre.uncached)}
                <small> 次</small>
              </dd>
            </div>
            <div>
              <dt>粗略预估</dt>
              <dd className="batch-cost">
                {cost && !pre.cacheError ? (
                  <>
                    {cost.calls === 0 ? (
                      <>
                        0 tokens<small> ≈ $0</small>
                      </>
                    ) : (
                      <>
                        约 {fmtTokens(cost.inputTokens + cost.outputTokensMin)}–{fmtTokens(cost.inputTokens + cost.outputTokensMax)} tokens
                        <small> ≈ {cost.usdMax < 0.01 ? "< $0.01" : `${fmtUsd(cost.usdMin)}–${fmtUsd(cost.usdMax)}`}</small>
                      </>
                    )}
                  </>
                ) : (
                  "—"
                )}
              </dd>
            </div>
          </dl>
          <p className="batch-note">
            使用当前文本 AI：{provider} · {cfg.text.model || "默认模型"}。费用为粗略区间，不含重试、模型回退与推理思考 token，以服务商账单为准。
          </p>
          {targetChanged > 0 && (
            <p className="batch-alert" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              AI 接口或模型刚刚更改，上面已按当前设置重新预估，请核对后再点开始。
            </p>
          )}
          {pre.cacheError && (
            <p className="batch-alert" role="alert">
              <AlertTriangle size={15} aria-hidden="true" />
              本机的讲解缓存读取失败，无法确认哪些词已有讲解。为避免重复付费，请刷新页面后再试。
            </p>
          )}
        </>
      )}
      <label className="batch-concurrency">
        <span>
          并发数 <output>{concurrency}</output>
        </span>
        <input type="range" min={MIN_CONCURRENCY} max={MAX_CONCURRENCY} step={1} value={concurrency} onChange={(e) => setConcurrency(Number(e.target.value))} aria-label="并发数" />
        <small className="muted">同时进行的 AI 请求数（1–10）。遇到限流会自动降低，平稳后逐步恢复。</small>
      </label>
      <div className="batch-actions">
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn btn-primary" disabled={!pre || pre.cacheError || !pre.total || !kinds.length || starting} onClick={() => void start()}>
          <Sparkles size={16} aria-hidden="true" /> {pre ? `开始处理 ${fmtInt(pre.total)} 个词` : "开始"}
        </button>
      </div>
    </div>
  );
}

const FAIL_PAGE = 50;

function BatchProgress({ engine, job, snap, onClose }: { engine: BatchExplainer; job: BatchJob; snap: BatchSnapshot; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const failed = Object.entries(job.failed);
  const handled = job.stats.done + failed.length;
  const pct = job.total ? Math.min(100, Math.round((handled / job.total) * 100)) : 0;
  const wait = useCountdown(snap.running ? snap.cooldownUntil || undefined : job.cooldownUntil);
  const finished = !snap.running && (job.status === "done" || job.status === "cancelled");
  const pages = Math.max(1, Math.ceil(failed.length / FAIL_PAGE));
  // the list may have shrunk (failed words retried): the page stays within it
  const cur = Math.min(page, pages - 1);
  const shown = failed.slice(cur * FAIL_PAGE, (cur + 1) * FAIL_PAGE);
  const resumable = canContinue(job, snap.running);
  const act = async (fn: () => Promise<{ ok: true } | { ok: false; error: string }>) => {
    const r = await fn();
    if (!r.ok) toast(r.error, "warn");
  };
  const storageFailed = /保存失败|写入失败/.test(job.pauseReason ?? "");
  const needsSettings = /AI 接口|AI 服务拒绝|Key/.test(job.pauseReason ?? "");
  return (
    <div className="batch-progress">
      <div className="batch-bar" role="progressbar" aria-valuemin={0} aria-valuemax={job.total} aria-valuenow={handled} aria-label="批量进度">
        <span style={{ width: `${pct}%` }} />
      </div>
      <dl className="batch-stats">
        <div>
          <dt>已完成</dt>
          <dd>
            {fmtInt(job.stats.done)}
            <small> / {fmtInt(job.total)}</small>
          </dd>
        </div>
        <div>
          <dt>写入卡片</dt>
          <dd>
            {fmtInt(job.stats.updatedWords)}
            <small> 个词 · {fmtInt(job.stats.itemsAdded)} 项</small>
          </dd>
        </div>
        <div>
          <dt>跳过</dt>
          <dd>
            {fmtInt(job.stats.skippedWords)}
            <small> 个词</small>
          </dd>
        </div>
        <div className={failed.length ? "is-bad" : ""}>
          <dt>失败</dt>
          <dd>{fmtInt(failed.length)}</dd>
        </div>
      </dl>
      <p className="batch-note">
        重复内容跳过 {fmtInt(job.stats.itemsSkippedDuplicate)} 项 · 栏位已满跳过 {fmtInt(job.stats.itemsSkippedFull)} 项 · 复用缓存 {fmtInt(job.stats.cachedWords)} 个词 · 新调用 AI {fmtInt(job.stats.aiCalledWords)} 次
        {job.stats.missing ? ` · 已删除的词 ${fmtInt(job.stats.missing)} 个` : ""}
      </p>
      {snap.running && (
        <p className="batch-note">
          当前并发 {snap.currentConcurrency} / {job.concurrency}
          {wait > 0 ? ` · 限流退避中，约 ${wait} 秒后继续` : ""}
        </p>
      )}
      {snap.cacheWriteFailed > 0 && (
        <p className="batch-alert" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          有 {fmtInt(snap.cacheWriteFailed)} 个讲解没能存进本机缓存（已写进卡片，但下次打开单词页需重新生成）。
        </p>
      )}
      {!snap.running && job.status === "paused" && job.pauseReason && (
        <div className="batch-alert" role="alert">
          <AlertTriangle size={15} aria-hidden="true" />
          <span>
            {job.pauseReason}
            {wait > 0 ? `（约 ${Math.ceil(wait / 60)} 分钟后可继续）` : ""}
          </span>
          {needsSettings && (
            <a className="link" href="#/me">
              前往 AI 设置
            </a>
          )}
          {storageFailed && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void downloadBackupFile()}>
              立即导出备份
            </button>
          )}
        </div>
      )}
      {finished && (
        <p className="batch-summary">
          {job.status === "cancelled" ? "任务已取消。" : "全部处理完毕。"}共 {fmtInt(job.total)} 个词：{fmtInt(job.stats.updatedWords)} 个写入了新内容，{fmtInt(job.stats.skippedWords)} 个无新增内容
          {failed.length ? `，${fmtInt(failed.length)} 个失败` : ""}
          {job.queue.length && job.status === "cancelled" ? `，${fmtInt(job.queue.length)} 个未处理` : ""}。
        </p>
      )}
      {failed.length > 0 && !snap.running && (
        <details className="batch-failed" open={finished}>
          <summary>失败的词（{fmtInt(failed.length)}）</summary>
          <ul>
            {shown.map(([id, f]) => (
              <li key={id}>
                <button type="button" className="link" lang="fr" onClick={() => openWord(id)}>
                  {f.word}
                </button>
                <span className="muted">{f.reason}</span>
              </li>
            ))}
          </ul>
          {pages > 1 && (
            <div className="batch-pager">
              <button type="button" className="btn btn-ghost btn-sm" disabled={cur === 0} onClick={() => setPage(cur - 1)}>
                上一页
              </button>
              <span className="muted">
                {cur + 1} / {pages}
              </span>
              <button type="button" className="btn btn-ghost btn-sm" disabled={cur >= pages - 1} onClick={() => setPage(cur + 1)}>
                下一页
              </button>
            </div>
          )}
        </details>
      )}
      <div className="batch-actions">
        {snap.running ? (
          <>
            <button type="button" className="btn btn-ghost" onClick={() => engine.pause()}>
              <Pause size={15} aria-hidden="true" /> 暂停
            </button>
            <button type="button" className="btn btn-ghost btn-danger" onClick={() => void engine.cancel()}>
              <X size={15} aria-hidden="true" /> 取消
            </button>
            <button type="button" className="btn btn-primary" onClick={onClose}>
              后台运行
            </button>
          </>
        ) : (
          <>
            {resumable && (
              <>
                {job.status === "paused" && (
                  <button type="button" className="btn btn-ghost btn-danger" onClick={() => void engine.cancel()}>
                    取消任务
                  </button>
                )}
                <button type="button" className="btn btn-primary" onClick={() => void act(() => engine.resume())}>
                  <Play size={15} aria-hidden="true" /> {job.status === "cancelled" ? "继续未完成的词" : "继续"}
                </button>
              </>
            )}
            {failed.length > 0 && !resumable && (
              <button type="button" className="btn btn-primary" onClick={() => void act(() => engine.retryFailed())}>
                <RefreshCw size={15} aria-hidden="true" /> 一键重试失败项
              </button>
            )}
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                void clearJob(engine);
                onClose();
              }}
            >
              清除记录
            </button>
            <button type="button" className="btn btn-ghost" onClick={onClose}>
              关闭
            </button>
          </>
        )}
      </div>
    </div>
  );
}
