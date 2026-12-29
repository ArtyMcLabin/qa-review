# qa-review

Interactive on-page QA review for React apps: a spotlight walkthrough overlay
that steps a reviewer through the elements of a real rendered page
(approve / reject / note / undo / design-variation picking), plus a durable
server-side verdict ledger with a self-provisioning Postgres store.

Built for "founder reviews the page element by element" workflows: the reviewer
opens the live page, the overlay dims everything except the current item, and
every verdict is persisted immediately - refreshes, storage wipes, and device
switches never lose progress.

## Features

- **Spotlight walkthrough** - dims the page except the current `[data-qa]`
  target; card shows title/subtitle + Approve/Reject/Prev/Next.
- **Round-based review** - the set of actionable (not-yet-approved) items is
  frozen at load with a fixed denominator ("1 of N"), so approved items never
  re-appear mid-round.
- **Durable verdict ledger** - verdicts are saved per item as you go
  (localStorage cache + server ledger). No bulk reset exists; a single item is
  re-queued by invalidating just it (`verdict: null`).
- **Undo, Peek (3s clean-page view), element-picker notes, keyboard driving**
  (A/R/arrows/U/Esc), draggable panel.
- **Design variations** - an item can expose N live-swappable variants; the
  chosen variant is recorded with the approval.
- **Session snapshots** - optional "Save review to database" submit that stores
  the full run (summary + per-item results) for auditability.
- **BYO auth** - the server handlers take an `authorize(req)` callback; plug in
  any gate (SSO, password, none for local tools). Fail-closed.
- **Self-provisioning Postgres storage** - the adapter creates its own
  `qa_review_*` tables on first use (versioned, advisory-locked). A `site`
  scope column lets one database serve many installs.
- **Cross-page journey** - an ordered multi-page review: finishing a page
  navigates immediately to the next page with pending items (activation query
  params survive the hop); a completion panel shows only when the whole
  journey is clean.
- **Task items** - selectorless items render as a centered card with an
  optional action-link button, for visit-this-page checks and decisions.
- **NOT-ALTERED poka-yoke** - every verdict stores a content fingerprint; a
  re-shown rejected item whose content still hashes identical gets a
  system-computed badge in one of two states (see "Not-altered states" below):
  "not worked on yet" (no fix pass since your rejection) or "Not altered after
  a fix round".
- **Device-split approvals** - items can require per-device sign-off
  (PC/mobile); approved only when every required device approved. Plain
  historical approvals are grandfathered as fully approved.
- **Sub-highlights** - `highlightWords` marks specific words inside the
  spotlighted element, replacing "where to look" prose.
- **Codenames** - a deterministic two-word codename per item ("red-apple")
  with a Copy-ref button and an exported resolver, so humans and agents can
  reference items by name. Included in state GET responses.
- **Smart placement** - the panel opens beside the highlighted element
  (below, above, right, left); when it must overlap, it sits over the
  emptiest part of it. It only moves between items when it would now cover the
  highlight, never from under a cursor that is on it.
- **Overlay click semantics** - a click outside both the highlight and the
  panel minimizes the panel and does not reach the page; clicks on the
  highlighted element go through ("Pick element" keeps working).
- **Floaters respect each other** - the panel and the minimized bubble avoid
  the page's own fixed floaters (chat buttons, toasts), detected
  automatically; name extra ones with `avoidSelectors`.
- **Minimize bubble** - the panel collapses to a draggable floating bubble
  (mouse + touch); tap to restore. A ghost outline flies between the panel and
  the bubble so you see where it went (a pulse with reduced motion).
- **Jump menu** - right-click the Prev/Next arrows for "Go to start" / "Go to
  end", and "Go back to the previous jump" to return to where you jumped from.
- **Reviewer-created topics** - "+ Topic" adds your own feedback item (title,
  note, optional verdict), optionally anchored to an element you pick.
- **Keyboard + drag ergonomics** - ←/→ also work from an empty note field;
  the panel drags from any empty area, not only its header.
- **Pop-out panel** - one header button moves the review card into its own
  window, placed on your other screen (Chromium Window Management API, with a
  plain fallback); the page keeps its highlights, closing the window docks it.
  The window gets the page's stylesheets, classes and font, so it looks the
  same as in the page; tooltips flip inside the window instead of clipping.
  The first pop-out on a site makes the browser ask for "Window management":
  Allow lets the window open on the other screen, whichever side it is on.
- **No CSS toolchain required** - the overlay injects its own stylesheet;
  brand colors come from a small theme prop.

## Install

```bash
npm install @artymclabin/qa-review
# or
pnpm add @artymclabin/qa-review
```

Install straight from git if you want an unreleased commit:

```bash
npm install github:ArtyMcLabin/qa-review
```

For CI environments without registry access, vendor a tarball:

```bash
# in this repo
npm pack   # -> artymclabin-qa-review-<version>.tgz
# in the consumer
pnpm add ./vendor/artymclabin-qa-review-<version>.tgz
```

Peer dependencies: `react`, `react-dom`, `lucide-react`.

## Quick start (Next.js App Router)

### 1. Server: mount the handlers

```ts
// src/lib/qa-review.ts
import { createQAReviewHandlers } from "@artymclabin/qa-review/server";

export const qaHandlers = createQAReviewHandlers({
  site: "example-site", // scope for this install (one DB can serve many)
  authorize: async (req) => {
    const user = await verifyMySession(req); // your gate; null -> 401
    return user ? { reviewer: user.name, displayName: user.name } : null;
  },
});
```

