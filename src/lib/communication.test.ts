import assert from "node:assert/strict";
import { test } from "node:test";
import { buildCommCatalog, filterComm, searchCommPalette } from "./communication-catalog";
import { COMM_PHRASE_COUNT, COMM_SCENARIOS, COMM_TOPICS } from "./communication-data";
import {
  BUILTIN_COMM_SCENARIO_ID_LIST,
  BUILTIN_COMM_TOPIC_IDS,
  BUILTIN_COMM_TOPIC_SCENARIO,
  COMM_LEN,
  COMM_LEVELS,
  COMM_PHRASE_KEY,
  COMM_REGISTERS,
  BUILTIN_COMM_TOPIC_PHRASES,
  builtinCommPhraseTopic,
  isCommPhraseKey,
  sanitizeCommCardLinks,
} from "./communication-schema";

const balanced = (s: string) => {
  const pairs: Record<string, string> = { ")": "(", "）": "（", "]": "[", "»": "«", "”": "“", "」": "「" };
  const stack: string[] = [];
  for (const ch of s) {
    if (Object.values(pairs).includes(ch)) stack.push(ch);
    else if (pairs[ch]) {
      if (stack.pop() !== pairs[ch]) return false;
    }
  }
  return stack.length === 0;
};

/** French typography: a space before ; : ? ! and none before , . */
const frenchTypography = (s: string) => !/[^\s(«][;:?!]/.test(s.replace(/https?:\S+/g, "")) && !/\s[,.]/.test(s);
// eslint-disable-next-line no-control-regex
const clean = (s: string) => !/[�\u0000-\u001f]/.test(s) && !/ {2}/.test(s) && s === s.trim();

test("14 built-in scenarios × 3 topics, identical to the id tables of the light schema", () => {
  assert.deepEqual(
    COMM_SCENARIOS.map((s) => s.id),
    [...BUILTIN_COMM_SCENARIO_ID_LIST],
  );
  assert.equal(COMM_TOPICS.length, 42);
  assert.deepEqual(
    COMM_TOPICS.map((t) => [t.id, t.scenarioId]),
    Object.entries(BUILTIN_COMM_TOPIC_SCENARIO),
  );
  assert.equal(BUILTIN_COMM_TOPIC_IDS.size, 42);
  for (const s of COMM_SCENARIOS) {
    assert.equal(COMM_TOPICS.filter((t) => t.scenarioId === s.id).length, 3, s.id);
    assert.ok(s.label && s.fr && s.desc, s.id);
  }
  for (const t of COMM_TOPICS) assert.ok(t.id.length <= 48 && /^[a-z0-9-]+$/.test(t.id), t.id);
});

test("exactly 336 phrases (8 per topic) with stable ids, short French, a meaning and a valid register", () => {
  assert.equal(COMM_PHRASE_COUNT, 336);
  assert.equal(COMM_PHRASE_COUNT, 42 * BUILTIN_COMM_TOPIC_PHRASES);
  const ids = new Set<string>();
  for (const t of COMM_TOPICS) {
    assert.equal(t.phrases.length, BUILTIN_COMM_TOPIC_PHRASES, t.id);
    t.phrases.forEach((p, i) => {
      assert.equal(p.id, `${t.id}-${i + 1}`);
      assert.equal(builtinCommPhraseTopic(p.id), t.id);
      assert.ok(COMM_PHRASE_KEY.test(p.id), p.id);
      assert.ok(!ids.has(p.id), `duplicate ${p.id}`);
      ids.add(p.id);
      assert.ok(p.fr.length > 0 && p.fr.length <= COMM_LEN.builtinPhraseFr, `${p.id} fr length ${p.fr.length}`);
      assert.ok(p.zh.length > 0, p.id);
      assert.ok((COMM_REGISTERS as readonly string[]).includes(p.register), p.id);
      for (const text of [p.fr, p.zh, p.note ?? "", p.reply ?? ""]) {
        assert.ok(clean(text), `${p.id}: "${text}"`);
        assert.ok(balanced(text), `${p.id} brackets: "${text}"`);
      }
      assert.ok(frenchTypography(p.fr), `${p.id} typography: "${p.fr}"`);
      if (p.reply) assert.ok(frenchTypography(p.reply), `${p.id} reply typography: "${p.reply}"`);
    });
    // the same French twice in one topic would be a copy mistake
    assert.equal(new Set(t.phrases.map((p) => p.fr)).size, t.phrases.length, t.id);
  }
});

test("every topic has a level, a summary, 2–4 tips and a model dialogue in clean French", () => {
  for (const t of COMM_TOPICS) {
    assert.ok((COMM_LEVELS as readonly string[]).includes(t.level), t.id);
    assert.ok(t.title && t.fr && t.summary, t.id);
    assert.ok(t.tips.length >= 2 && t.tips.length <= 4, t.id);
    assert.ok(t.dialogue.length >= 4 && t.dialogue.length <= 8, `${t.id}: ${t.dialogue.length} lines`);
    for (const l of t.dialogue) {
      assert.ok(l.speaker && l.fr && l.zh, t.id);
      assert.ok(clean(l.fr) && clean(l.zh), `${t.id}: ${l.fr}`);
      assert.ok(balanced(l.fr) && balanced(l.zh), `${t.id} brackets: ${l.fr}`);
      assert.ok(frenchTypography(l.fr), `${t.id} typography: "${l.fr}"`);
    }
    for (const tip of t.tips) assert.ok(clean(tip) && balanced(tip), `${t.id}: ${tip}`);
  }
  // the exam-oriented topics the spec names are B2
  for (const id of ["incident-retard", "annonce-questions", "courriel-confirmation", "comparer-objections", "decliner-negocier", "urgence-remboursement"]) {
    assert.equal(COMM_TOPICS.find((t) => t.id === id)?.level, "B2", id);
  }
});

test("catalogue search folds accents, reads Chinese and filters by register and by 我添加的", () => {
  const cat = buildCommCatalog({});
  assert.equal(cat.scenarios.length, 14);
  assert.equal(cat.topicCount, 42);
  assert.equal(cat.phraseCount, COMM_PHRASE_COUNT);
  assert.equal(buildCommCatalog({}), cat, "the same data gives the same catalogue object");

  const deja = filterComm(cat, { q: "deja quelque chose" });
  assert.ok(deja.phrases.some((p) => p.fr === "Malheureusement, j'ai déjà quelque chose de prévu."));
  const zh = filterComm(cat, { q: "坚果" });
  assert.ok(zh.phrases.some((p) => p.id.startsWith("commander-repas-")));
  assert.ok(zh.topics.some((t) => t.id === "commander-repas"));

  const familier = filterComm(cat, { register: "familier" });
  assert.ok(familier.phrases.length > 5 && familier.phrases.every((p) => p.register === "familier"));
  assert.ok(familier.topics.every((t) => t.phrases.some((p) => p.register === "familier")));

  assert.deepEqual(filterComm(cat, { mine: true }).topics, []);
  const all = filterComm(cat, {});
  assert.equal(all.active, false);
  assert.equal(all.topics.length, 42);
  assert.equal(filterComm(cat, { scenarioId: "restaurant" }).topics.length, 3);

  const hits = searchCommPalette(cat, "addition");
  assert.ok(hits.length > 0 && hits.length <= 6);
  assert.equal(hits[0].topicId, "addition-avis");
  assert.ok(searchCommPalette(cat, "餐厅").some((h) => h.scenarioId === "restaurant"));
  assert.deepEqual(searchCommPalette(cat, "  "), []);
});

test("the learner's own scenarios, topics and phrases appear in the catalogue in place", () => {
  const t = 1_700_000_000_000;
  const cat = buildCommCatalog({
    customCommScenarios: { "cs-sport0001": { id: "cs-sport0001", label: "运动与健身", fr: "Sport", order: t, created: t, updatedAt: t } },
    customCommTopics: {
      "ct-gym000001": {
        id: "ct-gym000001",
        scenarioId: "cs-sport0001",
        scenarioUpdatedAt: t,
        level: "A2",
        title: "健身房办卡",
        fr: "S'inscrire à la salle",
        summary: "",
        tips: [],
        dialogue: [],
        metaUpdatedAt: t,
        phrases: [{ id: "cp-abonnem01", fr: "Je voudrais un abonnement.", zh: "我想办张卡。", register: "courant", created: t, updatedAt: t }],
        created: t,
        updatedAt: t,
      },
    },
    commOverlays: { "commander-repas": { phrases: [{ id: "cp-sansgluten", fr: "Vous avez des plats sans gluten ?", zh: "有无麸质的菜吗？", created: t, updatedAt: t }], updatedAt: t } },
  });
  assert.equal(cat.scenarios.length, 15);
  assert.equal(cat.scenarios[14].builtin, false);
  assert.equal(cat.topicById.get("ct-gym000001")?.mine, true);
  const commander = cat.topicById.get("commander-repas")!;
  assert.equal(commander.mine, true);
  assert.equal(commander.phrases.at(-1)?.id, "cp-sansgluten");
  assert.equal(commander.phrases.at(-1)?.mine, true);
  const mine = filterComm(cat, { mine: true });
  assert.deepEqual(mine.topics.map((x) => x.id).sort(), ["commander-repas", "ct-gym000001"]);
  assert.deepEqual(mine.phrases.map((x) => x.id).sort(), ["cp-abonnem01", "cp-sansgluten"]);
  assert.ok(searchCommPalette(cat, "abonnement").some((h) => h.topicId === "ct-gym000001"));
});

test("built-in phrase ids: only <topic>-1 … <topic>-8 of a real topic; card links keep only such keys and cp-… ids", () => {
  assert.equal(builtinCommPhraseTopic("saluer-aborder-1"), "saluer-aborder");
  assert.equal(builtinCommPhraseTopic("saluer-aborder-8"), "saluer-aborder");
  for (const bad of ["saluer-aborder-0", "saluer-aborder-00", "saluer-aborder-9", "saluer-aborder-99", "saluer-aborder-08", "nope-topic-1", "saluer-aborder"])
    assert.equal(builtinCommPhraseTopic(bad), null, bad);
  assert.ok(isCommPhraseKey("cp-abcd1234") && isCommPhraseKey("commander-repas-3"));
  assert.ok(!isCommPhraseKey("commander-repas-99") && !isCommPhraseKey("cp-x"));
  assert.deepEqual(sanitizeCommCardLinks({ "saluer-aborder-1": "bonjour", "saluer-aborder-99": "bonjour", "cp-abcd1234": "u-card0001", "junk-1": "x" }), {
    "cp-abcd1234": "u-card0001",
    "saluer-aborder-1": "bonjour",
  });
});

test("register and wording fixes of the review hold", () => {
  const phrase = (id: string) => COMM_TOPICS.flatMap((t) => t.phrases).find((p) => p.id === id)!;
  assert.equal(phrase("etat-des-lieux-travaux-" + (COMM_TOPICS.find((t) => t.id === "etat-des-lieux-travaux")!.phrases.findIndex((p) => /dépôt de garantie/.test(p.fr)) + 1)).register, "formel");
  assert.ok(!COMM_TOPICS.flatMap((t) => t.phrases).some((p) => /ma caution/.test(p.fr)));
  assert.equal(phrase("commander-repas-2").fr, "Quel est le plat du jour, exactement ?");
  assert.equal(phrase("prendre-conge-8").register, "courant");
  assert.equal(phrase("proposer-sortie-1").register, "familier");
  assert.equal(phrase("proposer-sortie-4").register, "courant");
  assert.equal(phrase("proposer-sortie-7").reply, "Ça marche, à 19 h !");
  // a change of setting inside a dialogue is in the speaker label too (readable with 隐藏中文)
  const speakers = (id: string) => COMM_TOPICS.find((t) => t.id === id)!.dialogue.map((l) => l.speaker);
  assert.ok(speakers("urgence-remboursement").includes("Wei (à la CPAM)"));
  assert.ok(speakers("courriel-confirmation").includes("Wei (courriel)") && speakers("courriel-confirmation").includes("Wei (relance)"));
});

