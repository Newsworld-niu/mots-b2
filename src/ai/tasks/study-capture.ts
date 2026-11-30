/**
 * 讲义采集: turn lesson handouts (photos, scans, PDF pages, pasted text) and topics into the learner's own grammar points,
 * 课堂补充 for built-in points and expression cards.
 *
 * 1. recognizeStudyMaterial reads each page once ("study_material_page": headings, rules, formulas, tables, bilingual
 *    notes, ✗/✓ pairs, idiomatic expressions), one request per page through the shared attachment pool.
 * 2. Adapters (grammar, expr) extract drafts from those transcripts; grammar and expressions picked together share the
 *    same transcripts, so each page is read by the vision model once. Results are cached by page
 *    (`${protocol}:${itemId}`), so a pass cut short (429, a failed page) continues where it stopped.
 * 3. The AI writes drills the human way (`[gap]` sentences, wrong → right pairs); lib/drill-compiler.ts turns them
 *    into stored drills deterministically and rejects what it cannot place exactly.
 *
 * Loaded on demand by the capture panel only (never by the entry bundle).
 */
import { compileDrill, type DrillDraft } from "../../lib/drill-compiler";
import { splitImageAttachmentHalves } from "../../lib/files";
import type { Drill, GrammarCategory } from "../../lib/grammar";
import {
  BUILTIN_GRAMMAR_IDS,
  EXPR_GROUP_IDS,
  GRAMMAR_CATEGORY_IDS,
  GRAMMAR_LEVELS,
  exprGapError,
  normDrillText,
  sanitizeCustomExpression,
  sanitizeCustomGrammarPoint,
  type CustomExpression,
  type CustomGrammarPoint,
  type ExprGroupId,
} from "../../lib/study-items-schema";
import { aiJson } from "../clients";
import {
  isAbortError,
  isRateLimited,
  isRetryableVisionError,
  isTruncationVisionError,
  runAttachmentRecognition,
  type AttachmentFailure,
  type AttachmentItem,
  type AttachmentPoolOptions,
} from "./attachment-pool";
import { str } from "./shared";

type Request = typeof aiJson;
const strList = { type: "array", items: str };

/* ---------- 1. page transcripts ---------- */

export const STUDY_BLOCK_TYPES = ["heading", "paragraph", "rule", "formula", "table", "example", "pair", "expression", "note"] as const;
export type StudyBlockType = (typeof STUDY_BLOCK_TYPES)[number];

export interface StudyBlock {
  type: StudyBlockType;
  /** French text as printed (a heading, a rule, a formula, an example, an expression …). */
  text: string;
  /** Chinese printed or handwritten with it, or "". */
  zh: string;
  /** ✗ sentence of a pair, or "". */
  wrong: string;
  /** ✓ sentence of a pair, or "". */
  right: string;
  /** Table cells, row by row (the first row is the header when the table has one). */
  rows: string[][];
}

export interface StudyPage {
  title: string;
  blocks: StudyBlock[];
  /** Words that could not be read with confidence, as transcribed. */
  unsure: string[];
}

const PAGE_SCHEMA = {
  type: "object",
  properties: {
    title: str,
    blocks: {
      type: "array",
      items: {
        type: "object",
        properties: {
          type: { type: "string", enum: [...STUDY_BLOCK_TYPES] },
          text: str,
          zh: str,
          wrong: str,
          right: str,
          rows: { type: "array", items: strList },
        },
        required: ["type", "text", "zh", "wrong", "right", "rows"],
        additionalProperties: false,
      },
    },
    unsure: strList,
  },
  required: ["title", "blocks", "unsure"],
  additionalProperties: false,
};

const PAGE_SYSTEM = `You read photos, scans and PDF pages of French lessons (grammar handouts, course notes, textbook pages, a teacher's board) for a Chinese learner who wants to keep them as study notes. Transcribe; never translate, correct, complete or add anything that is not on the page.

Return the page as blocks in reading order:
- "heading": a title or subtitle (put the page's main title in "title" as well).
- "rule": a grammar rule or explanation, in the words of the page.
- "formula": a structure such as "ne + verbe + pas", "si + imparfait → conditionnel", "avoir / être + participe passé", kept with its symbols (+ → / ( ) …).
- "table": a conjugation or comparison table: one array of cells per row in "rows" (header row first), "text" = its caption or "".
- "example": an example sentence ("text"), with the translation printed or handwritten next to it in "zh".
- "pair": a wrong / right comparison (✗ / ✓, crossed out / corrected, "pas: … mais: …"): "wrong" and "right", "text" = the explanation if any.
- "expression": an idiomatic expression, connector, collocation or set phrase taught on the page ("text"), its meaning in "zh".
- "note": a remark, a warning (attention !, ⚠), an exception or a handwritten annotation.
- "paragraph": any other running text.
Keep every accent and the apostrophes. Chinese annotations go in "zh" of the block they explain; a block with only Chinese keeps it in "zh" with "text" empty. Leave "zh", "wrong", "right" empty and "rows" [] when they do not apply. Skip page numbers, running headers, exercise numbering, blank fill-in lines (____) and decorative clutter; never repeat the same block.

When letters are hard to read, give your best reading and list those words in "unsure" exactly as transcribed. Never silently replace an unreadable word with another that merely fits the context.`;

const cell = (v: unknown, max: number) => (typeof v === "string" ? v.normalize("NFC").trim().slice(0, max) : "");

/** A transcript from the AI, made safe (unknown block types become paragraphs, empty blocks go). */
export function normalizeStudyPage(raw: unknown): StudyPage {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const blocks: StudyBlock[] = [];
  for (const b of Array.isArray(r.blocks) ? r.blocks : []) {
    if (!b || typeof b !== "object") continue;
    const x = b as Record<string, unknown>;
    const block: StudyBlock = {
      type: (STUDY_BLOCK_TYPES as readonly string[]).includes(x.type as string) ? (x.type as StudyBlockType) : "paragraph",
      text: cell(x.text, 2000),
      zh: cell(x.zh, 1000),
      wrong: cell(x.wrong, 400),
      right: cell(x.right, 400),
      rows: Array.isArray(x.rows)
        ? x.rows
            .filter(Array.isArray)
            .slice(0, 40)
            .map((row) => (row as unknown[]).slice(0, 10).map((c) => cell(c, 200)))
        : [],
    };
    if (block.text || block.zh || block.wrong || block.right || block.rows.some((row) => row.some(Boolean))) blocks.push(block);
    if (blocks.length >= 200) break;
  }
  return {
    title: cell(r.title, 200),
    blocks,
    unsure: Array.isArray(r.unsure) ? r.unsure.map((w) => cell(w, 80)).filter(Boolean).slice(0, 100) : [],
  };
}

