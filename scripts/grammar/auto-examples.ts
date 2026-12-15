import type { Drill } from "../../src/lib/grammar.ts";
import { identityText } from "../../src/lib/drill-id.ts";
import type { Binding } from "./drill-ledger.ts";

type Span = [number, number];

// Mirror src/lib/drill-id.ts markPunctuation so identity-bearing elision apostrophes
// and lexical hyphens remain 1-to-1 with UTF-16 offsets across equivalent surfaces.
function markPunctuation(s: string) {
  return s
    .replace(/[’‘`ʼ]/gu, "'")
    .replace(/(?<![\p{L}\p{M}\p{N}])'((?:[^']|(?<=[\p{L}\p{M}\p{N}])')+)'(?![\p{L}\p{M}\p{N}])/gu, " $1 ")
    .replace(/[‐‑]/gu, "-")
    .replace(/(?<![\p{L}\p{M}\p{N}])-|-(?![\p{L}\p{M}\p{N}])/gu, " ");
}

// Automatic blanks contain letters/digits and may include lexical elision apostrophes or hyphens
// at their boundaries (e.g. "d'", "de l'"). Match by identity-unit ordinal across equivalent surfaces.
function projectSpan(from: string, to: string, [start, end]: Span): Span {
  const markedFrom = markPunctuation(from);
  const markedTo = markPunctuation(to);
  const blank = markedFrom.slice(start, end);
  if (!/[\p{L}\p{N}]/u.test(blank)) throw new Error("Cannot project automatic blank in " + to);
  const units = (s: string) => [...s.matchAll(/[\p{L}\p{N}]\p{M}*|['-]/gu)];
  const offset = units(markedFrom.slice(0, start)).length;
  const count = units(blank).length;
  const target = units(markedTo);
  const last = target[offset + count - 1];
  if (!count || !last) throw new Error("Cannot project automatic blank in " + to);
  return [target[offset].index, last.index + last[0].length];
}

/**
 * The generator uses literal spaces, spelling and raw length for eligibility (including order
 * drills). Run those rules on the first published surface and project back before patching.
 * A lexical change never matches, so it still needs a declaration.
 */
function assertNever(x: never): never {
  throw new Error("Unsupported automatic drill " + JSON.stringify(x));
}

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
    if (!d.w) return d;
    switch (d.k) {
      case "o": {
        const s = this.display.get(d.w + "\0" + d.s);
        if (!s) return d;
        return { ...d, s, p: s.match(/[^\p{L}\p{M}\p{N}]*$/u)?.[0] ?? "" };
      }
      case "c": {
        const s = this.display.get(d.w + "\0" + d.s);
        if (!s) return d;
        const b = projectSpan(d.s, s, d.b);
        const oldAnswer = d.s.slice(...d.b);
        const newAnswer = s.slice(...b);
        const o = d.o.map((option) => (option === oldAnswer ? newAnswer : option));
        return { ...d, s, b, o };
      }
      case "t": {
        const s = this.display.get(d.w + "\0" + d.s);
        if (!s) return d;
        const b = projectSpan(d.s, s, d.b);
        const oldAnswer = d.s.slice(...d.b);
        const newAnswer = s.slice(...b);
        const a = [...new Set(d.a.map((ans) => (ans === oldAnswer ? newAnswer : ans)))];
        return { ...d, s, b, a };
      }
      case "f": {
        const s = this.display.get(d.w + "\0" + d.s);
        if (!s) return d;
        const b = projectSpan(d.s, s, d.b);
        return { ...d, s, b };
      }
      case "x": {
        const s = this.display.get(d.w + "\0" + d.s) ?? d.s;
        const q = this.display.get(d.w + "\0" + d.q) ?? d.q;
        const a = [...new Set(d.a.map((ans) => this.display.get(d.w + "\0" + ans) ?? ans))];
        if (s === d.s && q === d.q && a.length === d.a.length && a.every((v, i) => v === d.a[i])) return d;
        return { ...d, s, q, a };
      }
      default:
        return assertNever(d);
    }
  }
}
