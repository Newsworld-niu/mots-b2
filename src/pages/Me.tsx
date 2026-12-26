import { saveDefaults } from "../ui/journey";
import { Compass, Download, RotateCcw, Sparkles, Upload } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { ready, useAiConfig } from "../ai/config";
import { AiSettings } from "../ui/AiSettings";
import { Sheet } from "../ui/Sheet";
import { useAtlas } from "../atlas/context";
import { downloadBackupFile, downloadRawBackupFile, isBackupSnoozedToday, snoozeBackupToday, cloudSyncHealthy } from "../lib/backup";
import { exportDictReportsJson, useDictStore } from "../lib/lexdb/store";
import { go } from "../lib/router";
import { PLACEMENT_ESTIMATE, SECTION_META } from "../lib/placement";
import { addMonthsDate, daysUntilExam } from "../lib/study-plan";
import { isMastered } from "../store/srs";
import { dayKey, importBackupAsync, journeyGuard, replaceWhileCurrent, MAX_DAILY_NEW, needsBackupReminder, resetProgress, store, useStore, useStoreShallow, type Settings } from "../store/store";
import { useSyncState } from "../sync/state";
import { CloudSync } from "../ui/CloudSync";
import { OfflinePacks } from "../ui/OfflinePacks";
import { confirmAction } from "../ui/ConfirmSheet";
import { CountPicker } from "../ui/CountPicker";
import { EssayTrend } from "../ui/EssayTrend";
import { examReadiness } from "../lib/exam-schema";
import { PlacementTest } from "../ui/PlacementTest";
import { toast } from "../ui/Toast";
import { dailyActivityMap, unifiedMinutes, unifiedStreakOf } from "../lib/activity";

