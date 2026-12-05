import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import type { ReactElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { MixedText } from "./MixedText";

beforeEach(() => resetTestDom());
afterEach(() => cleanup());

const mount = (node: ReactElement) => render(<p>{node}</p>).container.firstElementChild as HTMLElement;

test("text without Chinese renders as it is", () => {
  const host = mount(<MixedText text="Qui concerne les vacances" />);
  assert.equal(host.innerHTML, "Qui concerne les vacances");
  const wrapped = mount(<MixedText text="site web" className="zh" />);
  assert.equal(wrapped.querySelector("span.zh")?.textContent, "site web");
  assert.equal(wrapped.querySelector("[lang]"), null);
});

test("French glued to Chinese gets lang and gap classes; the text is unchanged", () => {
  const text = "site强调地点，常用介词contre表示（如 site）";
  const host = mount(<MixedText text={text} />);
  assert.equal(host.textContent, text);
  const frs = [...host.querySelectorAll(".mx-fr")];
  assert.deepEqual(
    frs.map((e) => [e.textContent, e.getAttribute("lang"), e.classList.contains("is-gap-l"), e.classList.contains("is-gap-r")]),
    [
      ["site", "fr", false, true],
      ["contre", "fr", true, true],
      ["site", "fr", false, false],
    ],
  );
});

test("an outer closing quote is not part of the French phrase", () => {
  const host = mount(<MixedText text="‘être en vacances’表示处于假期状态" />);
  assert.equal(host.querySelector(".mx-fr")?.textContent, "être en vacances");
  assert.equal(host.textContent, "‘être en vacances’表示处于假期状态");
});

test("short hyphenated words stay whole; codes have no lang", () => {
  const host = mount(<MixedText text="chassé-croisé指交错，约会：un rendez-vous galant，B2语法" />);
  const whole = host.querySelector(".mx-fr.mx-keep");
  assert.equal(whole?.textContent, "chassé-croisé");
  assert.ok(whole?.classList.contains("is-gap-r"));
  const inner = [...host.querySelectorAll(".mx-fr:not(.mx-keep) .mx-keep")].map((e) => e.textContent);
  assert.deepEqual(inner, ["rendez-vous"]);
  const code = [...host.querySelectorAll(".mx-fr")].find((e) => e.textContent === "B2");
  assert.ok(code);
  assert.equal(code.getAttribute("lang"), null);
  assert.ok(code.classList.contains("is-gap-r"));
});

test("pronunciations are set small; wrong forms are struck through without the star or hidden text", () => {
  const host = mount(<MixedText text="注意发音/meʃ/，不要说*le site-web de -> le site web" />);
  const ipa = host.querySelector(".ipa.mx-ipa");
  assert.equal(ipa?.textContent, "/meʃ/");
  const wrong = host.querySelector("s.mx-wrong");
  assert.ok(wrong);
  assert.equal(wrong.getAttribute("lang"), "fr");
  assert.equal(wrong.getAttribute("title"), "误写");
  assert.equal(wrong.getAttribute("aria-description"), "误写");
  assert.equal(wrong.textContent, "le site-web de");
  assert.ok(wrong.closest(".mx-wrong-wrap")?.classList.contains("is-gap-l"), "the hair of space is on the form with its mark");
  assert.equal(wrong.closest(".mx-wrong-wrap")?.querySelector(".mx-inline-mark.is-wrong")?.getAttribute("aria-hidden"), "true");
  assert.equal(wrong.querySelector(".mx-keep")?.textContent, "site-web");
  // only the star is gone
  assert.equal(host.textContent, "注意发音/meʃ/，不要说le site-web de -> le site web");
});

test("splitLead bolds a short Chinese lead label and keeps the rest", () => {
  const text = "常见搭配：l’afflux de vacanciers（度假人群涌入）";
  const host = mount(<MixedText text={text} splitLead />);
  assert.equal(host.querySelector("strong.mx-lead")?.textContent, "常见搭配：");
  assert.equal(host.querySelector(".mx-fr")?.textContent, "l’afflux de vacanciers");
  assert.equal(host.textContent, text);
  // no label: nothing bold
  const plain = mount(<MixedText text="site强调地点" splitLead />);
  assert.equal(plain.querySelector(".mx-lead"), null);
  // a long first clause is not a label
  const long = mount(<MixedText text="这是一个非常非常长的句子开头：site" splitLead />);
  assert.equal(long.querySelector(".mx-lead"), null);
});

test("splitLead: the whole text is read first, so French after a label keeps its marks; speech is no label", () => {
  for (const [text, lead, check] of [
    ["阴阳同形：un/une élève", "阴阳同形：", (h: HTMLElement) => assert.ok([...h.querySelectorAll('.mx-fr[lang="fr"]')].some((e) => e.textContent === "un"))],
    ["常见搭配：l’afflux de vacanciers", "常见搭配：", (h: HTMLElement) => assert.equal(h.querySelector('.mx-fr[lang="fr"]')?.textContent, "l’afflux de vacanciers")],
    ["误写：*le site de web", "误写：", (h: HTMLElement) => assert.equal(h.querySelector("s.mx-wrong")?.textContent, "le site de web")],
    ["读作：/sit/", "读作：", (h: HTMLElement) => assert.equal(h.querySelector(".mx-ipa")?.textContent, "/sit/")],
    ["易混辨析：site与lieu", "易混辨析：", (h: HTMLElement) => assert.equal(h.querySelectorAll(".mx-fr").length, 2)],
    ["注意：chassé-croisé", "注意：", (h: HTMLElement) => assert.equal(h.querySelector(".mx-keep")?.textContent, "chassé-croisé")],
  ] as const) {
    const host = mount(<MixedText text={text} splitLead />);
    assert.equal(host.querySelector("strong.mx-lead")?.textContent, lead, text);
    assert.equal(host.querySelectorAll(".mx-lead").length, 1, text);
    check(host);
    // lossless (the star of a wrong form aside)
    assert.equal(host.textContent, text.replace("*", ""), text);
  }
  for (const text of ["他说：être en vacances", "//：site网站", "注意：", "备注说明一下这里很长的：site"]) {
    const host = mount(<MixedText text={text} splitLead />);
    assert.equal(host.querySelector(".mx-lead"), null, text);
    assert.equal(host.textContent, text);
  }
  const speech = mount(<MixedText text="他说：être en vacances" splitLead />);
  assert.equal(speech.querySelector(".mx-fr")?.textContent, "être en vacances");
});

test("a sense inside an inline-flex row stays one flex item when wrapped in a span (Learn feedback)", () => {
  const host = render(
    <p>
      <span className="feedback-sense">
        <b>1</b>
        <span>
          <MixedText text="场所；地点（le site强调地点）" />
        </span>
      </span>
    </p>,
  ).container.querySelector(".feedback-sense")!;
  assert.equal(host.children.length, 2);
  assert.equal(host.childNodes.length, 2, "no loose text nodes beside the number");
  assert.equal(host.lastElementChild!.querySelector(".mx-fr")?.textContent, "le site");
});

test("codes are told apart from French (no lang, is-code); the vacancier note's suffix and phrases are French", () => {
  const host = mount(<MixedText text="DELF B2 必考：由vacance加后缀-ier构成，常见搭配：l’afflux de vacanciers，读音/vakɑ̃sje/。" splitLead />);
  const code = [...host.querySelectorAll(".mx-fr.is-code")].map((e) => [e.textContent, e.getAttribute("lang")]);
  assert.deepEqual(code, [["DELF B2", null]]);
  const fr = [...host.querySelectorAll('.mx-fr[lang="fr"]')].map((e) => e.textContent);
  assert.deepEqual(fr, ["vacance", "-ier", "l’afflux de vacanciers"]);
  assert.equal(host.textContent, "DELF B2 必考：由vacance加后缀-ier构成，常见搭配：l’afflux de vacanciers，读音/vakɑ̃sje/。");
});
