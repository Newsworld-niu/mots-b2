/**
 * The detail page of a tiered point (present): 速查表 on top, 核心 open, 进阶 / 细节 closed with their counts, deep links
 * opening the layer of their rule, the remembered « 包含细节题 » switch, and no level badge. Old-format points are unchanged.
 */
import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import type { ReactElement } from "react";
import { act, cleanup, fireEvent, render as rtlRender, screen, waitFor, within } from "@testing-library/react";
import { AtlasContext } from "../../atlas/context";
import { evictingAtlas } from "../../test-atlas";
import { legacyDrillId } from "../../lib/drill-id";
import { drillId, drillTier, tagLabel, type Drill, type GrammarData, type GrammarPoint } from "../../lib/grammar";
import { go } from "../../lib/router";
import { countMatchingDrills, GRAMMAR_INCLUDE_DETAIL_KEY } from "../../store/grammar";
import { flush, resetProgress, store } from "../../store/store";
import type { CardState } from "../../store/srs";
import { ConfirmSheetHost } from "../../ui/ConfirmSheet";
import { Session } from "./GrammarDrills";
import { Overview, PointView } from "./GrammarViews";

// a word popup may load lazily with its stylesheet: CSS imports load as empty modules here
register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));

const data: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const frozenInterrogation: GrammarPoint = JSON.parse(
  readFileSync(new URL("../../../scripts/grammar/fixtures/interrogation-r1-58e4afeb.json", import.meta.url), "utf8"),
).point;
const frozenData: GrammarData = { ...data, points: data.points.map((p) => (p.id === "interrogation" ? frozenInterrogation : p)) };
const present = data.points.find((p) => p.id === "present")!;
/** The examples' word lookup loads lazily and needs an atlas. */
const atlas = evictingAtlas([]).atlas;
const render = (ui: ReactElement) => rtlRender(<AtlasContext.Provider value={atlas}>{ui}</AtlasContext.Provider>);

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  localStorage.removeItem(GRAMMAR_INCLUDE_DETAIL_KEY);
});

afterEach(() => {
  cleanup();
  resetProgress();
  flush();
  localStorage.removeItem(GRAMMAR_INCLUDE_DETAIL_KEY);
  resetTestDom();
});

const tierToggle = (tier: string) => {
  const el = document.getElementById(`gram-tier-toggle-${tier}`);
  assert.ok(el, `toggle ${tier} missing`);
  return el as HTMLButtonElement;
};
const tierPanel = (tier: string) => document.getElementById(tierToggle(tier).getAttribute("aria-controls")!)!;

test("present: 速查表 first, 核心 open, 进阶 and 细节 closed with their counts, pitfalls under their rule, no level badge", () => {
  const { container } = render(<PointView data={data} point={present} onStart={() => {}} />);
  // no level badge, no level text in the header
  assert.equal(container.querySelector(".gram-lv"), null);
  assert.doesNotMatch(container.querySelector(".gram-point-head")!.textContent ?? "", /\b(A1|A2|B1|B2)\b/);
  // the quick reference comes before the layers
  const quickref = document.getElementById("gram-sec-quickref")!;
  assert.ok(quickref);
  assert.match(quickref.textContent ?? "", /现在时速查表/);
  assert.ok(quickref.compareDocumentPosition(document.getElementById("gram-sec-tier-core")!) & Node.DOCUMENT_POSITION_FOLLOWING);
  // layers: 核心 open, 进阶 and 细节 closed, each with its count
  const expect = { core: ["true", 7], advanced: ["false", 18], detail: ["false", 4] } as const;
  for (const [tier, [open, n]] of Object.entries(expect)) {
    const t = tierToggle(tier);
    assert.equal(t.getAttribute("aria-expanded"), open, tier);
    assert.match(t.textContent ?? "", new RegExp(`· ${n} 条`), tier);
    assert.equal(tierPanel(tier).hasAttribute("hidden"), open === "false", tier);
  }
  assert.ok(document.getElementById("gram-sec-er-basic"));
  // the old blocks are gone: no index sections, no separate traps / exceptions sections
  assert.equal(container.querySelector("#gram-sec-r0, #gram-sec-traps, #gram-sec-exceptions"), null);
  // a pitfall sits under its rule (« vous faisez » under être · avoir · aller · faire)
  assert.match(document.getElementById("gram-sec-etre-avoir-aller-faire")!.textContent ?? "", /易错.*vous faisez/);
  // opening 进阶 and closing it again
  fireEvent.click(tierToggle("advanced"));
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "true");
  assert.equal(tierPanel("advanced").hasAttribute("hidden"), false);
  fireEvent.click(tierToggle("advanced"));
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "false");
});

