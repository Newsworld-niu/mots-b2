import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { defaultAiConfig, setAiConfig } from "../ai/config";
import type { aiJson, JsonRequest } from "../ai/clients";
import type { ListRow } from "../ai/tasks";
import { AtlasContext } from "../atlas/context";
import type { Atlas } from "../atlas/types";
import { ExtractWords } from "./ExtractWords";

afterEach(() => {
  cleanup();
  setAiConfig(defaultAiConfig());
  resetTestDom();
});

const atlas = {
  id: "test",
  name: "test",
  kind: "open",
  count: 0,
  examples: 0,
  illustrated: 0,
  topics: [],
  cefr: [],
  words: [],
  custom: [],
  byId: new Map(),
  entry: async () => {
    throw new Error("no entries");
  },
  peek: () => undefined,
  img: () => null,
  audio: () => null,
} as unknown as Atlas;

const row = (word: string, translation: string): ListRow => ({
  word,
  article: "",
  gender: "",
  pos: "n.m.",
  translation,
  translationLang: "zh",
  note: "",
  example: "",
  exampleTranslation: "",
  unsure: false,
});

const WORDS: Record<string, ListRow[]> = {
  photo1: [row("maison", "房子"), row("jardin", "花园")],
  photo2: [row("cuisine", "厨房")],
  photo3: [row("fenêtre", "窗户")],
};

test("3 photos: one fails (truncated) → partial words + 继续识别 banner; continuing asks for that photo only and merges in order", async () => {
  // a fake (non-secret) key so the vision service counts as configured; the request itself is mocked
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, gemini: "test-placeholder" }, vision: { provider: "gemini", model: "gemini-2.5-flash" } });
  const asked: string[] = [];
  let failPhoto2 = true;
  const request = (async (service: string, req: JsonRequest) => {
    assert.equal(service, "vision");
    assert.equal(req.attachments?.length, 1);
    const data = req.attachments![0].data;
    asked.push(data);
    req.onDelta?.('{"kind":"list"');
    if (data === "photo2" && failPhoto2) throw new Error("Google Gemini 的输出太长被截断了，试试少放一些内容");
    return { kind: "list", text: "", rows: WORDS[data], unsureWords: [] };
  }) as unknown as typeof aiJson;
  const readPhoto = async (f: File) => ({ mime: "image/jpeg", data: f.name.replace(/\.jpg$/, ""), name: f.name });

  const { container } = render(
    <AtlasContext.Provider value={atlas}>
      <ExtractWords deckId="d1" deckName="Maison" onDone={() => undefined} deps={{ readPhoto, request, lookup: async (w) => [{ w, p: "n.m.", zh: [] }] }} />
    </AtlasContext.Provider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: /拍照识别/ }));
  const input = container.querySelector('input[type="file"][multiple]') as HTMLInputElement;
  const files = ["photo1.jpg", "photo2.jpg", "photo3.jpg"].map((n) => new File(["x"], n, { type: "image/jpeg" }));
  fireEvent.change(input, { target: { files } });
  await waitFor(() => assert.equal(container.querySelectorAll(".extract-photos figure").length, 3));

  fireEvent.click(screen.getByRole("button", { name: /找出生词/ }));
  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /已识别 2 \/ 3 项/);
  assert.match(alert.textContent ?? "", /photo2\.jpg/);
  assert.match(alert.textContent ?? "", /截断/);
  assert.deepEqual([...asked].sort(), ["photo1", "photo2", "photo3"]);
  const shown = () => [...container.querySelectorAll(".extract-item .extract-head b[lang='fr']")].map((b) => b.textContent);
  assert.deepEqual(shown(), ["maison", "jardin", "fenêtre"]);

  // Learner edits before continuing: untick jardin and customize maison's Chinese meaning
  fireEvent.click(screen.getByRole("button", { name: "不加 jardin" }));
  const zhInputs = container.querySelectorAll(".extract-zh-input") as NodeListOf<HTMLInputElement>;
  fireEvent.change(zhInputs[0], { target: { value: "老宅" } });

  asked.length = 0;
  failPhoto2 = false;
  fireEvent.click(screen.getByRole("button", { name: "继续识别（剩余 1 项）" }));
  await waitFor(() => assert.deepEqual(shown(), ["maison", "jardin", "cuisine", "fenêtre"]));
  assert.deepEqual(asked, ["photo2"]);
  assert.equal(screen.queryByRole("alert"), null);
  // Existing deselection (jardin) and custom meaning (老宅) survive, while newly discovered cuisine is ticked
  assert.equal(screen.getByRole("button", { name: "加入 jardin" }).getAttribute("aria-pressed"), "false");
  assert.equal(screen.getByRole("button", { name: "不加 cuisine" }).getAttribute("aria-pressed"), "true");
  assert.equal((container.querySelectorAll(".extract-zh-input")[0] as HTMLInputElement).value, "老宅");
});

