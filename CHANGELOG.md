# Changelog

## 0.4.1 - 2026-12-29

- POP-OUT REALLY REACHES THE OTHER SCREEN: the screen request ran after
  `window.open`, which had already used up the click, so Chromium refused to
  show its permission prompt ("Transient activation is required") and the
  window stayed on the current screen; the no-permission guess only looks to
  the right. The request now starts before the window opens, so the browser
  asks once per site and the window moves to the other screen on any side.
  While it asks, or if it was refused with a second screen connected, the
  panel says so. `moveToOtherScreen` now takes the pending screens and returns
  a `PopoutPlacementResult`.
- NOT-ALTERED WARNING IS ONE LINE: the explanation and the rejection note are
  behind a click on the badge, collapsed again on every item.

## 0.4.0 - 2026-12-28

Nine items from one review session. New
prop: `avoidSelectors`. Everything else is automatic and additive; the
Postgres store migrates itself (migration 4).

1. OUTSIDE CLICK = OVERLAY, AND FLOATERS RESPECT EACH OTHER: a click outside
   both the highlighted element and the panel now minimizes the panel and is
   swallowed (pointerdown, mousedown/up and the click never reach the page),
   at every viewport width (it was a mobile-only minimize that let the click
   through). Clicks on the highlighted element still go through; "Pick
   element" mode is unaffected; a popped-out panel is unaffected. The
   minimized bubble and the panel avoid the page's own floaters: visible
   `position: fixed` elements are detected automatically, and the new
   `avoidSelectors` prop names any others (e.g. a chat button). The bubble
   still prefers bottom-left and moves just beside a floater sitting there.
2. PANEL PLACED BESIDE THE HIGHLIGHT: below, above, right or left of the
   highlighted element without overlapping it (below/above aligned to its
   right edge); when every side overlaps, the panel sits over the EMPTIEST
   part of the element (measured from its text runs, images and controls),
   preferring the right. Between items it stays put unless it would now cover
   the new highlight or a floater, and it never moves from under a pointer
   that is on it (it moves once the pointer leaves). A manual drag wins for
   the current item and becomes the new resting spot. Pure function
   `placePanel` (+ `placeBubble`, `panelCanStay`) exported and unit-tested.
3. POP-OUT LOOKS LIKE THE PAGE; TOOLTIPS STAY ON SCREEN: the pop-out window
   now receives the page's stylesheets (absolute URLs), `<html>`/`<body>`
   classes and inline theme variables, and the page's computed font, so it is
   no longer a serif "old-school" page (`mirrorHostStyles`, idempotent).
   Tooltips measure themselves on hover and flip BELOW their control near the
   top of the window, or anchor to the control's edge near a side, in the
   page and in the pop-out.
4. MINIMIZE SHOWS WHERE IT WENT: a ghost outline flies from the panel into
   the bubble (and back on restore), and the bubble pulses on arrival. With
   `prefers-reduced-motion` only the pulse plays.
5. REVIEWER-CREATED TOPICS: "+ Topic" in the card opens a form (title, note,
   optional verdict). "Pick element" there drops a reference into the note
   AND anchors the topic to the first picked element (removable chip); for
   existing items the button is unchanged. Topics are ledger rows with a
   `topic: { title, selector?, createdAt, createdBy }` field, persisted
   through the same state endpoint, returned by `GET` state, appended after
   the page items in the round (badge "Your topic"), and included in session
   snapshots flagged `custom: true` with their `selector`. Undo of a creation
   removes the topic (`verdict: null, deleteTopic: true`); clearing a topic's
   verdict keeps the topic. Existing rows and consumers passing `items` are
   untouched.
6. JUMP MENU + STEADY ARROWS: right-click Prev for "Go to start", Next for
   "Go to end"; after a jump the opposite arrow also offers "Go back to the
   previous jump". Exactly one saved position, set only when jumping from a
   position that is neither the start nor the end; single steps never change
   it; returning consumes it (`jumpMenuOptions`, `applyJump`). The arrow
   buttons have a fixed 36px box and the action row and footer a fixed
   height, so they no longer shift or resize between items.
