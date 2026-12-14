import assert from "node:assert/strict";
import { normAnswer } from "../../src/lib/grammar.ts";
import { readJson } from "./check-base.ts";
import { auxiliariesOnly, analyze, agree, alternateSpellings, clause, futureAlternatives, inflections, samePredicate, subjectPerson, withPrefix, type Analysis, type Tense } from "./morphology.ts";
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
interface Rule {
  id: string;
  version: number;
  category: string;
  trigger: string;
  generate: "mood" | "future" | "expletive" | "inversion" | "adverb" | "relative" | "equivalent" | "alternate" | "agreement" | "causative";
  source: string;
  forms?: string[];
}
export const rules = readJson<Rule[]>("data/grammar/checks/rules.json").map(rule => {
  checkSource(rule.source);
  assert.ok(rule.id && rule.trigger && Number.isInteger(rule.version) && rule.version > 0);
  assert.ok(/^G[1-5]$/.test(rule.category), rule.category);
  if (rule.generate === "equivalent") assert.ok(rule.forms && rule.forms.length >= 2);
  return {...rule, pattern: new RegExp(rule.trigger,"iu")};
});
assert.equal(new Set(rules.map(r=>r.id)).size, rules.length);
const proof = new Map(samples.map(s => [s.id, new Set(s.right.map(keyOf))]));
const inverted = /-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles)(?: |$)/;
const negative = /(?:^|[ '])(?:pas|plus|jamais|rien|personne|aucun\p{L}*|nul\p{L}*|guère|point|ni|que)(?: |$|[,.!?;])/u;

export function validateInstruction(q: Question, rule: Instruction) {
  checkSource(rule.source);
  assert.ok(rule.cue.trim() && q.hint.includes(rule.cue), "missing instruction cue: " + q.id);
  assert.ok(rule.starts?.trim() || rule.tense || rule.structure, "empty instruction " + q.id);
  if (rule.tense) assert.ok(["pres","imp","fut","subj","cond"].includes(rule.tense));
  if (rule.structure) assert.ok(["inversion","simple-relative","expletive"].includes(rule.structure));
  if (rule.compound !== undefined) assert.ok(rule.tense && typeof rule.compound === "boolean");
}

function sentenceReadings(value: string) {
  // For a rewriting instruction, find finite groups embedded in the whole sentence.
  const tokens = value.split(/[ ,]+/);
  return tokens.flatMap((_,i) => {
    for (let j = Math.min(i+5,tokens.length); j>i; j--) {
      const ms = analyze(tokens.slice(i,j).join(" "));
      if (ms.length) return ms;
    }
    return [];
  });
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
    if (readings.length && !readings.some(m => m.tense === tense && (compound !== true || m.finite.i !== "être" || m.verb.a.includes("e") || /(?:^| )(?:[stm]'|se |te |me |nous |vous )$/.test(m.prefix)) && (compound === undefined || !!m.participle === compound))) return false;
  }
  return true;
}

function expletive(before: string, value: string, after: string, ms: Analysis[]) {
  if (/(?:^|[ '])(?:ne |n')\s*(?:(?:se|te|me|le|la|les|lui|nous|vous|y|en) )*$/.test(before) ||
      negative.test(value + " " + after.split(/[.;:!?]/)[0]) || !ms.length) return [];
  // A fixed clitic to the left of the blank would require insertion outside it.
  if (/(?:^|[ '])(?:[mlst]'|se |le |la |les |lui |leur |en |y )$/.test(before)) return [];
  const [subject] = value.match(/^(?:(?:je|tu|il|elle|on|ils|elles|nous|vous) |j')/) ?? [""];
  const left = subject === "j'" ? "je " : subject;
  const group = value.slice(subject.length);
  const hasNe = /^(?:ne |n')/.test(group);
  const changed = hasNe ? group.replace(/^(?:ne |n')/,"") : withPrefix("ne ",group);
  return [withPrefix(left, changed)];
}

function inversion(value: string) {
  const inverse = value.match(/^(.+?)-(?:t-)?(il|elle|on|ils|elles|tu|nous|vous)( .*)?$/);
  if (inverse && analyze(value).length) return [inverse[2] + " " + inverse[1] + (inverse[3] ?? "")];
  const direct = value.match(/^(il|elle|on|ils|elles|tu|nous|vous) (\p{L}+)( .*)?$/u);
  if (!direct || !analyze(value).length) return [];
  const [, subject, word, tail] = direct;
  const link = /^(il|elle|on)$/.test(subject) && !/[td]$/.test(word) ? "-t-" : "-";
  return [word + link + subject + (tail ?? "")];
}

function adverb(value: string) {
  const adv = "(?:beaucoup|souvent|partout|aujourd'hui|parfois|rarement|très bien|longtemps|récemment)";
  const middle = value.match(new RegExp("^(.+?) ("+adv+") (\\p{L}+)$","u"));
  const end = value.match(new RegExp("^(.+?) (\\p{L}+) ("+adv+")$","u"));
  const match = middle ?? end;
  if (!match) return [];
  const [, head, first, last] = match;
  if (!analyze(head+" "+(middle ? last : first)).some(m => m.participle)) return [];
  return [head+" "+last+" "+first];
}

function relative(before: string, value: string) {
  const female = /(?:^|[ '])(?:la|une|cette|ma|ta|sa|directrice|sœur|femme|fille|personne|infirmière)\b/.test(before.split(/[,;]/).at(-1)!.trim().split(" ").slice(-4).join(" "));
  const plural = /(?:^| )(?:les|des|ces|mes|tes|ses|nos|vos|leurs) \p{L}+s\s*$/u.test(before);
  const lequel = (female ? "laquelle" : "lequel") + (plural ? "s" : "");
  const contracted = (prep: string) => {
    if (plural) return (prep === "à" ? "aux" : "des") + (female ? "quelles" : "quels");
    return female ? prep + " laquelle" : prep === "à" ? "auquel" : "duquel";
  };
  const pairs = [["à qui",contracted("à")],["de qui", /à côté |près $/.test(before) ? contracted("de") : "dont"],...(/(?:chez|avec|pour|devant|sur|à|de) $/.test(before) ? [["qui",lequel]] : []),
    ...["chez","avec","pour","devant","sur"].map(p=>[p+" qui",p+" "+lequel])];
  return pairs.filter(p => p.includes(value)).flat();
}

function generate(rule: Rule, before: string, value: string, after: string, ms: Analysis[], rivals: string[]) {
  switch (rule.generate) {
    case "mood": {
      // Generate the corresponding mood. Other temporal readings are compared
      // against actual rivals only: the context need not license every tense.
      const variants = ms.flatMap(m => m.tense === "cond" ? [] : inflections(m,m.tense === "subj" ? "pres" : "subj"));
      for (const rival of rivals) {
        if (analyze(rival).some(b => ms.some(a => samePredicate(a,b) &&
          a.tense !== "cond" && b.tense !== "cond" && (a.tense === "subj") !== (b.tense === "subj")))) variants.push(rival);
      }
      return variants;
    }
    case "future": return ms.flatMap(m => !m.participle && ["être","avoir"].includes(m.verb.i) && auxiliariesOnly(after)
      ? [] : futureAlternatives(m,before));
    case "expletive": return expletive(before,value,after,ms);
    case "inversion": return inversion(value);
    case "causative": return /^(?:se |s')\p{L}+(?:er|ir|re)$/u.test(value) ? [value.replace(/^(?:se |s')/,"")] : [];
    case "adverb": return adverb(value);
    case "relative": return relative(before,value);
    case "equivalent": return rule.forms!.includes(value) ? rule.forms! : [];
    case "alternate": return ms.flatMap(alternateSpellings);
    case "agreement": return ms.flatMap(m => {
      if (!m.participle || m.finite.i !== "être" || m.verb.pp === "été") return [];
      const numbers = /\b(?:on|vous)\s*$/.test(before) ? [false,true] : [m.person >= 3];
      return numbers.flatMap(plural => [true,false].map(f => value.slice(0,-m.participle!.length) + agree(m.verb,f,plural)));
    });
    default: throw Error("unknown rule " + rule.id);
  }
}

export type Direction = "missing" | "distractor" | "original" | "instruction" | "unsupported" | "spacing" | "hint";
export interface Hit extends Pick<Question,"source"|"id"|"kind"|"fingerprint"> {
  rule: string;
  version: number;
  direction: Direction;
  form: string;
}
export function hit(q: Question, rule: string, direction: Direction, form: string, version=1): Hit {
  return { source:q.source, id:q.id, kind:q.kind, rule, version, direction, form, fingerprint:q.fingerprint };
}
export function inspect(q: Question, instruction = instructions[q.id]) {
  const hits = new Map<string, Hit>();
  function add(rule: string, direction: Direction, form: string, version=1) {
    const h = hit(q,rule,direction,form,version);
    hits.set(JSON.stringify(h), h);
  }
  if (instruction) validateInstruction(q,instruction);
  const before = clause(q.before), after = q.after.toLowerCase().normalize("NFC").split(/[.;:!?]/)[0].trim();
  const context = before + " ___ " + after;
  const person = subjectPerson(before);
  const written = !["x","o"].includes(q.kind);
  const answers = q.kind === "error" ? [normAnswer(q.shown!)] : q.answers.map(keyOf);
  const distractors = new Set(q.distractors.map(normAnswer));
  const original = q.shown && normAnswer(q.shown);
  const rivals = [...distractors, ...(original ? [original] : []), ...answers];
  const supported = new Set(proof.get(q.id));
  let analyzed = false;
  for (const value of answers) {
    if (!permitted(q,value,instruction)) add("instruction","instruction",value);
    if (!written) continue;
    const ms = analyze(value).filter(m => person < 0 || m.person === person);
    if (ms.length) analyzed = true;
    for (const rule of rules) {
      if (!rule.pattern.test(rule.generate === "equivalent" ? context : before)) continue;
      if (rule.generate === "agreement" && (/\b(?:madame|monsieur|mesdames|messieurs|heureux|heureuse|désolé|désolée|chers|chères)(?: |,|$)/iu.test(q.before) ||
          /男士|女士|男性|女性|泛指|女方|男方|阴性|阳性|男生|女生/.test(q.hint) || /^(?:seule?s?|tous|toutes)\b/.test(after))) continue;
      let readings = ms;
      if (["mood","future","expletive"].includes(rule.generate)) {
        const tail = before.split(rule.pattern).at(-1)!;
        if (/(?:[,;:]|\bqu(?:e |')|\bqui )/.test(tail)) continue;
        // An overt noun subject, or relative qui with a noun antecedent,
        // cannot select first-person forms homographic with the third person.
        if (person < 0 && (tail.trim() || /qui $/.test(before)) && !/^(?:je |j'|tu |nous |vous )/.test(value)) {
          readings = ms.filter(m => m.person === 2 || m.person === 5);
        }
      }
      for (const candidate of generate(rule,before,value,after,readings,rivals)) {
        const form = normAnswer(candidate);
        if (!form || form === value) continue;
        analyzed = true;
        if (!permitted(q,form,instruction)) continue;
        supported.add(form);
        if (distractors.has(form)) add(rule.id,"distractor",form,rule.version);
        if (q.kind === "error") {
          // The indexed option is being called wrong. An admissible
          // alternative reading of that span needs independent review.
          add(rule.id,"original",form,rule.version);
        } else if (original === form && q.grade(form) !== "right") add(rule.id,"original",form,rule.version);
        else if (["t","f","slot"].includes(q.kind) && q.grade(form) !== "right") add(rule.id,"missing",form,rule.version);
      }
    }
  }
  for (const form of answers.slice(1)) if (!supported.has(form)) add("evidence","unsupported",form);
  for (const m of q.stem.matchAll(/[^\s;:!?»][;:!?»]/gu)) add("punctuation","spacing",m.index + " " + m[0]);
  return { hits:[...hits.values()], analyzed, eligible:written };
}