/** A transcript as plain text for the extraction prompts (and for the learner to check). */
export function studyPageText(page: StudyPage): string {
  const out: string[] = [];
  if (page.title) out.push(`# ${page.title}`);
  for (const b of page.blocks) {
    const zh = b.zh ? ` （${b.zh}）` : "";
    switch (b.type) {
      case "heading":
        if (b.text !== page.title) out.push(`## ${b.text}${zh}`);
        break;
      case "formula":
        out.push(`公式：${b.text}${zh}`);
        break;
      case "table":
        if (b.text) out.push(`表格：${b.text}`);
        for (const row of b.rows) out.push(`| ${row.join(" | ")} |`);
        break;
      case "example":
        out.push(`例：${b.text}${b.zh ? ` — ${b.zh}` : ""}`);
        break;
      case "pair":
        out.push(`✗ ${b.wrong} → ✓ ${b.right}${b.text ? `（${b.text}）` : ""}`);
        break;
      case "expression":
        out.push(`表达：${b.text}${b.zh ? ` — ${b.zh}` : ""}`);
        break;
      case "note":
        out.push(`注：${b.text}${zh}`);
        break;
      default:
        out.push(`${b.text}${zh}`);
    }
  }
  return out.join("\n").trim();
}

export interface StudyRecognizeOptions extends AttachmentPoolOptions<StudyPage> {
  request?: Request;
  /** First-byte / non-stream timeout per page attempt in ms (default 75s so stalled attempts recover quickly). */
  timeoutMs?: number;
  /** Max silence between streamed chunks in ms (default 45s). */
  idleTimeoutMs?: number;
  /** Image half-splitter for tall or timed-out/truncated handout photos (injectable for tests). */
  splitImage?: (att: AttachmentItem["attachment"]) => Promise<[AttachmentItem["attachment"], AttachmentItem["attachment"]] | null>;
}

export { isRetryableVisionError };

/**
 * Merge two or more slices of the same page (e.g. overlapping top & bottom halves):
 *  - Deduplicates blocks only across the seam window (`SEAM_WINDOW` blocks at the boundary between consecutive slices),
 *    preserving legitimately repeated headings/notes (such as two "Exemples" sections) elsewhere on the page.
 *  - Merges overlapping `table` blocks split across the seam (including repeated header rows + suffix/prefix row overlap).
 */
export function mergeStudyPages(parts: ReadonlyArray<StudyPage>): StudyPage {
  let title = "";
  const blocks: StudyBlock[] = [];
  const unsure: string[] = [];
  const seenUnsure = new Set<string>();
  const SEAM_WINDOW = 10;
  const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
  const rowKey = (r: ReadonlyArray<string>) => r.map(norm).join("\t");
  const blockSig = (b: StudyBlock) =>
    `${b.type}|${norm(b.text)}|${norm(b.zh)}|${norm(b.wrong)}|${norm(b.right)}|${b.rows.map(rowKey).join("\n")}`;

  const tryMergeTableIntoSeam = (tailStart: number, nextTable: StudyBlock): boolean => {
    if (nextTable.rows.length === 0) return false;
    for (let idx = blocks.length - 1; idx >= tailStart; idx--) {
      const prev = blocks[idx];
      if (prev.type !== "table" || prev.rows.length === 0) continue;
      const prevKeys = prev.rows.map(rowKey);
      const nextKeys = nextTable.rows.map(rowKey);
      // Case A: direct suffix of prev.rows == prefix of next.rows
      const maxK = Math.min(prevKeys.length, nextKeys.length);
      for (let k = maxK; k >= 1; k--) {
        let match = true;
        for (let j = 0; j < k; j++) {
          if (prevKeys[prevKeys.length - k + j] !== nextKeys[j]) {
            match = false;
            break;
          }
        }
        if (match) {
          blocks[idx] = { ...prev, rows: [...prev.rows, ...nextTable.rows.slice(k)].slice(0, 60) };
          return true;
        }
      }
      // Case B: shared header row[0] + suffix of prev.rows[1..] == prefix of next.rows[1..]
      if (prevKeys.length >= 2 && nextKeys.length >= 2 && prevKeys[0] === nextKeys[0]) {
        const pBody = prevKeys.slice(1);
        const nBody = nextKeys.slice(1);
        let dropBody = 0;
        for (let k = Math.min(pBody.length, nBody.length); k >= 1; k--) {
          let match = true;
          for (let j = 0; j < k; j++) {
            if (pBody[pBody.length - k + j] !== nBody[j]) {
              match = false;
              break;
            }
          }
          if (match) {
            dropBody = k;
            break;
          }
        }
        blocks[idx] = { ...prev, rows: [...prev.rows, ...nextTable.rows.slice(1 + dropBody)].slice(0, 60) };
        return true;
      }
    }
    return false;
  };

  for (let pIdx = 0; pIdx < parts.length; pIdx++) {
    const p = parts[pIdx];
    if (!title && p.title.trim()) title = p.title.trim();
    const tailStart = Math.max(0, blocks.length - SEAM_WINDOW);
    const seamSigs = pIdx > 0 ? new Set(blocks.slice(tailStart).map(blockSig)) : null;

    for (let bIdx = 0; bIdx < p.blocks.length; bIdx++) {
      if (blocks.length >= 200) break;
      const b = p.blocks[bIdx];
      const inLeadingSeam = seamSigs !== null && bIdx < SEAM_WINDOW;
      if (inLeadingSeam) {
        if (b.type === "table" && tryMergeTableIntoSeam(tailStart, b)) continue;
        if (seamSigs.has(blockSig(b))) continue;
      }
      blocks.push(b);
    }
    for (const w of p.unsure) {
      const k = norm(w);
      if (k && !seenUnsure.has(k) && unsure.length < 100) {
        seenUnsure.add(k);
        unsure.push(w);
      }
    }
  }
  return { title, blocks, unsure };
}

