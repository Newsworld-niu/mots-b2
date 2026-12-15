import assert from "node:assert/strict";
import { readJson } from "./check-base.ts";

interface WordList {
  source: string;
  words: string[];
}
interface Syntax {
  closed: (WordList & { class: string })[];
  complements: WordList;
  negators: WordList;
  floating: WordList;
  attributive: WordList;
  governing: WordList;
  locutions: WordList;
  predicative: WordList;
  transitive: WordList;
  adjuncts: WordList;
  modals: WordList;
  marking: (WordList & { number: "singular" | "plural"; gender?: "m" | "f" })[];
  circumstances: WordList;
  clausal: WordList;
  possession: WordList;
  direct: WordList;
  temporalObjects: WordList;
  directReflexive: WordList;
  twoAuxiliaries: WordList;
  places: WordList;
  ordinals: WordList;
  temporal: WordList;
  durations: WordList;
  temporalModifiers: WordList;
  adverbials: WordList;
  postverbal: WordList;
  degrees: WordList;
  negativeWords: WordList;
  feminineNames: WordList;
  women: WordList;
  neutralPrepositions: WordList;
  manners: WordList;
  invariable: WordList;
}
export const syntax = readJson<Syntax>("data/grammar/checks/syntax.json");
export const wordLists = [
  ...syntax.closed,
  syntax.complements,
  syntax.negators,
  syntax.floating,
  syntax.attributive,
  syntax.governing,
  syntax.locutions,
  syntax.predicative,
  syntax.transitive,
  syntax.adjuncts,
  syntax.modals,
  ...syntax.marking,
  syntax.circumstances,
  syntax.clausal,
  syntax.possession,
  syntax.direct,
  syntax.temporalObjects,
  syntax.directReflexive,
  syntax.twoAuxiliaries,
  syntax.places,
  syntax.ordinals,
  syntax.temporal,
  syntax.durations,
  syntax.temporalModifiers,
  syntax.adverbials,
  syntax.postverbal,
  syntax.degrees,
  syntax.negativeWords,
  syntax.feminineNames,
  syntax.women,
  syntax.neutralPrepositions,
  syntax.manners,
  syntax.invariable,
];
for (const list of wordLists) {
  assert.ok(list.words.length && new Set(list.words).size === list.words.length, list.source);
  assert.ok(
    list.words.every((w) => w === w.toLowerCase().normalize("NFC").trim()),
    list.source,
  );
}
const set = (list: WordList) => new Set(list.words);
function closedClass(name: string) {
  const list = syntax.closed.find((c) => c.class === name);
  assert.ok(list, "missing closed class " + name);
  return set(list);
}
const functionWords = new Set(syntax.closed.flatMap((list) => list.words));
export const determiners = closedClass("determiner");
export const prepositions = closedClass("preposition");
export const conjunctions = closedClass("conjunction");
export const complements = set(syntax.complements);
export const attributive = set(syntax.attributive);
export const transitive = set(syntax.transitive);
export const modals = set(syntax.modals);
const adjuncts = set(syntax.adjuncts);
const negators = set(syntax.negators);
const floating = set(syntax.floating);
const governing = set(syntax.governing);
const locutions = set(syntax.locutions);
const predicative = set(syntax.predicative);
const circumstances = set(syntax.circumstances);
const temporal = set(syntax.temporal);
const durations = set(syntax.durations);
const temporalModifiers = set(syntax.temporalModifiers);
const negativeWords = set(syntax.negativeWords);
const ordinals = set(syntax.ordinals);
export const clausal = set(syntax.clausal);
export const possession = set(syntax.possession);
export const direct = set(syntax.direct);
export const temporalObjects = set(syntax.temporalObjects);
export const directReflexive = set(syntax.directReflexive);
export const twoAuxiliaries = set(syntax.twoAuxiliaries);
export const places = set(syntax.places);
export const postverbal = set(syntax.postverbal);
export const degrees = set(syntax.degrees);
export const feminineNames = set(syntax.feminineNames);
/** Nouns that name a woman: sœur, amie. La famille and la victime do not. */
export const women = set(syntax.women);
/** Prepositions whose complement never describes the subject. en does with a noun outside manners. */
export const neutralPrepositions = set(syntax.neutralPrepositions);
/** What follows en without naming a person: en retard, en train, en silence. */
export const manners = set(syntax.manners);
/** Verbs whose participle has no plural and no feminine. */
export const invariable = set(syntax.invariable);
/** Adverbial locutions, word by word: sans doute, de toute façon, bien sûr… */
export const adverbials = syntax.adverbials.words.map((locution) => locution.split(" "));
export const pronounWords = closedClass("pronoun");
const adverbs = closedClass("adverb");

