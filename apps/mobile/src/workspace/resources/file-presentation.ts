import { File, FileAudio, FileCode, FileImage, FileSpreadsheet, FileText, FileVideo, Presentation } from "lucide-react-native";

const icons = {
  image: FileImage, audio: FileAudio, video: FileVideo, document: FileText, spreadsheet: FileSpreadsheet,
  presentation: Presentation, pdf: FileText, code: FileCode,
};

export function fileIcon({ fileCategory, mimeType }: { fileCategory: string; mimeType: string }) {
  const kind = fileCategory || mimeType?.split("/")[0] || "";
  return Object.hasOwn(icons, kind) ? icons[kind as keyof typeof icons] : File;
}

export function processingLabel(file: { processing?: boolean; processingReady: boolean; processingStatus: string; processingErrorCode?: string; processingErrorMessage?: string; embedStatus?: string; embedError?: string }) {
  if (file.processing || ["pending", "processing", "queued", "extracting", "embedding"].includes(file.processingStatus)) return "处理中";
  if (file.embedStatus === "stale") return "索引需更新";
  if (file.processingErrorCode || file.processingErrorMessage || file.embedError || file.processingStatus === "failed") return "处理失败";
  if (file.processingReady) return "已就绪";
  return "";
}
