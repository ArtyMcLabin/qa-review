"use client";

// PLACEMENT (0.4.0): where the review panel and the minimized bubble go.
//
// Two complaints from the same review session (Arty, 2026-12-28) drive this:
//  - the panel always spawned top-left, on top of whatever was highlighted,
//    even when everything of interest in the highlighted row sat on the left;
//  - the bubble docked bottom-left, exactly where the page's own chat button
//    lives, so the two floaters stacked on top of each other.
//
// The math is pure (boxes in, a position out) so it is unit-tested without a
// layout engine; the two DOM readers at the bottom only collect the boxes.

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface XYPos {
  left: number;
  top: number;
}

export function boxRight(b: Box): number {
  return b.left + b.width;
}
export function boxBottom(b: Box): number {
  return b.top + b.height;
}

/** Area of the intersection of two boxes (0 when they do not touch). */
export function intersectArea(a: Box, b: Box): number {
  const w = Math.min(boxRight(a), boxRight(b)) - Math.max(a.left, b.left);
  const h = Math.min(boxBottom(a), boxBottom(b)) - Math.max(a.top, b.top);
  return w > 0 && h > 0 ? w * h : 0;
}

/** Do two boxes overlap, treating `margin` px around `b` as part of it? */
export function boxesOverlap(a: Box, b: Box, margin = 0): boolean {
  return (
    intersectArea(a, {
      left: b.left - margin,
      top: b.top - margin,
      width: b.width + margin * 2,
      height: b.height + margin * 2,
    }) > 0
  );
}

const clamp = (v: number, lo: number, hi: number) => (hi < lo ? lo : Math.min(Math.max(v, lo), hi));

/* --------------------------------- panel ---------------------------------- */

export type PanelSide = "below" | "above" | "right" | "left" | "overlap";

export interface PanelPlacementInput {
  viewport: Viewport;
  panel: { width: number; height: number };
  /** The highlighted area (spotlight box, ring included). */
  target: Box;
  /**
   * Boxes of the visible content inside the target (text runs, images,
   * controls). Used only when the panel cannot avoid the target: it then sits
   * over the EMPTIEST part. Omitted = the whole target counts as content.
   */
  contentBoxes?: readonly Box[];
  /** Other floaters on the page (chat buttons, toasts) the panel should not cover. */
  obstacles?: readonly Box[];
  /** Distance kept from the viewport edges. Default 16. */
  margin?: number;
  /** Distance kept from the target. Default 12. */
  gap?: number;
  /** Grid step of the emptiest-spot search, px. Default 24. */
  step?: number;
}

export interface PanelPlacement extends XYPos {
  side: PanelSide;
}

function obstacleCost(p: Box, obstacles: readonly Box[]): number {
  let c = 0;
  for (const o of obstacles) c += intersectArea(p, o);
  return c;
}

/**
 * Place the panel next to the highlighted target.
 *
 * Order of preference (Arty: "display the pop-up lower than the highlighted
 * item, above it, or to the left or right of it", and "put it on the right
 * side"):
 *  1. no overlap with the target AND no other floater covered:
 *     below, above, right, left - below/above aligned to the target's right
 *     edge, so a full-width row gets the panel on the right;
 *  2. no overlap with the target, covering a floater as little as possible;
 *  3. otherwise the target must be overlapped: the grid position whose panel
 *     covers the LEAST content (density), ties going to the right-most, then
 *     to the one nearest the target's top.
 */
