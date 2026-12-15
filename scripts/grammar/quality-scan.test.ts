import test from "node:test";
import assert from "node:assert/strict";
import { scan, scanFiles } from "./quality-scan.ts";

test("selfproof follows collections and alias bindings, but not independent values or reversed orders", () => {
  for (const code of [
    "for (const v of d.a) checkTyped(v, d.a)",
    "const a = d.r; a.forEach(v => checkTyped(v, [...d.r]))",
    "const {answer: a} = s; const [x] = a; checkTyped(x, s.answer)",
    "const x=d; const {r}=x; gradeWritten(d,r[0])",
    "for (const {a} of drills) a.map(x=>a.includes(x))",
    "for (const alt of d.alts ?? []) orderRight(d, alt)",
    "orderRight(d,[...d.t])",
    "const {a: arr}=d; const copy=[...arr]; checkTyped(copy[0], arr)",
    "const x=d.a.at(1); checkTyped(x,d.a)",
    "const verify = checkTyped; verify(d.a[0],d.a)",
    "for (const ans of q.answers) q.grade(ans)",
    "let selected; selected = d.a; selected.forEach(v => checkTyped(v,d.a))",
    "const accepted = Array.from(slot.answer); gradeSlot(slot, accepted[1], context)",
    "const {a}=d; for(const v of a.filter(Boolean)) checkTyped(v,a)",
    "const {a}=d; for(const [i,v] of a.entries()) checkTyped(v,a)",
  ])
    assert.equal(scan("selfproof", "test.ts", code).length, 1, code);
  assert.deepEqual(
    scan(
      "selfproof",
      "test.tsx",
      `
    for (const input of sample.right) checkTyped(input,d.a)
    orderRight(d, [...d.t].reverse())
    assert.ok(d.o.includes(d.a[0]))
    for(const x of d.a) assert.ok(x.trim().length)
    d.a.forEach(x => other.a.includes(x))
    checkTyped(bank[0].a[0], bank[1].a)
    q.grade(another.answers[0])
    const { a: alternatives } = d
    alternatives.map(x=>x.slice(1)).forEach(v=>checkTyped(v,d.a))
  `,
    ),
    [],
  );
});

test("timing finds wall clock bounds and arbitrary observation windows", () => {
  for (const code of [
    "const t = Date.now(); assert.ok(ok && Date.now()-t < 500)",
    "let peak=0; function write(){const t=performance.now(); peak=Math.max(peak,performance.now()-t)} assert(peak < 40)",
    "const t=Date.now(); const ok = Date.now()-t < 120; assert.ok(ok)",
    "const t=performance.now(); expect(performance.now()-t).toBeLessThan(25)",
    "const hits=[]; p.on('response',r=>hits.push(r)); await new Promise(r=>setTimeout(r,125)); assert(!hits.length)",
    "const reqs=[]; page.on('request',r=>reqs.push(r)); await page.waitForTimeout(400); const n=reqs.length; assert.equal(n,0)",
    "const ms = 400; const urls=[]; page.on('response',r=>urls.push(r.url())); await page.waitForTimeout(ms); assert.equal(urls.length,0)",
    "const t = Date.now(); assert.equal(Date.now()-t, 100)",
    "const t = Date.now(); expect(Date.now()-t).toBe(0)",
  ])
    assert.equal(scan("timing", "test.mjs", code).length, 1, code);
  assert.deepEqual(
    scan(
      "timing",
      "test.ts",
      `
    const t = Date.now(); while (Date.now()-t < 1000) await tick()
    assert.ok(new Date(2020,1,1).getTime() - 1 > 0)
    assert(mock.now()-mock.start < 100)
    test("fake", t => { t.mock.timers.enable({apis:["Date"]}); const start=Date.now(); assert(Date.now()-start < 30) })
  `,
    ),
    [],
  );
});

test("test suites are free of tautological grading checks", () => {
  assert.deepEqual(scanFiles("selfproof"), []);
});

test("no wall-clock bounds or fixed network sampling in tests", () => {
  assert.deepEqual(scanFiles("timing"), []);
});
