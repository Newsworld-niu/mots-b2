import assert from "node:assert/strict";
import test from "node:test";
import { readJson } from "./check-base.ts";
import { atlasQuestion, questions } from "./questions.ts";
import { adverbial, word } from "./lexicon.ts";
import { agrees, asksWhen, companions, describesPerson, neutral, objectAfter, presentsSpeaker, readAfter, relativeSubject, singleClause, subjectOf } from "./clauses.ts";
import { indicativeDistractors, objectClitics, reflexive } from "./compounds.ts";
import { analyze, governed, joins, participleVerbs, presentParticiple, withPrefix } from "./morphology.ts";
import { inspect, type Instruction } from "./variants.ts";

function make(before: string, answer: string, after = ".", options?: string[], hint = "") {
  const base = {
    s: before + answer + after,
    b: [before.length, before.length + answer.length] as [number, number],
    h: hint,
    z: "",
    y: "",
    id: "probe:1",
  };
  return atlasQuestion(
    "probe",
    options
      ? { ...base, k: "c", o: [answer, ...options], e: Object.fromEntries(options.map((o) => [o, "从句语境"])) }
      : { ...base, k: "t", a: [answer] },
  );
}

/** Sentences named in the reviews of the variant rules, with the forms the rules
 * once gave them. They are kept apart from the questions: nothing here comes
 * from an answer set. legal lists the forms a rule may still give, all others
 * are errors. */
interface Negatives {
  round: number;
  item: string;
  source: string;
  reason: string;
  cases: { sentence: string; illegal: string[]; legal?: string[]; options?: string[]; hint?: string }[];
}
for (const { round, item, reason, cases } of readJson<Negatives[]>("scripts/grammar/fixtures/variant-negatives.json"))
  for (const { sentence, illegal, legal = [], options, hint } of cases)
    test(["negative", round, item, reason, sentence, options?.join("|") ?? "", hint ?? ""].join(" · "), () => {
      assert.ok(illegal.length && !illegal.some((form) => legal.includes(form)));
      assert.deepEqual(inspect(cloze(sentence, options, hint)).hits.map((h) => h.form), legal);
    });

test("superlatives require an article and a relative clause", () => {
  for (const q of [
    make("Je parle plus fort parce que la salle ", "est", " très bruyante.", ["soit", "ait été"]),
    make("Parle moins fort parce que le bébé ", "dort", " encore."),
    make("Il est le plus heureux parce qu'il ", "est", " libre."),
    make("Il le soupçonne seulement parce qu'il ", "est", " absent."),
  ]) assert.deepEqual(inspect(q).hits, [], q.stem);
});

for (const q of [
  make("Elle mange le moins possible depuis qu'elle ", "est", " malade."),
  make("Elle mange le moins possible depuis qu'elle ", "est", " malade.", ["soit"]),
  make("Il parle le plus fort bien qu'il ", "soit", " enrhumé."),
  make("Il roule le moins vite possible vu que la route ", "est", " glissante."),
  make("Je dors le plus tard possible maintenant que je ", "suis", " en vacances."),
  make("Il travaille le plus dur jusqu'à ce qu'il ", "réussisse"),
  make("Prends le plus grand sac à condition qu'il ", "soit", " léger."),
  make("Il a couru le plus vite si bien qu'il ", "est", " arrivé premier."),
  make("C'est le plus grand parce que je crois que tu ", "viens"),
  make("Le seul élève pense que tu ", "viens"),
  make("Le premier sait qui ", "est", " responsable."),
  make("C'est le livre le plus intéressant depuis que je ", "suis", " ici."),
]) test("no superlative relative in " + q.stem + " (" + q.kind + ")", () => assert.deepEqual(inspect(q).hits, []));

test("relative pronouns immediately follow the nominal superlative", () => {
  for (const [before, answer, after, expected] of [
    ["C'est le livre le plus intéressant que j'", "aie", " lu.", "ai"],
    ["C'est la seule personne qui me ", "comprenne", ".", "comprend"],
    ["Voici les plus grands livres dont nous ", "ayons", " parlé.", "avons"],
    ["C'est la première ville où il ", "soit", " allé.", "est"],
    ["C'est le dernier train qu'il ", "puisse", " prendre.", "peut"],
  ]) assert.ok(inspect(make(before, answer, after)).hits.some((h) => h.rule === "superlative" && h.form === expected), before);
});

/** A sentence with its blank in brackets. Options make it a choice question. */
function cloze(sentence: string, options?: string[], hint = "") {
  const [before, answer, after] = sentence.split(/[[\]]/);
  return make(before, answer, after, options, hint);
}
const found = (sentence: string, options?: string[]) =>
  inspect(cloze(sentence, options)).hits.map((h) => [h.rule, h.direction, h.form].join(" "));

// que after these nouns and locutions opens a complete clause, not a relative.
for (const sentence of [
  "Il est parti pour la seule raison qu'il [était] fatigué.",
  "J'accepte, à la seule condition que tu [viennes] avec moi.",
  "Il travaille le moins possible non qu'il [soit] paresseux.",
  "Il parle le plus fort histoire qu'il [soit] content.",
  "Il travaille le moins possible excepté qu'il [est] cher.",
  // The same constructions with verbs that take an object.
  "Il a agi pour la seule raison qu'il [voulait] partir.",
  "C'est la seule preuve qu'il [a] menti.",
  "Il a donné le seul ordre que chacun [fasse] son travail.",
  "Il travaille le moins possible excepté qu'il [fait] ses devoirs.",
  "Elle met la plus belle robe histoire qu'on la [remarque].",
  "Il a pris la seule décision histoire qu'on le [laisse] tranquille.",
  "Il a choisi le plus grand modèle pour qu'on le [voie].",
  // que after a verb, or restrictive ne… que, is not a relative either.
  "Le seul témoin affirme que tu [mens].",
  "Le seul problème est que tu [viens] trop tard.",
  "Je crois que le seul problème est que tu [fais] trop de bruit.",
  "Le dernier juge que tu [as] tort.",
  "Il ne lit le premier chapitre que quand il [a] le temps.",
  "Il ne voit le seul médecin que lorsqu'il [est] malade.",
  "C'est le plus souvent lui qui [vient].",
  // où and dont after a locution in the complement belong to that locution.
  "Paul est arrivé le dernier au moment où tout le monde [partait].",
  "Il est parti le premier à l'heure où le soleil [est] levé.",
  "Elle a répondu la première de la façon dont elle [répond] toujours.",
  // que, qui and où after a verb depend on that verb, not on the superlative.
  "Elle est la seule à montrer qu'elle [est] fatiguée.",
  "Elle est la première à voir que tu [mens].",
  "Il est le seul à croire que nous [avons] raison.",
  "Elle est la seule à savoir qui [vient].",
  "Il est le dernier à savoir où nous [allons].",
  "C'est le seul élève sachant que tu [mens].",
  // The verb of an indirect question is not part of a noun phrase.
  "Dis-moi pourquoi le seul témoin affirme que tu [mens].",
  "Explique-moi comment le seul témoin sait que tu [mens].",
  "Je ne sais pas combien le seul expert croit que tu [mens].",
  "Sur la place le seul témoin affirme que tu [mens].",
  // An adjective or a participle that takes a clause of its own.
  "C'est la seule personne convaincue que tu [mens].",
  "C'est le seul homme sûr que tu [mens].",
  "C'est le seul témoin informé que tu [mens].",
  // The clause after such a noun has its object: it is complete.
  "C'est la seule preuve qu'il [a] raison.",
  "C'est la seule preuve qu'il [a] de la fièvre.",
  "C'est la seule preuve qu'il [connaît] la vérité.",
  "C'est la seule preuve qu'il nous [connaît].",
  "C'est la seule preuve qu'il en [a].",
  "Il vit avec la seule certitude qu'il [a] raison.",
  "J'accepte à la seule condition qu'il [ait] son diplôme.",
  "C'est la seule preuve qu'il [fait] attention.",
  "C'est le seul signe qu'il [fait] froid.",
  // A participle that does not agree with the feminine antecedent is not in a relative.
  "C'est la seule preuve qu'il [a] donné sans compter.",
  // Prepositional phrases and adverbs may stand before the object: the scan goes to the end of the clause.
  "C'est le meilleur signe qu'elle [a] depuis longtemps des doutes.",
  "C'est la meilleure preuve qu'il [a] toujours sur lui son passeport.",
  "C'est le seul signe qu'il [connaît] depuis toujours la vérité.",
  "C'est la meilleure preuve qu'il [fait] pour nous tous ces efforts.",
  "C'est le meilleur indice qu'il [a] chez lui une arme.",
  "C'est la plus grande preuve qu'il [connaît] par cœur la leçon.",
  "C'est la seule preuve qu'il [a] sans doute raison.",
  "Il a agi pour la seule raison qu'il [avait] sans doute peur.",
  "C'est la seule preuve qu'il [fait] avec soin son travail.",
  "C'est la seule personne sûre qu'il [a] sans doute raison.",
  // The same object at the end of the clause.
  "C'est la meilleure preuve qu'il [a] toujours son passeport sur lui.",
  // Whatever follows a prepositional phrase may be its complement or the object itself.
  "C'est la meilleure preuve qu'il [a], depuis toujours, des doutes.",
  "C'est la seule preuve qu'il [a] pour l'instant raison.",
  "C'est la meilleure preuve qu'elle [a] pour lui de l'affection.",
  "C'est la meilleure preuve qu'il [a] à cœur ce projet.",
  "C'est la seule preuve qu'il [a] à faire.",
  "C'est la seule preuve qu'il [a] du talent.",
  // A verb used without its object before a prepositional complement: donner sur, faire avec.
  "C'est la seule preuve que la maison [donnait] sur la mer.",
  "C'est la seule preuve qu'il [fait] avec.",
  // que after an infinitive or another verb between it and the superlative
  // belongs to that verb, whatever the clause shows: la seule à savoir que…
  "Elle est la seule à savoir qu'il [a] sans doute tort.",
  "Elle est la seule à savoir qu'il [connaît] par cœur le poème.",
  "Elle est la seule à montrer qu'il [fait] sans cesse des efforts.",
  "Il est le seul à savoir qu'elle [a] pour mission de nous aider.",
  "C'est le meilleur moyen de montrer qu'il [a] à faire.",
  "C'est le meilleur moyen de savoir qu'il [a] toujours sur lui son passeport.",
  // Even a clause without its object: these relatives are not told apart from a complement of the infinitive.
  "C'est la seule façon de faire que je [connaisse].",
  "C'est la seule raison de vivre que j'[aie].",
  "C'est la seule machine à laver que j'[aie] achetée.",
]) test("no relative on a superlative in " + sentence, () => assert.deepEqual(found(sentence), []));

