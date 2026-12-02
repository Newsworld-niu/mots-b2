/**
 * Keep what was clicked where it was on the screen while the card around it changes (lines added or taken off
 * above it): the sheet holding it, or the page, scrolls by as much as it moved.
 *
 * The change usually shows in the next frame. When the card has to load again first (its chunk was pushed out of
 * the cache), the next frame shows no move yet: the measure waits for the card's next update (`settleKeepInView`,
 * called once the new card is on the screen), for a short while only.
 */

/** How long a measure waits for the card to update. */
const WAIT_MS = 2000;

let pending: { el: HTMLElement; before: number; until: number } | null = null;

function scrollBy(el: HTMLElement, delta: number) {
  const sheet = el.closest<HTMLElement>(".sheet");
  if (sheet) sheet.scrollTop += delta;
  else window.scrollBy(0, delta);
}

/** Make up for how far the clicked element has moved since it was clicked, if it has; once done, nothing is left to do. */
export function settleKeepInView() {
  const p = pending;
  if (!p) return;
  if (!p.el.isConnected || Date.now() > p.until) {
    pending = null;
    return;
  }
  const delta = p.el.getBoundingClientRect().top - p.before;
  if (Math.abs(delta) > 1) {
    pending = null;
    scrollBy(p.el, delta);
  }
}

/**
 * Run `change`, then scroll by as much as `el` moved (in the next frame, or when the card updates later on).
 */
export function keepInView(el: HTMLElement, change: () => void) {
  const before = el.getBoundingClientRect().top;
  pending = { el, before, until: Date.now() + WAIT_MS };
  const mine = pending;
  change();
  requestAnimationFrame(() => {
    if (pending === mine) settleKeepInView();
  });
}

/** For tests: forget a measure still waiting. */
export function resetKeepInView() {
  pending = null;
}
