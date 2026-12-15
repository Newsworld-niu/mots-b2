import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fillDrill } from "../../src/lib/drill-fill.ts";
import { answerOf, joinOrderTokens, stripGrammarMarks, type GrammarData } from "../../src/lib/grammar.ts";
import { COVERAGE_REQUIRED } from "./coverage.ts";
import { hasVisibleClue, keywords } from "./distractors.ts";
import { atlasPath, baseFile, missingBase, parseBase, readJson, resolveBase, root } from "./check-base.ts";

const url = process.env.LT_URL ?? "http://127.0.0.1:8081/v2/check";
const rulesPath = "data/grammar/checks/lt-rules.json";
const allowPath = "data/grammar/checks/lt-allow.json";
const baselinePath = "data/grammar/checks/lt-baseline.json";
const output = resolve(root, "output");
const PROTECTED = ["ACCORD_SUJET_VERBE", "ACCORD_R_PERS_VERBE", "ETRE_VPPA_OU_ADJ", "D_N"];
const extractorVersion = 1;

export interface Match {
  rule: { id: string; category: { id: string } };
  message: string;
  replacements: { value: string }[];
  offset: number;
  length: number;
}
export interface Rules {
  blockCategories: string[];
  blockRules: string[];
  hintRules: Record<string, string>;
}
type Span = { text: string; rule: string; match: string };
type Allow = Span & { offset?: number; why: string };
type Entry = Span & { point: string };
type Source = { point: string; at: string } & (
  | { role: "correct" | "fragment" }
  | { role: "distractor"; correct: string; option: string; reason: string; clue: boolean }
);
type Texts = Map<string, Source[]>;
const normalize = (s: string) => s.normalize("NFC").replace(/\s+/gu, " ").trim();
const span = (s: string, m: Match) => s.slice(m.offset, m.offset + m.length);
const allowKey = (a: Allow) => JSON.stringify([a.text, a.rule, a.match, a.offset]);
const entryKey = (e: Entry) => JSON.stringify([e.point, e.text, e.rule, e.match]);

