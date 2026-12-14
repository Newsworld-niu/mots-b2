import assert from "node:assert/strict";
import { test } from "node:test";

import {
  compileBracketCloze,
  compileChoiceDrill,
  compileDrill,
  compileDrills,
  compileFixDrill,
  compileOrderDrill,
  compileTransformDrill,
  compileTypeDrill,
  decompileDrillToDraft,
  sanitizeRichMarkText,
  splitOrderTokens,
  type DrillDraft,
} from "./drill-compiler.ts";
import { joinOrderTokens, orderRight, validateGrammarMarks, type Drill } from "./grammar.ts";

const ok = <T,>(r: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.value;
};
const err = (r: { ok: boolean; error?: string }) => {
  assert.equal(r.ok, false);
  return r.error ?? "";
};

test("compileBracketCloze: elisions l' and qu' stay on the gap, spans are exact", () => {
  const a = ok(compileBracketCloze("Je pense [qu']il viendra."));
  assert.equal(a.s, "Je pense qu'il viendra.");
  assert.deepEqual(a.b, [9, 12]);
  assert.equal(a.s.slice(a.b[0], a.b[1]), "qu'");

  const b = ok(compileBracketCloze("[L’]homme que tu vois est mon père."));
  assert.equal(b.s, "L'homme que tu vois est mon père.", "curly apostrophe → '");
  assert.deepEqual(b.b, [0, 2]);
  assert.equal(b.answer, "L'");

  const c = ok(compileBracketCloze("Il faut que tu [viennes] demain."));
  assert.equal(c.s.slice(c.b[0], c.b[1]), "viennes");
});

test("compileBracketCloze: combining accents are NFC-normalized before offsets are taken", () => {
  const decomposed = "Il s'est [levé] tét."; // "levé" written e + U+0301
  const r = ok(compileBracketCloze(decomposed));
  assert.equal(r.s, "Il s'est levé tét.");
  assert.equal(r.answer, "levé");
  assert.equal(r.s.slice(r.b[0], r.b[1]), "levé");
  assert.equal(r.b[1] - r.b[0], 4);
});

test("compileBracketCloze: emoji surrogate pairs before the gap give UTF-16 offsets", () => {
  const r = ok(compileBracketCloze("😀 J'adore 🇫🇷 [le] chocolat."));
  assert.equal(r.s.slice(r.b[0], r.b[1]), "le");
  // 😀 = 2 UTF-16 units, 🇫🇷 = 4
  assert.equal(r.b[0], "😀 J'adore 🇫🇷 ".length);
});

test("compileBracketCloze: marks are stripped first so the sentence is plain text", () => {
  const r = ok(compileBracketCloze("Je {c:lui} [{v:parle}] souvent."));
  assert.equal(r.s, "Je lui parle souvent.");
  assert.equal(r.answer, "parle");
  // broken braces never survive
  const broken = ok(compileBracketCloze("Je {c:lui [parle] souvent."));
  assert.ok(!/[{}]/.test(broken.s));
  assert.equal(broken.answer, "parle");
});

test("compileBracketCloze rejects no gap, several gaps, an empty gap and nested brackets", () => {
  assert.match(err(compileBracketCloze("Il viendra demain.")), /\[ \]/);
  assert.match(err(compileBracketCloze("Il [viendra] [demain].")), /一处/);
  assert.match(err(compileBracketCloze("Il [ ] demain.")), /答案/);
  assert.match(err(compileBracketCloze("Il [vien[dra]] demain.")), /嵌套/);
  assert.ok(!compileBracketCloze("Il ]viendra[ demain.").ok);
  assert.ok(!compileBracketCloze("").ok);
});

test("choice drill: the answer is added to the options when missing, 2–4 options, explanations kept", () => {
  const d = ok(compileChoiceDrill({ marked: "Bien qu'il [soit] malade, il travaille.", options: ["est", "sera", "était"], e: { est: "bien que + 虚拟式", foo: "x" }, y: "让步 + 虚拟式" }));
  assert.deepEqual(d.o, ["soit", "est", "sera", "était"]);
  assert.equal(d.s.slice(d.b[0], d.b[1]), "soit");
  assert.deepEqual(d.e, { est: "bien que + 虚拟式" });
  assert.match(err(compileChoiceDrill({ marked: "Il [vient].", options: ["vient"] })), /干扰项/);
  const capped = ok(compileChoiceDrill({ marked: "Il [vient].", options: ["a", "b", "c", "d", "e"] }));
  assert.equal(capped.o.length, 4);
  assert.ok(capped.o.includes("vient"));
});

test("type drill: the answer first, alternatives deduped", () => {
  const d = ok(compileTypeDrill({ marked: "Je me suis [assise] près de la fenêtre.", alts: ["assise", "assis", ""] }));
  assert.deepEqual(d.a, ["assise", "assis"]);
});

test("fix drill: minimal span from wrong → right, put back gives right; extra corrections kept", () => {
  const d = ok(compileFixDrill({ wrong: "Il faut que tu viens demain.", right: "Il faut que tu viennes demain.", alts: ["viennes", "reviennes"] }));
  assert.equal(d.s.slice(d.b[0], d.b[1]), "viens");
  assert.deepEqual(d.r, ["viennes", "reviennes"]);
  assert.equal(d.s.slice(0, d.b[0]) + d.r[0] + d.s.slice(d.b[1]), "Il faut que tu viennes demain.");

  const elided = ok(compileFixDrill({ wrong: "Je pense que il viendra.", right: "Je pense qu'il viendra." }));
  assert.equal(elided.s.slice(0, elided.b[0]) + elided.r[0] + elided.s.slice(elided.b[1]), "Je pense qu'il viendra.");

  // an explicit span, and a sentence that is right as it is
  const marked = ok(compileFixDrill({ wrong: "Je [me] souviens de lui.", right: "Je me souviens de lui." }));
  assert.deepEqual(marked.r, []);
  assert.equal(marked.s.slice(marked.b[0], marked.b[1]), "me");
  assert.match(err(compileFixDrill({ wrong: "Je [me] souviens de lui.", right: "Tu te souviens de lui." })), /只能改动/);
  assert.match(err(compileFixDrill({ wrong: "Il vient.", right: "Il vient." })), /没有错/);
});

