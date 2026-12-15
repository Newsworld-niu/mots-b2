import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { ConjVerb } from "../../src/lib/conjugation.ts";
import { drillIdentity } from "../../src/lib/drill-id.ts";
import { answerOf, stripGrammarMarks, type ChoiceDrill, type GrammarData, type TypeDrill } from "../../src/lib/grammar.ts";

export const { keywords }: { keywords: string[] } = JSON.parse(
  readFileSync(new URL("../../data/grammar/checks/clue-keywords.json", import.meta.url), "utf8"),
);

export type DistractorIssue = {
  level: "error" | "hint";
  code: string;
  point: string;
  s: string;
  option: string;
  reason: string;
  why: string;
};

const lower = (s: string) => s.trim().normalize("NFC").toLowerCase();
// Separate Latin runs from non-Latin letter runs (e.g. Han) so unspaced mixed text
// such as "本句配parc使用" yields "parc" while preserving Chinese segment matching.
const words = (s: string) => lower(s).match(/\p{Script=Latin}+|(?:(?!\p{Script=Latin})\p{L})+/gu) ?? [];

// Shared with the automatic question generator. A spelling can be an impossible
// conjugation and still be a legitimate function word in a determiner slot.
export const DETERMINERS = new Set([
  "le",
  "la",
  "les",
  "l'",
  "un",
  "une",
  "des",
  "du",
  "de",
  "d'",
  "au",
  "aux",
  "ce",
  "cet",
  "cette",
  "ces",
  "mon",
  "ma",
  "mes",
  "ton",
  "ta",
  "tes",
  "son",
  "sa",
  "ses",
  "notre",
  "nos",
  "votre",
  "vos",
  "leur",
  "leurs",
  "quel",
  "quelle",
  "quels",
  "quelles",
  "que",
  "qu'",
  "à",
  "en",
  "par",
  "pour",
  "sans",
  "avec",
  "et",
  "ou",
]);

export function buildConjIndex(conj: { verbs: Record<string, ConjVerb> }) {
  const legal = new Map<string, Set<string>>();
  const fake = new Set<string>();
  const fakeVerbs = new Map<string, Set<string>>();
  const infinitives = new Set<string>();
  const auxAvoir = new Set<string>(["avoir", "ayant", "eu"]);
  function record(form: string, key: string) {
    const word = lower(form);
    if (!word) return;
    if (!legal.has(word)) legal.set(word, new Set());
    legal.get(word)!.add(key);
  }
  for (const verb of Object.values(conj.verbs)) {
    const inf = lower(verb.i);
    if (inf) infinitives.add(inf);
    for (const [tense, forms] of Object.entries(verb.f))
      forms.forEach((form, person) => {
        record(form, tense + ":" + person);
        if (inf === "avoir") auxAvoir.add(lower(form));
      });
    for (const [key, forms] of Object.entries(verb.alt ?? {}))
      for (const form of forms) {
        record(form, key);
        if (inf === "avoir") auxAvoir.add(lower(form));
      }
    for (const forms of Object.values(verb.tr ?? {}))
      for (const form of forms) {
        const w = lower(form);
        fake.add(w);
        if (inf) {
          const verbs = fakeVerbs.get(w) ?? new Set<string>();
          verbs.add(inf);
          fakeVerbs.set(w, verbs);
        }
      }
  }
  return { legal, fake, fakeVerbs, infinitives, auxAvoir };
}

interface LexiqueWord {
  nounMs: boolean;
  nomMsFreq: number;
  adjMs: boolean;
  adjMsFreq: number;
  adv: boolean;
  advFreq: number;
  inf: boolean;
  infFreq: number;
}

interface SlotLexicon {
  words: Map<string, LexiqueWord>;
  knownWords: Set<string>;
  closedNonNominal: Set<string>;
  nonPrepDeterminers: Set<string>;
  syntaxAdverbs: Set<string>;
  degreeAdvs: Set<string>;
  negators: Set<string>;
  floating: Set<string>;
  modals: Set<string>;
  attributive: Set<string>;
  clausal: Set<string>;
  ordinals: Set<string>;
}

let cachedSlotLexicon: SlotLexicon | undefined;

