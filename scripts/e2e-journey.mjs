import assert from "node:assert/strict";

const key = "word-atlas:v2:francais-b2-lexicon";
const get = page => page.evaluate(k => JSON.parse(localStorage.getItem(k)), key);
const click = (page, name) => page.getByRole("button", { name, exact: true }).click();
const mastered = page => page.locator(".intro-verdict-row button").last();
const adjust = async (page, total) => {
  await click(page, "调整今日计划");
  await page.getByLabel("新词今日总量").fill(String(total));
};
const apply = async page => {
  await click(page, "仅应用到今天");
  await page.locator(".plan-editor").waitFor({ state: "detached" });
};
const waitTotal = (page, total) => page.waitForFunction(([k, n]) => JSON.parse(localStorage.getItem(k))?.today?.dailyNew === n, [key, total]);
const projection = p => [p.journey, p.today, p.session, p.cards, p.days, p.vocab, p.mistakes];

// A window storage event may invoke listeners in registration order even for
// capture. Install the barrier before the app, then enable it at the exact action.
function installBarrier() {
  window.heldKeys = [];
  const block = event => {
    if (!window.holdIncoming) return;
    if (event.type === "storage") window.heldKeys.push(event.key);
    event.stopImmediatePropagation();
  };
  for (const event of ["storage", "focus", "visibilitychange", "pageshow"]) window.addEventListener(event, block, true);
}

// Hold at the boundary just BEFORE requesting the real Web Lock. The app cannot
// assume a storage event arrived between rendering a question and clicking it.
async function hold(page) {
  await page.evaluate(() => {
    const request = navigator.locks.request.bind(navigator.locks);
    window.holdIncoming = true;
    window.pauseWrites = [];
    navigator.locks.request = (name, ...rest) => name !== "word-atlas:journeys" ? request(name, ...rest) :
      new Promise(resolve => window.pauseWrites.push(() => {
        const commit = request(name, ...rest);
        resolve(commit);
        return commit;
      }));
    window.releaseWrite = () => {
      navigator.locks.request = request;
      window.holdIncoming = false;
      return Promise.all(window.pauseWrites.map(release => release()));
    };
  });
}
const held = page => page.waitForFunction(() => window.pauseWrites.length === 1);
const release = page => page.evaluate(() => window.releaseWrite());
const conflict = page => page.getByText(/日期、计划或当前步骤已变化/).first().waitFor();

