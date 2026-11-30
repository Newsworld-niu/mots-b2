/**
 * 导入讲义 (对标 ExtractWords): photos of handouts (one request per page, a pass cut short by a 429 or a failed page
 * continues with only the pages left), an AI topic, pasted text or files → grammar points and / or expression
 * cards, picked together so each page is read by the vision model once (ai/tasks/study-capture.ts).
 *
 * Grammar candidates that are one of the 66 built-in points are added to that point (课堂补充, same review card) by
 * default; the learner can make an independent point instead, or (in a grammar set) only put the built-in point in
 * the set. Every candidate can be edited in place before it is added. Loaded on demand only.
 */
import { ArrowLeft, Camera, Check, ChevronDown, ChevronRight, FileUp, ImagePlus, Pencil, RotateCcw, ScanText, Sparkles, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { aiJson, Attachment } from "../../ai/clients";
import { ready, useAiConfig } from "../../ai/config";
import { isRateLimited, type AttachmentFailure } from "../../ai/tasks/attachment-pool";
import {
  captureStudyItems,
  createStudyCaptureCache,
  expandAttachmentItems,
  EXPR_ADAPTER,
  extractExprDrafts,
  extractGrammarDrafts,
  generateGrammarDraft,
  GRAMMAR_ADAPTER,
  mergeGrammarDrafts,
  studyPageText,
  type ExprDraft,
  type GrammarDraft,
  type GrammarPointDraft,
  type StudyPage,
  type StudyProtocol,
} from "../../ai/tasks/study-capture";
import { useGrammarMeta } from "../../atlas/grammar";
import { EXPR_GROUPS, type ExprGroup } from "../../lib/expressions";
import { ACCEPT, isImageFile, photoAttachment, readImport, type ReadFile } from "../../lib/files";
import { GRAMMAR_LEVELS, isBuiltinGrammarId, type GrammarLevel } from "../../lib/study-items-schema";
import { createCustomExpr, findSimilarExpr, validateCustomExprDraft, type CustomExprInput } from "../../store/expr";
import { addPointToGrammarDeck, appendToGrammarOverlay, createCustomGrammarPoint, findSimilarGrammarPoints } from "../../store/grammar-custom";
import { useStore } from "../../store/store";
import { toast } from "../Toast";
import { additionSize, draftToOverlayAddition } from "./convert";
import { drillSummary, PipeListInput } from "./DrillEditor";

const MAX_PHOTOS = 8;
const MAX_TEXT = 30000;

type Source = "photo" | "topic" | "text" | "file";
type GrammarAction = "overlay" | "custom" | "link";

/** Test seams: how photos and files are read, and the AI request. */
export interface StudyCaptureDeps {
  readPhoto?: (file: File) => Promise<Attachment>;
  readFile?: (file: File) => Promise<ReadFile>;
  request?: typeof aiJson;
}

interface GrammarCand {
  key: string;
  point: GrammarPointDraft;
  drillErrors: number;
  /** The built-in point it is (from the AI or the duplicate check), or "". */
  builtin: string;
  action: GrammarAction;
  picked: boolean;
  open: boolean;
  source?: string;
}

interface ExprCand {
  key: string;
  fields: CustomExprInput;
  picked: boolean;
  open: boolean;
  /** The same French already exists (built-in or the learner's). */
  dup: string;
  source?: string;
}

interface Recovery {
  message: string;
  remaining: number;
  pages: boolean;
}

const errText = (e: unknown) => (e as Error)?.message || "出错了";

/** Highlight `[target]` spans in an expression example while preserving exact textContent. */
function renderBracketedEx(ex: string) {
  const parts = ex.split(/(\[[^[\]]+\])/g);
  if (parts.length === 1) return ex;
  return parts.map((part, i) =>
    part.startsWith("[") && part.endsWith("]") && part.length > 2 ? (
      <mark key={i} className="capture-cloze">
        <span className="capture-brk">[</span>
        {part.slice(1, -1)}
        <span className="capture-brk">]</span>
      </mark>
    ) : (
      part
    ),
  );
}

const exprInputOf = (d: ExprDraft): CustomExprInput => {
  const r = d.expr ?? { ...d.raw, group: d.raw?.group as CustomExprInput["group"] };
  const group = (EXPR_GROUPS.some(([k]) => k === r.group) ? r.group : "arg") as ExprGroup;
  return {
    group,
    fn: r.fn || "自建",
    fr: r.fr ?? "",
    zh: r.zh ?? "",
    ex: r.ex ?? "",
    exZh: r.exZh ?? "",
    ...(r.note ? { note: r.note } : {}),
    ...(r.alt?.length ? { alt: r.alt } : {}),
    ...(r.syn?.length ? { syn: r.syn } : {}),
    ...("reg" in r && r.reg ? { reg: r.reg } : {}),
    ...(r.frDef ? { frDef: r.frDef } : {}),
  };
};

export function StudyCaptureSheet({
  defaultTargets = ["grammar"],
  deckId,
  onDone,
  deps,
}: {
  defaultTargets?: readonly StudyProtocol[];
  deckId?: string;
  onDone: () => void;
  deps?: StudyCaptureDeps;
}) {
  const ai = useAiConfig();
  const { data } = useGrammarMeta();
  const customExpr = useStore((s) => s.progress.customExpr);
  const deck = useStore((s) => (deckId ? s.progress.grammarDecks?.find((d) => d.id === deckId) : undefined));
  const [source, setSource] = useState<Source>("photo");
  const [targets, setTargets] = useState<Set<StudyProtocol>>(() => new Set(defaultTargets.length ? defaultTargets : ["grammar"]));
  const [topic, setTopic] = useState("");
  const [text, setText] = useState("");
  const [hint, setHint] = useState("");
  const [photos, setPhotos] = useState<{ id: string; name: string; url: string; att: Attachment }[]>([]);
  const [files, setFiles] = useState<(ReadFile & { id: string })[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const [grammar, setGrammar] = useState<GrammarCand[] | null>(null);
  const [expr, setExpr] = useState<ExprCand[] | null>(null);
  const [pages, setPages] = useState<{ id: string; name: string; text: string }[]>([]);
  const nextId = useRef(0);
  const newId = () => `p${++nextId.current}`;
  /** Pages read and drafts drawn, by page: a second pass only asks for what is missing. */
  const cache = useRef(createStudyCaptureCache());
  /** Drafts drawn from a text or topic, by protocol and input. */
  const textCache = useRef(new Map<string, unknown[]>());
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const request = deps?.request;
  const readPhoto = deps?.readPhoto ?? photoAttachment;
  const readFile = deps?.readFile ?? readImport;
  const builtins = useMemo(() => (data?.points ?? []).filter((p) => isBuiltinGrammarId(p.id)), [data]);
  const titleOf = (id: string) => data?.points.find((p) => p.id === id)?.title ?? id;

  const textReady = ready.text(ai);
  const visionReady = ready.vision(ai);
  const needVision = source === "photo" || (source === "file" && files.some((f) => f.attachment));
  const hasInput =
    source === "photo" ? photos.length > 0 : source === "topic" ? !!topic.trim() : source === "text" ? !!text.trim() : files.length > 0;
  const canRun = hasInput && targets.size > 0 && textReady && (!needVision || visionReady);

  const addPhotos = async (fs: FileList | null) => {
    if (!fs?.length) return;
    setBusy("读取图片…");
    try {
      const next = [...photos];
      for (const f of [...fs]) {
        if (next.length >= MAX_PHOTOS) {
          toast(`一次最多 ${MAX_PHOTOS} 张`, "warn");
          break;
        }
        if (!isImageFile(f)) continue;
        const att = await readPhoto(f);
        next.push({ id: newId(), name: f.name, url: `data:${att.mime};base64,${att.data}`, att });
      }
      setPhotos(next);
      setRecovery(null);
    } catch (e) {
      toast(errText(e) || "图片读取失败", "warn");
    } finally {
      setBusy(null);
    }
  };

  const addFiles = async (fs: FileList | null) => {
    if (!fs?.length) return;
    setBusy("读取文件…");
    try {
      const next = [...files];
      const visualPages = (list: ReadFile[]) => list.reduce((n, x) => n + (x.attachment ? Math.max(1, x.pageCount ?? 1) : 0), 0);
      for (const f of [...fs]) {
        const read = await readFile(f);
        if (read.attachment && visualPages(next) >= MAX_PHOTOS) {
          toast(`一次最多识别 ${MAX_PHOTOS} 页图片或 PDF`, "warn");
          break;
        }
        next.push({ ...read, id: newId() });
      }
      setFiles(next);
      setRecovery(null);
    } catch (e) {
      toast(errText(e) || "文件读取失败", "warn");
    } finally {
      setBusy(null);
    }
  };

  const grammarCand = (d: GrammarDraft): GrammarCand => {
    const hit = isBuiltinGrammarId(d.builtinId) ? d.builtinId : findSimilarGrammarPoints({ title: d.point.title, fr: d.point.fr }, builtins, { min: 0.6 }).find((s) => s.builtin)?.id ?? "";
    return { key: `g:${GRAMMAR_ADAPTER.key(d)}`, point: d.point, drillErrors: d.drillErrors.length, builtin: hit, action: hit ? "overlay" : "custom", picked: true, open: false, source: d.source };
  };
  const exprCand = (d: ExprDraft, i: number): ExprCand => {
    const fields = exprInputOf(d);
    const dup = fields.fr ? findSimilarExpr(fields.fr, { customExpr }).find((x) => x.fr.toLowerCase() === fields.fr.toLowerCase().trim()) : undefined;
    return { key: `e:${EXPR_ADAPTER.key(d) || i}`, fields, picked: !validateCustomExprDraft(fields) && !dup, open: !!validateCustomExprDraft(fields), dup: dup ? `${dup.custom ? "自建" : "内置"}：${dup.fr}` : "", source: d.source };
  };
  /** New candidates after the ones already listed (whose edits and ticks are kept). */
  const mergeIn = <T extends { key: string }>(prev: T[] | null, next: T[]) => {
    const have = new Map((prev ?? []).map((c) => [c.key, c]));
    const out = [...(prev ?? [])];
    for (const c of next) if (!have.has(c.key)) out.push(c);
    return out;
  };
  const mergeGrammarIn = (prev: GrammarCand[] | null, next: GrammarCand[]) => {
    const idxByKey = new Map((prev ?? []).map((c, i) => [c.key, i]));
    const out = [...(prev ?? [])];
    for (const c of next) {
      const idx = idxByKey.get(c.key);
      if (idx === undefined) {
        idxByKey.set(c.key, out.length);
        out.push(c);
      } else {
        const cur = out[idx];
        const merged = mergeGrammarDrafts(
          { point: cur.point, drillErrors: [], builtinId: cur.builtin, source: cur.source },
          { point: c.point, drillErrors: [], builtinId: c.builtin, source: c.source },
        );
        out[idx] = { ...cur, point: merged.point, drillErrors: Math.max(cur.drillErrors, c.drillErrors) };
      }
    }
    return out;
  };

  const fromText = async <D,>(protocol: StudyProtocol, input: string, run: () => Promise<D[]>): Promise<D[]> => {
    const key = `${protocol}|${hint.trim()}|${input}`;
    const hit = textCache.current.get(key) as D[] | undefined;
    if (hit) return hit;
    const out = await run();
    textCache.current.set(key, out);
    return out;
  };

  const analyse = async () => {
    if (!canRun) return;
    const c = new AbortController();
    ctrl.current = c;
    const alive = () => !c.signal.aborted && ctrl.current === c;
    setRecovery(null);
    const protocols = [...targets];
    const opts = { request, signal: c.signal, hint: hint.trim() || undefined };
    const gDrafts: GrammarDraft[] = [];
    const eDrafts: ExprDraft[] = [];
    let failures: AttachmentFailure[] = [];
    let extractFailed: { id: string; protocol: StudyProtocol; error: Error }[] = [];
    let textError: Error | null = null;
    try {
      const expanded =
        source === "photo"
          ? { items: photos.map((p, i) => ({ id: p.id, name: p.name || `第 ${i + 1} 张`, attachment: p.att })), truncated: false }
          : source === "file"
            ? expandAttachmentItems(
                files.filter((f) => f.attachment).map((f) => ({ id: f.id, name: f.name, attachment: f.attachment!, pageCount: f.pageCount })),
                MAX_PHOTOS,
              )
            : { items: [], truncated: false };
      const items = expanded.items;
      if (expanded.truncated) toast(`超过 ${MAX_PHOTOS} 页，本次识别前 ${MAX_PHOTOS} 页`, "warn");
      const total = items.length;
      if (items.length) {
        setBusy(`识别讲义 0 / ${items.length} 页…`);
        const res = await captureStudyItems(items, {
          protocols,
          cache: cache.current,
          hint: opts.hint,
          request,
          signal: c.signal,
          onProgress: (p) => alive() && setBusy(p.stage === "read" ? `识别讲义 ${p.done} / ${p.total} 页…${p.currentName ? `（${p.currentName}）` : ""}` : `提取${protocols.map((x) => (x === "grammar" ? "语法点" : "表达句型")).join("和")} ${p.done} / ${p.total}…`),
        });
        if (!alive()) return;
        gDrafts.push(...res.grammar);
        eDrafts.push(...res.expr);
        failures = res.failures;
        extractFailed = res.extractFailures;
        setPages(items.filter((it) => res.pages.has(it.id)).map((it) => ({ id: it.id, name: it.name || it.id, text: studyPageText(res.pages.get(it.id) as StudyPage) })));
      } else {
        setPages([]);
      }
      const material =
        source === "text"
          ? text.slice(0, MAX_TEXT)
          : source === "file"
            ? files
                .map((f) => f.text ?? (f.rows ? f.rows.map((r) => [r.word, r.translation].filter(Boolean).join(" — ")).join("\n") : ""))
                .filter(Boolean)
                .join("\n\n")
                .slice(0, MAX_TEXT)
            : "";
      try {
        if (source === "topic") {
          setBusy(`AI 正在按「${topic.trim()}」生成…`);
          if (targets.has("grammar")) {
            const d = await fromText("grammar", topic.trim(), async () => {
              const one = await generateGrammarDraft(topic.trim(), opts);
              return one ? [one] : [];
            });
            gDrafts.push(...d);
          }
          if (targets.has("expr"))
            eDrafts.push(...(await fromText("expr", topic.trim(), () => extractExprDrafts(`Topic: ${topic.trim()}\nWrite the 8–12 expressions (connectors, argument frames, collocations) a B2 learner most needs to write and speak about this topic.`, opts))));
        } else if (material.trim()) {
          setBusy("AI 正在从文字里提取…");
          if (targets.has("grammar")) gDrafts.push(...(await fromText("grammar", material, () => extractGrammarDrafts(material, opts))));
          if (targets.has("expr")) eDrafts.push(...(await fromText("expr", material, () => extractExprDrafts(material, opts))));
        }
      } catch (e) {
        if (c.signal.aborted) return;
        textError = e instanceof Error ? e : new Error(String(e));
      }
      if (!alive()) return;
      const gc = gDrafts.map(grammarCand);
      const ec = eDrafts.map(exprCand);
      const gotAny = gc.length + ec.length > 0;
      if (gotAny || grammar || expr) {
        setGrammar((prev) => (targets.has("grammar") || prev ? mergeGrammarIn(prev, gc) : prev));
        setExpr((prev) => (targets.has("expr") || prev ? mergeIn(prev, ec) : prev));
      }
      const leftPages = new Set([...failures.map((f) => f.id), ...extractFailed.map((f) => f.id)]);
      if (leftPages.size || textError) {
        const first = failures[0]?.error ?? extractFailed[0]?.error ?? textError!;
        const names = [...failures.map((f) => f.name), ...extractFailed.map((f) => items.find((it) => it.id === f.id)?.name ?? "")].filter(Boolean);
        const done = total - leftPages.size;
        setRecovery({
          pages: leftPages.size > 0,
          remaining: leftPages.size,
          message: leftPages.size
            ? `已识别 ${done} / ${total} 页；${[...new Set(names)].join("、")} 还没完成：${isRateLimited(first) ? "AI 服务暂时限流（429），稍等一会儿再继续" : errText(first)}`
            : `AI 提取没有完成：${errText(first)}`,
        });
      } else if (!gotAny && !grammar && !expr) toast("没有找到可以添加的语法点或表达", "warn");
    } catch (e) {
      if (!c.signal.aborted) setRecovery({ pages: false, remaining: 0, message: errText(e) });
    } finally {
      if (ctrl.current === c) {
        ctrl.current = null;
        setBusy(null);
      }
    }
  };

  const setG = (key: string, patch: Partial<GrammarCand>) => setGrammar((l) => l?.map((x) => (x.key === key ? { ...x, ...patch } : x)) ?? l);
  const setGP = (key: string, patch: Partial<GrammarPointDraft>) => setGrammar((l) => l?.map((x) => (x.key === key ? { ...x, point: { ...x.point, ...patch } } : x)) ?? l);
  const setE = (key: string, patch: Partial<ExprCand>) => setExpr((l) => l?.map((x) => (x.key === key ? { ...x, ...patch } : x)) ?? l);
  const setEF = (key: string, patch: Partial<CustomExprInput>) => setExpr((l) => l?.map((x) => (x.key === key ? { ...x, fields: { ...x.fields, ...patch } } : x)) ?? l);

  const pickedG = (grammar ?? []).filter((g) => g.picked && g.point.title.trim());
  const pickedE = (expr ?? []).filter((e) => e.picked && !validateCustomExprDraft(e.fields));

  const submit = () => {
    let created = 0;
    let appended = 0;
    let linked = 0;
    let exprs = 0;
    const doneG = new Set<string>();
    const doneE = new Set<string>();
    const problems: string[] = [];
    for (const g of pickedG) {
      const builtin = g.builtin && isBuiltinGrammarId(g.builtin) ? g.builtin : "";
      if (builtin && g.action === "overlay") {
        const add = draftToOverlayAddition(g.point);
        const size = additionSize(add);
        const r = size ? appendToGrammarOverlay(builtin, add) : ({ ok: true, value: { added: 0, skipped: 0, ids: [] } } as const);
        const deckRes = deckId ? addPointToGrammarDeck(deckId, builtin) : null;
        if (!r.ok) {
          problems.push(`${g.point.title}：${r.error}`);
        } else if (deckRes && !deckRes.ok) {
          if (r.value.added > 0) appended++;
          problems.push(`${g.point.title}：${deckRes.error}`);
        } else if (size > 0 && r.value.added === 0 && !deckId) {
          problems.push(`${g.point.title}：内容与已有补充重复或已达上限`);
        } else {
          if (r.value.added > 0) appended++;
          else if (deckRes?.ok) linked++;
          doneG.add(g.key);
        }
      } else if (builtin && g.action === "link" && deckId) {
        const r = addPointToGrammarDeck(deckId, builtin);
        if (r.ok) {
          linked++;
          doneG.add(g.key);
        } else problems.push(`${g.point.title}：${r.error}`);
      } else {
        const r = createCustomGrammarPoint(g.point, deckId ? { deckId } : undefined);
        if (r.ok) {
          created++;
          doneG.add(g.key);
        } else problems.push(`${g.point.title}：${r.error}`);
      }
    }
    for (const e of pickedE) {
      const r = createCustomExpr(e.fields);
      if (r.ok) {
        exprs++;
        doneE.add(e.key);
      } else problems.push(`${e.fields.fr}：${r.error}`);
    }
    const parts = [created && `新建 ${created} 个语法点`, appended && `追加到 ${appended} 个内置点`, linked && `${linked} 个内置点加入语法集`, exprs && `添加 ${exprs} 条表达`].filter(Boolean);
    if (problems.length) {
      if (doneG.size) setGrammar((l) => l?.filter((x) => !doneG.has(x.key)) ?? l);
      if (doneE.size) setExpr((l) => l?.filter((x) => !doneE.has(x.key)) ?? l);
      toast(`${parts.join("，") || "没有添加"}；${problems.length} 项没加上：${problems[0]}`, "warn");
      return;
    }
    toast(parts.length ? `已${parts.join("，")}${deck ? `（「${deck.name}」）` : ""}` : "没有选中要添加的内容", parts.length ? "ok" : "warn");
    if (parts.length) onDone();
  };

  const recoveryBanner = recovery && (
    <div className="extract-recovery" role="alert">
      <p>{recovery.message}</p>
      <div className="extract-recovery-actions">
        <button className="btn btn-primary btn-sm" onClick={() => void analyse()} disabled={!canRun}>
          <RotateCcw size={15} /> {recovery.pages ? "继续识别（只读剩余未完成页）" : "重试"}
        </button>
        <button className="btn btn-ghost btn-sm" onClick={() => setRecovery(null)} aria-label="关闭提示">
          <X size={14} />
        </button>
      </div>
    </div>
  );

  if (busy)
    return (
      <div className="extract extract-busy capture">
        <p className="extract-note" aria-live="polite">
          {busy}
        </p>
        {ctrl.current && (
          <button className="btn btn-ghost" onClick={() => ctrl.current?.abort()}>
            取消
          </button>
        )}
      </div>
    );

  const targetBoxes = (
    <fieldset className="capture-targets" aria-label="要提取的内容">
      <legend className="extract-note">要提取</legend>
      {(
        [
          ["grammar", "语法点"],
          ["expr", "表达句型"],
        ] as const
      ).map(([k, label]) => (
        <label key={k} className="extract-opt">
          <input
            type="checkbox"
            checked={targets.has(k)}
            onChange={(e) =>
              setTargets((t) => {
                const n = new Set(t);
                if (e.target.checked) n.add(k);
                else n.delete(k);
                return n;
              })
            }
          />{" "}
          {label}
        </label>
      ))}
    </fieldset>
  );

  if (!grammar && !expr) {
    return (
      <div className="extract capture">
        {recoveryBanner}
        <div className="segmented extract-tabs" role="tablist">
          {(
            [
              ["photo", "拍照识别", Camera],
              ["topic", "AI 主题生成", Sparkles],
              ["text", "粘贴文字", ScanText],
              ["file", "导入文件", FileUp],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              role="tab"
              aria-selected={source === k}
              className={source === k ? "is-on" : ""}
              onClick={() => {
                setSource(k);
                setRecovery(null);
              }}
            >
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>
        {source === "photo" && (
          <>
            <p className="extract-note">拍讲义、板书或课本的语法页（规则、公式、表格、✗/✓ 对比都能读）。同一课的几页一起选，最多 {MAX_PHOTOS} 张，每页单独识别。</p>
            <div className="extract-photos">
              {photos.map((p) => (
                <figure key={p.id}>
                  <img src={p.url} alt={p.name} />
                  <button className="icon-btn" onClick={() => setPhotos((l) => l.filter((x) => x.id !== p.id))} aria-label="去掉这张">
                    <X size={14} />
                  </button>
                </figure>
              ))}
              <label className="extract-photo-add">
                <Camera size={20} /> 拍照
                <input type="file" accept="image/*" capture="environment" hidden onChange={(e) => (void addPhotos(e.target.files), (e.target.value = ""))} />
              </label>
              <label className="extract-photo-add">
                <ImagePlus size={20} /> 选图片
                <input type="file" accept="image/*" multiple hidden onChange={(e) => (void addPhotos(e.target.files), (e.target.value = ""))} />
              </label>
            </div>
          </>
        )}
        {source === "topic" && (
          <>
            <p className="extract-note">写一个语法点或话题，AI 写出讲义和练习题（语法点），或这个话题常用的表达（表达句型）。</p>
            <input value={topic} onChange={(e) => setTopic(e.target.value)} placeholder="例如：虚拟式过去时；或：环境保护的论证表达" maxLength={200} aria-label="主题" autoFocus />
          </>
        )}
        {source === "text" && (
          <>
            <p className="extract-note">粘贴课堂笔记、讲义文字或老师发的资料（中法文都可以）。</p>
            <textarea value={text} onChange={(e) => setText(e.target.value)} rows={9} maxLength={MAX_TEXT} placeholder="Le subjonctif s'emploie après les verbes de volonté…" aria-label="讲义文字" spellCheck={false} />
          </>
        )}
        {source === "file" && (
          <>
            <p className="extract-note">txt、md、csv、tsv、docx 直接读文字；PDF 和图片逐页交给识图服务读。</p>
            <ul className="extract-files">
              {files.map((f) => (
                <li key={f.id}>
                  <span>{f.name}</span>
                  <small>{f.attachment ? "交给识图服务读" : f.rows ? `表格 · ${f.rows.length} 行` : `文字 · ${(f.text ?? "").length.toLocaleString()} 字符`}</small>
                  <button className="icon-btn" onClick={() => setFiles((l) => l.filter((x) => x.id !== f.id))} aria-label={`去掉 ${f.name}`}>
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
            <label className="btn btn-ghost btn-sm extract-file-btn">
              <FileUp size={16} /> 选择文件
              <input type="file" accept={ACCEPT} multiple hidden onChange={(e) => (void addFiles(e.target.files), (e.target.value = ""))} />
            </label>
          </>
        )}
        {targetBoxes}
        <div className="extract-requirements">
          <label htmlFor="capture-hint">
            提取要求 <span className="wf-hint">（可选）</span>
          </label>
          <textarea id="capture-hint" value={hint} onChange={(e) => setHint(e.target.value)} rows={2} maxLength={1000} placeholder="例如：只要第二页的虚拟式；每个语法点出 5 道题；忽略练习答案。" />
        </div>
        {!textReady && <p className="wf-hint wf-warn">先在「我的 → AI 接口」设置 AI 文本服务，才能提取语法点和表达。</p>}
        {textReady && needVision && !visionReady && <p className="wf-hint wf-warn">读照片和 PDF 需要先在「我的 → AI 接口」设置识图服务。</p>}
        <footer className="wf-actions">
          {deck && <span className="extract-count">导入到「{deck.name}」</span>}
          <span className="wf-spacer" />
          <button className="btn btn-primary" onClick={() => void analyse()} disabled={!canRun}>
            <Sparkles size={17} /> {source === "photo" ? `识别 ${photos.length || ""} 张讲义` : source === "topic" ? "AI 生成" : "提取"}
          </button>
        </footer>
      </div>
    );
  }

  return (
    <div className="extract capture capture-review">
      {recoveryBanner}
      <div className="capture-topbar">
        <button
          className="link deck-back capture-back"
          onClick={() => {
            setGrammar(null);
            setExpr(null);
            setPages([]);
            setRecovery(null);
          }}
        >
          <ArrowLeft size={15} /> 返回修改
        </button>
      </div>
      {pages.length > 0 && (
        <details className="extract-read capture-read">
          <summary>
            <ScanText size={15} className="capture-read-icon" aria-hidden="true" />
            <span className="capture-read-label">识别出的讲义原文（{pages.length} 页）</span>
            <ChevronRight size={15} className="capture-read-chevron" aria-hidden="true" />
          </summary>
          <div className="capture-pages">
            {pages.map((p) => (
              <div key={p.id} className="capture-page">
                <b>{p.name}</b>
                <pre>{p.text || "（这一页没有读出文字）"}</pre>
              </div>
            ))}
          </div>
        </details>
      )}
      {grammar && (
        <section className="extract-group capture-group" aria-label="语法点候选">
          <header className="capture-group-head">
            <h3 className="eyebrow">
              <span>语法点</span>
              <span className="capture-group-sep" aria-hidden="true">
                ·
              </span>
              <span className="capture-group-count">{grammar.length}</span>
            </h3>
          </header>
          {grammar.length === 0 && <p className="deck-empty capture-empty">没有找到语法点。</p>}
          {grammar.length > 0 && (
            <ul>
              {grammar.map((g) => (
                <li key={g.key} className={`extract-item capture-item ${g.picked ? "is-on" : ""} ${g.open ? "is-open" : ""}`}>
                  <button
                    className={`extract-check ${g.picked ? "is-on" : ""}`}
                    onClick={() => setG(g.key, { picked: !g.picked })}
                    aria-pressed={g.picked}
                    aria-label={`${g.picked ? "不加" : "加入"} ${g.point.title}`}
                  >
                    {g.picked && <Check size={13} strokeWidth={2.6} />}
                  </button>
                  <div className="extract-body">
                    <div className="capture-item-top">
                      <div className="extract-head capture-gram-head">
                        <b>{g.point.title}</b>
                        {g.point.fr && (
                          <small className="capture-fr-sub" lang="fr">
                            {g.point.fr}
                          </small>
                        )}
                        <span className="capture-badges">
                          <i className={`chip chip-level lv-${g.point.level}`}>{g.point.level}</i>
                          <i className="chip capture-meta-chip">{g.point.drills.length} 题</i>
                          {g.drillErrors > 0 && <i className="chip chip-warn">{g.drillErrors} 题格式不对已略过</i>}
                        </span>
                      </div>
                      <button
                        className={`icon-btn extract-edit ${g.open ? "is-on" : ""}`}
                        onClick={() => setG(g.key, { open: !g.open })}
                        aria-label={`编辑 ${g.point.title}`}
                        aria-expanded={g.open}
                        title={g.open ? "收起编辑" : "编辑"}
                      >
                        <Pencil size={14} />
                      </button>
                    </div>
                    {g.builtin ? (
                      <div className="capture-action">
                        <div className="capture-builtin-info">
                          <span className="chip chip-mine">内置已有</span>
                          <span className="capture-builtin-title">{titleOf(g.builtin)}</span>
                        </div>
                        <div className="capture-select-wrap">
                          <span className="capture-select-display" aria-hidden="true">
                            <span className="capture-select-label">
                              {g.action === "overlay" ? "追加为课堂补充（共用复习进度）" : g.action === "link" ? "仅关联内置点入语法集" : "另建独立语法点"}
                            </span>
                            <ChevronDown size={15} className="capture-select-arrow" />
                          </span>
                          <select value={g.action} onChange={(e) => setG(g.key, { action: e.target.value as GrammarAction })} aria-label={`${g.point.title} 怎么加入`}>
                            <option value="overlay">追加到内置点「{titleOf(g.builtin)}」（共用复习进度）</option>
                            <option value="custom">另建独立语法点</option>
                            {deckId && <option value="link">仅关联内置点入语法集</option>}
                          </select>
                        </div>
                      </div>
                    ) : (
                      <p className="extract-meta capture-new-hint">新建为自建语法点{deck ? `，放进「${deck.name}」` : ""}</p>
                    )}
                    {!g.open && g.point.intro && (
                      <p className="extract-meta capture-intro">
                        {g.point.intro.slice(0, 140)}
                        {g.point.intro.length > 140 ? "…" : ""}
                      </p>
                    )}
                  </div>
                  {g.open && (
                    <div className="capture-edit">
                      <div className="wf-row capture-row-3">
                        <label className="wf-field">
                          <span>标题</span>
                          <input value={g.point.title} onChange={(e) => setGP(g.key, { title: e.target.value })} maxLength={80} aria-label="候选标题" />
                        </label>
                        <label className="wf-field">
                          <span>法语名称</span>
                          <input lang="fr" value={g.point.fr} onChange={(e) => setGP(g.key, { fr: e.target.value })} maxLength={120} aria-label="候选法语名称" />
                        </label>
                        <label className="wf-field">
                          <span>等级</span>
                          <select value={g.point.level} onChange={(e) => setGP(g.key, { level: e.target.value as GrammarLevel })} aria-label="候选等级">
                            {GRAMMAR_LEVELS.map((lv) => (
                              <option key={lv}>{lv}</option>
                            ))}
                          </select>
                        </label>
                      </div>
                      <label className="wf-field">
                        <span>讲义 / 说明</span>
                        <textarea value={g.point.intro} onChange={(e) => setGP(g.key, { intro: e.target.value })} rows={3} maxLength={2000} aria-label="候选讲义" />
                      </label>
                      <label className="wf-field">
                        <span>笔记</span>
                        <textarea value={g.point.note ?? ""} onChange={(e) => setGP(g.key, { note: e.target.value })} rows={2} maxLength={2000} aria-label="候选笔记" />
                      </label>
                      {g.point.rules.length > 0 && <p className="extract-meta">规则：{g.point.rules.map((r) => r.h).join("；")}</p>}
                      {g.point.drills.length > 0 && (
                        <ol className="capture-drills">
                          {g.point.drills.map((d, i) => (
                            <li key={i}>
                              <span lang="fr">{drillSummary(d)}</span>
                              <button className="icon-btn" onClick={() => setGP(g.key, { drills: g.point.drills.filter((_, j) => j !== i) })} aria-label={`删除 ${g.point.title} 第 ${i + 1} 题`}>
                                <Trash2 size={14} />
                              </button>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      {expr && (
        <section className="extract-group capture-group" aria-label="表达候选">
          <header className="capture-group-head">
            <h3 className="eyebrow">
              <span>表达句型</span>
              <span className="capture-group-sep" aria-hidden="true">
                ·
              </span>
              <span className="capture-group-count">{expr.length}</span>
            </h3>
          </header>
          {expr.length === 0 && <p className="deck-empty capture-empty">没有找到表达。</p>}
          {expr.length > 0 && (
            <ul>
              {expr.map((x) => {
                const err = validateCustomExprDraft(x.fields);
                const checked = x.picked && !err;
                return (
                  <li key={x.key} className={`extract-item capture-item ${checked ? "is-on" : ""} ${x.open ? "is-open" : ""}`}>
                    <button
                      className={`extract-check ${checked ? "is-on" : ""}`}
                      onClick={() => setE(x.key, { picked: !x.picked })}
                      aria-pressed={checked}
                      aria-label={`${checked ? "不加" : "加入"} ${x.fields.fr || "这条表达"}`}
                      disabled={!!err}
                    >
                      {checked && <Check size={13} strokeWidth={2.6} />}
                    </button>
                    <div className="extract-body">
                      <div className="capture-item-top">
                        <div className="extract-head capture-expr-head">
                          <i className="chip capture-cat-chip">{EXPR_GROUPS.find(([k]) => k === x.fields.group)?.[1]}</i>
                          <b lang="fr">{x.fields.fr || "（缺法语）"}</b>
                          <span className="extract-zh">{x.fields.zh}</span>
                          {x.fields.fn && <small className="capture-fn">{x.fields.fn}</small>}
                          {x.dup && <i className="chip chip-warn">已有 · {x.dup}</i>}
                        </div>
                        <button
                          className={`icon-btn extract-edit ${x.open ? "is-on" : ""}`}
                          onClick={() => setE(x.key, { open: !x.open })}
                          aria-label={`编辑 ${x.fields.fr || "这条表达"}`}
                          aria-expanded={x.open}
                          title={x.open ? "收起编辑" : "编辑"}
                        >
                          <Pencil size={14} />
                        </button>
                      </div>
                      {!x.open && x.fields.ex && (
                        <p className="extract-ctx capture-ex" lang="fr">
                          {renderBracketedEx(x.fields.ex)}
                        </p>
                      )}
                      {err && <p className="extract-warn">{err}</p>}
                    </div>
                    {x.open && (
                      <div className="capture-edit">
                        <div className="wf-row">
                          <label className="wf-field">
                            <span>分类</span>
                            <select value={x.fields.group} onChange={(e) => setEF(x.key, { group: e.target.value as ExprGroup })} aria-label="候选分类">
                              {EXPR_GROUPS.map(([k, name]) => (
                                <option key={k} value={k}>
                                  {name}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className="wf-field">
                            <span>功能</span>
                            <input value={x.fields.fn ?? ""} onChange={(e) => setEF(x.key, { fn: e.target.value })} maxLength={40} aria-label="候选功能" />
                          </label>
                        </div>
                        <div className="wf-row">
                          <label className="wf-field">
                            <span>法语</span>
                            <input lang="fr" value={x.fields.fr} onChange={(e) => setEF(x.key, { fr: e.target.value })} maxLength={120} aria-label="候选法语表达" spellCheck={false} />
                          </label>
                          <label className="wf-field">
                            <span>中文</span>
                            <input value={x.fields.zh} onChange={(e) => setEF(x.key, { zh: e.target.value })} maxLength={200} aria-label="候选中文意思" />
                          </label>
                        </div>
                        <label className="wf-field">
                          <span>例句（[ ] 标出表达）</span>
                          <input lang="fr" value={x.fields.ex} onChange={(e) => setEF(x.key, { ex: e.target.value })} maxLength={400} aria-label="候选例句" spellCheck={false} />
                        </label>
                        <label className="wf-field">
                          <span>例句译文</span>
                          <input value={x.fields.exZh} onChange={(e) => setEF(x.key, { exZh: e.target.value })} maxLength={400} aria-label="候选例句译文" />
                        </label>
                        <label className="wf-field">
                          <span>近义表达（| 分隔）</span>
                          <PipeListInput lang="fr" values={x.fields.syn} onChange={(syn) => setEF(x.key, { syn })} maxLength={400} aria-label="候选近义表达" spellCheck={false} />
                        </label>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      )}
      <div className="capture-foot-dock">
        <footer className="wf-actions extract-foot capture-foot">
          <span className="extract-count">
            已选 <b>{pickedG.length}</b> 个语法点 · <b>{pickedE.length}</b> 条表达
          </span>
          <span className="wf-spacer" />
          <button
            className="btn btn-primary capture-submit-btn"
            onClick={submit}
            disabled={!pickedG.length && !pickedE.length}
            aria-label={`加入${deck ? `「${deck.name}」` : ""}`}
            title={deck ? `加入「${deck.name}」` : undefined}
          >
            <Check size={16} strokeWidth={2.4} aria-hidden="true" />
            <span className="capture-submit-label">加入{deck ? `「${deck.name}」` : ""}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
