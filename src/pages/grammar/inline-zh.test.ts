import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import type { GrammarData, GrammarPoint } from "../../lib/grammar";
import { validateGrammarMarks } from "../../lib/grammar-marks";
import { hasChinese, inlineTokens, isMarkedOnly, keepParts, marksInRange, type InlineToken } from "./inline-zh";

const data: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const pick = (s: string, kind: InlineToken["kind"]) => inlineTokens(s).filter((t) => t.kind === kind).map((t) => t.raw);
/** The French tokens kept on one line (short hyphenated words). */
const kept = (s: string) => inlineTokens(s).filter((t) => t.kind === "fr" && t.keep).map((t) => t.raw);

test("inlineTokens: joined back, the tokens give the text unchanged", () => {
  for (const s of ["", "纯中文", "parle 读 [l]，不说 *Peux-je）。", "{v:parle-t-elle}、parl{v:ais}", "常标 * 或 ʼ。"]) assert.equal(inlineTokens(s).map((t) => t.raw).join(""), s);
});

test("[IPA]: short brackets of IPA characters only", () => {
  assert.deepEqual(pick("读 [pʁɑ̃.tɛl]，以辅音 [l] 收尾；[le aʁiko] 与 [ɑ̃ o]", "ipa"), ["[pʁɑ̃.tɛl]", "[l]", "[le aʁiko]", "[ɑ̃ o]"]);
  // Chinese, digits only, capitals, too long, empty: never a pronunciation
  assert.deepEqual(pick("见 [规则 2]、[12]、[B2]、[abcdefghijklmnopqrstuvwxyz]、[]、[ ]", "ipa"), []);
});

test("*wrong form: left side free, a Latin letter or a mark at once on the right, up to Chinese or Chinese punctuation", () => {
  assert.deepEqual(pick("不说 *Je lui pense）、*nous partissons、*ils dormissent 都不存在。", "wrong"), ["*Je lui pense", "*nous partissons", "*ils dormissent"]);
  assert.deepEqual(pick("不说 *Il travaille aussi que moi；复合时态", "wrong"), ["*Il travaille aussi que moi"]);
  assert.deepEqual(pick("不写 *malgré que + 句子）", "wrong"), ["*malgré que"]);
  assert.deepEqual(pick("不说 *Quelle une belle journée !）", "wrong"), ["*Quelle une belle journée !"]);
  assert.deepEqual(pick("推出 *Peux-je → pouvoir", "wrong"), ["*Peux-je"]);
  assert.deepEqual(pick("（*{v:allons}-y）", "wrong"), ["*{v:allons}-y"]);
  assert.deepEqual(pick("写成 *Selon X, il paraît que… 再加条件式", "wrong"), ["*Selon X, il paraît que…"]);
  // a lone star, a star glued to a word, a star before a space or Chinese: none
  assert.deepEqual(pick("有些词典里常标 * 或 ʼ。", "wrong"), []);
  assert.deepEqual(pick("a*b、5*3、*中文、** 强调", "wrong"), []);
});

test("*wrong form boundaries: ASCII arrow, trailing slash or hyphen, dash or slash before, no-break spaces", () => {
  // « -> » ends the form; its « - » is never eaten
  assert.deepEqual(pick("推出 *Peux-je -> Puis-je", "wrong"), ["*Peux-je"]);
  assert.deepEqual(pick("推出 *Peux-je->Puis-je", "wrong"), ["*Peux-je"]);
  // a dash or a slash before the star; a slash between two forms is left out of the first
  assert.deepEqual(pick("不说——*Peux-je。", "wrong"), ["*Peux-je"]);
  assert.deepEqual(pick("不说 *Peux-je/*cours-je。", "wrong"), ["*Peux-je", "*cours-je"]);
  assert.deepEqual(pick("不说 *Peux-je/ 等", "wrong"), ["*Peux-je"]);
  // a dangling hyphen at the end is not part of the form
  assert.deepEqual(pick("不说 *Peux-je - 而说", "wrong"), ["*Peux-je"]);
  // no-break spaces (French typography) stay inside the form
  assert.deepEqual(pick("不说 *Quelle une belle journée\u00a0!）", "wrong"), ["*Quelle une belle journée\u00a0!"]);
  assert.deepEqual(pick("不说 *Que fait-il\u202f?）", "wrong"), ["*Que fait-il\u202f?"]);
  for (const t of ["推出 *Peux-je -> Puis-je", "不说——*Peux-je/*cours-je/ 等"]) assert.equal(inlineTokens(t).map((x) => x.raw).join(""), t);
});

