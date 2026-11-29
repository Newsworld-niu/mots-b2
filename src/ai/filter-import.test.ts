import assert from "node:assert/strict";
import { test } from "node:test";
import { filterImport } from "./filter-import";
import type { aiJson } from "./clients";
import type { Candidate } from "../lib/extract";

const candidates: Candidate[] = [
  { key: "chat", word: "chat", kind: "atlas", id: "chat", zh: "猫", count: 1, forms: ["chats"], sentence: "Les chats dorment." },
  { key: "dormir", word: "dormir", kind: "dict", zh: "睡觉", count: 1, forms: ["dorment"], sentence: "Les chats dorment." },
];

test("empty requirements skip AI; filtering preserves existing metadata and order", async () => {
  const request = (async (service, req) => {
    assert.equal(service, "text");
    const input = JSON.parse(req.text);
    assert.equal(input.requirements, "只要动词");
    assert.equal(input.source, "Les chats dorment.");
    assert.deepEqual(input.candidates[1].forms, ["dorment"]);
    return { keys: ["dormir", "dormir"] };
  }) as typeof aiJson;
  assert.equal(await filterImport(candidates, " ", "", [], undefined, request), candidates);
  const out = await filterImport(candidates, "只要动词", "Les chats dorment.", [], undefined, request);
  assert.deepEqual(out, [candidates[1]]);
  assert.equal(out[0], candidates[1]);
});

test("photo filtering passes original images and cancellation to vision", async () => {
  const attachments = [{ mime: "image/png", data: "test" }];
  const signal = new AbortController().signal;
  const request = (async (service, req) => {
    assert.equal(service, "vision");
    assert.equal(req.attachments, attachments);
    assert.equal(req.signal, signal);
    return { keys: [] };
  }) as typeof aiJson;
  assert.deepEqual(await filterImport(candidates, "只要右侧词表", "", attachments, signal, request), []);
});

test("malformed or invented selections fail instead of silently importing everything", async () => {
  for (const result of [{}, { keys: "chat" }, { keys: [12] }, { keys: ["invented"] }]) {
    const request = (async () => result) as typeof aiJson;
    await assert.rejects(filterImport(candidates, "只要名词", "", [], undefined, request), /AI 筛选/);
  }
});

test("more than 2 photos are filtered 2 images per vision call; selections are unioned in candidate order and page-scoped when scopes exist", async () => {
  const attachments = [1, 2, 3, 4, 5].map((n) => ({ mime: "image/jpeg", data: `p${n}` }));
  const seen: string[][] = [];
  const request = (async (service, req) => {
    assert.equal(service, "vision");
    seen.push((req.attachments ?? []).map((a) => a.data));
    assert.equal(req.thinking, "low");
    assert.equal(req.maxTokens, undefined);
    // the first batch picks dormir, the last one chat
    return { keys: seen.length === 1 ? ["dormir"] : seen.length === 3 ? ["chat", "dormir"] : [] };
  }) as typeof aiJson;
  const out = await filterImport(candidates, "只要高亮的词", "", attachments, undefined, request);
  assert.deepEqual(seen, [["p1", "p2"], ["p3", "p4"], ["p5"]]);
  assert.deepEqual(out, candidates);

  // Page-scoped filtering prevents batch 1 (pages 1-2) from seeing page 3's excluded exercise word
  const scopedPayloads: Array<{ candidates: Array<{ key: string }>; source: string }> = [];
  const scopedReq = (async (_s, req) => {
    const parsed = JSON.parse(req.text) as { candidates: Array<{ key: string }>; source: string };
    scopedPayloads.push(parsed);
    // Batch 1 keeps everything it sees; Batch 2 (page 3) excludes dormir because page 3 shows it in an exercise
    return { keys: scopedPayloads.length === 1 ? parsed.candidates.map((c) => c.key) : [] };
  }) as typeof aiJson;
  const pages = [
    { attachment: attachments[0], source: "Page 1.", keys: new Set(["chat"]) },
    { attachment: attachments[1], source: "Page 2.", keys: new Set<string>() },
    { attachment: attachments[2], source: "Exercice: dormir.", keys: new Set(["dormir"]) },
  ];
  const scopedOut = await filterImport(candidates, "忽略练习题里的词", "Page 1.\n\nPage 2.\n\nExercice: dormir.", attachments.slice(0, 3), undefined, scopedReq, pages);
  assert.deepEqual(scopedPayloads[0].candidates.map((c) => c.key), ["chat"]);
  assert.deepEqual(scopedPayloads[1].candidates.map((c) => c.key), ["dormir"]);
  assert.deepEqual(scopedOut, [candidates[0]]);

  // an invented key in any batch fails the whole filter
  let n = 0;
  const bad = (async () => (n++ === 1 ? { keys: ["invented"] } : { keys: [] })) as typeof aiJson;
  await assert.rejects(filterImport(candidates, "只要名词", "", attachments, undefined, bad), /AI 筛选/);
});