export function Me() {
  const atlas = useAtlas();
  const progress = useStoreShallow((s) => ({
    cards: s.progress.cards,
    days: s.progress.days,
    gramDays: s.progress.gramDays,
    conjDays: s.progress.conjDays,
    drillDays: s.progress.drillDays,
    examLog: s.progress.examLog,
    essays: s.progress.essays,
    listenSources: s.progress.listenSources,
    texts: s.progress.texts,
    placement: s.progress.placement,
  }));
  const settings = useStore((s) => s.settings);
  const saveError = useStore((s) => s.saveError);
  const file = useRef<HTMLInputElement>(null);
  const [aiOpen, setAiOpen] = useState(false);
  const [placeOpen, setPlaceOpen] = useState(false);
  const ai = useAiConfig();
  const { reports: dictReports } = useDictStore();
  const daysLeft = daysUntilExam(settings.examDate);
  const readiness = useMemo(() => examReadiness(progress.examLog, settings.targetScore), [progress.examLog, settings.targetScore]);

  const stats = useMemo(() => {
    const cards = Object.values(progress.cards);
    const days = Object.values(progress.days);
    const r = days.reduce((n, d) => n + d.r, 0);
    const c = days.reduce((n, d) => n + d.c, 0);
    const now = Date.now();
    const forecast = Array.from({ length: 7 }, (_, i) => {
      const end = new Date();
      end.setHours(23, 59, 59, 999);
      end.setDate(end.getDate() + i);
      const start = new Date(end);
      start.setHours(0, 0, 0, 0);
      return cards.filter((x) => (i === 0 ? x.due <= end.getTime() : x.due >= start.getTime() && x.due <= end.getTime())).length;
    });
    void now;
    return {
      learned: cards.length,
      mastered: cards.filter(isMastered).length,
      reviews: r,
      accuracy: r ? Math.round((c / r) * 100) : 0,
      minutes: unifiedMinutes(progress),
      streak: unifiedStreakOf(progress),
      activityDays: dailyActivityMap(progress),
      forecast,
    };
  }, [progress]);

  const set = (patch: Partial<Settings>) => store.settings(patch);
  const sync = useSyncState();
  const [backupDismissed, setBackupDismissed] = useState(isBackupSnoozedToday);
  const backupDue = useStoreShallow((s) => needsBackupReminder(s.progress, s.settings.lastBackupAt));
  const download = () => void downloadBackupFile();
  const importGuard = useRef(journeyGuard());
  const restore = async (f: File) => {
    // thousands of cards with own examples and pictures make a backup of tens of MB
    if (f.size > 100 * 1024 * 1024) return toast("文件太大，不像是学习备份。", "warn");
    const guard = importGuard.current;
    try {
      const text = await f.text();
      const r = await replaceWhileCurrent(guard, () => importBackupAsync(text));
      toast(r.ok ? `已恢复 ${r.cards} 个词的记忆` : r.error, r.ok ? "ok" : "warn");
    } catch (error) {
      toast(error instanceof Error ? error.message : "导入失败，请检查备份。", "warn");
    }
  };
  const maxF = Math.max(1, ...stats.forecast);

  return (
    <div className="page me">
      <header className="page-head">
        <p className="eyebrow">我的</p>
        <h1 className="display">你的星空</h1>
      </header>

      <section className="stat-strip">
        <div>
          <dt>连续学习</dt>
          <dd>
            {stats.streak}
            <small>天</small>
          </dd>
        </div>
        <div>
          <dt>已点亮</dt>
          <dd>{stats.learned.toLocaleString()}</dd>
        </div>
        <div>
          <dt>长期记住</dt>
          <dd>{stats.mastered.toLocaleString()}</dd>
        </div>
        <div>
          <dt>首次正确率</dt>
          <dd>
            {stats.accuracy}
            <small>%</small>
          </dd>
        </div>
        <div>
          <dt>学习时长</dt>
          <dd>
            {stats.minutes}
            <small>分钟</small>
          </dd>
        </div>
      </section>

      <div className="me-grid">
        <section className="panel">
          <h2 className="eyebrow">过去 20 周</h2>
          <Heatmap days={stats.activityDays} />
          <p className="muted">一格是一天，颜色越深，那天答得越多。「长期记住」指记忆稳定度超过 21 天。</p>
        </section>

        <section className="panel">
          <h2 className="eyebrow">未来 7 天的复习量</h2>
          <ol className="forecast">
            {stats.forecast.map((n, i) => (
              <li key={i}>
                <span style={{ height: `${(n / maxF) * 100}%` }} />
                <b>{n}</b>
                <small>{i === 0 ? "今天" : i === 1 ? "明天" : `+${i}`}</small>
              </li>
            ))}
          </ol>
        </section>

        <section className="panel me-wide prep-me-panel">
          <div className="panel-head">
            <h2 className="eyebrow">DELF B2 备考档案</h2>
            <div className="data-actions">
              <button className="btn btn-ghost btn-sm" onClick={() => go({ page: "mock" })}>
                全真模考
              </button>
              <button className="btn btn-ghost btn-sm" onClick={() => setPlaceOpen(true)}>
                <Compass size={16} /> {progress.placement ? "重新摸底定级" : `摸底定级小测（${PLACEMENT_ESTIMATE}）`}
              </button>
            </div>
          </div>
          <div className="prep-me-summary">
            <span>
              考期倒计时：
              <b>
                {daysLeft === null
                  ? "未设定"
                  : daysLeft > 0
                    ? `还有 ${daysLeft} 天（${settings.examDate}）`
                    : daysLeft === 0
                      ? "就是今天"
                      : `已过设定日期（${settings.examDate}）`}
              </b>
            </span>
            <span>
              目标总分：<b>{settings.targetScore} / 100</b>（每项均需约 {Math.round((settings.targetScore / 4) * 10) / 10}/25）
            </span>
            <span>
              实测进度：
              <b>
                {readiness.exact100 !== null
                  ? `${readiness.exact100}/100（四科实测）`
                  : readiness.completed > 0
                    ? `已测 ${readiness.completed}/4 科 · ${readiness.scoredSum}/${readiness.scoredMax}`
                    : "尚未完成整科模考"}
              </b>
            </span>
            <span>
              摸底定级：
              {progress.placement ? (
                <b>
                  {atlas.cefr[progress.placement.level] ?? "B1"}（{progress.placement.score}%）
                  {progress.placement.weak.length ? ` · 薄弱：${progress.placement.weak.map((k) => SECTION_META[k].label).join("、")}` : ""}
                </b>
              ) : (
                <span className="muted">尚未测评，可选做约 10–15 分钟定级</span>
              )}
            </span>
          </div>
        </section>

        <section className="panel me-wide">
          <h2 className="eyebrow">写作进步</h2>
          <EssayTrend essays={progress.essays ?? []} />
        </section>

        <section className="panel settings">
          <h2 className="eyebrow">学习设置</h2>
          <Field
            label="考试日期"
            hint={
              daysLeft === null
                ? "设置目标考期后，首页会自动显示倒计时与四科备考配比；距考不足 6 个月时建议背词时间 ≤25%。"
                : daysLeft < 183
                  ? `距考试还有 ${Math.max(0, daysLeft)} 天（不足 6 个月，首页已开启 ≤25% 背词上限提醒）。`
                  : `距考试还有 ${daysLeft} 天。`
            }
          >
            <div className="exam-date-field">
              <input
                type="date"
                value={settings.examDate ?? ""}
                onChange={(e) => set({ examDate: e.target.value || null })}
                aria-label="考试日期"
              />
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ examDate: addMonthsDate(3) })}>
                3 个月后
              </button>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => set({ examDate: addMonthsDate(6) })}>
                6 个月后
              </button>
              {settings.examDate && (
                <button type="button" className="link small" onClick={() => set({ examDate: null })}>
                  清除
                </button>
              )}
            </div>
          </Field>
          <Field label="目标总分（/100）" hint="DELF B2 及格线为 50/100（且四项均须 ≥5/25）；默认冲刺目标 75 分。">
            <CountPicker label="目标总分" min={50} value={settings.targetScore} onChange={(n) => set({ targetScore: Math.max(50, Math.min(100, n)) })} presets={[60, 75, 85, 90]} max={100} unit=" 分" />
          </Field>
          <Field label="每日备考时长" hint="用于计算首页四科时间配比；选「自动」时，6 个月内默认 60 分钟/天，其余 45 分钟/天。">
            <div className="count-picker">
              <div className="segmented" role="group" aria-label="每日备考时长">
                <button type="button" className={settings.dailyMinutes === null ? "is-on" : ""} aria-pressed={settings.dailyMinutes === null} onClick={() => set({ dailyMinutes: null })}>
                  自动
                </button>
                {[30, 45, 60, 90, 120].map((m) => (
                  <button key={m} type="button" className={settings.dailyMinutes === m ? "is-on" : ""} aria-pressed={settings.dailyMinutes === m} onClick={() => set({ dailyMinutes: m })}>
                    {m} 分
                  </button>
                ))}
              </div>
              {settings.dailyMinutes !== null && (
                <label className="me-custom-min">
                  <span className="muted small">自定义（20–180 分）：</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={20}
                    max={180}
                    step={5}
                    value={settings.dailyMinutes}
                    onChange={(e) => {
                      const n = Math.round(Number(e.target.value));
                      if (Number.isFinite(n) && n >= 20 && n <= 180) set({ dailyMinutes: n });
                    }}
                    aria-label="自定义每日备考分钟数"
                  />
                </label>
              )}
            </div>
          </Field>
          <Field label="每日新词" hint={`0–${MAX_DAILY_NEW}。修改每日默认值，不替换已开始或已调整的今日计划。`}>
            <CountPicker label="每日新词" value={settings.dailyNew} min={0} onChange={(n) => void saveDefaults({ dailyNew: n })} presets={[0, 5, 10, 20, 30, 50, 100]} max={MAX_DAILY_NEW} />
          </Field>
          <Field
            label="每日复习上限"
            hint={`${settings.dailyReviewCap === undefined ? "未设置，默认不限。" : ""}可选不限或 0–300。只改每日默认值，已开始或调整的今日计划不变。未排入的词保留原到期时间。`}
          >
            <CountPicker label="每日复习上限" value={settings.dailyReviewCap ?? null} min={0} max={300}
              presets={[0, 30, 50, 80, 120, 150]} onUnlimited={() => void saveDefaults({ dailyReviewCap: null })}
              onChange={n => void saveDefaults({ dailyReviewCap: n })} />
          </Field>
          <Field label="每日新词起点" hint="优先安排这个难度及以上的新词。已开始的旅程不变。">
            <div className="segmented" role="group" aria-label="起始难度等级">
              {atlas.cefr.map((l, i) =>
                // levels with no words (C1, C2) are not offered; the index stays the same so saved settings still match
                atlas.words.some((w) => w.cefr === i) ? (
                  <button key={l} type="button" className={settings.startLevel === i ? "is-on" : ""} aria-pressed={settings.startLevel === i} onClick={() => void saveDefaults({ startLevel: i })}>
                    {l}
                  </button>
                ) : null,
              )}
            </div>
          </Field>
          <Field label="目标记忆率" hint="越高复习越频繁。90% 是大多数人的甜点。">
            <div className="segmented" role="group" aria-label="目标记忆率">
              {[0.85, 0.9, 0.95].map((n) => (
                <button key={n} type="button" className={settings.retention === n ? "is-on" : ""} aria-pressed={settings.retention === n} onClick={() => set({ retention: n })}>
                  {Math.round(n * 100)}%
                </button>
              ))}
            </div>
          </Field>
          <Field label="外观">
            <div className="segmented" role="group" aria-label="外观主题">
              {(
                [
                  ["system", "跟随系统"],
                  ["light", "浅色"],
                  ["dark", "深色"],
                ] as const
              ).map(([k, l]) => (
                <button key={k} type="button" className={settings.theme === k ? "is-on" : ""} aria-pressed={settings.theme === k} onClick={() => set({ theme: k })}>
                  {l}
                </button>
              ))}
            </div>
          </Field>
          <Toggle label="自动播放发音" on={settings.autoplay} set={(v) => set({ autoplay: v })} />
          <Toggle label="界面音效" on={settings.sfx} set={(v) => set({ sfx: v })} />
          <Toggle label="首次进入开屏动画" on={settings.splash} set={(v) => set({ splash: v })} />
          <Toggle label="复习时加入拼写题" on={settings.spell} set={(v) => set({ spell: v })} />
        </section>

        <section className="panel">
          <h2 className="eyebrow">AI 接口</h2>
          <p className="muted">
            拍照识别：{ready.vision(ai) ? "已设置" : "未设置"} · AI 文本：{ready.text(ai) ? "已设置" : "未设置"} · 生成图片：{ready.image(ai) ? "已设置" : "未设置"} · Azure 朗读：{ready.tts(ai) ? "已开启" : "未开启"}
          </p>
          <div className="data-actions">
            <button className="btn btn-ghost" onClick={() => setAiOpen(true)}>
              <Sparkles size={18} /> 设置 AI 接口
            </button>
          </div>
        </section>

        <CloudSync />

        <OfflinePacks />

        <section className="panel">
          <h2 className="eyebrow">数据</h2>
          <p className="muted">进度默认只保存在这台设备的浏览器里；如需多设备同步，可在上方开启可选的「云同步」，或手动导出 / 导入 JSON 备份（含作文、阅读、模考题库与草稿）。</p>
          <p className="muted small">
            上次备份：{settings.lastBackupAt ? new Date(settings.lastBackupAt).toLocaleDateString("zh-CN") : "尚未导出过备份"}
          </p>
          {backupDue.remind && !cloudSyncHealthy(sync) && !backupDismissed && (
            <div className="backup-remind" role="status">
              <span>已超过 {backupDue.daysSince} 天未导出备份，建议立即备份以免浏览器清理缓存丢失进度。</span>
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
          )}
          {saveError && <p className="warn-text">浏览器拒绝保存（可能是隐私模式或空间已满）。请尽快导出备份。</p>}
          <div className="data-actions">
            <button className="btn btn-ghost" onClick={download}>
              <Download size={18} /> 导出备份
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => {
                void downloadRawBackupFile(
                  exportDictReportsJson(),
                  `lexdb-reports-${dayKey()}.json`,
                  dictReports.length ? `已导出 ${dictReports.length} 条词典报错记录` : "已导出词典报错记录（当前为空）",
                );
              }}
            >
              <Download size={18} /> 导出词典报错记录 (JSON){dictReports.length ? ` (${dictReports.length})` : ""}
            </button>
            <button className="btn btn-ghost" onClick={() => { importGuard.current = journeyGuard(); file.current?.click(); }}>
              <Upload size={18} /> 导入备份
            </button>
            <input ref={file} type="file" accept="application/json,.json" hidden onChange={(e) => e.target.files?.[0] && restore(e.target.files[0]).finally(() => (e.target.value = ""))} />
            <button
              className="btn btn-ghost btn-danger"
              onClick={async () => {
                const guard = journeyGuard();
                if (
                  await confirmAction({
                    title: "清空全部学习记录？",
                    message: "确定清空这个词库的全部学习记录？此操作无法撤销，建议先导出备份。",
                    confirmLabel: "确认清空",
                    danger: true,
                  })
                ) {
                  try {
                    await replaceWhileCurrent(guard, resetProgress);
                    if (store.get().saveError) toast("清空后的记录尚未完整保存，请检查浏览器存储。", "warn");
                    else toast("学习记录已清空");
                  } catch (error) {
                    toast(error instanceof Error ? error.message : "清空失败，请重新核对。", "warn");
                  }
                }
              }}
            >
              <RotateCcw size={18} /> 清空记录
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                set({ onboarded: false });
                go({ page: "today" });
              }}
            >
              <Compass size={18} /> 重新打开新手引导
            </button>
          </div>
        </section>
      </div>
      <Sheet open={aiOpen} onClose={() => setAiOpen(false)} label="AI 接口">
        <h2 className="sheet-title">AI 接口</h2>
        {aiOpen && <AiSettings />}
      </Sheet>
      <Sheet open={placeOpen} onClose={() => setPlaceOpen(false)} label="摸底定级小测" wide>
        <h2 className="sheet-title">摸底定级小测</h2>
        {placeOpen && (
          <PlacementTest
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
        )}
      </Sheet>
    </div>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="field">
      <div>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </div>
      {children}
    </div>
  );
}