export async function journeyChecks(browser, base, check) {
  const ctx = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block" });
  try {
    await ctx.addInitScript(installBarrier);
    await ctx.addInitScript(() => {
      if (!localStorage.getItem("word-atlas:settings")) localStorage.setItem("word-atlas:settings", JSON.stringify({
        onboarded: true, dailyNew: 100, dailyReviewCap: 0, splash: false, theme: "dark", autoplay: false, sfx: false,
      }));
    });
    const a = await ctx.newPage();
    const b = await ctx.newPage();
    const errors = [];
    for (const page of [a, b]) page.on("pageerror", error => errors.push(error.message));
    await a.goto(base + "#/");
    await click(a, "开始今天的旅程");
    await mastered(a).waitFor();
    await b.goto(base + "#/learn");
    await mastered(b).waitFor();
    await hold(a);
    await mastered(a).evaluate(el => el.click());
    await held(a);
    await adjust(b, 20);
    await apply(b);
    await waitTotal(b, 20);
    const changed = await get(b);
    assert.equal(changed.session.newIds.length, 20);
    assert.deepEqual(await release(a), ["conflict"]);
    await conflict(a);
    assert.deepEqual(projection(await get(a)), projection(changed));
    check("daily plan: a late intro cannot grade the replacement at the same word/index", true);

    // The reverse order is legal. Rebase the open editor on the score.
    await adjust(b, 3);
    await mastered(a).click();
    await b.getByText(/已做/).filter({ has: b.locator("b", { hasText: /^1$/ }) }).first().waitFor();
    await apply(b);
    const rebased = await get(b);
    assert.equal(rebased.session.newIds.length, 3);
    assert.equal(Object.keys(rebased.cards).length, 1);
    assert.equal(rebased.days[rebased.today.day].n, 1);
    assert.equal(rebased.session.steps.slice(rebased.session.index).filter(st => st.kind === "intro").length, 2);
    check("daily plan: a legal earlier score counts toward the edited total", true);

    // Both requests captured exactly the same generation and step.
    await Promise.all([hold(a), hold(b)]);
    await Promise.all([a, b].map(p => mastered(p).evaluate(el => el.click())));
    await Promise.all([held(a), held(b)]);
    const outcomes = await Promise.all([release(a), release(b)]);
    assert.deepEqual(outcomes.flat().sort(), ["conflict", "ok"]);
    await conflict(outcomes[0][0] === "conflict" ? a : b);
    await a.waitForFunction(k => Object.keys(JSON.parse(localStorage.getItem(k)).cards).length === 2, key);
    const simultaneous = await get(b);
    assert.equal(simultaneous.days[simultaneous.today.day].n, 2);
    assert.equal(simultaneous.journey.revision, rebased.journey.revision + 1);
    check("daily plan: concurrent mastery commits exactly once", true);

    // Hold the real deck confirmation in a third tab while the other tab stops.
    const deck = await ctx.newPage();
    await deck.goto(base + "#/decks?d=core");
    await deck.getByRole("button", { name: /现在学完未学/ }).click();
    await deck.getByText("开始卡组整组学习？").waitFor();
    await adjust(b, 3);
    await click(b, "今天到此为止");
    await b.getByLabel(/同时保存为每日设置/).check();
    await click(b, "应用并保存每日");
    await b.locator(".plan-editor").waitFor({ state: "detached" });
    const stopped = await get(b);
    assert.equal(stopped.today.mode, "stop");
    await click(deck, "继续");
    await click(deck, "开始");
    await conflict(deck);
    assert.match(deck.url(), /#\/decks/);
    assert.deepEqual(projection(await get(deck)), projection(stopped));
    check("daily plan: stale whole-deck confirmation cannot reopen a stopped task", true);
    await deck.close();

    await a.goto(base + "#/");
    await a.getByRole("button", { name: "调整今日计划" }).waitFor();
    await a.clock.install();
    await a.clock.pauseAt(new Date(await a.evaluate(() => Date.now() + 60000)));
    await a.evaluate(() => {
      window.holdIncoming = true;
      document.querySelector('[aria-label="切换到浅色"]').click();
    });
    await adjust(b, 4);
    await click(b, "两项都学");
    await b.getByLabel(/同时保存为每日设置/).check();
    await click(b, "应用并保存每日");
    await waitTotal(b, 4);
    await a.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
    const settings = await a.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:settings")));
    assert.equal(settings.dailyNew, 4);
    assert.equal(settings.theme, "light");
    await Promise.all([a.close(), b.close()]);
    const reload = await ctx.newPage();
    await reload.goto(base + "#/");
    await reload.getByRole("button", { name: "继续旅程", exact: true }).waitFor();
    const stored = await get(reload);
    assert.equal(stored.today.dailyNew, 4);
    assert.equal(stored.session.newIds.length, 4);
    assert.equal(Object.keys(stored.cards).length, 2);
    assert.equal(stored.days[stored.today.day].n, 2);
    assert.deepEqual(errors, []);
    check("daily plan: delayed theme flush and closing both tabs preserve the latest goals and scores", true);
  } finally {
    await ctx.close();
  }
  await feedbackRace(browser, base, check);
  await lifecycle(browser, base, check);
  await familyLoading(browser, base, check);
  await unsupportedLock(browser, base, check);
  await mirrorFailure(browser, base, check);
  await largeJourney(browser, base, check);
  await replacementRace(browser, base, check);
  await editDuringSpelling(browser, base, check);
  await delayedProgress(browser, base, check);
  await delayedRange(browser, base, check);
  await delayedVault(browser, base, check);
  await quotaChanges(browser, base, check);
}

async function openContext(browser, settings) {
  const context = await browser.newContext({ reducedMotion: "reduce", serviceWorkers: "block", timezoneId: "Asia/Tokyo" });
  await context.addInitScript(installBarrier);
  await context.addInitScript(settings => {
    if (!localStorage.getItem("word-atlas:settings")) localStorage.setItem("word-atlas:settings", JSON.stringify({
      onboarded: true, dailyNew: 1, dailyReviewCap: 0, splash: false, theme: "light", autoplay: false, sfx: false, ...settings,
    }));
  }, settings);
  return context;
}

async function feedbackRace(browser, base, check) {
  const ctx = await openContext(browser);
  try {
    const a = await ctx.newPage(), b = await ctx.newPage();
    await a.goto(base + "#/learn");
    await a.locator(".intro-verdict-row .btn-primary").click();
    const question = (await get(a)).session;
    const id = question.steps[question.index].id;
    await a.locator(`[data-option="${id}"]`).click();
    await a.locator(".feedback.is-right").waitFor();
    await b.goto(base + "#/learn");
    await b.locator(".feedback.is-right").waitFor();
    await hold(b);
    await b.locator(".feedback .btn-xl").click();
    await held(b);
    await a.locator(".feedback-regrade button").first().click();
    await a.locator(".feedback.is-wrong").waitFor();
    const regraded = await get(a);
    assert.equal(regraded.session.pending.grade, 1);
    assert.deepEqual(await release(b), ["conflict"]);
    assert.deepEqual(projection(await get(b)), projection(regraded));
    await b.locator(".feedback.is-wrong").waitFor();
    check("daily plan: same word and index with different pending grade rejects a late continue", true);

    await hold(a);
    await a.locator(".feedback-undo").click();
    await held(a);
    await adjust(b, 1);
    await apply(b);
    // An unchanged, exactly filled goal keeps the regraded miss in practice.
    // Finish that retry while the original tab's undo is still held.
    const kept = await get(b);
    assert.deepEqual(kept.session.pending, regraded.session.pending);
    const practice = kept.session.steps.slice(kept.session.index + 1);
    assert.deepEqual(practice.map(step => [step.id, step.retry]), [[id, true]]);
    await b.locator(".feedback.is-wrong .btn-xl").click();
    await b.locator(`[data-option="${id}"]:enabled`).click();
    await b.locator(".feedback.is-right").waitFor();
    const practiced = await get(b);
    assert.deepEqual(practiced.cards, regraded.cards);
    assert.deepEqual(practiced.session.graded, regraded.session.graded);
    assert.equal(practiced.days[practiced.today.day].r, 1);
    await b.locator(".feedback .btn-xl").click();
    await b.locator(".summary").waitFor();
    await b.locator(".summary-actions .btn-primary").click();
    await b.waitForURL(/#\/$/);
    assert.equal((await get(b)).session, null);
    await adjust(b, 2);
    await apply(b);
    await click(b, "继续旅程");
    await mastered(b).waitFor();
    const reopened = await get(b);
    assert.deepEqual(await release(a), ["conflict"]);
    assert.deepEqual(projection(await get(a)), projection(reopened));
    assert.equal(reopened.cards[id].reps, 1);
    assert.equal(reopened.days[reopened.today.day].r, 1);
    assert.deepEqual(reopened.mistakes, [id]);
    await mastered(a).waitFor();
    check("daily plan: late undo cannot revive the previous queue after summary, clear and reopen", true);

    await Promise.all([adjust(a, 5), adjust(b, 8)]);
    await Promise.all([hold(a), hold(b)]);
    await Promise.all([click(a, "仅应用到今天"), click(b, "仅应用到今天")]);
    await Promise.all([held(a), held(b)]);
    const outcomes = await Promise.all([release(a), release(b)]);
    assert.deepEqual(outcomes.flat().sort(), ["conflict", "ok"]);
    const winner = outcomes[0][0] === "ok" ? 5 : 8;
    await Promise.all([a.close(), b.close()]);
    const fresh = await ctx.newPage();
    await fresh.goto(base + "#/");
    await fresh.locator(".journey-totals").waitFor();
    const final = await get(fresh);
    assert.equal(final.today.dailyNew, winner);
    assert.equal(final.session.newIds.length, winner - 1);
    assert.deepEqual(final.cards, reopened.cards);
    assert.deepEqual(final.days, reopened.days);
    check("daily plan: exactly one competing draft wins and is durable without any open page", true);
  } finally {
    await ctx.close();
  }
}

async function quotaChanges(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 100, dailyReviewCap: 100 });
  try {
    const index = await (await ctx.request.get(base + "atlas/index.json")).json();
    const ids = index.words.slice(0, 180).map(row => row[0]);
    const page = await ctx.newPage();
    await page.addInitScript(({ key, ids }) => {
      if (localStorage.getItem(key)) return;
      const now = Date.now(), prior = now - 7 * 86400000, date = new Date(now);
      const day = [date.getFullYear(), String(date.getMonth() + 1).padStart(2, "0"), String(date.getDate()).padStart(2, "0")].join("-");
      const cards = Object.fromEntries(ids.slice(0, 160).map((id, i) => [id, {
        seen: i < 12 ? now : prior, last: i < 24 ? now : prior, due: i < 24 ? now + 86400000 : prior + i,
        s: 4, d: 5, el: 0, sd: 2, ls: 0, reps: i < 12 ? 1 : 3, lapses: 0, st: 2,
      }]));
      const decks = [
        { id: "d-fresh", name: "三张新卡", created: 1, words: ids.slice(160, 163) },
        { id: "d-review", name: "两张旧卡", created: 2, words: [ids[35], ids[33]] },
      ];
      localStorage.setItem(key, JSON.stringify({
        version: 2, datasetId: "francais-b2-lexicon", cards, decks, bookmarks: [], session: null,
        days: { [day]: { n: 12, r: 28, c: 22, t: 940 } }, mistakes: [ids[2]],
      }));
    }, { key, ids });
    await page.goto(base + "#/");
    const home = page.locator(".journey-totals");
    await home.waitFor();
    const before = await get(page);
    assert.match(await home.innerText(), /新词 12\/100/);
    assert.match(await home.innerText(), /复习 12\/100/);
    const edit = async amount => {
      await adjust(page, amount);
      await page.getByLabel("复习今日总量").fill(String(amount));
    };
    const unchanged = async () => {
      const current = await get(page);
      assert.deepEqual(current.days, before.days);
      assert.deepEqual(current.cards, before.cards);
      assert.deepEqual(current.mistakes, before.mistakes);
      return current;
    };
    await click(page, "开始今天的旅程");
    await page.locator(".learn-adjust").waitFor();
    assert.equal((await get(page)).session.newIds.length, 88);
    for (const n of [20, 20, 10, 20]) {
      await edit(n);
      await apply(page);
      const current = await unchanged();
      if (n === 10) {
        assert.equal(current.session, null);
        await page.locator(".plan-idle").waitFor();
      } else {
        assert.equal(current.session.newIds.length, 8);
        assert.deepEqual(current.session.reviewIds, ids.slice(24, 32));
        await page.locator(".learn-top .learn-adjust").waitFor();
      }
    }
    const readSettings = () => page.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:settings")));
    assert.equal((await readSettings()).dailyNew, 100);
    assert.equal((await readSettings()).dailyReviewCap, 100);
    await edit(20);
    for (const [side, deck, gap] of [["新词", "三张新卡", 5], ["复习", "两张旧卡", 6]]) {
      const section = page.getByRole("region", { name: side + "计划" });
      await section.locator("summary").click();
      await section.getByRole("button", { name: deck, exact: true }).click();
      await section.getByText("候选不足，缺 " + gap, { exact: false }).first().waitFor();
      await section.locator("summary").click();
    }
    await page.getByLabel(/同时保存为每日设置/).check();
    await click(page, "应用并保存每日");
    await page.locator(".plan-editor").waitFor({ state: "detached" });
    await page.reload();
    await page.locator(".learn-top .learn-adjust").waitFor();
    const final = await unchanged();
    assert.deepEqual(final.session.newIds, ids.slice(160, 163));
    assert.deepEqual(final.session.reviewIds, [ids[33], ids[35]]);
    const defaults = await readSettings();
    assert.deepEqual([defaults.dailyNew, defaults.dailyReviewCap], [20, 20]);
    assert.deepEqual(defaults.newScope.studyDecks, ["d-fresh"]);
    assert.deepEqual(defaults.reviewScope.studyDecks, ["d-review"]);
    check("daily plan: both 12/100 totals replan to 8, 8, 0, 8 and save independently limited groups on reload", true);
  } finally {
    await ctx.close();
  }
}

