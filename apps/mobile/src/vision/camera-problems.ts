import type { CameraRegion } from './camera-vision-api';

export type QuestionRegion = CameraRegion & { id: string };
export type CameraProblem = {
  id: string;
  label: string;
  text?: string;
  regions: QuestionRegion[];
  editedPages: ReadonlySet<string>;
  provisional?: boolean;
  pageWithoutFrame?: string;
};

export function questionVersion(problem: CameraProblem) {
  return JSON.stringify([problem.label, problem.pageWithoutFrame, problem.regions.map(({ pageId, kind, x, y, width, height }) => [pageId, kind, x, y, width, height])]);
}

export function questionLabel(label: string) {
  const value = label.trim();
  return /^\d+$/.test(value) ? `第 ${value} 题` : value;
}

export function detectedProblemId(label: string, fallback: string) {
  const key = label.normalize('NFKC').trim().toLowerCase().replace(/\s/g, '');
  const number = key.match(/^(?:第|q|question)?(\d+)(?:题|[.)、])?$/);
  return `detected:${number ? Number(number[1]) : key || fallback}`;
}

export function orderedRegions(regions: QuestionRegion[], pageOrder: readonly string[]) {
  return [...regions].sort((a, b) => pageOrder.indexOf(a.pageId) - pageOrder.indexOf(b.pageId) || a.y - b.y || a.x - b.x);
}

export function overlap(first: CameraRegion, second: CameraRegion) {
  if (first.pageId !== second.pageId) return 0;
  const width = Math.max(0, Math.min(first.x + first.width, second.x + second.width) - Math.max(first.x, second.x));
  const height = Math.max(0, Math.min(first.y + first.height, second.y + second.height) - Math.max(first.y, second.y));
  return width * height / Math.min(first.width * first.height, second.width * second.height);
}

export function mergeDetection(current: CameraProblem[], detected: CameraProblem[], pageOrder: readonly string[]) {
  const next = new Map(detected.map((problem) => [problem.id, problem]));
  for (const original of current) {
    if (!original.editedPages.size) continue;
    const update = next.get(original.id);
    if (!update) {
      next.set(original.id, original);
      continue;
    }
    next.set(original.id, {
      ...update,
      label: original.label,
      provisional: original.provisional,
      regions: orderedRegions([
        ...original.regions.filter((region) => original.editedPages.has(region.pageId)),
        ...update.regions.filter((region) => !original.editedPages.has(region.pageId)),
      ], pageOrder),
      editedPages: original.editedPages,
    });
  }
  return [...next.values()];
}
