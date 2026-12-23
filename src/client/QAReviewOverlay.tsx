"use client";

// Gamified on-page QA review overlay. An onboarding-style spotlight walkthrough:
// dims the page except the current review target, shows a card with the item's
// title/subtitle + Approve/Reject/Prev/Next, and persists verdicts as you go to
// a DURABLE server-side ledger (the state endpoint) with localStorage as a fast
// local cache. Round-based: the set of actionable (not-fully-approved) items is
// FROZEN at hydration with a fixed denominator, so approved items never
// re-appear mid-round and the counter counts up "1 of N" against a stable N.
// 🚨 There is NO reset-all anywhere: the ledger is never bulk-wiped; a single
// item is re-queued by invalidating just it (state POST with `verdict: null`).
//
// Capabilities:
// - TASK ITEMS: an item without a `selector` renders as a centered card (no
//   spotlight) with an optional action link. Same verdict/undo/note flow.
// - JOURNEY: ordered multi-page review. The moment a page's round is done the
//   overlay navigates IMMEDIATELY to the next page with pending items (no
//   interstitial); a completion panel shows only when NOTHING is pending
//   anywhere. Activation query params survive the hop.
// - NOT-ALTERED POKA-YOKE: every verdict stores a content fingerprint. A
//   re-shown REJECTED item whose content fingerprints identical gets a
//   prominent system-computed "NOT ALTERED since your rejection" badge (the
//   overlay judges by hashing - never an operating agent's claim).
// - DEVICE-SPLIT APPROVALS: items can require per-device sign-off (PC/mobile);
//   approved only when every required device approved. Plain historical
//   approvals are grandfathered as fully approved.
// - SUB-HIGHLIGHT: `highlightWords` wraps matching words inside the anchored
//   element with a secondary mark, replacing "where to look" prose.
// - CODENAMES: every item gets a stable two-word codename + "Copy ref".
// - MINIMIZE BUBBLE: the panel collapses to a draggable floating bubble
//   (mouse + touch); tapping it restores the panel.

import * as React from "react";
import { createPortal } from "react-dom";
import {
  Check,
  X,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  PartyPopper,
  Database,
  Undo2,
  Crosshair,
  Locate,
  ExternalLink,
  Minimize2,
  Monitor,
  PictureInPicture2,
  PanelLeftClose,
  Smartphone,
  ClipboardCheck,
} from "lucide-react";
import type { QAReviewItem, QAResult, QATheme, QAVerdict, QASubmission } from "./types.js";
import { isTaskItem } from "./types.js";
import { QAStore, type VerdictMap } from "./store.js";
import {
  buildJourneyNavUrl,
  ensurePrefetchLink,
  fetchJourneyVerdicts,
  fetchPendingCounts,
  isPrefetchFresh,
  journeyFinishView,
  journeyIndex,
  nextPendingPage,
  resolveFinishAction,
  shouldPrefetch,
  tallyJourney,
  type QAJourneyConfig,
  type QAJourneyPage,
} from "./journey.js";
import { fingerprintStatus, itemFingerprint } from "./fingerprint.js";
import {
  DEVICE_LABEL,
  DEVICE_TOOLTIP,
  approvedDevicesOf,
  detectDevice,
  isFullyApproved,
  requiredDevices,
  toggleDevice,
  type QADevice,
} from "./device.js";
import { applySubHighlights } from "./highlight.js";
import { describeRevisit, type RevisitInfo } from "./revisit.js";
import {
  MOBILE_PREVIEW_HEIGHT,
  MOBILE_PREVIEW_WIDTH,
  buildMobilePreviewUrl,
  isEmbeddedPreview,
  parseVariantMessage,
  postVariantToPreview,
  scrollPreviewToSelector,
} from "./preview.js";
import { codenameFor, formatQARef } from "../shared/codename.js";
import { ensureQAStyles } from "./styles.js";
import {
  moveToOtherScreen,
  openPopoutWindow,
  readPopoutPref,
  writePopoutPref,
} from "./popout.js";

const RING = 8; // px padding of the spotlight around the target
const CARD_W = 340;
const CARD_H = 544;
const DEFAULT_STATE_URL = "/api/qa/state";
/** Pointer movement below this (px) counts as a click, not a drag. */
const CLICK_DRAG_THRESHOLD_PX = 6;

/** Was the pointer gesture a click (vs a drag)? Exported for tests. */
export function isClickGesture(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) < CLICK_DRAG_THRESHOLD_PX;
}

/** Note-reference text for a picked element: « label » (truncated) or tag. */
export interface PickedElementDescriptor {
  textContent?: string | null;
  tagName: string;
  /** aria-label, or the aria-labelledby target's text. */
  ariaLabel?: string | null;
  /** Text of an associated <label>, whether wrapping or `for=`-linked. */
  labelText?: string | null;
  placeholder?: string | null;
  alt?: string | null;
  title?: string | null;
  /** Current value, for a control the reviewer has already filled in. */
  value?: string | null;
  name?: string | null;
}

/**
 * 🚨 A form control has no `textContent`, so reading only that made every input,
 * textarea and select come out as its bare tag name: a reviewer picking seven link
 * fields got seven « input » refs with no way to say which row they meant. The
 * order below is "what a human would call it" - its own text, then the accessible
 * name, then the label a designer wrote, then what it holds - and the tag name only
 * when the element genuinely has no name at all.
 */
export function pickedElementRef(el: PickedElementDescriptor): string {
  const clean = (v: string | null | undefined) => (v || "").replace(/\s+/g, " ").trim();
  const label =
    [
      clean(el.textContent),
      clean(el.ariaLabel),
      clean(el.labelText),
      clean(el.placeholder),
      clean(el.alt),
      clean(el.title),
      clean(el.value),
      clean(el.name),
    ]
      .find((c) => c.length > 0)
      ?.slice(0, 48) || el.tagName.toLowerCase();
  return ` «${label}» `;
}