async function delayedProgress(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 6 });
  try {
    const a = await ctx.newPage(), b = await ctx.newPage();
    await b.goto(base + "#/learn");
    await mastered(b).waitFor();
    await a.clock.install();
    await a.goto(base + "#/atlas?w=entretien");
    const bookmark = a.locator(".entry-actions").getByRole("button", { name: "收藏", exact: true });
    await bookmark.waitFor();
    await a.clock.pauseAt(new Date(await a.evaluate(() => Date.now() + 60000)));
    await a.evaluate(() => {
      window.holdIncoming = true;
      dispatchEvent(new PageTransitionEvent("pagehide"));
    });
    await bookmark.evaluate(el => el.click());
    await a.locator(".entry-actions").getByRole("button", { name: "取消收藏", exact: true }).waitFor();
    assert.deepEqual((await get(a)).bookmarks, []);
    await mastered(b).click();
    await b.waitForFunction(k => JSON.parse(localStorage.getItem(k)).session.index === 1, key);
    await adjust(b, 3);
    await apply(b);
    const latest = await get(b);
    assert.equal(latest.days[latest.today.day].n, 1);
    assert.equal(latest.today.dailyNew, 3);
    assert.ok((await a.evaluate(() => window.heldKeys)).includes("word-atlas:journeys"));
    await a.locator(".entry-actions").getByRole("button", { name: "取消收藏", exact: true }).waitFor();
    await a.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
    const stored = await get(a);
    assert.deepEqual(stored.bookmarks, ["entretien"]);
    assert.deepEqual(projection(stored), projection(latest));
    await a.clock.resume();
    await Promise.all([a.close(), b.close()]);
    const c = await ctx.newPage();
    await c.goto(base + "#/learn");
    await mastered(c).waitFor();
    assert.deepEqual(projection(await get(c)), projection(latest));
    assert.deepEqual((await get(c)).bookmarks, ["entretien"]);
    await mastered(c).click();
    await c.waitForFunction(k => JSON.parse(localStorage.getItem(k)).session.index === 2, key);
    assert.equal((await get(c)).days[latest.today.day].n, 2);
    check("daily plan: delayed bookmark pagehide preserves an unseen grade and replacement across a full close", true);
  } finally {
    await ctx.close();
  }
}

