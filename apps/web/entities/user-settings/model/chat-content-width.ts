import { CHAT_CONTENT_WIDTH_OPTIONS as contentWidths, type ChatContentWidth } from "@deeix/core";

export { DEFAULT_CHAT_CONTENT_WIDTH, isChatContentWidth, parseChatContentWidth } from "@deeix/core";
export type { ChatContentWidth } from "@deeix/core";

export type ChatContentWidthOption = {
  value: ChatContentWidth;
  width: number;
  className: string;
  previewScaleClassName: string;
};

const widthClasses = {
  compact: { className: "max-w-[760px]", previewScaleClassName: "w-7/12" },
  standard: { className: "max-w-[900px]", previewScaleClassName: "w-9/12" },
  wide: { className: "max-w-[1080px]", previewScaleClassName: "w-11/12" },
} satisfies Record<ChatContentWidth, Omit<ChatContentWidthOption, "value" | "width">>;

export const CHAT_CONTENT_WIDTH_OPTIONS: ChatContentWidthOption[] = contentWidths.map((option) => ({
  ...option,
  ...widthClasses[option.value],
}));

export function resolveChatContentWidthClassName(value: ChatContentWidth): string {
  return (
    CHAT_CONTENT_WIDTH_OPTIONS.find((item) => item.value === value)?.className ??
    CHAT_CONTENT_WIDTH_OPTIONS[0].className
  );
}
