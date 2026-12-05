import assert from "node:assert/strict";
import { test } from "node:test";
import { hasChinese, inlineLex, keepParts, type LexInlineToken } from "./inline-lex";

const joined = (toks: LexInlineToken[]) => toks.map((t) => t.raw).join("");
const kinds = (s: string) => inlineLex(s).map((t) => `${t.kind}:${t.raw}`);
const fr = (s: string) => inlineLex(s).filter((t) => t.kind === "fr");
const one = (s: string, raw: string) => {
  const t = inlineLex(s).find((x) => x.raw === raw);
  assert.ok(t, `no token « ${raw} » in « ${s} »: ${JSON.stringify(inlineLex(s))}`);
  return t;
};

test("hasChinese: Han characters only", () => {
  assert.equal(hasChinese("网站"), true);
  assert.equal(hasChinese("site web"), false);
  assert.equal(hasChinese("（）：，"), false);
  assert.equal(hasChinese(undefined), false);
  assert.equal(hasChinese(""), false);
});

test("text without Chinese passes through as one text token", () => {
  assert.deepEqual(inlineLex("Qui concerne les vacances [vakɑ̃sje] *faux"), [{ kind: "text", raw: "Qui concerne les vacances [vakɑ̃sje] *faux" }]);
  assert.deepEqual(inlineLex(""), []);
});

test("French glued to Chinese: a gap flag on the touching side only", () => {
  assert.deepEqual(inlineLex("site强调地点，attraction强调吸引游客的活动或景点。"), [
    { kind: "fr", raw: "site", gapRight: true },
    { kind: "text", raw: "强调地点，" },
    { kind: "fr", raw: "attraction", gapRight: true },
    { kind: "text", raw: "强调吸引游客的活动或景点。" },
  ]);
  assert.deepEqual(inlineLex("常用介词contre表示"), [
    { kind: "text", raw: "常用介词" },
    { kind: "fr", raw: "contre", gapLeft: true, gapRight: true },
    { kind: "text", raw: "表示" },
  ]);
  // spaces and brackets already separate: no extra gap
  const t = one("景点；遗址（如 site）", "site");
  assert.equal(t.kind === "fr" && (t.gapLeft || t.gapRight), undefined);
});

test("a phrase joined by plain spaces is one French token; the outer closing quote stays outside", () => {
  assert.deepEqual(inlineLex("‘être en vacances’表示处于假期状态"), [
    { kind: "text", raw: "‘" },
    { kind: "fr", raw: "être en vacances" },
    { kind: "text", raw: "’表示处于假期状态" },
  ]);
  assert.deepEqual(kinds("‘site’指网站"), ["text:‘", "fr:site", "text:’指网站"]);
  assert.deepEqual(kinds("表示‘partir en vacances’。"), ["text:表示‘", "fr:partir en vacances", "text:’。"]);
  // two spaces or a slash with spaces split phrases
  assert.deepEqual(fr("网络：Internet / web").map((t) => t.raw), ["Internet", "web"]);
});

test("elision apostrophes stay inside a word", () => {
  assert.deepEqual(fr("常见搭配：l’afflux de vacanciers（度假人群涌入）").map((t) => t.raw), ["l’afflux de vacanciers"]);
  assert.deepEqual(fr("d’été与aujourd’hui").map((t) => t.raw), ["d’été", "aujourd’hui"]);
  assert.deepEqual(fr("短语qu'il faut表示").map((t) => t.raw), ["qu'il faut"]);
  assert.deepEqual(fr("固定表达c'est-à-dire").map((t) => t.raw), ["c'est-à-dire"]);
});

