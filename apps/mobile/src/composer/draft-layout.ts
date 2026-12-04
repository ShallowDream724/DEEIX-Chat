export function draftLayout(width: number, height: number, fontScale: number, preference?: string) {
  const line = 22 * fontScale;
  const roomy = width >= 600 && height >= width;
  const preferred = preference === "compact" ? 62 : preference === "loose" ? 156 : roomy ? line * 7 : 103;
  // Leave space for messages and the toolbar when the IME occupies a short window.
  const maximum = Math.min(preferred, Math.max(44, height * 0.4));
  return { maximum, expandAfter: roomy ? maximum : Math.min(maximum, 3.5 * line) };
}
