// @vitest-environment jsdom
//
// 0.3.14: the review panel pops out into its own window, on the reviewer's
// other screen by default. Placement helpers are pure; the overlay test uses a
// same-origin iframe's window as the "pop-out" (a separate realm, like a real
// second window) so the cross-realm traps are exercised too.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QAReviewOverlay } from "../src/client/QAReviewOverlay.js";
import type { QAReviewItem } from "../src/client/types.js";
import {
  POPOUT_PREF_KEY,
  guessPlacement,
  pickOtherScreen,
  placeOnScreen,
} from "../src/client/popout.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const LEFT = { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, isPrimary: true };
const RIGHT = { availLeft: 1920, availTop: 0, availWidth: 2560, availHeight: 1400, isPrimary: false };

describe("pop-out placement", () => {
  it("picks the screen the browser is NOT on", () => {
    expect(pickOtherScreen([LEFT, RIGHT], LEFT)).toBe(RIGHT);
    expect(pickOtherScreen([LEFT, RIGHT], RIGHT)).toBe(LEFT);
  });

  it("returns null on a single screen", () => {
    expect(pickOtherScreen([LEFT], LEFT)).toBeNull();
  });

  it("centres the window inside the chosen screen", () => {
    const p = placeOnScreen(RIGHT, 380, 640);
    expect(p.left).toBeGreaterThanOrEqual(RIGHT.availLeft);
    expect(p.left + p.width).toBeLessThanOrEqual(RIGHT.availLeft + RIGHT.availWidth);
    expect(p.top + p.height).toBeLessThanOrEqual(RIGHT.availHeight);
  });

  it("without permissions guesses just right of the current browser window", () => {
    const p = guessPlacement({ screenX: 0, screenY: 0, outerWidth: 1920 });
    expect(p.left).toBeGreaterThan(1920);
  });
});

const ITEMS: QAReviewItem[] = [
  { id: "a", title: "A", selector: "#a" },
  { id: "b", title: "B", selector: "#b" },
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let frame: HTMLIFrameElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  frame?.remove();
  document.querySelectorAll("section[data-fix]").forEach((n) => n.remove());
  document.getElementById("qa-review-styles")?.remove();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A same-origin iframe window standing in for the pop-out window. */
function fakePopup(): Window & { closedFlag: boolean } {
  frame = document.createElement("iframe");
  document.body.appendChild(frame);
  const w = frame.contentWindow! as Window & { closedFlag: boolean };
  w.closedFlag = false;
  Object.defineProperty(w, "closed", { get: () => w.closedFlag, configurable: true });
  w.close = () => {
    w.closedFlag = true;
  };
  w.moveTo = () => {};
  w.resizeTo = () => {};
  return w;
}

async function renderOverlay(): Promise<void> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.method === "POST" ? {} : { ok: true, verdicts: {} };
      return new Response(JSON.stringify({ ok: true, ...body }), { status: 200 });
    }),
  );
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  for (const id of ["a", "b"]) {
    const el = document.createElement("section");
    el.id = id;
    el.setAttribute("data-fix", "1");
    el.textContent = `content ${id}`;
    document.body.appendChild(el);
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(React.createElement(QAReviewOverlay, { items: ITEMS, target: "example:/" }));
    await new Promise((r) => setTimeout(r, 40));
  });
}

const popBtn = () => document.querySelector<HTMLButtonElement>('[aria-label="Pop the panel out to its own window"]');