7. TWO NOT-ALTERED STATES, decided deterministically from ledger timestamps
   (`notAlteredState`): "STILL NOT ALTERED after a fix round" when, after the
   rejection, the item was re-queued with a reason or the target was marked
   handled (new `POST { target, roundHandled: true }`, returned as
   `roundHandledAt`) later than the rejection's new `verdictAt`; otherwise
   "Not worked on yet" (grey, dashed). A verdict given in the current sitting
   shows no badge. Existing rows get `verdictAt` backfilled from their last
   write.
8. ARROWS FROM AN EMPTY NOTE: ←/→ navigate items while the focus is in an
   empty note field; with text in it they move the caret. Modified arrows
   (Alt+← is browser Back) and IME composition never navigate.
9. DRAG FROM ANY EMPTY AREA: the panel drags from any part of the card that
   is not text, a button, link, field or other control (and not a scrollbar);
   the header stays draggable over its text. Touch drags stay header-only so
   the card body still scrolls under a finger.

Storage contract (additive, optional): `VerdictPatch.topic`,
`StoredVerdict.verdictAt` / `.topic`, `deleteTopic?`, `markRoundHandled?`,
`getRoundHandledAt?`. Fix riding along: a reference picked into an existing
item's note is now saved to the ledger like typed text.

## 0.3.14 - 2026-12-23

- NOTE SURVIVES A VARIANT PICK: on an item with variations, picking another
  variant to compare wiped what the reviewer had typed in the note box. The
  note now resets only when moving to another item.
- POP-OUT PANEL: a new header button moves the review card into its own
  browser window, so it can sit on a second screen while the page under
  review keeps the full first screen. The spotlight and word highlights stay
  on the page; approve, reject, notes, navigation and keyboard shortcuts all
  work from the pop-out. Placement: the window opens just right of the current
  browser window (the neighbouring screen on an extended desktop), then, in
  Chromium with the Window Management permission, moves onto a screen other
  than the current one. Closing the window, or the dock button in it, brings
  the panel back into the page; minimize docks first. In a journey the
  pop-out survives page hops: the next page re-attaches to the same window.
  A blocked popup leaves the panel docked. Fix riding along: keyboard
  shortcuts now ignore typing in an `<input>` too, and the textarea check no
  longer uses `instanceof` (fails across windows). `ensureQAStyles` takes an
  optional target document.

## 0.3.13 - 2026-10-07

- JOURNEY-WIDE TOTALS: in a cross-page journey the footer and the finish card
  now show approve/reject totals across EVERY page (`whole journey: N approved
  · M rejected · T items`), next to the page line (now labelled `this page,
  all runs`). Previously the only ledger count was page-scoped and unlabelled,
  so at the end of a ten-page journey with 12 verdicts it read "1 approved".
  New exports: `fetchJourneyVerdicts`, `tallyJourney`, `VerdictTally`.
- RUN SNAPSHOT SAVES ITSELF: when `submitUrl` is set, the whole-run snapshot
  is POSTed automatically once per finished round. The "Save session
  snapshot (optional)" button is gone - it asked the reviewer for a decision
  with no stake in it. A failed save shows as a warning line.

## 0.3.10 - 2026-09-19

- OUTSIDE TAP MINIMIZES THE PANEL, ON MOBILE: the only way to collapse the
  card used to be the small minimize button in its header, and hitting a
  small target on a phone is real friction. A pointerdown anywhere outside
  the card now minimizes it too, scoped to mobile-width viewports (desktop
  keeps the explicit button only, since a stray click outside a small
  floating panel on a mouse is far more likely incidental than intentional).
  Uses a capture-phase listener plus a contains() check against the card, so
  dragging the card by its header (which also starts with a pointerdown,
  from inside the card) is unaffected.

