import { resetTestDom } from "../../test-dom";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { GrammarData, GrammarPoint } from "../../lib/grammar";
import type { CardState } from "../../store/srs";
import { flush, resetProgress, store } from "../../store/store";
import { GRAMMAR_GROUPS_KEY } from "./catalog-groups";
import { GRAMMAR_VIEW_KEY } from "./GrammarDecks";
import { CheatSheet, Overview } from "./GrammarViews";

const data: GrammarData = JSON.parse(readFileSync(new URL("../../../public/atlas/grammar.json", import.meta.url), "utf8"));
const frozenInterrogation: GrammarPoint = JSON.parse(
  readFileSync(new URL("../../../scripts/grammar/fixtures/interrogation-r1-58e4afeb.json", import.meta.url), "utf8"),
).point;
const legacyData: GrammarData = { ...data, points: data.points.map((p) => (p.id === "interrogation" ? frozenInterrogation : p)) };
const DAY = 86400000;

const card = (due: number): CardState => ({ due, s: 3, d: 5, el: 1, sd: 1, ls: 1, reps: 1, lapses: 0, st: 2, seen: Date.now() - 5 * DAY, last: Date.now() - 2 * DAY });

function setGram(gram: Record<string, CardState>) {
  act(() => store.progress((p) => ({ ...p, gram })));
}

function renderOverview() {
  return render(<Overview data={data} tabs={<div />} onStart={() => {}} onDiscourse={() => {}} />);
}

const toggle = (key: string, view = "category") => {
  const el = document.getElementById(`gram-toggle-${view}-${key}`);
  assert.ok(el, `toggle ${view}/${key} missing`);
  return el as HTMLButtonElement;
};
const panel = (key: string, view = "category") => {
  const el = document.getElementById(`gram-panel-${view}-${key}`);
  assert.ok(el, `panel ${view}/${key} missing`);
  return el as HTMLElement;
};
const expanded = (key: string, view = "category") => toggle(key, view).getAttribute("aria-expanded");
const savedGroups = () => JSON.parse(localStorage.getItem(GRAMMAR_GROUPS_KEY) ?? "{}");
const CATS = ["tense", "pronoun", "determiner", "syntax", "clause", "preposition"];
const inCat = (c: string) => data.points.filter((p) => p.category === c);

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  store.settings({ startLevel: 2 });
  localStorage.removeItem(GRAMMAR_GROUPS_KEY);
  sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  resetProgress();
  store.settings({ startLevel: 0 });
  flush();
  resetTestDom();
});

test("topic groups are the default view, collapsed, with valid disclosure wiring and no level anywhere", () => {
  const { container } = renderOverview();
  assert.equal(screen.getByRole("button", { name: "按专题" }).getAttribute("aria-pressed"), "true");
  // no view by level, no level quick-jump, no level badge
  assert.equal(screen.queryByRole("button", { name: "按等级" }), null);
  assert.equal(screen.queryByRole("navigation", { name: "按等级直达" }), null);
  assert.equal(container.querySelector(".gram-lv, .gram-level-jump"), null);
  const toggles = [...container.querySelectorAll<HTMLButtonElement>(".gram-group-toggle")];
  assert.deepEqual(
    toggles.map((t) => t.querySelector(".gram-group-title")?.textContent),
    ["时态与语式", "代词与指代", "名词·冠词·配合", "句法结构与语序", "从句与逻辑连接", "介词搭配与辨析"],
  );
  for (const t of toggles) {
    assert.equal(t.getAttribute("aria-expanded"), "false");
    const ul = document.getElementById(t.getAttribute("aria-controls")!);
    assert.ok(ul, "aria-controls must reference an element");
    assert.equal(ul.tagName, "UL");
    assert.ok(ul.hasAttribute("hidden"));
  }
  // collapsed groups show a preview and the started count
  assert.match(toggle("pronoun").querySelector(".gram-group-meta")!.textContent!, new RegExp(`^0 / ${inCat("pronoun").length} 已开始$`));
  assert.ok(toggle("pronoun").querySelector(".gram-group-preview")?.textContent);
  assert.ok(screen.getByText("共 6 组 · 已展开 0 组"));
  // the recommendation names the point, never its level
  const rec = container.querySelector(".gram-act-main a.btn-primary")!;
  assert.match(rec.textContent!, /^推荐新学：/);
  assert.doesNotMatch(rec.textContent!, /\b(?:A1|A2|B1|B2)\b/);
});

