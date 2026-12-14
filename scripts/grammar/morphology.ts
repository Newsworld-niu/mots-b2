import { CONTEXT_CONJ_ITEMS } from "../../src/lib/conj-context.ts";
import { conjugate } from "../conjugation/engine.ts";
import { readJson } from "./check-base.ts";
import { are1990OrthographyVariants, normAnswer } from "../../src/lib/grammar.ts";
import { agree as agreeParticiple, startsWithFrenchVowel } from "../../src/lib/conjugation.ts";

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
  for (const tense of Object.keys(v.f) as Tense[]) {
    for (let person = 0; person < 6; person++) {
      for (const word of forms(v, tense, person)) put(finite, word, { verb: v, tense, person, word });
    }
  }
  for (const word of new Set([v.pp, agree(v, true, false), agree(v, false, true), agree(v, true, true)]))
    put(participles, word, v);
}

const clitics = /^(?:(?:je|tu|il|elle|on|nous|vous|ils|elles|ne|se|me|te|le|la|les|lui|leur|y|en|ce) |[jnstmcl]')*$/u;
const adverbs =
  /^(?:(?:pas|plus|jamais|rien|point|guère|encore|souvent|toujours|bien|déjà|beaucoup|vraiment|aussi|tout|trop|mal|parfois|vite|peu|presque|mieux|partout|aujourd'hui) )*$/u;
export const pronouns = ["je", "tu", "il|elle|on", "nous", "vous", "ils|elles"];
export const subject = /^(?:(?:je|tu|il|elle|on|nous|vous|ils|elles|ce) |[jc]')/;
export function subjectPerson(before: string) {
  const context = before.replace(/(?:^|[ '])(?:(?:ne|se|me|te|le|la|les|lui|leur|y|en) |[nsmtl]')+$/u, " ");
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
      if (!tail || adverbs.test(tail.trim() + " ")) result.push(head);
      if (!auxiliaries.includes(f.verb) || !tail) continue;
      const pp = tail.slice(tail.lastIndexOf(" ") + 1);
      const middle = tail.slice(1, tail.length - pp.length);
      if (!adverbs.test(middle)) continue;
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
export function followingParticiple(value: string) {
  for (const word of value.split(/[,.;:!?]/)[0].trim().split(/\s+/)) {
    if (!adverbs.test(word + " ")) return participles.has(word) ? word : undefined;
  }
  return undefined;
}

export function futureAlternatives(m: Analysis, before: string) {
  if (m.tense !== "fut") return [];
  if (m.participle)
    return forms(m.verb, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + (m.middle ? " " + m.middle.trim() : "")));
  const reflexive =
    /(?:^|[ '])(?:me |te |se |[mst]'|nous |vous )$/.test(m.prefix.replace(subject, "")) ||
    /(?:^|[ '])(?:me |te |se |[mst]')$/.test(before);
  const plural = m.person >= 3;
  const feminine = /(?:^|[ '])elles?(?: (?:ne )?(?:se |s')?)?$/.test(before) || /^elles? /.test(m.prefix);
  return auxiliaries.flatMap((aux) => {
    const etre = aux.i === "être";
    if (reflexive ? !etre : !m.verb.a.includes(etre ? "e" : "a")) return [];
    const pp = etre ? agree(m.verb, feminine, plural) : m.verb.pp;
    return forms(aux, "fut", m.person).flatMap((w) => withPrefix(m.prefix, w + m.suffix + " " + pp));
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