```ts
// src/app/api/qa/state/route.ts
import { qaHandlers } from "@/lib/qa-review";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const GET = qaHandlers.stateGET;
export const POST = qaHandlers.statePOST;
```

Mount `submitPOST`, `sessionsGET`, and `accessGET` the same way on their own
routes as needed.

### 2. Database

Set the connection string (any Postgres - local, Neon, Supabase, RDS):

```bash
QA_REVIEW_DATABASE_URL=postgresql://user:password@db.example.com/mydb
```

No migrations to write: on the first request the adapter provisions
`qa_review_state` (the per-item ledger), `qa_review_sessions` (session
snapshots), and `qa_review_migrations` (its own version bookkeeping).

### 3. Client: mark targets and mount the overlay

```tsx
// Any element you want reviewed gets a stable [data-qa] anchor:
<section data-qa="hero">...</section>
```

```tsx
"use client";
import { QAReviewOverlay } from "@artymclabin/qa-review";

const ITEMS = [
  { id: "hero", title: "Hero headline", selector: '[data-qa="hero"]' },
  { id: "pricing", title: "Pricing table", sub: "Check the currency.", selector: '[data-qa="pricing"]' },
];

export function PageQA() {
  return (
    <QAReviewOverlay
      items={ITEMS}
      target="example-site:/pricing" // one ledger bucket per reviewed surface
      gateParam="qaReview"           // omit if activation is gated upstream
      submitUrl="/api/qa/submit"     // omit to hide the session-save button
      theme={{ accent: "#ffde4d" }}
      // optional: floaters the panel/bubble must not cover (fixed elements are
      // also detected automatically)
      avoidSelectors={['[data-testid="chat-button"]']}
    />
  );
}
```

## API sketch

```ts
// client
import {
  QAReviewOverlay, // the overlay component
  createQAStore,   // per-target verdict store (localStorage + server mirror)
  targetFromLocation, // ?target= override helper (E2E isolation)
} from "@artymclabin/qa-review";

// server
import {
  createQAReviewHandlers, // { stateGET, statePOST, submitPOST, sessionsGET, accessGET }
  createPostgresStorage,  // default storage; implement QAReviewStorage to swap
} from "@artymclabin/qa-review/server";
```

State endpoint semantics (the ledger):

- `GET ?target=...` -> `{ ok, verdicts: { itemId: { verdict, note, variant } } }`
- `POST { target, itemId, verdict | note | variant }` -> merge-upsert one item
- `POST { target, itemId, verdict: null }` -> delete that one item
  (re-queues it on the next round). There is deliberately **no reset-all**.
- `POST { target, itemId, verdict: null, revisitReason }` -> re-queue it with
  context (the row keeps the prior verdict, note and fingerprint).
- `POST { target, itemId, topic: { title, selector? }, note?, verdict? }` ->
  create or retitle a reviewer-created topic (0.4.0). `verdict: null` on a
  topic clears only its verdict; `verdict: null, deleteTopic: true` removes it.
- `POST { target, roundHandled: true }` -> a working agent marks its fix pass
  over this target done (0.4.0). Returns `{ ok, roundHandledAt }`.

`GET` returns, per item, `{ verdict, note, variant, fp, approvedDevices,
codename, revisitReason, prevVerdict, verdictAt, topic }` (absent fields
omitted) plus a top-level `roundHandledAt` (ISO or null).

### For agents reading the ledger

- **Reviewer-created topics** are rows whose entry has `topic: { title,
  selector?, createdAt, createdBy }`. They are not in your page's `items`; the
  overlay appends them after the page items. Treat them like any other item:
  read `note` / `verdict`, fix, then re-queue with `revisitReason`. Session
  snapshots (`submitUrl`) carry them too, flagged `custom: true` with their
  `selector`.
- **Mark the round handled** when you finish a fix pass over a target: `POST
  { target, roundHandled: true }`, even for items you decided not to change.

### Not-altered states (deterministic)

A rejected item whose content fingerprint is still identical to the one stored
with the rejection shows one of two badges, decided by ledger timestamps only:

1. **Not altered after a fix round** (red) - after the rejection, a fix
   pass happened: the item was re-queued with `revisitReason`, OR the target's
   `roundHandledAt` is later than the rejection's `verdictAt`.
2. **Not worked on yet** (grey, dashed) - neither happened yet: the content is
   unchanged because nobody has worked on it.

Each badge is one line; the explanation and the rejection note open on click.

A verdict given in the current sitting never shows a badge (walking back with
Prev is navigation, not a revisit). Rows written before 0.4.0 get `verdictAt`
backfilled from their last write time by the storage migration.

### Storage contract additions (0.4.0)

All additive and optional, so custom `QAReviewStorage` implementations keep
working: `VerdictPatch.topic`, `StoredVerdict.verdictAt` / `.topic`, and the
optional methods `deleteTopic`, `markRoundHandled`, `getRoundHandledAt` (the
handler answers `501` to `roundHandled` when the storage has no
`markRoundHandled`). The Postgres adapter provisions them itself (migration 4:
`verdict_at`, `topic_*` columns, `qa_review_rounds` table).

## License

MIT
