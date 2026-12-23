// @vitest-environment jsdom
//
// Bug (reviewer feedback, 23 Dec 2026): on an item with variations, picking
// another variant to compare wiped what the reviewer had typed in the note box.
// The host re-renders with a NEW item object (its `variations.current` changed),
// and the note-restore effect keyed on the item OBJECT, so it reset the note to
// the stored one. The note must survive a variant swap; it still resets when the
// reviewer moves to another item.
import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QAReviewOverlay } from "../src/client/QAReviewOverlay.js";
import type { QAReviewItem } from "../src/client/types.js";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  document.querySelectorAll("section[data-fix]").forEach((n) => n.remove());
  document.getElementById("qa-review-styles")?.remove();
  vi.unstubAllGlobals();
});

/** A host page whose own state holds the live variant, as a real page does. */
function Host(): React.ReactElement {
  const [variant, setVariant] = React.useState(1);
  const items: QAReviewItem[] = [
    { id: "hero", title: "Hero", selector: "#hero", variations: { count: 3, current: variant, onSelect: setVariant } },
    { id: "footer", title: "Footer", selector: "#footer" },
  ];
  return React.createElement(QAReviewOverlay, { items, target: "example:/" });
}

function typeInto(ta: HTMLTextAreaElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  setter.call(ta, text);
  ta.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("variant swap keeps the typed note", () => {
  it("typing, then picking variant 2, leaves the note as typed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: true, verdicts: {} }), { status: 200 })),
    );
    if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
    window.matchMedia ??= ((q: string) => ({
      matches: false,
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    for (const id of ["hero", "footer"]) {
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
      root!.render(React.createElement(Host));
      await new Promise((r) => setTimeout(r, 40));
    });

    const ta = document.querySelector<HTMLTextAreaElement>(".qar-card textarea, textarea");
    expect(ta).toBeTruthy();
    await act(async () => {
      typeInto(ta!, "variant 1 headline is too long");
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(ta!.value).toBe("variant 1 headline is too long");

    const btn2 = [...document.querySelectorAll<HTMLButtonElement>(".qar-var-btn")].find((b) => b.textContent === "2");
    expect(btn2).toBeTruthy();
    await act(async () => {
      btn2!.click();
      await new Promise((r) => setTimeout(r, 20));
    });
    // The swap took effect (button 2 is the live one) and the note survived it.
    expect(btn2!.className).toContain("qar-on");
    const after = document.querySelector<HTMLTextAreaElement>(".qar-card textarea, textarea");
    expect(after!.value).toBe("variant 1 headline is too long");
  });
});
