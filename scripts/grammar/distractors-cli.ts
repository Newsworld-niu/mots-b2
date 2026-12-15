import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GrammarData } from "../../src/lib/grammar.ts";
import { atlasPath, baseFile, missingBase, parseBase, readJson, resolveBase, root } from "./check-base.ts";
import { buildConjIndex, checkChangedClues, checkDistractors, describeIssue, keywords } from "./distractors.ts";

function main(args: string[]) {
  if (args.length !== 1 || !["--changed", "--hints"].includes(args[0])) {
    console.error("Usage: distractors-cli.ts --changed | --hints");
    return 2;
  }
  const current = readJson<GrammarData>(atlasPath);
  if (args[0] === "--hints") {
    const hints = checkDistractors(current, buildConjIndex(readJson("public/atlas/conj.json"))).filter(
      (i) => i.level === "hint",
    );
    mkdirSync(resolve(root, "output"), { recursive: true });
    writeFileSync(resolve(root, "output/distractor-hints.json"), JSON.stringify(hints, null, 2));
    for (const code of ["H1", "H2"]) console.log(code, hints.filter((i) => i.code === code).length);
    return 0;
  }
  const resolved = resolveBase();
  const text = resolved.base ? baseFile(resolved.base, atlasPath) : undefined;
  if (text === undefined) {
    return missingBase(
      resolved.base ? `基准提交 ${resolved.base.slice(0, 8)} 缺少 ${atlasPath}` : resolved.reason,
      "C1 干扰项可见线索检查",
    );
  }
  const problems = checkChangedClues(parseBase(text, atlasPath), current, keywords);
  for (const issue of problems) console.error(describeIssue(issue));
  console.log("C1", problems.length);
  return problems.length ? 1 : 0;
}
process.exitCode = main(process.argv.slice(2));
