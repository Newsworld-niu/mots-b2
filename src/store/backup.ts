import { counts, preserveLegacyScores, pruneDailyQueue, wordDay } from "./daily";
import { dropWordsFromSession } from "./custom-merge";
import { reloadBank } from "./exam-bank";
import { getImages, isImageDataUrl, replaceImages } from "./images";
import { isObj, sanitizeProgress, sanitizeSession, sanitizeSettings } from "./sanitize";
import { dayKey, WORD_ID, type Progress, type Settings, type State } from "./types";
import {
  collectEssayDrafts,
  collectEssayDraftsAt,
  restoreEssayDrafts,
  restoreExamBankBackup,
  type ExamBankBackup,
  type PutHeavyOptions,
} from "./vault";

export interface BackupHost {
  getState: () => State;
  setState: (next: State) => void;
  updateSettings: (patch: Partial<Settings>) => void;
  flush: (opts?: { skipHeavy?: boolean }) => void;
  emit: () => void;
  markDirty: (kind?: "progress" | "settings" | "all") => void;
  hydrateVault: (datasetId: string) => Promise<void>;
  waitHeavyWrite: (datasetId: string) => Promise<boolean> | undefined;
  queueHeavySave: (p: Progress, opts?: PutHeavyOptions) => Promise<boolean>;
  /** Wait until the word list's card content is read back from IndexedDB: false when it could not be (or, with `gen`, the word list was reopened or replaced). */
  waitCardsReady: (datasetId: string, gen?: number) => Promise<boolean>;
  /** Bumped when another word list is opened or progress replaced. */
  datasetGen: () => number;
  /**
   * Save what waits to be saved and wait for the card writes and reads under way: `pendingFetch` cards another tab
   * wrote that could not be read in; `unsaved` the card content could be kept nowhere (the last write failed).
   */
  settleCards: (datasetId: string) => Promise<{ pendingFetch: number; unsaved: boolean }>;
  /** Progress was replaced as a whole: its card content replaces what IndexedDB holds. */
  markCardsReplaced: () => void;
  /** Write the card content to IndexedDB now: true once kept. */
  commitCards: () => Promise<boolean>;
}

/** Above this many edited / own words a backup is written without indentation (same data, a third smaller). */
const COMPACT_BACKUP_CARDS = 200;

export function parseImportPayload(
  data: Record<string, unknown>,
  datasetId: string,
): { progress: Progress; settings: Settings; imgs: Record<string, string>; examBank: unknown } {
  const progress = sanitizeProgress({ ...((data.progress as Record<string, unknown>) ?? {}), session: null, today: undefined, journey: undefined, replacedAt: undefined }, datasetId);
  const settings = { ...sanitizeSettings(data.settings), onboarded: true };
  const imgs: Record<string, string> = {};
  if (isObj(data.images)) {
    for (const [k, v] of Object.entries(data.images)) {
      if (WORD_ID.test(k) && isImageDataUrl(v)) imgs[k] = v;
    }
  }
  restoreEssayDrafts(isObj(data.essayDrafts) ? data.essayDrafts : {}, undefined, isObj(data.essayDraftsAt) ? data.essayDraftsAt : undefined);
  return { progress, settings, imgs, examBank: isObj(data.examBank) ? data.examBank : { papers: [], attempts: {} } };
}

/** A normal sync imports facts, never another device's queue. Reuse the local
 * position when possible and prune work that was already done on the other device. */
function localJourney(incoming: Progress, local: Progress): Progress {
  const today = local.today;
  // Resolve remote membership and suspensions before spending either quota.
  const { session: s } = pruneDailyQueue({ ...incoming, today, session: sanitizeSession(local.session) });
  if (!s) return { ...incoming, today };
  const day = dayKey();
  const facts = wordDay(incoming, day);
  const previous = wordDay(local, day);
  // If a remote correction revoked an answer, its old feedback and summary
  // cannot be resumed. The plan remains available to rebuild the ungraded work.
  if (Object.keys(s.graded).some(id => previous.words[id] && !facts.words[id] && facts.changes?.[id]?.undone)) {
    return { ...incoming, today };
  }
  const excluded = new Set<string>();
  if (s.source === "daily" && today?.day === day && dayKey(new Date(s.started)) === day) {
    const { learned, reviewed } = counts(facts);
    const limit = (ids: string[], remaining: number) => {
      for (const id of ids) {
        if (id in s.graded) continue;
        if (facts.words[id] || remaining <= 0) excluded.add(id);
        else remaining--;
      }
    };
    limit(s.newIds, today.dailyNew - learned);
    limit(s.reviewIds, today.dailyReviewCap === null ? Infinity : today.dailyReviewCap - reviewed);
  }
  const deleted = (id: string) => !!local.custom?.[id] && !incoming.custom?.[id];
  const session = dropWordsFromSession(s, id => excluded.has(id) || deleted(id), deleted);
  return { ...incoming, today, session };
}

