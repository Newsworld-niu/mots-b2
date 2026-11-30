import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { register } from "node:module";
import { afterEach, beforeEach, test } from "node:test";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { aiJson, JsonRequest } from "../ai/clients";
import { defaultAiConfig, setAiConfig } from "../ai/config";
import { AtlasContext } from "../atlas/context";
import type { Atlas, WordRef } from "../atlas/types";
import { COMM_DECK_ID } from "../lib/communication-schema";
import { applyAddCommPhrase, applyCreateCommScenario, applyCreateCommTopic, applyRemoveCommPhrase, applySetCommNote, applyUpdateCommPhrase } from "../store/communication";
import { flush, resetProgress, store } from "../store/store";
import { setConfirmTestHandler } from "../ui/ConfirmSheet";
import { CommForm } from "../ui/CommForm";
import { Palette } from "../ui/Palette";
import { Toasts } from "../ui/Toast";

// the page imports its stylesheet: load .css as an empty module here (the build handles it for real)
register("data:text/javascript," + encodeURIComponent('export async function load(url, ctx, next) { if (url.endsWith(".css")) return { format: "module", source: "", shortCircuit: true }; return next(url, ctx); }'));
const { Communication } = await import("./Communication");

const realFetch = globalThis.fetch;
const T0 = Date.now() - 1000;

const ref = (id: string, word: string, zh: string, order: number): WordRef => ({ id, word, zh, ipa: "", cefr: 1, topic: 0, media: 0, order });
const words = [ref("bonjour", "bonjour", "你好", 0), ref("avocat", "avocat", "律师", 1), ref("avocat-2", "avocat", "牛油果", 2)];
const atlas = {
  id: "test",
  name: "test",
  kind: "open",
  count: words.length,
  examples: 0,
  illustrated: 0,
  topics: [],
  cefr: [],
  words,
  custom: [],
  byId: new Map(words.map((w) => [w.id, w])),
  entry: async () => {
    throw new Error("no entries");
  },
  peek: () => undefined,
  img: () => null,
  audio: () => null,
} as unknown as Atlas;

const page = (props: Parameters<typeof Communication>[0]) => (
  <AtlasContext.Provider value={atlas}>
    <Communication {...props} />
  </AtlasContext.Provider>
);

beforeEach(() => {
  store.useDataset("francais-b2-lexicon");
  resetProgress();
  globalThis.fetch = (async () => new Response("{}", { status: 404 })) as typeof fetch;
});

afterEach(() => {
  cleanup();
  setConfirmTestHandler(null);
  setAiConfig(defaultAiConfig());
  resetProgress();
  flush();
  globalThis.fetch = realFetch;
  resetTestDom();
});

