// 0.4.0 pure decisions: outside-click classification, drag-start areas,
// arrow keys from an (empty) field, tooltip edge flipping, jump history and
// the two NOT-ALTERED states.
import { describe, expect, it } from "vitest";
import {
  arrowNavigation,
  canStartPanelDrag,
  classifyOutsidePointer,
  estimateTooltipSize,
  tooltipPlacement,
  type OutsidePointerFacts,
} from "../src/client/interaction.js";
import { applyJump, jumpMenuOptions, type JumpState } from "../src/client/jump.js";
import { notAlteredState, type NotAlteredFacts } from "../src/client/alteration.js";

describe("classifyOutsidePointer", () => {
  const base: OutsidePointerFacts = {
    button: 0,
    pointerType: "mouse",
    insideChrome: false,
    insideHighlightElement: false,
    x: 900,
    y: 500,
    highlight: { left: 100, top: 100, width: 300, height: 200 },
    contentWidth: 1585,
    contentHeight: 1000,
  };
  it("a click outside highlight and panel minimizes", () => {
    expect(classifyOutsidePointer(base)).toBe("minimize");
  });
  it("clicks inside the highlight (element or its ring box) go through", () => {
    expect(classifyOutsidePointer({ ...base, insideHighlightElement: true })).toBe("pass");
    expect(classifyOutsidePointer({ ...base, x: 150, y: 150 })).toBe("pass");
  });
  it("clicks on the panel / bubble / menus go through", () => {
    expect(classifyOutsidePointer({ ...base, insideChrome: true })).toBe("pass");
  });
  it("secondary mouse buttons and the page scrollbar go through", () => {
    expect(classifyOutsidePointer({ ...base, button: 2 })).toBe("pass");
    expect(classifyOutsidePointer({ ...base, x: 1590 })).toBe("pass");
  });
  it("a task item (no highlight) treats the whole page as outside; touch counts", () => {
    expect(classifyOutsidePointer({ ...base, highlight: null, pointerType: "touch", button: -1 })).toBe("minimize");
  });
});

describe("canStartPanelDrag", () => {
  const f = { interactive: false, inHeader: false, overText: false, overScrollbar: false, pointerType: "mouse" };
  it("drags from an empty area of the body", () => {
    expect(canStartPanelDrag(f)).toBe(true);
  });
  it("never from text, controls or a scrollbar", () => {
    expect(canStartPanelDrag({ ...f, overText: true })).toBe(false);
    expect(canStartPanelDrag({ ...f, interactive: true })).toBe(false);
    expect(canStartPanelDrag({ ...f, overScrollbar: true })).toBe(false);
  });
  it("the header stays draggable over its own text, but not over its buttons", () => {
    expect(canStartPanelDrag({ ...f, inHeader: true, overText: true })).toBe(true);
    expect(canStartPanelDrag({ ...f, inHeader: true, interactive: true })).toBe(false);
  });
  it("touch drags stay header-only so a finger can still scroll the body", () => {
    expect(canStartPanelDrag({ ...f, pointerType: "touch" })).toBe(false);
    expect(canStartPanelDrag({ ...f, pointerType: "touch", inHeader: true })).toBe(true);
  });
});

describe("arrowNavigation", () => {
  const k = { inField: false, fieldValue: "", modified: false, isComposing: false };
  it("arrows navigate outside fields", () => {
    expect(arrowNavigation({ ...k, key: "ArrowLeft" })).toBe("prev");
    expect(arrowNavigation({ ...k, key: "ArrowRight" })).toBe("next");
  });
  it("arrows navigate from an EMPTY note field", () => {
    expect(arrowNavigation({ ...k, key: "ArrowRight", inField: true, fieldValue: "" })).toBe("next");
  });
  it("with text in the field they move the caret instead", () => {
    expect(arrowNavigation({ ...k, key: "ArrowRight", inField: true, fieldValue: "x" })).toBeNull();
    expect(arrowNavigation({ ...k, key: "ArrowLeft", inField: true, fieldValue: " " })).toBeNull();
  });
  it("modified arrows, IME composition and other keys never navigate", () => {
    expect(arrowNavigation({ ...k, key: "ArrowLeft", modified: true })).toBeNull();
    expect(arrowNavigation({ ...k, key: "ArrowLeft", isComposing: true })).toBeNull();
    expect(arrowNavigation({ ...k, key: "a" })).toBeNull();
  });
});