test("[IPA]: never across a line break, never punctuation only", () => {
  assert.deepEqual(pick("见 [le\nami] 与 [...] 与 [. .] 与 [ ' ]", "ipa"), []);
  assert.deepEqual(pick("读 [le ami]", "ipa"), ["[le ami]"]);
});

test("short hyphenated French is kept on one line, word endings stay inside their word", () => {
  assert.deepEqual(kept("convainc-t-il、parle-t-elle、{v:Vas}-{c:y}、quatre-vingt{a:s} 和 parl{v:ais}"), [
    "convainc-t-il",
    "parle-t-elle",
    "{v:Vas}-{c:y}",
    "quatre-vingt{a:s}",
  ]);
  // a suffix « -er », a mark with a space, a long compound: not kept
  assert.deepEqual(kept("-er 动词、{k:est-ce que}、anticonstitutionnellement-là"), []);
  // the affix of a word ending is read in the whole text
  assert.deepEqual(marksInRange("x quatre-vingt{a:s} y", 2, 19), [{ text: "quatre-vingt" }, { text: "s", mark: "a", affix: true }]);
});

test("hasChinese: only Chinese text gets layer 0", () => {
  assert.equal(hasChinese("Je lui pense *x [l]"), false);
  assert.equal(hasChinese("不说 *Je lui pense"), true);
});

/**
 * The Chinese slots of a point: every rule text (structured or not: the text of a derived structure is the source, and
 * a hand-written structure projects to it), intro, decide, traps, exceptions, why.
 */
function slots(p: GrammarPoint): [string, string][] {
  const out: [string, string][] = [["intro", p.intro]];
  p.rules.forEach((r, i) => out.push([`r${i}`, r.text]));
  (p.decide ?? []).forEach((x, i) => out.push([`decide${i}`, x]));
  p.traps.forEach((x, i) => out.push([`t${i}`, x]));
  (p.exceptions ?? []).forEach((x, i) => out.push([`exc${i}`, x]));
  (p.pitfalls ?? []).forEach((x, i) => out.push([`pf${i}`, x.why]));
  return out;
}