test("a single photo that fails completely keeps the input view with a 重试识别 banner, and switching tabs clears stale recovery", async () => {
  setAiConfig({ ...defaultAiConfig(), keys: { ...defaultAiConfig().keys, gemini: "test-placeholder" }, vision: { provider: "gemini", model: "gemini-2.5-flash" } });
  let fail = true;
  const asked: string[] = [];
  const request = (async (_s: string, req: JsonRequest) => {
    asked.push(req.attachments![0].data);
    if (fail) throw new Error("Google Gemini 返回 503");
    return { kind: "list", text: "", rows: WORDS.photo1, unsureWords: [] };
  }) as unknown as typeof aiJson;
  const { container } = render(
    <AtlasContext.Provider value={atlas}>
      <ExtractWords deckId="d1" deckName="Maison" onDone={() => undefined} deps={{ readPhoto: async (f) => ({ mime: "image/jpeg", data: f.name }), request, lookup: async () => [] }} />
    </AtlasContext.Provider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: /拍照识别/ }));
  fireEvent.change(container.querySelector('input[type="file"][multiple]') as HTMLInputElement, { target: { files: [new File(["x"], "p1", { type: "image/jpeg" })] } });
  await waitFor(() => assert.equal(container.querySelectorAll(".extract-photos figure").length, 1));
  fireEvent.click(screen.getByRole("button", { name: /找出生词/ }));
  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /识别没有成功：Google Gemini 返回 503/);
  assert.ok(container.querySelector(".extract-photos"), "stays on the input view");
  fail = false;
  fireEvent.click(screen.getByRole("button", { name: /重试识别/ }));
  await waitFor(() => assert.ok(container.querySelector(".extract-item")));
  assert.deepEqual(asked, ["p1", "p1", "p1"], "initial 503 + 1 auto-retry, then 1 manual 重试识别");

  // Return to input, trigger failure again, then switch tab -> stale recovery disappears
  fireEvent.click(screen.getByRole("button", { name: /返回修改/ }));
  fail = true;
  fireEvent.change(container.querySelector('input[type="file"][multiple]') as HTMLInputElement, { target: { files: [new File(["x"], "p2", { type: "image/jpeg" })] } });
  await waitFor(() => assert.equal(container.querySelectorAll(".extract-photos figure").length, 2));
  fireEvent.click(screen.getByRole("button", { name: /找出生词/ }));
  await screen.findByRole("alert");
  fireEvent.click(screen.getByRole("button", { name: /返回修改/ }));
  fireEvent.click(screen.getByRole("tab", { name: /粘贴文字/ }));
  assert.equal(screen.queryByRole("alert"), null);
});

test("整套生成 with omitted fill key surfaces 继续生成 banner and retries only the missing word without re-sending filled ones", async () => {
  setAiConfig({
    ...defaultAiConfig(),
    keys: { ...defaultAiConfig().keys, gemini: "test-placeholder" },
    vision: { provider: "gemini", model: "gemini-2.5-flash" },
    text: { provider: "gemini", model: "gemini-2.5-flash" },
  });
  const fillCalls: string[][] = [];
  let omitSecond = true;
  const request = (async (service: string, req: JsonRequest) => {
    if (service === "vision") {
      return {
        kind: "list",
        text: "",
        rows: [
          { word: "maison", article: "", gender: "", pos: "", translation: "", translationLang: "", note: "", example: "", exampleTranslation: "", unsure: false },
          { word: "jardin", article: "", gender: "", pos: "", translation: "", translationLang: "", note: "", example: "", exampleTranslation: "", unsure: false },
        ],
        unsureWords: [],
      };
    }
    const items = JSON.parse(req.text) as Array<{ key: string; word: string }>;
    fillCalls.push(items.map((i) => i.word));
    const answered = omitSecond ? items.filter((i) => i.word !== "jardin") : items;
    return {
      words: answered.map((i) => ({
        key: i.key,
        valid: true,
        fix: "",
        lemma: i.word,
        pos: "n.m.",
        zh: i.word === "maison" ? "房子" : "花园",
        ipa: "mɛzɔ̃",
        example: `Voici ${i.word}.`,
        exampleZh: "例句",
        fam: [],
      })),
    };
  }) as unknown as typeof aiJson;
  const { container } = render(
    <AtlasContext.Provider value={atlas}>
      <ExtractWords deckId="d1" deckName="Maison" onDone={() => undefined} deps={{ readPhoto: async (f) => ({ mime: "image/jpeg", data: f.name }), request, lookup: async () => [] }} />
    </AtlasContext.Provider>,
  );
  fireEvent.click(screen.getByRole("tab", { name: /拍照识别/ }));
  fireEvent.change(container.querySelector('input[type="file"][multiple]') as HTMLInputElement, { target: { files: [new File(["x"], "p1", { type: "image/jpeg" })] } });
  await waitFor(() => assert.equal(container.querySelectorAll(".extract-photos figure").length, 1));
  fireEvent.click(screen.getByRole("button", { name: /整套生成/ }));
  const alert = await screen.findByRole("alert");
  assert.match(alert.textContent ?? "", /还有 1 个词未返回释义/);
  assert.deepEqual(fillCalls, [["maison", "jardin"]]);

  omitSecond = false;
  fireEvent.click(screen.getByRole("button", { name: /继续生成/ }));
  await waitFor(() => assert.equal(screen.queryByRole("alert"), null));
  // Only the missing word (jardin) was requested on continuation; maison was served from cache
  assert.deepEqual(fillCalls, [["maison", "jardin"], ["jardin"]]);
});