test("overview: scenarios, the first group open, search without accents, register and 我添加的 filters", async () => {
  render(page({}));
  const bar = screen.getByRole("navigation", { name: "选择情景" });
  assert.equal(within(bar).getAllByRole("link").length, 15, "全部情景 + 14 scenarios");
  assert.ok(within(bar).getByRole("link", { name: /餐厅点餐/ }).getAttribute("href")?.includes("s=restaurant"));
  // the first scenario is open, the others closed
  assert.equal(document.querySelector("#comm-toggle-salutations")?.getAttribute("aria-expanded"), "true");
  assert.equal(document.querySelector("#comm-toggle-restaurant")?.getAttribute("aria-expanded"), "false");
  assert.equal(document.querySelectorAll(".comm-group.is-open .comm-topic-card").length, 3);
  assert.match(document.body.textContent ?? "", /共 8 条表达 · 查看对话与详情/);

  // searching without accents opens every matching group and lists the matching phrases
  fireEvent.change(screen.getByLabelText("搜索交际内容"), { target: { value: "deja quelque" } });
  const hits = screen.getByRole("region", { name: "命中表达速查" });
  assert.match(hits.textContent ?? "", /Malheureusement, j'ai déjà quelque chose de prévu\./);
  assert.ok(within(hits).getByRole("link", { name: /邀请、提议与拒绝 · 委婉谢绝邀约/ }));
  assert.ok(document.querySelector("#comm-toggle-invitation")?.getAttribute("aria-expanded") === "true");

  // register filter: only 口语 phrases
  fireEvent.change(screen.getByLabelText("搜索交际内容"), { target: { value: "" } });
  fireEvent.click(within(screen.getByRole("group", { name: "按语域筛选" })).getByRole("button", { name: "口语" }));
  const regs = [...document.querySelectorAll(".comm-hits .comm-reg")].map((x) => x.textContent);
  assert.ok(regs.length > 5 && regs.every((r) => r === "口语"), JSON.stringify(regs));
  fireEvent.click(within(screen.getByRole("group", { name: "按语域筛选" })).getByRole("button", { name: "全部" }));

  // 我添加的: nothing yet, then a phrase of mine
  fireEvent.click(screen.getByRole("button", { name: /我添加的/ }));
  assert.match(document.body.textContent ?? "", /还没有自己添加的表达/);
  act(() => store.progress((p) => applyAddCommPhrase(p, "marche-caisse", { fr: "Je peux avoir un sac ?", zh: "能给个袋子吗？", register: "courant" }, { now: T0 }).p));
  await waitFor(() => assert.match(screen.getByRole("region", { name: "命中表达速查" }).textContent ?? "", /Je peux avoir un sac/));
  assert.match(screen.getByRole("button", { name: /我添加的/ }).textContent ?? "", /1/);
  assert.equal(document.querySelectorAll(".comm-catalog .comm-topic-card").length, 1);
});

test("one scenario: its banner and its topics; an own scenario can be renamed / deleted", () => {
  act(() => store.progress((p) => applyCreateCommScenario(p, { label: "运动与健身", fr: "Sport" }, { now: T0, id: "cs-sport0001" }).p));
  const { unmount } = render(page({ scenarioId: "restaurant" }));
  const region = screen.getByRole("region", { name: "餐厅点餐 情景" });
  assert.match(region.textContent ?? "", /Au restaurant & au café/);
  assert.equal(region.querySelectorAll(".comm-topic-card").length, 3);
  assert.equal(within(region).queryByRole("button", { name: /重命名/ }), null);
  unmount();
  render(page({ scenarioId: "cs-sport0001" }));
  const own = screen.getByRole("region", { name: "运动与健身 情景" });
  assert.ok(within(own).getByRole("button", { name: /重命名 \/ 删除/ }));
  assert.ok(within(own).getByRole("button", { name: /添加第一个主题/ }));
});

test("topic page: dialogue + 8 phrases side by side; more phrases flow into a full-width grid; no dialogue = full width", () => {
  const { unmount } = render(page({ topicId: "commander-repas", scenarioId: "hotel" }));
  // the topic's own scenario wins over a stale `s`
  assert.match(screen.getByRole("navigation", { name: "返回" }).textContent ?? "", /餐厅点餐/);
  assert.ok(document.querySelector(".comm-work .comm-work-side .comm-dialogue"));
  assert.equal(document.querySelectorAll(".comm-work-main .comm-phrase").length, 8);
  assert.equal(document.querySelector(".comm-more-grid"), null);
  unmount();

  act(() =>
    store.progress((p) => {
      let q = p;
      for (let i = 0; i < 12; i++) q = applyAddCommPhrase(q, "commander-repas", { fr: `Encore une question ${i} ?`, zh: `问题 ${i}` }, { now: T0 + i }).p;
      return q;
    }),
  );
  const second = render(page({ topicId: "commander-repas" }));
  assert.equal(document.querySelectorAll(".comm-work-main .comm-phrase").length, 8);
  assert.equal(document.querySelectorAll(".comm-more-grid .comm-phrase").length, 12);
  assert.match(document.querySelector(".comm-more-grid .comm-phrase.is-mine")?.textContent ?? "", /我添加的/);
  second.unmount();

  act(() =>
    store.progress((p) => applyCreateCommTopic(p, { scenarioId: "travail", title: "只有表达的主题", phrases: [{ fr: "Je suis partant.", zh: "我参加。" }] }, { now: T0, id: "ct-onlyphr01" }).p),
  );
  const third = render(page({ topicId: "ct-onlyphr01" }));
  assert.equal(document.querySelector(".comm-work-side"), null);
  assert.equal(document.querySelectorAll(".comm-full .comm-phrase").length, 1);
  third.unmount();

  act(() => store.progress((p) => applyCreateCommTopic(p, { scenarioId: "travail", title: "空主题" }, { now: T0, id: "ct-empty0001" }).p));
  const fourth = render(page({ topicId: "ct-empty0001" }));
  assert.ok(screen.getByRole("button", { name: /添加第一条表达/ }));
  fourth.unmount();

  render(page({ topicId: "ct-deleted01" }));
  assert.match(document.body.textContent ?? "", /这个主题已经不在了/);
  assert.ok(screen.getByRole("link", { name: /← 返回交际总览/ }));
});

test("加入卡组 puts a phrase in the deck 交际表达; a long phrase opens the word form instead", async () => {
  act(() =>
    store.progress(
      (p) =>
        applyAddCommPhrase(p, "annonce-questions", { fr: "Bonjour, je vous appelle parce que j'ai vu votre annonce et j'aimerais vraiment en savoir plus.", zh: "长句" }, { now: T0, id: "cp-longone01" }).p,
    ),
  );
  render(page({ topicId: "saluer-aborder" }));
  fireEvent.click(screen.getByRole("button", { name: "把「Bonjour, Madame.」加入卡组" }));
  await waitFor(() => assert.ok(screen.getByRole("button", { name: "「Bonjour, Madame.」已加入卡组" })));
  const deck = store.get().progress.decks?.find((d) => d.id === COMM_DECK_ID);
  assert.equal(deck?.words.length, 1);
  assert.equal(store.get().progress.commCardLinks?.["saluer-aborder-1"], deck?.words[0]);
  cleanup();

  render(page({ topicId: "annonce-questions" }));
  const decksBefore = store.get().progress.decks;
  fireEvent.click(screen.getByRole("button", { name: /^把「Bonjour, je vous appelle/ }));
  await waitFor(() => assert.ok(screen.getByRole("heading", { name: /整理成词卡/ })));
  await waitFor(() => assert.ok(document.querySelector(".word-form")));
  assert.equal(store.get().progress.decks, decksBefore, "nothing is created before the form is saved");
});

/* ---------- the form ---------- */

test("CommForm: a phrase with a new scenario and a new topic is saved in one step; cancelling leaves nothing", async () => {
  let done: unknown = "pending";
  const { unmount } = render(<CommForm mode="create" onDone={(d) => (done = d)} />);
  fireEvent.change(screen.getByLabelText("情景"), { target: { value: "__new" } });
  fireEvent.change(screen.getByLabelText("新情景名称"), { target: { value: "运动与健身" } });
  fireEvent.change(screen.getByLabelText("新主题标题"), { target: { value: "健身房办卡" } });
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  assert.equal(done, null);
  assert.equal(store.get().progress.customCommScenarios, undefined, "cancel leaves no empty scenario");
  unmount();

  render(<CommForm mode="create" onDone={(d) => (done = d)} />);
  fireEvent.change(screen.getByLabelText("情景"), { target: { value: "__new" } });
  fireEvent.change(screen.getByLabelText("新情景名称"), { target: { value: "运动与健身" } });
  fireEvent.change(screen.getByLabelText("新主题标题"), { target: { value: "健身房办卡" } });
  // a phrase without its meaning is refused and nothing is saved
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Je voudrais un abonnement." } });
  fireEvent.submit(screen.getByRole("form", { name: "添加常用表达" }));
  assert.equal(store.get().progress.customCommScenarios, undefined);
  fireEvent.change(screen.getByLabelText("中文意思"), { target: { value: "我想办张卡。" } });
  fireEvent.click(within(screen.getByRole("group", { name: "语域" })).getByRole("button", { name: "日常" }));
  fireEvent.submit(screen.getByRole("form", { name: "添加常用表达" }));
  const p = store.get().progress;
  const sid = Object.keys(p.customCommScenarios ?? {})[0];
  const topic = Object.values(p.customCommTopics ?? {})[0];
  assert.ok(sid && topic);
  assert.equal(topic.scenarioId, sid);
  assert.equal(topic.title, "健身房办卡");
  assert.deepEqual(topic.phrases.map((x) => [x.fr, x.zh, x.register]), [["Je voudrais un abonnement.", "我想办张卡。", "courant"]]);
  assert.deepEqual(done, { kind: "phrase", topicId: topic.id, phraseId: topic.phrases[0].id });
});

test("CommForm: edit and delete an own phrase, edit and delete an own topic, a topic with rows", async () => {
  act(() => store.progress((p) => applyAddCommPhrase(p, "proposer-sortie", { fr: "On se fait un ciné ?", zh: "去看电影吗？" }, { now: T0, id: "cp-cine00001" }).p));
  const first = render(<CommForm mode="edit-phrase" topicId="proposer-sortie" phraseId="cp-cine00001" onDone={() => {}} />);
  assert.equal((screen.getByLabelText("法语表达") as HTMLInputElement).value, "On se fait un ciné ?");
  // the same French already in the topic is flagged
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "On pourrait aller au cinéma." } });
  assert.match(document.querySelector(".wf-same")?.textContent ?? "", /内置/);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "On se fait un ciné ce soir ?" } });
  fireEvent.submit(screen.getByRole("form", { name: "编辑常用表达" }));
  assert.equal(store.get().progress.commOverlays?.["proposer-sortie"]?.phrases?.[0].fr, "On se fait un ciné ce soir ?");
  first.unmount();
  setConfirmTestHandler(() => true);
  const second = render(<CommForm mode="edit-phrase" topicId="proposer-sortie" phraseId="cp-cine00001" onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /删除这条/ }));
  await waitFor(() => assert.equal(store.get().progress.commOverlays?.["proposer-sortie"]?.phrases, undefined));
  assert.ok(store.get().progress.tombstones?.["commPhrase:proposer-sortie:cp-cine00001"]);
  second.unmount();

  // a whole topic with tips, dialogue lines and phrases (rows keep their own keys)
  let done: unknown;
  const third = render(<CommForm mode="create" tab="topic" scenarioId="travail" onDone={(d) => (done = d)} />);
  fireEvent.change(screen.getByLabelText("主题标题"), { target: { value: "团建活动" } });
  fireEvent.change(screen.getByLabelText("注意点 1"), { target: { value: "提前问清费用" } });
  fireEvent.click(screen.getByRole("button", { name: /加一条注意点/ }));
  fireEvent.change(screen.getByLabelText("注意点 2"), { target: { value: "第二条" } });
  fireEvent.click(screen.getByRole("button", { name: "删除注意点 1" }));
  assert.equal((screen.getByLabelText("注意点 1") as HTMLInputElement).value, "第二条");
  fireEvent.click(screen.getByRole("button", { name: /加一句对话/ }));
  fireEvent.change(screen.getByLabelText("第 1 句法语"), { target: { value: "Tu viens au séminaire ?" } });
  fireEvent.change(screen.getByLabelText("第 1 条表达法语"), { target: { value: "Je m'inscris !" } });
  fireEvent.change(screen.getByLabelText("第 1 条表达中文"), { target: { value: "我报名！" } });
  fireEvent.submit(screen.getByRole("form", { name: "添加交际主题" }));
  const topic = Object.values(store.get().progress.customCommTopics ?? {})[0];
  assert.equal(topic.scenarioId, "travail");
  assert.deepEqual(topic.tips, ["第二条"]);
  assert.equal(topic.dialogue[0].fr, "Tu viens au séminaire ?");
  assert.equal(topic.phrases[0].fr, "Je m'inscris !");
  assert.deepEqual(done, { kind: "topic", topicId: topic.id });
  third.unmount();

  const fourth = render(<CommForm mode="edit-topic" topicId={topic.id} onDone={() => {}} />);
  fireEvent.change(screen.getByLabelText("情景"), { target: { value: "invitation" } });
  fireEvent.submit(screen.getByRole("form", { name: "编辑交际主题" }));
  assert.equal(store.get().progress.customCommTopics?.[topic.id]?.scenarioId, "invitation");
  fourth.unmount();
  render(<CommForm mode="edit-topic" topicId={topic.id} onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /删除主题/ }));
  await waitFor(() => assert.equal(store.get().progress.customCommTopics, undefined));
  assert.ok(store.get().progress.tombstones?.[`commTopic:${topic.id}`]);
});