function parseLexiqueFreq(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number.parseFloat(raw.replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function getSlotLexicon(): SlotLexicon {
  if (cachedSlotLexicon) return cachedSlotLexicon;

  const syntax = JSON.parse(
    readFileSync(new URL("../../data/grammar/checks/syntax.json", import.meta.url), "utf8"),
  ) as {
    closed: { class: string; words: string[] }[];
    degrees: { words: string[] };
    negators: { words: string[] };
    floating: { words: string[] };
    modals: { words: string[] };
    attributive: { words: string[] };
    clausal: { words: string[] };
    ordinals: { words: string[] };
  };
  const closedByClass = (name: string) => syntax.closed.find((c) => c.class === name)?.words ?? [];
  const determinerWords = closedByClass("determiner");
  const closedNonNominal = new Set<string>([
    ...DETERMINERS,
    ...determinerWords,
    ...closedByClass("preposition"),
    ...closedByClass("conjunction"),
    ...closedByClass("pronoun"),
    "j'",
    "m'",
    "t'",
    "s'",
    "n'",
    "l'",
    "d'",
    "qu'",
  ]);
  const prepDeterminers = new Set(["de", "d'", "du", "des", "au", "aux"]);
  const nonPrepDeterminers = new Set<string>(determinerWords.filter((w) => !prepDeterminers.has(w)));
  const degreeAdvs = new Set<string>(syntax.degrees.words);
  const negators = new Set<string>(syntax.negators.words);
  const floating = new Set<string>(syntax.floating.words);
  const modals = new Set<string>(syntax.modals.words);
  const attributive = new Set<string>(syntax.attributive.words);
  const clausal = new Set<string>(syntax.clausal.words);
  const ordinals = new Set<string>(syntax.ordinals.words);
  const syntaxAdverbs = new Set<string>([...closedByClass("adverb"), ...degreeAdvs, ...negators]);

  const wordsMap = new Map<string, LexiqueWord>();
  const knownWords = new Set<string>();
  const ensure = (w: string): LexiqueWord => {
    let rec = wordsMap.get(w);
    if (!rec) {
      rec = {
        nounMs: false,
        nomMsFreq: 0,
        adjMs: false,
        adjMsFreq: 0,
        adv: false,
        advFreq: 0,
        inf: false,
        infFreq: 0,
      };
      wordsMap.set(w, rec);
    }
    return rec;
  };

  // Independent POS/gender/number/infinitive lexicon from Lexique 3.83 (CC BY-SA 4.0).
  const rawLexique = gunzipSync(
    readFileSync(new URL("../../references/lexique/Lexique383.tsv.gz", import.meta.url)),
  ).toString("latin1");
  const lines = rawLexique.split("\n");
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const cols = line.split("\t");
    if (cols.length < 11) continue;
    // Latin-1 (U+0000..U+00FF) has no combining marks, so toLowerCase() is already NFC.
    const ortho = cols[0].trim().toLowerCase();
    if (!ortho) continue;
    knownWords.add(ortho);
    const cgram = cols[3];
    const genre = cols[4];
    const nombre = cols[5];
    const freq = parseLexiqueFreq(cols[6]) + parseLexiqueFreq(cols[7]);
    const infover = cols[10];
    if (cgram === "NOM" && genre !== "f" && nombre !== "p") {
      const rec = ensure(ortho);
      rec.nounMs = true;
      if (freq > rec.nomMsFreq) rec.nomMsFreq = freq;
    } else if (cgram === "ADJ" && genre !== "f" && nombre !== "p") {
      const rec = ensure(ortho);
      rec.adjMs = true;
      if (freq > rec.adjMsFreq) rec.adjMsFreq = freq;
    } else if (cgram === "ADV") {
      const rec = ensure(ortho);
      rec.adv = true;
      if (freq > rec.advFreq) rec.advFreq = freq;
    } else if ((cgram === "VER" || cgram === "AUX") && /(?:^|;|")inf(?:;|"|$)/.test(infover)) {
      const rec = ensure(ortho);
      rec.inf = true;
      if (freq > rec.infFreq) rec.infFreq = freq;
    }
  }

  // Augment with single-word entries from the repo's B2 lexicon index (e.g. modern nouns like "wifi").
  const atlasIndex = JSON.parse(
    readFileSync(new URL("../../public/atlas/index.json", import.meta.url), "utf8"),
  ) as { words: { 1: string; 9: string[] }[] };
  for (const item of atlasIndex.words) {
    const lemma = lower(item[1]);
    if (!lemma || /\s/.test(lemma)) continue;
    knownWords.add(lemma);
    for (const tag of item[9]) {
      if (tag === "n.m." || tag === "n.m./f.") {
        const rec = ensure(lemma);
        rec.nounMs = true;
        if (rec.nomMsFreq < 1) rec.nomMsFreq = 1;
      } else if (tag === "adj.") {
        const rec = ensure(lemma);
        rec.adjMs = true;
        if (rec.adjMsFreq < 1) rec.adjMsFreq = 1;
      } else if (tag === "adv.") {
        const rec = ensure(lemma);
        rec.adv = true;
        if (rec.advFreq < 1) rec.advFreq = 1;
      }
    }
  }

  cachedSlotLexicon = {
    words: wordsMap,
    knownWords,
    closedNonNominal,
    nonPrepDeterminers,
    syntaxAdverbs,
    degreeAdvs,
    negators,
    floating,
    modals,
    attributive,
    clausal,
    ordinals,
  };
  return cachedSlotLexicon;
}

const PRE_INF_CLITICS = new Set([
  "le",
  "la",
  "les",
  "lui",
  "leur",
  "me",
  "te",
  "se",
  "nous",
  "vous",
  "y",
  "en",
  "ne",
  "pas",
  "plus",
  "jamais",
  "rien",
]);

interface RightToken {
  raw: string;
  lower: string;
  isNumber: boolean;
  isElided: boolean;
}

const LEADING_ELIDED = /^(?:qu|jusqu|puisqu|lorsqu|quoiqu|presqu|[ldsnmtjc])['’]/iu;

function tokenizeRightClause(after: string, maxTokens = 8): RightToken[] {
  if (!/^\s+/.test(after)) return [];
  const clause = after.trimStart().split(/[,.;:!?()«»"“”„—–…→]/u, 1)[0];
  const tokens: RightToken[] = [];
  let rest = clause;
  while (rest && tokens.length < maxTokens) {
    rest = rest.trimStart();
    if (!rest) break;
    const elidedMatch = rest.match(LEADING_ELIDED);
    if (elidedMatch) {
      const raw = elidedMatch[0];
      tokens.push({ raw, lower: lower(raw).replaceAll("’", "'"), isNumber: false, isElided: true });
      rest = rest.slice(raw.length);
      continue;
    }
    const numMatch = rest.match(/^\d+(?:er|e|ème)?(?=\s|$)/iu);
    if (numMatch) {
      const raw = numMatch[0];
      tokens.push({ raw, lower: lower(raw), isNumber: true, isElided: false });
      rest = rest.slice(raw.length);
      continue;
    }
    const wordMatch = rest.match(/^[\p{Script=Latin}]+(?:[-'’][\p{Script=Latin}]+)*/u);
    if (wordMatch) {
      const raw = wordMatch[0];
      tokens.push({ raw, lower: lower(raw).replaceAll("’", "'"), isNumber: false, isElided: false });
      rest = rest.slice(raw.length);
      continue;
    }
    break;
  }
  return tokens;
}

const ELIDED_PRE_INF_CLITICS = new Set(["l'", "m'", "t'", "s'", "n'"]);
const DIRECT_OBJ_PRONOUNS = new Set(["rien", "cela", "ça", "ceci", "personne", "quelqu'un", "chacun", "chacune"]);
const CLAUSAL_COMPLEMENTIZERS = new Set(["que", "qu'", "si", "comment", "pourquoi", "quand", "où", "qui", "quoi"]);
const startsWithElidingVowel = (w: string) =>
  /^[aeioœæuàâéèêëîïôùûü]/iu.test(w) && !/^(?:onze|onzième|un|une|uhlan|ouate|ouistiti)$/iu.test(w);

const VERB_HINT =
  /动词|变位|过去分词|现在分词|复合过去时|愈过去时|先将来时|过去条件式|过去虚拟式|虚拟式|条件式|未完成过去时|简单将来时|直陈式/;
const FUNC_HINT = /冠词|介词|限定词|缩合|\b(?:de|à)\s*\+\s*(?:le|les)\b/i;
const NOMINAL_HINT =
  /(?:后接|前接|修饰|接|配)?(?:阳性|阴性|单数|复数|不可数|抽象|物质|集体|专有){1,3}名词|(?:后接|前接|用于)[^，。；,.]*名词|不确定的量|部分量/;

function isFunctionWordTypingSlot(
  d: TypeDrill,
  option: string,
  form: string,
  idx: ReturnType<typeof buildConjIndex>,
): boolean {
  const hint = stripGrammarMarks(d.h ?? "");
  const hintWords = new Set(words(hint));
  const sourceVerbs = idx.fakeVerbs.get(form);
  if (sourceVerbs && [...sourceVerbs].some((v) => hintWords.has(v))) return false;
  const hasFuncHint = FUNC_HINT.test(hint);
  if (VERB_HINT.test(hint) && !hasFuncHint) return false;
  const hasNominalHint = NOMINAL_HINT.test(hint);

  const otherDetAnswer = d.a.some(
    (a) =>
      a !== option &&
      lower(a)
        .split(/\s+/)
        .every((w) => DETERMINERS.has(w)),
  );
  const hasSlotEvidence = hasFuncHint || hasNominalHint || otherDetAnswer;

  const lex = getSlotLexicon();
  const isAdvWord = (w: string) => lex.syntaxAdverbs.has(w) || Boolean(lex.words.get(w)?.adv);

  const before = d.s.slice(0, d.b[0]);
  const prevTokens = lower(before).match(/\p{Script=Latin}+['’]?/gu) ?? [];
  let auxIdx = prevTokens.length - 1;
  for (let skipped = 0; skipped < 3 && auxIdx >= 0; skipped++) {
    const tok = prevTokens[auxIdx].replaceAll("’", "'");
    if (idx.auxAvoir.has(tok) || !isAdvWord(tok)) break;
    auxIdx--;
  }
  const afterAuxAvoir = auxIdx >= 0 && idx.auxAvoir.has(prevTokens[auxIdx].replaceAll("’", "'"));
  const beforeAux = auxIdx > 0 ? prevTokens[auxIdx - 1] : "";
  // Direct-object clitic + avoir ("Il l'a dû") cannot take a partitive determiner ("il y a du pain" uses "y").
  if (afterAuxAvoir && /^(?:l['’]|le|la|les)$/.test(beforeAux)) return false;

  const after = d.s.slice(d.b[1]);
  const toks = tokenizeRightClause(after);
  if (!toks.length || toks[0].isElided) return false;
  if (toks[0].isNumber) return !afterAuxAvoir;

  const infoOf = (t: RightToken) => lex.words.get(t.lower);
  const isInf = (t: RightToken) => idx.infinitives.has(t.lower) || Boolean(infoOf(t)?.inf);
  const isClosed = (t: RightToken) => lex.closedNonNominal.has(t.lower);
  const isAdv = (t: RightToken) => isAdvWord(t.lower);
  const isVerbAdv = (t: RightToken) => {
    if (!isAdv(t)) return false;
    if (lex.floating.has(t.lower) || lex.negators.has(t.lower) || lex.degreeAdvs.has(t.lower)) return true;
    const info = infoOf(t);
    return !info?.adjMs || info.advFreq >= info.adjMsFreq;
  };
  const isNounMs = (t: RightToken) => {
    const info = infoOf(t);
    if (!info?.nounMs || isClosed(t)) return false;
    if (info.adv && info.nomMsFreq < 1) return false;
    if (lex.syntaxAdverbs.has(t.lower) && info.advFreq > info.nomMsFreq * 4) return false;
    return true;
  };
  const isAdjMs = (t: RightToken) => {
    const info = infoOf(t);
    if (!info?.adjMs || isClosed(t)) return false;
    return info.adjMsFreq > 0.5 || !info.adv;
  };
  const isDegreeOrModifierAdv = (t: RightToken) =>
    lex.degreeAdvs.has(t.lower) ||
    t.lower === "tout" ||
    (isAdv(t) && !isClosed(t) && (!infoOf(t)?.adjMs || (infoOf(t)?.advFreq ?? 0) >= (infoOf(t)?.adjMsFreq ?? 0)));
  const isProperNoun = (t: RightToken) =>
    /^\p{Lu}/u.test(t.raw) && !isClosed(t) && !(isInf(t) && !isNounMs(t));
  const isPreInfClitic = (t: RightToken) =>
    ELIDED_PRE_INF_CLITICS.has(t.lower) || PRE_INF_CLITICS.has(t.lower);
  const isPostNominalAdj = (t: RightToken) => {
    const info = infoOf(t);
    if (!info?.adjMs || isClosed(t) || lex.ordinals.has(t.lower) || lex.syntaxAdverbs.has(t.lower)) return false;
    return !info.adv || (info.advFreq < 15 && info.adjMsFreq > info.advFreq * 10);
  };
  const hasPostNominalAdj = (start: number): boolean => {
    if (start >= toks.length) return false;
    if (isPostNominalAdj(toks[start])) return true;
    return (
      start + 1 < toks.length &&
      lex.degreeAdvs.has(toks[start].lower) &&
      isPostNominalAdj(toks[start + 1])
    );
  };
  const hasDirectVerbComplement = (target: RightToken, start: number): boolean => {
    if (start >= toks.length) return false;
    const next = toks[start];
    if (next.isNumber || lex.nonPrepDeterminers.has(next.lower) || DIRECT_OBJ_PRONOUNS.has(next.lower)) return true;
    if (next.lower === "tout" && !(start + 1 < toks.length && isPostNominalAdj(toks[start + 1]))) return true;
    if (lex.attributive.has(target.lower) && (isAdjMs(next) || isAdv(next))) return true;
    return false;
  };

  const startsWithInfinitiveChain = (start: number): boolean => {
    let k = start;
    while (k < toks.length && (isVerbAdv(toks[k]) || isPreInfClitic(toks[k]))) k++;
    return k < toks.length && isInf(toks[k]);
  };

  // 1. Verb-structure check after auxiliary avoir: "avoir + dû + [adv/clitic]* + infinitive".
  if (afterAuxAvoir) {
    let k = 0;
    while (k < toks.length && (isVerbAdv(toks[k]) || isPreInfClitic(toks[k]))) k++;
    if (k < toks.length && isInf(toks[k])) {
      const target = toks[k];
      // Pure infinitive ("venir", "partir") or modifier + infinitive ("rapidement partir", "bien manger", "le faire").
      if (!isNounMs(target) || k > 0) return false;
      // "du" cannot precede an eliding vowel-initial word ("de l'être", "de l'aller", "de l'avenir").
      if (form === "du" && startsWithElidingVowel(target.lower)) return false;
      // Homonymous infinitive/noun right after avoir: reject verbal continuations
      // (following infinitive, bare direct-object determiner/pronoun, or attributive verb + predicate).
      if (startsWithInfinitiveChain(k + 1) || hasDirectVerbComplement(target, k + 1)) return false;
      // Clausal verb + complementizer ("savoir que/si/où...") is verbal unless explicitly hinted as a nominal slot.
      if (
        k + 1 < toks.length &&
        lex.clausal.has(target.lower) &&
        CLAUSAL_COMPLEMENTIZERS.has(toks[k + 1].lower) &&
        !hasSlotEvidence
      ) {
        return false;
      }
      const info = infoOf(target);
      const isModalNoun = lex.modals.has(target.lower) && (info?.nomMsFreq ?? 0) >= 20;
      const isSubstantialNominalHomonym =
        isModalNoun ||
        (info !== undefined && info.nomMsFreq >= 5 && (info.infFreq === 0 || info.nomMsFreq >= info.infFreq * 0.1));
      // Clear post-nominal adjective modifier ("pouvoir politique", "pouvoir très réel", "dîner copieux").
      if (!lex.attributive.has(target.lower) && isSubstantialNominalHomonym && hasPostNominalAdj(k + 1)) {
        return true;
      }
      // Modal auxiliaries ("pouvoir", "savoir", "devoir") cannot stand after "avoir dû" without an infinitive,
      // direct object, or complement clause; bare or PP-modified slots ("du pouvoir", "du pouvoir sur ...") are nominal.
      if (isModalNoun) return true;
      return hasSlotEvidence;
    }
  }

  // 2. Modified noun phrase: (ADV_degree* ADJ_ms)+ (NOUN_ms | ProperNoun)
  // Checked before rejecting closed-class "tout" so "du tout petit matériel" works while "du tout faire" is rejected above.
  {
    let pos = 0;
    let sawAdj = false;
    let lastAdjWasNoun = false;
    while (pos < toks.length) {
      let advStart = pos;
      let advCount = 0;
      while (pos < toks.length && advCount < 2 && isDegreeOrModifierAdv(toks[pos])) {
        pos++;
        advCount++;
      }
      if (pos < toks.length && isAdjMs(toks[pos])) {
        lastAdjWasNoun = isNounMs(toks[pos]);
        pos++;
        sawAdj = true;
        if (pos < toks.length && (isNounMs(toks[pos]) || isProperNoun(toks[pos]))) {
          if (afterAuxAvoir && isInf(toks[pos]) && startsWithInfinitiveChain(pos + 1)) return false;
          return true;
        }
        if (pos < toks.length && (toks[pos].lower === "et" || toks[pos].lower === "ou")) pos++;
        continue;
      }
      pos = advStart;
      break;
    }
    if (sawAdj && pos === toks.length && lastAdjWasNoun && (!afterAuxAvoir || hasSlotEvidence)) return true;
  }

  if (isClosed(toks[0])) return false;

  // 3. Direct masculine-singular noun or proper noun head.
  if (isProperNoun(toks[0])) return !afterAuxAvoir || hasSlotEvidence;
  if (isNounMs(toks[0])) {
    if (afterAuxAvoir && isInf(toks[0])) return false;
    return true;
  }
  // Predominantly-adverb homonyms that are also substantial nouns (e.g. "Ça fait du bien.", "Il a du bien." with hint).
  const firstInfo = infoOf(toks[0]);
  if (firstInfo?.nounMs && firstInfo.nomMsFreq >= 5 && !isClosed(toks[0]) && !lex.negators.has(toks[0].lower) && (!afterAuxAvoir || hasSlotEvidence)) {
    return true;
  }

  // 4. Known non-nominal word (e.g. pure adverb, pure infinitive, feminine/plural-only noun) is never a valid slot.
  const firstKnown = lex.knownWords.has(toks[0].lower) || isInf(toks[0]) || isAdv(toks[0]);
  if (firstKnown) return false;

  // 5. Unknown lowercase word: never assume it is a noun without explicit slot evidence,
  // and still reject if followed by a pure infinitive after avoir (e.g. misspelled adverb + infinitive).
  if (!hasSlotEvidence) return false;
  if (afterAuxAvoir && toks.slice(1).some((t) => isInf(t) && !isNounMs(t))) return false;
  return true;
}

export function hasVisibleClue(d: ChoiceDrill, option: string, reason: string, clues: readonly string[]) {
  if (clues.some((k) => reason.includes(k))) return true;
  const visible = d.s.slice(0, d.b[0]) + " " + d.s.slice(d.b[1]) + " " + stripGrammarMarks(d.h ?? "");
  const excluded = new Set(words(answerOf(d) + " " + option));
  const cited = new Set(words(reason));
  return words(visible).some((w) => w.length >= 2 && !excluded.has(w) && cited.has(w));
}

const generic = new Set(
  "语法错误 用法错误 搭配错误 形式错误 拼写错误 不对 错误 错 不正确 不合语法 不符合语法 不合句意 意思不对 没有这种说法 不能这样说 不自然".split(
    " ",
  ),
);
const tense = new Map(
  Object.entries({
    现在时: "pres",
    直陈式现在时: "pres",
    未完成过去时: "imp",
    简单将来时: "fut",
    将来时: "fut",
    条件式: "cond",
    现在条件式: "cond",
    虚拟式: "subj",
    现在虚拟式: "subj",
  }),
);
const persons = new Map<string, number>();
[["je", "j'"], ["tu"], ["il", "elle", "on"], ["nous"], ["vous"], ["ils", "elles"]].forEach((names, i) => {
  for (const name of names) persons.set(name, i);
  persons.set("第" + "一二三"[i % 3] + "人称" + (i < 3 ? "单数" : "复数"), i);
});
const labels = new Set([
  ...tense.keys(),
  ...persons.keys(),
  ..."复合过去时 简单过去时 愈过去时 先过去时 先将来时 最近将来时 最近过去时 过去条件式 过去虚拟式 未完成虚拟式 命令式 不定式 过去分词 现在分词 副动词 直陈式 单数 复数 阴性 阳性".split(
    " ",
  ),
]);
for (const gender of ["阴性", "阳性"])
  for (const number of ["单数", "复数"]) {
    labels.add(gender + number);
    labels.add(number + gender);
  }
const labelOf = (s: string) =>
  lower(s)
    .replace(/^(?:这是|是)\s*/, "")
    .replace(/(?:的)?形式$/, "")
    .trim();

function mismatch(option: string, reason: string, idx: ReturnType<typeof buildConjIndex>) {
  if (!reason.startsWith("这是") || /\s/.test(option)) return false;
  const keys = idx.legal.get(lower(option));
  if (!keys) return false;
  const label = labelOf(reason.split(/[，,。；;：:！!？?]/u)[0]);
  const t = tense.get(label);
  const p = persons.get(label);
  if (!t && p === undefined) return false;
  return ![...keys].some((key) => (t ? key.startsWith(t + ":") : key.endsWith(":" + p)));
}

export function checkDistractors(data: GrammarData, idx: ReturnType<typeof buildConjIndex>) {
  const issues: DistractorIssue[] = [];
  for (const { id: point, drills } of data.points)
    for (const d of drills) {
      if (d.k !== "c" && d.k !== "t") continue;
      const answer = answerOf(d);
      for (const option of new Set(d.k === "t" ? [answer, ...d.a] : [answer])) {
        const form = lower(option);
        if (!idx.fake.has(form) || idx.legal.has(form) || /\s/.test(form)) continue;
        // Only use the other reading when there is independent evidence for it.
        const functionWord =
          DETERMINERS.has(form) &&
          (d.k === "t"
            ? isFunctionWordTypingSlot(d, option, form, idx)
            : d.o.some(
                (o) =>
                  o !== option &&
                  lower(o)
                    .split(/\s+/)
                    .every((w) => DETERMINERS.has(w)),
              ));
        if (!functionWord)
          issues.push({
            level: "error",
            code: "A1",
            point,
            s: d.s,
            option,
            reason: "",
            why: "答案是已知类推假形",
          });
      }
      if (d.k !== "c") continue;
      for (const option of d.o) {
        if (option === answer) continue;
        const reason = d.e?.[option]?.trim() ?? "";
        const report = (code: string, why: string) =>
          issues.push({
            level: code.startsWith("H") ? "hint" : "error",
            code,
            point,
            s: d.s,
            option,
            reason,
            why,
          });
        const plain = reason.replace(/[。！？.!?,，、；;：:…\s]+$/u, "");
        if (!reason) report("E1", "缺少错因");
        if (generic.has(plain)) report("E2", "泛泛而谈");
        if ([lower(option), lower(answer)].includes(lower(reason))) report("E3", "错因仅重复选项或答案");
        if (/(根据|按照?|看|参照|对照)(中文|译文|翻译)/.test(reason)) report("E4", "依赖提交后才显示的译文");
        if (
          labelOf(plain)
            .split(/\s*(?:或|和|、|\/)\s*/)
            .every((l) => labels.has(l))
        )
          report("E5", "只有形式标签");
        if (mismatch(option, plain, idx)) report("E6", "标签与已知变位不符");
        if (!hasVisibleClue(d, option, reason, keywords)) report("H1", "未识别到题干可见线索");
        if (/(也可以|也可|也能|也对|也成立|也正确|书面|口语|更常用|少用|不常用|更自然|更地道|也说)/.test(reason))
          report("H2", "疑似另一种合法读法");
      }
    }
  return issues;
}

export const describeIssue = (i: DistractorIssue) =>
  "distractor " + i.point + " «" + i.s + "» " + i.option + ": " + i.why + " (" + i.code + ")";

export function checkChangedClues(base: GrammarData, cur: GrammarData, clues: readonly string[]) {
  const key = (id: string, d: ChoiceDrill) => JSON.stringify([id, drillIdentity(d)]);
  const content = (d: ChoiceDrill) => JSON.stringify([d.o, d.e]);
  const previous = new Map<string, string>();
  for (const { id, drills } of base.points)
    for (const d of drills) if (d.k === "c") previous.set(key(id, d), content(d));
  const issues: DistractorIssue[] = [];
  for (const { id: point, drills } of cur.points)
    for (const d of drills) {
      if (d.k !== "c" || previous.get(key(point, d)) === content(d)) continue;
      for (const option of d.o) {
        if (option === answerOf(d)) continue;
        const reason = d.e?.[option] ?? "";
        if (!hasVisibleClue(d, option, reason, clues))
          issues.push({
            level: "error",
            code: "C1",
            point,
            s: d.s,
            option,
            reason,
            why: "新增或改动题的错因须指出题干可见线索",
          });
      }
    }
  return issues;
}