test("short hyphenated words are kept on one line", () => {
  const t = one("chassé-croisé指交错", "chassé-croisé");
  assert.ok(t.kind === "fr" && t.keep && t.gapRight && !t.gapLeft);
  const p = one("倒装：parle-t-elle？", "parle-t-elle");
  assert.ok(p.kind === "fr" && p.keep);
  // a phrase is not kept whole; its hyphenated word is (keepParts)
  const ph = one("约会：un rendez-vous galant", "un rendez-vous galant");
  assert.ok(ph.kind === "fr" && !ph.keep);
  assert.deepEqual(keepParts("un rendez-vous galant"), [
    { raw: "un ", keep: false },
    { raw: "rendez-vous", keep: true },
    { raw: " galant", keep: false },
  ]);
  assert.deepEqual(keepParts("le site-web, ici"), [
    { raw: "le ", keep: false },
    { raw: "site-web", keep: true },
    { raw: ", ici", keep: false },
  ]);
  // too long to keep
  const long = "anticonstitutionnellement-anticonstitutionnel";
  assert.ok(!(one(`见${long}`, long) as { keep?: boolean }).keep);
});

test("level / exam codes and Roman numerals are codes (no lang)", () => {
  assert.deepEqual(inlineLex("B2语法"), [
    { kind: "fr", raw: "B2", code: true, gapRight: true },
    { kind: "text", raw: "语法" },
  ]);
  const d = one("备考DELF B2考试", "DELF B2");
  assert.ok(d.kind === "fr" && d.code && d.gapLeft && d.gapRight);
  assert.ok((one("第II部分", "II") as { code?: boolean }).code);
  assert.ok(!(one("用site表示", "site") as { code?: boolean }).code);
});

test("bracket pronunciations", () => {
  assert.deepEqual(kinds("发音[sit]"), ["text:发音", "ipa:[sit]"]);
  assert.deepEqual(kinds("g发音为[ʒ]，"), ["fr:g", "text:发音为", "ipa:[ʒ]", "text:，"]);
  // not a pronunciation: digits, Chinese, an ellipsis, glued to a word
  for (const s of ["见[12]", "见[注释]", "省略[...]", "原书方括号 télé[vision]"]) assert.ok(!inlineLex(s).some((t) => t.kind === "ipa"), s);
});

test("slash pronunciations need an IPA sign or a Chinese cue; plain slashes stay text", () => {
  assert.deepEqual(kinds("注意发音/meʃ/。"), ["text:注意发音", "ipa:/meʃ/", "text:。"]);
  assert.ok(kinds("读音 /pʁɑ̃/ 要注意").includes("ipa:/pʁɑ̃/"));
  assert.ok(kinds("发音 /sit/，").includes("ipa:/sit/"));
  assert.ok(kinds("读作：/sit/").includes("ipa:/sit/"));
  for (const s of [
    "阴阳同形：un/une élève",
    "冠词le/la",
    "site web/Internet网站",
    "词性n.m./n.f.",
    "等级A1/B2",
    "见 https://example.com/a/b 网站",
    "介词 dans / en / sur 都可",
    "注意阴阳性变化musical/musicale",
  ]) {
    assert.ok(!inlineLex(s).some((t) => t.kind === "ipa"), s);
    assert.equal(joined(inlineLex(s)), s);
  }
});

test("wrong forms: grammar layer-0 edges", () => {
  assert.deepEqual(inlineLex("不要说*le site de web -> le site web"), [
    { kind: "text", raw: "不要说" },
    { kind: "wrong", raw: "*le site de web", gapLeft: true },
    { kind: "text", raw: " -> " },
    { kind: "fr", raw: "le site web" },
  ]);
  assert.deepEqual(kinds("误：*je lui pense，正：je pense à lui"), ["text:误：", "wrong:*je lui pense", "text:，正：", "fr:je pense à lui"]);
  assert.ok((one("别写*parle-il说", "*parle-il") as { gapRight?: boolean }).gapRight);
  assert.deepEqual(kinds("误写（*à le）"), ["text:误写（", "wrong:*à le", "text:）"]);
  assert.ok(kinds("*venir + 不定式").includes("wrong:*venir"));
  // a lone star, a footnote star: never a wrong form
  for (const s of ["标 * 号", "原书星号 rate* 为脚注标记", "a*b表示"]) assert.ok(!inlineLex(s).some((t) => t.kind === "wrong"), s);
});