/** Expand file attachments into one AttachmentItem per page (splitting multi-page PDFs up to `maxPages`). */
export function expandAttachmentItems(
  files: ReadonlyArray<{ id: string; name: string; attachment: AttachmentItem["attachment"]; pageCount?: number }>,
  maxPages = 8,
): { items: AttachmentItem[]; truncated: boolean } {
  const items: AttachmentItem[] = [];
  let truncated = false;
  for (const f of files) {
    const pages = f.attachment.mime === "application/pdf" ? Math.max(1, f.pageCount ?? 1) : 1;
    if (pages === 1) {
      if (items.length >= maxPages) {
        truncated = true;
        break;
      }
      items.push({ id: f.id, name: f.name, attachment: f.attachment });
      continue;
    }
    for (let p = 1; p <= pages; p++) {
      if (items.length >= maxPages) {
        truncated = true;
        break;
      }
      items.push({
        id: `${f.id}#p${p}`,
        name: `${f.name} 第 ${p} 页`,
        attachment: f.attachment,
        page: { index: p, total: pages },
      });
    }
    if (truncated) break;
  }
  return { items, truncated };
}

const PAGE_FIRST_BYTE_TIMEOUT_MS = 75_000;
const PAGE_STREAM_IDLE_TIMEOUT_MS = 45_000;
const PAGE_MAX_OUTPUT_TOKENS = 8192;

/**
 * Read handout pages, one request per page:
 *  - Uses `thinking: "off"` and a bounded 8k output budget so vision models start streaming immediately.
 *  - Very tall screenshots (`height / width >= 2.4`) are proactively read as overlapping top + bottom halves.
 *  - On timeout / stream drop / MAX_TOKENS truncation, images fall back to top + bottom half recognition (when
 *    splittable) or one clean retry before reporting the page as failed for resumable `继续识别`.
 */
export async function recognizeStudyMaterial(
  items: ReadonlyArray<AttachmentItem>,
  opts?: StudyRecognizeOptions,
): Promise<{ results: Map<string, StudyPage>; failures: AttachmentFailure[] }> {
  const request = opts?.request ?? aiJson;
  const splitImage = opts?.splitImage ?? ((att) => splitImageAttachmentHalves(att));
  const timeoutMs = opts?.timeoutMs ?? PAGE_FIRST_BYTE_TIMEOUT_MS;
  const idleTimeoutMs = opts?.idleTimeoutMs ?? PAGE_STREAM_IDLE_TIMEOUT_MS;

  const callOne = async (
    att: AttachmentItem["attachment"],
    promptText: string,
    ctx: { signal?: AbortSignal; onDelta: (chunk: string) => void },
  ): Promise<StudyPage> =>
    normalizeStudyPage(
      await request<StudyPage>("vision", {
        system: PAGE_SYSTEM,
        text: promptText,
        attachments: [att],
        schema: PAGE_SCHEMA,
        schemaName: "study_material_page",
        thinking: "off",
        maxTokens: PAGE_MAX_OUTPUT_TOKENS,
        maxContinuations: 0,
        timeoutMs,
        idleTimeoutMs,
        onDelta: ctx.onDelta,
        signal: ctx.signal,
      }),
    );

  const callHalfWithRetry = async (
    half: AttachmentItem["attachment"],
    promptText: string,
    ctx: { signal?: AbortSignal; onDelta: (chunk: string) => void },
  ): Promise<StudyPage> => {
    try {
      return await callOne(half, promptText, ctx);
    } catch (err) {
      if (ctx.signal?.aborted || isAbortError(err) || !isRetryableVisionError(err)) throw err;
      return callOne(half, promptText, ctx);
    }
  };

  const readTwoHalves = async (
    halves: [AttachmentItem["attachment"], AttachmentItem["attachment"]],
    ctx: { signal?: AbortSignal; onDelta: (chunk: string) => void },
  ): Promise<StudyPage> => {
    if (ctx.signal?.aborted) throw new DOMException("已取消", "AbortError");
    const top = await callHalfWithRetry(halves[0], "Read this upper half of a handout page.", ctx);
    if (ctx.signal?.aborted) throw new DOMException("已取消", "AbortError");
    const bottom = await callHalfWithRetry(halves[1], "Read this lower half of a handout page.", ctx);
    return mergeStudyPages([top, bottom]);
  };

  return runAttachmentRecognition(
    items,
    async (it, ctx) => {
      const promptText = it.page
        ? `Read ONLY page ${it.page.index} of ${it.page.total} of this PDF document. Do not transcribe any other page.`
        : "Read this page.";
      const isTallImage =
        !it.page &&
        it.attachment.mime.startsWith("image/") &&
        Boolean(it.attachment.width && it.attachment.height && it.attachment.height / it.attachment.width >= 2.4);

      if (isTallImage) {
        const halves = await splitImage(it.attachment);
        if (ctx.signal?.aborted) throw new DOMException("已取消", "AbortError");
        if (halves) return readTwoHalves(halves, ctx);
      }

      try {
        return await callOne(it.attachment, promptText, ctx);
      } catch (err) {
        if (ctx.signal?.aborted || isAbortError(err) || !isRetryableVisionError(err)) throw err;
        if (!it.page && it.attachment.mime.startsWith("image/")) {
          const halves = await splitImage(it.attachment);
          if (ctx.signal?.aborted) throw new DOMException("已取消", "AbortError");
          if (halves) return readTwoHalves(halves, ctx);
        }
        if (isTruncationVisionError(err)) throw err;
        // Non-splittable attachment on transient timeout/stream/5xx error: retry once before surfacing failure.
        return callOne(it.attachment, promptText, ctx);
      }
    },
    opts,
  );
}

/* ---------- drills written by the AI ---------- */

const DRILL_KINDS = ["c", "t", "f", "o", "x"] as const;

