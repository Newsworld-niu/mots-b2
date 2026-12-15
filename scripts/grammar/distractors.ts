import { readFileSync } from "node:fs";
import type { ConjVerb } from "../../src/lib/conjugation.ts";
import { drillIdentity } from "../../src/lib/drill-id.ts";
import { answerOf, stripGrammarMarks, type ChoiceDrill, type GrammarData } from "../../src/lib/grammar.ts";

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
  function record(form: string, key: string) {
    const word = lower(form);
    if (!word) return;
    if (!legal.has(word)) legal.set(word, new Set());
    legal.get(word)!.add(key);
  }
  for (const verb of Object.values(conj.verbs)) {
    for (const [tense, forms] of Object.entries(verb.f))
      forms.forEach((form, person) => record(form, tense + ":" + person));
    for (const [key, forms] of Object.entries(verb.alt ?? {})) for (const form of forms) record(form, key);
    for (const forms of Object.values(verb.tr ?? {})) for (const form of forms) fake.add(lower(form));
  }
  return { legal, fake };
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
            ? /冠词|介词|限定词/.test(d.h)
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
