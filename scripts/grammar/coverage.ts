import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { drillTier, type GrammarData } from "../../src/lib/grammar.ts";
import { stripGrammarMarks } from "../../src/lib/grammar-marks.ts";
import { inlineTokens } from "../../src/pages/grammar/inline-zh.ts";

export const COVERAGE_REQUIRED = ["interrogation", "registre-inversion", "present", "passe-compose", "imparfait", "pc-imparfait", "futur", "imperatif", "conditionnel", "cond-incertain", "subjonctif", "plus-que-parfait", "gerondif", "modaux", "art-gender", "contraction", "adj-agree", "partitif", "pluriel", "adj-place", "accord-pp", "proportion", "articles-nuances", "mise-en-relief", "nominalisation", "impersonnel", "causatif", "cond-passe", "futur-anterieur", "anteriorite", "pronoms-objet", "y-en", "double-pronoms", "adverbes", "mots-confondus", "subj-indicatif", "subj-passe", "relatifs", "relatifs-composes", "pronominaux", "passif-autres", "lieu", "place-prep", "toniques", "poss-dem", "indefinis", "participe-present", "infinitif", "passe-simple", "comparatif", "comparaison-nuances", "temps-expr", "nombres-temps", "negation", "negation-nuances", "restriction", "cest-ilest", "passif", "opposition-concession", "connecteurs", "prepositions", "verbes-prep", "cause-consequence", "but"];
type Source = { file: string; data?: unknown; error?: string };
type Dict = Record<string, unknown>;
const isObject = (x: unknown): x is Dict =>
  typeof x === "object" && x !== null && !Array.isArray(x);
const array = (x: unknown): unknown[] => (Array.isArray(x) ? x : []);
const objects = (x: unknown) => array(x).filter(isObject);
const strings = (x: unknown) =>
  array(x).filter((s): s is string => typeof s === "string");
const nonempty = (x: unknown): x is string =>
  typeof x === "string" && x.trim().length > 0;
