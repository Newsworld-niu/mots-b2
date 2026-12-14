import assert from "node:assert/strict";
import { normAnswer } from "../../src/lib/grammar.ts";
import { readJson } from "./check-base.ts";
import {
  followingParticiple,
  analyze,
  agree,
  alternateSpellings,
  clause,
  futureAlternatives,
  inflections,
  samePredicate,
  subject,
  subjectPerson,
  withPrefix,
  type Analysis,
  type Tense,
} from "./morphology.ts";
import { keyOf, type Question } from "./questions.ts";
import { checkSource, samples } from "./samples.ts";

export interface Instruction {
  cue: string;
  source: string;
  starts?: string;
  tense?: Tense;
  compound?: boolean;
  structure?: "inversion" | "simple-relative" | "expletive";
}
export const instructions = readJson<Record<string, Instruction>>("data/grammar/checks/instructions.json");
const cues = readJson<Instruction[]>("data/grammar/checks/instruction-cues.json");
function instructionFor(q: Question) {
  if (instructions[q.id]) return instructions[q.id];
  if (q.kind === "o" || q.kind === "x") return;
  return cues.find((c) => {
    const start = q.hint.indexOf(c.cue);
    return start >= 0 && !/(?:不|别|禁|无须|不用|避免|不能|不可|不要|无需|主句|另一句)$/.test(q.hint.slice(0, start));
  });
}