test("a deep link opens the layer of its rule: a rule id, an old r / t tag, a 细节 rule", () => {
  const cases: [string, string, string][] = [
    ["ger-cer", "advanced", "ger-cer"],
    ["t0", "advanced", "ger-cer"],
    ["r0", "core", "er-basic"],
    ["t1", "core", "etre-avoir-aller-faire"],
    ["yer", "detail", "yer"],
  ];
  for (const [section, tier, rule] of cases) {
    render(<PointView data={data} point={present} section={section} onStart={() => {}} />);
    assert.equal(tierToggle(tier).getAttribute("aria-expanded"), "true", `${section} → ${tier}`);
    const host = document.getElementById(`gram-sec-${rule}`)!;
    assert.ok(host && tierPanel(tier).contains(host), `${section} → #gram-sec-${rule}`);
    for (const other of ["advanced", "detail"].filter((t) => t !== tier)) assert.equal(tierToggle(other).getAttribute("aria-expanded"), "false", `${section}: ${other}`);
    cleanup();
  }
  // closing the forced layer is respected
  render(<PointView data={data} point={present} section="ger-cer" onStart={() => {}} />);
  fireEvent.click(tierToggle("advanced"));
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "false");
});

test("a layer closed by hand opens again when its anchor is visited again (back / the contents), or its link is clicked again", () => {
  const view = (section: string) => (
    <AtlasContext.Provider value={atlas}>
      <PointView data={data} point={present} section={section} onStart={() => {}} />
    </AtlasContext.Provider>
  );
  const ui = rtlRender(view("tier-advanced"));
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "true");
  fireEvent.click(tierToggle("advanced"));
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "false");
  // to another anchor, then back to 进阶: open again
  for (const away of ["quickref", "tier-core"]) {
    ui.rerender(view(away));
    assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "false", `on ${away}`);
    ui.rerender(view("tier-advanced"));
    assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "true", `back from ${away}`);
    fireEvent.click(tierToggle("advanced"));
    assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "false");
  }
  // the same link in the contents again: open again, the anchor unchanged
  fireEvent.click(screen.getByRole("button", { name: /章节跳转/ }));
  const nav = screen.getByRole("navigation", { name: "章节快速跳转" });
  fireEvent.click(within(nav).getByRole("button", { name: /进阶 · 18 条/ }));
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "true");
});

test("« 包含细节题 »: off by default, adds the 细节 drills, remembered on the device", () => {
  let drawn: Drill[] = [];
  const onStart = (items: { drill: Drill }[]) => {
    drawn = items.map((x) => x.drill);
  };
  render(<PointView data={data} point={present} onStart={onStart} />);
  const box = screen.getByRole("checkbox", { name: /包含细节题/ }) as HTMLInputElement;
  assert.equal(box.checked, false);
  assert.match(box.closest("label")!.textContent ?? "", /\+19 道细节题/);
  // off: a round never draws a 细节 drill
  for (let i = 0; i < 10; i++) {
    fireEvent.click(document.querySelector(".gram-practice-go")!);
    assert.ok(drawn.length > 0);
    for (const d of drawn) assert.notEqual(drillTier(present, d), "detail", d.s);
  }
  act(() => {
    fireEvent.click(box);
  });
  assert.equal(box.checked, true);
  assert.match(box.closest("label")!.textContent ?? "", /含 19 道细节题/);
  assert.equal(localStorage.getItem(GRAMMAR_INCLUDE_DETAIL_KEY), "1");
  // on: across rounds the 细节 drills come in
  let seen = 0;
  for (let i = 0; i < 40 && !seen; i++) {
    fireEvent.click(document.querySelector(".gram-practice-go")!);
    seen += drawn.filter((d) => drillTier(present, d) === "detail").length;
  }
  assert.ok(seen > 0, "a 细节 drill is drawn once the switch is on");
  cleanup();
  // a new visit keeps the choice
  render(<PointView data={data} point={present} onStart={() => {}} />);
  assert.equal((screen.getByRole("checkbox", { name: /包含细节题/ }) as HTMLInputElement).checked, true);
  fireEvent.click(screen.getByRole("checkbox", { name: /包含细节题/ }));
  assert.equal(localStorage.getItem(GRAMMAR_INCLUDE_DETAIL_KEY), null);
});

