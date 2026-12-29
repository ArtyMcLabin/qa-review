"use client";

// POP-OUT PANEL (0.3.14): the review card moves into its own browser window,
// placed on the reviewer's OTHER screen by default, while the spotlight and
// highlights stay on the page under review.
//
// Placement has two layers:
//  1. Synchronous guess at click time (window.open must run inside the click,
//     or the popup blocker eats it): just past the right edge of the current
//     browser window - on an extended desktop that is the neighbouring screen.
//  2. Async correction via the Window Management API (Chromium,
//     window.getScreenDetails). With permission we know every screen and move
//     the window onto one that is not the current one. No API / permission
//     denied = the guess stands; the window still opens.
//
// ORDER MATTERS (0.4.1): the screen request must START BEFORE window.open.
// window.open uses up the click's user activation, and without it the browser
// refuses to show its permission prompt (NotAllowedError: "Transient activation
// is required to request permission"). 0.3.14 asked afterwards, so the prompt
// never appeared and the window never left the current screen.

export const POPOUT_WINDOW_NAME = "qa-review-panel";
export const POPOUT_WIDTH = 380;
export const POPOUT_HEIGHT = 640;
/** sessionStorage key: "the reviewer wants the panel popped out" (survives journey page hops). */
export const POPOUT_PREF_KEY = "qa-review:popout";

export interface ScreenBox {
  availLeft: number;
  availTop: number;
  availWidth: number;
  availHeight: number;
}