for (const [sentence, indicative] of [
  ["C'est la plus longue histoire que j'[aie] entendue.", "ai"],
  ["C'est la robe la plus chère que j'[aie] vue.", "ai"],
  ["Ce sont les plus beaux livres que j'[aie] lus.", "ai"],
  ["C'est la plus vieille maison que je [connaisse].", "connais"],
  ["C'est la seule étudiante étrangère qui [sache] cela.", "sait"],
  ["Ce sont les seuls journaux que je [lise].", "lis"],
  ["C'est la seule amie fidèle que j'[aie].", "ai"],
  ["C'est le seul compromis que nous [puissions] accepter.", "pouvons"],
  ["C'est le seul qui [puisse] m'aider.", "peut"],
  ["C'est le meilleur que j'[aie] goûté.", "ai"],
  ["C'est le plus beau film français que j'[aie] vu.", "ai"],
  ["C'est la plus grande ville de France que je [connaisse].", "connais"],
  // Nouns outside the lexicon, complements and pronominal superlatives.
  ["C'est le seul de mes amis qui [sache] conduire.", "sait"],
  ["C'est le meilleur des élèves que j'[aie] eus.", "ai"],
  ["C'est la ville la plus belle du monde que j'[aie] visitée.", "ai"],
  ["C'est l'homme le plus gentil que je [connaisse].", "connais"],
  ["C'est le film le plus drôle que j'[aie] jamais vu.", "ai"],
  ["Marie est la seule que j'[aie] invitée.", "ai"],
  ["C'est le seul livre que je lui [aie] donné.", "ai"],
  ["C'est la seule qui ne me [comprenne] pas.", "comprend"],
  ["C'est le seul endroit où je [puisse] travailler.", "peux"],
  ["C'est le seul moment où je [sois] tranquille.", "suis"],
  ["C'est la seule façon dont il [puisse] réussir.", "peut"],
  ["C'est le seul restaurant de la ville où je [puisse] dîner.", "peux"],
  // Agreement with the antecedent shows the relative even after such a noun.
  ["C'est la seule raison qu'il [ait] donnée.", "a"],
  // So does a verb left without the object it requires.
  ["C'est la meilleure idée que tu [aies].", "as"],
  ["C'est la seule preuve que nous [ayons].", "avons"],
  ["C'est la seule preuve que nous [ayons] contre eux.", "avons"],
  ["C'est le seul espoir que nous [ayons] encore.", "avons"],
  ["C'est la seule chance que nous [ayons] de réussir.", "avons"],
  ["C'est la seule raison que je [connaisse].", "connais"],
  ["C'est la plus belle histoire que je [connaisse].", "connais"],
  ["C'est le meilleur argument qu'il [ait] trouvé.", "a"],
  ["C'est la seule explication qu'il [puisse] donner.", "peut"],
  ["C'est la seule demande que je [fasse].", "fais"],
  // The nouns of conjunctive locutions are ordinary antecedents of a superlative.
  ["C'est la seule façon que je [connaisse].", "connais"],
  ["C'est le seul cas que je [connaisse].", "connais"],
  ["C'est le meilleur moment que nous [ayons] passé.", "avons"],
  ["C'est la seule question qu'il [puisse] poser.", "peut"],
  ["C'est le meilleur temps que nous [ayons] eu.", "avons"],
  ["C'est le plus sûr moyen que je [connaisse].", "connais"],
  // Prepositional phrases and adverbs up to the end of the clause leave the object missing.
  ["C'est la seule preuve que nous [ayons] pour l'instant.", "avons"],
  ["C'est la seule preuve que nous [ayons] ici.", "avons"],
  ["C'est la seule preuve qu'il [ait] en tête.", "a"],
  ["C'est le meilleur argument qu'il [ait] contre nous.", "a"],
  ["C'est la seule preuve qu'il [ait], mais elle suffit.", "a"],
  // An interrogative word opens the clause in which the phrase is an attribute.
  ["Dis-moi pourquoi c'est le seul livre que tu [aies] lu.", "as"],
  ["Je me demande si c'est la seule solution que nous [ayons].", "avons"],
]) test("a relative on the superlative in " + sentence, () =>
  assert.deepEqual(found(sentence, [indicative]), ["superlative distractor " + indicative]));

test("de sorte que after a superlative is judged by its own rule only", () => {
  assert.deepEqual(found("Il est arrivé le premier de sorte qu'il [avait] le choix."), ["purpose missing ait"]);
});

test("nouns and adjectives are recognised in their regular feminine and plural forms", () => {
  for (const form of ["chère", "beaux", "vieille", "étrangère", "longue", "grandes", "bel"])
    assert.ok(word(form).adjective, form);
  for (const form of ["journaux", "amie", "livres", "étudiantes"]) assert.ok(word(form).noun, form);
  assert.deepEqual([...word("histoire").genders], ["f"]);
  // An unknown word is neither excluded nor claimed; a closed-class word is excluded.
  assert.deepEqual(
    ["compromis", "excepté", "non", "depuis", "soigneusement"].map((form) => word(form).closed),
    [false, true, true, true, true],
  );
  for (const form of ["enfin", "tous", "pas", "complètement", "déjà"]) assert.ok(adverbial(form), form);
  for (const form of ["moment", "temps", "livre"]) assert.ok(!adverbial(form), form);
});

// Elision at the left edge of the blank is fixed text: a form that needs the
// other spelling there is neither generated nor accepted as a rival.
for (const [sentence, options] of [
  ["Je partirai dès que j'[aurai reçu] votre réponse."],
  ["Avant que j'[aie] fini."],
  ["Avant que c'[ait] été décidé."],
  ["Je ne pense pas qu'il le [soit].", ["est"]],
  ["Il semble que c'[est] vrai.", ["soit"]],
  ["Dès que tu le [verras], appelle-moi."],
  ["Il semble que ce [soit] vrai.", ["est"]],
  ["Quand j'[arriverai], nous dînerons."],
  ["Dès que je [finirai], je sortirai."],
  ["Quand ils s'[installeront], nous commencerons."],
] as [string, string[]?][]) test("no form against the fixed elision in " + sentence, () =>
  assert.deepEqual(found(sentence, options), []));

test("a form joins the fixed text on its left", () => {
  for (const [before, form, expected] of [
    ["dès que j'", "recevrai", false],
    ["dès que j'", "aurai reçu", true],
    ["avant que c'", "n'ait", false],
    ["qu'il le ", "est", false],
    ["qu'il le ", "soit", true],
    ["que tu la ", "auras vue", false],
    ["que je ", "aurai fini", false],
    ["que je ", "hurlerai", true],
    ["que j'", "hurlerai", false],
    ["que j'", "habiterai", true],
    ["lorsqu'", "nous viendrons", false],
    ["lorsque ", "il viendra", false],
    ["si ", "il vient", false],
    ["si ", "elle vient", true],
    ["avant qu'il ", "ne parte", true],
    ["avant que ", "ce ne soit", true],
  ] as const) assert.equal(joins(before, form), expected, before + form);
});