function Toggle({ label, on, set }: { label: string; on: boolean; set: (v: boolean) => void }) {
  return (
    <label className="field toggle">
      <b>{label}</b>
      <input type="checkbox" role="switch" checked={on} onChange={(e) => set(e.target.checked)} />
      <span className="switch" aria-hidden="true" />
    </label>
  );
}

function Heatmap({ days }: { days: Record<string, { r: number }> }) {
  const weeks = 20;
  const end = new Date();
  const start = new Date();
  start.setDate(end.getDate() - (weeks * 7 - 1) - end.getDay());
  const cells: { k: string; v: number; future: boolean }[] = [];
  const d = new Date(start);
  for (let i = 0; i < (weeks + 1) * 7; i++) {
    const k = dayKey(d);
    cells.push({ k, v: days[k]?.r ?? 0, future: d > end });
    d.setDate(d.getDate() + 1);
  }
  const lvl = (v: number) => (v === 0 ? 0 : v < 10 ? 1 : v < 25 ? 2 : v < 50 ? 3 : 4);
  return (
    <div className="heatmap" role="img" aria-label="学习热力图">
      {cells.map((c) => (
        <span key={c.k} className={`h${c.future ? "x" : lvl(c.v)}`} title={`${c.k} · ${c.v} 题`} />
      ))}
    </div>
  );
}
