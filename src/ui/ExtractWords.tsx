import { ArrowLeft, Camera, Check, FileUp, ImagePlus, Pencil, RotateCcw, ScanText, Sparkles, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { aiJson, Attachment } from "../ai/clients";
import { ready, useAiConfig } from "../ai/config";
import { fillWords, mergeRecognized, recognizeItems, type Filled, type Recognized } from "../ai/tasks";
import { filterImport, type FilterPageScope } from "../ai/filter-import";
import { useAtlas } from "../atlas/context";
import { foldAccents } from "../lib/accent";
import { lookupDict } from "../lib/dict";
import { extractWords, type Candidate, type CandidateKind } from "../lib/extract";
import { ACCEPT, photoAttachment, readImport, type ReadFile } from "../lib/files";
import { openWord } from "../lib/router";
import { bestSense, checkSpellings, listCandidates, mergeCandidates, type ListInput } from "../lib/wordlist";
import { addPicked, MAX_SOURCE_SENTENCE, senseGlosses, type PickedWord } from "../store/decks";
import { useStore } from "../store/store";
import { toast } from "./Toast";
import { POS_CHOICES } from "./WordForm";

const MAX_TEXT = 20000;
/** A file or a recognised page may be longer than a paste: words are found locally. */
const MAX_IMPORT_TEXT = 120000;
const MAX_PHOTOS = 8;

const GROUPS: { kind: CandidateKind; title: string; note: string; open: boolean }[] = [
  { kind: "atlas", title: "词库里有、还没学", note: "加入后和词库里的词共用释义和学习进度", open: true },
  { kind: "new", title: "词库里没有的新词", note: "用词表上印的释义或 AI 写的释义，作为自建词加入", open: true },
  { kind: "dict", title: "词库里没有，离线词典查到了", note: "会作为自建词加入，可以编辑释义和例句", open: true },
  { kind: "unknown", title: "哪里都没查到", note: "填了中文才会加入；可以用「AI 补全」", open: false },
  { kind: "learning", title: "已经在学的词", note: "默认不勾；勾上只是把它放进这个卡组", open: false },
];

type Tab = "text" | "photo" | "file";

/** Test seams: how photos are read, the AI request and the offline dictionary. */
export interface ExtractDeps {
  readPhoto?: (file: File) => Promise<Attachment>;
  request?: typeof aiJson;
  lookup?: typeof lookupDict;
}

/** What failed last and how to pick it up again without redoing what already worked. */
type Recovery =
  | { kind: "recognize"; full: boolean; message: string; remaining: number; partial: boolean }
  | { kind: "filter"; full: boolean; message: string }
  | { kind: "fill"; message: string; remaining: number };

const errText = (e: unknown) => (e as Error)?.message || "出错了";

/** The sentence with the word marked. */
function Context({ c }: { c: Candidate }) {
  const s = c.sentence.length > 160 && c.span ? clip(c.sentence, c.span) : { text: c.sentence, span: c.span };
  if (!s.span) return <span lang="fr">{s.text}</span>;
  return (
    <span lang="fr">
      {s.text.slice(0, s.span[0])}
      <mark>{s.text.slice(s.span[0], s.span[1])}</mark>
      {s.text.slice(s.span[1])}
    </span>
  );
}

function clip(text: string, span: [number, number]) {
  const a = Math.max(0, span[0] - 60);
  const b = Math.min(text.length, span[1] + 60);
  const pre = a > 0 ? "…" : "";
  return { text: pre + text.slice(a, b) + (b < text.length ? "…" : ""), span: [span[0] - a + pre.length, span[1] - a + pre.length] as [number, number] };
}

/** Words the AI should fill: not in the atlas, and missing a Chinese meaning or anything else a card uses. */
const needsFill = (c: Candidate, extras = false) => !c.id && (!c.zh || !c.pos || !(c.ex?.length || c.sentence) || !!c.unverified || (extras && c.col === undefined && !c.tip));

/** Apply the AI's fields to the list. Words it marks invalid or misspelled get a flag and are not ticked. */
function applyFill(list: Candidate[], filled: Filled[]): { list: Candidate[]; drop: Set<string> } {
  const by = new Map(filled.map((f) => [f.key, f]));
  const drop = new Set<string>();
  const next = list.map((c) => {
    const f = by.get(c.key);
    if (!f) return c;
    if (!f.valid) {
      drop.add(c.key);
      return { ...c, flag: "AI：可能不是要学的词（人名、地名或拼写错误）" };
    }
    const n: Candidate = { ...c, unverified: c.unverified && !(f.fix.trim() || f.lemma.trim().toLowerCase() !== c.word.toLowerCase()) ? false : c.unverified };
    n.fam = f.fam;
    if (Array.isArray(f.col)) n.col = f.col.filter((x) => x.fr?.trim()).map((x) => (x.zh?.trim() ? `${x.fr.trim()}｜${x.zh.trim()}` : x.fr.trim()));
    if (f.tip?.trim()) n.tip = f.tip.trim();
    const givenZh = c.given && /\p{Script=Han}/u.test(c.given);
    if (!n.zh || (c.given && !givenZh && n.kind !== "dict")) n.zh = f.zh.trim();
    if (!n.pos && POS_CHOICES.some(([k]) => k === f.pos)) n.pos = f.pos;
    if (!n.ipa && f.ipa) n.ipa = f.ipa.replace(/^\/|\/$/g, "");
    if (f.example && !(n.ex ?? []).some((x) => x.fr === f.example)) n.ex = [...(n.ex ?? []), { fr: f.example.slice(0, 400), zh: f.exampleZh.slice(0, 400) }].slice(0, 3);
    if (n.kind === "unknown" && n.zh) n.kind = "new";
    const better = f.fix.trim() || (f.lemma.trim().toLowerCase() !== c.word.toLowerCase() ? f.lemma.trim() : "");
    if (better && better.toLowerCase() !== c.word.toLowerCase()) n.flag = `AI：${f.fix.trim() ? "可能应拼作" : "原形是"} ${better}`;
    return n;
  });
  return { list: next, drop };
}

/** 「x」：文章 N 字符，词表 N 行 — or that no French was found. */
const describe = (what: string, r: Recognized) =>
  r.kind === "none"
    ? `${what}里没有找到法语`
    : `${what}：${[r.text.trim() && `文章 ${r.text.trim().length.toLocaleString()} 字符`, r.rows.length && `词表 ${r.rows.length} 行`].filter(Boolean).join("，")}`;

const fixOf = (flag?: string) => flag?.match(/(?:可能应拼作|原形是) (.+)$/)?.[1];

/**
 * 导入词: paste a French text, photograph a page or a word list, or import a file; pick its new words (or let
 * 整套生成 fill and tick them all) and add them to a deck. Every source goes into one list with the same rules
 * for duplicates (lib/wordlist.ts).
 */
export function ExtractWords({ deckId, deckName, onDone, deps }: { deckId: string; deckName: string; onDone: () => void; deps?: ExtractDeps }) {
  const atlas = useAtlas();
  const ai = useAiConfig();
  const cards = useStore((s) => s.progress.cards);
  const hidden = useStore((s) => s.progress.hidden);
  const deckWords = useStore((s) => s.progress.decks?.find((d) => d.id === deckId)?.words);
  const [tab, setTab] = useState<Tab>("text");
  const [text, setText] = useState("");
  const [requirements, setRequirements] = useState("");
  const [photos, setPhotos] = useState<{ id: string; name: string; url: string; att: Attachment }[]>([]);
  const [files, setFiles] = useState<(ReadFile & { id: string })[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [busyDetail, setBusyDetail] = useState<string | null>(null);
  const [recovery, setRecovery] = useState<Recovery | null>(null);
  const nextId = useRef(0);
  const newId = () => `x${++nextId.current}`;
  /** Pages already read, by photo / file id: a retry only asks for what failed. */
  const recognizedCache = useRef<Map<string, Recognized>>(new Map());
  /** Words already filled, by key|word|extras|unverified|given|sentence: 继续生成 only sends the rest. */
  const filledCache = useRef<Map<string, Filled>>(new Map());
  /** Chinese glosses written by AI (as opposed to typed by the learner), so retries keep the same cache key. */
  const aiFilledZh = useRef<Map<string, string>>(new Map());
  /** Manual spelling corrections made on a partial result (`oldKey -> newWord`), re-applied when continuing recognition. */
  const respelled = useRef<Map<string, string>>(new Map());
  const request = deps?.request;
  const lookup = deps?.lookup ?? lookupDict;
  const ctrl = useRef<AbortController | null>(null);
  useEffect(() => () => ctrl.current?.abort(), []);
  const [list, setList] = useState<Candidate[] | null>(null);
  const [found, setFound] = useState<string[]>([]);
  const [recognized, setRecognized] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [zh, setZh] = useState<Record<string, string>>({});
  const [withSentence, setWithSentence] = useState(true);
  const [skipFunction, setSkipFunction] = useState(true);
  const [extras, setExtras] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const inDeck = useMemo(() => new Set(deckWords ?? []), [deckWords]);
  const hiddenSet = useMemo(() => new Set(hidden ?? []), [hidden]);

  const needVision = (tab === "photo" && photos.length > 0) || (tab === "file" && files.some((f) => f.attachment));
  const hasInput = (tab === "text" && !!text.trim()) || (tab === "photo" && photos.length > 0) || (tab === "file" && files.length > 0);
  const visionReady = ready.vision(ai);
  const textReady = ready.text(ai);
  const activeRequirements = tab === "file" ? "" : requirements.trim();
  const filterUnavailable = !!activeRequirements && !(tab === "photo" ? visionReady : textReady);
  const canAnalyse = (full: boolean) => hasInput && (visionReady || !needVision) && (!full || textReady) && !filterUnavailable;

  const readPhoto = deps?.readPhoto ?? photoAttachment;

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
        if (!f.type.startsWith("image/")) continue;
        const att = await readPhoto(f);
        next.push({ id: newId(), name: f.name, url: `data:${att.mime};base64,${att.data}`, att });
      }
      setPhotos(next);
      setRecovery(null);
    } catch (e) {
      toast((e as Error).message || "图片读取失败", "warn");
    } finally {
      setBusy(null);
    }
  };

  const addFiles = async (fs: FileList | null) => {
    if (!fs?.length) return;
    setBusy("读取文件…");
    try {
      const next = [...files];
      let visual = next.filter((f) => f.attachment).length;
      for (const f of [...fs]) {
        const visualFile = f.type.startsWith("image/") || f.type === "application/pdf" || /\.(pdf|png|jpe?g|webp|gif|heic)$/i.test(f.name);
        if (visualFile && visual >= MAX_PHOTOS) {
          toast(`一次最多 ${MAX_PHOTOS} 个图片或 PDF 文件`, "warn");
          break;
        }
        const read = await readImport(f);
        if (read.attachment) {
          if (visual >= MAX_PHOTOS) {
            toast(`一次最多 ${MAX_PHOTOS} 个图片或 PDF 文件`, "warn");
            break;
          }
          visual++;
        }
        next.push({ ...read, id: newId() });
      }
      setFiles(next);
      setRecovery(null);
    } catch (e) {
      toast((e as Error).message || "文件读取失败", "warn");
    } finally {
      setBusy(null);
    }
  };

  const removePhoto = (id: string) => {
    recognizedCache.current.delete(id);
    setPhotos((l) => l.filter((p) => p.id !== id));
    setRecovery(null);
  };
  const removeFile = (id: string) => {
    recognizedCache.current.delete(id);
    setFiles((l) => l.filter((f) => f.id !== id));
    setRecovery(null);
  };

  const learnerGivenOf = (c: Candidate, typed: Record<string, string>) => {
    const t = typed[c.key]?.trim();
    if (t && t !== (aiFilledZh.current.get(c.key) ?? "")) return t;
    return c.given?.trim() || "";
  };
  const fillKey = (c: Candidate, typed: Record<string, string>) =>
    `${c.key}|${c.word}|${extras ? 1 : 0}|${c.unverified ? 1 : 0}|${learnerGivenOf(c, typed)}|${(c.sentence ?? "").slice(0, 240)}`;

  /**
   * Fill words with the AI; returns the list with the fields applied, keys to untick, and any omitted count. Words
   * filled in an earlier (failed) run come from `filledCache`; each finished batch is checkpointed there.
   */
  const runFill = async (base: Candidate[], c: AbortController, typed: Record<string, string>) => {
    const isAlive = () => !c.signal.aborted && ctrl.current === c;
    const want = base.filter((x) => needsFill(x, extras));
    const cached = want.map((x) => filledCache.current.get(fillKey(x, typed))).filter((f): f is Filled => !!f);
    const todo = want.filter((x) => !filledCache.current.has(fillKey(x, typed)));
    if (!todo.length) return { ...applyFill(base, cached), missing: 0 };
    const keyOf = new Map(todo.map((x) => [x.key, fillKey(x, typed)]));
    const fresh: Filled[] = [];
    if (isAlive()) {
      setBusy(`AI 补全释义 0 / ${todo.length}`);
      setBusyDetail(cached.length ? `已复用上次生成的 ${cached.length} 个词` : null);
    }
    try {
      await fillWords(
        todo.map((x) => ({
          key: x.key,
          word: x.word,
          sentence: x.sentence || undefined,
          given: learnerGivenOf(x, typed) || x.zh || undefined,
          ...(x.unverified ? { maybeMisread: true } : {}),
        })),
        (n) => {
          if (isAlive()) setBusy(`AI 补全释义 ${n} / ${todo.length}`);
        },
        c.signal,
        extras,
        {
          request,
          onBatch: (batch) => {
            if (!isAlive()) return;
            for (const f of batch) {
              const k = keyOf.get(f.key);
              if (k) filledCache.current.set(k, f);
              if (f.valid && f.zh?.trim()) aiFilledZh.current.set(f.key, f.zh.trim());
              fresh.push(f);
            }
          },
        },
      );
    } catch (e) {
      const partial = applyFill(base, [...cached, ...fresh]);
      throw Object.assign(e instanceof Error ? e : new Error(String(e)), { partial, remaining: Math.max(1, todo.length - fresh.length) });
    } finally {
      if (isAlive()) setBusyDetail(null);
    }
    return { ...applyFill(base, [...cached, ...fresh]), missing: Math.max(0, todo.length - fresh.length) };
  };

  const defaultPicks = (out: Candidate[], all: boolean) =>
    new Set(
      out
        .filter((c) => !(c.id && inDeck.has(c.id)) && c.kind !== "learning" && !c.flag && !c.unverified && (all ? !!c.zh || !!c.id : c.kind === "atlas" || ((c.kind === "dict" || c.kind === "new") && !!c.zh)))
        .map((c) => c.key),
    );

  const analyse = async (full: boolean, opts?: { skipFilter?: boolean }) => {
    if (!canAnalyse(full)) return;
    const prevList = list;
    const prevPicked = picked;
    const prevZh = zh;
    const prevRecovery = recovery;
    const c = new AbortController();
    ctrl.current = c;
    const isAlive = () => !c.signal.aborted && ctrl.current === c;
    setRecovery(null);
    let next: Recovery | null = null;
    try {
      // every source in its order: texts and word lists directly, photos / PDFs read one per request
      type Part = { kind: "text"; text: string } | { kind: "rows"; rows: ListInput[]; name: string } | { kind: "att"; id: string; name: string; mime: string };
      const parts: Part[] = [];
      const items: Array<{ id: string; name: string; attachment: Attachment }> = [];
      if (tab === "text") parts.push({ kind: "text", text: text.slice(0, MAX_TEXT) });
      if (tab === "photo")
        photos.forEach((p, i) => {
          const name = p.name || `第 ${i + 1} 张`;
          parts.push({ kind: "att", id: p.id, name, mime: p.att.mime });
          items.push({ id: p.id, name, attachment: p.att });
        });
      if (tab === "file")
        for (const f of files) {
          if (f.text) parts.push({ kind: "text", text: f.text });
          if (f.rows) parts.push({ kind: "rows", rows: f.rows, name: f.name });
          if (f.attachment) {
            parts.push({ kind: "att", id: f.id, name: f.name, mime: f.attachment.mime });
            items.push({ id: f.id, name: f.name, attachment: f.attachment });
          }
        }

      const hasLocalContent = parts.some((p) => (p.kind === "text" ? !!p.text.trim() : p.kind === "rows" ? p.rows.length > 0 : false));
      const allowedIds = new Set(items.map((x) => x.id));
      let results = new Map<string, Recognized>();
      if (items.length) {
        setBusy(items.length > 1 ? `识别中（已完成 0 / ${items.length}）…` : "识别中…");
        const out = await recognizeItems(items, {
          cached: recognizedCache.current,
          signal: c.signal,
          request,
          onItemDone: (id, r) => {
            if (isAlive() && allowedIds.has(id)) recognizedCache.current.set(id, r);
          },
          onProgress: ({ done, total, streamedChars }) => {
            if (!isAlive()) return;
            setBusy(total > 1 ? `识别中（已完成 ${done} / ${total}）…` : "识别中…");
            setBusyDetail(streamedChars > 0 ? `已接收 ${streamedChars.toLocaleString()} 字符…` : null);
          },
        });
        if (!isAlive()) {
          if (ctrl.current === c) setRecovery(prevRecovery);
          return;
        }
        results = out.results;
        if (out.failures.length) {
          const names = out.failures.map((f) => `「${f.name}」`).join("、");
          const why = out.failures[0].error.message || "识别失败";
          if (!results.size && !hasLocalContent) {
            setRecovery({ kind: "recognize", full, partial: false, remaining: out.failures.length, message: `识别没有成功：${why}` });
            return;
          }
          next = {
            kind: "recognize",
            full,
            partial: true,
            remaining: out.failures.length,
            message: `已识别 ${results.size} / ${items.length} 项，${names}没有识别成功（${why}）。下面先列出已识别部分的生词；继续识别只会重新读没成功的部分。`,
          };
        }
      }
      if (!isAlive()) {
        if (ctrl.current === c) setRecovery(prevRecovery);
        return;
      }
      setBusyDetail(null);
      setBusy("查词、去重…");

      const texts: string[] = [];
      const atts: Attachment[] = [];
      const notes: string[] = [];
      const pagesRead: Recognized[] = [];
      const allUnsure: string[] = [];
      for (const part of parts) {
        if (part.kind === "att") {
          const r = results.get(part.id);
          if (r) allUnsure.push(...r.unsureWords);
        }
      }
      const unsure = new Set(allUnsure.map((w) => foldAccents(w)));
      const markTextSrc = (xs: Candidate[]): Candidate[] =>
        xs.map((x) => ({ ...x, src: "text" as const, ...(x.forms.some((f) => unsure.has(foldAccents(f))) ? { unsure: true } : {}) }));

      const partCandidateLists: Candidate[][] = [];
      const pageScopes: FilterPageScope[] = [];
      let remainingTextBudget = MAX_IMPORT_TEXT;
      const takeText = (s: string) => {
        if (remainingTextBudget <= 0) return "";
        const clipped = s.slice(0, remainingTextBudget);
        remainingTextBudget -= clipped.length;
        return clipped;
      };

      for (const part of parts) {
        if (!isAlive()) {
          if (ctrl.current === c) setRecovery(prevRecovery);
          return;
        }
        if (part.kind === "text") {
          const chunk = takeText(part.text);
          if (chunk.trim()) {
            texts.push(chunk);
            partCandidateLists.push(markTextSrc(await extractWords(chunk, atlas, cards, lookup, { skipFunctionWords: skipFunction })));
          }
        } else if (part.kind === "rows") {
          if (part.rows.length) partCandidateLists.push(await listCandidates(part.rows, atlas, cards, lookup));
          notes.push(`「${part.name}」是词表，${part.rows.length} 行`);
        } else {
          const r = results.get(part.id);
          if (!r) continue;
          const item = items.find((x) => x.id === part.id);
          pagesRead.push(r);
          const pageRowCands = r.rows.length ? await listCandidates(r.rows, atlas, cards, lookup) : [];
          const chunk = r.text.trim() ? takeText(r.text) : "";
          if (chunk.trim()) texts.push(chunk);
          const pageTextCands = chunk.trim() ? markTextSrc(await extractWords(chunk, atlas, cards, lookup, { skipFunctionWords: skipFunction })) : [];
          if (pageRowCands.length) partCandidateLists.push(pageRowCands);
          if (pageTextCands.length) partCandidateLists.push(pageTextCands);
          if (item) {
            atts.push(item.attachment);
            const pageMerged = mergeCandidates([pageRowCands, pageTextCands]);
            pageScopes.push({ attachment: item.attachment, source: chunk, keys: new Set(pageMerged.map((x) => x.key)) });
          }
          if (tab === "file") notes.push(describe(`「${part.name}」`, r));
        }
      }
      if (tab === "photo" && pagesRead.length) notes.unshift(describe(`${pagesRead.length} 张图片`, mergeRecognized(pagesRead)));
      const read = mergeRecognized(pagesRead).text;
      const joined = texts.join("\n\n").slice(0, MAX_IMPORT_TEXT);

      let out = mergeCandidates(partCandidateLists);
      // Re-apply any manual spelling fixes made earlier on a partial result
      for (const [oldKey, fixedWord] of respelled.current) {
        const hit = out.find((x) => x.key === oldKey);
        if (!hit) continue;
        const meaning = (hit.id ? hit.deckNote ?? hit.given ?? "" : prevZh[hit.key] ?? hit.zh).trim() || hit.given || "";
        const [m] = await listCandidates([{ word: fixedWord, pos: hit.id ? "" : hit.pos, translation: meaning, translationLang: /\p{Script=Han}/u.test(meaning) ? "zh" : "" }], atlas, cards, lookup);
        if (m) {
          const repl: Candidate = { ...m, count: hit.count, forms: [...new Set([...hit.forms, fixedWord])], sentence: hit.sentence, span: undefined, ex: m.ex?.length ? m.ex : hit.ex, pos: m.pos || hit.pos };
          out = mergeCandidates([out.filter((x) => x.key !== hit.key), [repl]]);
        }
      }

      if (activeRequirements && !opts?.skipFilter) {
        if (isAlive()) setBusy("按提取要求筛选…");
        const before = out.length;
        try {
          out = await filterImport(out, activeRequirements, joined, atts, c.signal, request, pageScopes.length === atts.length ? pageScopes : undefined);
        } catch (e) {
          if (!isAlive()) {
            if (ctrl.current === c) setRecovery(prevRecovery);
            return;
          }
          const prefix = next?.kind === "recognize" ? `已识别 ${results.size} / ${items.length} 项（剩余 ${next.remaining} 项未识别），且` : "图片和文字已经识别好了，但";
          setRecovery({ kind: "filter", full, message: `${prefix}按提取要求筛选失败：${errText(e)}` });
          return;
        }
        notes.push(`已按要求筛选：保留 ${out.length} 个词，排除 ${before - out.length} 个`);
      } else if (activeRequirements) notes.push("这次跳过了按要求筛选");
      if (!isAlive()) {
        if (ctrl.current === c) setRecovery(prevRecovery);
        return;
      }
      out = await checkSpellings(out, [...atlas.words, ...(atlas.custom ?? [])]);
      let drop = new Set<string>();
      if (full && textReady) {
        try {
          const filled = await runFill(out, c, prevList ? prevZh : {});
          out = filled.list;
          drop = filled.drop;
          if (filled.missing > 0) {
            next ??= { kind: "fill", remaining: filled.missing, message: `AI 补全还有 ${filled.missing} 个词未返回释义，点「继续生成」可补齐剩余词条。` };
          }
        } catch (e) {
          if (!isAlive()) {
            if (ctrl.current === c) setRecovery(prevRecovery);
            return;
          }
          const failed = e as Error & { partial?: { list: Candidate[]; drop: Set<string> }; remaining?: number };
          if (failed.partial) ({ list: out, drop } = failed.partial);
          next ??= { kind: "fill", remaining: failed.remaining ?? 0, message: `AI 补全没有全部完成：${errText(e)}。已生成的词先显示在下面，继续生成只会发送剩下的 ${failed.remaining ?? 0} 个词。` };
        }
      }
      if (!isAlive()) {
        if (ctrl.current === c) setRecovery(prevRecovery);
        return;
      }
      const freshPicks = defaultPicks(out, full);
      let picks: Set<string>;
      let nextZh: Record<string, string>;
      if (prevList) {
        const prevKeys = new Set(prevList.map((x) => x.key));
        picks = new Set<string>();
        for (const x of out) {
          if (drop.has(x.key) || (x.id && inDeck.has(x.id))) continue;
          if (prevKeys.has(x.key)) {
            if (prevPicked.has(x.key)) picks.add(x.key);
          } else if (freshPicks.has(x.key)) {
            picks.add(x.key);
          }
        }
        nextZh = Object.fromEntries(out.filter((x) => !x.id).map((x) => [x.key, prevZh[x.key]?.trim() ? prevZh[x.key] : x.zh]));
      } else {
        picks = freshPicks;
        drop.forEach((k) => picks.delete(k));
        nextZh = Object.fromEntries(out.filter((x) => !x.id).map((x) => [x.key, x.zh]));
      }
      setList(out);
      setFound(notes);
      setRecognized(read);
      setPicked(picks);
      setZh(nextZh);
      setRecovery(next);
    } catch (e) {
      if (c.signal.aborted) {
        if (ctrl.current === c) setRecovery(prevRecovery);
      } else toast(errText(e), "warn");
    } finally {
      if (ctrl.current === c) {
        setBusy(null);
        setBusyDetail(null);
        ctrl.current = null;
      }
    }
  };

  const fillNow = async () => {
    if (!list || !textReady) return;
    const prevRecovery = recovery;
    const c = new AbortController();
    ctrl.current = c;
    const isAlive = () => !c.signal.aborted && ctrl.current === c;
    setRecovery((r) => (r?.kind === "fill" ? null : r));
    const apply = (out: Candidate[], drop: Set<string>) => {
      setList(out);
      setZh(Object.fromEntries(out.filter((x) => !x.id).map((x) => [x.key, zh[x.key]?.trim() && zh[x.key] !== (aiFilledZh.current.get(x.key) ?? "") ? zh[x.key] : x.zh])));
      setPicked((p) => {
        const n = new Set(p);
        for (const x of out) if (!x.id && x.zh && !drop.has(x.key) && !x.flag && !x.unverified) n.add(x.key);
        for (const x of out) if (x.flag || drop.has(x.key)) n.delete(x.key);
        return n;
      });
    };
    try {
      // what the learner typed counts as the given meaning
      const base = list.map((x) => (!x.id && zh[x.key] !== undefined ? { ...x, zh: zh[x.key].trim() } : x));
      const { list: out, drop, missing } = await runFill(base, c, zh);
      if (!isAlive()) {
        if (ctrl.current === c) setRecovery(prevRecovery);
        return;
      }
      apply(out, drop);
      if (missing > 0) {
        setRecovery({ kind: "fill", remaining: missing, message: `AI 补全还有 ${missing} 个词未返回释义，点「继续生成」可补齐剩余词条。` });
      } else {
        toast(drop.size ? `已补全；${drop.size} 个可能不是要学的词，没有勾选` : "已补全", "ok");
      }
    } catch (e) {
      if (!isAlive()) {
        if (ctrl.current === c) setRecovery(prevRecovery);
        return;
      }
      const failed = e as Error & { partial?: { list: Candidate[]; drop: Set<string> }; remaining?: number };
      if (failed.partial) apply(failed.partial.list, failed.partial.drop);
      setRecovery({ kind: "fill", remaining: failed.remaining ?? 0, message: `AI 补全没有全部完成：${errText(e)}。已生成的词已经填好，继续生成只会发送剩下的 ${failed.remaining ?? 0} 个词。` });
    } finally {
      if (ctrl.current === c) {
        setBusy(null);
        setBusyDetail(null);
        ctrl.current = null;
      }
    }
  };

  const recoveryBanner = recovery && (
    <div className="extract-recovery" role="alert">
      <p>{recovery.message}</p>
      <div className="extract-recovery-actions">
        {recovery.kind === "recognize" && (
          <button className="btn btn-primary btn-sm" onClick={() => void analyse(recovery.full)} disabled={!canAnalyse(recovery.full)}>
            <RotateCcw size={15} /> {recovery.partial ? `继续识别（剩余 ${recovery.remaining} 项）` : recovery.full ? "重试整套生成" : "重试识别"}
          </button>
        )}
        {recovery.kind === "filter" && (
          <>
            <button className="btn btn-primary btn-sm" onClick={() => void analyse(recovery.full)} disabled={!canAnalyse(recovery.full)}>
              <RotateCcw size={15} /> 重试筛选
            </button>
            <button className="btn btn-ghost btn-sm" onClick={() => void analyse(recovery.full, { skipFilter: true })} disabled={!hasInput || (!visionReady && needVision) || (recovery.full && !textReady)}>
              跳过筛选查看生词
            </button>
          </>
        )}
        {recovery.kind === "fill" && list && (
          <button className="btn btn-primary btn-sm" onClick={() => void fillNow()} disabled={!textReady}>
            <Sparkles size={15} /> 继续生成
          </button>
        )}
        <button className="btn btn-ghost btn-sm" onClick={() => setRecovery(null)} aria-label="关闭提示">
          <X size={14} />
        </button>
      </div>
    </div>
  );

  /** Use another spelling (the AI's fix or lemma): matched again against the atlas, the dictionary and the list. */
  const respell = async (c: Candidate, word: string) => {
    const meaning = (c.id ? c.deckNote ?? c.given ?? "" : zh[c.key] ?? c.zh).trim() || c.given || "";
    const [m] = await checkSpellings(await listCandidates([{ word, pos: c.id ? "" : c.pos, translation: meaning, translationLang: /\p{Script=Han}/u.test(meaning) ? "zh" : "" }], atlas, cards, lookup), [...atlas.words, ...(atlas.custom ?? [])]);
    if (!m || !list) return;
    respelled.current.set(c.key, word);
    const repl: Candidate = { ...m, count: c.count, forms: [...new Set([...c.forms, word])], sentence: c.sentence, span: undefined, ex: m.ex?.length ? m.ex : c.ex, pos: m.pos || c.pos };
    const others = list.filter((x) => x.key !== c.key);
    const merged = mergeCandidates([others, [repl]]);
    setList(merged);
    const target = merged.find((x) => (m.id ? x.id === m.id : x.word === m.word));
    setPicked((p) => {
      const n = new Set(p);
      n.delete(c.key);
      if (target && !(target.id && inDeck.has(target.id)) && !target.unverified && (target.id || target.zh)) n.add(target.key);
      return n;
    });
    if (target && !target.id) setZh((z) => ({ ...z, [target.key]: target.zh || z[c.key] || "" }));
    setEditing(null);
  };

  /** 就是这个: the near word is the same word; link it. */
  const takeNear = (c: Candidate) => {
    if (!c.near || !list) return;
    const id = c.near.id;
    // the meaning the list or the learner gave (not the gloss of the word it was linked to)
    const meaning = (c.id ? c.deckNote ?? c.given ?? "" : zh[c.key] ?? c.zh).trim();
    const ref = atlas.byId.get(id);
    const sense = meaning && ref ? bestSense(meaning, senseGlosses(ref)) : -1;
    const linked: Candidate = {
      ...c,
      id,
      word: c.near.word,
      zh: c.near.zh,
      kind: cards[id] ? "learning" : "atlas",
      near: undefined,
      sense: sense > 0 ? sense : undefined,
      deckNote: meaning && sense < 0 && /\p{Script=Han}/u.test(meaning) ? meaning : undefined,
    };
    const merged = mergeCandidates([list.filter((x) => x.key !== c.key), [linked]]);
    setList(merged);
    const k = merged.find((x) => x.id === id)?.key;
    setPicked((p) => {
      const n = new Set(p);
      n.delete(c.key);
      if (k && !inDeck.has(id)) n.add(k);
      return n;
    });
  };

  const toggle = (key: string) =>
    setPicked((p) => {
      const n = new Set(p);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });

  const add = () => {
    if (!list) return;
    const items: PickedWord[] = list
      .filter((c) => picked.has(c.key))
      .map((c) => ({
        kind: c.kind,
        id: c.id,
        word: c.word,
        zh: c.id ? c.zh : (zh[c.key] ?? c.zh).trim(),
        sentence: c.sentence,
        span: c.span,
        sense: c.sense,
        deckNote: c.deckNote,
        col: c.col?.length ? c.col : undefined,
        fam: c.fam,
        tip: c.tip,
        note: c.note,
        pos: c.pos ?? (c.hit && POS_CHOICES.some(([k]) => k === c.hit!.p) ? c.hit.p : ""),
        ipa: c.ipa ?? c.hit?.ipa,
        dictEx: c.ex ?? (c.hit?.ex ?? []).slice(0, 1).map(([fr, z, a, b]) => ({ fr, zh: z, src: "tatoeba" as const, hl: [a, b] as [number, number] })),
      }));
    const r = addPicked(deckId, items, withSentence);
    toast(r.skipped ? `已加入 ${r.added} 个；${r.skipped} 个没有中文意思，没有加入` : `已加入 ${r.added} 个词到「${deckName}」`, r.added ? "ok" : "warn");
    if (r.added) onDone();
  };

  if (busy)
    return (
      <div className="extract extract-busy">
        <p className="extract-note" aria-live="polite">
          {busy}
          {busyDetail && (
            <>
              <br />
              <small>{busyDetail}</small>
            </>
          )}
        </p>
        {ctrl.current && (
          <button className="btn btn-ghost" onClick={() => ctrl.current?.abort()}>
            取消
          </button>
        )}
      </div>
    );

  if (!list) {
    const noAi = !visionReady && needVision;
    return (
      <div className="extract">
        {recoveryBanner}
        <div className="segmented extract-tabs" role="tablist">
          {(
            [
              ["text", "粘贴文字", ScanText],
              ["photo", "拍照识别", Camera],
              ["file", "导入文件", FileUp],
            ] as const
          ).map(([k, label, Icon]) => (
            <button
              key={k}
              role="tab"
              aria-selected={tab === k}
              className={tab === k ? "is-on" : ""}
              onClick={() => {
                setTab(k);
                setRecovery(null);
              }}
            >
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>

        {tab === "text" && (
          <>
            <p className="extract-note">粘贴一段法语（新闻、课文、邮件……），找出里面的生词。变位和复数会还原成原形，原文句子可以直接存为例句。</p>
            <textarea
              lang="fr"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setRecovery(null);
              }}
              placeholder="Collez ici un texte en français…"
              maxLength={MAX_TEXT}
              rows={10}
              spellCheck={false}
              autoFocus
            />
          </>
        )}

        {tab === "photo" && (
          <>
            <p className="extract-note">拍课文、单词表或生词框（法语和翻译并排的也可以）。同一课的几页可以一起选，最多 {MAX_PHOTOS} 张。</p>
            <div className="extract-photos">
              {photos.map((p) => (
                <figure key={p.id}>
                  <img src={p.url} alt={p.name} />
                  <button className="icon-btn" onClick={() => removePhoto(p.id)} aria-label="去掉这张">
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

        {tab === "file" && (
          <>
            <p className="extract-note">txt、md、docx 当作文章取词；两列的 csv / tsv / Word 表格当作词表（法语 + 释义）；PDF 和图片交给识图服务读。</p>
            <ul className="extract-files">
              {files.map((f) => (
                <li key={f.id}>
                  <span>{f.name}</span>
                  <small>{f.rows ? `词表 · ${f.rows.length} 行` : f.text ? `文章 · ${f.text.length.toLocaleString()} 字符` : "交给识图服务读"}</small>
                  <button className="icon-btn" onClick={() => removeFile(f.id)} aria-label={`去掉 ${f.name}`}>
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

        {tab !== "file" && (
          <div className="extract-requirements">
            <label htmlFor="extract-requirements">提取要求 <span className="wf-hint">（可选）</span></label>
            <textarea
              id="extract-requirements"
              value={requirements}
              onChange={(e) => {
                setRequirements(e.target.value);
                setRecovery((r) => (r?.kind === "filter" ? null : r));
              }}
              rows={3}
              maxLength={2000}
              placeholder={tab === "photo" ? "例如：只提取右侧生词框；只要划线的词；忽略例句和练习题里的词。" : "例如：只要动词和固定搭配；忽略人名、地名；只提取第二段的词。"}
              aria-describedby="extract-requirements-hint"
            />
            <p id="extract-requirements-hint" className="wf-hint">填写后，AI 会先按要求筛选，再列出生词或整套生成。留空则按默认规则提取。{skipFunction && "“跳过常见虚词”仍会生效。"}</p>
            {filterUnavailable && <p className="wf-hint wf-warn">按要求筛选需要先在「我的 → AI 接口」设置{tab === "photo" ? "识图" : "生成卡片"}服务，或清空提取要求。</p>}
          </div>
        )}
        <label className="extract-opt">
          <input type="checkbox" checked={skipFunction} onChange={(e) => setSkipFunction(e.target.checked)} /> 跳过常见虚词（le、de、être、avoir…）
        </label>
        <label className="extract-opt">
          <input type="checkbox" checked={extras} onChange={(e) => setExtras(e.target.checked)} disabled={!textReady} /> AI 补全时顺便生成常用搭配和注意点（新词）
        </label>
        {noAi && <p className="wf-hint wf-warn">读照片和 PDF 需要先在「我的 → AI 接口」设置识图服务（OpenAI、Gemini、Anthropic 或 OpenRouter）。</p>}
        <footer className="wf-actions">
          {tab === "text" && (
            <span className="extract-count">
              {text.length.toLocaleString()} / {MAX_TEXT.toLocaleString()} 字符
            </span>
          )}
          <span className="wf-spacer" />
          <button className="btn btn-ghost" onClick={() => analyse(false)} disabled={!hasInput || noAi || filterUnavailable} title="列出生词，自己挑">
            <ScanText size={17} /> 找出生词
          </button>
          <button className="btn btn-primary" onClick={() => analyse(true)} disabled={!hasInput || noAi || !textReady || filterUnavailable} title={textReady ? "AI 补全所有新词的释义、词性和例句，并全部勾选" : "先在「我的 → AI 接口」设置AI 文本服务"}>
            <Sparkles size={17} /> 整套生成
          </button>
        </footer>
        {!textReady && <p className="wf-hint">「整套生成」需要先在「我的 → AI 接口」设置AI 文本服务。</p>}
      </div>
    );
  }

  const count = list.filter((c) => picked.has(c.key)).length;
  const fillable = list.filter((c) => !c.id && (needsFill(c, extras) || !(zh[c.key] ?? c.zh).trim())).length;
  const unverified = list.filter((c) => c.unverified || c.unsure).length;
  const pickable = list.filter((c) => !(c.id && inDeck.has(c.id)));
  return (
    <div className="extract">
      {recoveryBanner}
      <button
        className="link deck-back"
        onClick={() => {
          respelled.current.clear();
          setList(null);
          setRecovery((r) => (r?.kind === "fill" ? null : r));
        }}
      >
        <ArrowLeft size={16} /> 返回修改
      </button>
      {found.length > 0 && <p className="extract-note">{found.join("；")}</p>}
      {unverified > 0 && <p className="extract-warn">有 {unverified} 个词的拼写没法确认（可能是识别出错），默认没有勾选。点词头可以改拼写，或选下面推荐的相近词。</p>}
      {tab === "photo" && photos.length > 0 && (
        <details className="extract-read">
          <summary>原图（对照核对）</summary>
          <div className="extract-originals">
            {photos.map((p) => (
              <a key={p.id} href={p.url} target="_blank" rel="noreferrer">
                <img src={p.url} alt={p.name} />
              </a>
            ))}
          </div>
        </details>
      )}
      {recognized && (
        <details className="extract-read">
          <summary>识别出的文字</summary>
          <p lang="fr">{recognized}</p>
        </details>
      )}
      {list.length === 0 && <p className="deck-empty">没有找到可以加的词。</p>}
      {list.length > 0 && (
        <div className="extract-tools">
          <button className="link" onClick={() => setPicked(new Set(pickable.filter((c) => c.id || (zh[c.key] ?? c.zh).trim()).map((c) => c.key)))}>
            全选
          </button>
          <button className="link" onClick={() => setPicked(new Set())}>
            全不选
          </button>
          <span className="wf-spacer" />
          {textReady && (
            <label className="extract-opt">
              <input type="checkbox" checked={extras} onChange={(e) => setExtras(e.target.checked)} /> 含搭配和注意点
            </label>
          )}
          {fillable > 0 && (
            <button className="btn btn-ghost btn-sm" onClick={fillNow} disabled={!textReady} title={textReady ? "" : "先在「我的 → AI 接口」设置AI 文本服务"}>
              <Sparkles size={15} /> AI 补全（{fillable}）
            </button>
          )}
        </div>
      )}
      {GROUPS.map((g) => {
        const items = list.filter((c) => c.kind === g.kind);
        if (!items.length) return null;
        return (
          <details key={g.kind} className="extract-group" open={g.open}>
            <summary>
              <b>{g.title}</b> <span>{items.length}</span>
              <small>{g.note}</small>
            </summary>
            <ul>
              {items.map((c) => {
                const on = picked.has(c.key);
                const already = !!c.id && inDeck.has(c.id);
                const needZh = !c.id;
                const fix = fixOf(c.flag);
                return (
                  <li key={c.key} className={`extract-item ${on ? "is-on" : ""}`}>
                    <button className={`extract-check ${on ? "is-on" : ""}`} onClick={() => toggle(c.key)} aria-pressed={on} aria-label={`${on ? "不加" : "加入"} ${c.word}`} disabled={already}>
                      {on || already ? <Check size={15} /> : null}
                    </button>
                    <div className="extract-body">
                      <p className="extract-head">
                        {editing === c.key ? (
                          <form
                            className="extract-respell"
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (draft.trim() && draft.trim() !== c.word) void respell(c, draft.trim());
                              else setEditing(null);
                            }}
                          >
                            <input lang="fr" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus spellCheck={false} maxLength={80} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setEditing(null))} />
                            <button className="btn btn-ghost btn-sm">确定</button>
                          </form>
                        ) : c.id ? (
                          <button className="link" onClick={() => openWord(c.id!)} lang="fr">
                            {c.word}
                          </button>
                        ) : (
                          <b lang="fr">{c.word}</b>
                        )}
                        {editing !== c.key && (
                          <button
                            className="icon-btn extract-edit"
                            onClick={() => {
                              setEditing(c.key);
                              setDraft(c.word);
                            }}
                            aria-label={`改拼写 ${c.word}`}
                            title="改拼写"
                          >
                            <Pencil size={13} />
                          </button>
                        )}
                        {c.unsure && <i className="chip chip-warn">照片上看不清</i>}
                        {c.unverified && !c.unsure && <i className="chip chip-warn">拼写未经核实</i>}
                        {c.pos && !c.id && <small>{c.pos}</small>}
                        {c.forms.some((f) => f.toLowerCase() !== c.word.toLowerCase()) && <small lang="fr">原文：{c.forms.slice(0, 3).join("、")}</small>}
                        {c.count > 1 && <small>×{c.count}</small>}
                        {already && <i className="chip chip-mine">已在卡组</i>}
                        {c.id && hiddenSet.has(c.id) && <i className="chip">曾从初始词本删掉</i>}
                        {!needZh && <span className="extract-zh">{c.zh}</span>}
                      </p>
                      {c.id && c.sense !== undefined && <p className="extract-meta">按词表学「{[c.zh, ...(atlas.byId.get(c.id)?.more ?? [])][c.sense]}」这个义项</p>}
                      {c.deckNote && <p className="extract-meta">词表上的释义「{c.deckNote}」和词库不同，会存为这个卡组的备注</p>}
                      {needZh && (
                        <input
                          className="extract-zh-input"
                          value={zh[c.key] ?? ""}
                          onChange={(e) => {
                            const v = e.target.value;
                            setZh((z) => ({ ...z, [c.key]: v }));
                            if (v.trim() && !on) toggle(c.key);
                          }}
                          placeholder={c.given && !/\p{Script=Han}/u.test(c.given) ? `词表释义：${c.given}（可用 AI 补全翻成中文）` : "中文意思（必填才能加入）"}
                          maxLength={300}
                        />
                      )}
                      {c.near && (
                        <p className="extract-warn">
                          词库里有 <b lang="fr">{c.near.word}</b>（{c.near.zh}），{c.near.why}。
                          <button className="link" onClick={() => takeNear(c)}>
                            就是这个词
                          </button>
                        </p>
                      )}
                      {c.suggest && c.suggest.length > 0 && (
                        <p className="extract-warn">
                          可能是：
                          {c.suggest.map((x) => (
                            <button key={x.word} className="link extract-sugg" onClick={() => void respell(c, x.word)}>
                              <span lang="fr">{x.word}</span>（{x.zh}）
                            </button>
                          ))}
                        </p>
                      )}
                      {c.unverified && !c.suggest?.length && !c.flag && <p className="extract-meta">词库和离线词典里都没有相近的词；可以用「AI 补全」让 AI 判断，或点铅笔自己改。</p>}
                      {(c.col?.length || c.tip) && (
                        <p className="extract-meta">
                          {c.col?.length ? `搭配：${c.col.map((x) => x.replace("｜", " ")).join("；")}` : ""}
                          {c.col?.length && c.tip ? " · " : ""}
                          {c.tip ? `注意：${c.tip}` : ""}
                        </p>
                      )}
                      {c.flag && (
                        <p className="extract-warn">
                          {c.flag}
                          {fix && (
                            <>
                              {" "}
                              <button className="link" onClick={() => void respell(c, fix)}>
                                改成 {fix}
                              </button>
                            </>
                          )}
                        </p>
                      )}
                      {c.note && <p className="extract-meta">{c.note}</p>}
                      {c.sentence ? (
                        <p className="extract-ctx">
                          <Context c={c} />
                        </p>
                      ) : c.ex?.[0] ? (
                        <p className="extract-ctx">
                          <span lang="fr">{c.ex[0].fr}</span> {c.ex[0].zh && <small>{c.ex[0].zh}</small>}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </details>
        );
      })}
      <footer className="wf-actions extract-foot">
        <label className="extract-opt">
          <input type="checkbox" checked={withSentence} onChange={(e) => setWithSentence(e.target.checked)} /> 原文句子存为例句（{MAX_SOURCE_SENTENCE} 字符以内的句子）
        </label>
        <span className="wf-spacer" />
        <button className="btn btn-primary" onClick={add} disabled={!count}>
          加入「{deckName}」（{count}）
        </button>
      </footer>
    </div>
  );
}