/** One drill as the AI writes it (every field present; the ones a kind does not use are ""/[]). */
export interface AiDrill {
  kind: (typeof DRILL_KINDS)[number];
  /** c / t: the sentence with exactly one [answer]; o: the sentence in order; x: the rewritten sentence. */
  sentence: string;
  zh: string;
  hint: string;
  why: string;
  /** c: the options (the answer among them). */
  options: string[];
  /** t / f / x: other accepted answers. */
  answers: string[];
  /** f: the wrong sentence and its correction. */
  wrong: string;
  right: string;
  /** x: the sentence to rewrite. */
  given: string;
  /** "r0" (first rule), "t1" (second trap) or "". */
  tag: string;
}

const DRILL_SCHEMA = {
  type: "object",
  properties: {
    kind: { type: "string", enum: [...DRILL_KINDS] },
    sentence: str,
    zh: str,
    hint: str,
    why: str,
    options: strList,
    answers: strList,
    wrong: str,
    right: str,
    given: str,
    tag: str,
  },
  required: ["kind", "sentence", "zh", "hint", "why", "options", "answers", "wrong", "right", "given", "tag"],
  additionalProperties: false,
};

const DRILL_RULES = `Drills ("drills"), every field present (unused ones "" or []):
- "c" choice: "sentence" with exactly ONE gap in square brackets holding the right answer ("Il faut que tu [viennes] demain."), "options" 3–4 short options including the answer, "why" the reason.
- "t" type the answer: "sentence" with exactly ONE [answer] gap; "answers" other spellings that are also right; "hint" what to type (the infinitive and tense, the noun …).
- "f" find and fix the mistake: "wrong" the sentence with one typical mistake, "right" the same sentence corrected (only the faulty words change).
- "o" put in order: "sentence" a short sentence (4–12 words) in the right order.
- "x" rewrite: "given" a sentence, "hint" the instruction (mettez au passif …), "sentence" the rewritten sentence, "answers" other right rewrites.
Gaps hold the words that train the point (a form, a pronoun, a preposition, a connector), with elisions kept on the gap: "Je pense [qu']il viendra.", "[L']homme que tu vois". Never put two gaps or brackets inside brackets. "tag": "r0", "r1" … for the rule it trains, "t0" … for a trap, or "". "zh": the Chinese of the sentence. "hint"/"why" in Chinese.`;

const tagOk = (tag: string, rules: number, traps: number) => /^r\d{1,2}$/.test(tag) ? Number(tag.slice(1)) < rules : /^t\d{1,2}$/.test(tag) ? Number(tag.slice(1)) < traps : false;

/** An AI drill as a compiler draft. */
export function aiDrillToDraft(d: AiDrill, rules = 0, traps = 0): DrillDraft | null {
  const meta = { z: d.zh ?? "", h: d.hint ?? "", y: d.why ?? "", ...(d.tag && tagOk(d.tag, rules, traps) ? { g: d.tag } : {}) };
  switch (d.kind) {
    case "c":
      return { ...meta, k: "c", marked: d.sentence ?? "", options: d.options ?? [] };
    case "t":
      return { ...meta, k: "t", marked: d.sentence ?? "", alts: d.answers ?? [] };
    case "f":
      return { ...meta, k: "f", wrong: d.wrong ?? "", right: d.right ?? "", alts: d.answers ?? [] };
    case "o":
      return { ...meta, k: "o", sentence: d.sentence ?? "" };
    case "x":
      return { ...meta, k: "x", q: d.given ?? "", answer: d.sentence ?? "", alts: d.answers ?? [] };
    default:
      return null;
  }
}

export interface CompiledDrills {
  drills: Drill[];
  /** Drills the compiler could not place exactly: their place in the AI's list and why. */
  errors: { index: number; error: string }[];
}

/** Compile the AI's drills; duplicates (same compiled drill) are kept once. */
export function compileAiDrills(list: readonly AiDrill[] | undefined, rules = 0, traps = 0): CompiledDrills {
  const drills: Drill[] = [];
  const errors: { index: number; error: string }[] = [];
  const seen = new Set<string>();
  (Array.isArray(list) ? list : []).forEach((d, index) => {
    const draft = d && typeof d === "object" ? aiDrillToDraft(d, rules, traps) : null;
    if (!draft) {
      errors.push({ index, error: "未知题型" });
      return;
    }
    const r = compileDrill(draft);
    if (!r.ok) {
      errors.push({ index, error: r.error });
      return;
    }
    const key = JSON.stringify(r.value);
    if (seen.has(key)) return;
    seen.add(key);
    drills.push(r.value);
  });
  return { drills, errors };
}

/* ---------- 2a. grammar drafts ---------- */

const GRAMMAR_FIELDS = {
  title: str,
  fr: str,
  level: { type: "string", enum: [...GRAMMAR_LEVELS] },
  category: { type: "string", enum: [...GRAMMAR_CATEGORY_IDS] },
  intro: str,
  motto: str,
  rules: {
    type: "array",
    items: {
      type: "object",
      properties: {
        h: str,
        text: str,
        formula: strList,
        examples: { type: "array", items: { type: "object", properties: { fr: str, zh: str }, required: ["fr", "zh"], additionalProperties: false } },
      },
      required: ["h", "text", "formula", "examples"],
      additionalProperties: false,
    },
  },
  traps: strList,
  decide: strList,
  tables: {
    type: "array",
    items: {
      type: "object",
      properties: { title: str, headers: strList, rows: { type: "array", items: strList } },
      required: ["title", "headers", "rows"],
      additionalProperties: false,
    },
  },
  pitfalls: { type: "array", items: { type: "object", properties: { wrong: str, right: str, why: str }, required: ["wrong", "right", "why"], additionalProperties: false } },
  drills: { type: "array", items: DRILL_SCHEMA },
  note: str,
};
const GRAMMAR_REQUIRED = Object.keys(GRAMMAR_FIELDS);

/** A grammar point as the AI writes it. */
export interface AiGrammar {
  title: string;
  fr: string;
  level: string;
  category: string;
  intro: string;
  motto: string;
  rules: { h: string; text: string; formula: string[]; examples: { fr: string; zh: string }[] }[];
  traps: string[];
  decide: string[];
  tables: { title: string; headers: string[]; rows: string[][] }[];
  pitfalls: { wrong: string; right: string; why: string }[];
  drills: AiDrill[];
  note: string;
}

