"use client";

// JUMP MENU on the Prev/Next arrows (0.4.0). Right-click an arrow for "Go to
// start" / "Go to end", plus a way back to where you jumped from.
//
// Arty, 2026-12-28: "After jumping all the way to the beginning, right-clicking
// the right button should give two options: Go to the end / Go back to the
// previous jump. The same goes the other way ... Always save only one jump
// position that is not the start or the end. It should always be the position
// from which I jump all the way to the beginning or to the end. Moving one
// step left or right should not change or affect ... the saved location."

export type JumpAction = "start" | "end" | "return";

export interface JumpMenuOption {
  action: JumpAction;
  label: string;
  disabled: boolean;
}

export interface JumpState {
  index: number;
  /** The one saved jump-from position (never the first or last item). */
  mark: number | null;
}

/** Options for the context menu of the Prev ("prev") or Next ("next") arrow. */
export function jumpMenuOptions(
  arrow: "prev" | "next",
  index: number,
  last: number,
  mark: number | null,
): JumpMenuOption[] {
  const out: JumpMenuOption[] =
    arrow === "prev"
      ? [{ action: "start", label: "Go to start", disabled: index <= 0 }]
      : [{ action: "end", label: "Go to end", disabled: index >= last }];
  // The way back lives on the arrow that POINTS at the saved spot.
  if (mark !== null && mark >= 0 && mark <= last) {
    const pointsThere = arrow === "prev" ? mark < index : mark > index;
    if (pointsThere) {
      out.push({ action: "return", label: `Go back to the previous jump (item ${mark + 1})`, disabled: false });
    }
  }
  return out;
}

/**
 * Apply a jump. Jumping to the start or end saves the position jumped FROM,
 * unless that position is itself the start or the end (then the old mark
 * stands). Returning goes to the mark and consumes it.
 */
export function applyJump(action: JumpAction, state: JumpState, last: number): JumpState {
  const { index, mark } = state;
  const isEdge = index <= 0 || index >= last;
  if (action === "start") return { index: 0, mark: isEdge ? mark : index };
  if (action === "end") return { index: Math.max(0, last), mark: isEdge ? mark : index };
  if (mark === null) return state;
  return { index: Math.min(Math.max(mark, 0), Math.max(0, last)), mark: null };
}