const LOCKED_WRONG = [
  // determiner batch (tiered points, rules by id): contraction r3 pronoun-no-contract; adj-agree r3 adj-bel-nouvel-vieil
  "contraction r3 *du voir",
  "contraction r3 *aux déranger",
  "contraction r3 *des perdre",
  "adj-agree r3 *un bel héros",
  // present: r14 puis-je, r17 voir-croire, r20 savoir
  "present r14 *Peux-je",
  "present r17 *voyent",
  "present r20 *ils saisent",
  // syntax-1 batch (tiered point): negation decide0
  "negation decide0 *ne personne voir",
  // preposition batch (tiered point): place-prep r6 pp-vowel-masc-countries
  "place-prep r6 *du Iran",
  // pronoun batch (tiered points, rules by id): poss-dem, toniques, pronoms-objet, y-en
  "poss-dem r2 *leure",
  "poss-dem r2 *leures",
  "toniques r0 *avec je",
  "toniques r0 *pour il",
  "toniques r0 *avec ils",
  "toniques r3 *Ce sont nous",
  "toniques r5 *moi aussi",
  "pronoms-objet r1 *leurs",
  "pronoms-objet r3 *Nous le devons finir",
  "pronoms-objet r7 *Je lui pense",
  "y-en r2 *Je n'en ai pas une",
  "y-en r3 *J'y ne vais plus",
  "y-en r9 *il en y a",
  "y-en r12 *achetées",
  // clause batch (tiered point): comparatif r1 comp-noun-verb, r2 comp-meilleur-mieux, r4 comp-mauvais-pire-mal, r5 comp-vaut-mieux, r9 comp-poss-superlatif, r12 comp-lexical-davantage
  "comparatif r1 *aussi de",
  "comparatif r1 *Il travaille aussi que moi",
  "comparatif r2 *plus bon",
  "comparatif r2 *plus bien",
  "comparatif r4 *plus pire",
  "comparatif r5 *il faut mieux",
  "comparatif r9 *ma la meilleure amie",
  "comparatif r12 *d'avantage",
  "comparatif r12 *plus supérieur",
  "comparatif r12 *supérieur que",
  // pronoun batch (tiered point) + coverage 5d: pronominaux
  "pronominaux r2 *Paul et Marc s'ont perdus",
  "pronominaux r2 *se ne sont pas",
  "pronominaux r9 *Je me lave mes mains",
  "pronominaux r11 *Ce plat se mange froid par les Français",
  "pronominaux r14 *faite",
  "pronominaux r14 *faites",
  // imperatif: r3 imp-irreg, r11 moi-toi-en
  "imperatif r3 *aies",
  "imperatif r11 *Donne-moi-en",
  // preposition batch (tiered points): mots-confondus r1 mc-savoir-connaitre, r3 mc-visiter-aller-voir, r4 mc-bon-bien-adj-adv, r5 mc-tres-beaucoup, r6 mc-avoir-tres-etats, r10 mc-an-jour-duree, r14 mc-partir-sortir-quitter, r17 mc-poser-question; nombres-temps r2 nt-date-weekday, r8 nt-frequency-tous-par
  "mots-confondus r1 *Je connais nager",
  "mots-confondus r1 *Je connais qu'il est parti",
  "mots-confondus r3 *rendre visite ses parents",
  "mots-confondus r4 *elle conduit rapide",
  "mots-confondus r5 *très aimer",
  "mots-confondus r5 *très plus",
  "mots-confondus r5 *très trop",
  "mots-confondus r5 *très beaucoup",
  "mots-confondus r5 *beaucoup intéressant",
  "mots-confondus r6 *J'ai beaucoup faim",
  "mots-confondus r10 *Il a vingt années",
  "mots-confondus r10 *toute la jour",
  "mots-confondus r14 *Je pars la maison",
  "mots-confondus r17 *demander une question",
  // preposition-8c: nt-frequency-tous-par removed overly strict inline *chaque deux jours and *trois fois dans une semaine
  "nombres-temps r2 *le deuxième mai",
  // subjonctif is a tiered point (rules by id): r1 subj-etre-avoir
  "subjonctif r1 *soyions",
  "subjonctif r1 *ayiez",
  // pronoun batch (tiered point): relatifs
  "relatifs r0 *qu'arrive",
  "relatifs r0 *qu'habite",
  "relatifs r2 *le film dont je t'en ai parlé",
  "relatifs r4 *le jour quand",
  "relatifs r6 *dont ses romans",
  "relatifs r6 *dont le visage tout le monde connaît",
  "relatifs r7 *la façon que",
  // plus-que-parfait and gerondif are tiered points (rules by id): plus-que-parfait r3 si-pqp; gerondif r1 ger-irreg-three, r4 ger-tout-en
  "plus-que-parfait r3 *Si j'aurais su",
  "gerondif r1 *en savant",
  "gerondif r4 *toute en",
  // pronoun batch (tiered point): double-pronoms
  "double-pronoms r1 *lui la",
  "double-pronoms r1 *leur les",
  "double-pronoms r2 *apporte-moi-les",
  "double-pronoms r4 *il nous a les rendues",
  "double-pronoms r5 *moi-en",
  "double-pronoms r5 *toi-en",
  "double-pronoms r6 *il en y a",
  "double-pronoms r7 *présente-moi-lui",
  // syntax-1 / syntax-6b (tiered point): passif r1 passif-pc-a-ete, r4 passif-agent-de, r7 passif-no-coi (duplicate *Vous êtes demandé de… on r10 passif-exceptions deduplicated in 6b D3)
  "passif r1 *étée",
  "passif r1 *étés",
  "passif r4 *entouré des arbres",
  "passif r7 *Je suis dit",
  "passif r7 *J'ai été offert",
  "passif r7 *Vous êtes demandé de…",
  // pc-imparfait: r11 et-si-suggest
  "pc-imparfait r11 *Et si tu prendrais",
  // preposition batch (tiered point): temps-expr r10 te-desormais-dorenavant (shifted r9 -> r10 in 8c when te-depuis-imparfait moved to advanced), decide1, pf4
  "temps-expr r10 *depuis maintenant",
  "temps-expr decide1 *depuis maintenant",
  "temps-expr pf4 *depuis maintenant",
  // clause batch (tiered point): anteriorite r3 ant-jusqua-depuis (r10 *après finir removed when ant-passe-anterieur-idioms was split in 3a)
  "anteriorite r3 *jusqu'à que",
  // syntax-1 batch (tiered points): interrogation & restriction
  "interrogation r3 *Qui viennent ce soir ?",
  "interrogation r3 *Qu'est-ce que se passe ?",
  "interrogation r5 *Lequel livre veux-tu ?",
  "interrogation r8 *où habite-t-elle",
  "interrogation r9 *Vient Paul ?",
  "interrogation r9 *Pourquoi part votre frère ?",
  "interrogation r9 *Où a acheté Marie ce livre ?",
  "interrogation r10 *Où est Paul allé ?",
  "interrogation r11 *Que ton père fait-il ?",
  "interrogation r11 *Qui cet homme est-il ?",
  "interrogation r15 *Peux-je",
  "interrogation r15 *cours-je",
  "interrogation r15 *mens-je",
  "interrogation r15 *prends-je",
  "interrogation r19 *Quelle une belle journée !",
  "interrogation pf1 *Va-t'il",
  "interrogation pf2 *Peux-je",
  "restriction r4 *Que Julien ne travaille le dimanche",
  "restriction decide1 *ne … que",
  // pronoun batch (tiered point): indefinis
  "indefinis r2 *chaque classes",
  "indefinis r3 *plusieures",
  "indefinis r3 *plusieurs de guides",
  "indefinis r4 *Je n'ai pas reçu aucun courrier",
  "indefinis r10 *des tels",
  // preposition batch (tiered point): adverbes r0 adv-ment-basic, r1 adv-ant-ent, r3 adv-position-basic, r6 adv-position-long-place-time, r7 adv-position-inf-neg, r10 adv-degree-intensifiers; clause batch: cause-consequence (9a: r0 cc-cause-clause, r1 cc-cause-prep, r2 cc-conseq-basic, r8 cc-degree-tel, r9 cc-degree-avoir-state), opposition-concession r6 oc-quel-que-soit (shifted +1 in 9b after splitting oc-meme-si), but (9a: r0 but-same-subject-inf, r2 but-pour-noun, r3 but-subject-control, r5 but-maniere-facon-sorte, r7 but-verbs-viser-faire)
  "adverbes r0 *aiséement",
  "adverbes r1 *prudentement",
  "adverbes r1 *lentemment",
  "adverbes r3 *Il souvent vient",
  "adverbes r3 *Je le bien connais",
  "adverbes r6 *Il a hier appelé ses parents",
  "adverbes r7 *ne bien pas comprendre",
  "adverbes r10 *très plus grand",
  "cause-consequence r0 *à cause que",
  "cause-consequence r1 *faute du temps",
  "cause-consequence r2 *c'est pourquoi que",
  "cause-consequence r8 *des tels",
  "cause-consequence r9 *tellement de faim",
  "opposition-concession r6 *quelque soit",
  "but r0 *ne nous pas tromper",
  "but r2 *afin de sa santé",
  "but r3 *Pour réussir, la régularité est utile",
  "but r5 *de manière de",
  "but r7 *faire en sorte à",
  "but r7 *veiller de ce que",
  // cond-incertain and modaux are tiered points (rules by id): cond-incertain r4 incertain-passive, r6 incertain-il-parait; preposition batch: prepositions, lieu; modaux r12 puis-je-detail, r13 faillir-tenses
  "cond-incertain r4 *serait été",
  "cond-incertain r6 *Selon X, il paraît que…",
  "cond-incertain r6 *irait fermer",
  "prepositions r2 *en pied",
  "prepositions r2 *à bus",
  "prepositions r9 *à lui et elle",
  "prepositions r9 *annoncer à ses clients et de ses fournisseurs",
  "prepositions r10 *avoir confiance dans toi",
  "prepositions r10 *avoir confiance à toi",
  "prepositions r11 *par le kilo",
  "prepositions r12 *sans de manteau",
  "prepositions decide3 *par le kilo",
  "prepositions pf1 *en pied",
  "prepositions pf2 *à bus",
  "prepositions pf5 *à lui et elle",
  "prepositions pf6 *annoncer à ses clients et de ses fournisseurs",
  "prepositions pf7 *avoir confiance dans toi",
  "prepositions pf7 *avoir confiance à toi",
  "prepositions pf8 *par le kilo",
  "prepositions pf9 *sans de manteau",
  "lieu r4 *dessus le lit",
  "lieu r4 *dedans la boîte",
  "lieu r5 *devant de",
  "lieu r9 *à travers de",
  "modaux r4 *je suis failli",
  "modaux r10 *Peux-je",
  // tense-b2 batch (tiered points, rules by id): cond-passe r0 cp-formation, r1 cp-si-past; subj-passe r0 sp-formation, r10 sp-passive, r11 sp-same-subject-inf (indices shifted +3 in 3b after adding sp-neg-adv-pronoun, sp-agreement-pronominal, sp-agreement-exceptions); participe-present r0 ppres-formation, r9 ppres-register-oral (shifted +2 in 3c after adding ppres-subject-percep and moving ppres-neg-pronouns to advanced); passe-simple r9 ps-eut-pron (shifted +1 in 3c after adding ps-register-incise)
  "cond-passe r0 *serait été",
  "cond-passe r1 *Si j'aurais su",
  "subj-passe r0 *ayiez",
  "subj-passe r0 *soyions",
  "subj-passe r10 *soit été",
  "subj-passe r11 *Je suis content que je sois venu",
  // pronoun batch (tiered point): relatifs-composes
  "relatifs-composes r0 *la chaise que je suis assis sur",
  "relatifs-composes r0 *la valise avec que",
  "relatifs-composes r4 *sous qui",
  "relatifs-composes r4 *à qui",
  "relatifs-composes r5 *parmi qui",
  "participe-present r0 *savant",
  "participe-present r9 *qui sachant",
  "participe-present r9 *comme n'ayant pas",
  // syntax-2 batch (tiered point): mise-en-relief r0 mr-cest-qui; preposition batch: verbes-prep r8 vp-meaning-shift-prep, r11 vp-prep-ce-que-clause, pf8
  "mise-en-relief r0 *C'est il qui",
  "verbes-prep r6 *s'en rappeler",
  "verbes-prep r6 *dont je me rappelle",
  "verbes-prep r7 *finir à",
  "verbes-prep r9 *Je lui pense",
  "verbes-prep r10 *Ce texte est facile de comprendre",
  "verbes-prep r12 *à que",
  "verbes-prep r12 *de que",
  "verbes-prep decide5 *à que",
  "verbes-prep decide5 *de que",
  "verbes-prep pf5 *finir à",
  "verbes-prep pf8 *Je lui pense",
  "verbes-prep pf10 *Ce texte est facile de comprendre",
  "verbes-prep pf12 *à que",
  "verbes-prep pf12 *de que",
  "passe-simple r9 *ut",
  // syntax-2 batch (tiered point): impersonnel r2 imp-sagir-de, r7 imp-parait-que, decide0
  "impersonnel r2 *Ce film s'agit de…",
  "impersonnel r2 *ça s'agit de…",
  "impersonnel r7 *Selon les médias, il paraît que…",
  "impersonnel decide0 *Ce film s'agit de…",
  // determiner batch (tiered points): proportion r3 prop-change-de-a
  "proportion r3 *augmenter à",
  "proportion decide3 *augmenter à",
  "proportion pf0 *augmenter à",
  // clause batch (tiered point): comparaison-nuances r1 cn-plus-plus, r3 cn-comme-si, r6 cn-same-different
  "comparaison-nuances r1 *Le plus je lis…",
  "comparaison-nuances r3 *comme s'il est",
  "comparaison-nuances r3 *comme s'il serait",
  "comparaison-nuances r6 *le même … comme",
  // syntax-1 batch (tiered point): passif-autres r0 pa-on-active, r3 pa-coi-no-passive, r4 pa-se-faire-invar
  "passif-autres r0 *on a été évacué l'immeuble",
  "passif-autres r3 *J'ai été offert un livre",
  "passif-autres r3 *Je suis dit",
  "passif-autres r3 *Je suis permis",
  "passif-autres r3 *Vous êtes demandé de…",
  "passif-autres r4 *Elle s'est faite opérer",
  "passif-autres r4 *Elles se sont faites applaudir",
  // determiner batch (tiered points): articles-nuances r8 art-des-two-origins
  "articles-nuances r8 *de des",
  "articles-nuances pf3 *de des",
  // syntax-1 batch (tiered point): negation-nuances r4 nn-pas-de-ni-de, decide2
  "negation-nuances r4 *pas ni X ni Y",
  "negation-nuances r4 *ne propose ni de repas ni de boisson",
  "negation-nuances decide2 *pas ni",
  "negation-nuances decide2 *ni de",
  // syntax-2 batch (tiered points): causatif r7 caus-laisser-percep-order; clause batch: hypothese-systeme r0 hyp-si-three; syntax-2 batch: registre-inversion r3 ri-t-euphonique
  "causatif r7 *Je lui ai vu la réparer",
  "hypothese-systeme r0 *Si j'aurais su",
  "registre-inversion r3 *a-t'il",
];
const LOCKED_IPA = [
  // determiner batch (tiered points): art-gender r0 articles-basic, r2 elision-liaison, r4 h-aspire; adj-agree r0 adj-regular, r12 adj-fol-mol-literary
  "art-gender r0 [lə]",
  "art-gender r0 [le]",
  "art-gender r2 [z]",
  "art-gender r2 [lezotɛl]",
  "art-gender r2 [y.na.mi]",
  "art-gender r4 [le aʁiko]",
  "art-gender r4 [ɑ̃ o]",
  "contraction r0 [z]",
  "contraction r0 [o]",
  "contraction r0 [oz]",
  "adj-agree r0 [pəti]",
  "adj-agree r0 [pətit]",
  "adj-agree r0 [ɡʁɑ̃]",
  "adj-agree r0 [ɡʁɑ̃d]",
  "adj-agree r0 [ɡʁiz]",
  "adj-agree r12 [y]",
  "present r3 [ilzɔ̃]",
  "present r3 [z]",
  "present r3 [ilsɔ̃]",
  "present r3 [s]",
  "present r3 [ə]",
  "present r3 [fəzɔ̃]",
  "present r8 [ʒ]",
  "present r8 [s]",
  "present r9 [ɛ]",
  "present pf7 [ʒ]",
  // pronoun batch (tiered point): poss-dem r5 poss-pron-basic
  "poss-dem r5 [o]",
  "poss-dem r5 [ɔ]",
  // determiner batch (tiered points): pluriel r1 pl-article-sound
  "pluriel r1 [lə]",
  "pluriel r1 [le]",
  "pluriel r1 [z]",
  // pluriel r7 pl-irreg-core
  "pluriel r7 [œf]",
  "pluriel r7 [dø.zø]",
  "pluriel r7 [œf]",
  "pluriel r7 [z]",
  "pluriel decide5 [z]",
  "passe-compose r5 [y]",
  // imparfait and futur are tiered points (rules by id): imparfait r0 imp-stem-endings, r5 ger-cer; futur r0 futur-regular, r4 double-rr
  "imparfait r0 [ɛ]",
  "imparfait r5 [ʒ]",
  "imparfait r5 [s]",
  "imparfait pf1 [ʒ]",
  "futur intro [r]",
  "futur r0 [r]",
  "futur r4 [r]",
  // pronoun-5a batch (tiered point): y-en r7 yen-imperatif-s, r13 y-aller-fut-cond, decide4, pf1
  "y-en r7 [z]",
  "y-en r7 [vazi]",
  "y-en r7 [mɑ̃ʒzɑ̃]",
  "y-en r13 [i]",
  "y-en decide4 [z]",
  "y-en pf1 [vazi]",
  // clause batch (tiered point): comparatif r8 comp-plus-pron, decide4
  "comparatif r8 [ply]",
  "comparatif r8 [plyz]",
  "comparatif r8 [plys]",
  "comparatif r8 [plys]",
  "comparatif r8 [ply]",
  "comparatif decide4 [ply]",
  "comparatif decide4 [plyz]",
  "comparatif decide4 [plys]",
  "comparatif decide4 [plys]",
  "comparatif decide4 [ply]",
  // imperatif is a tiered point (rules by id): r6 tu-keep-s-y-en
  "imperatif r6 [z]",
  "imperatif pf2 [mɑ̃ʒzɑ̃]",
  // conditionnel is a tiered point (rules by id): r9 cond-vs-futur, pf2 cond-vs-futur
  "conditionnel r9 [e]",
  "conditionnel r9 [ɛ]",
  "conditionnel pf2 [ɛ]",
  "conditionnel pf2 [e]",
  "gerondif r0 [fəzɑ̃]",
  // syntax-1 batch (tiered point): interrogation r1 int-inv-t-euphonique, r4 int-quel-lequel, r13 int-literary-je-accent, pf1
  "interrogation r2 [l]",
  "interrogation r2 [pʁɑ̃.tɛl]",
  "interrogation r2 [t]",
  "interrogation r5 [kɛ.la.mi]",
  "interrogation r5 [z]",
  "interrogation r5 [kɛl.za.mi]",
  "interrogation r21 [ɛ]",
  "interrogation pf1 [l]",
  // pronoun batch (tiered point): indefinis intro, r1 indef-tout-pron, r7 indef-tous-pronunciation, decide4
  "indefinis intro [tu]",
  "indefinis intro [tus]",
  "indefinis r1 [tus]",
  "indefinis r7 [tu]",
  "indefinis r7 [s]",
  "indefinis r7 [tus]",
  "indefinis r7 [tus]",
  "indefinis r7 [tuz]",
  "indefinis r17 [tuz]",
  "indefinis decide4 [tu]",
  "indefinis decide4 [tus]",
  // preposition batch (tiered point): adverbes r1 adv-ant-ent, r9 adv-tout-agree, decide3
  "adverbes r1 [amɑ̃]",
  "adverbes r9 [tus]",
  "adverbes decide3 [tus]",
  // tense-b2 batch (tiered points, rules by id): cond-passe r0 cp-formation; futur-anterieur r5 fa-vs-cond-passe; subj-passe r3 sp-aie-spelling; passe-simple r4 ps-cer-ger, r9 ps-eut-pron (shifted +1 in 3c after adding ps-register-incise)
  "cond-passe r0 [ɛ]",
  "cond-passe r0 [e]",
  "futur-anterieur r5 [e]",
  "futur-anterieur r5 [ɛ]",
  "subj-passe r3 [ɛ]",
  "subj-passe decide3 [ɛ]",
  "passe-simple intro [y]",
  "passe-simple r4 [s]",
  "passe-simple r4 [ʒ]",
  "passe-simple r9 [ø]",
  "passe-simple r9 [y]",
  "passe-simple r9 [y]",
  "passe-simple r9 [yʁ]",
  "passe-simple decide1 [y]",
  "passe-simple decide1 [yʁ]",
  // syntax-1 batch (tiered point): negation-nuances r6 nn-plus-pronunciation, decide5
  "negation-nuances r6 [ply]",
  "negation-nuances r6 [plyz]",
  "negation-nuances r6 [plys]",
  "negation-nuances r6 [plys]",
  "negation-nuances r6 [ply]",
  "negation-nuances r6 [plyz]",
  "negation-nuances r6 [ply]",
  "negation-nuances decide5 [ply]",
  "negation-nuances decide5 [plyz]",
  "negation-nuances decide5 [plys]",
  "negation-nuances decide5 [plys]",
  "negation-nuances decide5 [ply]",
  "negation-nuances decide5 [plyz]",
  "negation-nuances decide5 [ply]",
  // syntax-2 batch (tiered point): registre-inversion r3 ri-t-euphonique
  "registre-inversion r3 [t]",
];

