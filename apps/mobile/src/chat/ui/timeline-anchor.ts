import { Children, createContext, isValidElement, type ReactNode } from 'react';
import type { ChatMessage } from '../runtime/types';

export const messageKey = (message: ChatMessage) => message.publicID || String(message.id);

// In native layout order the next cell begins at the visual top of the tapped message.
// Resolve it in the rendered window: one spacer can stand for many off-screen messages.
export function timelineAnchorIndex(cells: ReactNode, key: string | null | undefined) {
  if (key === undefined) return undefined;
  if (key === null) return 1; // The live reply occupies the list header.
  let next: number | undefined;
  Children.forEach(cells, (cell, index) => {
    if (isValidElement(cell) && cell.key === key) next = index + 1;
  });
  return next;
}

// Hold the message's visual top. The returned callback releases the space reserved for collapse.
export const TimelinePinContext = createContext<((key: string, closingHeight: number) => () => void) | undefined>(undefined);

// The store belongs to the timeline, so recycling a cell does not forget an open process.
export const TimelineTraceExpansionContext = createContext<Set<string> | undefined>(undefined);

type VerticalBounds = { top: number; bottom: number; height: number };
export type ReplyCompletionAnchor = { leading: number; minHeight: number; trailing: number };

export function captureReplyCompletionAnchor(
  viewport: VerticalBounds, content: VerticalBounds, live: VerticalBounds, padding: number,
): ReplyCompletionAnchor | undefined {
  if (!viewport.height || !content.height || !live.height || live.bottom <= viewport.top || live.top >= viewport.bottom) return;
  // In an inverted list, the live header's visual bottom is its native start.
  // Short threads also have flex spacing before that start. Freezing it keeps
  // the answer at the same y as the process above it disappears.
  return {
    leading: Math.max(padding, content.bottom - live.bottom),
    minHeight: Math.max(viewport.height, content.bottom - viewport.top),
    trailing: 0,
  };
}

export function settleReplyCompletionAnchor(
  anchor: ReplyCompletionAnchor, viewport: VerticalBounds, content: VerticalBounds, footerTop: number,
  padding: number, tolerance: number,
): ReplyCompletionAnchor | undefined {
  const used = content.bottom - footerTop + padding;
  const naturalHeight = used - anchor.leading + padding;
  const naturalLeading = padding + Math.max(0, viewport.height - naturalHeight);
  const offset = Math.max(0, content.bottom - viewport.bottom);
  if (Math.abs(naturalLeading - anchor.leading) <= tolerance &&
    offset <= Math.max(0, naturalHeight - viewport.height) + tolerance) return;
  // Make the unused flex space explicit before an interactive disclosure starts.
  // Its height changes now affect the scroll range and can be handled by MVCP.
  const trailing = Math.max(0, anchor.minHeight - used);
  return Math.abs(trailing - anchor.trailing) <= tolerance ? anchor : { ...anchor, trailing };
}
