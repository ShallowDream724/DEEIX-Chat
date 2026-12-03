import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";
import { AccessibilityInfo } from "react-native";

const frameInterval = 26;
const revealFrames = 3;

type SegmentKey = string | number | null;
type PreviewCursor = { key: SegmentKey; text: string };
const emptyCursor: PreviewCursor = { key: null, text: "" };

function characterBoundary(text: string, end: number) {
  const before = text.charCodeAt(end - 1);
  const after = text.charCodeAt(end);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? end + 1 : end;
}

export function useVoicePreview({ segmentKey, active, snapshot, immediate = false }: {
  segmentKey: SegmentKey;
  active: boolean;
  snapshot: string;
  immediate?: boolean;
}): string {
  const [reduceMotion, setReduceMotion] = useState(true);
  const [cursor, setCursor] = useState(emptyCursor);
  const key = active ? segmentKey : null;
  const showAll = immediate || reduceMotion || cursor.key !== key || cursor.text.length === 0;
  const end = key === null ? 0 : showAll ? snapshot.length : characterBoundary(snapshot, Math.min(cursor.text.length, snapshot.length));
  // Keep the displayed prefix across appends and correct it as soon as the ASR rewrites it.
  const text = key === null ? "" : end === snapshot.length ? snapshot
    : end === cursor.text.length && snapshot.startsWith(cursor.text) ? cursor.text : snapshot.slice(0, end);
  const revealing = key !== null && end < snapshot.length;

  useEffect(() => {
    let current = true;
    let changed = false;
    function initialize(enabled: boolean) {
      if (current && !changed) setReduceMotion(enabled);
    }
    const subscription = AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
      if (!current) return;
      changed = true;
      setReduceMotion(enabled);
    });
    void AccessibilityInfo.isReduceMotionEnabled().then(initialize, () => initialize(false));
    return () => { current = false; subscription.remove(); };
  }, []);

  useLayoutEffect(() => {
    if (cursor.key !== key || cursor.text !== text) setCursor({ key, text });
  }, [cursor, key, text]);

  const reveal = useEffectEvent((timerKey: SegmentKey, framesLeft: number) => {
    if (key !== timerKey || !revealing) return;
    const step = Math.ceil((snapshot.length - end) / framesLeft);
    const nextEnd = characterBoundary(snapshot, end + step);
    setCursor({ key, text: nextEnd === snapshot.length ? snapshot : snapshot.slice(0, nextEnd) });
  });

  useLayoutEffect(() => {
    if (!revealing) return;
    let framesLeft = revealFrames;
    const timer = setInterval(() => {
      reveal(key, framesLeft);
      framesLeft = Math.max(1, framesLeft - 1);
    }, frameInterval);
    return () => clearInterval(timer);
  }, [key, revealing]);

  return text;
}