export function extract(data: GrammarData) {
  const texts: Texts = new Map();
  const clean = (s: string) => normalize(stripGrammarMarks(s));
  function add(text: string, source: Source) {
    if (!text) throw new Error("抽取到空句 " + source.point + " " + source.at);
    if (!texts.has(text)) texts.set(text, []);
    texts.get(text)!.push(source);
  }
  for (const p of data.points) {
    const point = p.id;
    const example = (s: string, at: string) => {
      const text = clean(s);
      add(text, { point, at, role: /[.!?…»"]$/.test(text) ? "correct" : "fragment" });
    };
    p.rules.forEach((rule, i) => {
      const path = "rules." + i;
      rule.ex.forEach(([fr], j) => example(fr, path + ".ex." + j));
      rule.sections?.forEach((sec, j) =>
        sec.blocks.forEach((b, k) => {
          const at = path + ".sections." + j + ".blocks." + k;
          if (b.kind === "examples")
            b.items.forEach((item, n) => {
              const id = at + ".items." + n;
              if (typeof item === "string") example(item, id);
              else {
                example(item.fr, id + ".fr");
                if (item.alt) example(item.alt, id + ".alt");
              }
            });
          if (b.kind === "contrast") b.items.forEach((item, n) => example(item.fr, at + ".items." + n + ".fr"));
          if (b.kind === "correction") example(b.right, at + ".right");
        }),
      );
    });
    p.pitfalls?.forEach((f, i) => example(f.right, "pitfalls." + i + ".right"));
    p.pairs?.forEach((pair, i) => {
      example(pair.a, "pairs." + i + ".a");
      example(pair.b, "pairs." + i + ".b");
    });
    if (p.walk) example(p.walk.s, "walk.s");
    p.drills.forEach((d, i) => {
      const path = "drills." + i;
      const correct = (s: string, field: string) =>
        add(clean(s), { point, at: path + "." + field, role: "correct" });
      if (d.k === "x") {
        correct(d.q, "q");
        d.a.forEach((s, j) => correct(s, "a." + j));
      } else if (d.k === "o") {
        correct(d.s, "s");
        d.alts?.forEach((alt, j) => correct(joinOrderTokens(alt, d.p), "alts." + j));
      } else {
        // b indexes the unmodified JS string (UTF-16), before markup removal or NFC.
        const fill = (form: string) => fillDrill(d, form);
        if (d.k === "t") d.a.forEach((a, j) => correct(fill(a), "a." + j));
        else if (d.k === "f") {
          if (!d.r.length) correct(d.s, "s");
          d.r.forEach((r, j) => correct(fill(r), "r." + j));
        } else {
          correct(d.s, "s");
          d.o.forEach((option, j) => {
            if (option === answerOf(d)) return;
            const reason = d.e?.[option] ?? "";
            add(clean(fill(option)), {
              point,
              at: path + ".o." + j,
              role: "distractor",
              correct: clean(d.s),
              option,
              reason,
              clue: hasVisibleClue(d, option, reason, keywords),
            });
          });
        }
      }
    });
  }
  return texts;
}

const validString = (x: unknown) => typeof x === "string" && x.trim().length > 0;
export function validateRules(rules: Rules) {
  for (const list of [rules.blockCategories, rules.blockRules])
    if (!Array.isArray(list) || !list.every(validString)) throw new Error("无效的阻塞规则表");
  if (!rules.hintRules || typeof rules.hintRules !== "object" || Array.isArray(rules.hintRules))
    throw new Error("无效的提示规则表");
  for (const [rule, why] of Object.entries(rules.hintRules)) {
    if (PROTECTED.includes(rule)) throw new Error("受保护规则不得降级 " + rule);
    if (!validString(rule) || typeof why !== "string" || why.trim().length < 8)
      throw new Error("提示规则理由不足 " + rule);
  }
}
export const isBlock = (m: Match, r: Rules) =>
  r.blockRules.includes(m.rule.id) ||
  (r.blockCategories.includes(m.rule.category.id) && !Object.hasOwn(r.hintRules, m.rule.id));
export const allows = (a: Allow, text: string, m: Match) =>
  a.text === text &&
  a.rule === m.rule.id &&
  a.match === span(text, m) &&
  (a.offset === undefined || a.offset === m.offset);

function unique<T extends Span>(items: T[], key: (i: T) => string) {
  if (!Array.isArray(items)) throw new Error("配置必须是数组");
  const seen = new Set<string>();
  for (const item of items) {
    if (
      !validString(item.rule) ||
      !validString(item.text) ||
      !validString(item.match) ||
      !item.text.includes(item.match)
    )
      throw new Error("无效的句子、规则或片段 " + key(item));
    if (seen.has(key(item))) throw new Error("重复条目 " + key(item));
    seen.add(key(item));
  }
}
export function validateAllow(items: Allow[], texts: Texts) {
  unique(items, allowKey);
  for (const a of items) {
    if (!texts.get(a.text)?.some((s) => s.role === "correct"))
      throw new Error("白名单条目已失效，找不到正确句 " + a.text);
    if (
      typeof a.why !== "string" ||
      a.why.trim().length < 8 ||
      /^(?:误报|白名单|忽略|无需修改|语法正确|没有问题|检查错误|工具误判|这句话是正确的|LanguageTool|LT|[，。、！\s])+$/iu.test(
        a.why,
      )
    )
      throw new Error("白名单缺少具体理由 " + a.text);
    if (
      a.offset !== undefined &&
      (!Number.isInteger(a.offset) || a.offset < 0 || !a.text.startsWith(a.match, a.offset))
    )
      throw new Error("白名单偏移错误 " + a.text);
  }
}
export function validateBaseline(items: Entry[], texts: Texts, previous?: Entry[]) {
  unique(items, entryKey);
  const old = previous && new Set(previous.map(entryKey));
  for (const e of items) {
    if (COVERAGE_REQUIRED.includes(e.point)) throw new Error("深度点不得进入基线 " + e.point);
    if (!texts.get(e.text)?.some((s) => s.point === e.point && s.role === "correct"))
      throw new Error("基线条目已失效 " + entryKey(e));
    if (old && !old.has(entryKey(e))) throw new Error("基线不得新增 " + entryKey(e));
  }
}
export function checkStale(allow: Allow[], baseline: Entry[], used: Set<string>, covered: Set<string>) {
  const errors = [
    ...allow.filter((a) => !used.has(allowKey(a))).map((a) => "白名单条目已失效 " + allowKey(a)),
    ...baseline
      .filter((e) => !covered.has(entryKey(e)))
      .map((e) => "基线条目已失效 " + entryKey(e) + "，请运行 --prune-baseline"),
  ];
  if (errors.length) throw new Error(errors.join("\n"));
}

export function requestBody(text: string) {
  const body = new URLSearchParams({ language: "fr" });
  const annotation: ({ text: string } | { markup: string })[] = [];
  let start = 0;
  for (const m of text.matchAll(/\/[^/\n]+\/|\[[^\]\n]+\]/gu)) {
    if (!/[ɑɛəɔøœʁʃʒɲŋɥ̃ˈːɡɐɪʊɹʀɒɜɾɨɯɤɚˌ‿]/u.test(m[0])) continue;
    if (start < m.index) annotation.push({ text: text.slice(start, m.index) });
    annotation.push({ markup: m[0] });
    start = m.index + m[0].length;
  }
  if (!annotation.length) body.set("text", text);
  else {
    if (start < text.length) annotation.push({ text: text.slice(start) });
    body.set("data", JSON.stringify({ annotation }));
  }
  return body;
}

class ServiceError extends Error {}
interface ResponseData {
  software: { version: string; buildDate: string };
  warnings?: { incompleteResults?: boolean };
  matches: Match[];
}
async function request(body: URLSearchParams, signal?: AbortSignal) {
  try {
    const timeout = AbortSignal.timeout(15000);
    const response = await fetch(url, {
      method: "POST",
      body,
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    });
    if (response.status !== 200)
      throw new Error("HTTP " + response.status + " " + (await response.text()).slice(0, 300));
    const result: ResponseData = await response.json();
    if (
      result.warnings?.incompleteResults ||
      !Array.isArray(result.matches) ||
      result.matches.some(
        (m) =>
          !m.rule?.id ||
          !m.rule.category?.id ||
          !Number.isInteger(m.offset) ||
          m.offset < 0 ||
          !Number.isInteger(m.length) ||
          m.length < 0 ||
          typeof m.message !== "string" ||
          !Array.isArray(m.replacements) ||
          m.replacements.some((r) => typeof r.value !== "string"),
      )
    )
      throw new Error("响应不完整或格式无效");
    return result;
  } catch (cause) {
    throw new ServiceError(String(cause), { cause });
  }
}
async function selftest(rules: Rules) {
  const bad = await request(requestBody("Les enfants est partis."));
  const good = await request(requestBody("Les enfants sont partis."));
  const { version, buildDate } = bad.software ?? {};
  if (
    !version ||
    !buildDate ||
    !bad.matches.some(
      (m) => isBlock(m, rules) && ["ACCORD_SUJET_VERBE", "ETRE_VPPA_OU_ADJ"].includes(m.rule.id),
    ) ||
    good.matches.some((m) => isBlock(m, rules))
  )
    throw new ServiceError("自检失败：软件版本或正反例配合检查不符合预期");
  console.log("LanguageTool 自检通过", version, buildDate);
  return { version, buildDate };
}
async function checkTexts(texts: Texts, software: ResponseData["software"]) {
  const dir = resolve(output, "lt-cache");
  mkdirSync(dir, { recursive: true });
  const queue = texts.keys();
  const cancel = new AbortController();
  const results = new Map<string, Match[]>();
  let hits = 0;
  async function worker() {
    while (!cancel.signal.aborted) {
      const next = queue.next();
      if (next.done) return;
      const text = next.value;
      const body = requestBody(text);
      const key = createHash("sha256")
        .update(
          JSON.stringify([url, software.version, software.buildDate, "fr", body.toString(), extractorVersion]),
        )
        .digest("hex");
      const file = resolve(dir, key + ".json");
      if (existsSync(file)) {
        results.set(text, JSON.parse(readFileSync(file, "utf8")));
        hits++;
        continue;
      }
      const { matches } = await request(body, cancel.signal);
      const tmp = file + "." + randomUUID();
      writeFileSync(tmp, JSON.stringify(matches));
      renameSync(tmp, file);
      results.set(text, matches);
    }
  }
  const workers = Array.from({ length: 6 }, () => worker());
  try {
    await Promise.all(workers);
  } catch (cause) {
    cancel.abort();
    await Promise.allSettled(workers);
    throw cause;
  }
  console.log("去重句子", texts.size, "缓存命中", hits);
  return results;
}

type Finding = Entry & { at: string; offset: number; message: string; suggestions: string[] };
export function analyse(
  texts: Texts,
  matches: Map<string, Match[]>,
  rules: Rules,
  allow: Allow[],
  baseline: Entry[],
) {
  const blocked: Finding[] = [],
    hints: Finding[] = [],
    exempt: Finding[] = [],
    known: Finding[] = [];
  const suspects: Source[] = [],
    evidence: { source: Source; text: string; rules: string[] }[] = [];
  const used = new Set<string>(),
    covered = new Set<string>();
  const baselineKeys = new Set(baseline.map(entryKey));
  for (const [text, sources] of texts) {
    const found = matches.get(text)!;
    for (const source of sources) {
      if (source.role === "distractor") {
        const original = matches.get(source.correct)!;
        const novel = found.filter(
          (m) =>
            isBlock(m, rules) &&
            !original.some((o) => o.rule.id === m.rule.id && span(source.correct, o) === span(text, m)),
        );
        if (novel.length) evidence.push({ source, text, rules: novel.map((m) => m.rule.id) });
        else if (!source.clue) suspects.push(source);
        continue;
      }
      for (const m of found) {
        const finding: Finding = {
          point: source.point,
          at: source.at,
          text,
          rule: m.rule.id,
          match: span(text, m),
          offset: m.offset,
          message: m.message,
          suggestions: m.replacements.map((r) => r.value),
        };
        if (source.role === "fragment" || !isBlock(m, rules)) {
          hints.push(finding);
          continue;
        }
        const exceptions = allow.filter((a) => allows(a, text, m));
        if (exceptions.length) {
          for (const a of exceptions) used.add(allowKey(a));
          exempt.push(finding);
        } else if (baselineKeys.has(entryKey(finding))) {
          covered.add(entryKey(finding));
          known.push(finding);
        } else blocked.push(finding);
      }
    }
  }
  return { blocked, hints, exempt, known, suspects, evidence, used, covered };
}

function writeBaseline(entries: Entry[]) {
  writeFileSync(resolve(root, baselinePath), JSON.stringify({ entries }, null, 2) + "\n");
}

function changedPoints(
  base: string,
  current: GrammarData,
  texts: Texts,
  allow: Allow[],
  entries: Entry[],
  oldEntries?: Entry[],
) {
  const reasons: string[] = [];
  const points = new Set<string>();
  for (const file of [rulesPath, "src/lib/drill-fill.ts", "scripts/grammar/lt-check.ts", "scripts/grammar/coverage.ts"]) {
    if (baseFile(base, file) !== readFileSync(resolve(root, file), "utf8"))
      reasons.push(file + " 变化，检查全部点");
  }
  if (reasons.length) return { points: new Set(current.points.map((p) => p.id)), reasons };
  const previous = baseFile(base, atlasPath);
  if (previous === undefined) throw new Error("基准缺失 " + atlasPath + "，请先运行 git fetch origin main");
  const old = new Map(parseBase<GrammarData>(previous, atlasPath).points.map((p) => [p.id, JSON.stringify(p)]));
  for (const p of current.points) if (old.get(p.id) !== JSON.stringify(p)) points.add(p.id);
  reasons.push("与 " + base + " 比较各点");
  const prior = baseFile(base, allowPath);
  const oldAllow = prior === undefined ? [] : parseBase<Allow[]>(prior, allowPath);
  function delta<T>(left: T[], right: T[]) {
    const a = new Set(left.map((x) => JSON.stringify(x))),
      b = new Set(right.map((x) => JSON.stringify(x)));
    return [...left.filter((x) => !b.has(JSON.stringify(x))), ...right.filter((x) => !a.has(JSON.stringify(x)))];
  }
  const changes = delta(oldAllow, allow);
  if (changes.length) reasons.push("白名单变化");
  for (const a of changes) for (const s of texts.get(a.text) ?? []) points.add(s.point);
  const diff = delta(oldEntries ?? [], entries);
  if (diff.length) reasons.push("基线变化");
  for (const e of diff) points.add(e.point);
  return { points, reasons };
}

function usage() {
  console.error(
    "Usage: lt-check.ts [--selftest | --points a,b | --deep | --full | --write-baseline | --prune-baseline]",
  );
  return 2;
}

async function main(args: string[]) {
  const mode = args[0] ?? "changed";
  if (
    args.length &&
    (mode === "--points"
      ? args.length !== 2
      : args.length !== 1 ||
        !["--selftest", "--full", "--deep", "--write-baseline", "--prune-baseline"].includes(mode))
  )
    return usage();
  const rules = readJson<Rules>(rulesPath);
  validateRules(rules);
  const ci = process.env.GITHUB_ACTIONS === "true";
  if (ci) console.log("LanguageTool 检查已跳过（GITHUB_ACTIONS=true），本地门禁必须跑 LT");
  if (mode === "--selftest") {
    if (!ci) await selftest(rules);
    return 0;
  }
  const current = readJson<GrammarData>(atlasPath);
  const all = new Set(current.points.map((p) => p.id));
  const explicit = mode === "--points" ? args[1].split(",") : [];
  if (explicit.some((p) => !all.has(p))) return usage();
  const texts = extract(current);
  const allow = readJson<Allow[]>(allowPath);
  validateAllow(allow, texts);
  const resolved = resolveBase();
  const base = resolved.base;
  const prior = base ? baseFile(base, baselinePath) : undefined;
  const old = prior === undefined ? undefined : parseBase<{ entries: Entry[] }>(prior, baselinePath).entries;
  if (base && prior === undefined) console.log("首次引入，不做只能变小校验");
  if (mode === "--write-baseline" && (!base || prior !== undefined))
    throw new Error("仅首次引入可写基线，需有效基准");
  const entries =
    mode === "--write-baseline" && !existsSync(resolve(root, baselinePath))
      ? []
      : readJson<{ entries: Entry[] }>(baselinePath).entries;
  // Pruning may also remove sentences which disappeared altogether.
  const active =
    mode === "--prune-baseline"
      ? entries.filter(
          (e) =>
            !COVERAGE_REQUIRED.includes(e.point) &&
            texts.get(e.text)?.some((s) => s.point === e.point && s.role === "correct"),
        )
      : entries;
  validateBaseline(active, texts, old);
  if (!base && (mode === "changed" || ci))
    return missingBase(resolved.reason, ci ? "LT 基线只减校验" : "LT 增量差异检查");
  if (ci) return 0;
  let points = all;
  let reasons = ["全量"];
  if (mode === "changed") ({ points, reasons } = changedPoints(base!, current, texts, allow, entries, old));
  if (mode === "--points") {
    points = new Set(explicit);
    reasons = ["指定点"];
  }
  if (mode === "--deep") {
    points = new Set(COVERAGE_REQUIRED);
    reasons = ["已要求深度覆盖的点"];
  }
  console.log(
    "模式",
    mode,
    reasons.join("；"),
    points.size,
    "点",
    points.size < all.size ? [...points].join(",") : "",
  );
  const selected: Texts = new Map();
  for (const [text, sources] of texts) {
    const relevant = sources.filter((s) => points.has(s.point));
    if (relevant.length) selected.set(text, relevant);
  }
  const software = await selftest(rules);
  // Deep runs must also verify individual exemptions outside the selected points.
  // Do not count these sentences towards the deep-point metrics.
  const requested = new Map(selected);
  if (mode === "--deep") for (const a of allow) requested.set(a.text, texts.get(a.text)!);
  const matches = await checkTexts(requested, software);
  const { used, covered, ...report } = analyse(selected, matches, rules, allow, active);
  if (mode === "--deep")
    for (const a of allow) {
      if (matches.get(a.text)!.some((m) => isBlock(m, rules) && allows(a, a.text, m))) used.add(allowKey(a));
    }
  const { blocked, known, exempt, suspects, evidence, hints } = report;
  console.log(
    "原始阻塞",
    blocked.length + known.length + exempt.length,
    "豁免",
    exempt.length,
    "基线",
    known.length,
    "净阻塞",
    blocked.length,
  );
  console.log("提示", hints.length, "可机械排除", evidence.length, "疑似合法干扰项", suspects.length);
  for (const f of blocked) console.error(f.point, f.at, f.text, f.rule, f.offset, f.match, f.message);
  for (const s of suspects.slice(0, 30))
    if (s.role === "distractor") console.log("疑似合法干扰项", s.point, s.at, s.correct, s.option, s.reason);
  writeFileSync(
    resolve(output, "lt-report.json"),
    JSON.stringify({ mode, reasons, points: [...points], ...report }, null, 2) + "\n",
  );
  if (mode === "--prune-baseline") {
    writeBaseline(active.filter((e) => covered.has(entryKey(e))));
  } else {
    checkStale(
      allow.filter((a) => mode === "--deep" || selected.get(a.text)?.some((s) => s.role === "correct")),
      entries.filter((e) => points.has(e.point)),
      used,
      covered,
    );
  }
  if (mode === "--write-baseline") {
    const initial = new Map(entries.map((e) => [entryKey(e), e]));
    for (const { point, text, rule, match } of blocked) {
      if (COVERAGE_REQUIRED.includes(point)) continue;
      const e = { point, text, rule, match };
      initial.set(entryKey(e), e);
    }
    writeBaseline([...initial.values()]);
    console.log("已写非深度点基线", initial.size, "条，请运行 --full 复核");
    return blocked.some((f) => COVERAGE_REQUIRED.includes(f.point)) ? 1 : 0;
  }
  return blocked.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      if (error instanceof ServiceError) {
        console.error(
          "LanguageTool 服务不可用",
          url,
          error.message,
          "\nsystemctl --user restart languagetool\nsystemctl --user status languagetool",
        );
        process.exitCode = 3;
      } else {
        console.error(error);
        process.exitCode = 1;
      }
    });
}
