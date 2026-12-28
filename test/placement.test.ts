// @vitest-environment jsdom
//
// 0.4.0 placement: the panel goes next to the highlight (below / above /
// right / left), over the EMPTIEST part when it cannot avoid it, and both the
// panel and the minimized bubble stay clear of the page's own floaters (the
// typical page chat button sits bottom-left, 24px up, 16-24px in).
import { afterEach, describe, expect, it } from "vitest";
import {
  boxesOverlap,
  collectFloaterBoxes,
  intersectArea,
  panelCanStay,
  placeBubble,
  placePanel,
  type Box,
} from "../src/client/placement.js";

const VP = { width: 1600, height: 1000 };
const PANEL = { width: 340, height: 544 };
const area = (b: Box) => b.width * b.height;
const panelBox = (p: { left: number; top: number }): Box => ({ left: p.left, top: p.top, ...PANEL });

describe("intersectArea / boxesOverlap", () => {
  it("measures overlap and treats touching edges as no overlap", () => {
    const a = { left: 0, top: 0, width: 10, height: 10 };
    expect(intersectArea(a, { left: 5, top: 5, width: 10, height: 10 })).toBe(25);
    expect(intersectArea(a, { left: 10, top: 0, width: 5, height: 5 })).toBe(0);
    expect(boxesOverlap(a, { left: 12, top: 0, width: 5, height: 5 }, 3)).toBe(true);
  });
});

describe("placePanel", () => {
  it("puts the panel BELOW a short target when there is room, aligned to its right edge", () => {
    const target = { left: 100, top: 40, width: 600, height: 80 };
    const p = placePanel({ viewport: VP, panel: PANEL, target });
    expect(p.side).toBe("below");
    expect(p.top).toBeGreaterThanOrEqual(target.top + target.height);
    expect(p.left + PANEL.width).toBe(target.left + target.width);
    expect(intersectArea(panelBox(p), target)).toBe(0);
  });

  it("goes ABOVE when there is no room below", () => {
    const target = { left: 100, top: 860, width: 600, height: 80 };
    const p = placePanel({ viewport: VP, panel: PANEL, target });
    expect(p.side).toBe("above");
    expect(p.top + PANEL.height).toBeLessThanOrEqual(target.top);
  });

  it("goes to the RIGHT of a tall narrow target before the left", () => {
    const target = { left: 500, top: 100, width: 300, height: 800 };
    const p = placePanel({ viewport: VP, panel: PANEL, target });
    expect(p.side).toBe("right");
    expect(p.left).toBeGreaterThanOrEqual(target.left + target.width);
  });

  it("goes LEFT when the right side has no room", () => {
    const target = { left: 1100, top: 100, width: 400, height: 800 };
    const p = placePanel({ viewport: VP, panel: PANEL, target });
    expect(p.side).toBe("left");
    expect(p.left + PANEL.width).toBeLessThanOrEqual(target.left);
  });

  it("over a full-width row whose content sits on the LEFT, overlaps the empty RIGHT part (Arty's case)", () => {
    const target = { left: 0, top: 200, width: 1600, height: 600 };
    const content: Box[] = [
      { left: 20, top: 220, width: 500, height: 40 },
      { left: 20, top: 300, width: 420, height: 300 },
      { left: 20, top: 640, width: 380, height: 120 },
    ];
    const p = placePanel({ viewport: VP, panel: PANEL, target, contentBoxes: content });
    expect(p.side).toBe("overlap");
    const covered = content.reduce((s, b) => s + intersectArea(panelBox(p), b), 0);
    expect(covered).toBe(0);
    expect(p.left).toBeGreaterThan(800); // right half
  });

  it("with content everywhere, picks the spot covering the LEAST of it", () => {
    const target = { left: 0, top: 0, width: 1600, height: 1000 };
    // Dense everywhere except a sparse column on the left.
    const content: Box[] = [{ left: 400, top: 0, width: 1200, height: 1000 }, { left: 0, top: 0, width: 400, height: 100 }];
    const p = placePanel({ viewport: VP, panel: PANEL, target, contentBoxes: content });
    const covered = content.reduce((s, b) => s + intersectArea(panelBox(p), b), 0);
    expect(covered).toBeLessThan(area(panelBox(p)) * 0.2);
  });

  it("skips a spot that would cover another floater when a clear one exists", () => {
    const target = { left: 100, top: 40, width: 600, height: 80 };
    const plain = placePanel({ viewport: VP, panel: PANEL, target });
    const blocker: Box = { left: plain.left, top: plain.top, width: 60, height: 60 };
    const p = placePanel({ viewport: VP, panel: PANEL, target, obstacles: [blocker] });
    expect(intersectArea(panelBox(p), blocker)).toBe(0);
    expect(intersectArea(panelBox(p), target)).toBe(0);
  });

  it("stays inside the viewport", () => {
    const target = { left: -50, top: -50, width: 100, height: 100 };
    const p = placePanel({ viewport: VP, panel: PANEL, target });
    expect(p.left).toBeGreaterThanOrEqual(16);
    expect(p.top).toBeGreaterThanOrEqual(16);
    expect(p.left + PANEL.width).toBeLessThanOrEqual(VP.width - 16);
  });
});

