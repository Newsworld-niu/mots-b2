/**
 * 添加 / 编辑语法点 (对标 WordForm):
 * - create: a new point of the learner's own ("ug-…"), optionally straight into a grammar set. While the title or
 *   the French name is typed, the 66 built-in points are checked: when the point already exists, one click turns
 *   what was written into 课堂补充 of that point (same review card), or puts that point into the set.
 * - edit: a custom point, every drill kind loaded back losslessly (decompileDrillToDraft).
 * - overlay: notes, examples, wrong/right pairs and drills added to a built-in point.
 * Drills can be left for later (0 drills is fine); the AI can write the lesson or more drills when it is set up.
 *
 * Loaded on demand only (never in the entry bundle).
 */
import { ArrowLeft, Plus, Sparkles, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ready, useAiConfig } from "../../ai/config";
import type { aiJson } from "../../ai/clients";
import { generateDrillsForPoint, generateGrammarDraft, type GrammarPointDraft } from "../../ai/tasks/study-capture";
import { useGrammar } from "../../atlas/grammar";
import { compileDrill, decompileDrillToDraft, type DrillDraft } from "../../lib/drill-compiler";
import { sanitizeRichMarkText } from "../../lib/grammar-marks";
import { GRAMMAR_CATEGORIES, GRAMMAR_CATEGORY_LABEL, type Drill, type GrammarCategory, type GrammarRule, type GrammarTable } from "../../lib/grammar";
import { GRAMMAR_LEVELS, isBuiltinGrammarId, MAX_CUSTOM_DRILLS, MAX_OVERLAY_DRILLS, MAX_OVERLAY_EXAMPLES, MAX_OVERLAY_NOTE_LEN, MAX_OVERLAY_NOTES, MAX_OVERLAY_PITFALLS, type GrammarLevel } from "../../lib/study-items-schema";
import {
  addPointToGrammarDeck,
  appendToGrammarOverlay,
  createCustomGrammarPoint,
  findSimilarGrammarPoints,
  updateCustomGrammarPoint,
} from "../../store/grammar-custom";
import { useStore } from "../../store/store";
import { MarkLegend, RichGrammarText } from "../../pages/grammar/RichGrammar";
import { toast } from "../Toast";
import { lessonToOverlayTexts } from "./convert";
import { DrillEditor, emptyDrillDraft, type TagChoice } from "./DrillEditor";

/* ---------- form state ---------- */

let uidN = 0;
const uid = () => `u${++uidN}`;

interface RuleRow {
  uid: string;
  /** Its place before the edit (edit mode). */
  orig?: number;
  h: string;
  text: string;
  /** One formula per line. */
  formula: string;
  /** One example per line: "French | 中文" (| structure). */
  ex: string;
}
interface TrapRow {
  uid: string;
  orig?: number;
  text: string;
}
interface PitRow {
  uid: string;
  wrong: string;
  right: string;
  why: string;
  tag?: string;
}
interface DrillRow {
  uid: string;
  draft: DrillDraft;
  /** "" (the whole point), "r:<rule uid>" or "t:<trap uid>". */
  tag: string;
}
export interface LessonForm {
  title: string;
  fr: string;
  level: GrammarLevel;
  category: GrammarCategory;
  intro: string;
  motto: string;
  note: string;
  /** One step per line. */
  decide: string;
  rules: RuleRow[];
  traps: TrapRow[];
  pitfalls: PitRow[];
  drills: DrillRow[];
  /** Kept as they were (no table editor). */
  tables?: GrammarTable[];
}
interface OverlayForm {
  notes: { uid: string; text: string }[];
  examples: { uid: string; fr: string; zh: string; note: string }[];
  pitfalls: PitRow[];
  drills: DrillRow[];
}

const emptyRule = (): RuleRow => ({ uid: uid(), h: "", text: "", formula: "", ex: "" });
const emptyPit = (): PitRow => ({ uid: uid(), wrong: "", right: "", why: "" });
const drillRow = (draft: DrillDraft, tag = ""): DrillRow => ({ uid: uid(), draft, tag });

const exLines = (ex: GrammarRule["ex"]) => ex.map(([fr, zh, br]) => [fr, zh, br].filter((x, i) => i === 0 || x).join(" | ")).join("\n");
const parseEx = (s: string): GrammarRule["ex"] =>
  s
    .split("\n")
    .map((l) => l.split("|").map((x) => x.trim()))
    .filter((p) => p[0])
    .map((p) => (p[2] ? [p[0], p[1] ?? "", p[2]] : [p[0], p[1] ?? ""]));
const lines = (s: string) =>
  s
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);

