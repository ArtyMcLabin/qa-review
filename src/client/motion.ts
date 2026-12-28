"use client";

// MINIMIZE / RESTORE MOTION (0.4.0). Arty, 2026-12-28: "minimizing ... doesn't
// show an animation of where it minimizes so I need to be searching for the
// button for it." A ghost outline flies from the panel's box into the bubble
// (and back on restore). With prefers-reduced-motion the ghost is skipped and
// the bubble pulses once instead - it still says "I am here".

import type { Box } from "./placement.js";

export const FLY_DURATION_MS = 320;

export function prefersReducedMotion(win: Window | null | undefined): boolean {
  try {
    return !!win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Keyframes moving a fixed box from `from` to `to` (left/top/size, radius morph). */
export function flyKeyframes(from: Box, to: Box, toRound: boolean): Keyframe[] {
  return [
    {
      left: `${from.left}px`,
      top: `${from.top}px`,
      width: `${from.width}px`,
      height: `${from.height}px`,
      borderRadius: toRound ? "12px" : "9999px",
      opacity: 0.9,
    },
    {
      left: `${to.left}px`,
      top: `${to.top}px`,
      width: `${to.width}px`,
      height: `${to.height}px`,
      borderRadius: toRound ? "9999px" : "12px",
      opacity: 0.35,
    },
  ];
}

/**
 * Fly a ghost outline from `from` to `to` in `doc`. Returns true when an
 * animation ran (false when the engine has no Web Animations support).
 */
export function flyGhost(doc: Document, from: Box, to: Box, toRound: boolean): boolean {
  const ghost = doc.createElement("div");
  ghost.className = "qar-theme qar-fly-ghost";
  ghost.setAttribute("aria-hidden", "true");
  doc.body.appendChild(ghost);
  if (typeof ghost.animate !== "function") {
    ghost.remove();
    return false;
  }
  const anim = ghost.animate(flyKeyframes(from, to, toRound), {
    duration: FLY_DURATION_MS,
    easing: "cubic-bezier(.2,.7,.2,1)",
    fill: "forwards",
  });
  const done = () => ghost.remove();
  anim.onfinish = done;
  anim.oncancel = done;
  return true;
}

/** Restart the one-shot pulse on the bubble (CSS class driven). */
export function pulse(el: HTMLElement): void {
  el.classList.remove("qar-pulse");
  void el.offsetWidth; // restart the CSS animation
  el.classList.add("qar-pulse");
  const view = el.ownerDocument.defaultView;
  view?.setTimeout(() => el.classList.remove("qar-pulse"), 1300);
}
