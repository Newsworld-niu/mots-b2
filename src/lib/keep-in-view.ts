/**
 * Keep what was clicked where it was on the screen while the card around it changes (lines added or taken off
 * above it): the sheet holding it, or the page, scrolls by as much as it moved.
 *
 * The change usually shows in the next frame. When the card has to load again first (its chunk was pushed out of
 * the cache), the next frame shows no move yet: the measure waits for the card's next update (`settleKeepInView`,
 * called once the new card is on the screen), for a short while only.
 *
 * A measure belongs to the card it was taken in (`scope`): a card under a word sheet (the learning page) and the
 * card in the sheet never settle each other's measure. It is dropped as soon as the learner scrolls themselves
 * (wheel, touch, scrolling keys), and once its card has updated without anything moving (`token`: the entry the
 * click was made on; a new one means the change is on the screen).
 */

/** How long a measure waits for the card to update. */
const WAIT_MS = 2000;

interface Pending {
  el: HTMLElement;
  before: number;
  until: number;
  scope: HTMLElement | null;
  token: unknown;
  unbind: () => void;
}

let pending: Pending | null = null;

const SCROLL_KEYS = new Set(["PageUp", "PageDown", "Home", "End", "ArrowUp", "ArrowDown", " "]);

function scrollBy(el: HTMLElement, delta: number) {
  const sheet = el.closest<HTMLElement>(".sheet");
  if (sheet) sheet.scrollTop += delta;
  else window.scrollBy(0, delta);
}

function clear() {
  const p = pending;
  pending = null;
  p?.unbind();
}

/** The learner scrolls on their own: whatever was measured no longer says where they want to be. */
function bindIntent(el: HTMLElement): () => void {
  if (typeof window === "undefined") return () => {};
  const target: HTMLElement | Window = el.closest<HTMLElement>(".sheet") ?? window;
  const drop = () => clear();
  const onKey = (e: KeyboardEvent) => {
    if (!SCROLL_KEYS.has(e.key)) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    clear();
  };
  const opts: AddEventListenerOptions = { passive: true };
  target.addEventListener("wheel", drop, opts);
  target.addEventListener("touchmove", drop, opts);
  window.addEventListener("keydown", onKey);
  return () => {
    target.removeEventListener("wheel", drop, opts);
    target.removeEventListener("touchmove", drop, opts);
    window.removeEventListener("keydown", onKey);
  };
}

/**
 * Make up for how far the clicked element has moved since it was clicked, if it has; once done, nothing is left to do.
 * `scope`: the card that updated (another card's measure is left alone). `currentToken`: the entry it shows now.
 */
export function settleKeepInView(scope?: HTMLElement | null, currentToken?: unknown) {
  const p = pending;
  if (!p) return;
  if (scope && p.scope && scope !== p.scope) return;
  if (!p.el.isConnected || Date.now() > p.until) {
    clear();
    return;
  }
  const delta = p.el.getBoundingClientRect().top - p.before;
  if (Math.abs(delta) > 1) {
    clear();
    scrollBy(p.el, delta);
  } else if (p.token !== undefined && currentToken !== undefined && currentToken !== p.token) {
    // the changed card is on the screen and nothing above the click moved (an example added below it)
    clear();
  }
}

/**
 * Run `change`, then scroll by as much as `el` moved (in the next frame, or when the card updates later on).
 * `scope`: the card it belongs to (by default the `.entry` or `.sheet` around `el`); `token`: the entry shown when clicked.
 */
export function keepInView(el: HTMLElement, change: () => void, scope?: HTMLElement | null, token?: unknown) {
  clear();
  const before = el.getBoundingClientRect().top;
  const resolved = scope ?? el.closest<HTMLElement>(".entry") ?? el.closest<HTMLElement>(".sheet") ?? null;
  const mine: Pending = { el, before, until: Date.now() + WAIT_MS, scope: resolved, token, unbind: () => {} };
  pending = mine;
  mine.unbind = bindIntent(el);
  change();
  requestAnimationFrame(() => {
    if (pending === mine) settleKeepInView();
  });
}

/** A card going away drops its own measure (any measure without `scope`). */
export function cancelKeepInView(scope?: HTMLElement | null) {
  if (!pending) return;
  if (!scope || pending.scope === scope) clear();
}

/** For tests: forget a measure still waiting. */
export function resetKeepInView() {
  clear();
}