/** A stored point (or an AI draft) as the form edits it; drill tags point at rows. */
export function lessonFromPoint(p: Partial<GrammarPointDraft>, withOrig = false): LessonForm {
  const rules: RuleRow[] = (p.rules ?? []).map((r, i) => ({ uid: uid(), ...(withOrig ? { orig: i } : {}), h: r.h, text: r.text, formula: (r.formula ?? []).join("\n"), ex: exLines(r.ex) }));
  const traps: TrapRow[] = (p.traps ?? []).map((t, i) => ({ uid: uid(), ...(withOrig ? { orig: i } : {}), text: t }));
  const tagOf = (g?: string) => {
    if (!g) return "";
    const n = Number(g.slice(1));
    if (g[0] === "r" && rules[n]) return `r:${rules[n].uid}`;
    if (g[0] === "t" && traps[n]) return `t:${traps[n].uid}`;
    return "";
  };
  return {
    title: p.title ?? "",
    fr: p.fr ?? "",
    level: p.level ?? "B1",
    category: p.category ?? "syntax",
    intro: p.intro ?? "",
    motto: p.motto ?? "",
    note: p.note ?? "",
    decide: (p.decide ?? []).join("\n"),
    rules,
    traps,
    pitfalls: (p.pitfalls ?? []).map((x) => ({ uid: uid(), wrong: x.wrong, right: x.right, why: x.why, ...(x.tag ? { tag: x.tag } : {}) })),
    drills: (p.drills ?? []).map((d) => drillRow(decompileDrillToDraft(d), tagOf(d.g))),
    ...(p.tables?.length ? { tables: p.tables } : {}),
  };
}

const ruleHasContent = (r: RuleRow) => !!(r.h.trim() || r.text.trim() || r.formula.trim() || r.ex.trim());

export interface BuiltLesson {
  point: GrammarPointDraft;
  /** Drills that could not be compiled: their number (from 1) and why. */
  errors: string[];
  ruleMap: (number | null)[];
  trapMap: (number | null)[];
}

/**
 * The form as a point: drill tags are placed at each kept rule / trap's final index (`now`), while `ruleMap` /
 * `trapMap` tell the store where the previously saved rules and traps moved (for `gramTags`, tables and pitfalls).
 */
export function buildLesson(f: LessonForm, origRules = 0, origTraps = 0): BuiltLesson {
  const keptRules = f.rules.filter(ruleHasContent).slice(0, 12);
  const ruleAt = new Map(keptRules.map((r, i) => [r.uid, { now: i, orig: r.orig }]));
  const trapAt = new Map<string, { now: number; orig?: number }>();
  const keptTraps: LessonForm["traps"] = [];
  const seenTrap = new Map<string, number>();
  for (const t of f.traps) {
    const clean = sanitizeRichMarkText(t.text.trim(), 400);
    if (!clean) continue;
    const dup = seenTrap.get(clean);
    if (dup !== undefined) {
      trapAt.set(t.uid, { now: dup, orig: t.orig });
      continue;
    }
    if (keptTraps.length >= 12) continue;
    const idx = keptTraps.length;
    seenTrap.set(clean, idx);
    keptTraps.push({ ...t, text: clean });
    trapAt.set(t.uid, { now: idx, orig: t.orig });
  }
  const ruleMap: (number | null)[] = Array.from({ length: origRules }, () => null);
  const trapMap: (number | null)[] = Array.from({ length: origTraps }, () => null);
  keptRules.forEach((r, i) => r.orig !== undefined && r.orig < origRules && (ruleMap[r.orig] = i));
  for (const [, v] of trapAt) if (v.orig !== undefined && v.orig < origTraps && trapMap[v.orig] === null) trapMap[v.orig] = v.now;
  const tagFor = (tag: string): string | undefined => {
    const [kind, id] = [tag.slice(0, 1), tag.slice(2)];
    const at = kind === "r" ? ruleAt.get(id) : kind === "t" ? trapAt.get(id) : undefined;
    if (!at) return undefined;
    return `${kind}${at.now}`;
  };
  const drills: Drill[] = [];
  const errors: string[] = [];
  f.drills.forEach((row, i) => {
    const g = tagFor(row.tag);
    const { g: _g, ...rest } = row.draft;
    void _g;
    const r = compileDrill({ ...rest, ...(g ? { g } : {}) } as DrillDraft);
    if (r.ok) drills.push(r.value);
    else errors.push(`第 ${i + 1} 题：${r.error}`);
  });
  const point: GrammarPointDraft = {
    title: f.title.trim(),
    fr: f.fr.trim(),
    level: f.level,
    category: f.category,
    intro: f.intro.trim(),
    rules: keptRules.map((r, i) => {
      const formula = lines(r.formula);
      return { h: r.h.trim() || `规则 ${i + 1}`, text: r.text.trim(), ...(formula.length ? { formula } : {}), ex: parseEx(r.ex) };
    }),
    traps: keptTraps.map((t) => t.text),
    drills,
    motto: f.motto.trim(),
    note: f.note.trim(),
    decide: lines(f.decide),
    tables: f.tables ?? [],
    pitfalls: f.pitfalls
      .filter((x) => x.wrong.trim() && x.right.trim())
      .map((x) => ({ wrong: x.wrong.trim(), right: x.right.trim(), why: x.why.trim(), ...(x.tag ? { tag: x.tag } : {}) })),
  };
  return { point, errors, ruleMap, trapMap };
}

