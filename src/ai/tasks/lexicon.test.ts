import assert from "node:assert/strict";
import { test } from "node:test";
import type { aiJson, JsonRequest } from "../clients";
import { fillWords, mergeRecognized, recognize, recognizeItems, type Filled, type ListRow, type Recognized } from "./lexicon";

const row = (word: string): ListRow => ({ word, article: "", gender: "", pos: "", translation: "", translationLang: "", note: "", example: "", exampleTranslation: "", unsure: false });
const photo = (n: number) => ({ mime: "image/jpeg", data: `photo${n}` });
const deferred = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
};
const tick = () => new Promise((r) => setTimeout(r, 0));

test("mergeRecognized joins texts and rows in order, dedupes unsure words, derives kind", () => {
  const out = mergeRecognized([
    { kind: "text", text: "  Bonjour.  ", rows: [], unsureWords: ["fôret", " "] },
    { kind: "none", text: "", rows: [], unsureWords: [] },
    { kind: "list", text: "", rows: [row("chat"), row("chien")], unsureWords: ["fôret", "chein"] },
  ]);
  assert.deepEqual(out, { kind: "mixed", text: "Bonjour.", rows: [row("chat"), row("chien")], unsureWords: ["fôret", "chein"] });
  assert.equal(mergeRecognized([]).kind, "none");
  assert.equal(mergeRecognized([{ kind: "list", text: "", rows: [row("a")], unsureWords: [] }]).kind, "list");
  assert.equal(mergeRecognized([{ kind: "text", text: "x", rows: [], unsureWords: [] }]).kind, "text");
});

test("recognize: 3+ photos go one per request, at most 2 in flight, merged in input order even when page 2 finishes first", async () => {
  const pending = new Map<string, ReturnType<typeof deferred<Recognized>>>();
  const seen: JsonRequest[] = [];
  let inFlight = 0;
  let peak = 0;
  const request = (async (service: string, req: JsonRequest) => {
    assert.equal(service, "vision");
    seen.push(req);
    inFlight++;
    peak = Math.max(peak, inFlight);
    const d = deferred<Recognized>();
    pending.set(req.attachments![0].data, d);
    try {
      return await d.promise;
    } finally {
      inFlight--;
    }
  }) as unknown as typeof aiJson;
  const order: number[] = [];
  const run = recognize([photo(1), photo(2), photo(3), photo(4)], undefined, { request, onPageDone: (i) => order.push(i.index) });
  await tick();
  assert.deepEqual([...pending.keys()], ["photo1", "photo2"]);
  pending.get("photo2")!.resolve({ kind: "list", text: "", rows: [row("deux")], unsureWords: ["dex"] });
  await tick();
  assert.deepEqual([...pending.keys()], ["photo1", "photo2", "photo3"]);
  pending.get("photo3")!.resolve({ kind: "text", text: "Trois.", rows: [], unsureWords: ["dex"] });
  await tick();
  pending.get("photo1")!.resolve({ kind: "list", text: "", rows: [row("un")], unsureWords: [] });
  await tick();
  pending.get("photo4")!.resolve({ kind: "list", text: "", rows: [row("quatre")], unsureWords: ["katre"] });
  const out = await run;
  assert.equal(peak, 2);
  assert.equal(seen.length, 4);
  for (const r of seen) {
    assert.equal(r.attachments!.length, 1);
    assert.equal(r.text, "Read this page.");
    assert.equal(r.maxTokens, 8192);
    assert.equal(r.thinking, "off");
    assert.equal(r.schemaName, "page");
  }
  assert.deepEqual(order, [1, 2, 0, 3]);
  assert.deepEqual(
    out.rows.map((r) => r.word),
    ["un", "deux", "quatre"],
  );
  assert.equal(out.text, "Trois.");
  assert.equal(out.kind, "mixed");
  assert.deepEqual(out.unsureWords, ["dex", "katre"]);
  assert.deepEqual(await recognize([], undefined, { request }), { kind: "none", text: "", rows: [], unsureWords: [] });
});

