// @vitest-environment jsdom
//
// 0.4.0, rendered: the nine items from Arty's 2026-12-28 review session that
// need the real overlay to prove (outside click swallowed, placement wired,
// arrow keys from an empty note, jump menu, card-wide drag, new topics, the two
// NOT-ALTERED states, minimize motion, floaters avoided, tooltips flipped).
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QAReviewOverlay, type QAReviewOverlayProps } from "../src/client/QAReviewOverlay.js";
import type { QAReviewItem } from "../src/client/types.js";
import { fingerprintText } from "../src/client/fingerprint.js";
import { mirrorHostStyles } from "../src/client/popout.js";
import { QA_STYLES } from "../src/client/styles.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: QAReviewItem[] = [
  { id: "a", title: "A", selector: "#a" },
  { id: "b", title: "B", selector: "#b" },
  { id: "c", title: "C", selector: "#c" },
];

let root: Root | null = null;
let host: HTMLElement | null = null;
let posts: Array<Record<string, unknown>> = [];

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  host?.remove();
  document.body.innerHTML = "";
  document.getElementById("qa-review-styles")?.remove();
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  posts = [];
  // @ts-expect-error test cleanup of an optional stub
  delete window.matchMedia;
});

const wait = (ms = 30) => new Promise((r) => setTimeout(r, ms));

function rectStub(el: Element, box: { left: number; top: number; width: number; height: number }): void {
  (el as HTMLElement).getBoundingClientRect = () =>
    ({
      ...box,
      right: box.left + box.width,
      bottom: box.top + box.height,
      x: box.left,
      y: box.top,
      toJSON() {},
    }) as DOMRect;
}

async function render(
  opts: { verdicts?: Record<string, unknown>; roundHandledAt?: string | null; props?: Partial<QAReviewOverlayProps> } = {},
): Promise<void> {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === "POST") {
        posts.push(JSON.parse(String(init.body)));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ ok: true, verdicts: opts.verdicts ?? {}, roundHandledAt: opts.roundHandledAt ?? null }),
        { status: 200 },
      );
    }),
  );
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  for (const id of ["a", "b", "c"]) {
    const el = document.createElement("section");
    el.id = id;
    el.textContent = `content ${id}`;
    document.body.appendChild(el);
  }
  const outside = document.createElement("button");
  outside.id = "outside";
  outside.textContent = "page button";
  document.body.appendChild(outside);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(React.createElement(QAReviewOverlay, { items: ITEMS, target: "example:/", ...opts.props }));
    await wait(60);
  });
}

const counter = () => document.querySelector(".qar-counter")?.textContent ?? "";
const card = () => document.querySelector<HTMLElement>(".qar-card");
const pointer = (type: string, el: EventTarget, init: MouseEventInit = {}) =>
  el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }));

function setValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
  setter.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("item 1: outside click minimizes and never reaches the page", () => {
  it("swallows the click on a page control outside the highlight", async () => {
    await render();
    const outside = document.getElementById("outside")!;
    const pageClick = vi.fn();
    outside.addEventListener("click", pageClick);
    const at = { clientX: 500, clientY: 500 }; // well clear of the (zero-size jsdom) highlight
    await act(async () => {
      pointer("pointerdown", outside, at);
      pointer("mousedown", outside, at);
      pointer("pointerup", outside, at);
      pointer("mouseup", outside, at);
      pointer("click", outside, at);
    });
    expect(pageClick).not.toHaveBeenCalled();
    expect(card()).toBeNull();
    expect(document.querySelector(".qar-bubble")).not.toBeNull();
  });

  it("a click on the highlighted element goes through", async () => {
    await render();
    const a = document.getElementById("a")!;
    const pageClick = vi.fn();
    a.addEventListener("click", pageClick);
    await act(async () => {
      pointer("pointerdown", a);
      pointer("click", a);
    });
    expect(pageClick).toHaveBeenCalledTimes(1);
    expect(card()).not.toBeNull();
  });

  it("Pick element still picks from the page instead of minimizing", async () => {
    await render();
    const pickBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Pick element"))!;
    await act(async () => {
      pickBtn.click();
    });
    // The picker attaches its page listener one tick after its effect runs,
    // and act() flushes effects only when its scope ends.
    await act(async () => {
      await wait(10);
    });
    const outside = document.getElementById("outside")!;
    await act(async () => {
      pointer("pointerdown", outside, { clientX: 500, clientY: 500 });
      pointer("click", outside, { clientX: 500, clientY: 500 });
      await wait(10);
    });
    expect(card()).not.toBeNull();
    expect(document.querySelector<HTMLTextAreaElement>(".qar-note-input")!.value).toContain("«page button»");
  });

  it("the minimized bubble docks clear of a floater named in avoidSelectors (a page chat button)", async () => {
    const chat = document.createElement("button");
    chat.setAttribute("data-testid", "chat-button");
    rectStub(chat, { left: 24, top: 768 - 24 - 56, width: 56, height: 56 });
    document.body.appendChild(chat);
    await render({ props: { avoidSelectors: ['[data-testid="chat-button"]'] } });
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
      await wait(10);
    });
    const bubble = document.querySelector<HTMLElement>(".qar-bubble")!;
    const left = parseFloat(bubble.style.left);
    const top = parseFloat(bubble.style.top);
    const overlaps = left < 24 + 56 && left + 52 > 24 && top < 768 - 24 && top + 52 > 768 - 24 - 56;
    expect(overlaps).toBe(false);
  });
});