test("CommForm: AI 一键补全 fills only what is still empty, also when the learner types while it runs", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, gemini: "test-mock-key" }, text: { provider: "gemini", model: "gemini-2.5-flash" }, vision: { provider: "gemini", model: "gemini-2.5-flash" } });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const calls: JsonRequest[] = [];
  const request = (async (_job: string, req: JsonRequest) => {
    calls.push(req);
    await gate;
    return { fr: "AI 改写的法语（不应出现）", zh: "AI 的中文", register: "formel", note: "AI 的提示", reply: "Bien sûr." };
  }) as unknown as typeof aiJson;
  render(<CommForm mode="create" topicId="gare-billets" onDone={() => {}} deps={{ request }} />);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Il reste des places en première ?" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  await waitFor(() => assert.equal(calls.length, 1));
  assert.equal(calls[0].schemaName, "comm_phrase_draft");
  assert.match(calls[0].text, /gare|火车/);
  // typed while the AI is working: kept
  fireEvent.change(screen.getByLabelText("用法提示"), { target: { value: "我自己写的提示" } });
  await act(async () => {
    release();
    await gate;
  });
  await waitFor(() => assert.equal((screen.getByLabelText("中文意思") as HTMLInputElement).value, "AI 的中文"));
  assert.equal((screen.getByLabelText("法语表达") as HTMLInputElement).value, "Il reste des places en première ?");
  assert.equal((screen.getByLabelText("用法提示") as HTMLInputElement).value, "我自己写的提示");
  assert.equal((screen.getByLabelText("对方可能的回应") as HTMLInputElement).value, "Bien sûr.");
  assert.equal(within(screen.getByRole("group", { name: "语域" })).getByRole("button", { name: "正式" }).getAttribute("aria-pressed"), "true");

  // the topic form: rows are filled only when they are all empty
  cleanup();
  const topicReq = (async () => ({
    title: "AI 标题",
    fr: "Titre IA",
    level: "B2",
    summary: "AI 说明",
    tips: ["AI 提示一", "AI 提示二"],
    dialogue: [{ speaker: "A", fr: "Bonjour !", zh: "你好！" }],
    phrases: [{ fr: "Merci !", zh: "谢谢！", register: "courant", note: "", reply: "" }],
  })) as unknown as typeof aiJson;
  render(<CommForm mode="create" tab="topic" onDone={() => {}} deps={{ request: topicReq }} />);
  fireEvent.change(screen.getByLabelText("主题标题"), { target: { value: "我的标题" } });
  fireEvent.change(screen.getByLabelText("注意点 1"), { target: { value: "我自己的提示" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  await waitFor(() => assert.equal((screen.getByLabelText("情景说明") as HTMLTextAreaElement).value, "AI 说明"));
  assert.equal((screen.getByLabelText("主题标题") as HTMLInputElement).value, "我的标题");
  assert.equal((screen.getByLabelText("法语标题") as HTMLInputElement).value, "Titre IA");
  assert.equal((screen.getByLabelText("注意点 1") as HTMLInputElement).value, "我自己的提示");
  assert.equal(screen.queryByLabelText("注意点 2"), null);
  assert.equal((screen.getByLabelText("第 1 句法语") as HTMLInputElement).value, "Bonjour !");
  assert.equal((screen.getByLabelText("第 1 条表达法语") as HTMLInputElement).value, "Merci !");
  assert.equal(within(screen.getByRole("group", { name: "等级" })).getByRole("button", { name: "B2" }).getAttribute("aria-pressed"), "true");
});

test("CommForm: a new scenario, renamed, then deleted with its topics", async () => {
  let done: unknown;
  const first = render(<CommForm mode="scenario" onDone={(d) => (done = d)} />);
  fireEvent.change(screen.getByLabelText("情景名称"), { target: { value: "运动与健身" } });
  fireEvent.submit(screen.getByRole("form", { name: "新建情景" }));
  const sid = Object.keys(store.get().progress.customCommScenarios ?? {})[0];
  assert.deepEqual(done, { kind: "scenario", scenarioId: sid });
  first.unmount();
  act(() => store.progress((p) => applyCreateCommTopic(p, { scenarioId: sid, title: "健身房" }, { now: Date.now() }).p));
  const second = render(<CommForm mode="scenario" scenarioId={sid} onDone={() => {}} />);
  fireEvent.change(screen.getByLabelText("情景名称"), { target: { value: "运动" } });
  fireEvent.submit(screen.getByRole("form", { name: "编辑情景" }));
  assert.equal(store.get().progress.customCommScenarios?.[sid]?.label, "运动");
  second.unmount();
  setConfirmTestHandler(() => true);
  render(<CommForm mode="scenario" scenarioId={sid} onDone={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: /删除情景/ }));
  await waitFor(() => assert.equal(store.get().progress.customCommScenarios, undefined));
  assert.equal(store.get().progress.customCommTopics, undefined, "its topics go with it");
  assert.deepEqual(Object.keys(store.get().progress.tombstones ?? {}).filter((k) => k.startsWith("comm")), [`commScenario:${sid}`], "one tombstone");
});

