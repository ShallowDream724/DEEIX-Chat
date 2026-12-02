import type { FileEmbeddingSubmissionResponse, FileExtractResponse, FileListResponse, FileObjectResponse, FileUploadResponse, KnowledgeBaseFileResponse } from "@deeix/api-contract";
import { getDocumentAsync } from "expo-document-picker";
import { File } from "expo-file-system";
import { useCallback, useEffect, useState } from "react";
import { Alert } from "react-native";
import { AttachmentViewer } from "../../chat/ui/attachment-viewer";
import { clearCacheFile } from "../../chat/ui/cache-file";
import { PictureViewer } from "../../pictures/PictureViewer";
import { appendMultipartFile } from "../../pictures/native-multipart";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";
import {
  CollectionState, ResourceButton, ResourceContent, ResourceInput, ResourcePanel, ResourceRow, ResourceSwitch,
  ResourceText, ResourceToolbar, resourceQuery, resourceRequest, sizeLabel, useCollection, useResourceAction,
} from "./resource-ui";

const filePath = (id: string) => "/files/" + encodeURIComponent(id);
const pageSize = 35;

type UploadOutcome = { files: FileObjectResponse[]; failures: string[] };

export async function uploadResourceDocuments(session: MobileSession, signal: AbortSignal) {
  const chosen = await getDocumentAsync({ type: "*/*", multiple: true, copyToCacheDirectory: true });
  const outcome: UploadOutcome = { files: [], failures: [] };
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

type PreviewFile = Pick<FileObjectResponse | KnowledgeBaseFileResponse, "fileID" | "fileName" | "mimeType" | "fileCategory" | "sizeBytes">;

export function ResourceFilePreview({ file, session, onClose, knowledgeBaseID }: {
  file: PreviewFile; session: MobileSession; onClose: () => void; knowledgeBaseID?: string;
}) {
  const { colors } = useMobileTheme();
  const { fileID, fileName, mimeType, sizeBytes } = file;
  const contentPath = knowledgeBaseID
    ? `/api/v1/knowledge-bases/${encodeURIComponent(knowledgeBaseID)}/files/${encodeURIComponent(fileID)}/content`
    : undefined;
  const attachment = { fileID, fileName, mimeType, sizeBytes };
  if (file.fileCategory === "image" || mimeType?.startsWith("image/")) {
    const picture = contentPath ? { fileURL: contentPath, fileName, mimeType, sizeBytes } : attachment;
    return <PictureViewer source={{ attachment: picture }} session={session} onClose={onClose} />;
  }
  return <AttachmentViewer attachment={attachment} contentPath={contentPath} session={session} colors={colors} onClose={onClose} />;
}

const filters = [
  ["", "全部"], ["image", "图片"], ["audio", "音频"], ["video", "视频"], ["document", "文档"],
  ["spreadsheet", "表格"], ["presentation", "演示"], ["pdf", "PDF"], ["code", "代码"],
] as const;
const sorts = [["created", "创建时间"], ["name", "名称"], ["size", "大小"], ["last_used", "最近使用"]] as const;

function processingLabel(file: FileObjectResponse) {
  if (file.processingReady) return "已就绪";
  if (file.processingErrorCode || file.processingErrorMessage) return "处理失败";
  if (file.processingStatus === "pending" || file.processingStatus === "processing" || file.processingStatus === "queued") return "处理中";
  return "";
}

async function findFile(session: MobileSession, fileID: string, signal: AbortSignal) {
  const payload = await resourceRequest<FileListResponse>(session, "/files" + resourceQuery({ q: fileID, page: 1, page_size: 35 }), signal);
  const found = payload.results?.find((file) => file.fileID === fileID);
  if (found) return found;
  throw new Error("找不到此文件。");
}

export function NativeFiles({ session, initialFileID }: { session: MobileSession; initialFileID?: string }) {
  const action = useResourceAction();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("");
  const [sort, setSort] = useState<string>("created");
  const [options, setOptions] = useState(false);
  const [file, setFile] = useState<FileObjectResponse>();
  const [preview, setPreview] = useState<FileObjectResponse>();
  const [name, setName] = useState("");
  const [extracted, setExtracted] = useState<string>();
  const [openError, setOpenError] = useState("");
  const [opening, setOpening] = useState(Boolean(initialFileID));
  const [notice, setNotice] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);

  const load = useCallback((page: number, signal: AbortSignal) => resourceRequest<FileListResponse>(
    session, "/files" + resourceQuery({ page, page_size: pageSize, q: search, kind, sort }), signal,
  ), [session, search, kind, sort]);
  const collection = useCollection<FileObjectResponse, FileListResponse>(load);
  const selectedFiles = collection.rows.filter((item) => selected.includes(item.fileID));

  function open(item: FileObjectResponse) {
    action.clearError();
    setExposed(item);
  }
  function setExposed(item: FileObjectResponse) {
    setFile(item);
    setName(item.fileName);
    setExtracted(undefined);
  }

  useEffect(() => {
    if (!initialFileID) return;
    const controller = new AbortController();
    void findFile(session, initialFileID, controller.signal).then((item) => {
      if (!controller.signal.aborted) setExposed(item);
    }, (reason: unknown) => {
      if (!controller.signal.aborted) setOpenError(reason instanceof Error ? reason.message : "无法打开此文件。");
    }).finally(() => { if (!controller.signal.aborted) setOpening(false); });
    return () => controller.abort();
  }, [session, initialFileID]);
  useEffect(() => { setSelected([]); }, [search, kind, sort]);

  async function upload() {
    setNotice("");
    await action.run(async (signal) => {
      const { files, failures } = await uploadResourceDocuments(session, signal);
      if (signal.aborted) return;
      if (files.length) { setNotice(`已上传 ${files.length} 个文件`); collection.reload(); }
      if (failures.length) throw new Error(failures.join("\n"));
    });
  }

  function confirmDelete(item: FileObjectResponse) {
    Alert.alert("删除文件", `删除“${item.fileName}”？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run((signal) =>
        resourceRequest(session, filePath(item.fileID), signal, "DELETE"),
      ).then((success) => { if (success) { setFile(undefined); collection.reload(); } }) },
    ]);
  }

  function deleteSelection() {
    Alert.alert("删除文件", `删除所选的 ${selectedFiles.length} 个文件？`, [
      { text: "取消", style: "cancel" },
      { text: "删除", style: "destructive", onPress: () => void action.run(async (signal) => {
        const failed = new Set<string>();
        const errors: string[] = [];
        for (const item of selectedFiles) {
          if (signal.aborted) return;
          try { await resourceRequest(session, filePath(item.fileID), signal, "DELETE"); }
          catch (error) {
            if (signal.aborted) return;
            failed.add(item.fileID);
            errors.push(`${item.fileName}：${error instanceof Error ? error.message : "删除失败"}`);
          }
        }
        setSelected([...failed]);
        if (!failed.size) setSelecting(false);
        collection.reload();
        if (errors.length) throw new Error(errors.join("\n"));
      }) },
    ]);
  }

  async function vectorizeSelection(fileIDs: string[]) {
    setNotice("");
    await action.run(async (signal) => {
      const result = await resourceRequest<FileEmbeddingSubmissionResponse>(session, "/files/embeddings", signal, "POST", { fileIDs });
      if (!signal.aborted) {
        setNotice(`已提交 ${result.submittedFileIDs?.length ?? 0} 个文件，跳过 ${result.skipped?.length ?? 0} 个`);
        setSelected((old) => old.filter((id) => !result.submittedFileIDs?.includes(id)));
        collection.reload();
      }
    });
  }

  async function update(item: FileObjectResponse, body: { fileName?: string; ragOptOut?: boolean }) {
    const success = await action.run(async (signal) => {
      const next = await resourceRequest<FileObjectResponse>(session, filePath(item.fileID), signal, "PATCH", body);
      if (!signal.aborted) { setFile(next); setName(next.fileName); }
    });
    if (success) collection.reload();
  }

  const quota = collection.data?.quota;
  const vectorizable = selectedFiles.filter((item) => item.canVectorize && !item.ragOptOut).map((item) => item.fileID);
  return <ResourceContent>
    <ResourceInput value={query} onChangeText={setQuery} placeholder="搜索文件" onSubmitEditing={() => setSearch(query.trim())} returnKeyType="search" />
    <ResourceToolbar>
      <ResourceButton label="搜索" onPress={() => setSearch(query.trim())} />
      <ResourceButton label="筛选与排序" onPress={() => setOptions(true)} />
      <ResourceButton label="上传文件" primary disabled={action.busy} onPress={() => void upload()} />
      <ResourceButton label="刷新" disabled={collection.busy} onPress={collection.reload} />
      <ResourceButton label={selecting ? "结束选择" : "批量选择"} disabled={action.busy || !collection.rows.length}
        onPress={() => { setSelecting(!selecting); setSelected([]); }} />
    </ResourceToolbar>
    {selecting && <ResourceToolbar>
      <ResourceButton label={`删除所选（${selectedFiles.length}）`} danger disabled={action.busy || !selectedFiles.length} onPress={deleteSelection} />
      <ResourceButton label="提交检索处理" disabled={action.busy || !vectorizable.length} onPress={() => void vectorizeSelection(vectorizable)} />
    </ResourceToolbar>}
    {quota && <ResourceText muted>存储空间 {sizeLabel(quota.usedBytes)} / {quota.quotaBytes > 0 ? sizeLabel(quota.quotaBytes) : "不限"}</ResourceText>}
    {notice && <ResourceText muted>{notice}</ResourceText>}
    {openError && <ResourceText error>{openError}</ResourceText>}
    {action.error && !file && <ResourceText error>{action.error}</ResourceText>}
    {collection.rows.map((item) => selecting ? <ResourceSwitch key={item.fileID} label={item.fileName}
      value={selected.includes(item.fileID)} disabled={action.busy || selected.length >= 100 && !selected.includes(item.fileID)}
      onChange={(checked) => setSelected((old) => checked ? [...old, item.fileID] : old.filter((id) => id !== item.fileID))} />
      : <ResourceRow key={item.fileID} title={item.fileName}
        detail={[sizeLabel(item.sizeBytes), item.mimeType || item.fileCategory || "文件", processingLabel(item)].filter(Boolean).join(" · ")}
        onPress={() => open(item)} />)}
    <CollectionState busy={collection.busy || opening} error={collection.error} empty={!collection.rows.length}
      emptyLabel="暂无文件" retry={collection.retry} hasMore={collection.hasMore} loadMore={collection.more} />
    {options && <ResourcePanel title="筛选与排序" onClose={() => setOptions(false)}>
      <ResourceText muted>类型</ResourceText>
      <ResourceToolbar>{filters.map(([id, label]) => <ResourceButton key={id} label={label} primary={kind === id} onPress={() => setKind(id)} />)}</ResourceToolbar>
      <ResourceText muted>排序</ResourceText>
      <ResourceToolbar>{sorts.map(([id, label]) => <ResourceButton key={id} label={label} primary={sort === id} onPress={() => setSort(id)} />)}</ResourceToolbar>
    </ResourcePanel>}
    {file && !preview && <ResourcePanel title={file.fileName} onClose={() => { if (!action.busy) setFile(undefined); }}>
      <ResourceText muted>{sizeLabel(file.sizeBytes)} · {file.mimeType || file.fileCategory}</ResourceText>
      {file.processingErrorMessage && <ResourceText error>{file.processingErrorMessage}</ResourceText>}
      <ResourceInput label="文件名" value={name} editable={!action.busy} onChangeText={setName} maxLength={255} />
      <ResourceToolbar>
        <ResourceButton label="保存名称" disabled={action.busy || !name.trim() || name.trim() === file.fileName} onPress={() => void update(file, { fileName: name.trim() })} />
        <ResourceButton label="预览或保存文件" disabled={action.busy} onPress={() => setPreview(file)} />
        <ResourceButton label="删除" danger disabled={action.busy} onPress={() => confirmDelete(file)} />
      </ResourceToolbar>
      {file.canVectorize && <ResourceSwitch label="从检索中排除" value={file.ragOptOut} disabled={action.busy} onChange={(ragOptOut) => void update(file, { ragOptOut })} />}
      <ResourceToolbar>
        {file.extractStatus === "success" || file.extractStatus === "ready" ? <ResourceButton label="查看提取文本" disabled={action.busy} onPress={() => void action.run(async (signal) => {
          const result = await resourceRequest<FileExtractResponse>(session, filePath(file.fileID) + "/extract", signal);
          if (!signal.aborted) setExtracted(result.extractText || result.previewText || "此文件暂无提取文本");
        })} /> : null}
        {file.canVectorize && !file.ragOptOut && <ResourceButton label="提交检索处理" disabled={action.busy} onPress={() => void action.run(async (signal) => {
          const result = await resourceRequest<FileEmbeddingSubmissionResponse>(session, "/files/embeddings", signal, "POST", { fileIDs: [file.fileID] });
          if (!signal.aborted) setExtracted(result.submittedFileIDs?.length ? "已提交检索处理" : result.skipped?.[0]?.reason ?? "未提交处理");
        })} />}
      </ResourceToolbar>
      {extracted && <ResourceText>{extracted}</ResourceText>}
      {action.error && <ResourceText error>{action.error}</ResourceText>}
    </ResourcePanel>}
    {preview && <ResourceFilePreview file={preview} session={session} onClose={() => setPreview(undefined)} />}
  </ResourceContent>;
}
