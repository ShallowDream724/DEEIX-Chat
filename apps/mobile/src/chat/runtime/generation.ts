import { ChatApiError, type ChatApi } from "./chat-api";
import { type ChatStreamEvent, readChatStream } from "./stream";
import type { ChatMessage, ChatMessageAttachment } from "./types";
import type { ReplySpeechStream } from "../../../../web/features/chat/lib/reply-speech-stream";

const maxImagePreviewCount = 4;
const maxImagePreviewURLLength = 8 * 1024 * 1024;

type ImagePreviewAttachment = ChatMessageAttachment & { fileURL: string };

export type ActiveGeneration = {
  runID: string;
  controller: AbortController;
  saved: boolean;
  launched: boolean;
  startedAt: number;
  stopRequested: boolean;
  cursor: number;
  snapshot: ChatMessage;
  thoughtRound: string;
  speech?: ReplySpeechStream;
  imagePreviews?: {
    originalAttachments: ChatMessageAttachment[];
    byIndex: Map<number, ImagePreviewAttachment>;
    urlLength: number;
  };
};

export async function followGeneration(
  api: ChatApi,
  run: ActiveGeneration,
  start: () => Promise<Response>,
  publish: (message: ChatMessage) => void,
) {
  const signal = run.controller.signal;
  const read = (response: Response) => {
    const replayStart = run.cursor;
    return readChatStream(response, {
      signal,
      onEvent(event) {
        const seq = typeof event.seq === "number" && Number.isFinite(event.seq) ? event.seq : 0;
        // The server can include a replacement snapshot older than the last
        // event we saw (for example when a usage update followed text).
        const snapshot = event.replace || typeof event.contentMarkdown === "string";
        if (seq > 0 && seq <= replayStart && !snapshot) return;
        run.cursor = Math.max(run.cursor, seq);
        if (event.type === "process_update") run.speech?.process(event);
        if (event.type === "tool_turn_started") run.speech?.toolStarted();
        if (event.type === "delta" && typeof event.delta === "string") {
          if (event.replace) run.speech?.replace(event.delta);
          else run.speech?.append(event.delta);
        }
        if (event.type === "moderation_blocked") run.speech?.discard();
        const message = reduceSnapshot(run, event);
        if (message) {
          run.snapshot = message;
          publish(message);
        }
      },
    });
  };

  try {
    return await read(await start());
  } catch (error) {
    if (!run.saved || !run.launched || signal.aborted) throw error;
    if (error instanceof ChatApiError && (error.code || ![408, 502, 504, 520, 521, 522, 523, 524].includes(error.status))) {
      throw error;
    }
    if (run.stopRequested) throw error;
    return read(await api.observeRun(run.runID, run.cursor, signal));
  }
}

function reduceSnapshot(run: ActiveGeneration, event: ChatStreamEvent): ChatMessage | undefined {
  const message = run.snapshot;
  if (event.type === "delta" && typeof event.delta === "string") {
    return {
      ...message,
      content: event.replace ? event.delta : message.content + event.delta,
      firstLatencyMS: message.firstLatencyMS ?? Math.max(0, Math.round(performance.now() - run.startedAt)),
      activity: undefined,
    };
  }
  if (event.type === "usage") {
    return {
      ...message,
      inputTokens: event.input_tokens ?? message.inputTokens,
      outputTokens: event.output_tokens ?? message.outputTokens,
      cacheReadTokens: event.cache_read_tokens ?? message.cacheReadTokens,
      cacheWriteTokens: event.cache_write_tokens ?? message.cacheWriteTokens,
      reasoningTokens: event.reasoning_tokens ?? message.reasoningTokens,
    };
  }
  if (event.type === "upstream_think_delta") {
    const round = event.roundID || run.thoughtRound;
    const previous = round === run.thoughtRound ? message.reasoningText || "" : "";
    run.thoughtRound = round;
    return {
      ...message,
      reasoningText: event.contentMarkdown ?? (previous + (event.delta ?? "")),
      processTrace: event.trace ?? message.processTrace,
    };
  }
  if (event.type === "process_update" && event.trace) {
    return { ...message, processTrace: event.trace };
  }
  if (event.type === "media_image_delta" && typeof event.b64_json === "string" && event.b64_json) {
    const mimeType = event.mime_type || "image/png";
    if (!/^image\/(?:png|jpeg|webp|gif|avif)$/.test(mimeType)) return;
    const index = event.index ?? 0;
    if (!Number.isSafeInteger(index) || index < 0) return;
    const prefix = `data:${mimeType};base64,`;
    const urlLength = prefix.length + event.b64_json.length;
    if (urlLength > maxImagePreviewURLLength) return;

    const previews = run.imagePreviews ??= {
      originalAttachments: message.attachmentsList,
      byIndex: new Map<number, ImagePreviewAttachment>(),
      urlLength: 0,
    };
    const previous = previews.byIndex.get(index);
    if (previous) {
      previews.byIndex.delete(index);
      previews.urlLength -= previous.fileURL.length;
    }
    // Keep insertion order by most recent update and evict oldest previews first.
    for (const [oldIndex, oldPreview] of previews.byIndex) {
      if (previews.byIndex.size < maxImagePreviewCount && previews.urlLength + urlLength <= maxImagePreviewURLLength) break;
      previews.byIndex.delete(oldIndex);
      previews.urlLength -= oldPreview.fileURL.length;
    }
    previews.byIndex.set(index, {
      fileName: `图片预览 ${index + 1}`,
      mimeType,
      fileKind: "image",
      fileURL: prefix + event.b64_json,
    });
    previews.urlLength += urlLength;
    const orderedPreviews = [...previews.byIndex]
      .sort(([left], [right]) => left - right)
      .map(([, attachment]) => attachment);
    return { ...message, attachmentsList: [...previews.originalAttachments, ...orderedPreviews] };
  }
  if (event.type === "file_proc" || event.type === "rag_search" || event.type === "media_status") {
    return { ...message, activity: event.message };
  }
  if (event.type === "moderation_checking") {
    return { ...message, activity: "正在审核内容" };
  }
}