test("order drill: elisions and hyphenated clitics are their own words, the sentence joins back", () => {
  const { tokens, p } = splitOrderTokens("Je ne l'ai jamais vu, mais viens-tu demain ?");
  assert.deepEqual(tokens, ["je", "ne", "l'", "ai", "jamais", "vu", ",", "mais", "viens", "-tu", "demain"]);
  assert.equal(p, " ?");
  const d = ok(compileOrderDrill({ sentence: "Je ne l'ai jamais vu." }));
  assert.equal(d.strict, true);
  assert.equal(joinOrderTokens(d.t, d.p).toLowerCase(), d.s.toLowerCase());
  assert.ok(orderRight(d, ["je", "ne", "l'", "ai", "jamais", "vu"]));
  assert.ok(!orderRight(d, [...d.t].reverse()));
  // proper nouns keep their capital
  assert.equal(ok(compileOrderDrill({ sentence: "Marie habite à Paris." })).t[0], "Marie");
  assert.ok(!compileOrderDrill({ sentence: "Bonjour." }).ok);
});

test("transform drill: q and the reference answer, other answers deduped", () => {
  const d = ok(compileTransformDrill({ q: "On a construit ce pont en 1990.", answer: "Ce pont a été construit en 1990.", alts: ["Ce pont a été construit en 1990.", "Ce pont fut construit en 1990."], h: "改成被动态" }));
  assert.equal(d.s, "Ce pont a été construit en 1990.");
  assert.deepEqual(d.a, ["Ce pont a été construit en 1990.", "Ce pont fut construit en 1990."]);
  assert.ok(!compileTransformDrill({ q: "Même phrase.", answer: "Même phrase." }).ok);
});

test("all five kinds: decompile → compile gives the same drill back (lossless round trip)", () => {
  const drafts: DrillDraft[] = [
    { k: "c", marked: "Je pense [qu']il viendra.", options: ["que", "qu'", "quoi"], e: { que: "元音前要省音" }, z: "我想他会来。", h: "que / qu'", y: "省音", g: "r0" },
    { k: "t", marked: "😀 Elle s'est [levée] tôt.", alts: ["levee"], h: "se lever, passé composé" },
    { k: "f", wrong: "Si j'aurais su, je serais venu.", right: "Si j'avais su, je serais venu.", alts: ["avais"], g: "t0" },
    { k: "f", wrong: "Il [y] va.", right: "Il y va." },
    { k: "o", sentence: "Est-ce que tu l'as vu ?" },
    { k: "x", q: "Il a dit : « Je viens. »", answer: "Il a dit qu'il venait.", alts: ["Il a dit qu'il allait venir."], h: "改成间接引语" },
  ];
  for (const draft of drafts) {
    const first = ok(compileDrill(draft));
    const again = ok(compileDrill(decompileDrillToDraft(first)));
    assert.deepEqual(again, first, `round trip of ${draft.k}`);
  }
});

test("decompile handles stored built-in style drills (order without strict, fix with no correction)", () => {
  const order: Drill = { k: "o", s: "Je ne sais pas.", z: "", h: "", y: "", t: ["je", "ne", "sais", "pas"], p: "." };
  assert.deepEqual(ok(compileDrill(decompileDrillToDraft(order))), order);
  const fix: Drill = { k: "f", s: "Il y va.", z: "", h: "", y: "", b: [3, 4], r: [] };
  assert.deepEqual(ok(compileDrill(decompileDrillToDraft(fix))), fix);
});

test("compileDrills reports each failure with its place instead of dropping it silently", () => {
  const { drills, errors } = compileDrills([
    { k: "t", marked: "Il [vient]." },
    { k: "t", marked: "Il [vient] [demain]." },
    { k: "c", marked: "Il vient.", options: ["a", "b"] },
  ]);
  assert.equal(drills.length, 1);
  assert.deepEqual(errors.map((e) => e.index), [1, 2]);
});

test("sanitizeRichMarkText keeps good marks, removes broken braces, never breaks a mark when cutting", () => {
  assert.equal(sanitizeRichMarkText("Je {c:lui} {v:parle}.", 100), "Je {c:lui} {v:parle}.");
  const fixed = sanitizeRichMarkText("Je {c:lui} {v:parle. Il {q:vient}} }", 100);
  assert.equal(validateGrammarMarks(fixed), null);
  assert.ok(fixed.includes("{c:lui}"));
  assert.ok(fixed.includes("vient"));
  assert.equal(sanitizeRichMarkText("{x}", 10), "x");
  const cut = sanitizeRichMarkText("abc {v:parlons}", 8);
  assert.equal(validateGrammarMarks(cut), null);
  assert.equal(sanitizeRichMarkText(42, 10), "");
});

test("compileFixDrill: pure trailing or leading word deletion expands to an adjacent word", () => {
  const trailing = ok(compileFixDrill({ wrong: "Il est parti", right: "Il est" }));
  assert.equal(trailing.s.slice(0, trailing.b[0]) + trailing.r[0] + trailing.s.slice(trailing.b[1]), "Il est");

  const leading = ok(compileFixDrill({ wrong: "Très bien", right: "bien" }));
  assert.equal(leading.s.slice(0, leading.b[0]) + leading.r[0] + leading.s.slice(leading.b[1]), "bien");
});