## 0.3.9 - 2026-09-13

- PICKED FORM CONTROLS ARE NAMED BY LABEL, NOT BY TAG: a form control has no
  textContent, so the element picker fell through to `tagName.toLowerCase()`
  for every input, textarea and select. Picking the seven link fields on the
  GameReady pitch page produced seven identical `<input>` references, with
  no way for the reviewer to say which row they meant. The picker now reads
  the name a human would: own text, accessible name (aria-label /
  aria-labelledby), the associated `<label>` (including a wrapping label),
  placeholder, alt, title, current value, name attribute, and only then the
  tag.

## 0.3.8 - 2026-08-09

- BACK TO REVIEW IS AN UNDO, NOT A RESTART: the finish panel's "Back to review"
  sent the reviewer to item 1. You press it having just finished, because of
  something about the item you just judged, so on a forty-item board getting
  back to where you were meant clicking Next thirty-nine times. It now opens the
  LAST item of the round.
- COLLECT SEVERAL REFERENCES FOR ONE PASTE: right-clicking "Copy ref" ADDS this
  item's reference line to the ones already collected and puts the whole list on
  the clipboard, so a sweep of a board can be pasted into a chat in one go. A
  plain click still copies just this item, and also ends the collection, so
  there is a way out of a half-built list. The button reports how many are
  collected. Right-clicking the same item twice is idempotent.
  It does NOT call navigator.clipboard.readText(): appending to "whatever is on
  the clipboard" would need a permission Firefox never grants a page, and on a
  grant it would happily append a password manager's payload or whatever the
  reviewer copied a minute earlier. The list lives in the panel, so the button
  can only ever append references it produced itself.

## 0.3.7 - 2026-07-30

- MOBILE PREVIEW SCROLLS TO THE ITEM: the phone-frame iframe loaded each page
  at its top, so opening the preview showed the header rather than the section
  under review. scrollPreviewToSelector() now reaches into the same-origin
  frame and centres the current item's element. It RETRIES rather than
  scrolling once, because the iframe fires load before hydration and before
  images settle and an early scroll gets undone by the layout shift that
  follows; it keeps scrolling for a couple of rounds after a successful hit for
  the same reason, and is bounded at 12 attempts so a genuinely absent element
  (desktop-only items) cannot loop forever. Returns a cleanup that cancels
  pending retries.
- Wired both on iframe load (opening the preview) and on a selector-keyed
  effect (advancing to the next item while the preview stays open, where the
  iframe is deliberately not reloaded and load never fires again).

## 0.3.6 - 2026-07-21

- MOBILE PREVIEW LIVE VARIANT UPDATE: picking a variation while the phone-frame
  preview is OPEN now applies the new variant inside the iframe without a
  close+reopen. The parent posts a same-origin variant message to the iframe;
  the embedded (dormant) overlay runs the item's OWN variation callback there,
  so the DOM mutation executes in the iframe document. The frame also syncs the
  current variant on load. New exports: postVariantToPreview, parseVariantMessage.
- MINIMIZE BUBBLE DOCKS LEFT: the floating bubble now defaults to the LEFT side
  of the screen when minimized (still fully draggable).

## 0.3.5 - 2026-07-21

- JOURNEY PRELOAD: within the final 2 items of a round the overlay prefetches
  the other pages' pending counts in the background and warms the likely next
  page with a <link rel="prefetch"> hint. Round exhaustion then navigates
  INSTANTLY on the cached result (30s freshness window; stale/missing falls
  back to the on-demand fetch + loading card).
- MOBILE PREVIEW: a panel button renders the current page in a phone-sized
  (390x844) framed same-origin iframe on a dimmed backdrop - Approve Mobile
  without devtools. The QA card stays usable on top; a close control (or the
  toggle) returns to normal. The iframe URL keeps the QA params plus a
  qaMobilePreview marker that keeps the embedded overlay dormant.
