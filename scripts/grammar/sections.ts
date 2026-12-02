/* Structured rules (lead + sections[].blocks[]): checks and the projection to one readable rule.text.
 *
 * The sections are the single source; rule.text is built from them so that older clients, the catalogue search,
 * pointHasMarks and AI drill generation keep reading the whole explanation. The projected text is shaped like the
 * hand-written ones (« lead：① title：subtitle。… ② … »), so the text layout of RuleBody finds the same steps.
 */
import { stripGrammarMarks, validateGrammarMarks, type GrammarRule, type GrammarRuleBlock, type GrammarRuleSection, type GrammarSpecimen } from "../../src/lib/grammar.ts";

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
/**
 * A list of French specimens as a sentence: like sentence(), no « 。 » after one that ends with its own mark
 * (« Tu peux les aider ? »), but a bracket closing a translation or a note ends no sentence (« …（我能进来吗）。 »).
 */
const SPECIMEN_ENDED = /[。！？…!?.]$/u;
const specimenSentence = (s: string) => (SPECIMEN_ENDED.test(stripGrammarMarks(s).trim()) ? s.trim() : `${s.trim()}。`);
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

/**
 * French specimens one after the other: « 、 » between them, but a space after one that ends with its own « ! » or
 * « ? » (« Sois sage ! Soyez prudents ! », never « Sois sage !、Soyez… »).
 */
const joinSpecimens = (xs: readonly string[]) =>
  xs.reduce((out, t, i) => (i === 0 ? t : /[!?]$/u.test(stripGrammarMarks(out).trim()) ? `${out} ${t}` : `${out}、${t}`), "");

/** One block as text, always ending with an end or lead-in mark. */
export function projectBlock(b: GrammarRuleBlock): string {
  switch (b.kind) {
    case "rule":
      return sentence(b.text);
    case "examples":
      return `${b.label ? leadIn(b.label) : ""}${specimenSentence(joinSpecimens(b.items.map(specimenText)))}`;
    case "correction": {
      const wrong = (Array.isArray(b.wrong) ? b.wrong : [b.wrong]).map((w) => `*${w}`).join("、");
      return `${wrong} → ${b.note ? `${b.right}（${b.note}）。` : specimenSentence(b.right)}`;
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
  // after a French sentence ending with its own mark (« … aider ? »), a space: the next block never sticks to it
  // (a « *form » right after « ? » would not be read as a wrong form)
  const body = s.blocks.map(projectBlock).reduce((out, t) => (/[!?.…]$/u.test(stripGrammarMarks(out)) ? `${out} ${t}` : out + t), "");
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
      // after a French « ? » or « ! » (« … cinéma ? ② »), a space as between French sentences
      else if (/[!?]$/u.test(out)) out += " ";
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
  /** Numbered sections in a row of the current group; true once an unnumbered section has followed them. */
  let runLength = 0;
  let resumed = false;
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
    // the text layout of RuleBody takes a step's sub-head up to its first « ： »
    if (s.title !== undefined && /：/u.test(stripGrammarMarks(s.title).trim().replace(/[：:]$/u, ""))) return `${at}: a title holds no « ： » inside`;
    // a title is a short head, never a question or a sentence; its lead-in colon is the full-width one
    if (s.title !== undefined && /[？！?!:]$/u.test(stripGrammarMarks(s.title).trim())) return `${at}: a title never ends with « ？ », « ！ » or « : »`;
    if (s.numbered !== undefined && typeof s.numbered !== "boolean") return `${at}: numbered must be true or false`;
    // a group names a numbered list (the page shows it above the list): an unnumbered section has none
    if (s.numbered === false && s.group !== undefined) return `${at}: an unnumbered section has no group`;
    const newGroup = i === 0 || s.group !== group;
    if (newGroup) {
      if (i > 0 && runLength === 1) return `section ${i}: a numbered list needs two sections at least (or numbered: false)`;
      count = 0;
      runLength = 0;
      resumed = false;
    }
    group = s.group;
    if (s.numbered !== false) {
      // ① ② … of one group must follow each other: after an unnumbered section the count would go on at ②
      if (resumed) return `${at}: numbered again after an unnumbered section of the same group (start a new group)`;
      if (++count > CIRCLED.length) return `${at}: more than ${CIRCLED.length} numbered sections in one group`;
      runLength++;
    } else if (count > 0) {
      if (runLength === 1) return `section ${i}: a numbered list needs two sections at least (or numbered: false)`;
      resumed = true;
    }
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
          if (wrong.some((w) => stripGrammarMarks(w).trim().startsWith("*"))) return `${bt}: write wrong without the leading « * » (it is added)`;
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
          // side by side, a tag on one item only leaves the others out of line
          if (b.items.some((x) => x.tag !== undefined) && !b.items.every((x) => x.tag !== undefined)) return `${bt}: give a tag to every contrast item or to none`;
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
  }
  if (runLength === 1) return `section ${sections.length}: a numbered list needs two sections at least (or numbered: false)`;
  return null;
}

/**
 * A rule as written in the data (new-points.json, an enrich patch or appendRules: every rule that build-grammar
 * passes to checkRule) → the rule of the atlas. The rules of points.json are hand-written texts and do not come
 * here; a structured rule there fails the final check of the build (its text is not the projection of its sections). A rule with lead + sections never has a hand-written text: its text is built from the sections and placed
 * right after h (the order of the published fields); a rule without sections is returned as it is.
 */
export function resolveStructuredRule(raw: unknown): { rule: GrammarRule } | { error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "a rule must be an object" };
  const x = raw as Partial<GrammarRule>;
  if (x.sections === undefined && x.lead === undefined) return { rule: x as GrammarRule };
  if (x.sections === undefined) return { error: "lead needs sections" };
  if (x.text !== undefined) return { error: "write either text or lead + sections, not both (text is built from the sections)" };
  const why = checkSections(x.lead, x.sections);
  if (why) return { error: why };
  const { h, text: _text, lead, sections, ...rest } = x;
  return { rule: { h: h as string, text: projectRuleText(lead, sections), ...(lead !== undefined ? { lead } : {}), sections, ...rest } as GrammarRule };
}
