import type { Drill } from "../../src/lib/grammar.ts";
import { identityText } from "../../src/lib/drill-id.ts";
import type { Binding } from "./drill-ledger.ts";

type Span = [number, number];

// Automatic blanks start and end on letters. Match by letter ordinal, retaining combining marks
// and all punctuation inside the new span. Called only between equivalent surfaces.
function projectSpan(from: string, to: string, [start, end]: Span): Span {
  // U+02BC is an apostrophe classified as a Unicode letter. Do not count it as a new letter.
  const letters = (s: string) => [...s.replaceAll("ʼ", "'").matchAll(/[\p{L}\p{N}]\p{M}*/gu)];
  const offset = letters(from.slice(0, start)).length;
  const count = letters(from.slice(start, end)).length;
  const target = letters(to);
  const last = target[offset + count - 1];
  if (!count || !last) throw new Error("Cannot project automatic blank in " + to);
  return [target[offset].index, last.index + last[0].length];
}

/**
 * The generator uses literal spaces, spelling and raw length for eligibility (including order
 * drills). Run those rules on the first published surface and project back before patching.
 * A lexical change never matches, so it still needs a declaration.
 */
export class AutoExamples {
  private readonly published = new Map<string, string>();
  private readonly display = new Map<string, string>();

  constructor(rows: Binding[]) {
    for (const { example } of rows) {
      if (example) this.published.set(example[0] + "\0" + identityText(example[1]), example[1]);
    }
  }

  analyse(word: string, text: string, hl?: Span | null) {
    const fr = this.published.get(word + "\0" + identityText(text)) ?? text;
    if (fr !== text) {
      this.display.set(word + "\0" + fr, text);
      if (hl) hl = projectSpan(text, fr, hl);
    }
    return { fr, hl };
  }

  restore(d: Drill): Drill {
    const s = d.w && this.display.get(d.w + "\0" + d.s);
    if (!s) return d;
    if (d.k === "o") return { ...d, s, p: s.match(/[^\p{L}\p{M}\p{N}]*$/u)![0] };
    if (d.k !== "c") throw new Error("Unsupported automatic drill " + d.k);
    const b = projectSpan(d.s, s, d.b);
    const o = d.o.map((option) => option === d.s.slice(...d.b) ? s.slice(...b) : option);
    return { ...d, s, b, o };
  }
}