test("an old-format point is displayed as before: index sections, traps, no layers and no 细节 switch", () => {
  // All 66 shipped points are tiered; keep legacy rendering covered via both the frozen baseline point
  // and a minimal user-created legacy point without `format`.
  const userLegacyPoint: GrammarPoint = {
    id: "ug-legacy-fixture",
    title: "自建旧格式点",
    fr: "Point personnalisé",
    level: "B1",
    category: "clause",
    intro: "用户自建语法点仍使用旧格式渲染路径。",
    rules: [
      { h: "规则一", text: "第一条规则正文。", ex: [["Il vient.", "他来。"]] },
      { h: "规则二", text: "第二条规则正文。", ex: [["Elle part.", "她走。"]] },
    ],
    traps: ["注意不要漏写冠词。"],
    drills: [{ k: "c", s: "Il vient ici.", z: "他来这里。", b: [3, 8], o: ["vient", "viens"], h: "venir", y: "第三人称单数", g: "r0" }],
  };
  const userLegacyData: GrammarData = { ...data, points: [...data.points, userLegacyPoint] };
  for (const [d, point] of [
    [frozenData, frozenInterrogation],
    [userLegacyData, userLegacyPoint],
  ] as const) {
    assert.notEqual(point.format, "tiered", point.id);
    const { container } = render(<PointView data={d} point={point} onStart={() => {}} />);
    assert.ok(document.getElementById("gram-sec-r0"), `${point.id}: r0`);
    assert.ok(document.getElementById(`gram-sec-r${point.rules.length - 1}`), `${point.id}: last rule`);
    assert.ok(point.traps.length > 0 && document.getElementById("gram-sec-traps"), `${point.id}: traps`);
    assert.equal(container.querySelector(".gram-tier, #gram-sec-quickref"), null, `${point.id}: no layers`);
    assert.equal(screen.queryByRole("checkbox", { name: /包含细节题/ }), null, `${point.id}: no switch`);
    assert.equal(container.querySelector(".gram-lv"), null);
    cleanup();
  }
});

/* ---------- a pitfall / pair hung under no rule, only a layer ---------- */

const LOOSE_PF = { id: "loose-pf", tier: "advanced" as const, wrong: "Je suis vingt ans.", right: "J'ai vingt ans.", why: "年龄用 avoir，不用 être" };
const LOOSE_PAIR = { a: "Il part demain.", b: "Il est parti hier.", d: "现在时表将来 / 复合过去时", tier: "detail" as const };
const LOOSE_DRILL: Drill = { k: "c", s: "J'ai vingt ans.", z: "我二十岁。", b: [0, 4], o: ["J'ai", "Je suis"], h: "avoir", y: "年龄用 avoir", g: "loose-pf" };
const loosePoint: GrammarPoint = {
  ...present,
  pitfalls: [...(present.pitfalls ?? []), LOOSE_PF],
  pairs: [...(present.pairs ?? []), LOOSE_PAIR],
  drills: [...present.drills, LOOSE_DRILL],
};
const looseData: GrammarData = { ...data, points: data.points.map((p) => (p.id === "present" ? loosePoint : p)) };

test("a pitfall and a pair hung under no rule show at the end of their layer; a deep link to the pitfall opens that layer", () => {
  let tags: string[] = [];
  const onStart = (_items: unknown, opts?: { label?: string }) => {
    tags.push(opts?.label ?? "");
  };
  render(<PointView data={looseData} point={loosePoint} onStart={onStart} />);
  const adv = tierPanel("advanced");
  const det = tierPanel("detail");
  assert.match(adv.textContent ?? "", /Je suis vingt ans\..*J'ai vingt ans\./);
  assert.match(det.textContent ?? "", /Il part demain\..*Il est parti hier\./);
  // not inside a rule card, but at the end of the layer
  assert.equal(adv.querySelector(".gram-rule-card")?.textContent?.includes("Je suis vingt ans."), false);
  // the loose pitfall has its drill: 单练 starts a round on its id
  const pf = [...adv.querySelectorAll(".gram-rule-pitfalls")].find((x) => x.textContent?.includes("Je suis vingt ans."))!;
  const drill = pf.querySelector<HTMLButtonElement>(".gram-pf-drill");
  assert.ok(drill, "the loose pitfall offers its drill");
  fireEvent.click(drill);
  assert.match(tags[0], /进阶 · 易错/);
  cleanup();
  tags = [];
  // a deep link to the pitfall opens 进阶
  render(<PointView data={looseData} point={loosePoint} section="loose-pf" onStart={() => {}} />);
  assert.equal(tierToggle("advanced").getAttribute("aria-expanded"), "true");
  assert.equal(tierToggle("detail").getAttribute("aria-expanded"), "false");
});

/* ---------- the practice panel counts what a round can really draw ---------- */

const masteryButton = (label: string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>(".gram-mastery button")].find((x) => x.querySelector(".gram-mastery-label")?.textContent?.includes(label));
  assert.ok(b, `mastery button « ${label} » missing`);
  return b;
};

