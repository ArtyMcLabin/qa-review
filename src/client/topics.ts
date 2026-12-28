"use client";

// REVIEWER-CREATED TOPICS (0.4.0). Arty, 2026-12-28: "I want to be able to
// create a new topic where I can write custom feedback ... It shouldn't force
// me to pick the widget I am focusing on, but giving such an option is nice."
//
// A topic is an ordinary ledger row (same state endpoint, same verdict / note /
// fingerprint / invalidation machinery) that additionally carries its own
// title and, optionally, the selector of the element it is anchored to. The
// overlay appends topics after the page's own `items`, so consumers change
// nothing; an agent reading `GET state` sees them under `verdicts[id].topic`.

import type { QAReviewItem } from "./types.js";
import type { VerdictMap } from "./store.js";

/** What makes a ledger row a reviewer-created topic. */
export interface QATopicInfo {
  title: string;
  /** CSS selector of the anchored element, when the reviewer picked one. */
  selector?: string;
  /** ISO time the topic was created (server-set). */
  createdAt?: string;
  /** Reviewer who created it (server-set from the auth result). */
  createdBy?: string;
}

export const TOPIC_ID_PREFIX = "topic-";
export const MAX_TOPIC_TITLE = 200;

/** A fresh, collision-resistant topic id ("topic-lzx3k2-a9f1"). */
export function newTopicId(now: number = Date.now(), rand: () => number = Math.random): string {
  const r = Math.floor(rand() * 36 ** 4)
    .toString(36)
    .padStart(4, "0");
  return `${TOPIC_ID_PREFIX}${now.toString(36)}-${r}`;
}

/** Turn the topic rows of a ledger map into review items, oldest first. */
export function topicItemsFromMap(map: VerdictMap): QAReviewItem[] {
  const rows = Object.entries(map).filter(([, v]) => v.topic && typeof v.topic.title === "string" && v.topic.title);
  rows.sort(([ia, a], [ib, b]) => {
    const ta = a.topic?.createdAt ?? "";
    const tb = b.topic?.createdAt ?? "";
    return ta === tb ? ia.localeCompare(ib) : ta < tb ? -1 : 1;
  });
  return rows.map(([id, v]) => topicItem(id, v.topic!));
}

/** Review item for one topic. */
export function topicItem(id: string, topic: QATopicInfo): QAReviewItem {
  return {
    id,
    title: topic.title,
    ...(topic.selector ? { selector: topic.selector } : null),
    section: "Your topics",
  };
}

const quoteAttr = (v: string) => `"${v.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** An id we would not trust to survive a re-render (React useId, Radix, long numbers). */
function isUnstableId(id: string): boolean {
  return id.includes(":") || /^radix-/.test(id) || /\d{5,}/.test(id);
}

function ownKey(el: Element): string | null {
  const qa = el.getAttribute("data-qa");
  if (qa) return `[data-qa=${quoteAttr(qa)}]`;
  const testid = el.getAttribute("data-testid");
  if (testid) return `[data-testid=${quoteAttr(testid)}]`;
  const id = el.getAttribute("id");
  if (id && !isUnstableId(id)) return `[id=${quoteAttr(id)}]`;
  return null;
}

function nthOfType(el: Element): string {
  const tag = el.tagName.toLowerCase();
  const parent = el.parentElement;
  if (!parent) return tag;
  const same = Array.from(parent.children).filter((c) => c.tagName === el.tagName);
  return same.length === 1 ? tag : `${tag}:nth-of-type(${same.indexOf(el) + 1})`;
}

/**
 * A selector that finds `el` again: its own stable key (data-qa, data-testid,
 * a stable id) when unique, else a short structural path from the nearest
 * keyed ancestor (or body). Verified to resolve back to `el`; null when no
 * selector does (the topic is then saved without an anchor).
 */
export function buildAnchorSelector(el: Element): string | null {
  const doc = el.ownerDocument;
  const resolves = (sel: string) => {
    try {
      return doc.querySelector(sel) === el;
    } catch {
      return false;
    }
  };
  const own = ownKey(el);
  if (own && resolves(own)) return own;

  const path: string[] = [];
  let cur: Element | null = el;
  while (cur && cur !== doc.body && cur !== doc.documentElement) {
    if (cur !== el) {
      const key = ownKey(cur);
      if (key && doc.querySelectorAll(key).length === 1) {
        const sel = `${key} > ${path.join(" > ")}`;
        if (resolves(sel)) return sel;
      }
    }
    path.unshift(nthOfType(cur));
    cur = cur.parentElement;
  }
  const full = `body > ${path.join(" > ")}`;
  return path.length && resolves(full) ? full : null;
}