/** What a lesson becomes when it is added to a built-in point instead (drills keep their drafts, untagged). */
function lessonToOverlayForm(f: LessonForm): OverlayForm {
  const built = buildLesson({ ...f, drills: [] });
  const t = lessonToOverlayTexts(built.point);
  return {
    notes: t.notes.map((text) => ({ uid: uid(), text })),
    examples: t.examples.map((e) => ({ uid: uid(), fr: e.fr, zh: e.zh ?? "", note: "" })),
    pitfalls: t.pitfalls.map((x) => ({ uid: uid(), wrong: x.wrong, right: x.right, why: x.why ?? "" })),
    drills: f.drills.slice(0, MAX_OVERLAY_DRILLS).map((d) => ({ ...d, tag: "" })),
  };
}

const emptyOverlay = (): OverlayForm => ({ notes: [{ uid: uid(), text: "" }], examples: [], pitfalls: [], drills: [] });

/** Keep what the learner wrote; take from the AI only what is still empty, and add its drills. */
function mergeAiLesson(f: LessonForm, ai: GrammarPointDraft): LessonForm {
  const fromAi = lessonFromPoint(ai);
  const takeRules = !f.rules.some(ruleHasContent);
  const takeTraps = !f.traps.some((t) => t.text.trim());
  const rules = takeRules ? fromAi.rules : f.rules;
  const traps = takeTraps ? fromAi.traps : f.traps;
  const keep = new Set([...rules.map((r) => `r:${r.uid}`), ...traps.map((t) => `t:${t.uid}`)]);
  return {
    ...f,
    title: f.title.trim() ? f.title : fromAi.title,
    fr: f.fr.trim() ? f.fr : fromAi.fr,
    level: f.title.trim() || f.fr.trim() ? f.level : fromAi.level,
    category: f.title.trim() || f.fr.trim() ? f.category : fromAi.category,
    intro: f.intro.trim() ? f.intro : fromAi.intro,
    motto: f.motto.trim() ? f.motto : fromAi.motto,
    decide: f.decide.trim() ? f.decide : fromAi.decide,
    note: f.note,
    rules,
    traps,
    pitfalls: f.pitfalls.some((x) => x.wrong.trim()) ? f.pitfalls : fromAi.pitfalls,
    tables: f.tables?.length ? f.tables : fromAi.tables,
    drills: [...f.drills, ...fromAi.drills.map((d) => ({ ...d, tag: keep.has(d.tag) ? d.tag : "" }))].slice(0, MAX_CUSTOM_DRILLS),
  };
}

/* ---------- the form ---------- */

export type GrammarFormProps = { onDone: (id: string | null) => void; deps?: { request?: typeof aiJson } } & (
  | { mode: "create"; deckId?: string; initialTitle?: string; initialDraft?: GrammarPointDraft }
  | { mode: "edit"; id: string }
  | { mode: "overlay"; pointId: string }
);