/** Read a live DOM element into the descriptor above. */
export function describePickedElement(el: Element): PickedElementDescriptor {
  const labelledBy = el.getAttribute("aria-labelledby");
  const labelledByText = labelledBy
    ? labelledBy
        .split(/\s+/)
        .map((id) => el.ownerDocument?.getElementById(id)?.textContent ?? "")
        .join(" ")
    : null;

  // A control's label is either an ancestor <label> or one pointing at its id.
  let labelText: string | null = null;
  const id = el.getAttribute("id");
  if (id) {
    const escaped = id.replace(/["\\]/g, "\\$&");
    labelText = el.ownerDocument?.querySelector(`label[for="${escaped}"]`)?.textContent ?? null;
  }
  if (!labelText) labelText = el.closest("label")?.textContent ?? null;

  const isControl = ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);

  return {
    // A control's own textContent is empty anyway; skipping it explicitly keeps the
    // intent readable rather than relying on that emptiness.
    textContent: isControl ? null : el.textContent,
    tagName: el.tagName,
    ariaLabel: el.getAttribute("aria-label") || labelledByText,
    labelText,
    placeholder: el.getAttribute("placeholder"),
    alt: el.getAttribute("alt"),
    title: el.getAttribute("title"),
    value: isControl ? ((el as HTMLInputElement).value ?? null) : null,
    name: el.getAttribute("name"),
  };
}

/**
 * Element-pick mode semantics (0.3.1): LEFT click picks and exits the mode;
 * RIGHT click picks and STAYS for multi-select (context menu suppressed).
 */
export function shouldExitPickMode(button: "left" | "right"): boolean {
  return button === "left";
}

/** Viewport width at/below which the panel auto-minimizes to the bubble. */
export const AUTO_BUBBLE_MAX_WIDTH_PX = 767;

export type BubbleEvent =
  | { type: "viewport"; mobile: boolean }
  | { type: "manual"; minimized: boolean };

/**
 * Auto-bubble state machine (0.3.1): a VIEWPORT switch always applies its
 * auto state (mobile-ish width -> bubble, desktop -> panel); a MANUAL
 * minimize/restore wins immediately and holds until the NEXT viewport switch.
 * Exported for tests.
 */
export function nextMinimized(current: boolean, ev: BubbleEvent): boolean {
  return ev.type === "viewport" ? ev.mobile : ev.minimized;
}

const DEVICE_EMOJI_TIP: Record<string, string> = {
  "💻": "review on PC",
  "📱": "review on mobile",
  "💻📱": "review on PC and mobile",
};

export interface QAReviewOverlayProps {
  items: QAReviewItem[];
  /** Review bucket - persisted with every verdict (e.g. "example-site:/pricing"). */
  target: string;
  /**
   * URL param that must be present to activate the overlay (e.g. "qaReview").
   * Omit when activation is handled upstream (auth-gated lazy mount): the
   * overlay is then active immediately on mount.
   */
  gateParam?: string;
  /** State-ledger endpoint. Default "/api/qa/state". */
  stateUrl?: string;
  /**
   * Session-snapshot endpoint (e.g. "/api/qa/submit"). When set, the finish
   * panel shows a "Save review to database" button POSTing the full run there.
   * The snapshot is OPTIONAL either way: per-item verdicts always persist to
   * the state ledger in real time as they are decided.
   */
  submitUrl?: string;
  /** localStorage key builder. Default: `qa-review-verdicts:<target>`. */
  storageKey?: (target: string) => string;
  /** Brand colors for the overlay chrome (defaults are a dark yellow theme). */
  theme?: Partial<QATheme>;
  /**
   * Cross-page review journey (ordered pages with their ledger targets +
   * item ids). The page whose `target` equals this overlay's `target` is the
   * current journey position.
   */
  journey?: QAJourneyConfig;
}

type Rect = { top: number; left: number; width: number; height: number };
type SaveState = { status: "idle" | "saving" | "ok" | "error"; message?: string };
type XY = { x: number; y: number };

/** Pointer-based drag (mouse + touch). Calls onClickInstead for taps. */
function usePointerDrag(getBase: () => XY, onMove: (p: XY) => void, onClickInstead?: () => void) {
  return React.useCallback(
    (e: React.PointerEvent) => {
      if (e.pointerType === "mouse" && e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button, textarea, input, a")) return;
      e.preventDefault();
      const startX = e.clientX;
      const startY = e.clientY;
      const base = getBase();
      let moved = false;
      const move = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        if (!isClickGesture(dx, dy)) moved = true;
        if (moved) onMove({ x: base.x + dx, y: base.y + dy });
      };
      const up = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", up);
        if (!moved && onClickInstead) onClickInstead();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    },
    [getBase, onMove, onClickInstead],
  );
}

export function QAReviewOverlay({
  items,
  target,
  gateParam,
  stateUrl,
  submitUrl,
  storageKey,
  theme,
  journey,
}: QAReviewOverlayProps) {
  // Stable per-target store. storageKey is captured on first render by design.
  const storageKeyRef = React.useRef(storageKey);
  const store = React.useMemo(
    () => new QAStore({ target, stateUrl, storageKey: storageKeyRef.current }),
    [target, stateUrl],
  );

  // Inside the mobile-preview iframe the overlay stays DORMANT (no nested chrome).
  const embedded = typeof window !== "undefined" && isEmbeddedPreview(window.location.search);
  const [active, setActive] = React.useState(!gateParam && !embedded);
  const [hydrated, setHydrated] = React.useState(false);
  const [index, setIndex] = React.useState(0);
  const [results, setResults] = React.useState<Record<string, QAResult>>({});
  // Partial device approvals (item not yet fully approved).
  const [partials, setPartials] = React.useState<Record<string, QADevice[]>>({});
  // Stored content fingerprints per item (from the ledger / this session).
  const [fps, setFps] = React.useState<Record<string, string>>({});
  // Re-queue context per item (revisit reason + prior verdict/note).
  const [revisits, setRevisits] = React.useState<Record<string, RevisitInfo>>({});
  // Current item's LIVE fingerprint (system-computed, drives the badges).
  const [currentFp, setCurrentFp] = React.useState<string | null>(null);
  // The ROUND: ids of the items ACTIONABLE this session (not fully approved
  // under device-aware semantics), frozen at hydration.
  const [roundIds, setRoundIds] = React.useState<string[]>([]);
  const [note, setNote] = React.useState("");
  const [rect, setRect] = React.useState<Rect | null>(null);
  // Panel lives on the LEFT and is draggable by its header (null = default).
  const [pos, setPos] = React.useState<XY | null>(null);
  const cardRef = React.useRef<HTMLDivElement>(null);
  const noteRef = React.useRef<HTMLTextAreaElement>(null);
  // When set, the note effect uses this text instead of the stored note (so
  // Undo keeps what was typed instead of wiping the textarea).
  const keepNoteRef = React.useRef<string | null>(null);
  // Element-picker: click an element on the page to insert a reference into the note.
  const [picking, setPicking] = React.useState(false);
  const [finished, setFinished] = React.useState(false);
  const [copied, setCopied] = React.useState(false);
  const [refCopied, setRefCopied] = React.useState(false);
  /** Reference lines collected by right-clicking "Copy ref". See `appendRef`. */
  const [refBuffer, setRefBuffer] = React.useState<string[]>([]);
  const [save, setSave] = React.useState<SaveState>({ status: "idle" });
  // Minimized-to-bubble state (replaces the old 3s peek).
  const [minimized, setMinimized] = React.useState(false);
  const [bubblePos, setBubblePos] = React.useState<XY | null>(null);
  const bubbleRef = React.useRef<HTMLDivElement>(null);
  // Stack of item ids in the order they were decided, for Undo.
  const [undoStack, setUndoStack] = React.useState<string[]>([]);
  // Journey: pending counts (for the journey-complete panel only - page-level
  // completion navigates IMMEDIATELY with no interstitial).
  const [journeyCounts, setJourneyCounts] = React.useState<Record<string, number> | null>(null);
  // Ledger maps of every journey page, for journey-wide approve/reject totals.
  const [journeyMaps, setJourneyMaps] = React.useState<Record<string, VerdictMap | null> | null>(null);
  const [journeyComplete, setJourneyComplete] = React.useState(false);
  // The journey page a full-page navigation is in flight to (loading label).
  const [navigatingTo, setNavigatingTo] = React.useState<QAJourneyPage | null>(null);
  // Prefetched journey pending counts (warmed near the end of the round).
  const prefetchRef = React.useRef<{ counts: Record<string, number>; at: number } | null>(null);
  // Verdicts recorded in THIS session/run (round-scoped counters).
  const [sessionVerdicts, setSessionVerdicts] = React.useState<Record<string, QAVerdict>>({});
  // Phone-sized same-origin preview of the current page (Approve Mobile on desktop).
  const [mobilePreview, setMobilePreview] = React.useState(false);
  const previewIframeRef = React.useRef<HTMLIFrameElement | null>(null);
  // POP-OUT (0.3.14): the review card lives in its own window (other screen by
  // default); spotlight + highlights stay on this page. null = docked.
  const [popout, setPopout] = React.useState<Window | null>(null);

  const journeyIdx = journey ? journeyIndex(journey.pages, target) : -1;
  const inJourney = !!journey && journeyIdx >= 0;
  const detectedDevice = React.useMemo(() => detectDevice(), []);

  // Optional opt-in gate (URL param), read on mount so SSR stays static.
  React.useEffect(() => {
    if (!gateParam || embedded) return;
    const params = new URLSearchParams(window.location.search);
    if (params.has(gateParam)) setActive(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gateParam]);

  // EMBEDDED (inside the mobile-preview iframe): listen for variant messages
  // from the parent and run the item's OWN variation callback here, so the
  // DOM mutation executes in THIS (iframe) document - live variant updates
  // without a close+reopen. Same-origin only.
  React.useEffect(() => {
    if (!embedded) return;
    const onMsg = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return;
      const msg = parseVariantMessage(e.data);
      if (!msg) return;
      const item = items.find((i) => i.id === msg.itemId);
      item?.variations?.onSelect(msg.variant);
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [embedded, items]);

  // Mirror the theme vars onto <html> so styles applied to PAGE content (the
  // sub-highlight <mark>s) resolve them - they live outside any .qar-theme
  // scope. The stylesheet also carries hard fallbacks (0.3.1 fix).
  React.useEffect(() => {
    const root = document.documentElement;
    const vars: Array<[string, string | undefined]> = [
      ["--qar-accent", theme?.accent],
      ["--qar-accent-contrast", theme?.accentContrast],
      ["--qar-panel-bg", theme?.panelBg],
      ["--qar-input-bg", theme?.inputBg],
    ];
    const prev = new Map<string, string>();
    for (const [k, v] of vars) {
      if (!v) continue;
      prev.set(k, root.style.getPropertyValue(k));
      root.style.setProperty(k, v);
    }
    return () => {
      for (const [k, old] of prev) {
        if (old) root.style.setProperty(k, old);
        else root.style.removeProperty(k);
      }
    };
  }, [theme?.accent, theme?.accentContrast, theme?.panelBg, theme?.inputBg]);

  // AUTO-BUBBLE: a viewport switch to mobile-ish width minimizes to the
  // bubble; switching back restores. Manual minimize/restore wins until the
  // next switch (see nextMinimized). Only CHANGE events apply - the initial
  // viewport never force-minimizes.
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return; // older embedders / test DOMs
    const mq = window.matchMedia(`(max-width: ${AUTO_BUBBLE_MAX_WIDTH_PX}px)`);
    const onChange = (e: MediaQueryListEvent) =>
      setMinimized((m) => nextMinimized(m, { type: "viewport", mobile: e.matches }));
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  // OUTSIDE TAP TO MINIMIZE (mobile only): pixel-hunting for the small
  // minimize button is real friction on a phone, so a tap anywhere outside
  // the card collapses it to the bubble - same result as the button, far
  // cheaper to hit. Scoped to mobile width: on desktop a stray click outside
  // a small floating panel is much more likely incidental than intentional.
  // Capture phase + native listener so it fires ahead of (and regardless of)
  // any stopPropagation on the underlying page, and a pointerdown that starts
  // INSIDE the card (e.g. dragging the header) is excluded by the contains()
  // check, so dragging is unaffected.
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    if (!active || finished || minimized || mobilePreview || popout) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!window.matchMedia(`(max-width: ${AUTO_BUBBLE_MAX_WIDTH_PX}px)`).matches) return;
      const target = e.target as Node | null;
      if (cardRef.current && target && !cardRef.current.contains(target)) {
        setMinimized(true);
      }
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [active, finished, minimized, mobilePreview, popout]);

  // POP-OUT handlers. popOut runs inside the click (popup blockers need the
  // user gesture), then corrects the placement onto another screen async.
  const popOut = React.useCallback(() => {
    const w = openPopoutWindow(window);
    if (!w) return; // blocked: stay docked, nothing else changes
    ensureQAStyles(w.document);
    setMinimized(false);
    setPopout(w);
    writePopoutPref(true);
    void moveToOtherScreen(w, window);
  }, []);
  const dockBack = React.useCallback(() => {
    setPopout((w) => {
      if (w && !w.closed) w.close();
      return null;
    });
    writePopoutPref(false);
  }, []);

  // Re-attach after a journey page hop: the window a previous page opened is
  // still there under its name; take it over instead of docking.
  React.useEffect(() => {
    if (!active || embedded || !readPopoutPref()) return;
    const w = openPopoutWindow(window, true);
    if (!w) {
      writePopoutPref(false);
      return;
    }
    ensureQAStyles(w.document);
    setPopout(w);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  // The reviewer closed the pop-out window -> dock the panel back here.
  // Leaving this page (journey hop) leaves a "loading" line in the window so
  // it never shows a dead panel while the next page boots.
  React.useEffect(() => {
    if (!popout) return;
    const t = window.setInterval(() => {
      if (popout.closed) {
        setPopout(null);
        writePopoutPref(false);
      }
    }, 400);
    const onLeave = () => {
      try {
        const root = popout.document.getElementById("qar-popout-root");
        if (root && !popout.closed) {
          root.innerHTML =
            '<div style="font:14px system-ui,sans-serif;color:#94a3b8;padding:24px">Loading the next page…</div>';
        }
      } catch {
        /* window gone */
      }
    };
    window.addEventListener("pagehide", onLeave);
    return () => {
      window.clearInterval(t);
      window.removeEventListener("pagehide", onLeave);
    };
  }, [popout]);

  // Closing this tab or exiting QA closes the pop-out with it.
  React.useEffect(() => {
    if (popout && !active) dockBack();
  }, [popout, active, dockBack]);

  // Hydrate verdicts and LAND on the first outstanding item. The DURABLE
  // server ledger is the source of truth; localStorage is only a fast cache.
  // 🚨 The store NEVER pre-approves (no seed). The round derives from
  // DEVICE-AWARE semantics: plain historical approvals are GRANDFATHERED as
  // fully approved; device-split items stay pending until every required
  // device is approved.
  React.useEffect(() => {
    ensureQAStyles();
    let cancelled = false;
    const apply = (map: VerdictMap) => {
      if (cancelled) return;
      const restored: Record<string, QAResult> = {};
      const parts: Record<string, QADevice[]> = {};
      const storedFps: Record<string, string> = {};
      const revs: Record<string, RevisitInfo> = {};
      for (const [id, v] of Object.entries(map)) {
        if (v.fp) storedFps[id] = v.fp;
        if (v.verdict) {
          const it = items.find((i) => i.id === id);
          restored[id] = { id, title: it?.title ?? id, verdict: v.verdict, note: v.note, variant: v.variant };
        } else {
          if (v.approvedDevices?.length) parts[id] = approvedDevicesOf(v);
          // Re-queue context: why is this item back + what did they say last time.
          if (v.revisitReason || v.prevVerdict) {
            revs[id] = { reason: v.revisitReason, prevVerdict: v.prevVerdict, prevNote: v.note };
          }
        }
      }
      setResults(restored);
      setPartials(parts);
      setFps(storedFps);
      setRevisits(revs);
      const rIds = items
        .filter((i) => !isFullyApproved(map[i.id], requiredDevices(i)))
        .map((i) => i.id);
      setRoundIds(rIds);
      setIndex(0);
      setFinished(rIds.length === 0);
      setHydrated(true);
    };

    // Paint from the local cache first (may be empty), then reconcile to the server.
    apply(store.load());
    void (async () => {
      const server = await store.serverLoad();
      if (cancelled || !server) return;
      store.save(server); // refresh the local cache from the durable source
      apply(server);
    })();

    return () => {
      cancelled = true;
    };
    // Run once per store; items are stable for the initial hydration snapshot.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);

  // The frozen round, resolved to items in page order.
  const roundItems = React.useMemo(() => {
    const set = new Set(roundIds);
    return items.filter((i) => set.has(i.id));
  }, [items, roundIds]);
  const roundTotal = roundItems.length;
  const current = roundItems[index] as QAReviewItem | undefined;
  const currentIsTask = !!current && isTaskItem(current);

  // Track the target element's rect: scroll it into view when the step changes,
  // then keep the spotlight glued to it on scroll/resize. Task items (no
  // selector) render as a centered card over a full-page dim instead.
  React.useEffect(() => {
    if (!active || finished || minimized || mobilePreview || !current) return;
    const el = current.selector ? document.querySelector<HTMLElement>(current.selector) : null;
    if (!el) {
      const clear = requestAnimationFrame(() => setRect(null));
      return () => cancelAnimationFrame(clear);
    }
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    let raf = 0;
    const measure = () => {
      const r = el.getBoundingClientRect();
      setRect({ top: r.top, left: r.left, width: r.width, height: r.height });
      raf = requestAnimationFrame(measure);
    };
    raf = requestAnimationFrame(measure);
    return () => cancelAnimationFrame(raf);
  }, [active, finished, minimized, mobilePreview, current, index]);

  // SYSTEM-COMPUTED live fingerprint of the current item (drives the
  // NOT-ALTERED badge - never an agent's claim).
  React.useEffect(() => {
    if (!active || finished || !current) return;
    setCurrentFp(itemFingerprint(current, document));
  }, [active, finished, current, index]);

  // SUB-HIGHLIGHT: wrap the configured words/phrases inside the anchored
  // element; fully restored when the step changes.
  React.useEffect(() => {
    if (!active || finished || minimized || mobilePreview || !current?.selector || !current.highlightWords?.length)
      return;
    const el = document.querySelector<HTMLElement>(current.selector);
    if (!el) return;
    return applySubHighlights(el, current.highlightWords);
  }, [active, finished, minimized, mobilePreview, current]);

  // Restore any existing note when revisiting a step. keepNoteRef (set by Undo)
  // wins once so Undo keeps what was typed instead of wiping the textarea.
  // Keyed on the item's ID and its stored note, never the item OBJECT: picking a
  // variant re-renders the host with a new item object (variations.current
  // changed), and keying on that wiped what the reviewer was typing.
  const currentId = current?.id;
  const storedNote = currentId ? results[currentId]?.note : undefined;
  React.useEffect(() => {
    if (keepNoteRef.current !== null) {
      setNote(keepNoteRef.current);
      keepNoteRef.current = null;
      return;
    }
    if (currentId) setNote(storedNote ?? "");
  }, [index, currentId, storedNote]);

  // Drag the panel by its header (pointer events: mouse + touch).
  const onCardDragStart = usePointerDrag(
    React.useCallback(() => {
      const r = cardRef.current?.getBoundingClientRect();
      return { x: r?.left ?? 16, y: r?.top ?? 24 };
    }, []),
    setPos,
  );

  // Drag the bubble anywhere; a plain tap/click restores the panel.
  const onBubbleDragStart = usePointerDrag(
    React.useCallback(() => {
      const r = bubbleRef.current?.getBoundingClientRect();
      return { x: r?.left ?? 16, y: r?.top ?? 24 };
    }, []),
    setBubblePos,
    React.useCallback(() => setMinimized(false), []),
  );

  // Element-picker: while picking, a click on the page (outside the panel)
  // inserts a reference to that element into the note textarea at the cursor.
  // LEFT click picks and EXITS the mode; RIGHT click picks and STAYS in the
  // mode (multi-select; the native context menu is suppressed).
  React.useEffect(() => {
    if (!picking) return;
    const pick = (e: MouseEvent, exitAfter: boolean) => {
      const el = e.target as HTMLElement | null;
      if (!el || cardRef.current?.contains(el)) return; // ignore the panel itself
      e.preventDefault();
      e.stopPropagation();
      const ref = pickedElementRef(describePickedElement(el));
      const ta = noteRef.current;
      if (ta) {
        const s = ta.selectionStart ?? note.length;
        const nv = note.slice(0, s) + ref + note.slice(s);
        setNote(nv);
        requestAnimationFrame(() => {
          ta.focus();
          const p = s + ref.length;
          ta.setSelectionRange(p, p);
        });
      } else {
        setNote((n) => n + ref);
      }
      if (exitAfter) setPicking(false);
    };
    const onClick = (e: MouseEvent) => pick(e, shouldExitPickMode("left"));
    const onContextMenu = (e: MouseEvent) => pick(e, shouldExitPickMode("right"));
    const t = window.setTimeout(() => {
      document.addEventListener("click", onClick, true);
      document.addEventListener("contextmenu", onContextMenu, true);
    }, 0);
    return () => {
      window.clearTimeout(t);
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, [picking, note]);

  const total = items.length;

  const advance = React.useCallback(() => {
    // Advance within the FROZEN round (denominator stays fixed). The decided
    // item stays in the round so Prev can walk back; finish past the last.
    setIndex((i) => {
      if (i + 1 >= roundTotal) {
        setFinished(true);
        return i;
      }
      return i + 1;
    });
  }, [roundTotal]);

  const reject = React.useCallback(() => {
    if (!current) return;
    const trimmed = note.trim() || undefined;
    const variant = current.variations?.current;
    const fp = currentFp ?? itemFingerprint(current, document) ?? undefined;
    setResults((prev) => ({
      ...prev,
      [current.id]: { id: current.id, title: current.title, verdict: "reject", note: trimmed, variant },
    }));
    if (fp) setFps((prev) => ({ ...prev, [current.id]: fp }));
    store.cancelPendingNote(current.id); // the verdict write carries the note
    store.persist(current.id, { verdict: "reject", note: trimmed, variant, fp }); // REAL-TIME
    setSessionVerdicts((prev) => ({ ...prev, [current.id]: "reject" }));
    setUndoStack((s) => [...s, current.id]);
    advance();
  }, [current, note, currentFp, store, advance]);

  /**
   * Device approvals already in effect for an item: a full approval implies
   * every required device (incl. grandfathered plain approvals); otherwise
   * the recorded partial set.
   */
  const effectiveApprovedFor = React.useCallback(
    (item: QAReviewItem): QADevice[] =>
      results[item.id]?.verdict === "approve"
        ? requiredDevices(item)
        : (partials[item.id] ?? []),
    [results, partials],
  );

  /**
   * Device-scoped approval TOGGLE. Clicking an unapproved device approves it;
   * clicking an approved one UNSETS it (the item falls back to pending when it
   * loses full approval). The item is APPROVED - and navigation advances -
   * only when every required device is approved; rejection stays whole-item.
   * Every transition persists in real time.
   */
  const approveDevice = React.useCallback(
    (device: QADevice) => {
      if (!current) return;
      const required = requiredDevices(current);
      const trimmed = note.trim() || undefined;
      const variant = current.variations?.current;
      const fp = currentFp ?? itemFingerprint(current, document) ?? undefined;
      const wasFullyApproved = results[current.id]?.verdict === "approve";
      const { devices: newDevs, action } = toggleDevice(effectiveApprovedFor(current), device);
      const complete = action === "approve" && required.every((d) => newDevs.includes(d));
      if (fp) setFps((prev) => ({ ...prev, [current.id]: fp }));
      store.cancelPendingNote(current.id);
      setUndoStack((s) => [...s, current.id]);
      if (complete) {
        setResults((prev) => ({
          ...prev,
          [current.id]: { id: current.id, title: current.title, verdict: "approve", note: trimmed, variant },
        }));
        setPartials((prev) => {
          const next = { ...prev };
          delete next[current.id];
          return next;
        });
        store.persist(current.id, { verdict: "approve", note: trimmed, variant, fp, approvedDevices: newDevs });
        setSessionVerdicts((prev) => ({ ...prev, [current.id]: "approve" }));
        advance();
        return;
      }
      // Partial approve OR unset: the item is (or returns to) pending.
      setResults((prev) => {
        if (!prev[current.id]) return prev;
        const next = { ...prev };
        delete next[current.id]; // losing full approval clears the verdict
        return next;
      });
      setPartials((prev) => ({ ...prev, [current.id]: newDevs }));
      setSessionVerdicts((prev) => {
        if (!prev[current.id]) return prev;
        const next = { ...prev };
        delete next[current.id]; // partial / unset = no session verdict
        return next;
      });
      if (action === "unset" && wasFullyApproved) {
        // The row's verdict must clear: delete it, then re-write the fields we
        // still know (note/variant/fp + remaining devices). The write-behind
        // queue guarantees the order server-side.
        store.remove(current.id);
        store.persist(current.id, { approvedDevices: newDevs, note: trimmed, variant, fp });
      } else {
        store.persist(current.id, { approvedDevices: newDevs, note: trimmed, variant, fp });
      }
      setFinished(false);
    },
    [current, note, currentFp, results, partials, store, advance, effectiveApprovedFor],
  );

  // Undo the most recent verdict/approval: drop the WHOLE item entry locally +
  // on the server (single-item invalidation) and jump back to it.
  const undo = React.useCallback(() => {
    setUndoStack((stack) => {
      if (!stack.length) return stack;
      const id = stack[stack.length - 1];
      setResults((prev) => {
        keepNoteRef.current = prev[id]?.note ?? ""; // Undo keeps the typed note
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setPartials((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      setSessionVerdicts((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      store.remove(id);
      const idx = roundItems.findIndex((i) => i.id === id);
      setFinished(false);
      if (idx >= 0) setIndex(idx);
      return stack.slice(0, -1);
    });
  }, [roundItems, store]);

  // Jump: scroll the currently-spotlighted target back into view.
  const jump = React.useCallback(() => {
    if (!current?.selector) return;
    document.querySelector(current.selector)?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [current]);

  // Full-page journey hop, preserving the QA activation query params. The
  // loading indicator persists from here until the browser unloads this page.
  const navigateTo = React.useCallback((page: QAJourneyPage) => {
    setNavigatingTo(page);
    window.location.assign(buildJourneyNavUrl(page.path, window.location.search));
  }, []);

  const prevJourneyPage = inJourney && journeyIdx > 0 ? journey!.pages[journeyIdx - 1] : null;

  const prev = React.useCallback(() => {
    if (index > 0) setIndex(index - 1);
    else if (prevJourneyPage) navigateTo(prevJourneyPage);
  }, [index, prevJourneyPage, navigateTo]);
  const next = React.useCallback(() => {
    if (index + 1 < roundTotal) setIndex(index + 1);
    else if (inJourney) setFinished(true);
  }, [index, roundTotal, inJourney]);
  const exit = React.useCallback(() => setActive(false), []);
  // Minimizing a popped-out panel docks it first: the bubble lives on the page.
  const minimize = React.useCallback(() => {
    dockBack();
    setMinimized(true);
  }, [dockBack]);

  // Round over: the finish panel shows on the page, so the pop-out closes -
  // unless a journey hop is about to load the next page, which re-attaches it.
  React.useEffect(() => {
    if (finished && popout && journeyFinishView(inJourney, journeyComplete) !== "loading") dockBack();
  }, [finished, popout, inJourney, journeyComplete, dockBack]);

  // Same-origin phone-frame URL of the CURRENT page (embed marker keeps the
  // iframe's own overlay dormant). Recomputed each time the preview opens.
  const previewUrl = React.useMemo(
    () => (mobilePreview && typeof window !== "undefined" ? buildMobilePreviewUrl(window.location.href) : null),
    [mobilePreview],
  );

  // Keep the OPEN preview aimed at the current item (0.3.7). previewUrl is keyed
  // only on `mobilePreview`, so advancing to the next item does NOT reload the
  // iframe and the onLoad scroll never fires again - without this the frame
  // stays parked wherever the previous item left it.
  const currentSelector = current?.selector;
  React.useEffect(() => {
    if (!mobilePreview || !currentSelector) return;
    return scrollPreviewToSelector(previewIframeRef.current, currentSelector);
  }, [mobilePreview, currentSelector]);

  // The device whose approval is most actionable NOW (visual hint + "A" key):
  // the detected device if required and unapproved, else the first unapproved
  // required device. ALL buttons stay clickable regardless.
  const currentRequired = current ? requiredDevices(current) : [];
  const currentApproved = current ? effectiveApprovedFor(current) : [];
  const hintDevice: QADevice | null = current
    ? currentRequired.includes(detectedDevice) && !currentApproved.includes(detectedDevice)
      ? detectedDevice
      : (currentRequired.find((d) => !currentApproved.includes(d)) ?? null)
    : null;

  // Keyboard: A approve (hint device), R reject, ←/→, U/Ctrl+Z undo, M
  // minimize, Esc exit.
  React.useEffect(() => {
    if (!active || finished || minimized) return;
    const onKey = (e: KeyboardEvent) => {
      // tagName, not instanceof: a textarea in the pop-out window belongs to
      // another realm and fails `instanceof HTMLTextAreaElement` (0.3.14).
      const tag = (e.target as Element | null)?.tagName;
      if (tag === "TEXTAREA" || tag === "INPUT") return;
      if (e.key === "a" || e.key === "A") {
        if (hintDevice) approveDevice(hintDevice);
      } else if (e.key === "r" || e.key === "R") reject();
      else if (e.key === "ArrowRight") next();
      else if (e.key === "ArrowLeft") prev();
      else if (e.key === "u" || e.key === "U" || ((e.key === "z" || e.key === "Z") && (e.ctrlKey || e.metaKey))) undo();
      else if (e.key === "m" || e.key === "M") minimize();
      else if (e.key === "Escape") exit();
    };
    window.addEventListener("keydown", onKey);
    popout?.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      popout?.removeEventListener("keydown", onKey);
    };
  }, [active, finished, minimized, reject, approveDevice, hintDevice, next, prev, exit, undo, popout, minimize]);

  // Live NAVIGATION count of the current page (unverdicted = untouched this
  // run; rejects/partials are handled - see 0.3.2).
  const liveCurrentPending = React.useCallback(
    () => items.filter((i) => !results[i.id]?.verdict && !partials[i.id]?.length).length,
    [items, results, partials],
  );

  // JOURNEY PRELOAD (0.3.5): within the final items of the round, prefetch
  // the other pages' pending counts in the background and warm the likely
  // next page with a <link rel="prefetch"> - so round exhaustion navigates
  // instantly instead of sitting on "Checking remaining pages…".
  React.useEffect(() => {
    if (!active || finished || !inJourney) return;
    if (!shouldPrefetch(index, roundTotal)) return;
    if (prefetchRef.current && isPrefetchFresh(prefetchRef.current.at, Date.now())) return;
    let cancelled = false;
    void (async () => {
      const counts = await fetchPendingCounts(stateUrl ?? DEFAULT_STATE_URL, journey!.pages);
      if (cancelled) return;
      prefetchRef.current = { counts, at: Date.now() };
      const withLive = { ...counts, [target]: liveCurrentPending() };
      const next = nextPendingPage(journey!.pages, withLive, journeyIdx);
      if (next) ensurePrefetchLink(document, buildJourneyNavUrl(next.path, window.location.search));
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, finished, inJourney, index, roundTotal]);

  // Journey-wide totals: load every page's ledger once on activation and
  // again when the round finishes (other tabs/sessions may have written).
  React.useEffect(() => {
    if (!active || !inJourney) return;
    let cancelled = false;
    void fetchJourneyVerdicts(stateUrl ?? DEFAULT_STATE_URL, journey!.pages).then((maps) => {
      if (!cancelled) setJourneyMaps(maps);
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, inJourney, finished]);

  // Journey: the moment this page's round is done, resolve the next step and
  // navigate IMMEDIATELY (no interstitial, no success popup). Uses the
  // PREFETCHED counts when fresh (instant hop); falls back to an on-demand
  // fetch otherwise. The completion panel shows ONLY when nothing is pending
  // anywhere in the journey.
  React.useEffect(() => {
    if (!finished || !active || !inJourney) {
      setJourneyComplete(false);
      return;
    }
    let cancelled = false;
    void (async () => {
      const cached = prefetchRef.current;
      const counts =
        cached && isPrefetchFresh(cached.at, Date.now())
          ? { ...cached.counts }
          : await fetchPendingCounts(stateUrl ?? DEFAULT_STATE_URL, journey!.pages);
      if (cancelled) return;
      // Current page from LIVE state, with NAVIGATION semantics (0.3.2).
      counts[target] = liveCurrentPending();
      setJourneyCounts(counts);
      const action = resolveFinishAction(journey!.pages, counts, journeyIdx);
      if (action.kind === "navigate") navigateTo(action.page); // IMMEDIATE
      else setJourneyComplete(true);
    })();
    return () => {
      cancelled = true;
    };
    // Resolve once per finish; results are frozen while finished.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished, active, inJourney]);

  const buildPayload = React.useCallback((): QASubmission => {
    const merged = items.map(
      (it) => results[it.id] ?? { id: it.id, title: it.title, verdict: "skipped" as const },
    );
    const approved = merged.filter((r) => r.verdict === "approve").length;
    const rejected = merged.filter((r) => r.verdict === "reject").length;
    return {
      target,
      reviewer: undefined,
      approved,
      rejected,
      total: items.length,
      results: merged,
    };
  }, [items, results, target]);

  const copyResults = React.useCallback(() => {
    const json = JSON.stringify(buildPayload().results, null, 2);
    navigator.clipboard.writeText(json).then(
      () => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1500);
      },
      () => {
        window.prompt("Copy QA results:", json);
      },
    );
  }, [buildPayload]);

  /**
   * Write `text` to the clipboard, falling back to a prompt when the API is
   * unavailable (insecure origin, permission denied). One place, so the single
   * and the collected copy cannot diverge.
   */
  const writeClipboard = React.useCallback((text: string, label: string) => {
    navigator.clipboard.writeText(text).then(
      () => {
        setRefCopied(true);
        window.setTimeout(() => setRefCopied(false), 1500);
      },
      () => {
        window.prompt(label, text);
      },
    );
  }, []);

  const copyRef = React.useCallback(() => {
    if (!current) return;
    const line = formatQARef(target, current.id, current.title);
    // A plain click REPLACES, and therefore also ends a collection run - so the
    // way out of a half-built list is the same button you started with.
    setRefBuffer([]);
    writeClipboard(line, "Copy QA reference:");
  }, [current, target, writeClipboard]);

  /**
   * 🚨 COLLECT SEVERAL REFERENCES, PASTE THEM ONCE (Arty 2026-08-09: "qa
   * interactive component - should have right click option on 'copy ref' button,
   * to include an 'append to current clipboard'. Which should pretty much let us
   * collect multiple references together to be able to paste them all in one.
   * This way I would be able to copy multiple references in a single sweep and
   * then paste them all together into claude code").
   *
   * 🚨 IT ACCUMULATES IN THE PANEL, NOT BY READING THE CLIPBOARD.
   * `navigator.clipboard.readText()` is the obvious implementation and the wrong
   * one: it needs a separate permission that Firefox does not grant to a page at
   * all, and on a grant it would append to WHATEVER is on the clipboard -
   * including a password manager's payload or the pasta the operator copied a
   * minute ago off this very board. Keeping the list in the panel means the
   * button can only ever append references it produced itself.
   */
  const appendRef = React.useCallback(() => {
    if (!current) return;
    const line = formatQARef(target, current.id, current.title);
    setRefBuffer((prev) => {
      // Right-clicking the same item twice is a slip, not a request for a
      // duplicate - so it is idempotent rather than additive.
      const next = prev.includes(line) ? prev : [...prev, line];
      writeClipboard(next.join("\n"), "Copy QA references:");
      return next;
    });
  }, [current, target, writeClipboard]);

  // Persist the completed run as a session snapshot via the submit endpoint.
  const saveToDb = React.useCallback(async () => {
    if (!submitUrl) return;
    setSave({ status: "saving" });
    try {
      const res = await fetch(submitUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPayload()),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      if (res.ok && data?.ok) setSave({ status: "ok" });
      else setSave({ status: "error", message: data?.error || `HTTP ${res.status}` });
    } catch {
      setSave({ status: "error", message: "Network error - use Copy JSON instead." });
    }
  }, [submitUrl, buildPayload]);

  // 🚨 The run snapshot saves ITSELF when a round finishes (0.3.13). It used to
  // be a "Save session snapshot (optional)" button, which asked the reviewer to
  // make a decision with no stake in it: Arty 2026-10-07, "Either save it or
  // don't save it. If it's useful, save it... Why did you ask me to click that
  // button instead?" Once per finish; a failure surfaces as a warning only.
  const snapshotDoneRef = React.useRef(false);
  React.useEffect(() => {
    if (!finished) {
      snapshotDoneRef.current = false;
      return;
    }
    // Nothing decided this round = nothing to snapshot.
    if (!submitUrl || snapshotDoneRef.current || Object.keys(sessionVerdicts).length === 0) return;
    snapshotDoneRef.current = true;
    void saveToDb();
  }, [finished, submitUrl, saveToDb, sessionVerdicts]);

  if (!active || !hydrated || typeof document === "undefined") return null;

  // Where the review card renders: the pop-out window's root, or this page.
  const popoutRoot = popout && !popout.closed ? popout.document.getElementById("qar-popout-root") : null;
  const wrapCard = (card: React.ReactElement) => (popoutRoot ? createPortal(card, popoutRoot) : card);

  // Inline CSS-variable overrides for the injected default theme.
  const themeStyle = {
    ...(theme?.accent ? { "--qar-accent": theme.accent } : null),
    ...(theme?.accentContrast ? { "--qar-accent-contrast": theme.accentContrast } : null),
    ...(theme?.panelBg ? { "--qar-panel-bg": theme.panelBg } : null),
    ...(theme?.inputBg ? { "--qar-input-bg": theme.inputBg } : null),
  } as React.CSSProperties;

  // LEDGER (all-time on this page) vs THIS ROUND (acted on in this run).
  const approved = Object.values(results).filter((r) => r.verdict === "approve").length;
  const rejected = Object.values(results).filter((r) => r.verdict === "reject").length;
  const liveMap: VerdictMap = Object.fromEntries(
    Object.values(results).map((r) => [r.id, { verdict: r.verdict as QAVerdict }]),
  );
  const journeyTally =
    inJourney && journeyMaps ? tallyJourney(journey!.pages, journeyMaps, { [target]: liveMap }) : null;
  const sessionApproved = Object.values(sessionVerdicts).filter((v) => v === "approve").length;
  const sessionRejected = Object.values(sessionVerdicts).filter((v) => v === "reject").length;

  /* ------------------------------ finish panel ------------------------------ */
  if (finished) {
    // In a journey the overlay navigates away IMMEDIATELY when other pages
    // are pending. Show an UNMISTAKABLE loading state from the moment the
    // round exhausts until the next page unloads this one - never a blank
    // screen (0.3.1: a reviewer almost exited thinking the review was done).
    if (journeyFinishView(inJourney, journeyComplete) === "loading") {
      return createPortal(
        <div className="qar-theme qar-finish-backdrop" style={themeStyle}>
          <div className="qar-loading-card" role="status" aria-live="polite">
            <div className="qar-spinner" aria-hidden />
            {navigatingTo
              ? `Loading ${navigatingTo.label ?? navigatingTo.path}…`
              : "Checking remaining pages…"}
            <span className="qar-muted" style={{ fontSize: 11, fontWeight: 400 }}>
              The review continues on the next page - do not close this tab.
            </span>
          </div>
        </div>,
        document.body,
      );
    }
    return createPortal(
      <div className="qar-theme qar-finish-backdrop" style={themeStyle}>
        <div className="qar-finish-card">
          <PartyPopper className="qar-finish-icon" size={40} aria-hidden />
          <h2 className="qar-finish-title">{inJourney ? "Journey complete" : "QA review complete"}</h2>
          <p className="qar-finish-stats" data-qatip="Verdicts you recorded in THIS review run">
            <span className="qar-green">{sessionApproved} approved</span> ·{" "}
            <span className="qar-red">{sessionRejected} rejected</span> · this round
          </p>
          <p
            className="qar-finish-alltime"
            data-qatip="Ledger totals for this page across all runs (durable review database)"
          >
            this page, all runs: {approved} approved · {rejected} rejected · {total} items
          </p>
          {journeyTally && (
            <p
              className="qar-finish-alltime"
              data-qatip="Ledger totals across every page of this journey"
            >
              whole journey: {journeyTally.approved} approved · {journeyTally.rejected} rejected ·{" "}
              {journeyTally.total} items
            </p>
          )}

          <p
            className="qar-finish-autosaved"
            data-qatip="Every verdict was written to the server ledger the moment you decided it"
          >
            <Database size={14} aria-hidden /> Auto-saved to the review database as you go.
          </p>

          {inJourney && journeyCounts && (
            <div className="qar-journey">
              {journey!.pages.map((p, i) => {
                const left = journeyCounts[p.target] ?? 0;
                return (
                  <div key={p.target} className={`qar-journey-row${i === journeyIdx ? " qar-current" : ""}`}>
                    <span>
                      {p.label ?? p.path}
                      {i === journeyIdx ? " (here)" : ""}
                    </span>
                    <span className={left === 0 ? "qar-journey-done" : "qar-journey-left"}>
                      {left === 0 ? "✓ done" : `${left} left`}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          <div className="qar-finish-actions">
            {save.status === "error" && (
              <p className="qar-warn">Run snapshot not saved: {save.message}</p>
            )}
            <button
              type="button"
              onClick={copyResults}
              className="qar-btn-outline-accent"
              data-qatip="Copy all verdicts of this page as JSON"
            >
              <ClipboardCopy size={16} aria-hidden />
              {copied ? "Copied!" : "Copy JSON"}
            </button>
            {roundTotal > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFinished(false);
                  // 🚨 THE LAST ITEM, NOT THE FIRST (Arty 2026-08-09: "Clicking
                  // on 'Back to review' in the QA interactive panel should go to
                  // the last item and not to the first item - as if it was undo
                  // instead of restart"). You press this having just finished,
                  // because of something about the item you just judged. Landing
                  // on item 1 of forty makes the button a restart, and getting
                  // back to where you were means clicking Next until you arrive.
                  setIndex(Math.max(0, roundTotal - 1));
                }}
                className="qar-btn-outline"
                data-qatip="Go back to the last item you reviewed"
              >
                Back to review
              </button>
            )}
            <button type="button" onClick={exit} className="qar-btn-ghost">
              Exit QA mode
            </button>
          </div>
        </div>
      </div>,
      document.body,
    );
  }

  if (!current) return null;

  /* ---------------------------- minimized bubble ---------------------------- */
  if (minimized) {
    const bubbleStyle: React.CSSProperties = bubblePos
      ? { top: bubblePos.y, left: bubblePos.x }
      : { bottom: 24, left: 24 }; // 0.3.6: dock LEFT by default (still draggable)
    return createPortal(
      <div
        ref={bubbleRef}
        className="qar-theme qar-bubble"
        style={{ ...themeStyle, ...bubbleStyle }}
        onPointerDown={onBubbleDragStart}
        role="button"
        aria-label="Restore the QA review panel"
        data-qatip="QA review - items left on this page (tap to restore, drag to move)"
      >
        <ClipboardCheck size={24} aria-hidden />
        <span className="qar-bubble-count">{Math.max(roundTotal - index, 0)}</span>
      </div>,
      document.body,
    );
  }

  const existing = results[current.id]?.verdict;
  const approvedCount = items.filter((it) => results[it.id]?.verdict === "approve").length;
  // Decided-this-round = verdicts recorded in THIS run (not hydrated history).
  const decidedInRound = Object.keys(sessionVerdicts).length;
  const hasNext = index < roundTotal - 1 || inJourney;
  const hasPrev = index > 0 || !!prevJourneyPage;
  const codename = codenameFor(target, current.id);
  // NOT-ALTERED poka-yoke: system-computed comparison of the stored
  // fingerprint (last verdict / pre-invalidation) vs the page content NOW.
  const currentRevisit = !existing ? revisits[current.id] : undefined;
  const fpStatus =
    existing === "reject" || currentRevisit
      ? fingerprintStatus(fps[current.id], currentFp)
      : null;
  // Re-queue context card block ("Back for review: ...", prior verdict).
  const revisitDisplay = describeRevisit(currentRevisit, fpStatus);
  const partialApproved = currentApproved.filter((d) => currentRequired.includes(d));
  const multiDevice = currentRequired.length > 1;

  return createPortal(
    <>
      {/* MOBILE PREVIEW (0.3.5): phone-sized same-origin iframe on a dimmed
          backdrop - lets Approve Mobile be exercised on desktop. The QA card
          stays usable on top. */}
      {mobilePreview && previewUrl && (
        <div className="qar-theme qar-preview-backdrop" style={themeStyle}>
          <div className="qar-preview-frame">
            <iframe
              ref={previewIframeRef}
              src={previewUrl}
              title="Mobile preview of the current page"
              width={MOBILE_PREVIEW_WIDTH}
              height={MOBILE_PREVIEW_HEIGHT}
              onLoad={() => {
                // Sync the current item's live variant into the freshly loaded
                // frame so it opens already matching the parent selection.
                const v = current?.variations?.current;
                if (current && typeof v === "number") {
                  postVariantToPreview(previewIframeRef.current, current.id, v);
                }
                // ...and scroll the frame to the section under review, rather
                // than leaving the reviewer at the top of the page (0.3.7).
                scrollPreviewToSelector(previewIframeRef.current, current?.selector);
              }}
            />
            <button
              type="button"
              onClick={() => setMobilePreview(false)}
              aria-label="Close the mobile preview"
              data-qatip="Close the mobile preview and return to the normal page"
              className="qar-preview-close"
            >
              <X size={16} />
            </button>
          </div>
        </div>
      )}

      {/* Spotlight: a box-shadow-spread dim over everything except the target.
          Task items get a plain full-page dim (no spotlight hole). */}
      {mobilePreview ? null : rect && !currentIsTask ? (
        <div
          aria-hidden
          className="qar-theme qar-spotlight"
          style={{
            ...themeStyle,
            top: rect.top - RING,
            left: rect.left - RING,
            width: rect.width + RING * 2,
            height: rect.height + RING * 2,
          }}
        />
      ) : (
        <div aria-hidden className="qar-theme qar-dim" style={themeStyle} />
      )}

      {/* Review card - in the pop-out window when popped out (0.3.14). */}
      {wrapCard(
      <div
        ref={cardRef}
        className="qar-theme qar-card"
        data-qar-popped={popoutRoot ? "" : undefined}
        style={{
          ...themeStyle,
          ...(popoutRoot
            ? { top: 0, left: 0, width: "100%", height: "100%", borderRadius: 0, border: "none" }
            : {
                ...(pos
                  ? { top: pos.y, left: pos.x }
                  : currentIsTask
                    ? { top: "50%", left: "50%", transform: "translate(-50%, -50%)" }
                    : { top: 24, left: 16 }),
                width: CARD_W,
                height: CARD_H,
              }),
        }}
      >
        <div
          className="qar-card-header"
          onPointerDown={popoutRoot ? undefined : onCardDragStart}
          style={{ cursor: popoutRoot ? "default" : "move" }}
        >
          <span
            className="qar-counter"
            data-qatip={`Position in this page's review round${
              inJourney ? " · journey progress across the reviewed pages" : ""
            }. Drag this bar to move the panel.`}
          >
            {index + 1} of {roundTotal} to review
            {inJourney && (
              <span className="qar-muted">
                {" "}
                · page {journeyIdx + 1}/{journey!.pages.length}
              </span>
            )}
          </span>
          <span className="qar-header-tools">
            {current.device && (
              <span data-qatip={DEVICE_EMOJI_TIP[current.device] ?? "target viewport(s)"}>{current.device}</span>
            )}
            {!currentIsTask && (
              <button
                type="button"
                onClick={jump}
                aria-label="Jump to the highlighted section"
                data-qatip="Jump: scroll to the highlighted section"
                className="qar-tool-btn"
              >
                <Locate size={14} />
              </button>
            )}
            <button
              type="button"
              onClick={undo}
              disabled={!undoStack.length}
              aria-label="Undo the last approve/reject"
              data-qatip="Undo the last approve/reject (U or Ctrl+Z)"
              className="qar-tool-btn"
            >
              <Undo2 size={14} />
            </button>
            <button
              type="button"
              onClick={() => setMobilePreview((v) => !v)}
              aria-label="Toggle the mobile preview"
              data-qatip="Mobile preview: view this page in a phone-sized frame (for Approve Mobile on desktop)"
              className={`qar-tool-btn${mobilePreview ? " qar-picking" : ""}`}
            >
              <Smartphone size={14} />
            </button>
            <button
              type="button"
              onClick={popoutRoot ? dockBack : popOut}
              aria-label={popoutRoot ? "Dock the panel back into the page" : "Pop the panel out to its own window"}
              data-qatip={
                popoutRoot
                  ? "Dock: bring the panel back into the page (closing this window does the same)"
                  : "Pop out: move the panel to its own window, on your other screen"
              }
              className="qar-tool-btn"
            >
              {popoutRoot ? <PanelLeftClose size={14} /> : <PictureInPicture2 size={14} />}
            </button>
            <button
              type="button"
              onClick={minimize}
              aria-label="Minimize to a floating bubble"
              data-qatip="Minimize: collapse into a floating bubble (M). Tap the bubble to restore."
              className="qar-tool-btn"
            >
              <Minimize2 size={14} />
            </button>
            <button
              type="button"
              onClick={exit}
              aria-label="Exit QA mode"
              data-qatip="Exit QA mode (Esc)"
              className="qar-close-btn"
            >
              <X size={16} />
            </button>
          </span>
        </div>

        <div className="qar-ref-row">
          <span
            className="qar-codename"
            data-qatip="Stable codename for this item - say or paste it to reference the item in chat"
          >
            {codename}
          </span>
          <button
            type="button"
            onClick={copyRef}
            onContextMenu={(e) => {
              e.preventDefault();
              appendRef();
            }}
            className="qar-pick-btn"
            data-qatip="Click: copy this item's reference line. Right-click: ADD it to the ones already collected, so several can be pasted at once."
          >
            <ClipboardCopy size={12} />{" "}
            {refCopied
              ? refBuffer.length > 1
                ? `Copied ${refBuffer.length}!`
                : "Copied!"
              : refBuffer.length > 0
                ? `Copy ref (${refBuffer.length} collected)`
                : "Copy ref"}
          </button>
        </div>

        {/* Scrollable middle so the card keeps a STATIC height; the note field
            stretches to fill the space above the action buttons. */}
        <div className="qar-card-body">
          {!rect && !currentIsTask && (
            <p className="qar-warn">
              Target not on this viewport ({current.selector}) - may be a mobile-only element.
            </p>
          )}

          <h3 className="qar-item-title">{current.title}</h3>
          {current.sub && (
            <div className="qar-item-sub">
              {current.sub
                .split("\n")
                .map((line) => line.trim())
                .filter(Boolean)
                .map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
            </div>
          )}

          {current.action && (
            <a
              className="qar-action-link"
              href={current.action.href}
              target="_blank"
              rel="noopener noreferrer"
              data-qatip={`Open ${current.action.href} in a new tab`}
            >
              <ExternalLink size={14} aria-hidden /> {current.action.label ?? "Open"}
            </a>
          )}

          {/* Re-queue context (0.3.3): WHY the item is back + prior verdict. */}
          {revisitDisplay?.headline && (
            <p className="qar-revisit" data-qatip="Why this item was re-queued for your review">
              ↻ {revisitDisplay.headline}
            </p>
          )}
          {revisitDisplay?.notAltered && (
            <p
              className="qar-fp-unchanged"
              data-qatip="The content hash equals the hash recorded at your rejection - it was not altered"
            >
              ⚠ NOT ALTERED since your rejection
              {currentRevisit?.prevNote && <small>Your rejection note: {currentRevisit.prevNote}</small>}
            </p>
          )}
          {revisitDisplay?.prior && !revisitDisplay.notAltered && (
            <p className="qar-revisit-prior" data-qatip="Your verdict before this item was re-queued">
              {revisitDisplay.prior}
            </p>
          )}

          {/* NOT-ALTERED poka-yoke (system-computed, never an agent's claim). */}
          {!revisitDisplay && fpStatus === "unchanged" && (
            <p
              className="qar-fp-unchanged"
              data-qatip="The content hash equals the hash recorded when you rejected this item - it was not altered"
            >
              ⚠ NOT ALTERED since your rejection
              {results[current.id]?.note && <small>Your rejection note: {results[current.id]!.note}</small>}
            </p>
          )}
          {!revisitDisplay && fpStatus === "changed" && (
            <p
              className="qar-fp-changed"
              data-qatip="The content hash differs from the one recorded at your last verdict"
            >
              Changed since your last review.
            </p>
          )}

          {existing && fpStatus !== "unchanged" && (
            <p className={`qar-recorded ${existing === "approve" ? "qar-recorded-approve" : "qar-recorded-reject"}`}>
              Recorded: {existing}
            </p>
          )}

          {multiDevice && partialApproved.length > 0 && (
            <p
              className="qar-partial-note"
              data-qatip="Approved on some required devices; the item stays pending until all are approved"
            >
              {partialApproved.map((d) => DEVICE_LABEL[d]).join(" + ")} approved ✓ - awaiting{" "}
              {currentRequired
                .filter((d) => !partialApproved.includes(d))
                .map((d) => DEVICE_LABEL[d])
                .join(" + ")}
            </p>
          )}

          {current.variations && (
            <div className="qar-var-wrap">
              <p className="qar-var-label">Preview a variation (click to swap live)</p>
              <div className="qar-var-btns">
                {Array.from({ length: current.variations.count }, (_, k) => {
                  const v = k + 1;
                  const on = current.variations!.current === v;
                  return (
                    <button
                      key={v}
                      type="button"
                      onClick={() => {
                        current.variations!.onSelect(v); // apply on the parent page
                        // ...and propagate into the OPEN preview iframe live.
                        if (mobilePreview) postVariantToPreview(previewIframeRef.current, current.id, v);
                      }}
                      className={`qar-var-btn${on ? " qar-on" : ""}`}
                      data-qatip={`Preview variant ${v} live on the page${
                        mobilePreview ? " and in the phone preview" : ""
                      }`}
                    >
                      {v}
                    </button>
                  );
                })}
              </div>
              <p className="qar-var-note">Approving records variant #{current.variations.current}.</p>
            </div>
          )}

          <div className="qar-note-row">
            <span className="qar-note-label">Note</span>
            <button
              type="button"
              onClick={() => setPicking((p) => !p)}
              data-qatip="Click, then click any element on the page to drop a reference into the note. Left click picks + exits; RIGHT click picks and stays for multi-select."
              className={`qar-pick-btn${picking ? " qar-picking" : ""}`}
            >
              <Crosshair size={12} /> {picking ? "Click an element… (right-click = pick more)" : "Pick element"}
            </button>
          </div>
          <textarea
            ref={noteRef}
            value={note}
            onChange={(e) => {
              setNote(e.target.value);
              // REAL-TIME note persistence (debounced): typed notes reach the
              // durable ledger even if the item is never re-verdicted.
              if (current) store.persistNoteDebounced(current.id, e.target.value);
            }}
            placeholder="Optional note (esp. on reject). Use 'Pick element' to reference a spot on the page…"
            className="qar-note-input"
          />
        </div>

        <div className="qar-actions">
          <button
            type="button"
            onClick={prev}
            disabled={!hasPrev}
            aria-label="Previous item"
            data-qatip={
              index === 0 && prevJourneyPage
                ? `Back to ${prevJourneyPage.label ?? prevJourneyPage.path}`
                : "Previous item (←)"
            }
            className="qar-nav-btn"
          >
            <ChevronLeft size={16} />
          </button>
          <button type="button" onClick={reject} className="qar-reject-btn" data-qatip="Reject this item (R)">
            <X size={16} /> Reject
          </button>
          {currentRequired.map((d) => {
            const done = partialApproved.includes(d);
            const isHint = hintDevice === d;
            const cls = multiDevice
              ? `${isHint ? "qar-approve-btn" : "qar-approve-alt"}${done ? " qar-dev-done" : ""}`
              : "qar-approve-btn";
            return (
              <button
                key={d}
                type="button"
                onClick={() => approveDevice(d)}
                className={cls}
                data-qatip={`${DEVICE_TOOLTIP[d]}${isHint ? " (A)" : ""}${done ? " - already approved" : ""}`}
              >
                {multiDevice ? (
                  d === "pc" ? (
                    <Monitor size={16} aria-hidden />
                  ) : (
                    <Smartphone size={16} aria-hidden />
                  )
                ) : (
                  <Check size={16} aria-hidden />
                )}
                {multiDevice ? `${done ? "✓ " : ""}${DEVICE_LABEL[d]}` : "Approve"}
              </button>
            );
          })}
          <button
            type="button"
            onClick={next}
            disabled={!hasNext}
            aria-label="Next item"
            data-qatip={
              index >= roundTotal - 1 && inJourney
                ? "Finish this page and continue the journey (→)"
                : "Next item (→)"
            }
            className="qar-nav-btn"
          >
            <ChevronRight size={16} />
          </button>
        </div>

        <div className="qar-footer">
          <span data-qatip="Keyboard shortcuts">keys: A approve · R reject · ←/→ · U undo · M minimize · Esc</span>
          <span>
            <span className="qar-footer-green" data-qatip="Items decided in this round">
              {decidedInRound}/{roundTotal} this round
            </span>{" "}
            {journeyTally ? (
              <span data-qatip="Ledger totals across every page of this journey">
                · journey: {journeyTally.approved} approved · {journeyTally.rejected} rejected
              </span>
            ) : (
              <span data-qatip="Items on this page across all runs (ledger)">
                · this page: {approvedCount} approved · {rejected} rejected
              </span>
            )}
          </span>
        </div>
      </div>,
      )}
    </>,
    document.body,
  );
}
