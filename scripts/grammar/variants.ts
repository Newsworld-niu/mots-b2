import assert from "node:assert/strict";
import { normAnswer } from "../../src/lib/grammar.ts";
import { readJson } from "./check-base.ts";
import {
  adjunct,
  attributive,
  circumstance,
  complements,
  conjunctions,
  determiners,
  governsClause,
  indirectReflexive,
  locution,
  modals,
  prepositionalUses,
  prepositions,
  split,
  takesClause,
  transitive,
  word,
  wordLists,
} from "./lexicon.ts";
import {
  analyze,
  agree,
  alternateSpellings,
  clause,
  compoundTense,
  finiteReadings,
  futureAlternatives,
  governed,
  infinitiveForm,
  infinitiveVerbs,
  inflections,
  joins,
  objectAfter,
  objectClitics,
  participleVerbs,
  reflexive,
  samePredicate,
  subject,
  subjectOf,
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
for (const list of wordLists) checkSource(list.source);
const proof = new Map(samples.map((s) => [s.id, new Set(s.right.map(keyOf))]));
const inverted = /-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles)(?: |$)/;
const negative = /(?:^|[ '])(?:pas|plus|jamais|rien|personne|aucun\p{L}*|nul\p{L}*|guère|point|ni)(?: |$|[,.!?;])/u;

// A superlative licenses the subjunctive only in a relative clause on its own
// noun phrase. Two independent conditions establish that: the words between
// the superlative and the pronoun form a noun phrase, and the clause leaves
// open the place the pronoun fills. Nouns are an open class, so a word missing
// from the lexicon may be one. Closed classes and verb forms cannot.
const thirdPerson = (form: string) => finiteReadings(form).some((f) => f.person === 2 || f.person === 5);
interface Position {
  /** The phrase depends on a verb, presentative or preposition of its clause, so it holds no main verb. */
  dependent: boolean;
  subjectRelative: boolean;
}
function capacities(form: string, at: Position) {
  const known = word(form);
  if (known.closed || known.other) return;
  const lexical = known.noun || known.adjective;
  // A finite form the lexicon knows neither as a noun nor as an adjective is
  // the verb of its clause: pourquoi le seul témoin affirme que… One it knows
  // may still be that verb when the phrase is a subject: Le seul élève pense que…
  if (thirdPerson(form) && (!lexical || (!at.dependent && !at.subjectRelative))) return;
  return {
    noun: known.noun || !lexical,
    adjective: known.adjective || !lexical || participleVerbs(form).length > 0,
    genders: known.genders,
  };
}
/** The present participles that are never adjectives (those are savant, and
 * none for avoir and être), so they keep their complement: sachant que… Other
 * forms in -ant cannot be told from adjectives without the verb's valency. */
const presentParticiple = (form: string) => /^(?:étant|ayant|sachant)$/.test(form);
/** Readings of adjectives, a noun, adjectives and noun complements. Each gives
 * the nouns it contains. Without a noun of its own (le seul de mes amis), the
 * phrase is the superlative used as a pronoun. A phrase is verbal when it holds
 * a verb that may govern what follows: la seule à montrer que…, sachant que… */
function nounPhrases(tokens: string[], article: string | undefined, at: Position) {
  const cut = tokens.findIndex((t) => complements.has(t));
  const core = cut < 0 ? tokens : tokens.slice(0, cut);
  const rest = cut < 0 ? [] : tokens.slice(cut);
  if (core.length > 4) return [];
  const cores = core.map((t) => capacities(t, at));
  const nouns: string[] = [];
  let verbal = tokens.some(presentParticiple);
  for (const [i, token] of rest.entries()) {
    const last = i === rest.length - 1;
    if (complements.has(token)) {
      // A preposition introduces a noun, possibly after its determiner.
      if (last || complements.has(rest[i + 1])) return [];
    } else if (determiners.has(token)) {
      if (last) return [];
    } else if (/^(?:à|de|d')$/.test(rest[i - 1]) && infinitiveForm(token)) verbal = true;
    else if (capacities(token, at)) nouns.push(token);
    else return [];
  }
  // The noun next to the relative when it stands in a complement: au moment où…
  const adjacent = nouns.at(-1);
  if (!core.length) return [{ nouns, adjacent, verbal }];
  const gender = article === "le" ? "m" : article === "la" ? "f" : undefined;
  return cores.flatMap((head, h) => {
    if (!head?.noun || (gender && head.genders.size && !head.genders.has(gender))) return [];
    if (!cores.every((c, i) => i === h || c?.adjective)) return [];
    return [{ nouns: [core[h], ...nouns], adjacent, verbal }];
  });
}
function superlativePhrases(left: string, trigger: RegExpMatchArray) {
  const { article, degree, words, relative } = trigger.groups!;
  // The clause of the phrase opens after the last conjunction, relative or
  // interrogative word: dis-moi pourquoi le seul témoin affirme que…
  const clauseStart = left
    .split(
      /,|(?:^|[ '])(?:que|qui|dont|où|et|ou|mais|car|si|quand|lorsque|puisque|quoique|comme|pourquoi|comment|combien|lequel|laquelle|lesquels|lesquelles) |qu'/,
    )
    .at(-1)!;
  const governors = clauseStart.match(/\p{L}+/gu) ?? [];
  const at = {
    dependent:
      governors.some((t) => finiteReadings(t).length > 0 || t === "voici" || t === "voilà") ||
      prepositions.has(governors.at(-1) ?? ""),
    subjectRelative: relative === "qui ",
  };
  const tokens = split(words);
  // le seul élève qui… / le seul qui… / le meilleur de mes amis que…
  if (!degree) return nounPhrases(tokens, article, at);
  const [quality, ...rest] = tokens;
  const adjective = quality ? capacities(quality, at)?.adjective : false;
  if (!adjective) return [];
  const following = nounPhrases(rest, article, at);
  // le plus jeune élève
  if (rest.length && !complements.has(rest[0])) return following;
  // le livre le plus intéressant (du monde): the noun phrase stands before the superlative.
  const preceding = split(left).slice(-5);
  const start = preceding.findLastIndex((t) => determiners.has(t) && !complements.has(t));
  const named = preceding.slice(start + 1);
  const antecedent = start < 0 || !named.length ? [] : nounPhrases(named, preceding[start], at);
  // le plus grand que j'aie vu: without a noun, only a known adjective is evidence.
  const heads = antecedent.length || !word(quality).adjective ? antecedent : [{ nouns: [], verbal: false }];
  return heads.flatMap((head) =>
    following.map((complement) => ({
      nouns: [...head.nouns, ...complement.nouns],
      adjacent: complement.adjacent,
      verbal: head.verbal || complement.verbal,
    })),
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
  if (!next.certain) return [undefined];
  const rest = beyond(after, next.participle);
  return participleVerbs(next.participle).map((verb) => ({ verb, participle: next.participle, last: verb, rest }));
}
/** A verb that cannot do without its object, and none in sight, neither as a
 * pronoun nor anywhere after the verb up to the end of the clause: the clause
 * lacks what que stands for. */
function lacksObject(verb: Analysis["verb"], clitics: string[], rest: string) {
  if (!transitive.has(verb.i) || clitics.some((c) => !/^(?:lui|leur|y)$/.test(c))) return false;
  const [next, ...more] = split(rest.split(",")[0]).filter((t) => !adjunct(t));
  if (next && /^d(?:e|')$/.test(next)) {
    // An infinitive after de completes the noun, never these verbs: la seule
    // chance que nous ayons de réussir. A noun there is the object: de la fièvre.
    const [first, second] = more.filter((t) => !/^(?:y|en|lui|leur|me|te|se|nous|vous|[mts]')$/.test(t));
    if (/^(?:le|la|les|l')$/.test(first ?? "")) return infinitiveVerbs(second ?? "").length > 0;
    return infinitiveForm(first ?? "");
  }
  // Adverbs and prepositional phrases may stand before the object: qu'elle a
  // depuis longtemps des doutes, qu'il a sans doute raison. Only a clause that
  // has nothing else up to its end lacks it: la seule preuve que nous ayons
  // contre eux. After a verb that also takes a prepositional complement
  // without an object, the phrase may be that complement: que la maison donne sur la mer.
  const { status, prepositional } = objectAfter(rest);
  return status === "absent" && !(prepositional && prepositionalUses.has(verb.i));
}
/** que is a relative pronoun only if the clause lacks the object or the place it stands for. */
function relativeClause(trigger: RegExpMatchArray, before: string, value: string, after: string, ms: Analysis[]) {
  const { relative, article } = trigger.groups!;
  const tail = before.slice(trigger.index! + trigger[0].length);
  // The subject relative is followed by the verb and its pronouns only.
  if (relative === "qui ") return { open: /^(?:(?:ne|me|te|se|nous|vous|le|la|les|lui|leur|y|en) |[nmtsl]')*$/.test(tail) && !subject.test(value), proven: false };
  if (relative === "dont " || relative === "où ") return { open: true, proven: false };
  // The subject follows a relative que. A preposition or conjunction there
  // belongs to another construction: ne lire le premier chapitre que quand…
  const [, next, cut] = /^([\p{L}-]*)(')?/u.exec(tail)!;
  const linked = [next, next + "e", next + "i"].slice(0, cut ? 3 : 1);
  if (linked.some((w) => prepositions.has(w) || conjunctions.has(w))) return { open: false, proven: false };
  let open = false,
    proven = false;
  for (const m of ms) {
    const clitics = objectClitics(before, m.prefix);
    // The object is already there: qu'on le remarque.
    if (clitics.some((c) => /^(?:le|la|les|l')$/.test(c))) continue;
    for (const predicate of predicates(m, after)) {
      if (!predicate) {
        open = true;
        continue;
      }
      const { verb, participle, last, rest } = predicate;
      const passive = participle && !compoundTense({ ...m, verb }, clitics);
      // An attribute or an intransitive verb conjugated with être completes its clause.
      const complete =
        passive || attributive.has(verb.i) || (verb.a === "e" && !reflexive(clitics, m.person));
      if (complete) continue;
      open = true;
      // Agreement with the antecedent shows the object stands before avoir: la raison qu'il a donnée.
      if (participle && m.finite.i === "avoir" && participleVerbs(participle).every((v) => v.pp !== participle))
        proven = true;
      // So does a verb left without the object it requires: la seule preuve
      // que nous ayons. A participle is that verb only where its agreement
      // with the antecedent would not show: la seule preuve qu'il a donné… is
      // not a relative, le seul argument qu'il ait trouvé is.
      if ((!participle || article === "le") && lacksObject(last, clitics, rest)) proven = true;
    }
  }
  return { open, proven };
}
function superlativeRelative(before: string, trigger: RegExpMatchArray, value: string, after: string, ms: Analysis[]) {
  const phrases = superlativePhrases(before.slice(0, trigger.index), trigger);
  if (!phrases.length) return false;
  const clause = relativeClause(trigger, before, value, after, ms);
  if (!clause.open) return false;
  const { relative, words } = trigger.groups!;
  // la seule à savoir qui…, où…: after a verb the clause is an indirect question.
  const verbal = phrases.every((p) => p.verbal);
  // le premier au moment où…, de la façon dont…: the clause belongs to the
  // locution in the complement, not to the superlative.
  if (/^(?:où|dont) $/.test(relative))
    return (
      !verbal &&
      !phrases.every((p) => p.adjacent && (governsClause(p.adjacent) || locution(p.adjacent) || circumstance(p.adjacent)))
    );
  if (relative === "qui ") return !verbal;
  // After a verb between the superlative and que (la seule à savoir que…, le
  // meilleur moyen de montrer que…), que belongs to that verb: no evidence
  // about the clause makes it a relative on the superlative.
  if (phrases.some((p) => p.verbal)) return false;
  // que may also open a complete clause after an adjective that takes one (la
  // seule personne sûre que…), after a noun that takes one (la seule raison
  // que…), or in a locution with the noun of the complement (le premier de
  // sorte que…). Then only a clause shown to lack its object is a relative.
  const ambiguous =
    takesClause(split(words).at(-1) ?? "") ||
    phrases.every((p) => p.nouns.some(governsClause) || (p.adjacent !== undefined && locution(p.adjacent)));
  return !ambiguous || clause.proven;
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

function expletive(before: string, value: string, after: string, ms: Analysis[]) {
  if (
    /(?:^|[ '])(?:ne |n')\s*(?:(?:se|te|me|le|la|les|lui|nous|vous|y|en) )*$/.test(before) ||
    negative.test(value + " " + after.split(/[.;:!?]/)[0]) ||
    !ms.length
  )
    return [];
  // ne follows the subject and precedes every other pronoun. After an elided
  // subject or a pronoun in the fixed text, reflexive nous and vous included,
  // it would have to be inserted outside the blank. Where the subject is not
  // known, neither is the place of ne.
  const s = subjectOf(before, value);
  if (s.site === "unknown" || s.fixed.length || /(?:^|[ '])[cj]'$/.test(before)) return [];
  // A blank that holds the subject keeps it before ne: qu'un jour [vous ne partiez].
  const left = s.lead;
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
      // A bare auxiliary whose participle may stand in the fixed text is half
      // of a compound tense: it has no compound form of its own.
      return ms.flatMap((m) =>
        !m.participle && ["être", "avoir"].includes(m.verb.i) && governed(after).participle
          ? []
          : futureAlternatives(m, before, after),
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
      return ms.flatMap((m) => {
        if (!m.participle || m.finite.i !== "être" || m.verb.pp === "été") return [];
        // The gender left open is that of a personal pronoun alone, not of a
        // noun or of coordinated subjects: mon frère et moi nous serons retrouvés.
        const s = subjectOf(before, m.prefix);
        const pronoun = s.pronoun ?? "";
        if (!/^(?:je|j'|tu|nous|vous|on)$/.test(pronoun)) return [];
        // A reflexive pronoun that is an indirect object leaves the participle invariable: nous nous sommes parlé.
        if (indirectReflexive.has(m.verb.i) && reflexive([...s.fixed, ...s.typed], m.person)) return [];
        const numbers = /^(?:on|vous)$/.test(pronoun) ? [false, true] : [m.person >= 3];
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
      if (rule.id === "superlative" && !superlativeRelative(before, trigger, value, after, ms)) continue;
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