/* ---------- review fixes ---------- */

test("an ambiguous phrase: the word form lists the cards of that spelling and picking one binds it (no new card)", async () => {
  act(() => store.progress((p) => applyAddCommPhrase(p, "commander-repas", { fr: "avocat", zh: "鳄梨酱" }, { now: T0, id: "cp-avocat003" }).p));
  render(page({ topicId: "commander-repas" }));
  fireEvent.click(screen.getByRole("button", { name: "把「avocat」加入卡组" }));
  await waitFor(() => assert.ok(document.querySelector(".word-form .wf-same")));
  const row = [...document.querySelectorAll(".wf-same li")].find((li) => /牛油果/.test(li.textContent ?? ""))!;
  assert.ok(row, "both cards of that spelling are offered");
  fireEvent.click(within(row as HTMLElement).getByRole("button", { name: "加入这个" }));
  const p = store.get().progress;
  assert.deepEqual(p.decks?.find((d) => d.id === COMM_DECK_ID)?.words, ["avocat-2"]);
  assert.equal(p.commCardLinks?.["cp-avocat003"], "avocat-2");
  assert.equal(p.custom, undefined, "no new card");
  await waitFor(() => assert.ok(!document.querySelector(".word-form"), "the form closes"));
});

test("a long phrase saved from the word form: one card, linked, not marked 自动填写·待核对", async () => {
  act(() =>
    store.progress(
      (p) =>
        applyAddCommPhrase(p, "annonce-questions", { fr: "Bonjour, je vous appelle parce que j'ai vu votre annonce et j'aimerais vraiment en savoir plus.", zh: "长句" }, { now: T0, id: "cp-longtwo01" }).p,
    ),
  );
  render(page({ topicId: "annonce-questions" }));
  fireEvent.click(screen.getByRole("button", { name: /^把「Bonjour, je vous appelle/ }));
  await waitFor(() => assert.ok(document.querySelector(".word-form")));
  fireEvent.submit(document.querySelector(".word-form")!);
  await waitFor(() => assert.ok(store.get().progress.commCardLinks?.["cp-longtwo01"]));
  const p = store.get().progress;
  const id = p.commCardLinks!["cp-longtwo01"];
  assert.equal(Object.keys(p.custom ?? {}).length, 1);
  assert.equal(p.custom?.[id]?.auto, undefined, "the learner checked it: not auto");
  assert.deepEqual(p.decks?.find((d) => d.id === COMM_DECK_ID)?.words, [id]);
});