test("the participle of an auxiliary-only blank is found without an adverb list", () => {
  // Adverbs and floating quantifiers the old list did not name.
  for (const sentence of [
    "Dès qu'il [aura] enfin fini.",
    "Quand nous [aurons] tous fini.",
    "Tant que tu n'[auras] pas complètement fini.",
    "Lorsqu'il [sera] enfin arrivé.",
    "Quand tu [auras] entièrement lu le livre.",
    "Dès que tu [auras] soigneusement relu.",
    // Locutions and participles of verbs outside the index: unknown, so no guess.
    "Dès qu'il [aura] à peine fini.",
    "Quand tu [auras] un peu dormi.",
    "Quand il [aura] sans doute terminé.",
    "Dès que tu [auras] zzzment zzzé.",
  ]) assert.deepEqual(found(sentence), [], sentence);
  assert.deepEqual(governed(" enfin fini."), { participle: "fini", certain: true });
  assert.deepEqual(governed(" pas complètement fini, tu restes."), { participle: "fini", certain: true });
  assert.deepEqual(governed(" à peine fini."), { participle: "fini", certain: false });
  assert.deepEqual(governed(" soigneusement relu."), { participle: "relu", certain: false });
  assert.deepEqual(governed(" assez de temps, viens."), { participle: undefined, certain: true });
  // A full predicate still has its compound form.
  for (const [sentence, compound] of [
    ["Dès que tu [auras] assez de temps.", "auras eu"],
    ["Quand tu [auras] vingt ans.", "auras eu"],
    ["Dès qu'il [sera] prêt.", "aura été"],
    ["Quand il [sera] là.", "aura été"],
  ]) assert.deepEqual(found(sentence), ["future missing " + compound], sentence);
});

test("a pronoun is reflexive only in the person of the subject, and avoir agrees with a preceding object", () => {
  for (const [sentence, expected] of [
    // Object pronouns of another person: avoir, with elision.
    ["Dès que tu [me verras].", ["m'auras vu"]],
    ["Dès que je [te verrai].", ["t'aurai vu"]],
    ["Dès qu'elle [t'appellera].", ["t'aura appelé"]],
    ["Dès que tu [lui parleras].", ["lui auras parlé"]],
    // la is a feminine direct object; le is masculine.
    ["Dès que tu [la verras].", ["l'auras vue"]],
    ["Dès que tu [le verras].", ["l'auras vu"]],
    // The gender of les and l', and the function of nous, are not in the blank.
    ["Dès que tu [les verras].", []],
    ["Dès que tu [l'appelleras].", []],
    ["Dès que tu [nous verras].", []],
    // The fixed pronoun would have to elide outside the blank.
    ["Dès qu'il me [verra].", []],
    ["Dès que tu la [verras].", []],
    // Reflexive in the person of the subject: être.
    ["Dès que tu [te lèveras].", ["te seras levé"]],
    ["Dès que je [me lèverai].", ["me serai levé"]],
    ["Dès que nous nous [lèverons].", ["serons levés"]],
    ["Dès qu'ils se [lèveront].", ["seront levés"]],
    ["Dès que vous nous [verrez].", []],
    ["Dès que tu [t'en iras].", ["t'en seras allé"]],
    // A passive future is a simple tense.
    ["Quand la lettre [sera envoyée].", []],
  ] as [string, string[]][])
    assert.deepEqual(
      found(sentence),
      expected.map((form) => "future missing " + form),
      sentence,
    );
  assert.ok(reflexive(objectClitics("dès que nous nous ", ""), 3));
  assert.ok(!reflexive(objectClitics("dès que vous nous ", ""), 4));
  assert.ok(!reflexive(objectClitics("", "tu me "), 1));
  assert.ok(reflexive(objectClitics("quand elle se ", ""), 2));
  assert.ok(reflexive(objectClitics("quand ils se ", ""), 5));
});

test("nous and vous typed after their subject are reflexive, not a second subject", () => {
  assert.ok(reflexive(objectClitics("dès que nous ", "nous "), 3));
  assert.ok(reflexive(objectClitics("dès que vous ", "vous "), 4));
  assert.ok(reflexive(objectClitics("quand ", "nous nous "), 3));
  assert.ok(!reflexive(objectClitics("quand ", "nous "), 3));
  assert.ok(!reflexive(objectClitics("dès que tu ", "nous "), 1));
  for (const [sentence, expected] of [
    ["Dès que nous [nous verrons].", ["future missing nous serons vus"]],
    ["Quand nous [nous reverrons], je te le dirai.", ["future missing nous serons revus"]],
    ["Dès que vous [vous lèverez].", ["future missing vous serez levés"]],
    ["Dès que nous [nous retrouverons] ici.", ["future missing nous serons retrouvés"]],
    ["Quand nous nous [reverrons].", ["future missing serons revus"]],
    ["Dès que nous [nous en irons].", ["future missing nous en serons allés"]],
    ["Dès que nous [nous serons vus].", ["future missing nous verrons", "agreement missing nous serons vues"]],
    // The pronoun of another person is an object, and nous as an object has no known function.
    ["Dès que nous [vous verrons].", []],
    ["Dès que je [vous verrai].", []],
  ] as [string, string[]][]) assert.deepEqual(found(sentence), expected, sentence);
  // A reflexive compound is a futur antérieur, wherever the blank ends.
  for (const sentence of [
    "Dès que nous [nous serons vus].",
    "Dès que vous [vous serez vus].",
    "Dès que nous [nous serons retrouvés].",
    "Dès que nous [nous serons] vus.",
    "Quand vous [vous serez] installés.",
    "Dès que vous vous [serez installés].",
  ]) {
    const hits = inspect(cloze(sentence, undefined, "用先将来时")).hits;
    assert.deepEqual(hits.filter((h) => h.rule === "instruction" || h.rule === "future"), [], sentence);
  }
});

test("a reflexive participle is given only where it agrees with the subject", () => {
  for (const [sentence, expected] of [
    // The pronoun is an indirect object: ils se seront parlé, elles se seront succédé.
    ["Dès que nous [nous parlerons].", []],
    ["Dès qu'elles se [parleront].", []],
    ["Quand ils se [téléphoneront].", []],
    ["Quand elles se [succéderont].", []],
    // Words after the blank may be the direct object: elle se sera lavé les mains.
    ["Dès qu'elle se [lavera] les mains.", []],
    ["Dès qu'elles se [diront] que tout va bien.", []],
    ["Dès qu'elle se [fera] mal.", []],
    ["Quand elle se [lèvera] demain, appelle-moi.", ["future missing sera levée"]],
    ["Dès qu'ils se [retrouveront] devant la gare.", ["future missing seront retrouvés"]],
    ["Dès qu'elle se [rendra] à Paris.", ["future missing sera rendue"]],
  ] as [string, string[]][]) assert.deepEqual(found(sentence), expected, sentence);
});

test("the participle after être takes the gender the subject shows, or is not given", () => {
  for (const [sentence, expected] of [
    ["Quand ma sœur [partira].", ["sera partie"]],
    ["Dès que la lettre [arrivera].", ["sera arrivée"]],
    ["Quand les filles [arriveront].", ["seront arrivées"]],
    ["Quand la directrice [reviendra].", ["sera revenue"]],
    ["Quand l'heure [viendra].", ["sera venue"]],
    ["Quand toute la famille [arrivera].", ["sera arrivée"]],
    ["Quand la fille de mes voisins [arrivera].", ["sera arrivée"]],
    ["Quand les portes [s'ouvriront].", ["se seront ouvertes"]],
    ["Quand elles y [arriveront].", ["seront arrivées"]],
    ["Quand elles s'en [iront].", ["seront allées"]],
    ["Dès qu'elle [se lèvera].", ["se sera levée"]],
    ["Quand le train [arrivera].", ["sera arrivé"]],
    ["Quand mon frère [partira].", ["sera parti"]],
    ["Quand le fils de ma voisine [arrivera].", ["sera arrivé"]],
    ["Quand les invités [arriveront].", ["seront arrivés"]],
    ["Quand tout le monde [arrivera].", ["sera arrivé"]],
    ["Quand on [arrivera].", ["sera arrivé"]],
    // A name, coordinated nouns, a noun of either gender or outside the lexicon, a collective.
    ["Quand Marie [viendra].", []],
    ["Quand Paul et Marie [arriveront].", []],
    ["Quand mon père et ma mère [arriveront].", []],
    ["Quand les enfants [arriveront].", []],
    ["Quand mon amie [partira].", []],
    ["Quand les invitées [arriveront].", []],
    ["Quand la plupart des invités [arriveront].", []],
    ["Quand la fille qui habite ici [partira].", []],
    // Agreement concerns être only.
    ["Quand ma sœur [finira].", ["aura fini"]],
    ["Quand Marie [finira].", ["aura fini"]],
  ] as [string, string[]][])
    assert.deepEqual(
      found(sentence),
      expected.map((form) => "future missing " + form),
      sentence,
    );
  for (const [sentence, options, expected] of [
    ["Dès qu'elle s'en [ira].", ["sera allé", "sera allée"], "sera allée"],
    ["Dès qu'elle y [ira].", ["sera allé", "sera allée"], "sera allée"],
    ["Dès qu'elle en [reviendra].", ["sera revenu", "sera revenue"], "sera revenue"],
    ["Quand ma sœur [partira].", ["sera parti", "sera partie"], "sera partie"],
  ] as [string, string[], string][])
    assert.deepEqual(found(sentence, options), ["future distractor " + expected], sentence);
});

