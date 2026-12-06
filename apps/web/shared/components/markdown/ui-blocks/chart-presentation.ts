import * as React from "react";

// A second native view can show the same chart. Visibility is a display
// preference; it stays separate from the state sent to the conversation API.
export type ChartPresentation = Record<string, string[]>;
type ChartPresentationBinding = {
  value: ChartPresentation;
  write: (chartID: string, hidden: string[]) => void;
};
export const ChartPresentationContext = React.createContext<ChartPresentationBinding | null>(null);

export function useChartVisibility(chartID: string) {
  const binding = React.useContext(ChartPresentationContext);
  const [local, setLocal] = React.useState<ReadonlySet<string>>(() => new Set());
  const saved = binding && Object.hasOwn(binding.value, chartID) ? binding.value[chartID] : undefined;
  const shared = React.useMemo(() => new Set(saved), [saved]);
  const hidden = binding ? shared : local;
  const toggle = (key: string) => {
    const next = new Set(hidden);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    if (binding) binding.write(chartID, [...next]);
    else setLocal(next);
  };
  return { hidden, toggle };
}
