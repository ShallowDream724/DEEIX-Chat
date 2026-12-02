import type { FileExtractResponse, FileObjectResponse } from "@deeix/api-contract";
import { DatabaseZap, Download, ExternalLink, Trash2 } from "lucide-react-native";
import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";
import { filePath } from "./file-attachments";
import { ResourceContentPreview } from "./file-content-preview";
import { ResourceButton, ResourceEmpty, ResourceFeed, ResourceHeading, ResourceIcon, ResourcePanel, ResourceText, ResourceToolbar, resourceRequest, sizeLabel } from "./resource-ui";
import { fileIcon, processingLabel } from "./file-presentation";

function dateLabel(value: string | null, locale: string) {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString(locale);
}

export function ResourceFileDetail({ session, file, busy, error, previewOpen, back, onPreview, onShare, onDelete, onVectorize, onToggleRag }: {
  session: MobileSession; file: FileObjectResponse; busy: boolean; error: string; previewOpen: boolean; back?: () => void;
  onPreview: () => void; onShare: () => void; onDelete: () => void; onVectorize: () => void; onToggleRag: () => void;
}) {
  const { colors } = useMobileTheme();
  const [tab, setTab] = useState<"preview" | "extract">("preview");
  const [showMetadata, setShowMetadata] = useState(false);
  const [extract, setExtract] = useState<{ text?: string; error?: string }>();
  const { fileID, mimeType, detectedMIME } = file;
  const mime = detectedMIME || mimeType || "";
  const locale = session.user.locale || "zh-CN";
  const extractPath = filePath(fileID) + "/extract";

  useEffect(() => {
    if (tab !== "extract") return;
    const controller = new AbortController();
    const { signal } = controller;
    setExtract(undefined);
    void resourceRequest<FileExtractResponse>(session, extractPath, signal).then((result) => {
      if (!signal.aborted) setExtract({ text: result.extractText || result.previewText });
    }, (reason: unknown) => {
      if (!signal.aborted) setExtract({ error: reason instanceof Error ? reason.message : "无法读取文件" });
    });
    return () => controller.abort();
  }, [session, extractPath, tab, file.extractStatus]);

  const status = processingLabel(file);
  return <>
    <ResourceHeading title={file.fileName} back={back} icon={fileIcon(file)} meta={
      <Text style={[styles.meta, { color: colors.muted }]} numberOfLines={2}>{dateLabel(file.createdAt, locale)} · {mime || "文件"} · {sizeLabel(file.sizeBytes)}</Text>
    } actions={<View style={styles.actions}>
      {file.canVectorize && <ResourceIcon icon={DatabaseZap} label={file.embedStatus === "stale" ? "更新索引" : "提交检索处理"}
        size={38} onPress={onVectorize} disabled={busy} />}
      <ResourceIcon icon={ExternalLink} label="打开文件" size={38} onPress={onPreview} />
      <ResourceIcon icon={Download} label="保存或分享文件" size={38} disabled={busy} onPress={onShare} />
      <ResourceIcon icon={Trash2} label="删除文件" size={38} disabled={busy} onPress={onDelete} />
    </View>}>
      {(status || file.embedStatus === "ready") && <ResourceToolbar>
        {status && <Text style={[styles.meta, { color: colors.muted }]}>{status}</Text>}
        {file.embedStatus === "ready" && <ResourceButton label={file.ragOptOut ? "检索已停用" : "检索已启用"} onPress={onToggleRag} disabled={busy} />}
      </ResourceToolbar>}
    </ResourceHeading>
    <View style={styles.tabs} accessibilityRole="tablist">
      {(["preview", "extract"] as const).map((value) => <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: tab === value }}
        style={[styles.tab, tab === value && { backgroundColor: colors.bubble }]} onPress={() => { if (tab !== value) { setExtract(undefined); setTab(value); } }}>
        <Text style={{ color: tab === value ? colors.foreground : colors.muted }}>{value === "preview" ? "预览" : "提取文本"}</Text>
      </Pressable>)}
    </View>
    {error && <ResourceText error>{error}</ResourceText>}
    {tab === "preview" ? (previewOpen ? <View style={styles.loading} /> : <ResourceContentPreview file={file} session={session}
      contentPath={"/api/v1" + filePath(fileID) + "/content"} extractPath={extractPath} onOpenImage={onPreview} onShare={onShare} shareBusy={busy} />)
      : !extract ? <View style={styles.loading}><ActivityIndicator color={colors.muted} /></View>
      : extract.text?.trim() ? <ResourceFeed>
        <Text selectable style={[styles.text, { color: colors.foreground }]}>{extract.text}</Text>
      </ResourceFeed> : <ResourceEmpty title="暂无提取文本" description={extract.error} />}
    <View style={styles.footer}><ResourceButton label="更多信息" onPress={() => setShowMetadata(true)} /></View>
    {showMetadata && <ResourcePanel title="更多信息" onClose={() => setShowMetadata(false)}>
      {[
        ["文件 ID", file.fileID], ["类别", file.fileCategory], ["MIME", mime], ["处理状态", status],
        ["提取状态", file.extractStatus], ["索引状态", file.embedStatus], ["分块数", file.chunkCount ? String(file.chunkCount) : ""],
        ["大小", sizeLabel(file.sizeBytes)], ["用途", file.purpose], ["创建时间", dateLabel(file.createdAt, locale)],
        ["更新时间", dateLabel(file.updatedAt, locale)], ["过期时间", dateLabel(file.expiresAt, locale)], ["SHA-256", file.sha256],
        ["处理错误", file.processingErrorMessage], ["索引错误", file.embedError],
      ].filter(([, value]) => value).map(([label, value]) => <View key={label} style={styles.property}>
        <Text style={[styles.meta, { color: colors.muted }]}>{label}</Text>
        <ResourceText>{value}</ResourceText>
      </View>)}
    </ResourcePanel>}
  </>;
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row" },
  meta: { fontSize: 11, lineHeight: 16 },
  tabs: { flexDirection: "row", gap: 2, padding: 10 },
  tab: { borderRadius: 6, paddingHorizontal: 13, minHeight: 38, justifyContent: "center" },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  text: { padding: 7, fontFamily: "monospace", fontSize: 12, lineHeight: 20 },
  footer: { alignItems: "center", paddingBottom: 5 },
  property: { gap: 3, paddingBottom: 4 },
});
