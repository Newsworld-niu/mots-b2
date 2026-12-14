import { createRequire } from "node:module";
import { Window } from "happy-dom";

const win = new Window({ url: "http://127.0.0.1:5191/#/" });

const props: Record<string, unknown> = {
  window: win,
  document: win.document,
  navigator: win.navigator,
  HTMLElement: win.HTMLElement,
  Element: win.Element,
  Node: win.Node,
  Text: win.Text,
  DocumentFragment: win.DocumentFragment,
  HTMLInputElement: win.HTMLInputElement,
  HTMLButtonElement: win.HTMLButtonElement,
  Event: win.Event,
  CustomEvent: win.CustomEvent,
  MouseEvent: win.MouseEvent,
  KeyboardEvent: win.KeyboardEvent,
  MutationObserver: win.MutationObserver,
  getComputedStyle: win.getComputedStyle.bind(win),
  localStorage: win.localStorage,
  sessionStorage: win.sessionStorage,
  requestAnimationFrame: (cb: (time: number) => void) => setTimeout(() => cb(Date.now()), 0),
  cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
};

for (const [k, v] of Object.entries(props)) {
  Object.defineProperty(globalThis, k, {
    value: v,
    configurable: true,
    writable: true,
  });
}

// Load only after installing document: Testing Library binds screen on import.
// File decoding and grammar loading can be queued behind other test workers.
// configure applies the same ceiling to waitFor and the findBy* queries.
const testing: typeof import("@testing-library/dom") = createRequire(import.meta.url)("@testing-library/dom");
testing.configure({ asyncUtilTimeout: 5000 });

export { win as testWindow };

export function resetTestDom(): void {
  win.document.body.innerHTML = "";
  win.document.head.innerHTML = "";
  win.localStorage.clear();
  win.sessionStorage.clear();
}