async function delayedRange(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 5 });
  try {
    const a = await ctx.newPage(), b = await ctx.newPage();
    await b.goto(base + "#/learn");
    await mastered(b).waitFor();
    await a.clock.install();
    await a.goto(base + "#/atlas?w=entretien");
    const bookmark = a.locator(".entry-actions").getByRole("button", { name: "收藏", exact: true });
    await bookmark.waitFor();
    await a.clock.pauseAt(new Date(await a.evaluate(() => Date.now() + 60000)));
    await a.evaluate(() => {
      window.holdIncoming = true;
      dispatchEvent(new PageTransitionEvent("pagehide"));
    });
    await bookmark.evaluate(el => el.click());
    await a.locator(".entry-actions").getByRole("button", { name: "取消收藏", exact: true }).waitFor();
    await b.goto(base + "#/atlas?w=parler");
    await b.locator(".deck-chips .chip-add").click();
    await b.getByPlaceholder("卡组名称").fill("Dialogues");
    await b.locator(".deck-chip-new button").click();
    await b.locator(".deck-chips").getByRole("button", { name: "Dialogues", pressed: true }).waitFor();
    await b.goto(base + "#/");
    await adjust(b, 1);
    const region = b.getByRole("region", { name: "新词计划" });
    await region.locator("summary").click();
    await region.getByRole("button", { name: "Dialogues", exact: true }).click();
    await apply(b);
    const chosen = await get(b);
    assert.deepEqual(chosen.session.newIds, ["parler"]);
    const deck = chosen.decks.find(d => d.name === "Dialogues");
    assert.deepEqual(chosen.today.newScope.studyDecks, [deck.id]);
    await a.evaluate(() => dispatchEvent(new PageTransitionEvent("pagehide")));
    const stored = await get(a);
    assert.deepEqual(stored.bookmarks, ["entretien"]);
    assert.deepEqual(stored.decks.find(d => d.id === deck.id), deck);
    assert.deepEqual(projection(stored), projection(chosen));
    await a.clock.resume();
    await Promise.all([a.close(), b.close()]);
    const c = await ctx.newPage();
    await c.goto(base + "#/learn");
    await mastered(c).waitFor();
    await mastered(c).click();
    await c.locator(".summary").waitFor();
    assert.deepEqual(Object.keys((await get(c)).cards), ["parler"]);
    check("daily plan: an older bookmark write cannot remove the newly selected deck or empty its queue", true);
  } finally {
    await ctx.close();
  }
}