describe("item 2: the panel is placed beside the highlight", () => {
  it("places the card to the right of a narrow tall target instead of over it", async () => {
    vi.stubGlobal("innerWidth", 1024);
    vi.stubGlobal("innerHeight", 768);
    const zero = { left: 0, top: 0, width: 0, height: 0 };
    const tall = { left: 20, top: 100, width: 300, height: 600 };
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const b = this.id === "a" ? tall : zero;
      return { ...b, right: b.left + b.width, bottom: b.top + b.height, x: b.left, y: b.top, toJSON() {} } as DOMRect;
    });
    await render();
    await act(async () => {
      await wait(250); // a few frames of identical rects = settled
    });
    const c = card()!;
    expect(c.getAttribute("data-qar-placed")).toBe("auto");
    expect(parseFloat(c.style.left)).toBeGreaterThanOrEqual(20 + 300 + 8);
  });
});

describe("item 4: minimize shows where the panel went", () => {
  it("flies a ghost from the panel into the bubble", async () => {
    const animate = vi.fn(() => ({ onfinish: null, oncancel: null }) as unknown as Animation);
    Element.prototype.animate = animate as unknown as typeof Element.prototype.animate;
    await render();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
      await wait(10);
    });
    expect(animate).toHaveBeenCalledTimes(1);
    expect(document.querySelector(".qar-fly-ghost")).not.toBeNull();
    // @ts-expect-error remove the stub again
    delete Element.prototype.animate;
  });

  it("with reduced motion: no flight, the bubble pulses instead", async () => {
    const animate = vi.fn();
    Element.prototype.animate = animate as unknown as typeof Element.prototype.animate;
    window.matchMedia = ((q: string) => ({
      matches: q.includes("reduced-motion"),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia;
    await render();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "m" }));
      await wait(10);
    });
    expect(animate).not.toHaveBeenCalled();
    expect(document.querySelector(".qar-bubble")!.classList.contains("qar-pulse")).toBe(true);
    // @ts-expect-error remove the stub again
    delete Element.prototype.animate;
  });
});