test("lossless: tokens join back to the text", () => {
  const samples = [
    "site强调地点，attraction强调吸引游客的活动或景点。",
    "‘être en vacances’表示处于假期状态，后可接具体时间或地点。",
    "动词aspirer有两义：①渴望时常用aspirer à + 名词/动词不定式；②吸入时直接用aspirer。注意区分。",
    "名词mèche多指细长物，如头发一缕、灯芯等。注意发音/meʃ/。",
    "教材 p.94 仅出现「计算机程序」义（un programme informatique）。",
    "假期（复数，les vacances）；假期（复数）",
    "  前后空格 site  web\n第二行chassé-croisé ",
    "不要说*le site de web -> le site web",
  ];
  for (const s of samples) assert.equal(joined(inlineLex(s)), s);
});

test("real lexicon text: vacancier and site", () => {
  // the tip of « site / attraction touristique » in the atlas
  assert.deepEqual(
    fr("site强调地点，attraction强调吸引游客的活动或景点。").map((t) => [t.raw, !!t.gapLeft, !!t.gapRight]),
    [
      ["site", false, true],
      ["attraction", false, true],
    ],
  );
  // a learner's note on vacancier (lexdb: adj. 假期的；度假的, phrases « afflux de vacanciers », « les vacanciers d'été »)
  const note = "词源记忆：由vacance加后缀-ier构成。常见搭配：l’afflux de vacanciers（度假人群涌入）、les vacanciers d'été（暑期度假者），读音/vakɑ̃sje/。";
  const toks = inlineLex(note);
  assert.equal(joined(toks), note);
  assert.deepEqual(
    toks.filter((t) => t.kind !== "text").map((t) => `${t.kind}:${t.raw}`),
    ["fr:vacance", "fr:-ier", "fr:l’afflux de vacanciers", "fr:les vacanciers d'été", "ipa:/vakɑ̃sje/"],
  );
  assert.ok((one(note, "vacance") as { gapLeft?: boolean; gapRight?: boolean }).gapLeft);
  assert.ok((one(note, "vacance") as { gapRight?: boolean }).gapRight);
});

test("review fixes: a closing single quote after a wrong form, « 发音为 / 发音多为 » cues, bracket affixes", () => {
  // the outer closing quote is not struck through; an elision inside a wrong form stays in it
  assert.deepEqual(kinds("不要说‘*je lui pense’表示"), ["text:不要说‘", "wrong:*je lui pense", "text:’表示"]);
  assert.ok(kinds("别写*l’homme的复数").includes("wrong:*l’homme"));
  // real lexicon cues
  assert.deepEqual(kinds("字母b发音为/p/。"), ["text:字母", "fr:b", "text:发音为", "ipa:/p/", "text:。"]);
  assert.ok(kinds("字母w发音多为/v/，").includes("ipa:/v/"));
  assert.ok(kinds("发音常为/s/").includes("ipa:/s/"));
  // brackets glued to a word on either side are an affix (a combining accent counts as the word)
  for (const s of ["词缀 télé[vision]", "前缀 [re]faire 表示重复", "télé[vision]表示"]) {
    assert.ok(!inlineLex(s).some((t) => t.kind === "ipa"), s);
    assert.equal(joined(inlineLex(s)), s);
  }
  assert.deepEqual(kinds("发音[sit]"), ["text:发音", "ipa:[sit]"]);
  assert.ok(kinds("读作 [sit] 即可").includes("ipa:[sit]"));
  assert.ok(kinds("发音[sit]。").includes("ipa:[sit]"));
});

test("a suffix keeps its hyphen, a stem its trailing one; ranges, arrows and dashes stay plain", () => {
  const toks = (s: string) => inlineLex(s).filter((t) => t.kind === "fr").map((t) => t.raw);
  assert.deepEqual(toks("由vacance加后缀-ier构成"), ["vacance", "-ier"]);
  assert.deepEqual(toks("后缀 -tion 表示动作"), ["-tion"]);
  assert.deepEqual(toks("词干vacanc-（不单用）"), ["vacanc-"]);
  assert.deepEqual(toks("第1-2课"), []);
  assert.deepEqual(toks("site->网站"), ["site"]);
  assert.deepEqual(toks("site - 网站"), ["site"], "a spaced dash is no stem hyphen");
  assert.deepEqual(toks("动词以 -er 结尾——-ir 少见"), ["-er", "-ir"]);
  for (const s of ["由vacance加后缀-ier构成", "词干vacanc-（不单用）", "第1-2课", "site->网站", "site - 网站"]) assert.equal(joined(inlineLex(s)), s);
});

