export {};

const [check, ...files] = process.argv.slice(2);
if (check === "history" && !files.length) {
  const { resolveBase, missingBase } = await import("./check-base.ts");
  const resolved = resolveBase();
  if (!resolved.base) process.exitCode = missingBase(resolved.reason, "存量台账历史检查");
  else {
    const { reviewHistory } = await import("./quality-history.ts");
    reviewHistory(resolved.base);
  }
} else if (check === "variants" && files.length === 1 && files[0] === "--report") {
  const { reportVariants } = await import("./quality-ledger.ts");
  reportVariants();
} else if (check === "selfproof" || check === "timing") {
  const { scanFiles } = await import("./quality-scan.ts");
  const issues = scanFiles(check, files);
  for (const message of issues) console.error(message);
  console.log(check, issues.length, "problems");
  process.exitCode = issues.length ? 1 : 0;
} else {
  console.error("Expected selfproof [files...] | timing [files...] | variants --report | history");
  process.exitCode = 1;
}