/** The words of a text, with elided de and le apart from the word they precede. */
export const split = (text: string) =>
  (text.match(/[\p{L}'-]+/gu) ?? []).flatMap((t) => t.match(/^([dl]')(.+)$/)?.slice(1) ?? [t]);

// The lexicon index stores the headword in column 1 and its parts of speech in
// column 9. It is a B2 word list, far from exhaustive: an entry is evidence
// about a word, the absence of an entry says nothing.
type Lexeme = { 1: string; 9: string[] };
const entries = new Map<string, Set<string>>();
for (const word of readJson<{ words: Lexeme[] }>("public/atlas/index.json").words) {
  const lemma = word[1].toLowerCase().normalize("NFC");
  const tags = entries.get(lemma) ?? new Set<string>();
  for (const tag of word[9]) tags.add(tag);
  entries.set(lemma, tags);
}
for (const [lemma, tags] of entries) {
  if (tags.has("adv.") && !/[ ']/.test(lemma)) adverbs.add(lemma);
}

// Regular number and gender marking, undone one step at a time
// (Grevisse & Goosse, Le Bon Usage: marques du pluriel et du féminin).
const plural: [RegExp, string][] = [
  [/eaux$/, "eau"],
  [/aux$/, "al"],
  [/aux$/, "ail"],
  [/eux$/, "eu"],
  [/oux$/, "ou"],
  [/s$/, ""],
];
const feminine: [RegExp, string][] = [
  [/ieille$/, "ieux"],
  [/([nlts])\1e$/, "$1"],
  [/elle$/, "eau"],
  [/olle$/, "ou"],
  [/ère$/, "er"],
  [/ète$/, "et"],
  [/euse$/, "eux"],
  [/euse$/, "eur"],
  [/ouse$/, "oux"],
  [/trice$/, "teur"],
  [/ive$/, "if"],
  [/èche$/, "ec"],
  [/aîche$/, "ais"],
  [/che$/, "c"],
  [/c?que$/, "c"],
  [/gue$/, "g"],
  [/guë$/, "gu"],
  [/ouce$/, "oux"],
  [/sse$/, "x"],
  [/igne$/, "in"],
  [/ite$/, "i"],
  [/e$/, ""],
  // Masculine forms used before a vowel: bel, nouvel, vieil, fol, mol.
  [/ieil$/, "ieux"],
  [/el$/, "eau"],
  [/ol$/, "ou"],
];
function undo(form: string, rules: [RegExp, string][]) {
  return rules.filter(([ending]) => ending.test(form)).map(([ending, base]) => form.replace(ending, base));
}
interface Reading {
  tags: Set<string>;
  /** The form itself, or its singular, is the headword: its gender is the lexicon's. */
  direct: boolean;
}
function readings(form: string): Reading[] {
  const numbers = [form, ...undo(form, plural)];
  const result: Reading[] = [];
  const add = (lemma: string, direct: boolean) => {
    const tags = entries.get(lemma);
    if (tags) result.push({ tags, direct });
  };
  for (const word of numbers) {
    add(word, true);
    for (const base of undo(word, feminine)) add(base, false);
  }
  return result;
}
const nominal = (tag: string) => tag.startsWith("n.");

export interface Word {
  /** A closed-class word: it cannot be the noun or an adjective of a noun phrase. */
  closed: boolean;
  noun: boolean;
  /** Only an undone feminine ending gives the noun reading: amie, but also travaille (travail). */
  derived: boolean;
  adjective: boolean;
  /** The lexicon has neither a noun nor an adjective reading, but it has another one. */
  other: boolean;
  /** The form is the headword of a verb. */
  verb: boolean;
  /** Genders the lexicon gives the noun itself; empty when unknown. */
  genders: Set<"m" | "f">;
}
export function word(form: string): Word {
  const found = readings(form);
  const genders = new Set<"m" | "f">();
  for (const r of found) {
    if (!r.direct) continue;
    for (const tag of r.tags) {
      if (tag === "n.m." || tag === "n.m./f.") genders.add("m");
      if (tag === "n.f." || tag === "n.m./f.") genders.add("f");
    }
  }
  const noun = found.some((r) => [...r.tags].some(nominal));
  const adjective = found.some((r) => r.tags.has("adj."));
  return {
    closed: functionWords.has(form) || (/ment$/.test(form) && !noun && !adjective),
    noun,
    derived: noun && !found.some((r) => r.direct && [...r.tags].some(nominal)),
    adjective,
    other: !noun && !adjective && found.length > 0,
    verb: entries.get(form)?.has("v.") ?? false,
    genders,
  };
}

/** Negation, floating quantifiers and adverbs may stand between an auxiliary and its participle. */
export function adverbial(form: string) {
  if (negators.has(form) || floating.has(form) || adverbs.has(form)) return true;
  return /ment$/.test(form) && !word(form).noun;
}

/** An adverb of time, of place or in -ment after a verb: never the object the verb requires. */
export function adjunct(form: string) {
  return adjuncts.has(form) || (/ment$/.test(form) && adverbial(form));
}
/** The second half of a negation, which stands between an auxiliary and its participle. */
export const negator = (form: string) => negators.has(form);
/** A word that closes a negation opened by ne: the auxiliaries of negation, personne and aucun. */
export const negationEnd = (form: string) => negators.has(form) || negativeWords.has(form);
/** tout, tous, toutes, chacun, chacune: they float, or stand for the subject or object themselves. */
export const floatingQuantifier = (form: string) => floating.has(form);
const dated = (form: string) => singulars(form.replace(/-(?:là|ci)$/, ""));
/** A noun of time that forms an adjunct before the subject without a preposition: ce soir, la semaine prochaine, ce jour-là. */
export const locatingNoun = (form: string) => dated(form).some((w) => temporal.has(w));
/** A noun of time or of duration, which may be an adjunct after the verb: ce soir, cinq minutes, un moment. */
export const temporalNoun = (form: string) => dated(form).some((w) => temporal.has(w) || durations.has(w));
/** An adjective that locates such a noun of time: la semaine prochaine, l'année suivante. */
export const temporalModifier = (form: string) => temporalModifiers.has(form);

const singulars = (form: string) => [form, ...undo(form, plural)];
/** Nouns that also introduce a complete clause: la raison que…, à condition que…, histoire que… */
export function governsClause(form: string) {
  // A noun outside the lexicon with the ending of an abstract one may take a
  // clause too: assertion, témoignage, éventualité.
  const unknown = singulars(form).every((w) => !entries.has(w));
  return singulars(form).some((w) => governing.has(w)) || (unknown && /(?:[ts]ion|ment|age|[ae]nce|té|tude)s?$/.test(form));
}
/** Nouns that make a conjunction with the preposition before them: de sorte que…, du moment que… */
export function locution(form: string) {
  return singulars(form).some((w) => locutions.has(w));
}
/** Adjectives and participles that take a clause of their own: sûr que…, convaincue que… */
export function takesClause(form: string) {
  return singulars(form).some((w) => predicative.has(w) || undo(w, feminine).some((base) => predicative.has(base)));
}

/** premier, dernière, seules…: with an article they describe the subject (elle est sortie la première). */
export function ordinal(form: string) {
  return singulars(form).some((w) => ordinals.has(w) || undo(w, feminine).some((base) => ordinals.has(base)));
}

/** An adjective in a form that only the feminine has: contente, fatiguée, but not jeune. */
export const feminineAdjective = (form: string) =>
  singulars(form).every((w) => !entries.get(w)?.has("adj.")) &&
  singulars(form).some((w) => undo(w, feminine).some((base) => entries.get(base)?.has("adj.")));

/** What a determiner shows of its noun. Undefined for a word that is not a
 * determiner of a subject, or shows nothing: de, quel, aucun… */
export function marking(form: string) {
  const found = syntax.marking.find((list) => list.words.includes(form));
  return found && { plural: found.number === "plural", gender: found.gender };
}
/** Nouns of time and place that form a locution with où: au moment où…, à l'endroit où… */
export function circumstance(form: string) {
  return singulars(form).some((w) => circumstances.has(w));
}