test("no compound tense around a blank that pas or plus follows", () => {
  for (const sentence of [
    "Dès qu'elles ne [partiront] pas.",
    "Dès que nous ne [partirons] plus.",
    "Tant qu'il ne [viendra] pas.",
    "Tant qu'elle ne [reviendra] pas, nous attendrons.",
    "Dès qu'elle ne s'en [ira] plus.",
    "Dès qu'elles [ne partiront] pas.",
    "Tant que tu ne [finiras] pas.",
    "Tant que vous ne nous [répondrez] pas.",
    "Tant qu'il ne vous [verra] pas.",
  ]) assert.deepEqual(found(sentence), [], sentence);
  // The whole negation inside the blank moves with the auxiliary, and plus without ne is no negation.
  assert.deepEqual(found("Tant que tu [ne viendras pas]."), ["future missing ne seras pas venu"]);
  assert.deepEqual(found("Tant qu'elle [ne sera pas revenue]."), ["future missing ne reviendra pas"]);
  assert.deepEqual(found("Dès qu'il [viendra] plus tôt."), ["future missing sera venu"]);
});

test("the subject is found after adjuncts of time and in coordinated subjects", () => {
  const where = (before: string, blank = "") => {
    const { site, person, gender, plural, lead, fixed, typed } = subjectOf(before, blank);
    return { site, person, gender, plural, lead, fixed, typed };
  };
  assert.deepEqual(where("je crains qu'un jour ", "vous partiez"), {
    site: "blank", person: 4, gender: "m", plural: true, lead: "vous ", fixed: [], typed: [],
  });
  assert.equal(where("quand la semaine prochaine mon frère ").gender, "m");
  assert.equal(where("dès que ce soir ma sœur ").gender, "f");
  assert.deepEqual(where("quand cette année paul "), {
    site: "fixed", person: -1, gender: undefined, plural: undefined, lead: "", fixed: [], typed: [],
  });
  assert.deepEqual(where("avant que marie et moi nous "), {
    site: "fixed", person: 3, gender: undefined, plural: true, lead: "", fixed: ["nous"], typed: [],
  });
  assert.equal(where("avant que paul et toi ", "vous leviez").person, 4);
  assert.deepEqual(where("dès que paul et toi ", "vous lèverez").typed, ["vous"]);
  assert.equal(where("quand paul et lui ").person, 5);
  // A noun of time with no other subject is the subject.
  assert.equal(where("quand l'heure ").gender, "f");
  // A verb in the clause before the blank: the subject is not known.
  assert.equal(where("quand la fille qui habite ici ").site, "unknown");
  // No subject before a blank that holds none either.
  assert.equal(where("quand ").site, "unknown");
});

test("the words after a verb show its object, its absence, or nothing certain", () => {
  for (const [rest, status] of [
    ["", "absent"],
    [" encore", "absent"],
    [" contre eux", "absent"],
    [" pour l'instant", "absent"],
    [" depuis longtemps des doutes", "unknown"],
    [" toujours sur lui son passeport", "present"],
    [" par cœur la leçon", "present"],
    [" sans doute raison", "unknown"],
    [" pour l'instant raison", "unknown"],
    [" de la fièvre", "unknown"],
    [" à faire", "unknown"],
    [" ce soir", "unknown"],
    [" la poubelle", "present"],
    [", je partirai", "absent"],
    [", la porte sera fermée", "unknown"],
    [", depuis toujours, des doutes", "unknown"],
    [" quand il part", "absent"],
  ] as const)
    assert.equal(objectAfter(rest).status, status, rest);
  assert.ok(objectAfter(" sur la mer").prepositional);
});

test("ne explétif follows a subject typed after adjuncts of time", () => {
  for (const [sentence, expected] of [
    ["Je crains qu'un jour [vous partiez].", "vous ne partiez"],
    ["Avant qu'enfin [nous partions].", "nous ne partions"],
    ["Avant que demain [nous partions].", "nous ne partions"],
    ["Je crains que demain [il pleuve].", "il ne pleuve"],
    ["Je crains qu'un jour il [parte].", "ne parte"],
    ["Avant que la semaine prochaine nous [partions].", "ne partions"],
    ["Avant que la nuit [tombe].", "ne tombe"],
  ]) assert.deepEqual(found(sentence), ["ne missing " + expected], sentence);
  // After coordinated subjects, a fixed nous or vous keeps ne outside the blank.
  for (const sentence of ["Avant que Marie et moi nous [levions].", "Avant que Paul et toi vous [leviez]."])
    assert.deepEqual(found(sentence), [], sentence);
  assert.deepEqual(found("Je crains qu'elle et moi [nous perdions]."), ["ne missing ne nous perdions"]);
});

test("the gender of the participle is that of the subject's noun, not of an adjunct before it", () => {
  for (const [sentence, expected] of [
    ["Quand la semaine prochaine mon frère [partira].", ["sera parti"]],
    ["Dès que cette fois mon frère [reviendra].", ["sera revenu"]],
    ["Quand cette année Paul [viendra].", []],
    ["Dès que ce soir ma sœur [partira].", ["sera partie"]],
    ["Quand ce matin la lettre [arrivera].", ["sera arrivée"]],
    ["Quand la semaine prochaine [arrivera].", ["sera arrivée"]],
    ["Quand l'été [arrivera].", ["sera arrivé"]],
  ] as [string, string[]][])
    assert.deepEqual(found(sentence), expected.map((form) => "future missing " + form), sentence);
});

test("coordinated subjects make nous and vous in the blank reflexive", () => {
  for (const sentence of [
    "Dès que Marie et moi [nous lèverons].",
    "Dès que Paul et toi [vous lèverez].",
  ]) assert.deepEqual(found(sentence), [], sentence);
  for (const sentence of [
    "Dès que Marie et moi [nous serons vus].",
    "Dès que Paul et toi [vous serez vus].",
    "Dès que mon frère et moi nous [serons retrouvés].",
  ])
    assert.deepEqual(inspect(cloze(sentence, undefined, "用先将来时")).hits, [], sentence);
});

test("a negation after adverbs keeps the compound tense from being generated", () => {
  for (const sentence of [
    "Tant que tu ne [viendras] toujours pas.",
    "Tant qu'elles ne [partiront] toujours pas.",
    "Tant qu'elle ne [reviendra] même plus.",
    "Tant qu'il [ne finira] vraiment pas.",
    "Dès qu'elle [ne se lèvera] toujours pas.",
    "Tant qu'il ne [pleuvra] guère.",
    "Tant que tu ne [verras] personne.",
  ]) assert.deepEqual(found(sentence), [], sentence);
});

test("the auxiliary follows the construction: a direct object, a pronominal use", () => {
  for (const [sentence, expected] of [
    // Verbs with both auxiliaries: avoir with a direct object, être without one, nothing when unsure.
    ["Quand ta mère [sortira].", ["sera sortie"]],
    ["Quand il [sortira] la poubelle.", ["aura sorti"]],
    ["Quand il [montera] à Paris.", ["sera monté"]],
    ["Quand elle [passera] son permis.", ["aura passé"]],
    ["Quand ta mère [sortira], je partirai.", ["sera sortie"]],
    ["Quand ta mère [sortira], la porte sera fermée.", []],
    ["Quand il [rentrera] ce soir.", []],
    ["Quand il [sortira] du cinéma.", []],
    ["Quand il y [montera].", []],
    ["Quand tu [la sortiras].", ["l'auras sortie"]],
    // The entry of a pronominal verb without its pronoun is the plain verb.
    ["Dès que tu [lèveras] la main.", ["auras levé"]],
    ["Dès qu'elle [habillera] l'enfant.", ["aura habillé"]],
    ["Dès qu'elle [embrassera] son fils.", ["aura embrassé"]],
    ["Quand la main [sera levée].", []],
  ] as [string, string[]][])
    assert.deepEqual(found(sentence), expected.map((form) => "future missing " + form), sentence);
});

test("a reflexive pronoun that is an indirect object leaves the participle invariable", () => {
  assert.deepEqual(found("Dès que nous [nous serons parlé]."), ["future missing nous parlerons"]);
  assert.deepEqual(found("Nous [nous sommes parlé]."), []);
  // Agreement concerns a personal pronoun alone, not coordinated subjects.
  assert.deepEqual(found("Marie et moi, nous [sommes venus]."), ["agreement missing sommes venues"]);
});

for (const [before, answer, after, expected] of [
  ["Je ne pense pas qu'il ", "le soit", ".", "l'est"],
  ["Dès que tu ", "le verras", ", appelle-moi.", "l'auras vu"],
  ["Avant que ", "ce soit", " trop tard, pars.", "ce ne soit"],
  ["Avant que ", "ce ne soit", " trop tard, pars.", "ce soit"],
  ["Avant que ", "c'en soit", " fini.", "ce n'en soit"],
]) test("correct clitic boundary in " + before + answer, () => {
  assert.deepEqual(inspect(make(before, answer, after)).hits.map((h) => [h.direction, h.form]), [["missing", expected]]);
});