async function delayedVault(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 6 });
  try {
    const a = await ctx.newPage(), b = await ctx.newPage();
    await b.goto(base + "#/learn");
    await mastered(b).waitFor();
    // Make the vault non-empty, then hold A's real readwrite completion
    // while B changes the journey. No wall-clock or idle-window assumption.
    await b.evaluate(k => {
      const snapshot = JSON.parse(localStorage.getItem(k));
      snapshot.texts = [{ id: "t-vault", src: "paste", title: "Bonjour", text: "Un article à relire.", created: 1 }];
      localStorage.setItem(k, JSON.stringify(snapshot));
    }, key);
    await a.addInitScript(k => {
      window.holdIncoming = true;
      window.mirrors = [];
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === k) window.mirrors.push(JSON.parse(value).journey?.revision);
        set.call(this, key, value);
      };
      const complete = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, "oncomplete");
      Object.defineProperty(IDBTransaction.prototype, "oncomplete", {
        ...complete,
        set(listener) {
          if (this.db.name !== "fb2-vault" || this.mode !== "readwrite" || !this.objectStoreNames.contains("heavy")) {
            return complete.set.call(this, listener);
          }
          complete.set.call(this, function(event) {
            Object.defineProperty(IDBTransaction.prototype, "oncomplete", complete);
            window.releaseVault = () => listener.call(this, event);
          });
        },
      });
    }, key);
    await a.goto(base + "#/");
    await a.waitForFunction(() => !!window.releaseVault);
    await mastered(b).click();
    await b.waitForFunction(k => JSON.parse(localStorage.getItem(k)).session.index === 1, key);
    await adjust(b, 4);
    await apply(b);
    const current = await get(b);
    assert.equal(current.today.dailyNew, 4);
    assert.equal(current.days[current.today.day].n, 1);
    await a.evaluate(() => {
      window.mirrors.length = 0;
      window.releaseVault();
    });
    await a.locator(".journey-totals").waitFor();
    assert.deepEqual(await a.evaluate(() => window.mirrors), []);
    assert.deepEqual(projection(await get(a)), projection(current));
    await a.evaluate(() => {
      window.holdIncoming = false;
      dispatchEvent(new Event("focus"));
    });
    await a.waitForFunction(() => document.querySelector(".journey-totals")?.textContent.includes("新词 1/4"));
    await Promise.all([a.close(), b.close()]);
    const c = await ctx.newPage();
    await c.goto(base + "#/learn");
    await mastered(c).waitFor();
    assert.deepEqual(projection(await get(c)), projection(current));
    check("daily plan: an old vault completion cannot rewrite a newer grade and plan", true);
  } finally {
    await ctx.close();
  }
}