test("the whole atlas: every [IPA] and *wrong form found in the Chinese slots, exactly", () => {
  assert.equal(data.points.length, 66);
  const wrong: string[] = [];
  const ipa: string[] = [];
  for (const p of data.points)
    for (const [k, text] of slots(p)) {
      if (!hasChinese(text)) continue;
      for (const t of inlineTokens(text)) {
        if (t.kind === "wrong") wrong.push(`${p.id} ${k} ${t.raw}`);
        if (t.kind === "ipa") ipa.push(`${p.id} ${k} ${t.raw}`);
        // a token never cuts a mark: each one is well formed on its own
        assert.equal(validateGrammarMarks(t.raw), null, `${p.id} ${k}: ${t.raw}`);
      }
    }
  assert.deepEqual(wrong, LOCKED_WRONG);
  assert.deepEqual(ipa, LOCKED_IPA);
});

test("art-gender h-aspire: the lone « * » of « 常标 * 或 ʼ » is never a wrong form", () => {
  const hAspire = data.points.find((p) => p.id === "art-gender")!.rules.find((r) => r.id === "h-aspire")!.text;
  assert.ok(hAspire.includes("常标 * 或 ʼ"));
  assert.deepEqual(pick(hAspire, "wrong"), []);
});

const frs = (s: string) => inlineTokens(s).filter((t) => t.kind === "fr" && !t.code).map((t) => t.raw);
const codes = (s: string) => inlineTokens(s).filter((t) => t.kind === "fr" && t.code).map((t) => t.raw);

