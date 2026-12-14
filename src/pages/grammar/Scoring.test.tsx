import { resetTestDom } from "../../test-dom";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ready } from "../../ai/config";
import type { Drill, GrammarData } from "../../lib/grammar";
import { DISCOURSE_EXERCISES } from "../../lib/grammar-discourse";
import { resetProgress } from "../../store/store";
import { Session } from "./GrammarDrills";
import { DiscourseSession } from "./DiscourseSession";

const data: GrammarData = JSON.parse(readFileSync("public/atlas/grammar.json", "utf8"));
const base = { s: "Il étudie.", h: "étudier", y: "现在时", z: "他在学习。" };
const type = { ...base, k: "t", b: [3, 9], a: ["étudie"] } satisfies Drill;
const fix = { ...base, s: "Il étudie.", k: "f", b: [3, 9], r: [] } satisfies Drill;
const mistake = { ...fix, s: "Il étudies.", b: [3, 10], r: ["étudie"] } satisfies Drill;

afterEach(() => {
  cleanup();
  resetProgress();
  resetTestDom();
});

for (const [drill, input, result, unchanged] of [
  [type, "étudie", "right"],
  [type, "etudie", "accent"],
  [type, "étudient", "wrong"],
  [fix, "étudie", "right", true],
  [fix, "étudient", "wrong"],
  [mistake, "étudies", "wrong", true],
  [mistake, "étudie", "right"],
  [{ ...base, k: "x", q: "Nous étudions.", a: ["Il étudie."] } satisfies Drill, "Il étudie", "right"],
] as const) {
  test(`session ${drill.s} ${drill.k} → ${input} / ${result}`, (t) => {
    const ai = t.mock.method(ready, "text", () => false);
    render(
      <Session
        data={data}
        run={{ steps: [{ point: "present", drill }], mode: "round" }}
        onRestart={() => {}}
        onExit={() => {}}
      />,
    );
    if (drill.k === "f") fireEvent.click(screen.getByText("有错，我来改"));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: input } });
    fireEvent.click(screen.getByRole("button", { name: /确认/ }));
    assert.ok(document.querySelector(`.conj-feedback.is-${result}`));
    assert.equal(!!screen.queryByText("你的回答：没有错"), !!unchanged);
    if (drill.k === "f" && !drill.r.length) assert.equal(ai.mock.callCount(), 0);
  });
}

test("语篇按每个槽位独立判分，接受非首选", () => {
  const slot = { hint: "补全", point: "present", why: "解释", options: ["a", "b"] };
  const exercise = {
    ...DISCOURSE_EXERCISES[0],
    text: "Il {{0}} et {{1}}.",
    slots: [
      { ...slot, id: "first", answer: ["lit", "écrit"] },
      { ...slot, id: "second", answer: ["chante"] },
    ],
  };
  render(<DiscourseSession exercise={exercise} onExit={() => {}} onOpenExercise={() => {}} />);
  fireEvent.click(screen.getByText("自主拼写模式"));
  screen
    .getAllByRole("textbox")
    .forEach((el, i) => fireEvent.change(el, { target: { value: ["écrit", "dansent"][i] } }));
  fireEvent.click(screen.getByRole("button", { name: /提交整篇/ }));
  assert.equal(document.querySelector(".gram-discourse-score b")?.textContent, "1");
  assert.ok(document.querySelector("li.is-ok + li.is-bad"));
});