export type GrammarPointDraft = Omit<CustomGrammarPoint, "id" | "created" | "updatedAt">;

export interface GrammarDraft {
  point: GrammarPointDraft;
  drillErrors: { index: number; error: string }[];
  /** The built-in point the AI thinks this is (a real built-in id), or "". */
  builtinId: string;
  /** Where it came from (the item id of the page), when extracted from pages. */
  source?: string;
}

const GRAMMAR_STYLE = `Explanations ("intro", rule "text", "traps", "decide", "why") are in Chinese for a Chinese learner; French stays French. You may mark structure inside French text with {v:…} (verb form / ending), {p:…} (preposition), {c:…} (pronoun), {a:…} (agreement), {k:…} (conjunction / relative / negation): "Je {c:lui} {v:parle}". Never nest braces. "level": A1, A2, B1 or B2. "category": tense, pronoun, determiner, syntax, clause or preposition. "rules": the rules in order, each with a short heading "h", the explanation, optional formulas, 1–3 examples. "traps": typical mistakes in one line each. "pitfalls": wrong / right sentence pairs. "tables": only when the material has one (conjugations, comparisons). "motto": the point in one line, or "".`;

/** An AI grammar point → a checked draft (marks repaired, drills compiled, lists capped). */
export function toGrammarDraft(raw: AiGrammar, builtinId = ""): GrammarDraft | null {
  if (!raw || typeof raw !== "object") return null;
  const rules = Array.isArray(raw.rules) ? raw.rules : [];
  const traps = Array.isArray(raw.traps) ? raw.traps : [];
  const compiled = compileAiDrills(raw.drills, rules.length, traps.length);
  const temp = "ug-draft0000";
  const point = sanitizeCustomGrammarPoint(temp, {
    id: temp,
    title: raw.title,
    fr: raw.fr,
    level: raw.level,
    category: raw.category as GrammarCategory,
    intro: raw.intro,
    motto: raw.motto,
    rules: rules.map((r) => ({ h: r?.h, text: r?.text, formula: r?.formula, ex: (Array.isArray(r?.examples) ? r.examples : []).map((e) => [e?.fr, e?.zh]) })),
    traps,
    decide: raw.decide,
    tables: (Array.isArray(raw.tables) ? raw.tables : []).map((t) => ({ title: t?.title, headers: t?.headers, rows: t?.rows })),
    pitfalls: raw.pitfalls,
    drills: compiled.drills,
    note: raw.note,
    created: 0,
    updatedAt: 0,
  });
  if (!point) return null;
  const { id: _id, created: _c, updatedAt: _u, ...draft } = point;
  void _id;
  void _c;
  void _u;
  return { point: draft, drillErrors: compiled.errors, builtinId: BUILTIN_GRAMMAR_IDS.has(builtinId) ? builtinId : "" };
}

export interface AiTaskOptions {
  signal?: AbortSignal;
  onDelta?: (chunk: string) => void;
  request?: Request;
  /** The learner's own requirements (提取要求), passed on as is. */
  hint?: string;
}

const withHint = (text: string, hint?: string) => (hint?.trim() ? `${text}\n\nThe learner's requirements: ${hint.trim()}` : text);
const builtinList = () => [...BUILTIN_GRAMMAR_IDS].join(", ");

/** Write one grammar point (lesson and drills) on a topic the learner names. */
export async function generateGrammarDraft(topic: string, opts: AiTaskOptions & { drills?: number } = {}): Promise<GrammarDraft | null> {
  const request = opts.request ?? aiJson;
  const r = await request<AiGrammar>("text", {
    system: `You write a French grammar lesson card for a Chinese learner (DELF A1–B2). ${GRAMMAR_STYLE}\n\n${DRILL_RULES}`,
    text: withHint(`Topic: ${topic}\nWrite the point with about ${opts.drills ?? 8} drills of varied kinds.`, opts.hint),
    schema: { type: "object", properties: GRAMMAR_FIELDS, required: GRAMMAR_REQUIRED, additionalProperties: false },
    schemaName: "grammar_draft",
    signal: opts.signal,
    onDelta: opts.onDelta,
  });
  return toGrammarDraft(r);
}

/** Find the grammar points a lesson teaches and write each as a draft (with drills from the lesson's own sentences). */
export async function extractGrammarDrafts(material: string, opts: AiTaskOptions = {}): Promise<GrammarDraft[]> {
  if (!material.trim()) return [];
  const request = opts.request ?? aiJson;
  const r = await request<{ items: (AiGrammar & { builtinId: string })[] }>("text", {
    system: `You turn a French lesson (a transcript of handouts or notes) into grammar point cards for a Chinese learner. One item per grammar point the material really teaches; keep the material's own rules, formulas, tables, examples and wrong/right pairs, and do not invent rules it does not state (you may complete a rule's explanation briefly). Write 3–8 drills per point, using the material's sentences when it has them.\n"builtinId": when the point is one of these built-in points, its id, else "": ${builtinList()}.\n${GRAMMAR_STYLE}\n\n${DRILL_RULES}`,
    text: withHint(`Material:\n${material.slice(0, 30000)}`, opts.hint),
    schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: { type: "object", properties: { ...GRAMMAR_FIELDS, builtinId: str }, required: [...GRAMMAR_REQUIRED, "builtinId"], additionalProperties: false },
        },
      },
      required: ["items"],
      additionalProperties: false,
    },
    schemaName: "grammar_extract",
    thinking: "low",
    signal: opts.signal,
    onDelta: opts.onDelta,
  });
  return (Array.isArray(r?.items) ? r.items : []).map((it) => toGrammarDraft(it, it?.builtinId ?? "")).filter((x): x is GrammarDraft => !!x);
}

