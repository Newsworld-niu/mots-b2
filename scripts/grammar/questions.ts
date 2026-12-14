import { normAnswer, orderRight, type Drill, type GrammarData } from "../../src/lib/grammar.ts";
import { clozeContext, gradeSlot, gradeWritten, slotContextsFor } from "../../src/lib/grammar-scoring.ts";
import { DISCOURSE_EXERCISES } from "../../src/lib/grammar-discourse.ts";
import { GRAMMAR_SPRINT_BANK } from "../../src/lib/grammar-sprint.ts";
import { atlasPath, readJson } from "./check-base.ts";
import { createHash } from "node:crypto";

export type Input = string | string[];
export interface Question {
  source: "atlas" | "sprint" | "discourse";
  id: string;
  point: string;
  tag?: string;
  kind: Drill["k"] | "slot" | "choice" | "error";
  stem: string;
  // Transform prompts and the shared passage are additional French surfaces.
  prompt?: string;
  hint: string;
  before: string;
  after: string;
  shown?: string;
  answers: Input[];
  distractors: string[];
  fingerprint: string;
  grade(input: Input): "right" | "wrong" | "accent";
}

export const fingerprint = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const keyOf = (x: Input) =>
  typeof x === "string"
    ? normAnswer(x)
    : JSON.stringify(x.map((w) => w.trim().toLowerCase().normalize("NFC").replace(/’/g, "'")));

export function atlasQuestion(point: string, d: Drill): Question {
  if (!d.id) throw Error("Unpublished drill: " + d.s);
  // Slice before normalizing. The published offsets count UTF-16 code units.
  const segment = "b" in d ? d.s.slice(...d.b) : "";
  return {
    source: "atlas",
    point,
    id: d.id,
    kind: d.k,
    stem: d.s,
    prompt: d.k === "x" ? d.q : undefined,
    hint: d.h,
    tag: d.g,
    ...("b" in d ? clozeContext(d) : { before: "", after: "" }),
    shown: d.k === "f" ? segment : undefined,
    answers:
      d.k === "c"
        ? [segment]
        : d.k === "o"
          ? [d.t, ...(d.alts ?? [])]
          : d.k === "f"
            ? d.r.length
              ? d.r
              : [segment]
            : d.a,
    distractors: d.k === "c" ? d.o.filter((x) => x !== segment) : [],
    fingerprint: fingerprint([point, d]),
    grade(input) {
      if (d.k === "o") return Array.isArray(input) && orderRight(d, input) ? "right" : "wrong";
      if (typeof input !== "string") return "wrong";
      if (d.k === "c") return input === segment ? "right" : "wrong";
      return gradeWritten(d, input).result;
    },
  };
}

export function questions(
  data: Pick<GrammarData, "points"> = readJson<GrammarData>(atlasPath),
  sprint = GRAMMAR_SPRINT_BANK,
  discourse = DISCOURSE_EXERCISES,
): Question[] {
  const result = data.points.flatMap((p) => p.drills.map((d) => atlasQuestion(p.id, d)));
  for (const item of sprint) {
    const answer = item.options[item.answer];
    const error = item.category === "error";
    const [before, after] = error
      ? item.prompt.split(answer).map((s) => s.replace(/\[[A-D]\] /g, ""))
      : item.prompt.split(/_{2,}/);
    if (after === undefined) throw Error("Invalid sprint prompt " + item.id);
    result.push({
      source: "sprint",
      id: "sprint:" + item.id,
      kind: error ? "error" : "choice",
      point: item.point,
      tag: item.tag,
      stem: item.prompt,
      hint: "",
      before,
      after,
      shown: error ? answer.replace(/^\[[A-D]\] /, "") : undefined,
      answers: [answer],
      distractors: error ? [] : item.options.filter((_, i) => i !== item.answer),
      grade: (input) => (input === answer ? "right" : "wrong"),
      fingerprint: fingerprint(item),
    });
  }
  for (const ex of discourse) {
    const contexts = slotContextsFor(ex.text.split(/(\{\{\d+\}\})/g), ex.slots, {});
    for (const [position, slot] of ex.slots.entries()) {
      const grade = (input: Input) => (typeof input === "string" ? gradeSlot(slot, input, contexts[slot.id]) : "wrong");
      result.push({
        source: "discourse",
        id: "discourse:" + ex.id + ":" + slot.id,
        kind: "slot",
        point: slot.point,
        tag: slot.tag,
        stem: slot.hint,
        prompt: position === 0 ? ex.text : undefined,
        hint: slot.hint,
        ...contexts[slot.id],
        shown: slot.shown,
        answers: [...slot.answer],
        distractors: slot.options.filter((o) => grade(o) !== "right"),
        fingerprint: fingerprint([ex.text, ex.kind, slot, contexts[slot.id]]),
        grade,
      });
    }
  }
  return result;
}
