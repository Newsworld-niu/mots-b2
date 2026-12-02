/* Which sense of a word a deck studies: a compact button (« 义项 2/3 » + the sense) opening a list of every sense
 * written out in full. The list floats on the page (a portal), so a deck row never grows and a long list is never
 * cut by the row or the virtual scroller. Keys: ↑ ↓ Home End move, Enter / Space choose, Esc closes (the focus back on
 * the button), Tab / Shift+Tab close and go on to the next / previous control of the row. Focus leaving closes it. */
import { Check, ChevronDown } from "lucide-react";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { MixedText } from "./MixedText";

const GAP = 6;
const EDGE = 12;
const MIN_BELOW = 220;

/** Where the usable window ends: the top of the phone tab bar fixed at the bottom (--tab), or the window's bottom. */
function floorOf(vh: number): number {
  const bar = document.querySelector<HTMLElement>(".tabbar");
  if (!bar || getComputedStyle(bar).position !== "fixed") return vh;
  const r = bar.getBoundingClientRect();
  return r.height > 0 && r.top > 0 && r.top < vh ? r.top : vh;
}

function place(btn: HTMLElement): CSSProperties {
  const r = btn.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const floor = floorOf(vh);
  const width = Math.min(360, vw - EDGE * 2);
  // right edges aligned (the button sits at the right of a row); kept inside the window
  let left = r.right - width;
  if (left < EDGE) left = Math.min(Math.max(EDGE, r.left), vw - EDGE - width);
  // below the button down to the tab bar (never under it), or above the button
  const below = floor - r.bottom - GAP - EDGE;
  const above = r.top - GAP - EDGE;
  const up = below < MIN_BELOW && above > below;
  // never taller than the room there is (a very short window): at least a line or two, never past the window
  const room = Math.max(Math.min(120, floor - EDGE * 2), Math.min(up ? above : below, floor - EDGE * 2));
  return up ? { left, width, bottom: vh - r.top + GAP, maxHeight: room } : { left, width, top: r.bottom + GAP, maxHeight: room };
}

export function DeckSensePicker({
  word,
  glosses,
  sense,
  onPick,
}: {
  word: string;
  glosses: string[];
  sense: number;
  onPick: (i: number) => void;
}) {
  const safe = sense >= 0 && sense < glosses.length ? sense : 0;
  const [open, setOpen] = useState(false);
  const [activeRaw, setActive] = useState(safe);
  // the senses may shrink while the list is open (a sync): never point past the last one
  const active = Math.max(0, Math.min(activeRaw, glosses.length - 1));
  const [style, setStyle] = useState<CSSProperties>({});
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const uid = useId();
  const menuId = `${uid}-senses`;
  const optId = (i: number) => `${uid}-sense-${i}`;

  const show = (at: number) => {
    if (!btnRef.current) return;
    setStyle(place(btnRef.current));
    setActive(at);
    setOpen(true);
  };
  const close = useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) btnRef.current?.focus({ preventScroll: true });
  }, []);
  const pick = (i: number) => {
    if (i !== safe) onPick(i);
    close(true);
  };

  // the list takes the focus when it opens
  useLayoutEffect(() => {
    if (open) menuRef.current?.focus({ preventScroll: true });
  }, [open]);
  // the active sense kept in view by scrolling the list itself only: scrollIntoView would scroll the page too
  // (Chromium walks every scrolling ancestor even from a fixed list), and a page scroll closes the list
  useEffect(() => {
    if (!open) return;
    const menu = menuRef.current;
    const opt = document.getElementById(`${uid}-sense-${active}`);
    if (!menu || !opt || !menu.contains(opt)) return;
    const top = opt.offsetTop;
    const bottom = top + opt.offsetHeight;
    if (top < menu.scrollTop) menu.scrollTop = top;
    else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight;
  }, [open, active, uid]);
  // a click elsewhere, a scroll that moves the button or a resize closes it (a scroll inside the list does not)
  useEffect(() => {
    if (!open) return;
    const at = btnRef.current?.getBoundingClientRect();
    const inside = (t: EventTarget | null) => t instanceof Node && (!!menuRef.current?.contains(t) || !!btnRef.current?.contains(t));
    const onDown = (e: Event) => {
      if (!inside(e.target)) close(false);
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && menuRef.current?.contains(e.target)) return;
      // a scroll event that left the button where it was (the browser settling the focus) does not take the list away
      const now = btnRef.current?.getBoundingClientRect();
      if (at && now && Math.abs(now.top - at.top) < 1 && Math.abs(now.left - at.left) < 1) return;
      close(false);
    };
    const onResize = () => close(false);
    // the focus moved elsewhere (a screen reader, a click on a control that takes the focus): close
    const onFocus = (e: FocusEvent) => {
      if (!inside(e.target)) close(false);
    };
    // Escape closes even while the focus is still on the button, and goes no further (the sheet, the page)
    const onEsc = (e: globalThis.KeyboardEvent) => {
      if (e.key !== "Escape" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      close(true);
    };
    document.addEventListener("focusin", onFocus);
    document.addEventListener("keydown", onEsc, true);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("mousedown", onDown, true);
    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("keydown", onEsc, true);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [open, close]);

  const onButtonKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (open) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        close(true);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.stopPropagation();
      show(e.key === "ArrowUp" ? glosses.length - 1 : safe);
    }
  };
  const onMenuKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = glosses.length - 1;
    const to = (i: number) => setActive(Math.max(0, Math.min(last, i)));
    switch (e.key) {
      case "ArrowDown":
        to(active + 1);
        break;
      case "ArrowUp":
        to(active - 1);
        break;
      case "Home":
        to(0);
        break;
      case "End":
        to(last);
        break;
      case "Enter":
      case " ":
        pick(active);
        break;
      case "Escape":
        close(true);
        break;
      case "Tab":
        // back on the button first, then let the browser move on from there (no preventDefault): Tab reaches the
        // next control of the row, Shift+Tab the one before
        btnRef.current?.focus({ preventScroll: true });
        close(false);
        return;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <>
      <button
        ref={btnRef}
        type="button"
        className={`deck-sense-btn ${open ? "is-open" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`${word} 在这个卡组里学哪个意思（当前：义项 ${safe + 1}/${glosses.length} ${glosses[safe] ?? ""}）`}
        title="这个卡组学哪个意思"
        onClick={() => (open ? close(false) : show(safe))}
        onKeyDown={onButtonKey}
      >
        <span className="deck-sense-badge">
          义项 {safe + 1}/{glosses.length}
        </span>
        <span className="deck-sense-now">
          <MixedText text={glosses[safe] ?? ""} />
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menuRef}
            id={menuId}
            className="deck-sense-menu"
            role="listbox"
            tabIndex={-1}
            aria-label={`${word} 的义项`}
            aria-activedescendant={optId(active)}
            style={style}
            onKeyDown={onMenuKey}
          >
            {glosses.map((g, i) => (
              <div
                key={i}
                id={optId(i)}
                role="option"
                aria-selected={i === safe}
                className={`deck-sense-opt ${i === active ? "is-active" : ""} ${i === safe ? "is-on" : ""}`}
                onMouseEnter={() => setActive(i)}
                onClick={() => pick(i)}
              >
                <span className="deck-sense-no" aria-hidden="true">
                  {i + 1}
                </span>
                <span className="deck-sense-gloss">
                  <MixedText text={g} />
                </span>
                {i === safe && <Check size={15} aria-hidden="true" />}
              </div>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