/** More drills for a point (custom or built-in), written to its rules and traps. */
export async function generateDrillsForPoint(
  point: { title: string; fr?: string; intro?: string; rules: { h: string; text?: string }[]; traps: string[] },
  opts: AiTaskOptions & { count?: number; kinds?: readonly AiDrill["kind"][]; avoid?: readonly string[] } = {},
): Promise<CompiledDrills> {
  const request = opts.request ?? aiJson;
  const rules = point.rules.map((r, i) => `r${i}: ${r.h}${r.text ? ` — ${r.text.slice(0, 300)}` : ""}`).join("\n");
  const traps = point.traps.map((t, i) => `t${i}: ${t.slice(0, 200)}`).join("\n");
  const r = await request<{ drills: AiDrill[] }>("text", {
    system: `You write French grammar drills for a Chinese learner. ${DRILL_RULES}`,
    text: withHint(
      `Point: ${point.title}${point.fr ? ` (${point.fr})` : ""}\n${point.intro ? `${point.intro.slice(0, 800)}\n` : ""}Rules:\n${rules || "(none)"}\nTraps:\n${traps || "(none)"}\n\nWrite ${opts.count ?? 6} drills${opts.kinds?.length ? ` of kinds ${opts.kinds.join(", ")}` : " of varied kinds"}, spread over the rules and traps.${opts.avoid?.length ? `\nDo not reuse these sentences:\n${opts.avoid.slice(0, 40).join("\n")}` : ""}`,
      opts.hint,
    ),
    schema: { type: "object", properties: { drills: { type: "array", items: DRILL_SCHEMA } }, required: ["drills"], additionalProperties: false },
    schemaName: "grammar_drills",
    signal: opts.signal,
    onDelta: opts.onDelta,
  });
  return compileAiDrills(r?.drills, point.rules.length, point.traps.length);
}

/* ---------- 2b. expression drafts ---------- */

const EXPR_FIELDS = {
  group: { type: "string", enum: [...EXPR_GROUP_IDS] },
  fn: str,
  fr: str,
  zh: str,
  ex: str,
  exZh: str,
  note: str,
  alt: strList,
  syn: strList,
  frDef: str,
};
const EXPR_REQUIRED = Object.keys(EXPR_FIELDS);

export interface AiExpr {
  group: string;
  fn: string;
  fr: string;
  zh: string;
  ex: string;
  exZh: string;
  note: string;
  alt: string[];
  syn: string[];
  frDef: string;
}

export type ExprCardDraft = Omit<CustomExpression, "id" | "created" | "updatedAt">;

export interface ExprDraft {
  expr: ExprCardDraft | null;
  /** Why the card cannot be saved as is (the learner can fix it in the form), or "". */
  error: string;
  raw: AiExpr;
  source?: string;
}

const EXPR_STYLE = `"group": conn (connector), arg (argument frame), col (topic collocation), reg (register), lettre (formal letter formula) or reform (reformulation). "fn": its function in a few Chinese words ("对立 · 副词", "表达观点"). "fr": the expression. "zh": its meaning in Chinese. "ex": one natural example sentence with the expression in ONE pair of square brackets, exactly as it appears in the sentence (elision and agreement kept): "[Cependant], il reste des problèmes.", "Il est arrivé en retard [en raison de] la grève.". "exZh": the Chinese of the example. "note": construction or usage ("+ 虚拟式") or "". "alt": other spellings of the same answer. "syn": other expressions that fit this very gap with the same meaning. "frDef": a short French definition or "".`;

/** Put the [ ] gap around the expression itself when the AI forgot it (only when it is there word for word). */
function ensureGap(ex: string, fr: string): string {
  const s = normDrillText(ex);
  if (/[[\]]/.test(s) || !fr.trim()) return s;
  const want = normDrillText(fr);
  const i = s.toLowerCase().indexOf(want.toLowerCase());
  return i < 0 ? s : `${s.slice(0, i)}[${s.slice(i, i + want.length)}]${s.slice(i + want.length)}`;
}

/** An AI expression → a checked card draft, or the reason it cannot be saved. */
export function toExprDraft(raw: AiExpr): ExprDraft {
  const r = (raw && typeof raw === "object" ? raw : {}) as AiExpr;
  const group = ((EXPR_GROUP_IDS as readonly string[]).includes(r.group) ? r.group : "arg") as ExprGroupId;
  const ex = ensureGap(r.ex ?? "", r.fr ?? "");
  const id = `${group}-u-draft0000`;
  const e = sanitizeCustomExpression(id, { ...r, ex, group, id, created: 0, updatedAt: 0 });
  if (!e) {
    const error = !normDrillText(r.fr ?? "") ? "缺少法语表达" : !normDrillText(r.zh ?? "") ? "缺少中文意思" : (exprGapError(ex) ?? "表达不完整");
    return { expr: null, error, raw: r };
  }
  const { id: _id, created: _c, updatedAt: _u, ...expr } = e;
  void _id;
  void _c;
  void _u;
  return { expr, error: "", raw: r };
}

/** Complete an expression card the learner started (any field may be empty). */
export async function fillExprDraft(partial: Partial<AiExpr>, opts: AiTaskOptions = {}): Promise<ExprDraft> {
  const request = opts.request ?? aiJson;
  const r = await request<AiExpr>("text", {
    system: `You complete a French expression flashcard for a Chinese learner (DELF B1–B2). Keep what the learner wrote unless it is wrong French; fill the empty fields. ${EXPR_STYLE}`,
    text: withHint(`Card so far:\n${JSON.stringify(partial)}`, opts.hint),
    schema: { type: "object", properties: EXPR_FIELDS, required: EXPR_REQUIRED, additionalProperties: false },
    schemaName: "expr_draft",
    signal: opts.signal,
    onDelta: opts.onDelta,
  });
  return toExprDraft(r);
}

/** The expressions a lesson teaches (connectors, frames, collocations …), one card each. */
export async function extractExprDrafts(material: string, opts: AiTaskOptions = {}): Promise<ExprDraft[]> {
  if (!material.trim()) return [];
  const request = opts.request ?? aiJson;
  const r = await request<{ items: AiExpr[] }>("text", {
    system: `You pick the expressions worth learning from a French lesson (connectors, argument frames, collocations, register pairs, letter formulas, idioms) and write one flashcard each for a Chinese learner. Use the material's own examples when it has them. ${EXPR_STYLE}`,
    text: withHint(`Material:\n${material.slice(0, 30000)}`, opts.hint),
    schema: {
      type: "object",
      properties: { items: { type: "array", items: { type: "object", properties: EXPR_FIELDS, required: EXPR_REQUIRED, additionalProperties: false } } },
      required: ["items"],
      additionalProperties: false,
    },
    schemaName: "expr_extract",
    thinking: "low",
    signal: opts.signal,
    onDelta: opts.onDelta,
  });
  return (Array.isArray(r?.items) ? r.items : []).map(toExprDraft);
}