describe("pop-out panel", () => {
  it("moves the card into the pop-out window and keeps the spotlight on the page", async () => {
    const popup = fakePopup();
    const open = vi.spyOn(window, "open").mockReturnValue(popup);
    await renderOverlay();
    expect(document.querySelector(".qar-card")).not.toBeNull();

    await act(async () => popBtn()!.click());

    expect(open).toHaveBeenCalledWith("", "qa-review-panel", expect.stringContaining("popup=yes"));
    expect(document.querySelector(".qar-card")).toBeNull(); // left the page
    expect(popup.document.querySelector(".qar-card")).not.toBeNull(); // now in the window
    expect(popup.document.getElementById("qa-review-styles")).not.toBeNull(); // styled there
    expect(document.querySelector(".qar-spotlight, .qar-dim")).not.toBeNull(); // highlight stays
    expect(sessionStorage.getItem(POPOUT_PREF_KEY)).toBe("1");
  });

  it("asks for the screens BEFORE opening the window, then moves it to the screen on the LEFT (0.4.1)", async () => {
    const popup = fakePopup();
    const moveTo = vi.fn();
    popup.moveTo = moveTo;
    const order: string[] = [];
    const MAIN = { availLeft: 0, availTop: 0, availWidth: 1920, availHeight: 1040, isPrimary: true };
    const SECOND = { ...MAIN, availLeft: -1920, isPrimary: false };
    vi.stubGlobal("getScreenDetails", () => {
      order.push("screens");
      return Promise.resolve({ screens: [MAIN, SECOND], currentScreen: MAIN });
    });
    vi.spyOn(window, "open").mockImplementation(() => {
      order.push("open");
      return popup;
    });
    await renderOverlay();
    await act(async () => popBtn()!.click());
    expect(order).toEqual(["screens", "open"]);
    expect(moveTo.mock.calls[0][0]).toBeLessThan(0);
    expect(popup.document.querySelector("[data-qar-popout-hint]")).toBeNull();
  });

  it("says why when a second screen is there but the browser refused it (0.4.1)", async () => {
    const popup = fakePopup();
    vi.stubGlobal("getScreenDetails", () => Promise.reject(new Error("denied")));
    vi.stubGlobal("screen", { isExtended: true });
    vi.spyOn(window, "open").mockReturnValue(popup);
    await renderOverlay();
    await act(async () => popBtn()!.click());
    expect(popup.document.querySelector('[data-qar-popout-hint="refused"]')).not.toBeNull();
  });

  it("buttons and keyboard in the pop-out still drive the review", async () => {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    await renderOverlay();
    await act(async () => popBtn()!.click());
    const counter = () => popup.document.querySelector(".qar-counter")?.textContent ?? "";
    expect(counter()).toContain("1 of 2");

    // ArrowRight typed while focus is in the pop-out window.
    await act(async () => {
      popup.dispatchEvent(new popup.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(counter()).toContain("2 of 2");

    // Typing "a" in the pop-out's note box must NOT approve (cross-realm textarea).
    const ta = popup.document.querySelector("textarea")!;
    await act(async () => {
      ta.dispatchEvent(new popup.KeyboardEvent("keydown", { key: "a", bubbles: true }));
    });
    expect(counter()).toContain("2 of 2");
  });

  it("docks back when the reviewer closes the window", async () => {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    await renderOverlay();
    await act(async () => popBtn()!.click());
    expect(document.querySelector(".qar-card")).toBeNull();

    popup.closedFlag = true;
    await act(async () => {
      await new Promise((r) => setTimeout(r, 500));
    });
    expect(document.querySelector(".qar-card")).not.toBeNull();
    expect(sessionStorage.getItem(POPOUT_PREF_KEY)).toBeNull();
  });

  it("dock button brings it back and closes the window", async () => {
    const popup = fakePopup();
    vi.spyOn(window, "open").mockReturnValue(popup);
    await renderOverlay();
    await act(async () => popBtn()!.click());
    const dock = popup.document.querySelector<HTMLButtonElement>('[aria-label="Dock the panel back into the page"]')!;
    await act(async () => dock.click());
    expect(popup.closedFlag).toBe(true);
    expect(document.querySelector(".qar-card")).not.toBeNull();
  });

  it("a blocked popup leaves the panel docked", async () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    await renderOverlay();
    await act(async () => popBtn()!.click());
    expect(document.querySelector(".qar-card")).not.toBeNull();
    expect(sessionStorage.getItem(POPOUT_PREF_KEY)).toBeNull();
  });
});