test("French words and phrases: marks, elisions, endings and stems, joined phrases", () => {
  assert.deepEqual(frs("介词 {p:à}（去、在、给）后面跟定冠词时：à + le → {p:au}，aux enfants"), ["{p:à}", "à", "le", "{p:au}", "aux enfants"]);
  assert.deepEqual(frs("J'aime les chats = 我喜欢猫，parl{v:ais}、{c:se} {v:faire} + 不定式"), ["J'aime les chats", "parl{v:ais}", "{c:se} {v:faire}"]);
  // a word ending « -er », an infix « -t- », a stem « ser- »
  assert.deepEqual(frs("-er 动词、补音 -t-、词干 ser-、aur-"), ["-er", "-t-", "ser-", "aur-"]);
  // elided articles keep their apostrophe, a closing quote never
  assert.deepEqual(frs("l' 和 d’、jusqu'à、aujourd'hui、‘être en vacances’表示"), ["l'", "d’", "jusqu'à", "aujourd'hui", "être en vacances"]);
  // a question and a French sentence with its comma and full stop stay one phrase
  assert.deepEqual(frs("问句 Qu'est-ce que c'est ? 永远用单数；Les vacances, c'est génial !话题"), ["Qu'est-ce que c'est ?", "Les vacances, c'est génial !"]);
  assert.deepEqual(frs("叙述：Il y a un homme devant la porte. C'est le facteur。"), ["Il y a un homme devant la porte. C'est le facteur"]);
  assert.deepEqual(frs("il / elle / on 前"), ["il / elle / on"]);
  // a question or exclamation cut short « … ? » « … ! » stays one token with its mark (the atlas' own sentences)
  assert.deepEqual(frs("pouvoir 的条件式（Pourriez-vous… ?）是常用"), ["pouvoir", "Pourriez-vous… ?"]);
  assert.deepEqual(frs("只用 Puis-je… ?（不说"), ["Puis-je… ?"]);
  assert.deepEqual(frs("提议（Et {k:si} on {v:allait}… ?）、过去"), ["Et {k:si} on {v:allait}… ?"]);
  assert.deepEqual(pick("倒装。*Peux-je → {v:Puis-je}… ?（pouvoir", "wrong"), ["*Peux-je"]);
  assert.deepEqual(frs("倒装。*Peux-je → {v:Puis-je}… ?（pouvoir"), ["{v:Puis-je}… ?", "pouvoir"]);
  assert.deepEqual(frs("说 Il arrive… !好"), ["Il arrive… !"]);
  // a full-width « ？ » « ！ » is Chinese punctuation: never taken into the French
  assert.deepEqual(frs("说 Il arrive…？好"), ["Il arrive…"]);
  assert.deepEqual(frs("说 Il arrive！好"), ["Il arrive"]);
});