test("elided objects match both genders without equating explicit le and la", () => {
  for (const object of ["le", "la"]) {
    const options = ["l'est", "l'était", "le est", "la est", "l'soit"];
    const hits = inspect(make("Je ne pense pas qu'il ", object + " soit", ".", options)).hits;
    assert.deepEqual(hits.map((h) => [h.direction, h.form]), [["distractor", "l'est"], ["distractor", "l'était"]]);
    assert.deepEqual(withPrefix("il ne " + object + " ", "habite"), ["il ne l'habite"]);
    assert.deepEqual(withPrefix(object + " ", "heurte"), [object + " heurte"]);
  }
  assert.deepEqual(inspect(make("Je ne pense pas qu'il ", "le fasse", ".", ["la fait"])).hits, []);
});

test("mood changes elide ce in both directions without guessing the gender of l'", () => {
  const hits = inspect(make("Il semble que ", "ce soit", " vrai.", ["c'est", "c'était", "ce est"])).hits;
  assert.deepEqual(hits.map((h) => [h.rule, h.direction, h.form]), [
    ["seems", "distractor", "c'est"],
    ["seems", "distractor", "c'était"],
  ]);
  for (const [input, expected] of [["c'est", "ce soit"], ["ce soit", "c'est"]]) {
    const typed = inspect(make("Je ne crois pas que ", input, " vrai."));
    assert.deepEqual(typed.hits.map((h) => [h.direction, h.form]), [["missing", expected]]);
  }
  assert.deepEqual(inspect(make("Je ne pense pas qu'il ", "l'est")).hits, []);
  assert.deepEqual(inspect(make("Je ne pense pas qu'il ", "l'est", ".", ["l'soit"])).hits, []);
});

test("evidence starts at normalized primary answers and cannot come from disconnected cycles", () => {
  const unsupported = (answers: string[]) =>
    inspect({ ...make("Avant qu'il ", answers[0], " nuit."), answers }).hits
      .filter((h) => h.direction === "unsupported")
      .map((h) => h.form);
  assert.deepEqual(unsupported(["L'amour", "l’amour"]), []);
  assert.deepEqual(unsupported(["Étant", "étant"]), []);
  assert.deepEqual(unsupported(["fasse", "parte", "ne parte"]), ["parte", "ne parte"]);
  const q = make("Avant que tu ", "sois venu");
  const chain = inspect({ ...q, answers: ["sois venu", "ne sois venue", "sois venue"] });
  assert.deepEqual(chain.hits.filter((h) => h.direction === "unsupported"), []);
});

test("expletive ne distinguishes negative fear and the licensed sans que contexts", () => {
  for (const q of [
    make("Il n'a pas peur qu'il ", "vienne"),
    make("Elle part sans qu'il ", "vienne"),
    make("Il travaille sans que nous ", "ayons", " à intervenir."),
    make("Il part sans que l'utilisateur ", "perde", " ses fichiers."),
  ]) assert.deepEqual(inspect(q).hits, [], q.stem);
  for (const before of ["On ne peut pas partir sans qu'il ", "Elle part sans que personne ", "Sans qu'aucun témoin "])
    assert.ok(inspect(make(before, "vienne")).hits.some((h) => h.form === "ne vienne"), before);
});

test("ne explétif stands before reflexive nous and vous, never between a fixed pronoun and the verb", () => {
  for (const [sentence, expected] of [
    ["Avant que nous [nous levions].", ["ne nous levions"]],
    ["Avant que vous [vous leviez].", ["ne vous leviez"]],
    ["Je crains que vous [vous trompiez].", ["ne vous trompiez"]],
    ["De peur que vous [vous perdiez].", ["ne vous perdiez"]],
    ["Avant que Marie et moi [nous levions].", ["ne nous levions"]],
    ["Avant que les enfants [se lèvent].", ["ne se lèvent"]],
    ["Avant que nous [partions].", ["ne partions"]],
    // A blank that opens the clause holds the subject, and ne follows it.
    ["Avant que [nous nous levions].", ["nous ne nous levions"]],
    ["Avant que [vous partiez].", ["vous ne partiez"]],
    ["Avant que nous [ne nous levions].", ["nous levions"]],
    // ne would have to stand in the fixed text.
    ["Avant que nous nous [levions].", []],
    ["Avant que vous vous [leviez].", []],
    ["Avant que les enfants se [lèvent].", []],
    ["Avant qu'il nous [voie].", []],
    ["Avant que nous ne nous [levions].", []],
  ] as [string, string[]][])
    assert.deepEqual(
      found(sentence),
      expected.map((form) => "ne missing " + form),
      sentence,
    );
});

test("simultaneous pendant que and affirmative tant que do not imply anteriority", () => {
  for (const before of ["Tant que vous ", "Pendant que vous "])
    assert.deepEqual(inspect(make(before, "suivrez", " ce traitement, vous resterez ici.")).hits, []);
  assert.ok(inspect(make("Tant que tu ", "n'auras pas fini")).hits.some((h) => h.form === "ne finiras pas"));
  assert.ok(inspect(make("Quand il viendra, dès que tu ", "auras fini")).hits.some((h) => h.form === "finiras"));
});

test("an auxiliary alone before adverbs and a fixed participle cannot change tense independently", () => {
  for (const middle of ["pas", "plus", "jamais", "rien", "point", "guère", "pas encore", "pas bien"])
    assert.deepEqual(inspect(make("Tant que tu n'", "auras", " " + middle + " fini, tu resteras ici.")).hits, [], middle);
  for (const middle of ["déjà", "bien", "toujours", "encore"])
    assert.deepEqual(inspect(make("Dès que tu ", "auras", " " + middle + " fini.")).hits, [], middle);
  assert.deepEqual(inspect(make("Tant que tu n'", "auras", " pas fini.", undefined, "用先将来时")).hits, []);
  assert.ok(inspect(make("Dès que tu ", "auras fini")).hits.some((h) => h.form === "finiras"));
  assert.ok(inspect(make("Dès que tu ", "auras", " assez de temps.")).hits.some((h) => h.form === "auras eu"));
});

test("restrictive encore keeps falloir inverted across tenses and word orders", () => {
  for (const verb of ["fallait", "faudrait", "faudra"]) {
    assert.deepEqual(inspect(make("Encore ", verb + "-il", " le vouloir.", ["il " + verb])).hits, []);
    assert.deepEqual(inspect(make("Encore ", "il " + verb, " le vouloir.", [verb + "-il"])).hits, []);
  }
  assert.deepEqual(inspect(make("Encore ", "aurait-il fallu", " le vouloir.", ["il aurait fallu"])).hits, []);
  assert.deepEqual(inspect(make("Encore ", "aurait-il", " fallu le vouloir.", ["il aurait"])).hits, []);
});

test("inversion respects punctuation and fixed encore faut-il", () => {
  assert.deepEqual(inspect(make("Ainsi, ", "on a pu", " réduire les coûts.")).hits, []);
  assert.deepEqual(inspect(make("Encore ", "faut-il", " que les élus l'approuvent.", ["il faut"])).hits, []);
  assert.ok(inspect(make("Ainsi ", "a-t-on pu")).hits.some((h) => h.form === "on a pu"));
});

test("memory alternatives require an indirect question, not a cleft", () => {
  assert.deepEqual(inspect(make("", "Ce dont", " ils se souviennent, c'est de sa voix.")).hits, []);
  assert.ok(inspect(make("Dis-moi ", "ce dont", " tu te souviens.")).hits.some((h) => h.form === "de quoi"));
});

test("time relatives exclude fixed temporal conjunctions", () => {
  assert.deepEqual(inspect(make("Patientez le temps ", "que", " la secrétaire imprime le document.")).hits, []);
  assert.ok(inspect(make("Un jour ", "que", " nous marchions.")).hits.some((h) => h.form === "où"));
});