test("recognize: a single photo is one request with the page result normalised", async () => {
  let calls = 0;
  const request = (async () => (calls++, { kind: "weird", text: 3, rows: [row("chat"), { word: " " }], unsureWords: ["x", 4] })) as unknown as typeof aiJson;
  const out = await recognize([photo(1)], undefined, { request });
  assert.equal(calls, 1);
  assert.deepEqual(out, { kind: "none", text: "", rows: [row("chat")], unsureWords: ["x"] });
});

test("recognizeItems keeps successes when a photo fails; a second pass with the cache only asks for the failed one", async () => {
  const items = [1, 2, 3].map((n) => ({ id: `p${n}`, name: `photo${n}.jpg`, attachment: photo(n) }));
  const asked: string[] = [];
  let failSecond = true;
  const request = (async (_s: string, req: JsonRequest) => {
    const data = req.attachments![0].data;
    asked.push(data);
    req.onDelta?.("{}");
    if (data === "photo2" && failSecond) throw new Error("Google Gemini 的输出太长被截断了，试试少放一些内容");
    return { kind: "list", text: "", rows: [row(`w-${data}`)], unsureWords: [] };
  }) as unknown as typeof aiJson;
  const cache = new Map<string, Recognized>();
  const progress: number[] = [];
  const first = await recognizeItems(items, { request, onItemDone: (id, r) => cache.set(id, r), onProgress: (p) => progress.push(p.done) });
  assert.deepEqual(asked.sort(), ["photo1", "photo2", "photo3"]);
  assert.deepEqual([...first.results.keys()].sort(), ["p1", "p3"]);
  assert.equal(first.failures.length, 1);
  assert.deepEqual({ id: first.failures[0].id, index: first.failures[0].index, name: first.failures[0].name }, { id: "p2", index: 1, name: "photo2.jpg" });
  assert.match(first.failures[0].error.message, /截断/);
  assert.equal(Math.max(...progress), 2);
  assert.deepEqual([...cache.keys()].sort(), ["p1", "p3"]);

  asked.length = 0;
  failSecond = false;
  const second = await recognizeItems(items, { request, cached: cache });
  assert.deepEqual(asked, ["photo2"]);
  assert.equal(second.failures.length, 0);
  const merged = mergeRecognized(items.map((it) => second.results.get(it.id)!));
  assert.deepEqual(
    merged.rows.map((r) => r.word),
    ["w-photo1", "w-photo2", "w-photo3"],
  );
});

test("recognizeItems stops launching new items after a 429 and reports them for a retry; an abort rejects", async () => {
  const items = [1, 2, 3, 4, 5].map((n) => ({ id: `p${n}`, attachment: photo(n) }));
  const asked: string[] = [];
  const request = (async (_s: string, req: JsonRequest) => {
    const data = req.attachments![0].data;
    asked.push(data);
    if (data === "photo1") throw new Error("Google Gemini 返回 429（请求太频繁或免费/付费额度用完，请稍后再试）");
    await tick();
    return { kind: "text", text: data, rows: [], unsureWords: [] };
  }) as unknown as typeof aiJson;
  const out = await recognizeItems(items, { request });
  assert.deepEqual(asked, ["photo1", "photo2"]);
  assert.deepEqual([...out.results.keys()], ["p2"]);
  assert.deepEqual(
    out.failures.map((f) => f.id),
    ["p1", "p3", "p4", "p5"],
  );

  const ctrl = new AbortController();
  const aborting = (async (_s: string, req: JsonRequest) => {
    ctrl.abort();
    throw Object.assign(new Error("aborted"), { name: "AbortError", req });
  }) as unknown as typeof aiJson;
  await assert.rejects(recognizeItems(items, { request: aborting, signal: ctrl.signal }), (e: unknown) => (e as Error).name === "AbortError");
});

