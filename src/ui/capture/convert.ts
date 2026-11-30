/**
 * Turning a grammar draft (a lesson the learner wrote, or the AI drew from a handout) into 课堂补充 of a built-in
 * point: when the point already exists among the 66 built-in ones, the learner's notes, examples, wrong/right pairs
 * and drills are added to it instead of making a second point, so both share one review card.
 */
import { sanitizeRichMarkText, stripGrammarMarks } from "../../lib/grammar-marks";
import { MAX_OVERLAY_EXAMPLES, MAX_OVERLAY_NOTE_LEN, MAX_OVERLAY_NOTES, MAX_OVERLAY_PITFALLS, MAX_OVERLAY_DRILLS } from "../../lib/study-items-schema";
import type { GrammarPointDraft } from "../../ai/tasks/study-capture";
import type { OverlayAddition } from "../../store/grammar-custom";

type Lesson = Pick<GrammarPointDraft, "intro" | "rules" | "traps"> & Partial<Pick<GrammarPointDraft, "motto" | "decide" | "note" | "pitfalls" | "tables">>;

const clip = (s: string, n = MAX_OVERLAY_NOTE_LEN) => (s.length > n ? `${sanitizeRichMarkText(s, n - 1)}…` : sanitizeRichMarkText(s, n));

/** The reading parts of a lesson as notes, examples and wrong/right pairs (drills apart). */
export function lessonToOverlayTexts(d: Lesson): Required<Pick<OverlayAddition, "notes" | "examples" | "pitfalls">> {
  const notes: string[] = [];
  if (d.intro?.trim()) notes.push(clip(d.intro.trim()));
  if (d.motto?.trim()) notes.push(clip(`口诀：${d.motto.trim()}`));
  if (d.decide?.length) notes.push(clip(`判断顺序：\n${d.decide.map((x, i) => `${i + 1}. ${x}`).join("\n")}`));
  for (const r of d.rules ?? []) {
    const body = [r.h, r.text?.trim(), ...(r.formula ?? []).map((f) => `公式：${f}`)].filter(Boolean).join("\n");
    if (body.trim()) notes.push(clip(body));
  }
  for (const t of d.tables ?? []) {
    const rows = [t.headers.join(" | "), ...t.rows.map((r) => r.join(" | "))].filter((x) => x.trim()).join("\n");
    if (rows) notes.push(clip(`${t.title}\n${rows}`));
  }
  if (d.traps?.length) notes.push(clip(`易错：\n${d.traps.map((t) => `· ${t}`).join("\n")}`));
  if (d.note?.trim()) notes.push(clip(d.note.trim()));
  const examples = (d.rules ?? [])
    .flatMap((r) => r.ex.map(([fr, zh]) => ({ fr, zh: zh ?? "" })))
    .filter((e) => stripGrammarMarks(e.fr).trim())
    .slice(0, MAX_OVERLAY_EXAMPLES);
  const pitfalls = (d.pitfalls ?? []).map((p) => ({ wrong: p.wrong, right: p.right, why: p.why })).slice(0, MAX_OVERLAY_PITFALLS);
  return { notes: notes.slice(0, MAX_OVERLAY_NOTES), examples, pitfalls };
}

/** A whole compiled draft as an addition to a built-in point (drills keep no rule tag: they train the point). */
export function draftToOverlayAddition(d: GrammarPointDraft): OverlayAddition {
  return {
    ...lessonToOverlayTexts(d),
    drills: d.drills.slice(0, MAX_OVERLAY_DRILLS).map((x) => {
      const { g: _g, ...rest } = x;
      void _g;
      return rest as typeof x;
    }),
  };
}

/** How many items an addition holds. */
export const additionSize = (a: OverlayAddition) => (a.notes?.length ?? 0) + (a.examples?.length ?? 0) + (a.pitfalls?.length ?? 0) + (a.drills?.length ?? 0);
