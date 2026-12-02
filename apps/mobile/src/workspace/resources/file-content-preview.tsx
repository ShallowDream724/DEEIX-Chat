import type { FileExtractResponse } from "@deeix/api-contract";
import { parseDelimitedRows } from "@deeix/core/files/delimited-rows";
import type { File } from "expo-file-system";
import { useEffect, useState } from "react";
import { ActivityIndicator, FlatList, Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { cacheResponse, clearCacheFile } from "../../chat/ui/cache-file";
import type { MobileSession } from "../../session/types";
import { useMobileTheme } from "../../theme/mobile-theme";
import { AudioFilePreview, hasNativeFileMedia, PdfFilePreview, VideoFilePreview } from "./file-media-preview";
import { ResourceButton, ResourceEmpty, ResourceFeed, resourceRequest } from "./resource-ui";

export type ContentFile = { fileName: string; fileCategory: string; mimeType: string; sizeBytes: number; detectedMIME?: string };
type MediaFormat = "image" | "pdf" | "audio" | "video";
type Format = MediaFormat | "sheet" | "office" | "text" | "unknown";
type Preview =
  | { media: MediaFormat; uri: string }
  | { sheet: string[][]; truncated: boolean }
  | { text: string; office?: boolean }
  | { error: string };

const MiB = 1024 * 1024;
const maxVisibleText = 160_000;
const sheetCellWidth = 124;
const sheetIndexWidth = 44;

export function contentFormat(file: ContentFile, contentType = ""): Format {
  const mime = contentType.split(";")[0]?.trim().toLowerCase();
  const type = mime && mime !== "application/octet-stream" ? mime : (file.detectedMIME || file.mimeType || "").toLowerCase();
  const name = file.fileName.toLowerCase();
  if (/\.(csv|tsv)$/.test(name) || ["text/csv", "text/tab-separated-values"].includes(type)) return "sheet";
  if (/\.(docx?|rtf|odt|pages|xlsx?|ods|numbers|pptx?|odp|key)$/.test(name) || /officedocument|msword|ms-excel|ms-powerpoint|opendocument|\/rtf/.test(type)) return "office";
  if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|hei[cf])$/.test(name)) return "image";
  if (type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  if (type.startsWith("audio/") || /\.(mp3|wav|flac|ogg|opus|m4a|aac|aiff?|wma|midi?)$/.test(name)) return "audio";
  if (type.startsWith("video/") || /\.(mp4|mov|webm|avi|mkv|mpeg|mpg|m4v|wmv|flv|3gp)$/.test(name)) return "video";
  if (["image", "pdf", "audio", "video"].includes(file.fileCategory)) return file.fileCategory as MediaFormat;
  if (type.startsWith("text/") || /(?:json|javascript|typescript|xml|yaml|toml|sql)/.test(type) || file.fileCategory === "code"
    || /\.(txt|log|md|mdx|markdown|json|xml|ya?ml)$/.test(name)) return "text";
  return "unknown";
}

function readableText(text: string) {
  const sample = text.slice(0, 4_000);
  if (!sample) return true;
  const replacements = sample.match(/\uFFFD/g)?.length ?? 0;
  const controls = sample.match(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g)?.length ?? 0;
  return replacements / sample.length < 0.08 && controls / sample.length < 0.02;
}

function byteLimit(format: Format) {
  switch (format) {
    case "image": return 32 * MiB;
    case "pdf": return 80 * MiB;
    case "audio":
    case "video": return 128 * MiB;
    default: return 2 * MiB;
  }
}