test("codes: PC, IMP and PQP (tense names) are never French words", () => {
  assert.deepEqual(codes("PC 和 IMP、PQP"), ["PC", "IMP", "PQP"]);
  assert.deepEqual(frs("PC 和 IMP、PQP"), []);
});

test("never French: codes, digits, Chinese brackets, a lone star, a mark with a Chinese body", () => {
  assert.deepEqual(codes("A1 和 B2、COD vs COI、DELF、A + B、Ⅲ、IV"), ["A1", "B2", "COD vs COI", "DELF", "A", "B", "IV"]);
  assert.deepEqual(frs("A1 和 B2、COD vs COI、A + B"), []);
  assert.deepEqual(frs("见 [规则 2]、1990 年、常标 * 或 ʼ、{k:①}"), []);
  // a capital with an accent is a French word, never a placeholder
  assert.deepEqual(frs("À 开头"), ["À"]);
});

test("gaps: a hair of margin only where a French run touches a Chinese character", () => {
  const t = inlineTokens("说parle，或 parle 与*Peux-je不同");
  const runs = t.filter((x) => x.kind === "fr" || x.kind === "wrong") as { raw: string; gapLeft?: boolean; gapRight?: boolean }[];
  assert.deepEqual(
    runs.map((x) => [x.raw, !!x.gapLeft, !!x.gapRight]),
    [
      ["parle", true, false],
      ["parle", false, false],
      ["*Peux-je", true, true],
    ],
  );
});

