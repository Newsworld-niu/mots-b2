import { CONTEXT_CONJ_ITEMS } from "../../src/lib/conj-context.ts";
import { conjugate } from "../conjugation/engine.ts";
import { readJson } from "./check-base.ts";
import { are1990OrthographyVariants, normAnswer } from "../../src/lib/grammar.ts";
import { agree as agreeParticiple, startsWithFrenchVowel } from "../../src/lib/conjugation.ts";
import {
  adjunct,
  adverbial,
  determiners,
  indirectReflexive,
  marking,
  negator,
  prepositions,
  split,
  word,
} from "./lexicon.ts";

export type Tense = "pres" | "imp" | "fut" | "cond" | "subj";
interface Verb {
  i: string;
  a: "a" | "e" | "ae";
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
export const pronouns = ["je", "tu", "il|elle|on", "nous", "vous", "ils|elles"];
export const subject = /^(?:(?:je|tu|il|elle|on|nous|vous|ils|elles|ce) |[jc]')/;
/** The fixed text without the object pronouns that close it: what is left ends with the subject. */
const beforePronouns = (before: string) =>
  before.replace(/(?:^|[ '])(?:(?:ne|se|me|te|le|la|les|lui|leur|y|en) |[nsmtl]')+$/u, " ");
export function subjectPerson(before: string) {
  const context = beforePronouns(before);
  if (/\bj'$/i.test(context)) return 0;
  if (/(?:^|[ '])(?:ce\s*|c')$/i.test(context)) return 2;
  return pronouns.findIndex((p) => new RegExp("(?:^|[ ’'])(" + p + ")\\s*$", "iu").test(context));
}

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
    const person = subjectPerson(inverted ?? embedded ?? "");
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
/** The pronouns and ne that close the fixed text. A leading nous or vous may be the subject. */
const fixedPronouns = /(?<!\p{L})(?:(?:ne|me|te|se|le|la|les|lui|leur|y|en|nous|vous) |[nmtsl]')+$/u;
/** Object and reflexive pronouns between the subject and the verb: those in
 * the fixed text before the blank when the subject is there too, then those
 * typed inside the blank. */
export function objectClitics(before: string, prefix: string, person: number) {
  // After a subject in the fixed text, every pronoun typed before the verb is
  // an object or a reflexive: nous [nous verrons]. Only a blank that holds its
  // own subject opens with it.
  const inside = subjectPerson(before) >= 0 ? prefix : prefix.replace(subject, "");
  const outside = inside === prefix ? before.match(fixedPronouns)?.[0] : "";
  const fixed = outside?.match(/\p{L}+'?/gu) ?? [];
  // nous and vous at the head of the fixed pronouns are the subject itself.
  if ((person === 3 || person === 4) && fixed[0] === reflexives[person]) fixed.shift();
  return [...fixed, ...(inside.match(/\p{L}+'?/gu) ?? [])].filter((c) => !/^n[e']$/.test(c));
}
/** A pronoun is reflexive only in the person of the subject: tu te lèves, but tu me vois. */
export function reflexive(clitics: string[], person: number) {
  return clitics.some((c) => c.replace(/'$/, "e") === reflexives[person]);
}
/** être with the participle of a verb conjugated with avoir is a passive, not a compound tense. */
export function compoundTense(m: Analysis, clitics: string[]) {
  return m.finite.i !== "être" || m.verb.a.includes("e") || reflexive(clitics, m.person);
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


/** The gender the participle takes from the subject of a verb conjugated with
 * être, in the number of the verb. Undefined when the text does not show it:
 * a name, coordinated nouns, a noun the lexicon gives both genders or none. */
function subjectGender(before: string, prefix: string, plural: boolean): "m" | "f" | undefined {
  const context = beforePronouns(before);
  const pronoun =
    /(?:^|[ '])(je|tu|il|elle|on|nous|vous|ils|elles|ce)\s*$|(?:^|[ '])([jc])'$/u.exec(context) ?? subject.exec(prefix);
  // Elle and elles are feminine. Every other pronoun takes the unmarked
  // masculine; the other gender of je, tu, nous and vous is the agreement rule's.
  // Coordinated with another subject, it does not decide alone: lui et elles.
  if (pronoun && /(?:^| )(?:et|ou|ni) \S+\s*$/.test(context)) return;
  if (pronoun) return /^elles? ?$/.test(pronoun[1] ?? pronoun[0]) ? "f" : "m";
  const group = split(context.split(/,|(?:^|[ '])(?:que|quand|lorsque|puisque|si|comme|où|dont|qui) |qu'/).at(-1)!);
  if (/^tou(?:t|te|s|tes)$/.test(group[0])) group.shift();
  const [determiner, ...named] = group;
  const shown = determiner ? marking(determiner) : undefined;
  if (!shown || !named.length || shown.plural !== plural || named.some((t) => /^(?:et|ou|ni)$/.test(t))) return;
  if (shown.gender) return shown.gender;
  // les filles, l'équipe, mon amie: only the noun itself can tell.
  const genders = named.length === 1 ? [...word(named[0]).genders] : [];
  return genders.length === 1 ? genders[0] : undefined;
}

export function futureAlternatives(m: Analysis, before: string, after: string) {
  if (m.tense !== "fut") return [];
  const clitics = objectClitics(before, m.prefix, m.person);
  if (m.participle) {
    if (!compoundTense(m, clitics)) return [];
    return forms(m.verb, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + (m.middle ? " " + m.middle.trim() : "")));
  }
  // ne … pas around the blank: pas would have to move in front of the participle.
  const next = /^\s*([\p{L}'-]+)/u.exec(after)?.[1];
  const negated = /(?:^|[ '])(?:ne |n')/.test((before.match(fixedPronouns)?.[0] ?? "") + m.prefix);
  if (negated && next && negator(next)) return [];
  const pronominal = reflexive(clitics, m.person);
  // The participle of a reflexive verb agrees with its subject only when the
  // pronoun is the direct object. It may not be: with a verb that takes it as
  // an indirect object (ils se parleront), or before words that may be the
  // direct object themselves (elle se lavera les mains, ils se diront que…).
  const [following] = split(after.split(",")[0]);
  const settled = !following || adjunct(following) || (prepositions.has(following) && !determiners.has(following));
  if (pronominal && (indirectReflexive.has(m.verb.i) || !settled)) return [];
  const objects = clitics.filter((c) => c.replace(/'$/, "e") !== reflexives[m.person]);
  const plural = m.person >= 3;
  const gender = subjectGender(before, m.prefix, plural);
  return auxiliaries.flatMap((aux) => {
    const etre = aux.i === "être";
    if (pronominal ? !etre : !m.verb.a.includes(etre ? "e" : "a")) return [];
    // A reflexive verb with a second object pronoun agrees with that object.
    if (pronominal && objects.some((c) => /^(?:le|la|les|l')$/.test(c))) return [];
    // An unagreed participle is not a form of the verb: without the gender, none is given.
    if (etre && !gender) return [];
    const agreed = etre ? [agree(m.verb, gender === "f", plural)] : participlesWithAvoir(m.verb, objects);
    return agreed.flatMap((pp) =>
      forms(aux, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + m.suffix + " " + pp)),
    );
  });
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
