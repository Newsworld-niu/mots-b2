import { resetTestDom } from "../test-dom";
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { Sheet } from "../ui/Sheet";
import { useKeys } from "./keys";

afterEach(() => {
  cleanup();
  resetTestDom();
  document.documentElement.classList.remove("is-locked");
});

function Page({ onKey, sheet = false, form = false }: { onKey: (k: string) => void; sheet?: boolean; form?: boolean }) {
  useKeys({ "1": () => onKey("1"), "2": () => onKey("2"), Enter: () => onKey("Enter"), " ": () => onKey(" ") });
  return (
    <div>
      <p id="plain" tabIndex={-1}>
        题目
      </p>
      <select id="pos" aria-label="词性">
        <option value="n.m.">n.m.</option>
      </select>
      <div id="editable" contentEditable suppressContentEditableWarning>
        <span id="inner">可编辑</span>
      </div>
      {form && (
        <form className="word-form">
          <div id="in-form" tabIndex={-1}>
            表单
          </div>
          <button type="button" id="form-btn">
            再加一个意思
          </button>
        </form>
      )}
      <Sheet open={sheet} onClose={() => {}} label="词条">
        <p id="in-sheet">词条</p>
      </Sheet>
    </div>
  );
}

const press = (id: string, key: string) => fireEvent.keyDown(document.getElementById(id)!, { key });

test("useKeys: page keys work on the page itself", () => {
  const got: string[] = [];
  render(<Page onKey={(k) => got.push(k)} />);
  press("plain", "1");
  press("plain", "Enter");
  assert.deepEqual(got, ["1", "Enter"]);
});

test("useKeys: a select, editable text and a card's edit form keep their keys", () => {
  const got: string[] = [];
  render(<Page onKey={(k) => got.push(k)} form />);
  for (const key of ["1", "2", "Enter", " "]) {
    press("pos", key);
    press("inner", key);
    press("in-form", key);
    press("form-btn", key);
  }
  assert.equal(got.length, 0, "nothing answered or moved on");
});

test("useKeys: nothing while a sheet or the palette is open, or when another handler took the key", () => {
  const got: string[] = [];
  const r = render(<Page onKey={(k) => got.push(k)} sheet />);
  press("plain", "1");
  assert.equal(got.length, 0, "a sheet is open");
  r.rerender(<Page onKey={(k) => got.push(k)} />);
  const palette = document.createElement("div");
  palette.className = "palette-root";
  document.body.appendChild(palette);
  press("plain", "1");
  assert.equal(got.length, 0, "the palette is open");
  palette.remove();

  const plain = document.getElementById("plain")!;
  const taken = (e: Event) => e.preventDefault();
  plain.addEventListener("keydown", taken);
  act(() => {
    plain.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true, cancelable: true }));
  });
  plain.removeEventListener("keydown", taken);
  assert.equal(got.length, 0, "already handled");
  press("plain", "2");
  assert.deepEqual(got, ["2"]);
});

test("useKeys: an open edit form on the page holds the page's keys, wherever the focus is (outside it, or the body)", () => {
  const got: string[] = [];
  const r = render(<Page onKey={(k) => got.push(k)} form />);
  for (const key of ["1", "Enter", " "]) {
    press("plain", key);
    fireEvent.keyDown(document.body, { key });
  }
  assert.equal(got.length, 0, "a removed row's button left the focus on the body: nothing answered or moved on");
  r.rerender(<Page onKey={(k) => got.push(k)} />);
  press("plain", "1");
  fireEvent.keyDown(document.body, { key: "Enter" });
  assert.deepEqual(got, ["1", "Enter"], "the form closed: the keys work again");
});
