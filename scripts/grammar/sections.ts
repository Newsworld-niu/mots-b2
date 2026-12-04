/* Structured rules (lead + sections[].blocks[]): checks and the projection to one readable rule.text.
 *
 * Two sources, one contract each (scripts/build-grammar.ts):
 *   - hand-written sections (an enrichment's lead + sections) are the single source of their rule: rule.text is
 *     built from them by projectRuleText, so that older clients, the catalogue search, pointHasMarks and AI drill
 *     generation keep reading the whole explanation. The projected text is shaped like the hand-written ones
 *     (« lead：① title：subtitle。… ② … »), so the text layout of RuleBody finds the same steps;
 *   - every other rule keeps its text as the source; its lead + sections are derived from it at build time
 *     (structure-rules.ts), each leaf a slice of the text (reversibility.ts), and never projected back.
 * checkSections holds for both.
 */
import { stripGrammarMarks, validateGrammarMarks, type GrammarRuleBlock, type GrammarRuleSection, type GrammarSpecimen } from "../../src/lib/grammar.ts";

const CIRCLED = "①②③④⑤⑥⑦⑧";
const BLOCK_KINDS = new Set(["rule", "examples", "correction", "contrast", "note"]);
const TONES = new Set(["warn", "reading", "tip"]);
const LAYOUTS = new Set(["chips", "lines"]);
const SECTION_KEYS = new Set(["group", "title", "subtitle", "numbered", "blocks"]);
const SPECIMEN_KEYS = new Set(["fr", "ipa", "alt", "zh", "note"]);
const BLOCK_KEYS: Record<GrammarRuleBlock["kind"], Set<string>> = {
  rule: new Set(["kind", "text"]),
  examples: new Set(["kind", "label", "layout", "items"]),
  correction: new Set(["kind", "wrong", "right", "note"]),
  contrast: new Set(["kind", "label", "items"]),
  note: new Set(["kind", "tone", "label", "text"]),
};

const isStr = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

/** A text ends a sentence or opens a list (« … 。», « …： », « … ? »). */
const ENDED = /[。！？：；…）」»!?.]$/u;
const ended = (s: string) => ENDED.test(stripGrammarMarks(s).trim());
/** A sentence that always ends: « 。 » is added when it has no end mark. */
const sentence = (s: string) => (ended(s) ? s.trim() : `${s.trim()}。`);
/** A lead-in that always opens what follows: « ： » is added unless it ends with a colon or a Chinese sentence end. */
const leadIn = (s: string) => (/[：:。！？；]$/u.test(stripGrammarMarks(s).trim()) ? s.trim() : `${s.trim()}：`);
/** The default label of a note shown by the page (RuleSections); a tip has none in the text. */
const NOTE_LABEL = { warn: "注意", reading: "阅读提示" } as const;
/**
 * The marks after which the text layout of RuleBody (ruleBodyParts, STEP_BEFORE) starts a step at a circled number;
 * before a number the projection makes sure one of them comes last (« ① 参见前例（口语）。② … »).
 */
const STEP_BEFORE = new Set(["：", ":", "。", "；", ";", "！", "!", "？", "?"]);

function specimenText(x: string | GrammarSpecimen): string {
  if (typeof x === "string") return x;
  let s = x.fr;
  if (x.ipa) s += ` [${x.ipa}]`;
  if (x.alt) s += ` = ${x.alt}`;
  const extra = [x.zh, x.note].filter(isStr);
  if (extra.length) s += `（${extra.join("；")}）`;
  return s;
}

/** One block as text, always ending with an end or lead-in mark. */
export function projectBlock(b: GrammarRuleBlock): string {
  switch (b.kind) {
    case "rule":
      return sentence(b.text);
    case "examples":
      return `${b.label ? leadIn(b.label) : ""}${b.items.map(specimenText).join("、")}。`;
    case "correction": {
      const wrong = (Array.isArray(b.wrong) ? b.wrong : [b.wrong]).map((w) => `*${w}`).join("、");
      return `${wrong} → ${b.right}${b.note ? `（${b.note}）` : ""}。`;
    }
    case "contrast":
      return `${b.label ? leadIn(b.label) : ""}${b.items.map((x) => `${x.fr}（${x.tag ? `${x.tag}：` : ""}${x.note}）`).join("；")}。`;
    case "note": {
      const label = b.label ?? (b.tone === "warn" || b.tone === "reading" ? NOTE_LABEL[b.tone] : undefined);
      return label ? `${leadIn(label)}${sentence(b.text)}` : sentence(b.text);
    }
  }
}