test("an older stored « 按等级 » view falls back to the topics", () => {
  sessionStorage.setItem(GRAMMAR_VIEW_KEY, "level");
  renderOverview();
  assert.equal(screen.getByRole("button", { name: "按专题" }).getAttribute("aria-pressed"), "true");
  assert.ok(document.getElementById("gram-toggle-category-tense"));
});

test("toggling a group opens it and persists the choice", () => {
  renderOverview();
  fireEvent.click(toggle("pronoun"));
  assert.equal(expanded("pronoun"), "true");
  assert.equal(panel("pronoun").hasAttribute("hidden"), false);
  assert.equal(panel("pronoun").querySelectorAll(".gram-card").length, inCat("pronoun").length);
  assert.equal(toggle("pronoun").querySelector(".gram-group-preview"), null);
  assert.deepEqual(savedGroups(), { category: { pronoun: true } });

  fireEvent.click(toggle("pronoun"));
  assert.equal(expanded("pronoun"), "false");
  assert.deepEqual(savedGroups(), { category: { pronoun: false } });
});

test("expand all / collapse all toggle every group and disable themselves", () => {
  renderOverview();
  const expandBtn = screen.getByRole("button", { name: "全部展开" }) as HTMLButtonElement;
  const collapseBtn = screen.getByRole("button", { name: "全部收起" }) as HTMLButtonElement;
  assert.equal(collapseBtn.disabled, true);

  fireEvent.click(expandBtn);
  for (const c of CATS) assert.equal(expanded(c), "true");
  assert.equal(expandBtn.disabled, true);
  assert.equal(collapseBtn.disabled, false);
  assert.equal(document.querySelectorAll(".gram-list:not([hidden]) .gram-card").length, data.points.length);
  // no card carries a level badge
  assert.equal(document.querySelector(".gram-card .gram-lv"), null);
  for (const c of document.querySelectorAll(".gram-card-top")) assert.doesNotMatch(c.textContent!, /^(?:A1|A2|B1|B2)/);

  fireEvent.click(collapseBtn);
  for (const c of CATS) assert.equal(expanded(c), "false");
  assert.equal(collapseBtn.disabled, true);
  assert.equal(expandBtn.disabled, false);
});

test("search auto-expands matching groups and clearing restores the saved state", () => {
  renderOverview();
  fireEvent.click(toggle("pronoun"));
  assert.deepEqual(savedGroups(), { category: { pronoun: true } });

  const input = screen.getByRole("searchbox", { name: "搜索语法点" });
  fireEvent.change(input, { target: { value: "subjonctif" } });
  assert.equal(expanded("tense"), "true");
  assert.match(toggle("tense").querySelector(".gram-group-meta")!.textContent!, /^匹配 \d+ 个$/);
  const count = Number(/找到 (\d+) 个语法点/.exec(document.querySelector(".gram-search-count")!.textContent!)![1]);
  assert.equal(count, document.querySelectorAll(".gram-list .gram-card").length);

  // closing a group during search only affects this search
  fireEvent.click(toggle("tense"));
  assert.equal(expanded("tense"), "false");
  assert.deepEqual(savedGroups(), { category: { pronoun: true } });

  fireEvent.click(screen.getByRole("button", { name: "清空搜索" }));
  assert.equal(expanded("pronoun"), "true");
  for (const c of CATS.filter((x) => x !== "pronoun")) assert.equal(expanded(c), "false");
  assert.deepEqual(savedGroups(), { category: { pronoun: true } });

  // the same query again starts fresh: every match open; backspacing to empty also restores saved state
  fireEvent.change(input, { target: { value: "subjonctif" } });
  assert.equal(expanded("tense"), "true");
  fireEvent.change(input, { target: { value: "" } });
  assert.equal(expanded("pronoun"), "true");
  assert.equal(expanded("tense"), "false");
});

