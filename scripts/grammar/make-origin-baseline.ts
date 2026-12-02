/* Write origin-rule-baseline.json: the fingerprint (French forms, [IPA], *wrong forms) of every rule text of a
 * published atlas, before its rules were structured.
 *
 *   npx tsx scripts/grammar/make-origin-baseline.ts [git ref]     (default: the ref recorded in the file)
 *
 * The baseline is frozen: write it again only from an atlas whose rule texts were all hand-written (no sections).
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { GrammarData } from "../../src/lib/grammar.ts";
import { ruleFingerprint } from "./baseline.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const OUT = resolve(import.meta.dirname, "origin-rule-baseline.json");
const previous = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as { ref: string }) : undefined;
const ref = process.argv[2] ?? previous?.ref ?? "origin/main";
const commit = execFileSync("git", ["rev-parse", ref], { cwd: ROOT, encoding: "utf8" }).trim();
const data: GrammarData = JSON.parse(execFileSync("git", ["show", `${commit}:public/atlas/grammar.json`], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 << 20 }));

const lines: string[] = [];
for (const p of data.points)
  p.rules.forEach((r, i) => {
    if (r.sections) throw new Error(`${p.id} r${i} is structured at ${commit}: the baseline is taken from hand-written texts only`);
    lines.push(`    ${JSON.stringify(`${p.id}:r${i}`)}: ${JSON.stringify(ruleFingerprint(r.text))}`);
  });
// one rule per line: a reviewer reads a change to the baseline rule by rule
writeFileSync(OUT, `{\n  "ref": ${JSON.stringify(commit)},\n  "points": ${data.points.length},\n  "rules": {\n${lines.join(",\n")}\n  }\n}\n`);
console.log(`${lines.length} rules of ${data.points.length} points from ${commit} → ${OUT}`);