async function editDuringSpelling(browser, base, check) {
  const ctx = await openContext(browser, {
    dailyNew: 0, dailyReviewCap: 1, spell: true, reviewScope: { studyDecks: ["d-first"] },
  });
  try {
    const p = await ctx.newPage();
    await p.addInitScript(k => {
      // A deterministic learning clock independent of browser scheduling and animations.
      window.stepMs = 0;
      performance.now = () => window.stepMs;
      const old = Date.now() - 3 * 86400000;
      const card = { seen: old, last: old, due: old, s: 4, d: 5, el: 0, sd: 2, ls: 0, reps: 2, lapses: 0, st: 2 };
      localStorage.setItem(k, JSON.stringify({
        version: 2, datasetId: "francais-b2-lexicon", days: {}, mistakes: [], bookmarks: [], session: null,
        cards: { parler: card, aimer: card },
        decks: [
          { id: "d-first", name: "表达", words: ["parler"], created: 1 },
          { id: "d-second", name: "喜好", words: ["aimer"], created: 2 },
        ],
      }));
    }, key);
    const spend = ms => p.evaluate(delta => { window.stepMs += delta; }, ms);
    await p.goto(base + "#/learn");
    const input = p.locator(".spell-field");
    await input.fill("parl");
    await click(p, "提示字母");
    await adjust(p, 0);
    const review = p.getByRole("region", { name: "复习计划" });
    await review.locator("summary").click();
    await review.getByRole("button", { name: "表达", exact: true }).click();
    await review.getByRole("button", { name: "喜好", exact: true }).click();
    await apply(p);
    await p.waitForFunction(() => document.activeElement?.matches(".spell-field"));
    assert.equal((await get(p)).session.steps[0].id, "aimer");
    assert.equal(await input.inputValue(), "");
    await input.fill("aime");
    await spend(2000);
    await adjust(p, 0);
    await spend(120000);
    await p.keyboard.press("Enter");
    assert.equal((await get(p)).session.pending, undefined);
    await click(p, "取消");
    await p.waitForFunction(() => document.activeElement?.matches(".spell-field"));
    assert.equal(await input.inputValue(), "aime");
    await input.fill("aimer");
    await spend(2000);
    await input.press("Enter");
    await p.locator(".feedback.is-right").waitFor();
    assert.equal((await get(p)).session.pending.grade, 4, "no prior hint or editor time in the new answer");
    await adjust(p, 0);
    await spend(120000);
    await click(p, "取消");
    await p.waitForFunction(() => document.activeElement?.matches(".feedback .btn-xl"));
    await spend(1000);
    await p.keyboard.press("Enter");
    await p.locator(".summary").waitFor();
    const result = await get(p);
    assert.deepEqual(result.days[result.today.day], { n: 0, r: 1, c: 1, t: 5 });
    assert.equal(result.cards.parler.reps, 2);
    assert.equal(result.cards.aimer.reps, 3);
    check("daily plan: a same-index change resets draft and hints, cancel preserves input, active seconds and grade", true);
  } finally {
    await ctx.close();
  }
}

async function replacementRace(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 2 });
  try {
    const a = await ctx.newPage(), b = await ctx.newPage();
    await a.goto(base + "#/learn");
    await mastered(a).waitFor();
    await b.goto(base + "#/me");
    await click(b, "清空记录");
    await b.getByText("清空全部学习记录？").waitFor();
    await mastered(a).click();
    await a.waitForFunction(k => JSON.parse(localStorage.getItem(k)).session.index === 1, key);
    const current = await get(a);
    await click(b, "确认清空");
    await b.locator(".toast").last().waitFor();
    assert.deepEqual(projection(await get(b)), projection(current));
    await b.getByText(/计划或学习进度已变化/).waitFor();
    await hold(a);
    await mastered(a).click();
    await held(a);
    await click(b, "清空记录");
    await click(b, "确认清空");
    await b.waitForFunction(k => !!JSON.parse(localStorage.getItem(k)).replacedAt, key);
    assert.deepEqual(await release(a), ["conflict"]);
    await conflict(a);
    const reset = await get(b);
    assert.equal(reset.session, null);
    assert.deepEqual(reset.cards, {});
    assert.deepEqual(reset.days, {});
    assert.equal(reset.today, undefined);
    assert.equal(await b.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:journeys"))?.heads["francais-b2-lexicon"]?.session), undefined);
    await Promise.all([a.close(), b.close()]);
    const c = await ctx.newPage();
    await c.goto(base + "#/");
    await c.getByRole("button", { name: "开始今天的旅程" }).waitFor();
    assert.equal((await get(c)).replacedAt, reset.replacedAt);
    assert.deepEqual((await get(c)).cards, {});
    check("daily plan: a stale reset cannot drop a grade, an accepted reset supersedes the old journal and late mastery", true);
  } finally {
    await ctx.close();
  }
}

