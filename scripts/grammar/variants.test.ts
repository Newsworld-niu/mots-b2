import assert from "node:assert/strict";
import test from "node:test";
import { atlasQuestion, questions } from "./questions.ts";
import { adverbial, word } from "./lexicon.ts";
import { analyze, governed, indicativeDistractors, joins, objectClitics, reflexive, withPrefix } from "./morphology.ts";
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
  assert.ok(reflexive(objectClitics("dès que nous nous ", "", 3), 3));
  assert.ok(!reflexive(objectClitics("dès que vous nous ", "", 4), 4));
  assert.ok(!reflexive(objectClitics("", "tu me ", 1), 1));
  assert.ok(reflexive(objectClitics("quand elle se ", "", 2), 2));
  assert.ok(reflexive(objectClitics("quand ils se ", "", 5), 5));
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
