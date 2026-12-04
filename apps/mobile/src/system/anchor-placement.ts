export type AnchorRect = { x: number; y: number; width: number; height: number };
export type AnchorFrame = AnchorRect & { viewportWidth: number; viewportHeight: number };

type Insets = { left: number; right: number; top: number; bottom: number };

export function placeAnchor(frame: AnchorFrame, insets: Insets, options: {
  width: number; preferredHeight: number; maxHeight?: number; align?: 'start' | 'end';
  preferredSide?: 'above' | 'below'; allowBeside?: boolean;
}) {
  const gap = 4;
  const edge = 8;
  const { width: preferredWidth, preferredHeight, align = 'start', preferredSide = 'below', allowBeside = false } = options;
  const left = insets.left + edge;
  const right = frame.viewportWidth - insets.right - edge;
  const top = insets.top + edge;
  const bottom = frame.viewportHeight - insets.bottom - edge;
  if (right <= left || bottom <= top) return undefined;

  const width = Math.min(preferredWidth, right - left);
  const placedX = align === 'end' ? frame.x + frame.width - width : frame.x;
  const alignedX = Math.max(left, Math.min(placedX, right - width));
  const rowTop = Math.max(top, Math.min(frame.y, bottom));
  const rowBottom = Math.max(rowTop, Math.min(frame.y + frame.height, bottom));
  const above = Math.max(0, rowTop - top - gap);
  const below = Math.max(0, bottom - rowBottom - gap);
  const heightLimit = options.maxHeight ?? Infinity;
  const fitHeight = Math.min(preferredHeight, heightLimit);
  const prefersAbove = preferredSide === 'above';
  const preferredSpace = prefersAbove ? above : below;
  const oppositeSpace = prefersAbove ? below : above;
  const placeVertical = (isAbove: boolean) => ({ width, left: alignedX,
    maxHeight: Math.min(heightLimit, isAbove ? above : below),
    ...(isAbove ? { bottom: frame.viewportHeight - rowTop + gap } : { top: rowBottom + gap }),
  });

  if (preferredSpace >= fitHeight) return placeVertical(prefersAbove);
  if (oppositeSpace >= fitHeight) return placeVertical(!prefersAbove);

  const sideRight = frame.x + frame.width + gap;
  const sideLeft = frame.x - gap - width;
  const side = sideRight >= left && sideRight + width <= right ? sideRight
    : sideLeft >= left && sideLeft + width <= right ? sideLeft : undefined;
  const fullHeightTop = Math.min(rowTop, bottom - Math.min(bottom - top, fitHeight));
  if (allowBeside && side !== undefined) {
    return { width, left: side, top: fullHeightTop, maxHeight: Math.min(heightLimit, bottom - fullHeightTop) };
  }
  if (Math.max(above, below) === 0) return { width, left: alignedX, top, maxHeight: Math.min(heightLimit, bottom - top) };
  return placeVertical(above === below ? prefersAbove : above > below);
}
