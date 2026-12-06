import type { BackupHost } from "./backup";
import { readAllImagesIdb, waitImagesLoaded } from "./images";
import { collectEssayDrafts, collectEssayDraftsAt, readExamBankBackup, type ExamBankBackup } from "./vault";

/** Capture a complete backup after the current dataset's pending storage operations settle. */
export async function exportSettledBackup(
  host: BackupHost,
  datasetId: string,
  gen: number,
  exportBackup: (extra: { examBank: ExamBankBackup | null; essayDrafts: Record<string, string>; essayDraftsAt: Record<string, number>; images: Record<string, string> }) => string,
  opts?: { allowUnsaved?: boolean },
): Promise<string> {
  const notReady = () => new Error("卡片自加内容还没有从本地数据库读出（或读取失败），暂时无法导出完整备份，请稍后重试");
  const switched = () => new Error("导出期间切换或替换了词库数据，请重新导出");
  const cardsReady = host.waitCardsReady(datasetId, gen);
  await Promise.all([host.hydrateVault(datasetId), waitImagesLoaded(), cardsReady]);
  if (host.datasetGen() !== gen || host.getState().progress.datasetId !== datasetId) throw switched();
  if (!(await cardsReady) || host.getState().cardHeavyStatus !== "ready") throw notReady();
  const settled = await host.settleCards(datasetId);
  const pending = host.waitHeavyWrite(datasetId);
  if (pending) await pending;
  const [examBank, images] = await Promise.all([readExamBankBackup(), readAllImagesIdb()]);
  const s = host.getState();
  if (host.datasetGen() !== gen || s.progress.datasetId !== datasetId) throw switched();
  if (s.cardHeavyStatus !== "ready") throw notReady();
  if (settled.pendingFetch > 0) {
    throw new Error("另一个标签页刚修改的卡片内容还没能读入本页，暂时无法导出完整备份，请稍后重试（或刷新页面）");
  }
  if (settled.unsaved && !opts?.allowUnsaved) {
    throw new Error("卡片自加内容没能保存到本机（存储空间不足或被浏览器拒绝），为避免同步未保存的数据已暂停。请先在「我的」导出 JSON 备份");
  }
  return exportBackup({ examBank, essayDrafts: collectEssayDrafts(), essayDraftsAt: collectEssayDraftsAt(), images });
}