export interface Placement {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Centre a window of the given size inside a screen's available area. */
export function placeOnScreen(s: ScreenBox, width = POPOUT_WIDTH, height = POPOUT_HEIGHT): Placement {
  const w = Math.min(width, s.availWidth);
  const h = Math.min(height, s.availHeight);
  return {
    left: Math.round(s.availLeft + (s.availWidth - w) / 2),
    top: Math.round(s.availTop + (s.availHeight - h) / 2),
    width: w,
    height: h,
  };
}

/**
 * Pick the screen to pop out onto: the first screen that is not the current
 * one, preferring non-primary when the current screen IS primary. Null when
 * there is only one screen (caller then keeps the current-screen placement).
 */
export function pickOtherScreen<T extends ScreenBox & { isPrimary?: boolean }>(
  screens: readonly T[],
  current: T | ScreenBox | null | undefined,
): T | null {
  if (!screens.length) return null;
  const same = (a: ScreenBox, b: ScreenBox) =>
    a.availLeft === b.availLeft &&
    a.availTop === b.availTop &&
    a.availWidth === b.availWidth &&
    a.availHeight === b.availHeight;
  const others = current ? screens.filter((s) => !same(s, current)) : screens.filter((s) => !s.isPrimary);
  if (!others.length) return null;
  return others.find((s) => !s.isPrimary) ?? others[0];
}

/**
 * Synchronous best guess, no permissions: right of the current browser
 * window. On a single screen the browser clamps it back on-screen, which is
 * still a usable separate window.
 */
export function guessPlacement(win: {
  screenX: number;
  screenY: number;
  outerWidth: number;
}): Placement {
  return { left: win.screenX + win.outerWidth + 40, top: win.screenY + 40, width: POPOUT_WIDTH, height: POPOUT_HEIGHT };
}

export function featuresFor(p: Placement): string {
  return `popup=yes,width=${p.width},height=${p.height},left=${p.left},top=${p.top}`;
}

export interface ScreenDetailsLike {
  screens: readonly (ScreenBox & { isPrimary?: boolean })[];
  currentScreen: ScreenBox;
}

/**
 * Ask the browser for every screen. Call it inside the click and BEFORE
 * window.open (see the header). Never rejects: null = no API, or refused.
 */
export function requestScreens(opener: Window = window): Promise<ScreenDetailsLike | null> {
  const getDetails = (opener as unknown as { getScreenDetails?: () => Promise<ScreenDetailsLike> }).getScreenDetails;
  if (typeof getDetails !== "function") return Promise.resolve(null);
  try {
    return getDetails.call(opener).catch(() => null);
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * "moved" = it is on another screen now; "single" = there is no other screen;
 * "refused" = there is one, but the browser did not let us use it (the panel
 * then says how to allow it); "closed" = the window went away meanwhile.
 */
export type PopoutPlacementResult = "moved" | "single" | "refused" | "closed";

/** Move an open pop-out onto another screen once the browser tells us the screens. */
export async function moveToOtherScreen(
  popup: Window,
  screens: Promise<ScreenDetailsLike | null>,
  opener: Window = window,
): Promise<PopoutPlacementResult> {
  const details = await screens;
  if (popup.closed) return "closed";
  if (!details) {
    // `isExtended` needs no permission: more than one screen is connected.
    return (opener.screen as Screen & { isExtended?: boolean }).isExtended ? "refused" : "single";
  }
  const target = pickOtherScreen(details.screens, details.currentScreen);
  if (!target) return "single";
  const p = placeOnScreen(target);
  try {
    popup.moveTo(p.left, p.top);
    popup.resizeTo(p.width, p.height);
  } catch {
    return "refused";
  }
  return "moved";
}

/**
 * Open (or re-attach to) the pop-out window and prepare its document: title,
 * dark background, a clean body to portal into. Returns null when the popup
 * blocker refused it.
 */
export function openPopoutWindow(opener: Window = window, reattachOnly = false): Window | null {
  let popup: Window | null = null;
  try {
    popup = reattachOnly
      ? // Empty URL + known name = reuse the window a previous page opened,
        // without navigating it (journey page hops keep the same window).
        opener.open("", POPOUT_WINDOW_NAME)
      : opener.open("", POPOUT_WINDOW_NAME, featuresFor(guessPlacement(opener)));
  } catch {
    popup = null;
  }
  if (!popup) return null;
  const d = popup.document;
  // A re-attach that created a brand-new blank window means there was no
  // previous pop-out (it was closed); a full-size stray window would be worse
  // than docking, so close it and report "not attached".
  if (reattachOnly && !d.getElementById("qar-popout-root")) {
    const fresh = d.body && d.body.childElementCount === 0 && !d.title;
    if (fresh && popup.innerWidth > POPOUT_WIDTH * 2) {
      popup.close();
      return null;
    }
  }
  d.title = "QA review";
  if (d.body) {
    d.body.innerHTML = "";
    d.body.style.margin = "0";
    d.body.style.background = "#10121c";
    const root = d.createElement("div");
    root.id = "qar-popout-root";
    d.body.appendChild(root);
  }
  return popup;
}

const MIRROR_ATTR = "data-qar-mirrored";

/**
 * Give the pop-out window the host page's look (0.4.0). Arty, 2026-12-28: the
 * pop-out "is lacking the CSS styling or something. It looks like an
 * old-school website instead of using the same design." The overlay's own
 * stylesheet was there; what was missing is everything the in-page panel
 * INHERITS from the page - its font (a blank window defaults to a serif), the
 * page's resets, @font-face rules, and the theme variables set on <html>.
 *
 * So: copy every stylesheet of the host (link + style, absolute URLs), the
 * <html>/<body> classes and inline style (theme vars, dark mode, next/font
 * classes), and pin the computed font, colour and size on the pop-out body as
 * a floor. Idempotent: earlier copies are replaced, not stacked.
 */
export function mirrorHostStyles(target: Document, host: Document): void {
  try {
    target.querySelectorAll(`[${MIRROR_ATTR}]`).forEach((n) => n.remove());
    const head = target.head;
    if (!head) return;
    host.querySelectorAll('link[rel~="stylesheet"], style').forEach((node) => {
      if (node.id === "qa-review-styles") return; // ensureQAStyles injects ours
      const clone = target.importNode(node, true) as HTMLElement;
      if (node.tagName === "LINK") {
        const href = (node as HTMLLinkElement).href;
        if (href) clone.setAttribute("href", href);
      }
      clone.setAttribute(MIRROR_ATTR, "");
      head.appendChild(clone);
    });

    const hostHtml = host.documentElement;
    const html = target.documentElement;
    if (hostHtml.className) html.className = hostHtml.className;
    const htmlStyle = hostHtml.getAttribute("style");
    if (htmlStyle) html.setAttribute("style", htmlStyle);
    for (const a of ["lang", "dir", "data-theme"]) {
      const v = hostHtml.getAttribute(a);
      if (v) html.setAttribute(a, v);
    }

    const body = target.body;
    const hostBody = host.body;
    if (body && hostBody) {
      if (hostBody.className) body.className = hostBody.className;
      const cs = host.defaultView?.getComputedStyle(hostBody);
      if (cs) {
        if (cs.fontFamily) body.style.fontFamily = cs.fontFamily;
        if (cs.fontSize) body.style.fontSize = cs.fontSize;
        if (cs.lineHeight) body.style.lineHeight = cs.lineHeight;
        if (cs.color) body.style.color = cs.color;
        const smoothing = cs.getPropertyValue("-webkit-font-smoothing");
        if (smoothing) body.style.setProperty("-webkit-font-smoothing", smoothing);
      }
      const scheme = host.defaultView?.getComputedStyle(hostHtml).colorScheme;
      if (scheme) html.style.colorScheme = scheme;
      // Ours wins over any page background the copied classes bring along.
      body.style.margin = "0";
      body.style.background = "#10121c";
    }
  } catch {
    /* a cross-origin stylesheet or a closed window: the panel still works unstyled-by-page */
  }
}

export function readPopoutPref(): boolean {
  try {
    return typeof sessionStorage !== "undefined" && sessionStorage.getItem(POPOUT_PREF_KEY) === "1";
  } catch {
    return false;
  }
}

export function writePopoutPref(on: boolean): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (on) sessionStorage.setItem(POPOUT_PREF_KEY, "1");
    else sessionStorage.removeItem(POPOUT_PREF_KEY);
  } catch {
    /* storage blocked: preference just does not survive the page hop */
  }
}