/* ---------- 3. adapters and the whole capture ---------- */

export type StudyProtocol = "grammar" | "expr";

/** How one kind of study item is drawn out of a transcript. */
export interface StudyItemAdapter<D> {
  protocol: StudyProtocol;
  label: string;
  extract(material: string, opts: AiTaskOptions): Promise<D[]>;
  /** Same key = the same item found on two pages. */
  key(d: D): string;
  /** Combine distinct material found for the same item across multiple pages (omitted = keep first). */
  merge?(prev: D, next: D): D;
}

const fold = (s: string) => normDrillText(s).toLowerCase();
const foldPlain = (s: string) => fold(s.replace(/\{[vpcak]:([^{}]*)\}/g, "$1"));

/** Merge distinct rules, examples, traps, pitfalls, tables, notes and drills from two pages covering the same grammar point. */
export function mergeGrammarDrafts(a: GrammarDraft, b: GrammarDraft): GrammarDraft {
  const rules = a.point.rules.map((r) => ({ ...r, ex: [...r.ex], ...(r.formula ? { formula: [...r.formula] } : {}) }));
  const ruleMap = new Map<number, number>();
  b.point.rules.forEach((br, bi) => {
    const idx = rules.findIndex((r) => foldPlain(r.h) === foldPlain(br.h));
    if (idx >= 0) {
      ruleMap.set(bi, idx);
      const cur = rules[idx];
      if (br.text && foldPlain(br.text) !== foldPlain(cur.text) && !cur.text.includes(br.text)) {
        cur.text = [cur.text, br.text].filter(Boolean).join("\n");
      }
      if (br.formula?.length) {
        const seenF = new Set((cur.formula ?? []).map(foldPlain));
        const nextF = [...(cur.formula ?? [])];
        for (const f of br.formula) {
          if (!seenF.has(foldPlain(f)) && nextF.length < 6) {
            seenF.add(foldPlain(f));
            nextF.push(f);
          }
        }
        if (nextF.length) cur.formula = nextF;
      }
      const seenEx = new Set(cur.ex.map(([fr]) => foldPlain(fr)));
      for (const ex of br.ex) {
        if (!seenEx.has(foldPlain(ex[0])) && cur.ex.length < 8) {
          seenEx.add(foldPlain(ex[0]));
          cur.ex.push(ex);
        }
      }
      return;
    }
    if (rules.length < 12) {
      ruleMap.set(bi, rules.length);
      rules.push({ ...br, ex: [...br.ex], ...(br.formula ? { formula: [...br.formula] } : {}) });
    }
  });

  const traps = [...a.point.traps];
  const trapMap = new Map<number, number>();
  b.point.traps.forEach((bt, bi) => {
    const idx = traps.findIndex((t) => foldPlain(t) === foldPlain(bt));
    if (idx >= 0) {
      trapMap.set(bi, idx);
      return;
    }
    if (traps.length < 12) {
      trapMap.set(bi, traps.length);
      traps.push(bt);
    }
  });

  const remapBTag = (g?: string): string | undefined => {
    if (!g || !/^[rt]\d{1,2}$/.test(g)) return undefined;
    const mapped = (g[0] === "r" ? ruleMap : trapMap).get(Number(g.slice(1)));
    return mapped !== undefined ? `${g[0]}${mapped}` : undefined;
  };

  const joinProse = (x?: string, y?: string) => {
    const tx = x?.trim() ?? "";
    const ty = y?.trim() ?? "";
    if (!ty || foldPlain(tx) === foldPlain(ty) || tx.includes(ty)) return tx;
    if (!tx || ty.includes(tx)) return ty;
    return `${tx}\n\n${ty}`;
  };

  const decide: string[] = [...(a.point.decide ?? [])];
  const seenDecide = new Set(decide.map(foldPlain));
  for (const d of b.point.decide ?? []) {
    if (!seenDecide.has(foldPlain(d)) && decide.length < 10) {
      seenDecide.add(foldPlain(d));
      decide.push(d);
    }
  }

  const tables = [...(a.point.tables ?? [])];
  const seenTable = new Set(tables.map((t) => `${foldPlain(t.title)}|${t.headers.map(foldPlain).join("|")}`));
  for (const t of b.point.tables ?? []) {
    const tk = `${foldPlain(t.title)}|${t.headers.map(foldPlain).join("|")}`;
    if (!seenTable.has(tk) && tables.length < 6) {
      seenTable.add(tk);
      const tag = remapBTag(t.tag);
      const { tag: _t, ...rest } = t;
      void _t;
      tables.push(tag ? { ...rest, tag } : rest);
    }
  }

  const pitfalls = [...(a.point.pitfalls ?? [])];
  const seenPit = new Set(pitfalls.map((p) => `${foldPlain(p.wrong)}→${foldPlain(p.right)}`));
  for (const p of b.point.pitfalls ?? []) {
    const pk = `${foldPlain(p.wrong)}→${foldPlain(p.right)}`;
    if (!seenPit.has(pk) && pitfalls.length < 12) {
      seenPit.add(pk);
      const tag = remapBTag(p.tag);
      const { tag: _t, ...rest } = p;
      void _t;
      pitfalls.push(tag ? { ...rest, tag } : rest);
    }
  }

  const drillSig = (d: Drill) => `${d.k}|${fold(d.s)}|${"q" in d ? fold(d.q) : ""}|${"b" in d ? d.b.join(",") : ""}`;
  const drills: Drill[] = [...a.point.drills];
  const seenDrill = new Set(drills.map(drillSig));
  for (const d of b.point.drills) {
    const sig = drillSig(d);
    if (seenDrill.has(sig)) continue;
    seenDrill.add(sig);
    const g = remapBTag(d.g);
    const { g: _g, ...rest } = d;
    void _g;
    drills.push((g ? { ...rest, g } : rest) as Drill);
  }

  const temp = "ug-draft0000";
  const cleaned = sanitizeCustomGrammarPoint(temp, {
    ...a.point,
    id: temp,
    fr: a.point.fr || b.point.fr,
    intro: joinProse(a.point.intro, b.point.intro),
    motto: a.point.motto || b.point.motto,
    note: joinProse(a.point.note, b.point.note),
    rules,
    traps,
    decide,
    tables,
    pitfalls,
    drills,
    created: 0,
    updatedAt: 0,
  });
  let point = a.point;
  if (cleaned) {
    const { id: _id, created: _c, updatedAt: _u, ...rest } = cleaned;
    void _id;
    void _c;
    void _u;
    point = rest;
  }
  return {
    point,
    drillErrors: [...a.drillErrors, ...b.drillErrors],
    builtinId: a.builtinId || b.builtinId,
    source: a.source ?? b.source,
  };
}