test("TopicForm: a level picked while AI runs is kept; AI's phrase notes and replies are saved", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, gemini: "test-mock-key" }, text: { provider: "gemini", model: "gemini-2.5-flash" }, vision: { provider: "gemini", model: "gemini-2.5-flash" } });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const request = (async () => {
    await gate;
    return {
      title: "AI 标题",
      fr: "Titre IA",
      level: "B2",
      summary: "AI 说明",
      tips: ["AI 提示"],
      dialogue: [{ speaker: "A", fr: "Bonjour !", zh: "你好！" }],
      phrases: [{ fr: "Merci beaucoup !", zh: "非常感谢！", register: "courant", note: "最常用的感谢", reply: "Je vous en prie." }],
    };
  }) as unknown as typeof aiJson;
  let done: unknown;
  render(<CommForm mode="create" tab="topic" scenarioId="travail" onDone={(d) => (done = d)} deps={{ request }} />);
  fireEvent.change(screen.getByLabelText("主题标题"), { target: { value: "致谢" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  // picked while the request runs
  fireEvent.click(within(screen.getByRole("group", { name: "等级" })).getByRole("button", { name: "A2" }));
  await act(async () => {
    release();
    await gate;
  });
  await waitFor(() => assert.equal((screen.getByLabelText("第 1 条表达法语") as HTMLInputElement).value, "Merci beaucoup !"));
  assert.equal(within(screen.getByRole("group", { name: "等级" })).getByRole("button", { name: "A2" }).getAttribute("aria-pressed"), "true");
  assert.match(document.querySelector(".comm-form-row-extra")?.textContent ?? "", /最常用的感谢.*Je vous en prie\./);
  fireEvent.submit(screen.getByRole("form", { name: "添加交际主题" }));
  const topic = Object.values(store.get().progress.customCommTopics ?? {})[0];
  assert.equal(topic.level, "A2");
  assert.equal(topic.phrases[0].note, "最常用的感谢");
  assert.equal(topic.phrases[0].reply, "Je vous en prie.");
  assert.deepEqual(done, { kind: "topic", topicId: topic.id });

  // a dialogue row with only a speaker, or a phrase row with only a register, is the learner's: AI leaves the rows alone
  cleanup();
  const again = (async () => ({ title: "", fr: "", level: "", summary: "", tips: [], dialogue: [{ speaker: "A", fr: "AI 对话", zh: "" }], phrases: [{ fr: "AI 表达", zh: "", register: "", note: "", reply: "" }] })) as unknown as typeof aiJson;
  render(<CommForm mode="create" tab="topic" onDone={() => {}} deps={{ request: again }} />);
  fireEvent.change(screen.getByLabelText("主题标题"), { target: { value: "另一个" } });
  fireEvent.click(screen.getByRole("button", { name: /加一句对话/ }));
  fireEvent.change(screen.getByLabelText("第 1 句说话人"), { target: { value: "Moi" } });
  fireEvent.change(screen.getByLabelText("第 1 条表达语域"), { target: { value: "formel" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  await waitFor(() => assert.equal(screen.getByRole("button", { name: /AI 一键补全/ }).hasAttribute("disabled"), false));
  assert.equal((screen.getByLabelText("第 1 句法语") as HTMLInputElement).value, "");
  assert.equal((screen.getByLabelText("第 1 条表达法语") as HTMLInputElement).value, "");
});

test("CommForm: the two tabs are a keyboard tablist; deleting a topic hands back its scenario", async () => {
  const first = render(<CommForm mode="create" onDone={() => {}} />);
  const tabs = screen.getAllByRole("tab");
  assert.deepEqual(tabs.map((t) => t.getAttribute("tabindex")), ["0", "-1"]);
  assert.equal(screen.getByRole("tabpanel").getAttribute("aria-labelledby"), tabs[0].id);
  assert.equal(tabs[0].getAttribute("aria-controls"), screen.getByRole("tabpanel").id);
  fireEvent.keyDown(tabs[0], { key: "ArrowRight" });
  assert.equal(screen.getAllByRole("tab")[1].getAttribute("aria-selected"), "true");
  assert.ok(document.activeElement === screen.getAllByRole("tab")[1], "the focus stays on the tab");
  assert.ok(screen.getByRole("form", { name: "添加交际主题" }));
  fireEvent.keyDown(screen.getAllByRole("tab")[1], { key: "ArrowLeft" });
  assert.ok(screen.getByRole("form", { name: "添加常用表达" }));
  first.unmount();

  act(() => store.progress((p) => applyCreateCommTopic(p, { scenarioId: "travail", title: "要删的主题" }, { now: T0, id: "ct-delete001" }).p));
  setConfirmTestHandler(() => true);
  let done: unknown;
  render(<CommForm mode="edit-topic" topicId="ct-delete001" onDone={(d) => (done = d)} />);
  fireEvent.click(screen.getByRole("button", { name: /删除主题/ }));
  await waitFor(() => assert.deepEqual(done, { kind: "deleted-topic", topicId: "ct-delete001", scenarioId: "travail" }));
});

test("PhraseForm: an exact match is flagged from 2 characters, a partial match only from 4", () => {
  render(<CommForm mode="create" topicId="saluer-aborder" onDone={() => {}} />);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Je" } });
  assert.ok(!document.querySelector(".wf-same"));
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Bonjour, Madame." } });
  assert.match(document.querySelector(".wf-same")?.textContent ?? "", /这条/);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Bonjour, Madame. Ça va ?" } });
  assert.match(document.querySelector(".wf-same")?.textContent ?? "", /相近的/);
});

test("我添加的 keeps an own scenario with no topic yet; a topic with tips but no dialogue is full width; lines without a speaker", () => {
  act(() => store.progress((p) => applyCreateCommScenario(p, { label: "运动与健身", fr: "Sport" }, { now: T0, id: "cs-empty0001" }).p));
  const first = render(page({}));
  fireEvent.click(document.querySelector(".comm-mine-chip")!);
  assert.ok(document.querySelector("#comm-group-cs-empty0001"), "the empty own scenario is listed");
  assert.doesNotMatch(document.querySelector(".comm-catalog")?.textContent ?? "", /还没有自己添加的内容/);
  // a search that misses it, or a register filter, leaves it out
  fireEvent.change(screen.getByLabelText("搜索交际内容"), { target: { value: "zzzz" } });
  assert.ok(!document.querySelector("#comm-group-cs-empty0001"));
  first.unmount();

  act(() =>
    store.progress(
      (p) =>
        applyCreateCommTopic(
          p,
          { scenarioId: "travail", title: "只有提示", tips: ["先问清楚时间"], phrases: [{ fr: "C'est à quelle heure ?", zh: "几点？" }, { fr: "C'est où ?", zh: "在哪？" }] },
          { now: T0, id: "ct-tipsonly1" },
        ).p,
    ),
  );
  const second = render(page({ topicId: "ct-tipsonly1" }));
  assert.ok(!document.querySelector(".comm-work"), "no side-by-side workbench without a dialogue");
  assert.ok(document.querySelector(".comm-tips.comm-tips-wide"));
  assert.equal(document.querySelectorAll(".comm-full .comm-phrase-grid .comm-phrase").length, 2);
  assert.ok(!screen.queryByRole("button", { name: /跳到常用表达/ }));
  second.unmount();

  act(() =>
    store.progress(
      (p) =>
        applyCreateCommTopic(
          p,
          { scenarioId: "travail", title: "有对话", dialogue: [{ speaker: "", fr: "Bonjour !", zh: "你好！" }, { speaker: "B", fr: "Salut !", zh: "嗨！" }], phrases: [{ fr: "Salut !", zh: "嗨！" }] },
          { now: T0, id: "ct-dialog001" },
        ).p,
    ),
  );
  render(page({ topicId: "ct-dialog001" }));
  const lines = document.querySelectorAll(".comm-line");
  assert.ok(lines[0].classList.contains("is-nospeaker"));
  assert.ok(!lines[1].classList.contains("is-nospeaker"));
  // 跳到常用表达 is a button (a middle click cannot open the hash route)
  assert.equal(screen.getByRole("button", { name: /跳到常用表达/ }).tagName, "BUTTON");
});


/* ---------- races with other tabs, the search palette, notes, AI work, focus ---------- */

const toastText = () => document.querySelector(".toasts")?.textContent ?? "";
const aiOn = () =>
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, gemini: "test-mock-key" }, text: { provider: "gemini", model: "gemini-2.5-flash" }, vision: { provider: "gemini", model: "gemini-2.5-flash" } });

test("the word form open while another tab changes or deletes the phrase: the card goes into 交际表达, but is not linked", async () => {
  const LONG = "Bonjour, je vous appelle parce que j'ai vu votre annonce et j'aimerais vraiment en savoir plus.";
  for (const change of ["edit", "delete"] as const) {
    resetProgress();
    act(() => store.progress((p) => applyAddCommPhrase(p, "annonce-questions", { fr: LONG, zh: "长句" }, { now: T0, id: "cp-race00001" }).p));
    const view = render(
      <>
        {page({ topicId: "annonce-questions" })}
        <Toasts />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: /^把「Bonjour, je vous appelle/ }));
    await waitFor(() => assert.ok(document.querySelector(".word-form")));
    // meanwhile, in another tab
    act(() =>
      store.progress((p) =>
        change === "edit"
          ? applyUpdateCommPhrase(p, "annonce-questions", "cp-race00001", { fr: "Je vous appelle au sujet de l'annonce.", zh: "关于广告" }).p
          : applyRemoveCommPhrase(p, "annonce-questions", "cp-race00001"),
      ),
    );
    fireEvent.submit(document.querySelector(".word-form")!);
    await waitFor(() => assert.equal(store.get().progress.decks?.find((d) => d.id === COMM_DECK_ID)?.words.length, 1, change));
    const p = store.get().progress;
    const id = p.decks!.find((d) => d.id === COMM_DECK_ID)!.words[0];
    assert.ok(p.custom?.[id], `${change}: the card the learner made is kept`);
    assert.equal(p.commCardLinks?.["cp-race00001"], undefined, `${change}: not linked to the changed phrase`);
    await waitFor(() => assert.match(toastText(), /词卡已加入「交际表达」（原表达已变更，未自动绑定）/));
    view.unmount();
  }
});

