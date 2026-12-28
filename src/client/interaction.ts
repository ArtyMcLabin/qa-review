"use client";

// Pointer / keyboard / tooltip decisions for the overlay (0.4.0). Each rule is a
// pure function over plain facts, with a thin DOM reader beside it, so the
// judgement is unit-tested and the reader stays trivial.

import type { Box } from "./placement.js";

/* --------------------------- outside click (item 1) ----------------------- */

export interface OutsidePointerFacts {
  /** Mouse button (0 = primary). Ignored for touch/pen. */
  button: number;
  pointerType: string;
  /** The pointer landed on the overlay's own chrome (panel, menus, bubble). */
  insideChrome: boolean;
  /** The pointer landed on (or inside) the highlighted element. */
  insideHighlightElement: boolean;
  /** Pointer position, viewport px. */
  x: number;
  y: number;
  /** The spotlight box (ring included), or null for a task item. */
  highlight: Box | null;
  /** Page content width/height (excludes the page scrollbars). */
  contentWidth: number;
  contentHeight: number;
}

/**
 * "pass" = let the click through to the page; "minimize" = swallow it and
 * collapse the panel to its bubble.
 *
 * Arty, 2026-12-28: "clicking outside the highlighted area and outside the
 * pop-up at the same time should just trigger minimization ... and should not
 * go through. It should treat it as an overlay in this sense." Clicks inside
 * the highlight still go through (that is the thing under review), as do
 * secondary buttons and the page's own scrollbars.
 */
export function classifyOutsidePointer(f: OutsidePointerFacts): "pass" | "minimize" {
  if (f.pointerType === "mouse" && f.button !== 0) return "pass";
  if (f.insideChrome || f.insideHighlightElement) return "pass";
  // On the page scrollbar (a zero size means "unknown", never "everything").
  if ((f.contentWidth > 0 && f.x >= f.contentWidth) || (f.contentHeight > 0 && f.y >= f.contentHeight)) return "pass";
  const h = f.highlight;
  if (h && f.x >= h.left && f.x <= h.left + h.width && f.y >= h.top && f.y <= h.top + h.height) return "pass";
  return "minimize";
}

/** Is this node part of the overlay's own UI (any document)? */
export function isOverlayChrome(node: Node | null): boolean {
  const el = node && (node.nodeType === 1 ? (node as Element) : node.parentElement);
  return !!el?.closest(".qar-theme");
}

/* ------------------------------ drag (item 9) ----------------------------- */

const INTERACTIVE =
  'button, a, input, textarea, select, label, summary, option, [contenteditable]:not([contenteditable="false"]), [role="button"], [role="menuitem"], [role="menu"], [role="link"], [role="checkbox"], [role="radio"]';

export interface DragStartFacts {
  /** The pointer is on a button, link, field or other control. */
  interactive: boolean;
  /** The pointer is inside the header bar (draggable everywhere but controls). */
  inHeader: boolean;
  /** The pointer is over actual text. */
  overText: boolean;
  /** The pointer is on an element's scrollbar. */
  overScrollbar: boolean;
  pointerType: string;
}

/**
 * Can a drag of the panel start here? Arty, 2026-12-28: drag "not only from
 * the top of it but also from the middle of it ... If it's just an empty area
 * (not text, a button, or an input field), I should be able to drag through it
 * as well." The header stays draggable over its text too (it always was).
 * Touch drags stay header-only so a finger can still scroll the card body.
 */
export function canStartPanelDrag(f: DragStartFacts): boolean {
  if (f.interactive || f.overScrollbar) return false;
  if (f.inHeader) return true;
  if (f.pointerType === "touch") return false;
  return !f.overText;
}

/** Read the drag facts for a pointerdown at (x, y) on `target`. */
export function dragFactsFor(target: Element, x: number, y: number, pointerType: string): DragStartFacts {
  const interactive = !!target.closest(INTERACTIVE);
  const inHeader = !!target.closest(".qar-card-header");
  return {
    interactive,
    inHeader,
    overText: pointIsOverOwnText(target, x, y),
    overScrollbar: pointIsOverScrollbar(target, x, y),
    pointerType,
  };
}

