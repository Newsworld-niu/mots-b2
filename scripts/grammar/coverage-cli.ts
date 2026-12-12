import { buildConjIndex, checkDistractors, describeIssue } from "./distractors.ts";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { drillTier, type GrammarData } from "../../src/lib/grammar.ts";
import { checkCoverage, coverageStats, readCoverageDir } from "./coverage.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const atlas: GrammarData = JSON.parse(
  readFileSync(resolve(root, "public/atlas/grammar.json"), "utf8"),
);
const [cmd, id] = process.argv.slice(2);
const point = atlas.points.find((p) => p.id === id);
if (cmd === "check") {
  const sources = readCoverageDir(resolve(root, "data/grammar/coverage"));
  const problems = checkCoverage(atlas, sources);
  const index = buildConjIndex(JSON.parse(readFileSync(resolve(root, "public/atlas/conj.json"), "utf8")));
  problems.push(...checkDistractors(atlas, index).filter(i => i.level === "error").map(describeIssue));
  if (problems.length) {
    console.error(problems.join("\n"));
    process.exitCode = 1;
  } else {
    console.log(coverageStats(atlas, sources).join("\n"));
    console.log("0 problems");
  }
} else if (cmd === "drills" && point) {
  console.log("k\tg\tdrillTier\ts/q\tb\tanswer");
  for (const d of point.drills)
    console.log(
      [
        d.k,
        d.g,
        drillTier(point, d),
        d.k === "x" ? d.q : d.s,
        "b" in d ? JSON.stringify(d.b) : "",
        d.k === "x" ? d.s : "",
      ].join("\t"),
    );
} else {
  console.error("Usage: coverage-cli.ts check | drills <point>");
  process.exitCode = 2;
}