describe("item 6: jump menu on the arrows", () => {
  it("Go to end, then back to the previous jump from the left arrow", async () => {
    await render();
    const next = () => document.querySelector<HTMLButtonElement>('[aria-label="Next item"]')!;
    const prev = () => document.querySelector<HTMLButtonElement>('[aria-label="Previous item"]')!;
    await act(async () => next().click());
    expect(counter()).toContain("2 of 3");
    await act(async () => {
      next().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    const items = () => Array.from(document.querySelectorAll<HTMLButtonElement>(".qar-jump-item"));
    expect(items().map((b) => b.textContent)).toEqual(["Go to end"]);
    await act(async () => items()[0].click());
    expect(counter()).toContain("3 of 3");
    expect(document.querySelector(".qar-jump-menu")).toBeNull();

    await act(async () => {
      prev().dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
    expect(items().map((b) => b.textContent)).toEqual(["Go to start", "Go back to the previous jump (item 2)"]);
    await act(async () => items()[1].click());
    expect(counter()).toContain("2 of 3");
  });

  it("the arrows have a fixed geometry (no resize / shift between items)", () => {
    expect(QA_STYLES).toContain(".qar-nav-btn{flex:0 0 36px;min-width:36px;max-width:36px;");
    expect(QA_STYLES).toContain(".qar-footer{flex-shrink:0;height:30px;");
    expect(QA_STYLES).toContain(".qar-actions{position:relative;flex-shrink:0;height:36px;}");
  });
});

describe("item 8: arrow keys from the note field", () => {
  it("navigate when the note is empty, move the caret when it has text", async () => {
    await render();
    const ta = document.querySelector<HTMLTextAreaElement>(".qar-note-input")!;
    await act(async () => {
      ta.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(counter()).toContain("2 of 3");
    const ta2 = document.querySelector<HTMLTextAreaElement>(".qar-note-input")!;
    await act(async () => setValue(ta2, "typo here"));
    await act(async () => {
      ta2.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(counter()).toContain("2 of 3");
  });
});

describe("item 9: drag from any empty area", () => {
  it("drags from an empty part of the body, not from its text", async () => {
    await render();
    const c = card()!;
    const startLeft = c.style.left;
    const body = c.querySelector(".qar-card-body")!;
    await act(async () => {
      pointer("pointerdown", body, { clientX: 100, clientY: 300 });
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 160, clientY: 340 }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 160, clientY: 340 }));
    });
    expect(card()!.style.left).not.toBe(startLeft);

    const moved = card()!.style.left;
    const title = card()!.querySelector(".qar-item-title")!;
    await act(async () => {
      pointer("pointerdown", title, { clientX: 100, clientY: 300 });
      window.dispatchEvent(new MouseEvent("pointermove", { clientX: 300, clientY: 340 }));
      window.dispatchEvent(new MouseEvent("pointerup", { clientX: 300, clientY: 340 }));
    });
    expect(card()!.style.left).toBe(moved);
  });
});

describe("item 5: reviewer-created topics", () => {
  it("creates a topic anchored to a picked element, persists it, and undo removes it", async () => {
    await render();
    const topicBtn = Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.includes("Topic"))!;
    await act(async () => topicBtn.click());
    expect(document.querySelector("[data-qar-composer]")).not.toBeNull();

    await act(async () => setValue(document.querySelector<HTMLInputElement>(".qar-topic-title")!, "Spacing in row 3"));
    const pick = Array.from(document.querySelectorAll("[data-qar-composer] button")).find((b) =>
      b.textContent?.includes("Pick element"),
    ) as HTMLButtonElement;
    await act(async () => {
      pick.click();
    });
    await act(async () => {
      await wait(10);
    });
    await act(async () => {
      pointer("click", document.getElementById("b")!);
      await wait(10);
    });
    const chip = document.querySelector("[data-qar-anchor]")!;
    expect(chip.getAttribute("data-qar-anchor")).toBe('[id="b"]');
    expect(document.querySelector<HTMLTextAreaElement>("[data-qar-composer] textarea")!.value).toContain("«content b»");

    const save = Array.from(document.querySelectorAll("button")).find((b) => b.textContent === "Save topic")!;
    await act(async () => {
      save.click();
      await wait(20);
    });
    const created = posts.find((p) => p.topic);
    expect(created).toMatchObject({ target: "example:/", topic: { title: "Spacing in row 3", selector: '[id="b"]' } });
    expect(String(created!.itemId).startsWith("topic-")).toBe(true);
    expect(counter()).toContain("of 4");

    // The existing items' Pick element did NOT gain anchoring: item A keeps its selector.
    expect(document.querySelector("[data-qar-composer]")).toBeNull();

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "u" }));
      await wait(20);
    });
    expect(posts.some((p) => p.deleteTopic === true && p.itemId === created!.itemId)).toBe(true);
    expect(counter()).toContain("of 3");
  });

  it("topics from the ledger join the round after the page items", async () => {
    await render({ verdicts: { "topic-x": { topic: { title: "My own point", createdAt: "2026-12-28T10:00:00Z" } } } });
    expect(counter()).toContain("1 of 4");
    for (let i = 0; i < 3; i++) {
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
      });
    }
    expect(document.querySelector(".qar-item-title")!.textContent).toBe("My own point");
    expect(document.querySelector(".qar-topic-badge")).not.toBeNull();
  });
});

