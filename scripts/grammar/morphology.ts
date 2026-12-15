import { CONTEXT_CONJ_ITEMS } from "../../src/lib/conj-context.ts";
import { conjugate } from "../conjugation/engine.ts";
import { readJson } from "./check-base.ts";
import { are1990OrthographyVariants, normAnswer } from "../../src/lib/grammar.ts";
import { agree as agreeParticiple, startsWithFrenchVowel } from "../../src/lib/conjugation.ts";
import {
  adjunct,
  adverbial,
  complements,
  conjunctions,
  determiners,
  floatingQuantifier,
  indirectReflexive,
  marking,
  negationEnd,
  negator,
  prepositions,
  pronounWords,
  split,
  temporalModifier,
  temporalNoun,
  word,
} from "./lexicon.ts";

export type Tense = "pres" | "imp" | "fut" | "cond" | "subj";
interface Verb {
  i: string;
  a: "a" | "e" | "ae";
  /** The entry of a pronominal verb (se lever), whose plain verb has an entry of its own. */
  p?: number;
  pp: string;
  f: Record<Tense, string[]>;
  alt?: Record<string, string[]>;
}
interface Finite {
  verb: Verb;
  tense: Tense;
  person: number;
  word: string;
}
export interface Analysis extends Finite {
  finite: Verb;
  prefix: string;
  suffix: string;
  participle?: string;
  middle: string;
}
const finite = new Map<string, Finite[]>();
const participles = new Map<string, Verb[]>();
const infinitives = new Map<string, Verb[]>();
const atlasVerbs = readJson<{ verbs: Record<string, Verb> }>("public/atlas/conj.json").verbs;
const verbs = Object.values(atlasVerbs);
// The separate, reviewed conjugation exercises include lemmas absent from
// the atlas. Use only their infinitives, never the exercises' answers.
for (const lemma of new Set(CONTEXT_CONJ_ITEMS.map((item) => item.verb))) {
  const c = conjugate(lemma);
  if (c && !verbs.some((v) => v.i === c.inf)) verbs.push({ i: c.inf, a: c.aux, pp: c.pp, f: c.forms, alt: c.alt });
}
const auxiliaries = verbs.filter((v) => ["avoir", "être"].includes(v.i));
function put<T>(index: Map<string, T[]>, word: string, value: T) {
  if (!word) return;
  if (!index.has(word)) index.set(word, []);
  index.get(word)!.push(value);
}
function forms(v: Verb, tense: Tense, person: number) {
  return [v.f[tense][person], ...(v.alt?.[tense + ":" + person] ?? [])].filter(Boolean);
}
export function citedForms(reference: string) {
  const match = /^conj:([^/]+)\/(pres|imp|fut|cond|subj)\/([0-5])$/.exec(reference);
  if (!match || !Object.hasOwn(atlasVerbs, match[1])) throw Error("Unknown conjugation: " + reference);
  return forms(atlasVerbs[match[1]], match[2] as Tense, Number(match[3]));
}
export function agree(v: Verb, feminine: boolean, plural: boolean) {
  return agreeParticiple(v.pp, feminine && !v.pp.endsWith("e"), plural);
}
for (const v of verbs) {
  put(infinitives, v.i, v);
  for (const tense of Object.keys(v.f) as Tense[]) {
    for (let person = 0; person < 6; person++) {
      for (const word of forms(v, tense, person)) put(finite, word, { verb: v, tense, person, word });
    }
  }
  for (const word of new Set([v.pp, agree(v, true, false), agree(v, false, true), agree(v, true, true)]))
    put(participles, word, v);
}

