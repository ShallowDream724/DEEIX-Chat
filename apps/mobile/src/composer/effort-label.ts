const labels: Record<string, string> = {
  auto: "自动", none: "关闭", minimal: "最低", low: "低", medium: "中",
  high: "高", xhigh: "极高", max: "Max", ultra: "超高",
};

export function effortLabel(value: string, configured?: string) {
  const key = value.toLowerCase();
  const title = configured?.trim();
  if (title && title.toLowerCase() !== key && !(key === "max" && title === "最大")) return title;
  return Object.hasOwn(labels, key) ? labels[key] : value;
}
