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