describe("tooltipPlacement", () => {
  const vp = { width: 380, height: 640 };
  const size = estimateTooltipSize("Pop out: move the panel to its own window, on your other screen");
  it("flips BELOW a control near the top edge (the pop-out's header)", () => {
    expect(tooltipPlacement({ left: 200, top: 16, width: 24, height: 24 }, vp, size).vertical).toBe("below");
  });
  it("stays above when there is room", () => {
    expect(tooltipPlacement({ left: 200, top: 400, width: 24, height: 24 }, vp, size).vertical).toBe("above");
  });
  it("anchors to the edge instead of centring near the sides", () => {
    expect(tooltipPlacement({ left: 340, top: 400, width: 24, height: 24 }, vp, size).align).toBe("end");
    expect(tooltipPlacement({ left: 4, top: 400, width: 24, height: 24 }, vp, size).align).toBe("start");
    expect(tooltipPlacement({ left: 180, top: 400, width: 24, height: 24 }, vp, { width: 60, height: 25 }).align).toBe(
      "center",
    );
  });
});

describe("jump menu (Arty's exact flow)", () => {
  const last = 19; // 20 items
  it("right-click Prev offers Go to start; right-click Next offers Go to end", () => {
    expect(jumpMenuOptions("prev", 7, last, null).map((o) => o.action)).toEqual(["start"]);
    expect(jumpMenuOptions("next", 7, last, null).map((o) => o.action)).toEqual(["end"]);
  });

  it("after jumping to the start, Next offers Go to end AND Go back to the previous jump", () => {
    let s: JumpState = { index: 7, mark: null };
    s = applyJump("start", s, last);
    expect(s).toEqual({ index: 0, mark: 7 });
    expect(jumpMenuOptions("next", s.index, last, s.mark).map((o) => o.action)).toEqual(["end", "return"]);
    expect(jumpMenuOptions("next", s.index, last, s.mark)[1].label).toContain("item 8");
    // Prev at the start: "Go to start" is disabled, no return on that side.
    const prevOpts = jumpMenuOptions("prev", s.index, last, s.mark);
    expect(prevOpts).toEqual([{ action: "start", label: "Go to start", disabled: true }]);
  });

  it("the same the other way round", () => {
    const s = applyJump("end", { index: 7, mark: null }, last);
    expect(s).toEqual({ index: 19, mark: 7 });
    expect(jumpMenuOptions("prev", s.index, last, s.mark).map((o) => o.action)).toEqual(["start", "return"]);
  });

  it("single steps never touch the saved position", () => {
    let s: JumpState = applyJump("start", { index: 7, mark: null }, last);
    s = { ...s, index: s.index + 1 }; // one step right
    s = { ...s, index: s.index + 1 };
    expect(s.mark).toBe(7);
    expect(applyJump("return", s, last)).toEqual({ index: 7, mark: null });
  });

  it("only ONE saved position, never the start or the end: jumping from an edge keeps the old one", () => {
    let s: JumpState = applyJump("start", { index: 7, mark: null }, last); // mark 7, at 0
    s = applyJump("end", s, last); // jumped from the START -> mark stays 7
    expect(s).toEqual({ index: 19, mark: 7 });
    s = applyJump("start", s, last); // from the END -> still 7
    expect(s).toEqual({ index: 0, mark: 7 });
  });

  it("a new mid-list jump replaces the saved position", () => {
    let s: JumpState = applyJump("start", { index: 7, mark: null }, last);
    s = { ...s, index: 12 };
    s = applyJump("end", s, last);
    expect(s).toEqual({ index: 19, mark: 12 });
  });

  it("return without a mark is a no-op", () => {
    expect(applyJump("return", { index: 4, mark: null }, last)).toEqual({ index: 4, mark: null });
  });
});

describe("notAlteredState (deterministic two states)", () => {
  const f: NotAlteredFacts = {
    fpStatus: "unchanged",
    verdict: "reject",
    requeued: false,
    verdictAt: "2026-12-20T10:00:00.000Z",
    roundHandledAt: null,
    decidedThisSession: false,
  };
  it("rejected, unchanged, no fix pass since -> pending sweep", () => {
    expect(notAlteredState(f)).toBe("pending-sweep");
    expect(notAlteredState({ ...f, roundHandledAt: "2026-12-19T00:00:00.000Z" })).toBe("pending-sweep");
  });
  it("a round marked handled AFTER the rejection, still unchanged -> still unaltered", () => {
    expect(notAlteredState({ ...f, roundHandledAt: "2026-12-21T00:00:00.000Z" })).toBe("still-unaltered");
  });
  it("re-queued by the agent after the rejection, still unchanged -> still unaltered", () => {
    expect(
      notAlteredState({ ...f, verdict: undefined, prevVerdict: "reject", requeued: true, verdictAt: null }),
    ).toBe("still-unaltered");
  });
  it("no badge when the content changed, the verdict was an approval, or it was decided in this sitting", () => {
    expect(notAlteredState({ ...f, fpStatus: "changed" })).toBeNull();
    expect(notAlteredState({ ...f, fpStatus: null })).toBeNull();
    expect(notAlteredState({ ...f, verdict: "approve" })).toBeNull();
    expect(notAlteredState({ ...f, decidedThisSession: true })).toBeNull();
    expect(notAlteredState({ ...f, verdict: undefined, prevVerdict: "approve", requeued: true })).toBeNull();
  });
});
