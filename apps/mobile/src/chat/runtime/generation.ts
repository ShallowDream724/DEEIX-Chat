import { ChatApiError, type ChatApi } from "./chat-api";
import { type ChatStreamEvent, readChatStream } from "./stream";
import type { ChatMessage, ChatMessageAttachment } from "./types";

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
  imagePreviews?: Map<number, ChatMessageAttachment>;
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
    const index = Number.isInteger(event.index) && event.index !== undefined ? event.index : 0;
    if (index < 0) return;
    const previews = run.imagePreviews ??= new Map();
    previews.set(index, {
      fileName: `图片预览 ${index + 1}`,
      mimeType,
      fileKind: "image",
      fileURL: `data:${mimeType};base64,${event.b64_json}`,
    });
    const attachmentsList = [...previews.entries()]
      .sort(([left], [right]) => left - right)
      .map(([, attachment]) => attachment);
    return { ...message, attachmentsList };
  }
  if (event.type === "file_proc" || event.type === "rag_search" || event.type === "media_status") {
    return { ...message, activity: event.message };
  }
  if (event.type === "moderation_checking") {
    return { ...message, activity: "正在审核内容" };
  }
}
