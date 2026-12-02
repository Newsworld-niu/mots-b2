import { useEffect, useRef } from "react";
import { openSheetCount } from "../ui/Sheet";
import { currentLocation } from "./router";

/** Whether the key goes to a field: inputs, text areas, selects and editable text. */
function isTyping(t: HTMLElement): boolean {
  return (
    t.tagName === "INPUT" ||
    t.tagName === "TEXTAREA" ||
    t.tagName === "SELECT" ||
    t.isContentEditable === true ||
    !!t.closest?.("[contenteditable='true'],[contenteditable='']")
  );
}

/**
 * Page-level shortcuts that ignore typing in fields (except readOnly Enter), keys another handler took,
 * and anything while a sheet, the palette or a card's edit form is in use: 1 / 2 / Enter there must not
 * answer the question or move on (and lose what is being edited).
 */
export function useKeys(map: Record<string, () => void>) {
  const ref = useRef(map);
  ref.current = map;
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
      // a word sheet is open on top of the session: leave its keys alone
      if (currentLocation().word) return;
      // a sheet, the palette or a card's edit form open anywhere on the page: the focus may have dropped to the
      // body (a removed row's button, a click in Safari), and 1 / Enter must still not answer or move on
      if (openSheetCount() > 0 || document.querySelector(".palette-root, .word-form")) return;
      const t = e.target as HTMLElement | null;
      if (t && t.nodeType === 1) {
        if (isTyping(t) && !(e.key === "Enter" && (t as HTMLInputElement).readOnly)) return;
        if ((t.tagName === "BUTTON" || t.tagName === "SUMMARY") && (e.key === "Enter" || e.key === " ")) return;
        if (t.tagName === "A" && e.key === "Enter") return;
      }
      const fn = ref.current[e.key];
      if (fn) {
        e.preventDefault();
        fn();
      }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
}