function pointIsOverOwnText(el: Element, x: number, y: number): boolean {
  const texts = Array.from(el.childNodes).filter((n) => n.nodeType === 3 && n.textContent?.trim());
  if (!texts.length) return false;
  const doc = el.ownerDocument;
  for (const t of texts) {
    try {
      const range = doc.createRange();
      range.selectNodeContents(t);
      if (typeof range.getClientRects !== "function") return true; // cannot measure: assume text
      const rects = Array.from(range.getClientRects());
      if (!rects.length) return true;
      if (rects.some((r) => x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

function pointIsOverScrollbar(el: Element, x: number, y: number): boolean {
  const h = el as HTMLElement;
  if (typeof h.clientWidth !== "number" || !h.getBoundingClientRect) return false;
  const scrollsY = h.scrollHeight > h.clientHeight && h.clientHeight > 0;
  const scrollsX = h.scrollWidth > h.clientWidth && h.clientWidth > 0;
  if (!scrollsY && !scrollsX) return false;
  const r = h.getBoundingClientRect();
  const inner = x - r.left - (h.clientLeft || 0);
  const innerY = y - r.top - (h.clientTop || 0);
  return (scrollsY && inner >= h.clientWidth) || (scrollsX && innerY >= h.clientHeight);
}

/* --------------------------- arrow keys (item 8) -------------------------- */

export interface ArrowKeyFacts {
  key: string;
  /** Focus is in a text field (input, textarea, select, contenteditable). */
  inField: boolean;
  /** The field's current text (only consulted when inField). */
  fieldValue: string;
  /** Any of Alt / Ctrl / Meta / Shift held. */
  modified: boolean;
  /** An IME composition is in progress. */
  isComposing: boolean;
}

/**
 * Which way (if any) an arrow key navigates the review. Arty, 2026-12-28:
 * "pressing left and right should also work if I'm in the input field, unless
 * there is something written in it." With text the caret moves as usual.
 * Modified arrows never navigate (Alt+Left is the browser's Back).
 */
export function arrowNavigation(f: ArrowKeyFacts): "prev" | "next" | null {
  if (f.key !== "ArrowLeft" && f.key !== "ArrowRight") return null;
  if (f.modified || f.isComposing) return null;
  if (f.inField && f.fieldValue !== "") return null;
  return f.key === "ArrowLeft" ? "prev" : "next";
}

/** Is `el` a text-entry field? tagName, not instanceof: the pop-out is another realm. */
export function isTextField(el: Element | null): boolean {
  if (!el) return false;
  const tag = el.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
  return (el as HTMLElement).isContentEditable === true;
}

/** Current text of a field (value for form controls, text for contenteditable). */
export function fieldText(el: Element): string {
  const v = (el as HTMLInputElement).value;
  if (typeof v === "string") return v;
  return el.textContent ?? "";
}

/* ----------------------------- tooltips (item 3) -------------------------- */

export interface TooltipPlacement {
  vertical: "above" | "below";
  align: "center" | "start" | "end";
}

/** Rough size of a tooltip bubble for `text` (max-width 230px, 11px font). */
export function estimateTooltipSize(text: string): { width: number; height: number } {
  const len = text.length;
  const width = Math.min(230, len * 6 + 18);
  const lines = Math.max(1, Math.ceil((len * 6) / 214));
  return { width, height: lines * 15 + 10 };
}

/**
 * Keep a tooltip inside its window. Arty, 2026-12-28: "the tooltips on the top
 * buttons are clipped by the top screen edge, so they bleed out and are
 * unreadable". Near the top it flips below the control; near a side it anchors
 * to the control's edge instead of centring.
 */
export function tooltipPlacement(
  anchor: Box,
  viewport: { width: number; height: number },
  size: { width: number; height: number },
  gap = 6,
): TooltipPlacement {
  const vertical = anchor.top - gap - size.height >= 2 ? "above" : "below";
  const cx = anchor.left + anchor.width / 2;
  let align: TooltipPlacement["align"] = "center";
  if (cx - size.width / 2 < 4) align = "start";
  else if (cx + size.width / 2 > viewport.width - 4) align = "end";
  return { vertical, align };
}