test("todo view opens 该复习了 by default, exposes due badge to assistive tech, and opens 还没掌握 when it leads", () => {
  const dueId = data.points.find((p) => p.category === "determiner")!.id;
  setGram({ [dueId]: card(Date.now() - DAY) });
  const { unmount } = renderOverview();
  fireEvent.click(screen.getByRole("button", { name: "待复习" }));
  assert.equal(expanded("due", "todo"), "true");
  assert.equal(expanded("new", "todo"), "false");
  assert.match(toggle("due", "todo").querySelector(".gram-group-meta")!.textContent!, /^到期或作文里又错了 · 1 个$/);
  // no due badge inside the todo view, but the topic view exposes it in the accessible button name
  assert.equal(document.querySelector(".gram-group-due"), null);
  fireEvent.click(screen.getByRole("button", { name: "按专题" }));
  const dueBadge = toggle("determiner").querySelector(".gram-group-due");
  assert.equal(dueBadge?.textContent, "1 待复习");
  assert.equal(dueBadge?.hasAttribute("aria-hidden"), false);
  assert.ok(screen.getByRole("button", { name: /名词·冠词·配合.*1 待复习/ }));
  unmount();

  // When no point is due, a weak point leads todo view and opens by default while new stays collapsed
  const weakPoint = data.points.find((p) => p.level === "B1" && p.rules.length > 0)!;
  act(() =>
    store.progress((p) => ({
      ...p,
      gram: { [weakPoint.id]: card(Date.now() + 5 * DAY) },
      gramTags: { [`${weakPoint.id}|r0`]: { n: 4, w: 3 } },
    })),
  );
  renderOverview();
  fireEvent.click(screen.getByRole("button", { name: "待复习" }));
  assert.equal(document.getElementById("gram-toggle-todo-due"), null);
  assert.equal(expanded("weak", "todo"), "true");
  assert.equal(expanded("new", "todo"), "false");
});

test("an old r0 statistic of present (now a tiered point) still makes present weak, under its new rule", () => {
  act(() =>
    store.progress((p) => ({
      ...p,
      gram: { present: card(Date.now() + 5 * DAY) },
      gramTags: { "present|r0": { n: 6, w: 5 } },
    })),
  );
  renderOverview();
  const box = document.querySelector(".gram-weak-box")!;
  assert.ok(box, "weak box missing");
  const link = within(box as HTMLElement).getByRole("link", { name: "-er 动词的基本变位" });
  assert.equal(link.getAttribute("href"), "#/grammar?p=present&section=er-basic");
  fireEvent.click(screen.getByRole("button", { name: "待复习" }));
  assert.equal(expanded("weak", "todo"), "true");
  assert.ok(panel("weak", "todo").querySelector('a[href="#/grammar?p=present"]'));
});

