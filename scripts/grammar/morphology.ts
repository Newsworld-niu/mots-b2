import { CONTEXT_CONJ_ITEMS } from "../../src/lib/conj-context.ts";
import { conjugate } from "../conjugation/engine.ts";
import { readJson } from "./check-base.ts";
import { are1990OrthographyVariants, normAnswer } from "../../src/lib/grammar.ts";
import { agree as agreeParticiple, startsWithFrenchVowel } from "../../src/lib/conjugation.ts";
import { adverbial, clausal, invariable, word } from "./lexicon.ts";

export type Tense = "pres" | "imp" | "fut" | "cond" | "subj";
export interface Verb {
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
const presentParticiples = new Map<string, Verb[]>();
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
export function forms(v: Verb, tense: Tense, person: number) {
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
  // The participle of a verb without a direct object has one form only: plu
  // gives no *plus, pu no *pue. Their agreed forms are other words.
  const agreed = invariable.has(v.i) ? [] : [agree(v, true, false), agree(v, false, true), agree(v, true, true)];
  for (const word of new Set([v.pp, ...agreed])) put(participles, word, v);
  // The stem of nous … -ons, except étant, ayant and sachant.
  const stem = v.f.pres[3]?.replace(/ons$/, "");
  put(presentParticiples, { être: "étant", avoir: "ayant", savoir: "sachant" }[v.i] ?? (stem && stem + "ant"), v);
}

const clitics = /^(?:(?:je|tu|il|elle|on|nous|vous|ils|elles|ne|se|me|te|le|la|les|lui|leur|y|en|ce) |[jnstmcl]')*$/u;
const adverbs = (text: string) => text.split(" ").filter(Boolean).every(adverbial);
export const subject = /^(?:(?:je|tu|il|elle|(?:l')?on|nous|vous|ils|elles|ce) |[jc]')/;
/** The person of each subject pronoun, and of each stressed pronoun in a coordinated subject. */
const subjectPronouns: Record<string, number> = { je: 0, "j'": 0, tu: 1, il: 2, elle: 2, on: 2, "l'on": 2, ce: 2, "c'": 2, nous: 3, vous: 4, ils: 5, elles: 5 };
export const stressedPronouns: Record<string, number> = { moi: 0, toi: 1, lui: 2, elle: 2, nous: 3, vous: 4, eux: 5, elles: 5 };
export const pronounPerson = (form: string) => (Object.hasOwn(subjectPronouns, form) ? subjectPronouns[form] : -1);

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
/** A present participle: affirmant, sachant. A form the lexicon knows as an
 * adjective or a noun (intéressant, étudiant) is one only for a verb that takes
 * a clause: le seul témoin croyant que… A form outside both indexes may be one. */
export function presentParticiple(form: string) {
  const known = word(form);
  const lexical = known.noun || known.adjective;
  const found = presentParticiples.get(form);
  if (found) return !lexical || found.some((v) => clausal.has(v.i));
  return /.ant$/.test(form) && !lexical && !known.closed && !known.other;
}
/** The verbs of the index, plain or pronominal, with this infinitive. */
export const plainVerb = (lemma: string) => verbs.find((v) => v.i === lemma && !v.p);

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

/** An infinitive: the verb index or the lexicon names it, or it has the shape of
 * one and no other reading. */
export function infinitiveForm(form: string) {
  const known = word(form);
  if (infinitiveVerbs(form).length || known.verb) return true;
  return /(?:er|ir|re)$/.test(form) && !known.noun && !known.adjective && !known.closed && !known.other;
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