test("fillWords checkpoints each batch through onBatch, dedupes repeated keys, keeps the old signature", async () => {
  const words = Array.from({ length: 35 }, (_, i) => ({ key: `k${i}`, word: `mot${i}` }));
  const reqs: JsonRequest[] = [];
  const entry = (key: string): Filled => ({ key, valid: true, fix: "", lemma: key, pos: "n.m.", zh: "词", ipa: "", example: "", exampleZh: "", fam: [] });
  const request = (async (service: string, req: JsonRequest) => {
    assert.equal(service, "text");
    reqs.push(req);
    const keys = (JSON.parse(req.text) as Array<{ key: string }>).map((l) => l.key);
    if (reqs.length === 2) throw new Error("boom");
    return { words: [...keys.map(entry), entry(keys[0]), entry("intrus")] };
  }) as unknown as typeof aiJson;
  const batches: Array<[number, number]> = [];
  await assert.rejects(fillWords(words, undefined, undefined, false, { request, onBatch: (b, done) => batches.push([b.length, done]) }), /boom/);
  assert.deepEqual(batches, [[30, 30]]);
  assert.equal(reqs[0].maxTokens, undefined);

  reqs.length = 0;
  // when the model omits a requested key, progress reflects actual filled entries rather than pretending the full batch returned
  const partialOk = (async (_s: string, req: JsonRequest) => ({
    words: (JSON.parse(req.text) as Array<{ key: string }>)
      .slice(0, -1)
      .flatMap((l) => [entry(l.key), entry(l.key)]),
  })) as unknown as typeof aiJson;
  const progress: number[] = [];
  const all = await fillWords(words.slice(0, 20), (d) => progress.push(d), undefined, true, { request: partialOk });
  assert.equal(all.length, 18);
  assert.deepEqual(progress, [14, 18]);
});

test("recognizeItems (ExtractWords path) splits timed-out photos into halves, deduplicates seam rows/lines, and preserves item ID", async () => {
  const seen: string[] = [];
  const req = (async (_job: string, r: JsonRequest) => {
    const att = r.attachments![0];
    seen.push(att.data);
    if (att.data === "vocab-photo") {
      throw new Error("Google Gemini 请求超时（超过 75 秒未完成），请检查网络或切换接口");
    }
    if (att.data === "vocab-top") {
      return {
        kind: "mixed",
        text: "Chapitre 4\nIl pleut à verse.",
        rows: [
          { word: "averse", article: "une", gender: "f", pos: "n.f.", translation: "阵雨", translationLang: "zh", note: "", example: "", exampleTranslation: "", unsure: false },
          { word: "éclaircie", article: "une", gender: "f", pos: "n.f.", translation: "放晴", translationLang: "zh", note: "", example: "", exampleTranslation: "", unsure: false },
        ],
        unsureWords: ["averse"],
      };
    }
    return {
      kind: "mixed",
      text: "Il pleut à verse.\nLe ciel se dégage.",
      rows: [
        { word: "éclaircie", article: "une", gender: "f", pos: "n.f.", translation: "放晴", translationLang: "zh", note: "", example: "", exampleTranslation: "", unsure: false },
        { word: "brouillard", article: "le", gender: "m", pos: "n.m.", translation: "雾", translationLang: "zh", note: "", example: "", exampleTranslation: "", unsure: false },
      ],
      unsureWords: ["brouillard"],
    };
  }) as unknown as typeof aiJson;

  const { results, failures } = await recognizeItems(
    [{ id: "x1", name: "IMG_20261130_140851.jpg", attachment: { mime: "image/jpeg", data: "vocab-photo", width: 1200, height: 1600 } }],
    {
      request: req,
      splitImage: async () => [
        { mime: "image/jpeg", data: "vocab-top", name: "top" },
        { mime: "image/jpeg", data: "vocab-bottom", name: "bottom" },
      ],
    },
  );
  assert.equal(failures.length, 0);
  assert.deepEqual(seen, ["vocab-photo", "vocab-top", "vocab-bottom"]);
  const merged = results.get("x1")!;
  assert.equal(merged.text, "Chapitre 4\nIl pleut à verse.\nLe ciel se dégage.");
  assert.deepEqual(
    merged.rows.map((r) => r.word),
    ["averse", "éclaircie", "brouillard"],
  );
});