describe("item 7: the two NOT-ALTERED states", () => {
  const fpA = fingerprintText("content a");
  it("rejected and untouched since, no fix pass yet -> pending sweep", async () => {
    await render({ verdicts: { a: { verdict: "reject", fp: fpA, verdictAt: "2026-12-20T10:00:00.000Z" } } });
    expect(document.querySelector('[data-qar-na="pending-sweep"]')).not.toBeNull();
    expect(document.querySelector('[data-qar-na="still-unaltered"]')).toBeNull();
  });

  it("a fix round was marked handled after the rejection -> still not altered", async () => {
    await render({
      verdicts: { a: { verdict: "reject", fp: fpA, verdictAt: "2026-12-20T10:00:00.000Z" } },
      roundHandledAt: "2026-12-21T10:00:00.000Z",
    });
    expect(document.querySelector('[data-qar-na="still-unaltered"]')).not.toBeNull();
  });

  it("re-queued by an agent with the content unchanged -> still not altered", async () => {
    await render({ verdicts: { a: { prevVerdict: "reject", revisitReason: "fixed", fp: fpA, note: "bad" } } });
    const badge = document.querySelector('[data-qar-na="still-unaltered"]');
    expect(badge?.textContent).toContain("Your rejection note: bad");
  });

  it("the warning is one line; its context sits behind a click (0.4.1)", async () => {
    await render({ verdicts: { a: { prevVerdict: "reject", revisitReason: "fixed", fp: fpA, note: "bad" } } });
    const badge = document.querySelector<HTMLDetailsElement>('[data-qar-na="still-unaltered"]')!;
    expect(badge.tagName).toBe("DETAILS");
    expect(badge.open).toBe(false);
    expect(badge.querySelector("summary")!.textContent).toBe("⚠ Not altered after a fix round");
  });
});

describe("item 3: tooltips and the pop-out's look", () => {
  it("a header tooltip near the top edge flips below", async () => {
    await render();
    const btn = document.querySelector<HTMLElement>('[aria-label="Minimize to a floating bubble"]')!;
    rectStub(btn, { left: 300, top: 4, width: 24, height: 24 });
    await act(async () => {
      btn.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    expect(btn.getAttribute("data-qatip-v")).toBe("below");
    expect(QA_STYLES).toContain('[data-qatip][data-qatip-v="below"]:hover::after{bottom:auto;top:calc(100% + 6px);}');
  });

  it("mirrorHostStyles copies the page's stylesheets, classes and font into the pop-out", () => {
    const hostDoc = document.implementation.createHTMLDocument("host");
    const style = hostDoc.createElement("style");
    style.id = "page-css";
    style.textContent = "body{font-family:Inter}";
    hostDoc.head.appendChild(style);
    const link = hostDoc.createElement("link");
    link.rel = "stylesheet";
    link.href = "https://example.com/app.css";
    hostDoc.head.appendChild(link);
    hostDoc.documentElement.className = "dark __variable_inter";
    hostDoc.documentElement.setAttribute("style", "--qar-accent: #f00");
    hostDoc.body.className = "font-sans";
    const popup = document.implementation.createHTMLDocument("popup");

    mirrorHostStyles(popup, hostDoc);
    mirrorHostStyles(popup, hostDoc); // idempotent

    expect(popup.querySelectorAll("#page-css").length).toBe(1);
    expect(popup.querySelector('link[rel="stylesheet"]')!.getAttribute("href")).toBe("https://example.com/app.css");
    expect(popup.documentElement.className).toBe("dark __variable_inter");
    expect(popup.documentElement.getAttribute("style")).toContain("--qar-accent");
    expect(popup.body.className).toBe("font-sans");
    expect(popup.body.style.background).not.toBe("");
  });
});