test("syntax-2: indicative alternatives preserve the subject, including auxiliaries", () => {
  const probe = (s: string, ans: string, o: string[]) => {
    const at = s.indexOf(ans);
    const end = at + ans.length;
    const result = indicativeDistractors({ s, b: [at, end], ans, o });
    const q = make(
      s.slice(0, at),
      ans,
      s.slice(end),
      o.filter((x) => x !== ans),
    );
    const found = inspect(q)
      .hits.filter((h) => h.rule === "arrive")
      .map((h) => h.form);
    assert.deepEqual(found.sort(), [...result.bad].sort(), s);
    return result;
  };
  // The check must catch the forms that were once distractors here, and accept legal new drills.
  assert.deepEqual(
    probe("En Bretagne, même en juillet, il arrive qu'il fasse frais le soir.", "fasse", [
      "fasse",
      "fait",
      "fera",
      "faisait",
      "a fait",
      "faire",
      "font",
    ]).bad,
    ["fait", "fera", "faisait", "a fait"],
  );
  assert.deepEqual(
    probe("Il arrive que les trains soient retardés.", "soient", ["soient", "sont", "seront", "étaient"]).bad,
    ["sont", "seront", "étaient"],
  );
  assert.deepEqual(
    probe("Il arrivait que les trains soient retardés.", "soient", ["soient", "ont été", "avaient été"]).bad,
    ["ont été", "avaient été"],
  );
  assert.deepEqual(
    probe("Il arrive qu'il fasse froid.", "fasse", [
      "fasse",
      "aura fait",
      "ont fait",
      "avaient fait",
      "avoir fait",
      "ait fait",
    ]).bad,
    ["aura fait"],
  );
  assert.deepEqual(
    probe("Il arrive que les trains soient retardés.", "soient", ["soient", "soit", "est", "être", "étant"]),
    { verbs: ["être"], bad: [] },
  );
  assert.deepEqual(
    probe("Il arrivait que le directeur ait passé la nuit au bureau.", "ait passé", [
      "ait passé",
      "a passé",
      "avait passé",
      "passait",
      "avoir passé",
      "ont passé",
    ]),
    { verbs: ["avoir", "passer"], bad: ["a passé", "avait passé", "passait"] },
  );
  // A verb whose subjunctive and indicative share a form: the plural is wrong by agreement, not an indicative variant.
  assert.deepEqual(
    probe("Parfois, il arrive que le bus passe sans s'arrêter.", "passe", [
      "passe",
      "passent",
      "passer",
      "passant",
      "passera",
    ]),
    { verbs: ["passer"], bad: ["passera"] },
  );
});

test("homographs retain every lemma, unsupported tenses are not fabricated", () => {
  assert.ok(new Set(analyze("suis").map((m) => m.verb.i)).size >= 2);
  assert.deepEqual(analyze("fût venu"), []);
  assert.deepEqual(analyze("vînt"), []);
  assert.deepEqual(analyze("xyzzy"), []);
  assert.ok(analyze("ne se soient pas levées").some((m) => m.verb.i === "lever" && m.person === 5));
});

test("a subject inside the span, inversion and reflexive pronouns constrain conjugation", () => {
  const present = inspect(make("Il semble que ", "je fais", " erreur.")).hits;
  assert.ok(present.some((h) => h.form === "je fasse"));
  assert.ok(!present.some((h) => h.form === "je fasses"));
  for (const [before, answer, other] of [
    ["Peut-être ", "elle se lève", "se lève-t-elle"],
    ["Peut-être ", "il n'est pas venu", "n'est-il pas venu"],
    ["Quand elle se ", "lèvera", "sera levée"],
    ["Quand ", "nous ferons", "nous aurons fait"],
    ["Quand ", "elle sera venue", "elle viendra"],
  ])
    assert.ok(
      inspect(make(before, answer)).hits.some((h) => h.form === other),
      other,
    );
  assert.ok(inspect(make("Je crains qu'il ", "dise", " que tout est perdu.")).hits.some((h) => h.form === "ne dise"));
  assert.ok(!inspect(make("Je crains qu'il ", "ne dise", " que cela.")).hits.some((h) => h.rule === "ne"));
});

test("ne explétif works in both directions, respecting the editable span, real negation and punctuation", () => {
  for (const [before, answer, expected] of [
    ["Avant qu'il ", "parte", "ne parte"],
    ["À moins qu'elle ", "n'arrive", "arrive"],
    ["Je crains que tu ", "te trompes", "ne te trompes"],
    ["Ils craignent qu'il ", "ait fini", "n'ait fini"],
  ])
    assert.ok(
      inspect(make(before, answer)).hits.some((x) => x.form === expected),
      before,
    );
  for (const [before, answer, after] of [
    ["Avant qu'il ne ", "parte", "."],
    ["Je crains qu'elle ", "ne vienne pas", "."],
    ["Je crains qu'elle ", "ne vienne", " jamais."],
    ["Avant qu'il parte ; il ", "chante", "."],
    ["Avant qu'il parte : elle ", "chante", "."],
    ["Avant qu'il parte. Elle ", "chante", "."],
  ])
    assert.ok(!inspect(make(before, answer, after)).hits.some((x) => x.rule === "ne"), before);
});

// The examples deliberately use new verbs, people and wording. Nothing depends on a point id or option rationale.
for (const [batch, before, answer, other, directive] of [
  ["3a", "Dès que vous ", "aurez fermé", "fermerez", { tense: "fut", compound: true }],
  ["8d", "Peut-être ", "viendront-elles", "elles viendront", { structure: "inversion" }],
  ["3b", "Je ne crois pas que vous ", "fassiez", "faites", { tense: "subj" }],
  ["5b", "Voici le médecin ", "à qui", "auquel", { structure: "simple-relative" }],
] as const) {
  test(
    batch +
      " detects a legitimate distractor, missing answer, contrary instruction and respects an explicit restriction",
    () => {
      const choice = make(before, answer, " demain.", [other]);
      const typed = make(before, answer, " demain.");
      const restriction: Instruction = { ...directive, cue: "限定", source: "book:Grammaire#Exercice" };
      assert.ok(inspect(choice).hits.some((h) => h.form === other && h.direction === "distractor"));
      assert.ok(inspect(typed).hits.some((h) => h.form === other && h.direction === "missing"));
      assert.ok(!inspect({ ...choice, hint: "限定" }, restriction).hits.some((h) => h.form === other));
      assert.ok(
        inspect({ ...typed, hint: "限定", answers: [answer, other] }, restriction).hits.some(
          (h) => h.form === other && h.direction === "instruction",
        ),
      );
    },
  );
}

test("unproven alternatives and punctuation are findings even without a linguistic trigger", () => {
  const q = make("Vous ", "dormez", "?");
  const { hits } = inspect({ ...q, answers: ["dormez", "ronflez"] });
  assert.ok(hits.some((x) => x.direction === "unsupported"));
  assert.ok(hits.some((x) => x.direction === "spacing"));
  const transform = atlasQuestion("probe", {
    id: "probe:x",
    k: "x",
    s: "Il est arrivé.",
    q: "Est-il arrivé?",
    a: ["Il est arrivé."],
    h: "",
    y: "",
    z: "",
  });
  assert.ok(inspect(transform).hits.some((h) => h.direction === "spacing"));
});

test("sprint error spans and discourse alternatives use their own source and scoring semantics", () => {
  const [sprint, slot] = questions(
    { points: [] },
    [
      {
        id: "s",
        category: "error",
        point: "mood",
        difficulty: 3,
        prompt: "[A] Il arrive [B] que nous [C] faisons [D] ce travail.",
        options: ["[A] Il arrive", "[B] que nous", "[C] faisons", "[D] ce travail"],
        answer: 2,
        why: "从句语境",
      },
    ],
    [
      {
        id: "d",
        title: "test",
        subtitle: "test",
        level: "B2",
        kind: "fix",
        text: "Je ne crois pas que tu {{0}} cela!",
        slots: [
          {
            id: "v",
            point: "mood",
            hint: "faire",
            answer: ["fasses", "fais"],
            shown: "feras",
            options: ["fasses", "fais", "feras"],
            why: "从句语境",
          },
        ],
      },
    ],
  );
  assert.equal(sprint.id, "sprint:s");
  assert.equal(sprint.shown, "faisons");
  assert.deepEqual(sprint.distractors, []);
  assert.ok(inspect(sprint).hits.some((h) => h.direction === "original" && h.form === "fassions"));
  assert.equal(slot.id, "discourse:d:v");
  assert.deepEqual(slot.distractors, ["feras"]);
  const result = inspect(slot).hits;
  assert.ok(!result.some((h) => h.form === "fais"));
  assert.ok(result.some((h) => h.form === "feras" && h.direction === "original"));
  assert.ok(result.some((h) => h.direction === "spacing"));
});

test("an explicit instruction restricts candidates and must also constrain the accepted answers", () => {
  for (const [before, answer, other, hint] of [
    ["Il arrive qu'elle ", "vienne", "vient", "venir（虚拟式现在时）"],
    ["Peut-être ", "viendra-t-elle", "elle viendra", "句首 Peut-être + 倒装"],
    ["Sans doute ", "a-t-il", "il a", "avoir（主谓倒装）"],
    ["Voici la voisine ", "à qui", "à laquelle", "用简单关系代词"],
    ["Dès que nous ", "aurons fini", "finirons", "finir（先将来时）"],
  ]) {
    const choice = make(before, answer, " demain.", [other], hint);
    assert.ok(!inspect(choice).hits.some((h) => h.form === other), hint);
    const typed = make(before, answer, " demain.", undefined, hint);
    const hits = inspect({ ...typed, answers: [answer, other] }).hits;
    assert.ok(
      hits.some((h) => h.form === other && h.direction === "instruction"),
      hint,
    );
  }
  assert.ok(
    inspect(make("Il arrive qu'elle ", "vienne", ".", ["vient"], "不要用虚拟式现在时")).hits.some(
      (h) => h.form === "vient",
    ),
  );
  assert.ok(!inspect(make("La région ", "où", " vivent ces amis.")).hits.some((h) => h.form === "d'où"));
  for (const [before, answer, after, alternative] of [
    ["La ville ", "où", " nous partons nous installer.", "d'où"],
    ["Du fait que les dossiers ", "sont", " prêts dès demain, nous pouvons avancer.", "seront"],
  ])
    assert.ok(inspect(make(before, answer, after, [alternative])).hits.some((h) => h.form === alternative));
  for (const [before, answer, after, hint] of [
    ["Il arrive que les trains ", "soient", " retardés par la neige.", "être（虚拟式现在时）"],
    ["", "Toujours", " est-il que la salle est pleine.", "固定倒装短语的第一个词"],
    ["Les lettres ", "seront envoyées", " par la poste.", "envoyer（简单将来时）"],
    ["Dès que nous ", "aurons", " fermé la porte.", "用先将来时"],
  ])
    assert.ok(
      !inspect(make(before, answer, after, undefined, hint)).hits.some((h) => h.direction === "instruction"),
      hint,
    );
});