test("the word form for an unchanged phrase still links the card (with the phrase's French revision)", async () => {
  const LONG = "Bonjour, je vous appelle parce que j'ai vu votre annonce et j'aimerais vraiment en savoir plus.";
  act(() =>
    store.progress((p) => {
      const q = applyAddCommPhrase(p, "annonce-questions", { fr: "Je vous appelle pour l'annonce.", zh: "长句" }, { now: T0, id: "cp-revlink01" }).p;
      return applyUpdateCommPhrase(q, "annonce-questions", "cp-revlink01", { fr: LONG, zh: "长句" }, T0 + 1).p;
    }),
  );
  const rev = store.get().progress.commOverlays?.["annonce-questions"]?.phrases?.[0].frRev;
  assert.ok(rev);
  render(page({ topicId: "annonce-questions" }));
  fireEvent.click(screen.getByRole("button", { name: /^把「Bonjour, je vous appelle/ }));
  await waitFor(() => assert.ok(document.querySelector(".word-form")));
  // a change that keeps the French (only the meaning) does not stop the link
  act(() => store.progress((p) => applyUpdateCommPhrase(p, "annonce-questions", "cp-revlink01", { fr: LONG, zh: "更准确的中文" }).p));
  fireEvent.submit(document.querySelector(".word-form")!);
  await waitFor(() => assert.ok(store.get().progress.commCardLinks?.["cp-revlink01"]));
  const id = store.get().progress.decks!.find((d) => d.id === COMM_DECK_ID)!.words[0];
  assert.equal(store.get().progress.commCardLinks?.["cp-revlink01"], `${id}@${rev}`);
  await waitFor(() => assert.ok(screen.getByRole("button", { name: /已加入卡组/ })));
});