export function createBackupActions(host: BackupHost) {
  function markBackupExported(now = Date.now()) {
    host.updateSettings({ lastBackupAt: now });
    host.flush();
  }

  function exportBackup(extra?: {
    examBank?: ExamBankBackup | null;
    essayDrafts?: Record<string, string>;
    essayDraftsAt?: Record<string, number>;
    images?: Record<string, string>;
  }) {
    host.flush();
    const { progress, settings } = host.getState();
    const images = extra?.images ?? getImages();
    const essayDrafts = extra?.essayDrafts ?? collectEssayDrafts();
    const essayDraftsAt = extra?.essayDraftsAt ?? (extra?.essayDrafts ? undefined : collectEssayDraftsAt());
    const big = Object.keys(progress.edits ?? {}).length + Object.keys(progress.custom ?? {}).length > COMPACT_BACKUP_CARDS;
    return JSON.stringify(
      {
        app: "word-atlas",
        version: 2,
        exported: new Date().toISOString(),
        progress: { ...preserveLegacyScores(progress), session: null, today: undefined, journey: undefined, replacedAt: undefined },
        settings,
        ...(Object.keys(images).length ? { images } : {}),
        ...(Object.keys(essayDrafts).length ? { essayDrafts } : {}),
        ...(essayDraftsAt && Object.keys(essayDraftsAt).length ? { essayDraftsAt } : {}),
        ...(extra?.examBank ? { examBank: extra.examBank } : {}),
      },
      null,
      big ? undefined : 1,
    );
  }

  async function exportBackupAsync(opts?: { allowUnsaved?: boolean }): Promise<string> {
    const datasetId = host.getState().progress.datasetId;
    const gen = host.datasetGen();
    const { exportSettledBackup } = await import("./backup-export");
    return exportSettledBackup(host, datasetId, gen, exportBackup, opts);
  }

  function validateBackupJson(text: string): { ok: true; data: Record<string, unknown>; datasetId: string } | { ok: false; error: string } {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: "文件不是有效的 JSON。" };
    }
    if (!isObj(data) || data.app !== "word-atlas" || data.version !== 2 || !isObj(data.progress)) {
      return { ok: false, error: "这不是法语词光的学习备份。" };
    }
    const id = host.getState().progress.datasetId;
    if (data.progress.datasetId !== id) {
      return { ok: false, error: "备份来自另一个词库，请先切换到对应词库。" };
    }
    return { ok: true, data, datasetId: id };
  }

  function importBackup(text: string): { ok: true; cards: number } | { ok: false; error: string } {
    const parsed = validateBackupJson(text);
    if (!parsed.ok) return parsed;
    const { progress: parsedProgress, settings, imgs, examBank } = parseImportPayload(parsed.data, parsed.datasetId);
    const prevReplaced = host.getState().progress.replacedAt ?? 0;
    const progress: Progress = { ...parsedProgress, replacedAt: Math.max(Date.now(), prevReplaced + 1) };
    host.setState({ ...host.getState(), progress, settings });
    host.markCardsReplaced();
    void replaceImages(imgs);
    void restoreExamBankBackup(examBank).then((ok) => ok && void reloadBank());
    if (typeof indexedDB !== "undefined") void host.queueHeavySave(progress, { clear: true });
    host.emit();
    host.markDirty("all");
    host.flush({ skipHeavy: true });
    return { ok: true, cards: Object.keys(progress.cards).length };
  }

  async function importBackupAsync(text: string, opts?: { keepLocalPlan?: boolean }): Promise<{ ok: true; cards: number } | { ok: false; error: string }> {
    const parsed = validateBackupJson(text);
    if (!parsed.ok) return parsed;
    const { progress: parsedProgress, settings, imgs, examBank } = parseImportPayload(parsed.data, parsed.datasetId);
    const local = host.getState().progress;
    const next = opts?.keepLocalPlan ? localJourney(parsedProgress, local) : parsedProgress;
    const progress: Progress = { ...next, replacedAt: Math.max(Date.now(), (local.replacedAt ?? 0) + 1) };
    host.setState({ ...host.getState(), progress, settings });
    host.markCardsReplaced();
    const cardsKept = host.commitCards();
    const ops: Promise<unknown>[] = [
      replaceImages(imgs),
      restoreExamBankBackup(examBank).then((ok) => (ok ? reloadBank() : undefined)),
      cardsKept,
    ];
    if (typeof indexedDB !== "undefined") ops.push(host.queueHeavySave(progress, { clear: true }));
    await Promise.all(ops);
    host.emit();
    host.markDirty("all");
    host.flush({ skipHeavy: true });
    // not kept (IndexedDB refused it and the whole progress does not fit localStorage, or the vault failed): say so,
    // so neither the page nor a sync takes the import for done
    if (host.getState().saveError) {
      const cards = await cardsKept;
      return {
        ok: false,
        error: `导入的数据没能完整保存到本机（${cards ? "部分学习数据" : "卡片内容或学习进度（本地数据库或 localStorage）"}写入失败，可能是存储空间不足或被浏览器拒绝）。数据暂时只在当前页面里，请先导出备份或清理空间后重试。`,
      };
    }
    return { ok: true, cards: Object.keys(progress.cards).length };
  }

  return {
    markBackupExported,
    exportBackup,
    exportBackupAsync,
    importBackup,
    importBackupAsync,
  };
}
