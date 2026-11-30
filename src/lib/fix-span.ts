/** The smallest whole-word span to underline in a fix drill (zero dependencies: shared by store/grammar and the drill compiler). */

/** Compute the minimal whole-word diff span `[b0, b1]` in `wrong` and corresponding replacement in `right`. */
export function minimalFixSpan(wrong: string, right: string): { b: [number, number]; r: string } {
  if (!wrong || wrong === right) return { b: [0, wrong.length], r: right };
  const isSep = (ch: string | undefined) => !ch || /\s/.test(ch);
  let p = 0;
  let lastWordBoundary = 0;
  const minLen = Math.min(wrong.length, right.length);
  while (p < minLen && wrong[p] === right[p]) {
    if (/\s/.test(wrong[p])) lastWordBoundary = p + 1;
    p++;
  }
  if (p === minLen && isSep(wrong[p]) && isSep(right[p])) lastWordBoundary = p;
  const b0 = lastWordBoundary;

  let ws = wrong.length;
  let rs = right.length;
  let b1 = wrong.length;
  let r1 = right.length;
  while (ws > b0 && rs > b0 && wrong[ws - 1] === right[rs - 1]) {
    ws--;
    rs--;
    if (/\s/.test(wrong[ws])) {
      b1 = ws;
      r1 = rs;
    }
  }
  if (ws === b0 && isSep(wrong[ws - 1]) && isSep(right[rs - 1])) {
    b1 = ws;
    r1 = rs;
  }

  // Pure insertion between spaces: include one adjacent word so the underlined span is non-empty.
  if (b0 >= b1) {
    if (b1 < wrong.length) {
      let nextSpace = b1;
      if (/\s/.test(wrong[nextSpace])) nextSpace++;
      while (nextSpace < wrong.length && !/\s/.test(wrong[nextSpace])) nextSpace++;
      const tailLen = wrong.length - nextSpace;
      return { b: [b0, nextSpace], r: right.slice(b0, right.length - tailLen).trim() };
    }
    let prevSpace = Math.max(0, b0 - 1);
    while (prevSpace > 0 && /\s/.test(wrong[prevSpace - 1])) prevSpace--;
    while (prevSpace > 0 && !/\s/.test(wrong[prevSpace - 1])) prevSpace--;
    return { b: [prevSpace, wrong.length], r: right.slice(prevSpace).trim() };
  }

  // Pure deletion of word(s): include one adjacent word so the replacement is non-empty.
  if (!right.slice(b0, r1).trim()) {
    if (b0 > 0) {
      let nb0 = b0;
      while (nb0 > 0 && /\s/.test(wrong[nb0 - 1])) nb0--;
      while (nb0 > 0 && !/\s/.test(wrong[nb0 - 1])) nb0--;
      return { b: [nb0, b1], r: right.slice(nb0, r1).trim() };
    }
    if (b1 < wrong.length) {
      let nb1 = b1;
      let nr1 = r1;
      while (nb1 < wrong.length && /\s/.test(wrong[nb1])) {
        nb1++;
        nr1++;
      }
      while (nb1 < wrong.length && !/\s/.test(wrong[nb1])) {
        nb1++;
        nr1++;
      }
      return { b: [b0, nb1], r: right.slice(b0, nr1).trim() };
    }
  }

  return { b: [b0, b1], r: right.slice(b0, r1) };
}
