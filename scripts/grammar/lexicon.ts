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
  circumstances: WordList;
}
export const syntax = readJson<Syntax>("data/grammar/checks/syntax.json");
export const wordLists = [
  ...syntax.closed,
  syntax.complements,
  syntax.negators,
  syntax.floating,
  syntax.attributive,
  syntax.governing,
  syntax.circumstances,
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
const negators = set(syntax.negators);
const floating = set(syntax.floating);
const governing = set(syntax.governing);
const circumstances = set(syntax.circumstances);
const adverbs = closedClass("adverb");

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
  adjective: boolean;
  /** The lexicon has neither a noun nor an adjective reading, but it has another one. */
  other: boolean;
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
    adjective,
    other: !noun && !adjective && found.length > 0,
    genders,
  };
}

/** Negation, floating quantifiers and adverbs may stand between an auxiliary and its participle. */
export function adverbial(form: string) {
  if (negators.has(form) || floating.has(form) || adverbs.has(form)) return true;
  return /ment$/.test(form) && !word(form).noun;
}

/** Nouns that also introduce a complete clause: la raison que…, à condition que…, histoire que… */
export function governsClause(form: string) {
  return [form, ...undo(form, plural)].some((w) => governing.has(w));
}
/** Nouns of time and place that form a locution with où: au moment où…, à l'endroit où… */
export function circumstance(form: string) {
  return [form, ...undo(form, plural)].some((w) => circumstances.has(w));
}
