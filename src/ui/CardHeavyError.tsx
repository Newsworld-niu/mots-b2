/**
 * The screen shown while the cards' own content (释义、例句、搭配、注意点 the learner added) cannot be read back from
 * this device's database: nothing is saved, exported or synced meanwhile. Ways back: read again, import a JSON backup,
 * pull the cloud's copy (when cloud sync is set up), or accept the loss. Loaded only when needed.
 */
import { useRef, useState } from "react";
import { importBackupAsync, journeyGuard, replaceWhileCurrent, store } from "../store/store";
import { useSyncState } from "../sync/state";
import { ConfirmSheetHost, confirmAction } from "./ConfirmSheet";
import { Logo } from "./Logo";

const MAX_BACKUP_BYTES = 100 * 1024 * 1024;

export function CardHeavyError() {
  const problem = store.cardHeavyProblem();
  const syncCode = useSyncState().code;
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<null | "import" | "cloud">(null);
  const [msg, setMsg] = useState<string | null>(null);

  const importFile = async (f: File) => {
    if (f.size > MAX_BACKUP_BYTES) {
      setMsg("文件太大，不像是学习备份。");
      return;
    }
    setBusy("import");
    setMsg(null);
    try {
      // replaces the learning data of this word list: the screen goes once it is kept
      const guard = journeyGuard();
      const text = await f.text();
      const r = await replaceWhileCurrent(guard, () => importBackupAsync(text));
      if (!r.ok) setMsg(r.error);
    } catch (e) {
      setMsg((e as Error)?.message || "导入失败，请稍后再试");
    } finally {
      setBusy(null);
    }
  };

  const fromCloud = async () => {
    const guard = journeyGuard();
    const ok = await confirmAction({
      title: "从云端恢复？",
      message: "将用云端最新的同步数据替换本机这个词库的学习数据（本机尚未同步的改动会丢失）。",
      confirmLabel: "从云端恢复",
      danger: true,
    });
    if (!ok) return;
    setBusy("cloud");
    setMsg(null);
    try {
      await (await import("../sync/engine")).restoreFromCloudForRecovery(guard);
    } catch (e) {
      setMsg((e as Error)?.message || "从云端恢复失败，请稍后再试");
    } finally {
      setBusy(null);
    }
  };

  const ignore = () => {
    void confirmAction({
      title: "忽略缺失的卡片内容？",
      message: `缺失的部分将无法找回。继续后，本机现有的（残缺的）内容会成为最新数据：之后的保存和导出都以它为准${
        syncCode ? "，并会在下次云同步时覆盖云端可能仍然完整的数据" : ""
      }。若备份${syncCode ? "或云端" : ""}里还有完整内容，请先用上面的按钮恢复。`,
      confirmLabel: "忽略并继续",
      danger: true,
    }).then((yes) => yes && store.retryCardHeavy({ acceptMissing: true }));
  };

  return (
    <div className="boot" role="alert">
      <Logo />
      {problem === "missing" ? (
        <p>
          本机数据库里缺少卡片里你自己添加的部分内容（释义、例句、搭配、注意点等），可能被浏览器清理了站点数据。为避免用残缺的数据覆盖备份或云同步，暂时不会保存任何改动。
          如有 JSON 备份，可直接在这里导入恢复{syncCode ? "；也可以从云端拉取最新的同步数据恢复" : ""}。
        </p>
      ) : (
        <p>
          卡片里你自己添加的内容（释义、例句、搭配、注意点等）没能从本机数据库读出。为避免覆盖，暂时不会保存任何改动。可以重试读取，或直接在这里导入 JSON 备份
          {syncCode ? "、从云端拉取同步数据" : ""}恢复。
        </p>
      )}
      <button className="btn btn-primary" disabled={!!busy} onClick={() => store.retryCardHeavy()}>
        重试读取
      </button>
      <button className="btn btn-ghost" disabled={!!busy} onClick={() => fileRef.current?.click()}>
        {busy === "import" ? "正在导入…" : "导入 JSON 备份恢复"}
      </button>
      <input
        ref={fileRef}
        type="file"
        accept="application/json,.json"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void importFile(f);
        }}
      />
      {syncCode && (
        <button className="btn btn-ghost" disabled={!!busy} onClick={() => void fromCloud()}>
          {busy === "cloud" ? "正在从云端恢复…" : "从云端拉取恢复"}
        </button>
      )}
      <button className="btn btn-ghost" disabled={!!busy} onClick={() => location.reload()}>
        重新加载页面
      </button>
      {problem === "missing" && (
        <button className="btn btn-ghost" disabled={!!busy} onClick={ignore}>
          忽略缺失并继续
        </button>
      )}
      {msg && (
        <p className="muted" role="status">
          {msg}
        </p>
      )}
      <ConfirmSheetHost />
    </div>
  );
}
