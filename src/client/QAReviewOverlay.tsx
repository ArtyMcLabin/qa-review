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
// - 0.4.0: the panel is PLACED beside the highlight (over its emptiest part
//   when it must overlap) and the panel + bubble keep clear of the page's own
//   floaters; an outside click minimizes and is swallowed (an overlay); a
//   ghost shows where it minimized to; right-click the arrows to jump to the
//   start/end and back; arrows work from an empty note; drag from any empty
//   area; reviewer-created TOPICS; two NOT-ALTERED states (pending fix pass vs
//   still unchanged after one); the pop-out wears the page's styles.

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
  Plus,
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
  mirrorHostStyles,
  moveToOtherScreen,
  openPopoutWindow,
  requestScreens,
  readPopoutPref,
  writePopoutPref,
} from "./popout.js";
import {
  collectContentBoxes,
  collectFloaterBoxes,
  panelCanStay,
  placeBubble,
  placePanel,
  type Box,
} from "./placement.js";
import {
  arrowNavigation,
  canStartPanelDrag,
  classifyOutsidePointer,
  dragFactsFor,
  estimateTooltipSize,
  fieldText,
  isOverlayChrome,
  isTextField,
  tooltipPlacement,
} from "./interaction.js";
import { applyJump, jumpMenuOptions } from "./jump.js";
import { notAlteredState } from "./alteration.js";
import { buildAnchorSelector, newTopicId, topicItem, topicItemsFromMap } from "./topics.js";
import { flyGhost, prefersReducedMotion, pulse } from "./motion.js";
import { EMPTY_TOPIC_DRAFT, TopicComposer, type TopicDraft } from "./TopicComposer.js";

const RING = 8; // px padding of the spotlight around the target
const CARD_W = 340;
const CARD_H = 544;
const BUBBLE_SIZE = 52;
/** Consecutive identical rect frames that count as "the scroll has settled". */
const SETTLE_FRAMES = 6;
/** Undo-stack entry marking the CREATION of a topic (undo removes the topic). */
const TOPIC_CREATED = "\u0000topic-created:";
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
  /**
   * Extra floaters the panel and the minimized bubble must not cover (0.4.0),
   * e.g. `['[data-testid="chat-button"]', '[data-testid="chat-panel"]']`.
   * Visible `position: fixed` elements are detected automatically; list here
   * anything the scan cannot see as a floater (or to be explicit).
   */
  avoidSelectors?: string[];
}

type Rect = { top: number; left: number; width: number; height: number };

function boxOf(el: Element): Box {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height };
}

function viewportOf(win: Window): { width: number; height: number } {
  const de = win.document.documentElement;
  return { width: de.clientWidth || win.innerWidth, height: de.clientHeight || win.innerHeight };
}

/**
 * Insert `ref` into a textarea at its caret (or append), and put the caret
 * after it. Shared by the item note and the new-topic note.
 */
function insertAtCaret(
  ta: HTMLTextAreaElement | null,
  current: string,
  ref: string,
  set: (v: string) => void,
): string {
  if (!ta) {
    const nv = current + ref;
    set(nv);
    return nv;
  }
  const s = ta.selectionStart ?? current.length;
  const nv = current.slice(0, s) + ref + current.slice(s);
  set(nv);
  requestAnimationFrame(() => {
    ta.focus();
    const p = s + ref.length;
    ta.setSelectionRange(p, p);
  });
  return nv;
}

/**
 * After an outside click was turned into "minimize", the rest of that gesture
 * (mousedown / mouseup / click) must not reach the page either: the click is
 * dispatched AFTER pointerdown, so swallowing pointerdown alone lets it
 * through. One-shot, removed right after the gesture's pointerup.
 */
