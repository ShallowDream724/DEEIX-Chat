import { toCropBox, type CameraFollowUpInput, type CameraRegion } from "../vision/camera-vision-api";

export const questionRegionDescription = "选区坐标依次为上、左、下、右，按原图显示方向归一化到 0–1000，左上角为原点。";

export function questionImageRegions(regions: CameraRegion[], pageIDs: ReadonlySet<string>) {
  return regions.flatMap((region) => {
    const box = toCropBox(region);
    const [top, left, bottom, right] = box;
    if (!pageIDs.has(region.pageId) || !box.every(Number.isFinite) || top < 0 || left < 0 || bottom <= top || right <= left || bottom > 1000.001 || right > 1000.001) {
      return [];
    }
    return [{ pageId: region.pageId, kind: region.kind, box: box.map((value) => Number(Math.min(value, 1000).toFixed(3))) }];
  });
}

export function cameraFollowUpContext(input: CameraFollowUpInput) {
  const pages = new Map(input.pages.map((page, index) => [page.id, { number: index + 1, name: page.uploaded?.fileName || page.attachment.name }]));
  const regions = questionImageRegions(input.regions, new Set(pages.keys()));
  const regionList = regions.map(({ pageId, kind, box }) => {
    const regionLabel = kind === "figure" ? "图表" : kind === "option" ? "选项" : "题干";
    return `第 ${pages.get(pageId)?.number} 页${regionLabel} [${box.join(", ")}]`;
  });
  const imageLinks = [...new Set(input.imageURLs?.filter((url) => /^https:\/\/[^\s]+$/i.test(url)))];
  return [
    `关于拍题中的 ${input.label}`,
    `原题图片\n${[...pages.values()].map(({ number, name }) => `第 ${number} 页 ${name}`).join("\n")}`,
    ...(regionList.length ? [`${questionRegionDescription}\n${regionList.join("\n")}`] : []),
    ...(input.question?.trim() ? [`题目\n${input.question.trim()}`] : []),
    ...(input.answer.trim() ? [`${input.source === "bank" ? "题库" : "AI"}答案\n${input.answer}`] : []),
    ...(input.analysis.trim() ? [`已有解析\n${input.analysis}`] : []),
    ...(imageLinks.length ? [`解答附图\n${imageLinks.join("\n")}`] : []),
    `我的追问\n${input.prompt.trim()}`,
  ].join("\n\n");
}