test("each G1 context reaches a finite verb even with changed wording", () => {
  for (const before of [
    "Il arrive qu'il ",
    "Après qu'il ",
    "Elle ne croit pas qu'il ",
    "Croyez-vous réellement qu'il ",
    "Êtes-vous certain qu'il ",
    "Il n'est pas sûr qu'il ",
    "Le seul élève qui ",
    "Le plus jeune élève qui ",
    "Il semble qu'il ",
    "Il le fera de manière qu'il ",
    "Il le fera de façon qu'il ",
    "Il le fera de sorte qu'il ",
    "Je nie qu'il ",
    "S'il vient et qu'il ",
    "Si tu viens et qu'il ",
  ]) {
    const hits = inspect(make(before, "fasse", " beau.", ["fait", "font"])).hits;
    assert.ok(
      hits.some((h) => h.form === "fait"),
      before,
    );
    assert.ok(!hits.some((h) => h.form === "font"), before);
  }
});

test("si conditions exclude a future under et que, explicit tense instructions cover newly authored items", () => {
  const q = make("S'il vient et que nous ", "soyons", " prêts.", ["serons", "sommes"]);
  const hits = inspect(q).hits;
  assert.ok(!hits.some((h) => h.form === "serons"));
  assert.ok(hits.some((h) => h.form === "sommes"));
  const typed = make("Dès que tu ", "auras lu", " ceci.", undefined, "用先将来时");
  assert.ok(!inspect(typed).hits.some((h) => h.form === "liras"));
  assert.ok(inspect({ ...typed, answers: ["auras lu", "liras"] }).hits.some((h) => h.direction === "instruction"));
});

test("unfixed gender, non-1990 alternative, adverb position and agreement of relative pronouns", () => {
  for (const [before, answer, other] of [
    ["Tu ", "es venu", "es venue"],
    ["Il ", "assied", "assoit"],
    ["Nous ", "avons beaucoup appris", "avons appris beaucoup"],
    ["Voici les amis avec ", "qui", "lesquels"],
    ["Voici les étudiantes ", "avec qui", "avec lesquelles"],
  ])
    assert.ok(
      inspect(make(before, answer)).hits.some((h) => h.form === other),
      before,
    );
  assert.ok(!inspect(make("Madame, vous ", "êtes venue")).hits.some((h) => h.rule === "agreement"));
});

test("fix grading checks both a correct original and an unfairly rejected original", () => {
  const d = {
    id: "probe:f",
    k: "f" as const,
    h: "",
    z: "",
    y: "",
    s: "Avant que tu partes.",
    b: [13, 19] as [number, number],
  };
  assert.ok(
    inspect(atlasQuestion("probe", { ...d, r: [] })).hits.some(
      (h) => h.direction === "missing" && h.form === "ne partes",
    ),
  );
  assert.ok(
    inspect(atlasQuestion("probe", { ...d, r: ["ne partes"] })).hits.some(
      (h) => h.direction === "original" && h.form === "partes",
    ),
  );
});

test("the same question can change even when its visible id does not", () => {
  const q = make("🙌 Il arrive qu’il ", "fasse", " froid.", ["fait"]);
  assert.ok(inspect(q).hits.some((h) => h.form === "fait"));
  for (const before of [
    "Il arrive que demain il parte. Il ",
    "Il arrive que Marie vienne ; il ",
    "Il arrive que je dise : il ",
  ]) {
    assert.equal(inspect(make(before, "fasse", " froid.", ["fait"])).hits.length, 0);
  }
});

// The tests below cross the parts of a sentence instead of listing sentences:
// a guard that only knows the sentences it was written for fails them.
test("no superlative relative after a clause that is complete or cannot be read to its end", () => {
  const antecedents = ["la seule preuve", "le meilleur signe", "le seul indice", "la plus grande preuve"];
  const verbs = ["a", "connaît", "trouve", "montre", "fait", "cite"];
  const tails = [
    " que deux amis",
    " que c'est faux",
    ", je crois, raison",
    ", dit-on, la vérité",
    " pour lui, mais aussi pour nous, du respect",
    " depuis longtemps des doutes",
    " sans doute raison",
    " plus de chance",
    " toujours sur lui son passeport",
    " trois enfants",
    " à manger",
  ];
  for (const antecedent of antecedents)
    for (const verb of verbs)
      for (const tail of tails) {
        const sentence = "C'est " + antecedent + " qu'il [" + verb + "]" + tail + ".";
        assert.deepEqual(found(sentence), [], sentence);
      }
});

test("no superlative relative when another verb stands before que", () => {
  for (const verb of ["affirmant", "montrant", "disant", "sachant", "croyant", "à montrer", "à savoir", "affirme", "pense", "dit"])
    for (const noun of ["le seul témoin", "le premier élève", "la seule personne"])
      assert.deepEqual(found("C'est ainsi que " + noun + " " + verb + " que tu [mens]."), [], noun + " " + verb);
});

test("an adjunct of time never lends its gender or its place to the subject", () => {
  const adjuncts = ["la prochaine fois", "la semaine prochaine", "cette année", "ce soir", "un beau jour", "cette journée", "toute la journée", "le mois dernier"];
  for (const adjunct of adjuncts) {
    for (const [subject, participle] of [["mon frère", "parti"], ["ma sœur", "partie"], ["les filles", "parties"]]) {
      const verb = subject.startsWith("les") ? "partiront" : "partira";
      const aux = verb === "partira" ? "sera " : "seront ";
      const forms = inspect(cloze("Quand " + adjunct + " " + subject + " [" + verb + "].")).hits.map((h) => h.form);
      assert.ok(forms.every((form) => form === aux + participle), adjunct + " " + subject + ": " + forms);
    }
    for (const [group, legal] of [["nous partions", "nous ne partions"], ["vous partiez", "vous ne partiez"]]) {
      const forms = inspect(cloze("Avant que " + adjunct + " [" + group + "].")).hits.map((h) => h.form);
      assert.ok(forms.every((form) => form === legal), adjunct + ": " + forms);
    }
  }
});

test("a verb with two auxiliaries has no compound form unless its object is proven", () => {
  for (const verb of ["sortira", "descendra", "montera", "passera", "rentrera"])
    for (const tail of [" un moment", " cinq minutes", " une heure plus tard", " la première", " le dernier", ", je crois, la poubelle", " la tête haute", " avec soin la poubelle", " que la poubelle", " deux étages plus bas"])
      assert.deepEqual(found("Quand il [" + verb + "]" + tail + "."), [], verb + tail);
});

test("the second half of a negation is found behind any adverbial", () => {
  for (const adverbial of ["", "toujours ", "sans doute ", "bien sûr ", "de toute façon ", "en effet ", "à coup sûr ", "vraiment ", "même "])
    for (const end of ["pas", "plus", "jamais"])
      for (const clause of ["Tant qu'elle ne [reviendra] ", "Tant qu'il [ne finira] ", "Dès qu'elles ne [partiront] "])
        assert.deepEqual(found(clause + adverbial + end + "."), [], clause + adverbial + end);
});

test("a reflexive participle keeps its form before an object, an infinitive or a fixed phrase", () => {
  for (const [group, tails] of [
    ["nous sommes lavé", [" les mains", " le visage", " soigneusement les mains"]],
    ["nous sommes fait", [" mal", " aider", " construire une maison", " des amis"]],
    ["nous sommes rendu", [" compte de notre erreur", " service"]],
    ["nous sommes dit", ["", " la vérité", " que c'était fini"]],
    ["nous sommes demandé", ["", " pourquoi", " s'il viendrait"]],
  ] as [string, string[]][])
    for (const tail of tails) assert.deepEqual(found("Nous [nous " + group.slice(5) + "]" + tail + "."), [], group + tail);
  // The reflexive pronoun is the direct object, and nothing shows who nous are.
  assert.deepEqual(found("Nous [nous sommes lavés] ce matin."), ["agreement missing nous sommes lavées"]);
});

