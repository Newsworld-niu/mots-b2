import {
  adverbial,
  attributive,
  degrees,
  directReflexive,
  floatingQuantifier,
  invariable,
  negationEnd,
  places,
  postverbal,
  temporalNoun,
  twoAuxiliaries,
  word,
} from "./lexicon.ts";
import {
  agrees,
  companions,
  describesPerson,
  neutral,
  only,
  opensClause,
  presentsSpeaker,
  readAfter,
  subjectOf,
  subjectPerson,
  words,
  type Reading,
  type Subject,
} from "./clauses.ts";
import {
  agree,
  analyze,
  clause,
  forms,
  infinitiveVerbs,
  plainVerb,
  samePredicate,
  withPrefix,
  type Analysis,
  type Verb,
} from "./morphology.ts";

// Every function that returns forms here starts from no form and adds one only
// when the sentence proves each choice it depends on: the subject and its
// person, the auxiliary, the object, the agreement and the place of adverbs.

const reflexives = ["me", "te", "se", "nous", "vous", "se"];
const negation = (form: string) => /^n[e']$/.test(form);
const pronouns = (s: Subject) => [...s.fixed, ...s.typed].filter((c) => !negation(c));
/** Object and reflexive pronouns between the subject and the verb: those in the
 * fixed text after the subject, then those typed inside the blank. */
export const objectClitics = (before: string, prefix: string) => pronouns(subjectOf(before, prefix));
/** A pronoun is reflexive only in the person of the subject: tu te lèves, but tu me vois. */
export function reflexive(clitics: string[], person: number) {
  return clitics.some((c) => c.replace(/'$/, "e") === reflexives[person]);
}
const directPronoun = (c: string) => /^(?:le|la|les|l')$/.test(c);
/** être with the participle of a verb conjugated with avoir is a passive, not a
 * compound tense. The entry of a pronominal verb takes être only as such: la
 * main sera levée is a passive. */
export function compoundTense(m: Analysis, clitics: string[]) {
  return m.finite.i !== "être" || reflexive(clitics, m.person) || (!m.verb.p && m.verb.a.includes("e"));
}
/** sortir, monter, passer…, and entrer in its transitive use: avoir with a direct object, être without one. */
const bothAuxiliaries = (verb: Verb) => verb.a === "ae" || twoAuxiliaries.has(verb.i);

/** The reflexive pronoun is proven to be the only direct object: the verb takes
 * it as such, no other object pronoun stands before it, and the clause after
 * the verb holds nothing but adverbs, nouns of time and prepositional phrases.
 * An object after the verb (elle s'est lavé les mains), an infinitive (elle
 * s'est fait aider), a fixed phrase (elle s'est rendu compte) or anything the
 * reader does not cover leaves it open. */
function reflexiveObject(verb: Verb, clitics: string[], after: Reading) {
  return directReflexive.has(verb.i) && !clitics.some(directPronoun) && only(after, "adverb", "time", "prepositional");
}

/** The auxiliary of a verb's compound tenses in its context, or undefined when
 * the context does not prove it. */
function auxiliaryOf(verb: Verb, clitics: string[], person: number, s: Subject, after: Reading): "avoir" | "être" | undefined {
  if (reflexive(clitics, person)) return reflexiveObject(verb, clitics, after) ? "être" : undefined;
  // Without its reflexive pronoun, the entry of a pronominal verb is the plain
  // verb: tu lèveras la main → tu auras levé la main.
  const plain = verb.p ? plainVerb(verb.i) : verb;
  if (!plain) return;
  if (bothAuxiliaries(plain)) {
    if (clitics.some(directPronoun)) return "avoir";
    // me, te, nous, vous, lui, leur, y and en may be direct or indirect objects, or adverbial.
    if (clitics.length) return;
    // The object directly follows the verb and nothing but adverbs follows it:
    // la poubelle. A noun of time (un moment), an ordinal (la première), an
    // adjective after the noun (la tête haute) or another phrase (une valise à
    // la main) may describe the subject instead.
    if (after.parts[0]?.kind === "object") {
      const { parts, end } = after;
      return !s.temporal && parts[0].plain && parts.length === 1 && (end === "text" || end === "clause") ? "avoir" : undefined;
    }
    const placed = after.parts.every((p) => p.kind !== "prepositional" || places.has(p.words[0]));
    return only(after, "adverb", "prepositional") && placed ? "être" : undefined;
  }
  if (plain.a === "a") return "avoir";
  // A noun after a verb of movement is its inverted subject, or an attribute.
  // Before a noun of time, another one may be an adjunct: quand cette année viendra le printemps.
  return only(after, "adverb", "prepositional", "of", ...(s.temporal ? [] : ["time" as const])) ? "être" : undefined;
}
/** The participle of a compound tense, or undefined when its agreement is not proven. */
function participleOf(m: Analysis, aux: "avoir" | "être", s: Subject, clitics: string[], after: Reading, described: (pronoun: string) => boolean) {
  const person = m.person;
  if (aux === "être") {
    const plural = person >= 3;
    // The gender of the subject's head noun, in the number of the verb. An
    // unagreed participle is not a form of the verb: without the gender, none is given.
    const gender = s.plural === undefined || s.plural === plural ? s.gender : undefined;
    if (!gender || (/^(?:je|j'|tu|nous|vous|on)$/.test(s.pronoun ?? "") && described(s.pronoun!))) return;
    return agree(m.verb, gender === "f", plural);
  }
  // After avoir the participle agrees with a direct object placed before it.
  // les is always a direct object of unknown gender, and so is elided l'.
  // nous and vous are plural when direct and invariable when indirect.
  if (clitics.some((c) => /^(?:les|l'|nous|vous)$/.test(c))) return;
  // la may be the object of an infinitive: tu l'auras fait venir.
  if (clitics.includes("la")) return only(after, "adverb", "time", "prepositional") ? agree(m.verb, true, false) : undefined;
  // me and te read as a man unless the sentence shows somebody else.
  const speaker = clitics.find((c) => /^(?:me|te|m'|t')$/.test(c));
  if (speaker && described(speaker.startsWith("m") ? "je" : "tu")) return;
  // le, an indirect object, or no object.
  return m.verb.pp;
}
/** The word after the blank keeps its place after the participle. Short adverbs
 * and quantifiers stand before it (aura tout compris, seront tous partis). */
function keepsPlace(after: string) {
  const [first, second] = words(after);
  if (first === undefined || postverbal.has(first)) return true;
  // plus tôt, très froid, assez de temps
  if (degrees.has(first)) return second !== undefined && (/^d[e']$/.test(second) || postverbal.has(second) || word(second).adjective);
  // tout le travail, tous les jours
  if (/^tou(?:t|te|s|tes)$/.test(first)) return second !== undefined && readAfter(after).parts.length > 0;
  return !adverbial(first) && !negationEnd(first);
}
/** il sera midi, il sera tard: the time itself has no completed stage. */
function tellsTime(m: Analysis, s: Subject, after: string) {
  return m.verb.i === "être" && s.pronoun === "il" && words(after).some((t) => temporalNoun(t) || /^(?:tôt|tard)$/.test(t));
}

/** The whole text on each side of the blank. The gender of a pronoun may show
 * in another sentence than its own. */
interface Sides {
  before: string;
  after: string;
}
/** The futur antérieur of a futur simple, and the reverse. */
export function futureAlternatives(m: Analysis, before: string, after: string, around: Sides) {
  if (m.tense !== "fut") return [];
  // Without its subject, neither the person, the gender nor the function of the pronouns is known.
  const s = subjectOf(before, m.prefix);
  if (!agrees(s, m.person)) return [];
  const clitics = pronouns(s);
  const reading = readAfter(after);
  if (m.participle) {
    if (!compoundTense(m, clitics)) return [];
    // la valise sera montée may be a passive. A person who sera monté(e) is not carried by anybody.
    const passive = m.finite.i === "être" && !reflexive(clitics, m.person) && bothAuxiliaries(m.verb);
    if (passive && !(s.pronoun && only(reading, "adverb", "time", "prepositional", "of") && !words(after).includes("par"))) return [];
    return forms(m.verb, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + (m.middle ? " " + m.middle.trim() : "")));
  }
  // In a compound tense the second half of the negation stands before the
  // participle. Only one that is typed in the blank can move there; another,
  // or ne … que, would have to change the fixed text.
  const typed = m.suffix.split(" ").filter(Boolean);
  if ([...s.fixed, ...s.typed].some(negation) && !typed.some(negationEnd)) return [];
  // An adverb of degree typed last may modify the next word: il fera moins [chaud].
  const modifier = typed.at(-1) ?? "";
  const modifies = degrees.has(modifier) && !(modifier === "plus" && [...s.fixed, ...s.typed].some(negation)) && words(after).length > 0;
  if (modifies || typed.some((w) => postverbal.has(w)) || !keepsPlace(after) || tellsTime(m, s, after)) return [];
  const aux = auxiliaryOf(m.verb, clitics, m.person, s, reading);
  // ce before aura is written ç': no form of the blank shows it.
  if (!aux || (aux === "avoir" && /^c[e']$/.test(s.pronoun ?? ""))) return [];
  const pp = participleOf(m, aux, s, clitics, reading, (pronoun) =>
    describesPerson(pronoun, around.before, around.after) || !neutral(before, pronoun) || !neutral(after, pronoun));
  if (!pp) return [];
  return forms(plainVerb(aux)!, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + m.suffix + " " + pp));
}

/** The clause of an intransitive participle holds nothing but adverbs, nouns of
 * time and prepositional phrases up to its end. Two constructions follow it
 * without describing the subject: the infinitive after a verb of movement (nous
 * étions passés voir…), and a new clause with its own subject after a comma. */
function completed(verb: Verb, reading: Reading) {
  const kinds = ["adverb", "time", "prepositional", "of"] as const;
  if (only(reading, ...kinds)) return true;
  if (!reading.parts.every((p) => (kinds as readonly string[]).includes(p.kind))) return false;
  if (reading.end === "comma") return opensClause(reading.rest);
  const [next = ""] = reading.rest;
  return !attributive.has(verb.i) && reading.parts.every((p) => p.kind === "adverb") && infinitiveVerbs(next).length > 0 && !word(next).noun;
}

/** The other genders, and after on and vous the other numbers, of a participle
 * that agrees with a personal pronoun. Nothing else in the sentence may show
 * who the pronoun stands for, and the participle must be proven to agree with
 * the subject: not with an object, nor invariable. */
export function agreementAlternatives(m: Analysis, before: string, value: string, after: string, around: Sides) {
  if (!m.participle || m.finite.i !== "être" || m.verb.pp === "été" || invariable.has(m.verb.i)) return [];
  // Vous êtes tous venus, elles sont toutes parties: the quantifier shows the gender.
  if (m.middle.split(" ").some(floatingQuantifier)) return [];
  // The gender left open is that of a personal pronoun alone, not of a noun or
  // of coordinated subjects: mon frère et moi nous serons retrouvés.
  const s = subjectOf(before, m.prefix);
  if (!/^(?:je|j'|tu|nous|vous|on)$/.test(s.pronoun ?? "") || !agrees(s, m.person)) return [];
  const clitics = pronouns(s);
  const reading = readAfter(after);
  const pronominal = reflexive(clitics, m.person);
  // With être alone the clause after the participle must be read to its end. An
  // attribute there shows the gender: arrivé le premier, parti un peu déçu.
  const proven = pronominal ? reflexiveObject(m.verb, clitics, reading) : !clitics.some((c) => !/^(?:y|en)$/.test(c)) && completed(m.verb, reading);
  if (!proven) return [];
  // Marie et moi, nous…: a woman among them, so both genders remain possible.
  const others = companions(before);
  if (others && !others.women) return [];
  // No other word of the sentence shows who the pronoun stands for.
  if (!neutral(others ? others.rest : before, s.pronoun) || !neutral(after, s.pronoun)) return [];
  if (presentsSpeaker(around.before) || describesPerson(s.pronoun!, others ? "" : around.before, around.after)) return [];
  const numbers = s.pronoun === "vous" || (s.pronoun === "on" && !others) ? [false, true] : [m.person >= 3 || s.pronoun === "on"];
  const agreed = numbers.flatMap((plural) => [true, false].map((feminine) => agree(m.verb, feminine, plural)));
  // on may keep the masculine singular even for several people: Claire et moi, on s'est vu.
  if (s.pronoun === "on" && others) agreed.push(m.verb.pp);
  // nous nous sommes lavé: an invariable participle shows that the pronoun is not the object.
  if (!agreed.includes(m.participle)) return [];
  return agreed.map((pp) => value.slice(0, -m.participle!.length) + pp);
}

export function indicativeDistractors(d: { s: string; b: [number, number]; ans: string; o: string[] }) {
  const before = clause(d.s.slice(0, d.b[0]));
  if (!/\bil arriv\p{L}* qu(?:e |')/u.test(before)) return { verbs: [], bad: [] };
  const subject = subjectPerson(before);
  const readings = analyze(d.ans).filter((m) => m.tense === "subj" && (subject < 0 || m.person === subject));
  return {
    verbs: [...new Set(readings.flatMap((m) => [m.finite.i, m.verb.i]))],
    bad: d.o.filter(
      (opt) =>
        opt !== d.ans &&
        analyze(opt).some((b) => b.tense !== "subj" && b.tense !== "cond" && readings.some((a) => samePredicate(a, b))),
    ),
  };
}