export function ResourceContentPreview({ file, session, contentPath, extractPath, onShare, shareBusy, onOpenImage }: {
  file: ContentFile; session: MobileSession; contentPath: string; extractPath?: string;
  onShare: () => void; shareBusy?: boolean; onOpenImage?: () => void;
}) {
  const { colors } = useMobileTheme();
  const [preview, setPreview] = useState<Preview>();
  const { fileName, fileCategory, mimeType, sizeBytes, detectedMIME } = file;

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const source = { fileName, fileCategory, mimeType, sizeBytes, detectedMIME };
    let cached: File | undefined;
    setPreview(undefined);

    async function readOfficeText() {
      if (!extractPath) return { error: "可保存原文件并用设备上的文档应用打开。" };
      const data = await resourceRequest<FileExtractResponse>(session, extractPath, signal).catch(() => undefined);
      const text = (data?.extractText || data?.previewText || "").trim();
      return text ? { text, office: true } : { error: "当前没有可预览的提取文本。可保存原文件并用设备上的文档应用打开。" };
    }

    async function load(): Promise<Preview> {
      const expected = contentFormat(source);
      if (expected === "office") return readOfficeText();
      if (!hasNativeFileMedia && (expected === "pdf" || expected === "video")) return { error: "可保存文件后在设备上打开。" };
      if (expected !== "unknown" && sizeBytes > byteLimit(expected)) return { error: "文件较大，可保存后在设备上打开。" };
      const response = await session.request(contentPath, { signal });
      const format = contentFormat(source, response.headers.get("content-type") ?? "");
      if (response.ok && format === "office") {
        void response.body?.cancel().catch(() => undefined);
        return readOfficeText();
      }
      if (response.ok && !hasNativeFileMedia && (format === "pdf" || format === "video")) {
        void response.body?.cancel().catch(() => undefined);
        return { error: "可保存文件后在设备上打开。" };
      }
      cached = await cacheResponse(response, fileName, signal, undefined, byteLimit(format));
      if (signal.aborted) { clearCacheFile(cached); return { error: "读取已取消。" }; }
      if (format === "image" || format === "audio" || format === "video" || format === "pdf") return { media: format, uri: cached.uri };
      const text = await cached.text();
      clearCacheFile(cached);
      if (!readableText(text)) return { error: "此文件可保存后用设备上的应用打开。" };
      if (format === "sheet") {
        const { rows, truncated } = parseDelimitedRows(text.replace(/^\uFEFF/, ""), { maxRows: 500, maxColumns: 32 });
        return { sheet: rows, truncated };
      }
      return { text };
    }

    void load().then((result) => {
      if (!signal.aborted) setPreview(result);
    }, (reason: unknown) => {
      if (!signal.aborted) setPreview({ error: reason instanceof Error ? reason.message : "无法读取文件。" });
    });
    return () => { controller.abort(); clearCacheFile(cached); };
  }, [session, fileName, fileCategory, mimeType, sizeBytes, detectedMIME, contentPath, extractPath]);

  if (!preview) return <View style={styles.loading}><ActivityIndicator color={colors.muted} /></View>;
  if ("error" in preview) return <View style={styles.fill}>
    <ResourceEmpty title="无法直接预览" description={preview.error} />
    <View style={styles.footer}><ResourceButton label="保存或分享原文件" onPress={onShare} disabled={shareBusy} /></View>
  </View>;
  if ("sheet" in preview) return <SheetFilePreview rows={preview.sheet} truncated={preview.truncated} />;
  if ("text" in preview) return <ResourceFeed>
    {preview.office && <Text style={[styles.office, { color: colors.muted }]}>提取文本预览 · 原始排版请查看原文件</Text>}
    <Text selectable style={[styles.text, !preview.office && styles.mono, { color: colors.foreground }]}>{preview.text.slice(0, maxVisibleText)}</Text>
    {preview.text.length > maxVisibleText && <Text style={[styles.office, { color: colors.muted }]}>仅显示部分内容</Text>}
  </ResourceFeed>;
  if (preview.media === "audio") return <AudioFilePreview key={preview.uri} uri={preview.uri} />;
  if (preview.media === "video") return <VideoFilePreview key={preview.uri} uri={preview.uri} />;
  if (preview.media === "pdf") return <PdfFilePreview key={preview.uri} uri={preview.uri} />;
  const image = <Image accessibilityLabel={fileName} source={{ uri: preview.uri }} resizeMode="contain" style={StyleSheet.absoluteFill}
    onError={() => setPreview({ error: "设备无法预览此图片格式。" })} />;
  return onOpenImage ? <Pressable accessibilityRole="button" accessibilityLabel="放大图片" onPress={onOpenImage} style={styles.fill}>{image}</Pressable>
    : <View style={styles.fill}>{image}</View>;
}

function SheetFilePreview({ rows, truncated }: { rows: string[][]; truncated: boolean }) {
  const { colors } = useMobileTheme();
  if (!rows.length) return <ResourceEmpty title="表格为空" />;
  const count = rows.reduce((maximum, row) => Math.max(maximum, row.length), 1);
  const columns = Array.from({ length: count }, (_, index) => index);

  function cell(value: string, key: number, axis = false) {
    return <Text key={key} numberOfLines={2} style={[styles.cell, { borderColor: colors.border, color: colors.foreground },
      axis && { backgroundColor: colors.surface, color: colors.muted }, key < 0 && styles.index]}>{value}</Text>;
  }
  return <View style={styles.fill}>
    <ScrollView horizontal style={styles.fill} contentContainerStyle={styles.sheetScroll}>
      <View style={{ width: count * sheetCellWidth + sheetIndexWidth }}>
        <View style={styles.row}>
          {cell("", -1, true)}
          {columns.map((index) => cell(`${index >= 26 ? "A" : ""}${String.fromCharCode(65 + index % 26)}`, index, true))}
        </View>
        <FlatList data={rows} style={styles.fill} initialNumToRender={10} windowSize={5} keyExtractor={(_, index) => String(index)}
          renderItem={({ item, index }) => <View style={styles.row}>
            {cell(String(index + 1), -1, true)}
            {columns.map((column) => cell(item[column] ?? "", column))}
          </View>} />
      </View>
    </ScrollView>
    {truncated && <Text style={[styles.footer, { color: colors.muted }]}>仅预览前 500 行、32 列</Text>}
  </View>;
}

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  loading: { flex: 1, alignItems: "center", justifyContent: "center" },
  footer: { alignItems: "center", paddingHorizontal: 10, paddingVertical: 8, fontSize: 12 },
  office: { padding: 7, fontSize: 12 },
  text: { padding: 7, fontSize: 13, lineHeight: 21 },
  mono: { fontFamily: "monospace" },
  sheetScroll: { alignItems: "stretch" },
  row: { flexDirection: "row", minHeight: 36 },
  cell: { width: sheetCellWidth, padding: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderRightWidth: StyleSheet.hairlineWidth, fontSize: 12 },
  index: { width: sheetIndexWidth, textAlign: "center" },
});