test("search palette: a 交际 phrase (French without accents) and a topic (Chinese), chosen with ↓ and Enter", async () => {
  for (const query of ["deja quelque chose de prevu", "委婉谢绝"]) {
    let closed = 0;
    const view = render(
      <AtlasContext.Provider value={atlas}>
        <Palette open onClose={() => closed++} />
      </AtlasContext.Provider>,
    );
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: query } });
    const target = await waitFor(() => {
      const el = [...document.querySelectorAll('[role="option"]')].find((o) => o.id.startsWith("pal-c:"));
      assert.ok(el, `a 交际 hit for ${query}`);
      return el as HTMLElement;
    });
    assert.match(target.textContent ?? "", query === "委婉谢绝" ? /委婉谢绝邀约/ : /déjà quelque chose de prévu/);
    const index = [...document.querySelectorAll('[role="option"]')].indexOf(target);
    for (let i = 0; i < index; i++) fireEvent.keyDown(box, { key: "ArrowDown" });
    await waitFor(() => assert.equal(document.getElementById(target.id)?.getAttribute("aria-selected"), "true"));
    assert.equal(box.getAttribute("aria-activedescendant"), target.id);
    fireEvent.keyDown(box, { key: "Enter" });
    assert.ok(closed >= 1, "the palette closes");
    await waitFor(() => assert.match(window.location.hash, /^#\/communication\?s=invitation&t=decliner-negocier$/));
    view.unmount();
  }
});

test("my note: saved and cleared; an outside change never overwrites an unsaved draft; clearing a built-in topic's additions keeps its 8 phrases", async () => {
  render(
    <>
      {page({ topicId: "saluer-aborder" })}
      <Toasts />
    </>,
  );
  const box = () => screen.getByLabelText("学习备注") as HTMLTextAreaElement;
  const note = () => store.get().progress.commOverlays?.["saluer-aborder"]?.note;
  fireEvent.change(box(), { target: { value: "我的备注" } });
  fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
  assert.equal(note(), "我的备注");
  await waitFor(() => assert.match(toastText(), /备注已保存/));
  // an outside change while the draft is not being edited: taken
  act(() => store.progress((p) => applySetCommNote(p, "saluer-aborder", "另一个标签页的备注").p));
  await waitFor(() => assert.equal(box().value, "另一个标签页的备注"));
  // while the learner is typing: the draft stays, and can still be saved
  fireEvent.change(box(), { target: { value: "正在写的草稿" } });
  act(() => store.progress((p) => applySetCommNote(p, "saluer-aborder", "云同步来的备注").p));
  assert.equal(box().value, "正在写的草稿");
  assert.equal((screen.getByRole("button", { name: "保存备注" }) as HTMLButtonElement).disabled, false);
  fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
  assert.equal(note(), "正在写的草稿");
  // runs of spaces and blank lines are folded on save: the draft becomes the saved text and the button is off again
  fireEvent.change(box(), { target: { value: "  多个   空格 \n\n\n\n下一段  " } });
  fireEvent.click(screen.getByRole("button", { name: "保存备注" }));
  assert.equal(note(), "多个 空格\n\n下一段");
  await waitFor(() => assert.equal(box().value, "多个 空格\n\n下一段"));
  assert.equal((screen.getByRole("button", { name: "保存备注" }) as HTMLButtonElement).disabled, true);
  // only spacing differs from the saved note: nothing to save
  fireEvent.change(box(), { target: { value: "多个  空格\n\n\n下一段 " } });
  assert.equal((screen.getByRole("button", { name: "保存备注" }) as HTMLButtonElement).disabled, true);
  // a later note from another tab still replaces the (unedited) saved draft
  fireEvent.change(box(), { target: { value: "多个 空格\n\n下一段" } });
  act(() => store.progress((p) => applySetCommNote(p, "saluer-aborder", "又一个标签页的备注").p));
  await waitFor(() => assert.equal(box().value, "又一个标签页的备注"));
  // cleared
  fireEvent.click(screen.getByRole("button", { name: "清空" }));
  assert.equal(note(), undefined);
  await waitFor(() => assert.equal(box().value, ""));
  await waitFor(() => assert.match(toastText(), /备注已清空/));

  // own phrase + note, then 清空我在这个主题里的补充: both go, the 8 built-in phrases stay
  act(() => store.progress((p) => applyAddCommPhrase(p, "saluer-aborder", { fr: "Salut tout le monde !", zh: "大家好！" }, { now: Date.now() }).p));
  act(() => store.progress((p) => applySetCommNote(p, "saluer-aborder", "补充备注").p));
  await waitFor(() => assert.equal(document.querySelectorAll(".comm-phrase.is-mine").length, 1));
  await waitFor(() => assert.equal(box().value, "补充备注"));
  setConfirmTestHandler(() => true);
  fireEvent.click(screen.getByRole("button", { name: "清空我在这个主题里的补充" }));
  await waitFor(() => assert.equal(store.get().progress.commOverlays?.["saluer-aborder"], undefined));
  await waitFor(() => assert.equal(document.querySelectorAll(".comm-phrase").length, 8));
  assert.equal(document.querySelectorAll(".comm-phrase.is-mine").length, 0);
  await waitFor(() => assert.equal(box().value, ""));
  assert.ok(store.get().progress.tombstones?.["commOverlay:saluer-aborder"]);
});

