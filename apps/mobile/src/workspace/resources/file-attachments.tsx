import type { FileObjectResponse, FileUploadResponse, KnowledgeBaseFileResponse } from "@deeix/api-contract";
import { getDocumentAsync } from "expo-document-picker";
import { File } from "expo-file-system";
import { shareAsync } from "expo-sharing";
import { AttachmentViewer } from "../../chat/ui/attachment-viewer";
import { cacheResponse, clearCacheFile } from "../../chat/ui/cache-file";
import { PictureViewer } from "../../pictures/PictureViewer";
import { appendMultipartFile } from "../../pictures/native-multipart";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";
import { contentFormat, ResourceContentPreview } from "./file-content-preview";
import { resourceRequest } from "./resource-ui";

export const filePath = (id: string) => "/files/" + encodeURIComponent(id);

export async function uploadResourceDocuments(session: MobileSession, signal: AbortSignal) {
  const chosen = await getDocumentAsync({ type: "*/*", multiple: true, copyToCacheDirectory: true });
  const outcome: { files: FileObjectResponse[]; failures: string[] } = { files: [], failures: [] };
  if (chosen.canceled) return outcome;
  try {
    for (const asset of chosen.assets) {
      if (signal.aborted) break;
      try {
        const form = new FormData();
        appendMultipartFile(form, "file", { uri: asset.uri, name: asset.name, mimeType: asset.mimeType, size: asset.size });
        const result = await resourceRequest<FileUploadResponse>(session, "/files", signal, "POST", form);
        if (!result?.file?.fileID) throw new Error("服务未返回文件标识");
        outcome.files.push(result.file);
      } catch (error) {
        if (signal.aborted) break;
        outcome.failures.push(`${asset.name}：${error instanceof Error ? error.message : "上传失败"}`);
      }
    }
    return outcome;
  } finally {
    for (const asset of chosen.assets) clearCacheFile(new File(asset.uri));
  }
}

export async function shareResourceFile(session: MobileSession, file: FileObjectResponse, signal: AbortSignal) {
  const response = await session.request("/api/v1" + filePath(file.fileID) + "/content", { signal });
  const cached = await cacheResponse(response, file.fileName, signal);
  try {
    if (!signal.aborted) await shareAsync(cached.uri, { mimeType: file.mimeType, dialogTitle: file.fileName });
  } finally {
    clearCacheFile(cached);
  }
}

type PreviewFile = Pick<FileObjectResponse | KnowledgeBaseFileResponse, "fileID" | "fileName" | "mimeType" | "fileCategory" | "sizeBytes"> &
  { detectedMIME?: string };

export function ResourceFilePreview({ file, session, onClose, knowledgeBaseID }: {
  file: PreviewFile; session: MobileSession; onClose: () => void; knowledgeBaseID?: string;
}) {
  const { colors } = useMobileTheme();
  const { fileID, fileName, mimeType, sizeBytes } = file;
  const contentPath = knowledgeBaseID
    ? `/api/v1/knowledge-bases/${encodeURIComponent(knowledgeBaseID)}/files/${encodeURIComponent(fileID)}/content`
    : "/api/v1" + filePath(fileID) + "/content";
  const attachment = { fileID, fileName, mimeType, sizeBytes };
  if (contentFormat(file) === "image") {
    const picture = knowledgeBaseID ? { fileURL: contentPath, fileName, mimeType, sizeBytes } : attachment;
    return <PictureViewer source={{ attachment: picture }} session={session} onClose={onClose} />;
  }
  return <AttachmentViewer attachment={attachment} contentPath={contentPath} session={session} colors={colors} onClose={onClose}
    renderContent={({ share, sharing }) => <ResourceContentPreview session={session} file={file} contentPath={contentPath}
      extractPath={filePath(fileID) + "/extract"} onShare={share} shareBusy={sharing} />} />;
}