interface Rule {
  id: string;
  version: number;
  category: string;
  trigger: string;
  generate:
    | "mood"
    | "scheduled"
    | "future"
    | "expletive"
    | "inversion"
    | "adverb"
    | "relative"
    | "equivalent"
    | "alternate"
    | "agreement"
    | "causative";
  source: string;
  forms?: string[];
}
export const rules = readJson<Rule[]>("data/grammar/checks/rules.json").map((rule) => {
  checkSource(rule.source);
  assert.ok(rule.id && rule.trigger && Number.isInteger(rule.version) && rule.version > 0);
  assert.ok(/^G[1-5]$/.test(rule.category), rule.category);
  if (rule.generate === "equivalent") assert.ok(rule.forms && rule.forms.length >= 2);
  return { ...rule, pattern: new RegExp(rule.trigger, "giu") };
});
assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
const proof = new Map(samples.map((s) => [s.id, new Set(s.right.map(keyOf))]));
const inverted = /-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles)(?: |$)/;
const negative = /(?:^|[ '])(?:pas|plus|jamais|rien|personne|aucun\p{L}*|nul\p{L}*|guère|point|ni)(?: |$|[,.!?;])/u;

// The lexicon index stores the headword in column 1 and its parts of speech
// in column 9. Use positive evidence for a noun phrase adjacent to the relative.
type Lexeme = { 1: string; 9: string[] };
const nouns = new Set<string>();
const adjectives = new Set<string>();
const prepositions = new Set<string>();
const lexicon = new Set<string>();
for (const word of readJson<{ words: Lexeme[] }>("public/atlas/index.json").words) {
  const lemma = word[1].toLowerCase();
  lexicon.add(lemma);
  if (word[9].some((tag) => tag.startsWith("n."))) nouns.add(lemma);
  if (word[9].includes("adj.")) adjectives.add(lemma);
  if (word[9].includes("prép.")) prepositions.add(lemma);
}
function hasLemma(words: Set<string>, form: string) {
  const singular = form.replace(/s$/, "");
  if (words.has(form) || words.has(singular)) return true;
  // Only productive endings license a feminine noun (candidat → candidate).
  // Stripping every final e would turn unrelated words into nouns.
  if (words === nouns && !/(?:ant|at|ois|ais|ard|é)e$/.test(singular)) return false;
  return words.has(singular.replace(/e$/, ""));
}
function nominalHead(word: string) {
  return !prepositions.has(word) && (hasLemma(nouns, word) || /(?:tion|sion|té|isme)s?$/.test(word));
}
function nominalSuperlative(before: string, trigger: RegExpMatchArray) {
  const { degree, words, relative } = trigger.groups!;
  const [first, second] = words.split(" ");
  if (degree) {
    // le plus jeune élève / le livre le plus intéressant
    if (!hasLemma(adjectives, first)) return false;
    if (second) return nominalHead(second);
    const preceding = /(?:^| )(?:(?:le|la|les|un|une|des|ce|cet|cette|ces|mon|ma|mes|ton|ta|tes|son|sa|ses|notre|nos|votre|vos|leur|leurs) |l')([\p{L}-]+) $/u.exec(
      before.slice(0, trigger.index),
    );
    return !!preceding && nominalHead(preceding[1]);
  }
  // With a subject relative, the single word between the determiner +
  // ordinal/unique adjective and qui can itself establish the noun slot.
  if (!second && relative === "qui " && !lexicon.has(first) && !analyze(first).length) return true;
  return nominalHead(first) && (!second || hasLemma(adjectives, second));
}

export function validateInstruction(q: Question, rule: Instruction) {
  checkSource(rule.source);
  assert.ok(rule.cue.trim() && q.hint.includes(rule.cue), "missing instruction cue: " + q.id);
  assert.ok(rule.starts?.trim() || rule.tense || rule.structure, "empty instruction " + q.id);
  if (rule.tense) assert.ok(["pres", "imp", "fut", "subj", "cond"].includes(rule.tense));
  if (rule.structure) assert.ok(["inversion", "simple-relative", "expletive"].includes(rule.structure));
  if (rule.compound !== undefined) assert.ok(rule.tense && typeof rule.compound === "boolean");
}

function sentenceReadings(value: string) {
  // For a rewriting instruction, find finite groups embedded in the whole sentence.
  const tokens = value.split(/[ ,]+/);
  return tokens.flatMap((_, i) => {
    for (let j = Math.min(i + 5, tokens.length); j > i; j--) {
      const ms = analyze(tokens.slice(i, j).join(" "));
      if (ms.length) return ms;
    }
    return [];
  });
}
function compoundReading(q: Question, m: Analysis) {
  // A simple passive (seront envoyées) is not a futur antérieur. In
  // auxiliary-only blanks the participle can be in the fixed right context.
  const reflexive = /(?:^| )(?:[stm]'|se |te |me |nous |vous )$/.test(m.prefix);
  if (!m.participle) {
    if (!["avoir", "être"].includes(m.finite.i)) return false;
    const pp = followingParticiple(normAnswer(q.after));
    if (!pp) return false;
    return analyze(m.word + " " + pp).some(
      (p) => p.participle && (m.finite.i === "avoir" || p.verb.a.includes("e") || reflexive),
    );
  }
  return m.finite.i !== "être" || m.verb.a.includes("e") || reflexive;
}
function permitted(q: Question, value: string, instruction?: Instruction) {
  if (!instruction) return true;
  const { starts, structure, tense, compound } = instruction;
  if (starts && !value.startsWith(normAnswer(starts) + " ")) return false;
  if (structure === "expletive" && !/^(?:ne |n')/.test(value)) return false;
  if (structure === "inversion" && !inverted.test(value)) return false;
  if (structure === "simple-relative" && !/(?:^| )(?:qui|que|dont|où)$/.test(value)) return false;
  if (tense) {
    const readings = q.kind === "x" ? sentenceReadings(value) : analyze(value);
    if (
      readings.length &&
      !readings.some((m) => m.tense === tense && (compound === undefined || compoundReading(q, m) === compound))
    )
      return false;
  }
  return true;
}

function negativeClause(text: string) {
  return /(?:^|[ '])(?:ne |n')/.test(text) && negative.test(text);
}

function expletive(before: string, value: string, after: string, ms: Analysis[]) {
  if (
    /(?:^|[ '])(?:ne |n')\s*(?:(?:se|te|me|le|la|les|lui|nous|vous|y|en) )*$/.test(before) ||
    negative.test(value + " " + after.split(/[.;:!?]/)[0]) ||
    !ms.length
  )
    return [];
  // A fixed clitic to the left of the blank would require insertion outside it.
  if (/(?:^|[ '])(?:[mlst]'|se |le |la |les |lui |leur |en |y )$/.test(before)) return [];
  const [left] = value.match(subject) ?? [""];
  const group = value.slice(left.length);
  const hasNe = /^(?:ne |n')/.test(group);
  if (hasNe && /\bqu(?:e |')/.test(group + " " + after)) return [];
  const changed = hasNe ? [group.replace(/^(?:ne |n')/, "")] : withPrefix("ne ", group);
  return changed.flatMap((form) => withPrefix(left, form));
}

function inversion(value: string) {
  const inverse = value.match(/^(.+?)-(?:t-)?(il|elle|on|ils|elles|tu|nous|vous)( .*)?$/);
  if (inverse && analyze(value).length) return [inverse[2] + " " + inverse[1] + (inverse[3] ?? "")];
  const direct = value.match(/^(il|elle|on|ils|elles|tu|nous|vous) /);
  if (!direct) return [];
  const reading = analyze(value).find((m) => m.prefix.startsWith(direct[0]));
  if (!reading) return [];
  const subject = direct[1];
  const { word, prefix, suffix } = reading;
  const link = /^(il|elle|on)$/.test(subject) && !/[td]$/.test(word) ? "-t-" : "-";
  return [prefix.slice(direct[0].length) + word + link + subject + suffix];
}

function adverb(value: string) {
  const adv = "(?:beaucoup|souvent|partout|aujourd'hui|parfois|rarement|très bien|longtemps|récemment)";
  const middle = value.match(new RegExp("^(.+?) (" + adv + ") (\\p{L}+)$", "u"));
  const end = value.match(new RegExp("^(.+?) (\\p{L}+) (" + adv + ")$", "u"));
  const match = middle ?? end;
  if (!match) return [];
  const [, head, first, last] = match;
  if (!analyze(head + " " + (middle ? last : first)).some((m) => m.participle)) return [];
  return [head + " " + last + " " + first];
}

function relative(before: string, value: string) {
  const antecedent = before.trim().replace(/ (?:grâce|à côté|près|avec|chez|sur|pour|devant|à|de)$/, "");
  const female =
    /(?:^|[ '])(?:la|une|cette|ma|ta|sa|directrices?|sœurs?|femmes?|filles?|personnes?|infirmières?|étudiantes?|amies?|voisines?|candidates?)(?: |$)/u.test(
      antecedent.split(" ").slice(-2).join(" "),
    );
  const plural = /(?:^| )(?:les|des|ces|mes|tes|ses|nos|vos|leurs) \p{L}+s$/u.test(antecedent);
  const lequel = plural ? (female ? "lesquelles" : "lesquels") : female ? "laquelle" : "lequel";
  const contracted = (prep: string) => {
    if (plural) return (prep === "à" ? "aux" : "des") + (female ? "quelles" : "quels");
    return female ? prep + " laquelle" : prep === "à" ? "auquel" : "duquel";
  };
  const pairs = [
    ["à qui", contracted("à")],
    ["de qui", /à côté |près $/.test(before) ? contracted("de") : "dont"],
    ...(/(?:chez|avec|pour|devant|sur|à|de) $/.test(before) ? [["qui", lequel]] : []),
    ...["chez", "avec", "pour", "devant", "sur"].map((p) => [p + " qui", p + " " + lequel]),
  ];
  return pairs.filter((p) => p.includes(value)).flat();
}

function generate(rule: Rule, before: string, value: string, after: string, ms: Analysis[], rivals: string[]) {
  switch (rule.generate) {
    case "mood": {
      // Generate the corresponding mood. Other temporal readings are compared
      // against actual rivals only: the context need not license every tense.
      const allowed = (m: Analysis) => m.tense !== "cond" && !(rule.id === "si-et" && m.tense === "fut");
      const variants = ms.filter(allowed).flatMap((m) => inflections(m, m.tense === "subj" ? "pres" : "subj"));
      for (const rival of rivals) {
        if (
          analyze(rival).some((b) =>
            ms.some(
              (a) => samePredicate(a, b) && allowed(a) && allowed(b) && (a.tense === "subj") !== (b.tense === "subj"),
            ),
          )
        )
          variants.push(rival);
      }
      return variants;
    }
    case "scheduled":
      // An announced, dated fact can be expressed as a present or a future.
      if (
        !/\bdès (?:aujourd'hui|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/u.test(after.split(",")[0])
      )
        return [];
      return ms
        .filter((m) => !m.participle && (m.tense === "pres" || m.tense === "fut"))
        .flatMap((m) => inflections(m, m.tense === "pres" ? "fut" : "pres"));
    case "future":
      return ms.flatMap((m) =>
        !m.participle && ["être", "avoir"].includes(m.verb.i) && followingParticiple(after)
          ? []
          : futureAlternatives(m, before),
      );
    case "expletive":
      return expletive(before, value, after, ms);
    case "inversion": {
      if (before.trim() === "encore") {
        const pp = followingParticiple(after);
        const predicates = pp ? [...ms, ...analyze(value + " " + pp)] : ms;
        if (predicates.some((m) => m.verb.i === "falloir")) return [];
      }
      return inversion(value);
    }
    case "causative":
      return /^(?:se |s')\p{L}+(?:er|ir|re)$/u.test(value) ? [value.replace(/^(?:se |s')/, "")] : [];
    case "adverb":
      return adverb(value);
    case "relative":
      return relative(before, value);
    case "equivalent":
      return rule.forms!.includes(value) ? rule.forms! : [];
    case "alternate":
      return ms.flatMap(alternateSpellings);
    case "agreement":
      return ms.flatMap((m) => {
        if (!m.participle || m.finite.i !== "être" || m.verb.pp === "été") return [];
        const numbers = /\b(?:on|vous)\s*$/.test(before) ? [false, true] : [m.person >= 3];
        return numbers.flatMap((plural) =>
          [true, false].map((f) => value.slice(0, -m.participle!.length) + agree(m.verb, f, plural)),
        );
      });
    default:
      throw Error("unknown rule " + rule.id);
  }
}

export type Direction = "missing" | "distractor" | "original" | "instruction" | "unsupported" | "spacing" | "hint";
export interface Hit extends Pick<Question, "source" | "id" | "kind" | "fingerprint"> {
  rule: string;
  version: number;
  direction: Direction;
  form: string;
}
export function hit(q: Question, rule: string, direction: Direction, form: string, version = 1): Hit {
  return { source: q.source, id: q.id, kind: q.kind, rule, version, direction, form, fingerprint: q.fingerprint };
}
export function inspect(q: Question, instruction = instructionFor(q)) {
  const hits = new Map<string, Hit>();
  function add(rule: string, direction: Direction, form: string, version = 1) {
    const h = hit(q, rule, direction, form, version);
    hits.set(JSON.stringify(h), h);
  }
  if (instruction) validateInstruction(q, instruction);
  const before = clause(q.before),
    after = q.after
      .toLowerCase()
      .normalize("NFC")
      .split(/[.;:!?]/)[0]
      .trim();
  const context = before + " ___ " + after;
  const person = subjectPerson(before);
  const written = !["x", "o"].includes(q.kind);
  const answers = q.kind === "error" ? [normAnswer(q.shown!)] : q.answers.map(keyOf);
  const distractors = new Set(q.distractors.map(normAnswer));
  const original = q.shown && normAnswer(q.shown);
  const rivals = [...distractors, ...(original ? [original] : []), ...answers];
  const supported = new Set(proof.get(q.id));
  supported.add(answers[0]);
  const generated = new Map<string, Set<string>>();
  let analyzed = false;
  for (const value of answers) {
    if (!permitted(q, value, instruction)) add("instruction", "instruction", value);
    if (!written) continue;
    const ms = analyze(value).filter((m) => person < 0 || m.person === person);
    if (ms.length) analyzed = true;
    for (const rule of rules) {
      const scope = rule.generate === "equivalent" ? context : before;
      const trigger = [...scope.matchAll(rule.pattern)].at(-1);
      if (!trigger) continue;
      if (rule.id === "superlative" && !nominalSuperlative(before, trigger)) continue;
      if (
        rule.generate === "agreement" &&
        (/\b(?:madame|monsieur|mesdames|messieurs|heureux|heureuse|désolé|désolée|chers|chères)(?: |,|$)/iu.test(
          q.before,
        ) ||
          /男士|女士|男性|女性|泛指|女方|男方|阴性|阳性|男生|女生/.test(q.hint) ||
          /^(?:seule?s?|tous|toutes)\b/.test(after))
      )
        continue;
      let readings = ms;
      if (["mood", "future", "scheduled", "expletive"].includes(rule.generate)) {
        const tail = before.slice(trigger.index + trigger[0].length);
        if (/(?:[,;:]|\bqu(?:e |')|\bqui )/.test(tail)) continue;
        if (rule.generate === "expletive") {
          const main = before.slice(0, trigger.index).split(",").at(-1)!;
          if (trigger[0].startsWith("sans ")) {
            if (!negativeClause(main) && !/^(?:personne|rien|aucune?s?)\b/.test(tail)) continue;
          } else if (/^(?:peur|crainte|crai|redout)/.test(trigger[0]) && negativeClause(main)) continue;
        }
        if (rule.generate === "future" && trigger[0].startsWith("tant ")) {
          if (!negativeClause(tail + value + " " + after.split(",")[0])) continue;
        }
        // An overt noun subject, or relative qui with a noun antecedent,
        // cannot select first-person forms homographic with the third person.
        if (person < 0 && (tail.trim() || /qui $/.test(before)) && !/^(?:je |j'|tu |nous |vous )/.test(value)) {
          readings = ms.filter((m) => m.person === 2 || m.person === 5);
        }
      }
      for (const candidate of generate(rule, before, value, after, readings, rivals)) {
        const form = normAnswer(candidate);
        if (!form || form === value) continue;
        analyzed = true;
        if (!permitted(q, form, instruction)) continue;
        if (!generated.has(value)) generated.set(value, new Set());
        generated.get(value)!.add(form);
        if (distractors.has(form)) add(rule.id, "distractor", form, rule.version);
        if (q.kind === "error") {
          // The indexed option is being called wrong. An admissible
          // alternative reading of that span needs independent review.
          add(rule.id, "original", form, rule.version);
        } else if (original === form && q.grade(form) !== "right") add(rule.id, "original", form, rule.version);
        else if (["t", "f", "slot"].includes(q.kind) && q.grade(form) !== "right")
          add(rule.id, "missing", form, rule.version);
      }
    }
  }
  // Set iteration visits newly added forms too. Only edges reachable from
  // independent evidence or the primary answer can support an alternative.
  for (const seed of supported) {
    for (const form of generated.get(seed) ?? []) supported.add(form);
  }
  for (const form of answers.slice(1)) if (!supported.has(form)) add("evidence", "unsupported", form);
  const checkSpacing = (text: string, prefix: string) => {
    for (const m of text.matchAll(/[^\s;:!?»][;:!?»]/gu)) add("punctuation", "spacing", prefix + m.index + " " + m[0]);
  };
  if (q.kind !== "slot") checkSpacing(q.stem, "");
  if (q.prompt) checkSpacing(q.prompt, "prompt ");
  return { hits: [...hits.values()], analyzed, eligible: written };
}