test("an elided word on its own keeps its apostrophe; a closing quote is never taken", () => {
  const toks = (s: string) => inlineLex(s).filter((t) => t.kind === "fr").map((t) => t.raw);
  assert.deepEqual(toks("元音前用 l' 或 d’，不用 le"), ["l'", "d’", "le"]);
  assert.deepEqual(toks("jusqu’后接元音"), ["jusqu’"]);
  assert.deepEqual(toks("‘être en vacances’表示在度假"), ["être en vacances"]);
  assert.deepEqual(toks("用‘l’表示"), ["l"], "the quote closes ‘l’");
  assert.deepEqual(toks("l’afflux de vacanciers（度假人群涌入）"), ["l’afflux de vacanciers"]);
  for (const s of ["元音前用 l' 或 d’，不用 le", "‘être en vacances’表示在度假", "用‘l’表示"]) assert.equal(joined(inlineLex(s)), s);
});

test("no-break spaces join a French phrase", () => {
  const toks = (s: string) => inlineLex(s).filter((t) => t.kind === "fr").map((t) => t.raw);
  const code = inlineLex("考 DELF\u00a0B2 前").find((t) => t.kind === "fr") as { raw: string; code?: boolean };
  assert.deepEqual([code.raw, code.code], ["DELF\u00a0B2", true], "a code with a no-break space is still a code");
  assert.deepEqual(toks("如 être\u00a0en\u00a0vacances 表示"), ["être\u00a0en\u00a0vacances"]);
  assert.deepEqual(toks("问句 Qu’est-ce\u202fque c’est 很常用"), ["Qu’est-ce\u202fque c’est"]);
});

test("a suffix and a stem stay on one line (keep), in inlineLex and in keepParts", () => {
  const frOf = (s: string) => inlineLex(s).filter((t) => t.kind === "fr") as { raw: string; keep?: boolean }[];
  const ier = frOf("由vacance加后缀-ier构成").find((t) => t.raw === "-ier");
  assert.equal(ier?.keep, true);
  assert.equal(frOf("词干vacanc-（不单用）")[0].keep, true);
  assert.equal(frOf("后缀 -tion 表示动作")[0].keep, true);
  assert.deepEqual(keepParts("-ier"), [{ raw: "-ier", keep: true }]);
  assert.deepEqual(keepParts("vacanc-"), [{ raw: "vacanc-", keep: true }]);
  assert.deepEqual(keepParts("-ier et -ière"), [
    { raw: "-ier", keep: true },
    { raw: " et ", keep: false },
    { raw: "-ière", keep: true },
  ]);
  // a plain word or a lone hyphen is not « kept »
  assert.deepEqual(keepParts("vacance"), [{ raw: "vacance", keep: false }]);
  assert.deepEqual(keepParts("a - b"), [{ raw: "a - b", keep: false }]);
  assert.equal(frOf("由vacance加")[0].keep, undefined);
});

test("plain ASCII quotes: a second elision is not taken for a closing quote", () => {
  const toks = (s: string) => inlineLex(s).filter((t) => t.kind === "fr").map((t) => t.raw);
  assert.deepEqual(toks("元音前用 l' 或 d'，不用 le"), ["l'", "d'", "le"]);
  assert.deepEqual(toks("'l'表示"), ["l"], "a quoted « l »: the quote closes");
  assert.deepEqual(toks("'l'homme'表示"), ["l'homme"]);
  assert.deepEqual(toks("'site' 和 l' 和 d'"), ["site", "l'", "d'"]);
  for (const s of ["元音前用 l' 或 d'，不用 le", "'l'表示", "'l'homme'表示", "'site' 和 l' 和 d'"]) assert.equal(joined(inlineLex(s)), s);
});