/** One section as text (without its number). */
export function projectSection(s: GrammarRuleSection): string {
  const body = s.blocks.map(projectBlock).join("");
  if (!s.title) return body;
  const head = leadIn(s.title);
  return s.subtitle ? `${head}${sentence(s.subtitle)}${body}` : `${head}${body}`;
}

/**
 * The readable rule.text of a structured rule: lead, then the sections. Numbered sections of a group follow each
 * other as ① ② …; a new group starts with its title and counts from ① again; an unnumbered section (and whatever
 * follows it) starts its own line.
 */
export function projectRuleText(lead: string | undefined, sections: readonly GrammarRuleSection[]): string {
  let out = lead ? leadIn(lead) : "";
  let n = 0;
  let group: string | undefined;
  let prevNumbered = false;
  sections.forEach((s, i) => {
    const numbered = s.numbered !== false;
    const newGroup = i > 0 && s.group !== group;
    if (i > 0 && (!numbered || !prevNumbered || (newGroup && !out.endsWith("。")))) out += "\n";
    if (i === 0 || newGroup) {
      n = 0;
      if (s.group) out += leadIn(s.group);
    }
    group = s.group;
    if (numbered) {
      const last = out.trimEnd().slice(-1);
      if (last && !out.endsWith("\n") && !STEP_BEFORE.has(last)) out = `${out.trimEnd()}。`;
      out += `${CIRCLED[n++]} `;
    }
    out += projectSection(s);
    prevNumbered = numbered;
  });
  return out;
}

/** Every string leaf of a structured rule (for mark checks and search). */
export function sectionTexts(lead: string | undefined, sections: readonly GrammarRuleSection[]): string[] {
  const out: string[] = lead ? [lead] : [];
  for (const s of sections) {
    for (const k of ["group", "title", "subtitle"] as const) if (s[k] !== undefined) out.push(s[k]!);
    for (const b of s.blocks) {
      switch (b.kind) {
        case "rule":
          out.push(b.text);
          break;
        case "examples":
          if (b.label !== undefined) out.push(b.label);
          for (const x of b.items) {
            if (typeof x === "string") out.push(x);
            else for (const k of ["fr", "ipa", "alt", "zh", "note"] as const) if (x[k] !== undefined) out.push(x[k]!);
          }
          break;
        case "correction":
          out.push(...(Array.isArray(b.wrong) ? b.wrong : [b.wrong]), b.right);
          if (b.note !== undefined) out.push(b.note);
          break;
        case "contrast":
          if (b.label !== undefined) out.push(b.label);
          for (const x of b.items) out.push(x.fr, ...(x.tag !== undefined ? [x.tag] : []), x.note);
          break;
        case "note":
          if (b.label !== undefined) out.push(b.label);
          out.push(b.text);
          break;
      }
    }
  }
  return out;
}

/**
 * Why a structured rule is malformed, or null: every string leaf non-empty with well-formed marks, known kinds and
 * fields only, no hand-written « * » before a wrong form, IPA without brackets, at most ⑧ per group.
 */
