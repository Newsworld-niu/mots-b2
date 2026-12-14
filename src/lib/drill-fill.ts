import type { FixDrill } from "./grammar";

type Blank = Pick<FixDrill, "s" | "b">;
const elided = /['’‘`ʼ]$/u;

/** Substitute exactly the proposed form (even a distractor), adjusting only the elision boundary. */
export function fillParts(d: Blank, form: string): [string, string, string] {
  const [start, end] = d.b;
  let after = d.s.slice(end);
  if (elided.test(form)) after = after.trimStart();
  else if (elided.test(d.s.slice(start, end)) && /^\p{L}/u.test(after)) after = " " + after;
  return [d.s.slice(0, start), form, after];
}

export const fillDrill = (d: Blank, form: string) => fillParts(d, form).join("");
