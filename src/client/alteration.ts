"use client";

// NOT-ALTERED, TWO STATES (0.4.0).
//
// The 0.3.0 badge said "NOT ALTERED since your rejection" for every rejected
// item whose content still hashes the same. Arty, 2026-12-28, wanted two
// visibly different cases, decided by "some automatic deterministic system":
//
//  - PENDING SWEEP: you rejected it, and no fix pass has run since. Nothing
//    is wrong yet; the work simply has not happened.
//  - STILL UNALTERED: a fix pass DID run after your rejection, and the content
//    is still byte-for-byte what you rejected. That is the alarm.
//
// "A fix pass ran after your rejection" is read from two ledger facts, both
// written by the working agent and both timestamped by the server:
//   1. the item was re-queued with context (state POST `verdict: null` +
//      `revisitReason`) after the rejection, or
//   2. the target's round was marked handled (state POST `roundHandled: true`)
//      later than the rejection's `verdictAt`.
// Content sameness is the stored fingerprint vs the live one (unchanged), so
// no agent can claim its way out of the badge.

import type { FingerprintStatus } from "./fingerprint.js";

export type NotAlteredState = "pending-sweep" | "still-unaltered";

export interface NotAlteredFacts {
  /** Stored fingerprint vs the live page content. */
  fpStatus: FingerprintStatus | null;
  /** Verdict standing now (undefined when re-queued). */
  verdict?: string;
  /** Verdict before a re-queue (only set on re-queued rows). */
  prevVerdict?: string;
  /** The item was re-queued with context after its verdict. */
  requeued: boolean;
  /** When the standing verdict was given (ISO). */
  verdictAt?: string | null;
  /** When an agent last marked this target's round handled (ISO). */
  roundHandledAt?: string | null;
  /** The verdict was given in this very sitting: walking back is not a revisit. */
  decidedThisSession: boolean;
}

export function notAlteredState(f: NotAlteredFacts): NotAlteredState | null {
  if (f.fpStatus !== "unchanged" || f.decidedThisSession) return null;
  const rejected = f.verdict === "reject" || (!f.verdict && f.prevVerdict === "reject");
  if (!rejected) return null;
  if (f.requeued) return "still-unaltered";
  const verdictMs = f.verdictAt ? Date.parse(f.verdictAt) : NaN;
  const handledMs = f.roundHandledAt ? Date.parse(f.roundHandledAt) : NaN;
  if (Number.isFinite(verdictMs) && Number.isFinite(handledMs) && handledMs > verdictMs) return "still-unaltered";
  return "pending-sweep";
}