test("细分掌握度: a rule whose drills are all skipped is disabled (no empty round); one left with 细节 drills only waits for the switch", () => {
  const savoir = present.drills.filter((d) => d.g === "savoir");
  assert.equal(savoir.length, 4, "savoir keeps four drills");
  // the non-细节 er-basic drills skipped too: only its 细节 drill is left
  const erPlain = present.drills.filter((d) => d.g === "er-basic" && drillTier(present, d) !== "detail");
  assert.ok(erPlain.length > 0 && present.drills.some((d) => d.g === "er-basic" && drillTier(present, d) === "detail"));
  act(() => store.progress((p) => ({ ...p, gramSkip: [...savoir, ...erPlain].map((d) => drillId("present", d)) })));
  let starts = 0;
  render(<PointView data={data} point={present} onStart={() => starts++} />);
  const sv = masteryButton(tagLabel(present, "savoir"));
  assert.equal(sv.disabled, true);
  assert.equal(sv.title, "暂无可练题目");
  fireEvent.click(sv);
  assert.equal(starts, 0, "no empty round");
  const er = masteryButton(tagLabel(present, "er-basic"));
  assert.equal(er.disabled, true);
  assert.equal(er.title, "勾选「包含细节题」后可练");
  // with the switch on, er-basic comes back (savoir stays out)
  act(() => {
    fireEvent.click(screen.getByRole("checkbox", { name: /包含细节题/ }));
  });
  assert.equal(masteryButton(tagLabel(present, "er-basic")).disabled, false);
  assert.equal(masteryButton(tagLabel(present, "savoir")).disabled, true);
  fireEvent.click(masteryButton(tagLabel(present, "er-basic")));
  assert.equal(starts, 1);
});

test("专项开练台: the bank count follows the 细节 switch and adds up with +N 细节题 and the kinds", () => {
  render(<PointView data={data} point={present} onStart={() => {}} />);
  const panel = document.getElementById("gram-sec-practice")!;
  const bank = () => Number(/题库 (\d+) 题/.exec(panel.textContent ?? "")![1]);
  const kinds = () => [...panel.querySelectorAll(".gram-kind-filter .chip-btn small")].reduce((n, x) => n + Number(x.textContent), 0);
  const plain = countMatchingDrills(present, {}, [], {});
  const extra = present.drills.length - plain;
  assert.equal(extra, 19);
  assert.equal(bank(), plain);
  assert.equal(kinds(), plain);
  assert.match(panel.textContent ?? "", new RegExp(`\\+${extra} 道细节题`));
  act(() => {
    fireEvent.click(screen.getByRole("checkbox", { name: /包含细节题/ }));
  });
  assert.equal(bank(), present.drills.length);
  assert.equal(kinds(), present.drills.length);
});

test("还没有可以练的题: not shown when only 细节 drills are left (the switch says how), shown once every drill is skipped", () => {
  const plain = present.drills.filter((d) => drillTier(present, d) !== "detail");
  act(() => store.progress((p) => ({ ...p, gramSkip: plain.map((d) => drillId("present", d)) })));
  const ui = render(<PointView data={data} point={present} onStart={() => {}} />);
  assert.equal(document.querySelector(".gram-nodrills"), null, "细节 drills left: no « no drills » card");
  assert.match(document.getElementById("gram-sec-practice")!.textContent ?? "", /包含细节题/);
  ui.unmount();
  act(() => store.progress((p) => ({ ...p, gramSkip: present.drills.map((d) => drillId("present", d)) })));
  render(<PointView data={data} point={present} onStart={() => {}} />);
  assert.match(document.querySelector(".gram-nodrills")?.textContent ?? "", /这个语法点还没有可以练的题/);
});

/* ---------- the overview's rounds put together from several points follow the switch and the skips ---------- */

const DAY = 86400000;
const dueCard = (due: number): CardState => ({ due, s: 3, d: 5, el: 1, sd: 1, ls: 1, reps: 1, lapses: 0, st: 2, seen: Date.now() - 5 * DAY, last: Date.now() - 2 * DAY });

