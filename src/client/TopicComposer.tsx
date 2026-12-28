"use client";

// "Add a topic" form (0.4.0): the reviewer writes their own feedback item -
// title, note, optional verdict, optionally anchored to an element picked on
// the page. Presentational; the overlay owns the draft and the pick mode.

import * as React from "react";
import { Crosshair, X } from "lucide-react";
import type { QAVerdict } from "./types.js";

export interface TopicDraft {
  title: string;
  note: string;
  verdict: QAVerdict | null;
  /** Anchor selector, when an element was picked. */
  selector: string | null;
  /** Human label of the anchored element (« label »). */
  anchorLabel: string | null;
}

export const EMPTY_TOPIC_DRAFT: TopicDraft = {
  title: "",
  note: "",
  verdict: null,
  selector: null,
  anchorLabel: null,
};

export interface TopicComposerProps {
  draft: TopicDraft;
  onChange: (patch: Partial<TopicDraft>) => void;
  picking: boolean;
  onTogglePick: () => void;
  onSave: () => void;
  onCancel: () => void;
  noteRef: React.RefObject<HTMLTextAreaElement | null>;
}

const VERDICTS: Array<{ value: QAVerdict | null; label: string; tip: string }> = [
  { value: null, label: "No verdict", tip: "Just feedback - no approve/reject yet" },
  { value: "approve", label: "Approve", tip: "Record it as approved" },
  { value: "reject", label: "Reject", tip: "Record it as rejected (needs a fix)" },
];

export function TopicComposer({ draft, onChange, picking, onTogglePick, onSave, onCancel, noteRef }: TopicComposerProps) {
  const titleRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    titleRef.current?.focus();
  }, []);
  const canSave = draft.title.trim().length > 0;

  return (
    <div className="qar-topic-form" data-qar-composer="">
      <h3 className="qar-topic-heading">New topic</h3>
      <label className="qar-field-label" htmlFor="qar-topic-title">
        Title
      </label>
      <input
        id="qar-topic-title"
        ref={titleRef}
        className="qar-topic-title"
        value={draft.title}
        maxLength={200}
        placeholder="What is this about?"
        onChange={(e) => onChange({ title: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === "Enter" && canSave) {
            e.preventDefault();
            onSave();
          }
        }}
      />

      <div className="qar-note-row">
        <span className="qar-note-label">Note</span>
        <button
          type="button"
          onClick={onTogglePick}
          data-qatip="Click, then click any element on the page: a reference goes into the note, and the FIRST element you pick becomes this topic's highlighted anchor. Right click picks and stays for more."
          className={`qar-pick-btn${picking ? " qar-picking" : ""}`}
        >
          <Crosshair size={12} /> {picking ? "Click an element… (right-click = pick more)" : "Pick element"}
        </button>
      </div>
      <textarea
        ref={noteRef}
        className="qar-note-input"
        value={draft.note}
        placeholder="Your feedback…"
        onChange={(e) => onChange({ note: e.target.value })}
      />

      <div className="qar-anchor-row">
        {draft.selector ? (
          <span className="qar-anchor-chip" data-qar-anchor={draft.selector}>
            <span>Anchored to {draft.anchorLabel ?? draft.selector}</span>
            <button
              type="button"
              aria-label="Remove the anchor"
              onClick={() => onChange({ selector: null, anchorLabel: null })}
            >
              <X size={12} />
            </button>
          </span>
        ) : (
          <span>No anchor - optional. Pick an element to highlight it with this topic.</span>
        )}
      </div>

      <span className="qar-field-label">Verdict (optional)</span>
      <div className="qar-seg" role="radiogroup" aria-label="Verdict">
        {VERDICTS.map((v) => (
          <button
            key={v.label}
            type="button"
            role="radio"
            aria-checked={draft.verdict === v.value}
            className={draft.verdict === v.value ? "qar-on" : undefined}
            onClick={() => onChange({ verdict: v.value })}
            data-qatip={v.tip}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="qar-topic-actions">
        <button type="button" className="qar-btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="qar-btn-primary" onClick={onSave} disabled={!canSave}>
          Save topic
        </button>
      </div>
    </div>
  );
}
