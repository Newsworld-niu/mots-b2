import assert from "node:assert/strict";
import { normAnswer } from "../../src/lib/grammar.ts";
import { readJson } from "./check-base.ts";
import {
  adjunct,
  adverbial,
  attributive,
  circumstance,
  clausal,
  complements,
  conjunctions,
  determiners,
  direct,
  feminineNames,
  governsClause,
  invariable,
  locution,
  modals,
  possession,
  prepositions,
  split,
  takesClause,
  temporalNoun,
  temporalObjects,
  transitive,
  word,
  wordLists,
} from "./lexicon.ts";
import {
  agree,
  analyze,
  alternateSpellings,
  clause,
  finiteReadings,
  governed,
  infinitiveForm,
  infinitiveVerbs,
  inflections,
  joins,
  participleVerbs,
  presentParticiple,
  samePredicate,
  subject,
  withPrefix,
  type Analysis,
  type Tense,
} from "./morphology.ts";
import { agrees, asksWhen, governsFear, only, readAfter, singleClause, relativeSubject, subjectOf, subjectPerson, verbless } from "./clauses.ts";
import { agreementAlternatives, compoundTense, futureAlternatives, objectClitics, reflexive } from "./compounds.ts";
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
  /** Why an unregistered finding of this rule is only reported and does not fail the checks. */
  advisory?: string;
}
export const rules = readJson<Rule[]>("data/grammar/checks/rules.json").map((rule) => {
  checkSource(rule.source);
  assert.ok(rule.id && rule.trigger && Number.isInteger(rule.version) && rule.version > 0);
  assert.ok(/^G[1-5]$/.test(rule.category), rule.category);
  if (rule.generate === "equivalent") assert.ok(rule.forms && rule.forms.length >= 2);
  if (rule.advisory !== undefined) assert.ok(rule.advisory.trim().length >= 16, "unexplained advisory rule " + rule.id);
  return { ...rule, pattern: new RegExp(rule.trigger, "giu") };
});
assert.equal(new Set(rules.map((r) => r.id)).size, rules.length);
for (const list of wordLists) checkSource(list.source);
const proof = new Map(samples.map((s) => [s.id, new Set(s.right.map(keyOf))]));
const inverted = /-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles)(?: |$)/;
const negative = /(?:^|[ '])(?:pas|plus|jamais|rien|personne|aucun\p{L}*|nul\p{L}*|guère|point|ni)(?: |$|[,.!?;])/u;

// A superlative licenses the subjunctive only in a relative clause on its own
// noun phrase. Both are proven from the sentence: the words between the
// superlative and the pronoun form a noun phrase without any verb form, and the
// clause after que lacks the object that que stands for. A clause that is
// complete, or that the reader cannot follow to its end, proves nothing.
const thirdPerson = (form: string) => finiteReadings(form).some((f) => f.person === 2 || f.person === 5);
interface Position {
  /** The phrase depends on a verb, presentative or preposition before it, so it holds no main verb. */
  dependent: boolean;
  subjectRelative: boolean;
}
function capacities(form: string, at: Position) {
  const known = word(form);
  // c'est, n'est; affirmant, sachant
  if (known.closed || known.other || (form.includes("'") && !/^(?:aujourd'hui|presqu'île)$/.test(form)) || presentParticiple(form)) return;
  const lexical = known.noun || known.adjective;
  // A finite form the lexicon knows neither as a noun nor as an adjective is
  // the verb of its clause: pourquoi le seul témoin affirme que… One it knows
  // may still be that verb when the phrase is a subject: Le seul élève pense
  // que… So may a word the lexicon does not know: Le premier rétorque que…
  if (thirdPerson(form) && (!lexical || (!at.dependent && !at.subjectRelative))) return;
  if (!lexical && !at.dependent && !at.subjectRelative) return;
  return {
    noun: known.noun || !lexical,
    adjective: known.adjective || !lexical || participleVerbs(form).length > 0,
    genders: known.genders,
  };
}
/** Readings of adjectives, a noun, adjectives and noun complements. Each gives
 * the nouns it contains. Without a noun of its own (le seul de mes amis), the
 * phrase is the superlative used as a pronoun. A phrase with a verb has no
 * reading: in la seule à montrer que… or le seul témoin sachant que…, que
 * belongs to that verb whatever its clause shows. */
function nounPhrases(tokens: string[], article: string | undefined, at: Position) {
  const cut = tokens.findIndex((t) => complements.has(t));
  const core = cut < 0 ? tokens : tokens.slice(0, cut);
  const rest = cut < 0 ? [] : tokens.slice(cut);
  if (core.length > 4) return [];
  const cores = core.map((t) => capacities(t, at));
  const nouns: string[] = [];
  for (const [i, token] of rest.entries()) {
    const last = i === rest.length - 1;
    if (complements.has(token)) {
      // A preposition introduces a noun, possibly after its determiner.
      if (last || complements.has(rest[i + 1])) return [];
    } else if (determiners.has(token)) {
      if (last) return [];
    } else if (capacities(token, at) && !(/^(?:à|de|d'|en)$/.test(rest[i - 1]) && infinitiveForm(token))) nouns.push(token);
    else return [];
  }
  // The noun next to the relative when it stands in a complement: au moment où…
  const adjacent = nouns.at(-1);
  if (!core.length) return [{ nouns, adjacent }];
  const gender = article === "le" ? "m" : article === "la" ? "f" : undefined;
  return cores.flatMap((head, h) => {
    if (!head?.noun || (gender && head.genders.size && !head.genders.has(gender))) return [];
    if (!cores.every((c, i) => i === h || c?.adjective)) return [];
    return [{ nouns: [core[h], ...nouns], adjacent }];
  });
}
/** The last word before the phrase, adverbs aside, is a verb, a presentative or
 * a preposition. A noun with its determiner is not: sur la place le seul témoin… */
function dependent(tokens: string[]) {
  const i = tokens.findLastIndex((t) => !adverbial(t));
  if (i < 0) return false;
  const form = tokens[i].replace(/^(?:[cnjmts]|qu)'/, "");
  if (prepositions.has(form) || /-(?:moi|toi|lui|nous|vous|leur|ce)$/.test(form)) return true;
  if (determiners.has(tokens[i - 1])) return false;
  return finiteReadings(form).length > 0 || participleVerbs(form).length > 0 || infinitiveVerbs(form).length > 0;
}
function superlativePhrases(left: string, trigger: RegExpMatchArray) {
  const { article, degree, words, relative } = trigger.groups!;
  // The clause of the phrase opens after the last conjunction, relative or
  // interrogative word: dis-moi pourquoi le seul témoin affirme que…
  const clauseStart = split(
    left
      .split(
        /,|(?:^|[ '])(?:que|qui|dont|où|et|ou|mais|car|si|quand|lorsque|puisque|quoique|comme|pourquoi|comment|combien|lequel|laquelle|lesquels|lesquelles) |qu'/,
      )
      .at(-1)!,
  );
  const subjectRelative = relative === "qui ";
  const tokens = split(words);
  // le seul élève qui… / le seul qui… / le meilleur de mes amis que…
  if (!degree) return nounPhrases(tokens, article, { dependent: dependent(clauseStart), subjectRelative });
  // le livre le plus intéressant (du monde): the noun phrase stands before the superlative.
  const start = clauseStart.findLastIndex((t) => determiners.has(t) && !complements.has(t));
  const named = start < 0 ? [] : clauseStart.slice(start + 1);
  const at = { dependent: dependent(clauseStart), subjectRelative };
  const before = { dependent: dependent(clauseStart.slice(0, Math.max(start, 0))), subjectRelative };
  const [quality, ...rest] = tokens;
  const position = named.length ? before : at;
  if (!quality || !capacities(quality, position)?.adjective) return [];
  const following = nounPhrases(rest, article, position);
  // le plus jeune élève
  if (rest.length && !complements.has(rest[0])) return following;
  const antecedent = named.length && named.length <= 4 ? nounPhrases(named, clauseStart[start], before) : [];
  // le plus grand que j'aie vu: without a noun, only a known adjective is evidence.
  const heads = antecedent.length || !word(quality).adjective ? antecedent : [{ nouns: [] }];
  return heads.flatMap((head) =>
    following.map((complement) => ({ nouns: [...head.nouns, ...complement.nouns], adjacent: complement.adjacent })),
  );
}
/** The text of a clause after its first occurrence of a word. */
function beyond(text: string, token: string) {
  const at = new RegExp("(?<![\\p{L}'-])" + token + "(?![\\p{L}'-])", "u").exec(text);
  return at ? text.slice(at.index + token.length) : "";
}
/** The verbs a reading of the blank may have as its predicate, with the
 * participle when one is certain. The object, if any, belongs to the last verb
 * of the group and stands in the text that follows it: qu'il puisse donner. */
function predicates(m: Analysis, after: string) {
  if (m.participle) return [{ verb: m.verb, participle: m.participle, last: m.verb, rest: after }];
  if (!["avoir", "être"].includes(m.finite.i)) {
    const [next] = split(after.split(",")[0]);
    const governs = next && modals.has(m.verb.i) ? infinitiveVerbs(next) : [];
    if (!governs.length) return [{ verb: m.verb, participle: undefined, last: m.verb, rest: after }];
    return governs.map((last) => ({ verb: m.verb, participle: undefined, last, rest: beyond(after, next) }));
  }
  const next = governed(after);
  if (!next.participle) return [{ verb: m.verb, participle: undefined, last: m.verb, rest: after }];
  // An unidentified word that may be a participle leaves the predicate unknown.
  if (!next.certain) return [];
  const rest = beyond(after, next.participle);
  return participleVerbs(next.participle).map((verb) => ({ verb, participle: next.participle, last: verb, rest }));
}
/** An infinitive after de completes the noun, never avoir: la seule chance que
 * nous ayons de réussir. Pouvoir, savoir, rire… are also nouns: pas de pouvoir. */
function complementInfinitive(rest: string) {
  const [next, ...more] = split(rest.split(",")[0]);
  if (!/^d(?:e|')$/.test(next ?? "")) return false;
  const [first, second] = more.filter((t) => !/^(?:y|en|lui|leur|me|te|se|nous|vous|[mts]')$/.test(t));
  const pronoun = /^(?:le|la|les|l')$/.test(first ?? "");
  const form = (pronoun ? second : first) ?? "";
  // Only a verb of the index or of the lexicon: levure, cendre and ambre end like infinitives.
  if (!infinitiveVerbs(form).length && !word(form).verb) return false;
  // de le and de les contract before a noun: de le revoir holds an infinitive.
  return !word(form).noun || /^les?$/.test(first ?? "");
}
/** What the clause after que shows of the object que would stand for.
 * possible: the verb may take a direct object and the clause, read to its end,
 * has none. required: it cannot do without one, or the participle agrees with
 * the antecedent, so the clause would be incomplete unless que were its object.
 * moment: passer, vivre, perdre without the noun of time they take as an object. */
interface Gap {
  possible: boolean;
  required: boolean;
  moment: boolean;
}
function gapAfter(trigger: RegExpMatchArray, before: string, after: string, ms: Analysis[]): Gap {
  const gap = { possible: false, required: false, moment: false };
  const { article, words } = trigger.groups!;
  // le meilleur des élèves que j'aie eus: que may also stand for the complement.
  const several = article === "les" || split(words).some((t) => complements.has(t));
  // The subject follows a relative que. A preposition or conjunction there
  // belongs to another construction: ne lire le premier chapitre que quand…
  const tail = before.slice(trigger.index! + trigger[0].length);
  const [, next, cut] = /^([\p{L}-]*)(')?/u.exec(tail)!;
  const linked = [next, next + "e", next + "i"].slice(0, cut ? 3 : 1);
  if (linked.some((w) => prepositions.has(w) || conjunctions.has(w))) return gap;
  for (const m of ms) {
    const s = subjectOf(before, m.prefix);
    if (!agrees(s, m.person)) continue;
    const clitics = objectClitics(before, m.prefix);
    // The object is already there: qu'on le remarque, qu'il en a.
    if (clitics.some((c) => /^(?:le|la|les|l'|en)$/.test(c))) continue;
    // goûté: the participle of a transitive verb in -er outside the verb index.
    const [word, ...rest] = split(after).filter((t) => !adverbial(t));
    if (m.verb.i === "avoir" && !m.participle && !rest.length && /é$/.test(word ?? "") && article !== "la" && direct.has(word.replace(/é$/, "er")))
      gap.possible = true;
    for (const { verb, participle, last, rest } of predicates(m, after)) {
      // An attribute or an intransitive verb conjugated with être completes its clause.
      const passive = participle && !compoundTense({ ...m, verb }, clitics);
      if (passive || attributive.has(verb.i) || (verb.a === "e" && !reflexive(clitics, m.person))) continue;
      const reading = readAfter(rest);
      if (reading.parts.some((p) => p.kind === "object")) continue;
      // What stands between avoir and its participle: il a tout fait, il n'a rien
      // fait have their object there, il a bien fait and il a beaucoup donné need none.
      const between = !participle ? [] : m.participle ? split(m.middle) : split(after.slice(0, after.length - rest.length - participle.length));
      if (between.some((t) => /^(?:rien|tout|tous|toutes)$/.test(t))) continue;
      const bare = between.every((t) => adjunct(t) || /^(?:pas|jamais|point|guère)$/.test(t));
      if (participle && m.finite.i === "avoir" && !invariable.has(verb.i)) {
        // After avoir, the participle agrees with que: la raison qu'il a donnée.
        const agreed = [
          ...(article === "les" ? [] : [agree(verb, article === "la", false)]),
          ...(several ? [agree(verb, false, true), agree(verb, true, true)] : []),
        ];
        // Without that agreement, the clause is no relative: la preuve qu'il a donné sans compter.
        if (!agreed.includes(participle)) continue;
        if (participle !== verb.pp) gap.required = true;
      }
      const dative = clitics.every((c) => /^(?:lui|leur|y)$/.test(c));
      if (dative && bare && transitive.has(last.i) && only(reading, "negation")) gap.required = true;
      // Even before other complements, avoir needs its object: la seule preuve que nous ayons contre eux.
      if (dative && possession.has(last.i)) {
        const simple = reading.parts.every((p) => p.kind !== "prepositional" || p.words.length <= 3);
        if ((simple && only(reading, "adverb", "negation", "prepositional")) || complementInfinitive(rest)) gap.required = true;
      }
      if (temporalObjects.has(last.i) && only(reading)) gap.moment = true;
      if (direct.has(last.i) && only(reading, "adverb", "locution", "negation", "time", "prepositional", "of")) gap.possible = true;
    }
  }
  return gap;
}
/** The phrase is the attribute of être or a presentative (c'est, voici), or no
 * verb stands before it. After any other verb it may be an object or describe
 * the subject, and que may open the clause that the verb takes: elle a informé
 * le Premier ministre que…, elle a compris la première que…, elle a demandé la première où…. */
function presented(left: string) {
  // The clause of the phrase opens after the last conjunction or interrogative word.
  const main = left.split(/(?:^|[ ,'])(?:que|qui|dont|où|si|quand|lorsque|puisque|quoique|pourquoi|comment|combien) |qu'/).at(-1)!;
  const predicate = (text: string) => {
    const tokens = split(text);
    const verbs = tokens.flatMap((token, i) => {
      const [form] = token.replace(/^(?:[cnjmts]|qu)'/, "").split("-");
      const readings = [...finiteReadings(form).map((f) => f.verb), ...infinitiveVerbs(form), ...participleVerbs(form)];
      const known = word(form);
      // la note, la porte, ma chère amie; était, été and sommes are nouns too.
      const named = feminineNames.has(form) || ((known.noun || known.adjective) && determiners.has(tokens[i - 1] ?? ""));
      // en prévenant
      const gerund = tokens[i - 1] === "en" && /ant$/.test(form);
      if (/^(?:voici|voilà)$/.test(form)) return [true];
      return (readings.length || gerund || presentParticiple(form)) && !named ? [readings.some((v) => attributive.has(v.i))] : [];
    });
    return verbs.length ? verbs.every(Boolean) : undefined;
  };
  // From the phrase backwards, the first segment with a verb decides. A segment
  // without one must be proven to have none: il est las et oublie la première que….
  for (const segment of main.split(/,|(?:^| )(?:et|ou|mais|car|or|donc) /).reverse()) {
    const found = predicate(segment);
    if (found !== undefined) return found;
    if (!verbless(segment)) return false;
  }
  // Without a verb, the phrase is the subject.
  return true;
}
function superlativeRelative(before: string, trigger: RegExpMatchArray, value: string, after: string, ms: Analysis[]) {
  const phrases = superlativePhrases(before.slice(0, trigger.index), trigger);
  if (!phrases.length || !presented(before.slice(0, trigger.index))) return false;
  const { relative, words } = trigger.groups!;
  // The subject relative is followed by the verb and its pronouns only.
  if (relative === "qui ")
    return /^(?:(?:ne|me|te|se|nous|vous|le|la|les|lui|leur|y|en) |[nmtsl]')*$/.test(before.slice(trigger.index! + trigger[0].length)) && !subject.test(value);
  // le premier au moment où…, de la façon dont…: the clause belongs to the
  // locution in the complement, not to the superlative.
  if (/^(?:où|dont) $/.test(relative)) {
    // Nothing but the subject stands between the relative and the verb: in la
    // chose dont ils ont besoin pour remonter la pente [est], the relative clause is over.
    const tail = before.slice(trigger.index! + trigger[0].length);
    const locutions = phrases.every((p) => p.adjacent && (governsClause(p.adjacent) || locution(p.adjacent) || circumstance(p.adjacent)));
    return singleClause(tail) && ms.some((m) => relativeSubject(tail, m.prefix, m.person)) && !locutions;
  }
  const gap = gapAfter(trigger, before, after, ms);
  if (gap.required) return true;
  // que may also open a complete clause after an adjective or participle that
  // takes one (la seule personne sûre que…), after a noun that takes one (la
  // seule raison que…), or in a locution with the noun of the complement (le
  // premier de sorte que…). A verb that can be used without its object then
  // proves nothing: la seule preuve qu'il mange.
  const last = split(words).at(-1) ?? "";
  if (takesClause(last) || participleVerbs(last).some((v) => clausal.has(v.i))) return false;
  if (phrases.some((p) => p.nouns.some(governsClause) || (p.adjacent !== undefined && locution(p.adjacent)))) return false;
  // After a noun of time, que may mean the moment itself: le premier jour que nous mangeons ici.
  return phrases.some((p) => p.nouns.some(temporalNoun)) ? gap.moment : gap.possible;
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
/** Whether a reading is a compound tense. Undefined when the fixed text after
 * an auxiliary-only blank does not settle it. */
function compoundReading(q: Question, m: Analysis) {
  // A simple passive (seront envoyées) is not a futur antérieur. In
  // auxiliary-only blanks the participle can be in the fixed right context.
  const clitics = objectClitics(clause(q.before), m.prefix);
  if (m.participle) return compoundTense(m, clitics);
  if (!["avoir", "être"].includes(m.finite.i)) return false;
  const next = governed(q.after);
  if (!next.participle) return false;
  if (!next.certain) return undefined;
  return participleVerbs(next.participle).some((verb) => compoundTense({ ...m, verb }, clitics));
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
    const fits = (m: Analysis) => {
      if (m.tense !== tense || compound === undefined) return m.tense === tense;
      const reading = compoundReading(q, m);
      return reading === undefined || reading === compound;
    };
    if (readings.length && !readings.some(fits)) return false;
  }
  return true;
}

function negativeClause(text: string) {
  return /(?:^|[ '])(?:ne |n')/.test(text) && negative.test(text);
}

/** ne explétif, added or removed. It follows the subject and precedes every
 * other pronoun. The verb must be a subjunctive: an indicative after the same
 * words belongs to a relative (la peur qu'il avait), a consecutive (si peur
 * qu'il s'est caché) or il n'empêche que, where ne would deny the clause. */
function expletive(before: string, value: string, after: string, ms: Analysis[]) {
  const governedVerb = ms.filter((m) => m.tense === "subj");
  if (
    /(?:^|[ '])(?:ne |n')\s*(?:(?:se|te|me|le|la|les|lui|nous|vous|y|en) )*$/.test(before) ||
    negative.test(value + " " + after.split(/[.;:!?]/)[0]) ||
    !governedVerb.length
  )
    return [];
  // Personne, rien, aucun before the verb make ne a real negation, except after sans que.
  const tail = before.split(/(?<!\p{L})qu(?:e |')/u).at(-1)!;
  if (!/(?<!\p{L})sans qu(?:e |')/u.test(before) && negative.test(tail)) return [];
  const negated = /^((?:je|tu|il|elle|(?:l')?on|nous|vous|ils|elles|ce) )?(?:ne |n')(.*)$/.exec(value);
  if (negated) {
    const [, left = "", group] = negated;
    // ne … que is a restriction.
    return /\bqu(?:e |')/.test(group + " " + after) ? [] : withPrefix(left, group);
  }
  // After an elided subject or a pronoun in the fixed text, reflexive nous and
  // vous included, ne would have to be inserted outside the blank.
  const s = subjectOf(before, value);
  if (s.fixed.length || /(?:^|[ '])[cj]'$/.test(before)) return [];
  // A pronoun that opens the blank may be the subject, which keeps its place
  // before ne (qu'un jour [vous ne partiez]), or an object after it (que nous
  // [ne nous levions]). Where the subject is not proven, neither is the place of
  // ne, nor that the form is a verb: avant que [le cours] de Saturne…
  if (!governedVerb.some((m) => agrees(s, m.person))) return [];
  const left = s.site === "blank" ? s.lead : "";
  return withPrefix("ne ", value.slice(left.length)).flatMap((form) => withPrefix(left, form));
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

function generate(rule: Rule, before: string, value: string, after: string, ms: Analysis[], rivals: string[], around: Pick<Question, "before" | "after">) {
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
      // A bare auxiliary whose participle may stand in the fixed text is half
      // of a compound tense: it has no compound form of its own.
      return ms.flatMap((m) =>
        !m.participle && ["être", "avoir"].includes(m.verb.i) && governed(after).participle
          ? []
          : futureAlternatives(m, before, after, around),
      );
    case "expletive":
      return expletive(before, value, after, ms);
    case "inversion": {
      if (before.trim() === "encore") {
        const pp = governed(after).participle;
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
      return ms.flatMap((m) => agreementAlternatives(m, before, value, after, around));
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
      if (rule.id === "superlative") {
        // A form of être that is also one of another verb (je suis) is être, unless que proves an object.
        const main = ms.filter((m) => m.finite.i === "être");
        readings = (main.length && !/^que |^qu'/.test(trigger.groups!.relative) ? main : ms).filter((m) =>
          superlativeRelative(before, trigger, value, after, [m]),
        );
        if (!readings.length) continue;
      }
      if (["mood", "future", "scheduled", "expletive"].includes(rule.generate)) {
        const tail = before.slice(trigger.index + trigger[0].length);
        if (/(?:[,;:]|\bqu(?:e |')|\bqui )/.test(tail)) continue;
        // The verb of the blank must be the one the conjunction governs.
        if (/^(?:future|expletive)$/.test(rule.generate) && !singleClause(tail)) continue;
        if (rule.generate === "expletive") {
          const main = before.slice(0, trigger.index).split(",").at(-1)!;
          const fears = /^(?:peur|crainte|crai|redout)/.test(trigger[0]);
          if (trigger[0].startsWith("sans ") && !negativeClause(main) && !/^(?:personne|rien|aucune?s?)\b/.test(tail)) continue;
          // Nobody fears: il ne craint pas que, sans crainte que.
          if (fears && (negativeClause(main) || /\bsans (?:aucune )?$/.test(main))) continue;
          if (/^(?:peur|craintes?) /.test(trigger[0]) && !governsFear(main)) continue;
        }
        if (trigger[0] === "quand " && asksWhen(before.slice(0, trigger.index), q.after)) continue;
        if (rule.generate === "future" && trigger[0].startsWith("tant ")) {
          if (!negativeClause(tail + value + " " + after.split(",")[0])) continue;
        }
        // An overt noun subject, or relative qui with a noun antecedent,
        // cannot select first-person forms homographic with the third person.
        if (person < 0 && (tail.trim() || /qui $/.test(before)) && !/^(?:je |j'|tu |nous |vous )/.test(value)) {
          readings = readings.filter((m) => m.person === 2 || m.person === 5);
        }
      }
      for (const candidate of generate(rule, before, value, after, readings, rivals, q)) {
        const form = normAnswer(candidate);
        if (!form || form === value) continue;
        analyzed = true;
        // Every rule is held to the fixed text on the left of the blank.
        if (!joins(before, form)) continue;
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