test("the reader of a clause names each part and stops at what it does not know", () => {
  for (const [rest, kinds, end] of [
    ["", [], "text"],
    [" sans doute", ["locution"], "text"],
    [" pas", ["negation"], "text"],
    [" un moment", ["time"], "text"],
    [" la première", ["object"], "text"],
    [" de Paris", ["of"], "text"],
    [" que deux amis", [], "unread"],
    [" plus", [], "unread"],
    [", je crois, raison", [], "comma"],
    [", je partirai", [], "clause"],
    [" quand il part", [], "clause"],
  ] as [string, string[], string][]) {
    const reading = readAfter(rest);
    if (rest === " la première") assert.notEqual(objectAfter(rest).status, "absent");
    else assert.deepEqual([reading.parts.map((p) => p.kind), reading.end], [kinds, end], rest);
  }
});

test("a subject is accepted only in the person of the verb", () => {
  const person = (before: string, blank: string, verb: number) => agrees(subjectOf(before, blank), verb);
  assert.ok(person("que mon frère ", "", 2));
  assert.ok(!person("que mon frère ", "nous ", 3));
  assert.ok(!person("que la fin du mois ", "vous ", 4));
  assert.ok(person("que marie et moi ", "nous ", 3));
  assert.ok(person("où ", "l'on ", 2));
  assert.ok(!person("où ", "l'on ", 0));
  assert.ok(!person("que le rapporteur ait ", "", 2));
});

test("a blank belongs to the conjunction only within a single clause", () => {
  assert.ok(singleClause("la semaine prochaine mon frère "));
  assert.ok(singleClause("grâce à elle nous "));
  assert.ok(!singleClause("30 ans tu auras un cancer et je "));
  assert.ok(!singleClause("ils ne se blessent quand ils "));
  for (const main of ["sais-tu ", "on n'a pas décidé de ", "je me demande ", "où et ", "depuis "]) assert.ok(asksWhen(main, "."), main);
  for (const main of ["appelle-moi ", "il dormira encore ", "mais "]) assert.ok(!asksWhen(main, "."), main);
  assert.ok(asksWhen("", " aux employés ?"));
  assert.ok(!asksWhen("", " à Paris, tu m'appelleras ?"));
});

test("invariable participles have no agreed form, and present participles are known by their form", () => {
  for (const form of ["plus", "plue", "pue", "dormie", "marchée", "suffis"]) assert.deepEqual(participleVerbs(form), [], form);
  for (const form of ["plu", "pu", "dormi"]) assert.ok(participleVerbs(form).length, form);
  for (const form of ["affirmant", "montrant", "disant", "étant", "ayant", "sachant", "finissant", "croyant"]) assert.ok(presentParticiple(form), form);
  for (const form of ["intéressant", "important", "étudiant", "enfant", "grand"]) assert.ok(!presentParticiple(form), form);
});

test("the gender of a pronoun is open only when nothing in the text shows it", () => {
  for (const [pronoun, before, after] of [
    ["je", "Fatiguée, je ", " tôt."],
    ["je", "Je suis infirmière. Je ", " à Lyon."],
    ["je", "Je ", ", je suis assassiné."],
    ["on", "Nous étions deux sœurs : on ", " ensemble."],
    ["tu", "Marie, quand tu ", "."],
    ["tu", "Quand tu ", ", ma chérie."],
  ]) assert.ok(describesPerson(pronoun, before, after), before + "…" + after);
  for (const [pronoun, before, after] of [
    ["je", "Une amie s'est arrêtée et je ", " dans sa voiture."],
    ["je", "La semaine prochaine, je ", "."],
    ["tu", "La séance est facultative : tu peux venir si tu ", "."],
  ]) assert.ok(!describesPerson(pronoun, before, after), before + "…" + after);
  assert.ok(presentsSpeaker("Claire m'a écrit : « Je "));
  assert.ok(presentsSpeaker("Un collègue dit : « On "));
  assert.ok(!presentsSpeaker("On entend parfois : « On "));
  assert.ok(!presentsSpeaker("« C'est vrai », dit-elle. Je "));
});

test("the guards keep the forms the sentence does prove", () => {
  for (const [sentence, expected] of [
    ["C'est la dernière chose dont les républicains [ont] besoin.", ["superlative missing aient"]],
    ["C'est le plus vieux pont que l'on [connaît].", ["superlative missing connaisse"]],
    ["C'est la seule réforme qu'il [ait vraiment pu] sans l'accord du conseil.", ["superlative missing a vraiment pu"]],
    ["Dès que l'on [finira] le repas, on partira.", ["future missing aura fini"]],
    ["Quand les vacances [viendront], on partira.", ["future missing seront venues"]],
    ["Tant que la commission technique [n'aura pas rendu] ses conclusions, l'accès restera fermé.", ["future missing ne rendra pas"]],
    ["Il part avant que [l'on mange].", ["ne missing l'on ne mange"]],
    ["J'ai très peur qu'il [vienne].", ["ne missing ne vienne"]],
    ["Avant que le froid [arrive], ferme.", ["ne missing n'arrive"]],
    ["Excusez-moi, nous [étions passés] voir si le colis était prêt.", ["agreement missing étions passées"]],
    ["Claire et moi, on [s'est vus] hier.", ["agreement missing s'est vues", "agreement missing s'est vu"]],
    ["Dans l'accord écrit : « Nous [sommes convenus] de ces modalités. »", ["agreement missing sommes convenues"]],
  ] as [string, string[]][])
    assert.deepEqual(found(sentence), expected, sentence);
});

test("the gender stays open in a sentence proven neutral to its end", () => {
  for (const [sentence, expected] of [
    ["Je [suis arrivé] hier.", "suis arrivée"],
    ["Nous [sommes partis] à huit heures.", "sommes parties"],
    ["Je [suis rentré] chez moi.", "suis rentrée"],
    ["Je [suis rentré] en train.", "suis rentrée"],
    ["Je [suis arrivé] en retard.", "suis arrivée"],
    ["Je [suis revenu] de Paris.", "suis revenue"],
    ["Hier soir, je [suis rentré] tard.", "suis rentrée"],
    ["Lorsque je [suis entré] dans la bibliothèque, tout le monde travaillait en silence.", "suis entrée"],
    ["Marie et moi, nous [sommes partis].", "sommes parties"],
    ["Ma sœur, Marie et moi, nous [sommes partis].", "sommes parties"],
  ]) assert.deepEqual(found(sentence), ["agreement missing " + expected], sentence);
  assert.deepEqual(found("Vous [êtes venus] avec Paul.").sort(), ["êtes venu", "êtes venue", "êtes venues"].map((form) => "agreement missing " + form).sort());
});

test("every word of a neutral text is accounted for, and an unknown one is not neutral", () => {
  for (const text of ["", "hier soir", "de paris", "dans la vieille ville", "n'oubliez pas de visiter la ville", "voir si le colis était prêt", "il fallait que", "le mois dernier"])
    assert.ok(neutral(text, "je"), text);
  for (const text of ["étant fatigué", "en ami", "de paris déçu", "le premier", "un peu déçu", "zzzé", "comme un ami", "toutes", "il m'a vu", "c'est fatigué"])
    assert.ok(!neutral(text, "je"), text);
});

test("detached subjects are read to the first of them", () => {
  assert.deepEqual(companions("samedi dernier, claire et moi, on "), { women: true, rest: "samedi dernier, on " });
  assert.equal(companions("ma mère, marie et moi, nous ")?.women, true);
  for (const before of ["mon frère, marie et moi, nous ", "marie, paul et moi, nous ", "la famille et moi, nous ", "toi et moi, nous "])
    assert.equal(companions(before)?.women, false, before);
  assert.equal(companions("hier, nous "), undefined);
});

test("only a subject stands between où or dont and the verb of the relative clause", () => {
  for (const [tail, person] of [["la porte ", 2], ["marie ", 2], ["paul ", 2], ["la loi française ", 2], ["l'ignorance diplomatique ", 2], ["les républicains ", 5], ["nous ", 3]] as [string, number][])
    assert.ok(relativeSubject(tail, "", person), tail);
  for (const tail of ["la porte ferme ", "paul chante ", "l'équipe joue ", "travaille marie ", "paul bricole ", "la petite jacasse ", "ma sœur travaille "])
    assert.ok(!relativeSubject(tail, "", 2), tail);
});

test("a superlative after the verb of its own clause keeps its relative only as an attribute", () => {
  for (const [sentence, expected] of [
    ["C'est la seule chance que nous [avons] de réussir.", "ayons"],
    ["C'est la seule chance que nous [avons] de le revoir.", "ayons"],
    ["À mon avis, c'est le seul livre que j'[ai] lu.", "aie"],
    ["Voici le seul livre que j'[ai] lu.", "aie"],
    ["C'est la seule ville où Marie [est] heureuse.", "soit"],
    ["C'est la seule pièce dont la porte [est] ouverte.", "soit"],
  ]) assert.deepEqual(found(sentence), ["superlative missing " + expected], sentence);
});
