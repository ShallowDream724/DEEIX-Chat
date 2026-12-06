const widths = { compact: 760, standard: 900, wide: 1080 } as const;

export const CHAT_SIDE_PANEL_SIZING = {
  wideViewport: 1280,
  balancedRatio: 1 / 2,
  minRatio: 1 / 3,
  maxRatio: 3 / 4,
} as const;

export type ChatContentWidth = keyof typeof widths;
export const DEFAULT_CHAT_CONTENT_WIDTH: ChatContentWidth = "compact";

export const CHAT_CONTENT_WIDTH_OPTIONS = (Object.keys(widths) as ChatContentWidth[]).map((value) => ({
  value,
  width: widths[value],
}));

export function isChatContentWidth(value: unknown): value is ChatContentWidth {
  return typeof value === "string" && Object.hasOwn(widths, value);
}

export function parseChatContentWidth(value: string | null | undefined): ChatContentWidth {
  return isChatContentWidth(value) ? value : DEFAULT_CHAT_CONTENT_WIDTH;
}

export function resolveChatContentWidthPixels(value: string | null | undefined): number {
  return widths[parseChatContentWidth(value)];
}
