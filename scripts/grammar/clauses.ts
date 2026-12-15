import {
  adjunct,
  adverbial,
  adverbials,
  attributive,
  clausal,
  complements,
  degrees,
  determiners,
  feminineAdjective,
  feminineNames,
  floatingQuantifier,
  locatingNoun,
  manners,
  marking,
  neutralPrepositions,
  negationEnd,
  negator,
  ordinal,
  postverbal,
  prepositions,
  pronounWords,
  temporalModifier,
  temporalNoun,
  women,
  word,
} from "./lexicon.ts";
import {
  agree,
  finiteReadings,
  infinitiveForm,
  infinitiveVerbs,
  participleVerbs,
  presentParticiple,
  pronounPerson,
  stressedPronouns,
  subject,
} from "./morphology.ts";

// The rules that write a form into a sentence depend on its structure: which
// words are the subject, whether the verb has an object, whether a clause lacks
// one. The readers below consume a clause word by word with a small grammar of
// closed classes, noun phrases and adjuncts. They never skip a word: a word,
// number or sign the grammar does not cover leaves that side of the clause
// unread, and a rule generates nothing from an unread clause.

/** The words, numbers and signs of a text. Elided words (j', qu', l'…) stand apart from the next word. */
export const words = (text: string): string[] =>
  text
    .replace(/[’‘]/g, "'")
    .match(/aujourd'hui|quelqu'une?s?|presqu'île|jusqu'(?:à|au|aux)(?![\p{L}])|\p{L}[\p{L}-]*'?|\d+(?:[.,]\d+)*|[^\s\p{L}\d]/gu) ?? [];
const sign = (token: string) => /^[^\p{L}\d]/u.test(token);
const number = (token: string) => /^\d/.test(token);

/** A verb form whose noun reading rests on a feminine ending alone: travaille
 * (travail), chante (chant). It is a verb. Marie (mari) is a name. */
const verbOnly = (form: string) => word(form).derived && !word(form).adjective && !feminineNames.has(form) && finiteReadings(form).length > 0;
/** A word that may be a noun or an adjective of a noun phrase: neither a function
 * word nor a verb form the lexicon knows in no other use. Names are such words. */
function nominal(form: string) {
  if (sign(form) || number(form) || form.endsWith("'")) return false;
  // appelle-moi, dit-il
  if (/-(?:je|tu|il|elle|on|nous|vous|ils|elles|moi|toi|lui|leur|la|le|les|y|en|ce)$/.test(form)) return false;
  const known = word(form);
  if (known.closed || known.other) return false;
  // est and as are nouns in the lexicon, but verbs in a clause.
  const finite = finiteReadings(form);
  if (finite.some((f) => f.verb.i === "être" || f.verb.i === "avoir")) return false;
  if (verbOnly(form)) return false;
  return known.noun || known.adjective || !(finite.length || infinitiveForm(form) || presentParticiple(form));
}
const adjectival = (form: string) =>
  word(form).adjective || ordinal(form) || temporalModifier(form) || participleVerbs(form).length > 0;
/** The only noun among the words of a noun phrase. The others are known
 * adjectives: cette année Paul is not one phrase. One word outside the lexicon
 * may be that noun: la commission technique. -1 when the words do not form one. */
function headOf(named: string[]) {
  if (!named.length || !named.every(nominal)) return -1;
  // le froid, les jeunes: an adjective alone is a noun, but le premier and la prochaine are attributes or ellipses.
  const [first] = named;
  if (named.length === 1) return word(first).noun || !adjectival(first) || (word(first).adjective && !ordinal(first) && !temporalModifier(first)) ? 0 : -1;
  const alone = (i: number) => named.every((other, k) => k === i || adjectival(other));
  const known = named.findLastIndex((w, i) => word(w).noun && alone(i));
  return known >= 0 ? known : named.findIndex((w, i) => !word(w).noun && !adjectival(w) && alone(i));
}
export interface Phrase {
  end: number;
  gender?: "m" | "f";
  plural?: boolean;
  /** It names a moment or a duration, so it may be an adjunct: ce soir, la prochaine fois, une heure. */
  temporal: boolean;
  /** Nothing follows its noun. */
  closed: boolean;
}
const partitive = /^(?:de|d'|du|des)$/;
const contracted = /^(?:au|aux|du|des)$/;
function named(tokens: string[], start: number) {
  let end = start;
  while (end < tokens.length && nominal(tokens[end])) end++;
  return tokens.slice(start, end);
}
/** One determiner, one noun and its adjectives. A second determiner opens another phrase. */
function determined(tokens: string[], start: number): Phrase | undefined {
  let i = start;
  if (/^tou(?:t|te|s|tes)$/.test(tokens[i] ?? "") && determiners.has(tokens[i + 1] ?? "")) i++;
  const determiner = tokens[i] ?? "";
  if (!number(determiner) && (!determiners.has(determiner) || partitive.test(determiner) || contracted.test(determiner))) return;
  const group = named(tokens, i + 1);
  const head = headOf(group);
  if (head < 0) return;
  const shown = marking(determiner);
  // les filles, l'équipe, mon amie: only the noun itself can tell.
  const genders = group.length === 1 ? [...word(group[0]).genders] : [];
  return {
    end: i + 1 + group.length,
    plural: shown?.plural,
    gender: shown && (shown.gender ?? (genders.length === 1 ? genders[0] : undefined)),
    temporal: group.some(temporalNoun),
    closed: head === group.length - 1,
  };
}
/** Pronouns that may follow a preposition: pour nous, contre eux, sans cela. */
const prepositional = (form: string) =>
  pronounWords.has(form) && !/^(?:je|tu|il|on|ils|me|te|se|y|qui|quoi|dont|où|lequel|laquelle|lesquels|lesquelles|auquel|duquel)$/.test(form);
const preposition = (form: string) => prepositions.has(form) || /^(?:au|aux|d'|jusqu'(?:à|au|aux))$/.test(form);
/** Where the complement of the preposition at the index ends: a pronoun, an
 * adverb of time or place, or one noun phrase, with or without its determiner.
 * -1 for anything else: an infinitive, or words that do not form one phrase
 * (pour l'instant raison). */
function complementEnd(tokens: string[], at: number) {
  const next = tokens[at + 1];
  if (next === undefined) return -1;
  if (!contracted.test(tokens[at]) && !/^jusqu'aux?$/.test(tokens[at])) {
    if (prepositional(next) || adjunct(next) || postverbal.has(next)) return at + 2;
    const phrase = determined(tokens, at + (next === "du" || next === "des" ? 2 : 1));
    if (phrase) return phrase.end;
  }
  const group = named(tokens, at + (/^(?:du|des)$/.test(next) ? 2 : 1));
  return headOf(group) < 0 ? -1 : at + 1 + group.length + (/^(?:du|des)$/.test(next) ? 1 : 0);
}
/** The end of an adverbial locution: sans doute, de toute façon… */
function locutionEnd(tokens: string[], at: number) {
  const found = adverbials.find((locution) => locution.every((w, k) => tokens[at + k] === w));
  return found ? at + found.length : -1;
}

export interface Part {
  kind: "adverb" | "locution" | "negation" | "time" | "prepositional" | "of" | "object";
  words: string[];
  /** An object made of a determiner and a noun, with any adjective before it:
   * la poubelle, but not la tête haute, which may describe the subject. */
  plain?: boolean;
}
export interface Reading {
  parts: Part[];
  /** text and clause: the reader reached the end of the sentence or the start of
   * another clause. comma: a comma that may open an incise or a detached phrase.
   * unread: a word, a number or a sign that it does not cover. */
  end: "text" | "clause" | "comma" | "unread";
  /** The words from the point where the reader stopped. */
  rest: string[];
}
/** A comma closes the clause only before a main clause that runs to the end of
 * the sentence. With another comma it may enclose an incise: il a, je crois, raison. */
function mainClause(rest: string[]) {
  if (rest.some(sign)) return false;
  const [first, second, ...more] = /^(?:et|mais|or|car|donc|puis|alors)$/.test(rest[0] ?? "") ? rest.slice(1) : rest;
  if (first === undefined) return false;
  const verb = (form = "") => finiteReadings(form).length > 0;
  if (pronounPerson(first) >= 0) return [second, ...more].some(verb);
  // Only a verb, or its pronouns, follows ne.
  if (/^n[e']$/.test(first)) return second !== undefined;
  const known = word(first);
  return /-(?:moi|toi|lui|nous|vous|leur|le|la|les|y|en)$/.test(first) || (verb(first) && !known.noun && !known.adjective);
}
/** The words that open an adverbial clause. où, qui, dont and que are not among
 * them: their clause may be the object (il sait où elle est). */
const subordinator = /^(?:quand|lorsque|lorsqu'|puisque|puisqu'|quoique|quoiqu'|parce|tandis|afin)$/;
/** The words after a verb, up to the end of its clause. */
export function readAfter(text: string): Reading {
  const tokens = words(text);
  while (/^[»"”)\]]$/.test(tokens.at(-1) ?? "")) tokens.pop();
  const parts: Part[] = [];
  let i = 0;
  const done = (end: Reading["end"]): Reading => ({ parts, end, rest: tokens.slice(i) });
  while (i < tokens.length) {
    const token = tokens[i];
    const add = (kind: Part["kind"], end: number, plain?: boolean) => {
      parts.push({ kind, words: tokens.slice(i, end), ...(plain === undefined ? {} : { plain }) });
      i = end;
    };
    if (token === ",") return done(mainClause(tokens.slice(i + 1)) ? "clause" : "comma");
    if (subordinator.test(token)) return done("clause");
    const locution = locutionEnd(tokens, i);
    if (locution > 0) {
      add("locution", locution);
      continue;
    }
    if (degrees.has(token) && /^(?:tôt|tard|loin|vite|longtemps|souvent)$/.test(tokens[i + 1] ?? "")) {
      add("adverb", i + 2);
      continue;
    }
    if (adjunct(token) || postverbal.has(token)) {
      add("adverb", i + 1);
      // demain matin, hier soir
      if (/^(?:hier|demain)$/.test(token) && temporalNoun(tokens[i] ?? "")) add("time", i + 1);
      continue;
    }
    // plus and rien may also be the object: il a plus, il n'a rien.
    if (negator(token) && !/^(?:plus|rien)$/.test(token)) {
      add("negation", i + 1);
      continue;
    }
    if (partitive.test(token)) {
      const end = complementEnd(tokens, i);
      if (end < 0) return done("unread");
      add("of", end);
      continue;
    }
    if (preposition(token)) {
      // pour que, avant que, sans que: the preposition opens another clause.
      if (/^qu[e']$/.test(tokens[i + 1] ?? "")) return done("clause");
      const end = complementEnd(tokens, i);
      if (end < 0) return done("unread");
      add("prepositional", end);
      continue;
    }
    const phrase = determined(tokens, i);
    if (!phrase) return done("unread");
    if (phrase.temporal) add("time", phrase.end);
    else add("object", phrase.end, phrase.closed);
  }
  return done("text");
}
export const finished = ({ end }: Reading) => end === "text" || end === "clause";
/** The clause was read to its end and holds nothing but the given kinds of parts. */
export const only = (reading: Reading, ...kinds: Part["kind"][]) =>
  finished(reading) && reading.parts.every((p) => kinds.includes(p.kind));

export interface ObjectAfter {
  /** absent: only adverbs, negations and complete prepositional phrases stand
   * between the verb and the end of its clause. present: a noun phrase with its
   * own determiner does. unknown: anything else, which may or may not be the
   * object (que, an incise, a bare noun or adjective, a partitive, a noun of
   * time, an infinitive). */
  status: "present" | "absent" | "unknown";
  /** A prepositional phrase stands there. */
  prepositional: boolean;
}
/** What the words after a verb show of its direct object, up to the end of its clause. */
export function objectAfter(text: string): ObjectAfter {
  const reading = readAfter(text);
  const first = reading.parts.find((p) => !["adverb", "locution", "negation", "prepositional"].includes(p.kind));
  return {
    status: first ? (first.kind === "object" ? "present" : "unknown") : finished(reading) ? "absent" : "unknown",
    prepositional: reading.parts.some((p) => p.kind === "prepositional"),
  };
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
  /** The subject is a noun of time, which may also be an adjunct before an
   * inverted subject: quand ce soir [viendra] mon frère. */
  temporal?: boolean;
  /** ne and the object or reflexive pronouns between the subject and the blank, in the fixed text. */
  fixed: string[];
  /** Those typed in the blank before the verb. */
  typed: string[];
}
type Agreement = Pick<Subject, "person" | "gender" | "plural" | "pronoun" | "temporal">;
/** The words and signs that open a clause: the clause of the blank starts after the last one. */
const opener = /[,«“"(—–]|(?:^|[ '])(?:que|quand|lorsque|puisque|quoique|si|comme|où|dont|qui) |(?<!jus|quel|pres)qu'|(?:^|[ '])s'(?=ils? )/gu;
const objectPronoun = /^(?:ne|n'|me|m'|te|t'|se|s'|le|la|les|l'|lui|leur|y|en|nous|vous)$/;
const typedPronouns = (text: string) =>
  /^(?:(?:ne|me|te|se|le|la|les|lui|leur|y|en|nous|vous) |[nmtsl]')*/.exec(text)![0].match(/\p{L}+'?/gu) ?? [];
function pronounSubject(form: string): Agreement {
  const person = pronounPerson(form);
  // Elle and elles are feminine. Every other pronoun takes the unmarked
  // masculine; the other gender of je, tu, nous and vous is the agreement rule's.
  return { person, gender: /^elles?$/.test(form) ? "f" : "m", plural: person >= 3, pronoun: form.replace(/^l'/, "") };
}
/** An adjunct at the head of the clause, before its subject: an adverb, a noun
 * of time with its determiner, or a prepositional phrase. A noun of time with
 * an adjective before it (un beau jour) is read as a noun phrase only. */
function adjunctAt(tokens: string[], i: number) {
  const token = tokens[i];
  const locution = locutionEnd(tokens, i);
  if (locution > 0) return { end: locution };
  if (adjunct(token) || (adverbial(token) && !negationEnd(token) && !floatingQuantifier(token) && !degrees.has(token) && token !== "ne"))
    return { end: i + 1 };
  let j = i;
  if (/^tou(?:s|tes)$/.test(token) && determiners.has(tokens[j + 1] ?? "")) j++;
  if (number(tokens[j]) || (determiners.has(tokens[j]) && !partitive.test(tokens[j]) && !contracted.test(tokens[j]))) j++;
  if (locatingNoun(tokens[j] ?? "")) {
    j++;
    while (j < tokens.length && temporalModifier(tokens[j])) j++;
    return { end: j, time: true };
  }
  if (preposition(token)) {
    const end = complementEnd(tokens, i);
    if (end > i + 1) return { end };
  }
}
/** A noun phrase, a name or an indefinite pronoun as a subject, when it is all
 * the words there are. Its gender is the determiner's, or that of its only noun. */
function nounPhrase(tokens: string[]): Agreement | undefined {
  if (!tokens.length) return;
  if (tokens.length === 1 && /^(?:chacun|chacune|rien|tout|cela|ça|ceci|quiconque)$/.test(tokens[0])) return { person: 2, plural: false };
  const phrase = determined(tokens, 0);
  if (!phrase)
    // A name, or a noun without a determiner (personne).
    return tokens.every((t) => nominal(t) && (word(t).noun || !adjectival(t))) ? { person: -1 } : undefined;
  // Noun complements, each with its own preposition: la fille de mes voisins.
  let { end, temporal } = phrase;
  while (complements.has(tokens[end] ?? "")) {
    const next = complementEnd(tokens, end);
    if (next < 0) return;
    temporal ||= tokens.slice(end, next).some(temporalNoun);
    end = next;
  }
  if (end < tokens.length) return;
  const { gender, plural } = phrase;
  return { person: -1, gender, plural, temporal };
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
/** The words are adjuncts, then one noun phrase at most: à mon avis, le livre…. A
 * verb outside the index is neither: elle oublie. */
export function verbless(text: string) {
  const tokens = words(text);
  let i = 0;
  for (let next = tokens.length ? adjunctAt(tokens, 0) : undefined; next; next = i < tokens.length ? adjunctAt(tokens, i) : undefined) i = next.end;
  return i === tokens.length || determined(tokens, i)?.end === tokens.length;
}
/** Where the subject of the blank's verb stands, what it shows, and the
 * pronouns between it and the verb. Every rule that places ne, chooses an
 * auxiliary or agrees a participle reads the subject here, and checks it
 * against the verb with agrees(). */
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
  let i = 0,
    time = 0;
  for (let next = head.length ? adjunctAt(head, 0) : undefined; next; next = i < head.length ? adjunctAt(head, i) : undefined) {
    // Only a noun of time at the head, with its complements, may be the subject itself.
    if (i === 0 && next.time) time = next.end;
    else if (time && !complements.has(head[i])) time = 0;
    i = next.end;
  }
  const rest = head.slice(i);
  const last = head.at(-1) ?? "";
  // je, tu, il and on are subjects wherever they stand. elle may also be the
  // complement of a preposition (grâce à elle), or one of several subjects.
  if (/^(?:je|j'|tu|il|ils|on|ce|c')$/.test(last) || (rest.length === 1 && pronounPerson(last) >= 0)) return fixed(pronounSubject(last), trailing);
  if (rest.length) {
    const agreement = subjectPhrase(rest);
    return agreement ? fixed(agreement, trailing) : unknown;
  }
  // Relative qui is the subject itself: la personne qui me [comprenne].
  if (relative && !head.length) return fixed({ person: -1 }, trailing);
  // A nous or vous that closes the fixed text is the subject: nous [nous levions].
  if (/^(?:nous|vous)$/.test(trailing[0] ?? "")) return fixed(pronounSubject(trailing[0]), trailing.slice(1));
  if (!trailing.length && lead)
    return { ...pronounSubject(lead.trim()), site: "blank", lead, fixed: [], typed: typedPronouns(blank.slice(lead.length)) };
  // Without another subject, the noun of time is the subject: quand l'heure [viendra].
  const agreement = time && !lead ? nounPhrase(head) : undefined;
  return agreement ? fixed({ ...agreement, temporal: true }, trailing) : unknown;
}
/** The subject is known, and the verb is in its person. A third-person subject
 * before a verb in another person is an adjunct or was misread: avant que la
 * fin du mois [nous partions]. */
export const agrees = (s: Subject, person: number) =>
  s.site !== "unknown" && (s.person < 0 ? person === 2 || person === 5 : s.person === person);
/** The person of the subject before the blank, when a pronoun or coordinated subjects show it. */
export const subjectPerson = (before: string) => subjectOf(before).person;

/** The words hold no more than one clause: no verb, and one subject pronoun at
 * most. Between a conjunction and the blank, anything else means that the blank
 * belongs to another clause: quand tu auras fini et que je [viendrai]. */
export function singleClause(text: string) {
  const tokens = words(text);
  const verbal = (form: string) => {
    const known = word(form);
    const finite = finiteReadings(form);
    return finite.some((f) => f.verb.i === "être" || f.verb.i === "avoir") || verbOnly(form) || (finite.length > 0 && !known.noun && !known.adjective && !known.closed);
  };
  return !tokens.some(verbal) && tokens.filter((t) => /^(?:je|j'|tu|ils?|on)$/.test(t)).length <= 1;
}
/** The words between où or dont and the blank are the subject of the blank's
 * verb and nothing else. A word that may be a finite verb ends the relative
 * clause, so the blank belongs to another one: la porte ferme [est], Paul chante
 * [est]. Only a noun right after its determiner is safe from that reading, and
 * a word outside the lexicon is safe nowhere else. */
export function relativeSubject(tail: string, prefix: string, person: number) {
  if (!agrees(subjectOf(tail, prefix), person)) return false;
  const tokens = words(tail);
  return tokens.every((token, i) => {
    if (!nominal(token) || determiners.has(tokens[i - 1] ?? "")) return true;
    const known = word(token);
    if (feminineNames.has(token) || temporalNoun(token) || temporalModifier(token)) return true;
    if (finiteReadings(token).length || word(token + "r").verb) return false;
    // A single name: où Paul [est].
    return known.noun || known.adjective || tokens.filter(nominal).length === 1;
  });
}
/** peur or crainte takes its clause in de peur que… and avoir peur que…. With a
 * determiner, que may be a relative: la peur que tu inspires. main is the text before the noun. */
export function governsFear(main: string) {
  const last = words(main).findLast((t) => !adverbial(t) && !degrees.has(t)) ?? "";
  return last === "de" || [...finiteReadings(last).map((f) => f.verb), ...infinitiveVerbs(last), ...participleVerbs(last)].some((v) => v.i === "avoir") || last === "ayant";
}
/** quand asks a question, direct or indirect, instead of opening a clause of
 * time: sais-tu quand…, où et quand…, depuis quand…, Quand le musicien viendra ? */
export function asksWhen(main: string, after: string) {
  const last = words(main).findLast((t) => t === "où" || (!adverbial(t) && !/^(?:et|ou)$/.test(t)));
  if (last === undefined) return /^[^,;:.!]*\?/.test(after);
  const [verb] = last.split("-");
  const readings = [...finiteReadings(verb).map((f) => f.verb), ...infinitiveVerbs(verb), ...participleVerbs(verb)];
  return preposition(last) || partitive.test(last) || last === "où" || readings.some((v) => clausal.has(v.i));
}

/** After these pronouns stands a verb: je réveille, qui se faufilent. */
const preverbal = /^(?:n[e']|j[e']|tu|ils?|on|s[e']|m[e']|t[e']|y|qui)$/;
/** Nouns, names, adjectives and participles outside any noun phrase. They
 * describe or address somebody in the sentence, so they may show the gender
 * that a pronoun leaves open: fatiguée, je…; Paul, tu…; … contente. */
function unattached(text: string) {
  const all = words(text);
  const found: string[] = [];
  let attached = false,
    avoir = false,
    neuter = false;
  for (const [i, token] of all.entries()) {
    if (determiners.has(token) || preposition(token) || number(token)) attached = true;
    else if (adverbial(token) || degrees.has(token) || temporalNoun(token) || temporalModifier(token)) continue;
    else if (nominal(token) && !preverbal.test(all[i - 1] ?? "")) {
      const participle = avoir && (participleVerbs(token).length > 0 || /ée?s?$/.test(token));
      // c'est normal says nothing of a person, c'est fatiguée que je… does.
      if (!attached && !participle && !(neuter && word(token).adjective && !feminineForm(token))) found.push(token);
    } else {
      const finite = finiteReadings(token);
      avoir = finite.some((f) => f.verb.i === "avoir");
      // The attribute of a noun or of il, elle belongs to that subject: une amie s'est arrêtée.
      const attribute = finite.some((f) => attributive.has(f.verb.i) && (f.person === 2 || f.person === 5));
      neuter = attribute && /^c[e']$/.test(all[i - 1] ?? "");
      attached = attribute && !neuter;
    }
  }
  return found;
}
const feminineForm = (form: string) =>
  feminineAdjective(form) ||
  participleVerbs(form).some((v) => [false, true].some((plural) => form === agree(v, true, plural) && form !== agree(v, false, plural)));
/** The persons that a detached phrase adds to nous, vous or on: Marie et moi, nous…;
 * mon frère, Marie et moi, nous…. Every member is read, also those between commas.
 * women: each of them is shown to be a woman, so the pronoun may be feminine.
 * rest: the text of the sentence without that phrase. */
export function companions(before: string): { women: boolean; rest: string } | undefined {
  const segments = before.split(",");
  const last = segments.length - 2;
  const phrase = /^(.*?) ?(?<!\p{L})(?:et|ou|ni) (?:moi|toi|nous|vous|elle) *$/u.exec(segments[last] ?? "");
  if (!phrase) return;
  const people = words(phrase[1]);
  for (let next = people.length ? adjunctAt(people, 0) : undefined; next && next.end < people.length; next = adjunctAt(people, 0)) people.splice(0, next.end);
  const members: string[][] = [[]];
  for (const token of people) if (/^(?:et|ou|ni)$/.test(token)) members.push([]);
  else members.at(-1)!.push(token);
  // Samedi dernier, Claire et moi: an adjunct or a word without any noun ends the
  // list. Any other segment is a member of it.
  let first = last;
  while (first > 0 && !apart(words(segments[first - 1]))) members.push(words(segments[--first]));
  const woman = (part: string[]) => {
    if (part.length === 1) return feminineNames.has(part[0]) || /^elles?$/.test(part[0]);
    return determiners.has(part[0] ?? "") && nounPhrase(part)?.gender === "f" && part.slice(1, determined(part, 0)!.end).some((w) => women.has(w));
  };
  return { women: members.every(woman), rest: [...segments.slice(0, first), ...segments.slice(last + 1)].join(",") };
}
/** The words are adverbs and dates only, or a verb without any noun: samedi
 * dernier, excusez-moi. Lui and avec mon frère may be members of the list. */
function apart(tokens: string[]) {
  let i = 0;
  for (let next = tokens.length ? adjunctAt(tokens, 0) : undefined; next; next = i < tokens.length ? adjunctAt(tokens, i) : undefined) i = next.end;
  if (i === tokens.length) return !tokens.some(preposition);
  return !tokens.some(nominal) && finiteReadings(tokens[0].split("-")[0]).length > 0;
}

// The gender of je, tu, nous, vous and on is open only in a text where every
// word is known not to show it. The reader below accepts the constructions it
// can prove neutral. Any other word, known or not, leaves the gender shown.

/** Whether a noun phrase, without its determiner, holds nothing that may
 * describe somebody else than its own noun: la vieille ville, le mois dernier,
 * but not (de) Paris déçu, (de) vacances bronzé, (la) plage fatiguée. */
function closedPhrase(group: string[], determiner = "") {
  if (!group.length || group.some((w) => /^autres?$/.test(w))) return false;
  const open = (w: string) => {
    const known = word(w);
    return known.adjective || ordinal(w) || participleVerbs(w).length > 0 || !known.noun;
  };
  if (group.length === 1) return determiner !== "" || !(word(group[0]).adjective || ordinal(group[0]) || participleVerbs(group[0]).length > 0);
  const date = group.findIndex((w) => !temporalModifier(w) && temporalNoun(w));
  const noun = date >= 0 && group.slice(date + 1).every(temporalModifier) ? date : group.length - 1;
  // ce matin dernier: after a demonstrative, dernier describes the subject.
  const modifiers = group.slice(noun + 1);
  if (modifiers.length && !/^(?:|le|la|l'|les)$/.test(determiner) && !modifiers.every((w) => /^mêmes?$/.test(w))) return false;
  return group.slice(0, noun).every((w) => ordinal(w) || (word(w).adjective && !(word(w).noun && open(group[noun]))));
}
/** A part of a clause that shows no gender of the subject. */
function neutralPart({ kind, words: tokens }: Pick<Part, "kind" | "words">, first: boolean) {
  if (kind === "adverb" || kind === "locution" || kind === "negation") return true;
  let i = 0;
  let determiner = "";
  if (kind === "prepositional" || kind === "of") {
    const head = tokens[i++];
    if (kind === "prepositional" && !neutralPrepositions.has(head)) return false;
    if (contracted.test(head) || /^jusqu'aux?$/.test(head)) determiner = head;
    const complement = tokens.slice(i);
    if (complement.length === 1 && word(complement[0]).closed) return !floatingQuantifier(complement[0]);
    // en ami, en bon père: en may introduce what the subject is.
    if (head === "en") return complement.length === 1 && (manners.has(complement[0]) || temporalNoun(complement[0]));
  }
  if (/^tou(?:t|te|s|tes)$/.test(tokens[i])) i++;
  if (determiners.has(tokens[i]) || number(tokens[i])) determiner = tokens[i++];
  // au poste de directrice, sous le nom de Marie: a noun without a determiner
  // after another noun may name the subject.
  if (kind === "of" && !determiner && !first) return false;
  return closedPhrase(tokens.slice(i), determiner);
}
/** Every word of the text is proven to show no gender of the pronoun. */
export function neutral(text: string, pronoun = ""): boolean {
  const tokens = words(text);
  let afterNoun = false,
    auxiliary = false,
    attribute = false;
  for (let i = 0; i < tokens.length; ) {
    const token = tokens[i];
    const next = tokens[i + 1] ?? "";
    const before = tokens[i - 1] ?? "";
    const infinitive = (form: string) => infinitiveVerbs(form).length > 0 && !word(form).noun;
    const follows = afterNoun;
    afterNoun = false;
    if (sign(token)) {
      auxiliary = attribute = false;
      i++;
      continue;
    }
    const locution = locutionEnd(tokens, i);
    if (locution > 0) {
      i = locution;
      continue;
    }
    if (token === "comme") return false;
    if (preposition(token) || partitive.test(token)) {
      const end = /^(?:d[e']|qu[e'])$/.test(next) ? -1 : complementEnd(tokens, i);
      if (end > 0) {
        if (!neutralPart({ kind: partitive.test(token) ? "of" : "prepositional", words: tokens.slice(i, end) }, !follows)) return false;
        i = end;
        afterNoun = true;
        continue;
      }
      // avant que, avant de partir, pour le voir
      const verb = tokens.slice(i + 1).find((t) => !objectPronoun.test(t) && !/^d[e']$/.test(t));
      if (!/^qu[e']$/.test(next) && (verb === undefined || !infinitive(verb))) return false;
      if (!neutralPrepositions.has(token) && !partitive.test(token)) return false;
      i++;
      continue;
    }
    const phrase = determined(tokens, i);
    if (phrase) {
      if (!neutralPart({ kind: "object", words: tokens.slice(i, phrase.end) }, true)) return false;
      i = phrase.end;
      afterNoun = true;
      auxiliary = attribute = false;
      continue;
    }
    i++;
    const [verb, ...enclitic] = token.split("-");
    const readings = finiteReadings(token).length ? finiteReadings(token) : enclitic.length ? finiteReadings(verb) : [];
    if (readings.length && (!(word(token).noun || word(token).adjective) || preverbal.test(before) || readings.some((f) => /^(?:être|avoir)$/.test(f.verb.i)))) {
      // il m'a vu, on nous a nommées: the participle agrees with the person.
      auxiliary = readings.some((f) => f.verb.i === "avoir") && !/^(?:m[e']|t[e']|nous|vous)$/.test(before);
      // Only the attribute of another subject is neutral: le colis était prêt, but c'est fatigué que je….
      const other = before === "on" ? pronoun !== "on" : !/^(?:c[e']|on|nous|vous)$/.test(before);
      attribute = other && readings.some((f) => attributive.has(f.verb.i) && (f.person === 2 || f.person === 5)) && readings.every((f) => f.person === 2 || f.person === 5);
      continue;
    }
    // Only a verb follows ne, even one outside the index: n'oubliez pas.
    if (/^n[e']$/.test(before) && !objectPronoun.test(token) && !adverbial(token)) continue;
    // The object pronouns le, la, les, l', leur.
    if (determiners.has(token)) {
      if (/^(?:le|la|les|l'|leur)$/.test(token) && (next === "on" || objectPronoun.test(next) || finiteReadings(next).length || infinitive(next))) continue;
      return false;
    }
    if (floatingQuantifier(token) && token !== "tout") return false;
    if (word(token).closed || adverbial(token) || degrees.has(token) || /^(?:[cjmnst]|.*qu)'$/.test(token)) continue;
    if (infinitive(token) && !infinitiveVerbs(token).some((v) => attributive.has(v.i))) continue;
    // Hier soir, samedi dernier.
    if (temporalNoun(token) || (temporalModifier(token) && temporalNoun(before))) continue;
    const participle = participleVerbs(token);
    if (auxiliary && participle.some((v) => v.pp === token)) {
      auxiliary = false;
      continue;
    }
    if (attribute && (word(token).adjective || participle.length)) {
      attribute = false;
      continue;
    }
    return false;
  }
  return true;
}
/** A comma, then a clause with a subject of its own: …, tout le monde travaillait. */
export function opensClause([comma, ...rest]: string[]) {
  const phrase = comma === "," && rest.length ? determined(rest, 0) : undefined;
  if (!phrase) return false;
  const verb = rest.slice(phrase.end).find((t) => !objectPronoun.test(t)) ?? "";
  return finiteReadings(verb).some((f) => f.person === 2 || f.person === 5) && !word(verb).noun && !word(verb).adjective;
}
/** The words before an open quotation name its speaker: Claire m'a écrit : « Je…
 * Any third-person verb but that of on may have that speaker as its subject. */
export function presentsSpeaker(before: string) {
  const quoted = /^(.*)[«“"][^»”"]*$/su.exec(before.toLowerCase().normalize("NFC"));
  if (!quoted) return false;
  let tokens = words(quoted[1].split(/[.;!?]/).at(-1)!);
  // No speaker in an adjunct: dans l'accord écrit, à l'oral…
  for (let next = adjunctAt(tokens, 0); tokens.length && next; next = tokens.length ? adjunctAt(tokens, 0) : undefined)
    tokens = tokens.slice(next.end + (tokens[next.end] === "," ? 1 : 0));
  return tokens.some(
    (t, i) => finiteReadings(t).some((f) => f.person === 2 || f.person === 5) && !word(t).closed && tokens[i - 1] !== "on" && !determiners.has(tokens[i - 1] ?? ""),
  );
}
/** The text addresses or describes the person behind je, tu, nous, vous or on:
 * a detached noun phrase (ma chérie, … ; Marie, …), a feminine word outside any
 * noun phrase, or another clause with an attributive verb in that person (je
 * suis infirmière ; nous étions deux sœurs). Then the sentence, not the
 * unmarked masculine, tells the gender. */
export function describesPerson(pronoun: string, before: string, after: string) {
  const texts = [before, after].map((text) => text.toLowerCase().normalize("NFC"));
  const [left, right] = texts.map((text) => text.split(/[,.;:!?«»"“”()—–]/));
  const detached = [...left.slice(0, -1), ...right.slice(1)].some((segment) => {
    const tokens = words(segment);
    return !preposition(tokens[0] ?? "") && tokens.some((t) => nominal(t) && !temporalNoun(t) && !temporalModifier(t)) &&
      tokens.every((t) => nominal(t) || determiners.has(t) || complements.has(t) || degrees.has(t) || /^(?:et|ou|ni)$/.test(t) || Object.hasOwn(stressedPronouns, t));
  });
  const persons = /^(?:tu|vous)$/.test(pronoun) ? [1, 4] : [0, 3];
  const described = [...left, ...right].some((segment) =>
    words(segment).some((t, i, all) =>
      finiteReadings(t).some((f) => attributive.has(f.verb.i) && (persons.includes(f.person) || (pronoun === "on" && f.person === 2 && all.slice(0, i).findLast((w) => !objectPronoun.test(w)) === "on"))) &&
      all.slice(i + 1).some((w) => nominal(w) && !temporalNoun(w)),
    ),
  );
  return detached || described || texts.some((text) => unattached(text).some(feminineForm));
}
