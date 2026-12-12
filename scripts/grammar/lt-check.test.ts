import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { GrammarData, GrammarPoint } from "../../src/lib/grammar.ts";
import { readJson } from "./check-base.ts";
import {
  extract,
  requestBody,
  isBlock,
  allows,
  validateRules,
  validateBaseline,
  validateAllow,
  checkStale,
  analyse,
  type Match,
  type Rules,
} from "./lt-check.ts";

const rules = readJson<Rules>("data/grammar/checks/lt-rules.json");
const bad = "Les enfants est partis.";
const hit: Match = {
  rule: { id: "ACCORD_SUJET_VERBE", category: { id: "CAT_GRAMMAIRE" } },
  offset: 12,
  length: 3,
  message: "accord",
  replacements: [{ value: "sont" }],
};
const point: GrammarPoint = {
  id: "test",
  title: "",
  intro: "",
  level: "A1",
  fr: "",
  traps: [],
  rules: [],
  drills: [],
};
const common = { h: "", z: "", y: "" };
const data: GrammarData = {
  v: 1,
  points: [
    {
      ...point,
      drills: [
        { ...common, k: "c", s: bad, b: [12, 15], o: ["est", "sont"], e: { sont: "第三人称" } },
        { ...common, k: "t", s: "Les enfants sont partis.", b: [12, 16], a: ["sont", "étaient"] },
        { ...common, k: "f", s: "😀 Ils parle.", b: [7, 12], r: ["parlent"] },
        {
          ...common,
          k: "o",
          s: "Elle dort ici.",
          p: ".",
          t: ["elle", "dort", "ici"],
          alts: [["ici", "elle", "dort"]],
        },
      ],
    },
  ],
};
const texts = extract(data);
const entry = { point: "test", text: bad, rule: hit.rule.id, match: "est" };
const allow = { text: bad, rule: hit.rule.id, match: "est", offset: 12, why: "同一句的特定命中片段用于测试" };

test("scoring overrides and protected rules", () => {
  validateRules(rules);
  assert.equal(isBlock(hit, rules), true);
  assert.equal(isBlock({ ...hit, rule: { ...hit.rule, id: "P_V_PAS" } }, rules), false);
  assert.equal(isBlock({ ...hit, rule: { ...hit.rule, category: { id: "UNKNOWN" } } }, rules), false);
  assert.equal(isBlock(hit, { ...rules, blockRules: [hit.rule.id], blockCategories: [] }), true);
  for (const id of ["ACCORD_SUJET_VERBE", "ACCORD_R_PERS_VERBE", "ETRE_VPPA_OU_ADJ", "D_N"])
    assert.throws(() => validateRules({ ...rules, hintRules: { [id]: "不允许降级的受保护规则" } }), /保护/);
  assert.throws(() => validateRules({ ...rules, hintRules: { test: "太短" } }));
});

test("allowlist is sentence, rule, span and optional UTF-16 offset specific", () => {
  validateAllow([allow], texts);
  assert.throws(() => validateAllow([allow, allow], texts), /重复/);
  assert.throws(() => validateAllow([{ ...allow, why: "误报" }], texts));
  assert.throws(() => validateAllow([{ ...allow, text: "Gone." }], texts));
  const sentence = bad + " " + bad;
  const a = { ...allow, text: sentence };
  assert.equal(allows(a, sentence, hit), true);
  assert.equal(allows(a, sentence, { ...hit, offset: bad.length + 1 + hit.offset }), false);
  assert.equal(allows({ ...a, match: "sont" }, sentence, hit), false);
  assert.equal(allows({ ...a, rule: "D_N" }, sentence, hit), false);
  assert.equal(allows(a, bad, hit), false);
  assert.throws(() => checkStale([allow], [], new Set(), new Set()), /白名单条目已失效/);
});

test("baseline can only shrink, cannot include deep points or obsolete matches", () => {
  validateBaseline([entry], texts, [entry]);
  assert.throws(() => validateBaseline([entry], texts, []), /新增/);
  assert.throws(() => validateBaseline([{ ...entry, point: "present" }], texts), /深度/);
  assert.throws(() => validateBaseline([entry, entry], texts), /重复/);
  assert.throws(() => checkStale([], [entry], new Set(), new Set()), /基线条目已失效/);
});

test("IPA markup preserves original offsets, substitutions retain roles and UTF-16 spans", () => {
  const sentence = "Il [pɑʁ] /a/ [test] est là.";
  const body = requestBody(sentence);
  assert.equal(body.get("language"), "fr");
  const annotation: { text?: string; markup?: string }[] = JSON.parse(body.get("data")!).annotation;
  assert.deepEqual(
    annotation.filter((a) => a.markup).map((a) => a.markup),
    ["[pɑʁ]"],
  );
  assert.equal(annotation.map((a) => a.markup ?? a.text).join(""), sentence);
  assert.deepEqual(
    texts.get("Les enfants sont partis.")?.map((s) => s.role),
    ["distractor", "correct"],
  );
  for (const s of ["Les enfants étaient partis.", "😀 Ils parlent.", "ici elle dort."]) assert.ok(texts.has(s), s);
  assert.ok(!texts.has("😀 Ils parle."));
});