test("search finds a point by its built-in pitfalls (tiered points and an old-format point), wrong and right", () => {
  renderOverview();
  const input = screen.getByRole("searchbox", { name: "搜索语法点" });
  const hrefs = () => [...document.querySelectorAll<HTMLAnchorElement>(".gram-list .gram-card")].map((a) => a.getAttribute("href"));
  // present (tiered): the wrong form of a built-in pitfall
  fireEvent.change(input, { target: { value: "ils voyent" } });
  assert.ok(hrefs().includes("#/grammar?p=present"), `present missing: ${hrefs().join(", ")}`);
  // place-prep (tiered): the wrong and the right sentence of a built-in pitfall
  assert.equal(data.points.find((p) => p.id === "place-prep")?.format, "tiered");
  fireEvent.change(input, { target: { value: "Il habite en Mexique" } });
  assert.ok(hrefs().includes("#/grammar?p=place-prep"), `place-prep missing: ${hrefs().join(", ")}`);
  fireEvent.change(input, { target: { value: "Ils reviennent de Mexique" } });
  assert.ok(hrefs().includes("#/grammar?p=place-prep"));
  // comparatif (tiered in Batch 9): the wrong and the right sentence of a built-in pitfall
  assert.equal(data.points.find((p) => p.id === "comparatif")?.format, "tiered");
  fireEvent.change(input, { target: { value: "Ce vin est plus bon" } });
  assert.ok(hrefs().includes("#/grammar?p=comparatif"), `comparatif wrong missing: ${hrefs().join(", ")}`);
  fireEvent.change(input, { target: { value: "Ce vin est meilleur que l'autre" } });
  assert.ok(hrefs().includes("#/grammar?p=comparatif"), `comparatif right missing: ${hrefs().join(", ")}`);
  cleanup();

  // old-format point (via frozenInterrogation replacing interrogation without ID collision): wrong and right pitfall search
  assert.notEqual(frozenInterrogation.format, "tiered");
  render(<Overview data={legacyData} tabs={<div />} onStart={() => {}} onDiscourse={() => {}} />);
  const legacyInput = screen.getByRole("searchbox", { name: "搜索语法点" });
  fireEvent.change(legacyInput, { target: { value: "Où est-ce que vas-tu" } });
  assert.ok(hrefs().includes("#/grammar?p=interrogation"), `legacy interrogation wrong missing: ${hrefs().join(", ")}`);
  fireEvent.change(legacyInput, { target: { value: "Où est-ce que tu vas" } });
  assert.ok(hrefs().includes("#/grammar?p=interrogation"), `legacy interrogation right missing: ${hrefs().join(", ")}`);
});

test("the cheat sheet searches built-in pitfalls (tiered and legacy points), overlay pitfalls, and matrices", () => {
  const withOverlay: GrammarData = {
    ...data,
    points: data.points.map((p) =>
      p.id === "passif"
        ? {
            ...p,
            user: {
              overlay: {
                pitfalls: [{ id: "op-sheet", wrong: "Ce pont est bâtis en pierre.", right: "Ce pont est bâti en pierre.", why: "单数配合", created: 1, updatedAt: 1 }],
                updatedAt: 1,
              },
            },
          }
        : p,
    ),
  };
  render(<CheatSheet data={withOverlay} />);
  fireEvent.click(screen.getByRole("tab", { name: /口诀/ }));
  const input = screen.getByRole("searchbox", { name: "搜索速查表" });
  fireEvent.change(input, { target: { value: "ils voyent" } });
  assert.ok(document.getElementById("gram-sheet-present"), "present missing from the cheat sheet");
  fireEvent.change(input, { target: { value: "Il habite en Mexique" } });
  assert.ok(document.getElementById("gram-sheet-place-prep"), "place-prep missing from the cheat sheet");
  assert.equal(document.getElementById("gram-sheet-present"), null);
  fireEvent.change(input, { target: { value: "pont est batis" } });
  assert.ok(document.getElementById("gram-sheet-passif"), "passif overlay pitfall missing from the cheat sheet");

  fireEvent.click(screen.getByRole("tab", { name: /横向对比/ }));
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索对比表" }), { target: { value: "c'est belle" } });
  assert.ok(document.getElementById("gram-mat-mat-cest-ilest"), "mat-cest-ilest missing");
  cleanup();

  // legacy old-format point via frozenInterrogation: wrong and right built-in pitfalls in 口诀 tab
  render(<CheatSheet data={legacyData} />);
  fireEvent.click(screen.getByRole("tab", { name: /口诀/ }));
  const legacyInput = screen.getByRole("searchbox", { name: "搜索速查表" });
  fireEvent.change(legacyInput, { target: { value: "Où est-ce que vas-tu" } });
  assert.ok(document.getElementById("gram-sheet-interrogation"), "legacy interrogation wrong pitfall missing from cheat sheet");
  fireEvent.change(legacyInput, { target: { value: "Où est-ce que tu vas" } });
  assert.ok(document.getElementById("gram-sheet-interrogation"), "legacy interrogation right pitfall missing from cheat sheet");
});