export const normCoverageText = (s: string) =>
  stripGrammarMarks(s)
    .normalize("NFC")
    .replace(/[’‘ʼ`]/g, "'")
    .replace(/\s+/gu, " ")
    .trim();
const folded = (s: string) => normCoverageText(s).toLowerCase();

export function readCoverageDir(
  dir: string,
  display = "data/grammar/coverage",
): Source[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => {
      const file = join(display, name);
      try {
        return {
          file,
          data: JSON.parse(readFileSync(join(dir, name), "utf8")),
        };
      } catch (error) {
        return { file, error: String(error) };
      }
    });
}

type RosterEntry = { model: string; prefix: string; mode: string };
const ROSTERS: readonly (readonly RosterEntry[])[] = [
  [
    { model: "fable", prefix: "F-", mode: "draft-author" },
    { model: "astra", prefix: "A-", mode: "saw-draft" },
    { model: "opus", prefix: "O-", mode: "saw-draft" },
  ],
  [
    { model: "astra", prefix: "A-", mode: "draft-author" },
    { model: "neon", prefix: "N-", mode: "saw-draft" },
    { model: "opus", prefix: "O-", mode: "saw-draft" },
  ],
];
const idPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function checkCoverage(
  data: Pick<GrammarData, "points">,
  sources: Source[],
  required = COVERAGE_REQUIRED,
): string[] {
  const errors = new Set<string>();
  const files = new Set(sources.map((s) => basename(s.file, ".json")));
  const topics = new Map<string, string>();
  for (const id of required)
    if (!files.has(id))
      errors.add(
        `data/grammar/coverage/${id}.json - file: data/grammar/coverage/${id}.json is missing (got null)`,
      );
  for (const { file, data: raw, error } of sources) {
    let itemId = "-";
    const issue = (path: string, msg: string, got: unknown) =>
      errors.add(
        `${file} ${itemId} ${path}: ${msg} (got ${JSON.stringify(got) ?? "null"})`,
      );
    const record = (
      value: unknown,
      keys: string,
      path: string,
    ): value is Dict => {
      if (!isObject(value)) {
        issue(path, "expected object", value);
        return false;
      }
      for (const k of Object.keys(value))
        if (!keys.split(" ").includes(k))
          issue(path + "." + k, "unknown key", value[k]);
      return true;
    };
    const list = (value: unknown, path: string) => {
      if (!Array.isArray(value) || !value.length)
        issue(path, "expected nonempty array", value);
      return array(value);
    };
    const words = (value: unknown, path: string) => {
      const seen = new Set<string>();
      for (const v of list(value, path)) {
        if (!nonempty(v)) issue(path, "expected nonempty string", v);
        else if (seen.has(v)) issue(path, "duplicate reference", v);
        else seen.add(v);
      }
      return strings(value);
    };
    const unique = (set: Set<string>, id: unknown, path: string) => {
      if (!nonempty(id) || set.has(id))
        issue(path, "missing or duplicate id", id);
      else set.add(id);
    };
    if (error) {
      issue("file", error, null);
      continue;
    }
    if (!record(raw, "point v listers items candidates decisions", "file"))
      continue;
    const point = data.points.find((p) => p.id === raw.point);
    if (basename(file, ".json") !== raw.point || point?.format !== "tiered")
      issue("point", "expected matching tiered point", raw.point);
    if (raw.v !== 1) issue("v", "expected version 1", raw.v);
    const listers = list(raw.listers, "listers");
    if (listers.length !== 3)
      issue("listers", "expected three listers", listers);
    let listersValid = listers.length === 3;
    for (const l of listers) {
      if (!record(l, "model mode", "listers")) listersValid = false;
    }
    const roster = listersValid
      ? ROSTERS.find((r) =>
          r.every(
            (slot, i) =>
              isObject(listers[i]) &&
              listers[i].model === slot.model &&
              listers[i].mode === slot.mode,
          ),
        )
      : undefined;
    if (listersValid && !roster)
      issue("listers", "unexpected provenance", listers);
    const rosterModels = roster ? roster.map((r) => r.model) : [];
    const prefixByModel = new Map(
      (roster ?? []).map((r) => [r.model, r.prefix]),
    );
    const candidates = new Set<string>(),
      cited = new Set<string>(),
      items = new Set<string>(),
      decisions = new Set<string>();
    for (const c of list(raw.candidates, "candidates")) {
      if (!record(c, "id by text", "candidate")) continue;
      unique(candidates, c.id, "candidate.id");
      const prefix =
        typeof c.by === "string" ? prefixByModel.get(c.by) : undefined;
      if (
        (roster &&
          (!prefix ||
            typeof c.id !== "string" ||
            !c.id.startsWith(prefix))) ||
        !nonempty(c.text) ||
        [...c.text].length > 40
      )
        issue("candidate", "invalid nomination", c);
    }
    for (const model of rosterModels)
      if (!objects(raw.candidates).some((c) => c.by === model))
        issue("candidates", "missing lister", model);
    const claimed = new Map<string, Set<string>>();
    for (const i of list(raw.items, "items")) {
      if (
        !record(
          i,
          "id kind strength rule claim cue examples wrong drills refs from cross",
          "item",
        )
      )
        continue;
      itemId = String(i.id);
      unique(items, i.id, "id");
      if (!idPattern.test(itemId) || itemId.length < 2 || itemId.length > 60)
        issue("id", "invalid kebab-case id", i.id);
      if (
        ![
          "condition",
          "blocker",
          "exception",
          "register",
          "boundary",
          "error",
        ].includes(String(i.kind))
      )
        issue("kind", "unknown kind", i.kind);
      if (!["must", "preferred", "recognize"].includes(String(i.strength)))
        issue("strength", "unknown strength", i.strength);
      if (!nonempty(i.claim) || !/\p{Script=Han}/u.test(i.claim))
        issue("claim", "expected Chinese claim", i.claim);
      for (const c of words(i.from, "from")) {
        cited.add(c);
        if (!candidates.has(c)) issue("from", "unknown candidate", c);
      }
      for (const ref of list(i.refs, "refs")) {
        if (!record(ref, "source title topic status locator url", "refs"))
          continue;
        for (const key of ["locator", "url"])
          if (key in ref && !nonempty(ref[key]))
            issue("refs." + key, "expected nonempty string", ref[key]);
        const books = ["grevisse", "riegel", "bescherelle", "cecr"];
        if (
          ![...books, "oqlf", "academie", "other"].includes(
            String(ref.source),
          ) ||
          !nonempty(ref.title) ||
          !nonempty(ref.topic) ||
          !["unchecked", "checked"].includes(String(ref.status))
        )
          issue("refs", "invalid reference", ref);
        if (ref.status === "unchecked" && "locator" in ref)
          issue(
            "refs.locator",
            "unchecked reference with locator",
            ref.locator,
          );
        if (
          ref.status === "checked" &&
          books.includes(String(ref.source)) &&
          !nonempty(ref.locator)
        )
          issue("refs.locator", "checked book needs edition and chapter", ref);
        if (
          ref.status === "checked" &&
          ["oqlf", "other"].includes(String(ref.source)) &&
          !/^https:\/\/[^/\s]+/.test(String(ref.url))
        )
          issue("refs.url", "checked web source needs HTTPS URL", ref);
      }
      const r = point?.rules.find((r) => r.id === i.rule);
      if (!r || !point) {
        issue("rule", "unknown local rule", i.rule);
        continue;
      }
      const examples = r.ex.map(([fr]) => normCoverageText(fr));
      for (const ex of words(i.examples, "examples"))
        if (!examples.includes(normCoverageText(ex)))
          issue("examples", "expected complete rule example", ex);
      const pitfalls = (point.pitfalls ?? []).filter((p) => p.tag === r.id);
      const inline = inlineTokens(r.text)
        .filter((t) => t.kind === "wrong")
        .map((t) => normCoverageText(t.raw.slice(1)));
      const recognized = claimed.get(String(r.id)) ?? new Set<string>();
      claimed.set(String(r.id), recognized);
      const ruleTables = (point.tables ?? [])
        .filter((t) => t.tag === r.id)
        .flatMap((t) => [
          t.title,
          t.caption ?? "",
          t.note ?? "",
          ...t.headers,
          ...t.rows.flat(),
        ]);
      const haystack = [r.text, ...(r.formula ?? []), ...ruleTables];
      if (i.kind === "error") {
        if (i.strength !== "must")
          issue("strength", "error requires must", i.strength);
        for (const w of words(i.wrong, "wrong").map(normCoverageText)) {
          const pf = pitfalls.find((p) => normCoverageText(p.wrong) === w);
          if (!pf && !inline.includes(w))
            issue("wrong", "wrong form not in this rule", w);
          if (pf) haystack.push(pf.why, pf.right);
          recognized.add(w);
        }
      } else if ("wrong" in i)
        issue("wrong", "only error items may claim wrong forms", i.wrong);
      if (
        !nonempty(i.cue) ||
        !/\p{Script=Han}/u.test(i.cue) ||
        [...i.cue].length < 2 ||
        [...i.cue].length > 40 ||
        !haystack.some((h) => folded(h).includes(folded(String(i.cue))))
      )
        issue("cue", "cue missing or absent from explanation", i.cue);
      if (i.strength === "preferred" && !/推荐|更自然|更稳妥/.test(r.text))
        issue("strength", "rule lacks preference wording", r.id);
      if (
        i.strength === "recognize" &&
        ![r.text, ...ruleTables].some((s) => s.includes("读到能认"))
      )
        issue("strength", "rule lacks recognition wording", r.id);
      let active = false;
      const refs =
        i.drills === undefined && i.strength === "recognize"
          ? []
          : list(i.drills, "drills");
      for (const d of refs) {
        if (!record(d, "s b answer", "drills")) continue;
        if (!nonempty(d.s) || ("answer" in d && !nonempty(d.answer)))
          issue("drills", "invalid exercise text", d);
        if (
          "b" in d &&
          !(
            Array.isArray(d.b) &&
            d.b.length === 2 &&
            d.b.every(Number.isSafeInteger) &&
            d.b[0] >= 0 &&
            d.b[1] > d.b[0]
          )
        )
          issue("drills.b", "expected blank offsets", d.b);
        const matches = point.drills.filter(
          (x) =>
            (x.k === "x" ? x.q : x.s) === d.s &&
            (!("b" in d) ||
              ("b" in x && JSON.stringify(x.b) === JSON.stringify(d.b))) &&
            (!("answer" in d) || (x.k === "x" && x.s === d.answer)),
        );
        const x = matches[0];
        if (matches.length !== 1 || x.g !== i.rule) {
          issue("drills", "expected one retained drill on rule", d);
          continue;
        }
        if (drillTier(point, x) !== "detail") active = true;
        if (i.strength === "preferred" && x.k === "f" && x.r.length)
          issue("drills", "preference marked incorrect", d);
        if (
          (i.strength === "preferred" || i.strength === "recognize") &&
          x.k === "c" &&
          Object.values(x.e ?? {}).some((why) => /推荐|更自然|更稳妥/.test(why))
        )
          issue("drills", "preference marked incorrect", d);
        if (
          i.strength === "recognize" &&
          !(x.k === "c" || (x.k === "f" && !x.r.length))
        )
          issue("drills", "requires recognition drill", d);
      }
      if (i.strength === "must" && (!active || r.tier === "detail"))
        issue("strength", "must requires non-detail rule and drill", r.id);
      if ("cross" in i && record(i.cross, "topic owner peers", "cross")) {
        const c = i.cross;
        if (!nonempty(c.topic)) issue("cross.topic", "missing topic", c.topic);
        const refs = [c.owner, ...list(c.peers, "cross.peers")];
        const keys: string[] = [];
        for (const ref of refs) {
          if (!record(ref, "point rule", "cross.ref")) continue;
          if (!nonempty(ref.point) || !nonempty(ref.rule)) {
            issue("cross.ref", "expected point and rule ids", ref);
            continue;
          }
          if (keys.includes(ref.point + "#" + ref.rule))
            issue("cross", "duplicate endpoint", ref);
          keys.push(ref.point + "#" + ref.rule);
          const p = data.points.find((p) => p.id === ref.point);
          if (!p || !p.rules.some((t) => t.id === ref.rule))
            issue("cross", "missing referenced rule", ref);
          if (
            p &&
            p !== point &&
            ![...(point.related ?? []), ...(point.prereq ?? [])].includes(p.id)
          )
            issue("cross", "unrelated point", ref);
          const target = sources.find(
            (s) => basename(s.file, ".json") === ref.point,
          );
          if (
            target &&
            !(
              isObject(target.data) &&
              objects(target.data.items).some(
                (it) =>
                  it.rule === ref.rule &&
                  isObject(it.cross) &&
                  it.cross.topic === c.topic,
              )
            )
          )
            issue("cross", "missing reciprocal item", ref);
        }
        if (!keys.includes(point.id + "#" + r.id))
          issue("cross", "local rule absent", i.rule);
        const signature = JSON.stringify([keys[0], ...keys.slice(1).sort()]);
        const prior = topics.get(String(c.topic));
        if (prior && prior !== signature)
          issue("cross", "inconsistent owner or peers", c.topic);
        topics.set(String(c.topic), signature);
      }
    }
    itemId = "-";
    for (const id of candidates)
      if (!cited.has(id)) issue("candidates", "unclaimed candidate", id);
    if (!Array.isArray(raw.decisions))
      issue("decisions", "expected array", raw.decisions);
    for (const d of array(raw.decisions)) {
      if (
        !record(
          d,
          "id topic positions ruling reason items candidates",
          "decision",
        )
      )
        continue;
      unique(decisions, d.id, "decision.id");
      if (![d.topic, d.ruling, d.reason].every(nonempty))
        issue("decision", "missing rationale", d);
      if (roster) {
        if (
          record(d.positions, rosterModels.join(" "), "decision.positions") &&
          (Object.keys(d.positions).length < 2 ||
            !Object.values(d.positions).every(nonempty))
        )
          issue("decision.positions", "expected two positions", d.positions);
      } else if (
        !isObject(d.positions) ||
        Object.keys(d.positions).length < 2 ||
        !Object.values(d.positions).every(nonempty)
      ) {
        issue("decision.positions", "expected two positions", d.positions);
      }
      for (const id of words(d.items, "decision.items"))
        if (!items.has(id)) issue("decision.items", "unknown item", id);
      for (const id of words(d.candidates, "decision.candidates"))
        if (!candidates.has(id))
          issue("decision.candidates", "unknown candidate", id);
    }
    for (const r of point?.rules ?? []) {
      const mapped = objects(raw.items).filter((i) => i.rule === r.id);
      if (!mapped.length || !point?.drills.some((d) => d.g === r.id))
        issue("rule", "unmapped rule or missing drill", r.id);
      if (
        mapped.length &&
        mapped.every((i) => i.strength === "recognize") &&
        r.tier !== "detail"
      )
        issue("tier", "recognition-only rule requires detail", r.id);
      for (const t of inlineTokens(r.text))
        if (
          t.kind === "wrong" &&
          !claimed.get(String(r.id))?.has(normCoverageText(t.raw.slice(1)))
        )
          issue("wrong", "unclaimed inline wrong form", t.raw);
    }
    for (const pf of point?.pitfalls ?? [])
      if (!claimed.get(String(pf.tag))?.has(normCoverageText(pf.wrong)))
        issue("wrong", "unclaimed pitfall", pf.wrong);
  }
  return [...errors].sort();
}

/** Summarize successfully validated files. Drill counts refer to distinct retained exercises. */
export function coverageStats(
  data: Pick<GrammarData, "points">,
  sources: Source[],
): string[] {
  return sources.flatMap(({ data: raw }) => {
    if (!isObject(raw)) return [];
    const p = data.points.find((p) => p.id === raw.point);
    if (!p) return [];
    const items = objects(raw.items);
    const distribution = ["must", "preferred", "recognize"].map(
      (s) => s + " " + items.filter((i) => i.strength === s).length,
    );
    const rules = new Set(items.map((i) => i.rule));
    const pitfalls = p.pitfalls ?? [];
    const mapped = pitfalls.filter((pf) =>
      items.some(
        (i) =>
          i.rule === pf.tag &&
          strings(i.wrong)
            .map(normCoverageText)
            .includes(normCoverageText(pf.wrong)),
      ),
    );
    const drills = p.drills.filter((d) =>
      items.some(
        (i) =>
          i.rule === d.g &&
          objects(i.drills).some(
            (ref) =>
              ref.s === (d.k === "x" ? d.q : d.s) &&
              (!("answer" in ref) || ref.answer === d.s) &&
              (!("b" in ref) ||
                ("b" in d && JSON.stringify(d.b) === JSON.stringify(ref.b))),
          ),
      ),
    );
    return [
      `coverage  ${p.id}  ${items.length} items (${distribution.join(" · ")}) → ${rules.size}/${p.rules.length} rules, ${mapped.length}/${pitfalls.length} pitfalls, ${drills.length} drills cited`,
    ];
  });
}