async function largeJourney(browser, base, check) {
  const ctx = await openContext(browser);
  try {
    const page = await ctx.newPage();
    await page.setViewportSize({ width: 375, height: 812 });
    const atlas = await (await ctx.request.get(base + "atlas/index.json")).json();
    const ids = atlas.words.slice(0, 4201).map(w => w[0]);
    const chunks = new Set();
    page.on("request", r => {
      if (r.url().includes("/atlas/entries/")) chunks.add(r.url());
    });
    await page.addInitScript(({ ids, key, datasetId }) => {
      if (localStorage.getItem(key)) return;
      const now = Date.now(), old = now - 3 * 86400000;
      const newIds = ids.slice(2201), reviewIds = ids.slice(0, 2201);
      const cards = Object.fromEntries(reviewIds.map((id, i) => [id, {
        seen: old, last: i < 1000 ? now : old, due: i < 1000 ? now + 86400000 : old,
        s: 4, d: 5, el: 0, sd: 2, ls: 0, reps: 3, lapses: 0, st: 2,
      }]));
      const steps = [
        ...reviewIds.map(id => ({ id, kind: "meaning", options: [id, "ami", "maison", "chat"] })),
        ...newIds.flatMap(id => [{ id, kind: "intro" }, { id, kind: "meaning" }]),
      ];
      const graded = Object.fromEntries(reviewIds.slice(0, 1000).map(id => [id, 3]));
      const session = { id: "large-both", started: now, steps, graded, newIds, reviewIds, index: 1000 };
      localStorage.setItem(key, JSON.stringify({ version: 2, datasetId, bookmarks: [], days: {}, cards, mistakes: [], session }));
    }, { ids, key, datasetId: atlas.id });
    await page.goto(base + "#/learn");
    await page.locator('[data-option="' + ids[1000] + '"]').first().click();
    await page.locator(".feedback .btn-xl").click();
    await page.getByLabel("撤销上一题").waitFor();
    const headerFits = await page.evaluate(async () => {
      await document.fonts.ready;
      const count = document.querySelector(".learn-count");
      const progress = document.querySelector(".learn-progress").getBoundingClientRect();
      const adjust = document.querySelector(".learn-adjust").getBoundingClientRect();
      return count.scrollWidth <= count.clientWidth + 1 && count.getBoundingClientRect().right <= adjust.left
        && progress.width > 0 && document.documentElement.scrollWidth === innerWidth;
    });
    assert.ok(headerFits, "four-digit index, steps, counts and undo must fit together");
    const before = (await get(page)).session;
    assert.equal(before.index, 1001);
    assert.equal(before.reviewIds.length, 2201);
    assert.equal(before.newIds.length, 2000);
    await page.reload();
    await page.locator('.option').first().waitFor();
    assert.deepEqual((await get(page)).session, before);
    assert.ok(chunks.size <= 7, "only warm the current and adjacent steps");
    await click(page, "调整今日计划");
    await page.getByText(/旧版任务超过可编辑上限/).waitFor();
    assert.equal(await page.getByLabel("复习今日总量").inputValue(), "2201");
    assert.ok(await page.getByRole("button", { name: "仅应用到今天" }).isDisabled());
    await click(page, "取消");
    assert.deepEqual((await get(page)).session, before);
    check("daily plan: large legacy queue resumes with uncapped identities, bounded prefetch and legible controls", true);
  } finally {
    await ctx.close();
  }
}

async function mirrorFailure(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 10 });
  try {
    const a = await ctx.newPage();
    await a.goto(base + "#/learn");
    await mastered(a).waitFor();
    const initial = await get(a);
    await a.evaluate(k => {
      const set = Storage.prototype.setItem;
      window.deny = [k, "word-atlas:settings"];
      Storage.prototype.setItem = function (key, value) {
        if (window.deny.includes(key)) throw new DOMException("No quota", "QuotaExceededError");
        set.call(this, key, value);
      };
    }, key);
    await adjust(a, 2);
    await a.getByLabel(/同时保存为每日设置/).check();
    await click(a, "应用并保存每日");
    await a.getByText(/本次变更已记入本地恢复记录/).first().waitFor();
    await a.locator(".plan-editor").waitFor({ state: "detached" });
    await mastered(a).click();
    await a.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem("word-atlas:journeys")).heads)
      .some(p => p.session?.index === 1 && Object.keys(p.session.graded).length === 1));
    assert.deepEqual(projection(await get(a)), projection(initial));
    await a.close();

    const b = await ctx.newPage();
    await b.goto(base + "#/");
    await b.locator(".journey-totals").waitFor();
    assert.match(await b.locator(".journey-totals").innerText(), /1\s*\/2/);
    await click(b, "继续旅程");
    await mastered(b).waitFor();
    await b.evaluate(() => {
      const set = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === "word-atlas:journeys") throw new DOMException("No quota", "QuotaExceededError");
        set.call(this, key, value);
      };
    });
    const before = await b.evaluate(() => localStorage.getItem("word-atlas:journeys"));
    await mastered(b).click();
    await b.getByText(/未能保存，原计划和成绩已保留/).first().waitFor();
    assert.equal(await b.evaluate(() => localStorage.getItem("word-atlas:journeys")), before);
    await mastered(b).waitFor();
    await b.close();

    const c = await ctx.newPage();
    await c.goto(base + "#/learn");
    await mastered(c).click();
    await c.locator(".summary").waitFor();
    const p = await get(c);
    assert.equal(p.today.dailyNew, 2);
    assert.deepEqual(Object.keys(p.cards).sort(), initial.session.newIds.slice(0, 2).sort());
    assert.equal(p.days[p.today.day].n, 2);
    await c.goto(base + "#/me");
    await c.locator(".count-picker").first().waitFor();
    await c.evaluate(() => {
      document.querySelector('[aria-label="切换到深色"]').click();
      dispatchEvent(new PageTransitionEvent("pagehide"));
    });
    assert.equal(await c.evaluate(() => JSON.parse(localStorage.getItem("word-atlas:settings")).dailyNew), 2);
    check("daily plan: the recovery record survives failed mirrors, no live tabs and a rejected subsequent grade", true);
  } finally {
    await ctx.close();
  }
}