test("Overview: 薄弱细分项特训 follows the 细节 switch and leaves skipped drills out", () => {
  const erPlain = present.drills.filter((d) => d.g === "er-basic" && drillTier(present, d) !== "detail");
  const savoir = present.drills.filter((d) => d.g === "savoir");
  act(() =>
    store.progress((p) => ({
      ...p,
      gram: { present: dueCard(Date.now() + 5 * DAY) },
      gramTags: { "present|er-basic": { n: 6, w: 5 }, "present|savoir": { n: 4, w: 3 }, "present|ger-cer": { n: 4, w: 2 } },
      gramSkip: [...erPlain, ...savoir].map((d) => drillId("present", d)),
    })),
  );
  let drawn: { point: string; drill: Drill }[] = [];
  const onStart = (items: { point: string; drill: Drill }[]) => {
    drawn = items;
  };
  const weakLabels = () => [...document.querySelectorAll(".gram-weak-box li a")].map((a) => a.textContent);
  // switch off: er-basic has only 细节 drills left, savoir none: ger-cer alone
  rtlRender(<Overview data={data} tabs={<div />} onStart={onStart} onDiscourse={() => {}} />);
  assert.deepEqual(weakLabels(), [tagLabel(present, "ger-cer")]);
  fireEvent.click(screen.getByRole("button", { name: /合成一轮特训（1 项）/ }));
  assert.ok(drawn.length > 0);
  for (const { drill } of drawn) {
    assert.equal(drill.g, "ger-cer");
    assert.notEqual(drillTier(present, drill), "detail");
  }
  cleanup();
  // switch on: er-basic's 细节 drill comes in; savoir stays out (skipped)
  localStorage.setItem(GRAMMAR_INCLUDE_DETAIL_KEY, "1");
  rtlRender(<Overview data={data} tabs={<div />} onStart={onStart} onDiscourse={() => {}} />);
  assert.deepEqual(weakLabels(), [tagLabel(present, "er-basic"), tagLabel(present, "ger-cer")]);
  fireEvent.click(screen.getByRole("button", { name: /合成一轮特训（2 项）/ }));
  const skipped = new Set(store.get().progress.gramSkip);
  for (const { drill } of drawn) assert.ok(!skipped.has(drillId("present", drill)), drill.s);
  assert.ok(drawn.some(({ drill }) => drill.g === "er-basic" && drillTier(present, drill) === "detail"));
});

test("Overview: 到期综合复习 is disabled, with the reason, when no due point has a drill left to draw", () => {
  const plain = present.drills.filter((d) => drillTier(present, d) !== "detail");
  const only = (gram: Record<string, CardState>, gramSkip: string[]) => act(() => store.progress((p) => ({ ...p, gram, gramSkip })));
  // only 细节 drills left on the one due point, switch off
  only({ present: dueCard(Date.now() - DAY) }, plain.map((d) => drillId("present", d)));
  let starts = 0;
  rtlRender(<Overview data={data} tabs={<div />} onStart={() => starts++} onDiscourse={() => {}} />);
  const btn = () => screen.getByRole("button", { name: /复习 1 个语法点/ }) as HTMLButtonElement;
  assert.equal(btn().disabled, true);
  assert.equal(btn().title, "勾选「包含细节题」后可练");
  assert.match(document.querySelector(".gram-review-empty")?.textContent ?? "", /只剩细节题/);
  fireEvent.click(btn());
  assert.equal(starts, 0);
  cleanup();
  // every drill skipped
  only({ present: dueCard(Date.now() - DAY) }, present.drills.map((d) => drillId("present", d)));
  rtlRender(<Overview data={data} tabs={<div />} onStart={() => starts++} onDiscourse={() => {}} />);
  assert.equal(btn().disabled, true);
  assert.equal(btn().title, "到期的语法点暂无可练题目");
  cleanup();
  // nothing skipped: the review starts
  only({ present: dueCard(Date.now() - DAY) }, []);
  rtlRender(<Overview data={data} tabs={<div />} onStart={() => starts++} onDiscourse={() => {}} />);
  assert.equal(btn().disabled, false);
  assert.equal(document.querySelector(".gram-review-empty"), null);
  fireEvent.click(btn());
  assert.equal(starts, 1);
});

/* ---------- from a round: a wrong answer opens its rule; leaving asks first; the review links back ---------- */

const pick = (g: string, s: string) => {
  const d = present.drills.find((x) => x.g === g && x.s.startsWith(s));
  assert.ok(d, `${g}: ${s}`);
  return d;
};
const GER = pick("ger-cer", "Nous commençons les cours");
const VOUS = pick("vous-non-ez", "Qu'est-ce que vous faites");
const ER = pick("er-basic", "Nous étudions le droit");
/** A drill still carrying the old index tag (a 课堂补充 drill from before the rewrite). */
const ER_OLD: Drill = { ...pick("er-basic", "Tu parles trois langues"), g: "r0" };