test("keepParts: short hyphenated words of a French run, joined back unchanged", () => {
  const parts = keepParts("Votre frère {v:parle-t-il} espagnol, {k:est-ce que} quatre-vingt{a:s} ?");
  assert.equal(parts.map((p) => p.raw).join(""), "Votre frère {v:parle-t-il} espagnol, {k:est-ce que} quatre-vingt{a:s} ?");
  assert.deepEqual(
    parts.filter((p) => p.keep).map((p) => p.raw),
    ["{v:parle-t-il}", "quatre-vingt{a:s}"],
  );
  assert.equal(isMarkedOnly("{p:à}"), true);
  assert.equal(isMarkedOnly("{k:est-ce que}"), true);
  assert.equal(isMarkedOnly("parl{v:ais}"), false);
});

/** Every string of a JSON value. */
function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) for (const x of v) strings(x, out);
  else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
  return out;
}

test("the whole grammar.json: every Chinese string is cut losslessly, never through a mark", () => {
  const all = strings(data).filter(hasChinese);
  assert.ok(all.length > 20000, `${all.length} Chinese strings`);
  for (const s of all) {
    const tokens = inlineTokens(s);
    assert.equal(tokens.map((t) => t.raw).join(""), s);
    for (const t of tokens) {
      assert.ok(t.raw.length > 0);
      if (validateGrammarMarks(s) === null) assert.equal(validateGrammarMarks(t.raw), null, `${t.raw} in ${s.slice(0, 60)}`);
      // a French run never holds a Chinese character
      if (t.kind === "fr") assert.ok(!hasChinese(t.raw), t.raw);
    }
  }
});

test("the structured leaves of the atlas: every [IPA] and *wrong form of their rule text is found there too", () => {
  for (const p of data.points)
    p.rules.forEach((r, i) => {
      if (!r.sections) return;
      const leaves: string[] = strings({ lead: r.lead, sections: r.sections });
      const fromLeaves = leaves.flatMap((s) => inlineTokens(s).filter((t) => t.kind === "wrong" || t.kind === "ipa").map((t) => t.raw.replace(/^\[|\]$/g, "")));
      const fromText = inlineTokens(r.text).filter((t) => t.kind === "wrong" || t.kind === "ipa").map((t) => t.raw.replace(/^\[|\]$/g, ""));
      // a correction block keeps its wrong form without the star (the page adds ✗)
      const leafSet = new Set([...fromLeaves, ...leaves.map((x) => `*${x}`), ...leaves]);
      for (const x of fromText) assert.ok(leafSet.has(x), `${p.id} r${i}: ${x}`);
    });
});
