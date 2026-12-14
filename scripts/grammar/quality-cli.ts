import { scanFiles } from "./quality-scan.ts";

const [check, ...files] = process.argv.slice(2);
if (check === "history" && !files.length) {
  const { mergeBase, missingBase } = await import("./check-base.ts");
  const base = mergeBase();
  if (!base) process.exitCode = missingBase();
  else {
    const { reviewHistory } = await import("./quality-ledger.ts");
    reviewHistory(base);
  }
} else if (check === "variants" && files.length === 1 && files[0] === "--report") {
  const { reportVariants } = await import("./quality-ledger.ts");
  reportVariants();
} else if (check === "selfproof" || check === "timing") {
  const issues = scanFiles(check, files);
  for (const message of issues) console.error(message);
  console.log(check, issues.length, "problems");
  process.exitCode = issues.length ? 1 : 0;
} else {
  console.error("Expected selfproof [files...] | timing [files...] | variants --report | history");
  process.exitCode = 1;
}