const optionButton = (o: string) => {
  const b = [...document.querySelectorAll<HTMLButtonElement>("button.option")].find((x) => x.querySelector("span[lang]")?.textContent === o);
  assert.ok(b, `option ${o} missing`);
  return b;
};
const hashParams = () => new URLSearchParams(window.location.hash.split("?")[1] ?? "");
const startAt = () => go({ page: "grammar", p: "present", d: "gd-test" }, null, true);

function renderSession(steps: Drill[], onExit: () => void, mode: "round" | "retry" = "round", d: GrammarData = data) {
  return render(
    <>
      <ConfirmSheetHost />
      <Session data={d} run={{ steps: steps.map((drill) => ({ point: "present", drill })), mode }} onRestart={() => {}} onExit={onExit} />
    </>,
  );
}

test("untiered practice count excludes legacy skips and the marked correction agrees with the spoken text", () => {
  const prefix = "Il est parti tôt ";
  const wrong = "à cause qu'";
  const f: Drill = { k: "f", s: prefix + wrong + "il était fatigué.", b: [prefix.length, prefix.length + wrong.length], r: ["car"], h: "", z: "", y: "" };
  const point = { ...frozenInterrogation, drills: [ER, f] };
  act(() => store.progress((p) => ({ ...p, gramSkip: [legacyDrillId(point.id, ER)] })));
  render(<PointView data={frozenData} point={point} onStart={() => {}} />);
  assert.match(document.getElementById("gram-sec-practice")!.textContent ?? "", /题库 1 题/);
  cleanup();
  renderSession([f], () => {});
  fireEvent.click(screen.getByRole("button", { name: /没有错/ }));
  assert.equal(document.querySelector(".gram-full")?.textContent, "Il est parti tôt car il était fatigué.");
  assert.equal(document.querySelector(".gram-full b")?.textContent, "car");
});

test("old-app skips affect the first draw and counts, and reporting a revised drill writes its published id", () => {
  const revised = { ...VOUS, s: VOUS.s + " !" };
  const report = { ...GER, s: GER.s + " !" };
  const typed = present.drills.find((d) => d.k === "t" && drillTier(present, d) !== "detail")!;
  const point = { ...present, drills: [revised, report, typed] };
  const catalogue = { ...data, points: [point] };
  const old = legacyDrillId(point.id, revised);
  assert.notEqual(old, revised.id);
  act(() => store.progress((p) => ({ ...p, gramSkip: [old] })));
  let drawn: Drill[] = [];
  const open = () => render(<PointView data={catalogue} point={point} onStart={(steps) => { drawn = steps.map((s) => s.drill); }} />);
  open();
  const panel = document.getElementById("gram-sec-practice")!;
  assert.match(panel.textContent ?? "", /题库 2 题/);
  assert.deepEqual([...panel.querySelectorAll(".gram-kind-filter small")].map((x) => x.textContent), ["1", "1"]);
  fireEvent.click(panel.querySelector(".gram-practice-go")!);
  assert.deepEqual(new Set(drawn), new Set([report, typed]));
  cleanup();
  renderSession([report], () => {}, "round", catalogue);
  fireEvent.click(optionButton("commencons"));
  const button = screen.getByRole("button", { name: /这题有问题/ }) as HTMLButtonElement;
  fireEvent.click(button);
  assert.ok(button.disabled);
  assert.match(button.textContent ?? "", /以后不会再出这题/);
  assert.notEqual(report.id, legacyDrillId(point.id, report));
  assert.deepEqual(new Set(store.get().progress.gramSkip), new Set([old, report.id]));
  cleanup();
  open();
  fireEvent.click(document.querySelector(".gram-practice-go")!);
  assert.deepEqual(drawn, [typed]);
  cleanup();
  act(() => store.progress((p) => ({ ...p, gram: { present: dueCard(Date.now() - DAY) } })));
  render(<Overview data={catalogue} tabs={<div />} onStart={(steps) => { drawn = steps.map((s) => s.drill); }} onDiscourse={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /复习 1 个语法点.*约 1 题/ }));
  assert.deepEqual(drawn, [typed]);
  cleanup();
  act(() => store.progress((p) => ({
    ...p, gramSkip: [old, legacyDrillId(point.id, report), legacyDrillId(point.id, typed)],
    gram: { present: dueCard(Date.now() - DAY) }, gramTags: { "present|ger-cer": { n: 5, w: 4 } },
  })));
  render(<Overview data={catalogue} tabs={<div />} onStart={() => assert.fail("no drills")} onDiscourse={() => {}} />);
  assert.equal(document.querySelector(".gram-weak-box li"), null);
  const due = screen.getByRole("button", { name: /复习 1 个语法点/ }) as HTMLButtonElement;
  assert.ok(due.disabled);
  assert.match(due.textContent ?? "", /约 0 题/);
  assert.equal(due.title, "到期的语法点暂无可练题目");
});

