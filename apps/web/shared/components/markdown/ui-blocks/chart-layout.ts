import * as React from "react";

// Measure the component's content column, which can be much narrower than the
// window (chat side panel, split screen or native chat bubble).
export function useChartViewport() {
  const ref = React.useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = React.useState({ width: 320, coarse: false, scale: 1 });
  React.useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const pointer = window.matchMedia("(pointer: coarse)");
    const measure = () => {
      const width = element.clientWidth;
      const scale = Number(getComputedStyle(element).getPropertyValue("--ui-font-scale")) || 1;
      setGeometry((current) => current.width === width && current.coarse === pointer.matches && current.scale === scale
        ? current : { width, coarse: pointer.matches, scale });
    };
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    const theme = new MutationObserver(measure);
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ["style", "data-font-size"] });
    pointer.addEventListener("change", measure);
    return () => { resize.disconnect(); theme.disconnect(); pointer.removeEventListener("change", measure); };
  }, []);
  return { ref, ...geometry };
}

// SVG axes do not wrap or ellipsize. Trim by measured glyph width, including
// CJK and wide capitals, while leaving the full category in the data / tooltip.
export function axisLabelFormatter(pixelBudget: number, fontSize: number) {
  const canvas = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (canvas) canvas.font = fontSize + "px " + getComputedStyle(document.body).fontFamily;
  const cache = new Map<string, string>();
  return (value: unknown): string => {
    const text = String(value ?? "");
    if (!canvas || !text) return text;
    const cached = cache.get(text);
    if (cached !== undefined) return cached;
    let result = text;
    if (canvas.measureText(text).width > pixelBudget) {
      const chars = Array.from(text);
      let left = 0, right = chars.length;
      while (left < right) {
        const middle = Math.ceil((left + right) / 2);
        if (canvas.measureText(chars.slice(0, middle).join("") + "…").width <= pixelBudget) left = middle;
        else right = middle - 1;
      }
      result = chars.slice(0, left).join("") + "…";
    }
    cache.set(text, result);
    return result;
  };
}