- ROUND-SCOPED COUNTERS: the finish panel now leads with THIS ROUND's
  approved/rejected (verdicts recorded in this run); ledger totals moved to a
  smaller line labeled "all-time on this page". The footer decided-counter is
  session-based and the approved total is labeled "approved all-time".

## 0.3.4 - 2026-07-21

- TOOLTIP DE-NESTING: exactly one tooltip per hover point. Container elements
  no longer carry tooltips that overlap a child control's (Copy-ref row ->
  codename span; card header -> counter; bubble -> single carrier), plus a
  CSS :has() guard suppresses any ancestor tooltip while a descendant tooltip
  target is hovered. Rendered-DOM invariant test: no [data-qatip] element may
  have a [data-qatip] ancestor.
- COPY-REF FORMAT: the copied reference is now brace-wrapped:
  `{ qa-ref: <codename> | <target> # <itemId> | <title> }`.
- Robustness: the auto-bubble listener no-ops when matchMedia is unavailable.

## 0.3.3 - 2026-07-21

- RE-QUEUE CONTEXT: invalidation (state POST verdict:null) accepts an optional
  `revisitReason`. With a reason the row is KEPT - verdict moves to
  prev_verdict, note + fingerprint stay, reason is stored - and the card for
  the re-queued item prominently shows "Back for review: <reason>" plus
  "Your last verdict: <verdict> - '<note>'", combined with the fingerprint
  badges (NOT ALTERED / changed). No reason + changed fingerprint shows a
  generic "Content changed since your last review." Recording a new verdict
  consumes the context; verdict:null WITHOUT a reason keeps the old
  hard-delete (undo). State GET returns revisitReason + prevVerdict for
  audits. Migration id 3: revisit_reason + prev_verdict columns.

## 0.3.2 - 2026-07-21

- CRITICAL journey fix: the walkthrough ping-ponged forever between a page
  with fresh REJECTS and the next page (rejected items counted as pending for
  navigation, so wraparound kept returning to them). Navigation-pending is now
  UNVERDICTED only (no verdict and no device approvals) - approve, reject,
  and partial device states all count as handled for the current run.
  Rejected items still re-enter FUTURE rounds (round/ledger semantics
  unchanged); the journey-complete panel shows when every page has zero
  unverdicted items. New `countUnverdicted` export.

## 0.3.1 - 2026-07-21