export const GRAMMAR_ADAPTER: StudyItemAdapter<GrammarDraft> = {
  protocol: "grammar",
  label: "语法点",
  extract: extractGrammarDrafts,
  key: (d) => d.builtinId || `${fold(d.point.title)}|${fold(d.point.fr)}`,
  merge: mergeGrammarDrafts,
};

export const EXPR_ADAPTER: StudyItemAdapter<ExprDraft> = {
  protocol: "expr",
  label: "表达句型",
  extract: extractExprDrafts,
  key: (d) => fold(d.expr?.fr ?? d.raw?.fr ?? ""),
};

/** The cache key of one page's drafts for one protocol (and optional extraction hint). */
export const studyCacheKey = (protocol: StudyProtocol | "page", itemId: string, hint?: string) =>
  protocol === "page" || !hint?.trim() ? `${protocol}:${itemId}` : `${protocol}:${hint.trim()}:${itemId}`;

/** What a capture keeps between passes: each page's transcript (shared by all protocols) and each page's drafts. */
export interface StudyCaptureCache {
  pages: Map<string, StudyPage>;
  drafts: Map<string, unknown[]>;
}

export const createStudyCaptureCache = (): StudyCaptureCache => ({ pages: new Map(), drafts: new Map() });

export interface CaptureOptions {
  protocols: readonly StudyProtocol[];
  cache?: StudyCaptureCache;
  hint?: string;
  concurrency?: number;
  signal?: AbortSignal;
  request?: Request;
  onProgress?: (info: { stage: "read" | "extract"; done: number; total: number; currentName?: string; streamedChars: number }) => void;
}

export interface CaptureResult {
  pages: Map<string, StudyPage>;
  /** Pages that could not be read (retry them with the same cache). */
  failures: AttachmentFailure[];
  /** Pages read, but whose drafts could not be written for a protocol. */
  extractFailures: { id: string; protocol: StudyProtocol; error: Error }[];
  grammar: GrammarDraft[];
  expr: ExprDraft[];
}

/**
 * Read handout pages and draw grammar points and / or expressions from them. Each page is read once whatever the
 * protocols, and each page's drafts are cached: a second call with the same cache only does what is missing.
 */
export async function captureStudyItems(items: ReadonlyArray<AttachmentItem>, opts: CaptureOptions): Promise<CaptureResult> {
  const cache = opts.cache ?? createStudyCaptureCache();
  const request = opts.request ?? aiJson;
  const { results, failures } = await recognizeStudyMaterial(items, {
    concurrency: opts.concurrency,
    cached: cache.pages,
    signal: opts.signal,
    request,
    onItemDone: (id, page) => cache.pages.set(id, page),
    onProgress: (p) => opts.onProgress?.({ stage: "read", ...p }),
  });
  const extractFailures: CaptureResult["extractFailures"] = [];
  const out: { grammar: GrammarDraft[]; expr: ExprDraft[] } = { grammar: [], expr: [] };
  const read = items.filter((it) => results.has(it.id));
  const adapters = [GRAMMAR_ADAPTER, EXPR_ADAPTER].filter((a) => opts.protocols.includes(a.protocol)) as StudyItemAdapter<unknown>[];
  const total = read.length * adapters.length;
  let done = 0;
  let limited: Error | null = null;
  for (const adapter of adapters) {
    const indexByKey = new Map<string, number>();
    const bucket = out[adapter.protocol] as unknown[];
    for (const it of read) {
      const key = studyCacheKey(adapter.protocol, it.id, opts.hint);
      let drafts = cache.drafts.get(key);
      if (!drafts) {
        if (opts.signal?.aborted) throw new DOMException("已取消", "AbortError");
        if (limited) {
          extractFailures.push({ id: it.id, protocol: adapter.protocol, error: limited });
          continue;
        }
        opts.onProgress?.({ stage: "extract", done, total, currentName: it.name, streamedChars: 0 });
        try {
          const text = studyPageText(results.get(it.id)!);
          drafts = text ? await adapter.extract(text, { request, signal: opts.signal, hint: opts.hint }) : [];
          cache.drafts.set(key, drafts);
        } catch (e) {
          if (isAbortError(e) || opts.signal?.aborted) throw e;
          const error = e instanceof Error ? e : new Error(String(e));
          if (isRateLimited(error)) limited = error;
          extractFailures.push({ id: it.id, protocol: adapter.protocol, error });
          continue;
        }
      }
      done++;
      for (const d of drafts) {
        const withSource = { ...(d as object), source: it.id };
        const k = adapter.key(withSource);
        const existingIdx = k ? indexByKey.get(k) : undefined;
        if (existingIdx !== undefined) {
          if (adapter.merge) bucket[existingIdx] = adapter.merge(bucket[existingIdx], withSource);
          continue;
        }
        if (k) indexByKey.set(k, bucket.length);
        bucket.push(withSource);
      }
    }
  }
  opts.onProgress?.({ stage: "extract", done, total, streamedChars: 0 });
  return { pages: results, failures, extractFailures, grammar: out.grammar, expr: out.expr };
}