test("a blocking agreement match fails on a correct-role sentence and distinguishes distractor evidence", () => {
  const matches = new Map([...texts.keys()].map((s) => [s, s === bad ? [hit] : []] as [string, Match[]]));
  const result = analyse(texts, matches, rules, [], []);
  assert.equal(result.blocked.length, 1);
  assert.equal(result.suspects.length, 1);
  assert.equal(analyse(texts, matches, rules, [allow], []).blocked.length, 0);
  assert.equal(analyse(texts, matches, rules, [], [entry]).blocked.length, 0);
});

async function invoke(url: string, actions = "false") {
  try {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", "scripts/grammar/lt-check.ts", "--selftest"],
      { env: { ...process.env, LT_URL: url, CI: "1", GITHUB_ACTIONS: actions } },
    );
    return { code: 0, output: stdout };
  } catch (error) {
    if (!(error instanceof Error && "code" in error && "stderr" in error)) throw error;
    return { code: error.code, output: String(error.stderr) };
  }
}

test("CI alone cannot bypass LT, GitHub Actions skips service calls", async () => {
  const url = "http://127.0.0.1:9";
  const result = await invoke(url);
  assert.equal(result.code, 3);
  assert.match(result.output, /systemctl --user restart languagetool/);
  const skipped = await invoke(url, "true");
  assert.equal(skipped.code, 0);
  assert.match(skipped.output, /LanguageTool 检查已跳过/);
});

test("uncached HTTP selftest checks bad and good samples and rejects incomplete results", async (t) => {
  const seen: string[] = [];
  let incomplete = false;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const text = new URLSearchParams(body).get("text")!;
    seen.push(text);
    res.end(
      JSON.stringify({
        software: { version: "6.6", buildDate: "test" },
        warnings: { incompleteResults: incomplete },
        matches: text === bad ? [hit] : [],
      }),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const url = "http://127.0.0.1:" + address.port;
  assert.equal((await invoke(url)).code, 0);
  assert.deepEqual(seen, [bad, "Les enfants sont partis."]);
  incomplete = true;
  assert.equal((await invoke(url)).code, 3);
});

test("teaching examples exclude glosses, phonetics and intentional errors, retaining fragments", () => {
  const samples = extract({
    v: 1,
    points: [
      {
        ...point,
        rules: [
          {
            h: "titre",
            text: "texte",
            ex: [["Elle {v:parle}.", "译文"]],
            sections: [
              {
                blocks: [
                  {
                    kind: "examples",
                    items: ["un exemple", { fr: "Elle dort.", alt: "Elle sommeille.", ipa: "ɛl" }],
                  },
                  { kind: "contrast", items: [{ fr: "Ils dorment.", note: "note" }] },
                  { kind: "correction", wrong: "Ils dort.", right: "Ils dorment." },
                ],
              },
            ],
          },
        ],
        pairs: [{ a: "Nous lisons.", b: "Nous avons lu.", d: "différence" }],
        pitfalls: [{ wrong: "Erreur.", right: "Elle lit.", why: "raison" }],
        walk: { s: "Elle court.", z: "译文", steps: [] },
        drills: [
          { ...common, k: "f", s: "Il écrit.", b: [3, 8], r: [] },
          { ...common, k: "x", s: "Il lit.", q: "Lis !", a: ["Il lit.", "Il est en train de lire."] },
        ],
      },
    ],
  });
  assert.deepEqual(
    [...samples.keys()],
    [
      "Elle parle.",
      "un exemple",
      "Elle dort.",
      "Elle sommeille.",
      "Ils dorment.",
      "Elle lit.",
      "Nous lisons.",
      "Nous avons lu.",
      "Elle court.",
      "Il écrit.",
      "Lis !",
      "Il lit.",
      "Il est en train de lire.",
    ],
  );
  assert.equal(samples.get("Ils dorment.")?.length, 2);
  assert.equal(samples.get("un exemple")?.[0].role, "fragment");
  const matches = new Map(
    [...samples.keys()].map(
      (s) => [s, s === "un exemple" ? [{ ...hit, offset: 0, length: 2 }] : []] as [string, Match[]],
    ),
  );
  const result = analyse(samples, matches, rules, [], []);
  assert.equal(result.blocked.length, 0);
  assert.equal(result.hints.length, 1);
});

test("distractor evidence needs a new blocking span, never just a style hint", () => {
  const grammar = extract(data);
  const correct = "Les enfants sont partis.";
  const concord = { ...hit, offset: 0, length: 3 };
  const matches = new Map([...grammar.keys()].map((s) => [s, []] as [string, Match[]]));
  matches.set(bad, [concord]);
  matches.set(correct, [concord, { ...hit, rule: { id: "STYLE", category: { id: "STYLE" } } }]);
  assert.equal(analyse(grammar, matches, rules, [], []).suspects.length, 1);
  matches.set(correct, [hit]);
  const result = analyse(grammar, matches, rules, [], []);
  assert.equal(result.evidence.length, 1);
  assert.equal(result.suspects.length, 0);
});
