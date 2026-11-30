/**
 * Inline structure marks of grammar texts: {v:…} {p:…} {c:…} {a:…} {k:…}. Zero dependencies, so the entry bundle
 * (sanitize, Today) can check marked text without pulling the drill engine (lib/grammar.ts).
 */
/** v verb ending / conjugated form, p preposition, c pronoun, a agreement, k conjunction / relative / negation. */
export type GrammarMarkKind = "v" | "p" | "c" | "a" | "k";

export interface GrammarTextSeg {
  text: string;
  mark?: GrammarMarkKind;
  /** The mark is glued to a letter (or elision apostrophe) before or after it: a word ending, parl{v:ais}. */
  affix?: boolean;
}

const MARK_RE = /\{([vpcak]):([^{}]+)\}/g;
/** A letter, or an apostrophe of an elision (l'{c:ai}, {c:l'}ai): the mark is part of a written word. */
const GLUED = /[\p{L}'’]/u;

/** The text without marks: for speech, copying and search. */
export function stripGrammarMarks(s: string): string {
  return s.replace(MARK_RE, "$2");
}

/** Plain and marked pieces of a text, in order. */
export function parseGrammarMarks(s: string): GrammarTextSeg[] {
  const out: GrammarTextSeg[] = [];
  let at = 0;
  for (const m of s.matchAll(MARK_RE)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (start > at) out.push({ text: s.slice(at, start) });
    const before = start > 0 ? s[start - 1] : "";
    const after = end < s.length ? s[end] : "";
    const affix = (before !== "" && GLUED.test(before)) || (after !== "" && GLUED.test(after));
    out.push({ text: m[2], mark: m[1] as GrammarMarkKind, ...(affix ? { affix: true } : {}) });
    at = end;
  }
  if (at < s.length) out.push({ text: s.slice(at) });
  return out;
}

/** Why a marked text is malformed (unclosed or nested braces, unknown kind, empty mark), or null. */
export function validateGrammarMarks(s: string): string | null {
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === "}") return `unmatched "}" at ${i}`;
    if (ch !== "{") {
      i++;
      continue;
    }
    const close = s.indexOf("}", i + 1);
    const nextOpen = s.indexOf("{", i + 1);
    if (close < 0) return `unclosed "{" at ${i}`;
    if (nextOpen >= 0 && nextOpen < close) return `nested "{" at ${nextOpen}`;
    const body = s.slice(i + 1, close);
    const colon = body.indexOf(":");
    if (colon < 0) return `mark without a kind: {${body}}`;
    const kind = body.slice(0, colon);
    if (!/^[vpcak]$/.test(kind)) return `unknown mark kind "${kind}" in {${body}}`;
    if (!body.slice(colon + 1).trim()) return `empty mark {${body}}`;
    i = close + 1;
  }
  return null;
}


/**
 * A marked text that always renders: kept as is when its marks are well formed; otherwise every well-formed mark is
 * kept and broken braces are dropped (an unknown kind or a mark without a kind keeps its readable body), then the
 * text is cut to `maxLen` without splitting a mark.
 */
export function sanitizeRichMarkText(raw: unknown, maxLen: number): string {
  if (typeof raw !== "string") return "";
  let s = raw.normalize("NFC").trim();
  if (validateGrammarMarks(s) !== null) {
    const kept: string[] = [];
    s = s.replace(/\{([vpcak]):([^{}]*[^{}\s][^{}]*)\}/g, (m) => {
      kept.push(m);
      return `\u0000${kept.length - 1}\u0000`;
    });
    s = s
      .replace(/\{[a-zA-Z]?:([^{}]*)\}/g, "$1")
      .replace(/\{([^{}:]*)\}/g, "$1")
      .replace(/[{}]/g, "");
    // eslint-disable-next-line no-control-regex
    s = s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "");
    if (validateGrammarMarks(s) !== null) s = stripGrammarMarks(s).replace(/[{}]/g, "");
  }
  if (s.length <= maxLen) return s;
  let cut = s.slice(0, maxLen);
  const open = cut.lastIndexOf("{");
  if (open > cut.lastIndexOf("}")) cut = cut.slice(0, open);
  return cut.trim();
}