async function lifecycle(browser, base, check) {
  const ctx = await openContext(browser, { dailyNew: 10 });
  try {
    const page = await ctx.newPage();
    await page.clock.install({ time: new Date("2026-12-16T14:50:00Z") });
    await page.goto(base + "#/");
    await adjust(page, 3);
    await apply(page);
    await click(page, "继续旅程");
    await mastered(page).waitFor();
    // Supply virtual study time. An immediate, ungraded introduction rounds to
    // zero seconds and deliberately does not create a DayStat or a sync delta.
    await page.clock.fastForward(7000);
    await adjust(page, 6);
    await page.keyboard.press("Enter");
    assert.equal((await get(page)).session.index, 0);
    await page.clock.fastForward(120000);
    await click(page, "取消");
    await page.waitForFunction(() => document.activeElement?.matches(".intro-verdict-row .btn-primary"));
    await page.keyboard.press("Enter");
    await page.waitForFunction(k => JSON.parse(localStorage.getItem(k)).session.index === 1, key);
    const after = await get(page);
    assert.ok(after.days[after.today.day].t >= 7, "the time spent studying before editing is charged");
    assert.equal(after.days[after.today.day].t, after.session.seconds);
    assert.notEqual(after.days[after.today.day].t, 90, "virtual editor time cannot saturate the full step charge");
    assert.equal(after.today.dailyNew, 3);
    assert.equal(after.session.pending, undefined);
    await adjust(page, 6);
    await page.clock.fastForward(900000);
    await page.getByText(/计划、日期或存储状态已变化/).waitFor();
    assert.ok(await page.getByRole("button", { name: "仅应用到今天" }).isDisabled());
    await click(page, "取消");
    await click(page, "暂停并返回");
    await page.getByText(/往日学习旅程/).waitFor();
    assert.match(await page.locator(".journey-totals").innerText(), /0\s*\/10/);
    await page.reload();
    await page.getByText(/往日学习旅程/).waitFor();
    assert.deepEqual(projection(await get(page)), projection(after));
    check("daily plan: editor pauses time and keyboard, midnight expires its draft and keeps yesterday's position", true);
  } finally {
    await ctx.close();
  }
}

async function familyLoading(browser, base, check) {
  const ctx = await openContext(browser, { newScope: { studyFamilies: ["demission"] } });
  let releaseData;
  const barrier = new Promise(resolve => { releaseData = resolve; });
  try {
    const page = await ctx.newPage();
    let requests = 0;
    await page.route("**/atlas/families.json", async route => {
      requests++;
      if (requests === 1) return route.fulfill({ status: 503, body: "offline" });
      await barrier;
      return route.continue();
    });
    await page.goto(base + "#/learn");
    await page.getByText("词族加载失败", { exact: true }).waitFor();
    const retry = page.waitForRequest("**/atlas/families.json");
    await click(page, "重试加载词族");
    await retry;
    await adjust(page, 2);
    assert.ok(await page.getByRole("button", { name: "仅应用到今天" }).isDisabled());
    assert.doesNotMatch(await page.locator(".plan-side").first().innerText(), /候选不足/);
    await click(page, "今天到此为止");
    await apply(page);
    const loaded = page.waitForResponse("**/atlas/families.json");
    releaseData();
    await loaded;
    await page.getByText("今天已暂停", { exact: true }).waitFor();
    await adjust(page, 2);
    await click(page, "两项都学");
    await page.locator(".plan-side").first().getByText(/可安排/).waitFor();
    await apply(page);
    await mastered(page).waitFor();
    const resumed = await get(page);
    assert.deepEqual(new Set(resumed.session.newIds), new Set(["demission", "demissionner"]));
    assert.equal(requests, 2);
    check("daily plan: a delayed family retry cannot start a paused direct visit or fill outside the group", true);
  } finally {
    releaseData();
    await ctx.close();
  }
}

async function unsupportedLock(browser, base, check) {
  const ctx = await openContext(browser);
  try {
    await ctx.addInitScript(() => Object.defineProperty(navigator, "locks", { value: undefined }));
    const page = await ctx.newPage();
    await page.goto(base + "#/");
    await adjust(page, 9);
    await click(page, "仅应用到今天");
    await page.getByText(/当前环境不支持跨页锁/).waitFor();
    const p = await get(page);
    assert.equal(p?.today, undefined);
    assert.equal(p?.session ?? null, null);
    assert.equal(await page.evaluate(() => localStorage.getItem("word-atlas:journeys")), null);
    check("daily plan: failure to acquire a cross-page lock is visible and leaves no draft on disk", true);
  } finally {
    await ctx.close();
  }
}
