/** Edit one item of a built-in point's 课堂补充 (a note, an example, a wrong/right pair or a drill). Loaded on demand. */
import { useMemo, useState } from "react";
import { compileDrill, decompileDrillToDraft, type DrillDraft } from "../../lib/drill-compiler";
import { MAX_OVERLAY_NOTE_LEN, overlayKindOf, type GrammarPointOverlay } from "../../lib/study-items-schema";
import { updateOverlayItem } from "../../store/grammar-custom";
import { useStore } from "../../store/store";
import { toast } from "../Toast";
import { DrillEditor } from "./DrillEditor";

type Item = { id: string; text?: string; fr?: string; zh?: string; note?: string; wrong?: string; right?: string; why?: string; drill?: import("../../lib/grammar").Drill };

export function OverlayItemEditor({ pointId, subId, onDone }: { pointId: string; subId: string; onDone: () => void }) {
  const kind = overlayKindOf(subId);
  const overlay = useStore((s) => s.progress.grammarOverlays?.[pointId]) as GrammarPointOverlay | undefined;
  const item = useMemo(() => (kind ? ((overlay?.[kind] ?? []) as unknown as Item[]).find((x) => x.id === subId) : undefined), [overlay, kind, subId]);
  const [text, setText] = useState(item?.text ?? "");
  const [fr, setFr] = useState(item?.fr ?? "");
  const [zh, setZh] = useState(item?.zh ?? "");
  const [note, setNote] = useState(item?.note ?? "");
  const [wrong, setWrong] = useState(item?.wrong ?? "");
  const [right, setRight] = useState(item?.right ?? "");
  const [why, setWhy] = useState(item?.why ?? "");
  const [draft, setDraft] = useState<DrillDraft | null>(item?.drill ? decompileDrillToDraft(item.drill) : null);
  if (!kind || !item) return <p className="wf-empty">这条补充已经删除了。</p>;

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    let r;
    if (kind === "notes") r = updateOverlayItem(pointId, subId, { text });
    else if (kind === "examples") r = updateOverlayItem(pointId, subId, { fr, zh, note });
    else if (kind === "pitfalls") r = updateOverlayItem(pointId, subId, { wrong, right, why });
    else {
      const c = draft ? compileDrill(draft) : null;
      if (!c?.ok) return void toast(c ? c.error : "题目不完整", "warn");
      r = updateOverlayItem(pointId, subId, { drill: c.value });
    }
    if (!r.ok) return void toast(r.error, "warn");
    toast("已保存", "ok");
    onDone();
  };

  return (
    <form className="word-form gram-form" onSubmit={save}>
      {kind === "notes" && (
        <label className="wf-field">
          <span>课堂笔记</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={5} maxLength={MAX_OVERLAY_NOTE_LEN} aria-label="笔记内容" autoFocus />
        </label>
      )}
      {kind === "examples" && (
        <>
          <label className="wf-field">
            <span>法语例句</span>
            <input lang="fr" value={fr} onChange={(e) => setFr(e.target.value)} maxLength={400} aria-label="例句" spellCheck={false} autoFocus />
          </label>
          <label className="wf-field">
            <span>中文</span>
            <input value={zh} onChange={(e) => setZh(e.target.value)} maxLength={400} aria-label="例句中文" />
          </label>
          <label className="wf-field">
            <span>备注</span>
            <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} aria-label="例句备注" />
          </label>
        </>
      )}
      {kind === "pitfalls" && (
        <>
          <label className="wf-field">
            <span>✗ 错的说法</span>
            <input lang="fr" value={wrong} onChange={(e) => setWrong(e.target.value)} maxLength={300} aria-label="错句" spellCheck={false} autoFocus />
          </label>
          <label className="wf-field">
            <span>✓ 对的说法</span>
            <input lang="fr" value={right} onChange={(e) => setRight(e.target.value)} maxLength={300} aria-label="正句" spellCheck={false} />
          </label>
          <label className="wf-field">
            <span>为什么</span>
            <input value={why} onChange={(e) => setWhy(e.target.value)} maxLength={400} aria-label="说明" />
          </label>
        </>
      )}
      {kind === "drills" && draft && <DrillEditor index={0} draft={draft} onChange={setDraft} />}
      <footer className="wf-actions">
        <span className="wf-spacer" />
        <button type="button" className="btn btn-ghost" onClick={onDone}>
          取消
        </button>
        <button type="submit" className="btn btn-primary">
          保存
        </button>
      </footer>
    </form>
  );
}
