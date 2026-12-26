import { lazy, Suspense, useEffect, useState } from "react";
import type { Atlas } from "../atlas/types";
import { effectivePlan } from "../store/daily";
import { buildSession, todayPlan } from "../store/session";
import { commitJourney, dayKey, journeyGuard, refreshJourney, store, type DailyPlan, type Progress, type Settings } from "../store/store";
import type { JourneyAction, JourneyGuard, JourneyResult } from "../store/journey";
import { Sheet } from "./Sheet";
import { toast } from "./Toast";

const Editor = lazy(() => import("./PlanEditor"));

export function useLearningDay() {
  const [day, setDay] = useState(() => dayKey());
  useEffect(() => {
    let timer: number;
    const check = () => {
      window.clearTimeout(timer);
      const now = new Date();
      setDay(dayKey(now));
      timer = window.setTimeout(check, new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime());
    };
    const wake = () => {
      check();
      if (document.visibilityState !== "hidden") {
        try {
          refreshJourney();
        } catch (error) {
          console.error(error);
          toast("读取最新计划失败，请检查浏览器存储", "warn");
        }
      }
    };
    check();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("focus", wake);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("focus", wake);
    };
  }, []);
  return day;
}

/** A card can become due while the home screen or a draft stays open. */
export function useDueClock(cards: Progress["cards"], day: string) {
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const wake = () => setClock(Date.now());
    const now = Date.now();
    let next = Infinity;
    for (const card of Object.values(cards)) if (card.due > now) next = Math.min(next, card.due);
    const timer = next - now < 2147483647 ? window.setTimeout(wake, next - now) : undefined;
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [cards, clock, day]);
  return clock;
}

const errors: Record<Exclude<JourneyResult, "ok">, string> = {
  empty: "没有可安排的词，可以调整今日计划或稍后再来。",
  conflict: "日期、计划或当前步骤已变化，请按最新进度重新操作。",
  unavailable: "当前环境不支持跨页锁，无法安全保存。请在支持 Web Locks 的安全页面打开。",
  failed: "未能保存，原计划和成绩已保留。请检查浏览器存储空间或权限。",
  partial: "本次变更已记入本地恢复记录，但副本写入失败。请检查存储空间并备份。",
};

export async function runJourney(guard: JourneyGuard, action: JourneyAction, reduce: () => void, success?: (complete: boolean) => void) {
  const result = await commitJourney(guard, action, reduce);
  if (result !== "ok") toast(errors[result], "warn");
  if (result === "ok" || result === "partial") {
    success?.(result === "ok");
    return true;
  }
  return false;
}

export async function saveDefaults(patch: Partial<Settings>, guard = journeyGuard()) {
  let saved = false;
  await runJourney(guard, "defaults", () => store.settings(patch), complete => { saved = complete; });
  return saved;
}

export function startDaily(atlas: Atlas, guard: JourneyGuard, resume: boolean, success?: () => void) {
  return runJourney(guard, resume ? "resume" : "start", () => {
    const { progress, settings } = store.get();
    const target = effectivePlan(progress, settings);
    const queue = todayPlan(atlas, progress, settings, target);
    if (queue.blocked || (!queue.fresh.length && !queue.due.length)) return;
    const session = buildSession(atlas, progress, settings, { plan: queue });
    store.progress(p => ({ ...p, session, today: target }));
  }, success);
}

export interface PlanRequest {
  plan: DailyPlan;
  guard: JourneyGuard;
  previous?: string;
  extra?: number;
}

export function usePlanEditor() {
  const [request, setRequest] = useState<PlanRequest>();
  const [busy, setBusy] = useState(false);
  const day = useLearningDay();
  function show(patch?: Partial<DailyPlan>, extra?: number) {
    const { progress, settings } = store.get();
    const guard = journeyGuard();
    const s = progress.session;
    const previous = s && (s.source !== "daily" || dayKey(new Date(s.started)) !== guard.day)
      ? s.source === "selection" ? "自选旅程" : dayKey(new Date(s.started)) !== guard.day ? "往日旅程" : "旧版旅程" : undefined;
    setRequest({ plan: { ...effectivePlan(progress, settings, guard.day), ...patch }, guard, previous, extra });
  }
  const close = () => setRequest(undefined);
  const editor = request && (
    <Sheet open label="调整今日计划" className="plan-editor" wide onClose={() => { if (!busy) close(); }}>
      <Suspense fallback={<p role="status">正在打开计划…</p>}>
        <Editor request={request} day={day} busy={busy} setBusy={setBusy} close={close} />
      </Suspense>
    </Sheet>
  );
  return { show, editing: !!request, editor, day };
}