export function placePanel(input: PanelPlacementInput): PanelPlacement {
  const { viewport: vp, panel, target: t } = input;
  const margin = input.margin ?? 16;
  const gap = input.gap ?? 12;
  const step = Math.max(4, input.step ?? 24);
  const obstacles = input.obstacles ?? [];
  const w = panel.width;
  const h = panel.height;
  const minX = margin;
  const maxX = vp.width - margin - w;
  const minY = margin;
  const maxY = vp.height - margin - h;
  const cx = (x: number) => clamp(x, minX, maxX);
  const cy = (y: number) => clamp(y, minY, maxY);
  const fits = (x: number, y: number) =>
    x >= minX - 0.5 && x <= Math.max(minX, maxX) + 0.5 && y >= minY - 0.5 && y <= Math.max(minY, maxY) + 0.5;

  const xsVertical = [cx(boxRight(t) - w), cx(maxX), cx(t.left)];
  const ysSide = [cy(t.top), cy(t.top + t.height / 2 - h / 2), cy(maxY)];
  const candidates: Array<{ left: number; top: number; side: PanelSide }> = [];
  for (const x of xsVertical) candidates.push({ left: x, top: boxBottom(t) + gap, side: "below" });
  for (const x of xsVertical) candidates.push({ left: x, top: t.top - gap - h, side: "above" });
  for (const y of ysSide) candidates.push({ left: boxRight(t) + gap, top: y, side: "right" });
  for (const y of ysSide) candidates.push({ left: t.left - gap - w, top: y, side: "left" });

  const clear = candidates.filter(
    (c) =>
      fits(c.left, c.top) && intersectArea({ left: c.left, top: c.top, width: w, height: h }, t) === 0,
  );
  const free = clear.find((c) => obstacleCost({ left: c.left, top: c.top, width: w, height: h }, obstacles) === 0);
  if (free) return free;
  if (clear.length) {
    let best = clear[0];
    let bestCost = Infinity;
    for (const c of clear) {
      const cost = obstacleCost({ left: c.left, top: c.top, width: w, height: h }, obstacles);
      if (cost < bestCost) {
        best = c;
        bestCost = cost;
      }
    }
    return best;
  }

  // Tier 3: overlap is unavoidable - sit over the emptiest part of the target.
  const content = input.contentBoxes && input.contentBoxes.length ? input.contentBoxes : [t];
  const xs = gridValues(minX, maxX, step);
  const ys = gridValues(minY, maxY, step);
  let best: PanelPlacement = { left: cx(maxX), top: cy(t.top), side: "overlap" };
  let bestKey: [number, number, number] | null = null;
  for (const x of xs) {
    for (const y of ys) {
      const p = { left: x, top: y, width: w, height: h };
      let density = 0;
      for (const b of content) density += intersectArea(p, b);
      // A covered floater weighs more than covered page content of equal area.
      const cost = Math.round(density + obstacleCost(p, obstacles) * 4);
      const key: [number, number, number] = [cost, -x, Math.abs(y - t.top)];
      if (!bestKey || lexLess(key, bestKey)) {
        bestKey = key;
        best = { left: x, top: y, side: "overlap" };
      }
    }
  }
  return best;
}

function gridValues(lo: number, hi: number, step: number): number[] {
  if (hi <= lo) return [lo];
  const out: number[] = [];
  for (let v = lo; v < hi; v += step) out.push(v);
  out.push(hi);
  return out;
}

function lexLess(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] < b[i];
  }
  return false;
}

/**
 * Should a panel already on screen stay where it is for the next item?
 * Yes when it still covers neither the new target nor a floater: a panel that
 * hops on every item is a moving click target (Arty: spam-clicking the arrow
 * "may mistakenly press a different button even though the mouse cursor is
 * not moving").
 */
export function panelCanStay(current: Box, target: Box | null, obstacles: readonly Box[], viewport: Viewport): boolean {
  if (current.left < 0 || current.top < 0) return false;
  if (boxRight(current) > viewport.width || boxBottom(current) > viewport.height) return false;
  if (target && intersectArea(current, target) > 0) return false;
  return obstacleCost(current, obstacles) === 0;
}

/* --------------------------------- bubble --------------------------------- */

export interface BubblePlacementInput {
  viewport: Viewport;
  /** Bubble diameter, px. */
  size: number;
  /** Floaters to stay clear of. */
  obstacles?: readonly Box[];
  /** Distance from the viewport edges for the corner positions. Default 24. */
  margin?: number;
  /** Clearance kept from an obstacle. Default 12. */
  gap?: number;
}

/**
 * Where the minimized bubble docks: bottom-left by default (0.3.6), unless
 * another floater already sits there - then the closest free spot next to it
 * (above or to its right), then the other corners.
 */
export function placeBubble(input: BubblePlacementInput): XYPos {
  const { viewport: vp, size } = input;
  const margin = input.margin ?? 24;
  const gap = input.gap ?? 12;
  const obstacles = input.obstacles ?? [];
  const preferred: XYPos = { left: margin, top: vp.height - margin - size };
  const candidates: XYPos[] = [preferred];
  for (const o of obstacles) {
    candidates.push({ left: boxRight(o) + gap, top: preferred.top }); // right of it, same baseline
    candidates.push({ left: preferred.left, top: o.top - gap - size }); // above it, same column
    candidates.push({ left: o.left + (o.width - size) / 2, top: o.top - gap - size }); // centred above it
  }
  candidates.push(
    { left: vp.width - margin - size, top: vp.height - margin - size },
    { left: margin, top: margin },
    { left: vp.width - margin - size, top: margin },
  );
  const inView = (c: XYPos) =>
    c.left >= 4 && c.top >= 4 && c.left + size <= vp.width - 4 && c.top + size <= vp.height - 4;
  const clearOf = (c: XYPos) =>
    obstacles.every((o) => !boxesOverlap({ left: c.left, top: c.top, width: size, height: size }, o, gap / 2));
  let best: XYPos | null = null;
  let bestD = Infinity;
  for (const c of candidates) {
    if (!inView(c) || !clearOf(c)) continue;
    const d = Math.hypot(c.left - preferred.left, c.top - preferred.top);
    if (d < bestD) {
      best = c;
      bestD = d;
    }
  }
  return best ?? preferred;
}

