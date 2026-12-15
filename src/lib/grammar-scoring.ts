import { checkTyped, type TypeDrill, type FixDrill, type TransformDrill } from "./grammar";
import type { DiscourseSlot } from "./grammar-discourse";

export type WrittenDrill = TypeDrill | FixDrill | TransformDrill;
type Grade = { result: ReturnType<typeof checkTyped>; branch: "answer" | "unchanged" | "unnecessary" };

export function clozeContext(d: { s: string; b: [number, number] }) {
  return { before: d.s.slice(0, d.b[0]), after: d.s.slice(d.b[1]) };
}

/** The branch controls both the recorded answer and whether AI may be consulted. */
export function gradeWritten(d: WrittenDrill, input: string): Grade {
  const value = input.trim();
  if (d.k === "x") return { result: checkTyped(value, d.a), branch: "answer" };
  const context = clozeContext(d);
  if (d.k === "t") return { result: checkTyped(value, d.a, context), branch: "answer" };
  if (checkTyped(value, [d.s.slice(...d.b)], context) === "right") {
    return { result: d.r.length ? "wrong" : "right", branch: "unchanged" };
  }
  if (!d.r.length) return { result: "wrong", branch: "unnecessary" };
  return { result: checkTyped(value, d.r, context), branch: "answer" };
}

export function slotContextsFor(
  parts: readonly string[],
  slots: readonly DiscourseSlot[],
  answers: Record<string, string>,
) {
  const resolvePart = (part: string | undefined) => {
    if (!part) return "";
    const m = part.match(/^\{\{(\d+)\}\}$/);
    if (!m) return part;
    const sl = slots[Number(m[1])];
    return (answers[sl.id] ?? "").trim() || sl.answer[0] || "";
  };
  const out: Record<string, { before: string; after: string }> = {};
  parts.forEach((part, idx) => {
    const m = part.match(/^\{\{(\d+)\}\}$/);
    if (!m) return;
    const slot = slots[Number(m[1])];
    // split with a capturing group emits an empty separator between
    // touching placeholders. Preserve any actual whitespace or punctuation.
    out[slot.id] = {
      before: resolvePart(parts[idx - 1] === "" ? parts[idx - 2] : parts[idx - 1]),
      after: resolvePart(parts[idx + 1] === "" ? parts[idx + 2] : parts[idx + 1]),
    };
  });
  return out;
}

export function gradeSlot(
  slot: DiscourseSlot,
  value: string,
  context: { before: string; after: string },
  corrected?: string,
) {
  return checkTyped(value.trim(), corrected ? [...slot.answer, corrected] : [...slot.answer], context);
}