test("CommForm: AI work still running is cancelled when the form closes; an AI error warns and the form is still saved by hand", async () => {
  aiOn();
  let seen: AbortSignal | undefined;
  const hang = (async (_job: string, req: JsonRequest) => {
    seen = req.signal;
    return new Promise(() => {});
  }) as unknown as typeof aiJson;
  // the phrase form
  const a = render(<CommForm mode="create" topicId="gare-billets" onDone={() => {}} deps={{ request: hang }} />);
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Il reste des places ?" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  await waitFor(() => assert.ok(seen));
  assert.equal(seen!.aborted, false);
  a.unmount();
  assert.equal(seen!.aborted, true, "the phrase form's request is aborted on unmount");
  // the topic form
  seen = undefined;
  const b = render(<CommForm mode="create" tab="topic" onDone={() => {}} deps={{ request: hang }} />);
  fireEvent.change(screen.getByLabelText("主题标题"), { target: { value: "火车改签" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  await waitFor(() => assert.ok(seen));
  assert.equal(seen!.aborted, false);
  b.unmount();
  assert.equal(seen!.aborted, true, "the topic form's request is aborted on unmount");

  // an AI error: a warning, nothing filled, and the learner finishes the phrase by hand
  const failing = (async () => {
    throw new Error("AI 服务暂时不可用");
  }) as unknown as typeof aiJson;
  let done: unknown = "pending";
  render(
    <>
      <CommForm mode="create" topicId="gare-billets" onDone={(d) => (done = d)} deps={{ request: failing }} />
      <Toasts />
    </>,
  );
  fireEvent.change(screen.getByLabelText("法语表达"), { target: { value: "Il reste des places en seconde ?" } });
  fireEvent.click(screen.getByRole("button", { name: /AI 一键补全/ }));
  await waitFor(() => assert.match(toastText(), /AI 服务暂时不可用/));
  assert.ok(document.querySelector(".toast-warn"));
  assert.equal((screen.getByLabelText("中文意思") as HTMLInputElement).value, "");
  await waitFor(() => assert.equal((screen.getByRole("button", { name: /AI 一键补全/ }) as HTMLButtonElement).disabled, false));
  fireEvent.change(screen.getByLabelText("中文意思"), { target: { value: "二等座还有位子吗？" } });
  fireEvent.submit(screen.getByRole("form", { name: "添加常用表达" }));
  const saved = store.get().progress.commOverlays?.["gare-billets"]?.phrases?.[0];
  assert.deepEqual([saved?.fr, saved?.zh], ["Il reste des places en seconde ?", "二等座还有位子吗？"]);
  assert.deepEqual(done, { kind: "phrase", topicId: "gare-billets", phraseId: saved?.id });
});

test("跳到常用表达 moves keyboard focus to the phrases, without animation when reduced motion is asked for", () => {
  const proto = (globalThis.HTMLElement as unknown as { prototype: { scrollIntoView?: unknown } }).prototype;
  const realScroll = proto.scrollIntoView;
  const realMatch = window.matchMedia;
  const calls: unknown[] = [];
  proto.scrollIntoView = function (opts: unknown) {
    calls.push(opts);
  };
  try {
    for (const reduce of [false, true]) {
      (window as unknown as { matchMedia: unknown }).matchMedia = (q: string) => ({ matches: reduce && q.includes("prefers-reduced-motion: reduce"), media: q, addEventListener() {}, removeEventListener() {} });
      calls.length = 0;
      const view = render(page({ topicId: "commander-repas" }));
      const target = document.getElementById("comm-phrases")!;
      assert.equal(target.getAttribute("tabindex"), "-1");
      assert.notEqual(document.activeElement, target);
      fireEvent.click(screen.getByRole("button", { name: /跳到常用表达/ }));
      assert.equal(document.activeElement, target, "focus is on the phrases");
      assert.deepEqual(calls, [{ behavior: reduce ? "auto" : "smooth", block: "start" }]);
      view.unmount();
    }
  } finally {
    proto.scrollIntoView = realScroll;
    (window as unknown as { matchMedia: unknown }).matchMedia = realMatch;
  }
});