/* ------------------------------- DOM readers ------------------------------ */

const OWN_CHROME = ".qar-theme";

function isVisible(cs: CSSStyleDeclaration): boolean {
  return cs.display !== "none" && cs.visibility !== "hidden" && parseFloat(cs.opacity || "1") > 0.05;
}

function toBox(r: DOMRect | { left: number; top: number; width: number; height: number }): Box {
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

/**
 * Boxes of the other floaters on the page: every element matching one of
 * `avoidSelectors`, plus every visible `position: fixed` element found by a
 * bounded scan. The overlay's own chrome is skipped, and so is anything
 * covering more than 40% of the viewport (a backdrop or an app shell is not a
 * floater). Bounded at `limit` elements so a huge page cannot stall a click.
 */
export function collectFloaterBoxes(
  doc: Document,
  avoidSelectors: readonly string[] = [],
  limit = 4000,
): Box[] {
  const win = doc.defaultView;
  if (!win || !doc.body) return [];
  const vw = win.innerWidth;
  const vh = win.innerHeight;
  const out: Box[] = [];
  const seen = new Set<Element>();
  const push = (el: Element) => {
    if (seen.has(el)) return;
    seen.add(el);
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return;
    if (r.right <= 0 || r.bottom <= 0 || r.left >= vw || r.top >= vh) return;
    out.push(toBox(r));
  };

  for (const sel of avoidSelectors) {
    let found: NodeListOf<Element> | null = null;
    try {
      found = doc.querySelectorAll(sel);
    } catch {
      continue; // a malformed selector from the consumer must not break placement
    }
    found.forEach((el) => {
      if (el.closest(OWN_CHROME)) return;
      if (!isVisible(win.getComputedStyle(el))) return;
      push(el);
    });
  }

  const walker = doc.createTreeWalker(doc.body, 1 /* NodeFilter.SHOW_ELEMENT */);
  let n = 0;
  let node = walker.nextNode() as Element | null;
  while (node && n < limit) {
    n++;
    const el = node;
    let skipSubtree = false;
    if (el.classList.contains("qar-theme")) {
      skipSubtree = true;
    } else {
      const cs = win.getComputedStyle(el);
      if (cs.display === "none") skipSubtree = true;
      else if (cs.position === "fixed") {
        skipSubtree = true; // its children sit inside its box anyway
        const r = el.getBoundingClientRect();
        if (isVisible(cs) && r.width * r.height <= vw * vh * 0.4) push(el);
      }
    }
    node = (skipSubtree ? nextSkippingChildren(walker) : walker.nextNode()) as Element | null;
  }
  return out;
}

function nextSkippingChildren(walker: TreeWalker): Node | null {
  let s = walker.nextSibling();
  while (!s) {
    const p = walker.parentNode();
    if (!p) return null;
    s = walker.nextSibling();
  }
  return s;
}

const LEAF_TAGS = new Set(["IMG", "SVG", "VIDEO", "CANVAS", "INPUT", "SELECT", "TEXTAREA", "BUTTON", "IFRAME", "PICTURE"]);

/**
 * Boxes of the visible content inside `root`: text runs (per line where the
 * engine supports Range rects, else the text's parent element) and replaced
 * or control elements. This is the "density" map the panel uses to pick the
 * emptiest part of a wide highlighted element.
 */
export function collectContentBoxes(root: Element, limit = 400): Box[] {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  if (!win) return [];
  const out: Box[] = [];
  const visit = (el: Element): void => {
    if (out.length >= limit) return;
    const cs = win.getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden") return;
    if (LEAF_TAGS.has(el.tagName.toUpperCase())) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push(toBox(r));
      return;
    }
    for (const child of Array.from(el.childNodes)) {
      if (out.length >= limit) return;
      if (child.nodeType === 3) {
        if (!child.textContent || !child.textContent.trim()) continue;
        const rects = textRects(doc, child);
        if (rects) out.push(...rects);
        else {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) out.push(toBox(r));
        }
      } else if (child.nodeType === 1) visit(child as Element);
    }
  };
  visit(root);
  return out;
}

function textRects(doc: Document, text: Node): Box[] | null {
  try {
    const range = doc.createRange();
    range.selectNodeContents(text);
    if (typeof range.getClientRects !== "function") return null;
    const list = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0);
    return list.length ? list.map(toBox) : null;
  } catch {
    return null;
  }
}