describe("panelCanStay (no hopping between items)", () => {
  const panel = { left: 1200, top: 100, ...PANEL };
  it("stays when it covers neither the new target nor a floater", () => {
    expect(panelCanStay(panel, { left: 0, top: 0, width: 500, height: 300 }, [], VP)).toBe(true);
  });
  it("moves when it now covers the target", () => {
    expect(panelCanStay(panel, { left: 1100, top: 200, width: 300, height: 100 }, [], VP)).toBe(false);
  });
  it("moves when it covers a floater", () => {
    expect(panelCanStay(panel, null, [{ left: 1250, top: 300, width: 40, height: 40 }], VP)).toBe(false);
  });
});

describe("placeBubble", () => {
  const vp = { width: 1440, height: 900 };
  it("docks bottom-left by default", () => {
    expect(placeBubble({ viewport: vp, size: 52 })).toEqual({ left: 24, top: 900 - 24 - 52 });
  });

  it("does not stack on a page chat button (fixed bottom-6 left-6, 56px)", () => {
    const chat: Box = { left: 24, top: 900 - 24 - 56, width: 56, height: 56 };
    const p = placeBubble({ viewport: vp, size: 52, obstacles: [chat] });
    expect(boxesOverlap({ left: p.left, top: p.top, width: 52, height: 52 }, chat)).toBe(false);
    // ...and stays near its corner rather than fleeing across the screen.
    expect(p.left).toBeLessThan(200);
    expect(p.top).toBeGreaterThan(700);
  });

  it("clears an open chat panel (400px wide, bottom-left) too", () => {
    const chat: Box = { left: 16, top: 900 - 24 - 56, width: 56, height: 56 };
    const chatPanel: Box = { left: 16, top: 300, width: 400, height: 520 };
    const p = placeBubble({ viewport: vp, size: 52, obstacles: [chat, chatPanel] });
    const b = { left: p.left, top: p.top, width: 52, height: 52 };
    expect(boxesOverlap(b, chat)).toBe(false);
    expect(boxesOverlap(b, chatPanel)).toBe(false);
  });
});

describe("collectFloaterBoxes", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  function fixedEl(id: string, box: Box, extra = ""): HTMLElement {
    const el = document.createElement("div");
    el.id = id;
    el.setAttribute("style", `position:fixed;${extra}`);
    el.getBoundingClientRect = () =>
      ({ ...box, right: box.left + box.width, bottom: box.top + box.height, x: box.left, y: box.top, toJSON() {} }) as DOMRect;
    document.body.appendChild(el);
    return el;
  }

  it("finds visible fixed floaters, skips the overlay's own chrome, hidden ones and full-screen backdrops", () => {
    fixedEl("chat", { left: 24, top: 690, width: 56, height: 56 });
    fixedEl("hidden", { left: 300, top: 300, width: 50, height: 50 }, "visibility:hidden");
    fixedEl("backdrop", { left: 0, top: 0, width: 1024, height: 768 });
    const own = fixedEl("own", { left: 600, top: 600, width: 50, height: 50 });
    own.className = "qar-theme qar-bubble";
    const boxes = collectFloaterBoxes(document);
    expect(boxes).toEqual([{ left: 24, top: 690, width: 56, height: 56 }]);
  });

  it("adds avoidSelectors matches even when they are not position:fixed, and survives a bad selector", () => {
    const el = document.createElement("button");
    el.setAttribute("data-testid", "chat-button");
    el.getBoundingClientRect = () =>
      ({ left: 16, top: 700, width: 56, height: 56, right: 72, bottom: 756, x: 16, y: 700, toJSON() {} }) as DOMRect;
    document.body.appendChild(el);
    const boxes = collectFloaterBoxes(document, ["[[bad", '[data-testid="chat-button"]']);
    expect(boxes).toEqual([{ left: 16, top: 700, width: 56, height: 56 }]);
  });
});
