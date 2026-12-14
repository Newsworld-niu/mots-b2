import { scanFiles } from "./quality-scan.ts";

const [check, ...files] = process.argv.slice(2);
if (check !== "selfproof" && check !== "timing") throw Error("Expected selfproof or timing");
const issues = scanFiles(check, files);
for (const message of issues) console.error(message);
console.log(check, issues.length, "problems");
process.exitCode = issues.length ? 1 : 0;