export function GrammarForm(props: GrammarFormProps) {
  const ai = useAiConfig();
  const { data } = useGrammar();
  const request = props.deps?.request;
  const editId = props.mode === "edit" ? props.id : "";
  const custom = useStore((s) => (editId ? s.progress.customGrammar?.[editId] : undefined));
  const deckId = props.mode === "create" ? props.deckId : undefined;
  const deck = useStore((s) => (deckId ? s.progress.grammarDecks?.find((d) => d.id === deckId) : undefined));
  const [mode, setMode] = useState<"create" | "edit" | "overlay">(props.mode);
  const [pointId, setPointId] = useState(props.mode === "overlay" ? props.pointId : "");
  /** The create form a switch to 课堂补充 came from (to switch back). */
  const [fromCreate, setFromCreate] = useState(false);
  const [lesson, setLesson] = useState<LessonForm>(() =>
    props.mode === "edit" && custom
      ? lessonFromPoint(custom, true)
      : props.mode === "create" && props.initialDraft
        ? lessonFromPoint(props.initialDraft)
        : { ...lessonFromPoint({}), title: props.mode === "create" ? props.initialTitle ?? "" : "", rules: [emptyRule()] },
  );
  const [overlay, setOverlay] = useState<OverlayForm>(emptyOverlay);
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState<"" | "lesson" | "drills">("");
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const origRules = custom?.rules.length ?? 0;
  const origTraps = custom?.traps.length ?? 0;

  const target = pointId ? data?.points.find((p) => p.id === pointId) : undefined;
  const similar = useMemo(
    () => (mode === "create" && data && (lesson.title.trim().length >= 2 || lesson.fr.trim().length >= 3) ? findSimilarGrammarPoints({ title: lesson.title, fr: lesson.fr }, data.points) : []),
    [mode, data, lesson.title, lesson.fr],
  );
  const builtinHits = similar.filter((s) => s.builtin);
  const customHits = similar.filter((s) => !s.builtin);

  const setL = (patch: Partial<LessonForm>) => setLesson((f) => ({ ...f, ...patch }));
  const setO = (patch: Partial<OverlayForm>) => setOverlay((f) => ({ ...f, ...patch }));
  const drills = mode === "overlay" ? overlay.drills : lesson.drills;
  const setDrills = (fn: (d: DrillRow[]) => DrillRow[]) => (mode === "overlay" ? setOverlay((f) => ({ ...f, drills: fn(f.drills) })) : setLesson((f) => ({ ...f, drills: fn(f.drills) })));
  const drillCap = mode === "overlay" ? MAX_OVERLAY_DRILLS : MAX_CUSTOM_DRILLS;

  const tagChoices: TagChoice[] =
    mode === "overlay"
      ? []
      : [
          ...lesson.rules.filter(ruleHasContent).map((r, i) => ({ value: `r:${r.uid}`, label: `规则 ${String(i + 1).padStart(2, "0")} · ${r.h.trim() || r.text.trim().slice(0, 16)}` })),
          ...lesson.traps.filter((t) => t.text.trim()).map((t, i) => ({ value: `t:${t.uid}`, label: `易错 ${String(i + 1).padStart(2, "0")} · ${t.text.trim().slice(0, 16)}` })),
        ];

  const toOverlay = (id: string) => {
    setOverlay(lessonToOverlayForm(lesson));
    setPointId(id);
    setFromCreate(true);
    setMode("overlay");
    setErrors([]);
  };
  const backToCreate = () => {
    setMode("create");
    setPointId("");
    setFromCreate(false);
    setErrors([]);
  };

  /* AI */
  const runAi = async (what: "lesson" | "drills") => {
    job.current?.abort();
    const c = new AbortController();
    job.current = c;
    setBusy(what);
    try {
      if (what === "lesson") {
        const topic = [lesson.title.trim(), lesson.fr.trim()].filter(Boolean).join(" · ") || lesson.intro.trim().slice(0, 200);
        if (!topic) return void toast("先写语法点的标题或法语名称", "warn");
        const hint = lesson.intro.trim() ? `The learner's own notes (keep them in spirit): ${lesson.intro.trim().slice(0, 600)}` : undefined;
        const r = await generateGrammarDraft(topic, { request, signal: c.signal, hint });
        if (c.signal.aborted) return;
        if (!r) return void toast("AI 没有写出这个语法点，再试一次", "warn");
        setLesson((f) => mergeAiLesson(f, r.point));
        toast(r.drillErrors.length ? `已补全；AI 写的 ${r.drillErrors.length} 道题格式不对，已略过` : "已补全讲义和练习题", r.drillErrors.length ? "warn" : "ok");
        return;
      }
      const src =
        mode === "overlay" && target
          ? { title: target.title, fr: target.fr, intro: target.intro, rules: target.rules.map((r) => ({ h: r.h, text: r.text })), traps: target.traps }
          : (() => {
              const b = buildLesson({ ...lesson, drills: [] });
              return { title: b.point.title || lesson.fr, fr: b.point.fr, intro: b.point.intro, rules: b.point.rules.map((r) => ({ h: r.h, text: r.text })), traps: b.point.traps };
            })();
      if (!src.title.trim()) return void toast("先写语法点的标题", "warn");
      const avoid = drills.map((d) => ("marked" in d.draft ? d.draft.marked : "sentence" in d.draft ? d.draft.sentence : "wrong" in d.draft ? d.draft.wrong : d.draft.q)).filter(Boolean);
      const r = await generateDrillsForPoint(src, { request, signal: c.signal, count: 6, avoid });
      if (c.signal.aborted) return;
      const kept = lesson.rules.filter(ruleHasContent);
      const keptTraps = lesson.traps.filter((t) => t.text.trim());
      const rows = r.drills.map((d) => {
        const n = d.g ? Number(d.g.slice(1)) : -1;
        const tag = mode === "overlay" || !d.g ? "" : d.g[0] === "r" && kept[n] ? `r:${kept[n].uid}` : d.g[0] === "t" && keptTraps[n] ? `t:${keptTraps[n].uid}` : "";
        return drillRow(decompileDrillToDraft(d), tag);
      });
      if (!rows.length) return void toast("AI 没有写出可用的题，再试一次", "warn");
      setDrills((l) => [...l, ...rows].slice(0, drillCap));
      toast(`已增补 ${rows.length} 道题${r.errors.length ? `（${r.errors.length} 道格式不对，已略过）` : ""}`, "ok");
    } catch (e) {
      if (!c.signal.aborted) toast((e as Error).message || "AI 出错了", "warn");
    } finally {
      if (job.current === c) {
        job.current = null;
        setBusy("");
      }
    }
  };

  /* save */
  const save = (e: React.FormEvent) => {
    e.preventDefault();
    if (mode === "overlay") {
      if (!isBuiltinGrammarId(pointId)) return;
      const compiled: Drill[] = [];
      const errs: string[] = [];
      overlay.drills.forEach((d, i) => {
        const { g: _g, ...rest } = d.draft;
        void _g;
        const r = compileDrill(rest as DrillDraft);
        if (r.ok) compiled.push(r.value);
        else errs.push(`第 ${i + 1} 题：${r.error}`);
      });
      setErrors(errs);
      if (errs.length) return;
      const r = appendToGrammarOverlay(pointId, {
        notes: overlay.notes.map((n) => n.text.trim()).filter(Boolean),
        examples: overlay.examples.filter((x) => x.fr.trim()).map((x) => ({ fr: x.fr.trim(), zh: x.zh.trim(), ...(x.note.trim() ? { note: x.note.trim() } : {}) })),
        pitfalls: overlay.pitfalls.filter((x) => x.wrong.trim() && x.right.trim()).map((x) => ({ wrong: x.wrong.trim(), right: x.right.trim(), why: x.why.trim() })),
        drills: compiled,
      });
      if (!r.ok) return void toast(r.error, "warn");
      if (!r.value.added) return void toast(r.value.skipped ? "这些内容已经补充过了" : "还没有写要补充的内容", "warn");
      if (fromCreate && deckId) addPointToGrammarDeck(deckId, pointId);
      toast(`已追加到「${target?.title ?? pointId}」：${r.value.added} 条${r.value.skipped ? `（${r.value.skipped} 条重复或超出上限，已略过）` : ""}`, "ok");
      props.onDone(pointId);
      return;
    }
    const built = buildLesson(lesson, origRules, origTraps);
    setErrors(built.errors);
    if (!built.point.title) return void toast("要写出语法点的标题", "warn");
    if (built.errors.length) return;
    if (mode === "edit") {
      const r = updateCustomGrammarPoint(editId, built.point, { ruleMap: built.ruleMap, trapMap: built.trapMap, drillsPreMapped: true });
      if (!r.ok) return void toast(r.error, "warn");
      toast("已保存", "ok");
      props.onDone(editId);
      return;
    }
    const r = createCustomGrammarPoint(built.point, deckId ? { deckId } : undefined);
    if (!r.ok) return void toast(r.error, "warn");
    toast(deck ? `已添加到「${deck.name}」` : built.point.drills.length ? "已添加语法点" : "已添加语法点（还没有题目，之后可以再补）", "ok");
    props.onDone(r.value);
  };

  if (props.mode === "edit" && !custom) return <p className="wf-empty">这个语法点已经删除了。</p>;
  if (mode === "overlay" && !isBuiltinGrammarId(pointId)) return <p className="wf-empty">只能给内置语法点添加课堂补充。</p>;
  const textReady = ready.text(ai);

  const drillList = (
    <div className="wf-field gf-drills">
      <span>
        练习题 <small className="wf-hint">（{drills.length} 题{mode !== "overlay" ? "，可以先不写，之后再补" : "，和这个语法点原有的题一起练"}）</small>
      </span>
      {drills.map((d, i) => (
        <DrillEditor
          key={d.uid}
          index={i}
          draft={d.draft}
          onChange={(draft) => setDrills((l) => l.map((x) => (x.uid === d.uid ? { ...x, draft } : x)))}
          onRemove={() => setDrills((l) => l.filter((x) => x.uid !== d.uid))}
          tag={d.tag}
          tags={tagChoices}
          onTag={(tag) => setDrills((l) => l.map((x) => (x.uid === d.uid ? { ...x, tag } : x)))}
        />
      ))}
      <div className="gf-add-row">
        {drills.length < drillCap && (
          <button type="button" className="link" onClick={() => setDrills((l) => [...l, drillRow(emptyDrillDraft("c"))])}>
            <Plus size={14} /> 手动添加一道题
          </button>
        )}
        {textReady && (
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void runAi("drills")} disabled={!!busy}>
            <Sparkles size={15} /> {busy === "drills" ? "AI 出题中…" : "✨ AI 增补练习题"}
          </button>
        )}
      </div>
    </div>
  );

  const pitfallRows = (list: PitRow[], onList: (l: PitRow[]) => void, cap: number) => (
    <div className="wf-field">
      <span>正误对比</span>
      {list.map((x, i) => (
        <div key={x.uid} className="gf-pit">
          <input lang="fr" value={x.wrong} onChange={(e) => onList(list.map((y) => (y.uid === x.uid ? { ...y, wrong: e.target.value } : y)))} placeholder="✗ 错的说法" maxLength={300} aria-label={`第 ${i + 1} 组错句`} spellCheck={false} />
          <input lang="fr" value={x.right} onChange={(e) => onList(list.map((y) => (y.uid === x.uid ? { ...y, right: e.target.value } : y)))} placeholder="✓ 对的说法" maxLength={300} aria-label={`第 ${i + 1} 组正句`} spellCheck={false} />
          <input value={x.why} onChange={(e) => onList(list.map((y) => (y.uid === x.uid ? { ...y, why: e.target.value } : y)))} placeholder="为什么（可不填）" maxLength={400} aria-label={`第 ${i + 1} 组说明`} />
          <button type="button" className="icon-btn" onClick={() => onList(list.filter((y) => y.uid !== x.uid))} aria-label={`删除第 ${i + 1} 组正误对比`}>
            <Trash2 size={16} />
          </button>
        </div>
      ))}
      {list.length < cap && (
        <button type="button" className="link" onClick={() => onList([...list, emptyPit()])}>
          <Plus size={14} /> 加一组正误对比
        </button>
      )}
    </div>
  );

  const footer = (
    <>
      {errors.length > 0 && (
        <div className="wf-hint wf-warn gf-errors" role="alert">
          这些题还不能保存：
          <ul>
            {errors.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </div>
      )}
      <footer className="wf-actions">
        <span className="wf-spacer" />
        <button type="button" className="btn btn-ghost" onClick={() => props.onDone(null)}>
          取消
        </button>
        <button type="submit" className="btn btn-primary">
          {mode === "overlay" ? "追加课堂补充" : mode === "edit" ? "保存" : deck ? `添加到「${deck.name}」` : "添加语法点"}
        </button>
      </footer>
    </>
  );

  if (mode === "overlay") {
    return (
      <form className="word-form gram-form" onSubmit={save} aria-label="课堂补充">
        {fromCreate && (
          <button type="button" className="link deck-back" onClick={backToCreate}>
            <ArrowLeft size={16} /> 改回新建独立语法点
          </button>
        )}
        <div className="wf-same gf-target" role="status">
          <p>
            追加到内置语法点「<b>{target?.title ?? pointId}</b>」：笔记、例句和题目都显示在它的「我的课堂补充」里，题目和原有题目一起练，共用同一份复习进度。
          </p>
          {(target?.user?.overlay && (
            <p className="wf-hint">
              已有补充：笔记 {target.user.overlay.notes?.length ?? 0} · 例句 {target.user.overlay.examples?.length ?? 0} · 正误 {target.user.overlay.pitfalls?.length ?? 0} · 题目 {target.user.overlay.drills?.length ?? 0}
            </p>
          )) ||
            null}
        </div>
        <div className="wf-field">
          <span>课堂笔记</span>
          {overlay.notes.map((n, i) => (
            <div key={n.uid} className="gf-note">
              <textarea value={n.text} onChange={(e) => setO({ notes: overlay.notes.map((x) => (x.uid === n.uid ? { ...x, text: e.target.value } : x)) })} rows={3} maxLength={MAX_OVERLAY_NOTE_LEN} placeholder="老师讲的要点、自己的总结……（可以用 {v:…} 等标记高亮）" aria-label={`第 ${i + 1} 条笔记`} />
              <button type="button" className="icon-btn" onClick={() => setO({ notes: overlay.notes.filter((x) => x.uid !== n.uid) })} aria-label={`删除第 ${i + 1} 条笔记`}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          {overlay.notes.length < MAX_OVERLAY_NOTES && (
            <button type="button" className="link" onClick={() => setO({ notes: [...overlay.notes, { uid: uid(), text: "" }] })}>
              <Plus size={14} /> 再加一条笔记
            </button>
          )}
        </div>
        <div className="wf-field">
          <span>补充例句</span>
          {overlay.examples.map((x, i) => (
            <div key={x.uid} className="gf-pit">
              <input lang="fr" value={x.fr} onChange={(e) => setO({ examples: overlay.examples.map((y) => (y.uid === x.uid ? { ...y, fr: e.target.value } : y)) })} placeholder="法语例句" maxLength={400} aria-label={`第 ${i + 1} 条例句`} spellCheck={false} />
              <input value={x.zh} onChange={(e) => setO({ examples: overlay.examples.map((y) => (y.uid === x.uid ? { ...y, zh: e.target.value } : y)) })} placeholder="中文" maxLength={400} aria-label={`第 ${i + 1} 条例句中文`} />
              <input value={x.note} onChange={(e) => setO({ examples: overlay.examples.map((y) => (y.uid === x.uid ? { ...y, note: e.target.value } : y)) })} placeholder="备注（可不填）" maxLength={300} aria-label={`第 ${i + 1} 条例句备注`} />
              <button type="button" className="icon-btn" onClick={() => setO({ examples: overlay.examples.filter((y) => y.uid !== x.uid) })} aria-label={`删除第 ${i + 1} 条例句`}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
          {overlay.examples.length < MAX_OVERLAY_EXAMPLES && (
            <button type="button" className="link" onClick={() => setO({ examples: [...overlay.examples, { uid: uid(), fr: "", zh: "", note: "" }] })}>
              <Plus size={14} /> 加一条例句
            </button>
          )}
        </div>
        {pitfallRows(overlay.pitfalls, (pitfalls) => setO({ pitfalls }), MAX_OVERLAY_PITFALLS)}
        {drillList}
        {footer}
      </form>
    );
  }

  return (
    <form className="word-form gram-form" onSubmit={save} aria-label={mode === "edit" ? "编辑语法点" : "添加语法点"}>
      {textReady && (
        <div className="wf-all-ai">
          <button type="button" className="btn btn-primary" onClick={() => void runAi("lesson")} disabled={!!busy}>
            <Sparkles size={16} />
            {busy === "lesson" ? "AI 正在写…" : "✨ AI 一键生成/补全"}
          </button>
          <p className="wf-hint">按标题或法语名称写讲义、规则、易错点和练习题；已经写的内容会保留。</p>
        </div>
      )}
      <div className="wf-row">
        <label className="wf-field">
          <span>标题 *</span>
          <input value={lesson.title} onChange={(e) => setL({ title: e.target.value })} placeholder="例如 虚拟式的用法" maxLength={80} aria-label="语法点标题" autoFocus={!lesson.title} />
        </label>
        <label className="wf-field">
          <span>法语名称</span>
          <input lang="fr" value={lesson.fr} onChange={(e) => setL({ fr: e.target.value })} placeholder="le subjonctif" maxLength={120} aria-label="法语名称" spellCheck={false} />
        </label>
      </div>
      {builtinHits.length > 0 && (
        <div className="wf-same gf-same" role="status">
          <p>内置的 66 个语法点里已经有相近的：把内容追加进去，就和它共用讲义与复习进度。</p>
          <ul>
            {builtinHits.slice(0, 3).map((s) => {
              const inDeck = deck?.points.includes(s.id);
              return (
                <li key={s.id}>
                  <a className="link" href={`#/grammar?p=${s.id}`} onClick={() => props.onDone(null)}>
                    {s.title}
                  </a>
                  <small lang="fr">{s.fr}</small>
                  <button type="button" className="btn btn-primary btn-sm" onClick={() => toOverlay(s.id)}>
                    改为追加到内置点「{s.title}」（共用复习进度）
                  </button>
                  {deckId && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={inDeck}
                      onClick={() => {
                        const r = addPointToGrammarDeck(deckId, s.id);
                        if (!r.ok) return void toast(r.error, "warn");
                        toast(`已把「${s.title}」加入「${deck?.name ?? "语法集"}」`, "ok");
                        props.onDone(s.id);
                      }}
                    >
                      {inDeck ? "已在这个语法集里" : `直接把「${s.title}」加入当前语法集`}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {customHits.length > 0 && (
        <p className="wf-hint gf-same-custom">
          你自己也建过相近的：
          {customHits.slice(0, 3).map((s, i) => (
            <span key={s.id}>
              {i > 0 && "、"}
              <a className="link" href={`#/grammar?p=${s.id}`} onClick={() => props.onDone(null)}>
                {s.title}
              </a>
            </span>
          ))}
        </p>
      )}
      <div className="wf-row">
        <label className="wf-field">
          <span>等级</span>
          <select value={lesson.level} onChange={(e) => setL({ level: e.target.value as GrammarLevel })} aria-label="等级">
            {GRAMMAR_LEVELS.map((lv) => (
              <option key={lv} value={lv}>
                {lv}
              </option>
            ))}
          </select>
        </label>
        <label className="wf-field">
          <span>专题</span>
          <select value={lesson.category} onChange={(e) => setL({ category: e.target.value as GrammarCategory })} aria-label="专题">
            {GRAMMAR_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {GRAMMAR_CATEGORY_LABEL[c]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <label className="wf-field">
        <span>讲义 / 说明</span>
        <textarea value={lesson.intro} onChange={(e) => setL({ intro: e.target.value })} rows={4} maxLength={2000} placeholder="这个语法点讲什么、什么时候用。可以用 {v:…} 动词、{p:…} 介词、{c:…} 代词、{a:…} 配合、{k:…} 引导词标出结构。" aria-label="讲义" />
      </label>
      <label className="wf-field">
        <span>口诀（可不填）</span>
        <input value={lesson.motto} onChange={(e) => setL({ motto: e.target.value })} maxLength={200} aria-label="口诀" />
      </label>
      <div className="wf-field">
        <span>规则</span>
        {lesson.rules.map((r, i) => (
          <fieldset key={r.uid} className="gf-rule" aria-label={`规则 ${i + 1}`}>
            <div className="gf-rule-head">
              <b className="gf-drill-num">{i + 1}</b>
              <input value={r.h} onChange={(e) => setL({ rules: lesson.rules.map((x) => (x.uid === r.uid ? { ...x, h: e.target.value } : x)) })} placeholder="规则小标题，例如 表达意愿、情感之后用虚拟式" maxLength={120} aria-label={`规则 ${i + 1} 标题`} />
              <button type="button" className="icon-btn" onClick={() => setL({ rules: lesson.rules.filter((x) => x.uid !== r.uid) })} aria-label={`删除规则 ${i + 1}`}>
                <Trash2 size={16} />
              </button>
            </div>
            <textarea value={r.text} onChange={(e) => setL({ rules: lesson.rules.map((x) => (x.uid === r.uid ? { ...x, text: e.target.value } : x)) })} rows={2} maxLength={1500} placeholder="说明" aria-label={`规则 ${i + 1} 说明`} />
            <textarea lang="fr" value={r.formula} onChange={(e) => setL({ rules: lesson.rules.map((x) => (x.uid === r.uid ? { ...x, formula: e.target.value } : x)) })} rows={1} maxLength={1200} placeholder="公式，一行一个：vouloir que + {v:subjonctif}" aria-label={`规则 ${i + 1} 公式`} spellCheck={false} />
            <textarea lang="fr" value={r.ex} onChange={(e) => setL({ rules: lesson.rules.map((x) => (x.uid === r.uid ? { ...x, ex: e.target.value } : x)) })} rows={2} maxLength={2400} placeholder="例句，一行一句：Je veux que tu viennes. | 我希望你来。" aria-label={`规则 ${i + 1} 例句`} spellCheck={false} />
          </fieldset>
        ))}
        {lesson.rules.length < 12 && (
          <button type="button" className="link" onClick={() => setL({ rules: [...lesson.rules, emptyRule()] })}>
            <Plus size={14} /> 再加一条规则
          </button>
        )}
      </div>
      <div className="wf-field">
        <span>易错点</span>
        {lesson.traps.map((t, i) => (
          <div key={t.uid} className="gf-note">
            <input value={t.text} onChange={(e) => setL({ traps: lesson.traps.map((x) => (x.uid === t.uid ? { ...x, text: e.target.value } : x)) })} maxLength={400} placeholder="一行写一个常见错误" aria-label={`易错点 ${i + 1}`} />
            <button type="button" className="icon-btn" onClick={() => setL({ traps: lesson.traps.filter((x) => x.uid !== t.uid) })} aria-label={`删除易错点 ${i + 1}`}>
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        {lesson.traps.length < 12 && (
          <button type="button" className="link" onClick={() => setL({ traps: [...lesson.traps, { uid: uid(), text: "" }] })}>
            <Plus size={14} /> 加一个易错点
          </button>
        )}
      </div>
      {pitfallRows(lesson.pitfalls, (pitfalls) => setL({ pitfalls }), 12)}
      <label className="wf-field">
        <span>判断顺序（一行一步，可不填）</span>
        <textarea value={lesson.decide} onChange={(e) => setL({ decide: e.target.value })} rows={2} maxLength={2000} placeholder="主句表达意愿吗？ → 用虚拟式" aria-label="判断顺序" />
      </label>
      <label className="wf-field">
        <span>我的笔记（可不填）</span>
        <textarea value={lesson.note} onChange={(e) => setL({ note: e.target.value })} rows={2} maxLength={2000} placeholder="课上老师的补充、在哪一课学的……" aria-label="我的笔记" />
      </label>
      {(lesson.intro.trim() || lesson.motto.trim() || lesson.rules.some(ruleHasContent)) && (
        <details className="gf-preview">
          <summary>预览讲义（五色结构高亮）</summary>
          <MarkLegend />
          {lesson.intro.trim() && (
            <p className="gram-rule-text">
              <RichGrammarText text={lesson.intro} />
            </p>
          )}
          {lesson.motto.trim() && (
            <p className="gram-motto">
              <RichGrammarText text={lesson.motto} />
            </p>
          )}
          {lesson.rules.filter(ruleHasContent).map((r, i) => (
            <div key={r.uid} className="gf-preview-rule">
              <b>
                {i + 1}. <RichGrammarText text={r.h} />
              </b>
              {r.text.trim() && (
                <p>
                  <RichGrammarText text={r.text} />
                </p>
              )}
              {lines(r.formula).map((f) => (
                <p key={f} className="gram-formula" lang="fr">
                  <RichGrammarText text={f} />
                </p>
              ))}
            </div>
          ))}
        </details>
      )}
      {drillList}
      {footer}
      {mode === "edit" && <p className="wf-hint">删改规则或易错点后，题目和细分掌握度会跟着移到新的位置。</p>}
    </form>
  );
}