test("Session: a wrong answer opens its rule; leaving mid-round asks first (cancel stays, confirm goes to the rule, the set kept, nothing graded)", async () => {
  startAt();
  const startHash = window.location.hash;
  assert.equal(hashParams().get("d"), "gd-test");
  let exits = 0;
  renderSession([GER, VOUS], () => exits++);
  fireEvent.click(optionButton("commencons"));
  const glance = document.querySelector(".gram-glance")!;
  assert.ok(glance.classList.contains("is-open"), "the rule glance opens after a wrong answer");
  assert.match(glance.querySelector(".gram-glance-toggle")!.textContent ?? "", /进阶 · /);
  assert.doesNotMatch(glance.textContent ?? "", /NaN/);
  const goRule = () => within(glance as HTMLElement).getByRole("button", { name: /去讲义看这条规则/ });
  // cancel: the same question, nothing left, nothing graded
  fireEvent.click(goRule());
  await waitFor(() => assert.ok(screen.getByRole("dialog", { name: "离开练习去看讲义？" })));
  fireEvent.click(screen.getByRole("button", { name: "继续做题" }));
  await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
  await act(async () => {});
  assert.equal(exits, 0);
  assert.equal(window.location.hash, startHash);
  assert.match(document.querySelector(".gram-sentence")!.textContent ?? "", /les cours à huit heures/);
  assert.equal(store.get().progress.gram?.present, undefined);
  // confirm: to the rule, the set kept, the unfinished round not graded
  fireEvent.click(goRule());
  await waitFor(() => assert.ok(screen.getByRole("dialog", { name: "离开练习去看讲义？" })));
  fireEvent.click(screen.getByRole("button", { name: "去看讲义" }));
  await waitFor(() => assert.equal(exits, 1));
  assert.equal(hashParams().get("p"), "present");
  assert.equal(hashParams().get("section"), "ger-cer");
  assert.equal(hashParams().get("d"), "gd-test");
  assert.equal(store.get().progress.gram?.present, undefined);
  assert.equal(store.get().progress.gramTags, undefined);
  cleanup();

  // a pitfall: 核心 · 易错, and the link goes to its rule
  startAt();
  exits = 0;
  renderSession([VOUS, GER], () => exits++);
  fireEvent.click(optionButton("faisez"));
  const g2 = document.querySelector(".gram-glance")!;
  assert.match(g2.querySelector(".gram-glance-toggle")!.textContent ?? "", /核心 · 易错/);
  assert.doesNotMatch(g2.textContent ?? "", /NaN/);
  fireEvent.click(within(g2 as HTMLElement).getByRole("button", { name: /去讲义看这条规则/ }));
  await waitFor(() => assert.ok(screen.getByRole("dialog", { name: "离开练习去看讲义？" })));
  fireEvent.click(screen.getByRole("button", { name: "去看讲义" }));
  await waitFor(() => assert.equal(exits, 1));
  assert.equal(hashParams().get("section"), "etre-avoir-aller-faire");
  assert.equal(hashParams().get("d"), "gd-test");
  assert.equal(store.get().progress.gram?.present, undefined);
});