export function checkSections(lead: unknown, sections: unknown): string | null {
  if (lead !== undefined && !isStr(lead)) return "lead must be a non-empty string";
  if (!Array.isArray(sections) || !sections.length) return "sections must be a non-empty list";
  const optStr = (v: unknown, what: string) => (v !== undefined && !isStr(v) ? `${what} must be a non-empty string` : null);
  let group: string | undefined;
  let count = 0;
  for (const [i, raw] of sections.entries()) {
    const at = `section ${i + 1}`;
    const s = raw as GrammarRuleSection;
    if (!s || typeof s !== "object" || Array.isArray(s)) return `${at}: not an object`;
    for (const k of Object.keys(s)) if (!SECTION_KEYS.has(k)) return `${at}: unknown field ${k}`;
    for (const k of ["group", "title", "subtitle"] as const) {
      const why = optStr(s[k], `${at} ${k}`);
      if (why) return why;
    }
    if (s.subtitle !== undefined && s.title === undefined) return `${at}: a subtitle needs a title`;
    if (s.numbered !== undefined && typeof s.numbered !== "boolean") return `${at}: numbered must be true or false`;
    if (i === 0 || s.group !== group) count = 0;
    group = s.group;
    if (s.numbered !== false && ++count > CIRCLED.length) return `${at}: more than ${CIRCLED.length} numbered sections in one group`;
    if (!Array.isArray(s.blocks) || !s.blocks.length) return `${at}: blocks must be a non-empty list`;
    for (const [j, rawB] of s.blocks.entries()) {
      const bt = `${at} block ${j + 1}`;
      const b = rawB as GrammarRuleBlock;
      if (!b || typeof b !== "object" || !BLOCK_KINDS.has(b.kind)) return `${bt}: kind must be one of ${[...BLOCK_KINDS].join(", ")}`;
      for (const k of Object.keys(b)) if (!BLOCK_KEYS[b.kind].has(k)) return `${bt} (${b.kind}): unknown field ${k}`;
      switch (b.kind) {
        case "rule":
          if (!isStr(b.text)) return `${bt}: rule needs text`;
          break;
        case "examples": {
          const why = optStr(b.label, `${bt} label`);
          if (why) return why;
          if (b.layout !== undefined && !LAYOUTS.has(b.layout)) return `${bt}: layout must be chips or lines`;
          if (!Array.isArray(b.items) || !b.items.length) return `${bt}: examples need items`;
          for (const x of b.items) {
            if (typeof x === "string") {
              if (!isStr(x)) return `${bt}: empty example`;
              continue;
            }
            if (!x || typeof x !== "object" || !isStr(x.fr)) return `${bt}: an example needs fr`;
            for (const k of Object.keys(x)) if (!SPECIMEN_KEYS.has(k)) return `${bt}: unknown example field ${k}`;
            for (const k of ["ipa", "alt", "zh", "note"] as const) {
              const w = optStr(x[k], `${bt} ${k}`);
              if (w) return w;
            }
            if (x.ipa !== undefined && /^[[/]|[\]/]$/.test(x.ipa.trim())) return `${bt}: write ipa without [ ] or / /`;
            if (x.ipa !== undefined && /[{}]/.test(x.ipa)) return `${bt}: ipa never holds a mark or a brace`;
          }
          break;
        }
        case "correction": {
          const wrong = Array.isArray(b.wrong) ? b.wrong : [b.wrong];
          if (!wrong.length || !wrong.every(isStr)) return `${bt}: correction needs wrong`;
          if (wrong.some((w) => w.trim().startsWith("*"))) return `${bt}: write wrong without the leading « * » (it is added)`;
          if (!isStr(b.right)) return `${bt}: correction needs right`;
          const why = optStr(b.note, `${bt} note`);
          if (why) return why;
          break;
        }
        case "contrast": {
          const why = optStr(b.label, `${bt} label`);
          if (why) return why;
          if (!Array.isArray(b.items) || b.items.length < 2) return `${bt}: contrast needs at least two items`;
          for (const x of b.items) {
            if (!x || typeof x !== "object" || !isStr(x.fr) || !isStr(x.note)) return `${bt}: a contrast item needs fr and note`;
            for (const k of Object.keys(x)) if (!["fr", "tag", "note"].includes(k)) return `${bt}: unknown contrast field ${k}`;
            const w = optStr(x.tag, `${bt} tag`);
            if (w) return w;
          }
          break;
        }
        case "note": {
          if (b.tone !== undefined && !TONES.has(b.tone)) return `${bt}: tone must be warn, reading or tip`;
          const why = optStr(b.label, `${bt} label`);
          if (why) return why;
          if (!isStr(b.text)) return `${bt}: note needs text`;
          break;
        }
      }
    }
  }
  for (const t of sectionTexts(lead as string | undefined, sections as GrammarRuleSection[])) {
    const why = validateGrammarMarks(t);
    if (why) return `bad mark (${why}) in « ${t.slice(0, 80)} »`;
    // a star hidden in a mark (« {v:*Peux-je} ») would be shown as text: a wrong form is a correction block or « *… »
    if (/\{[vpcak]:\*/.test(t)) return `a « * » inside a mark in « ${t.slice(0, 80)} » (write the wrong form outside the mark)`;
  }
  return null;
}