const clitics = /^(?:(?:je|tu|il|elle|on|nous|vous|ils|elles|ne|se|me|te|le|la|les|lui|leur|y|en|ce) |[jnstmcl]')*$/u;
const adverbs = (text: string) => text.split(" ").filter(Boolean).every(adverbial);
export const subject = /^(?:(?:je|tu|il|elle|on|nous|vous|ils|elles|ce) |[jc]')/;
/** The person of each subject pronoun, and of each stressed pronoun in a coordinated subject. */
const subjectPronouns: Record<string, number> = { je: 0, "j'": 0, tu: 1, il: 2, elle: 2, on: 2, ce: 2, "c'": 2, nous: 3, vous: 4, ils: 5, elles: 5 };
const stressedPronouns: Record<string, number> = { moi: 0, toi: 1, lui: 2, elle: 2, nous: 3, vous: 4, eux: 5, elles: 5 };
const pronounPerson = (form: string) => (Object.hasOwn(subjectPronouns, form) ? subjectPronouns[form] : -1);

/** The words of a text and its commas. Elided words (j', qu', l'…) stand apart from the next word. */
export const words = (text: string) =>
  text.replace(/[’‘]/g, "'").match(/aujourd'hui|quelqu'une?s?|presqu'île|jusqu'(?:à|au|aux)|[\p{L}-]+'?|,/gu) ?? [];

/** A whole editable verb group only. An unknown token does not license a guess
 * based on a homographic auxiliary or a participle taken in isolation. */
export function analyze(input: string): Analysis[] {
  const value = normAnswer(input);
  const result: Analysis[] = [];
  for (const token of value.matchAll(/\p{L}+/gu)) {
    const prefix = value.slice(0, token.index);
    if (!clitics.test(prefix)) continue;
    // A rival read directly from the options must obey the same elision
    // constraints as a generated inflection.
    if (!withPrefix(prefix, token[0]).includes(prefix + token[0])) continue;
    const suffix = value.slice(token.index! + token[0].length);
    const tail = suffix.replace(/^-(?:t-)?(?:je|tu|il|elle|on|nous|vous|ils|elles)(?= |$)/, "");
    if (tail && !tail.startsWith(" ")) continue;
    const embedded = prefix.match(subject)?.[0];
    const inverted = suffix.match(/^-(?:t-)?(je|tu|il|elle|on|nous|vous|ils|elles)(?= |$)/)?.[1];
    const person = pronounPerson((inverted ?? embedded ?? "").trim());
    for (const f of finite.get(token[0]) ?? []) {
      if (person >= 0 && f.person !== person) continue;
      const head = { ...f, prefix, suffix, finite: f.verb, middle: "" };
      if (adverbs(tail)) result.push(head);
      if (!auxiliaries.includes(f.verb) || !tail) continue;
      const pp = tail.slice(tail.lastIndexOf(" ") + 1);
      const middle = tail.slice(1, tail.length - pp.length);
      if (!adverbs(middle)) continue;
      for (const verb of participles.get(pp) ?? []) {
        result.push({ ...head, verb, middle, participle: pp });
      }
    }
  }
  return result;
}

function expandedPrefix(prefix: string) {
  return prefix.replace(/\b([jnstmc])'/g, "$1e ").replace(/\bl'/g, "l' ");
}
function samePrefix(a: string, b: string) {
  const left = expandedPrefix(a).split(" ");
  const right = expandedPrefix(b).split(" ");
  return left.length === right.length && left.every((token, i) =>
    token === right[i] ||
    (token === "l'" && /^(le|la)$/.test(right[i])) ||
    (right[i] === "l'" && /^(le|la)$/.test(token)),
  );
}
export function withPrefix(prefix: string, word: string): string[] {
  const vowel = startsWithFrenchVowel(word.split(/[ -]/)[0]);
  // An elided object gives no evidence for choosing le over la or vice versa.
  if (/l'$/.test(prefix) && !vowel) return [];
  const full = prefix.replace(/([jnstmc])'$/, "$1e ");
  return [(vowel ? full.replace(/(^| )([jnstmcl]e|la) $/, (_, start, clitic) => start + clitic[0] + "'") : full) + word];
}
export function inflections(m: Analysis, tense: Tense) {
  return forms(m.finite, tense, m.person).flatMap((w) => withPrefix(m.prefix, w + m.suffix));
}
export function alternateSpellings(m: Analysis) {
  return forms(m.finite, m.tense, m.person)
    .filter((w) => w !== m.word && !are1990OrthographyVariants(m.word, w))
    .flatMap((w) => withPrefix(m.prefix, w + m.suffix));
}

/** Finite readings of one word, and the verbs of which it is a participle or the infinitive. */
export const finiteReadings = (form: string) => finite.get(form) ?? [];
export const participleVerbs = (form: string) => participles.get(form) ?? [];
export const infinitiveVerbs = (form: string) => infinitives.get(form) ?? [];

// Elision at the left edge of the blank cannot be repaired inside the blank:
// the fixed text already shows j' or je, and only one of them fits the form.
const elided = /(?:^|[ '-])(?:[cdjlmnst]|qu|jusqu|lorsqu|puisqu|quoiqu)'$/;
const elidable = /(?:^|[ '-])(?:je|ce|le|la|ne|que|se|me|te|de|jusque|lorsque|puisque|quoique) $/;
/** Whether a form typed into the blank joins the fixed text on its left. */
export function joins(before: string, form: string) {
  const first = form.split(/[ -]/)[0];
  const vowel = startsWithFrenchVowel(first);
  if (elided.test(before)) return vowel;
  if (elidable.test(before)) return !vowel;
  if (/(?:^|[ '-])si $/.test(before)) return !/^ils?$/.test(first);
  return true;
}

const shaped = /(?:[éiuû]|is|it|ait|int|ert|ort|os|ous)(?:e|s|es)?$/;
export interface Governed {
  /** A participle of the indexed verbs, or a word that may be one. */
  participle?: string;
  /** Only adverbs separate the blank from an indexed participle, or nothing in
   * the clause resembles a participle. Otherwise the structure is unknown. */
  certain: boolean;
}
/** What a bare avoir or être in the blank governs in the fixed text to its
 * right: its own participle makes the two a compound tense. */
export function governed(after: string): Governed {
  let adjacent = true;
  let possible: string | undefined;
  for (const token of after.toLowerCase().normalize("NFC").split(/[,.;:!?]/)[0].match(/[\p{L}'-]+/gu) ?? []) {
    if (participles.has(token)) return { participle: token, certain: adjacent };
    if (adjacent && adverbial(token)) continue;
    adjacent = false;
    const known = word(token);
    // A word of this shape may be the participle of a verb outside the index,
    // unless the lexicon knows it only as a noun or as a function word.
    if (shaped.test(token) && !known.closed && !(known.noun && !known.adjective)) possible ??= token;
  }
  return { participle: possible, certain: !possible };
}

const reflexives = ["me", "te", "se", "nous", "vous", "se"];

/** A word that may be a noun or an adjective of a noun phrase: neither a function
 * word nor a verb form the lexicon knows in no other use. Names are such words. */
function nominal(form: string) {
  if (form === ",") return false;
  const known = word(form);
  return !known.closed && !(finiteReadings(form).length > 0 && !known.noun && !known.adjective);
}
/** An infinitive: the verb index or the lexicon names it, or it has the shape of
 * one and no other reading. */
export function infinitiveForm(form: string) {
  const known = word(form);
  if (infinitiveVerbs(form).length || known.verb) return true;
  return /(?:er|ir|re)$/.test(form) && !known.noun && !known.adjective && !known.closed && !known.other;
}
/** Pronouns that may follow a preposition: pour nous, contre eux, sans cela. */
const prepositional = (form: string) =>
  pronounWords.has(form) && !/^(?:je|tu|il|on|ils|me|te|se|y|qui|quoi|dont|où|lequel|laquelle|lesquels|lesquelles|auquel|duquel)$/.test(form);
const partitive = /^(?:de|d'|du|des)$/;
/** Where the complement of a preposition ends: a pronoun, an adverb of time or
 * place, or one noun, with or without its determiner. -1 when it is something
 * else (an infinitive, an incomplete phrase), or when another noun or
 * adjective follows: in sans doute raison or pour l'instant raison, the second
 * word may belong to the phrase or be the object itself. */
function complementEnd(tokens: string[], start: number) {
  const first = tokens[start];
  if (first === undefined) return -1;
  if (prepositional(first) || adjunct(first)) return start + 1;
  let k = start;
  if (/^tou(?:t|te|s|tes)$/.test(first) && determiners.has(tokens[k + 1] ?? "")) k++;
  if (determiners.has(tokens[k]) && !partitive.test(tokens[k])) k++;
  const noun = tokens[k];
  if (noun === undefined || !nominal(noun) || infinitiveForm(noun) || nominal(tokens[k + 1] ?? ",")) return -1;
  return k + 1;
}
const preposition = (form: string) => prepositions.has(form) || /^(?:au|aux|d'|jusqu'(?:à|au|aux))$/.test(form);
/** Words that open another clause: a subordinating conjunction or a relative pronoun. */
const subordinator = (form: string) =>
  /^(?:que|qu'|qui|dont|où|quand|lorsque|lorsqu'|puisque|puisqu'|quoique|quoiqu'|parce|tandis|afin|lequel|laquelle|lesquels|lesquelles)$/.test(form);

export interface ObjectAfter {
  /** absent: only adverbs of time, place or manner, the second half of a
   * negation and complete prepositional phrases stand between the verb and the
   * end of its clause. present: a noun phrase with its own determiner does.
   * unknown: anything else, which may or may not be the object (a bare noun or
   * adjective, a partitive, a noun complement, a time phrase, an infinitive). */
  status: "present" | "absent" | "unknown";
  /** A prepositional phrase stands there. */
  prepositional: boolean;
}
/** What the words after a verb show of its direct object, up to the end of its clause. */
export function objectAfter(rest: string): ObjectAfter {
  const tokens = words(rest);
  let prepositional = false;
  const result = (status: ObjectAfter["status"]) => ({ status, prepositional });
  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i];
    if (token === ",") {
      // A comma closes the clause before a new one, or opens an incise.
      const next = tokens[i + 1];
      if (next === undefined || subordinator(next) || conjunctions.has(next) || pronounPerson(next) >= 0) break;
      if (adjunct(next) || preposition(next)) {
        i++;
        continue;
      }
      return result("unknown");
    }
    if (subordinator(token)) break;
    // ne … pas, jamais, guère, point: plus and rien may also be the object (il a plus, il n'a rien).
    if (adjunct(token) || (negator(token) && !/^(?:plus|rien)$/.test(token))) {
      i++;
      continue;
    }
    if (partitive.test(token)) return result("unknown");
    if (preposition(token)) {
      // pour que, avant que, sans que: the preposition opens another clause.
      if (/^qu(?:e|')$/.test(tokens[i + 1] ?? "")) break;
      const end = complementEnd(tokens, i + 1);
      // A complement after the noun may belong to it or be the object: pour son frère des cadeaux.
      if (end < 0 || /^(?:de|d'|du|des|à|au|aux)$/.test(tokens[end] ?? "")) return result("unknown");
      prepositional = true;
      i = end;
      continue;
    }
    if (determiners.has(token)) {
      let end = i + 1;
      while (end < tokens.length && nominal(tokens[end])) end++;
      const named = tokens.slice(i + 1, end);
      // A noun of time may be an adjunct (il rentrera ce soir) or the object (il passera la soirée).
      if (!named.length || named.some((t) => temporalNoun(t) || infinitiveForm(t))) return result("unknown");
      return result("present");
    }
    return result("unknown");
  }
  return result("absent");
}

export interface Subject {
  /** fixed: the subject stands in the text before the blank; blank: it opens
   * the blank; unknown: the clause does not show where it is. */
  site: "fixed" | "blank" | "unknown";
  /** The person of a pronoun or of coordinated subjects; -1 for a noun, a name or relative qui. */
  person: number;
  /** The gender and number the subject shows, when it shows them. */
  gender?: "m" | "f";
  plural?: boolean;
  /** The subject pronoun that opens the blank. */
  lead: string;
  /** The subject when it is a single personal pronoun, in the fixed text or in the blank. */
  pronoun?: string;
  /** ne and the object or reflexive pronouns between the subject and the blank, in the fixed text. */
  fixed: string[];
  /** Those typed in the blank before the verb. */
  typed: string[];
}
type Agreement = Pick<Subject, "person" | "gender" | "plural" | "pronoun">;
/** The words that open a subordinate clause, or a comma: the clause of the blank starts after the last one. */
const opener = /,|(?:^|[ '])(?:que|quand|lorsque|puisque|quoique|si|comme|où|dont|qui) |(?<!jus|quel|pres)qu'|(?:^|[ '])s'(?=ils? )/gu;
const objectPronoun = /^(?:ne|n'|me|m'|te|t'|se|s'|le|la|les|l'|lui|leur|y|en|nous|vous)$/;
const typedPronouns = (text: string) =>
  /^(?:(?:ne|me|te|se|le|la|les|lui|leur|y|en|nous|vous) |[nmtsl]')*/.exec(text)![0].match(/\p{L}+'?/gu) ?? [];
function pronounSubject(form: string): Agreement {
  const person = pronounPerson(form);
  // Elle and elles are feminine. Every other pronoun takes the unmarked
  // masculine; the other gender of je, tu, nous and vous is the agreement rule's.
  return { person, gender: /^elles?$/.test(form) ? "f" : "m", plural: person >= 3, pronoun: form };
}
/** An adverb, a noun of time or a prepositional phrase at the head of the
 * clause, before its subject: avant qu'un jour vous…, quand la semaine
 * prochaine mon frère…, d'ici demain tu… */
function adjunctAt(tokens: string[], i: number) {
  const token = tokens[i];
  if (adjunct(token) || (adverbial(token) && !negationEnd(token) && !floatingQuantifier(token) && token !== "ne"))
    return { end: i + 1 };
  let j = i;
  if (/^tou(?:s|tes)$/.test(token) && determiners.has(tokens[j + 1] ?? "")) j++;
  if (determiners.has(tokens[j]) && !partitive.test(tokens[j]) && !/^(?:au|aux)$/.test(tokens[j])) j++;
  if (temporalNoun(tokens[j] ?? "")) {
    j++;
    while (j < tokens.length && temporalModifier(tokens[j])) j++;
    return { end: j, time: tokens.slice(i, j) };
  }
  if (preposition(token)) {
    const end = complementEnd(tokens, i + 1);
    if (end > i + 1) return { end };
  }
}
/** A noun phrase, a name or an indefinite pronoun as a subject. Its gender is
 * the determiner's, or that of its only noun in the lexicon. */
function nounPhrase(tokens: string[]): Agreement | undefined {
  if (!tokens.length) return;
  let [first, ...named] = tokens;
  if (/^tou(?:t|te|s|tes)$/.test(first) && determiners.has(named[0] ?? "")) [first, ...named] = named;
  if (tokens.length === 1 && /^(?:chacun|chacune|rien|tout|cela|ça|ceci|quiconque)$/.test(first)) return { person: 2, plural: false };
  if (!determiners.has(first) || partitive.test(first)) return tokens.every(nominal) ? { person: -1 } : undefined;
  // Nouns and adjectives, possibly with a noun complement: la fille de mes voisins.
  const complete =
    named.length > 0 &&
    nominal(named[0]) &&
    nominal(named.at(-1)!) &&
    named.every((t) => nominal(t) || complements.has(t) || determiners.has(t));
  if (!complete) return;
  const shown = marking(first);
  if (!shown) return { person: -1 };
  // les filles, l'équipe, mon amie: only the noun itself can tell.
  const genders = named.length === 1 ? [...word(named[0]).genders] : [];
  return { person: -1, plural: shown.plural, gender: shown.gender ?? (genders.length === 1 ? genders[0] : undefined) };
}
/** Coordinated subjects take the plural of the first person present among them,
 * then of the second, else of the third: Marie et moi → nous, Paul et toi → vous. */
function subjectPhrase(tokens: string[]): Agreement | undefined {
  const parts: string[][] = [[]];
  for (const token of tokens) if (/^(?:et|ou|ni)$/.test(token)) parts.push([]);
  else parts.at(-1)!.push(token);
  if (parts.length === 1) return nounPhrase(tokens);
  const persons = parts.map((part) =>
    part.length === 1 && Object.hasOwn(stressedPronouns, part[0]) ? stressedPronouns[part[0]] : nounPhrase(part) ? 2 : -1,
  );
  if (persons.includes(-1)) return;
  const person = persons.some((p) => p === 0 || p === 3) ? 3 : persons.some((p) => p === 1 || p === 4) ? 4 : 5;
  // The coordinated subjects do not decide the gender alone.
  return { person, plural: true };
}
/** Where the subject of the blank's verb stands, what it shows, and the
 * pronouns between it and the verb. Every rule that places ne, chooses an
 * auxiliary or agrees a participle reads the subject here. */
export function subjectOf(before: string, blank = ""): Subject {
  const text = before.replace(/[’‘]/g, "'");
  let start = 0,
    relative = false;
  for (const m of text.matchAll(opener)) {
    start = m.index + m[0].length;
    relative = /qui $/.test(m[0]);
  }
  const tokens = words(text.slice(start));
  let k = tokens.length;
  while (k > 0 && objectPronoun.test(tokens[k - 1])) k--;
  // After et, ou or ni, lui, nous and vous are the last of coordinated subjects: Paul et lui, Marie et vous vous…
  if (k < tokens.length && /^(?:et|ou|ni)$/.test(tokens[k - 1] ?? "") && Object.hasOwn(stressedPronouns, tokens[k])) k++;
  const head = tokens.slice(0, k);
  const trailing = tokens.slice(k);
  const lead = subject.exec(blank)?.[0] ?? "";
  const unknown: Subject = { site: "unknown", person: -1, lead: "", fixed: trailing, typed: typedPronouns(blank.slice(lead.length)) };
  // After a subject in the fixed text, every pronoun typed before the verb is an
  // object or a reflexive: nous [nous verrons]. A blank that opens with another
  // subject pronoun contradicts it.
  const fixed = (agreement: Agreement, pronouns: string[]): Subject =>
    lead && !/^(?:nous|vous) $/.test(lead)
      ? unknown
      : { ...agreement, site: "fixed", lead: "", fixed: pronouns, typed: typedPronouns(blank) };
  const last = head.at(-1);
  if (last !== undefined && pronounPerson(last) >= 0 && !/^(?:et|ou|ni)$/.test(head.at(-2) ?? "")) return fixed(pronounSubject(last), trailing);
  let i = 0,
    time: string[] | undefined;
  for (let next = head.length ? adjunctAt(head, 0) : undefined; next; next = i < head.length ? adjunctAt(head, i) : undefined) {
    i = next.end;
    time = next.time ?? time;
  }
  const rest = head.slice(i);
  if (rest.length) {
    const agreement = subjectPhrase(rest);
    return agreement ? fixed(agreement, trailing) : unknown;
  }
  // Relative qui is the subject itself: la personne qui me [comprenne].
  if (relative) return fixed({ person: -1 }, trailing);
  // A nous or vous that closes the fixed text is the subject: nous [nous levions].
  if (/^(?:nous|vous)$/.test(trailing[0] ?? "")) return fixed(pronounSubject(trailing[0]), trailing.slice(1));
  if (!trailing.length && lead)
    return { ...pronounSubject(lead.trim()), site: "blank", lead, fixed: [], typed: typedPronouns(blank.slice(lead.length)) };
  // Without another subject, the noun of time is the subject: quand l'heure [viendra].
  const agreement = time && !lead ? nounPhrase(time) : undefined;
  return agreement ? fixed(agreement, trailing) : unknown;
}
/** The person of the subject before the blank, when a pronoun or coordinated subjects show it. */
export const subjectPerson = (before: string) => subjectOf(before).person;
/** Object and reflexive pronouns between the subject and the verb: those in the
 * fixed text after the subject, then those typed inside the blank. */
export function objectClitics(before: string, prefix: string) {
  const s = subjectOf(before, prefix);
  return [...s.fixed, ...s.typed].filter((c) => !/^n[e']$/.test(c));
}
/** A pronoun is reflexive only in the person of the subject: tu te lèves, but tu me vois. */
export function reflexive(clitics: string[], person: number) {
  return clitics.some((c) => c.replace(/'$/, "e") === reflexives[person]);
}
/** être with the participle of a verb conjugated with avoir is a passive, not a
 * compound tense. The entry of a pronominal verb takes être only as such: la
 * main sera levée is a passive. */
export function compoundTense(m: Analysis, clitics: string[]) {
  return m.finite.i !== "être" || reflexive(clitics, m.person) || (!m.verb.p && m.verb.a.includes("e"));
}
/** The participle after avoir agrees with a direct object placed before it.
 * Forms are returned only when the pronouns settle the agreement. */
function participlesWithAvoir(verb: Verb, objects: string[]) {
  // les is always a direct object of unknown gender, and so is elided l'.
  // nous is plural when direct and invariable when indirect.
  if (objects.some((c) => ["les", "l'", "nous"].includes(c))) return [];
  if (objects.includes("la")) return [agree(verb, true, false)];
  // le, an indirect object, or me, te and vous read as one man.
  return [verb.pp];
}
const avoir = auxiliaries.find((v) => v.i === "avoir")!;
const etre = auxiliaries.find((v) => v.i === "être")!;
/** The auxiliary of a verb's compound tenses in its context, or undefined when
 * the context does not settle it. */
function auxiliaryOf(verb: Verb, pronominal: boolean, objects: string[], after: string): Verb | undefined {
  if (pronominal) return etre;
  // Without its reflexive pronoun, the entry of a pronominal verb is the plain
  // verb: tu lèveras la main → tu auras levé la main.
  if (verb.p) {
    const plain = verbs.find((v) => v.i === verb.i && !v.p);
    return plain && auxiliaryOf(plain, false, objects, after);
  }
  if (verb.a !== "ae") return verb.a === "e" ? etre : avoir;
  // sortir, monter, passer…: avoir with a direct object, être without one.
  if (objects.some((c) => /^(?:le|la|les|l')$/.test(c))) return avoir;
  // me, te, nous, vous, lui, leur, y and en may be direct or indirect objects, or adverbial.
  if (objects.length) return;
  const { status } = objectAfter(after);
  return status === "present" ? avoir : status === "absent" ? etre : undefined;
}
/** The rest of a negation opened by ne stands after the blank, possibly after adverbs: ne viendras toujours pas. */
export function negationFollows(after: string) {
  for (const token of words(after)) {
    if (negationEnd(token)) return true;
    if (!adverbial(token)) return false;
  }
  return false;
}

export function futureAlternatives(m: Analysis, before: string, after: string) {
  if (m.tense !== "fut") return [];
  // Without its subject, neither the person, the gender nor the function of the pronouns is known.
  const s = subjectOf(before, m.prefix);
  if (s.site === "unknown") return [];
  const clitics = [...s.fixed, ...s.typed].filter((c) => !/^n[e']$/.test(c));
  if (m.participle) {
    if (!compoundTense(m, clitics)) return [];
    return forms(m.verb, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + (m.middle ? " " + m.middle.trim() : "")));
  }
  // ne … pas around the blank: pas would have to move in front of the participle.
  if ([...s.fixed, ...s.typed].some((c) => /^n[e']$/.test(c)) && negationFollows(after)) return [];
  const pronominal = reflexive(clitics, m.person);
  // The participle of a reflexive verb agrees with its subject only when the
  // pronoun is the direct object. It may not be: with a verb that takes it as
  // an indirect object (ils se parleront), or before words that may be the
  // direct object themselves (elle se lavera les mains, ils se diront que…).
  const [following] = split(after.split(",")[0]);
  const settled = !following || adjunct(following) || (prepositions.has(following) && !determiners.has(following));
  if (pronominal && (indirectReflexive.has(m.verb.i) || !settled)) return [];
  const objects = clitics.filter((c) => c.replace(/'$/, "e") !== reflexives[m.person]);
  // A reflexive verb with a second object pronoun agrees with that object.
  if (pronominal && objects.some((c) => /^(?:le|la|les|l')$/.test(c))) return [];
  const aux = auxiliaryOf(m.verb, pronominal, objects, after);
  if (!aux) return [];
  const plural = m.person >= 3;
  // The gender of the subject's head noun, in the number of the verb.
  const gender = s.plural === undefined || s.plural === plural ? s.gender : undefined;
  // An unagreed participle is not a form of the verb: without the gender, none is given.
  if (aux === etre && !gender) return [];
  const agreed = aux === etre ? [agree(m.verb, gender === "f", plural)] : participlesWithAvoir(m.verb, objects);
  return agreed.flatMap((pp) => forms(aux, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + m.suffix + " " + pp)));
}

export const clause = (before: string) =>
  before
    .toLowerCase()
    .normalize("NFC")
    .replace(/[’‘]/g, "'")
    .split(/[.;:!?]/)
    .at(-1)!
    .trimStart();
export function samePredicate(a: Analysis, b: Analysis) {
  return (
    a.person === b.person &&
    a.verb.i === b.verb.i &&
    samePrefix(a.prefix, b.prefix)
  );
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