- JOURNEY LOADING INDICATOR: finishing a page in a journey now shows an
  unmistakable spinner card ("Loading <next page>…" / "Checking remaining
  pages…") from the moment the round exhausts until the next page unloads -
  never a blank screen.
- DEVICE APPROVE TOGGLE: Approve PC / Approve Mobile (and single Approve)
  buttons toggle - clicking an approved device UNSETS that approval and the
  item returns to pending when it loses full approval. Unsets persist in real
  time (fully-approved rows are cleared and re-written with the remaining
  device approvals + retained note/variant/fingerprint, in queue order).
- AUTO-BUBBLE: switching the viewport to a mobile-ish width (<=767px, e.g.
  devtools responsive emulation) auto-minimizes the panel to the bubble;
  switching back auto-restores. Manual minimize/restore wins until the next
  switch.
- SUB-HIGHLIGHT RENDER FIX: highlight marks live in page content, outside the
  .qar-theme var scope - the 0.3.0 rule depended on un-fallbacked vars and
  computed to NO background (invisible highlights). The rule now carries hard
  var() fallbacks and the overlay mirrors its theme vars onto <html> so marks
  follow the consumer theme.
- ELEMENT-PICK MULTI-SELECT: in note pick-element mode, LEFT click keeps the
  pick-and-exit behavior; RIGHT click picks WITHOUT exiting (native context
  menu suppressed) so several elements can be referenced in a row.
- INSTANT TOOLTIPS: all overlay tooltips are zero-delay CSS tooltips
  ([data-qatip]) instead of the ~500ms native title delay.

## 0.3.0 - 2026-07-21

- NOT-ALTERED POKA-YOKE: every verdict stores a normalized content fingerprint
  (anchored items hash the element innerText; task items their question). A
  re-shown REJECTED item whose content still fingerprints identical gets a
  prominent SYSTEM-COMPUTED "NOT ALTERED since your rejection" badge (+ the
  saved rejection note); a differing fingerprint shows a subtle "changed since
  last review" hint. Judged by hashing, never by an operating agent.
- DEVICE-SPLIT APPROVALS: `devices?: ("pc"|"mobile")[]` (default pc). One
  approve button per required device; the item counts approved and advances
  only when EVERY required device is approved (reject stays whole-item).
  Plain historical approvals are GRANDFATHERED as fully approved; the round
  recomputes device-aware on load. Detected device gets the primary-styled
  hint button (all stay clickable) with per-device tooltips.
- IMMEDIATE JOURNEY NAV: no "page complete" interstitial - finishing a page
  navigates instantly to the next pending page; the completion panel shows
  only when the WHOLE journey is clean.
- SUB-HIGHLIGHT: `highlightWords?: string[]` wraps matching words/phrases
  inside the spotlighted element with a secondary mark.
- CODENAMES + COPY-REF: deterministic two-word codename per (target, itemId)
  shown on the card with a "Copy ref" button; `codenameFor`/`findByCodename`
  resolver exported (client + server) and codenames attached to state GET
  responses.
- MINIMIZE BUBBLE: replaces the 3s peek - the panel collapses to a draggable
  floating bubble (mouse + touch pointer events); tap restores. Panel drag is
  pointer-based now too. Note textarea stretches to fill the card. Tooltips
  on every icon/abbreviation.
- Server: migration 2 adds `fp`, `approved_pc`, `approved_mobile` to
  qa_review_state; state POST accepts `fp` + `approvedDevices`.

## 0.2.0 - 2026-07-21

- JOURNEY: cross-page review flow. `journey` prop (ordered pages with path /
  target / label / itemIds): when a page's round is done the finish panel shows
  per-page pending counts (one state GET per target; failed fetch = page counts
  as pending) and auto-navigates (3s, cancellable) to the next page with
  pending items - wrapping past the end, never the current page. Activation
  query params (gate param, auth key) are preserved on the hop; the per-page
  `target` override is dropped. Prev at the first item goes back to the
  previous journey page; Next past the last item opens the journey summary.
  Header shows "page X/N" progress.
- TASK ITEMS: `selector` is now optional - an item without one renders as a
  centered card (no spotlight, full-page dim) with an optional `action` link
  button (new tab). Same approve/reject/note/undo + real-time persistence.

## 0.1.1 - 2026-07-21

- REAL-TIME persistence unified across consumers (SSoT fix): every
  approve/reject, note change (debounced, default 600ms), and undo writes to
  the server ledger immediately; the session-snapshot submit is optional
  either way.
- Write-behind offline resilience: failed server writes queue in localStorage
  (survive reloads), replay in order on the next action, and hydration replays
  still-pending ops over the server map so an offline verdict is never
  clobbered or lost silently.
- Finish panel unified: the auto-saved note always shows and the copy button
  is canonically labeled "Copy JSON" in all configurations.

## 0.1.0 - 2026-07-21

- Initial release: spotlight QA review overlay (round-based review frozen at
  load, fixed denominator, undo, 3s peek, element-picker notes, design
  variations, keyboard driving), client verdict store (localStorage cache +
  durable server mirror, single-item invalidation, no reset-all), server
  handler factory (state ledger, session submit, sessions list, access probe,
  BYO `authorize`), self-provisioning Postgres storage with `site` scoping.