test("Session: a pitfall hung under no rule shows itself in the glance and links to its layer", async () => {
  startAt();
  let exits = 0;
  renderSession([LOOSE_DRILL], () => exits++, "retry", looseData);
  fireEvent.click(optionButton("Je suis"));
  const glance = document.querySelector(".gram-glance")!;
  assert.match(glance.querySelector(".gram-glance-toggle")!.textContent ?? "", /进阶 · 易错 · J'ai vingt ans\./);
  assert.doesNotMatch(glance.querySelector(".gram-glance-toggle")!.textContent ?? "", /本点口诀/);
  assert.match(glance.querySelector(".gram-glance-body")!.textContent ?? "", /Je suis vingt ans\./);
  // a retry round leaves without asking
  fireEvent.click(within(glance as HTMLElement).getByRole("button", { name: /去讲义看这条规则/ }));
  await waitFor(() => assert.equal(exits, 1));
  assert.equal(hashParams().get("section"), "tier-advanced");
  assert.equal(hashParams().get("d"), "gd-test");
});

test("Session: a drill with no tag (a class supplement) leads back to the point's page, asking first, the set kept", async () => {
  const { g: _g, ...rest } = pick("er-basic", "Nous étudions le droit");
  void _g;
  const NO_TAG: Drill = rest;
  startAt();
  const startHash = window.location.hash;
  let exits = 0;
  renderSession([NO_TAG, GER], () => exits++);
  fireEvent.click(optionButton("étudons"));
  const glance = document.querySelector(".gram-glance")!;
  assert.ok(glance.classList.contains("is-open"));
  assert.match(glance.querySelector(".gram-glance-toggle")!.textContent ?? "", /本点口诀/);
  assert.equal(within(glance as HTMLElement).queryByRole("button", { name: /去讲义看这条规则/ }), null);
  const goPoint = () => within(glance as HTMLElement).getByRole("button", { name: /去本点讲义/ });
  // cancel: the same question, nothing graded
  fireEvent.click(goPoint());
  const dialog = await waitFor(() => screen.getByRole("dialog", { name: "离开练习去看讲义？" }));
  assert.match(dialog.textContent ?? "", /确定去看本点讲义？/);
  assert.doesNotMatch(dialog.textContent ?? "", /这条规则/);
  fireEvent.click(screen.getByRole("button", { name: "继续做题" }));
  await waitFor(() => assert.equal(screen.queryByRole("dialog"), null));
  await act(async () => {});
  assert.equal(exits, 0);
  assert.equal(window.location.hash, startHash);
  assert.match(document.querySelector(".gram-sentence")!.textContent ?? "", /le droit/);
  assert.equal(store.get().progress.gram?.present, undefined);
  // confirm: to the point's page (no section), the set kept, nothing graded
  fireEvent.click(goPoint());
  await waitFor(() => assert.ok(screen.getByRole("dialog", { name: "离开练习去看讲义？" })));
  fireEvent.click(screen.getByRole("button", { name: "去看讲义" }));
  await waitFor(() => assert.equal(exits, 1));
  assert.equal(window.location.hash, "#/grammar?p=present&d=gd-test");
  assert.equal(hashParams().get("section"), null);
  assert.equal(store.get().progress.gram?.present, undefined);
  assert.equal(store.get().progress.gramTags, undefined);
});

test("Session → Summary: badges without NaN, an old alias and its rule merged, review links to the rule with the set kept, graded once", async () => {
  startAt();
  let exits = 0;
  renderSession([GER, ER_OLD, ER], () => exits++);
  for (const wrong of ["commencons", "parle", "étudons"]) {
    fireEvent.click(optionButton(wrong));
    fireEvent.click(screen.getByRole("button", { name: /^继续/ }));
  }
  await waitFor(() => assert.ok(document.querySelector(".gram-summary")));
  const summary = document.querySelector(".gram-summary")!;
  assert.doesNotMatch(summary.textContent ?? "", /NaN/);
  // graded once
  const progress = () => store.get().progress;
  assert.equal(progress().gram?.present?.reps, 1);
  const tagsAfter = structuredClone(progress().gramTags);
  assert.ok(tagsAfter && Object.keys(tagsAfter).length > 0);
  // weak: r0 and er-basic are one rule (×2), ger-cer ×1
  const weak = [...summary.querySelectorAll(".gram-weak li")].map((li) => li.textContent ?? "");
  assert.equal(weak.length, 2);
  assert.match(weak[0], new RegExp(`${tagLabel(present, "er-basic")}.*×2`));
  assert.match(weak[1], new RegExp(`${tagLabel(present, "ger-cer")}.*×1`));
  // the review: one item per wrong answer, layer badges, links to the rule with the set kept
  const items = [...summary.querySelectorAll<HTMLElement>(".gram-rv")];
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((x) => x.querySelector(".gram-tag-chip")!.textContent),
    ["进阶", "核心", "核心"],
  );
  const links = items.map((x) => x.querySelector<HTMLAnchorElement>("a.link")!);
  const params = links.map((a) => new URLSearchParams(a.getAttribute("href")!.split("?")[1]));
  assert.deepEqual(
    params.map((p) => p.get("section")),
    ["ger-cer", "er-basic", "er-basic"],
  );
  for (const p of params) assert.equal(p.get("d"), "gd-test");
  // following a link leaves without grading again
  fireEvent.click(links[1]);
  assert.equal(exits, 1);
  await act(async () => {});
  assert.equal(progress().gram?.present?.reps, 1);
  assert.deepEqual(progress().gramTags, tagsAfter);
});