function swallowRestOfGesture(doc: Document): void {
  const win = doc.defaultView;
  if (!win) return;
  const kill = (e: Event) => {
    e.preventDefault();
    e.stopPropagation();
    e.stopImmediatePropagation();
  };
  const types = ["mousedown", "mouseup", "click", "dblclick"] as const;
  const cleanup = () => {
    for (const t of types) win.removeEventListener(t, kill, true);
    win.removeEventListener("pointerup", onUp, true);
    win.removeEventListener("pointercancel", onUp, true);
  };
  const onUp = () => win.setTimeout(cleanup, 0);
  for (const t of types) win.addEventListener(t, kill, true);
  win.addEventListener("pointerup", onUp, true);
  win.addEventListener("pointercancel", onUp, true);
  win.setTimeout(cleanup, 3000); // safety net: never leave the page deaf
}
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
  avoidSelectors,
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
  // A second screen is connected but the window is not on it yet: the browser
  // is still "asking" the reviewer, or it "refused". The panel says so instead
  // of failing silently (0.4.1).
  const [popoutHint, setPopoutHint] = React.useState<"asking" | "refused" | null>(null);
  // 0.4.0 - reviewer-created topics (ledger rows carrying their own title).
  const [topicItems, setTopicItems] = React.useState<QAReviewItem[]>([]);
  const [composing, setComposing] = React.useState(false);
  const [draft, setDraft] = React.useState<TopicDraft>(EMPTY_TOPIC_DRAFT);
  const draftNoteRef = React.useRef<HTMLTextAreaElement>(null);
  // 0.4.0 - when each standing verdict was given + the round-handled marker
  // (the two NOT-ALTERED states).
  const [verdictAts, setVerdictAts] = React.useState<Record<string, string>>({});
  const [roundHandledAt, setRoundHandledAt] = React.useState<string | null>(null);
  // 0.4.0 - automatic panel placement next to the highlight (pos = a manual
  // drag, which wins until the next item) and the bubble's computed dock.
  const [autoPos, setAutoPos] = React.useState<XY | null>(null);
  const [bubbleAuto, setBubbleAuto] = React.useState<XY | null>(null);
  const pointerInCardRef = React.useRef(false);
  const pendingPlaceRef = React.useRef<XY | null>(null);
  const avoidRef = React.useRef(avoidSelectors);
  avoidRef.current = avoidSelectors;
  // 0.4.0 - jump menu on the arrows + the one saved jump-from position.
  const [jumpMark, setJumpMark] = React.useState<number | null>(null);
  const [jumpMenu, setJumpMenu] = React.useState<"prev" | "next" | null>(null);
  // 0.4.0 - minimize/restore motion: the box the ghost flies FROM.
  const flyFromRef = React.useRef<Box | null>(null);
  // Selector of what is spotlighted now (the current item, or the anchor of a
  // topic being composed) - read by native listeners.
  const spotSelectorRef = React.useRef<string | undefined>(undefined);

  // Page items first, then the reviewer's own topics (never a duplicate id).
  const allItems = React.useMemo(() => {
    if (!topicItems.length) return items;
    const own = new Set(items.map((i) => i.id));
    return [...items, ...topicItems.filter((t) => !own.has(t.id))];
  }, [items, topicItems]);
  const topicIds = React.useMemo(() => new Set(topicItems.map((t) => t.id)), [topicItems]);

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
  // Where the bubble docks right now: bottom-left unless another floater is
  // there (0.4.0). Computed at minimize time so the very first bubble frame
  // (and the fly-in animation) already lands on the free spot.
  const computeBubbleDock = React.useCallback(
    (): XY => {
      const p = placeBubble({
        viewport: viewportOf(window),
        size: BUBBLE_SIZE,
        obstacles: collectFloaterBoxes(document, avoidRef.current ?? []),
      });
      return { x: p.left, y: p.top };
    },
    [],
  );

  /** Collapse to the bubble, remembering where the panel was (for the fly-in). */
  const collapse = React.useCallback(() => {
    const card = cardRef.current;
    flyFromRef.current = card && card.ownerDocument === document ? boxOf(card) : null;
    setBubbleAuto(computeBubbleDock());
    setMinimized(true);
  }, [computeBubbleDock]);

  /** Restore from the bubble, remembering where the bubble was (for the fly-out). */
  const restore = React.useCallback(() => {
    flyFromRef.current = bubbleRef.current ? boxOf(bubbleRef.current) : null;
    setMinimized(false);
  }, []);

  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return; // older embedders / test DOMs
    const mq = window.matchMedia(`(max-width: ${AUTO_BUBBLE_MAX_WIDTH_PX}px)`);
    const onChange = (e: MediaQueryListEvent) => {
      if (nextMinimized(false, { type: "viewport", mobile: e.matches })) collapse();
      else restore();
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [collapse, restore]);

  // OUTSIDE CLICK MINIMIZES, AND IS SWALLOWED (0.4.0; mobile-only since
  // 0.3.10). Arty, 2026-12-28: a click outside both the highlight and the
  // panel "should just trigger minimization ... and should not go through. It
  // should treat it as an overlay in this sense." Clicks on the highlighted
  // element still reach it (that is what is under review). Capture phase +
  // native listener so it runs before the page's own handlers. Off while
  // picking an element (the picker owns page clicks then) and while popped
  // out (there is no panel on this page to protect).
  React.useEffect(() => {
    if (!active || finished || minimized || mobilePreview || popout || picking) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      const sel = spotSelectorRef.current;
      const hl = sel ? document.querySelector(sel) : null;
      const r = hl ? hl.getBoundingClientRect() : null;
      const verdict = classifyOutsidePointer({
        button: typeof e.button === "number" ? e.button : 0,
        pointerType: e.pointerType ?? "",
        insideChrome: isOverlayChrome(target),
        insideHighlightElement: !!(hl && target && hl.contains(target)),
        x: e.clientX,
        y: e.clientY,
        highlight: r ? { left: r.left - RING, top: r.top - RING, width: r.width + RING * 2, height: r.height + RING * 2 } : null,
        contentWidth: document.documentElement.clientWidth,
        contentHeight: document.documentElement.clientHeight,
      });
      if (verdict === "pass") return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      swallowRestOfGesture(document);
      setJumpMenu(null);
      collapse();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => document.removeEventListener("pointerdown", onPointerDown, true);
  }, [active, finished, minimized, mobilePreview, popout, picking, collapse]);

  // POP-OUT handlers. popOut runs inside the click (popup blockers need the
  // user gesture), then corrects the placement onto another screen async.
  const popOut = React.useCallback(() => {
    // Asked BEFORE window.open: opening uses up the click the browser needs to
    // show its permission prompt (popout.ts header).
    const screens = requestScreens(window);
    const w = openPopoutWindow(window);
    if (!w) return; // blocked: stay docked, nothing else changes
    ensureQAStyles(w.document);
    mirrorHostStyles(w.document, document);
    setMinimized(false);
    setPopout(w);
    writePopoutPref(true);
    setPopoutHint(null);
    // Already allowed = answered within milliseconds, so no hint flashes.
    const asking = window.setTimeout(() => setPopoutHint("asking"), 500);
    void moveToOtherScreen(w, screens, window).then((r) => {
      window.clearTimeout(asking);
      setPopoutHint(r === "refused" ? "refused" : null);
    });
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
    mirrorHostStyles(w.document, document);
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
      const ats: Record<string, string> = {};
      // Reviewer-created topics live in the same ledger (0.4.0).
      const topics = topicItemsFromMap(map).filter((t) => !items.some((i) => i.id === t.id));
      const every = [...items, ...topics];
      for (const [id, v] of Object.entries(map)) {
        if (v.fp) storedFps[id] = v.fp;
        if (v.verdict && v.verdictAt) ats[id] = v.verdictAt;
        if (v.verdict) {
          const it = every.find((i) => i.id === id);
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
      setVerdictAts(ats);
      setTopicItems(topics);
      const rIds = every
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
      setRoundHandledAt(store.roundHandledAt);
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
    return allItems.filter((i) => set.has(i.id));
  }, [allItems, roundIds]);
  const roundTotal = roundItems.length;
  const current = roundItems[index] as QAReviewItem | undefined;
  const currentIsTask = !!current && isTaskItem(current);
  const currentItemId = current?.id;
  // What the spotlight is on: the current item, or - while composing a new
  // topic - the element picked as its anchor (0.4.0).
  const anchorSelector = composing && draft.selector ? draft.selector : undefined;
  const spotSelector = anchorSelector ?? current?.selector;
  spotSelectorRef.current = spotSelector;

  // Track the target element's rect: scroll it into view when the step changes,
  // then keep the spotlight glued to it on scroll/resize. Task items (no
  // selector) render as a centered card over a full-page dim instead.
  React.useEffect(() => {
    if (!active || finished || minimized || mobilePreview || !currentItemId) return;
    const el = spotSelector ? document.querySelector<HTMLElement>(spotSelector) : null;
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
  }, [active, finished, minimized, mobilePreview, currentItemId, spotSelector, index]);

  // PANEL PLACEMENT (0.4.0): next to the highlight, not on it. Placed at once
  // the first time, then re-checked when the scroll-into-view has SETTLED
  // (SETTLE_FRAMES identical rects) - and it only moves when it now covers
  // the highlight or a floater, so it does not hop on every item. A move is
  // deferred while the pointer is on the card (a button must not slide away
  // from under a cursor that is clicking it repeatedly). A manual drag wins.
  const settleRef = React.useRef<{ key: string; frames: number; last: Rect | null; pending: boolean }>({
    key: "",
    frames: 0,
    last: null,
    pending: false,
  });
  const placeKey = `${currentItemId ?? ""}|${spotSelector ?? ""}`;
  React.useLayoutEffect(() => {
    if (!active || finished || minimized || mobilePreview || popout || !spotSelector || pos || !rect) return;
    const st = settleRef.current;
    const same =
      !!st.last &&
      st.last.top === rect.top &&
      st.last.left === rect.left &&
      st.last.width === rect.width &&
      st.last.height === rect.height;
    st.last = rect;
    const place = (allowStay: boolean) => {
      const vp = viewportOf(window);
      const target: Box = {
        left: rect.left - RING,
        top: rect.top - RING,
        width: rect.width + RING * 2,
        height: rect.height + RING * 2,
      };
      const obstacles = collectFloaterBoxes(document, avoidRef.current ?? []);
      // Judge the spot the panel is HEADED to (not its mid-glide DOM box).
      const here = autoPos ? { left: autoPos.x, top: autoPos.y, width: CARD_W, height: CARD_H } : null;
      if (allowStay && here && panelCanStay(here, target, obstacles, vp)) return;
      const el = document.querySelector(spotSelector);
      const p = placePanel({
        viewport: vp,
        panel: { width: CARD_W, height: Math.min(CARD_H, Math.max(0, vp.height - 32)) },
        target,
        contentBoxes: el ? collectContentBoxes(el) : undefined,
        obstacles,
      });
      const nextPos = { x: p.left, y: p.top };
      if (autoPos && autoPos.x === nextPos.x && autoPos.y === nextPos.y) return;
      if (autoPos && pointerInCardRef.current) {
        pendingPlaceRef.current = nextPos;
        return;
      }
      setAutoPos(nextPos);
    };
    if (st.key !== placeKey) {
      st.key = placeKey;
      st.frames = 0;
      st.pending = true;
      if (!autoPos) place(false); // first appearance: place immediately
      return;
    }
    if (!st.pending) return;
    st.frames = same ? st.frames + 1 : 0;
    if (st.frames < SETTLE_FRAMES) return;
    st.pending = false;
    place(true);
  }, [rect, placeKey, active, finished, minimized, mobilePreview, popout, spotSelector, pos, autoPos]);

  // The very first placement is a jump, not a glide (no slide in from the
  // corner on page load); the card stays invisible until it is placed, with a
  // short fallback so a missing anchor never hides it.
  const [glide, setGlide] = React.useState(false);
  React.useEffect(() => {
    if (!autoPos || glide) return;
    const raf = requestAnimationFrame(() => setGlide(true));
    return () => cancelAnimationFrame(raf);
  }, [autoPos, glide]);
  const [revealFallback, setRevealFallback] = React.useState(false);
  React.useEffect(() => {
    if (!active) return;
    const t = window.setTimeout(() => setRevealFallback(true), 400);
    return () => window.clearTimeout(t);
  }, [active]);

  // A resize re-checks the placement once the layout settles again.
  React.useEffect(() => {
    const onResize = () => {
      settleRef.current.pending = true;
      settleRef.current.frames = 0;
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Next item: a manual drag position becomes the new baseline (it stays put
  // unless it now covers the highlight), and an open jump menu closes.
  React.useEffect(() => {
    setJumpMenu(null);
    if (pos) {
      setAutoPos(pos);
      setPos(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  // MINIMIZE / RESTORE MOTION (0.4.0): a ghost flies from the panel into the
  // bubble (and back), so the eye follows where it went; reduced motion gets
  // a pulse of the bubble instead.
  const prevMinimizedRef = React.useRef(minimized);
  React.useLayoutEffect(() => {
    const was = prevMinimizedRef.current;
    prevMinimizedRef.current = minimized;
    if (was === minimized) return;
    const from = flyFromRef.current;
    flyFromRef.current = null;
    const reduce = prefersReducedMotion(window);
    if (minimized) {
      const b = bubbleRef.current;
      if (!b) return;
      if (from && !reduce) flyGhost(document, from, boxOf(b), true);
      pulse(b);
    } else {
      const c = cardRef.current;
      if (c && from && !reduce && c.ownerDocument === document) flyGhost(document, from, boxOf(c), false);
    }
  }, [minimized]);

  // TOOLTIPS STAY INSIDE THEIR WINDOW (0.4.0): on hover, measure the control
  // and flip its tooltip below / anchor it to an edge when it would clip.
  React.useEffect(() => {
    if (!active) return;
    const onOver = (e: Event) => {
      const t = e.target as Element | null;
      const el = t && typeof t.closest === "function" ? t.closest("[data-qatip]") : null;
      if (!el || !el.closest(".qar-theme")) return;
      const win = el.ownerDocument.defaultView;
      if (!win) return;
      const p = tooltipPlacement(boxOf(el), viewportOf(win), estimateTooltipSize(el.getAttribute("data-qatip") ?? ""));
      el.setAttribute("data-qatip-v", p.vertical);
      el.setAttribute("data-qatip-h", p.align);
    };
    const docs: Document[] = [document];
    if (popout && !popout.closed) docs.push(popout.document);
    for (const d of docs) d.addEventListener("mouseover", onOver, true);
    return () => {
      for (const d of docs) d.removeEventListener("mouseover", onOver, true);
    };
  }, [active, popout]);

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

  // Drag the panel (pointer events: mouse + touch). Since 0.4.0 from ANY
  // empty area of the card, not only the header - see canStartPanelDrag.
  const onCardDragStart = usePointerDrag(
    React.useCallback(() => {
      const r = cardRef.current?.getBoundingClientRect();
      return { x: r?.left ?? 16, y: r?.top ?? 24 };
    }, []),
    setPos,
  );
  const onCardPointerDown = React.useCallback(
    (e: React.PointerEvent) => {
      const t = e.target as Element | null;
      if (!t || typeof t.closest !== "function") return;
      if (!canStartPanelDrag(dragFactsFor(t, e.clientX, e.clientY, e.pointerType || "mouse"))) return;
      onCardDragStart(e);
    },
    [onCardDragStart],
  );

  // Drag the bubble anywhere; a plain tap/click restores the panel.
  const onBubbleDragStart = usePointerDrag(
    React.useCallback(() => {
      const r = bubbleRef.current?.getBoundingClientRect();
      return { x: r?.left ?? 16, y: r?.top ?? 24 };
    }, []),
    setBubblePos,
    restore,
  );

  // Element-picker: while picking, a click on the page (outside the panel)
  // inserts a reference to that element into the note textarea at the cursor.
  // LEFT click picks and EXITS the mode; RIGHT click picks and STAYS in the
  // mode (multi-select; the native context menu is suppressed).
  React.useEffect(() => {
    if (!picking) return;
    const pick = (e: MouseEvent, exitAfter: boolean) => {
      const el = e.target as HTMLElement | null;
      // ignore the panel itself (and any other overlay chrome)
      if (!el || cardRef.current?.contains(el) || isOverlayChrome(el)) return;
      e.preventDefault();
      e.stopPropagation();
      const ref = pickedElementRef(describePickedElement(el));
      if (composing) {
        // NEW TOPIC (0.4.0): the reference goes into the topic's note AND the
        // first picked element becomes its highlighted anchor. Existing items
        // keep the old behaviour (reference text only) - their anchors are
        // the page's, never the picker's.
        insertAtCaret(draftNoteRef.current, draft.note, ref, (v) => setDraft((d) => ({ ...d, note: v })));
        if (!draft.selector) {
          const sel = buildAnchorSelector(el);
          if (sel) setDraft((d) => ({ ...d, selector: sel, anchorLabel: ref.trim() }));
        }
      } else {
        const nv = insertAtCaret(noteRef.current, note, ref, setNote);
        if (current) store.persistNoteDebounced(current.id, nv);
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
  }, [picking, note, composing, draft.note, draft.selector, current, store]);

  const total = allItems.length;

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
      const top = stack[stack.length - 1];
      if (top.startsWith(TOPIC_CREATED)) {
        // Undo a topic's CREATION: the topic goes away entirely (0.4.0).
        const id = top.slice(TOPIC_CREATED.length);
        const drop = <T,>(prev: Record<string, T>) => {
          if (!(id in prev)) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        };
        setTopicItems((prev) => prev.filter((t) => t.id !== id));
        setRoundIds((prev) => prev.filter((r) => r !== id));
        setResults(drop);
        setSessionVerdicts(drop);
        setFps(drop);
        store.removeTopic(id);
        const remaining = roundItems.filter((i) => i.id !== id).length;
        setIndex((i) => Math.min(i, Math.max(0, remaining - 1)));
        setFinished(false);
        return stack.slice(0, -1);
      }
      const id = top;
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
    setJumpMenu(null);
    collapse();
  }, [dockBack, collapse]);

  // JUMP MENU (0.4.0): right-click an arrow -> start / end / back to where
  // you jumped from. The saved spot only changes on a start/end jump.
  const runJump = React.useCallback(
    (action: "start" | "end" | "return") => {
      const r = applyJump(action, { index, mark: jumpMark }, Math.max(0, roundTotal - 1));
      setJumpMark(r.mark);
      setJumpMenu(null);
      setIndex(r.index);
    },
    [index, jumpMark, roundTotal],
  );

  // An open jump menu closes on any press outside it.
  React.useEffect(() => {
    if (!jumpMenu) return;
    const docs: Document[] = [document];
    if (popout && !popout.closed) docs.push(popout.document);
    const onDown = (e: Event) => {
      const t = e.target as Element | null;
      if (t && typeof t.closest === "function" && t.closest(".qar-jump-menu")) return;
      setJumpMenu(null);
    };
    for (const d of docs) d.addEventListener("pointerdown", onDown, true);
    return () => {
      for (const d of docs) d.removeEventListener("pointerdown", onDown, true);
    };
  }, [jumpMenu, popout]);

  // NEW TOPIC (0.4.0).
  const startCompose = React.useCallback(() => {
    setPicking(false);
    setJumpMenu(null);
    setDraft(EMPTY_TOPIC_DRAFT);
    setComposing(true);
  }, []);
  const cancelCompose = React.useCallback(() => {
    setPicking(false);
    setComposing(false);
    setDraft(EMPTY_TOPIC_DRAFT);
  }, []);
  const saveTopic = React.useCallback(() => {
    const title = draft.title.trim().slice(0, 200);
    if (!title) return;
    const id = newTopicId();
    const selector = draft.selector ?? undefined;
    const item = topicItem(id, { title, selector });
    const note = draft.note.trim() || undefined;
    const fp = itemFingerprint(item, document) ?? undefined;
    const verdict = draft.verdict ?? undefined;
    store.persist(id, { topic: { title, selector }, note, fp, ...(verdict ? { verdict } : null) });
    setTopicItems((prev) => [...prev, item]);
    // It joins this round at the end, so it can be revisited with the arrows.
    setRoundIds((prev) => [...prev, id]);
    if (fp) setFps((prev) => ({ ...prev, [id]: fp }));
    if (verdict) {
      setResults((prev) => ({ ...prev, [id]: { id, title, verdict, note } }));
      setSessionVerdicts((prev) => ({ ...prev, [id]: verdict }));
    }
    setUndoStack((s) => [...s, `${TOPIC_CREATED}${id}`]);
    setPicking(false);
    setComposing(false);
    setDraft(EMPTY_TOPIC_DRAFT);
  }, [draft, store]);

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
      const t = e.target as Element | null;
      const inField = isTextField(t);
      if (jumpMenu && e.key === "Escape") {
        setJumpMenu(null);
        return;
      }
      if (composing) {
        if (e.key === "Escape") cancelCompose();
        return; // the topic form owns the keyboard
      }
      // Arrows also work from an EMPTY note field (0.4.0); with text in it
      // they move the caret as usual.
      const nav = arrowNavigation({
        key: e.key,
        inField,
        fieldValue: inField && t ? fieldText(t) : "",
        modified: e.altKey || e.ctrlKey || e.metaKey || e.shiftKey,
        isComposing: e.isComposing === true,
      });
      if (nav) {
        if (inField) e.preventDefault();
        if (nav === "prev") prev();
        else next();
        return;
      }
      if (inField) return;
      if (e.key === "a" || e.key === "A") {
        if (hintDevice) approveDevice(hintDevice);
      } else if (e.key === "r" || e.key === "R") reject();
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
  }, [
    active,
    finished,
    minimized,
    reject,
    approveDevice,
    hintDevice,
    next,
    prev,
    exit,
    undo,
    popout,
    minimize,
    composing,
    cancelCompose,
    jumpMenu,
  ]);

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
    // Reviewer-created topics ride along, flagged, so an agent reading the
    // session snapshot sees them next to the page items (0.4.0).
    const merged = allItems.map((it) => {
      const base = results[it.id] ?? { id: it.id, title: it.title, verdict: "skipped" as const };
      return topicIds.has(it.id) ? { ...base, custom: true, ...(it.selector ? { selector: it.selector } : null) } : base;
    });
    const approved = merged.filter((r) => r.verdict === "approve").length;
    const rejected = merged.filter((r) => r.verdict === "reject").length;
    return {
      target,
      reviewer: undefined,
      approved,
      rejected,
      total: allItems.length,
      results: merged,
    };
  }, [allItems, topicIds, results, target]);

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
    // 0.3.6: dock LEFT by default (still draggable); 0.4.0: clear of the
    // page's own floaters (computed at minimize time, see computeBubbleDock).
    const dock = bubblePos ?? bubbleAuto ?? computeBubbleDock();
    const bubbleStyle: React.CSSProperties = { top: dock.y, left: dock.x };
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
  const approvedCount = allItems.filter((it) => results[it.id]?.verdict === "approve").length;
  const isTopic = topicIds.has(current.id);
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
  // The two NOT-ALTERED states (0.4.0): waiting for a fix pass vs still
  // unchanged after one. Deterministic - see alteration.ts.
  const naState = notAlteredState({
    fpStatus,
    verdict: existing,
    prevVerdict: currentRevisit?.prevVerdict,
    requeued: !!currentRevisit,
    verdictAt: verdictAts[current.id],
    roundHandledAt,
    decidedThisSession: !!sessionVerdicts[current.id],
  });
  const rejectionNote = currentRevisit ? currentRevisit.prevNote : results[current.id]?.note;
  const lastIndex = Math.max(0, roundTotal - 1);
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
      {mobilePreview ? null : rect && spotSelector ? (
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
        className={`qar-theme qar-card${!popoutRoot && !pos && autoPos && glide ? " qar-card-auto" : ""}`}
        data-qar-popped={popoutRoot ? "" : undefined}
        data-qar-placed={!popoutRoot && !pos && autoPos && spotSelector ? "auto" : undefined}
        onPointerDown={popoutRoot ? undefined : onCardPointerDown}
        onPointerEnter={() => {
          pointerInCardRef.current = true;
        }}
        onPointerLeave={() => {
          pointerInCardRef.current = false;
          const pending = pendingPlaceRef.current;
          pendingPlaceRef.current = null;
          if (pending && !pos) setAutoPos(pending);
        }}
        style={{
          ...themeStyle,
          ...(popoutRoot
            ? { top: 0, left: 0, width: "100%", height: "100%", borderRadius: 0, border: "none" }
            : {
                ...(pos
                  ? { top: pos.y, left: pos.x }
                  : spotSelector && autoPos
                    ? { top: autoPos.y, left: autoPos.x }
                    : currentIsTask
                      ? { top: "50%", left: "50%", transform: "translate(-50%, -50%)" }
                      : { top: 24, left: 16 }),
                ...(!pos && spotSelector && !autoPos && !revealFallback ? { visibility: "hidden" as const } : null),
                width: CARD_W,
                height: CARD_H,
              }),
        }}
      >
        <div className="qar-card-header" style={{ cursor: popoutRoot ? "default" : "move" }}>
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
          {!composing && (
            <button
              type="button"
              onClick={startCompose}
              className="qar-pick-btn qar-topic-btn"
              data-qatip="Add a topic: write your own feedback item. Anchoring it to an element is optional."
            >
              <Plus size={12} /> Topic
            </button>
          )}
        </div>

        {composing ? (
          <TopicComposer
            draft={draft}
            onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
            picking={picking}
            onTogglePick={() => setPicking((p) => !p)}
            onSave={saveTopic}
            onCancel={cancelCompose}
            noteRef={draftNoteRef}
          />
        ) : (
        <>
        {/* Scrollable middle so the card keeps a STATIC height; the note field
            stretches to fill the space above the action buttons. */}
        <div className="qar-card-body">
          {popoutRoot && popoutHint && (
            <p className="qar-popout-hint" data-qar-popout-hint={popoutHint}>
              {popoutHint === "asking"
                ? "Your browser is asking to see your screens (top of the page window). Choose Allow and this window moves to your other screen."
                : "Your browser does not let this window open on your other screen. Drag it there, or allow Window management for this site (icon left of the address) and pop out again."}
            </p>
          )}
          {!rect && !currentIsTask && (
            <p className="qar-warn">
              Target not on this viewport ({current.selector}) - may be a mobile-only element.
            </p>
          )}

          {isTopic && (
            <span className="qar-topic-badge" data-qatip="A topic you created yourself">
              Your topic
            </span>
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
          {revisitDisplay?.prior && !naState && (
            <p className="qar-revisit-prior" data-qatip="Your verdict before this item was re-queued">
              {revisitDisplay.prior}
            </p>
          )}

          {/* NOT-ALTERED poka-yoke (system-computed, never an agent's claim),
              in two states since 0.4.0: still unchanged AFTER a fix pass
              (alarm) vs no fix pass yet since your rejection (waiting). */}
          {/* ONE LINE, the context on expand (0.4.1; Arty 2026-12-28: "too much
              context forced into it. It should be expandable instead"). Keyed by
              item, so the next item starts collapsed again. */}
          {naState && (
            <details
              key={`${current.id}:${naState}`}
              className={naState === "still-unaltered" ? "qar-fp-unchanged" : "qar-fp-pending"}
              data-qar-na={naState}
            >
              <summary>
                {naState === "still-unaltered" ? "⚠ Not altered after a fix round" : "⏳ Not worked on yet"}
              </summary>
              <small>
                {naState === "still-unaltered"
                  ? "A fix pass ran after your rejection, and this content is still exactly what you rejected."
                  : "No fix pass has run since your rejection, so nothing has changed here yet."}
              </small>
              {rejectionNote && <small>Your rejection note: {rejectionNote}</small>}
            </details>
          )}
          {!revisitDisplay && fpStatus === "changed" && (
            <p
              className="qar-fp-changed"
              data-qatip="The content hash differs from the one recorded at your last verdict"
            >
              Changed since your last review.
            </p>
          )}

          {existing && !naState && (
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
          {jumpMenu && (
            <div className={`qar-jump-menu qar-jump-${jumpMenu}`} role="menu" aria-label="Jump">
              {jumpMenuOptions(jumpMenu, index, lastIndex, jumpMark).map((o) => (
                <button
                  key={o.action}
                  type="button"
                  role="menuitem"
                  className="qar-jump-item"
                  disabled={o.disabled}
                  onClick={() => runJump(o.action)}
                >
                  {o.label}
                </button>
              ))}
            </div>
          )}
          <button
            type="button"
            onClick={prev}
            onContextMenu={(e) => {
              e.preventDefault();
              setJumpMenu((m) => (m === "prev" ? null : "prev"));
            }}
            disabled={!hasPrev}
            aria-label="Previous item"
            aria-haspopup="menu"
            data-qatip={
              index === 0 && prevJourneyPage
                ? `Back to ${prevJourneyPage.label ?? prevJourneyPage.path}`
                : "Previous item (←). Right-click: go to start"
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
            onContextMenu={(e) => {
              e.preventDefault();
              setJumpMenu((m) => (m === "next" ? null : "next"));
            }}
            disabled={!hasNext}
            aria-label="Next item"
            aria-haspopup="menu"
            data-qatip={
              index >= roundTotal - 1 && inJourney
                ? "Finish this page and continue the journey (→)"
                : "Next item (→). Right-click: go to end"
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
        </>
        )}
      </div>,
      )}
    </>,
    document.body,
  );
}