test("CheatSheet deep link to a matrix clears active category and search filters and expands the target matrix", () => {
  const ui = render(<CheatSheet data={data} />);
  // filter to 时态与语式 + a query that excludes mat-cest-ilest (which is under syntax)
  fireEvent.click(screen.getByRole("button", { name: "时态与语式" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索对比表" }), { target: { value: "subjonctif" } });
  assert.equal(document.getElementById("gram-mat-mat-cest-ilest"), null, "mat-cest-ilest should be filtered out before deep link");

  // deep link from Palette to mat-cest-ilest
  ui.rerender(<CheatSheet data={data} section="mat-cest-ilest" />);
  const card = document.getElementById("gram-mat-mat-cest-ilest");
  assert.ok(card, "mat-cest-ilest should be rendered after deep link resets filters");
  assert.equal((screen.getByRole("searchbox", { name: "搜索对比表" }) as HTMLInputElement).value, "");
  assert.equal(screen.getByRole("button", { name: "全部专题" }).getAttribute("aria-pressed"), "true");
  assert.equal(within(card).getByRole("button", { name: /收起判断步骤与正误对比/ }).getAttribute("aria-expanded"), "true");
});

test("todo search counts only points in the todo groups", () => {
  const [dueP, ...rest] = data.points;
  setGram({ [dueP.id]: card(Date.now() - DAY), ...Object.fromEntries(rest.map((p) => [p.id, card(Date.now() + 10 * DAY)])) });
  renderOverview();
  fireEvent.click(screen.getByRole("button", { name: "待复习" }));
  fireEvent.change(screen.getByRole("searchbox", { name: "搜索语法点" }), { target: { value: "subjonctif" } });
  assert.ok(screen.getByText("找到 0 个语法点"));
  assert.ok(screen.getByText("待复习中没有匹配的语法点，可切到「按专题」查看。"));
  assert.equal(screen.queryByRole("group", { name: "分组展开控制" }), null);
});

test("overview layout: head tool bar, three entries in 今天练什么, 语篇综合训练 as a full-width section after the grid", () => {
  setGram({});
  renderOverview();
  const headBar = document.querySelector(".page-head > .gram-head-bar");
  assert.ok(headBar, "head tool bar missing");
  assert.equal(headBar.querySelector("nav.gram-level-jump"), null);
  assert.ok(headBar.querySelector('.gram-own-tools[role="group"][aria-label="添加自己的语法"]'));

  const actions = screen.getByRole("region", { name: "今天练什么" });
  assert.ok(actions.querySelector(".gram-act-main"));
  assert.ok(actions.querySelector(".gram-hub-link"));
  assert.ok(within(actions).getByRole("button", { name: /^TCF（18 题 · 15:00）/ }));
  assert.equal(within(actions).queryByRole("group", { name: "语篇筛选" }), null);

  const disc = screen.getByRole("region", { name: "语篇综合训练" });
  assert.ok(disc.classList.contains("gram-discourse-sec"));
  assert.equal(disc.previousElementSibling?.classList.contains("gram-home-grid"), true);
  assert.ok(within(disc).getByRole("group", { name: "语篇筛选" }));
  assert.equal(disc.querySelectorAll(".gram-discourse-list > li").length, 6);
  assert.ok(within(disc).getByRole("button", { name: /^展开其余 \d+ 篇$/ }));
});

test("语法集 view marks the empty state and keeps one 新建 form when the first set is added", async () => {
  renderOverview();
  fireEvent.click(screen.getByRole("button", { name: "语法集", pressed: false }));
  const form = document.querySelector("form.deck-new");
  assert.ok(form);
  assert.ok(document.querySelector(".gram-decks.is-empty > .gram-deck-grid.is-empty > .gram-deck-new-item > form.deck-new"));
  fireEvent.change(screen.getByLabelText("新语法集名称"), { target: { value: "Edito B2 第 3 课" } });
  fireEvent.click(screen.getByRole("button", { name: /新建$/ }));
  await waitFor(() => assert.equal(document.querySelectorAll(".gram-deck-item").length, 1));
  assert.equal(document.querySelector(".gram-decks.is-empty"), null);
  assert.equal(document.querySelector("form.deck-new"), form);
});
